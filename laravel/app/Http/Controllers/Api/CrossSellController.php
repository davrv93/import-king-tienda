<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * CrossSellController — microapp "Venta Cruzada" (cross-sell).
 *
 * Análisis de canasta (market basket) sobre las ventas REALES de la empresa:
 * qué productos se llevan juntos en el mismo ticket, con qué confianza y con
 * qué lift, cuánta plata mueve cada combinación y qué venta cruzada se perdió
 * por quiebre de stock del producto acompañante.
 *
 * REGLA DE ORO: la IA solo REDACTA; todos los números salen de SQL tenant-scoped.
 * Sin GEMINI_API_KEY la app funciona igual con una redacción determinística.
 *
 * ── Costo del auto-join ──────────────────────────────────────────────────────
 * sale_items tiene decenas de miles de filas; un self-join ciego explota. Se
 * acota SIEMPRE así:
 *   1) ventana temporal (por defecto 6 meses) y solo ventas no anuladas,
 *   2) se colapsa a (sale_id, product_id) — un producto repetido en el ticket
 *      no multiplica filas,
 *   3) se restringe a los TOP-N productos por venta del periodo (const TOP_PRODUCTS),
 *   4) el join es si1.product_id < si2.product_id → cada par una sola vez,
 *   5) HAVING COUNT(*) >= min_soporte + filtro lift > 1 + LIMIT,
 *   6) el resultado completo se cachea por empresa+meses+soporte (CACHE_TTL),
 *      con ?refresh=1 para forzar recálculo.
 */
class CrossSellController extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG = 'cross-sell';
    private const APP_NAME = 'Venta Cruzada';

    /** Cache del cálculo pesado: 45 min por empresa+meses+soporte. */
    private const CACHE_TTL = 2700;

    /** Techo del universo analizado: los N productos más vendidos del periodo. */
    private const TOP_PRODUCTS = 120;

    /** Máximo de pares devueltos al frontend. */
    private const MAX_PAIRS = 60;

    /** Máximo de oportunidades perdidas devueltas. */
    private const MAX_LOST = 12;

    /** Tasa conservadora de conversión al ofrecer el complemento (20%). */
    private const CONV_RATE = 0.20;

    // ── Endpoints ───────────────────────────────────────────────────────────────

    /** GET /apphub/apps/cross-sell/overview?months=6&min=5&refresh=0 */
    public function overview(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $months = max(1, min(24, (int) $request->query('months', 6)));
        $min    = max(2, min(100, (int) $request->query('min', 5)));
        $refresh = (string) $request->query('refresh', '0') === '1';

        $key = "cross_sell:overview:{$cid}:{$months}:{$min}";
        if ($refresh) Cache::forget($key);

        $payload = Cache::get($key);
        if (! is_array($payload)) {
            $payload = $this->computeOverview($cid, $months, $min);
            Cache::put($key, $payload, self::CACHE_TTL);
        }

        // La narrativa se cachea aparte para no recalcular la canasta al refrescar texto.
        $aiKey = "cross_sell:overview_ai:{$cid}:{$months}:{$min}";
        if ($refresh) Cache::forget($aiKey);
        $texto = Cache::get($aiKey);
        if (! is_string($texto) || $texto === '') {
            $texto = $this->narrate(
                'el asesor comercial de una botica peruana que enseña al dueño a subir el ticket promedio',
                $this->aiContext($payload),
                'redacta 3 o 4 frases: cuál es la combinación más rentable y qué debería ofrecer el vendedor en caja, cuánta plata se está dejando sobre la mesa en tickets de un solo producto, y si hay quiebres que estén matando la venta cruzada. Habla como en botica, sin jerga estadística (nada de "lift" ni "confianza").',
                340
            );
            if (is_string($texto) && $texto !== '') Cache::put($aiKey, $texto, self::CACHE_TTL);
        }

        $ai = is_string($texto) && $texto !== '';
        if (! $ai) $texto = $this->plantilla($payload);

        return response()->json(array_merge($payload, [
            'ai'      => $ai,
            'resumen' => $texto,
        ]));
    }

    /** GET /apphub/apps/cross-sell/product/{id}?months=6 */
    public function product(Request $request, $id)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $pid = (int) $id;
        $months = max(1, min(24, (int) $request->query('months', 6)));
        $desde = Carbon::now()->subMonths($months)->startOfDay()->toDateTimeString();

        $prod = DB::table('products')->where('company_id', $cid)->where('id', $pid)->first();
        if (! $prod) {
            return response()->json(['message' => 'Producto no encontrado en tu empresa.'], 404);
        }

        try {
            $data = $this->suggestionsFor($cid, $pid, $months, $desde);
        } catch (\Throwable $e) {
            Log::warning('CrossSell product: ' . $e->getMessage());
            $data = ['tickets_producto' => 0, 'sugerencias' => []];
        }

        return response()->json([
            'producto' => [
                'id'     => (int) $prod->id,
                'nombre' => (string) ($prod->name ?? ''),
                'codigo' => (string) ($prod->code ?? ''),
                'precio' => round((float) ($prod->price ?? 0), 2),
                'stock'  => (float) ($prod->stock ?? 0),
            ],
            'meses'            => $months,
            'tickets_producto' => $data['tickets_producto'],
            'sugerencias'      => $data['sugerencias'],
        ]);
    }

    // ── Cálculo pesado ──────────────────────────────────────────────────────────

    private function computeOverview(int $cid, int $months, int $min): array
    {
        $desde = Carbon::now()->subMonths($months)->startOfDay()->toDateTimeString();

        $vacio = [
            'generado_en' => Carbon::now()->toIso8601String(),
            'meses'       => $months,
            'min_soporte' => $min,
            'desde'       => substr($desde, 0, 10),
            'kpis'        => $this->kpisVacios(),
            'pares'       => [],
            'oportunidades_perdidas' => [],
        ];

        if (! Schema::hasTable('sale_items') || ! Schema::hasTable('sales') || ! Schema::hasTable('products')) {
            return $vacio;
        }

        try {
            $kpis  = $this->kpis($cid, $desde);
            $pares = $this->pares($cid, $desde, $min);
        } catch (\Throwable $e) {
            Log::warning('CrossSell overview: ' . $e->getMessage());
            return $vacio;
        }

        // Potencial: si el X% de los tickets de 1 solo producto sumara su mejor par.
        try {
            $potencial = $this->potencial($cid, $desde, $pares);
        } catch (\Throwable $e) {
            $potencial = ['venta_potencial' => 0, 'tickets_convertibles' => 0];
        }
        $kpis['venta_potencial'] = $potencial['venta_potencial'];
        $kpis['tickets_convertibles'] = $potencial['tickets_convertibles'];
        $kpis['conversion_asumida_pct'] = round(self::CONV_RATE * 100);

        $perdidas = $this->oportunidadesPerdidas($pares, $months);

        return [
            'generado_en' => Carbon::now()->toIso8601String(),
            'meses'       => $months,
            'min_soporte' => $min,
            'desde'       => substr($desde, 0, 10),
            'kpis'        => $kpis,
            'pares'       => array_slice($pares, 0, self::MAX_PAIRS),
            'oportunidades_perdidas' => $perdidas,
        ];
    }

    /**
     * CTE "base": una fila por (ticket, producto) del periodo, con el monto
     * vendido de ese producto en ese ticket. Es el insumo de TODO el análisis y
     * lo que evita que un producto repetido en la misma boleta duplique pares.
     * Devuelve SQL con un solo placeholder posicional (?) = fecha desde.
     */
    private function baseCte(int $cid): string
    {
        $notVoid = $this->notVoid('s');
        $notService = $this->notService('p');

        return "base AS (
            SELECT si.sale_id AS sale_id,
                   si.product_id AS product_id,
                   SUM(COALESCE(si.total, si.qty * si.unit_price, 0))::numeric AS monto
            FROM sale_items si
            JOIN sales s ON s.id = si.sale_id AND s.company_id = {$cid}
            JOIN products p ON p.id = si.product_id AND p.company_id = {$cid}
            WHERE si.company_id = {$cid}
              AND si.product_id IS NOT NULL
              AND s.created_at >= ?
              AND {$notVoid}
              AND {$notService}
            GROUP BY si.sale_id, si.product_id
        )";
    }

    /** KPIs de canasta: ticket de 1 producto vs. multiproducto. */
    private function kpis(int $cid, string $desde): array
    {
        $sql = 'WITH ' . $this->baseCte($cid) . ",
            tk AS (
                SELECT sale_id, COUNT(*) AS n_prod, SUM(monto) AS monto
                FROM base GROUP BY sale_id
            )
            SELECT COUNT(*)                                              AS tickets,
                   COUNT(*) FILTER (WHERE n_prod = 1)                    AS tickets_uno,
                   COUNT(*) FILTER (WHERE n_prod > 1)                    AS tickets_multi,
                   COALESCE(AVG(monto) FILTER (WHERE n_prod = 1), 0)     AS ticket_uno,
                   COALESCE(AVG(monto) FILTER (WHERE n_prod > 1), 0)     AS ticket_multi,
                   COALESCE(AVG(monto), 0)                               AS ticket_general,
                   COALESCE(AVG(n_prod), 0)                              AS items_por_ticket,
                   COALESCE(SUM(monto), 0)                               AS venta_total
            FROM tk";

        $r = DB::select($sql, [$desde]);
        $row = $r[0] ?? null;
        if (! $row) return $this->kpisVacios();

        $tickets = (int) $row->tickets;
        $uno     = (int) $row->tickets_uno;
        $multi   = (int) $row->tickets_multi;
        $tUno    = round((float) $row->ticket_uno, 2);
        $tMulti  = round((float) $row->ticket_multi, 2);

        return [
            'tickets'            => $tickets,
            'tickets_uno'        => $uno,
            'tickets_multi'      => $multi,
            'pct_multi'          => $tickets > 0 ? round($multi * 100 / $tickets, 1) : 0.0,
            'ticket_uno'         => $tUno,
            'ticket_multi'       => $tMulti,
            'ticket_general'     => round((float) $row->ticket_general, 2),
            'items_por_ticket'   => round((float) $row->items_por_ticket, 2),
            'venta_total'        => round((float) $row->venta_total, 2),
            'diferencia_ticket'  => round($tMulti - $tUno, 2),
            'multiplicador'      => $tUno > 0 ? round($tMulti / $tUno, 2) : 0.0,
            'venta_potencial'    => 0.0,
            'tickets_convertibles' => 0,
            'conversion_asumida_pct' => round(self::CONV_RATE * 100),
        ];
    }

    private function kpisVacios(): array
    {
        return [
            'tickets' => 0, 'tickets_uno' => 0, 'tickets_multi' => 0, 'pct_multi' => 0.0,
            'ticket_uno' => 0.0, 'ticket_multi' => 0.0, 'ticket_general' => 0.0,
            'items_por_ticket' => 0.0, 'venta_total' => 0.0, 'diferencia_ticket' => 0.0,
            'multiplicador' => 0.0, 'venta_potencial' => 0.0, 'tickets_convertibles' => 0,
            'conversion_asumida_pct' => round(self::CONV_RATE * 100),
        ];
    }

    /**
     * Pares que se venden juntos, con soporte, confianza y lift.
     * El self-join solo ve los TOP_PRODUCTS del periodo, ya colapsados por ticket.
     */
    private function pares(int $cid, string $desde, int $min): array
    {
        $top = self::TOP_PRODUCTS;
        $lim = self::MAX_PAIRS * 3; // holgura: luego se ordena y recorta en PHP

        $sql = 'WITH ' . $this->baseCte($cid) . ",
            top AS (
                SELECT product_id FROM base
                GROUP BY product_id
                ORDER BY SUM(monto) DESC
                LIMIT {$top}
            ),
            b AS (
                SELECT base.* FROM base JOIN top ON top.product_id = base.product_id
            ),
            tot AS (
                SELECT COUNT(DISTINCT sale_id)::numeric AS n FROM base
            ),
            freq AS (
                SELECT product_id,
                       COUNT(DISTINCT sale_id)::numeric AS tickets,
                       SUM(monto) AS venta
                FROM b GROUP BY product_id
            ),
            pares AS (
                SELECT x.product_id AS a_id,
                       y.product_id AS b_id,
                       COUNT(*)::numeric   AS tickets_juntos,
                       SUM(x.monto)        AS venta_a,
                       SUM(y.monto)        AS venta_b,
                       SUM(x.monto + y.monto) AS venta_conjunta
                FROM b x
                JOIN b y ON y.sale_id = x.sale_id AND x.product_id < y.product_id
                GROUP BY x.product_id, y.product_id
                HAVING COUNT(*) >= {$min}
            )
            SELECT pa.a_id, pa.b_id, pa.tickets_juntos, pa.venta_a, pa.venta_b, pa.venta_conjunta,
                   fa.tickets AS tickets_a, fb.tickets AS tickets_b,
                   t.n AS n_tickets,
                   p1.name AS a_name, p2.name AS b_name,
                   COALESCE(p1.stock,0) AS a_stock, COALESCE(p2.stock,0) AS b_stock,
                   COALESCE(p1.min_stock,0) AS a_min, COALESCE(p2.min_stock,0) AS b_min,
                   COALESCE(p1.price,0) AS a_price, COALESCE(p2.price,0) AS b_price
            FROM pares pa
            JOIN freq fa ON fa.product_id = pa.a_id
            JOIN freq fb ON fb.product_id = pa.b_id
            JOIN products p1 ON p1.id = pa.a_id
            JOIN products p2 ON p2.id = pa.b_id
            CROSS JOIN tot t
            WHERE t.n > 0
              AND pa.tickets_juntos * t.n > fa.tickets * fb.tickets   -- lift > 1
            ORDER BY pa.venta_conjunta DESC
            LIMIT {$lim}";

        $rows = DB::select($sql, [$desde]);
        $out = [];

        foreach ($rows as $r) {
            $juntos = (float) $r->tickets_juntos;
            $ta = (float) $r->tickets_a;
            $tb = (float) $r->tickets_b;
            $n  = (float) $r->n_tickets;
            if ($juntos <= 0 || $ta <= 0 || $tb <= 0 || $n <= 0) continue;

            $confAB = $juntos / $ta;              // de los que llevan A, cuántos llevan B
            $confBA = $juntos / $tb;
            $lift   = ($juntos * $n) / ($ta * $tb);

            // El "ancla" es el producto más frecuente: es el que ya está en la mano
            // del cliente, y el otro es el que hay que ofrecer.
            $anclaEsA = $ta >= $tb;
            $ancla    = $anclaEsA ? ['id' => (int) $r->a_id, 'nombre' => (string) $r->a_name] : ['id' => (int) $r->b_id, 'nombre' => (string) $r->b_name];
            $ofrecer  = $anclaEsA ? ['id' => (int) $r->b_id, 'nombre' => (string) $r->b_name] : ['id' => (int) $r->a_id, 'nombre' => (string) $r->a_name];
            $conf     = $anclaEsA ? $confAB : $confBA;
            $ventaOfrecer = $anclaEsA ? (float) $r->venta_b : (float) $r->venta_a;
            $stockOfrecer = $anclaEsA ? (float) $r->b_stock : (float) $r->a_stock;
            $minOfrecer   = $anclaEsA ? (float) $r->b_min : (float) $r->a_min;
            $stockAncla   = $anclaEsA ? (float) $r->a_stock : (float) $r->b_stock;

            $suma = $ventaOfrecer / $juntos; // cuánto suma al ticket, en promedio

            $out[] = [
                'a'                => $ancla,
                'b'                => $ofrecer,
                'tickets_juntos'   => (int) $juntos,
                'tickets_a'        => (int) ($anclaEsA ? $ta : $tb),
                'tickets_b'        => (int) ($anclaEsA ? $tb : $ta),
                'confianza'        => round($conf * 100, 1),
                'confianza_inversa'=> round(($anclaEsA ? $confBA : $confAB) * 100, 1),
                'lift'             => round($lift, 2),
                'venta_conjunta'   => round((float) $r->venta_conjunta, 2),
                'suma_al_ticket'   => round($suma, 2),
                'stock_b'          => $stockOfrecer,
                'min_stock_b'      => $minOfrecer,
                'stock_a'          => $stockAncla,
                'quiebre_b'        => $stockOfrecer <= 0 || ($minOfrecer > 0 && $stockOfrecer <= $minOfrecer),
                'sin_stock_b'      => $stockOfrecer <= 0,
                'frase'            => $this->frase($conf, $ancla['nombre'], $ofrecer['nombre']),
                'fuerza'           => $this->fuerza($lift),
            ];
        }

        usort($out, fn ($x, $y) => $y['venta_conjunta'] <=> $x['venta_conjunta']);
        return $out;
    }

    /**
     * Cuánto subiría la venta si el CONV_RATE de los tickets de un solo producto
     * sumara su acompañante más probable (a su precio promedio de venta conjunta).
     */
    private function potencial(int $cid, string $desde, array $pares): array
    {
        if (empty($pares)) return ['venta_potencial' => 0.0, 'tickets_convertibles' => 0];

        // Mejor acompañante por producto ancla (mayor confianza).
        $mejor = [];
        foreach ($pares as $p) {
            $aid = $p['a']['id'];
            if (! isset($mejor[$aid]) || $p['confianza'] > $mejor[$aid]['confianza']) {
                $mejor[$aid] = ['confianza' => $p['confianza'], 'suma' => $p['suma_al_ticket']];
            }
            // El par también sirve en sentido inverso para el otro producto.
            $bid = $p['b']['id'];
            $inv = $p['confianza_inversa'];
            $sumaInv = $p['tickets_juntos'] > 0 ? $p['venta_conjunta'] / $p['tickets_juntos'] - $p['suma_al_ticket'] : 0;
            if ($sumaInv > 0 && (! isset($mejor[$bid]) || $inv > $mejor[$bid]['confianza'])) {
                $mejor[$bid] = ['confianza' => $inv, 'suma' => round($sumaInv, 2)];
            }
        }

        $sql = 'WITH ' . $this->baseCte($cid) . ',
            solos AS (
                SELECT sale_id FROM base GROUP BY sale_id HAVING COUNT(*) = 1
            )
            SELECT base.product_id AS product_id, COUNT(*)::int AS tickets_solo
            FROM base JOIN solos ON solos.sale_id = base.sale_id
            GROUP BY base.product_id';

        $rows = DB::select($sql, [$desde]);

        $venta = 0.0;
        $conv = 0;
        foreach ($rows as $r) {
            $pid = (int) $r->product_id;
            if (! isset($mejor[$pid])) continue;
            $tickets = (int) $r->tickets_solo;
            $convertibles = $tickets * self::CONV_RATE;
            $venta += $convertibles * (float) $mejor[$pid]['suma'];
            $conv  += (int) round($convertibles);
        }

        return ['venta_potencial' => round($venta, 2), 'tickets_convertibles' => $conv];
    }

    /**
     * Oportunidad perdida: pares con buen lift donde el producto que había que
     * ofrecer está en cero o en quiebre → venta cruzada que no se pudo hacer.
     * Se cruza además con lotes disponibles cuando la tabla existe.
     */
    private function oportunidadesPerdidas(array $pares, int $months): array
    {
        if (empty($pares)) return [];

        $lotes = $this->lotesDisponibles(array_values(array_unique(array_map(fn ($p) => $p['b']['id'], $pares))));

        $out = [];
        foreach ($pares as $p) {
            $bid = $p['b']['id'];
            $sinLote = $lotes !== null && array_key_exists($bid, $lotes) && $lotes[$bid] <= 0;
            if (! $p['quiebre_b'] && ! $sinLote) continue;

            $mensual = $months > 0 ? ($p['suma_al_ticket'] * $p['tickets_juntos']) / $months : 0.0;
            $out[] = [
                'ancla'            => $p['a'],
                'faltante'         => $p['b'],
                'stock'            => $p['stock_b'],
                'min_stock'        => $p['min_stock_b'],
                'sin_stock'        => $p['sin_stock_b'],
                'sin_lote'         => $sinLote,
                'confianza'        => $p['confianza'],
                'lift'             => $p['lift'],
                'tickets_juntos'   => $p['tickets_juntos'],
                'suma_al_ticket'   => $p['suma_al_ticket'],
                'perdida_mensual'  => round($mensual, 2),
                'motivo'           => $p['sin_stock_b']
                    ? 'Sin stock: no puedes ofrecerlo'
                    : ($sinLote ? 'Sin lote disponible' : 'En stock mínimo: se te acaba pronto'),
            ];
        }

        usort($out, fn ($x, $y) => $y['perdida_mensual'] <=> $x['perdida_mensual']);
        return array_slice($out, 0, self::MAX_LOST);
    }

    /**
     * Stock disponible por lotes. product_lots cambia de columnas entre
     * instalaciones, así que se detectan por Schema; si no calza nada, null
     * (la app usa solo products.stock y sigue funcionando).
     */
    private function lotesDisponibles(array $ids): ?array
    {
        if (empty($ids) || ! Schema::hasTable('product_lots')) return null;

        try {
            $qtyCol = null;
            foreach (['qty_available', 'stock', 'qty'] as $c) {
                if (Schema::hasColumn('product_lots', $c)) { $qtyCol = $c; break; }
            }
            if (! $qtyCol || ! Schema::hasColumn('product_lots', 'product_id')) return null;

            $q = DB::table('product_lots')
                ->selectRaw("product_id, COALESCE(SUM({$qtyCol}),0) AS qty")
                ->whereIn('product_id', $ids)
                ->groupBy('product_id');

            if (Schema::hasColumn('product_lots', 'company_id')) {
                $q->where('company_id', $this->companyId());
            }
            // Un lote vencido no sirve para vender: se descuenta si hay fecha.
            foreach (['expiry_date', 'expiry'] as $c) {
                if (Schema::hasColumn('product_lots', $c)) {
                    $q->where(function ($w) use ($c) {
                        $w->whereNull($c)->orWhere($c, '>=', Carbon::now()->toDateString());
                    });
                    break;
                }
            }

            $out = [];
            foreach ($q->get() as $r) $out[(int) $r->product_id] = (float) $r->qty;
            return $out;
        } catch (\Throwable $e) {
            Log::warning('CrossSell lotes: ' . $e->getMessage());
            return null;
        }
    }

    /**
     * Sugerencias para UN producto: solo mira los tickets donde ese producto
     * aparece (subconjunto pequeño), así que no necesita el self-join global.
     */
    private function suggestionsFor(int $cid, int $pid, int $months, string $desde): array
    {
        $notVoid = $this->notVoid('s');
        $notService = $this->notService('p');

        // 1) Tickets del periodo y tickets que contienen el producto.
        $sqlTk = "SELECT COUNT(DISTINCT s.id) AS n_total,
                         COUNT(DISTINCT s.id) FILTER (WHERE si.product_id = {$pid}) AS n_prod
                  FROM sales s
                  JOIN sale_items si ON si.sale_id = s.id AND si.company_id = {$cid}
                  WHERE s.company_id = {$cid} AND s.created_at >= ? AND {$notVoid}";
        $tk = DB::select($sqlTk, [$desde]);
        $nTotal = (float) ($tk[0]->n_total ?? 0);
        $nProd  = (float) ($tk[0]->n_prod ?? 0);
        if ($nProd <= 0 || $nTotal <= 0) return ['tickets_producto' => 0, 'sugerencias' => []];

        // 2) Acompañantes dentro de esos tickets.
        $sql = "WITH tk AS (
                    SELECT DISTINCT si.sale_id
                    FROM sale_items si
                    JOIN sales s ON s.id = si.sale_id AND s.company_id = {$cid}
                    WHERE si.company_id = {$cid} AND si.product_id = {$pid}
                      AND s.created_at >= ? AND {$notVoid}
                )
                SELECT si.product_id,
                       p.name AS nombre,
                       COALESCE(p.stock,0) AS stock,
                       COALESCE(p.min_stock,0) AS min_stock,
                       COALESCE(p.price,0) AS precio,
                       COUNT(DISTINCT si.sale_id)::numeric AS tickets_juntos,
                       SUM(COALESCE(si.total, si.qty * si.unit_price, 0))::numeric AS venta
                FROM sale_items si
                JOIN tk ON tk.sale_id = si.sale_id
                JOIN products p ON p.id = si.product_id AND p.company_id = {$cid}
                WHERE si.company_id = {$cid} AND si.product_id <> {$pid} AND {$notService}
                GROUP BY si.product_id, p.name, p.stock, p.min_stock, p.price
                ORDER BY tickets_juntos DESC
                LIMIT 25";
        $rows = DB::select($sql, [$desde]);
        if (empty($rows)) return ['tickets_producto' => (int) $nProd, 'sugerencias' => []];

        // 3) Popularidad global de cada acompañante (para el lift).
        $ids = array_map(fn ($r) => (int) $r->product_id, $rows);
        $lista = implode(',', array_map('intval', $ids));
        $sqlPop = "SELECT si.product_id, COUNT(DISTINCT si.sale_id)::numeric AS tickets
                   FROM sale_items si
                   JOIN sales s ON s.id = si.sale_id AND s.company_id = {$cid}
                   WHERE si.company_id = {$cid} AND si.product_id IN ({$lista})
                     AND s.created_at >= ? AND {$notVoid}
                   GROUP BY si.product_id";
        $pop = [];
        foreach (DB::select($sqlPop, [$desde]) as $r) $pop[(int) $r->product_id] = (float) $r->tickets;

        $out = [];
        foreach ($rows as $r) {
            $id = (int) $r->product_id;
            $juntos = (float) $r->tickets_juntos;
            $tb = $pop[$id] ?? $juntos;
            if ($tb <= 0) continue;

            $conf = $juntos / $nProd;
            $lift = ($juntos * $nTotal) / ($nProd * $tb);
            $stock = (float) $r->stock;
            $minSt = (float) $r->min_stock;

            $out[] = [
                'id'             => $id,
                'nombre'         => (string) $r->nombre,
                'tickets_juntos' => (int) $juntos,
                'confianza'      => round($conf * 100, 1),
                'lift'           => round($lift, 2),
                'venta_conjunta' => round((float) $r->venta, 2),
                'suma_al_ticket' => round((float) $r->venta / $juntos, 2),
                'precio'         => round((float) $r->precio, 2),
                'stock'          => $stock,
                'quiebre'        => $stock <= 0 || ($minSt > 0 && $stock <= $minSt),
                'frase'          => $this->frase($conf, 'este producto', (string) $r->nombre),
                'fuerza'         => $this->fuerza($lift),
            ];
        }

        // Lo útil es lo que de verdad acompaña (lift > 1), ordenado por confianza.
        $out = array_values(array_filter($out, fn ($s) => $s['lift'] > 1));
        usort($out, fn ($x, $y) => $y['confianza'] <=> $x['confianza']);

        return ['tickets_producto' => (int) $nProd, 'sugerencias' => array_slice($out, 0, 12)];
    }

    // ── Redacción ───────────────────────────────────────────────────────────────

    /** "8 de cada 10 que llevan A también llevan B" — sin jerga estadística. */
    private function frase(float $conf, string $a, string $b): string
    {
        $de10 = (int) round($conf * 10);
        if ($de10 >= 1) {
            return "{$de10} de cada 10 clientes que llevan {$a} también llevan {$b}.";
        }
        $pct = round($conf * 100, 1);
        return "{$pct}% de los clientes que llevan {$a} también llevan {$b}.";
    }

    private function fuerza(float $lift): string
    {
        if ($lift >= 3) return 'muy fuerte';
        if ($lift >= 2) return 'fuerte';
        if ($lift >= 1.5) return 'clara';
        return 'leve';
    }

    /** Solo indicadores ya calculados van a la IA — nunca datos crudos. */
    private function aiContext(array $p): array
    {
        $k = $p['kpis'] ?? [];
        return [
            'meses_analizados'   => $p['meses'] ?? 0,
            'tickets'            => $k['tickets'] ?? 0,
            'pct_tickets_multiproducto' => $k['pct_multi'] ?? 0,
            'ticket_un_producto' => $k['ticket_uno'] ?? 0,
            'ticket_multiproducto' => $k['ticket_multi'] ?? 0,
            'venta_potencial'    => $k['venta_potencial'] ?? 0,
            'conversion_asumida_pct' => $k['conversion_asumida_pct'] ?? 0,
            'top_pares' => array_map(fn ($x) => [
                'lleva'          => $x['a']['nombre'],
                'ofrecer'        => $x['b']['nombre'],
                'de_cada_10'     => (int) round($x['confianza'] / 10),
                'tickets_juntos' => $x['tickets_juntos'],
                'venta_conjunta' => $x['venta_conjunta'],
                'suma_al_ticket' => $x['suma_al_ticket'],
            ], array_slice($p['pares'] ?? [], 0, 6)),
            'quiebres_que_cortan_venta_cruzada' => array_map(fn ($x) => [
                'faltante'        => $x['faltante']['nombre'],
                'acompana_a'      => $x['ancla']['nombre'],
                'perdida_mensual' => $x['perdida_mensual'],
            ], array_slice($p['oportunidades_perdidas'] ?? [], 0, 4)),
        ];
    }

    /** Respaldo determinístico: mismos números, sin IA. */
    private function plantilla(array $p): string
    {
        $k = $p['kpis'] ?? [];
        $pares = $p['pares'] ?? [];
        $perd = $p['oportunidades_perdidas'] ?? [];

        if (empty($pares)) {
            return 'Todavía no hay suficientes tickets con dos o más productos para detectar combinaciones confiables en este periodo. '
                . 'Prueba ampliando los meses o bajando el soporte mínimo.';
        }

        $t = $pares[0];
        $s = 'La combinación que más plata mueve es ' . $t['a']['nombre'] . ' + ' . $t['b']['nombre']
            . ': ' . $t['frase'] . ' Cada vez que se ofrece suma en promedio S/ ' . number_format($t['suma_al_ticket'], 2) . ' al ticket.';

        $pctMulti = $k['pct_multi'] ?? 0;
        $s .= ' Solo el ' . $pctMulti . '% de tus tickets lleva más de un producto; el ticket de un solo producto promedia S/ '
            . number_format($k['ticket_uno'] ?? 0, 2) . ' frente a S/ ' . number_format($k['ticket_multi'] ?? 0, 2) . ' cuando llevan varios.';

        if (($k['venta_potencial'] ?? 0) > 0) {
            $s .= ' Si el ' . ($k['conversion_asumida_pct'] ?? 20) . '% de los tickets de un solo producto sumara su acompañante más probable, venderías unos S/ '
                . number_format($k['venta_potencial'], 2) . ' más en el periodo.';
        }

        if (! empty($perd)) {
            $o = $perd[0];
            $s .= ' Ojo: ' . $o['faltante']['nombre'] . ' (' . strtolower($o['motivo']) . ') acompaña a '
                . $o['ancla']['nombre'] . ' y te está costando unos S/ ' . number_format($o['perdida_mensual'], 2) . ' al mes.';
        }

        return $s;
    }
}
