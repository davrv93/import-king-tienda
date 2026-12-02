<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\ProductoVigente;
use App\Support\StockRiesgo;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class ReportController extends Controller
{
    use \App\Http\Controllers\Api\Concerns\GeminiNarrator;
    use \App\Support\BelongsToBranch;

    public function summary()
    {
        // Blindaje de rol: reporte del negocio, vedado al cajero (vendedor).
        \App\Support\Roles::requiereNegocio();
        // Ventas ANULADAS fuera del total y del conteo: una venta anulada
        // (status 'anulado') no es venta. No duplica el descuento de las NC:
        // una venta con NC queda en 'nota_credito_*' (sigue sumando aquí y su
        // NC se resta en credit_note_total), y sobre una venta ya anulada no
        // se puede emitir NC (SaleCreditNoteController lo bloquea).
        // ⚠️ Estas dos sumas NO llevaban filtro de empresa. En un servidor con
        // varias instancias eso significa que el total de ventas de la botica
        // incluía las del frigorífico: no es un desajuste de sucursales, es
        // una fuga entre empresas, y no se nota porque el número sale, sale
        // grande y nadie lo cuadra contra nada. Se acota aquí —empresa y, si
        // hay, sucursal— usando el mismo cuello de botella que el resto del
        // controlador, con alias '' porque la consulta va sin alias.
        $salesTotal = 0.0;
        $salesCount = 0;
        if ($this->table('sales')) {
            $totalQ = $this->sinVentasAnuladas(DB::table('sales'), '');
            $this->applySalesTenantScope($totalQ, '');
            $countQ = $this->sinVentasAnuladas(DB::table('sales'), '');
            $this->applySalesTenantScope($countQ, '');
            $salesTotal = $this->col('sales', 'total') ? (float) $totalQ->sum('total') : 0.0;
            $salesCount = (int) $countQ->count();
        }
        $creditNotes = $this->allCreditNoteKpis();
        return response()->json([
            'sales_total' => $salesTotal,
            'sales_count' => $salesCount,
            'credit_note_total' => $creditNotes['credit_note_total'] ?? 0,
            'credit_note_count' => $creditNotes['credit_note_count'] ?? 0,
            'net_sales_total' => max(0, $salesTotal - (float)($creditNotes['credit_note_total'] ?? 0)),
            // Sumaba las compras de TODAS las empresas de la base (auditoría 26-09-2026).
            'purchases_total' => $this->col('purchase_orders', 'total') ? (float) $this->applyPurchaseTenant(DB::table('purchase_orders'), '')->sum('total') : 0.0,
            'products_count' => $this->productsVigentesCount(),
            'low_stock_count' => $this->lowStockCount(),
            'digemid_alert_count' => $this->activeDigemidAlertsCount(),
        ]);
    }

    public function dashboard(Request $request)
    {
        // Blindaje de rol: reporte del negocio, vedado al cajero (vendedor).
        \App\Support\Roles::requiereNegocio($request->user());
        $range = $this->resolveRange($request->query('period', 'month'), $request->query('from'), $request->query('to'));
        $from = $range['from'];
        $to = $range['to'];
        $groupMode = in_array($range['period'], ['quarter', 'year']) ? 'month' : 'day';
        $sales = $this->salesKpis($from, $to);
        $creditNotes = $this->creditNoteKpis($from, $to);
        $purchases = $this->purchaseKpis($from, $to);
        $inventory = $this->inventoryKpis();
        $cash = $this->cashKpis($from, $to);
        $compliance = $this->complianceKpis();
        $kpis = array_merge($sales, $creditNotes, $purchases, $inventory, $cash, $compliance);
        $alerts = $this->operationalAlerts($kpis);

        // Margen/utilidad de VENTA (gross_margin(_pct), margin, profit en KPIs,
        // by_category y top_products): SOLO gerencial. ocultarCostos() los anula
        // en profundidad para el resto SIN tocar el costo de COMPRA (rol compras).
        return \App\Support\EtagCondicional::jsonEstable($request, \App\Support\Roles::ocultarCostos([
            'source' => 'postgres_reporting_v64',
            'generated_at' => Carbon::now()->toIso8601String(),
            'filters' => ['period' => $range['period'], 'from' => $from->toDateString(), 'to' => $to->toDateString(), 'group_mode' => $groupMode],
            'kpis' => $kpis,
            'trends' => [
                'sales' => $this->salesTrend($from, $to, $groupMode),
                'purchases' => $this->purchaseTrend($from, $to, $groupMode),
                'inventory_movements' => $this->inventoryMovementTrend($from, $to, $groupMode),
            ],
            'sales' => [
                'by_payment_method' => $this->salesByPaymentMethod($from, $to),
                'by_document_type' => $this->salesByDocumentType($from, $to),
                'by_category' => $this->salesByCategory($from, $to),
                'top_products' => $this->topProducts($from, $to),
                'top_customers' => $this->topCustomers($from, $to),
                'recent' => $this->recentSales(),
            ],
            'credit_notes' => [
                'recent' => $this->recentCreditNotes($from, $to),
            ],
            'purchases' => [
                'by_status' => $this->purchasesByStatus($from, $to),
                'by_provider' => $this->purchasesByProvider($from, $to),
                'recent' => $this->recentPurchases(),
                'pending_receipts' => $this->pendingPurchaseReceipts(),
                'accounts_payable' => $this->accountsPayable(),
            ],
            'inventory' => [
                'low_stock' => $this->lowStockRows(),
                'expiring_lots' => $this->expiringLots(),
                'quarantine_lots' => $this->quarantineLots(),
                'kardex_recent' => $this->recentInventoryMovements(),
                'valuation_by_category' => $this->valuationByCategory(),
                'movement_types' => $this->inventoryMovementTypes($from, $to),
            ],
            'alerts' => $alerts,
            'health' => $this->databaseHealth($request),
            'executive_summary' => $this->executiveSummary($kpis, $alerts),
        ], $request->user()), ['generated_at']);
    }

    public function sales(Request $request)
    {
        // FIX: el límite fijo de 2000 (sin paginación real) cortaba en seco
        // reportes de compañías con historiales importados grandes — el
        // usuario veía "2000 de 20273" sin ningún aviso de que había más.
        // Se sube el techo y se informa total real + si quedó truncado para
        // que el frontend pueda avisar en vez de mostrar datos incompletos
        // en silencio.
        $limit = $request->query('export_scope') === 'all' ? null : 25000;
        [$rows, $totalCount] = $this->salesReportRowsWithTotal($request, $limit);

        // Agrupación (día, cajero, cliente, comprobante, estado, pago): la
        // pantalla lee `groups` cuando group_by != none. Solo la exportación
        // la calculaba, así que la vista agrupada salía vacía.
        $groupBy = (string) $request->query('group_by', 'none');
        $groups = $groupBy !== 'none' ? $this->salesReportGroups($rows, $groupBy) : [];

        return \App\Support\EtagCondicional::jsonEstable($request, [
            'source' => 'postgres_sales_report_v66',
            'generated_at' => Carbon::now()->toIso8601String(),
            'filters' => $this->salesReportFilters($request),
            'summary' => $this->salesReportSummary($rows),
            'rows' => $rows,
            'groups' => $groups,
            'total_matching' => $totalCount,
            'truncated' => $limit !== null && $totalCount > count($rows),
        ], ['generated_at']);
    }

    /**
     * GET /reports/sales-forecast?dias=30&horizonte=30
     * Pronóstico de ventas a partir del comportamiento diario reciente.
     *
     * Método (explicable, sin cajas negras):
     *  1. Serie diaria de los últimos `dias` días completos (hoy queda fuera:
     *     está a medias): venta, tickets, unidades, costo y utilidad.
     *  2. Índice por día de semana (promedio del día / promedio general) para
     *     capturar el patrón semanal de la botica.
     *  3. Regresión lineal sobre la venta desestacionalizada → tendencia diaria.
     *  4. Pronóstico día a día del horizonte = tendencia × índice del día; banda
     *     ±1.28σ (80%) con el error histórico del ajuste. Las unidades siguen la
     *     misma tendencia relativa; la utilidad usa el margen promedio del
     *     período (costo actual del producto, igual que Rentabilidad).
     */
    public function salesForecast(Request $request)
    {
        \App\Support\Roles::requiereNegocio($request->user());
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $tid = isset($tenant->id) ? (int) $tenant->id : null;
        if (! $tid || ! $this->table('sales')) return response()->json(['insuficiente' => true, 'history' => [], 'forecast' => []]);

        $dias = max(7, min(180, (int) $request->query('dias', 30)));
        $horizonte = max(1, min(90, (int) $request->query('horizonte', 30)));
        $verCostos = \App\Support\Permisos\Permisos::puede($request->user(), 'costs:read');
        return response()->json($this->forecastData($tid, $dias, $horizonte, $verCostos));
    }

    /**
     * Cálculo del pronóstico como arreglo. `$anchor` = último día de historia
     * (por defecto ayer): permite reconstruir "qué esperaba el pronóstico" al
     * inicio de un mes (Memoria de buenas decisiones compara lo vendido contra
     * el pronóstico hecho con los datos previos a ese mes).
     */
    public function forecastData(int $tid, int $dias, int $horizonte, bool $verCostos, ?Carbon $anchor = null): array
    {
        if (! $tid || ! $this->table('sales')) return ['insuficiente' => true, 'history' => [], 'forecast' => []];
        $hasItems = $this->table('sale_items');
        $hasCost = $hasItems && $this->col('products', 'cost');

        $ancla = ($anchor ? $anchor->copy() : Carbon::yesterday())->startOfDay();
        $hasta = $ancla->copy()->endOfDay();
        $desde = $ancla->copy()->subDays($dias - 1)->startOfDay();
        $void = "COALESCE(s.status,'') NOT IN ('anulado','anulada','cancelado','cancelled','void')";

        // Venta y tickets por día.
        $ventas = DB::table('sales as s')->where('s.company_id', $tid)
            ->whereBetween('s.created_at', [$desde, $hasta])->whereRaw($void)
            ->selectRaw('DATE(s.created_at) AS d, COALESCE(SUM(s.total),0) AS total, COUNT(*) AS tickets,
                MIN(EXTRACT(HOUR FROM s.created_at)) AS h_ini, MAX(EXTRACT(HOUR FROM s.created_at)) AS h_fin,
                COUNT(DISTINCT EXTRACT(HOUR FROM s.created_at)) AS horas')
            ->groupBy('d')->get()->keyBy('d');
        // Unidades y costo por día (para utilidad).
        $items = collect();
        if ($hasItems) {
            $q = DB::table('sale_items as si')->join('sales as s', 's.id', '=', 'si.sale_id')
                ->where('s.company_id', $tid)->whereBetween('s.created_at', [$desde, $hasta])->whereRaw($void);
            $linea = $this->col('sale_items', 'total') ? 'COALESCE(si.total, si.qty * COALESCE(si.unit_price,0))' : 'si.qty * COALESCE(si.unit_price,0)';
            if ($hasCost) {
                // Costo y venta "con costo" solo de productos con costo registrado (> 0):
                // así la utilidad no se infla con productos a los que nadie cargó costo.
                $q->leftJoin('products as p', 'p.id', '=', 'si.product_id')
                  ->selectRaw("DATE(s.created_at) AS d, COALESCE(SUM(si.qty),0) AS unidades,
                      COALESCE(SUM(CASE WHEN COALESCE(p.cost,0) > 0 THEN si.qty * p.cost ELSE 0 END),0) AS costo,
                      COALESCE(SUM(CASE WHEN COALESCE(p.cost,0) > 0 THEN {$linea} ELSE 0 END),0) AS venta_con_costo");
            } else {
                $q->selectRaw('DATE(s.created_at) AS d, COALESCE(SUM(si.qty),0) AS unidades, 0 AS costo, 0 AS venta_con_costo');
            }
            $items = $q->groupBy('d')->get()->keyBy('d');
        }

        // Serie continua (días sin venta en cero).
        $history = [];
        $cursor = $desde->copy();
        while ($cursor <= $hasta) {
            $d = $cursor->toDateString();
            $v = $ventas->get($d); $it = $items->get($d);
            $total = (float) ($v->total ?? 0);
            $costo = (float) ($it->costo ?? 0);
            $ventaConCosto = (float) ($it->venta_con_costo ?? 0);
            // Utilidad del día = venta de productos con costo registrado − su costo.
            $utilidad = $hasCost ? max(0.0, $ventaConCosto - $costo) : null;
            $ventaConCostoTotal = ($ventaConCostoTotal ?? 0) + $ventaConCosto;
            $history[] = [
                'fecha' => $d, 'dow' => (int) $cursor->dayOfWeekIso, 'total' => round($total, 2),
                'tickets' => (int) ($v->tickets ?? 0), 'unidades' => round((float) ($it->unidades ?? 0), 2),
                // Horario ATENDIDO ese día, deducido de las propias ventas: primera y
                // última hora con venta. No es el horario declarado, pero es el único
                // dato real, y es el que explica por qué un día rinde distinto.
                'h_ini' => $v && $v->h_ini !== null ? (int) $v->h_ini : null,
                'h_fin' => $v && $v->h_fin !== null ? (int) $v->h_fin : null,
                'horas' => (int) ($v->horas ?? 0),
                'costo' => $verCostos ? round($costo, 2) : null, 'utilidad' => ($verCostos && $utilidad !== null) ? round($utilidad, 2) : null,
            ];
            $cursor->addDay();
        }
        $n = count($history);
        $conVenta = count(array_filter($history, fn ($h) => $h['total'] > 0));
        $sumTotal = array_sum(array_column($history, 'total'));
        // 5 y no 7 (02-11): Import King arrancó el 25-10 y con 6 días ya quería ver la proyección.
        if ($conVenta < 5 || $sumTotal <= 0) {
            return ['insuficiente' => true, 'dias' => $dias, 'horizonte' => $horizonte, 'history' => $history, 'forecast' => [],
                'mensaje' => 'Se necesitan al menos 5 días con ventas en el período para proyectar.'];
        }

        // Índice por día de semana (1=lun … 7=dom), acotado.
        //
        // Los días recientes pesan más (vida media de 28 días): si la botica cambia
        // el horario de los sábados, el índice se adapta en un mes en vez de quedar
        // promediado con los tres meses anteriores. Con `dias=90` y todas las semanas
        // valiendo lo mismo, un cambio de horario reciente tardaba un trimestre en
        // notarse — que es exactamente por lo que el sábado fallaba.
        $prom = $sumTotal / $n;
        $peso = fn ($i) => pow(0.5, ($n - 1 - $i) / 28.0);
        $porDow = []; $wDow = []; $wTot = 0.0; $wSum = 0.0;
        foreach ($history as $i => $h) {
            $w = $peso($i);
            $porDow[$h['dow']][] = $h['total'];
            $wDow[$h['dow']]['w'] = ($wDow[$h['dow']]['w'] ?? 0) + $w;
            $wDow[$h['dow']]['v'] = ($wDow[$h['dow']]['v'] ?? 0) + $w * $h['total'];
            $wTot += $w; $wSum += $w * $h['total'];
        }
        $promPond = $wTot > 0 ? $wSum / $wTot : $prom;
        $idx = array_fill(1, 7, 1.0);
        foreach ($wDow as $dw => $acc) {
            if (($acc['w'] ?? 0) <= 0 || $promPond <= 0) continue;
            $idx[$dw] = max(0.4, min(2.0, ($acc['v'] / $acc['w']) / $promPond));
        }

        // Regresión lineal sobre venta desestacionalizada.
        $pts = [];
        foreach ($history as $i => $h) $pts[] = ['x' => $i, 'y' => $h['total'] / $idx[$h['dow']]];
        $sx = array_sum(array_column($pts, 'x')); $sy = array_sum(array_column($pts, 'y'));
        $sxy = 0.0; $sxx = 0.0;
        foreach ($pts as $pt) { $sxy += $pt['x'] * $pt['y']; $sxx += $pt['x'] * $pt['x']; }
        $den = $n * $sxx - $sx * $sx;
        $b = $den != 0 ? ($n * $sxy - $sx * $sy) / $den : 0.0;   // tendencia diaria (S/ por día)
        // Acota la pendiente: a lo largo del período no puede mover el nivel más
        // del 60% del promedio (evita proyecciones absurdas por rachas atípicas).
        $maxB = $n > 1 ? 0.6 * $prom / ($n - 1) : 0.0;
        $b = max(-$maxB, min($maxB, $b));
        $a = ($sy - $b * $sx) / $n;
        $nivelFin = max(0.25 * $prom, $a + $b * ($n - 1)); // nivel al cierre del período, con piso
        // El error se mide con el MISMO peso por recencia que el índice: si un día
        // cambió de comportamiento hace un mes, sus fallos recientes pesan más y la
        // banda de ese día se ensancha sola, sin penalizaciones inventadas.
        $sse = 0.0; $wErr = 0.0; $sseDow = []; $wDowErr = []; $nDow = [];
        foreach ($history as $i => $h) {
            $fit = max(0, ($a + $b * $i) * $idx[$h['dow']]);
            $e2 = ($h['total'] - $fit) ** 2;
            $w = $peso($i);
            $sse += $w * $e2; $wErr += $w;
            $sseDow[$h['dow']] = ($sseDow[$h['dow']] ?? 0) + $w * $e2;
            $wDowErr[$h['dow']] = ($wDowErr[$h['dow']] ?? 0) + $w;
            $nDow[$h['dow']] = ($nDow[$h['dow']] ?? 0) + 1;
        }
        $sigma = $wErr > 0 ? sqrt($sse / $wErr) : 0.0;
        // Banda POR DÍA DE SEMANA. Con pocas muestras se mezcla con la sigma general:
        // no se puede caracterizar un sábado con tres sábados.
        $sigmaDow = array_fill(1, 7, $sigma);
        foreach ($sseDow as $dw => $v) {
            $k = $nDow[$dw]; $wd = $wDowErr[$dw];
            if ($wd <= 0) continue;
            $sd = sqrt($v / $wd);
            $sigmaDow[$dw] = ($k * $sd + 4 * $sigma) / ($k + 4);
        }

        // Ratios del período para unidades y utilidad.
        $sumUnid = array_sum(array_column($history, 'unidades'));
        $unidPorSol = $sumTotal > 0 ? $sumUnid / $sumTotal : 0;
        $sumUtil = $verCostos ? array_sum(array_map(fn ($h) => (float) ($h['utilidad'] ?? 0), $history)) : null;
        $ventaConCostoTotal = (float) ($ventaConCostoTotal ?? 0);
        // Margen real de los productos con costo registrado; se asume el mismo margen
        // para el resto de la venta al proyectar (se informa la cobertura).
        $margen = ($verCostos && $ventaConCostoTotal > 0) ? max(0.0, min(0.95, $sumUtil / $ventaConCostoTotal)) : null;
        $coberturaCosto = $sumTotal > 0 ? round(min(100, $ventaConCostoTotal / $sumTotal * 100), 1) : 0;
        $utilPeriodoEstimada = $margen !== null ? $sumTotal * $margen : null;

        // Pronóstico día a día.
        $forecast = []; $f = $ancla->copy()->addDay()->startOfDay();
        $proyTotal = 0.0; $proyUnid = 0.0; $proyUtil = 0.0;
        for ($h = 0; $h < $horizonte; $h++) {
            $x = $n + $h;
            $dw = (int) $f->dayOfWeekIso;
            // Tendencia amortiguada (φ=0.94): cada día pesa menos hacia el futuro.
            $amort = (1 - pow(0.94, $h + 1)) / (1 - 0.94);
            $yhat = max(0, ($nivelFin + $b * $amort) * $idx[$dw]);
            $sg = $sigmaDow[$dw] ?? $sigma;
            $low = max(0, $yhat - 1.28 * $sg); $high = $yhat + 1.28 * $sg;
            $u = round($yhat * $unidPorSol, 1);
            $ut = $margen !== null ? round($yhat * $margen, 2) : null;
            $proyTotal += $yhat; $proyUnid += $u; if ($ut !== null) $proyUtil += $ut;
            $forecast[] = ['fecha' => $f->toDateString(), 'dow' => $dw, 'total' => round($yhat, 2), 'low' => round($low, 2), 'high' => round($high, 2), 'unidades' => $u, 'utilidad' => $ut];
            $f->addDay();
        }

        // Comparación: mismo largo del horizonte en la historia (los últimos H días).
        $ultimos = array_slice($history, -min($horizonte, $n));
        $baseTotal = array_sum(array_column($ultimos, 'total'));
        $variacion = $baseTotal > 0 ? round(($proyTotal - $baseTotal) / $baseTotal * 100, 1) : null;

        // Día de semana: índice, horario atendido y estabilidad.
        $nombres = [1 => 'Lunes', 2 => 'Martes', 3 => 'Miércoles', 4 => 'Jueves', 5 => 'Viernes', 6 => 'Sábado', 7 => 'Domingo'];
        // «los lunes», «los sábados»: los días que ya terminan en s no se pluralizan.
        $plural = [1 => 'lunes', 2 => 'martes', 3 => 'miércoles', 4 => 'jueves', 5 => 'viernes', 6 => 'sábados', 7 => 'domingos'];
        $porDia = []; $alertas = [];
        $corte = max(0, $n - 28);          // últimas 4 semanas frente al resto
        foreach ($idx as $dw => $v) {
            $recientes = []; $previos = []; $aperturas = []; $horas = []; $cierres = [];
            foreach ($history as $i => $h) {
                if ($h['dow'] !== $dw || $h['total'] <= 0) continue;
                if ($i >= $corte) { $recientes[] = $h; } else { $previos[] = $h; }
                if ($h['h_ini'] !== null) { $aperturas[] = $h['h_ini']; $cierres[] = $h['h_fin']; $horas[] = $h['horas']; }
            }
            $media = fn (array $xs, string $k) => $xs ? array_sum(array_map(fn ($x) => $x[$k], $xs)) / count($xs) : null;
            $mediaR = $media($recientes, 'total'); $mediaP = $media($previos, 'total');
            $fila = [
                'dow' => $dw, 'dia' => $nombres[$dw], 'indice' => round($v, 2), 'promedio' => round($promPond * $v, 2),
                'apertura' => $aperturas ? round(array_sum($aperturas) / count($aperturas), 1) : null,
                'cierre' => $cierres ? round(array_sum($cierres) / count($cierres), 1) : null,
                'horas' => $horas ? round(array_sum($horas) / count($horas), 1) : null,
                'variacion_apertura' => $aperturas ? round($this->desviacion($aperturas), 1) : null,
                'dias_con_venta' => count($recientes) + count($previos),
                'confianza' => null, 'cambio_pct' => null,
            ];
            // ¿Cambió respecto de las semanas anteriores?
            if ($mediaR !== null && $mediaP !== null && $mediaP > 0 && count($recientes) >= 3 && count($previos) >= 3) {
                $fila['cambio_pct'] = round(($mediaR - $mediaP) / $mediaP * 100, 1);
                if (abs($fila['cambio_pct']) >= 20) {
                    $alertas[] = [
                        'tipo' => 'cambio_venta', 'dow' => $dw,
                        'titulo' => 'Los ' . $plural[$dw] . ($fila['cambio_pct'] > 0 ? ' están vendiendo más' : ' están vendiendo menos'),
                        'detalle' => 'Las últimas 4 semanas promedian ' . $this->soles($mediaR) . ' frente a ' . $this->soles($mediaP) . ' antes (' . ($fila['cambio_pct'] > 0 ? '+' : '') . $fila['cambio_pct'] . '%). El pronóstico ya da más peso a las semanas recientes, pero con pocos datos nuevos todavía arrastra el promedio anterior.',
                    ];
                }
            }
            // Horario: apertura muy variable = el día menos predecible.
            if ($fila['variacion_apertura'] !== null && $fila['variacion_apertura'] >= 1.5 && count($aperturas) >= 4) {
                $fila['confianza'] = 'baja';
                $alertas[] = [
                    'tipo' => 'horario_inestable', 'dow' => $dw,
                    'titulo' => 'Los ' . $plural[$dw] . ' abren a horas muy distintas',
                    'detalle' => 'Entre las ' . min($aperturas) . ':00 y las ' . max($aperturas) . ':00 según la semana, con ' . $fila['horas'] . ' horas de atención en promedio. Es el día menos predecible: para ese día conviene mirar el rango probable y no solo la cifra central.',
                ];
            }
            // Horario que se acortó o se alargó de forma sostenida.
            $hR = []; $hP = [];
            foreach ($history as $i => $h) {
                if ($h['dow'] !== $dw || $h['h_ini'] === null) continue;
                if ($i >= $corte) { $hR[] = $h; } else { $hP[] = $h; }
            }
            if (count($hR) >= 3 && count($hP) >= 3) {
                $horasR = array_sum(array_column($hR, 'horas')) / count($hR);
                $horasP = array_sum(array_column($hP, 'horas')) / count($hP);
                $iniR = array_sum(array_column($hR, 'h_ini')) / count($hR);
                $iniP = array_sum(array_column($hP, 'h_ini')) / count($hP);
                if (abs($horasR - $horasP) >= 1.5 || abs($iniR - $iniP) >= 1.5) {
                    $alertas[] = [
                        'tipo' => 'cambio_horario', 'dow' => $dw,
                        'titulo' => 'Cambió el horario de los ' . $plural[$dw],
                        'detalle' => 'Antes atendían ' . round($horasP, 1) . ' horas desde las ' . round($iniP) . ':00; en las últimas 4 semanas, ' . round($horasR, 1) . ' horas desde las ' . round($iniR) . ':00. ' . ($horasR < $horasP ? 'Menos horas abiertos explican parte de la caída de ese día.' : 'Más horas abiertos explican parte de la subida de ese día.'),
                    ];
                }
            }
            $porDia[] = $fila;
        }

        // Productos con más venta en el período y su demanda proyectada.
        $top = [];
        if ($hasItems) {
            $hasServicio = $this->col('products', 'is_service');
            $rows = DB::table('sale_items as si')->join('sales as s', 's.id', '=', 'si.sale_id')
                ->leftJoin('products as p', 'p.id', '=', 'si.product_id')
                ->where('s.company_id', $tid)->whereBetween('s.created_at', [$desde, $hasta])->whereRaw($void)
                ->whereNotNull('si.product_id')
                ->selectRaw("si.product_id, MAX(p.name) AS name, COALESCE(MAX(p.stock),0) AS stock, SUM(si.qty) AS unidades, SUM({$linea}) AS venta" . ($hasServicio ? ", BOOL_OR(COALESCE(p.is_service,false)) AS es_servicio" : ", false AS es_servicio") . ($hasCost ? ", SUM(si.qty * COALESCE(p.cost,0)) AS costo, MAX(COALESCE(p.cost,0)) AS cost_unit" : ", 0 AS costo, 0 AS cost_unit"))
                ->groupBy('si.product_id')->orderByDesc('venta')->limit(12)->get();
            // Nivel diario proyectado vs. promedio del período: tendencia global aplicada al producto.
            $factor = ($prom > 0 && $horizonte > 0) ? max(0.2, min(3.0, ($proyTotal / $horizonte) / $prom)) : 1.0;
            foreach ($rows as $r) {
                $ritmo = (float) $r->unidades / $n; // unidades por día
                $proy = round($ritmo * $horizonte * $factor, 1);
                $stock = (float) $r->stock;
                $esServicio = (bool) $r->es_servicio;
                $top[] = [
                    'es_servicio' => $esServicio,
                    'product_id' => (int) $r->product_id, 'name' => $r->name, 'unidades' => round((float) $r->unidades, 1), 'venta' => round((float) $r->venta, 2),
                    'utilidad' => ($verCostos && $hasCost && (float) $r->cost_unit > 0) ? round((float) $r->venta - (float) $r->costo, 2) : null,
                    'proyeccion_unidades' => $proy, 'stock' => $stock,
                    'dias_stock' => (! $esServicio && $ritmo > 0) ? round($stock / ($ritmo * max(0.2, $factor)), 1) : null,
                    'riesgo_quiebre' => ! $esServicio && $ritmo > 0 && $stock < $proy,
                ];
            }
        }

        return [
            'dias' => $dias, 'horizonte' => $horizonte, 'desde' => $desde->toDateString(), 'hasta' => $hasta->toDateString(),
            'insuficiente' => false, 'ver_costos' => $verCostos,
            'history' => $history, 'forecast' => $forecast, 'por_dia_semana' => $porDia, 'top_productos' => $top, 'alertas' => $alertas,
            'resumen' => [
                'venta_periodo' => round($sumTotal, 2), 'venta_base_comparable' => round($baseTotal, 2), 'venta_proyectada' => round($proyTotal, 2), 'variacion_pct' => $variacion,
                'unidades_periodo' => round($sumUnid, 1), 'unidades_proyectadas' => round($proyUnid, 1),
                'utilidad_periodo' => $verCostos ? round((float) $sumUtil, 2) : null, 'utilidad_periodo_estimada' => $utilPeriodoEstimada !== null ? round($utilPeriodoEstimada, 2) : null,
                'utilidad_proyectada' => $verCostos ? round($proyUtil, 2) : null,
                'margen_promedio_pct' => $margen !== null ? round($margen * 100, 1) : null, 'cobertura_costo_pct' => $coberturaCosto,
                'tendencia_diaria' => round($b, 2), 'tendencia_semanal_pct' => $prom > 0 ? round($b * 7 / $prom * 100, 1) : null,
                'promedio_diario' => round($prom, 2), 'tickets_periodo' => array_sum(array_column($history, 'tickets')),
                'sigma' => round($sigma, 2), 'dias_con_venta' => $conVenta,
            ],
            'metodo' => 'Tendencia lineal amortiguada sobre la venta diaria, ajustada por día de semana con más peso a las semanas recientes (vida media 28 días). La banda del 80% se calcula por día de semana: un día con horario inestable sale con rango más ancho. El horario de cada día se deduce de la primera y la última venta. Hoy no entra en la historia (día en curso). La utilidad usa el costo actual del producto.',
        ];
    }

    // ── Plan de acción sobre el pronóstico ─────────────────────────────────────

    /** GET /reports/sales-forecast/plan?horizonte=30 */
    public function salesForecastPlan(Request $request)
    {
        \App\Support\Roles::requiereNegocio($request->user());
        $tid = $this->tenantIdOrFail();
        $h = $this->horizontePlan($request);
        if (! Schema::hasTable('sales_strategy_plans')) return response()->json(['plan' => null, 'horizonte' => $h, 'persistencia' => false]);
        $row = DB::table('sales_strategy_plans')->where('company_id', $tid)->where('horizonte', $h)->first();
        return response()->json(['plan' => $row ? json_decode($row->plan_json, true) : null, 'horizonte' => $h, 'persistencia' => true, 'updated_at' => $row->updated_at ?? null]);
    }

    /** PUT /reports/sales-forecast/plan?horizonte=30  body: {plan:{meta_total, palancas, acciones, notas}} */
    public function salesForecastPlanSave(Request $request)
    {
        \App\Support\Roles::requiereNegocio($request->user());
        $tid = $this->tenantIdOrFail();
        $h = $this->horizontePlan($request);
        if (! Schema::hasTable('sales_strategy_plans')) return response()->json(['message' => 'Falta la migración sales_strategy_plans en el servidor.'], 409);
        $plan = $request->input('plan');
        if (! is_array($plan)) return response()->json(['message' => 'Plan inválido.'], 422);
        $limpio = [
            'meta_total' => isset($plan['meta_total']) && is_numeric($plan['meta_total']) ? round((float) $plan['meta_total'], 2) : null,
            'palancas' => [],
            'acciones' => [],
            'notas' => mb_substr((string) ($plan['notas'] ?? ''), 0, 2000),
        ];
        foreach (['trafico_pct', 'ticket_pct', 'recuperacion_pct', 'descuento_pct', 'recuperacion_base_mensual'] as $k) {
            $v = $plan['palancas'][$k] ?? 0;
            $limpio['palancas'][$k] = is_numeric($v) ? max($k === 'recuperacion_base_mensual' ? 0 : -50, min($k === 'recuperacion_base_mensual' ? 1e7 : 200, (float) $v)) : 0;
        }
        foreach (array_slice(is_array($plan['acciones'] ?? null) ? $plan['acciones'] : [], 0, 60) as $a) {
            if (! is_array($a) || trim((string) ($a['texto'] ?? '')) === '') continue;
            $limpio['acciones'][] = [
                'id' => mb_substr((string) ($a['id'] ?? uniqid('a')), 0, 24), 'texto' => mb_substr(trim((string) $a['texto']), 0, 300),
                'palanca' => mb_substr((string) ($a['palanca'] ?? ''), 0, 32), 'responsable' => mb_substr((string) ($a['responsable'] ?? ''), 0, 80),
                'fecha' => preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) ($a['fecha'] ?? '')) ? $a['fecha'] : null, 'hecho' => ! empty($a['hecho']),
            ];
        }
        DB::table('sales_strategy_plans')->updateOrInsert(
            ['company_id' => $tid, 'horizonte' => $h],
            ['plan_json' => json_encode($limpio, JSON_UNESCAPED_UNICODE), 'updated_by' => optional($request->user())->id, 'updated_at' => now(), 'created_at' => now()]
        );
        return response()->json(['ok' => true, 'plan' => $limpio, 'horizonte' => $h]);
    }

    /**
     * POST /reports/sales-forecast/plan/sugerir
     * Gemini propone palancas y acciones a partir del resumen del pronóstico
     * (y, si viene, del resumen de perfiles de compra). Solo agregados.
     */
    public function salesForecastPlanSugerir(Request $request)
    {
        \App\Support\Roles::requiereNegocio($request->user());
        $this->tenantIdOrFail();
        $ctx = [
            'pronostico' => array_intersect_key((array) $request->input('resumen', []), array_flip(['venta_periodo', 'venta_proyectada', 'variacion_pct', 'tendencia_semanal_pct', 'promedio_diario', 'margen_promedio_pct', 'utilidad_proyectada', 'tickets_periodo', 'unidades_periodo'])),
            'horizonte_dias' => (int) $request->input('horizonte', 30),
            'meta_total' => $request->input('meta_total'),
            'perfiles_compra' => array_intersect_key((array) $request->input('perfiles', []), array_flip(['perdiendo', 'valor_mensual_perdiendo', 'por_vencer', 'valor_mensual_por_vencer', 'perfiles_identificados', 'perfiles_anonimos'])),
            'top_productos' => array_map(fn ($p) => ['nombre' => mb_substr((string) ($p['name'] ?? ''), 0, 60), 'venta' => $p['venta'] ?? null, 'riesgo_quiebre' => $p['riesgo_quiebre'] ?? false], array_slice((array) $request->input('top_productos', []), 0, 8)),
        ];
        $res = $this->narrateJson(
            'asesor comercial de una tienda peruana de perfumes árabes que vende por mayor y menor (tienda web y WhatsApp)',
            $ctx,
            'Propón un plan de acción realista para los próximos días que revierta o refuerce la tendencia. Devuelve {"comentario":"<2 frases con el diagnóstico>","palancas":{"trafico_pct":<0-40>,"ticket_pct":<0-25>,"recuperacion_pct":<0-60>,"descuento_pct":<0-15>},"acciones":[{"texto":"<acción concreta, máx 18 palabras>","palanca":"trafico"|"ticket"|"recuperacion"|"descuento"|"stock"}]} con 5 a 8 acciones. Las palancas son los porcentajes de mejora esperados sobre la proyección base; sé conservador. No hay descuentos salvo en compras desde S/ 10 000: deja descuento_pct en 0 o muy bajo y no propongas descuentos generales (mejor preventas, sets, lanzamientos, campañas de temporada o remates). Si hay perfiles perdiendo fidelización, incluye acciones de WhatsApp para los identificados (sobre todo revendedores) y de registro de DNI/celular en cada venta. Si hay productos con riesgo de quiebre, incluye reposición.',
            2048
        );
        if (! is_array($res)) {
            return response()->json(['sugerido' => false, 'comentario' => 'La IA no está disponible ahora; puedes armar el plan a mano con las palancas.', 'palancas' => null, 'acciones' => []]);
        }
        $pal = [];
        foreach (['trafico_pct' => 40, 'ticket_pct' => 25, 'recuperacion_pct' => 60, 'descuento_pct' => 15] as $k => $max) {
            $v = $res['palancas'][$k] ?? 0; $pal[$k] = is_numeric($v) ? max(0, min($max, round((float) $v, 1))) : 0;
        }
        $acc = [];
        foreach (array_slice(is_array($res['acciones'] ?? null) ? $res['acciones'] : [], 0, 10) as $a) {
            if (! is_array($a) || trim((string) ($a['texto'] ?? '')) === '') continue;
            $acc[] = ['id' => uniqid('ia'), 'texto' => mb_substr(trim((string) $a['texto']), 0, 300), 'palanca' => in_array($a['palanca'] ?? '', ['trafico', 'ticket', 'recuperacion', 'descuento', 'stock'], true) ? $a['palanca'] : '', 'responsable' => '', 'fecha' => null, 'hecho' => false];
        }
        return response()->json(['sugerido' => true, 'comentario' => mb_substr((string) ($res['comentario'] ?? ''), 0, 600), 'palancas' => $pal, 'acciones' => $acc]);
    }

    /** Desviación estándar muestral, para medir qué tan estable es un horario. */
    private function desviacion(array $xs): float
    {
        $k = count($xs);
        if ($k < 2) return 0.0;
        $m = array_sum($xs) / $k;
        $v = 0.0; foreach ($xs as $x) $v += ($x - $m) ** 2;
        return sqrt($v / ($k - 1));
    }

    private function soles(float $v): string { return 'S/ ' . number_format($v, 2); }

    private function tenantIdOrFail(): int
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $tid = isset($tenant->id) ? (int) $tenant->id : 0;
        if (! $tid) abort(400, 'Empresa no resuelta.');
        return $tid;
    }

    private function horizontePlan(Request $request): int
    {
        $h = (int) $request->query('horizonte', $request->input('horizonte', 30));
        return in_array($h, [7, 14, 30, 60], true) ? $h : 30; // 60: «los próximos dos meses» (perfumería)
    }

    public function salesExport(Request $request)
    {
        $isAllExport = $request->query('export_scope') === 'all';
        $rows = $this->salesReportRows($request, $isAllExport ? null : 10000);
        $groupBy = (string) $request->query('group_by', 'none');
        $exportRows = $groupBy !== 'none' ? $this->salesReportGroups($rows, $groupBy) : $rows;
        $from = $request->query('date_from', Carbon::now()->startOfMonth()->toDateString());
        $to = $request->query('date_to', Carbon::today()->toDateString());
        $filename = $isAllExport ? 'reporte_ventas_todo.xls' : 'reporte_ventas_' . $from . '_' . $to . '.xls';
        $headers = $groupBy !== 'none'
            ? ['Grupo', 'Comprobantes', 'Items', 'Unidades', 'NC', 'Total']
            : ['Fecha', 'Hora', 'Comprobante', 'Cliente', 'Documento cliente', 'Tipo', 'Pago', 'Cajero', 'Estado', 'Items', 'Unidades', 'Total', 'NC', 'Ult. NC'];

        $html = '<html><head><meta charset="UTF-8"></head><body>';
        $html .= '<table border="1"><thead><tr>';
        foreach ($headers as $h) $html .= '<th>' . $this->xls($h) . '</th>';
        $html .= '</tr></thead><tbody>';
        foreach ($exportRows as $r) {
            $html .= '<tr>';
            $vals = $groupBy !== 'none'
                ? [$r['label'] ?? '', $r['sales_count'] ?? 0, $r['items_count'] ?? 0, $r['qty'] ?? 0, $r['credit_note_total'] ?? 0, $r['total'] ?? 0]
                : [
                    $r['fecha'] ?? '',
                    $r['hora'] ?? '',
                    $r['number'] ?? '',
                    $r['customer_name'] ?? '',
                    $r['customer_document'] ?? '',
                    $r['document_type'] ?? '',
                    $r['payment_method'] ?? '',
                    $r['cashier'] ?? '',
                    $r['status'] ?? '',
                    $r['items_count'] ?? 0,
                    $r['qty'] ?? 0,
                    $r['total'] ?? 0,
                    $r['credit_note_total'] ?? 0,
                    $r['last_credit_note_code'] ?? '',
                ];
            foreach ($vals as $v) $html .= '<td>' . $this->xls($v) . '</td>';
            $html .= '</tr>';
        }
        $html .= '</tbody></table></body></html>';

        return response($html, 200, [
            'Content-Type' => 'application/vnd.ms-excel; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="' . $filename . '"',
            'Cache-Control' => 'max-age=0, no-cache, must-revalidate, proxy-revalidate',
        ]);
    }

    public function export(Request $request)
    {
        // Blindaje de rol: reporte del negocio, vedado al cajero (vendedor).
        \App\Support\Roles::requiereNegocio($request->user());
        $range = $this->resolveRange($request->query('period', 'month'), $request->query('from'), $request->query('to'));
        $type = (string) $request->query('type', 'sales');
        $rows = [];
        if ($type === 'inventory') {
            $rows[] = ['producto', 'lote', 'vence', 'stock', 'minimo', 'costo', 'precio', 'estado'];
            foreach ($this->expiringLots(1000) as $r) {
                $rows[] = [$r->product_name, $r->lot, $r->expiry, $r->stock, $r->min_stock, $r->cost, $r->price, $r->status];
            }
        } elseif ($type === 'purchases') {
            $rows[] = ['fecha', 'oc', 'proveedor', 'estado', 'total'];
            foreach ($this->purchaseRows($range['from'], $range['to'], 1000) as $r) {
                $rows[] = [$r->created_at, $r->code, $r->provider, $r->status, $r->total];
            }
        } else {
            $rows[] = ['fecha', 'comprobante', 'cliente', 'documento', 'pago', 'estado', 'total'];
            foreach ($this->saleRows($range['from'], $range['to'], 1000) as $r) {
                $rows[] = [$r->created_at, $r->number, $r->customer_name, $r->document_type, $r->payment_method, $r->status, $r->total];
            }
        }
        return response()->json(['source' => 'postgres_reporting_export_v64', 'generated_at' => Carbon::now()->toIso8601String(), 'type' => $type, 'filters' => ['period' => $range['period'], 'from' => $range['from']->toDateString(), 'to' => $range['to']->toDateString()], 'rows' => $rows]);
    }



    public function bestsellers(Request $request)
    {
        // Blindaje de rol: reporte del negocio, vedado al cajero (vendedor).
        \App\Support\Roles::requiereNegocio($request->user());
        $rows = $this->bestsellerRows($request);

        return response()->json([
            'source' => 'postgres_pos_bestsellers_v69',
            'generated_at' => Carbon::now()->toIso8601String(),
            'filters' => [
                'period' => $rows['filters']['period'],
                'from' => $rows['filters']['from'],
                'to' => $rows['filters']['to'],
                'metric' => $rows['filters']['metric'],
                'limit' => $rows['filters']['limit'],
                'category' => $rows['filters']['category'],
                'search' => $rows['filters']['search'],
                'stock_mode' => $rows['filters']['stock_mode'],
                'include_no_sales' => $rows['filters']['include_no_sales'],
                'include_rx' => $rows['filters']['include_rx'],
                'include_blocked' => $rows['filters']['include_blocked'],
            ],
            'summary' => $rows['summary'],
            'rows' => $rows['rows'],
        ]);
    }

    public function bestsellersExport(Request $request)
    {
        // Blindaje de rol: reporte del negocio, vedado al cajero (vendedor).
        \App\Support\Roles::requiereNegocio($request->user());
        $report = $this->bestsellerRows($request);
        $headers = ['Producto', 'Categoría', 'Stock', 'Vendido', 'Ventas', 'Margen', 'Tickets', 'Última venta'];
        $rows = array_map(function ($row) {
            return [
                $row->name ?? '',
                $row->category ?? '',
                $row->stock ?? 0,
                $row->sold_qty ?? 0,
                $row->sold_revenue ?? 0,
                $row->sold_margin ?? 0,
                $row->tickets_count ?? 0,
                $row->last_sold_at ?? '',
            ];
        }, $report['rows']->all());

        return $this->tableDownloadResponse(
            'reporte_productos_mas_vendidos',
            $headers,
            $rows,
            (string) $request->query('format', 'xls'),
            'Productos más vendidos',
        );
    }

    private function bestsellerRows(Request $request): array
    {
        if (! $this->table('products')) {
            return ['filters' => [], 'summary' => [], 'rows' => collect()];
        }

        $metric = in_array($request->query('metric', 'qty'), ['qty','revenue','margin','tickets','recency'], true) ? $request->query('metric', 'qty') : 'qty';
        $limit = min(48, max(4, (int) $request->query('limit', 12)));
        $period = $request->query('period', 'month');
        $range = $this->resolveRange($period === 'custom' ? 'custom' : $period, $request->query('date_from', $request->query('from')), $request->query('date_to', $request->query('to')));
        $from = $range['from'];
        $to = $range['to'];
        $includeNoSales = $this->boolQuery($request, 'include_no_sales', true);
        $includeRx = $this->boolQuery($request, 'include_rx', true);
        $includeBlocked = $this->boolQuery($request, 'include_blocked', false);
        $stockMode = in_array($request->query('stock_mode', 'available'), ['available','all','low_stock'], true) ? $request->query('stock_mode', 'available') : 'available';
        $category = trim((string) $request->query('category', ''));
        $search = trim((string) $request->query('search', ''));
        $companyRuc = preg_replace('/\\D+/', '', (string) $request->query('company_ruc', ''));

        $rows = collect();
        if ($this->table('sale_items') && $this->table('sales')) {
            $q = DB::table('sale_items as si')
                ->join('sales as s', 's.id', '=', 'si.sale_id')
                ->leftJoin('products as p', 'p.id', '=', 'si.product_id')
                ->leftJoin('categories as c', 'c.id', '=', 'p.category_id')
                ->selectRaw("COALESCE(MAX(NULLIF(p.name,'')), MAX(NULLIF(si.product_name,'')), 'Producto') as name, COALESCE(MAX(p.id), MAX(si.product_id)) as product_id, MAX(p.presentation) as presentation, MAX(p.active) as active, MAX(p.generic_name) as generic_name, MAX(p.chemical_compound) as chemical_compound, MAX(p.barcode) as barcode, MAX(p.lot) as lot, MAX(p.rs) as rs, MAX(p.sanitary_registry) as sanitary_registry, MAX(p.expiry) as expiry, COALESCE(MAX(p.stock),0) as stock, COALESCE(MAX(p.min_stock),0) as min_stock, COALESCE(MAX(p.price),0) as price, COALESCE(MAX(p.cost),0) as cost, COALESCE(MAX(p.status),'ok') as status, MAX(p.sale) as sale, COALESCE(BOOL_OR(p.fefo),true) as fefo, COALESCE(BOOL_OR(p.controlled),false) as controlled, COALESCE(BOOL_OR(p.prescription_required),false) as prescription_required, COALESCE(BOOL_OR(p.digemid_alert),false) as digemid_alert, COALESCE(MAX(c.name),'Sin categoria') as category, COALESCE(SUM(si.qty),0) as sold_qty, COALESCE(SUM(si.total),0) as sold_revenue, COUNT(DISTINCT s.id) as tickets_count, MAX(s.created_at) as last_sold_at, COALESCE(SUM(si.total - (si.qty * COALESCE(p.cost,0))),0) as sold_margin");
            $this->applyCreatedRange($q, 's', $from, $to);
            $this->applySalesTenantScope($q, 's');
            $this->sinVentasAnuladas($q, 's');
            if ($companyRuc && $this->col('sales', 'company_ruc')) {
                $q->where('s.company_ruc', $companyRuc);
            }
            $this->applyBestsellerProductFilters($q, $category, $search, $stockMode, $includeRx, $includeBlocked);
            $q->groupByRaw("COALESCE(p.id, si.product_id)");
            $rows = $q->get();
        }

        $soldIds = $rows->pluck('product_id')->filter()->map(fn ($v) => (int) $v)->unique()->values()->all();
        if ($includeNoSales && count($rows) < $limit) {
            $fill = DB::table('products as p')
                ->leftJoin('categories as c', 'c.id', '=', 'p.category_id')
                ->selectRaw("p.id as product_id, p.name as name, p.presentation, p.active, p.generic_name, p.chemical_compound, p.barcode, p.lot, p.rs, p.sanitary_registry, p.expiry, COALESCE(p.stock,0) as stock, COALESCE(p.min_stock,0) as min_stock, COALESCE(p.price,0) as price, COALESCE(p.cost,0) as cost, COALESCE(p.status,'ok') as status, p.sale, COALESCE(p.fefo,true) as fefo, COALESCE(p.controlled,false) as controlled, COALESCE(p.prescription_required,false) as prescription_required, COALESCE(p.digemid_alert,false) as digemid_alert, COALESCE(c.name,'Sin categoria') as category, 0::numeric as sold_qty, 0::numeric as sold_revenue, 0::integer as tickets_count, NULL::timestamp as last_sold_at, 0::numeric as sold_margin");
            if (count($soldIds)) {
                $fill->whereNotIn('p.id', $soldIds);
            }
            $this->applyBestsellerProductFilters($fill, $category, $search, $stockMode, $includeRx, $includeBlocked);
            $this->applyProductTenant($fill, 'p');
            $rows = $rows->merge($fill->orderBy('p.name')->limit($limit - count($rows))->get());
        }

        $sorted = $rows->map(function ($r) use ($metric) {
            $score = (float) ($r->sold_qty ?? 0);
            if ($metric === 'revenue') {
                $score = (float) ($r->sold_revenue ?? 0);
            } elseif ($metric === 'margin') {
                $score = (float) ($r->sold_margin ?? 0);
            } elseif ($metric === 'tickets') {
                $score = (float) ($r->tickets_count ?? 0);
            } elseif ($metric === 'recency') {
                $score = $r->last_sold_at ? strtotime((string) $r->last_sold_at) : 0;
            }
            $r->rank_score = $score;
            return $r;
        })->sort(function ($a, $b) {
            $cmp = ((float) $b->rank_score) <=> ((float) $a->rank_score);
            return $cmp !== 0 ? $cmp : strcmp((string) $a->name, (string) $b->name);
        })->take($limit)->values();

        $summary = [
            'products_count' => $sorted->count(),
            'sold_qty' => round((float) $sorted->sum('sold_qty'), 2),
            'sold_revenue' => round((float) $sorted->sum('sold_revenue'), 2),
            'sold_margin' => round((float) $sorted->sum('sold_margin'), 2),
            'tickets_count' => (int) $sorted->sum('tickets_count'),
        ];

        // Costo del producto y margen de venta: SOLO gerencial. Para el resto se
        // anulan: el margen (sold_margin) lo cubre ocultarCostos(); el costo de
        // producto (cost) se anula aquí explícitamente.
        if (! \App\Support\Roles::esGerencial($request->user())) {
            $sorted = $sorted->map(function ($r) {
                if (is_object($r) && property_exists($r, 'cost')) $r->cost = null;
                return $r;
            });
        }
        return \App\Support\Roles::ocultarCostos([
            'filters' => [
                'period' => $range['period'],
                'from' => $from->toDateString(),
                'to' => $to->toDateString(),
                'metric' => $metric,
                'limit' => $limit,
                'category' => $category,
                'search' => $search,
                'stock_mode' => $stockMode,
                'include_no_sales' => $includeNoSales,
                'include_rx' => $includeRx,
                'include_blocked' => $includeBlocked,
            ],
            'summary' => $summary,
            'rows' => $sorted,
        ], $request->user());
    }

    public function salesItems(Request $request)
    {
        // Blindaje de rol: reporte del negocio, vedado al cajero (vendedor).
        \App\Support\Roles::requiereNegocio($request->user());
        $rows = $this->salesItemReportRows($request, 25000);
        $groups = $this->salesItemReportGroups($rows, (string) $request->query('group_by', 'none'));
        $summary = $this->salesItemReportSummary($rows);
        return \App\Support\EtagCondicional::jsonEstable($request, [
            'source' => 'postgres_sales_item_report_v65',
            'generated_at' => Carbon::now()->toIso8601String(),
            'filters' => $this->salesItemReportFilters($request),
            'summary' => $summary,
            'rows' => $rows,
            'groups' => $groups,
        ], ['generated_at']);
    }

    public function salesItemsExport(Request $request)
    {
        // Blindaje de rol: reporte del negocio, vedado al cajero (vendedor).
        \App\Support\Roles::requiereNegocio($request->user());
        $rows = $this->salesItemReportRows($request, 10000);
        $groupBy = (string) $request->query('group_by', 'none');
        $groups = $this->salesItemReportGroups($rows, $groupBy);
        $exportRows = $groupBy !== 'none' ? $groups : $rows;
        $headers = $groupBy !== 'none'
            ? ['Grupo', 'Comprobantes', 'Lineas', 'Cantidad', 'Op. gravada', 'IGV', 'Total']
            : ['Fecha', 'Hora', 'Comprobante', 'Tipo', 'Cliente', 'Doc. cliente', 'Pago', 'Estado', 'Cajero', 'Producto', 'Lote', 'RS', 'Cantidad', 'P. Unitario', 'Valor venta', 'IGV', 'Total'];

        $html = '<html><head><meta charset="UTF-8"></head><body>';
        $html .= '<table border="1"><thead><tr>';
        foreach ($headers as $h) $html .= '<th>' . $this->xls($h) . '</th>';
        $html .= '</tr></thead><tbody>';
        foreach ($exportRows as $r) {
            $html .= '<tr>';
            if ($groupBy !== 'none') {
                $vals = [$r['label'], $r['sales_count'], $r['lines_count'], $r['qty'], $r['base'], $r['igv'], $r['total']];
            } else {
                $vals = [$r['fecha'], $r['hora'], $r['comprobante'], $r['tipo_comprobante'], $r['cliente'], $r['documento_cliente'], $r['metodo_pago'], $r['estado'], $r['cajero'], $r['producto'], $r['lote'], $r['registro_sanitario'], $r['cantidad'], $r['precio_unitario'], $r['valor_venta'], $r['igv'], $r['total']];
            }
            foreach ($vals as $v) $html .= '<td>' . $this->xls($v) . '</td>';
            $html .= '</tr>';
        }
        $html .= '</tbody></table></body></html>';

        $from = $request->query('date_from', Carbon::today()->toDateString());
        $to = $request->query('date_to', Carbon::today()->toDateString());
        $filename = 'reporte_items_ventas_pos_' . $from . '_' . $to . '.xls';
        return response($html, 200, [
            'Content-Type' => 'application/vnd.ms-excel; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="' . $filename . '"',
            'Cache-Control' => 'max-age=0, no-cache, must-revalidate, proxy-revalidate',
        ]);
    }

    public function saleDocument($id)
    {
        if (! $this->table('sales')) return response()->json(['message' => 'Tabla sales no existe.'], 404);
        $saleQuery = DB::table('sales as s')
            ->leftJoin('users as u', 'u.id', '=', 's.user_id')
            ->leftJoin('cash_sessions as cs', 'cs.id', '=', 's.cash_session_id')
            ->selectRaw("s.*, COALESCE(u.name,'Cajero') as cashier_name, cs.code as cash_session_code");
        if ($this->table('customers') && $this->col('sales', 'customer_id')) {
            $saleQuery->leftJoin('customers as c', 'c.id', '=', 's.customer_id');
            $saleQuery->addSelect([
                DB::raw("COALESCE(c.customer_name, s.customer_name) as customer_repo_name"),
                DB::raw("COALESCE(c.customer_document, s.customer_document) as customer_repo_document"),
            ]);
        } else {
            $saleQuery->addSelect([
                DB::raw("s.customer_name as customer_repo_name"),
                DB::raw("s.customer_document as customer_repo_document"),
            ]);
        }
        $this->applySalesTenantScope($saleQuery, 's');
        // Blindaje: alcance de datos del módulo ventas (juez Permisos, Fase 2).
        // Con los defaults del contrato es el mismo comportamiento de siempre
        // (vendedor → solo lo suyo); con «personalizar-roles» instalada, el
        // alcance es configurable por rol.
        if (\App\Support\Permisos\Permisos::alcance(auth()->user(), 'sales') === 'own' && $this->col('sales', 'user_id')) {
            $saleQuery->where('s.user_id', (int) (auth()->id() ?? 0));
        }
        $sale = $saleQuery->where('s.id', $id)->first();
        if (! $sale) return response()->json(['message' => 'Venta no encontrada.'], 404);
        $items = $this->table('sale_items')
            ? DB::table('sale_items')->where('sale_id', $sale->id)->orderBy('id')->get()
            : collect();
        $sale->items = $items;
        $sale->customer = $sale->customer_repo_name ?: ($sale->customer_name ?: 'Cliente varios');
        $sale->customerDocument = $sale->customer_repo_document ?: $sale->customer_document;
        $sale->customerId = $sale->customer_id ?? null;
        $sale->documentType = $sale->document_type;
        $sale->paymentMethod = $sale->payment_method;
        $sale->cashSessionId = $sale->cash_session_id;
        $sale->cashSessionCode = $sale->cash_session_code;
        $sale->cashier = $sale->cashier_name;
        $sale->date = Carbon::parse($sale->created_at)->toDateString();
        $sale->payments = $this->decodePayments($sale->mixed_payments_json ?? null, $sale->payment_method, $sale->total);

        // URL pública permanente (la misma del QR del comprobante). Se arma
        // con getDocument() en vez de a mano para que el token salga idéntico
        // al que valida SunatPublicDocumentController — el token se calcula
        // sobre campos inmutables (source|id|document_number), así que no
        // cambia cuando SUNAT asigna el código más tarde.
        try {
            $sunat = app(\App\Services\SunatGreenletService::class);
            $doc = $sunat->getDocument('pos_sale', $sale->id);
            if ($doc) {
                $sale->public_url   = $sunat->publicUrlForDoc($doc);
                $sale->publicUrl    = $sale->public_url;
                $sale->public_token = $sunat->publicTokenForDoc($doc);
            }
        } catch (\Throwable $e) {
            // Nunca romper el ticket por no poder armar el QR.
        }

        return response()->json($sale);
    }

    public function purchases(Request $request)
    {
        // Blindaje de rol: reporte del negocio, vedado al cajero (vendedor).
        \App\Support\Roles::requiereNegocio($request->user());
        $limit = $request->query('export_scope') === 'all' ? null : 25000;
        $rows = $this->purchaseReportRows($request, $limit);

        return \App\Support\EtagCondicional::jsonEstable($request, [
            'source' => 'postgres_purchase_report_v65',
            'generated_at' => Carbon::now()->toIso8601String(),
            'filters' => $this->purchaseReportFilters($request),
            'summary' => $this->purchaseReportSummary($rows),
            'rows' => $rows,
        ], ['generated_at']);
    }

    public function purchasesExport(Request $request)
    {
        // Blindaje de rol: reporte del negocio, vedado al cajero (vendedor).
        \App\Support\Roles::requiereNegocio($request->user());
        $isAllExport = $request->query('export_scope') === 'all';
        $rows = $this->purchaseReportRows($request, $isAllExport ? null : 10000);
        $groupBy = (string) $request->query('group_by', 'none');
        $exportRows = $groupBy !== 'none' ? $this->purchaseReportGroups($rows, $groupBy) : $rows;
        $from = $request->query('date_from', Carbon::now()->startOfMonth()->toDateString());
        $to = $request->query('date_to', Carbon::today()->toDateString());
        $filename = $isAllExport ? 'reporte_compras_todo.xls' : 'reporte_compras_' . $from . '_' . $to . '.xls';
        $headers = $groupBy !== 'none'
            ? ['Grupo', 'Compras', 'Items', 'Total']
            : ['Fecha', 'Hora', 'Documento', 'Proveedor', 'Estado', 'Items', 'Total'];

        $html = '<html><head><meta charset="UTF-8"></head><body>';
        $html .= '<table border="1"><thead><tr>';
        foreach ($headers as $h) $html .= '<th>' . $this->xls($h) . '</th>';
        $html .= '</tr></thead><tbody>';
        foreach ($exportRows as $r) {
            $html .= '<tr>';
            $vals = $groupBy !== 'none'
                ? [$r['label'] ?? '', $r['purchase_count'] ?? 0, $r['items_count'] ?? 0, $r['total'] ?? 0]
                : [
                    $r['fecha'] ?? '',
                    $r['hora'] ?? '',
                    $r['code'] ?? '',
                    $r['provider'] ?? '',
                    $r['status'] ?? '',
                    $r['items_count'] ?? 0,
                    $r['total'] ?? 0,
                ];
            foreach ($vals as $v) $html .= '<td>' . $this->xls($v) . '</td>';
            $html .= '</tr>';
        }
        $html .= '</tbody></table></body></html>';

        return response($html, 200, [
            'Content-Type' => 'application/vnd.ms-excel; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="' . $filename . '"',
            'Cache-Control' => 'max-age=0, no-cache, must-revalidate, proxy-revalidate',
        ]);
    }

    public function purchaseDocument($id)
    {
        // Blindaje de rol: reporte del negocio, vedado al cajero (vendedor).
        \App\Support\Roles::requiereNegocio();
        if (! $this->table('purchase_orders')) return response()->json(['message' => 'Tabla purchase_orders no existe.'], 404);

        // La orden debe ser de la empresa activa. Iba por id a secas: con el id
        // de una compra ajena servía proveedor, RUC del proveedor, número de
        // factura, costos unitarios y totales de otra botica.
        // `purchase_orders.company_id` está poblado al 100 % en las cuatro bases
        // de producción (medido el 11/09/2026), así que acotar por su propia
        // columna no esconde ninguna fila heredada.
        $tid = $this->tenantIdOrFail();
        $order = DB::table('purchase_orders as po')
            ->leftJoin('providers as p', 'p.id', '=', 'po.provider_id')
            ->selectRaw("po.*, COALESCE(p.name,'Sin proveedor') as provider, COALESCE(p.ruc,'') as provider_ruc, COALESCE(po.code, po.invoice, ('OC-' || po.id::text)) as code")
            ->where('po.id', $id)
            ->when($this->col('purchase_orders', 'company_id'), fn ($q) => $q->where('po.company_id', $tid))
            ->first();

        if (! $order) return response()->json(['message' => 'Compra no encontrada.'], 404);

        $items = $this->table('purchase_order_items')
            ? DB::table('purchase_order_items as poi')
                ->leftJoin('products as pr', 'pr.id', '=', 'poi.product_id')
                ->selectRaw(
                    $this->col('purchase_order_items', 'product_name')
                        ? "poi.*, COALESCE(pr.name, poi.product_name, 'Producto') as product, COALESCE(pr.barcode,'') as barcode"
                        : "poi.*, COALESCE(pr.name, 'Producto') as product, COALESCE(pr.barcode,'') as barcode"
                )
                ->where('poi.purchase_order_id', $order->id)
                ->orderBy('poi.id')
                ->get()
            : collect();

        $events = $this->table('purchase_order_tracking_events')
            ? DB::table('purchase_order_tracking_events')
                ->where('purchase_order_id', $order->id)
                ->orderBy('event_at')
                ->orderBy('id')
                ->get()
            : collect();

        $order->items = $items;
        $order->events = $events;
        $order->date = Carbon::parse($order->created_at)->toDateString();
        $order->summary = [
            'ordered_qty' => (float) $items->sum('qty'),
            'received_qty' => (float) ($order->received_total ?? 0),
            'pending_qty' => (float) ($order->pending_total ?? 0),
        ];

        return response()->json($order);
    }

    private function resolveRange($period, $from = null, $to = null)
    {
        $period = in_array($period, ['today', 'week', 'month', 'quarter', 'year', 'custom']) ? $period : 'month';
        $now = Carbon::now();
        if ($period === 'custom' && $from && $to) return ['period' => $period, 'from' => Carbon::parse($from)->startOfDay(), 'to' => Carbon::parse($to)->endOfDay()];
        if ($period === 'today') return ['period' => $period, 'from' => $now->copy()->startOfDay(), 'to' => $now->copy()->endOfDay()];
        if ($period === 'week') return ['period' => $period, 'from' => $now->copy()->startOfWeek(Carbon::MONDAY), 'to' => $now->copy()->endOfWeek(Carbon::SUNDAY)];
        if ($period === 'quarter') return ['period' => $period, 'from' => $now->copy()->firstOfQuarter()->startOfDay(), 'to' => $now->copy()->lastOfQuarter()->endOfDay()];
        if ($period === 'year') return ['period' => $period, 'from' => $now->copy()->startOfYear(), 'to' => $now->copy()->endOfYear()];
        return ['period' => 'month', 'from' => $now->copy()->startOfMonth(), 'to' => $now->copy()->endOfMonth()];
    }

    private function table($name) { return Schema::hasTable($name); }
    private function col($table, $column) { return Schema::hasTable($table) && Schema::hasColumn($table, $column); }

    private function boolQuery(Request $request, $key, $default = false)
    {
        if (! $request->has($key)) return (bool) $default;
        $value = filter_var($request->query($key), FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);
        return $value === null ? (bool) $default : (bool) $value;
    }

    private function applyBestsellerProductFilters($q, $category, $search, $stockMode, $includeRx, $includeBlocked)
    {
        if ($stockMode === 'available') $q->whereRaw('COALESCE(p.stock,0) > 0');
        if ($stockMode === 'low_stock') $q->whereRaw('COALESCE(p.stock,0) <= COALESCE(p.min_stock,0)');
        if (! $includeRx) {
            $q->whereRaw('COALESCE(p.prescription_required,false) = false')
              ->whereRaw('COALESCE(p.controlled,false) = false')
              ->whereRaw("COALESCE(p.sale,'venta_libre') not in ('receta','controlado','controlled')");
        }
        if (! $includeBlocked) {
            $q->whereRaw('COALESCE(p.digemid_alert,false) = false')
              ->whereRaw("COALESCE(p.status,'ok') not in ('digemid','bloqueado','rechazado','cuarentena')");
        }
        if ($category !== '') {
            if (ctype_digit($category)) {
                $q->where('p.category_id', (int) $category);
            } else {
                $q->whereRaw("lower(coalesce(c.name,'')) like ?", ['%' . strtolower($category) . '%']);
            }
        }
        if ($search !== '') {
            $term = '%' . strtolower($search) . '%';
            $q->where(function ($w) use ($term) {
                $w->whereRaw("lower(coalesce(p.name,'')) like ?", [$term])
                  ->orWhereRaw("lower(coalesce(p.presentation,'')) like ?", [$term])
                  ->orWhereRaw("lower(coalesce(p.active,'')) like ?", [$term])
                  ->orWhereRaw("lower(coalesce(p.generic_name,'')) like ?", [$term])
                  ->orWhereRaw("lower(coalesce(p.chemical_compound,'')) like ?", [$term])
                  ->orWhereRaw("lower(coalesce(p.sanitary_registry,p.rs,'')) like ?", [$term])
                  ->orWhereRaw("lower(coalesce(p.barcode,'')) like ?", [$term]);
            });
        }
        return $q;
    }

    private function safeCount($table) { return $this->table($table) ? (int) DB::table($table)->count() : 0; }
    // solo productos vigentes (excluye dados de baja); safeCount('products') contaría también los archivados
    private function productsVigentesCount() { return $this->table('products') ? (int) ProductoVigente::aplicar(DB::table('products'), '')->count() : 0; }
    private function safeSum($table, $column) { return $this->col($table, $column) ? (float) DB::table($table)->sum($column) : 0.0; }
    private function applyCreatedRange($query, $alias, Carbon $from, Carbon $to) { $prefix = $alias ? $alias . '.' : ''; return $query->whereBetween($prefix . 'created_at', [$from, $to]); }
    /**
     * MULTI-TENANT para queries basadas en products/product_lots: DB::table() no
     * aplica el scope de Eloquent, así que sin este filtro los reportes mezclan
     * el catálogo de TODAS las empresas (p.ej. el frigorífico veía medicamentos
     * de la botica). Alias '' filtra la columna company_id directa (DB::table
     * 'products' sin alias). Sin tenant resuelto no se expone nada.
     */
    private function applyProductTenant($query, ?string $alias = 'p')
    {
        if (! $this->col('products', 'company_id')) return $query;
        $prefix = $alias ? $alias . '.' : '';
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (! $tenant || ! isset($tenant->id) || (int) $tenant->id <= 0) {
            $query->whereRaw('1 = 0');
            return $query;
        }
        $query->where($prefix . 'company_id', (int) $tenant->id);
        return $query;
    }

    /**
     * Acota una consulta de `sales` a la empresa Y —desde la FASE 2 de
     * sucursales— a la sucursal activa.
     *
     * Este método es el cuello de botella por el que pasan quince de las
     * dieciséis lecturas de `sales` del controlador, así que el filtro de
     * sucursal vive aquí y no repartido por los reportes: añadirlo consulta
     * por consulta garantiza que alguna se quede sin él, y una que se quede
     * sin él no falla, simplemente informa de más.
     *
     * $alias es el prefijo con el que `sales` aparece en ESA consulta (casi
     * siempre 's'), y hay que pasárselo tal cual al helper de sucursal: si se
     * le diera como nombre de tabla, buscaría la columna en una tabla llamada
     * 's', no la encontraría y devolvería la consulta sin filtrar en silencio.
     */
    private function applySalesTenantScope($query, ?string $alias = 's', string $tabla = 'sales')
    {
        $prefix = $alias ? $alias . '.' : '';
        // Sucursal activa: no filtra nada si no hay ninguna (empresa sin
        // sucursales, o vista consolidada pedida a propósito).
        //
        // $tabla existe porque este helper NO solo scopea `sales`: las notas
        // de crédito lo reutilizan con alias 'cn', y `sale_credit_notes` no
        // tiene branch_id. Sin distinguir la tabla real, el filtro salía como
        // «cn.branch_id» y el dashboard entero se caía con «column does not
        // exist» en cuanto había una sucursal activa. Lo encontró la prueba
        // punta a punta contra la copia local; ni el lint ni la lectura del
        // código lo habrían visto, porque el alias parecía suficiente.
        self::apply($query, $tabla, $alias ?: $tabla);
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (! $tenant) { $query->whereRaw('1 = 0'); return; }

        $tenantId = isset($tenant->id) ? (int) $tenant->id : 0;
        $tenantRuc = preg_replace('/\D+/', '', (string) ($tenant->ruc ?? ''));

        if ($this->col('sales', 'company_id') && $tenantId > 0) {
            $query->where(function ($w) use ($prefix, $tenantId, $tenantRuc) {
                $w->where($prefix . 'company_id', $tenantId);
                if ($tenantRuc !== '' && $this->col('sales', 'company_ruc')) {
                    $w->orWhere(function ($ww) use ($prefix, $tenantRuc) {
                        $ww->whereNull($prefix . 'company_id')
                           ->where($prefix . 'company_ruc', $tenantRuc);
                    });
                }
            });
            return;
        }

        if ($tenantRuc !== '' && $this->col('sales', 'company_ruc')) {
            $query->where($prefix . 'company_ruc', $tenantRuc);
        }
    }
    /**
     * Estados que marcan una venta ANULADA/cancelada (SaleController::cancel
     * pone 'anulado'; el resto cubre variantes legadas/importadas). Una venta
     * anulada no debe cuantificar en totales, conteos ni series del dashboard.
     */
    private const ESTADOS_VENTA_ANULADA = ['cancelado', 'cancelada', 'anulado', 'anulada', 'void', 'cancelled'];

    /** ¿La fila (array de reporte) corresponde a una venta anulada? */
    private function esFilaAnulada(array $row, string $key = 'status'): bool
    {
        return in_array(strtolower((string) ($row[$key] ?? '')), self::ESTADOS_VENTA_ANULADA, true);
    }

    /** Excluye ventas anuladas del query (alias '' = tabla sales sin alias). */
    private function sinVentasAnuladas($q, ?string $alias = 's')
    {
        if ($this->col('sales', 'status')) {
            $q->whereNotIn(($alias ? $alias . '.' : '') . 'status', self::ESTADOS_VENTA_ANULADA);
        }
        return $q;
    }

    /**
     * Acota `purchase_orders` a la empresa activa. Mismo criterio que
     * purchaseBaseQuery (company_id; si no hay, company_ruc) pero falla CERRADO
     * sin empresa. Lo usan las lecturas de compras del dashboard que iban sin
     * filtro: serie, por estado, por proveedor, pendientes de recibir.
     */
    private function applyPurchaseTenant($q, ?string $alias = 'po')
    {
        $prefix = $alias ? $alias . '.' : '';
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($this->col('purchase_orders', 'company_id')) {
            if (! $tenant || ! isset($tenant->id) || (int) $tenant->id <= 0) return $q->whereRaw('1 = 0');
            return $q->where($prefix . 'company_id', (int) $tenant->id);
        }
        if ($this->col('purchase_orders', 'company_ruc')) {
            $ruc = $tenant ? preg_replace('/\D+/', '', (string) ($tenant->ruc ?? '')) : '';
            return $q->where($prefix . 'company_ruc', $ruc !== '' ? $ruc : '__sin_empresa__');
        }
        return $q;
    }

    /** `sale_invoices_advanced`: por company_id si existe, si no por company_ruc (como SaleAdvancedController). */
    private function applyInvoiceAdvancedTenant($q)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($this->col('sale_invoices_advanced', 'company_id')) {
            return $q->where('sale_invoices_advanced.company_id', $tenant->id ?? -1);
        }
        if ($this->col('sale_invoices_advanced', 'company_ruc')) {
            $ruc = $tenant ? preg_replace('/\D+/', '', (string) ($tenant->ruc ?? '')) : '';
            return $q->where('sale_invoices_advanced.company_ruc', $ruc !== '' ? $ruc : '__sin_empresa__');
        }
        return $q;
    }

    /** Lotes cuyo producto es de la empresa (antes: COUNT de la base entera). */
    private function lotsCount(): int
    {
        if (! $this->table('product_lots')) return 0;
        $q = DB::table('product_lots as pl')->join('products as p', 'p.id', '=', 'pl.product_id');
        $this->applyProductTenant($q, 'p');
        return (int) $q->count();
    }

    /** Movimientos de kardex de productos de la empresa (antes: COUNT de la base entera). */
    private function kardexMovementsCount(): int
    {
        if (! $this->table('inventory_movements')) return 0;
        $q = DB::table('inventory_movements as im')->join('products as p', 'p.id', '=', 'im.product_id');
        $this->applyProductTenant($q, 'p');
        return (int) $q->count();
    }

    private function saleBaseQuery(Carbon $from, Carbon $to) {
        $q = DB::table('sales as s');
        $this->applyCreatedRange($q, 's', $from, $to);
        $this->sinVentasAnuladas($q, 's');
        $this->applySalesTenantScope($q, 's');
        return $q;
    }
    private function purchaseBaseQuery(Carbon $from, Carbon $to) {
        $q = DB::table('purchase_orders as po');
        $this->applyCreatedRange($q, 'po', $from, $to);
        if ($this->col('purchase_orders', 'status')) $q->whereNotIn('po.status', ['cancelado', 'cancelada', 'anulado', 'anulada', 'cancelled']);
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($this->col('purchase_orders', 'company_id') && $tenant && isset($tenant->id)) {
            $q->where('po.company_id', $tenant->id);
        } elseif ($this->col('purchase_orders', 'company_ruc') && $tenant && isset($tenant->ruc)) {
            $q->where('po.company_ruc', preg_replace('/\D+/', '', (string) $tenant->ruc));
        }
        return $q;
    }

    private function salesKpis(Carbon $from, Carbon $to)
    {
        if (! $this->table('sales')) return ['sales_total'=>0,'sales_count'=>0,'sales_units'=>0,'ticket_avg'=>0,'gross_margin'=>0,'gross_margin_pct'=>0,'credit_note_total'=>0,'credit_note_count'=>0,'net_sales_total'=>0,'net_ticket_avg'=>0];
        $base = $this->saleBaseQuery($from, $to);
        $salesTotal = (float) (clone $base)->sum('s.total');
        $salesCount = (int) (clone $base)->count();
        $units = 0.0; $margin = 0.0;
        if ($this->table('sale_items')) {
            $items = DB::table('sale_items as si')->join('sales as s', 's.id', '=', 'si.sale_id')->leftJoin('products as p', 'p.id', '=', 'si.product_id');
            $this->applyCreatedRange($items, 's', $from, $to);
            $this->sinVentasAnuladas($items, 's');
            $this->applySalesTenantScope($items, 's');
            $agg = $items->selectRaw('COALESCE(SUM(si.qty),0) as units, COALESCE(SUM(si.total - (si.qty * COALESCE(p.cost,0))),0) as margin')->first();
            $units = (float) ($agg->units ?? 0); $margin = (float) ($agg->margin ?? 0);
        }
        $credit = $this->creditNoteKpis($from, $to);
        $netSales = max(0, $salesTotal - (float)($credit['credit_note_total'] ?? 0));
        return [
            'sales_total' => $salesTotal,
            'sales_count' => $salesCount,
            'sales_units' => $units,
            'ticket_avg' => $salesCount > 0 ? $salesTotal / $salesCount : 0,
            'gross_margin' => $margin,
            'gross_margin_pct' => $salesTotal > 0 ? ($margin / $salesTotal) * 100 : 0,
            'credit_note_total' => (float) ($credit['credit_note_total'] ?? 0),
            'credit_note_count' => (int) ($credit['credit_note_count'] ?? 0),
            'net_sales_total' => $netSales,
            'net_ticket_avg' => $salesCount > 0 ? $netSales / $salesCount : 0,
        ];
    }

    private function creditNoteKpis(Carbon $from, Carbon $to)
    {
        if (! $this->table('sale_credit_notes')) return ['credit_note_total' => 0, 'credit_note_count' => 0];
        $q = DB::table('sale_credit_notes as cn');
        $this->applyCreatedRange($q, 'cn', $from, $to);
        $this->applySalesTenantScope($q, 'cn', 'sale_credit_notes');
        if ($this->col('sale_credit_notes', 'status')) $q->where('cn.status', '<>', 'anulada');
        return [
            'credit_note_total' => (float) $q->sum('cn.total'),
            'credit_note_count' => (int) $q->count(),
        ];
    }

    private function allCreditNoteKpis()
    {
        if (! $this->table('sale_credit_notes')) return ['credit_note_total' => 0, 'credit_note_count' => 0];
        $q = DB::table('sale_credit_notes as cn');
        $this->applySalesTenantScope($q, 'cn', 'sale_credit_notes');
        if ($this->col('sale_credit_notes', 'status')) $q->where('cn.status', '<>', 'anulada');
        return [
            'credit_note_total' => (float) $q->sum('cn.total'),
            'credit_note_count' => (int) $q->count(),
        ];
    }

    private function purchaseKpis(Carbon $from, Carbon $to)
    {
        if (! $this->table('purchase_orders')) return ['purchases_total'=>0,'purchase_count'=>0,'avg_purchase_ticket'=>0,'pending_receipt_count'=>0];
        $base = $this->purchaseBaseQuery($from, $to);
        $total = (float) (clone $base)->sum('po.total');
        $count = (int) (clone $base)->count();
        $pending = $this->col('purchase_orders','status') ? (int) $this->applyPurchaseTenant(DB::table('purchase_orders'), '')->whereIn('status', ['borrador','aprobado','por_recibir','parcial'])->count() : 0;
        return ['purchases_total'=>$total,'purchase_count'=>$count,'avg_purchase_ticket'=>$count>0?$total/$count:0,'pending_receipt_count'=>$pending];
    }

    private function inventoryKpis()
    {
        $costValue = 0.0; $saleValue = 0.0;
        if ($this->table('product_lots')) {
            // solo productos vigentes (excluye dados de baja)
            $units = (float) DB::table('product_lots as pl')->leftJoin('products as p','p.id','=','pl.product_id')->selectRaw('COALESCE(SUM(COALESCE(pl.qty_available, pl.stock, pl.qty, 0)),0) as units')->when(true, fn ($q) => $this->applyProductTenant($q, 'p'))->whereRaw(ProductoVigente::sql('p'))->value('units');
            $val = DB::table('product_lots as pl')->leftJoin('products as p','p.id','=','pl.product_id')->selectRaw('COALESCE(SUM(COALESCE(pl.qty_available, pl.stock, pl.qty, 0) * COALESCE(pl.cost, p.cost, 0)),0) as cost_value, COALESCE(SUM(COALESCE(pl.qty_available, pl.stock, pl.qty, 0) * COALESCE(pl.price, p.price, 0)),0) as sale_value')->when(true, fn ($q) => $this->applyProductTenant($q, 'p'))->whereRaw(ProductoVigente::sql('p'))->first();
            $costValue = (float) ($val->cost_value ?? 0); $saleValue = (float) ($val->sale_value ?? 0);
        } elseif ($this->table('products')) {
            $units = (float) DB::table('products')->selectRaw('COALESCE(SUM(stock),0) as units')->when(true, fn ($q) => $this->applyProductTenant($q, ''))->whereRaw(ProductoVigente::sql(''))->value('units');
            $val = DB::table('products')->selectRaw('COALESCE(SUM(stock * COALESCE(cost,0)),0) as cost_value, COALESCE(SUM(stock * COALESCE(price,0)),0) as sale_value')->when(true, fn ($q) => $this->applyProductTenant($q, ''))->whereRaw(ProductoVigente::sql(''))->first();
            $costValue = (float) ($val->cost_value ?? 0); $saleValue = (float) ($val->sale_value ?? 0);
        } else {
            $units = 0;
        }
        return ['products_count'=>$this->productsVigentesCount(),'lots_count'=>$this->lotsCount(),'stock_units'=>$units,'inventory_cost_value'=>$costValue,'inventory_sale_value'=>$saleValue,'low_stock_count'=>$this->lowStockCount(),'expiring_lots_count'=>$this->expiringLotsCount(),'quarantine_lots_count'=>$this->quarantineLotsCount(),'kardex_movements_count'=>$this->kardexMovementsCount()];
    }

    /**
     * KPIs de caja del dashboard. Igual que en summary(), estas dos consultas
     * NO llevaban filtro de empresa: «cajas abiertas» contaba las de todas las
     * instancias de la base. Se acota por empresa y por sucursal activa.
     */
    private function cashKpis(Carbon $from, Carbon $to)
    {
        if (! $this->table('cash_sessions')) return ['open_cash_sessions' => 0, 'closed_cash_diff' => 0];

        $open = 0;
        if ($this->col('cash_sessions', 'status')) {
            $open = (int) $this->cajaDelAmbito()->where('status', 'open')->count();
        }

        $diff = 0.0;
        if ($this->col('cash_sessions', 'difference')) {
            $q = $this->cajaDelAmbito();
            $this->applyCreatedRange($q, null, $from, $to);
            $diff = (float) $q->sum('difference');
        }

        return ['open_cash_sessions' => $open, 'closed_cash_diff' => $diff];
    }

    /** cash_sessions acotada por empresa y por sucursal activa. */
    private function cajaDelAmbito()
    {
        $q = DB::table('cash_sessions');
        if ($this->col('cash_sessions', 'company_id')) {
            $tenant = app()->has('tenant') ? app('tenant') : null;
            if (! $tenant || ! isset($tenant->id) || (int) $tenant->id <= 0) {
                return $q->whereRaw('1 = 0');
            }
            $q->where('cash_sessions.company_id', (int) $tenant->id);
        }

        return self::apply($q, 'cash_sessions');
    }
    private function complianceKpis() { $sunat=0; if ($this->col('sale_invoices_advanced','sunat_status')) $sunat+=(int)$this->applyInvoiceAdvancedTenant(DB::table('sale_invoices_advanced'))->whereIn('sunat_status',['pendiente','pendiente_envio','observado'])->count(); if ($this->col('sales','sunat_status')) $sunat+=(int)DB::table('sales')->whereIn('sunat_status',['pendiente','pendiente_envio','observado'])->when(true, fn ($q) => $this->applySalesTenantScope($q, ''))->count(); return ['sunat_pending_count'=>$sunat,'digemid_alert_count'=>$this->activeDigemidAlertsCount(),'compliance_records_count'=>$this->table('compliance_records') ? (int) \App\Support\AislamientoEmpresa::sinDueno(DB::table('compliance_records'))->count() : 0]; }
    private function lowStockCount() {
        if (! $this->col('products','min_stock')) return 0;
        // Criterio configurable de riesgo (umbral % del mínimo + filtro sin lote).
        $cfg = StockRiesgo::cfg(app()->has('tenant') && app('tenant') ? (app('tenant')->id ?? null) : null);
        if ($this->table('product_lots')) {
            $q = DB::table('products as p')
                ->leftJoin(DB::raw("(
                    SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                    FROM product_lots
                    WHERE quality_status IS NULL OR quality_status = 'aprobado'
                    GROUP BY product_id
                ) AS ls"), 'ls.product_id', '=', 'p.id');
            $this->applyProductTenant($q, 'p');
            ProductoVigente::aplicar($q, 'p'); // solo productos vigentes (excluye dados de baja)
            return (int) $q->whereRaw(StockRiesgo::sqlBajo('p', $cfg, 'COALESCE(ls.lots_stock, 0)'))
                ->whereRaw(StockRiesgo::sqlLotes('p', $cfg))
                ->count();
        }
        return (int) DB::table('products')->whereRaw(StockRiesgo::sqlBajo('products', $cfg))->whereRaw(StockRiesgo::sqlLotes('products', $cfg))->when(true, fn ($q) => $this->applyProductTenant($q, ''))->whereRaw(ProductoVigente::sql(''))->count();
    }
    private function expiringLotsCount() { return $this->col('product_lots','expiry') ? (int) DB::table('product_lots')->whereNotNull('expiry')->whereDate('expiry','>=',Carbon::today()->toDateString())->whereDate('expiry','<=',Carbon::today()->addDays(90)->toDateString())->when(true, fn ($q) => $this->applyProductTenant($q, ''))->count() : 0; }
    private function quarantineLotsCount() { return $this->col('product_lots','status') ? (int) DB::table('product_lots')->whereIn('status',['cuarentena','quarantine','bloqueado'])->when(true, fn ($q) => $this->applyProductTenant($q, ''))->count() : 0; }
    private function activeDigemidAlertsCount() { if (! $this->table('digemid_alerts')) return 0; return $this->col('digemid_alerts','status') ? (int) DB::table('digemid_alerts')->where('status','activa')->when(true, fn ($q) => $this->applyProductTenant($q, ''))->count() : (int) DB::table('digemid_alerts')->when(true, fn ($q) => $this->applyProductTenant($q, ''))->count(); }

    private function salesTrend(Carbon $from, Carbon $to, $groupMode) { if (! $this->table('sales')) return []; $format=$groupMode==='month'?'YYYY-MM':'YYYY-MM-DD'; $q=DB::table('sales as s')->selectRaw("to_char(s.created_at, ?) as bucket, COALESCE(SUM(s.total),0) as total, COUNT(*) as count",[$format]); $this->applyCreatedRange($q,'s',$from,$to); $this->sinVentasAnuladas($q,'s'); $this->applySalesTenantScope($q, 's'); return $q->groupBy('bucket')->orderBy('bucket')->get(); }
    private function purchaseTrend(Carbon $from, Carbon $to, $groupMode) { if (! $this->table('purchase_orders')) return []; $format=$groupMode==='month'?'YYYY-MM':'YYYY-MM-DD'; $q=DB::table('purchase_orders as po')->selectRaw("to_char(po.created_at, ?) as bucket, COALESCE(SUM(po.total),0) as total, COUNT(*) as count",[$format]); $this->applyCreatedRange($q,'po',$from,$to); $this->applyPurchaseTenant($q,'po'); return $q->groupBy('bucket')->orderBy('bucket')->get(); }
    private function inventoryMovementTrend(Carbon $from, Carbon $to, $groupMode) { if (! $this->table('inventory_movements')) return []; $format=$groupMode==='month'?'YYYY-MM':'YYYY-MM-DD'; $q=DB::table('inventory_movements as im')->leftJoin('products as p','p.id','=','im.product_id')->selectRaw("to_char(im.created_at, ?) as bucket, im.type, COALESCE(SUM(im.qty),0) as qty",[$format]); $this->applyCreatedRange($q,'im',$from,$to); $this->applyProductTenant($q, 'p'); return $q->groupBy('bucket','im.type')->orderBy('bucket')->get(); }
    // Los desgloses del dashboard excluyen anuladas igual que los KPIs/series.
    private function salesByPaymentMethod(Carbon $from, Carbon $to) { if (! $this->col('sales','payment_method')) return []; $q=DB::table('sales as s')->selectRaw("COALESCE(s.payment_method,'sin_pago') as label, COALESCE(SUM(s.total),0) as total, COUNT(*) as count"); $this->applyCreatedRange($q,'s',$from,$to); $this->sinVentasAnuladas($q,'s'); $this->applySalesTenantScope($q, 's'); return $q->groupBy('label')->orderByDesc('total')->get(); }
    private function salesByDocumentType(Carbon $from, Carbon $to) { if (! $this->col('sales','document_type')) return []; $q=DB::table('sales as s')->selectRaw("COALESCE(s.document_type,'sin_tipo') as label, COALESCE(SUM(s.total),0) as total, COUNT(*) as count"); $this->applyCreatedRange($q,'s',$from,$to); $this->sinVentasAnuladas($q,'s'); $this->applySalesTenantScope($q, 's'); return $q->groupBy('label')->orderByDesc('total')->get(); }
    private function salesByCategory(Carbon $from, Carbon $to) {
        if (! $this->table('sale_items') || ! $this->table('categories')) return [];
        $q = DB::table('sale_items as si')
            ->join('sales as s', 's.id', '=', 'si.sale_id')
            ->leftJoin('products as p', 'p.id', '=', 'si.product_id')
            ->leftJoin('categories as c', 'c.id', '=', 'p.category_id')
            ->selectRaw("COALESCE(c.name,'Sin categoria') as label, COALESCE(SUM(si.total),0) as total, COALESCE(SUM(si.qty),0) as qty");
        $this->applyCreatedRange($q, 's', $from, $to);
        $this->sinVentasAnuladas($q, 's');
        $this->applySalesTenantScope($q, 's');
        return $q->groupBy('c.id')->orderByDesc('total')->limit(12)->get();
    }
    private function topProducts(Carbon $from, Carbon $to) {
        if (! $this->table('sale_items')) return [];
        $q = DB::table('sale_items as si')
            ->join('sales as s', 's.id', '=', 'si.sale_id')
            ->leftJoin('products as p', 'p.id', '=', 'si.product_id')
            ->selectRaw("COALESCE(MAX(NULLIF(si.product_name,'')), MAX(NULLIF(p.name,'')), 'Producto') as name, COALESCE(SUM(si.qty),0) as qty, COALESCE(SUM(si.total),0) as total, COALESCE(SUM(si.total - (si.qty * COALESCE(p.cost,0))),0) as margin");
        $this->applyCreatedRange($q, 's', $from, $to);
        $this->sinVentasAnuladas($q, 's');
        $this->applySalesTenantScope($q, 's');
        return $q->groupBy('si.product_id')->orderByDesc('total')->limit(10)->get();
    }
    private function topCustomers(Carbon $from, Carbon $to) {
        if (! $this->col('sales','customer_name')) return [];
        $q = DB::table('sales as s')
            ->selectRaw("COALESCE(NULLIF(s.customer_name,''),'Cliente varios') as name, COALESCE(SUM(s.total),0) as total, COUNT(*) as count");
        $this->applyCreatedRange($q, 's', $from, $to);
        $this->sinVentasAnuladas($q, 's');
        $this->applySalesTenantScope($q, 's');
        return $q->groupBy(DB::raw("COALESCE(NULLIF(s.customer_name,''),'Cliente varios')"))->orderByDesc('total')->limit(10)->get();
    }
    private function purchasesByStatus(Carbon $from, Carbon $to) { if (! $this->col('purchase_orders','status')) return []; $q=DB::table('purchase_orders as po')->selectRaw("COALESCE(po.status,'sin_estado') as label, COALESCE(SUM(po.total),0) as total, COUNT(*) as count"); $this->applyCreatedRange($q,'po',$from,$to); $this->applyPurchaseTenant($q,'po'); return $q->groupBy('label')->orderByDesc('total')->get(); }
    private function purchasesByProvider(Carbon $from, Carbon $to) {
        if (! $this->table('purchase_orders')) return [];
        $q = DB::table('purchase_orders as po')
            ->leftJoin('providers as p', 'p.id', '=', 'po.provider_id')
            ->selectRaw("COALESCE(MAX(NULLIF(p.name,'')), 'Sin proveedor') as name, COALESCE(SUM(po.total),0) as total, COUNT(*) as count");
        $this->applyCreatedRange($q, 'po', $from, $to);
        $this->applyPurchaseTenant($q, 'po');   // sin esto listaba los proveedores de OTRAS empresas con sus montos
        return $q->groupBy('po.provider_id')->orderByDesc('total')->limit(10)->get();
    }
    private function lowStockRows($limit=20) {
        if (! $this->col('products','min_stock')) return [];
        // Criterio configurable de riesgo (umbral % del mínimo + filtro sin lote).
        $cfg = StockRiesgo::cfg(app()->has('tenant') && app('tenant') ? (app('tenant')->id ?? null) : null);
        if ($this->table('product_lots')) {
            return DB::table('products as p')
                ->leftJoin('categories as c','c.id','=','p.category_id')
                ->leftJoin(DB::raw("(
                    SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                    FROM product_lots
                    WHERE quality_status IS NULL OR quality_status = 'aprobado'
                    GROUP BY product_id
                ) AS ls"), 'ls.product_id', '=', 'p.id')
                ->selectRaw("p.id, p.name, COALESCE(c.name,'Sin categoria') as category, COALESCE(ls.lots_stock,0) as stock, COALESCE(p.min_stock,0) as min_stock, COALESCE(p.price,0) as price, COALESCE(p.cost,0) as cost")
                ->whereRaw(StockRiesgo::sqlBajo('p', $cfg, 'COALESCE(ls.lots_stock,0)'))
                ->whereRaw(StockRiesgo::sqlLotes('p', $cfg))
                ->orderByRaw('(COALESCE(ls.lots_stock,0) - COALESCE(p.min_stock,0)) asc')
                ->when(true, fn ($q) => $this->applyProductTenant($q, 'p'))
                ->whereRaw(ProductoVigente::sql('p')) // solo productos vigentes (excluye dados de baja)
                ->limit($limit)
                ->get();
        }
        return DB::table('products as p')->leftJoin('categories as c','c.id','=','p.category_id')->selectRaw("p.id, p.name, COALESCE(c.name,'Sin categoria') as category, COALESCE(p.stock,0) as stock, COALESCE(p.min_stock,0) as min_stock, COALESCE(p.price,0) as price, COALESCE(p.cost,0) as cost")->whereRaw(StockRiesgo::sqlBajo('p', $cfg))->whereRaw(StockRiesgo::sqlLotes('p', $cfg))->orderByRaw('(COALESCE(p.stock,0) - COALESCE(p.min_stock,0)) asc')->when(true, fn ($q) => $this->applyProductTenant($q, 'p'))->whereRaw(ProductoVigente::sql('p'))->limit($limit)->get();
    }
    private function expiringLots($limit=20) { if (! $this->col('product_lots','expiry')) return []; return DB::table('product_lots as pl')->leftJoin('products as p','p.id','=','pl.product_id')->selectRaw("pl.id, COALESCE(p.name,'Producto') as product_name, pl.lot, pl.expiry, COALESCE(pl.stock,0) as stock, COALESCE(pl.min_stock,0) as min_stock, COALESCE(pl.cost,0) as cost, COALESCE(pl.price,0) as price, COALESCE(pl.status,'ok') as status")->whereNotNull('pl.expiry')->whereDate('pl.expiry','>=',Carbon::today()->toDateString())->whereDate('pl.expiry','<=',Carbon::today()->addDays(90)->toDateString())->orderBy('pl.expiry')->when(true, fn ($q) => $this->applyProductTenant($q, 'p'))->whereRaw(ProductoVigente::sql('p'))->limit($limit)->get(); }
    private function quarantineLots($limit=20) { if (! $this->col('product_lots','status')) return []; return DB::table('product_lots as pl')->leftJoin('products as p','p.id','=','pl.product_id')->selectRaw("pl.id, COALESCE(p.name,'Producto') as product_name, pl.lot, pl.expiry, COALESCE(pl.stock,0) as stock, COALESCE(pl.status,'ok') as status, pl.alert_code")->whereIn('pl.status',['cuarentena','quarantine','bloqueado'])->orderByDesc('pl.updated_at')->when(true, fn ($q) => $this->applyProductTenant($q, 'p'))->whereRaw(ProductoVigente::sql('p'))->limit($limit)->get(); }
    public function expiringProducts(Request $request)
    {
        // Blindaje de rol: reporte del negocio, vedado al cajero (vendedor).
        \App\Support\Roles::requiereNegocio($request->user());
        $scope = (string) $request->query('scope', 'upcoming');
        if (! in_array($scope, ['upcoming', 'expired', 'all'], true)) {
            $scope = 'upcoming';
        }
        $days = max(1, min(365, (int) $request->query('days', 90)));
        $search = trim((string) $request->query('search', ''));
        $limit = max(20, min(500, (int) $request->query('limit', 200)));

        $rows = $this->expiringProductRows($scope, $days, $search, $limit);

        return \App\Support\EtagCondicional::jsonEstable($request, [
            'source' => 'postgres_expiring_products_v1',
            'generated_at' => Carbon::now()->toIso8601String(),
            'filters' => [
                'scope' => $scope,
                'days' => $days,
                'search' => $search,
                'limit' => $limit,
            ],
            'summary' => $this->expiringProductSummary($rows, $days),
            'rows' => $rows,
        ], ['generated_at']);
    }

    public function expiringProductsExport(Request $request)
    {
        // Blindaje de rol: reporte del negocio, vedado al cajero (vendedor).
        \App\Support\Roles::requiereNegocio($request->user());
        $scope = (string) $request->query('scope', 'upcoming');
        if (! in_array($scope, ['upcoming', 'expired', 'all'], true)) {
            $scope = 'upcoming';
        }
        $days = max(1, min(365, (int) $request->query('days', 90)));
        $search = trim((string) $request->query('search', ''));
        $limit = max(20, min(500, (int) $request->query('limit', 200)));
        $rows = $this->expiringProductRows($scope, $days, $search, $limit);
        $headers = ['Producto', 'DIGEMID / RS', 'Principio activo', 'Lote', 'Vence', 'Días', 'Stock', 'Estado'];
        $exportRows = array_map(function ($row) {
            return [
                $row['product_name'] ?? '',
                $row['digemid_code'] ?? '-',
                $row['active_ingredient'] ?? '-',
                $row['lot'] ?? 'SIN LOTE',
                $row['expiry'] ?? '',
                $row['days_left'] ?? '',
                $row['stock'] ?? 0,
                $row['recommended_action'] ?? '',
            ];
        }, $rows);

        if (strtolower((string) $request->query('format', 'xls')) === 'pdf') {
            return $this->expiringProductsExportPdf($rows);
        }

        return $this->tableDownloadResponse(
            'reporte_productos_por_caducar',
            $headers,
            $exportRows,
            (string) $request->query('format', 'xls'),
            'Productos por caducar',
        );
    }

    /**
     * GET /reports/products-lots/export
     * Export filtrable de productos + lotes por costo, precio y presentación.
     */
    public function productsLotsExport(Request $request)
    {
        // Blindaje de rol: reporte del negocio, vedado al cajero (vendedor).
        \App\Support\Roles::requiereNegocio($request->user());
        if (! $this->table('products')) {
            return response()->json(['message' => 'No hay productos.'], 404);
        }

        $search = trim((string) $request->query('search', ''));
        $costMin = $request->query('cost_min');
        $costMax = $request->query('cost_max');
        $priceMin = $request->query('price_min');
        $priceMax = $request->query('price_max');
        $presentation = trim((string) $request->query('presentation', ''));
        $format = (string) $request->query('format', 'xls');

        $hasLots = $this->table('product_lots');
        $stockExpr = $hasLots ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(p.stock, 0)';

        $q = DB::table('products as p');
        ProductoVigente::aplicar($q, 'p'); // solo productos vigentes (excluye dados de baja)

        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id) && $this->col('products', 'company_id')) {
            $q->where('p.company_id', $tenant->id);
        }

        if ($hasLots) {
            $q->leftJoin(DB::raw("(
                SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                FROM product_lots
                WHERE quality_status IS NULL OR quality_status = 'aprobado'
                GROUP BY product_id
            ) AS ls"), 'ls.product_id', '=', 'p.id');
        }

        $q->selectRaw("p.id, p.name, COALESCE(p.presentation,'') as presentation, COALESCE(p.cost,0) as cost, COALESCE(p.price,0) as price, {$stockExpr} as stock, COALESCE(p.min_stock,0) as min_stock");

        if ($search !== '') {
            $term = '%' . strtolower($search) . '%';
            $q->whereRaw("lower(p.name) like ?", [$term]);
        }
        if ($costMin !== null && $costMin !== '') $q->whereRaw('COALESCE(p.cost,0) >= ?', [(float) $costMin]);
        if ($costMax !== null && $costMax !== '') $q->whereRaw('COALESCE(p.cost,0) <= ?', [(float) $costMax]);
        if ($priceMin !== null && $priceMin !== '') $q->whereRaw('COALESCE(p.price,0) >= ?', [(float) $priceMin]);
        if ($priceMax !== null && $priceMax !== '') $q->whereRaw('COALESCE(p.price,0) <= ?', [(float) $priceMax]);
        if ($presentation !== '') $q->whereRaw('lower(COALESCE(p.presentation,\'\')) like ?', ['%' . strtolower($presentation) . '%']);

        $rows = $q->orderBy('p.name')->limit(1000)->get();

        $headers = ['Producto', 'Presentación', 'Costo', 'Precio', 'Stock', 'Mínimo'];
        $exportRows = $rows->map(function ($r) {
            return [$r->name, $r->presentation ?: '-', number_format($r->cost, 2), number_format($r->price, 2), $r->stock, $r->min_stock];
        })->toArray();

        if (strtolower($format) === 'pdf') {
            return $this->productsLotsExportPdf($rows);
        }

        return $this->tableDownloadResponse(
            'productos_y_lotes',
            $headers,
            $exportRows,
            $format,
            'Productos y lotes',
        );
    }

    private function productsLotsExportPdf($rows)
    {
        require_once app_path('Libraries/FPDF/fpdf.php');

        $pdf = new \FPDF('L', 'mm', 'A4');
        $pdf->AddPage();
        $pdf->SetFont('Helvetica', 'B', 14);
        $pdf->Cell(0, 10, 'Productos y lotes', 0, 1, 'C');
        $pdf->SetFont('Helvetica', '', 9);
        $pdf->Cell(0, 6, 'Generado: ' . Carbon::now()->format('d/m/Y H:i') . ' · Total: ' . count($rows) . ' productos', 0, 1, 'C');
        $pdf->Ln(3);

        $widths = [80, 50, 30, 30, 25, 25];
        $headers = ['Producto', 'Presentación', 'Costo', 'Precio', 'Stock', 'Mínimo'];
        $pdf->SetFont('Helvetica', 'B', 9);
        $pdf->SetFillColor(15, 118, 110);
        $pdf->SetTextColor(255, 255, 255);
        foreach ($headers as $i => $h) {
            $pdf->Cell($widths[$i], 8, $h, 1, 0, 'C', true);
        }
        $pdf->Ln();

        $pdf->SetFont('Helvetica', '', 8);
        $pdf->SetTextColor(0, 0, 0);
        $fill = false;
        foreach ($rows as $r) {
            $pdf->SetFillColor(240, 245, 244);
            $pdf->Cell($widths[0], 7, substr($r->name, 0, 45), 1, 0, 'L', $fill);
            $pdf->Cell($widths[1], 7, substr($r->presentation ?: '-', 0, 28), 1, 0, 'L', $fill);
            $pdf->Cell($widths[2], 7, number_format($r->cost, 2), 1, 0, 'R', $fill);
            $pdf->Cell($widths[3], 7, number_format($r->price, 2), 1, 0, 'R', $fill);
            $pdf->Cell($widths[4], 7, number_format($r->stock, 0), 1, 0, 'R', $fill);
            $pdf->Cell($widths[5], 7, number_format($r->min_stock, 0), 1, 1, 'R', $fill);
            $fill = !$fill;
        }
        if (count($rows) === 0) {
            $pdf->Cell(array_sum($widths), 10, 'Sin registros.', 1, 1, 'C');
        }

        $filename = 'Productos_y_lotes_' . date('Y-m-d_Hi') . '.pdf';
        return response($pdf->Output('S'), 200)
            ->header('Content-Type', 'application/pdf')
            ->header('Content-Disposition', 'attachment; filename="' . $filename . '"');
    }

    private function expiringProductsExportPdf(array $rows)
    {
        require_once app_path('Libraries/FPDF/fpdf.php');

        $pdf = new \FPDF('L', 'mm', 'A4');
        $pdf->AddPage();
        $pdf->SetFont('Helvetica', 'B', 14);
        $pdf->Cell(0, 10, 'Productos por caducar', 0, 1, 'C');
        $pdf->SetFont('Helvetica', '', 9);
        $pdf->Cell(0, 6, 'Generado: ' . Carbon::now()->format('d/m/Y H:i') . ' · Total: ' . count($rows) . ' productos', 0, 1, 'C');
        $pdf->Ln(3);

        $widths = [65, 30, 45, 25, 22, 15, 18, 45];
        $headers = ['Producto', 'DIGEMID/RS', 'Principio activo', 'Lote', 'Vence', 'Días', 'Stock', 'Acción sugerida'];
        $pdf->SetFont('Helvetica', 'B', 8);
        $pdf->SetFillColor(15, 118, 110);
        $pdf->SetTextColor(255, 255, 255);
        foreach ($headers as $i => $h) {
            $pdf->Cell($widths[$i], 8, $h, 1, 0, 'C', true);
        }
        $pdf->Ln();

        $pdf->SetFont('Helvetica', '', 7);
        $pdf->SetTextColor(0, 0, 0);
        $fill = false;
        foreach ($rows as $r) {
            $daysLeft = $r['days_left'] ?? null;
            if ($daysLeft !== null && $daysLeft <= 15) {
                $pdf->SetFillColor(254, 226, 226);
            } elseif ($daysLeft !== null && $daysLeft <= 30) {
                $pdf->SetFillColor(254, 243, 199);
            } else {
                $pdf->SetFillColor($fill ? 240 : 255, $fill ? 245 : 255, $fill ? 244 : 255);
            }
            $pdf->Cell($widths[0], 7, substr($r['product_name'] ?? '', 0, 38), 1, 0, 'L', true);
            $pdf->Cell($widths[1], 7, substr($r['digemid_code'] ?? '-', 0, 18), 1, 0, 'C', true);
            $pdf->Cell($widths[2], 7, substr($r['active_ingredient'] ?? '-', 0, 26), 1, 0, 'L', true);
            $pdf->Cell($widths[3], 7, substr($r['lot'] ?? 'SIN LOTE', 0, 14), 1, 0, 'C', true);
            $pdf->Cell($widths[4], 7, $r['expiry'] ?? '', 1, 0, 'C', true);
            $pdf->Cell($widths[5], 7, (string) ($r['days_left'] ?? '-'), 1, 0, 'C', true);
            $pdf->Cell($widths[6], 7, number_format($r['stock'] ?? 0, 0), 1, 0, 'R', true);
            $pdf->Cell($widths[7], 7, substr($r['recommended_action'] ?? '-', 0, 28), 1, 1, 'L', true);
            $fill = !$fill;
        }
        if (count($rows) === 0) {
            $pdf->Cell(array_sum($widths), 10, 'Sin registros.', 1, 1, 'C');
        }

        $filename = 'Productos_por_caducar_' . date('Y-m-d_Hi') . '.pdf';
        return response($pdf->Output('S'), 200)
            ->header('Content-Type', 'application/pdf')
            ->header('Content-Disposition', 'attachment; filename="' . $filename . '"');
    }

    private function expiringProductRows(string $scope = 'upcoming', int $days = 90, string $search = '', int $limit = 200): array
    {
        if (! $this->table('product_lots') || ! $this->table('products')) return [];

        $today = Carbon::today()->toDateString();
        $until = Carbon::today()->addDays($days)->toDateString();

        $expiryExpr = null;
        if ($this->col('product_lots', 'expiry_date') && $this->col('product_lots', 'expiry')) {
            $expiryExpr = 'COALESCE(pl.expiry_date, pl.expiry)';
        } elseif ($this->col('product_lots', 'expiry_date')) {
            $expiryExpr = 'pl.expiry_date';
        } elseif ($this->col('product_lots', 'expiry')) {
            $expiryExpr = 'pl.expiry';
        } else {
            return [];
        }

        $lotParts = [];
        if ($this->col('product_lots', 'lot_number')) $lotParts[] = "NULLIF(pl.lot_number,'')";
        if ($this->col('product_lots', 'lot')) $lotParts[] = "NULLIF(pl.lot,'')";
        if ($this->col('product_lots', 'batch_code')) $lotParts[] = "NULLIF(pl.batch_code,'')";
        $lotExpr = $lotParts ? 'COALESCE(' . implode(', ', $lotParts) . ')' : "'SIN LOTE'";

        $stockParts = [];
        if ($this->col('product_lots', 'qty_available')) $stockParts[] = 'pl.qty_available';
        if ($this->col('product_lots', 'stock')) $stockParts[] = 'pl.stock';
        if ($this->col('product_lots', 'qty')) $stockParts[] = 'pl.qty';
        $stockExpr = $stockParts ? 'COALESCE(' . implode(', ', $stockParts) . ', 0)' : '0';

        $digemidParts = [];
        $hasDigemidCode = $this->col('products', 'digemid_code');
        $hasSanitaryRegistry = $this->col('products', 'sanitary_registry');
        $hasRs = $this->col('products', 'rs');
        $hasChemicalCompound = $this->col('products', 'chemical_compound');
        $hasGenericName = $this->col('products', 'generic_name');
        $hasActive = $this->col('products', 'active');
        $hasLotNumber = $this->col('product_lots', 'lot_number');
        $hasLot = $this->col('product_lots', 'lot');
        $hasBatchCode = $this->col('product_lots', 'batch_code');
        if ($hasDigemidCode) $digemidParts[] = "NULLIF(p.digemid_code,'')";
        if ($hasSanitaryRegistry) $digemidParts[] = "NULLIF(p.sanitary_registry,'')";
        if ($hasRs) $digemidParts[] = "NULLIF(p.rs,'')";
        $digemidExpr = $digemidParts ? 'COALESCE(' . implode(', ', $digemidParts) . ")" : "'-'";

        $activeParts = [];
        if ($hasChemicalCompound) $activeParts[] = "NULLIF(p.chemical_compound,'')";
        if ($hasGenericName) $activeParts[] = "NULLIF(p.generic_name,'')";
        if ($hasActive) $activeParts[] = "NULLIF(p.active,'')";
        $activeExpr = $activeParts ? 'COALESCE(' . implode(', ', $activeParts) . ")" : "'-'";

        $locationExpr = $this->col('product_lots', 'location') ? "COALESCE(NULLIF(pl.location,''), '-')" : "'-'";
        $qualityExpr = $this->col('product_lots', 'quality_status') ? "COALESCE(NULLIF(pl.quality_status,''), 'aprobado')" : "'aprobado'";
        $statusExpr = $this->col('product_lots', 'status') ? "COALESCE(NULLIF(pl.status,''), 'ok')" : "'ok'";

        $q = DB::table('product_lots as pl')
            ->leftJoin('products as p', 'p.id', '=', 'pl.product_id')
            ->selectRaw(
                "pl.id, pl.product_id, COALESCE(NULLIF(p.name,''), 'Producto') as product_name, {$digemidExpr} as digemid_code, {$activeExpr} as active_ingredient, {$lotExpr} as lot, {$expiryExpr} as expiry, {$stockExpr} as stock, {$locationExpr} as location, {$qualityExpr} as quality_status, {$statusExpr} as status"
            );
        ProductoVigente::aplicar($q, 'p'); // solo productos vigentes (excluye dados de baja)

        // MULTI-TENANT: DB::table() NO aplica el scope de Eloquent, así que hay
        // que filtrar company_id a mano o el reporte mezcla lotes de TODAS las
        // empresas (p.ej. el frigorífico veía medicamentos de la botica). Sin
        // tenant resuelto no exponemos nada (mismo criterio que applyTenant).
        if ($this->col('products', 'company_id')) {
            $tenant = app()->has('tenant') ? app('tenant') : null;
            if ($tenant && isset($tenant->id)) {
                $q->where('p.company_id', $tenant->id);
            } else {
                $q->whereRaw('1 = 0');
            }
        }

        if ($scope === 'expired') {
            $q->whereRaw("{$expiryExpr} < ?", [$today]);
        } elseif ($scope === 'upcoming') {
            $q->whereRaw("{$expiryExpr} >= ? and {$expiryExpr} <= ?", [$today, $until]);
        }

        if ($search !== '') {
            $term = '%' . strtolower($search) . '%';
            $q->where(function ($w) use ($term, $hasDigemidCode, $hasSanitaryRegistry, $hasRs, $hasChemicalCompound, $hasGenericName, $hasLotNumber, $hasLot, $hasBatchCode) {
                $w->whereRaw("lower(coalesce(p.name,'')) like ?", [$term]);
                if ($hasDigemidCode) $w->orWhereRaw("lower(coalesce(p.digemid_code,'')) like ?", [$term]);
                if ($hasSanitaryRegistry) $w->orWhereRaw("lower(coalesce(p.sanitary_registry,'')) like ?", [$term]);
                if ($hasRs) $w->orWhereRaw("lower(coalesce(p.rs,'')) like ?", [$term]);
                if ($hasChemicalCompound) $w->orWhereRaw("lower(coalesce(p.chemical_compound,'')) like ?", [$term]);
                if ($hasGenericName) $w->orWhereRaw("lower(coalesce(p.generic_name,'')) like ?", [$term]);
                if ($hasLotNumber) $w->orWhereRaw("lower(coalesce(pl.lot_number,'')) like ?", [$term]);
                if ($hasLot) $w->orWhereRaw("lower(coalesce(pl.lot,'')) like ?", [$term]);
                if ($hasBatchCode) $w->orWhereRaw("lower(coalesce(pl.batch_code,'')) like ?", [$term]);
            });
        }

        $records = $q
            ->orderByRaw("{$expiryExpr} asc nulls last")
            ->orderByRaw("lower(coalesce(p.name,'')) asc")
            ->limit($limit)
            ->get();

        $rows = [];
        foreach ($records as $r) {
            $expiry = $r->expiry ? Carbon::parse($r->expiry)->toDateString() : null;
            $daysLeft = $expiry ? (int) Carbon::today()->diffInDays(Carbon::parse($expiry), false) : null;
            $statusKey = strtolower(trim((string) ($r->quality_status ?: $r->status ?: 'ok')));
            $blocked = in_array($statusKey, ['cuarentena', 'bloqueado', 'rechazado', 'digemid', 'quarantine'], true);
            $rows[] = [
                'id' => (int) ($r->id ?? 0),
                'product_id' => (int) ($r->product_id ?? 0),
                'product_name' => (string) ($r->product_name ?? 'Producto'),
                'digemid_code' => (string) ($r->digemid_code ?? '-'),
                'active_ingredient' => (string) ($r->active_ingredient ?? '-'),
                'lot' => (string) ($r->lot ?? 'SIN LOTE'),
                'expiry' => $expiry,
                'days_left' => $daysLeft,
                'stock' => (int) round((float) ($r->stock ?? 0)),
                'location' => (string) ($r->location ?? '-'),
                'quality_status' => (string) ($r->quality_status ?? 'aprobado'),
                'status' => (string) ($r->status ?? 'ok'),
                'blocked' => $blocked,
                'recommended_action' => $daysLeft === null
                    ? 'Verificar lote'
                    : ($daysLeft < 0
                        ? 'Bloquear y retirar del POS'
                        : ($daysLeft <= 30
                            ? 'Promocionar, rotar primero y vigilar'
                            : ($daysLeft <= 90 ? 'Planificar rotación' : 'Sin urgencia inmediata'))),
            ];
        }

        return $rows;
    }

    private function expiringProductSummary(array $rows, int $days): array
    {
        $summary = [
            'total_rows' => count($rows),
            'expired_count' => 0,
            'critical_count' => 0,
            'upcoming_count' => 0,
            'stock_units' => 0,
            'unique_products' => 0,
            'blocked_count' => 0,
            'window_days' => $days,
        ];
        $unique = [];
        foreach ($rows as $row) {
            $daysLeft = (int) ($row['days_left'] ?? 0);
            $summary['stock_units'] += (int) ($row['stock'] ?? 0);
            if (!empty($row['product_id'])) {
                $unique[(string) $row['product_id']] = true;
            }
            if (!empty($row['blocked'])) {
                $summary['blocked_count'] += 1;
            }
            if ($daysLeft < 0) {
                $summary['expired_count'] += 1;
            } elseif ($daysLeft <= 30) {
                $summary['critical_count'] += 1;
            }
            if ($daysLeft >= 0 && $daysLeft <= $days) {
                $summary['upcoming_count'] += 1;
            }
        }
        $summary['unique_products'] = count($unique);
        return $summary;
    }

    private function tableDownloadResponse(string $filenameBase, array $headers, array $rows, string $format, string $title)
    {
        $format = strtolower($format);
        $isPdf = in_array($format, ['pdf', 'print', 'html'], true);
        $html = $this->buildDownloadHtml($headers, $rows, $title, $isPdf);
        $filename = $filenameBase . ($isPdf ? '.html' : '.xls');
        $contentType = $isPdf
            ? 'text/html; charset=UTF-8'
            : 'application/vnd.ms-excel; charset=UTF-8';

        return response($html, 200, [
            'Content-Type' => $contentType,
            'Content-Disposition' => 'inline; filename="' . $filename . '"',
            'Cache-Control' => 'max-age=0, no-cache, must-revalidate, proxy-revalidate',
        ]);
    }

    private function buildDownloadHtml(array $headers, array $rows, string $title, bool $autoPrint = false): string
    {
        $styles = '<style>body{font-family:Arial,sans-serif;background:#f6f7fb;color:#111827;padding:24px}h1{font-size:22px;margin:0 0 16px}table{width:100%;border-collapse:collapse;background:#fff}th,td{border:1px solid #d1d5db;padding:8px 10px;font-size:12px;text-align:left}th{background:#eef2ff;font-weight:700}tr:nth-child(even) td{background:#f9fafb}.meta{margin:0 0 12px;color:#4b5563;font-size:12px}.actions{margin:0 0 16px}.actions button{padding:8px 12px;border-radius:10px;border:1px solid #111827;background:#111827;color:#fff;font-weight:700;cursor:pointer}</style>';
        $html = '<!doctype html><html><head><meta charset="UTF-8"><title>' . $this->xls($title) . '</title>' . $styles . '</head><body>';
        $html .= '<h1>' . $this->xls($title) . '</h1>';
        $html .= '<div class="meta">Generado: ' . Carbon::now()->format('d/m/Y H:i') . '</div>';
        if ($autoPrint) {
            $html .= '<div class="actions"><button onclick="window.print()">Imprimir / guardar PDF</button></div>';
        }
        $html .= '<table><thead><tr>';
        foreach ($headers as $header) {
            $html .= '<th>' . $this->xls($header) . '</th>';
        }
        $html .= '</tr></thead><tbody>';
        foreach ($rows as $row) {
            $html .= '<tr>';
            foreach ($row as $cell) {
                $html .= '<td>' . $this->xls($cell) . '</td>';
            }
            $html .= '</tr>';
        }
        $html .= '</tbody></table>';
        if ($autoPrint) {
            $html .= '<script>setTimeout(function(){window.print();},350);</script>';
        }
        $html .= '</body></html>';
        return $html;
    }
    private function recentInventoryMovements($limit=20) { if (! $this->table('inventory_movements')) return []; return DB::table('inventory_movements as im')->leftJoin('products as p','p.id','=','im.product_id')->selectRaw("im.id, im.created_at, COALESCE(p.name,'Producto') as product_name, im.lot, im.type, im.qty, im.unit_cost, im.unit_price, im.source_type, im.source_id, im.notes")->orderByDesc('im.created_at')->when(true, fn ($q) => $this->applyProductTenant($q, 'p'))->limit($limit)->get(); }
    private function valuationByCategory() { if (! $this->table('products')) return []; return DB::table('products as p')->leftJoin('categories as c','c.id','=','p.category_id')->selectRaw("COALESCE(c.name,'Sin categoria') as label, COALESCE(SUM(p.stock * COALESCE(p.cost,0)),0) as cost_value, COALESCE(SUM(p.stock * COALESCE(p.price,0)),0) as sale_value, COALESCE(SUM(p.stock),0) as units")->when(true, fn ($q) => $this->applyProductTenant($q, 'p'))->whereRaw(ProductoVigente::sql('p'))->groupBy('label')->orderByDesc('sale_value')->limit(12)->get(); }
    private function inventoryMovementTypes(Carbon $from, Carbon $to) { if (! $this->col('inventory_movements','type')) return []; $q=DB::table('inventory_movements as im')->leftJoin('products as p','p.id','=','im.product_id')->selectRaw("COALESCE(im.type,'sin_tipo') as label, COALESCE(SUM(im.qty),0) as qty, COUNT(*) as count"); $this->applyCreatedRange($q,'im',$from,$to); $this->applyProductTenant($q, 'p'); return $q->groupBy('label')->orderByDesc('count')->get(); }
    private function recentSales($limit=12) { return $this->saleRows(Carbon::now()->subYears(10), Carbon::now()->addDay(), $limit); }
    private function saleRows(Carbon $from, Carbon $to, $limit) { if (! $this->table('sales')) return []; $q = DB::table('sales as s')->select('s.id','s.created_at','s.number','s.customer_name','s.document_type','s.payment_method','s.status','s.total','s.credit_note_total','s.last_credit_note_code')->whereBetween('s.created_at',[$from,$to]); $this->applySalesTenantScope($q, 's'); return $q->orderByDesc('s.created_at')->limit($limit)->get(); }
    private function recentCreditNotes(Carbon $from, Carbon $to, $limit = 12) {
        if (! $this->table('sale_credit_notes')) return [];
        $q = DB::table('sale_credit_notes as cn')
            ->select('cn.id','cn.created_at','cn.code','cn.origin_type','cn.reference_document_number','cn.reference_document_type','cn.customer_name','cn.reason_code','cn.reason','cn.status','cn.sunat_status','cn.refund_status','cn.total')
            ->whereBetween('cn.created_at', [$from, $to]);
        $this->applySalesTenantScope($q, 'cn', 'sale_credit_notes');
        if ($this->col('sale_credit_notes', 'status')) $q->where('cn.status', '<>', 'anulada');
        return $q->orderByDesc('cn.created_at')->limit($limit)->get();
    }
    private function recentPurchases($limit=12) { return $this->purchaseRows(Carbon::now()->subYears(10), Carbon::now()->addDay(), $limit); }
    private function purchaseRows(Carbon $from, Carbon $to, $limit) {
        if (! $this->table('purchase_orders')) return [];
        $q = DB::table('purchase_orders as po')->leftJoin('providers as p','p.id','=','po.provider_id')->selectRaw("po.id, po.created_at, COALESCE(po.code, po.invoice, ('OC-' || po.id::text)) as code, COALESCE(p.name,'Sin proveedor') as provider, po.status, po.total")->whereBetween('po.created_at',[$from,$to]);
        if ($this->col('purchase_orders', 'company_id')) {
            $companyId = app()->has('tenant') && app('tenant') ? app('tenant')->id ?? 1 : 1;
            $q->where('po.company_id', $companyId);
        }
        return $q->orderByDesc('po.created_at')->limit($limit)->get();
    }
    private function pendingPurchaseReceipts($limit=12) { if (! $this->table('purchase_orders')) return []; $q=DB::table('purchase_orders as po')->leftJoin('providers as p','p.id','=','po.provider_id')->selectRaw("po.id, COALESCE(po.code, po.invoice, ('OC-' || po.id::text)) as code, COALESCE(p.name,'Sin proveedor') as provider, po.status, po.total, po.created_at"); if ($this->col('purchase_orders','status')) $q->whereIn('po.status',['borrador','aprobado','por_recibir','parcial']); $this->applyPurchaseTenant($q,'po'); return $q->orderByDesc('po.created_at')->limit($limit)->get(); }
    private function accountsPayable($limit=12) { if (! $this->table('accounts_payable')) return []; return DB::table('accounts_payable as ap')->leftJoin('providers as p','p.id','=','ap.provider_id')->selectRaw("ap.id, COALESCE(p.name,'Sin proveedor') as provider, ap.document, ap.amount, ap.paid_amount, ap.currency, ap.due_date, ap.status")->when(true, fn ($q) => \App\Support\AislamientoEmpresa::porColumna($q, 'accounts_payable', 'ap'))->orderBy('ap.due_date')->limit($limit)->get(); }

    private function salesReportFilters(Request $request)
    {
        $from = $request->query('date_from') ?: Carbon::now()->startOfMonth()->toDateString();
        $to = $request->query('date_to') ?: Carbon::today()->toDateString();
        return [
            'date_from' => $from,
            'date_to' => $to,
            'search' => (string) $request->query('search', ''),
            'document_type' => (string) $request->query('document_type', ''),
            'payment_method' => (string) $request->query('payment_method', ''),
            'status' => (string) $request->query('status', ''),
            'cashier' => (string) $request->query('cashier', ''),
            'group_by' => (string) $request->query('group_by', 'none'),
            'sort_by' => (string) $request->query('sort_by', 'created_at'),
            'sort_dir' => (string) $request->query('sort_dir', 'desc'),
        ];
    }

    private function purchaseReportFilters(Request $request)
    {
        $from = $request->query('date_from') ?: Carbon::now()->startOfMonth()->toDateString();
        $to = $request->query('date_to') ?: Carbon::today()->toDateString();
        return [
            'date_from' => $from,
            'date_to' => $to,
            'search' => (string) $request->query('search', ''),
            'provider' => (string) $request->query('provider', ''),
            'status' => (string) $request->query('status', ''),
            'group_by' => (string) $request->query('group_by', 'none'),
            'sort_by' => (string) $request->query('sort_by', 'created_at'),
            'sort_dir' => (string) $request->query('sort_dir', 'desc'),
        ];
    }

    private function purchaseReportRows(Request $request, $limit = 2000)
    {
        if (! $this->table('purchase_orders')) return [];

        $exportScope = (string) $request->query('export_scope', 'filtered');
        $from = $exportScope === 'all'
            ? Carbon::create(1970, 1, 1)->startOfDay()
            : Carbon::parse($request->query('date_from') ?: Carbon::now()->startOfMonth()->toDateString())->startOfDay();
        $to = $exportScope === 'all'
            ? Carbon::now()->endOfDay()
            : Carbon::parse($request->query('date_to') ?: Carbon::today()->toDateString())->endOfDay();
        $hasProviders = $this->table('providers');
        $hasItems = $this->table('purchase_order_items');

        $q = DB::table('purchase_orders as po');
        $selects = [
            'po.id',
            'po.created_at',
            DB::raw("COALESCE(po.code, po.invoice, ('OC-' || po.id::text)) as code"),
            DB::raw("COALESCE(po.invoice,'') as invoice"),
            DB::raw("COALESCE(po.status,'pending_approval') as status"),
            DB::raw("COALESCE(po.total,0) as total"),
        ];

        if ($hasProviders) {
            $q->leftJoin('providers as p', 'p.id', '=', 'po.provider_id');
            $selects[] = DB::raw("COALESCE(p.name,'Sin proveedor') as provider");
            $selects[] = DB::raw("COALESCE(p.ruc,'') as provider_ruc");
        } else {
            $selects[] = DB::raw("'Sin proveedor' as provider");
            $selects[] = DB::raw("'' as provider_ruc");
        }

        if ($this->col('purchase_orders', 'tracking_status')) $selects[] = DB::raw("COALESCE(po.tracking_status,'sin_estado') as tracking_status");
        else $selects[] = DB::raw("'sin_estado' as tracking_status");
        if ($this->col('purchase_orders', 'payment_status')) $selects[] = DB::raw("COALESCE(po.payment_status,'pendiente') as payment_status");
        else $selects[] = DB::raw("'pendiente' as payment_status");
        if ($this->col('purchase_orders', 'match_status')) $selects[] = DB::raw("COALESCE(po.match_status,'pendiente') as match_status");
        else $selects[] = DB::raw("'pendiente' as match_status");
        if ($this->col('purchase_orders', 'received_total')) $selects[] = DB::raw("COALESCE(po.received_total,0) as received_total");
        else $selects[] = DB::raw("0 as received_total");
        if ($this->col('purchase_orders', 'pending_total')) $selects[] = DB::raw("COALESCE(po.pending_total,0) as pending_total");
        else $selects[] = DB::raw("0 as pending_total");

        if ($hasItems) {
            $q->leftJoin('purchase_order_items as poi', 'poi.purchase_order_id', '=', 'po.id');
            $selects[] = DB::raw('COUNT(poi.id) as items_count');
            $selects[] = DB::raw('COALESCE(SUM(poi.qty),0) as qty');
        } else {
            $selects[] = DB::raw('0 as items_count');
            $selects[] = DB::raw('0 as qty');
        }

        $q->select($selects)->whereBetween('po.created_at', [$from, $to]);

        // Filtrar por company_id si existe en la tabla
        if ($this->col('purchase_orders', 'company_id')) {
            $companyId = null;
            if (app()->has('tenant') && app('tenant')) {
                $companyId = app('tenant')->id ?? 1;
            } else {
                $companyId = 1; // Fallback a empresa por defecto
            }
            $q->where('po.company_id', $companyId);
        }

        $statusFilter = strtolower(trim((string) $request->query('status', '')));
        $showVoided = $exportScope === 'all' || in_array($statusFilter, ['cancelled', 'cancelado', 'cancelada', 'anulado', 'anulada', 'void'], true);
        if ($this->col('purchase_orders', 'status') && ! $showVoided) {
            $q->whereNotIn('po.status', ['cancelled', 'cancelado', 'cancelada', 'anulado', 'anulada', 'void']);
        }

        if ($exportScope !== 'all') {
            if ($request->filled('provider') && $hasProviders) {
                $term = '%' . strtolower((string) $request->query('provider')) . '%';
                $q->whereRaw("lower(coalesce(p.name,'')) like ?", [$term]);
            }
            if ($request->filled('status')) {
                $status = strtolower(trim((string) $request->query('status')));
                if (in_array($status, ['anulado', 'anulada', 'cancelled', 'cancelado', 'cancelada', 'void'], true)) {
                    $q->whereIn('po.status', ['cancelled', 'cancelado', 'cancelada', 'anulado', 'anulada', 'void']);
                } else {
                    $q->where('po.status', $request->query('status'));
                }
            }
            if ($request->filled('search')) {
                $term = '%' . strtolower((string) $request->query('search')) . '%';
                $q->where(function ($w) use ($term, $hasProviders) {
                    $w->whereRaw("lower(coalesce(po.code,'')) like ?", [$term])
                      ->orWhereRaw("lower(coalesce(po.invoice,'')) like ?", [$term])
                      ->orWhereRaw("lower(coalesce(po.status,'')) like ?", [$term]);
                    if ($hasProviders) {
                        $w->orWhereRaw("lower(coalesce(p.name,'')) like ?", [$term]);
                    }
                });
            }
        }

        if ($hasItems) {
            $groupBy = ['po.id', 'po.created_at', 'po.code', 'po.invoice', 'po.status', 'po.total'];
            if ($hasProviders) $groupBy[] = 'p.name';
            if ($hasProviders) $groupBy[] = 'p.ruc';
            if ($this->col('purchase_orders', 'tracking_status')) $groupBy[] = 'po.tracking_status';
            if ($this->col('purchase_orders', 'payment_status')) $groupBy[] = 'po.payment_status';
            if ($this->col('purchase_orders', 'match_status')) $groupBy[] = 'po.match_status';
            if ($this->col('purchase_orders', 'received_total')) $groupBy[] = 'po.received_total';
            if ($this->col('purchase_orders', 'pending_total')) $groupBy[] = 'po.pending_total';
            $q->groupBy(...$groupBy);
        }

        $sortBy = (string) $request->query('sort_by', 'created_at');
        $sortDir = strtolower((string) $request->query('sort_dir', 'desc')) === 'asc' ? 'asc' : 'desc';
        $sortColumns = [
            'created_at' => 'po.created_at',
            'total' => 'po.total',
            'provider' => 'provider',
            'status' => 'po.status',
        ];
        $orderColumn = $sortColumns[$sortBy] ?? 'po.created_at';
        $q->orderBy($orderColumn, $sortDir);
        if ($orderColumn !== 'po.created_at') {
            $q->orderByDesc('po.created_at');
        }

        $records = $limit === null ? $q->get() : $q->limit($limit)->get();
        $rows = [];
        foreach ($records as $r) {
            $dt = Carbon::parse($r->created_at);
            $rows[] = [
                'id' => (int) $r->id,
                'created_at' => $dt->toIso8601String(),
                'fecha' => $dt->toDateString(),
                'hora' => $dt->format('H:i'),
                'code' => $r->code ?: '',
                'invoice' => $r->invoice ?: '',
                'provider' => $r->provider ?: 'Sin proveedor',
                'provider_ruc' => $r->provider_ruc ?: '',
                'status' => $r->status ?: 'pending_approval',
                'tracking_status' => $r->tracking_status ?: 'sin_estado',
                'payment_status' => $r->payment_status ?: 'pendiente',
                'match_status' => $r->match_status ?: 'pendiente',
                'items_count' => (int) ($r->items_count ?? 0),
                'qty' => round((float) ($r->qty ?? 0), 2),
                'total' => round((float) ($r->total ?? 0), 2),
                'received_total' => round((float) ($r->received_total ?? 0), 2),
                'pending_total' => round((float) ($r->pending_total ?? 0), 2),
            ];
        }
        return $rows;
    }

    private function purchaseReportSummary(array $rows)
    {
        $total = 0.0;
        $qty = 0.0;
        $items = 0;
        $pending = 0;
        foreach ($rows as $r) {
            $total += (float) ($r['total'] ?? 0);
            $qty += (float) ($r['qty'] ?? 0);
            $items += (int) ($r['items_count'] ?? 0);
            if (in_array(strtolower((string) ($r['status'] ?? '')), ['pending_approval','approved','partially_received'], true)) {
                $pending += 1;
            }
        }
        $count = count($rows);
        return [
            'purchase_count' => $count,
            'items_count' => $items,
            'qty' => round($qty, 2),
            'total' => round($total, 2),
            'ticket_avg' => $count > 0 ? round($total / $count, 2) : 0,
            'pending_count' => $pending,
        ];
    }

    private function purchaseReportGroups(array $rows, $groupBy)
    {
        $allowed = ['day', 'provider', 'document', 'status'];
        if (! in_array($groupBy, $allowed)) return [];

        $groups = [];
        foreach ($rows as $row) {
            if ($groupBy === 'day') $key = $row['fecha'] ?? '-';
            elseif ($groupBy === 'provider') $key = $row['provider'] ?? 'Sin proveedor';
            elseif ($groupBy === 'document') $key = $row['code'] ?? $row['invoice'] ?? 'Documento';
            else $key = $row['status'] ?? '-';

            if (! isset($groups[$key])) {
                $groups[$key] = [
                    'id' => $key,
                    'label' => $key,
                    'purchase_count' => 0,
                    'items_count' => 0,
                    'total' => 0.0,
                ];
            }

            $groups[$key]['purchase_count']++;
            $groups[$key]['items_count'] += (int) ($row['items_count'] ?? 0);
            $groups[$key]['total'] += (float) ($row['total'] ?? 0);
        }

        $out = [];
        foreach ($groups as $group) {
            $group['total'] = round((float) $group['total'], 2);
            $out[] = $group;
        }

        usort($out, function ($a, $b) {
            return ($b['total'] ?? 0) <=> ($a['total'] ?? 0);
        });

        return $out;
    }

    private function salesReportRowsWithTotal(Request $request, $limit)
    {
        $totalCount = 0;
        $rows = $this->salesReportRows($request, $limit, $totalCount);
        return [$rows, $totalCount];
    }

    private function salesReportRows(Request $request, $limit = 2000, &$totalOut = null)
    {
        if (! $this->table('sales')) return [];

        $exportScope = (string) $request->query('export_scope', 'filtered');
        $from = $exportScope === 'all'
            ? Carbon::create(1970, 1, 1)->startOfDay()
            : Carbon::parse($request->query('date_from') ?: Carbon::now()->startOfMonth()->toDateString())->startOfDay();
        $to = $exportScope === 'all'
            ? Carbon::now()->endOfDay()
            : Carbon::parse($request->query('date_to') ?: Carbon::today()->toDateString())->endOfDay();
        $hasUsers = $this->table('users');
        $hasCashSessions = $this->table('cash_sessions');
        $hasSaleItems = $this->table('sale_items');
        $hasCustomers = $this->table('customers') && $this->col('sales', 'customer_id');

        $q = DB::table('sales as s');
        $selects = [
            's.id',
            's.created_at',
            's.number',
            DB::raw($hasCustomers
                ? "COALESCE(NULLIF(c.customer_name,''), NULLIF(s.customer_name,''), 'Cliente varios') as customer_name"
                : "COALESCE(NULLIF(s.customer_name,''),'Cliente varios') as customer_name"),
            DB::raw($hasCustomers
                ? "COALESCE(NULLIF(c.customer_document,''), COALESCE(s.customer_document,'')) as customer_document"
                : "COALESCE(s.customer_document,'') as customer_document"),
            DB::raw("COALESCE(s.document_type,'sin_tipo') as document_type"),
            DB::raw("COALESCE(s.payment_method,'sin_pago') as payment_method"),
            DB::raw("COALESCE(s.status,'emitido') as status"),
            DB::raw("COALESCE(s.total,0) as total"),
            DB::raw("COALESCE(s.credit_note_total,0) as credit_note_total"),
            DB::raw("COALESCE(s.last_credit_note_code,'') as last_credit_note_code"),
        ];

        if ($hasCustomers) {
            $q->leftJoin('customers as c', 'c.id', '=', 's.customer_id');
            $selects[] = DB::raw("COALESCE(s.customer_id, c.id) as customer_id");
        } else {
            $selects[] = DB::raw("NULL as customer_id");
        }

        if ($hasUsers) {
            $q->leftJoin('users as u', 'u.id', '=', 's.user_id');
            $selects[] = DB::raw("COALESCE(u.name,'Cajero') as cashier");
        } else {
            $selects[] = DB::raw("'Cajero' as cashier");
        }

        if ($hasCashSessions) {
            $q->leftJoin('cash_sessions as cs', 'cs.id', '=', 's.cash_session_id');
            $selects[] = DB::raw("COALESCE(cs.code,'-') as cash_session_code");
        } else {
            $selects[] = DB::raw("'-' as cash_session_code");
        }

        if ($hasSaleItems) {
            $q->leftJoin('sale_items as si', 'si.sale_id', '=', 's.id');
            $selects[] = DB::raw('COUNT(si.id) as items_count');
            $selects[] = DB::raw('COALESCE(SUM(si.qty),0) as qty');
        } else {
            $selects[] = DB::raw('0 as items_count');
            $selects[] = DB::raw('0 as qty');
        }

        if ($this->col('sales', 'sunat_status')) {
            $selects[] = DB::raw("COALESCE(s.sunat_status,'sin_estado') as sunat_status");
        } else {
            $selects[] = DB::raw("'sin_estado' as sunat_status");
        }

        $q->select($selects)->whereBetween('s.created_at', [$from, $to]);

        // Filtrar por compañía activa si la tabla lo soporta
        $requestCompanyRuc = preg_replace('/\D+/', '', (string) $request->query('company_ruc', ''));
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant) {
            $this->applySalesTenantScope($q, 's');
        } elseif ($requestCompanyRuc && $this->col('sales', 'company_ruc')) {
            $q->where('s.company_ruc', $requestCompanyRuc);
        }

        $statusFilter = strtolower(trim((string) $request->query('status', '')));
        // "Todos" (estado vacío) ahora INCLUYE los anulados; solo se excluyen
        // cuando el usuario filtra por un estado no-anulado en concreto.
        $showVoided = $exportScope === 'all' || $statusFilter === '' || in_array($statusFilter, self::ESTADOS_VENTA_ANULADA, true);
        if ($this->col('sales', 'status') && ! $showVoided) {
            $q->whereNotIn('s.status', self::ESTADOS_VENTA_ANULADA);
        }

        if ($exportScope !== 'all') {
            if ($request->filled('customer_id') && $hasCustomers) {
                $q->where('s.customer_id', (int) $request->query('customer_id'));
            }
            if ($request->filled('document_type')) $q->where('s.document_type', $request->query('document_type'));
            if ($request->filled('payment_method')) $q->where('s.payment_method', $request->query('payment_method'));
            if ($request->filled('status')) {
                $status = strtolower(trim((string) $request->query('status')));
                if (in_array($status, ['anulado', 'anulada', 'cancelado', 'cancelada', 'void', 'cancelled'], true)) {
                    $q->whereIn('s.status', ['anulado', 'anulada', 'cancelado', 'cancelada', 'void', 'cancelled']);
                } else {
                    $q->where('s.status', $request->query('status'));
                }
            }
            // "Mis ventas" del POS identifica al cajero por su id, no por su
            // nombre: filtrar por nombre fallaba cuando dos cajeros comparten
            // nombre, cuando el nombre trae tildes/espacios raros o cuando el
            // usuario es uno oculto (soporte) — dejaba ventas propias (incluidas
            // las notas de venta) fuera del histórico. El id es exacto.
            // Blindaje de rol: el CAJERO (vendedor) solo ve SUS ventas — se
            // fuerza su user_id e ignora cualquier cashier_id ajeno que llegue
            // en la query. Los demás roles respetan el filtro cashier_id.
            if ($hasUsers && \App\Support\Permisos\Permisos::alcance($request->user(), 'sales') === 'own') {
                $q->where('s.user_id', (int) ($request->user()->id ?? 0));
            } elseif ($request->filled('cashier_id') && $hasUsers) {
                $q->where('s.user_id', (int) $request->query('cashier_id'));
            }
            if ($request->filled('cashier') && $hasUsers) {
                $term = '%' . strtolower((string) $request->query('cashier')) . '%';
                $q->whereRaw("lower(coalesce(u.name,'')) like ?", [$term]);
            }
            if ($request->filled('search')) {
                $term = '%' . strtolower((string) $request->query('search')) . '%';
                $q->where(function ($w) use ($term, $hasUsers, $hasCustomers) {
                    $w->whereRaw("lower(coalesce(s.number,'')) like ?", [$term])
                      ->orWhereRaw("lower(coalesce(s.customer_name,'')) like ?", [$term])
                      ->orWhereRaw("lower(coalesce(s.customer_document,'')) like ?", [$term])
                      ->orWhereRaw("lower(coalesce(s.document_type,'')) like ?", [$term])
                      ->orWhereRaw("lower(coalesce(s.payment_method,'')) like ?", [$term])
                      ->orWhereRaw("lower(coalesce(s.status,'')) like ?", [$term]);
                    if ($hasCustomers) {
                        $w->orWhereRaw("lower(coalesce(c.customer_name,'')) like ?", [$term])
                          ->orWhereRaw("lower(coalesce(c.customer_document,'')) like ?", [$term]);
                    }
                    if ($hasUsers) {
                        $w->orWhereRaw("lower(coalesce(u.name,'')) like ?", [$term]);
                    }
                });
            }
        }

        if ($hasSaleItems) {
            $groupBy = ['s.id', 's.created_at', 's.number', 's.customer_name', 's.customer_document', 's.document_type', 's.payment_method', 's.status', 's.total', 's.credit_note_total', 's.last_credit_note_code'];
            if ($hasCustomers) {
                $groupBy[] = 's.customer_id';
                $groupBy[] = 'c.id';
                $groupBy[] = 'c.customer_name';
                $groupBy[] = 'c.customer_document';
            }
            if ($hasUsers) $groupBy[] = 'u.name';
            if ($hasCashSessions) $groupBy[] = 'cs.code';
            if ($this->col('sales', 'sunat_status')) $groupBy[] = 's.sunat_status';
            $q->groupBy(...$groupBy);
        }

        $sortBy = (string) $request->query('sort_by', 'created_at');
        $sortDir = strtolower((string) $request->query('sort_dir', 'desc')) === 'asc' ? 'asc' : 'desc';
        $sortColumns = [
            'created_at' => 's.created_at',
            'total' => 's.total',
            'customer_name' => 's.customer_name',
            'cashier' => 'cashier',
            'status' => 's.status',
        ];
        $orderColumn = $sortColumns[$sortBy] ?? 's.created_at';
        $q->orderBy($orderColumn, $sortDir);
        if ($orderColumn !== 's.created_at') {
            $q->orderByDesc('s.created_at');
        }

        // getCountForPagination() maneja bien el groupBy (cuenta comprobantes
        // reales, no filas del join con sale_items) envolviendo la query en
        // una subconsulta — igual que hace internamente ->paginate().
        $totalOut = (clone $q)->getCountForPagination();
        $records = $limit === null ? $q->get() : $q->limit($limit)->get();
        $rows = [];
        foreach ($records as $r) {
            $dt = Carbon::parse($r->created_at);
            $rows[] = [
                'id' => (int) $r->id,
                'created_at' => $dt->toIso8601String(),
                'fecha' => $dt->toDateString(),
                'hora' => $dt->format('H:i'),
                'number' => $r->number,
                'customer_name' => $r->customer_name,
                'customer_document' => $r->customer_document ?: '',
                'customer_id' => $r->customer_id ?? null,
                'document_type' => $r->document_type,
                'payment_method' => $r->payment_method,
                'status' => $r->status,
                'cashier' => $r->cashier,
                'cash_session_code' => $r->cash_session_code,
                'items_count' => (int) ($r->items_count ?? 0),
                'qty' => round((float) ($r->qty ?? 0), 2),
                'total' => round((float) ($r->total ?? 0), 2),
                'credit_note_total' => round((float) ($r->credit_note_total ?? 0), 2),
                'last_credit_note_code' => $r->last_credit_note_code ?: '',
                'sunat_status' => $r->sunat_status ?: 'sin_estado',
            ];
        }
        return $rows;
    }

    private function salesReportSummary(array $rows)
    {
        // Las ANULADAS se listan (fila tachada) pero NO cuantifican en el
        // resumen: ni monto ni conteo. Se informan aparte (voided_*).
        $total = 0.0;
        $credit = 0.0;
        $qty = 0.0;
        $items = 0;
        $count = 0;
        $voidedCount = 0;
        $voidedTotal = 0.0;
        foreach ($rows as $r) {
            if ($this->esFilaAnulada($r)) {
                $voidedCount++;
                $voidedTotal += (float) ($r['total'] ?? 0);
                continue;
            }
            $count++;
            $total += (float) ($r['total'] ?? 0);
            $credit += (float) ($r['credit_note_total'] ?? 0);
            $qty += (float) ($r['qty'] ?? 0);
            $items += (int) ($r['items_count'] ?? 0);
        }
        $net = max(0, $total - $credit);

        return [
            'sales_count' => $count,
            'items_count' => $items,
            'qty' => round($qty, 2),
            'total' => round($total, 2),
            'credit_note_total' => round($credit, 2),
            'net_sales_total' => round($net, 2),
            'ticket_avg' => $count > 0 ? round($total / $count, 2) : 0,
            'voided_count' => $voidedCount,
            'voided_total' => round($voidedTotal, 2),
        ];
    }

    private function salesReportGroups(array $rows, $groupBy)
    {
        $allowed = ['day', 'cashier', 'customer', 'document', 'status', 'payment_method'];
        if (! in_array($groupBy, $allowed)) return [];

        $groups = [];
        foreach ($rows as $row) {
            // Anuladas fuera de los grupos (no cuantifican), salvo que se
            // agrupe justamente por estado: ahí son el dato pedido.
            if ($groupBy !== 'status' && $this->esFilaAnulada($row)) continue;
            if ($groupBy === 'day') $key = $row['fecha'] ?? '-';
            elseif ($groupBy === 'cashier') $key = $row['cashier'] ?? '-';
            elseif ($groupBy === 'customer') $key = $row['customer_name'] ?? 'Cliente varios';
            elseif ($groupBy === 'document') $key = ($row['document_type'] ?? '-') . ' · ' . ($row['number'] ?? '-');
            elseif ($groupBy === 'status') $key = $row['status'] ?? '-';
            else $key = $row['payment_method'] ?? '-';

            if (! isset($groups[$key])) {
                $groups[$key] = [
                    'id' => $key,
                    'label' => $key,
                    'sales_count' => 0,
                    'items_count' => 0,
                    'qty' => 0.0,
                    'credit_note_total' => 0.0,
                    'total' => 0.0,
                ];
            }

            $groups[$key]['sales_count']++;
            $groups[$key]['items_count'] += (int) ($row['items_count'] ?? 0);
            $groups[$key]['qty'] += (float) ($row['qty'] ?? 0);
            $groups[$key]['credit_note_total'] += (float) ($row['credit_note_total'] ?? 0);
            $groups[$key]['total'] += (float) ($row['total'] ?? 0);
        }

        $out = [];
        foreach ($groups as $group) {
            $group['qty'] = round((float) $group['qty'], 2);
            $group['credit_note_total'] = round((float) $group['credit_note_total'], 2);
            $group['total'] = round((float) $group['total'], 2);
            $out[] = $group;
        }

        usort($out, function ($a, $b) {
            return ($b['total'] ?? 0) <=> ($a['total'] ?? 0);
        });

        return $out;
    }

    private function salesItemReportFilters(Request $request)
    {
        $from = $request->query('date_from') ?: Carbon::today()->toDateString();
        $to = $request->query('date_to') ?: Carbon::today()->toDateString();
        return [
            'date_from' => $from,
            'date_to' => $to,
            'search' => (string) $request->query('search', ''),
            'customer_id' => (string) $request->query('customer_id', ''),
            'document_type' => (string) $request->query('document_type', ''),
            'payment_method' => (string) $request->query('payment_method', ''),
            'status' => (string) $request->query('status', ''),
            'lot' => (string) $request->query('lot', ''),
            'group_by' => (string) $request->query('group_by', 'none'),
        ];
    }

    private function salesItemReportRows(Request $request, $limit = 2000)
    {
        if (! $this->table('sales') || ! $this->table('sale_items')) return [];
        $from = Carbon::parse($request->query('date_from') ?: Carbon::today()->toDateString())->startOfDay();
        $to = Carbon::parse($request->query('date_to') ?: Carbon::today()->toDateString())->endOfDay();
        $q = DB::table('sale_items as si')
            ->join('sales as s', 's.id', '=', 'si.sale_id')
            ->leftJoin('products as p', 'p.id', '=', 'si.product_id')
            ->leftJoin('users as u', 'u.id', '=', 's.user_id')
            ->leftJoin('cash_sessions as cs', 'cs.id', '=', 's.cash_session_id')
            ->selectRaw("si.id as item_id, si.sale_id, s.created_at, s.number as comprobante, s.document_type as tipo_comprobante, COALESCE(NULLIF(s.customer_name,''),'Cliente varios') as cliente, s.customer_document as documento_cliente, s.payment_method as metodo_pago, s.status as estado, COALESCE(u.name,'Cajero') as cajero, cs.code as caja, si.product_id, COALESCE(si.product_name, p.name, 'Producto') as producto, si.lot as lote, COALESCE(si.sanitary_registry, p.sanitary_registry, p.rs) as registro_sanitario, si.qty as cantidad, si.unit_price as precio_unitario, si.total as total_linea, s.total as total_comprobante");
        // Categoría del producto (en perfumería es la marca: Armaf…), para filtrar y agrupar.
        $conCategoria = $this->table('categories') && $this->col('products', 'category_id');
        if ($conCategoria) {
            $q->leftJoin('categories as cat', 'cat.id', '=', 'p.category_id')
              ->addSelect(DB::raw('p.category_id as category_id'), DB::raw('cat.name as categoria'));
        }
        $q->whereBetween('s.created_at', [$from, $to]);
        $this->applySalesTenantScope($q, 's');
        if ($conCategoria && $request->filled('category_id')) $q->where('p.category_id', (int) $request->query('category_id'));

        if ($request->filled('document_type')) $q->where('s.document_type', $request->query('document_type'));
        if ($request->filled('payment_method')) $q->where('s.payment_method', $request->query('payment_method'));
        if ($request->filled('status')) {
            $status = strtolower(trim((string) $request->query('status')));
            if (in_array($status, ['anulado', 'anulada'], true)) {
                $q->whereIn('s.status', ['anulado', 'anulada']);
            } else {
                $q->where('s.status', $request->query('status'));
            }
        }
        if ($request->filled('lot')) $q->whereRaw('lower(coalesce(si.lot,\'\')) like ?', ['%' . strtolower($request->query('lot')) . '%']);
        if ($request->filled('product_id')) $q->where('si.product_id', (int) $request->query('product_id'));
        if ($request->filled('search')) {
            $term = '%' . strtolower($request->query('search')) . '%';
            $q->where(function ($w) use ($term) {
                $w->whereRaw('lower(coalesce(s.number,\'\')) like ?', [$term])
                  ->orWhereRaw('lower(coalesce(s.customer_name,\'\')) like ?', [$term])
                  ->orWhereRaw('lower(coalesce(s.customer_document,\'\')) like ?', [$term])
                  ->orWhereRaw('lower(coalesce(si.product_name,\'\')) like ?', [$term])
                  ->orWhereRaw('lower(coalesce(si.lot,\'\')) like ?', [$term])
                  ->orWhereRaw('lower(coalesce(si.sanitary_registry,\'\')) like ?', [$term]);
            });
        }

        $records = $q->orderByDesc('s.created_at')->orderBy('si.id')->limit($limit)->get();
        $rows = [];
        foreach ($records as $r) {
            $dt = Carbon::parse($r->created_at);
            $total = round((float) $r->total_linea, 2);
            $base = round($total / 1.18, 2);
            $igv = round($total - $base, 2);
            $qty = (float) $r->cantidad;
            $unit = (float) $r->precio_unitario;
            $rows[] = [
                'id' => (int) $r->item_id,
                'item_id' => (int) $r->item_id,
                'sale_id' => (int) $r->sale_id,
                'fecha' => $dt->toDateString(),
                'hora' => $dt->format('H:i'),
                'fecha_hora' => $dt->toDateTimeString(),
                'comprobante' => $r->comprobante,
                'tipo_comprobante' => $r->tipo_comprobante,
                'cliente' => $r->cliente,
                'documento_cliente' => $r->documento_cliente,
                'metodo_pago' => $r->metodo_pago,
                'estado' => $r->estado,
                'cajero' => $r->cajero,
                'caja' => $r->caja,
                'product_id' => $r->product_id,
                'producto' => $r->producto,
                'category_id' => isset($r->category_id) ? (int) $r->category_id : null,
                'categoria' => $r->categoria ?? null,
                'lote' => $r->lote,
                'registro_sanitario' => $r->registro_sanitario,
                'cantidad' => $qty,
                'precio_unitario' => round($unit, 2),
                'valor_unitario' => round($unit / 1.18, 2),
                'valor_venta' => $base,
                'igv' => $igv,
                'total' => $total,
                'total_comprobante' => round((float) $r->total_comprobante, 2),
            ];
        }
        return $rows;
    }

    private function salesItemReportSummary(array $rows)
    {
        $saleIds = [];
        $qty = 0.0; $base = 0.0; $igv = 0.0; $total = 0.0;
        foreach ($rows as $r) {
            // Líneas de ventas ANULADAS no cuantifican en el resumen.
            if ($this->esFilaAnulada($r, 'estado')) continue;
            $saleIds[$r['sale_id']] = true;
            $qty += (float) $r['cantidad'];
            $base += (float) $r['valor_venta'];
            $igv += (float) $r['igv'];
            $total += (float) $r['total'];
        }
        return [
            'sales_count' => count($saleIds),
            'lines_count' => count($rows),
            'qty' => round($qty, 2),
            'base' => round($base, 2),
            'igv' => round($igv, 2),
            'total' => round($total, 2),
        ];
    }

    private function salesItemReportGroups(array $rows, $groupBy)
    {
        $allowed = ['day', 'product', 'product_lot', 'category', 'payment_method', 'document_type', 'cashier', 'status'];
        if (! in_array($groupBy, $allowed)) return [];
        $map = [];
        foreach ($rows as $r) {
            // Anuladas fuera de los grupos, salvo agrupación por estado.
            if ($groupBy !== 'status' && $this->esFilaAnulada($r, 'estado')) continue;
            if ($groupBy === 'day') $key = $r['fecha'];
            elseif ($groupBy === 'product') $key = $r['producto'];
            elseif ($groupBy === 'product_lot') $key = $r['producto'] . ' / Lote ' . ($r['lote'] ?: '-');
            elseif ($groupBy === 'category') $key = $r['categoria'] ?? 'Sin categoría';
            elseif ($groupBy === 'payment_method') $key = $r['metodo_pago'] ?: '-';
            elseif ($groupBy === 'document_type') $key = $r['tipo_comprobante'] ?: '-';
            elseif ($groupBy === 'cashier') $key = $r['cajero'] ?: '-';
            else $key = $r['estado'] ?: '-';
            if (! isset($map[$key])) $map[$key] = ['id' => $key, 'label' => $key, 'sales' => [], 'sales_count' => 0, 'lines_count' => 0, 'qty' => 0.0, 'base' => 0.0, 'igv' => 0.0, 'total' => 0.0];
            $map[$key]['sales'][$r['sale_id']] = true;
            $map[$key]['lines_count']++;
            $map[$key]['qty'] += (float) $r['cantidad'];
            $map[$key]['base'] += (float) $r['valor_venta'];
            $map[$key]['igv'] += (float) $r['igv'];
            $map[$key]['total'] += (float) $r['total'];
        }
        $out = [];
        foreach ($map as $g) {
            $g['sales_count'] = count($g['sales']);
            unset($g['sales']);
            $g['qty'] = round($g['qty'], 2);
            $g['base'] = round($g['base'], 2);
            $g['igv'] = round($g['igv'], 2);
            $g['total'] = round($g['total'], 2);
            $out[] = $g;
        }
        usort($out, function ($a, $b) { return $b['total'] <=> $a['total']; });
        return $out;
    }

    private function decodePayments($json, $fallbackMethod, $fallbackAmount)
    {
        $arr = json_decode((string) $json, true);
        if (! is_array($arr) || ! count($arr)) return [['method' => $fallbackMethod ?: 'efectivo', 'amount' => (float) $fallbackAmount]];
        return $arr;
    }

    private function xls($value)
    {
        return htmlspecialchars((string) $value, ENT_QUOTES, 'UTF-8');
    }

    private function operationalAlerts(array $kpis)
    {
        $alerts = [];
        if (($kpis['low_stock_count'] ?? 0) > 0) $alerts[] = ['type'=>'warning','area'=>'Inventario','title'=>'Productos bajo minimo','message'=>'Hay '.$kpis['low_stock_count'].' SKU por debajo o igual al stock minimo.'];
        if (($kpis['expiring_lots_count'] ?? 0) > 0) $alerts[] = ['type'=>'warning','area'=>'Inventario','title'=>'Lotes proximos a vencer','message'=>'Hay '.$kpis['expiring_lots_count'].' lotes con vencimiento dentro de 90 dias.'];
        if (($kpis['quarantine_lots_count'] ?? 0) > 0) $alerts[] = ['type'=>'danger','area'=>'Calidad','title'=>'Lotes en cuarentena','message'=>'Existen lotes bloqueados o en cuarentena que requieren revision.'];
        if (($kpis['digemid_alert_count'] ?? 0) > 0) $alerts[] = ['type'=>'danger','area'=>'DIGEMID','title'=>'Alertas sanitarias activas','message'=>'Revise alertas DIGEMID activas y lotes afectados.'];
        if (abs((float) ($kpis['closed_cash_diff'] ?? 0)) > 0.01) $alerts[] = ['type'=>'warning','area'=>'Caja','title'=>'Diferencia de cierre','message'=>'Hay diferencia acumulada de caja en el periodo seleccionado.'];
        if (($kpis['sunat_pending_count'] ?? 0) > 0) $alerts[] = ['type'=>'warning','area'=>'SUNAT','title'=>'Comprobantes pendientes','message'=>'Hay documentos electronicos pendientes u observados.'];
        if (! count($alerts)) $alerts[] = ['type'=>'success','area'=>'Operacion','title'=>'Sin alertas criticas','message'=>'No se detectaron alertas criticas con los datos actuales.'];
        return $alerts;
    }

    /**
     * «Salud de tablas»: COUNT(*) de doce tablas de la BASE ENTERA. Es una
     * métrica del servidor, no de la empresa: en una base compartida le decía a
     * cada botica cuántas ventas, compras y productos tienen las demás. Sólo se
     * sirve con la clave de superadmin (cabecera X-SuperAdmin-Key); a un usuario
     * de empresa se le devuelve la lista vacía (auditoría de fugas 26-09-2026).
     */
    private function databaseHealth(?Request $request = null)
    {
        if (! $request || ! \App\Support\SuperAdminAuth::check($request->header('X-SuperAdmin-Key'))) {
            return [];
        }
        $tables = ['sales','sale_items','purchase_orders','purchase_order_items','purchase_receipts','purchase_receipt_items','products','product_lots','inventory_movements','digemid_alerts','cash_sessions','app_settings'];
        $rows = [];
        foreach ($tables as $table) $rows[] = ['table'=>$table,'exists'=>$this->table($table),'rows'=>$this->safeCount($table)];
        return $rows;
    }

    private function executiveSummary(array $kpis, array $alerts)
    {
        $critical = 0;
        foreach ($alerts as $alert) if (($alert['type'] ?? '') === 'danger') $critical++;
        $parts = [];
        $parts[] = 'Ventas del periodo: S/ ' . number_format((float) ($kpis['sales_total'] ?? 0), 2, '.', ',') . ' en ' . (int) ($kpis['sales_count'] ?? 0) . ' operaciones.';
        if (($kpis['credit_note_count'] ?? 0) > 0) {
            $parts[] = 'Notas de crédito: S/ ' . number_format((float) ($kpis['credit_note_total'] ?? 0), 2, '.', ',') . ' en ' . (int) ($kpis['credit_note_count'] ?? 0) . ' documentos.';
            $parts[] = 'Ventas netas estimadas: S/ ' . number_format((float) ($kpis['net_sales_total'] ?? max(0, (float) ($kpis['sales_total'] ?? 0) - (float) ($kpis['credit_note_total'] ?? 0))), 2, '.', ',') . '.';
        }
        $parts[] = 'Compras del periodo: S/ ' . number_format((float) ($kpis['purchases_total'] ?? 0), 2, '.', ',') . ' en ' . (int) ($kpis['purchase_count'] ?? 0) . ' documentos.';
        $parts[] = 'Inventario valorizado a precio de venta: S/ ' . number_format((float) ($kpis['inventory_sale_value'] ?? 0), 2, '.', ',') . '.';
        $parts[] = $critical > 0 ? 'Atencion: existen ' . $critical . ' alertas criticas.' : 'No hay alertas criticas activas en el tablero.';
        return implode(' ', $parts);
    }
}
