<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Analytics360AiController — capa de analítica PROFUNDA de Analítica 360 (APP-02).
 *
 * Complementa a Analytics360Controller (dashboard/hallazgos/ABC-XYZ) con lo que
 * el documento maestro pide para tomar decisiones:
 *
 *   · executive-summary  → conclusiones + prioridades + narrativa ejecutiva.
 *   · forecast           → pronóstico de ventas (tendencia + estacionalidad,
 *                          banda de confianza) y demanda por producto con
 *                          riesgo de quiebre y compra sugerida.
 *   · categories-trend   → categorías en crecimiento / caída con evidencia.
 *   · strengths          → fortalezas del negocio (§11 del doc).
 *   · assistant          → preguntas en lenguaje natural (§13.3).
 *
 * Principios del doc (§2.4/§13.4) respetados al pie de la letra:
 *   - Gemini recibe SOLO un contexto controlado (JSON de indicadores/hallazgos
 *     ya calculados); nunca consulta la BD ni ejecuta SQL.
 *   - Toda cifra que aparece en una conclusión sale de una consulta tenant-scoped
 *     verificable; si Gemini no está disponible, hay una redacción determinística
 *     de respaldo — la app NUNCA depende de la IA para funcionar.
 *   - Cálculo en PostgreSQL, gated por instalación, company_id siempre.
 */
class Analytics360AiController extends Controller
{
    use MicroAppGate;

    private const SLUG = 'analytics-360';
    private const APP_NAME = 'Analítica 360';

    // ── Endpoints ─────────────────────────────────────────────────────────────

    /** Conclusiones + prioridades + narrativa (cacheado 3 h por empresa). */
    public function executiveSummary(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();
        $months = max(3, min(36, (int) $request->query('months', 12)));

        $key = "a360:exec:v2:{$cid}:{$months}";
        if ($request->boolean('fresh')) {
            Cache::forget($key);
        }

        $payload = Cache::remember($key, 3 * 3600, function () use ($cid, $months) {
            $ctx = $this->buildContext($cid, $months);
            [$conclusions, $priorities] = $this->deterministicConclusions($ctx);

            $narrative = null;
            $ai = false;
            $text = $this->geminiNarrative($ctx, $conclusions, $priorities);
            if ($text) {
                $narrative = $text;
                $ai = true;
            } else {
                $narrative = $this->fallbackNarrative($ctx);
            }

            return [
                'period'       => $ctx['periodo'],
                'kpis'         => $ctx['indicadores'],
                'conclusions'  => $conclusions,
                'priorities'   => $priorities,
                'narrative'    => $narrative,
                'ai'           => $ai,
                'generated_at' => now()->toIso8601String(),
            ];
        });

        return response()->json($payload);
    }

    /** Pronóstico de ventas mensuales + demanda por producto. */
    public function forecast(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();
        $horizon = max(1, min(6, (int) $request->query('horizon', 3)));

        $core = $this->forecastCore($cid, $horizon);

        // Demanda por producto (top por venta reciente) con riesgo de quiebre
        // y compra sugerida para 30 días de cobertura (+20% de seguridad).
        $d90 = Carbon::now()->subDays(90);
        $d30 = Carbon::now()->subDays(30);
        $rows = DB::select(
            "SELECT p.id, p.name, COALESCE(p.stock,0) AS stock, COALESCE(p.cost,0) AS cost,
                    COALESCE(SUM(si.qty) FILTER (WHERE s.created_at >= ?),0) AS qty_30,
                    COALESCE(SUM(si.qty),0) AS qty_90
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             JOIN products p ON p.id = si.product_id
             WHERE si.company_id = ? AND s.created_at >= ? AND {$this->notVoid('s')} AND {$this->notService('p')}
             GROUP BY p.id, p.name, p.stock, p.cost
             ORDER BY qty_90 DESC
             LIMIT 20",
            [$d30, $cid, $d90]
        );

        $products = [];
        foreach ($rows as $r) {
            // Velocidad ponderada: 60% ritmo del último mes + 40% promedio 90d.
            $daily = 0.6 * ((float) $r->qty_30 / 30.0) + 0.4 * ((float) $r->qty_90 / 90.0);
            if ($daily <= 0) continue;
            $stock = (float) $r->stock;
            $next30 = round($daily * 30, 1);
            $daysLeft = $daily > 0 ? $stock / $daily : null;
            $suggest = max(0, (int) ceil($daily * 30 * 1.2 - $stock));
            $products[] = [
                'id'            => (int) $r->id,
                'name'          => $r->name,
                'stock'         => $stock,
                'demanda_30d'   => $next30,
                'dias_stock'    => $daysLeft !== null ? round($daysLeft, 1) : null,
                'riesgo_quiebre'=> $daysLeft !== null && $daysLeft < 15,
                'compra_sugerida' => $suggest,
                'inversion_est' => round($suggest * (float) $r->cost, 2),
            ];
        }
        usort($products, fn ($a, $b) => ($a['dias_stock'] ?? 999) <=> ($b['dias_stock'] ?? 999));

        return response()->json(array_merge($core, [
            'products' => $products,
            'method'   => [
                'serie'     => 'Tendencia lineal (mínimos cuadrados) sobre los últimos 12 meses, ajustada por índice estacional del mes calendario. Banda ≈80% con el error histórico del ajuste.',
                'productos' => 'Demanda 30d = 60% del ritmo del último mes + 40% del promedio de 90 días. Compra sugerida cubre 30 días +20% de seguridad, descontando el stock actual.',
            ],
        ]));
    }

    /** Categorías en crecimiento / caída (últimos 3 meses vs los 3 previos). */
    public function categoriesTrend(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        return response()->json(['categories' => $this->categoriesTrendCore($cid)]);
    }

    /** Fortalezas del negocio (§11): lo que va bien, con evidencia. */
    public function strengths(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        return response()->json(['strengths' => $this->strengthsCore($cid)]);
    }

    /** Asistente en lenguaje natural (§13.3) sobre herramientas controladas (§13.4). */
    public function assistant(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $q = trim((string) $request->input('question', ''));
        if ($q === '' || mb_strlen($q) > 300) {
            return response()->json(['message' => 'Escribe una pregunta de hasta 300 caracteres.'], 422);
        }

        [$intent, $data, $answer] = $this->answerQuestion($cid, $q);

        // Gemini pule la redacción usando SOLO los datos calculados.
        $ai = false;
        $polished = $this->geminiAnswer($q, $intent, $data, $answer);
        if ($polished) {
            $answer = $polished;
            $ai = true;
        }

        return response()->json([
            'intent' => $intent,
            'answer' => $answer,
            'data'   => $data,
            'ai'     => $ai,
        ]);
    }

    // ── Núcleo: contexto controlado para la IA ───────────────────────────────

    /** Contexto controlado (§2.4): SOLO indicadores/hallazgos ya calculados. */
    private function buildContext(int $cid, int $months): array
    {
        $to = Carbon::now();
        $from = (clone $to)->subMonthsNoOverflow($months);

        $s = DB::selectOne(
            "SELECT COALESCE(SUM(total),0) AS ventas, COUNT(*) AS tickets
             FROM sales WHERE company_id = ? AND created_at BETWEEN ? AND ? AND {$this->notVoid()}",
            [$cid, $from, $to]
        );
        // FIX (costo del LOTE, no de la ficha): `p.cost` está a menudo por CAJA
        // mientras el lote guarda el costo de la unidad de venta — hasta 34× de
        // diferencia — y con él la IA recibía márgenes inflados. El costo sale
        // de sale_items.product_lot_id → product_lots.cost, con `p.cost` como
        // caída EXPLÍCITA solo para las líneas sin lote enlazado; se declara
        // cuántas fueron para que el contexto no mienta.
        $i = DB::selectOne(
            "SELECT COALESCE(SUM(si.qty),0) AS unidades, COALESCE(SUM(si.total),0) AS revenue,
                    COALESCE(SUM(si.qty * COALESCE(NULLIF(pl.cost, 0), p.cost, 0)),0) AS cogs,
                    COUNT(*) AS items_total,
                    COUNT(*) FILTER (WHERE si.product_lot_id IS NOT NULL AND COALESCE(pl.cost,0) > 0) AS items_lot
             FROM sale_items si JOIN sales s ON s.id = si.sale_id
             LEFT JOIN products p ON p.id = si.product_id
             LEFT JOIN product_lots pl ON pl.id = si.product_lot_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}",
            [$cid, $from, $to]
        );

        $inv = DB::selectOne(
            "SELECT COALESCE(SUM(GREATEST(COALESCE(stock,0),0)*COALESCE(cost,0)),0) AS valor,
                    COUNT(*) AS productos
             FROM products WHERE company_id = ?", [$cid]
        );

        // Semáforo rápido de inventario (versión ligera del clasificador).
        $d90 = Carbon::now()->subDays(90);
        $invRisk = DB::selectOne(
            "WITH v AS (
                SELECT si.product_id,
                       SUM(si.qty) AS qty_all,
                       SUM(si.qty) FILTER (WHERE s.created_at >= ?) AS qty_90,
                       MAX(s.created_at) AS last_sold
                FROM sale_items si JOIN sales s ON s.id = si.sale_id
                WHERE si.company_id = ? AND {$this->notVoid('s')}
                GROUP BY si.product_id
            )
            SELECT
              COUNT(*) FILTER (WHERE COALESCE(p.stock,0) > 0 AND (v.qty_all IS NULL OR v.last_sold < now() - interval '90 days')) AS muertos,
              COALESCE(SUM(GREATEST(COALESCE(p.stock,0),0)*COALESCE(p.cost,0)) FILTER (WHERE COALESCE(p.stock,0) > 0 AND (v.qty_all IS NULL OR v.last_sold < now() - interval '90 days')),0) AS capital_muerto,
              COUNT(*) FILTER (WHERE COALESCE(v.qty_90,0) > 0 AND COALESCE(p.stock,0) > (COALESCE(v.qty_90,0)/3.0)*6) AS sobrestock,
              COUNT(*) FILTER (WHERE COALESCE(p.min_stock,0) > 0 AND COALESCE(p.stock,0) <= COALESCE(p.min_stock,0)) AS quiebre
            FROM products p LEFT JOIN v ON v.product_id = p.id
            WHERE p.company_id = ? AND {$this->notService('p')}",
            [$d90, $cid, $cid]
        );

        // Crecimiento reciente (últimos 3 meses completos vs 3 previos).
        $growth = $this->windowGrowth($cid);

        // Categorías top en subida/caída.
        $cats = $this->categoriesTrendCore($cid);
        $up = array_values(array_filter($cats, fn ($c) => $c['estado'] === 'crecimiento'));
        $down = array_values(array_filter($cats, fn ($c) => $c['estado'] === 'caida'));

        // Pronóstico del próximo mes.
        $fc = $this->forecastCore($cid, 1);
        $nextMonth = $fc['forecast'][0] ?? null;

        $ventas = (float) $s->ventas;
        $revenue = (float) $i->revenue;
        $cogs = (float) $i->cogs;

        return [
            'periodo' => ['months' => $months, 'from' => $from->toDateString(), 'to' => $to->toDateString()],
            'indicadores' => [
                'ventas'               => round($ventas, 2),
                'tickets'              => (int) $s->tickets,
                'ticket_promedio'      => $s->tickets > 0 ? round($ventas / $s->tickets, 2) : 0,
                'unidades'             => round((float) $i->unidades, 2),
                'utilidad_bruta'       => round($revenue - $cogs, 2),
                'margen_bruto_pct'     => $revenue > 0 ? round(($revenue - $cogs) / $revenue * 100, 1) : 0,
                'valor_inventario'     => round((float) $inv->valor, 2),
                'productos_activos'    => (int) $inv->productos,
                'stock_muerto'         => (int) $invRisk->muertos,
                'capital_stock_muerto' => round((float) $invRisk->capital_muerto, 2),
                'sobrestock'           => (int) $invRisk->sobrestock,
                'riesgo_quiebre'       => (int) $invRisk->quiebre,
                'crecimiento_trim_pct' => $growth,
            ],
            'categorias_subiendo' => array_slice($up, 0, 3),
            'categorias_cayendo'  => array_slice($down, 0, 3),
            'pronostico_prox_mes' => $nextMonth,
            // Con qué costo se calculó la utilidad: lote (fiable) vs ficha.
            'origen_costo' => [
                'base'            => 'product_lots.cost',
                'caida'           => 'products.cost',
                'lineas'          => (int) ($i->items_total ?? 0),
                'lineas_con_lote' => (int) ($i->items_lot ?? 0),
                'pct_con_lote'    => ($i->items_total ?? 0) > 0
                    ? round(((int) $i->items_lot) / ((int) $i->items_total) * 100, 1)
                    : null,
            ],
        ];
    }

    /** Conclusiones y prioridades determinísticas (siempre disponibles). */
    private function deterministicConclusions(array $ctx): array
    {
        $k = $ctx['indicadores'];
        $conclusions = [];
        $priorities = [];

        // 1) Crecimiento.
        if ($k['crecimiento_trim_pct'] !== null) {
            $g = $k['crecimiento_trim_pct'];
            $conclusions[] = $g >= 0
                ? "Las ventas del último trimestre crecieron {$g}% frente al trimestre anterior."
                : 'Las ventas del último trimestre cayeron ' . abs($g) . '% frente al trimestre anterior: revisa disponibilidad de los productos fuertes y precios.';
            if ($g < -5) {
                $priorities[] = ['title' => 'Frenar la caída de ventas', 'detail' => 'Caída trimestral de ' . abs($g) . '%. Verifica quiebres de stock en los productos de mayor rotación y compara precios con la competencia.', 'impact' => 'alto'];
            }
        }

        // 2) Margen.
        if ($k['margen_bruto_pct'] > 0) {
            $conclusions[] = "El margen bruto del periodo es {$k['margen_bruto_pct']}% (utilidad S/ " . number_format($k['utilidad_bruta'], 2) . " sobre S/ " . number_format($k['ventas'], 2) . ' vendidos).';
            if ($k['margen_bruto_pct'] < 20) {
                $priorities[] = ['title' => 'Recuperar margen', 'detail' => "Margen bruto de {$k['margen_bruto_pct']}% — por debajo del 25-30% típico de botica. Revisa productos que se venden con margen mínimo o bajo costo.", 'impact' => 'alto'];
            }
        }

        // 3) Capital inmovilizado.
        if ($k['capital_stock_muerto'] > 0) {
            $pctInv = $k['valor_inventario'] > 0 ? round($k['capital_stock_muerto'] / $k['valor_inventario'] * 100, 1) : 0;
            $conclusions[] = "Hay S/ " . number_format($k['capital_stock_muerto'], 2) . " inmovilizados en {$k['stock_muerto']} productos sin venta hace más de 90 días ({$pctInv}% del inventario).";
            $priorities[] = ['title' => 'Liberar capital inmovilizado', 'detail' => "S/ " . number_format($k['capital_stock_muerto'], 2) . " en stock muerto. Liquidar con descuento, trasladar o devolver al proveedor libera caja para comprar lo que sí rota.", 'impact' => $pctInv > 20 ? 'alto' : 'medio'];
        }

        // 4) Sobrestock / quiebre.
        if ($k['sobrestock'] > 0) {
            $conclusions[] = "{$k['sobrestock']} productos tienen más de 6 meses de cobertura: se está comprando por encima de la demanda.";
        }
        if ($k['riesgo_quiebre'] > 0) {
            $conclusions[] = "{$k['riesgo_quiebre']} productos están en o por debajo de su stock mínimo: riesgo de venta perdida.";
            $priorities[] = ['title' => 'Reponer productos en quiebre', 'detail' => "{$k['riesgo_quiebre']} productos en riesgo de quiebre. Cada quiebre de un producto de alta rotación es venta que se va a la competencia.", 'impact' => 'alto'];
        }

        // 5) Categorías.
        foreach (array_slice($ctx['categorias_subiendo'], 0, 1) as $c) {
            $conclusions[] = "La categoría «{$c['category']}» crece {$c['growth_pct']}% (últimos 3 meses vs los 3 previos): fortaleza para ampliar surtido y exhibición.";
        }
        foreach (array_slice($ctx['categorias_cayendo'], 0, 1) as $c) {
            $conclusions[] = "La categoría «{$c['category']}» cae " . abs($c['growth_pct']) . '%: verifica si es estacional o falta de stock.';
        }

        // 6) Pronóstico.
        if ($ctx['pronostico_prox_mes']) {
            $f = $ctx['pronostico_prox_mes'];
            $conclusions[] = "Proyección para {$f['month']}: ventas de aproximadamente S/ " . number_format($f['total'], 0) . " (rango S/ " . number_format($f['low'], 0) . " – S/ " . number_format($f['high'], 0) . ').';
        }

        // Prioridades: máximo 3, alto primero.
        usort($priorities, fn ($a, $b) => ($b['impact'] === 'alto' ? 1 : 0) <=> ($a['impact'] === 'alto' ? 1 : 0));

        return [$conclusions, array_slice($priorities, 0, 3)];
    }

    private function fallbackNarrative(array $ctx): string
    {
        $k = $ctx['indicadores'];
        $parts = [];
        $parts[] = 'En el periodo la botica vendió S/ ' . number_format($k['ventas'], 2) . " en {$k['tickets']} tickets (ticket promedio S/ " . number_format($k['ticket_promedio'], 2) . "), con margen bruto de {$k['margen_bruto_pct']}%.";
        if ($k['capital_stock_muerto'] > 0) {
            $parts[] = 'El punto más urgente es el capital inmovilizado: S/ ' . number_format($k['capital_stock_muerto'], 2) . " en {$k['stock_muerto']} productos sin rotación.";
        }
        if ($k['riesgo_quiebre'] > 0) {
            $parts[] = "Además, {$k['riesgo_quiebre']} productos están al borde del quiebre y pueden costar ventas.";
        }
        if ($ctx['pronostico_prox_mes']) {
            $parts[] = 'Para el próximo mes se proyectan ventas cercanas a S/ ' . number_format($ctx['pronostico_prox_mes']['total'], 0) . '.';
        }
        return implode(' ', $parts);
    }

    // ── Núcleo: pronóstico ────────────────────────────────────────────────────

    /** Serie mensual + regresión con estacionalidad + banda ≈80%. */
    private function forecastCore(int $cid, int $horizon): array
    {
        // Historia mensual (hasta 24 meses), incluyendo meses en cero.
        $from = Carbon::now()->subMonthsNoOverflow(24)->startOfMonth();
        $rows = DB::select(
            "SELECT to_char(created_at,'YYYY-MM') AS ym, COALESCE(SUM(total),0) AS total, COUNT(*) AS tickets
             FROM sales WHERE company_id = ? AND created_at >= ? AND {$this->notVoid()}
             GROUP BY ym ORDER BY ym",
            [$cid, $from]
        );
        $byMonth = [];
        foreach ($rows as $r) $byMonth[$r->ym] = ['total' => (float) $r->total, 'tickets' => (int) $r->tickets];

        if (empty($byMonth)) {
            return ['history' => [], 'forecast' => [], 'insufficient' => true];
        }

        // Serie continua desde el primer mes con venta hasta el mes pasado
        // completo (el mes en curso se muestra aparte, no entra a la regresión).
        $firstYm = array_key_first($byMonth);
        $cursor = Carbon::createFromFormat('Y-m', $firstYm)->startOfMonth();
        $lastFull = Carbon::now()->subMonthNoOverflow()->startOfMonth();
        $series = [];
        while ($cursor <= $lastFull) {
            $ym = $cursor->format('Y-m');
            $series[] = ['month' => $ym, 'total' => round($byMonth[$ym]['total'] ?? 0, 2), 'tickets' => $byMonth[$ym]['tickets'] ?? 0];
            $cursor->addMonthNoOverflow();
        }
        $n = count($series);
        if ($n < 4) {
            return ['history' => $series, 'forecast' => [], 'insufficient' => true];
        }

        // Índice estacional por mes calendario (solo con ≥14 meses de historia).
        $seasonal = array_fill(1, 12, 1.0);
        if ($n >= 14) {
            $avgAll = array_sum(array_column($series, 'total')) / max(1, $n);
            if ($avgAll > 0) {
                $byCal = [];
                foreach ($series as $p) {
                    $m = (int) substr($p['month'], 5, 2);
                    $byCal[$m][] = $p['total'];
                }
                foreach ($byCal as $m => $vals) {
                    $idx = (array_sum($vals) / count($vals)) / $avgAll;
                    $seasonal[$m] = max(0.5, min(1.8, $idx));
                }
            }
        }

        // Regresión lineal (mínimos cuadrados) sobre la serie desestacionalizada
        // de los últimos 12 meses.
        $window = array_slice($series, -min(12, $n));
        $pts = [];
        foreach ($window as $i => $p) {
            $m = (int) substr($p['month'], 5, 2);
            $pts[] = ['x' => $i, 'y' => $seasonal[$m] > 0 ? $p['total'] / $seasonal[$m] : $p['total']];
        }
        $nn = count($pts);
        $sx = array_sum(array_column($pts, 'x'));
        $sy = array_sum(array_column($pts, 'y'));
        $sxy = 0.0; $sxx = 0.0;
        foreach ($pts as $p) { $sxy += $p['x'] * $p['y']; $sxx += $p['x'] * $p['x']; }
        $den = $nn * $sxx - $sx * $sx;
        $b = $den != 0 ? ($nn * $sxy - $sx * $sy) / $den : 0.0;
        $a = ($sy - $b * $sx) / $nn;

        // Error del ajuste (σ de residuos sobre la serie real).
        $sse = 0.0;
        foreach ($window as $i => $p) {
            $m = (int) substr($p['month'], 5, 2);
            $fit = max(0, ($a + $b * $i) * $seasonal[$m]);
            $sse += ($p['total'] - $fit) ** 2;
        }
        $sigma = sqrt($sse / max(1, $nn - 2));

        // Pronóstico.
        $forecast = [];
        $future = Carbon::now()->startOfMonth();
        for ($h = 0; $h < $horizon; $h++) {
            $x = $nn - 1 + ($h + 1);
            $m = (int) $future->format('n');
            $yhat = max(0, ($a + $b * $x) * $seasonal[$m]);
            $forecast[] = [
                'month' => $future->format('Y-m'),
                'total' => round($yhat, 2),
                'low'   => round(max(0, $yhat - 1.28 * $sigma), 2),
                'high'  => round($yhat + 1.28 * $sigma, 2),
            ];
            $future->addMonthNoOverflow();
        }

        // Tendencia mensual en soles (pendiente de la regresión).
        return [
            'history'   => $series,
            'forecast'  => $forecast,
            'trend_per_month' => round($b, 2),
            'sigma'     => round($sigma, 2),
            'insufficient' => false,
        ];
    }

    // ── Núcleo: categorías y fortalezas ──────────────────────────────────────

    private function categoriesTrendCore(int $cid): array
    {
        $lastFullEnd = Carbon::now()->startOfMonth();            // inicio del mes actual
        $lastStart = (clone $lastFullEnd)->subMonthsNoOverflow(3); // últimos 3 meses completos
        $prevStart = (clone $lastStart)->subMonthsNoOverflow(3);   // 3 previos

        $rows = DB::select(
            "SELECT COALESCE(c.name,'Sin categoría') AS category,
                    COALESCE(SUM(si.total) FILTER (WHERE s.created_at >= ? AND s.created_at < ?),0) AS last3,
                    COALESCE(SUM(si.total) FILTER (WHERE s.created_at >= ? AND s.created_at < ?),0) AS prev3,
                    COALESCE(SUM(si.total),0) AS total,
                    COALESCE(SUM(si.qty * COALESCE(NULLIF(pl.cost, 0), p.cost, 0)),0) AS cogs
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             LEFT JOIN products p ON p.id = si.product_id
             LEFT JOIN product_lots pl ON pl.id = si.product_lot_id
             LEFT JOIN categories c ON c.id = p.category_id
             WHERE si.company_id = ? AND s.created_at >= ? AND {$this->notVoid('s')}
             GROUP BY category
             HAVING COALESCE(SUM(si.total),0) > 0
             ORDER BY total DESC
             LIMIT 15",
            [$lastStart, $lastFullEnd, $prevStart, $lastStart, $cid, $prevStart]
        );

        $out = [];
        foreach ($rows as $r) {
            $last3 = (float) $r->last3;
            $prev3 = (float) $r->prev3;
            $growth = $prev3 > 0 ? round(($last3 - $prev3) / $prev3 * 100, 1) : null;
            $estado = 'estable';
            if ($growth !== null) {
                if ($growth > 10) $estado = 'crecimiento';
                elseif ($growth < -10) $estado = 'caida';
            } elseif ($last3 > 0) {
                $estado = 'nueva';
            }
            $total = (float) $r->total;
            $cogs = (float) $r->cogs;
            $out[] = [
                'category'   => $r->category,
                'ultimos_3m' => round($last3, 2),
                'previos_3m' => round($prev3, 2),
                'growth_pct' => $growth,
                'estado'     => $estado,
                'margen_pct' => $total > 0 ? round(($total - $cogs) / $total * 100, 1) : null,
            ];
        }
        return $out;
    }

    private function strengthsCore(int $cid): array
    {
        $strengths = [];
        $d90 = Carbon::now()->subDays(90);

        // 1) Productos fuertes: venta constante + margen sano.
        $rows = DB::select(
            "SELECT p.name,
                    COALESCE(SUM(si.qty),0) AS qty,
                    COALESCE(SUM(si.total),0) AS revenue,
                    COALESCE(SUM(si.qty*COALESCE(NULLIF(pl.cost, 0), p.cost, 0)),0) AS cogs,
                    COUNT(DISTINCT to_char(s.created_at,'YYYY-MM')) AS meses
             FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN products p ON p.id = si.product_id
             LEFT JOIN product_lots pl ON pl.id = si.product_lot_id
             WHERE si.company_id = ? AND s.created_at >= ? AND {$this->notVoid('s')} AND {$this->notService('p')}
             GROUP BY p.name
             HAVING COALESCE(SUM(si.total),0) > 0
                AND COUNT(DISTINCT to_char(s.created_at,'YYYY-MM')) >= 2
                AND (COALESCE(SUM(si.total),0) - COALESCE(SUM(si.qty*COALESCE(NULLIF(pl.cost, 0), p.cost, 0)),0)) / NULLIF(COALESCE(SUM(si.total),0),0) >= 0.25
             ORDER BY revenue DESC LIMIT 8",
            [$cid, $d90]
        );
        if ($rows) {
            $strengths[] = [
                'code' => 'FUE-PRODUCTOS', 'icon' => '💪',
                'title' => 'Productos fuertes (rotan y dejan margen)',
                'detail' => count($rows) . ' productos combinan venta constante (≥2 de los últimos 3 meses) y margen ≥25%. Asegura su disponibilidad y buena ubicación.',
                'items' => array_map(fn ($r) => [
                    'name' => $r->name,
                    'revenue' => round((float) $r->revenue, 2),
                    'margen_pct' => round(((float) $r->revenue - (float) $r->cogs) / (float) $r->revenue * 100, 1),
                ], $rows),
            ];
        }

        // 2) Categorías en crecimiento con buen margen.
        $cats = array_filter($this->categoriesTrendCore($cid), fn ($c) => $c['estado'] === 'crecimiento' && ($c['margen_pct'] ?? 0) >= 20);
        if ($cats) {
            $strengths[] = [
                'code' => 'FUE-CATEGORIAS', 'icon' => '📈',
                'title' => 'Categorías en crecimiento sostenido',
                'detail' => 'Crecen frente al trimestre anterior con margen sano: candidatas a ampliar surtido y exhibición.',
                'items' => array_map(fn ($c) => ['name' => $c['category'], 'growth_pct' => $c['growth_pct'], 'margen_pct' => $c['margen_pct']], array_values($cats)),
            ];
        }

        // 3) Horario y día más productivos.
        $hp = DB::selectOne(
            "SELECT EXTRACT(hour FROM created_at)::int AS h, COALESCE(SUM(total),0) AS t
             FROM sales WHERE company_id = ? AND created_at >= ? AND {$this->notVoid()}
             GROUP BY h ORDER BY t DESC LIMIT 1",
            [$cid, $d90]
        );
        $dp = DB::selectOne(
            "SELECT EXTRACT(dow FROM created_at)::int AS d, COALESCE(SUM(total),0) AS t
             FROM sales WHERE company_id = ? AND created_at >= ? AND {$this->notVoid()}
             GROUP BY d ORDER BY t DESC LIMIT 1",
            [$cid, $d90]
        );
        if ($hp && $dp) {
            $dias = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
            $strengths[] = [
                'code' => 'FUE-HORARIO', 'icon' => '⏰',
                'title' => 'Horas y días fuertes identificados',
                'detail' => 'El pico de venta es alrededor de las ' . $hp->h . ':00 y el día más fuerte es el ' . ($dias[(int) $dp->d] ?? $dp->d) . '. Útil para turnos, promociones y recepción de pedidos.',
                'items' => [],
            ];
        }

        // 4) Ticket promedio mejorando.
        $t = DB::selectOne(
            "SELECT
               COALESCE(SUM(total) FILTER (WHERE created_at >= now() - interval '90 days'),0) /
                 NULLIF(COUNT(*) FILTER (WHERE created_at >= now() - interval '90 days'),0) AS cur,
               COALESCE(SUM(total) FILTER (WHERE created_at >= now() - interval '180 days' AND created_at < now() - interval '90 days'),0) /
                 NULLIF(COUNT(*) FILTER (WHERE created_at >= now() - interval '180 days' AND created_at < now() - interval '90 days'),0) AS prev
             FROM sales WHERE company_id = ? AND {$this->notVoid()}",
            [$cid]
        );
        if ($t && $t->cur !== null && $t->prev !== null && (float) $t->prev > 0) {
            $delta = round(((float) $t->cur - (float) $t->prev) / (float) $t->prev * 100, 1);
            if ($delta > 3) {
                $strengths[] = [
                    'code' => 'FUE-TICKET', 'icon' => '🧾',
                    'title' => 'El ticket promedio está subiendo',
                    'detail' => "Ticket promedio de S/ " . number_format((float) $t->cur, 2) . " en los últimos 90 días, +{$delta}% frente a los 90 previos.",
                    'items' => [],
                ];
            }
        }

        return $strengths;
    }

    // ── Núcleo: asistente ─────────────────────────────────────────────────────

    /** Enruta la pregunta a una "herramienta" interna y arma respuesta con evidencia. */
    private function answerQuestion(int $cid, string $q): array
    {
        $qn = mb_strtolower($q);
        $has = fn (string $re) => (bool) preg_match('/' . $re . '/u', $qn);

        // Sobrestock / comprando de más.
        if ($has('sobrestock|comprando de m[aá]s|compro de m[aá]s|exceso de (stock|compra)|dejar de comprar')) {
            $rows = $this->toolOverstock($cid);
            $capital = round(array_sum(array_column($rows, 'capital')), 2);
            $tops = implode('; ', array_map(
                fn ($r) => $r['name'] . ' (' . ($r['cobertura_meses'] !== null ? $r['cobertura_meses'] . ' meses de cobertura, ' : '') . 'S/ ' . number_format($r['capital'], 2) . ' inmovilizados)',
                array_slice($rows, 0, 5)
            ));
            $answer = count($rows)
                ? 'Detecté ' . count($rows) . ' productos con más de 6 meses de cobertura (compras por encima de la demanda), que concentran S/ ' . number_format($capital, 2) . '. Los que más capital atrapan: ' . $tops . '. Suspende su recompra y evalúa promoción o devolución.'
                : 'No detecté productos con sobrestock relevante (más de 6 meses de cobertura). Tus compras están alineadas con la demanda.';
            return ['sobrestock', ['products' => $rows, 'capital_total' => $capital], $answer];
        }

        // Capital inmovilizado.
        if ($has('inmovilizado|atrapado|congelado|capital')) {
            $d = $this->toolDeadStock($cid);
            $tops = implode('; ', array_map(fn ($r) => $r['name'] . ' (S/ ' . number_format($r['capital'], 2) . ', última venta: ' . $r['ultima_venta'] . ')', array_slice($d['top'] ?? [], 0, 5)));
            $answer = $d['count'] > 0
                ? "Tienes S/ " . number_format($d['capital'], 2) . " inmovilizados en {$d['count']} productos sin venta hace más de 90 días. Los que más pesan: {$tops}. Liquidar con descuento o devolver al proveedor libera esa caja."
                : 'No hay capital relevante inmovilizado: tu inventario está rotando.';
            return ['capital_inmovilizado', $d, $answer];
        }

        // Stock muerto / nadie compra.
        if ($has('no se vende|nadie compra|sin movimiento|stock muerto|no rota')) {
            $d = $this->toolDeadStock($cid);
            $tops = implode('; ', array_map(fn ($r) => $r['name'] . ' (S/ ' . number_format($r['capital'], 2) . ')', array_slice($d['top'] ?? [], 0, 5)));
            $answer = $d['count'] > 0
                ? "{$d['count']} productos no se venden hace más de 90 días (S/ " . number_format($d['capital'], 2) . " inmovilizados). Los de mayor capital: {$tops}."
                : 'Todos tus productos con stock registran ventas recientes. 👍';
            return ['stock_muerto', $d, $answer];
        }

        // Quiebre.
        if ($has('quiebre|agot|se acaba|reponer|falta stock')) {
            $rows = DB::select(
                "SELECT name, COALESCE(stock,0) AS stock, COALESCE(min_stock,0) AS min_stock
                 FROM products WHERE company_id = ? AND COALESCE(min_stock,0) > 0 AND COALESCE(stock,0) <= COALESCE(min_stock,0)
                   AND (COALESCE(stock,0) < 100000 AND upper(name) NOT LIKE 'SERVICIO%')
                 ORDER BY stock ASC LIMIT 15", [$cid]
            );
            $tops = implode('; ', array_map(fn ($r) => $r->name . ' (stock ' . $r->stock . ' / mínimo ' . $r->min_stock . ')', array_slice($rows, 0, 5)));
            $answer = count($rows)
                ? count($rows) . " productos están en o por debajo de su stock mínimo: {$tops}" . (count($rows) > 5 ? ' (y ' . (count($rows) - 5) . ' más)' : '') . '. Repón primero los de mayor rotación.'
                : 'Ningún producto con stock mínimo definido está en riesgo de quiebre.';
            return ['riesgo_quiebre', ['products' => array_map(fn ($r) => (array) $r, $rows)], $answer];
        }

        // Categorías / utilidad por categoría.
        if ($has('categor')) {
            $cats = $this->categoriesTrendCore($cid);
            $up = array_values(array_filter($cats, fn ($c) => $c['estado'] === 'crecimiento'));
            $down = array_values(array_filter($cats, fn ($c) => $c['estado'] === 'caida'));
            $answer = 'Analicé tus categorías por venta y margen (últimos 3 meses vs los 3 previos). '
                . (count($up) ? 'En crecimiento: ' . implode(', ', array_map(fn ($c) => "{$c['category']} (+{$c['growth_pct']}%)", array_slice($up, 0, 3))) . '. ' : '')
                . (count($down) ? 'En caída: ' . implode(', ', array_map(fn ($c) => $c['category'] . ' (' . $c['growth_pct'] . '%)', array_slice($down, 0, 3))) . '.' : '');
            return ['categorias', ['categories' => $cats], $answer ?: 'Aún no hay suficiente historia por categoría.'];
        }

        // Proveedores / precios (sin data de compras: se explica la limitación).
        if ($has('proveedor|laboratorio|precio.*sub|sub.*precio')) {
            $rows = DB::select(
                "SELECT COALESCE(p.manufacturer,'(sin laboratorio)') AS lab,
                        COALESCE(SUM(si.total),0) AS revenue,
                        COALESCE(SUM(si.qty*COALESCE(NULLIF(pl.cost, 0), p.cost, 0)),0) AS cogs
                 FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN products p ON p.id = si.product_id
                 LEFT JOIN product_lots pl ON pl.id = si.product_lot_id
                 WHERE si.company_id = ? AND s.created_at >= now() - interval '90 days' AND {$this->notVoid('s')}
                 GROUP BY lab ORDER BY revenue DESC LIMIT 10", [$cid]
            );
            $answer = 'Todavía no tengo historial de COMPRAS cargado para detectar subidas de precio por proveedor (solo ventas). Te muestro mientras tanto los laboratorios que más venta y margen te generan; cuando registres compras podré vigilar sus precios.';
            return ['proveedores', ['laboratorios' => array_map(fn ($r) => [
                'laboratorio' => $r->lab,
                'revenue' => round((float) $r->revenue, 2),
                'margen_pct' => (float) $r->revenue > 0 ? round(((float) $r->revenue - (float) $r->cogs) / (float) $r->revenue * 100, 1) : null,
            ], $rows)], $answer];
        }

        // Fortalezas.
        if ($has('fortaleza|qu[eé] va bien|qu[eé] hago bien|bueno')) {
            $s = $this->strengthsCore($cid);
            $answer = count($s)
                ? 'Tu botica tiene ' . count($s) . ' fortalezas claras: ' . implode('; ', array_map(fn ($x) => $x['title'], $s)) . '.'
                : 'Aún no identifico fortalezas destacables con la historia disponible.';
            return ['fortalezas', ['strengths' => $s], $answer];
        }

        // Qué revisar / prioridades.
        if ($has('revisar|prioridad|primero|esta semana|hoy')) {
            $ctx = $this->buildContext($cid, 12);
            [, $priorities] = $this->deterministicConclusions($ctx);
            $answer = count($priorities)
                ? 'Esta semana prioriza: ' . implode(' · ', array_map(fn ($p, $i) => ($i + 1) . ') ' . $p['title'], $priorities, array_keys($priorities))) . '.'
                : 'No hay urgencias detectadas: mantén la reposición de tus productos fuertes.';
            return ['prioridades', ['priorities' => $priorities], $answer];
        }

        // Ventas / tendencia / pronóstico (default informativo).
        $fc = $this->forecastCore($cid, 3);
        $last = end($fc['history']) ?: null;
        $next = $fc['forecast'][0] ?? null;
        $answer = 'Con tu historia de ventas: '
            . ($last ? "el último mes completo ({$last['month']}) vendiste S/ " . number_format($last['total'], 0) . '. ' : '')
            . ($next ? "Para {$next['month']} proyecto S/ " . number_format($next['total'], 0) . " (rango S/ " . number_format($next['low'], 0) . '–' . number_format($next['high'], 0) . '). ' : '')
            . ($fc['trend_per_month'] ?? 0 ? 'La tendencia mensual es de ' . ($fc['trend_per_month'] > 0 ? '+' : '') . 'S/ ' . number_format($fc['trend_per_month'], 0) . ' por mes.' : '');
        return ['tendencia', ['forecast' => $fc['forecast'], 'trend_per_month' => $fc['trend_per_month'] ?? 0], $answer];
    }

    // ── Herramientas internas (§13.4) ─────────────────────────────────────────

    private function toolOverstock(int $cid): array
    {
        $d90 = Carbon::now()->subDays(90);
        $rows = DB::select(
            "WITH v AS (
                SELECT si.product_id, SUM(si.qty) FILTER (WHERE s.created_at >= ?) AS qty_90
                FROM sale_items si JOIN sales s ON s.id = si.sale_id
                WHERE si.company_id = ? AND {$this->notVoid('s')}
                GROUP BY si.product_id
            )
            SELECT p.name, COALESCE(p.stock,0) AS stock, COALESCE(v.qty_90,0)/3.0 AS monthly,
                   COALESCE(p.stock,0)*COALESCE(p.cost,0) AS capital
            FROM products p JOIN v ON v.product_id = p.id
            WHERE p.company_id = ? AND {$this->notService('p')} AND COALESCE(v.qty_90,0) > 0
              AND COALESCE(p.stock,0) > (COALESCE(v.qty_90,0)/3.0)*6
            ORDER BY capital DESC LIMIT 15",
            [$d90, $cid, $cid]
        );
        return array_map(fn ($r) => [
            'name' => $r->name, 'stock' => (float) $r->stock,
            'venta_mensual' => round((float) $r->monthly, 1),
            'cobertura_meses' => (float) $r->monthly > 0 ? round((float) $r->stock / (float) $r->monthly, 1) : null,
            'capital' => round((float) $r->capital, 2),
        ], $rows);
    }

    private function toolDeadStock(int $cid): array
    {
        $rows = DB::select(
            "WITH v AS (
                SELECT si.product_id, MAX(s.created_at) AS last_sold, SUM(si.qty) AS qty_all
                FROM sale_items si JOIN sales s ON s.id = si.sale_id
                WHERE si.company_id = ? AND {$this->notVoid('s')}
                GROUP BY si.product_id
            )
            SELECT p.name, COALESCE(p.stock,0) AS stock,
                   COALESCE(p.stock,0)*COALESCE(p.cost,0) AS capital,
                   v.last_sold
            FROM products p LEFT JOIN v ON v.product_id = p.id
            WHERE p.company_id = ? AND {$this->notService('p')} AND COALESCE(p.stock,0) > 0
              AND (v.qty_all IS NULL OR v.last_sold < now() - interval '90 days')
              AND COALESCE(p.stock,0)*COALESCE(p.cost,0) > 0
            ORDER BY capital DESC LIMIT 15",
            [$cid, $cid]
        );
        $items = array_map(fn ($r) => [
            'name' => $r->name, 'stock' => (float) $r->stock,
            'capital' => round((float) $r->capital, 2),
            'ultima_venta' => $r->last_sold ? substr($r->last_sold, 0, 10) : 'nunca',
        ], $rows);

        $tot = DB::selectOne(
            "WITH v AS (
                SELECT si.product_id, MAX(s.created_at) AS last_sold, SUM(si.qty) AS qty_all
                FROM sale_items si JOIN sales s ON s.id = si.sale_id
                WHERE si.company_id = ? AND {$this->notVoid('s')}
                GROUP BY si.product_id
            )
            SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(p.stock,0)*COALESCE(p.cost,0)),0) AS capital
            FROM products p LEFT JOIN v ON v.product_id = p.id
            WHERE p.company_id = ? AND {$this->notService('p')} AND COALESCE(p.stock,0) > 0
              AND (v.qty_all IS NULL OR v.last_sold < now() - interval '90 days')",
            [$cid, $cid]
        );

        return ['count' => (int) $tot->n, 'capital' => round((float) $tot->capital, 2), 'top' => $items];
    }

    // ── Crecimiento trimestral ────────────────────────────────────────────────

    private function windowGrowth(int $cid): ?float
    {
        $r = DB::selectOne(
            "SELECT
               COALESCE(SUM(total) FILTER (WHERE created_at >= date_trunc('month', now()) - interval '3 months' AND created_at < date_trunc('month', now())),0) AS last3,
               COALESCE(SUM(total) FILTER (WHERE created_at >= date_trunc('month', now()) - interval '6 months' AND created_at < date_trunc('month', now()) - interval '3 months'),0) AS prev3
             FROM sales WHERE company_id = ? AND {$this->notVoid()}",
            [$cid]
        );
        $prev = (float) $r->prev3;
        return $prev > 0 ? round(((float) $r->last3 - $prev) / $prev * 100, 1) : null;
    }

    // ── Gemini (contexto controlado, con fallback silencioso) ────────────────

    private function geminiNarrative(array $ctx, array $conclusions, array $priorities): ?string
    {
        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey === '') return null;

        $context = json_encode([
            'periodo'      => $ctx['periodo'],
            'indicadores'  => $ctx['indicadores'],
            'categorias_subiendo' => $ctx['categorias_subiendo'],
            'categorias_cayendo'  => $ctx['categorias_cayendo'],
            'pronostico_prox_mes' => $ctx['pronostico_prox_mes'],
            'conclusiones_calculadas' => $conclusions,
            'prioridades_calculadas'  => array_map(fn ($p) => $p['title'], $priorities),
        ], JSON_UNESCAPED_UNICODE);

        $prompt = "Eres el analista de negocio de una botica peruana. Con base EXCLUSIVAMENTE en este JSON de indicadores ya calculados (no inventes ninguna cifra ni hallazgo), redacta un resumen ejecutivo de 4 a 6 oraciones en español, tono directo y cercano al dueño, montos en soles (S/). Cierra con la acción más importante. JSON:\n{$context}\nResponde solo el texto del resumen, sin viñetas, sin JSON, sin encabezados.";

        return $this->gem($prompt, $apiKey);
    }

    private function geminiAnswer(string $question, string $intent, array $data, string $deterministic): ?string
    {
        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey === '') return null;

        $context = json_encode(['datos' => $data, 'respuesta_base' => $deterministic], JSON_UNESCAPED_UNICODE);
        if (mb_strlen($context) > 12000) return null; // contexto controlado y acotado

        $prompt = "Eres el asistente analítico de una botica peruana. El dueño pregunta: «{$question}». Responde en español, máximo 5 oraciones, usando ÚNICAMENTE los datos de este JSON (cifras exactas, montos en S/). OBLIGATORIO: menciona los NOMBRES específicos de los productos/categorías del JSON (nunca digas 'los productos listados' ni resumas sin nombres). Si los datos no alcanzan, dilo con claridad. No inventes nada. JSON:\n{$context}\nResponde solo el texto.";

        return $this->gem($prompt, $apiKey);
    }

    private function gem(string $prompt, string $key): ?string
    {
        $model = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $fallbackModel = env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it');
        $text = $this->gemCall($model, $key, $prompt) ?? $this->gemCall($fallbackModel, $key, $prompt);
        if (! $text) {
            $fk = (string) env('GEMINI_API_KEY_FALLBACK', '');
            if ($fk !== '') {
                $text = $this->gemCall($model, $fk, $prompt) ?? $this->gemCall($fallbackModel, $fk, $prompt);
            }
        }
        return $text ? trim($text) : null;
    }

    private function gemCall(string $model, string $key, string $prompt): ?string
    {
        try {
            $r = Http::timeout(25)->withHeaders(['Content-Type' => 'application/json'])
                ->post("https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$key}", [
                    'contents' => [['role' => 'user', 'parts' => [['text' => $prompt]]]],
                    'generationConfig' => ['temperature' => 0.25, 'maxOutputTokens' => 500],
                ]);
            return $r->successful() ? ($r->json('candidates.0.content.parts.0.text') ?: null) : null;
        } catch (\Throwable $e) {
            Log::warning("Analytics360 Gemini {$model}: " . $e->getMessage());
            return null;
        }
    }
}
