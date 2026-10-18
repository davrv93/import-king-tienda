<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * ProfitabilityController — microapp "Rentabilidad y Portafolio" (profitability).
 *
 * Rentabilidad por producto, categoría y proveedor; utilidad bruta, margen,
 * GMROI y detección de "estrella falsa" (vende mucho, margen bajo) y candidatos
 * a retiro. Determinístico, gated y tenant-scoped. La utilidad usa el costo
 * actual del producto (si.qty × products.cost), igual que Analítica 360.
 */
class ProfitabilityController extends Controller
{
    /**
     * Blindaje de rol (refactor de roles). Rentabilidad (costo/margen/utilidad): SOLO gerencial (admin/contador).
     * El middleware `role` corre tras OAuth/Tenant, con el usuario ya fijado.
     */
    public function __construct()
    {
        $this->middleware('role:admin,contador');
    }

    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG = 'profitability';

    /**
     * Oportunidades de margen accionables, cuantificadas en S/ por mes:
     *  1) Productos que rotan con margen < 15%: subir precio hacia margen 25%
     *     (con tope de +15% de alza para ser realista) → ganancia mensual.
     *  2) Productos vendidos EN PÉRDIDA: corregir precio o retirar → deja de
     *     perderse esa plata cada mes.
     */
    public function opportunities(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, 'Rentabilidad y Portafolio')) return $g;
        $cid = $this->companyId();
        $d90 = Carbon::now()->subDays(90);

        $rows = DB::select(
            "SELECT p.id, p.name, COALESCE(p.price,0) AS price, COALESCE(p.cost,0) AS cost,
                    COALESCE(SUM(si.qty),0) AS qty_90,
                    COALESCE(SUM(si.total),0) AS revenue,
                    COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0) AS cogs
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             JOIN products p ON p.id = si.product_id
             WHERE si.company_id = ? AND s.created_at >= ? AND {$this->notVoid('s')}
               AND {$this->notService('p')}
               AND COALESCE(p.cost,0) > 0 AND COALESCE(p.price,0) > 0
             GROUP BY p.id, p.name, p.price, p.cost
             HAVING COALESCE(SUM(si.qty),0) > 0",
            [$cid, $d90]
        );

        $priceItems = [];
        $lossItems = [];
        $gainPrice = 0.0;
        $gainLoss = 0.0;

        foreach ($rows as $r) {
            $revenue = (float) $r->revenue;
            $cogs = (float) $r->cogs;
            if ($revenue <= 0) continue;
            $margin = ($revenue - $cogs) / $revenue;              // margen real de venta
            $qtyMonth = (float) $r->qty_90 / 3.0;
            $price = (float) $r->price;
            $cost = (float) $r->cost;

            if ($margin < 0) {
                // Se vende en pérdida: dejar de perder = utilidad negativa mensual.
                $monthlyLoss = round((($cogs - $revenue) / 3.0), 2);
                if ($monthlyLoss < 1) continue;
                $minPrice = round($cost * 1.15, 2);
                // Margen tan negativo (< -100%) casi siempre es un ERROR DE DATO:
                // costo registrado por caja/blíster y precio por unidad (§15
                // calidad de datos). Se marca para verificar antes de subir precio.
                $suspectCost = $margin < -1.0;
                $lossItems[] = [
                    'id' => (int) $r->id, 'name' => $r->name,
                    'precio_actual' => round($price, 2),
                    'costo' => round($cost, 2),
                    'precio_minimo' => $minPrice,
                    'venta_mensual' => round($qtyMonth, 1),
                    'margen_pct' => round($margin * 100, 1),
                    'ganancia_mensual' => $monthlyLoss,
                    'posible_error_costo' => $suspectCost,
                    'explica' => $suspectCost
                        ? 'Vendes a S/ ' . number_format($price, 2) . ' con costo registrado de S/ ' . number_format($cost, 2) . '. Un margen así de negativo suele ser costo por CAJA con precio por UNIDAD: verifica el costo primero.'
                        : 'Vendes a S/ ' . number_format($price, 2) . ' pero te cuesta S/ ' . number_format($cost, 2) . ': pierdes S/ ' . number_format(max(0, $cost - $price), 2) . ' por unidad.',
                    'accion' => $suspectCost
                        ? 'Verifica el costo en el catálogo; si el costo es real, sube el precio a mínimo S/ ' . number_format($minPrice, 2) . ' o retíralo.'
                        : 'Sube el precio a mínimo S/ ' . number_format($minPrice, 2) . ' (costo +15%) o retíralo. Con eso pasas de perder a ganar ~13% por venta.',
                ];
                $gainLoss += $monthlyLoss;
            } elseif ($margin < 0.15) {
                // Margen flaco: subir precio hacia 25%, tope +15% de alza.
                $target = $cost / 0.75;                            // precio para margen 25%
                $newPrice = min($target, $price * 1.15);
                $delta = $newPrice - $price;
                if ($delta <= 0.01) continue;
                $monthlyGain = round($delta * $qtyMonth, 2);
                if ($monthlyGain < 1) continue;
                $newMargin = $newPrice > 0 ? round(($newPrice - $cost) / $newPrice * 100, 1) : null;
                $priceItems[] = [
                    'id' => (int) $r->id, 'name' => $r->name,
                    'precio_actual' => round($price, 2),
                    'precio_sugerido' => round($newPrice, 2),
                    'costo' => round($cost, 2),
                    'venta_mensual' => round($qtyMonth, 1),
                    'margen_pct' => round($margin * 100, 1),
                    'margen_nuevo_pct' => $newMargin,
                    'ganancia_mensual' => $monthlyGain,
                    'explica' => 'Cuesta S/ ' . number_format($cost, 2) . ' y lo vendes a S/ ' . number_format($price, 2) . ' (margen ' . round($margin * 100, 1) . '%). A S/ ' . number_format($newPrice, 2) . ' el margen sube a ' . $newMargin . '% y, con tu venta real de ' . round($qtyMonth, 1) . ' unid./mes, ganas S/ ' . number_format($monthlyGain, 2) . ' más al mes.',
                ];
                $gainPrice += $monthlyGain;
            }
        }

        usort($priceItems, fn ($a, $b) => $b['ganancia_mensual'] <=> $a['ganancia_mensual']);
        usort($lossItems, fn ($a, $b) => $b['ganancia_mensual'] <=> $a['ganancia_mensual']);
        $total = round($gainPrice + $gainLoss, 2);

        $kpis = [
            'ganancia_mensual_total' => $total,
            'por_ajuste_precio'      => round($gainPrice, 2),
            'por_corregir_perdidas'  => round($gainLoss, 2),
            'productos_ajuste'       => count($priceItems),
            'productos_perdida'      => count($lossItems),
        ];

        $fallback = $total > 0
            ? 'Identifiqué S/ ' . number_format($total, 2) . ' de utilidad adicional POR MES: S/ ' . number_format($gainPrice, 2) . ' ajustando el precio de ' . count($priceItems) . ' productos con margen flaco (alzas ≤15%) y S/ ' . number_format($gainLoss, 2) . ' corrigiendo ' . count($lossItems) . ' productos que hoy se venden en pérdida. Empieza por los primeros de cada lista.'
            : 'No encontré oportunidades de margen relevantes: tus precios están bien calibrados frente a tus costos.';
        $verdict = $this->narrate(
            'el asesor de precios de una perfumería peruana',
            ['kpis' => $kpis, 'top_ajustes' => array_slice(array_map(fn ($i) => $i['name'] . ': S/' . $i['precio_actual'] . '→S/' . $i['precio_sugerido'] . ' (+S/' . $i['ganancia_mensual'] . '/mes)', $priceItems), 0, 3)],
            'resume en 2 o 3 oraciones cuánta utilidad mensual adicional puede capturar y cómo, sin exagerar.'
        ) ?? $fallback;

        return response()->json([
            'kpis'    => $kpis,
            'impact'  => ['total' => $total, 'detail' => 'Utilidad adicional estimada por mes con ajustes de precio y corrección de pérdidas.'],
            'verdict' => $verdict,
            'ai'      => $verdict !== $fallback,
            'price_adjustments' => array_slice($priceItems, 0, 30),
            'loss_products'     => array_slice($lossItems, 0, 30),
            'method'  => 'Sobre las ventas de los últimos 90 días. Ajuste de precio: llevar el margen hacia 25% con alza máxima de 15% (precio sugerido × venta mensual real). En pérdida: costo actual mayor que el precio de venta.',
        ]);
    }

    public function overview(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, 'Rentabilidad y Portafolio')) return $g;
        $cid = $this->companyId();
        [$from, $to, $months, $desdeLima, $hastaLima] = $this->range($request);

        $t = DB::selectOne(
            "SELECT COALESCE(SUM(si.total),0) AS revenue,
                    COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0) AS cogs
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             LEFT JOIN products p ON p.id = si.product_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}",
            [$cid, $from, $to]
        );
        $revenue = (float) $t->revenue;
        $cogs = (float) $t->cogs;
        $utilidad = $revenue - $cogs;

        $inv = DB::selectOne(
            "SELECT COALESCE(SUM(GREATEST(COALESCE(p.stock,0),0) * COALESCE(p.cost,0)),0) AS valor
             FROM products p WHERE p.company_id = ? AND {$this->notService('p')}",
            [$cid]
        );
        $valorInv = (float) $inv->valor;

        // GMROI anualizado (utilidad bruta / inventario promedio, snapshot actual).
        $factor = $months > 0 ? 12.0 / $months : 1.0;
        $gmroi = $valorInv > 0 ? ($utilidad * $factor) / $valorInv : 0;

        return response()->json([
            'period' => ['months' => round($months, 2), 'from' => $desdeLima->toDateString(), 'to' => $hastaLima->toDateString()],
            'kpis'   => [
                'ingreso'         => round($revenue, 2),
                'costo'           => round($cogs, 2),
                'utilidad_bruta'  => round($utilidad, 2),
                'margen_pct'      => $revenue > 0 ? round($utilidad / $revenue * 100, 1) : 0,
                'valor_inventario'=> round($valorInv, 2),
                'gmroi'           => round($gmroi, 2),
            ],
        ]);
    }

    /** Rentabilidad por producto + estrella falsa + candidatos a retiro. */
    public function byProduct(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, 'Rentabilidad y Portafolio')) return $g;
        $cid = $this->companyId();
        [$from, $to] = $this->range($request);
        $limit = max(10, min(200, (int) $request->query('limit', 50)));

        $rows = DB::select(
            "SELECT p.id, p.name,
                    COALESCE(SUM(si.qty),0) AS unidades,
                    COALESCE(SUM(si.total),0) AS revenue,
                    COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0) AS cogs
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             JOIN products p ON p.id = si.product_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
             GROUP BY p.id, p.name
             ORDER BY (COALESCE(SUM(si.total),0) - COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0)) DESC
             LIMIT {$limit}",
            [$cid, $from, $to]
        );

        $items = array_map(function ($r) {
            $revenue = (float) $r->revenue;
            $cogs = (float) $r->cogs;
            $utilidad = $revenue - $cogs;
            $margen = $revenue > 0 ? round($utilidad / $revenue * 100, 1) : null;
            $flag = null;
            if ($margen !== null) {
                if ($margen < 0) $flag = 'perdida';
                elseif ($margen < 15) $flag = 'estrella_falsa';
                elseif ($margen >= 30) $flag = 'estrella';
            }
            return [
                'id'         => (int) $r->id,
                'name'       => $r->name,
                'unidades'   => round((float) $r->unidades, 2),
                'revenue'    => round($revenue, 2),
                'utilidad'   => round($utilidad, 2),
                'margen_pct' => $margen,
                'flag'       => $flag,
            ];
        }, $rows);

        return response()->json(['products' => $items]);
    }

    /** Rentabilidad por categoría. */
    public function byCategory(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, 'Rentabilidad y Portafolio')) return $g;
        $cid = $this->companyId();
        [$from, $to] = $this->range($request);

        $rows = DB::select(
            "SELECT COALESCE(c.name,'Sin categoría') AS category,
                    COALESCE(SUM(si.total),0) AS revenue,
                    COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0) AS cogs
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             LEFT JOIN products p ON p.id = si.product_id
             LEFT JOIN categories c ON c.id = p.category_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
             GROUP BY category
             ORDER BY (COALESCE(SUM(si.total),0) - COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0)) DESC",
            [$cid, $from, $to]
        );

        return response()->json(['categories' => array_map(fn ($r) => $this->packDim($r->category, (float) $r->revenue, (float) $r->cogs), $rows)]);
    }

    /** Rentabilidad por proveedor (si el catálogo asocia proveedor al producto). */
    public function byProvider(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, 'Rentabilidad y Portafolio')) return $g;
        $cid = $this->companyId();
        [$from, $to] = $this->range($request);

        if (! Schema::hasTable('providers') || ! Schema::hasColumn('products', 'provider_id')) {
            return response()->json(['providers' => [], 'note' => 'El catálogo no asocia proveedor a los productos.']);
        }

        $rows = DB::select(
            "SELECT COALESCE(pr.name,'Sin proveedor') AS provider,
                    COALESCE(SUM(si.total),0) AS revenue,
                    COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0) AS cogs
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             LEFT JOIN products p ON p.id = si.product_id
             LEFT JOIN providers pr ON pr.id = p.provider_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
             GROUP BY provider
             ORDER BY (COALESCE(SUM(si.total),0) - COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0)) DESC",
            [$cid, $from, $to]
        );

        return response()->json(['providers' => array_map(fn ($r) => $this->packDim($r->provider, (float) $r->revenue, (float) $r->cogs), $rows)]);
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private function packDim(string $label, float $revenue, float $cogs): array
    {
        $utilidad = $revenue - $cogs;
        return [
            'label'      => $label,
            'revenue'    => round($revenue, 2),
            'utilidad'   => round($utilidad, 2),
            'margen_pct' => $revenue > 0 ? round($utilidad / $revenue * 100, 1) : null,
        ];
    }

    /**
     * Periodo pedido: `periodo` = hoy · ayer · semana · 7d · mes · mes_pasado · 30d ·
     * 3m · 6m · 12m · 24m, o el histórico `months` (número de meses hacia atrás).
     *
     * Los cortes de día van en hora de Lima, que es la zona de la app
     * (config app.timezone): las ventas se guardan con esa hora, así que el
     * rango se consulta tal cual, sin pasarlo a UTC (eso corría «hoy» 5 horas).
     *
     * @return array{0: Carbon, 1: Carbon, 2: float, 3: Carbon, 4: Carbon}
     *   desde, hasta (para la consulta), meses que abarca (para anualizar), desde y hasta (para mostrarlos)
     */
    private function range(Request $request): array
    {
        $ahora = Carbon::now('America/Lima');
        $p = (string) $request->query('periodo', '');
        [$from, $to] = match ($p) {
            'hoy'        => [$ahora->copy()->startOfDay(), $ahora->copy()],
            'ayer'       => [$ahora->copy()->subDay()->startOfDay(), $ahora->copy()->subDay()->endOfDay()],
            'semana'     => [$ahora->copy()->startOfWeek(Carbon::MONDAY), $ahora->copy()],
            '7d'         => [$ahora->copy()->subDays(6)->startOfDay(), $ahora->copy()],
            'mes'        => [$ahora->copy()->startOfMonth(), $ahora->copy()],
            'mes_pasado' => [$ahora->copy()->subMonthNoOverflow()->startOfMonth(), $ahora->copy()->subMonthNoOverflow()->endOfMonth()],
            '30d'        => [$ahora->copy()->subDays(29)->startOfDay(), $ahora->copy()],
            '3m', '6m', '12m', '24m' => [$ahora->copy()->subMonthsNoOverflow((int) $p), $ahora->copy()],
            default      => [null, null],
        };
        if ($from === null) {
            $meses = max(1, min(36, (int) $request->query('months', 12)));
            [$from, $to] = [$ahora->copy()->subMonthsNoOverflow($meses), $ahora->copy()];
        }
        $months = max(1, $from->diffInSeconds($to)) / (86400 * 30.4375);
        $zona = config('app.timezone') ?: 'UTC';
        return [$from->copy()->setTimezone($zona), $to->copy()->setTimezone($zona), $months, $from, $to];
    }
}
