<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Memoria de buenas decisiones (decision-memory) · v2.
 *
 * Cuenta la historia del mes: qué decisiones tomó el equipo (subir o bajar un
 * precio, dar descuentos o promociones, contratar, fiar, cobrar, reponer a
 * tiempo, abrir más horas, avisar por WhatsApp, sugerir más en caja, atender
 * en el consultorio, hacer delivery, contener gastos, recuperar clientes) y qué
 * habría pasado si no las tomaban.
 *
 * Cada tarjeta nace de una señal observable en la base (SQL y reglas visibles),
 * compara contra el mes anterior y trae un contrafactual ETIQUETADO como
 * estimación: nunca se afirma causalidad. Gemini solo redacta la historia a
 * partir de las tarjetas ya calculadas (agregados, sin datos personales).
 */
class DecisionMemoryController extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG = 'decision-memory';
    private const APP_NAME = 'Memoria de buenas decisiones';
    private const VERSION = 'v3';
    private const TTL = 1800;

    public function __construct()
    {
        $this->middleware('role:admin,contador');
    }

    /** GET /apphub/apps/decision-memory/monthly?month=YYYY-MM&refresh=0 */
    public function monthly(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        return response()->json($this->datos($request, $this->monthKey($request->query('month'))));
    }

    /**
     * GET /apphub/apps/decision-memory/announcement
     * Aviso discreto para el dashboard: el mes en curso o, si recién empieza
     * (≤ día 10) y aún no tiene decisiones, el mes anterior.
     */
    public function announcement(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $month = $this->monthKey($request->query('month'));

        // El aviso del dashboard NO construye el mes: solo lee la caché. Construir
        // aquí costaba 13 detectores, dos meses completos los primeros 10 días y una
        // llamada de red a Gemini, en cada carga del panel del administrador.
        $payload = $this->datosSiEstan($request, $month);
        $prev = Carbon::createFromFormat('!Y-m', $month)->subMonth()->format('Y-m');
        if (($payload === null || count($payload['decisions']) === 0) && now()->day <= 10) {
            $anterior = $this->datosSiEstan($request, $prev);
            if ($anterior !== null && count($anterior['decisions']) > 0) $payload = $anterior;
        }

        if ($payload === null) {
            // Nada en caché todavía: respondemos al instante y calentamos el mes
            // después de enviar la respuesta, para que la próxima carga ya lo tenga.
            $this->calentar($request, $month);
            return response()->json(['show' => false, 'month' => $month, 'preparando' => true]);
        }

        $count = count($payload['decisions']);
        if ($count === 0) return response()->json(['show' => false, 'month' => $payload['period']['key']]);
        $top = $payload['decisions'][0];
        return response()->json([
            'show' => true,
            'month' => $payload['period']['key'],
            'month_label' => $payload['period']['label'],
            'headline' => 'Tenemos un anuncio para ti',
            'subheadline' => ($count === 1 ? 'Reconocimos una buena decisión en ' : "Reconocimos {$count} buenas decisiones en ") . $payload['period']['label'] . ': ' . $this->money($payload['kpis']['estimated_impact']) . ' que no se habrían vendido.',
            'top' => $top['title'],
            'count' => $count,
            'impact' => $payload['kpis']['estimated_impact'],
        ]);
    }

    /** Igual que datos(), pero sin construir: devuelve null si no está en caché. */
    private function datosSiEstan(Request $request, string $month): ?array
    {
        $data = Cache::get($this->claveDatos($request, $month));
        return is_array($data) ? $data : null;
    }

    /** Construye el mes después de enviar la respuesta, sin hacer esperar al usuario. */
    private function calentar(Request $request, string $month): void
    {
        $cid   = $this->companyId();
        $ref   = $this->refPronostico($request);
        $fdias = $this->diasPronostico($request);
        $key   = $this->claveDatos($request, $month);
        dispatch(function () use ($cid, $month, $ref, $fdias, $key) {
            if (is_array(Cache::get($key))) return;
            try {
                Cache::put($key, $this->build($cid, $month, $ref ?: null, $fdias), self::TTL);
            } catch (\Throwable $e) {
                // Calentar es best-effort: si falla, la próxima petición lo reintenta.
            }
        })->afterResponse();
    }

    private function refPronostico(Request $request): string
    {
        $ref = (string) $request->query('pronostico_ref', '');
        return preg_match('/^\d{4}-\d{2}-\d{2}$/', $ref) ? $ref : '';
    }

    private function diasPronostico(Request $request): int
    {
        $fdias = (int) $request->query('pronostico_dias', 30);
        return in_array($fdias, [30, 60, 90], true) ? $fdias : 30;
    }

    private function claveDatos(Request $request, string $month): string
    {
        return 'decision_memory:' . self::VERSION . ':' . $this->companyId() . ":{$month}:"
            . $this->refPronostico($request) . ':' . $this->diasPronostico($request);
    }

    private function datos(Request $request, string $month): array
    {
        $cid = $this->companyId();
        // Referencia del pronóstico: qué día se "hizo" (por defecto, el anterior al
        // inicio del mes) y con cuántos días de historia (30/60/90), igual que en
        // la pantalla de Forecasting que el usuario vio.
        $ref = $this->refPronostico($request);
        $fdias = $this->diasPronostico($request);
        $key = $this->claveDatos($request, $month);
        if ((string) $request->query('refresh', '0') === '1') Cache::forget($key);
        $data = Cache::get($key);
        if (! is_array($data)) {
            $data = $this->build($cid, $month, $ref ?: null, $fdias);
            Cache::put($key, $data, self::TTL);
        }
        return $data;
    }

    // ── Construcción del mes ────────────────────────────────────────────────────

    private function build(int $cid, string $month, ?string $pronRef = null, int $pronDias = 30): array
    {
        $start = Carbon::createFromFormat('!Y-m', $month)->startOfMonth();
        $end = $start->copy()->addMonth();
        $hoy = now();
        if ($end->gt($hoy)) $end = $hoy->copy()->addDay()->startOfDay(); // mes en curso: hasta hoy
        $prevStart = $start->copy()->subMonth();
        $prevEnd = $prevStart->copy()->addDays(max(1, (int) $start->diffInDays($end, true))); // mismo largo que el tramo observado
        $current = $this->salesMetrics($cid, $start, $end);
        $previous = $this->salesMetrics($cid, $prevStart, $prevEnd);

        $decisions = []; $fallos = [];
        // Cada detector va protegido: si uno falla (una columna que no existe en
        // esta instancia, una tabla distinta) se anota y el mes se cuenta igual.
        $intentar = function (string $nombre, callable $fn) use (&$decisions, &$fallos) {
            try {
                $r = $fn();
                foreach ((is_array($r) && isset($r[0])) ? $r : [$r] as $d) if ($d) $decisions[] = $d;
            } catch (\Throwable $e) {
                $fallos[] = $nombre;
                \Illuminate\Support\Facades\Log::warning("DecisionMemory · detector {$nombre}: " . $e->getMessage());
            }
        };
        $intentar('precios', fn () => $this->priceDecisions($cid, $start, $end, $prevStart, $prevEnd));
        $intentar('descuentos', fn () => $this->discountDecision($cid, $current, $previous, $start, $end));
        $intentar('equipo', fn () => $this->staffDecision($cid, $current, $previous, $start, $end, $prevStart, $prevEnd));
        $intentar('fidelizacion', fn () => $this->loyaltyDecision($cid, $current, $previous, $start, $end));
        $intentar('credito', fn () => $this->creditDecision($cid, $current, $start, $end, $prevStart, $prevEnd));
        $intentar('cobranza', fn () => $this->collectionDecision($cid, $start, $end, $prevStart, $prevEnd));
        $intentar('reposicion', fn () => $this->restockDecision($cid, $start, $end));
        $intentar('horario', fn () => $this->hoursDecision($cid, $current, $start, $end, $prevStart, $prevEnd));
        $intentar('caja', fn () => $this->crossSellDecision($current, $previous));
        $intentar('consultorio', fn () => $this->clinicDecision($cid, $start, $end, $prevStart, $prevEnd));
        $intentar('delivery', fn () => $this->deliveryDecision($cid, $start, $end, $prevStart, $prevEnd));
        $intentar('gastos', fn () => $this->expensesDecision($cid, $current, $previous, $start, $end, $prevStart, $prevEnd));
        $intentar('recuperados', fn () => $this->recoveredDecision($cid, $current, $start, $end));

        usort($decisions, fn ($a, $b) => ($b['impact']['value'] ?? 0) <=> ($a['impact']['value'] ?? 0));
        $totalImpact = round(array_sum(array_map(fn ($d) => (float) ($d['impact']['value'] ?? 0), $decisions)), 2);
        $cfSales = round(max(0, $current['sales'] - $totalImpact), 2);
        $timeline = $this->timeline($cid, $start, $end, $prevStart, $prevEnd, $decisions);
        $pronostico = null;
        try { $pronostico = $this->vsPronostico($cid, $start, $end, $current['sales'], $totalImpact, $timeline, $pronRef, $pronDias); }
        catch (\Throwable $e) { \Illuminate\Support\Facades\Log::warning('DecisionMemory · pronóstico: ' . $e->getMessage()); }
        $tipos = [];
        foreach ($decisions as $d) { $tipos[$d['type']] = ($tipos[$d['type']] ?? 0) + (float) $d['impact']['value']; }
        arsort($tipos);

        $resultado = [
            'period' => ['key' => $month, 'label' => $this->monthLabel($start), 'previous_key' => $prevStart->format('Y-m'), 'previous_label' => $this->monthLabel($prevStart), 'en_curso' => $start->format('Y-m') === $hoy->format('Y-m'), 'dias_observados' => (int) $start->diffInDays($end, true)],
            'kpis' => [
                'sales' => round($current['sales'], 2), 'tickets' => $current['tickets'], 'average_ticket' => round($current['average_ticket'], 2),
                'previous_sales' => round($previous['sales'], 2), 'previous_tickets' => $previous['tickets'],
                'growth_pct' => $this->growthPct($current['sales'], $previous['sales']),
                'estimated_impact' => $totalImpact, 'counterfactual_sales' => $cfSales, 'decisions_count' => count($decisions),
                'impact_pct' => $current['sales'] > 0 ? round($totalImpact / $current['sales'] * 100, 1) : 0,
            ],
            'por_tipo' => array_map(fn ($k, $v) => ['tipo' => $k, 'valor' => round($v, 2)], array_keys($tipos), $tipos),
            'timeline' => $timeline,
            'pronostico' => $pronostico,
            'detectores_con_error' => $fallos,
            'decisions' => $decisions,
            'methodology' => 'Comparamos el mes elegido con el anterior (mismo número de días). El "qué habría pasado" es un escenario estimado con el ritmo anterior y el ticket observado; no prueba que una sola acción causó el resultado.',
            'assumptions' => [
                'No se atribuye causalidad cuando varias acciones ocurrieron al mismo tiempo.',
                'Solo se muestran decisiones con una señal positiva mínima y evidencia suficiente.',
                'Los montos son venta, no utilidad neta, y pueden solaparse entre tarjetas.',
            ],
            'generated_at' => now()->toIso8601String(),
        ];
        $resultado['story'] = $this->story($cid, $month, $resultado);
        return $resultado;
    }

    // ── Métricas base ───────────────────────────────────────────────────────────

    private function salesMetrics(int $cid, Carbon $start, Carbon $end): array
    {
        $hasDiscount = Schema::hasColumn('sales', 'discount_total');
        $discountExpr = $hasDiscount ? 'COALESCE(SUM(discount_total),0)' : '0';
        $row = DB::selectOne("SELECT COUNT(*) AS tickets, COALESCE(SUM(total),0) AS sales, COALESCE(AVG(total),0) AS avg_ticket, {$discountExpr} AS discount_total,
                COUNT(*) FILTER (WHERE EXTRACT(DOW FROM created_at) = 0) AS domingos, COALESCE(SUM(total) FILTER (WHERE EXTRACT(DOW FROM created_at) = 0),0) AS venta_domingos,
                COUNT(*) FILTER (WHERE EXTRACT(HOUR FROM created_at) >= 20) AS noche, COALESCE(SUM(total) FILTER (WHERE EXTRACT(HOUR FROM created_at) >= 20),0) AS venta_noche
            FROM sales WHERE company_id = ? AND {$this->notVoid()} AND created_at >= ? AND created_at < ?", [$cid, $start, $end]);
        $items = DB::selectOne("SELECT COUNT(*) AS lineas, COALESCE(SUM(si.qty),0) AS unidades, COALESCE(SUM(si.total),0) AS venta_items, COUNT(DISTINCT si.sale_id) FILTER (WHERE COALESCE(si.discount_amount,0) > 0) AS tickets_desc
            FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.company_id = ? AND {$this->notVoid('s')} AND s.created_at >= ? AND s.created_at < ?", [$cid, $start, $end]);
        [$returning, $buyers] = $this->returningCustomers($cid, $start, $end);
        $tickets = (int) $row->tickets;
        return [
            'tickets' => $tickets, 'sales' => (float) $row->sales, 'average_ticket' => (float) $row->avg_ticket, 'discount_total' => (float) $row->discount_total,
            'discounted_tickets' => (int) ($items->tickets_desc ?? 0) ?: ((float) $row->discount_total > 0 ? (int) round((float) $row->discount_total / max(1, (float) $row->avg_ticket)) : 0),
            'items_per_ticket' => $tickets > 0 ? (float) $items->lineas / $tickets : 0, 'avg_line' => (int) $items->lineas > 0 ? (float) $items->venta_items / (int) $items->lineas : 0,
            'domingos' => (int) $row->domingos, 'venta_domingos' => (float) $row->venta_domingos, 'noche' => (int) $row->noche, 'venta_noche' => (float) $row->venta_noche,
            'returning_customers' => $returning, 'buyers' => $buyers, 'returning_rate' => $buyers > 0 ? round(($returning / $buyers) * 100, 1) : 0,
        ];
    }

    private function claveCliente(): ?string
    {
        if (! Schema::hasColumn('sales', 'customer_id') && ! Schema::hasColumn('sales', 'customer_document')) return null;
        $nombre = "NULLIF(lower(customer_name),'')";
        $generico = "lower(COALESCE(customer_name,'')) NOT LIKE '%public%' AND lower(COALESCE(customer_name,'')) NOT LIKE '%varios%' AND lower(COALESCE(customer_name,'')) NOT LIKE '%general%'";
        $k = Schema::hasColumn('sales', 'customer_id') ? "COALESCE(customer_id::text, NULLIF(customer_document,''), CASE WHEN {$generico} THEN {$nombre} END)" : "COALESCE(NULLIF(customer_document,''), CASE WHEN {$generico} THEN {$nombre} END)";
        return $k;
    }

    private function returningCustomers(int $cid, Carbon $start, Carbon $end): array
    {
        $key = $this->claveCliente();
        if (! $key) return [0, 0];
        $rows = DB::select("SELECT k AS customer_key, COUNT(*) AS n FROM (SELECT {$key} AS k FROM sales WHERE company_id = ? AND {$this->notVoid()} AND created_at >= ? AND created_at < ?) x WHERE k IS NOT NULL GROUP BY 1", [$cid, $start, $end]);
        $buyers = count($rows);
        if (! $buyers) return [0, 0];
        $keys = array_map(fn ($r) => (string) $r->customer_key, $rows);
        $antes = DB::select("SELECT DISTINCT k FROM (SELECT {$key} AS k FROM sales WHERE company_id = ? AND {$this->notVoid()} AND created_at < ?) x WHERE k IS NOT NULL", [$cid, $start]);
        $set = array_flip(array_map(fn ($r) => (string) $r->k, $antes));
        $returning = count(array_filter($keys, fn ($k) => isset($set[$k])));
        return [$returning, $buyers];
    }

    // ── Detectores ──────────────────────────────────────────────────────────────

    private function card(array $c): array
    {
        return $c + ['confidence' => 'media', 'date' => null, 'next_step' => null, 'target_view' => null];
    }

    private function priceDecisions(int $cid, Carbon $start, Carbon $end, Carbon $prevStart, Carbon $prevEnd): array
    {
        $current = $this->itemPrices($cid, $start, $end);
        $previous = $this->itemPrices($cid, $prevStart, $prevEnd);
        $out = [];
        foreach ($current as $id => $now) {
            $old = $previous[$id] ?? null;
            if (! $old || $old['tickets'] < 3 || $now['tickets'] < 3 || $old['price'] <= 0) continue;
            $change = (($now['price'] - $old['price']) / $old['price']) * 100;
            $qtyChange = $this->growthPct($now['qty'], $old['qty']);
            $nombre = $this->corto($now['name']);
            if ($change >= 3 && $qtyChange >= -20) {
                $value = round(max(0, $now['qty']) * ($now['price'] - $old['price']), 2);
                if ($value < 15) continue;
                $out[] = $this->card([
                    'id' => 'price_up_' . substr(md5($now['name']), 0, 8), 'type' => 'precio', 'icon' => '↗️', 'date' => $now['first_date'],
                    'title' => "Subieron el precio de {$nombre} sin perder rotación",
                    'why' => "El precio promedio pasó de {$this->money($old['price'])} a {$this->money($now['price'])} ({$this->signedPct($change)}) y las unidades se movieron {$this->signedPct($qtyChange)}: el cliente aceptó el nuevo precio.",
                    'evidence' => [['label' => 'Precio anterior', 'value' => $this->money($old['price'])], ['label' => 'Precio del mes', 'value' => $this->money($now['price'])], ['label' => 'Unidades', 'value' => round($now['qty']) . ' (' . $this->signedPct($qtyChange) . ')']],
                    'impact' => ['label' => 'Facturación adicional', 'value' => $value],
                    'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => "Vendiendo las mismas " . round($now['qty']) . " unidades al precio anterior habrían facturado {$this->money($now['qty'] * $old['price'])} en vez de {$this->money($now['qty'] * $now['price'])}.", 'value' => $value],
                    'source' => 'precio unitario y unidades por producto', 'target_view' => 'pricing_lab', 'next_step' => 'Revisar en el Laboratorio de precios si otros productos de la misma categoría admiten un ajuste parecido.',
                ]);
            } elseif ($change <= -3 && $qtyChange >= 10) {
                $extraUnits = max(0, $now['qty'] - $old['qty']);
                $value = round($extraUnits * $now['price'], 2);
                if ($value < 15) continue;
                $out[] = $this->card([
                    'id' => 'price_down_' . substr(md5($now['name']), 0, 8), 'type' => 'precio', 'icon' => '↘️', 'date' => $now['first_date'],
                    'title' => "Bajaron el precio de {$nombre} y recuperaron rotación",
                    'why' => "Con el precio {$this->signedPct($change)} las unidades crecieron {$this->signedPct($qtyChange)}; la venta total del producto quedó en {$this->money($now['revenue'])} frente a {$this->money($old['revenue'])}.",
                    'evidence' => [['label' => 'Precio anterior', 'value' => $this->money($old['price'])], ['label' => 'Precio del mes', 'value' => $this->money($now['price'])], ['label' => 'Unidades', 'value' => round($now['qty']) . ' (' . $this->signedPct($qtyChange) . ')']],
                    'impact' => ['label' => 'Venta ganada por rotación', 'value' => $value],
                    'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => "Con la rotación del mes anterior (" . round($old['qty']) . " unidades) al precio viejo se habrían vendido " . round($extraUnits) . " unidades menos.", 'value' => $value],
                    'source' => 'precio unitario y unidades por producto', 'target_view' => 'pricing_lab', 'next_step' => 'Confirmar que el margen del producto sigue positivo con el precio nuevo.',
                ]);
            }
        }
        usort($out, fn ($a, $b) => ($b['impact']['value'] ?? 0) <=> ($a['impact']['value'] ?? 0));
        return array_slice($out, 0, 4);
    }

    private function itemPrices(int $cid, Carbon $start, Carbon $end): array
    {
        $rows = DB::select("SELECT COALESCE(si.product_id::text, 'name:' || lower(si.product_name)) AS product_key, MAX(si.product_name) AS name, COALESCE(SUM(si.qty),0) AS qty, COUNT(DISTINCT si.sale_id) AS tickets, COALESCE(SUM(si.total),0) AS revenue, COALESCE(SUM(si.total) / NULLIF(SUM(si.qty),0),0) AS price, MIN(s.created_at)::date AS first_date FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.company_id = ? AND {$this->notVoid('s')} AND s.created_at >= ? AND s.created_at < ? AND COALESCE(si.discount_amount,0) = 0 GROUP BY 1", [$cid, $start, $end]);
        $out = [];
        foreach ($rows as $r) $out[(string) $r->product_key] = ['name' => (string) $r->name, 'qty' => (float) $r->qty, 'tickets' => (int) $r->tickets, 'price' => (float) $r->price, 'revenue' => (float) $r->revenue, 'first_date' => (string) $r->first_date];
        return $out;
    }

    private function discountDecision(int $cid, array $current, array $previous, Carbon $start, Carbon $end): ?array
    {
        if (($current['discounted_tickets'] ?? 0) < 3 || ($current['discount_total'] ?? 0) <= ($previous['discount_total'] ?? 0) + 1) return null;
        $growth = $this->growthPct($current['tickets'], $previous['tickets']);
        if ($growth <= 0 && $current['returning_rate'] <= $previous['returning_rate']) return null;
        $promos = 0; $promoCodes = [];
        if (Schema::hasTable('sale_promotion_applications')) {
            $rows = DB::table('sale_promotion_applications as a')->join('sales as s', 's.id', '=', 'a.sale_id')->where('s.company_id', $cid)->whereBetween('s.created_at', [$start, $end])->selectRaw('COUNT(*) AS n, string_agg(DISTINCT a.promotion_code, \', \') AS codes')->first();
            $promos = (int) ($rows->n ?? 0); $promoCodes = array_filter(explode(', ', (string) ($rows->codes ?? '')));
        }
        $kept = max(1, (int) round($current['discounted_tickets'] * max(0.12, min(0.35, max(0, $growth) / 100 + 0.12))));
        $value = round($kept * max(0, $current['average_ticket']), 2);
        return $this->card([
            'id' => 'discounts', 'type' => 'promocion', 'icon' => '🎁', 'date' => $start->toDateString(),
            'title' => $promos > 0 ? 'Usaron promociones y descuentos para sostener la visita' : 'Dieron descuentos que ayudaron a sostener la visita',
            'why' => "Entregaron {$this->money($current['discount_total'])} en descuentos en {$current['discounted_tickets']} tickets" . ($promos ? " ({$promos} con promoción" . ($promoCodes ? ': ' . implode(', ', array_slice($promoCodes, 0, 3)) : '') . ')' : '') . " y el mes cerró con {$this->signedPct($growth)} de tickets frente al anterior.",
            'evidence' => [['label' => 'Tickets con descuento', 'value' => (int) $current['discounted_tickets']], ['label' => 'Descuento entregado', 'value' => $this->money($current['discount_total'])], ['label' => 'Tickets del mes', 'value' => $this->signedPct($growth)]],
            'impact' => ['label' => 'Venta protegida', 'value' => $value],
            'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => "Con el comportamiento base, cerca de {$kept} de esos tickets no se habrían repetido: unos {$this->money($value)} menos, a cambio de los {$this->money($current['discount_total'])} cedidos.", 'value' => $value],
            'source' => 'descuentos por línea y promociones aplicadas', 'target_view' => 'pricing_lab', 'next_step' => 'Mantener los descuentos en productos con margen alto y medir su aceptación.',
        ]);
    }

    private function staffDecision(int $cid, array $current, array $previous, Carbon $start, Carbon $end, Carbon $prevStart, Carbon $prevEnd): ?array
    {
        if (! Schema::hasTable('workers')) return null;
        $field = Schema::hasColumn('workers', 'fecha_ingreso') ? 'fecha_ingreso' : 'created_at';
        $nuevos = DB::table('workers')->where('company_id', $cid)->where($field, '>=', $start->toDateString())->where($field, '<', $end->toDateString())->orderBy($field)->get();
        $n = $nuevos->count();
        if ($n === 0 || $current['tickets'] === 0) return null;
        $days = max(1, (int) $start->diffInDays($end, true));
        $baseline = round(($previous['tickets'] / max(1, (int) $prevStart->diffInDays($prevEnd, true))) * $days);
        $extra = max(0, $current['tickets'] - $baseline);
        if ($extra < 3) return null;
        $value = round($extra * $current['average_ticket'], 2);
        $primero = $nuevos->first();
        $cargo = '';
        if (Schema::hasTable('worker_cargos') && ! empty($primero->cargo_id)) {
            $colCargo = Schema::hasColumn('worker_cargos', 'name') ? 'name' : (Schema::hasColumn('worker_cargos', 'nombre') ? 'nombre' : null);
            if ($colCargo) $cargo = (string) (DB::table('worker_cargos')->where('id', $primero->cargo_id)->value($colCargo) ?? '');
        }
        return $this->card([
            'id' => 'staff', 'type' => 'equipo', 'icon' => '🧑‍💼', 'date' => Carbon::parse($primero->{$field})->toDateString(), 'confidence' => 'exploratoria',
            'title' => $n === 1 ? 'Contrataron a una persona' . ($cargo ? " ({$cargo})" : '') . ' y el mostrador ganó capacidad' : "Sumaron {$n} personas al equipo y el mostrador ganó capacidad",
            'why' => "Desde el " . Carbon::parse($primero->{$field})->format('d/m') . " el ritmo de tickets subió: el mes cerró con {$extra} tickets por encima del ritmo diario del mes anterior ({$baseline} esperados, {$current['tickets']} reales).",
            'evidence' => [['label' => 'Incorporaciones', 'value' => $n], ['label' => 'Tickets esperados', 'value' => $baseline], ['label' => 'Tickets reales', 'value' => $current['tickets']]],
            'impact' => ['label' => 'Venta adicional', 'value' => $value],
            'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => "Manteniendo el ritmo anterior el mes habría cerrado cerca de {$baseline} tickets: {$this->money($value)} menos de venta.", 'value' => $value],
            'source' => 'fecha de ingreso del personal y ritmo diario de tickets', 'target_view' => 'personal', 'next_step' => 'Comparar la venta por hora con y sin la persona nueva para ubicar el turno que más aporta.',
        ]);
    }

    private function loyaltyDecision(int $cid, array $current, array $previous, Carbon $start, Carbon $end): ?array
    {
        $avisos = 0;
        if (Schema::hasTable('whatsapp_queue')) $avisos = (int) DB::table('whatsapp_queue')->where('company_id', $cid)->whereIn('estado', ['enviado', 'sent', 'entregado'])->whereBetween('created_at', [$start, $end])->count();
        $delta = $current['returning_rate'] - $previous['returning_rate'];
        if (! (($delta >= 8 && $current['returning_customers'] >= 3) || ($avisos >= 10 && $current['returning_customers'] > $previous['returning_customers']))) return null;
        $value = round(max(0, $current['returning_customers'] - $previous['returning_customers']) * $current['average_ticket'], 2);
        if ($value <= 0) return null;
        return $this->card([
            'id' => 'loyalty', 'type' => 'fidelizacion', 'icon' => '💚', 'date' => $start->toDateString(), 'confidence' => $avisos >= 10 ? 'media' : 'exploratoria',
            'title' => $avisos >= 10 ? 'Avisaron por WhatsApp y volvieron más compradores' : 'La fidelización hizo volver a más compradores',
            'why' => ($avisos ? "Se enviaron {$avisos} avisos por WhatsApp en el mes. " : '') . "La proporción de compradores que ya conocían la botica subió de {$this->pct($previous['returning_rate'])} a {$this->pct($current['returning_rate'])} ({$current['returning_customers']} recurrentes).",
            'evidence' => array_values(array_filter([$avisos ? ['label' => 'Avisos enviados', 'value' => $avisos] : null, ['label' => 'Recurrentes', 'value' => $current['returning_customers'] . ' (antes ' . $previous['returning_customers'] . ')'], ['label' => 'Tasa de recompra', 'value' => $this->pct($current['returning_rate'])]])),
            'impact' => ['label' => 'Venta recurrente ganada', 'value' => $value],
            'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => 'Sin una acción de fidelización la tasa se habría quedado cerca de la del mes anterior: ' . max(0, $current['returning_customers'] - $previous['returning_customers']) . ' compradores recurrentes menos.', 'value' => $value],
            'source' => 'recompras identificadas y cola de avisos', 'target_view' => 'customers_repurchase', 'next_step' => 'Revisar en Perfiles de compra quién está perdiendo fidelización este mes.',
        ]);
    }

    private function creditDecision(int $cid, array $current, Carbon $start, Carbon $end, Carbon $prevStart, Carbon $prevEnd): ?array
    {
        if (! Schema::hasTable('accounts_receivable')) return null;
        $r = DB::table('accounts_receivable')->where('company_id', $cid)->whereBetween('created_at', [$start, $end])->selectRaw('COUNT(*) AS n, COALESCE(SUM(amount),0) AS monto, COALESCE(SUM(paid_amount),0) AS pagado, COUNT(DISTINCT customer_id) AS clientes, MIN(created_at)::date AS primera')->first();
        $rp = DB::table('accounts_receivable')->where('company_id', $cid)->whereBetween('created_at', [$prevStart, $prevEnd])->selectRaw('COUNT(*) AS n, COALESCE(SUM(amount),0) AS monto')->first();
        if ((int) $r->n < 3 || (float) $r->monto < 50) return null;
        $recup = (float) $r->monto > 0 ? (float) $r->pagado / (float) $r->monto : 0;
        $value = round((float) $r->monto * 0.6, 2); // sin crédito, se asume que 6 de cada 10 soles fiados no se vendían
        return $this->card([
            'id' => 'credit', 'type' => 'fidelizacion', 'icon' => '💳', 'date' => (string) $r->primera, 'confidence' => 'exploratoria',
            'title' => "Fiaron a {$r->clientes} clientes y no dejaron ir esas ventas",
            'why' => "Abrieron {$r->n} créditos por {$this->money((float) $r->monto)} (mes anterior: {$rp->n} por {$this->money((float) $rp->monto)}); ya se cobró el " . round($recup * 100) . "%.",
            'evidence' => [['label' => 'Créditos abiertos', 'value' => (int) $r->n], ['label' => 'Monto fiado', 'value' => $this->money((float) $r->monto)], ['label' => 'Cobrado', 'value' => round($recup * 100) . '%']],
            'impact' => ['label' => 'Venta habilitada por el crédito', 'value' => $value],
            'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => "Sin fiar, se estima que 6 de cada 10 soles de esas compras se habrían perdido o ido a otra botica: {$this->money($value)}.", 'value' => $value],
            'source' => 'cuentas por cobrar abiertas en el mes', 'target_view' => 'creditos_hub', 'next_step' => 'Cuidar la cobranza: el crédito solo es buena decisión si se recupera.',
        ]);
    }

    private function collectionDecision(int $cid, Carbon $start, Carbon $end, Carbon $prevStart, Carbon $prevEnd): ?array
    {
        if (! Schema::hasTable('receivable_payments')) return null;
        $now = (float) DB::table('receivable_payments')->where('company_id', $cid)->whereBetween('created_at', [$start, $end])->sum('amount');
        $prev = (float) DB::table('receivable_payments')->where('company_id', $cid)->whereBetween('created_at', [$prevStart, $prevEnd])->sum('amount');
        if ($now < 100 || $now <= $prev * 1.15) return null;
        $value = round($now - $prev, 2);
        return $this->card([
            'id' => 'collection', 'type' => 'caja', 'icon' => '🧾', 'date' => $start->toDateString(),
            'title' => 'Salieron a cobrar y recuperaron más crédito que el mes anterior',
            'why' => "Cobraron {$this->money($now)} de cuentas por cobrar frente a {$this->money($prev)} el mes anterior ({$this->signedPct($this->growthPct($now, $prev))}).",
            'evidence' => [['label' => 'Cobrado', 'value' => $this->money($now)], ['label' => 'Mes anterior', 'value' => $this->money($prev)]],
            'impact' => ['label' => 'Efectivo adicional en caja', 'value' => $value],
            'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => "Con el ritmo de cobranza anterior, {$this->money($value)} seguirían en la calle.", 'value' => $value],
            'source' => 'pagos registrados de cuentas por cobrar', 'target_view' => 'creditos_hub', 'next_step' => 'Repetir la ronda de cobranza con los créditos vencidos que quedan.',
        ]);
    }

    private function restockDecision(int $cid, Carbon $start, Carbon $end): ?array
    {
        if (! Schema::hasTable('purchase_receipts') || ! Schema::hasTable('purchase_order_items')) return null;
        $recepciones = DB::table('purchase_receipts as r')->join('purchase_orders as o', 'o.id', '=', 'r.purchase_order_id')->where('o.company_id', $cid)->whereBetween('r.received_at', [$start, $end])->select('r.purchase_order_id', 'r.received_at')->get();
        if ($recepciones->isEmpty()) return null;
        $items = DB::table('purchase_order_items')->whereIn('purchase_order_id', $recepciones->pluck('purchase_order_id')->all())->whereNotNull('product_id')->select('purchase_order_id', 'product_id', DB::raw('SUM(qty) AS qty'))->groupBy('purchase_order_id', 'product_id')->get();
        if ($items->isEmpty()) return null;
        $porProducto = []; // product_id => [fecha_recepcion, qty]
        foreach ($items as $it) { $rec = $recepciones->firstWhere('purchase_order_id', $it->purchase_order_id); if (! $rec) continue; $f = Carbon::parse($rec->received_at); if (! isset($porProducto[$it->product_id]) || $f->lt($porProducto[$it->product_id][0])) $porProducto[$it->product_id] = [$f, (float) $it->qty]; else $porProducto[$it->product_id][1] += (float) $it->qty; }
        $valor = 0.0; $unidades = 0.0; $productos = 0;
        foreach (array_chunk(array_keys($porProducto), 500) as $chunk) {
            $ventas = DB::table('sale_items as si')->join('sales as s', 's.id', '=', 'si.sale_id')->where('s.company_id', $cid)->whereRaw($this->notVoid('s'))->whereIn('si.product_id', $chunk)->whereBetween('s.created_at', [$start, $end])->select('si.product_id', 's.created_at', 'si.qty', 'si.total')->get();
            $acum = [];
            foreach ($ventas as $v) { [$f, $q] = $porProducto[$v->product_id]; if (Carbon::parse($v->created_at)->lt($f)) continue; $acum[$v->product_id] = $acum[$v->product_id] ?? ['qty' => 0, 'total' => 0]; $acum[$v->product_id]['qty'] += (float) $v->qty; $acum[$v->product_id]['total'] += (float) $v->total; }
            foreach ($acum as $pid => $a) { $q = min($a['qty'], $porProducto[$pid][1]); if ($q <= 0) continue; $valor += $a['total'] * ($q / max($a['qty'], 1e-6)); $unidades += $q; $productos++; }
        }
        if ($valor < 100 || $productos < 3) return null;
        $value = round($valor, 2);
        return $this->card([
            'id' => 'restock', 'type' => 'inventario', 'icon' => '📦', 'date' => $recepciones->min('received_at') ? Carbon::parse($recepciones->min('received_at'))->toDateString() : $start->toDateString(), 'confidence' => 'exploratoria',
            'title' => "Repusieron {$productos} productos a tiempo y esa mercadería ya se vendió",
            'why' => "Recibieron {$recepciones->count()} compras en el mes; de lo recibido, " . round($unidades) . " unidades ya salieron por caja por {$this->money($value)}.",
            'evidence' => [['label' => 'Compras recibidas', 'value' => $recepciones->count()], ['label' => 'Productos repuestos', 'value' => $productos], ['label' => 'Unidades ya vendidas', 'value' => round($unidades)]],
            'impact' => ['label' => 'Venta sostenida por la reposición', 'value' => $value],
            'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => "Sin esas compras, {$this->money($value)} de venta habrían encontrado el estante vacío.", 'value' => $value],
            'source' => 'recepciones de compra y ventas posteriores de esos productos', 'target_view' => 'purchases', 'next_step' => 'Revisar el Guardián de inventario para adelantar la próxima reposición.',
        ]);
    }

    private function hoursDecision(int $cid, array $current, Carbon $start, Carbon $end, Carbon $prevStart, Carbon $prevEnd): ?array
    {
        $prev = $this->salesMetrics($cid, $prevStart, $prevEnd);
        $dom = $current['venta_domingos'] - $prev['venta_domingos']; $noc = $current['venta_noche'] - $prev['venta_noche'];
        $mejor = null;
        if ($current['domingos'] >= 10 && $current['domingos'] >= $prev['domingos'] * 1.2 && $dom > 50) $mejor = ['k' => 'domingos', 'label' => 'los domingos', 'n' => $current['domingos'], 'prev' => $prev['domingos'], 'v' => $current['venta_domingos'], 'pv' => $prev['venta_domingos'], 'delta' => $dom];
        if ($current['noche'] >= 10 && $current['noche'] >= $prev['noche'] * 1.2 && $noc > 50 && ($mejor === null || $noc > $dom)) $mejor = ['k' => 'noche', 'label' => 'después de las 8 pm', 'n' => $current['noche'], 'prev' => $prev['noche'], 'v' => $current['venta_noche'], 'pv' => $prev['venta_noche'], 'delta' => $noc];
        if (! $mejor) return null;
        $value = round($mejor['delta'], 2);
        return $this->card([
            'id' => 'hours_' . $mejor['k'], 'type' => 'horario', 'icon' => '🕗', 'date' => $start->toDateString(),
            'title' => "Atendieron más {$mejor['label']} y esas horas dejaron venta nueva",
            'why' => "Hubo {$mejor['n']} tickets {$mejor['label']} (antes {$mejor['prev']}), por {$this->money($mejor['v'])} frente a {$this->money($mejor['pv'])} el mes anterior.",
            'evidence' => [['label' => 'Tickets', 'value' => $mejor['n'] . ' (antes ' . $mejor['prev'] . ')'], ['label' => 'Venta', 'value' => $this->money($mejor['v'])], ['label' => 'Mes anterior', 'value' => $this->money($mejor['pv'])]],
            'impact' => ['label' => 'Venta adicional en ese horario', 'value' => $value],
            'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => "Con la cobertura del mes anterior, {$this->money($value)} de esa venta no habría entrado.", 'value' => $value],
            'source' => 'hora y día de cada venta', 'target_view' => 'sales', 'next_step' => 'Ver en el reporte de ventas qué productos se llevan en ese horario para tenerlos a mano.',
        ]);
    }

    private function crossSellDecision(array $current, array $previous): ?array
    {
        if ($current['tickets'] < 100 || $previous['items_per_ticket'] <= 0) return null;
        $delta = ($current['items_per_ticket'] - $previous['items_per_ticket']) / $previous['items_per_ticket'] * 100;
        if ($delta < 5) return null;
        $value = round(($current['items_per_ticket'] - $previous['items_per_ticket']) * $current['tickets'] * $current['avg_line'], 2);
        if ($value < 50) return null;
        return $this->card([
            'id' => 'cross_sell', 'type' => 'caja', 'icon' => '🛒', 'date' => null,
            'title' => 'En caja sugirieron más y cada ticket salió con más productos',
            'why' => 'Los productos por ticket pasaron de ' . number_format($previous['items_per_ticket'], 2) . ' a ' . number_format($current['items_per_ticket'], 2) . " ({$this->signedPct($delta)}) con un ticket promedio de {$this->money($current['average_ticket'])}.",
            'evidence' => [['label' => 'Productos por ticket', 'value' => number_format($current['items_per_ticket'], 2)], ['label' => 'Mes anterior', 'value' => number_format($previous['items_per_ticket'], 2)], ['label' => 'Tickets', 'value' => $current['tickets']]],
            'impact' => ['label' => 'Venta por sugerencia en caja', 'value' => $value],
            'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => "Con la canasta del mes anterior, los mismos tickets habrían dejado {$this->money($value)} menos.", 'value' => $value],
            'source' => 'líneas por ticket', 'target_view' => 'cross_sell', 'next_step' => 'Reforzar las sugerencias de Venta cruzada en los productos ancla.',
        ]);
    }

    private function clinicDecision(int $cid, Carbon $start, Carbon $end, Carbon $prevStart, Carbon $prevEnd): ?array
    {
        if (! Schema::hasTable('hc_consultas') || ! Schema::hasColumn('sales', 'hc_receta_id')) return null;
        $consultas = (int) DB::table('hc_consultas')->where('company_id', $cid)->whereBetween('created_at', [$start, $end])->count();
        if ($consultas < 3) return null;
        $venta = (float) DB::table('sales')->where('company_id', $cid)->whereRaw($this->notVoid())->whereNotNull('hc_receta_id')->whereBetween('created_at', [$start, $end])->sum('total');
        $prevVenta = (float) DB::table('sales')->where('company_id', $cid)->whereRaw($this->notVoid())->whereNotNull('hc_receta_id')->whereBetween('created_at', [$prevStart, $prevEnd])->sum('total');
        if ($venta < 50) return null;
        $value = round($venta * 0.7, 2);
        return $this->card([
            'id' => 'clinic', 'type' => 'servicios', 'icon' => '🩺', 'date' => $start->toDateString(),
            'title' => 'El consultorio atendió y sus recetas se despacharon en la botica',
            'why' => "Hubo {$consultas} consultas y las recetas emitidas generaron {$this->money($venta)} en ventas (mes anterior: {$this->money($prevVenta)}).",
            'evidence' => [['label' => 'Consultas', 'value' => $consultas], ['label' => 'Venta por recetas', 'value' => $this->money($venta)], ['label' => 'Mes anterior', 'value' => $this->money($prevVenta)]],
            'impact' => ['label' => 'Venta traída por el consultorio', 'value' => $value],
            'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => "Sin consultorio, se estima que 7 de cada 10 soles de esas recetas se habrían comprado en otro lugar: {$this->money($value)}.", 'value' => $value],
            'source' => 'consultas registradas y ventas ligadas a receta', 'target_view' => 'hc_reporte', 'next_step' => 'Programar los controles de los pacientes atendidos para sostener la recompra.',
        ]);
    }

    private function deliveryDecision(int $cid, Carbon $start, Carbon $end, Carbon $prevStart, Carbon $prevEnd): ?array
    {
        if (! Schema::hasColumn('sales', 'dispatch_status')) return null;
        $q = fn ($a, $b) => DB::table('sales')->where('company_id', $cid)->whereRaw($this->notVoid())->whereBetween('created_at', [$a, $b])->whereNotNull('dispatch_status')->where('dispatch_status', '<>', 'entregado_mostrador')->where('dispatch_status', '<>', '')->selectRaw('COUNT(*) AS n, COALESCE(SUM(total),0) AS v')->first();
        $now = $q($start, $end); $prev = $q($prevStart, $prevEnd);
        if ((int) $now->n < 5 || (float) $now->v <= (float) $prev->v * 1.15) return null;
        $value = round((float) $now->v - (float) $prev->v, 2);
        return $this->card([
            'id' => 'delivery', 'type' => 'servicios', 'icon' => '🛵', 'date' => $start->toDateString(), 'confidence' => 'exploratoria',
            'title' => 'Llevaron pedidos a domicilio y sumaron venta que no pasaba por el mostrador',
            'why' => "{$now->n} pedidos con entrega por {$this->money((float) $now->v)} (mes anterior: {$prev->n} por {$this->money((float) $prev->v)}).",
            'evidence' => [['label' => 'Pedidos entregados', 'value' => (int) $now->n], ['label' => 'Venta con entrega', 'value' => $this->money((float) $now->v)], ['label' => 'Mes anterior', 'value' => $this->money((float) $prev->v)]],
            'impact' => ['label' => 'Venta adicional por delivery', 'value' => $value],
            'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => "Con el volumen de entregas del mes anterior, {$this->money($value)} no habrían llegado.", 'value' => $value],
            'source' => 'estado de despacho de las ventas', 'target_view' => 'delivery', 'next_step' => 'Avisar el servicio de entrega a los perfiles que compran productos pesados o recurrentes.',
        ]);
    }

    private function expensesDecision(int $cid, array $current, array $previous, Carbon $start, Carbon $end, Carbon $prevStart, Carbon $prevEnd): ?array
    {
        if (! Schema::hasTable('expenses')) return null;
        $col = Schema::hasColumn('expenses', 'amount') ? 'amount' : (Schema::hasColumn('expenses', 'monto') ? 'monto' : (Schema::hasColumn('expenses', 'total') ? 'total' : null));
        $fecha = Schema::hasColumn('expenses', 'date') ? 'date' : (Schema::hasColumn('expenses', 'fecha') ? 'fecha' : 'created_at');
        if (! $col) return null;
        $q = fn ($a, $b) => (float) DB::table('expenses')->when(Schema::hasColumn('expenses', 'company_id'), fn ($w) => $w->where('company_id', $cid))->where($fecha, '>=', $a)->where($fecha, '<', $b)->sum($col);
        $now = $q($start, $end); $prev = $q($prevStart, $prevEnd);
        if ($prev < 200 || $now > $prev * 0.9 || $current['sales'] < $previous['sales'] * 0.95) return null;
        $value = round($prev - $now, 2);
        return $this->card([
            'id' => 'expenses', 'type' => 'gastos', 'icon' => '✂️', 'date' => $start->toDateString(),
            'title' => 'Contuvieron gastos sin que la venta cayera',
            'why' => "Los gastos bajaron de {$this->money($prev)} a {$this->money($now)} ({$this->signedPct($this->growthPct($now, $prev))}) mientras la venta se mantuvo ({$this->signedPct($this->growthPct($current['sales'], $previous['sales']))}).",
            'evidence' => [['label' => 'Gastos del mes', 'value' => $this->money($now)], ['label' => 'Mes anterior', 'value' => $this->money($prev)], ['label' => 'Venta', 'value' => $this->signedPct($this->growthPct($current['sales'], $previous['sales']))]],
            'impact' => ['label' => 'Ahorro', 'value' => $value],
            'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => "Con el nivel de gasto anterior, la utilidad del mes habría sido {$this->money($value)} menor.", 'value' => $value],
            'source' => 'gastos registrados', 'target_view' => 'expenses', 'next_step' => 'Revisar en el Estado de resultados qué partida bajó y si es sostenible.',
        ]);
    }

    private function recoveredDecision(int $cid, array $current, Carbon $start, Carbon $end): ?array
    {
        $key = $this->claveCliente();
        if (! $key) return null;
        $rows = DB::select("SELECT k, SUM(total) AS v FROM (SELECT {$key} AS k, total FROM sales WHERE company_id = ? AND {$this->notVoid()} AND created_at >= ? AND created_at < ?) x WHERE k IS NOT NULL GROUP BY k", [$cid, $start, $end]);
        if (count($rows) < 3) return null;
        $keys = array_map(fn ($r) => (string) $r->k, $rows);
        $ultimas = DB::select("SELECT k, MAX(created_at) AS ult FROM (SELECT {$key} AS k, created_at FROM sales WHERE company_id = ? AND {$this->notVoid()} AND created_at < ?) x WHERE k IS NOT NULL GROUP BY k", [$cid, $start]);
        $map = []; foreach ($ultimas as $u) $map[(string) $u->k] = Carbon::parse($u->ult);
        $recuperados = 0; $venta = 0.0;
        foreach ($rows as $r) { $k = (string) $r->k; if (isset($map[$k]) && (int) $map[$k]->diffInDays($start, true) >= 60) { $recuperados++; $venta += (float) $r->v; } }
        if ($recuperados < 3 || $venta < 50) return null;
        $value = round($venta, 2);
        return $this->card([
            'id' => 'recovered', 'type' => 'fidelizacion', 'icon' => '🔁', 'date' => $start->toDateString(), 'confidence' => 'exploratoria',
            'title' => "Recuperaron a {$recuperados} clientes que llevaban más de dos meses sin venir",
            'why' => "Volvieron a comprar {$recuperados} clientes con más de 60 días de silencio y dejaron {$this->money($venta)}.",
            'evidence' => [['label' => 'Clientes recuperados', 'value' => $recuperados], ['label' => 'Venta que trajeron', 'value' => $this->money($venta)]],
            'impact' => ['label' => 'Venta recuperada', 'value' => $value],
            'counterfactual' => ['title' => 'Si no lo hacían', 'detail' => "Eran clientes en camino a perderse; sin recuperarlos, {$this->money($value)} no habrían entrado.", 'value' => $value],
            'source' => 'clientes identificados en boletas y su última compra previa', 'target_view' => 'customers_repurchase', 'next_step' => 'Registrar el celular de esos clientes para avisarles antes de que vuelvan a alejarse.',
        ]);
    }

    // ── Lo vendido frente al pronóstico (Forecasting) ───────────────────────────

    /**
     * Reconstruye el pronóstico que Forecasting habría dado el día anterior al
     * inicio del mes (30 días de historia previos) para los días ya observados,
     * y lo compara con lo vendido. El diferencial se reparte entre las
     * decisiones reconocidas (su impacto estimado) y "otros factores".
     */
    private function vsPronostico(int $cid, Carbon $start, Carbon $end, float $real, float $impacto, array $timeline, ?string $ref = null, int $fdias = 30): ?array
    {
        // Ancla = día en que se hizo el pronóstico (su historia termina ahí). Por
        // defecto el día anterior al mes; si el usuario lo vio otro día, ese.
        $ancla = $ref ? Carbon::parse($ref)->startOfDay() : $start->copy()->subDay();
        if ($ancla->gte($end)) $ancla = $end->copy()->subDay();
        if ($ancla->lt($start->copy()->subDay())) $ancla = $start->copy()->subDay();
        $desdeCmp = $ancla->copy()->addDay()->startOfDay(); // los días comparables empiezan al día siguiente
        $horizonte = max(1, min(90, (int) $desdeCmp->diffInDays($end, true)));
        $fc = app(ReportController::class)->forecastData($cid, $fdias, $horizonte, false, $ancla);
        if (! empty($fc['insuficiente'])) return null;
        $porFecha = []; foreach ($fc['forecast'] as $d) $porFecha[$d['fecha']] = $d;
        $esperado = 0.0; $low = 0.0; $high = 0.0; $serie = []; $realCmp = 0.0;
        foreach ($timeline as $t) {
            $d = $porFecha[$t['fecha']] ?? null;
            if (! $d) continue;
            $esperado += $d['total']; $low += $d['low']; $high += $d['high']; $realCmp += $t['venta'];
            $serie[] = ['fecha' => $t['fecha'], 'esperado' => $d['total'], 'real' => $t['venta']];
        }
        if ($esperado <= 0) return null;
        $real = $realCmp; // solo los días que el pronóstico cubre
        $dif = $real - $esperado;
        $explicado = $dif > 0 ? min($impacto, $dif) : 0.0;
        $meta = null;
        if (Schema::hasTable('sales_strategy_plans')) {
            $row = DB::table('sales_strategy_plans')->where('company_id', $cid)->where('horizonte', 30)->first();
            $plan = $row ? json_decode($row->plan_json, true) : null;
            if (is_array($plan) && ! empty($plan['meta_total'])) $meta = (float) $plan['meta_total'];
        }
        return [
            'esperado' => round($esperado, 2), 'rango' => [round($low, 2), round($high, 2)], 'real' => round($real, 2),
            'diferencial' => round($dif, 2), 'diferencial_pct' => round($dif / $esperado * 100, 1),
            'supero' => $dif > 0, 'fuera_de_banda' => $real > $high || $real < $low,
            'explicado_por_decisiones' => round($explicado, 2), 'otros_factores' => round(max(0, $dif - $explicado), 2),
            'pct_explicado' => $dif > 0 ? (int) round($explicado / $dif * 100) : null,
            'meta' => $meta, 'cumplimiento_meta_pct' => $meta ? round($real / $meta * 100, 1) : null,
            'dias_observados' => count($serie), 'serie' => $serie, 'ref' => $ancla->toDateString(), 'dias_historia' => $fdias, 'desde' => $desdeCmp->toDateString(),
            'nota' => "Pronóstico reconstruido tal como Forecasting lo habría mostrado el " . $ancla->format('d/m/Y') . " con {$fdias} días de historia (tendencia amortiguada y patrón semanal, banda del 80%), comparado con lo vendido desde el " . $desdeCmp->format('d/m') . ". El diferencial se reparte entre las decisiones reconocidas y otros factores no atribuidos.",
        ];
    }

    // ── Línea de tiempo del mes ─────────────────────────────────────────────────

    private function timeline(int $cid, Carbon $start, Carbon $end, Carbon $prevStart, Carbon $prevEnd, array $decisions): array
    {
        $serie = fn ($a, $b) => DB::table('sales')->where('company_id', $cid)->whereRaw($this->notVoid())->whereBetween('created_at', [$a, $b])->selectRaw('created_at::date AS d, COALESCE(SUM(total),0) AS v, COUNT(*) AS n')->groupBy('d')->orderBy('d')->get()->keyBy('d');
        $now = $serie($start, $end); $prev = $serie($prevStart, $prevEnd);
        $out = []; $c = $start->copy(); $p = $prevStart->copy(); $i = 1;
        while ($c->lt($end)) {
            $d = $c->toDateString(); $pd = $p->toDateString();
            $marcas = array_values(array_map(fn ($x) => ['id' => $x['id'], 'icon' => $x['icon'], 'title' => $x['title']], array_filter($decisions, fn ($x) => ($x['date'] ?? null) === $d)));
            $out[] = ['dia' => $i, 'fecha' => $d, 'venta' => round((float) ($now[$d]->v ?? 0), 2), 'tickets' => (int) ($now[$d]->n ?? 0), 'venta_anterior' => round((float) ($prev[$pd]->v ?? 0), 2), 'marcas' => $marcas];
            $c->addDay(); $p->addDay(); $i++;
        }
        return $out;
    }

    // ── Historia del mes (IA opcional) ──────────────────────────────────────────

    private function story(int $cid, string $month, array $r): array
    {
        $k = $r['kpis']; $n = count($r['decisions']);
        if ($n === 0) {
            $pr = $r['pronostico'] ?? null;
            $base = $pr ? sprintf('Forecasting esperaba %s para lo observado de %s y vendieron %s (%s%s%%). ', $this->money($pr['esperado']), $r['period']['label'], $this->money($pr['real']), $pr['diferencial'] > 0 ? '+' : '', $pr['diferencial_pct']) : '';
            return ['texto' => $base . 'Todavía no hay una decisión con señal positiva clara que explique el mes. Cuando haya cambios comparables en precios, promociones, personal, crédito, horarios o reposición, la historia aparecerá aquí.', 'ia' => false];
        }
        $key = 'decision_memory:' . self::VERSION . ":story:{$cid}:{$month}:" . substr(md5(json_encode(array_column($r['decisions'], 'id')) . $k['estimated_impact']), 0, 8);
        $txt = Cache::get($key);
        if (is_string($txt) && $txt !== '') return ['texto' => $txt, 'ia' => true];
        $pr = $r['pronostico'] ?? null;
        $agg = ['mes' => $r['period']['label'], 'venta' => $k['sales'], 'venta_mes_anterior' => $k['previous_sales'], 'variacion_pct' => $k['growth_pct'], 'impacto_estimado' => $k['estimated_impact'], 'venta_sin_esas_decisiones' => $k['counterfactual_sales'],
            'pronostico' => $pr ? ['esperado_por_forecasting' => $pr['esperado'], 'real' => $pr['real'], 'diferencial' => $pr['diferencial'], 'diferencial_pct' => $pr['diferencial_pct'], 'explicado_por_decisiones' => $pr['explicado_por_decisiones'], 'otros_factores' => $pr['otros_factores'], 'meta' => $pr['meta'], 'cumplimiento_meta_pct' => $pr['cumplimiento_meta_pct']] : null,
            'decisiones' => array_map(fn ($d) => ['titulo' => $d['title'], 'por_que' => $d['why'], 'impacto' => $d['impact']['value'], 'si_no_lo_hacian' => $d['counterfactual']['detail'], 'confianza' => $d['confidence']], array_slice($r['decisions'], 0, 8))];
        $txt = $this->narrate('gerente comercial que felicita y orienta al equipo de una botica peruana', $agg,
            'cuenta en 5 o 6 frases, en segunda persona del plural (ustedes) y en tono cálido pero concreto, qué decisiones tomaron este mes para reconducir el negocio, por qué fueron buenas, qué habría pasado si no las tomaban (usa las cifras del JSON) y con qué conviene seguir. Si hay pronostico, empieza por ahí: cuánto esperaba Forecasting, cuánto vendieron y cuál fue el diferencial; si superaron el pronóstico, di qué parte del diferencial se atribuye a las decisiones y qué parte a otros factores; si quedaron por debajo, di que las decisiones amortiguaron la caída (sin ellas el mes habría cerrado más abajo) y no atribuyas la brecha a factores externos ni califiques las decisiones de acierto absoluto. Nada de superlativos: tono sobrio, cifras y estimaciones.', 460);
        if (! $txt) {
            $top = $r['decisions'][0];
            $txt = "En {$r['period']['label']} vendieron {$this->money($k['sales'])}" . ($k['previous_sales'] > 0 ? " ({$this->signedPct($k['growth_pct'])} frente al mes anterior)" : '') . ". Reconocimos {$n} " . ($n === 1 ? 'decisión' : 'decisiones') . " que sumaron cerca de {$this->money($k['estimated_impact'])}: la más importante, {$top['title']}. Si no las tomaban, el mes habría cerrado alrededor de {$this->money($k['counterfactual_sales'])}. Son estimaciones sobre el ritmo anterior, no utilidad neta.";
            return ['texto' => $txt, 'ia' => false];
        }
        Cache::put($key, $txt, 86400);
        return ['texto' => $txt, 'ia' => true];
    }

    // ── Utilidades ──────────────────────────────────────────────────────────────

    private function corto(string $n): string
    {
        $n = preg_replace('/\s*\((receta|pharma)\)\s*/i', ' ', $n);
        $n = preg_replace('/\s*-\s*\([^)]*\)\s*$/', '', $n);
        $n = trim(preg_replace('/\s+/', ' ', $n));
        return mb_strlen($n) > 40 ? mb_substr($n, 0, 38) . '…' : $n;
    }

    private function monthKey(?string $value): string
    {
        return is_string($value) && preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $value) ? $value : now()->format('Y-m');
    }

    private function monthLabel(Carbon $date): string
    {
        $months = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];
        return $months[$date->month - 1] . ' ' . $date->year;
    }

    private function growthPct(float $now, float $old): float { return $old > 0 ? round((($now - $old) / $old) * 100, 1) : ($now > 0 ? 100 : 0); }
    private function pct(float $v): string { return number_format($v, 1, ',', '.') . '%'; }
    private function signedPct(float $v): string { return ($v > 0 ? '+' : '') . $this->pct($v); }
    private function money(float $v): string { return 'S/ ' . number_format($v, 2, ',', '.'); }
}
