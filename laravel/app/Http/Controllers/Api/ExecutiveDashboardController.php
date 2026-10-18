<?php
/**
 * ExecutiveDashboardController — PjgFactSalud
 * FIX v2: consistencia semáforo stock con topbar del frontend
 *
 * PROBLEMA ORIGINAL:
 *   - El header (shared.jsx) contaba productos donde minStock > 0 && stock <= minStock
 *   - El dashboard backend filtraba stock <= 0 OR stock <= min_stock (sin requerir min_stock > 0)
 *   - Esto causaba que productos sin min_stock configurado aparecieran en la DB pero no en el header
 *   - Resultado: header mostraba 15, dashboard mostraba 0 (o diferente)
 *
 * FIX:
 *   - stockSemaphoreRows ahora separa correctamente:
 *       RED   = stock <= 0 (sin stock físico, independiente del mínimo)
 *       YELLOW = stock > 0 AND min_stock > 0 AND stock <= min_stock (bajo mínimo)
 *   - El total RED + YELLOW debe coincidir con el conteo del header
 */

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\ProductoVigente;
use App\Support\StockRiesgo;
use Carbon\Carbon;
use Carbon\CarbonPeriod;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class ExecutiveDashboardController extends Controller
{
    public function financialDashboard(Request $request)
    {
        $now = Carbon::now();

        // ── Blindaje de rol (servidor) ───────────────────────────────────────
        // gerencial (admin/contador): dashboard completo con costo/margen.
        // cajero (vendedor): SOLO sus ventas + stock/vencimientos, sin costo,
        //   margen, meta, top-productos ni tendencias del negocio.
        // resto (supervisor, regente, compras, visualizador): ventas del NEGOCIO
        //   completo pero SIN costo/margen/utilidad.
        // Perfiles de dashboard por rol:
        //   gerencial (admin/contador): todo, con costo/margen.
        //   operativo (vendedor/cajero): solo SUS ventas + stock/vencimientos.
        //   sanitario (farmaceutico): SIN finanzas — solo riesgo de stock y
        //     vencimientos (la parte sanitaria); nada de ventas del negocio,
        //     meta, tendencia ni top con margen.
        //   clinico (dr, médico): NADA de la botica (placeholder en el front).
        //   negocio (resto): ventas del negocio sin costo/margen.
        $roleUser  = $request->user();
        $rol       = \App\Support\Roles::rolDe($roleUser);
        $gerencial = \App\Support\Roles::esGerencial($roleUser);
        $cajero    = \App\Support\Roles::esCajero($roleUser);
        $sanitario = $rol === 'farmaceutico';
        $clinico   = $rol === 'dr';
        $cashierId = $cajero ? (int) ($roleUser->id ?? 0) : null;
        $scope     = $gerencial ? 'gerencial'
                   : ($clinico   ? 'clinico'
                   : ($sanitario ? 'sanitario'
                   : ($cajero    ? 'operativo' : 'negocio')));

        // Clínico (dr): no toca operación ni finanzas de la botica. Devolvemos el
        // payload mínimo con la misma forma del JSON y NI SIQUIERA consultamos la
        // tienda. El front pinta un placeholder «próximamente».
        if ($clinico) {
            return response()->json([
                'source'       => 'pjg_financial_dashboard_v2',
                'scope'        => 'clinico',
                'generated_at' => $now->toIso8601String(),
                'definition'   => [],
                'periods'      => [],
                'goal'         => null,
                'alerts'       => [],
                'lists'        => [],
            ]);
        }

        $semesterStart = $now->month <= 6
            ? Carbon::create($now->year, 1, 1)->startOfDay()
            : Carbon::create($now->year, 7, 1)->startOfDay();

        $periods = [
            'today' => [
                'label' => 'Día',
                'from'  => $now->copy()->startOfDay(),
                'to'    => $now->copy()->endOfDay(),
            ],
            'week' => [
                'label' => 'Semana',
                'from'  => $now->copy()->startOfWeek(Carbon::MONDAY),
                'to'    => $now->copy()->endOfDay(),
            ],
            'month' => [
                'label' => 'Mes',
                'from'  => $now->copy()->startOfMonth(),
                'to'    => $now->copy()->endOfDay(),
            ],
            'semester' => [
                'label' => 'Semestre',
                'from'  => $semesterStart,
                'to'    => $now->copy()->endOfDay(),
            ],
        ];

        // Sanitario (farmaceutico): NO calculamos KPIs de ventas del negocio. Su
        // panel es puramente sanitario (stock + vencimientos), sin finanzas.
        $periodKpis = [];
        if (! $sanitario) {
            foreach ($periods as $key => $range) {
                // $cashierId limita al cajero a SUS ventas; $gerencial decide si se
                // devuelven costo/margen/utilidad o van en null.
                $periodKpis[$key] = $this->periodKpis($range['from'], $range['to'], $range['label'], $cashierId, $gerencial);
            }
        }

        $expiring30 = $this->expiringLots(30, 200);
        $expiring90 = $this->expiringLots(90, 300);
        $stockRows  = $this->stockSemaphoreRows(5000);
        $semCounts  = $this->stockSemaphoreCounts();

        // Meta mensual de ventas (compartida con BI Comercial y el matutino)
        $tenant = app()->has('tenant') ? app('tenant') : null;
        // La meta del mes es un objetivo del NEGOCIO: ni el cajero ni el
        // farmacéutico (perfil sanitario, sin finanzas) la ven.
        $goal = (! $cajero && ! $sanitario && $tenant && isset($tenant->id))
            ? \App\Services\MonthlyGoal::block((int) $tenant->id, (float) ($periodKpis['month']['sales_total'] ?? 0))
            : null;

        // FIX: separar con lógica coherente con el frontend (shared.jsx topbarAlerts)
        $outStock = array_values(array_filter($stockRows, fn($r) => ($r['semaphore'] ?? '') === 'red'));
        $lowStock = array_values(array_filter($stockRows, fn($r) => ($r['semaphore'] ?? '') === 'yellow'));

        return \App\Support\EtagCondicional::jsonEstable($request, [
            'source'       => 'pjg_financial_dashboard_v2',
            // scope: 'gerencial' (todo), 'negocio' (ventas de tienda sin costo/
            // margen) u 'operativo' (solo las ventas del cajero + stock).
            'scope'        => $scope,
            'generated_at' => $now->toIso8601String(),
            'definition'   => [
                'gross_profit'  => 'Utilidad bruta = venta neta - costo de productos vendidos.',
                'gross_margin'  => 'Margen bruto = utilidad bruta / venta neta.',
                'cogs'          => 'Costo calculado desde lote si existe; si no, desde costo del producto.',
                'out_stock'     => 'Productos con stock físico = 0.',
                'low_stock'     => 'Productos con stock > 0 pero stock <= min_stock (y min_stock > 0).',
                'stock_note'    => 'out_stock_count + low_stock_count debe coincidir con el contador del header.',
            ],
            'periods' => $periodKpis,
            'goal'    => $goal,
            'alerts'  => [
                'expiring_30_count' => count($expiring30),
                'expiring_90_count' => count($expiring90),
                'out_stock_count'   => $semCounts['red'],
                'low_stock_count'   => $semCounts['yellow'],
            ],
            'lists' => [
                'expiring_30'       => $expiring30,
                'expiring_90'       => $expiring90,
                'out_stock'         => $outStock,
                'low_stock'         => $lowStock,
                'stock_semaphore'   => $stockRows,
                // Top de productos: es del negocio → el cajero no lo recibe, y el
                // perfil sanitario tampoco (oculta ventas/margen). Al supervisor/
                // etc. se le muestra pero con utilidad en null.
                'top_products_month' => ($cajero || $sanitario) ? [] : $this->topProducts($periods['month']['from'], $periods['month']['to'], null, $gerencial),
                // Tendencia: día/semana se limitan al cajero (sus ventas); mes/año
                // son del negocio y no viajan al cajero. El sanitario no ve ninguna
                // (su panel no muestra ventas del negocio).
                'sales_trend_day'    => $sanitario ? [] : $this->salesTrend($periods['today']['from'], $now->copy(), 'hour', $cashierId),
                'sales_trend_week'   => $sanitario ? [] : $this->salesTrend($periods['week']['from'], $periods['week']['to'], 'day', $cashierId),
                'sales_trend_month'  => ($cajero || $sanitario) ? [] : $this->salesTrend($periods['month']['from'], $periods['month']['to'], 'day'),
                'sales_trend_year'   => ($cajero || $sanitario) ? [] : $this->salesTrend($now->copy()->startOfYear(), $now->copy()->endOfDay(), 'month'),
            ],
        ], ['generated_at']);
    }

    /**
     * GET /reports/stock-risk/export?type=out_stock|low_stock|expiring_30&format=pdf
     * Reusa la misma consulta que financialDashboard() para que el PDF sea
     * consistente con lo que el usuario ve en el modal de "Riesgo de stock".
     */
    public function stockRiskExport(Request $request)
    {
        $type = (string) $request->query('type', 'low_stock');
        $isExpiry = $type === 'expiring_30' || $type === 'expiring_90';

        if ($type === 'expiring_30') {
            $rows = $this->expiringLots(30, 300);
            $title = 'Medicamentos por vencer en 30 días';
        } elseif ($type === 'expiring_90') {
            $rows = $this->expiringLots(90, 300);
            $title = 'Medicamentos por vencer en 90 días';
        } elseif ($type === 'out_stock') {
            $stockRows = $this->stockSemaphoreRows(5000);
            $rows = array_values(array_filter($stockRows, fn($r) => ($r['semaphore'] ?? '') === 'red'));
            $title = 'Medicamentos sin stock';
        } else {
            $stockRows = $this->stockSemaphoreRows(5000);
            $rows = array_values(array_filter($stockRows, fn($r) => ($r['semaphore'] ?? '') === 'yellow'));
            $title = 'Medicamentos con stock bajo el mínimo';
        }

        require_once app_path('Libraries/FPDF/fpdf.php');

        $pdf = new \FPDF('P', 'mm', 'A4');
        $pdf->AddPage();
        $pdf->SetFont('Helvetica', 'B', 14);
        $pdf->Cell(0, 10, $title, 0, 1, 'C');
        $pdf->SetFont('Helvetica', '', 9);
        $pdf->Cell(0, 6, 'Generado: ' . Carbon::now()->format('d/m/Y H:i'), 0, 1, 'C');
        $pdf->Cell(0, 6, 'Total: ' . count($rows) . ' productos', 0, 1, 'C');
        $pdf->Ln(3);

        $pdf->SetFont('Helvetica', 'B', 8);
        $pdf->SetFillColor(15, 118, 110);
        $pdf->SetTextColor(255, 255, 255);
        // Con numeración de fila: el gerente cuenta y referencia por N°.
        if ($isExpiry) {
            $widths = [10, 62, 30, 28, 28, 32];
            $headers = ['N°', 'Producto', 'Lote', 'Vence', 'Stock', 'Precio'];
        } else {
            $widths = [10, 62, 38, 24, 24, 32];
            $headers = ['N°', 'Producto', 'Presentación', 'Stock', 'Mínimo', 'Precio'];
        }
        foreach ($headers as $i => $h) {
            $pdf->Cell($widths[$i], 8, $h, 1, 0, 'C', true);
        }
        $pdf->Ln();

        $pdf->SetFont('Helvetica', '', 8);
        $pdf->SetTextColor(0, 0, 0);
        $fill = false;
        $n = 0;
        foreach ($rows as $r) {
            $n++;
            $pdf->SetFillColor(240, 245, 244);
            $pdf->Cell($widths[0], 7, (string) $n, 1, 0, 'C', $fill);
            if ($isExpiry) {
                $pdf->Cell($widths[1], 7, substr($r['product_name'] ?? '', 0, 36), 1, 0, 'L', $fill);
                $pdf->Cell($widths[2], 7, $r['lot'] ?? '-', 1, 0, 'C', $fill);
                $pdf->Cell($widths[3], 7, $r['expiry'] ?? '-', 1, 0, 'C', $fill);
                $pdf->Cell($widths[4], 7, number_format($r['stock'] ?? 0, 0), 1, 0, 'R', $fill);
                $pdf->Cell($widths[5], 7, number_format($r['price'] ?? 0, 2), 1, 1, 'R', $fill);
            } else {
                $pdf->Cell($widths[1], 7, substr($r['name'] ?? '', 0, 36), 1, 0, 'L', $fill);
                $pdf->Cell($widths[2], 7, substr($r['presentation'] ?? '-', 0, 24), 1, 0, 'L', $fill);
                $pdf->Cell($widths[3], 7, number_format($r['stock'] ?? 0, 0), 1, 0, 'R', $fill);
                $pdf->Cell($widths[4], 7, number_format($r['min_stock'] ?? 0, 0), 1, 0, 'R', $fill);
                $pdf->Cell($widths[5], 7, number_format($r['price'] ?? 0, 2), 1, 1, 'R', $fill);
            }
            $fill = !$fill;
        }

        if (empty($rows)) {
            $pdf->Cell(array_sum($widths), 10, 'Sin registros.', 1, 1, 'C');
        }

        $filename = 'Riesgo_stock_' . $type . '_' . date('Y-m-d_Hi') . '.pdf';
        return response($pdf->Output('S'), 200)
            ->header('Content-Type', 'application/pdf')
            ->header('Content-Disposition', 'attachment; filename="' . $filename . '"');
    }

    /**
     * @param int|null $cashierId  Si viene, limita a las ventas de ESE usuario
     *                             (cajero → solo sus ventas).
     * @param bool     $verCostos  Si es false, cogs/gross_profit/gross_margin_pct
     *                             se devuelven en null (rol no gerencial).
     */
    private function periodKpis(Carbon $from, Carbon $to, string $label, ?int $cashierId = null, bool $verCostos = true): array
    {
        if (!Schema::hasTable('sales')) {
            return $this->emptyPeriod($label, $from, $to);
        }

        $sales = DB::table('sales as s');
        $this->applyRange($sales, 's', $from, $to);
        $this->applyTenant($sales, 's', 'sales');
        $this->applyNotCancelled($sales, 's');
        $this->applyCashier($sales, 's', $cashierId);

        $salesTotal = (float) $sales->sum('s.total');

        $countQuery = DB::table('sales as s');
        $this->applyRange($countQuery, 's', $from, $to);
        $this->applyTenant($countQuery, 's', 'sales');
        $this->applyNotCancelled($countQuery, 's');
        $this->applyCashier($countQuery, 's', $cashierId);
        $tickets = (int) $countQuery->count();

        $itemsQty = 0.0;
        $cogs     = 0.0;
        $profit   = 0.0;

        if (Schema::hasTable('sale_items')) {
            $items = DB::table('sale_items as si')
                ->join('sales as s', 's.id', '=', 'si.sale_id');

            if (Schema::hasTable('products')) {
                $items->leftJoin('products as p', 'p.id', '=', 'si.product_id');
            }

            if (Schema::hasTable('product_lots') && Schema::hasColumn('sale_items', 'product_lot_id')) {
                $items->leftJoin('product_lots as pl', 'pl.id', '=', 'si.product_lot_id');
                $costExpr = Schema::hasTable('products')
                    ? 'COALESCE(NULLIF(pl.cost, 0), p.cost, 0)'
                    : 'COALESCE(pl.cost, 0)';
            } else {
                $costExpr = Schema::hasTable('products') ? 'COALESCE(p.cost, 0)' : '0';
            }

            $this->applyRange($items, 's', $from, $to);
            $this->applyTenant($items, 's', 'sales');
            $this->applyNotCancelled($items, 's');
            $this->applyCashier($items, 's', $cashierId);

            $row = $items
                ->selectRaw("
                    COALESCE(SUM(si.qty), 0) as qty,
                    COALESCE(SUM(si.qty * {$costExpr}), 0) as cogs,
                    COALESCE(SUM(si.total - (si.qty * {$costExpr})), 0) as profit
                ")
                ->first();

            $itemsQty = (float) ($row->qty    ?? 0);
            $cogs     = (float) ($row->cogs   ?? 0);
            $profit   = (float) ($row->profit ?? 0);
        }

        return [
            'label'             => $label,
            'from'              => $from->toDateString(),
            'to'                => $to->toDateString(),
            'sales_total'       => round($salesTotal, 2),
            'tickets'           => $tickets,
            'items_qty'         => round($itemsQty, 2),
            // Costo/margen/utilidad: SOLO gerencial (admin/contador). Para el
            // resto van en null sin romper la forma del JSON.
            'cogs'              => $verCostos ? round($cogs, 2) : null,
            'gross_profit'      => $verCostos ? round($profit, 2) : null,
            'gross_margin_pct'  => $verCostos ? ($salesTotal > 0 ? round(($profit / $salesTotal) * 100, 2) : 0) : null,
            'average_ticket'    => $tickets > 0 ? round($salesTotal / $tickets, 2) : 0,
        ];
    }

    private function topProducts(Carbon $from, Carbon $to, ?int $cashierId = null, bool $verCostos = true): array
    {
        if (!Schema::hasTable('sales') || !Schema::hasTable('sale_items')) return [];

        $q = DB::table('sale_items as si')
            ->join('sales as s', 's.id', '=', 'si.sale_id');

        if (Schema::hasTable('products')) {
            $q->leftJoin('products as p', 'p.id', '=', 'si.product_id');
            $nameExpr = "COALESCE(p.name, si.product_name, 'Producto')";
            $costExpr = "COALESCE(p.cost, 0)";
        } else {
            $nameExpr = "COALESCE(si.product_name, 'Producto')";
            $costExpr = "0";
        }

        if (Schema::hasTable('product_lots') && Schema::hasColumn('sale_items', 'product_lot_id')) {
            $q->leftJoin('product_lots as pl', 'pl.id', '=', 'si.product_lot_id');
            $costExpr = Schema::hasTable('products')
                ? "COALESCE(NULLIF(pl.cost, 0), p.cost, 0)"
                : "COALESCE(pl.cost, 0)";
        }

        $this->applyRange($q, 's', $from, $to);
        $this->applyTenant($q, 's', 'sales');
        $this->applyNotCancelled($q, 's');
        $this->applyCashier($q, 's', $cashierId);

        return $q->selectRaw("
                {$nameExpr} as name,
                COALESCE(SUM(si.qty), 0) as qty,
                COALESCE(SUM(si.total), 0) as revenue,
                COALESCE(SUM(si.total - (si.qty * {$costExpr})), 0) as profit
            ")
            ->groupByRaw($nameExpr)
            ->orderByDesc('revenue')
            ->limit(10)
            ->get()
            ->map(fn($r) => [
                'name'    => $r->name,
                'qty'     => round((float) $r->qty, 2),
                'revenue' => round((float) $r->revenue, 2),
                // Utilidad por producto: solo gerencial.
                'profit'  => $verCostos ? round((float) $r->profit, 2) : null,
            ])
            ->values()
            ->all();
    }

    private function salesTrend(Carbon $from, Carbon $to, string $bucket = 'day', ?int $cashierId = null): array
    {
        if (!Schema::hasTable('sales')) return [];

        $q = DB::table('sales as s');
        $this->applyRange($q, 's', $from, $to);
        $this->applyTenant($q, 's', 'sales');
        $this->applyNotCancelled($q, 's');
        $this->applyCashier($q, 's', $cashierId);

        $bucketExpr = $this->salesTrendBucketExpr($bucket);
        $rows = $q->selectRaw("{$bucketExpr} as bucket, COALESCE(SUM(s.total), 0) as total, COUNT(*) as tickets")
            ->groupByRaw($bucketExpr)
            ->orderByRaw($bucketExpr)
            ->get()
            ->keyBy(fn($r) => (string) $r->bucket);

        $period = $this->salesTrendPeriod($from, $to, $bucket);

        return collect($period)
            ->map(function (Carbon $point) use ($rows, $bucket) {
                $bucketKey = $this->salesTrendBucketKey($point, $bucket);
                $label     = $this->salesTrendBucketLabel($point, $bucket);
                $row       = $rows->get($bucketKey);

                return [
                    'bucket'  => $bucketKey,
                    'label'   => $label,
                    'total'   => round((float) ($row->total ?? 0), 2),
                    'tickets' => (int) ($row->tickets ?? 0),
                ];
            })
            ->values()
            ->all();
    }

    private function salesTrendPeriod(Carbon $from, Carbon $to, string $bucket): CarbonPeriod
    {
        return match ($bucket) {
            'hour'  => CarbonPeriod::create($from->copy()->startOfHour(), '1 hour', $to->copy()->startOfHour()),
            'month' => CarbonPeriod::create($from->copy()->startOfMonth(), '1 month', $to->copy()->startOfMonth()),
            default => CarbonPeriod::create($from->copy()->startOfDay(), '1 day', $to->copy()->startOfDay()),
        };
    }

    private function salesTrendBucketExpr(string $bucket): string
    {
        $driver = DB::connection()->getDriverName();

        return match ($bucket) {
            'hour' => match ($driver) {
                'sqlite' => "strftime('%Y-%m-%d %H:00', s.created_at)",
                'pgsql'  => "TO_CHAR(s.created_at, 'YYYY-MM-DD HH24:00')",
                default  => "DATE_FORMAT(s.created_at, '%Y-%m-%d %H:00')",
            },
            'month' => match ($driver) {
                'sqlite' => "strftime('%Y-%m', s.created_at)",
                'pgsql'  => "TO_CHAR(s.created_at, 'YYYY-MM')",
                default  => "DATE_FORMAT(s.created_at, '%Y-%m')",
            },
            default => match ($driver) {
                'sqlite' => "date(s.created_at)",
                'pgsql'  => "TO_CHAR(s.created_at, 'YYYY-MM-DD')",
                default  => "DATE(s.created_at)",
            },
        };
    }

    private function salesTrendBucketKey(Carbon $point, string $bucket): string
    {
        return match ($bucket) {
            'hour'  => $point->format('Y-m-d H:00'),
            'month' => $point->format('Y-m'),
            default => $point->format('Y-m-d'),
        };
    }

    private function salesTrendBucketLabel(Carbon $point, string $bucket): string
    {
        return match ($bucket) {
            'hour'  => $point->format('H:00'),
            'month' => $point->locale('es')->translatedFormat('M Y'),
            default => $point->locale('es')->translatedFormat('D d'),
        };
    }

    private function expiringLots(int $days, int $limit): array
    {
        $today = Carbon::today();
        $until = Carbon::today()->addDays($days);
        $rowsByProduct = [];

        if (Schema::hasTable('product_lots')) {
            $expiryCol = Schema::hasColumn('product_lots', 'expiry')
                ? 'expiry'
                : (Schema::hasColumn('product_lots', 'expiry_date') ? 'expiry_date' : null);
            $stockCol  = Schema::hasColumn('product_lots', 'stock')
                ? 'stock'
                : (Schema::hasColumn('product_lots', 'qty_available')
                    ? 'qty_available'
                    : (Schema::hasColumn('product_lots', 'qty') ? 'qty' : null));
            $lotCol    = Schema::hasColumn('product_lots', 'lot')
                ? 'lot'
                : (Schema::hasColumn('product_lots', 'lot_number') ? 'lot_number' : null);

            if ($expiryCol && $stockCol) {
                $q = DB::table('product_lots as pl')
                    ->leftJoin('products as p', 'p.id', '=', 'pl.product_id')
                    ->whereRaw(ProductoVigente::sql('p')) // solo productos vigentes (excluye dados de baja)
                    ->whereDate("pl.$expiryCol", '>=', $today->toDateString())
                    ->whereDate("pl.$expiryCol", '<=', $until->toDateString())
                    ->orderBy("pl.$expiryCol")
                    ->limit(max($limit * 3, $limit));

                $this->applyTenant($q, 'pl', 'product_lots');
                if (!Schema::hasColumn('product_lots', 'company_id')) {
                    $this->applyTenant($q, 'p', 'products');
                }

                $candidateRows = $q->selectRaw("
                        pl.id,
                        COALESCE(p.name, 'Producto') as product_name,
                        " . ($lotCol ? "pl.$lotCol" : "''") . " as lot,
                        pl.$expiryCol as expiry,
                        COALESCE(pl.$stockCol, 0) as stock,
                        COALESCE(NULLIF(pl.cost, 0), p.cost, 0) as cost,
                        COALESCE(pl.price, p.price, 0) as price
                    ")
                    ->get()
                    ->map(fn($r) => $this->formatExpiryRow($r))
                    ->all();

                foreach ($candidateRows as $row) {
                    $this->keepNearestExpiryRow($rowsByProduct, $row);
                }
            }
        }

        if (Schema::hasTable('products') && Schema::hasColumn('products', 'expiry')) {
            $q = DB::table('products as p')
                ->whereRaw(ProductoVigente::sql('p')) // solo productos vigentes (excluye dados de baja)
                ->whereDate('p.expiry', '>=', $today->toDateString())
                ->whereDate('p.expiry', '<=', $until->toDateString())
                ->orderBy('p.expiry')
                ->limit(max($limit * 3, $limit));

            $this->applyTenant($q, 'p', 'products');

            $candidateRows = $q->selectRaw("
                    p.id,
                    p.id as product_id,
                    p.name as product_name,
                    COALESCE(p.lot, '') as lot,
                    p.expiry,
                    COALESCE(p.stock, 0) as stock,
                    COALESCE(p.cost, 0) as cost,
                    COALESCE(p.price, 0) as price
                ")
                ->get()
                ->map(fn($r) => $this->formatExpiryRow($r))
                ->all();

            foreach ($candidateRows as $row) {
                $this->keepNearestExpiryRow($rowsByProduct, $row);
            }
        }

        $rows = array_values($rowsByProduct);
        usort($rows, function (array $a, array $b) {
            $aExpiry = $a['expiry'] ?? null;
            $bExpiry = $b['expiry'] ?? null;
            if ($aExpiry === $bExpiry) {
                return strcmp((string) ($a['product_name'] ?? ''), (string) ($b['product_name'] ?? ''));
            }
            if ($aExpiry === null) return 1;
            if ($bExpiry === null) return -1;
            return strcmp($aExpiry, $bExpiry);
        });

        return array_slice($rows, 0, $limit);
    }

    /**
     * FIX PRINCIPAL: Semáforo de stock coherente con el frontend.
     *
     * Frontend (shared.jsx topbarAlerts) lógica:
     *   lowStock.push() cuando: minStock > 0 && stock <= minStock
     *   (esto incluye stock=0 si min_stock > 0, y stock bajo si min_stock > 0)
     *
     * Clasificación correcta:
     *   RED    = stock <= 0                                   → Sin stock físico
     *   YELLOW = stock > 0 && min_stock > 0 && stock <= min_stock → Bajo mínimo operativo
     *
     * No incluimos productos con stock > 0 y sin min_stock configurado (min_stock = 0),
     * porque el header tampoco los cuenta.
     */
    /**
     * Conteos REALES de rojo (sin stock) y amarillo (bajo mínimo) sin el tope
     * de filas del listado: el KPI decía "300" porque contaba una lista
     * limitada. Mismas condiciones (vigencia, criterio configurable) que
     * stockSemaphoreRows para que el número cuadre con el topbar.
     */
    private function stockSemaphoreCounts(): array
    {
        if (!Schema::hasTable('products')) return ['red' => 0, 'yellow' => 0];

        $tenant = app()->has('tenant') ? app('tenant') : null;
        $srCfg = StockRiesgo::cfg((int) ($tenant->id ?? 0));
        $srFactor = max(0.1, min(2, $srCfg['pct'] / 100));
        $stockExpr = Schema::hasTable('product_lots') ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(p.stock, 0)';

        $base = function () use ($stockExpr, $srCfg) {
            $q = DB::table('products as p');
            if (Schema::hasTable('product_lots')) {
                $q->leftJoin(DB::raw("(
                    SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                    FROM product_lots
                    WHERE quality_status IS NULL OR quality_status = 'aprobado'
                    GROUP BY product_id
                ) AS ls"), 'ls.product_id', '=', 'p.id');
            }
            $this->applyTenant($q, 'p', 'products');
            ProductoVigente::aplicar($q, 'p');
            $q->whereRaw(StockRiesgo::sqlLotes('p', $srCfg));
            return $q;
        };

        $red = (int) $base()->whereRaw("$stockExpr <= 0")->count();
        $yellow = (int) $base()
            ->whereRaw("$stockExpr > 0")
            ->whereRaw('COALESCE(p.min_stock, 0) > 0')
            ->whereRaw("$stockExpr <= COALESCE(p.min_stock, 0) * {$srFactor}")
            ->count();

        return ['red' => $red, 'yellow' => $yellow];
    }

    private function stockSemaphoreRows(int $limit): array
    {
        if (!Schema::hasTable('products')) return [];

        // Criterio configurable: umbral % del mínimo y si se cuentan los
        // productos sin ningún lote registrado (Configuración → Riesgo de stock).
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $srCfg = StockRiesgo::cfg((int) ($tenant->id ?? 0));
        $srFactor = max(0.1, min(2, $srCfg['pct'] / 100));

        $q = DB::table('products as p')
            ->selectRaw("
                p.id,
                p.name,
                COALESCE(p.presentation, '') as presentation,
                COALESCE(p.lot, '') as lot,
                " . (Schema::hasTable('product_lots') ? "COALESCE(ls.lots_stock, 0)" : "COALESCE(p.stock, 0)") . " as stock,
                COALESCE(p.min_stock, 0) as min_stock,
                COALESCE(p.price, 0) as price,
                COALESCE(p.cost, 0) as cost,
                COALESCE(p.status, 'ok') as status
            ")
            ->where(function ($w) use ($srFactor) {
                $w
                    // RED: sin stock físico
                    ->whereRaw((Schema::hasTable('product_lots') ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(p.stock, 0)') . ' <= 0')
                    // YELLOW: stock bajo el mínimo operativo (con mínimo configurado)
                    ->orWhere(function ($w2) use ($srFactor) {
                        $w2->whereRaw('COALESCE(p.min_stock, 0) > 0')
                           ->whereRaw((Schema::hasTable('product_lots') ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(p.stock, 0)') . ' > 0')
                           ->whereRaw((Schema::hasTable('product_lots') ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(p.stock, 0)') . ' <= COALESCE(p.min_stock, 0) * ' . $srFactor);
                    });
            })
            ->orderByRaw((Schema::hasTable('product_lots') ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(p.stock, 0)') . ' asc')
            ->orderBy('p.name')
            ->limit($limit);

        if (Schema::hasTable('product_lots')) {
            $q->leftJoin(DB::raw("(
                SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                FROM product_lots
                WHERE quality_status IS NULL OR quality_status = 'aprobado'
                GROUP BY product_id
            ) AS ls"), 'ls.product_id', '=', 'p.id');
        }

        $this->applyTenant($q, 'p', 'products');
        ProductoVigente::aplicar($q, 'p'); // solo productos vigentes (excluye dados de baja)
        $q->whereRaw(StockRiesgo::sqlLotes('p', $srCfg)); // criterio sin-lote configurable

        return $q->get()->map(function ($r) {
            $stock = (float) ($r->stock    ?? 0);
            $min   = (float) ($r->min_stock ?? 0);

            // RED = sin stock físico; YELLOW = stock bajo mínimo (con mínimo > 0)
            $semaphore = $stock <= 0 ? 'red' : 'yellow';

            return [
                'id'           => $r->id,
                'name'         => $r->name,
                'presentation' => $r->presentation,
                'lot'          => $r->lot,
                'stock'        => $stock,
                'min_stock'    => $min,
                'price'        => round((float) $r->price, 2),
                'cost'         => round((float) $r->cost, 2),
                'status'       => $r->status,
                'semaphore'    => $semaphore,
                'label'        => $semaphore === 'red' ? 'Sin stock' : 'Stock bajo',
            ];
        })->values()->all();
    }

    private function formatExpiryRow($r): array
    {
        $expiry = $r->expiry ? Carbon::parse($r->expiry) : null;
        $days   = $expiry ? (int) Carbon::today()->diffInDays($expiry, false) : null;

        return [
            'id'             => $r->id,
            'product_id'     => (int) ($r->product_id ?? $r->id ?? 0),
            'product_name'   => $r->product_name,
            'lot'            => $r->lot,
            'expiry'         => $expiry ? $expiry->toDateString() : null,
            'days_to_expire' => $days,
            'stock'          => (float) $r->stock,
            'cost'           => round((float) $r->cost, 2),
            'price'          => round((float) $r->price, 2),
            'semaphore'      => $days !== null && $days <= 30 ? 'red' : 'yellow',
        ];
    }

    private function keepNearestExpiryRow(array &$rowsByProduct, array $row): void
    {
        $productId = (int) ($row['product_id'] ?? 0);
        $key = $productId > 0 ? (string) $productId : ('row-' . (string) ($row['id'] ?? spl_object_id((object) $row)));

        if (!isset($rowsByProduct[$key])) {
            $rowsByProduct[$key] = $row;
            return;
        }

        $current = $rowsByProduct[$key];
        $currentExpiry = $current['expiry'] ?? null;
        $nextExpiry = $row['expiry'] ?? null;

        if ($currentExpiry === null) {
            $rowsByProduct[$key] = $row;
            return;
        }
        if ($nextExpiry === null) {
            return;
        }
        if ($nextExpiry < $currentExpiry) {
            $rowsByProduct[$key] = $row;
            return;
        }
        if ($nextExpiry === $currentExpiry && empty($current['lot']) && !empty($row['lot'])) {
            $rowsByProduct[$key] = $row;
        }
    }

    private function emptyPeriod(string $label, Carbon $from, Carbon $to): array
    {
        return [
            'label'            => $label,
            'from'             => $from->toDateString(),
            'to'               => $to->toDateString(),
            'sales_total'      => 0,
            'tickets'          => 0,
            'items_qty'        => 0,
            'cogs'             => 0,
            'gross_profit'     => 0,
            'gross_margin_pct' => 0,
            'average_ticket'   => 0,
        ];
    }

    private function applyRange($q, string $alias, Carbon $from, Carbon $to): void
    {
        $q->whereBetween("$alias.created_at", [$from, $to]);
    }

    private function applyNotCancelled($q, string $alias): void
    {
        if (Schema::hasColumn('sales', 'status')) {
            $q->whereNotIn("$alias.status", ['cancelado', 'cancelada', 'anulado', 'anulada', 'void', 'cancelled']);
        }
    }

    /**
     * Limita a las ventas de UN cajero. Se usa para el dashboard operativo del
     * vendedor: solo ve SUS ventas (s.user_id). Si $cashierId es null, no filtra.
     */
    private function applyCashier($q, string $alias, ?int $cashierId): void
    {
        if ($cashierId && Schema::hasColumn('sales', 'user_id')) {
            $q->where("$alias.user_id", $cashierId);
        }
    }

    /** Guarda la meta mensual de ventas (solo admin). */
    public function saveMonthlyGoal(Request $request)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (! $tenant || ! isset($tenant->id)) {
            return response()->json(['message' => 'Empresa no resuelta.'], 400);
        }
        $user = $request->user();
        if ($user && isset($user->role) && $user->role !== 'admin') {
            return response()->json(['message' => 'Solo un administrador puede cambiar la meta.'], 403);
        }
        $amount = (float) $request->input('amount', 0);
        if ($amount < 0 || $amount > 100000000) {
            return response()->json(['message' => 'Monto de meta inválido.'], 422);
        }
        \App\Services\MonthlyGoal::set((int) $tenant->id, $amount);

        return response()->json(['ok' => true, 'monthly_goal' => round($amount, 2)]);
    }

    private function applyTenant($q, string $alias, string $table): void
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (! $tenant || ! isset($tenant->id)) { $q->whereRaw('1 = 0'); return; }
        if (Schema::hasColumn($table, 'company_id')) {
            $q->where("$alias.company_id", $tenant->id);
        }
    }

    /**
     * Ventas MENSUALES de un año elegido (para el selector de año del Dashboard,
     * al estilo "monto acumulado por mes"). Devuelve también los años con datos
     * para poblar el desplegable. Todo scopeado a la empresa activa.
     */
    public function salesByYear(Request $request)
    {
        if (! Schema::hasTable('sales')) {
            return response()->json(['year' => Carbon::now()->year, 'years' => [], 'trend' => [], 'total' => 0, 'tickets' => 0]);
        }
        $now = Carbon::now();

        // El cajero solo ve el histórico de SUS ventas por año, no el del negocio.
        $cashierId = \App\Support\Roles::esCajero($request->user())
            ? (int) ($request->user()->id ?? 0)
            : null;

        $yq = DB::table('sales as s');
        $this->applyTenant($yq, 's', 'sales');
        $this->applyNotCancelled($yq, 's');
        $this->applyCashier($yq, 's', $cashierId);
        $years = $yq->selectRaw('EXTRACT(YEAR FROM s.created_at)::int as y')
            ->groupByRaw('EXTRACT(YEAR FROM s.created_at)')
            ->orderByDesc('y')->pluck('y')->map(fn($v) => (int) $v)->all();
        if (! $years) $years = [$now->year];

        $year = (int) $request->query('year', $now->year);
        if (! in_array($year, $years, true)) $year = $years[0];

        $from  = Carbon::create($year, 1, 1)->startOfDay();
        $to    = Carbon::create($year, 12, 31)->endOfDay();
        $trend = $this->salesTrend($from, $to, 'month', $cashierId);

        return response()->json([
            'year'    => $year,
            'years'   => $years,
            'trend'   => $trend,
            'total'   => round(array_sum(array_map(fn($r) => (float) $r['total'], $trend)), 2),
            'tickets' => array_sum(array_map(fn($r) => (int) $r['tickets'], $trend)),
        ]);
    }
}
