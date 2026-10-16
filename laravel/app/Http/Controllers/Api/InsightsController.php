<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * InsightsController — la inteligencia del Inicio del plan MICRO.
 *
 * UN solo endpoint (`GET /insights/home`) que resuelve de una sentada los 8
 * avisos accionables del diseño + las funciones 129 (utilidad por hora) y 131
 * (hora valle). Es la pantalla de aterrizaje: ocho consultas sueltas la harían
 * tardar segundos, así que van juntas, con caché corta por empresa y sin una
 * sola consulta por fila.
 *
 * ── Reglas duras (del diseño aprobado, no negociables) ──────────────────────
 *
 * 1. TODA utilidad sale del COSTO DEL LOTE: sale_items.product_lot_id →
 *    product_lots.cost. NUNCA products.cost, que a veces está por caja y
 *    desvía el margen hasta 34×. Las ventas con alguna línea sin lote (o con
 *    lote sin costo) se EXCLUYEN del cálculo de utilidad y se declara cuántas
 *    fueron en `cost_coverage`.
 *
 * 2. Cada aviso declara qué necesita para encenderse (`gate`) y no se enciende
 *    hasta tenerlo. Nada de ceros decorativos ni de promedios calculados sobre
 *    tres días de venta: una botica nueva ve QUÉ LE FALTA, no un gráfico vacío
 *    con números inventados.
 *
 * 3. El aviso 7 («clientes que preguntaron por lo que no hay») NO ES
 *    CALCULABLE hoy: cuando un cliente pide algo que no hay, la venta no
 *    ocurre y no deja rastro en ninguna tabla. Va siempre apagado con
 *    `requires_capture: true`. Buscar en el POS tampoco sirve de prueba: el
 *    cajero busca por muchas razones. Hace falta un botón «me lo pidieron y no
 *    había» en el buscador del POS (propuesta, no implementado aquí).
 *
 * 4. El aviso 6 es sobre una PERSONA REAL. Exige mínimo 2 cajeros y 30
 *    anulaciones en el equipo antes de encenderse: comparar a alguien con
 *    menos que eso es injusto. El texto lo redacta el frontend como dato, no
 *    como veredicto.
 *
 * El endpoint devuelve HECHOS (números y listas). Las frases las compone
 * `frontend/src/core/insights.js`, que es puro y está testeado.
 *
 * Patrón PosMicroController: tenant resuelto o respuesta vacía (jamás datos de
 * otra empresa), guards Schema::hasTable/hasColumn, error → bloque apagado.
 */
class InsightsController extends Controller
{
    /** Estados de venta anulada (mismo criterio que el resto del sistema). */
    private const VOID_STATUSES = ['cancelado', 'cancelada', 'anulado', 'anulada', 'void', 'cancelled'];

    /** Estados de orden de compra anulada. */
    private const PO_VOID_STATUSES = ['cancelado', 'cancelada', 'anulado', 'anulada', 'cancelled'];

    /** Ventana de análisis: 4 semanas exactas (el diseño habla de «las últimas 4 semanas»). */
    private const WINDOW_DAYS = 28;

    /** Caché por empresa. El Inicio se abre muchas veces al día; esto no cambia por minuto. */
    private const CACHE_TTL = 900; // 15 min

    // ── Umbrales de encendido (los del artboard «Cuándo se enciende cada aviso») ──
    private const MIN_DAYS_STOCKOUT   = 14;  // por agotarse · hora valle
    private const MIN_DAYS_HOURLY     = 30;  // utilidad por hora · punto de equilibrio · no compres X
    private const MIN_SALES_HOURLY    = 60;  // suelo de muestra: 7 franjas necesitan algo que promediar
    private const MIN_DAYS_DEAD_STOCK = 90;  // «sin venderse hace 90 días» exige 90 días de historia
    private const MIN_CASHIERS        = 2;   // aviso 6: comparar a 1 persona no compara nada
    private const MIN_CANCELS         = 30;  // aviso 6: con menos, la diferencia es ruido

    // Umbrales de negocio.
    private const STOCKOUT_DAYS   = 7;   // «se te acaba esta semana»
    private const OVERBUY_DAYS    = 35;  // «tienes para más de un mes»: no lo vuelvas a comprar
    private const LAST_ORDER_DAYS = 60;  // ventana para «tu último pedido»
    private const TOP_N           = 6;   // filas de detalle por aviso (nunca listas infinitas)
    private const MIN_SAVING      = 20.0; // S/ al mes: por debajo, el aviso no vale la atención

    // ── Endpoint ────────────────────────────────────────────────────────────────

    /** GET /insights/home[?refresh=1] */
    public function home(Request $request)
    {
        $cid = $this->tenantId();
        if ($cid === null) {
            return response()->json($this->emptyPayload('sin empresa resuelta'));
        }

        $key = 'insights_home:' . $cid;
        if ($request->boolean('refresh')) {
            Cache::forget($key);
        }

        $t0 = microtime(true);
        $cached = Cache::has($key);

        try {
            $payload = Cache::remember($key, self::CACHE_TTL, function () use ($cid) {
                return $this->build((int) $cid);
            });
        } catch (\Throwable $e) {
            Log::warning('insights.home failed', ['company_id' => $cid, 'error' => $e->getMessage()]);
            return response()->json($this->emptyPayload('no se pudo calcular'));
        }

        $payload['cached'] = $cached;
        $payload['elapsed_ms'] = (int) round((microtime(true) - $t0) * 1000);

        return response()->json($payload);
    }

    // ── Núcleo ──────────────────────────────────────────────────────────────────

    private function build(int $cid): array
    {
        $now = Carbon::now();
        $windowFrom = (clone $now)->subDays(self::WINDOW_DAYS)->startOfDay();

        $base = $this->baseFacts($cid, $now);
        $coverage = $this->costCoverage($cid, $windowFrom, $now);

        // Hechos compartidos por varios avisos: una sola pasada de producto.
        $catalog = $this->catalog($cid, $windowFrom, $now);

        return [
            'generated_at' => $now->toIso8601String(),
            'today'        => $now->toDateString(),
            'window_days'  => self::WINDOW_DAYS,
            'thresholds'   => [
                'min_days_stockout'   => self::MIN_DAYS_STOCKOUT,
                'min_days_hourly'     => self::MIN_DAYS_HOURLY,
                'min_sales_hourly'    => self::MIN_SALES_HOURLY,
                'min_days_dead_stock' => self::MIN_DAYS_DEAD_STOCK,
                'min_cashiers'        => self::MIN_CASHIERS,
                'min_cancels'         => self::MIN_CANCELS,
                'stockout_days'       => self::STOCKOUT_DAYS,
                'overbuy_days'        => self::OVERBUY_DAYS,
            ],
            'readiness'     => $base,
            'cost_coverage' => $coverage,
            'dead_stock'    => $this->deadStock($cid, $base, $now),
            'stockouts'     => $this->stockouts($base, $catalog),
            'supplier_savings' => $this->supplierSavings($cid, $catalog),
            'overbuy'       => $this->overbuy($base, $catalog),
            'margin_gap'    => $this->marginGap($cid, $base, $now),
            'cancels'       => $this->cancels($cid, $now),
            'breakeven'     => $this->breakeven($cid, $base, $now),
            'demand_gap'    => $this->demandGap(),
            'hourly'        => $this->hourly($cid, $base, $windowFrom, $now),
        ];
    }

    /** Días de historia, días vendiendo, ventas y cajeros: la base de todos los gates. */
    private function baseFacts(int $cid, Carbon $now): array
    {
        $row = DB::selectOne(
            "SELECT MIN(s.created_at)::date AS first_sale,
                    MAX(s.created_at)::date AS last_sale,
                    COUNT(*) AS sales_count,
                    COUNT(DISTINCT s.created_at::date) AS selling_days,
                    COUNT(DISTINCT s.user_id) FILTER (WHERE s.user_id IS NOT NULL AND s.created_at >= ?) AS cashiers,
                    COUNT(DISTINCT to_char(s.created_at,'YYYY-MM')) FILTER (WHERE s.created_at < ?) AS closed_months
             FROM sales s
             WHERE s.company_id = ? AND {$this->notVoid('s')}",
            [(clone $now)->subDays(90), $now->copy()->startOfMonth(), $cid]
        );

        $first = $row && $row->first_sale ? Carbon::parse($row->first_sale)->startOfDay() : null;
        // Días de historia = desde la primera venta hasta hoy, inclusive.
        $historyDays = $first ? ((int) $first->diffInDays($now->copy()->startOfDay(), true) + 1) : 0;

        $prods = DB::selectOne(
            "SELECT COUNT(*) AS total,
                    COUNT(*) FILTER (WHERE EXISTS (
                        SELECT 1 FROM product_lots pl
                        WHERE pl.product_id = p.id AND pl.company_id = p.company_id AND COALESCE(pl.cost,0) > 0
                    )) AS with_lot_cost
             FROM products p
             WHERE p.company_id = ? AND {$this->notService('p')}",
            [$cid]
        );

        return [
            'first_sale'     => $row->first_sale ?? null,
            'last_sale'      => $row->last_sale ?? null,
            'history_days'   => (int) $historyDays,
            'selling_days'   => (int) ($row->selling_days ?? 0),
            'sales_count'    => (int) ($row->sales_count ?? 0),
            'cashiers'       => (int) ($row->cashiers ?? 0),
            'closed_months'  => (int) ($row->closed_months ?? 0),
            'products_total' => (int) ($prods->total ?? 0),
            'products_with_lot_cost' => (int) ($prods->with_lot_cost ?? 0),
            // Metas que el diseño enseña en la tarjeta «lo que falta para que
            // esta pantalla sirva». No son gates: son la barra de progreso.
            'target_days'    => self::MIN_DAYS_HOURLY,
            'target_sales'   => 200,
        ];
    }

    /**
     * Cuánta de la venta tiene costo de lote enlazado. Es la declaración
     * honesta que exige el diseño: las ventas sin lote quedan fuera de toda
     * utilidad, y aquí se dice cuántas son.
     */
    private function costCoverage(int $cid, Carbon $from, Carbon $to): array
    {
        $r = DB::selectOne(
            "SELECT COUNT(*) AS items,
                    COUNT(*) FILTER (WHERE si.product_lot_id IS NOT NULL AND COALESCE(pl.cost,0) > 0) AS items_lot,
                    COUNT(DISTINCT s.id) AS sales,
                    COUNT(DISTINCT s.id) FILTER (WHERE si.product_lot_id IS NULL OR COALESCE(pl.cost,0) <= 0) AS sales_excluded
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             LEFT JOIN product_lots pl ON pl.id = si.product_lot_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}",
            [$cid, $from, $to]
        );

        $items = (int) ($r->items ?? 0);
        $itemsLot = (int) ($r->items_lot ?? 0);
        $sales = (int) ($r->sales ?? 0);
        $excluded = (int) ($r->sales_excluded ?? 0);

        return [
            'items'          => $items,
            'items_with_lot' => $itemsLot,
            'sales'          => $sales,
            'sales_excluded' => $excluded,
            'sales_used'     => max(0, $sales - $excluded),
            'pct_with_lot'   => $items > 0 ? round(($itemsLot / $items) * 100, 1) : null,
            'basis'          => 'sale_items.product_lot_id → product_lots.cost',
        ];
    }

    /**
     * Una sola pasada por el catálogo: stock por lotes, venta de la ventana,
     * y el último pedido de cada producto. Alimenta los avisos 2, 3 y 4 sin
     * una consulta por fila.
     */
    private function catalog(int $cid, Carbon $from, Carbon $to): array
    {
        $hasPo = Schema::hasTable('purchase_orders') && Schema::hasTable('purchase_order_items');
        $poSql = 'NULL::date AS order_date, NULL::numeric AS order_qty, NULL::numeric AS order_cost, NULL::bigint AS order_provider';
        $poJoin = '';
        // Los binds van EN EL ORDEN EN QUE APARECEN los «?» en el SQL final:
        //   v(cid, from, to) · st(cid) · [lp(cid, desde)] · products(cid)
        $binds = [$cid, $from, $to, $cid];

        if ($hasPo) {
            $effCost = Schema::hasColumn('purchase_order_items', 'effective_unit_cost')
                ? 'COALESCE(NULLIF(poi.effective_unit_cost,0), poi.cost)'
                : 'poi.cost';
            $poJoin = "LEFT JOIN (
                    SELECT DISTINCT ON (poi.product_id)
                           poi.product_id,
                           po.created_at::date AS order_date,
                           poi.qty AS order_qty,
                           {$effCost} AS order_cost,
                           po.provider_id AS order_provider
                    FROM purchase_order_items poi
                    JOIN purchase_orders po ON po.id = poi.purchase_order_id
                    WHERE po.company_id = ? AND po.created_at >= ?
                      AND poi.product_id IS NOT NULL
                      AND COALESCE(lower(po.status),'') NOT IN ('" . implode("','", self::PO_VOID_STATUSES) . "')
                    ORDER BY poi.product_id, po.created_at DESC, po.id DESC
                ) lp ON lp.product_id = p.id";
            $poSql = 'lp.order_date, lp.order_qty, lp.order_cost, lp.order_provider';
            $binds[] = $cid;
            $binds[] = (clone $to)->subDays(self::LAST_ORDER_DAYS);
        }
        $binds[] = $cid;   // WHERE p.company_id = ?

        $rows = DB::select(
            "WITH v AS (
                SELECT si.product_id,
                       SUM(si.qty) AS qty,
                       SUM(si.total) AS revenue
                FROM sale_items si
                JOIN sales s ON s.id = si.sale_id
                WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ?
                  AND si.product_id IS NOT NULL AND {$this->notVoid('s')}
                GROUP BY si.product_id
            ),
            st AS (
                SELECT pl.product_id,
                       SUM(COALESCE(pl.qty_available, pl.qty, pl.stock, 0)) AS stock,
                       SUM(COALESCE(pl.qty_available, pl.qty, pl.stock, 0) * COALESCE(pl.cost,0)) AS stock_value,
                       MAX(COALESCE(pl.cost,0)) FILTER (WHERE COALESCE(pl.qty_available, pl.qty, pl.stock, 0) > 0) AS lot_cost
                FROM product_lots pl
                WHERE pl.company_id = ?
                GROUP BY pl.product_id
            )
            SELECT p.id, p.name,
                   COALESCE(st.stock,0) AS stock,
                   COALESCE(st.stock_value,0) AS stock_value,
                   COALESCE(st.lot_cost,0) AS lot_cost,
                   COALESCE(v.qty,0) AS sold,
                   COALESCE(v.revenue,0) AS revenue,
                   {$poSql}
            FROM products p
            LEFT JOIN v ON v.product_id = p.id
            LEFT JOIN st ON st.product_id = p.id
            {$poJoin}
            WHERE p.company_id = ? AND {$this->notService('p')}",
            $binds
        );

        $out = [];
        foreach ($rows as $r) {
            $sold = (float) $r->sold;
            $perDay = $sold > 0 ? $sold / self::WINDOW_DAYS : 0.0;
            $stock = (float) $r->stock;
            $out[] = [
                'id'         => (int) $r->id,
                'name'       => (string) $r->name,
                'stock'      => $stock,
                'stock_value'=> round((float) $r->stock_value, 2),
                'lot_cost'   => round((float) $r->lot_cost, 4),
                'sold'       => $sold,
                'revenue'    => round((float) $r->revenue, 2),
                'per_day'    => $perDay,
                // Sin venta en la ventana no hay cobertura calculable: null, no infinito.
                'days_left'  => $perDay > 0 ? round($stock / $perDay, 1) : null,
                'order_date' => $r->order_date ?? null,
                'order_qty'  => isset($r->order_qty) ? (float) $r->order_qty : null,
                'order_cost' => isset($r->order_cost) ? (float) $r->order_cost : null,
                'order_provider' => isset($r->order_provider) ? (int) $r->order_provider : null,
            ];
        }

        // Ranking de venta (para «es tu 2.º más vendido»).
        $byRevenue = $out;
        usort($byRevenue, fn ($a, $b) => $b['revenue'] <=> $a['revenue']);
        $rank = [];
        foreach ($byRevenue as $i => $p) {
            if ($p['revenue'] > 0) $rank[$p['id']] = $i + 1;
        }
        foreach ($out as &$p) {
            $p['rank'] = $rank[$p['id']] ?? null;
        }
        unset($p);

        return $out;
    }

    // ── Aviso 1 · Mercadería sin rotar ──────────────────────────────────────────

    private function deadStock(int $cid, array $base, Carbon $now): array
    {
        $need = self::MIN_DAYS_DEAD_STOCK;
        if ($base['history_days'] < $need) {
            return $this->off('history_days', $base['history_days'], $need);
        }

        $cut = (clone $now)->subDays($need);

        $rows = DB::select(
            "WITH ls AS (
                SELECT si.product_lot_id AS lot_id, MAX(s.created_at) AS last_sold
                FROM sale_items si
                JOIN sales s ON s.id = si.sale_id
                WHERE si.company_id = ? AND si.product_lot_id IS NOT NULL AND {$this->notVoid('s')}
                GROUP BY si.product_lot_id
            )
            SELECT pl.product_id, p.name,
                   COUNT(*) AS lots,
                   SUM(COALESCE(pl.qty_available, pl.qty, pl.stock, 0)) AS qty,
                   SUM(COALESCE(pl.qty_available, pl.qty, pl.stock, 0) * COALESCE(pl.cost,0)) AS value,
                   MAX(ls.last_sold)::date AS last_sold,
                   MIN(COALESCE(pl.expiry, pl.expiry_date)) AS expiry
            FROM product_lots pl
            LEFT JOIN ls ON ls.lot_id = pl.id
            LEFT JOIN products p ON p.id = pl.product_id
            WHERE pl.company_id = ?
              AND COALESCE(pl.qty_available, pl.qty, pl.stock, 0) > 0
              AND COALESCE(pl.cost,0) > 0
              AND pl.created_at <= ?
              AND (ls.last_sold IS NULL OR ls.last_sold < ?)
            GROUP BY pl.product_id, p.name
            ORDER BY value DESC",
            [$cid, $cid, $cut, $cut]
        );

        $total = 0.0; $lots = 0; $expiring = 0;
        $horizon = (clone $now)->addDays(90)->toDateString();
        $items = [];
        foreach ($rows as $i => $r) {
            $total += (float) $r->value;
            $lots += (int) $r->lots;
            $venc = $r->expiry ?? null;
            if ($venc !== null && $venc <= $horizon) $expiring++;
            if ($i < self::TOP_N) {
                $items[] = [
                    'product_id' => (int) $r->product_id,
                    'name'       => (string) $r->name,
                    'qty'        => (float) $r->qty,
                    'value'      => round((float) $r->value, 2),
                    'last_sold'  => $r->last_sold ?? null,
                    'expiry'     => $venc,
                ];
            }
        }

        return [
            'on'        => count($rows) > 0,
            'gate'      => null,
            'count'     => count($rows),
            'lots'      => $lots,
            'value'     => round($total, 2),
            'expiring_soon' => $expiring,
            'days'      => $need,
            'items'     => $items,
        ];
    }

    // ── Aviso 2 · Productos por agotarse ────────────────────────────────────────

    private function stockouts(array $base, array $catalog): array
    {
        if ($base['history_days'] < self::MIN_DAYS_STOCKOUT) {
            return $this->off('history_days', $base['history_days'], self::MIN_DAYS_STOCKOUT);
        }

        $hits = array_values(array_filter($catalog, fn ($p) =>
            $p['days_left'] !== null && $p['days_left'] <= self::STOCKOUT_DAYS && $p['per_day'] > 0
        ));
        usort($hits, fn ($a, $b) => $a['days_left'] <=> $b['days_left']);

        $items = [];
        foreach (array_slice($hits, 0, self::TOP_N) as $p) {
            // Lo que cuesta quedarse sin él: venta diaria × una semana de quiebre.
            $perDayRevenue = $p['revenue'] / self::WINDOW_DAYS;
            $items[] = [
                'product_id' => $p['id'],
                'name'       => $p['name'],
                'stock'      => $p['stock'],
                'per_day'    => round($p['per_day'], 2),
                'days_left'  => $p['days_left'],
                'rank'       => $p['rank'],
                'lost_sales' => round($perDayRevenue * 7, 2),
            ];
        }

        return [
            'on'    => count($hits) > 0,
            'gate'  => null,
            'count' => count($hits),
            'days'  => self::STOCKOUT_DAYS,
            'items' => $items,
        ];
    }

    // ── Aviso 3 · Ahorro cambiando de proveedor ─────────────────────────────────

    private function supplierSavings(int $cid, array $catalog): array
    {
        if (! Schema::hasTable('supplier_price_lists')) {
            return $this->off('price_list', 0, 1);
        }

        $eff = Schema::hasColumn('supplier_price_lists', 'effective_unit_cost')
            ? 'COALESCE(NULLIF(spl.effective_unit_cost,0), spl.price)'
            : 'spl.price';

        // Mismo filtro de vigencia que el comparador ya existente
        // (PurchaseAdvancedController::priceComparison).
        $quotes = DB::select(
            "SELECT spl.product_id, spl.provider_id, pr.name AS provider,
                    {$eff} AS unit_cost
             FROM supplier_price_lists spl
             LEFT JOIN providers pr ON pr.id = spl.provider_id
             WHERE spl.company_id = ?
               AND spl.product_id IS NOT NULL
               AND (spl.status IS NULL OR spl.status IN ('vigente','activo','active'))
               AND {$eff} > 0",
            [$cid]
        );

        $providers = [];
        $best = [];
        foreach ($quotes as $q) {
            $pid = (int) $q->product_id;
            $providers[(int) $q->provider_id] = true;
            $cost = (float) $q->unit_cost;
            if (! isset($best[$pid]) || $cost < $best[$pid]['cost']) {
                $best[$pid] = [
                    'cost' => $cost,
                    'provider_id' => (int) $q->provider_id,
                    'provider' => $q->provider ?? null,
                ];
            }
        }

        // Necesita al menos 2 proveedores cotizando: con uno solo no hay a quién cambiarse.
        if (count($providers) < 2) {
            return $this->off('providers_quoting', count($providers), 2);
        }

        $items = []; $monthly = 0.0;
        foreach ($catalog as $p) {
            $b = $best[$p['id']] ?? null;
            if (! $b) continue;
            // Lo que pagas hoy: el último costo pedido; si no pediste, el del lote.
            $current = $p['order_cost'] !== null && $p['order_cost'] > 0 ? (float) $p['order_cost'] : (float) $p['lot_cost'];
            if ($current <= 0) continue;
            // Sin cambio de proveedor no hay ahorro que reportar.
            if ($p['order_provider'] !== null && $p['order_provider'] === $b['provider_id']) continue;
            $diff = $current - $b['cost'];
            if ($diff <= 0.0001) continue;
            $unitsMonth = $p['per_day'] * 30;
            if ($unitsMonth <= 0) continue;
            $saving = $diff * $unitsMonth;
            $monthly += $saving;
            $items[] = [
                'product_id'   => $p['id'],
                'name'         => $p['name'],
                'current_cost' => round($current, 4),
                'best_cost'    => round($b['cost'], 4),
                'best_provider'=> $b['provider'],
                'units_month'  => round($unitsMonth, 1),
                'saving'       => round($saving, 2),
            ];
        }

        usort($items, fn ($a, $b) => $b['saving'] <=> $a['saving']);
        $monthly = round($monthly, 2);

        // Materialidad: una línea del Inicio ocupa el mismo espacio diga
        // S/ 310 o S/ 2.50. Pedirle al dueño que cambie de proveedor por dos
        // soles y medio al mes es gastarle la atención — el diseño es
        // explícito en que la lista larga es un problema, no una virtud.
        if ($monthly < self::MIN_SAVING) {
            return $this->off('saving_too_small', $monthly, self::MIN_SAVING);
        }

        return [
            'on'        => count($items) > 0,
            'gate'      => null,
            'count'     => count($items),
            'monthly'   => $monthly,
            'providers' => count($providers),
            'items'     => array_slice($items, 0, self::TOP_N),
        ];
    }

    // ── Aviso 4 · No compres X: tienes para N días ──────────────────────────────

    private function overbuy(array $base, array $catalog): array
    {
        if ($base['history_days'] < self::MIN_DAYS_HOURLY) {
            return $this->off('history_days', $base['history_days'], self::MIN_DAYS_HOURLY);
        }

        $hits = [];
        foreach ($catalog as $p) {
            if ($p['order_date'] === null) continue;              // no lo has pedido: nada que evitar
            if ($p['days_left'] === null || $p['days_left'] < self::OVERBUY_DAYS) continue;
            if ($p['stock'] <= 0) continue;
            $capital = ($p['order_qty'] ?? 0) * ($p['order_cost'] ?? 0);
            if ($capital <= 0) continue;
            $hits[] = [
                'product_id' => $p['id'],
                'name'       => $p['name'],
                'days_left'  => $p['days_left'],
                'stock'      => $p['stock'],
                'order_date' => $p['order_date'],
                'order_qty'  => $p['order_qty'],
                'capital'    => round($capital, 2),
            ];
        }
        usort($hits, fn ($a, $b) => $b['capital'] <=> $a['capital']);

        $capital = array_sum(array_column($hits, 'capital'));

        return [
            'on'      => count($hits) > 0,
            'gate'    => null,
            'count'   => count($hits),
            'capital' => round($capital, 2),
            'days'    => self::OVERBUY_DAYS,
            'items'   => array_slice($hits, 0, self::TOP_N),
        ];
    }

    // ── Aviso 5 · Ventas suben, utilidad no ─────────────────────────────────────

    private function marginGap(int $cid, array $base, Carbon $now): array
    {
        if ($base['closed_months'] < 2) {
            return $this->off('closed_months', $base['closed_months'], 2);
        }

        $prevStart = (clone $now)->startOfMonth()->subMonthsNoOverflow(2);
        $end = (clone $now)->startOfMonth();

        // SOLO ventas con TODAS sus líneas con costo de lote. Utilidad con el
        // costo de la ficha sería un número inventado.
        $rows = DB::select(
            "WITH ok AS (
                SELECT s.id, s.created_at
                FROM sales s
                WHERE s.company_id = ? AND s.created_at >= ? AND s.created_at < ? AND {$this->notVoid('s')}
                  AND NOT EXISTS (
                      SELECT 1 FROM sale_items si
                      LEFT JOIN product_lots pl ON pl.id = si.product_lot_id
                      WHERE si.sale_id = s.id AND (si.product_lot_id IS NULL OR COALESCE(pl.cost,0) <= 0)
                  )
            )
            SELECT to_char(ok.created_at,'YYYY-MM') AS m,
                   COUNT(DISTINCT ok.id) AS tickets,
                   COALESCE(SUM(si.total),0) AS revenue,
                   COALESCE(SUM(si.qty * pl.cost),0) AS cost
            FROM ok
            JOIN sale_items si ON si.sale_id = ok.id
            JOIN product_lots pl ON pl.id = si.product_lot_id
            GROUP BY 1 ORDER BY 1",
            [$cid, $prevStart, $end]
        );

        $disc = DB::select(
            "SELECT to_char(s.created_at,'YYYY-MM') AS m,
                    COALESCE(SUM(COALESCE(s.discount_total,0)),0) AS disc,
                    COALESCE(SUM(COALESCE(s.gross_total, s.total)),0) AS gross
             FROM sales s
             WHERE s.company_id = ? AND s.created_at >= ? AND s.created_at < ? AND {$this->notVoid('s')}
             GROUP BY 1",
            [$cid, $prevStart, $end]
        );
        $discBy = [];
        foreach ($disc as $d) {
            $g = (float) $d->gross;
            $discBy[$d->m] = $g > 0 ? round(((float) $d->disc / $g) * 100, 1) : null;
        }

        if (count($rows) < 2) {
            return $this->off('months_with_lot_cost', count($rows), 2);
        }

        $rows = array_slice($rows, -2);
        [$a, $b] = $rows;
        $revA = (float) $a->revenue; $revB = (float) $b->revenue;
        $proA = $revA - (float) $a->cost; $proB = $revB - (float) $b->cost;
        if ($revA <= 0) {
            return $this->off('months_with_lot_cost', 1, 2);
        }

        // Productos que subieron de costo entre su lote anterior y el actual.
        $costUp = DB::selectOne(
            "WITH c AS (
                SELECT pl.product_id, pl.cost,
                       ROW_NUMBER() OVER (PARTITION BY pl.product_id ORDER BY pl.created_at DESC, pl.id DESC) AS rn
                FROM product_lots pl
                WHERE pl.company_id = ? AND COALESCE(pl.cost,0) > 0
            )
            SELECT COUNT(*) AS n
            FROM c c1 JOIN c c2 ON c2.product_id = c1.product_id AND c2.rn = 2
            WHERE c1.rn = 1 AND c1.cost > c2.cost * 1.02",
            [$cid]
        );

        $pct = fn ($from, $to) => $from > 0 ? round((($to / $from) - 1) * 100, 1) : null;

        return [
            'on'   => true,
            'gate' => null,
            'prev' => ['month' => $a->m, 'sales' => round($revA, 2), 'profit' => round($proA, 2),
                       'discount_pct' => $discBy[$a->m] ?? null],
            'curr' => ['month' => $b->m, 'sales' => round($revB, 2), 'profit' => round($proB, 2),
                       'discount_pct' => $discBy[$b->m] ?? null],
            'sales_pct'    => $pct($revA, $revB),
            'profit_pct'   => $pct($proA, $proB),
            'sales_delta'  => round($revB - $revA, 2),
            'profit_delta' => round($proB - $proA, 2),
            'cost_up_count'=> (int) ($costUp->n ?? 0),
        ];
    }

    // ── Aviso 6 · Anulaciones por cajero (una persona real) ─────────────────────

    private function cancels(int $cid, Carbon $now): array
    {
        if (! Schema::hasTable('sale_audit_events')) {
            return $this->off('audit_table', 0, 1);
        }

        $from = (clone $now)->startOfMonth();

        // sale_audit_events NO tiene company_id: el scope va por la venta.
        $rows = DB::select(
            "SELECT ae.user_id,
                    COALESCE(MAX(u.name), MAX(ae.user_name), '—') AS name,
                    COUNT(*) AS n,
                    COUNT(*) FILTER (WHERE ae.created_at - s.created_at <= interval '2 minutes') AS quick
             FROM sale_audit_events ae
             JOIN sales s ON s.id = ae.entity_id
             LEFT JOIN users u ON u.id = ae.user_id
             WHERE ae.entity_type = 'sale'
               AND lower(ae.event) IN ('cancelled','anulado','voided')
               AND s.company_id = ?
               AND ae.created_at >= ?
             GROUP BY ae.user_id
             ORDER BY n DESC",
            [$cid, $from]
        );

        $total = 0;
        foreach ($rows as $r) $total += (int) $r->n;

        $cashiers = DB::selectOne(
            "SELECT COUNT(DISTINCT s.user_id) AS n FROM sales s
             WHERE s.company_id = ? AND s.created_at >= ? AND s.user_id IS NOT NULL AND {$this->notVoid('s')}",
            [$cid, $from]
        );
        $nCashiers = (int) ($cashiers->n ?? 0);

        // Comparar a una persona con menos de esto es injusto: el aviso no se enciende.
        if ($nCashiers < self::MIN_CASHIERS) {
            return $this->off('cashiers', $nCashiers, self::MIN_CASHIERS) + ['total' => $total, 'cashiers' => $nCashiers];
        }
        if ($total < self::MIN_CANCELS) {
            return $this->off('cancels', $total, self::MIN_CANCELS) + ['total' => $total, 'cashiers' => $nCashiers];
        }
        if (count($rows) < 2) {
            return $this->off('cancelling_users', count($rows), 2) + ['total' => $total, 'cashiers' => $nCashiers];
        }

        $top = $rows[0];
        $rest = array_slice($rows, 1);
        $restTotal = 0;
        foreach ($rest as $r) $restTotal += (int) $r->n;
        // Promedio del resto del EQUIPO (no solo de quienes anularon): los
        // cajeros con cero anulaciones también cuentan, y bajan el promedio.
        $restPeople = max(1, $nCashiers - 1);

        return [
            'on'    => true,
            'gate'  => null,
            'total' => $total,
            'cashiers' => $nCashiers,
            'month' => $from->format('Y-m'),
            'top'   => [
                'user_id' => $top->user_id ? (int) $top->user_id : null,
                'name'    => (string) $top->name,
                'count'   => (int) $top->n,
                'quick'   => (int) $top->quick,
            ],
            'others_avg' => round($restTotal / $restPeople, 1),
        ];
    }

    // ── Aviso 7 · Clientes que preguntaron por lo que no hay ────────────────────

    /**
     * NO ES CALCULABLE y no debe dibujarse como si funcionara. La demanda que
     * no se atiende no deja rastro: la venta simplemente no ocurre. Hace falta
     * un botón «me lo pidieron y no había» en el buscador del POS que registre
     * producto, fecha y hora — un toque, sin formulario (el POS lo lleva otro
     * agente; aquí solo se declara la propuesta).
     */
    private function demandGap(): array
    {
        return [
            'on'   => false,
            'gate' => ['reason' => 'requires_capture', 'have' => 0, 'need' => 1],
            'requires_capture' => true,
            'proposal' => [
                'where'  => 'buscador del POS',
                'label'  => 'Me lo pidieron y no había',
                'stores' => ['producto', 'fecha', 'hora'],
                'note'   => 'Un toque, sin formulario, sin nombre del cliente.',
            ],
        ];
    }

    // ── Aviso 8 · Cuánto vender al día para cubrir gastos ───────────────────────

    private function breakeven(int $cid, array $base, Carbon $now): array
    {
        if (! Schema::hasTable('expense_budgets')) {
            return $this->off('expense_budget', 0, 1);
        }
        if ($base['history_days'] < self::MIN_DAYS_HOURLY) {
            return $this->off('history_days', $base['history_days'], self::MIN_DAYS_HOURLY);
        }

        $periodo = $now->format('Y-m');
        $bud = DB::selectOne(
            "SELECT COALESCE(SUM(monto_presupuestado),0) AS fixed, COUNT(*) AS n
             FROM expense_budgets
             WHERE company_id = ? AND periodo = ? AND lower(COALESCE(tipo,'fijo')) = 'fijo'",
            [$cid, $periodo]
        );
        $fixed = (float) ($bud->fixed ?? 0);
        if ($fixed <= 0) {
            return $this->off('expense_budget', 0, 1) + ['periodo' => $periodo];
        }

        // Margen REAL de la ventana, con costo de lote.
        $m = DB::selectOne(
            "WITH ok AS (
                SELECT s.id FROM sales s
                WHERE s.company_id = ? AND s.created_at >= ? AND {$this->notVoid('s')}
                  AND NOT EXISTS (
                      SELECT 1 FROM sale_items si
                      LEFT JOIN product_lots pl ON pl.id = si.product_lot_id
                      WHERE si.sale_id = s.id AND (si.product_lot_id IS NULL OR COALESCE(pl.cost,0) <= 0)
                  )
            )
            SELECT COALESCE(SUM(si.total),0) AS revenue, COALESCE(SUM(si.qty * pl.cost),0) AS cost
            FROM ok JOIN sale_items si ON si.sale_id = ok.id
                    JOIN product_lots pl ON pl.id = si.product_lot_id",
            [$cid, (clone $now)->subDays(self::WINDOW_DAYS)]
        );
        $rev = (float) ($m->revenue ?? 0);
        $margin = $rev > 0 ? (($rev - (float) $m->cost) / $rev) : 0;
        if ($margin <= 0) {
            return $this->off('margin', 0, 1) + ['periodo' => $periodo, 'fixed_monthly' => round($fixed, 2)];
        }

        // Días que abres al mes: los que realmente vendiste en la ventana, a escala de 30.
        $openDays = DB::selectOne(
            "SELECT COUNT(DISTINCT s.created_at::date) AS n FROM sales s
             WHERE s.company_id = ? AND s.created_at >= ? AND {$this->notVoid('s')}",
            [$cid, (clone $now)->subDays(self::WINDOW_DAYS)]
        );
        $open = max(1.0, round(((int) ($openDays->n ?? 0)) / self::WINDOW_DAYS * 30, 0));
        $target = $fixed / $open / $margin;

        // Cómo va el mes contra la línea.
        $days = DB::select(
            "SELECT s.created_at::date AS d, COALESCE(SUM(s.total),0) AS total
             FROM sales s
             WHERE s.company_id = ? AND s.created_at >= ? AND {$this->notVoid('s')}
             GROUP BY 1 ORDER BY 1",
            [$cid, (clone $now)->startOfMonth()]
        );
        $above = 0; $below = 0; $todaySales = 0.0;
        $todayStr = $now->toDateString();
        foreach ($days as $d) {
            $t = (float) $d->total;
            if ($d->d === $todayStr) { $todaySales = $t; continue; }
            if ($t >= $target) $above++; else $below++;
        }

        return [
            'on'           => true,
            'gate'         => null,
            'periodo'      => $periodo,
            'fixed_monthly'=> round($fixed, 2),
            'open_days'    => (int) $open,
            'margin_pct'   => round($margin * 100, 1),
            'daily_target' => round($target, 2),
            'today_sales'  => round($todaySales, 2),
            'days_above'   => $above,
            'days_below'   => $below,
        ];
    }

    // ── 129 Utilidad por hora + 131 Hora valle ──────────────────────────────────

    private function hourly(int $cid, array $base, Carbon $from, Carbon $to): array
    {
        if ($base['history_days'] < self::MIN_DAYS_HOURLY) {
            return $this->off('history_days', $base['history_days'], self::MIN_DAYS_HOURLY);
        }

        // Solo ventas con TODAS sus líneas con costo de lote: la utilidad por
        // franja se decide con dinero real o no se decide.
        $rows = DB::select(
            "WITH ok AS (
                SELECT s.id, s.created_at FROM sales s
                WHERE s.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
                  AND NOT EXISTS (
                      SELECT 1 FROM sale_items si
                      LEFT JOIN product_lots pl ON pl.id = si.product_lot_id
                      WHERE si.sale_id = s.id AND (si.product_lot_id IS NULL OR COALESCE(pl.cost,0) <= 0)
                  )
            )
            SELECT (EXTRACT(hour FROM ok.created_at)::int / 2) * 2 AS h0,
                   EXTRACT(dow FROM ok.created_at)::int AS dow,
                   COUNT(DISTINCT ok.id) AS tickets,
                   COALESCE(SUM(si.total),0) AS revenue,
                   COALESCE(SUM(si.qty * pl.cost),0) AS cost
            FROM ok
            JOIN sale_items si ON si.sale_id = ok.id
            JOIN product_lots pl ON pl.id = si.product_lot_id
            GROUP BY 1, 2",
            [$cid, $from, $to]
        );

        $tickets = 0;
        foreach ($rows as $r) $tickets += (int) $r->tickets;
        if ($tickets < self::MIN_SALES_HOURLY) {
            return $this->off('sales_with_lot_cost', $tickets, self::MIN_SALES_HOURLY);
        }

        // Franjas de 2 h y matriz franja × día.
        $bucket = []; $cell = [];
        foreach ($rows as $r) {
            $h = (int) $r->h0; $d = (int) $r->dow;
            $rev = (float) $r->revenue; $cost = (float) $r->cost; $tk = (int) $r->tickets;
            if (! isset($bucket[$h])) $bucket[$h] = ['revenue' => 0.0, 'cost' => 0.0, 'tickets' => 0];
            $bucket[$h]['revenue'] += $rev; $bucket[$h]['cost'] += $cost; $bucket[$h]['tickets'] += $tk;
            $cell[$h][$d] = [
                'revenue' => round(($cell[$h][$d]['revenue'] ?? 0) + $rev, 2),
                'profit'  => round(($cell[$h][$d]['profit'] ?? 0) + ($rev - $cost), 2),
                'tickets' => ($cell[$h][$d]['tickets'] ?? 0) + $tk,
            ];
        }
        ksort($bucket);

        $days = self::WINDOW_DAYS;
        $totalRev = 0.0; $totalPro = 0.0;
        foreach ($bucket as $b) { $totalRev += $b['revenue']; $totalPro += $b['revenue'] - $b['cost']; }

        // Una franja con dos ventas en cuatro semanas NO es una «hora valle»:
        // es una hora en la que la botica está cerrada o casi. Mandarle ahí el
        // almuerzo y el conteo de inventario sería un consejo falso. Se marca
        // `sparse` y queda fuera de la elección de pico y valle.
        $minBucket = max(3, (int) ceil($days / 7));   // ≥ 1 venta por semana
        $buckets = [];
        foreach ($bucket as $h => $b) {
            $profit = $b['revenue'] - $b['cost'];
            $buckets[] = [
                'h0' => $h, 'h1' => ($h + 2) % 24,
                'tickets'      => $b['tickets'],
                'sparse'       => $b['tickets'] < $minBucket,
                'revenue'      => round($b['revenue'], 2),
                'profit'       => round($profit, 2),
                'revenue_day'  => round($b['revenue'] / $days, 2),   // promedio diario de la franja
                'profit_day'   => round($profit / $days, 2),
                'revenue_pct'  => $totalRev > 0 ? round(($b['revenue'] / $totalRev) * 100, 1) : null,
                'profit_pct'   => $totalPro > 0 ? round(($profit / $totalPro) * 100, 1) : null,
            ];
        }

        // Pico y valle por utilidad, SOLO entre franjas con presencia real; el
        // valle se declara también en % de ventas (como lo dice el aviso 131).
        $solid = array_values(array_filter($buckets, fn ($b) => ! $b['sparse']));
        $peak = null; $valley = null;
        foreach ($solid as $b) {
            if ($peak === null || $b['profit'] > $peak['profit']) $peak = $b;
            if ($valley === null || $b['profit'] < $valley['profit']) $valley = $b;
        }
        // La primera franja del día con presencia real («abrir a las 8 te deja S/ X»).
        $morning = $solid[0] ?? null;

        // Mejor y peor bloque de la semana (franja × día). Una celda cubre solo
        // 4 ocurrencias en 28 días: se exige al menos una venta por semana en
        // ella, y si no hay suficientes celdas sólidas no se afirma nada.
        $minCell = max(2, (int) ceil($days / 7));
        $bestCell = null; $worstCell = null; $heatmap = []; $solidCells = 0;
        foreach ($cell as $h => $byDay) {
            $rowOut = ['h0' => $h, 'h1' => ($h + 2) % 24, 'days' => []];
            for ($d = 0; $d < 7; $d++) {
                $c = $byDay[$d] ?? ['revenue' => 0, 'profit' => 0, 'tickets' => 0];
                $rowOut['days'][] = ['dow' => $d] + $c;
                if ($c['tickets'] >= $minCell) {
                    $solidCells++;
                    $cand = ['dow' => $d, 'h0' => $h, 'h1' => ($h + 2) % 24] + $c;
                    if ($bestCell === null || $c['profit'] > $bestCell['profit']) $bestCell = $cand;
                    if ($worstCell === null || $c['profit'] < $worstCell['profit']) $worstCell = $cand;
                }
            }
            $heatmap[] = $rowOut;
        }
        usort($heatmap, fn ($a, $b) => $a['h0'] <=> $b['h0']);

        // Con menos de 4 celdas sólidas, «tu mejor bloque es el sábado de 6 a 8»
        // sería una casualidad disfrazada de dato.
        $heatmapConfident = $solidCells >= 4;
        if (! $heatmapConfident) { $bestCell = null; $worstCell = null; }

        return [
            'on'           => true,
            'gate'         => null,
            'weeks'        => round($days / 7, 1),
            'window_days'  => $days,
            'tickets'      => $tickets,
            'revenue'      => round($totalRev, 2),
            'profit'       => round($totalPro, 2),
            'profit_day'   => round($totalPro / $days, 2),
            'revenue_day'  => round($totalRev / $days, 2),
            'buckets'      => $buckets,
            'peak'         => $peak,
            'valley'       => $valley,
            'morning'      => $morning,
            'heatmap'      => $heatmap,
            'heatmap_confident' => $heatmapConfident,
            'best_block'   => $bestCell,
            'worst_block'  => $worstCell,
        ];
    }

    // ── Utilidades ──────────────────────────────────────────────────────────────

    private function off(string $reason, $have = 0, $need = 1): array
    {
        return ['on' => false, 'gate' => ['reason' => $reason, 'have' => $have, 'need' => $need]];
    }

    private function notVoid(string $alias = 's'): string
    {
        return "COALESCE(lower({$alias}.status),'') NOT IN ('" . implode("','", self::VOID_STATUSES) . "')";
    }

    private function notService(string $alias = 'p'): string
    {
        return Schema::hasColumn('products', 'is_service')
            ? "COALESCE({$alias}.is_service, false) = false"
            : '1 = 1';
    }

    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    /** Respuesta cuando no hay tenant o el cálculo falló: todo apagado, nada inventado. */
    private function emptyPayload(string $reason): array
    {
        $off = ['on' => false, 'gate' => ['reason' => $reason, 'have' => 0, 'need' => 1]];
        return [
            'generated_at' => Carbon::now()->toIso8601String(),
            'today'        => Carbon::now()->toDateString(),
            'unavailable'  => $reason,
            'readiness'    => null,
            'cost_coverage'=> null,
            'dead_stock'   => $off,
            'stockouts'    => $off,
            'supplier_savings' => $off,
            'overbuy'      => $off,
            'margin_gap'   => $off,
            'cancels'      => $off,
            'breakeven'    => $off,
            'demand_gap'   => $this->demandGap(),
            'hourly'       => $off,
        ];
    }
}
