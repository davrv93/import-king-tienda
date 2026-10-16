<?php

namespace App\Support;

/**
 * Criterio CONFIGURABLE de "riesgo de stock" (por empresa, GlobalSetting):
 *
 *  - stockriesgo.c{cid}.pct       → umbral % del mínimo (default 100):
 *        "por agotarse" = stock <= min_stock * pct/100.
 *  - stockriesgo.c{cid}.sin_lote  → '1' (default) cuenta también productos SIN
 *        ningún lote registrado; '0' los excluye (catálogo pre-cargado que
 *        nunca se abasteció no es un quiebre real).
 *
 * Lo usan el semáforo del dashboard, el topbar, el reporte matutino, el bot
 * de WhatsApp y el aviso de quiebre — mismo número en todos lados.
 */
final class StockRiesgo
{
    public static function cfg(?int $companyId): array
    {
        $cid = (int) ($companyId ?: 0);
        $pct = (int) (GlobalSetting::get("stockriesgo.c{$cid}.pct") ?? 100);
        if ($pct < 10 || $pct > 200) $pct = 100;
        $sinLote = GlobalSetting::get("stockriesgo.c{$cid}.sin_lote");

        return [
            'pct' => $pct,
            'incluir_sin_lote' => $sinLote === null ? true : (string) $sinLote === '1',
        ];
    }

    /** Condición "stock bajo" con umbral %: (min>0 AND stock <= min*pct/100). */
    public static function sqlBajo(string $alias, array $cfg, ?string $stockExpr = null): string
    {
        $p = $alias !== '' ? $alias . '.' : '';
        $stock = $stockExpr ?: "COALESCE({$p}stock,0)";
        $factor = max(0.1, min(2, $cfg['pct'] / 100));

        return "(COALESCE({$p}min_stock,0) > 0 AND {$stock} <= COALESCE({$p}min_stock,0) * {$factor})";
    }

    /** Filtro de lotes: '1=1' o EXISTS(product_lots) si se excluyen los sin lote. */
    public static function sqlLotes(string $alias, array $cfg): string
    {
        if (! empty($cfg['incluir_sin_lote'])) return '1=1';
        $col = $alias !== '' ? $alias . '.id' : 'id';

        return "EXISTS (SELECT 1 FROM product_lots pl_sr WHERE pl_sr.product_id = {$col})";
    }
}
