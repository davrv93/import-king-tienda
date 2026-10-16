<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * InventoryGuardianController — microapp "Guardián de Inventario" (inventory-guardian).
 *
 * Semáforo del inventario: sobrestock, quiebre (bajo mínimo), stock muerto,
 * baja rotación, cobertura en meses y capital inmovilizado. Clasifica cada
 * producto con su evidencia. Determinístico sobre PostgreSQL, gated y
 * tenant-scoped.
 */
class InventoryGuardianController extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG = 'inventory-guardian';

    private const OVERSTOCK_MONTHS = 6;
    private const LOW_ROTATION_MONTHS = 3;
    private const DEAD_STOCK_DAYS = 90;

    /** Resumen + plan de acción con impacto en S/ + veredicto IA. */
    public function overview(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, 'Guardián de Inventario')) return $g;

        $classified = $this->classify($this->metrics());

        $valorInventario = 0.0;
        foreach ($classified['all'] as $m) $valorInventario += max(0, (float) $m->stock) * (float) $m->cost;

        // ── Plan de acción cuantificado ───────────────────────────────────────
        $deadCapital = round(array_sum(array_column($classified['dead'], 'capital')), 2);
        $overCapital = round(array_sum(array_column($classified['overstock'], 'capital')), 2);
        // Venta mensual en riesgo por quiebre: demanda mensual × precio de venta.
        $ventaEnRiesgo = 0.0;
        foreach ($classified['stockout'] as $it) {
            $ventaEnRiesgo += ($it['venta_mensual'] ?? 0) * ($it['price'] ?? 0);
        }
        $ventaEnRiesgo = round($ventaEnRiesgo, 2);

        $actions = [];
        if ($deadCapital > 0) {
            $tops = implode(', ', array_map(fn ($i) => $i['name'], array_slice($classified['dead'], 0, 3)));
            $actions[] = [
                'icon' => '💸', 'title' => 'Liquidar el stock muerto',
                'impact' => $deadCapital, 'impact_label' => 'recuperas hasta',
                'detail' => count($classified['dead']) . " productos sin venta hace más de 90 días. Remátalos, trasládalos o devuélvelos: es plata parada en el anaquel. Empieza por: {$tops}.",
            ];
        }
        if ($overCapital > 0) {
            $actions[] = [
                'icon' => '✋', 'title' => 'Congelar compras con sobrestock',
                'impact' => $overCapital, 'impact_label' => 'dejas de inmovilizar',
                'detail' => count($classified['overstock']) . ' productos tienen más de 6 meses de cobertura. No los recompres hasta bajar a 3 meses: ese excedente es capital que podría estar en productos que sí rotan.',
            ];
        }
        if ($ventaEnRiesgo > 0) {
            $actions[] = [
                'icon' => '🚨', 'title' => 'Reponer los productos en quiebre',
                'impact' => $ventaEnRiesgo, 'impact_label' => 'proteges al mes',
                'detail' => count($classified['stockout']) . ' productos están en o bajo su stock mínimo. Cada día sin stock de un producto que rota es venta que se lleva la competencia.',
            ];
        }

        $kpis = [
            'productos'           => count($classified['all']),
            'valor_inventario'    => round($valorInventario, 2),
            'capital_inmovilizado'=> round($classified['capital'], 2),
            'sobrestock'          => count($classified['overstock']),
            'quiebre'             => count($classified['stockout']),
            'stock_muerto'        => count($classified['dead']),
            'baja_rotacion'       => count($classified['low']),
            'venta_mensual_en_riesgo' => $ventaEnRiesgo,
        ];

        // Veredicto IA (contexto controlado) con respaldo determinístico.
        $verdict = $this->narrate(
            'el asesor de inventario de una botica peruana',
            ['kpis' => $kpis, 'acciones' => array_map(fn ($a) => $a['title'] . ' (S/ ' . $a['impact'] . ')', $actions)],
            'resume en 2 o 3 oraciones el estado del inventario y la acción más urgente.'
        ) ?? $this->fallbackVerdict($kpis, $actions);

        return response()->json([
            'kpis' => $kpis,
            'impact' => [
                'total'  => round($classified['capital'] + $ventaEnRiesgo, 2),
                'detail' => 'Capital inmovilizado + venta mensual en riesgo por quiebres.',
            ],
            'actions' => $actions,
            'verdict' => $verdict,
            'ai' => $verdict !== $this->fallbackVerdict($kpis, $actions),
            'top' => [
                'sobrestock'   => array_slice($classified['overstock'], 0, 8),
                'quiebre'      => array_slice($classified['stockout'], 0, 8),
                'stock_muerto' => array_slice($classified['dead'], 0, 8),
                'baja_rotacion'=> array_slice($classified['low'], 0, 8),
            ],
        ]);
    }

    private function fallbackVerdict(array $kpis, array $actions): string
    {
        if (empty($actions)) {
            return 'Tu inventario está saludable: sin capital inmovilizado relevante ni quiebres. Mantén la reposición al ritmo actual.';
        }
        $a = $actions[0];
        return 'Tienes S/ ' . number_format($kpis['capital_inmovilizado'], 2) . ' inmovilizados en inventario que no rota. Acción más urgente: ' . mb_strtolower($a['title']) . ' — ' . $a['impact_label'] . ' S/ ' . number_format($a['impact'], 2) . '.';
    }

    /** Lista completa de un estado: overstock | stockout | dead | low. */
    public function items(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, 'Guardián de Inventario')) return $g;

        $type = $request->query('type', 'overstock');
        $map = ['overstock' => 'overstock', 'stockout' => 'stockout', 'dead' => 'dead', 'low' => 'low'];
        $key = $map[$type] ?? 'overstock';

        $classified = $this->classify($this->metrics());

        return response()->json([
            'type'  => $type,
            'items' => array_slice($classified[$key], 0, 300),
        ]);
    }

    // ── Cálculo ───────────────────────────────────────────────────────────────

    /** Métricas por producto: stock, costo, ventas (all/90d) y última venta. */
    private function metrics(): array
    {
        $cid = $this->companyId();
        $d90 = Carbon::now()->subDays(90);

        return DB::select(
            "SELECT p.id, p.name,
                    COALESCE(c.name, 'Sin categoría') AS category,
                    COALESCE(p.stock,0) AS stock,
                    COALESCE(p.min_stock,0) AS min_stock,
                    COALESCE(p.cost,0) AS cost,
                    COALESCE(p.price,0) AS price,
                    COALESCE(agg.qty_all,0) AS qty_all,
                    COALESCE(agg.qty_90,0) AS qty_90,
                    agg.last_sold_at
             FROM products p
             LEFT JOIN categories c ON c.id = p.category_id
             LEFT JOIN (
                SELECT si.product_id,
                       SUM(si.qty) AS qty_all,
                       SUM(si.qty) FILTER (WHERE s.created_at >= ?) AS qty_90,
                       MAX(s.created_at) AS last_sold_at
                FROM sale_items si JOIN sales s ON s.id = si.sale_id
                WHERE si.company_id = ? AND {$this->notVoid('s')}
                GROUP BY si.product_id
             ) agg ON agg.product_id = p.id
             WHERE p.company_id = ?
               AND COALESCE(lower(p.status),'ok') NOT IN ('inactivo','inactive','eliminado','deleted')
               AND {$this->notService('p')}",
            [$d90, $cid, $cid]
        );
    }

    private function classify(array $rows): array
    {
        $overstock = $stockout = $dead = $low = [];
        $capital = 0.0;
        $now = Carbon::now();

        foreach ($rows as $r) {
            $stock = (float) $r->stock;
            $cost = (float) $r->cost;
            $minStock = (float) $r->min_stock;
            $qty90 = (float) $r->qty_90;
            $qtyAll = (float) $r->qty_all;
            $monthly = $qty90 / 3.0;
            $coverage = $monthly > 0 ? $stock / $monthly : null;
            $daysSince = $r->last_sold_at ? (int) $now->diffInDays(Carbon::parse($r->last_sold_at), true) : null;

            $item = [
                'id'              => (int) $r->id,
                'name'            => $r->name,
                'category'        => $r->category,
                'stock'           => $stock,
                'min_stock'       => $minStock,
                'venta_mensual'   => round($monthly, 2),
                'cobertura_meses' => $coverage !== null ? round($coverage, 1) : null,
                'dias_sin_venta'  => $daysSince,
                'capital'         => round($stock * $cost, 2),
                'price'           => (float) $r->price,
            ];

            // Quiebre: stock <= mínimo (con mínimo definido).
            if ($minStock > 0 && $stock <= $minStock) {
                $item['severity'] = $stock <= 0 ? 'alta' : 'media';
                $stockout[] = $item;
            }

            // Stock muerto / sobrestock / baja rotación (necesitan stock > 0).
            if ($stock > 0 && $qtyAll == 0) {
                $item['reason'] = 'nunca_vendido';
                $dead[] = $item;
                $capital += $stock * $cost;
            } elseif ($stock > 0 && $daysSince !== null && $daysSince > self::DEAD_STOCK_DAYS) {
                $item['reason'] = 'sin_venta_' . ($daysSince > 180 ? '180' : '90');
                $dead[] = $item;
                $capital += $stock * $cost;
            } elseif ($stock > 0 && $coverage !== null && $coverage > self::OVERSTOCK_MONTHS) {
                $item['severity'] = $coverage >= 12 ? 'alta' : 'media';
                $overstock[] = $item;
                $capital += max(0, $stock - $monthly * self::LOW_ROTATION_MONTHS) * $cost;
            } elseif ($stock > 0 && $coverage !== null && $coverage > self::LOW_ROTATION_MONTHS) {
                $item['severity'] = 'baja';
                $low[] = $item;
            }
        }

        usort($overstock, fn ($a, $b) => $b['capital'] <=> $a['capital']);
        usort($dead, fn ($a, $b) => $b['capital'] <=> $a['capital']);
        usort($low, fn ($a, $b) => $b['capital'] <=> $a['capital']);
        usort($stockout, fn ($a, $b) => $a['stock'] <=> $b['stock']);

        return [
            'all' => $rows, 'overstock' => $overstock, 'stockout' => $stockout,
            'dead' => $dead, 'low' => $low, 'capital' => $capital,
        ];
    }
}
