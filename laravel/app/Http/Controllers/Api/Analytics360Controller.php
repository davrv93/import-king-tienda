<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\MicroAppInstallation;
use App\Support\ProductoVigente;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Analytics360Controller — microapp APP-02 "Analítica 360 y Diagnóstico".
 *
 * Diagnóstico del negocio calculado 100% sobre PostgreSQL transaccional
 * (ventas, ítems, productos, lotes, compras). Fiel al principio del doc:
 * "PostgreSQL calcula, las reglas detectan, React presenta". DuckDB/Parquet
 * queda como optimización futura para históricos muy grandes; no es necesario
 * para el MVP.
 *
 * Todo va tenant-scoped por company_id (el tenant lo resuelve el middleware) y
 * gated por instalación: si la empresa no tiene la app instalada+activa en el
 * MicroHub, responde 403 (defensa en profundidad, además del gate del front).
 */
class Analytics360Controller extends Controller
{
    private const SLUG = 'analytics-360';

    // Estados de venta que NO cuentan (anulaciones), igual que ReportController.
    private const VOID_STATUSES = ['cancelado', 'cancelada', 'anulado', 'anulada', 'void', 'cancelled'];

    private const OVERSTOCK_MONTHS = 6;   // cobertura > 6 meses = sobrestock
    private const LOW_ROTATION_MONTHS = 3; // 3–6 meses = baja rotación
    private const DEAD_STOCK_DAYS = 90;   // sin venta > 90 días = stock muerto
    private const EXPIRY_HORIZON_DAYS = 90;

    // ── Endpoints ───────────────────────────────────────────────────────────────

    public function dashboard(Request $request)
    {
        if ($guard = $this->guard()) return $guard;
        $cid = $this->companyId();

        $months = max(1, min(36, (int) $request->query('months', 12)));
        $to = Carbon::now();
        $from = (clone $to)->subMonthsNoOverflow($months);

        // Ventas y tickets del periodo.
        $sales = DB::selectOne(
            "SELECT COALESCE(SUM(s.total),0) AS ventas, COUNT(*) AS tickets
             FROM sales s
             WHERE s.company_id = ? AND s.created_at BETWEEN ? AND ?
               AND COALESCE(lower(s.status),'') NOT IN ('" . implode("','", self::VOID_STATUSES) . "')",
            [$cid, $from, $to]
        );

        // Unidades, ingreso por ítems y COGS.
        //
        // FIX (costo del LOTE, no de la ficha): esto usaba `p.cost`, que en
        // muchas boticas está cargado POR CAJA mientras el lote guarda el costo
        // de la unidad de venta — hasta 34× de diferencia. El resultado eran
        // márgenes inflados en toda la analítica. El costo correcto sale de
        // sale_items.product_lot_id → product_lots.cost; `p.cost` queda solo
        // como caída EXPLÍCITA para las líneas que no tienen lote enlazado, y
        // el endpoint declara cuántas fueron en `cost_source`.
        $items = DB::selectOne(
            "SELECT COALESCE(SUM(si.qty),0) AS unidades,
                    COALESCE(SUM(si.total),0) AS revenue,
                    COALESCE(SUM(si.qty * COALESCE(NULLIF(pl.cost, 0), p.cost, 0)),0) AS cogs,
                    COUNT(*) AS items_total,
                    COUNT(*) FILTER (WHERE si.product_lot_id IS NOT NULL AND COALESCE(pl.cost,0) > 0) AS items_lot
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             LEFT JOIN products p ON p.id = si.product_id
             LEFT JOIN product_lots pl ON pl.id = si.product_lot_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ?
               AND COALESCE(lower(s.status),'') NOT IN ('" . implode("','", self::VOID_STATUSES) . "')",
            [$cid, $from, $to]
        );

        $ventas = (float) $sales->ventas;
        $tickets = (int) $sales->tickets;
        $unidades = (float) $items->unidades;
        $revenue = (float) $items->revenue;
        $cogs = (float) $items->cogs;
        $utilidad = $revenue - $cogs;
        $margen = $revenue > 0 ? ($utilidad / $revenue) * 100 : 0;
        $ticketProm = $tickets > 0 ? $ventas / $tickets : 0;

        // Inventario (snapshot actual).
        $inv = DB::selectOne(
            "SELECT COALESCE(SUM(GREATEST(COALESCE(p.stock,0),0) * COALESCE(p.cost,0)),0) AS valor
             FROM products p WHERE p.company_id = ? AND {$this->notServiceSql('p')}",
            [$cid]
        );
        $valorInventario = (float) $inv->valor;

        // Compras del periodo.
        $compras = 0.0;
        if (Schema::hasTable('purchase_orders')) {
            $po = DB::selectOne(
                "SELECT COALESCE(SUM(po.total),0) AS compras FROM purchase_orders po
                 WHERE po.company_id = ? AND po.created_at BETWEEN ? AND ?
                   AND COALESCE(lower(po.status),'') NOT IN ('cancelado','cancelada','anulado','anulada','cancelled')",
                [$cid, $from, $to]
            );
            $compras = (float) $po->compras;
        }

        // Crecimiento mensual e interanual (mes completo anterior).
        $growth = $this->growth($cid);

        // Ratios de eficiencia (aproximados: costo actual + inventario snapshot).
        $factorAnual = $months > 0 ? 12.0 / $months : 1.0;
        $cogsAnual = $cogs * $factorAnual;
        $utilidadAnual = $utilidad * $factorAnual;
        $rotacion = $valorInventario > 0 ? $cogsAnual / $valorInventario : 0;
        $diasInventario = $rotacion > 0 ? 365 / $rotacion : null;
        $gmroi = $valorInventario > 0 ? $utilidadAnual / $valorInventario : 0;

        // Hallazgos: contar por categoría + capital inmovilizado.
        $metrics = $this->productMetrics($cid);
        $classified = $this->classify($metrics);
        $expiry = $this->expiryRisk($cid, $metrics);
        $quiebre = $this->stockoutCount($cid);

        $counts = [
            'sobrestock'       => count($classified['overstock']),
            'stock_muerto'     => count($classified['dead_stock']),
            'baja_rotacion'    => count($classified['low_rotation']),
            'productos_fuertes'=> count($classified['strong']),
            'estrella_falsa'   => count($classified['false_star']),
            'riesgo_vencimiento' => count($expiry),
            'riesgo_quiebre'   => $quiebre,
        ];

        $kpis = [
            'ventas_total'        => round($ventas, 2),
            'utilidad_bruta'      => round($utilidad, 2),
            'margen_bruto_pct'    => round($margen, 1),
            'tickets'             => $tickets,
            'ticket_promedio'     => round($ticketProm, 2),
            'unidades_vendidas'   => round($unidades, 2),
            'crecimiento_mensual_pct'    => $growth['mensual'],
            'crecimiento_interanual_pct' => $growth['interanual'],
            'valor_inventario'    => round($valorInventario, 2),
            'capital_inmovilizado'=> round($classified['capital_inmovilizado'], 2),
            'compras_total'       => round($compras, 2),
            'relacion_compras_ventas_pct' => $ventas > 0 ? round($compras / $ventas * 100, 1) : 0,
            'rotacion'            => round($rotacion, 2),
            'dias_inventario'     => $diasInventario !== null ? round($diasInventario, 0) : null,
            'gmroi'               => round($gmroi, 2),
            'productos_activos'   => count($metrics),
        ];

        // De dónde salió el costo de ventas: cuántas líneas traían el lote
        // enlazado (costo fiable) y cuántas cayeron a `products.cost`. Sin
        // esto, un margen calculado mayormente con la ficha se lee como si
        // fuera exacto.
        $itemsTotal = (int) ($items->items_total ?? 0);
        $itemsLot = (int) ($items->items_lot ?? 0);
        $costSource = [
            'basis'          => 'sale_items.product_lot_id → product_lots.cost',
            'fallback'       => 'products.cost',
            'items'          => $itemsTotal,
            'items_with_lot' => $itemsLot,
            'items_fallback' => max(0, $itemsTotal - $itemsLot),
            'pct_with_lot'   => $itemsTotal > 0 ? round($itemsLot / $itemsTotal * 100, 1) : null,
        ];

        return response()->json([
            'period'  => ['months' => $months, 'from' => $from->toDateString(), 'to' => $to->toDateString()],
            'kpis'    => $kpis,
            'cost_source' => $costSource,
            'findings_summary' => $counts,
            'summary' => $this->narrative($kpis, $counts),
        ]);
    }

    public function findings(Request $request)
    {
        if ($guard = $this->guard()) return $guard;
        $cid = $this->companyId();

        $metrics = $this->productMetrics($cid);
        $classified = $this->classify($metrics);
        $expiry = $this->expiryRisk($cid, $metrics);

        // Empaquetar por grupo, ordenado por impacto y con tope por grupo.
        $groups = [
            'sobrestock'         => $this->packOverstock($classified['overstock']),
            'stock_muerto'       => $this->packDeadStock($classified['dead_stock']),
            'baja_rotacion'      => $this->packLowRotation($classified['low_rotation']),
            'riesgo_vencimiento' => $expiry,
            'productos_fuertes'  => $this->packStrong($classified['strong']),
            'estrella_falsa'     => $this->packFalseStar($classified['false_star']),
        ];

        $total = array_sum(array_map('count', $groups));

        return response()->json([
            'total'  => $total,
            'groups' => $groups,
        ]);
    }

    public function salesTrend(Request $request)
    {
        if ($guard = $this->guard()) return $guard;
        $cid = $this->companyId();

        $months = max(3, min(36, (int) $request->query('months', 12)));
        $from = Carbon::now()->subMonthsNoOverflow($months)->startOfMonth();
        $to = Carbon::now();

        $rows = DB::select(
            "SELECT to_char(s.created_at, 'YYYY-MM') AS ym,
                    COALESCE(SUM(s.total),0) AS total,
                    COUNT(*) AS tickets
             FROM sales s
             WHERE s.company_id = ? AND s.created_at BETWEEN ? AND ?
               AND COALESCE(lower(s.status),'') NOT IN ('" . implode("','", self::VOID_STATUSES) . "')
             GROUP BY ym ORDER BY ym",
            [$cid, $from, $to]
        );

        // Unidades por mes (join con ítems).
        $unitRows = DB::select(
            "SELECT to_char(s.created_at, 'YYYY-MM') AS ym, COALESCE(SUM(si.qty),0) AS unidades
             FROM sale_items si JOIN sales s ON s.id = si.sale_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ?
               AND COALESCE(lower(s.status),'') NOT IN ('" . implode("','", self::VOID_STATUSES) . "')
             GROUP BY ym",
            [$cid, $from, $to]
        );
        $units = [];
        foreach ($unitRows as $u) $units[$u->ym] = (float) $u->unidades;

        $series = array_map(fn ($r) => [
            'month'    => $r->ym,
            'total'    => round((float) $r->total, 2),
            'tickets'  => (int) $r->tickets,
            'unidades' => $units[$r->ym] ?? 0,
        ], $rows);

        return response()->json(['series' => $series]);
    }

    public function abcXyz(Request $request)
    {
        if ($guard = $this->guard()) return $guard;
        $cid = $this->companyId();

        $metrics = $this->productMetrics($cid);

        // ── ABC por ingreso acumulado ──
        $withRevenue = array_filter($metrics, fn ($m) => (float) $m->revenue_all > 0);
        usort($withRevenue, fn ($a, $b) => (float) $b->revenue_all <=> (float) $a->revenue_all);
        $totalRev = array_sum(array_map(fn ($m) => (float) $m->revenue_all, $withRevenue));

        $abc = [];
        $cum = 0.0;
        foreach ($withRevenue as $m) {
            $cum += (float) $m->revenue_all;
            $ratio = $totalRev > 0 ? $cum / $totalRev : 1;
            $abc[$m->id] = $ratio <= 0.80 ? 'A' : ($ratio <= 0.95 ? 'B' : 'C');
        }

        // ── XYZ por variabilidad de demanda mensual (coef. de variación) ──
        $xyz = $this->xyzClassification($cid);

        // Matriz 3x3 + productos por celda (top por ingreso, para el modal).
        $matrix = [];
        $cells = [];
        foreach (['A', 'B', 'C'] as $a) {
            foreach (['X', 'Y', 'Z'] as $x) { $matrix[$a . $x] = 0; $cells[$a . $x] = []; }
        }
        $abcSummary = ['A' => 0, 'B' => 0, 'C' => 0];
        foreach ($metrics as $m) {
            $a = $abc[$m->id] ?? 'C';
            $x = $xyz[$m->id] ?? 'Z';
            $abcSummary[$a]++;
            $cellKey = $a . $x;
            if (isset($matrix[$cellKey])) {
                $matrix[$cellKey]++;
                $revenue = (float) $m->revenue_all;
                $cost = (float) $m->cost;
                $qtyAll = (float) $m->qty_all;
                $cells[$cellKey][] = [
                    'name'       => $m->name,
                    'revenue'    => round($revenue, 2),
                    'unidades'   => round($qtyAll, 1),
                    'stock'      => (float) $m->stock,
                    'margen_pct' => $revenue > 0 ? round(($revenue - $qtyAll * $cost) / $revenue * 100, 1) : null,
                ];
            }
        }
        foreach ($cells as $kk => $list) {
            usort($list, fn ($p, $q) => $q['revenue'] <=> $p['revenue']);
            $cells[$kk] = array_slice($list, 0, 15);
        }

        return response()->json([
            'abc_summary' => $abcSummary,
            'matrix'      => $matrix,
            'cells'       => $cells,
            'legend'      => [
                'A' => 'Alta contribución al ingreso (≈80%)',
                'B' => 'Contribución media (≈15%)',
                'C' => 'Baja contribución (≈5%)',
                'X' => 'Demanda estable',
                'Y' => 'Demanda variable',
                'Z' => 'Demanda irregular',
            ],
        ]);
    }

    // ── Cálculo base ─────────────────────────────────────────────────────────────

    /** Métricas por producto: stock, costo, precio y ventas (all/90d/30d). */
    private function productMetrics(int $cid): array
    {
        $d90 = Carbon::now()->subDays(90);
        $d30 = Carbon::now()->subDays(30);

        return DB::select(
            "SELECT p.id, p.name,
                    COALESCE(c.name, 'Sin categoría') AS category,
                    COALESCE(p.stock,0) AS stock,
                    COALESCE(p.min_stock,0) AS min_stock,
                    COALESCE(p.cost,0) AS cost,
                    COALESCE(p.price,0) AS price,
                    COALESCE(agg.qty_all,0) AS qty_all,
                    COALESCE(agg.qty_90,0) AS qty_90,
                    COALESCE(agg.qty_30,0) AS qty_30,
                    COALESCE(agg.revenue_all,0) AS revenue_all,
                    agg.last_sold_at
             FROM products p
             LEFT JOIN categories c ON c.id = p.category_id
             LEFT JOIN (
                SELECT si.product_id,
                       SUM(si.qty) AS qty_all,
                       SUM(si.qty) FILTER (WHERE s.created_at >= ?) AS qty_90,
                       SUM(si.qty) FILTER (WHERE s.created_at >= ?) AS qty_30,
                       SUM(si.total) AS revenue_all,
                       MAX(s.created_at) AS last_sold_at
                FROM sale_items si
                JOIN sales s ON s.id = si.sale_id
                WHERE si.company_id = ?
                  AND COALESCE(lower(s.status),'') NOT IN ('" . implode("','", self::VOID_STATUSES) . "')
                GROUP BY si.product_id
             ) agg ON agg.product_id = p.id
             WHERE p.company_id = ?
               AND COALESCE(lower(p.status),'ok') NOT IN ('inactivo','inactive','eliminado','deleted')
               AND {$this->notServiceSql('p')}",
            [$d90, $d30, $cid, $cid]
        );
    }

    /** Clasifica productos en grupos de hallazgos + capital inmovilizado. */
    private function classify(array $rows): array
    {
        $overstock = $deadStock = $lowRotation = $strong = $falseStar = [];
        $capitalInmovilizado = 0.0;
        $now = Carbon::now();

        foreach ($rows as $r) {
            $stock = (float) $r->stock;
            $cost = (float) $r->cost;
            $qty90 = (float) $r->qty_90;
            $qtyAll = (float) $r->qty_all;
            $revenue = (float) $r->revenue_all;
            $monthly = $qty90 / 3.0; // demanda mensual reciente
            $coverage = $monthly > 0 ? $stock / $monthly : null;
            $daysSince = $r->last_sold_at ? (int) $now->diffInDays(Carbon::parse($r->last_sold_at), true) : null;
            $marginPct = $revenue > 0 ? (($revenue - $qtyAll * $cost) / $revenue) * 100 : null;

            $r->coverage_months = $coverage !== null ? round($coverage, 1) : null;
            $r->monthly_demand = round($monthly, 2);
            $r->days_since_sale = $daysSince;
            $r->margin_pct = $marginPct !== null ? round($marginPct, 1) : null;
            $r->stock_value = round($stock * $cost, 2);

            if ($stock > 0 && $qtyAll == 0) {
                $r->dead_reason = 'nunca_vendido';
                $deadStock[] = $r;
                $capitalInmovilizado += $stock * $cost;
            } elseif ($stock > 0 && $daysSince !== null && $daysSince > self::DEAD_STOCK_DAYS) {
                $r->dead_reason = 'sin_venta_' . ($daysSince > 180 ? '180' : '90');
                $deadStock[] = $r;
                $capitalInmovilizado += $stock * $cost;
            } elseif ($stock > 0 && $coverage !== null && $coverage > self::OVERSTOCK_MONTHS) {
                $overstock[] = $r;
                $capitalInmovilizado += max(0, $stock - $monthly * self::LOW_ROTATION_MONTHS) * $cost;
            } elseif ($stock > 0 && $coverage !== null && $coverage > self::LOW_ROTATION_MONTHS) {
                $lowRotation[] = $r;
            }

            // Fuertes / estrella falsa (por venta reciente).
            if ($qty90 > 0 && $marginPct !== null) {
                if ($marginPct >= 20) {
                    $strong[] = $r;
                } elseif ($marginPct < 10) {
                    $falseStar[] = $r;
                }
            }
        }

        // Orden por relevancia.
        usort($overstock, fn ($a, $b) => $b->stock_value <=> $a->stock_value);
        usort($deadStock, fn ($a, $b) => $b->stock_value <=> $a->stock_value);
        usort($lowRotation, fn ($a, $b) => $b->stock_value <=> $a->stock_value);
        usort($strong, fn ($a, $b) => (float) $b->revenue_all <=> (float) $a->revenue_all);
        usort($falseStar, fn ($a, $b) => (float) $b->qty_90 <=> (float) $a->qty_90);

        return [
            'overstock'   => $overstock,
            'dead_stock'  => $deadStock,
            'low_rotation'=> $lowRotation,
            'strong'      => array_slice($strong, 0, 15),
            'false_star'  => array_slice($falseStar, 0, 15),
            'capital_inmovilizado' => $capitalInmovilizado,
        ];
    }

    /** Riesgo de vencimiento por lote (<= 90 días con stock). */
    private function expiryRisk(int $cid, array $metrics): array
    {
        if (! Schema::hasTable('product_lots')) return [];

        $demandByProduct = [];
        foreach ($metrics as $m) $demandByProduct[$m->id] = (float) $m->qty_90 / 90.0; // diaria

        $limit = Carbon::now()->addDays(self::EXPIRY_HORIZON_DAYS);
        $today = Carbon::now();

        $rows = DB::select(
            "SELECT pl.product_id, p.name AS product_name, pl.lot,
                    COALESCE(pl.expiry, pl.expiry_date) AS exp,
                    COALESCE(pl.qty_available, pl.qty, pl.stock, 0) AS qty,
                    COALESCE(p.cost,0) AS cost
             FROM product_lots pl
             LEFT JOIN products p ON p.id = pl.product_id
             WHERE pl.company_id = ?
               AND COALESCE(pl.qty_available, pl.qty, pl.stock, 0) > 0
               AND COALESCE(pl.expiry, pl.expiry_date) IS NOT NULL
               AND COALESCE(pl.expiry, pl.expiry_date) <= ?
             ORDER BY exp ASC",
            [$cid, $limit]
        );

        $out = [];
        foreach ($rows as $r) {
            $exp = Carbon::parse($r->exp);
            $daysLeft = max(0, (int) $today->diffInDays($exp, false));
            $qty = (float) $r->qty;
            $daily = $demandByProduct[$r->product_id] ?? 0;
            $sellable = $daily * $daysLeft;
            $atRisk = max(0, $qty - $sellable);
            $loss = $atRisk * (float) $r->cost;

            $out[] = [
                'code'        => 'VEN-' . $r->product_id . '-' . preg_replace('/\s+/', '', (string) $r->lot),
                'title'       => $r->product_name ?? 'Producto',
                'severity'    => $daysLeft <= 30 ? 'alta' : ($daysLeft <= 60 ? 'media' : 'baja'),
                'lot'         => $r->lot,
                'expiry'      => $exp->toDateString(),
                'days_left'   => $daysLeft,
                'stock'       => $qty,
                'units_at_risk' => round($atRisk, 1),
                'estimated_loss' => round($loss, 2),
                'recommendation' => $atRisk > 0
                    ? 'Promocionar, trasladar o negociar devolución antes del vencimiento.'
                    : 'Vencimiento cercano; priorizar su venta (FEFO).',
            ];
        }

        usort($out, fn ($a, $b) => $b['estimated_loss'] <=> $a['estimated_loss']);
        return array_slice($out, 0, 60);
    }

    private function stockoutCount(int $cid): int
    {
        return (int) DB::selectOne(
            "SELECT COUNT(*) AS n FROM products p
             WHERE p.company_id = ? AND COALESCE(p.min_stock,0) > 0
               AND COALESCE(p.stock,0) <= COALESCE(p.min_stock,0)
               AND {$this->notServiceSql('p')}",
            [$cid]
        )->n;
    }

    /** XYZ: coeficiente de variación de la demanda mensual (12 meses). */
    private function xyzClassification(int $cid): array
    {
        $from = Carbon::now()->subMonthsNoOverflow(12)->startOfMonth();
        $rows = DB::select(
            "SELECT si.product_id, to_char(s.created_at,'YYYY-MM') AS ym, SUM(si.qty) AS qty
             FROM sale_items si JOIN sales s ON s.id = si.sale_id
             WHERE si.company_id = ? AND s.created_at >= ?
               AND COALESCE(lower(s.status),'') NOT IN ('" . implode("','", self::VOID_STATUSES) . "')
             GROUP BY si.product_id, ym",
            [$cid, $from]
        );

        // Nº de meses del span (para rellenar ceros).
        $span = max(1, (int) Carbon::now()->diffInMonths($from, true) + 1);

        $byProduct = [];
        foreach ($rows as $r) {
            $byProduct[$r->product_id][] = (float) $r->qty;
        }

        $out = [];
        foreach ($byProduct as $pid => $qtys) {
            // Rellenar meses sin venta con 0 hasta completar el span.
            $filled = array_pad($qtys, $span, 0.0);
            $n = count($filled);
            $mean = array_sum($filled) / $n;
            if ($mean <= 0) { $out[$pid] = 'Z'; continue; }
            $var = 0.0;
            foreach ($filled as $q) $var += ($q - $mean) ** 2;
            $cv = sqrt($var / $n) / $mean;
            $out[$pid] = $cv <= 0.5 ? 'X' : ($cv <= 1.0 ? 'Y' : 'Z');
        }
        return $out;
    }

    // ── Empaquetado de hallazgos (forma uniforme para el frontend) ───────────────

    private function packOverstock(array $rows): array
    {
        return array_map(fn ($r) => [
            'code'  => 'SOB-' . $r->id,
            'title' => $r->name,
            'category' => $r->category,
            'severity' => $r->coverage_months >= 12 ? 'alta' : 'media',
            'description' => "Stock de {$r->stock} unidades con venta de {$r->monthly_demand}/mes: "
                . "{$r->coverage_months} meses de cobertura.",
            'evidence' => [
                'stock' => $r->stock, 'venta_mensual' => $r->monthly_demand,
                'cobertura_meses' => $r->coverage_months, 'capital' => $r->stock_value,
            ],
            'recommendation' => 'Frenar compras, promocionar o trasladar excedente.',
            'confidence' => 'alta',
        ], array_slice($rows, 0, 60));
    }

    private function packDeadStock(array $rows): array
    {
        return array_map(fn ($r) => [
            'code'  => 'MUE-' . $r->id,
            'title' => $r->name,
            'category' => $r->category,
            'severity' => $r->dead_reason === 'nunca_vendido' ? 'alta' : 'media',
            'description' => $r->dead_reason === 'nunca_vendido'
                ? "Nunca vendido; {$r->stock} unidades inmovilizadas."
                : "Sin ventas hace {$r->days_since_sale} días; {$r->stock} unidades en stock.",
            'evidence' => [
                'stock' => $r->stock, 'dias_sin_venta' => $r->days_since_sale,
                'capital' => $r->stock_value,
            ],
            'recommendation' => 'Liquidar con descuento, trasladar o retirar del portafolio.',
            'confidence' => 'alta',
        ], array_slice($rows, 0, 60));
    }

    private function packLowRotation(array $rows): array
    {
        return array_map(fn ($r) => [
            'code'  => 'ROT-' . $r->id,
            'title' => $r->name,
            'category' => $r->category,
            'severity' => 'baja',
            'description' => "Cobertura de {$r->coverage_months} meses (venta {$r->monthly_demand}/mes).",
            'evidence' => [
                'stock' => $r->stock, 'venta_mensual' => $r->monthly_demand,
                'cobertura_meses' => $r->coverage_months,
            ],
            'recommendation' => 'Ajustar el próximo pedido a la demanda real.',
            'confidence' => 'media',
        ], array_slice($rows, 0, 60));
    }

    private function packStrong(array $rows): array
    {
        return array_map(fn ($r) => [
            'code'  => 'FUE-' . $r->id,
            'title' => $r->name,
            'category' => $r->category,
            'severity' => 'info',
            'description' => "Venta reciente {$r->monthly_demand}/mes con margen {$r->margin_pct}%.",
            'evidence' => [
                'venta_mensual' => $r->monthly_demand, 'margen_pct' => $r->margin_pct,
                'ingreso' => round((float) $r->revenue_all, 2),
            ],
            'recommendation' => 'Producto fuerte: asegurar disponibilidad y buena ubicación.',
            'confidence' => 'alta',
        ], $rows);
    }

    private function packFalseStar(array $rows): array
    {
        return array_map(fn ($r) => [
            'code'  => 'EST-' . $r->id,
            'title' => $r->name,
            'category' => $r->category,
            'severity' => 'media',
            'description' => "Vende mucho ({$r->monthly_demand}/mes) pero con margen bajo ({$r->margin_pct}%).",
            'evidence' => [
                'venta_mensual' => $r->monthly_demand, 'margen_pct' => $r->margin_pct,
            ],
            'recommendation' => 'Revisar precio/costo o descuentos: aporta rotación pero poca utilidad.',
            'confidence' => 'media',
        ], $rows);
    }

    // ── Crecimiento y narrativa ──────────────────────────────────────────────────

    /** Crecimiento del mes completo anterior vs. su mes previo y vs. año anterior. */
    private function growth(int $cid): array
    {
        $from = Carbon::now()->subMonthsNoOverflow(14)->startOfMonth();
        $rows = DB::select(
            "SELECT to_char(s.created_at,'YYYY-MM') AS ym, COALESCE(SUM(s.total),0) AS total
             FROM sales s WHERE s.company_id = ? AND s.created_at >= ?
               AND COALESCE(lower(s.status),'') NOT IN ('" . implode("','", self::VOID_STATUSES) . "')
             GROUP BY ym",
            [$cid, $from]
        );
        $byMonth = [];
        foreach ($rows as $r) $byMonth[$r->ym] = (float) $r->total;

        $lastFull = Carbon::now()->subMonthsNoOverflow(1);
        $k = fn (Carbon $c) => $c->format('Y-m');
        $cur = $byMonth[$k($lastFull)] ?? 0;
        $prev = $byMonth[$k((clone $lastFull)->subMonthNoOverflow())] ?? 0;
        $prevYear = $byMonth[$k((clone $lastFull)->subYearNoOverflow())] ?? 0;

        $pct = fn ($a, $b) => $b > 0 ? round(($a - $b) / $b * 100, 1) : null;

        return [
            'mensual'    => $pct($cur, $prev),
            'interanual' => $pct($cur, $prevYear),
        ];
    }

    /** Resumen ejecutivo por reglas (sin IA externa; explicable). */
    private function narrative(array $k, array $c): string
    {
        $parts = [];
        $parts[] = sprintf(
            'En el periodo la venta fue S/ %s con utilidad bruta S/ %s (margen %s%%) en %d tickets (ticket promedio S/ %s).',
            number_format($k['ventas_total'], 2), number_format($k['utilidad_bruta'], 2),
            $k['margen_bruto_pct'], $k['tickets'], number_format($k['ticket_promedio'], 2)
        );

        if ($k['crecimiento_mensual_pct'] !== null) {
            $parts[] = $k['crecimiento_mensual_pct'] >= 0
                ? "Las ventas crecieron {$k['crecimiento_mensual_pct']}% respecto al mes anterior."
                : 'Las ventas cayeron ' . abs($k['crecimiento_mensual_pct']) . '% respecto al mes anterior.';
        }

        $parts[] = sprintf(
            'El inventario vale S/ %s, con S/ %s de capital inmovilizado.',
            number_format($k['valor_inventario'], 2), number_format($k['capital_inmovilizado'], 2)
        );

        $alerts = [];
        if ($c['sobrestock'] > 0) $alerts[] = "{$c['sobrestock']} con sobrestock";
        if ($c['stock_muerto'] > 0) $alerts[] = "{$c['stock_muerto']} con stock muerto";
        if ($c['riesgo_vencimiento'] > 0) $alerts[] = "{$c['riesgo_vencimiento']} lotes por vencer";
        if ($c['riesgo_quiebre'] > 0) $alerts[] = "{$c['riesgo_quiebre']} en riesgo de quiebre";
        if ($alerts) $parts[] = 'Requieren atención: ' . implode(', ', $alerts) . '.';

        if ($k['gmroi'] > 0) {
            $parts[] = "GMROI de {$k['gmroi']} y rotación de {$k['rotacion']} veces al año.";
        }

        return implode(' ', $parts);
    }

    // ── Infraestructura ──────────────────────────────────────────────────────────

    /** Excluye servicios/placeholders (stock ficticio enorme) del análisis de inventario. */
    private function notServiceSql(string $alias = 'p'): string
    {
        $a = $alias ? $alias . '.' : '';
        $sql = "COALESCE({$a}stock,0) < 100000"
            . " AND upper({$a}name) NOT LIKE 'SERVICIO%'"
            . " AND upper({$a}name) NOT LIKE '%RETIRO DE YAPE%'"
            . " AND upper({$a}name) NOT LIKE 'DELIVERY%'"
            . " AND upper({$a}name) NOT LIKE 'COPIA %'"
            . " AND upper({$a}name) NOT LIKE 'IMPRESION%'";
        if (Schema::hasColumn('products', 'is_service')) {
            $sql .= " AND COALESCE({$a}is_service, false) = false";
        }
        // solo productos vigentes (excluye dados de baja)
        $sql .= ' AND ' . ProductoVigente::sql($alias);
        return '(' . $sql . ')';
    }

    private function companyId(): int
    {
        return (int) (app()->bound('tenant') ? (app('tenant')->id ?? 0) : 0);
    }

    /** 400 si no hay tenant; 403 si la app no está instalada+activa. */
    private function guard()
    {
        if (! $this->companyId()) {
            return response()->json(['message' => 'Empresa no resuelta.'], 400);
        }
        $installed = MicroAppInstallation::where('app_slug', self::SLUG)
            ->where('status', 'active')->exists();
        if (! $installed) {
            return response()->json([
                'message' => 'Analítica 360 no está instalada o activa en tu empresa. Instálala desde Aplicaciones.',
                'code'    => 'app_not_installed',
            ], 403);
        }
        return null;
    }

    private function companyConfig(int $cid): array
    {
        $row = DB::table('companies')->where('id', $cid)->value('config_json');
        if (empty($row)) return [];
        $dec = is_string($row) ? json_decode($row, true) : $row;
        return is_array($dec) ? $dec : [];
    }

    /**
     * Tablero de metas mensuales estilo prototipo: meta de la SUCURSAL (empresa)
     * más una fila por USUARIO con sus ventas del mes, su meta y su estado. El mes
     * se elige por query (?month=YYYY-MM); por defecto el mes en curso.
     */
    public function goalsBoard(Request $request)
    {
        if ($guard = $this->guard()) return $guard;
        $cid = $this->companyId();

        $month = preg_replace('/[^0-9\-]/', '', (string) $request->query('month', Carbon::now()->format('Y-m')));
        if (! preg_match('/^\d{4}-\d{2}$/', $month)) $month = Carbon::now()->format('Y-m');
        [$y, $m] = array_map('intval', explode('-', $month));
        $from = Carbon::create($y, $m, 1)->startOfDay();
        $to   = (clone $from)->endOfMonth();

        $cfg = $this->companyConfig($cid);
        $branchName = DB::table('companies')->where('id', $cid)->value('razon_social')
            ?: (DB::table('companies')->where('id', $cid)->value('slug') ?: 'Sucursal');
        $branchGoal = (float) ($cfg['salesGoalsHistory'][$month] ?? ($month === Carbon::now()->format('Y-m') ? ($cfg['salesGoalMonth'] ?? 0) : 0));
        $userGoals = (isset($cfg['userGoals'][$month]) && is_array($cfg['userGoals'][$month])) ? $cfg['userGoals'][$month] : [];

        $rows = DB::select(
            "SELECT u.id, u.name, u.role,
                    COALESCE(SUM(s.total),0) AS ventas, COUNT(s.id) AS tickets
               FROM users u
               LEFT JOIN sales s ON s.user_id = u.id AND s.company_id = ?
                    AND s.created_at BETWEEN ? AND ?
                    AND lower(coalesce(s.status,'')) NOT IN ('" . implode("','", self::VOID_STATUSES) . "')
              WHERE u.company_id = ? AND u.is_active = true
              GROUP BY u.id, u.name, u.role
              ORDER BY ventas DESC, u.name ASC",
            [$cid, $from, $to, $cid]
        );

        $users = []; $branchSales = 0.0;
        foreach ($rows as $r) {
            $ventas = round((float) $r->ventas, 2);
            $branchSales += $ventas;
            $goal = (float) ($userGoals[(string) $r->id] ?? 0);
            $users[] = [
                'id' => (int) $r->id, 'name' => $r->name, 'role' => $r->role, 'branch' => $branchName,
                'sales' => $ventas, 'tickets' => (int) $r->tickets,
                'goal' => $goal > 0 ? round($goal, 2) : null,
                'pct' => $goal > 0 ? (int) round($ventas / $goal * 100) : null,
                'status' => $goal > 0 ? ($ventas >= $goal ? 'cumplida' : 'en_proceso') : 'sin_meta',
            ];
        }
        $branchSales = round($branchSales, 2);

        return response()->json([
            'month' => $month,
            'branch' => [
                'name' => $branchName,
                'goal' => $branchGoal > 0 ? round($branchGoal, 2) : null,
                'sales' => $branchSales,
                'pct' => $branchGoal > 0 ? (int) round($branchSales / $branchGoal * 100) : null,
                'status' => $branchGoal > 0 ? ($branchSales >= $branchGoal ? 'cumplida' : 'en_proceso') : 'sin_meta',
            ],
            'users' => $users,
        ]);
    }

    /** Guarda/actualiza la meta mensual de UN usuario (amount 0 = borrarla). */
    public function saveUserGoal(Request $request)
    {
        if ($guard = $this->guard()) return $guard;
        $cid = $this->companyId();

        $userId = (int) $request->input('user_id');
        $month = preg_replace('/[^0-9\-]/', '', (string) $request->input('month', Carbon::now()->format('Y-m')));
        if (! $userId || ! preg_match('/^\d{4}-\d{2}$/', $month)) {
            return response()->json(['message' => 'Mes o usuario inválido.'], 422);
        }
        if (! DB::table('users')->where('id', $userId)->where('company_id', $cid)->exists()) {
            return response()->json(['message' => 'El usuario no pertenece a tu empresa.'], 404);
        }
        $amount = round((float) $request->input('amount', 0), 2);

        $cfg = $this->companyConfig($cid);
        if (! isset($cfg['userGoals']) || ! is_array($cfg['userGoals'])) $cfg['userGoals'] = [];
        if (! isset($cfg['userGoals'][$month]) || ! is_array($cfg['userGoals'][$month])) $cfg['userGoals'][$month] = [];
        if ($amount > 0) $cfg['userGoals'][$month][(string) $userId] = $amount;
        else unset($cfg['userGoals'][$month][(string) $userId]);

        DB::table('companies')->where('id', $cid)->update([
            'config_json' => json_encode($cfg, JSON_UNESCAPED_UNICODE), 'updated_at' => now(),
        ]);
        return response()->json(['ok' => true, 'user_id' => $userId, 'month' => $month, 'amount' => $amount > 0 ? $amount : null]);
    }
}
