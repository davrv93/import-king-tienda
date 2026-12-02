<?php

namespace App\Support\Botica;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Qué se hace con lo que le falta a un cliente: cambiarlo por otro perfume,
 * esperar a que llegue todo o devolver el dinero. Lo decide el dueño en
 * «Pedidos por cliente» y se ve también en Órdenes.
 */
class Faltantes
{
    public const DECISIONES = ['cambiar', 'esperar', 'devolver'];

    private static ?bool $hay = null;

    /** ¿La instancia tiene la tabla? Sin ella nada se rompe: solo no se ofrece la decisión. */
    public static function disponible(): bool
    {
        if (self::$hay === null) {
            try { self::$hay = Schema::hasTable('pedido_faltantes'); } catch (\Throwable $e) { self::$hay = false; }
        }
        return self::$hay;
    }

    public static function fila(object $f): array
    {
        return [
            'cliente_clave' => $f->cliente_clave,
            'producto_clave' => $f->producto_clave,
            'product_id' => $f->product_id !== null ? (int) $f->product_id : null,
            'producto' => $f->producto,
            'cantidad' => (int) $f->cantidad,
            'decision' => $f->decision,
            'reemplazo_product_id' => $f->reemplazo_product_id !== null ? (int) $f->reemplazo_product_id : null,
            'reemplazo' => $f->reemplazo,
            'monto' => $f->monto !== null ? (float) $f->monto : null,
            'nota' => $f->nota,
            'contexto' => $f->contexto ?? null,
            'pedido_ids' => array_values(array_map('intval', (array) (json_decode((string) $f->pedido_ids, true) ?: []))),
        ];
    }

    private static ?bool $hayStock = null;

    /** ¿La instancia guarda el stock corregido? Sin la tabla, la pantalla lo recuerda solo en el navegador. */
    public static function conStock(): bool
    {
        if (self::$hayStock === null) {
            try { self::$hayStock = Schema::hasTable('pedido_stock'); } catch (\Throwable $e) { self::$hayStock = false; }
        }
        return self::$hayStock;
    }

    /** Stock corregido de una selección de campañas: clave del perfume → cantidad. */
    public static function stockDe(int $tid, string $seleccion): array
    {
        if (! self::conStock()) return [];
        return DB::table('pedido_stock')->where('company_id', $tid)->where('seleccion', $seleccion)
            ->pluck('cantidad', 'producto_clave')->map(fn ($v) => (int) $v)->all();
    }

    /** Todas las decisiones de la empresa. */
    public static function deEmpresa(int $tid): array
    {
        if (! self::disponible()) return [];
        return DB::table('pedido_faltantes')->where('company_id', $tid)->orderBy('id')->get()
            ->map(fn ($f) => self::fila($f))->all();
    }

    /** id de orden → decisiones del cliente de esa orden (para la lista de Órdenes). */
    public static function porOrden(int $tid): array
    {
        $out = [];
        foreach (self::deEmpresa($tid) as $f) {
            $corta = ['producto' => $f['producto'], 'cantidad' => $f['cantidad'], 'decision' => $f['decision'], 'reemplazo' => $f['reemplazo'], 'monto' => $f['monto']];
            foreach ($f['pedido_ids'] as $id) $out[$id][] = $corta;
        }
        return $out;
    }
}
