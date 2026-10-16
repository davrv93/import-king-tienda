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
 * CustomersRepurchaseController — microapp "Clientes y Recompra" (customers-repurchase).
 *
 * Responde la pregunta que ningún reporte de ventas contesta: ¿quiénes son mis
 * clientes, cuáles se me están yendo y cada cuánto vuelven a comprar?
 *
 * CÓMO SE CALCULA (todo en SQL, tenant-scoped, sobre 60k+ clientes):
 *  - RFM: por cada cliente con compras se obtiene Recencia (días desde su última
 *    compra), Frecuencia (nº de compras) y Monto (total gastado). Con NTILE(5)
 *    de PostgreSQL se sacan quintiles 1..5 (R invertido: menos días = mejor) y
 *    la combinación R/F/M se traduce a segmentos en criollo (Campeones, Leales,
 *    Prometedores, En riesgo, Dormidos, Perdidos, Nuevos).
 *  - Fuga: cada cliente tiene SU propio intervalo habitual de recompra
 *    (días entre su primera y su última compra / (compras-1)). Está "en riesgo"
 *    quien lleva más días sin venir que ese intervalo × un factor de tolerancia.
 *  - Recompra de productos: se mira cuántos clientes distintos recompraron cada
 *    producto y el promedio de días entre esas recompras (LAG por cliente).
 *
 * PRIVACIDAD: son datos de pacientes reales. Las listas devuelven solo lo
 * indispensable para contactar (nombre, teléfono, última compra, monto) y el
 * documento SIEMPRE va enmascarado. A Gemini se le mandan EXCLUSIVAMENTE
 * agregados (conteos, promedios, montos por segmento): jamás un nombre, un
 * teléfono ni un documento.
 *
 * Degradación: si falta la tabla customers (o sus columnas) la app responde
 * vacía en vez de reventar; el bloque de "mostrador anónimo" sale igual.
 */
class CustomersRepurchaseController extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG = 'customers-repurchase';
    private const APP_NAME = 'Clientes y Recompra';

    /** TTL de lo pesado (RFM sobre 60k clientes) y del texto de IA. */
    private const TTL = 2700;      // 45 min
    private const AI_TTL = 3600;   // 60 min

    /** Tolerancia sobre el intervalo habitual antes de declarar "en riesgo". */
    private const RISK_FACTOR = 1.5;
    /** Si un cliente compró una sola vez, se usa este umbral de días. */
    private const ONE_SHOT_DAYS = 90;
    /** Antigüedad máxima (días) para considerar a alguien "Nuevo". */
    private const NEW_DAYS = 60;

    /** Qué significa cada segmento, en criollo, para mostrarlo tal cual al dueño. */
    private const SEGMENT_INFO = [
        'Campeones'    => ['icon' => '🏆', 'desc' => 'Compran seguido, gastan harto y vinieron hace poco. Son tu mejor activo: cuídalos.'],
        'Leales'       => ['icon' => '💚', 'desc' => 'Vuelven una y otra vez. No son los que más gastan, pero son los más fieles.'],
        'Prometedores' => ['icon' => '🌱', 'desc' => 'Compraron hace poco y gastan bien, pero todavía tienen pocas compras. Hay que fidelizarlos.'],
        'Nuevos'       => ['icon' => '✨', 'desc' => 'Llegaron hace poco. La segunda compra es la que decide si se quedan.'],
        'En riesgo'    => ['icon' => '⚠️', 'desc' => 'Eran buenos clientes y ya se están demorando en volver. Aquí es donde más urge llamar.'],
        'Dormidos'     => ['icon' => '😴', 'desc' => 'Hace rato que no vienen. Todavía se pueden recuperar con una promoción o un recordatorio.'],
        'Perdidos'     => ['icon' => '💤', 'desc' => 'Compraron poco y hace mucho tiempo. Recuperarlos cuesta más de lo que dejan.'],
    ];

    // ── Endpoints ───────────────────────────────────────────────────────────────

    /** GET /apphub/apps/customers-repurchase/overview?months=12&refresh=0 */
    public function overview(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $months  = max(3, min(36, (int) $request->query('months', 12)));
        $refresh = (string) $request->query('refresh', '0') === '1';

        $key = "cust_repurchase:overview:{$cid}:{$months}";
        if ($refresh) Cache::forget($key);

        $data = Cache::get($key);
        if (! is_array($data)) {
            $data = $this->buildOverview($cid, $months);
            Cache::put($key, $data, self::TTL);
        }

        // La IA solo ve agregados: ni un nombre, ni un teléfono, ni un documento.
        $contexto = [
            'clientes_con_compras'   => $data['kpis']['clientes_con_compras'],
            'clientes_activos_12m'   => $data['kpis']['clientes_activos'],
            'ticket_promedio'        => $data['kpis']['ticket_promedio'],
            'compras_por_cliente'    => $data['kpis']['compras_por_cliente'],
            'gasto_promedio_cliente' => $data['kpis']['gasto_promedio_cliente'],
            'pct_venta_identificada' => $data['kpis']['pct_venta_identificada'],
            'venta_mostrador'        => $data['kpis']['venta_mostrador'],
            'clientes_en_riesgo'     => $data['kpis']['clientes_en_riesgo'],
            'valor_en_riesgo'        => $data['kpis']['valor_en_riesgo'],
            'dias_recompra_promedio' => $data['ciclo_recompra']['dias_promedio'],
            'segmentos'              => array_map(fn ($s) => [
                'segmento' => $s['segmento'],
                'clientes' => $s['clientes'],
                'valor'    => $s['valor'],
            ], $data['segmentos']),
        ];

        $aiKey = "cust_repurchase:ai:{$cid}:{$months}";
        if ($refresh) Cache::forget($aiKey);

        $texto = Cache::get($aiKey);
        if (! is_string($texto) || $texto === '') {
            $texto = $this->narrate(
                'el asesor comercial de una botica peruana que ayuda al dueño a cuidar a sus clientes',
                $contexto,
                'redacta en 4 o 5 frases: cómo está la base de clientes, cuántos se están por perder y cuánta plata representan, cada cuánto vuelve la gente a comprar y qué debería hacer esta semana. Habla de grupos de clientes, nunca de personas.',
                380
            );
            if (is_string($texto) && $texto !== '') Cache::put($aiKey, $texto, self::AI_TTL);
        }

        $ai = is_string($texto) && $texto !== '';
        if (! $ai) $texto = $this->plantilla($data);

        return response()->json([
            'generado_en'     => Carbon::now()->toIso8601String(),
            'ai'              => $ai,
            'periodo'         => $data['periodo'],
            'resumen'         => $texto,
            'kpis'            => $data['kpis'],
            'segmentos'       => $data['segmentos'],
            'ciclo_recompra'  => $data['ciclo_recompra'],
            'disponible'      => $data['disponible'],
        ]);
    }

    /** GET /apphub/apps/customers-repurchase/at-risk?limit=50&segment= */
    public function atRisk(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $limit   = max(10, min(200, (int) $request->query('limit', 50)));
        $segment = trim((string) $request->query('segment', ''));

        if (! $this->customersReady()) {
            return response()->json(['clientes' => [], 'total' => 0, 'disponible' => false]);
        }

        try {
            $rows = $this->rfmRows($cid);
        } catch (\Throwable $e) {
            return response()->json(['clientes' => [], 'total' => 0, 'disponible' => false]);
        }

        $cands = [];
        foreach ($rows as $r) {
            $seg = $this->segmentOf($r);
            if ($segment !== '') {
                if ($seg !== $segment) continue;
            } elseif (! $this->esFuga($r)) {
                continue;
            }
            $cands[] = ['row' => $r, 'seg' => $seg];
        }

        // Se prioriza por plata histórica: a quién duele más perder.
        usort($cands, fn ($a, $b) => (float) $b['row']->monetary <=> (float) $a['row']->monetary);
        $total = count($cands);
        $cands = array_slice($cands, 0, $limit);

        $ids = array_map(fn ($c) => (int) $c['row']->id, $cands);
        $suele = $this->productosHabituales($cid, $ids);

        $out = [];
        foreach ($cands as $c) {
            $r = $c['row'];
            $id = (int) $r->id;
            $intervalo = $this->intervaloHabitual($r);
            $recencia = (int) $r->recency;
            $out[] = [
                'id'                 => $id,
                'nombre'             => $this->nombreVisible($r->customer_name ?? null),
                'telefono'           => $this->telefonoVisible($r->phone ?? null),
                'documento'          => $this->maskDoc($r->customer_document ?? null),
                'segmento'           => $c['seg'],
                'dias_sin_comprar'   => $recencia,
                'compras'            => (int) $r->frequency,
                'total_gastado'      => round((float) $r->monetary, 2),
                'ticket_promedio'    => (int) $r->frequency > 0 ? round((float) $r->monetary / (int) $r->frequency, 2) : 0.0,
                'ultima_compra'      => $r->last_at ? Carbon::parse($r->last_at)->toDateString() : null,
                'suele_comprar_cada' => $intervalo,
                'atraso_dias'        => $intervalo !== null ? max(0, $recencia - $intervalo) : null,
                'suele_comprar'      => $suele[$id] ?? [],
                'motivo'             => $this->motivoFuga($r, $intervalo),
            ];
        }

        return response()->json([
            'clientes'   => $out,
            'total'      => $total,
            'mostrados'  => count($out),
            'segmento'   => $segment !== '' ? $segment : null,
            'disponible' => true,
            'nota'       => 'Datos personales de pacientes: úsalos solo para contactar. El documento va enmascarado.',
        ]);
    }

    /** GET /apphub/apps/customers-repurchase/repurchase-products?months=12&limit=25 */
    public function repurchaseProducts(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $months = max(3, min(36, (int) $request->query('months', 12)));
        $limit  = max(5, min(100, (int) $request->query('limit', 25)));
        $refresh = (string) $request->query('refresh', '0') === '1';

        $key = "cust_repurchase:products:{$cid}:{$months}:{$limit}";
        if ($refresh) Cache::forget($key);

        $data = Cache::get($key);
        if (! is_array($data)) {
            $data = $this->buildRepurchaseProducts($cid, $months, $limit);
            Cache::put($key, $data, self::TTL);
        }

        return response()->json($data);
    }

    /**
     * GET /apphub/apps/customers-repurchase/anonymous-profiles
     *
     * Encuentra patrones recurrentes entre tickets que no tienen customer_id
     * ni documento. No intenta adivinar un nombre: devuelve identidades
     * probabilísticas, explicables y anónimas (ANON_CUSTOMER_...).
     */
    public function anonymousProfiles(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $months  = max(3, min(36, (int) $request->query('months', 12)));
        $limit   = max(5, min(100, (int) $request->query('limit', 30)));
        $refresh = (string) $request->query('refresh', '0') === '1';
        $key = "cust_repurchase:anonymous:{$cid}:{$months}:{$limit}";
        if ($refresh) Cache::forget($key);

        $data = Cache::get($key);
        if (! is_array($data)) {
            $data = $this->buildAnonymousProfiles($cid, $months, $limit);
            Cache::put($key, $data, self::TTL);
        }

        return response()->json($data);
    }

    // ── 1) Overview: KPIs + RFM + ciclo ─────────────────────────────────────────

    private function buildOverview(int $cid, int $months): array
    {
        $desde = Carbon::now()->subMonthsNoOverflow($months)->startOfDay();
        $periodo = [
            'meses' => $months,
            'desde' => $desde->toDateString(),
            'hasta' => Carbon::now()->toDateString(),
            'etiqueta' => 'Últimos ' . $months . ' meses',
        ];

        $mostrador = $this->identificadoVsMostrador($cid, $desde);

        $vacio = [
            'periodo' => $periodo,
            'disponible' => false,
            'kpis' => array_merge([
                'clientes_con_compras'   => 0,
                'clientes_activos'       => 0,
                'clientes_nuevos'        => 0,
                'gasto_promedio_cliente' => 0.0,
                'compras_por_cliente'    => 0.0,
                'clientes_en_riesgo'     => 0,
                'valor_en_riesgo'        => 0.0,
            ], $mostrador),
            'segmentos' => [],
            'ciclo_recompra' => [
                'dias_promedio' => null,
                'dias_mediana'  => null,
                'clientes_recurrentes' => 0,
                'pct_recurrentes' => 0.0,
                'por_segmento' => [],
            ],
        ];

        if (! $this->customersReady()) return $vacio;

        try {
            $rows = $this->rfmRows($cid);
        } catch (\Throwable $e) {
            return $vacio;
        }
        if (! $rows) return $vacio;

        // ── Segmentación y agregados en una sola pasada ──
        $seg = [];
        $totalGasto = 0.0; $totalCompras = 0; $n = 0;
        $activos = 0; $nuevos = 0;
        $enRiesgo = 0; $valorRiesgo = 0.0;
        $intervalos = []; $intervalosSeg = [];
        $recurrentes = 0;

        $limiteActivo = (int) Carbon::now()->diffInDays($desde, true);

        foreach ($rows as $r) {
            $n++;
            $s = $this->segmentOf($r);
            $monto = (float) $r->monetary;
            $freq = (int) $r->frequency;

            $totalGasto += $monto;
            $totalCompras += $freq;

            if ((int) $r->recency <= $limiteActivo) $activos++;
            if ($r->first_at && (int) Carbon::parse($r->first_at)->diffInDays(Carbon::now(), true) <= self::NEW_DAYS) $nuevos++;

            if (! isset($seg[$s])) $seg[$s] = ['clientes' => 0, 'valor' => 0.0, 'compras' => 0, 'recencia' => 0];
            $seg[$s]['clientes']++;
            $seg[$s]['valor'] += $monto;
            $seg[$s]['compras'] += $freq;
            $seg[$s]['recencia'] += (int) $r->recency;

            $iv = $this->intervaloHabitual($r);
            if ($iv !== null) {
                $recurrentes++;
                $intervalos[] = $iv;
                $intervalosSeg[$s][] = $iv;
            }

            if ($this->esFuga($r)) {
                $enRiesgo++;
                $valorRiesgo += $monto;
            }
        }

        $orden = array_keys(self::SEGMENT_INFO);
        $segmentos = [];
        foreach ($orden as $name) {
            if (! isset($seg[$name])) continue;
            $s = $seg[$name];
            $info = self::SEGMENT_INFO[$name];
            $ivs = $intervalosSeg[$name] ?? [];
            $segmentos[] = [
                'segmento'         => $name,
                'icono'            => $info['icon'],
                'que_significa'    => $info['desc'],
                'clientes'         => $s['clientes'],
                'pct_clientes'     => $n > 0 ? round($s['clientes'] / $n * 100, 1) : 0.0,
                'valor'            => round($s['valor'], 2),
                'pct_valor'        => $totalGasto > 0 ? round($s['valor'] / $totalGasto * 100, 1) : 0.0,
                'ticket_promedio'  => $s['compras'] > 0 ? round($s['valor'] / $s['compras'], 2) : 0.0,
                'compras_promedio' => $s['clientes'] > 0 ? round($s['compras'] / $s['clientes'], 1) : 0.0,
                'dias_sin_comprar' => $s['clientes'] > 0 ? (int) round($s['recencia'] / $s['clientes']) : 0,
                'dias_recompra'    => $ivs ? (int) round(array_sum($ivs) / count($ivs)) : null,
                'accion'           => $this->accionSegmento($name),
            ];
        }

        sort($intervalos);
        $cnt = count($intervalos);

        $porSegmento = [];
        foreach ($segmentos as $s) {
            if ($s['dias_recompra'] === null) continue;
            $porSegmento[] = [
                'segmento' => $s['segmento'],
                'dias'     => $s['dias_recompra'],
                'clientes' => $s['clientes'],
            ];
        }

        $kpis = array_merge([
            'clientes_con_compras'   => $n,
            'clientes_activos'       => $activos,
            'clientes_nuevos'        => $nuevos,
            'gasto_promedio_cliente' => $n > 0 ? round($totalGasto / $n, 2) : 0.0,
            'compras_por_cliente'    => $n > 0 ? round($totalCompras / $n, 1) : 0.0,
            'valor_total_clientes'   => round($totalGasto, 2),
            'clientes_en_riesgo'     => $enRiesgo,
            'valor_en_riesgo'        => round($valorRiesgo, 2),
        ], $mostrador);

        return [
            'periodo'    => $periodo,
            'disponible' => true,
            'kpis'       => $kpis,
            'segmentos'  => $segmentos,
            'ciclo_recompra' => [
                'dias_promedio'        => $cnt > 0 ? (int) round(array_sum($intervalos) / $cnt) : null,
                'dias_mediana'         => $cnt > 0 ? (int) round($intervalos[intdiv($cnt, 2)]) : null,
                'clientes_recurrentes' => $recurrentes,
                'pct_recurrentes'      => $n > 0 ? round($recurrentes / $n * 100, 1) : 0.0,
                'por_segmento'         => $porSegmento,
            ],
        ];
    }

    /**
     * Base RFM por cliente, resuelta en SQL (nunca se traen 62k filas crudas de
     * ventas a PHP). Los quintiles salen de NTILE(5) de PostgreSQL; la R se
     * invierte (menos días sin comprar = mejor puntaje).
     */
    private function rfmRows(int $cid): array
    {
        $hasPhone = Schema::hasColumn('customers', 'phone');
        $hasDoc   = Schema::hasColumn('customers', 'customer_document');

        $phoneSel = $hasPhone ? 'c.phone' : 'NULL::text AS phone';
        $docSel   = $hasDoc ? 'c.customer_document' : 'NULL::text AS customer_document';

        // Se agrega desde sales (fuente de verdad) en vez de confiar en los
        // contadores desnormalizados de customers, que pueden quedar viejos.
        $sql = "
            WITH base AS (
                SELECT s.customer_id AS id,
                       COUNT(*)                AS frequency,
                       COALESCE(SUM(s.total),0) AS monetary,
                       MIN(s.created_at)       AS first_at,
                       MAX(s.created_at)       AS last_at
                FROM sales s
                WHERE s.company_id = ?
                  AND s.customer_id IS NOT NULL
                  AND {$this->notVoid('s')}
                GROUP BY s.customer_id
            ),
            calc AS (
                SELECT b.*,
                       GREATEST(0, (CURRENT_DATE - b.last_at::date))::int  AS recency,
                       GREATEST(0, (b.last_at::date - b.first_at::date))::int AS span_days
                FROM base b
            )
            SELECT k.id, k.frequency, k.monetary, k.first_at, k.last_at, k.recency, k.span_days,
                   NTILE(5) OVER (ORDER BY k.recency DESC)   AS r_raw,
                   NTILE(5) OVER (ORDER BY k.frequency ASC)  AS f_score,
                   NTILE(5) OVER (ORDER BY k.monetary ASC)   AS m_score,
                   c.customer_name, {$phoneSel}, {$docSel}
            FROM calc k
            LEFT JOIN customers c ON c.id = k.id AND c.company_id = ?
        ";

        $rows = DB::select($sql, [$cid, $cid]);
        foreach ($rows as $r) {
            $r->r_score = (int) $r->r_raw; // NTILE por recency DESC ya deja 5 = más reciente
        }
        return $rows;
    }

    /**
     * Traducción del trío R/F/M a un segmento con nombre entendible.
     * El orden importa: se evalúa de lo mejor a lo peor y "Nuevo" gana sobre
     * "Prometedor" cuando el cliente recién apareció.
     */
    private function segmentOf($r): string
    {
        $R = (int) ($r->r_score ?? 3);
        $F = (int) ($r->f_score ?? 3);
        $M = (int) ($r->m_score ?? 3);
        $fm = max($F, $M);

        $esNuevo = (int) $r->frequency <= 1
            && $r->first_at
            && (int) Carbon::parse($r->first_at)->diffInDays(Carbon::now(), true) <= self::NEW_DAYS;

        if ($esNuevo) return 'Nuevos';

        if ($R >= 4 && $fm >= 4) return 'Campeones';
        if ($R >= 3 && $F >= 4)  return 'Leales';
        if ($R >= 4 && $fm >= 2) return 'Prometedores';
        if ($R == 3 && $fm >= 3) return 'Leales';
        if ($R <= 2 && $fm >= 4) return 'En riesgo';
        if ($R <= 2 && $fm >= 2) return 'Dormidos';
        if ($R == 3) return 'Prometedores';
        return 'Perdidos';
    }

    /** Cada cuántos días suele comprar ESE cliente (null si compró una sola vez). */
    private function intervaloHabitual($r): ?int
    {
        $f = (int) $r->frequency;
        $span = (int) ($r->span_days ?? 0);
        if ($f < 2 || $span <= 0) return null;
        return max(1, (int) round($span / ($f - 1)));
    }

    /** Se pasó de su propio ritmo: lleva más días sin venir de los que acostumbra. */
    private function esFuga($r): bool
    {
        $recencia = (int) $r->recency;
        $iv = $this->intervaloHabitual($r);
        if ($iv === null) {
            // Compró una sola vez: se le da un plazo fijo antes de darlo por frío.
            return (int) $r->frequency >= 1 && $recencia > self::ONE_SHOT_DAYS && $recencia <= 730;
        }
        return $recencia > $iv * self::RISK_FACTOR && $recencia <= 730;
    }

    private function motivoFuga($r, ?int $iv): string
    {
        $recencia = (int) $r->recency;
        if ($iv === null) {
            return 'Compró una sola vez hace ' . $recencia . ' días y no volvió.';
        }
        return 'Suele comprar cada ' . $iv . ' días y ya lleva ' . $recencia . ' sin venir.';
    }

    private function accionSegmento(string $name): string
    {
        $map = [
            'Campeones'    => 'Dales trato preferente: avísales primero de promociones y confirma que no les falte su medicación.',
            'Leales'       => 'Premia la constancia: descuento por recompra o delivery sin costo.',
            'Prometedores' => 'Empújalos a la segunda o tercera compra con un cupón de vuelta.',
            'Nuevos'       => 'Contáctalos a los pocos días: la segunda compra define si se quedan.',
            'En riesgo'    => 'Llámalos esta semana. Son los que más plata dejaban y ya se están yendo.',
            'Dormidos'     => 'Campaña de reactivación por WhatsApp con una oferta concreta.',
            'Perdidos'     => 'No gastes esfuerzo uno por uno: inclúyelos solo en campañas masivas baratas.',
        ];
        return $map[$name] ?? '';
    }

    // ── 2) Identificados vs. mostrador anónimo ──────────────────────────────────

    /** Las ventas sin customer_id son mostrador anónimo: se cuentan aparte. */
    private function identificadoVsMostrador(int $cid, Carbon $desde): array
    {
        $vacio = [
            'venta_total'            => 0.0,
            'venta_identificada'     => 0.0,
            'venta_mostrador'        => 0.0,
            'pct_venta_identificada' => 0.0,
            'tickets'                => 0,
            'tickets_identificados'  => 0,
            'ticket_promedio'        => 0.0,
            'ticket_identificado'    => 0.0,
            'ticket_mostrador'       => 0.0,
        ];

        try {
            $r = DB::selectOne(
                "SELECT COALESCE(SUM(s.total),0) AS total,
                        COUNT(*) AS tickets,
                        COALESCE(SUM(s.total) FILTER (WHERE s.customer_id IS NOT NULL),0) AS ident,
                        COUNT(*) FILTER (WHERE s.customer_id IS NOT NULL) AS tickets_ident
                 FROM sales s
                 WHERE s.company_id = ? AND s.created_at >= ? AND {$this->notVoid('s')}",
                [$cid, $desde]
            );
        } catch (\Throwable $e) {
            return $vacio;
        }

        $total  = (float) ($r->total ?? 0);
        $ident  = (float) ($r->ident ?? 0);
        $tk     = (int) ($r->tickets ?? 0);
        $tkId   = (int) ($r->tickets_ident ?? 0);
        $mostr  = max(0.0, $total - $ident);
        $tkMost = max(0, $tk - $tkId);

        return [
            'venta_total'            => round($total, 2),
            'venta_identificada'     => round($ident, 2),
            'venta_mostrador'        => round($mostr, 2),
            'pct_venta_identificada' => $total > 0 ? round($ident / $total * 100, 1) : 0.0,
            'tickets'                => $tk,
            'tickets_identificados'  => $tkId,
            'ticket_promedio'        => $tk > 0 ? round($total / $tk, 2) : 0.0,
            'ticket_identificado'    => $tkId > 0 ? round($ident / $tkId, 2) : 0.0,
            'ticket_mostrador'       => $tkMost > 0 ? round($mostr / $tkMost, 2) : 0.0,
        ];
    }

    // ── 3) Perfiles probabilísticos de compradores anónimos ───────────────────

    /**
     * Agrupa tickets anónimos con un grafo de similitud. El cálculo está
     * acotado a 4,000 tickets recientes para que una importación histórica no
     * bloquee la API. Los productos frecuentes pesan menos (IDF), por lo que
     * "Panadol" solo nunca alcanza para crear un perfil.
     */
    private function buildAnonymousProfiles(int $cid, int $months, int $limit): array
    {
        $periodo = [
            'meses' => $months,
            'desde' => Carbon::now()->subMonthsNoOverflow($months)->startOfDay()->toDateString(),
            'hasta' => Carbon::now()->toDateString(),
        ];
        $vacio = [
            'disponible' => false,
            'periodo' => $periodo,
            'perfiles' => [],
            'perfiles_detectados' => 0,
            'tickets_analizados' => 0,
            'tickets_agrupados' => 0,
            'tickets_sin_patron' => 0,
            'nota' => 'Un perfil anónimo representa un patrón de compra repetido, no una persona identificada. Su confianza todavía no es una probabilidad calibrada.',
        ];

        if (! Schema::hasTable('sales') || ! Schema::hasTable('sale_items')) return $vacio;

        $desde = Carbon::parse($periodo['desde']);
        $hasCustomerId = Schema::hasColumn('sales', 'customer_id');
        $hasDocument = Schema::hasColumn('sales', 'customer_document');
        $hasTerminal = Schema::hasColumn('sales', 'terminal_code');

        $anon = $hasCustomerId ? 's.customer_id IS NULL' : 'TRUE';
        $doc = $hasDocument ? "NULLIF(TRIM(COALESCE(s.customer_document, '')), '') IS NULL" : 'TRUE';
        $terminal = $hasTerminal ? 's.terminal_code' : 'NULL::text';

        try {
            $rows = DB::select(
                "SELECT s.id, s.number, s.created_at, COALESCE(s.total,0) AS total,
                        COALESCE(NULLIF(TRIM(s.payment_method),''),'(sin dato)') AS payment_method,
                        {$terminal} AS terminal_code
                 FROM sales s
                 WHERE s.company_id = ? AND {$anon} AND {$doc}
                   AND s.created_at >= ? AND {$this->notVoid('s')}
                 ORDER BY s.created_at, s.id
                 LIMIT 4000",
                [$cid, $desde]
            );
        } catch (\Throwable $e) {
            return $vacio;
        }

        if (! $rows) return $vacio;

        $saleIds = array_map(fn ($r) => (int) $r->id, $rows);
        try {
            $itemRows = DB::table('sale_items as si')
                ->leftJoin('products as p', 'p.id', '=', 'si.product_id')
                ->whereIn('si.sale_id', $saleIds)
                ->selectRaw("si.sale_id, si.product_id,
                    COALESCE(NULLIF(MAX(p.name),''), NULLIF(MAX(si.product_name),''), 'Producto') AS product_name,
                    COALESCE(SUM(si.qty),0) AS qty")
                ->groupBy('si.sale_id', 'si.product_id')
                ->get();
        } catch (\Throwable $e) {
            return $vacio;
        }

        $itemsBySale = [];
        foreach ($itemRows as $item) {
            $name = trim((string) ($item->product_name ?? 'Producto'));
            if (! $this->anonymousProductIsUseful($name)) continue;
            $key = $this->anonymousProductKey($item->product_id, $name);
            $itemsBySale[(int) $item->sale_id][$key] = [
                'name' => $name,
                'qty' => max(0.01, (float) ($item->qty ?? 1)),
            ];
        }

        $tickets = [];
        foreach ($rows as $row) {
            $items = $itemsBySale[(int) $row->id] ?? [];
            if (! $items) continue; // un ticket sin detalle no tiene huella.
            $tickets[] = [
                'id' => (int) $row->id,
                'number' => (string) ($row->number ?? $row->id),
                'created_at' => (string) $row->created_at,
                'total' => round((float) $row->total, 2),
                'payment_method' => $this->anonymousNormalize((string) $row->payment_method),
                'terminal_code' => trim((string) ($row->terminal_code ?? '')),
                'items' => $items,
            ];
        }

        $n = count($tickets);
        $vacio['tickets_analizados'] = $n;
        if ($n < 2) return $vacio;

        // Frecuencia por ticket, no por unidades: repetir 10 cajas no debe
        // hacer que un producto parezca diez veces más identificador.
        $productFrequency = [];
        foreach ($tickets as $ticket) {
            foreach (array_keys($ticket['items']) as $product) {
                $productFrequency[$product] = ($productFrequency[$product] ?? 0) + 1;
            }
        }
        $idf = [];
        foreach ($productFrequency as $product => $frequency) {
            $idf[$product] = log(($n + 1) / ($frequency + 1)) + 1;
        }

        // Solo se comparan tickets que comparten algún producto. Se ignoran
        // postings demasiado populares para evitar una explosión combinatoria.
        $postings = [];
        foreach ($tickets as $index => $ticket) {
            foreach (array_keys($ticket['items']) as $product) {
                $postings[$product][] = $index;
            }
        }
        $candidatePairs = [];
        foreach ($postings as $product => $members) {
            $maxPosting = min(260, max(18, (int) ceil($n * 0.18)));
            if (count($members) > $maxPosting) continue;
            for ($a = 0, $len = count($members); $a < $len; $a++) {
                for ($b = $a + 1; $b < $len; $b++) {
                    $i = $members[$a]; $j = $members[$b];
                    $candidatePairs["{$i}:{$j}"] = [$i, $j];
                }
            }
        }

        $edges = [];
        foreach ($candidatePairs as [$i, $j]) {
            $evidence = $this->anonymousPairEvidence($tickets[$i], $tickets[$j], $idf, $productFrequency);
            if ($evidence !== null) $edges[] = ['a' => $i, 'b' => $j, 'e' => $evidence];
        }

        $parent = range(0, $n - 1);
        $find = function (int $x) use (&$parent, &$find): int {
            while ($parent[$x] !== $x) {
                $parent[$x] = $parent[$parent[$x]];
                $x = $parent[$x];
            }
            return $x;
        };
        foreach ($edges as $edge) {
            $a = $find($edge['a']); $b = $find($edge['b']);
            if ($a !== $b) $parent[$b] = $a;
        }

        $groups = [];
        for ($i = 0; $i < $n; $i++) $groups[$find($i)][] = $i;
        $groupEdges = [];
        foreach ($edges as $edge) {
            $root = $find($edge['a']);
            $groupEdges[$root][] = $edge['e'];
        }

        $profiles = [];
        $groupedTickets = 0;
        foreach ($groups as $root => $indexes) {
            if (count($indexes) < 2) continue;
            usort($indexes, fn ($a, $b) => strcmp($tickets[$a]['created_at'], $tickets[$b]['created_at']));
            $groupedTickets += count($indexes);
            $edgesForGroup = $groupEdges[$root] ?? [];
            $profile = $this->anonymousProfileFromGroup($tickets, $indexes, $edgesForGroup, $productFrequency);
            if ($profile) $profiles[] = $profile;
        }

        usort($profiles, fn ($a, $b) => $b['confidence_score'] <=> $a['confidence_score']);
        $detected = count($profiles);
        $profiles = array_slice($profiles, 0, $limit);

        return [
            'disponible' => true,
            'periodo' => $periodo,
            'perfiles' => array_values($profiles),
            'perfiles_detectados' => $detected,
            'tickets_analizados' => $n,
            'tickets_agrupados' => $groupedTickets,
            'tickets_sin_patron' => max(0, $n - $groupedTickets),
            'nota' => 'Estos perfiles son patrones probabilísticos, no personas identificadas. La confianza combina canasta, ritmo, importe, horario y contexto de caja; no equivale a conocer el documento del comprador.',
        ];
    }

    private function anonymousProductKey($id, string $name): string
    {
        if ($id !== null && $id !== '') return 'id:' . (int) $id;
        return 'name:' . $this->anonymousNormalize($name);
    }

    private function anonymousNormalize(string $value): string
    {
        $value = function_exists('mb_strtolower') ? mb_strtolower(trim($value), 'UTF-8') : strtolower(trim($value));
        return preg_replace('/\s+/', ' ', $value) ?: '';
    }

    private function anonymousProductIsUseful(string $name): bool
    {
        $n = $this->anonymousNormalize($name);
        if ($n === '' || $n === 'producto') return false;
        return ! preg_match('/^(servicio|delivery|copia|impresion)\b|retiro de yape|recarga de celular/i', $n);
    }

    /** Evidencia de un par de tickets; null significa "no unir". */
    private function anonymousPairEvidence(array $a, array $b, array $idf, array $frequency): ?array
    {
        $gap = abs((int) Carbon::parse($a['created_at'])->diffInHours(Carbon::parse($b['created_at']), true) / 24);
        if ($gap < 0.25 || $gap > 240) return null;

        $keys = array_unique(array_merge(array_keys($a['items']), array_keys($b['items'])));
        $intersection = 0.0; $union = 0.0; $shared = 0; $rareShared = 0; $sharedNames = [];
        foreach ($keys as $key) {
            $qa = (float) ($a['items'][$key]['qty'] ?? 0);
            $qb = (float) ($b['items'][$key]['qty'] ?? 0);
            $weight = (float) ($idf[$key] ?? 1.0);
            $union += $weight * max($qa, $qb, 1);
            if ($qa > 0 && $qb > 0) {
                $intersection += $weight * min($qa, $qb) / max($qa, $qb, 1);
                $shared++;
                if (($frequency[$key] ?? 0) <= 3) $rareShared++;
                $sharedNames[] = $a['items'][$key]['name'] ?? $b['items'][$key]['name'];
            }
        }
        $basket = $union > 0 ? $intersection / $union : 0.0;
        // Un producto popular no basta. Una coincidencia rara sí puede bastar
        // cuando también coincide el importe, el horario y la canasta.
        if ($shared < 2 && ! ($rareShared > 0 && $basket >= 0.52)) return null;
        if ($basket < 0.30) return null;

        $avgTotal = max(10.0, ($a['total'] + $b['total']) / 2);
        $amount = max(0.0, min(1.0, 1 - abs($a['total'] - $b['total']) / ($avgTotal * 0.75)));
        $ha = (float) Carbon::parse($a['created_at'])->format('G') + ((int) Carbon::parse($a['created_at'])->format('i') / 60);
        $hb = (float) Carbon::parse($b['created_at'])->format('G') + ((int) Carbon::parse($b['created_at'])->format('i') / 60);
        $hourGap = min(abs($ha - $hb), 24 - abs($ha - $hb));
        $time = max(0.0, 1 - $hourGap / 8);
        $weekday = Carbon::parse($a['created_at'])->format('N') === Carbon::parse($b['created_at'])->format('N') ? 1.0 : 0.35;
        $terminal = $a['terminal_code'] !== '' && $b['terminal_code'] !== ''
            ? ($a['terminal_code'] === $b['terminal_code'] ? 1.0 : 0.25) : 0.5;
        $payment = $a['payment_method'] === $b['payment_method'] ? 1.0 : 0.35;
        $basketBonus = $shared >= 3 ? 0.06 : 0.0;
        $score = min(0.99, 0.52 * $basket + 0.16 * $amount + 0.10 * $time
            + 0.07 * $weekday + 0.05 * $terminal + 0.04 * $payment + $basketBonus);
        if ($score < 0.62) return null;

        return [
            'score' => $score,
            'basket' => $basket,
            'amount' => $amount,
            'time' => $time,
            'weekday' => $weekday,
            'terminal' => $terminal,
            'payment' => $payment,
            'shared' => $shared,
            'rare_shared' => $rareShared,
            'shared_names' => array_values(array_unique($sharedNames)),
            'gap' => $gap,
        ];
    }

    private function anonymousProfileFromGroup(array $tickets, array $indexes, array $edges, array $frequency): ?array
    {
        $first = $tickets[$indexes[0]]; $last = $tickets[$indexes[count($indexes) - 1]];
        $gaps = [];
        for ($i = 1; $i < count($indexes); $i++) {
            $gaps[] = (int) Carbon::parse($tickets[$indexes[$i - 1]]['created_at'])
                ->diffInHours(Carbon::parse($tickets[$indexes[$i]]['created_at']), true) / 24;
        }
        $interval = $gaps ? array_sum($gaps) / count($gaps) : null;
        $std = 0.0;
        if (count($gaps) > 1 && $interval > 0) {
            $std = sqrt(array_sum(array_map(fn ($v) => ($v - $interval) ** 2, $gaps)) / count($gaps));
        }
        $regularity = $interval ? max(0.0, min(1.0, 1 - ($std / $interval))) : 0.55;
        $avgEdge = $edges ? array_sum(array_column($edges, 'score')) / count($edges) : 0.62;
        $avgBasket = $edges ? array_sum(array_column($edges, 'basket')) / count($edges) : 0.35;
        $confidence = max(0.55, min(0.98, 0.45 * $avgEdge + 0.35 * $avgBasket + 0.20 * $regularity));

        $productCounts = [];
        foreach ($indexes as $index) {
            foreach ($tickets[$index]['items'] as $key => $item) {
                if (! isset($productCounts[$key])) $productCounts[$key] = ['name' => $item['name'], 'tickets' => 0];
                $productCounts[$key]['tickets']++;
            }
        }
        uasort($productCounts, fn ($a, $b) => $b['tickets'] <=> $a['tickets']);
        $products = [];
        foreach (array_slice($productCounts, 0, 6, true) as $product) {
            $products[] = ['nombre' => $product['name'], 'tickets' => $product['tickets'], 'pct_tickets' => round($product['tickets'] / count($indexes) * 100, 1)];
        }

        $totals = array_map(fn ($index) => $tickets[$index]['total'], $indexes);
        $avgTotal = $totals ? array_sum($totals) / count($totals) : 0.0;
        $hours = array_map(fn ($index) => (int) Carbon::parse($tickets[$index]['created_at'])->format('G'), $indexes);
        $commonHour = $hours ? array_keys(array_count_values($hours), max(array_count_values($hours)))[0] : null;
        $sameTerminal = 0; $terminalPairs = 0;
        foreach ($edges as $edge) {
            // La razón se presenta solo si ambos tickets traían terminal.
            if (($edge['terminal'] ?? 0) > 0.99) $sameTerminal++;
            if (($edge['terminal'] ?? 0) > 0) $terminalPairs++;
        }

        $reasons = [];
        if ($products) {
            $names = array_slice(array_column($products, 'nombre'), 0, 3);
            $reasons[] = 'Repite ' . implode(' + ', $names) . ' en ' . count($indexes) . ' tickets.';
        }
        if ($interval !== null) $reasons[] = 'Ritmo estimado cada ' . (int) round($interval) . ' días; regularidad ' . (int) round($regularity * 100) . '%.';
        $reasons[] = 'Ticket promedio S/ ' . number_format($avgTotal, 2, '.', ',') . '.';
        if ($commonHour !== null) $reasons[] = 'Suele comprar cerca de las ' . str_pad((string) $commonHour, 2, '0', STR_PAD_LEFT) . ':00.';
        if ($sameTerminal > 0 && $terminalPairs > 0) $reasons[] = 'Coincide en la misma caja en ' . $sameTerminal . ' comparaciones.';

       $id = 'ANON_CUSTOMER_' . str_pad((string) $first['id'], 6, '0', STR_PAD_LEFT);
        $nextPurchase = $interval !== null
            ? Carbon::parse($last['created_at'])->addDays((int) round($interval))->toDateString()
            : null;
       return [
            'next_purchase_estimate' => $nextPurchase,
            'id' => $id,
            'confidence_score' => round($confidence, 3),
            'confidence_pct' => (int) round($confidence * 100),
            'confidence_label' => $confidence >= 0.82 ? 'ALTA' : ($confidence >= 0.68 ? 'MEDIA' : 'EXPLORATORIA'),
            'tickets_count' => count($indexes),
            'total_spent' => round(array_sum($totals), 2),
            'avg_ticket' => round($avgTotal, 2),
            'first_purchase' => Carbon::parse($first['created_at'])->toDateString(),
            'last_purchase' => Carbon::parse($last['created_at'])->toDateString(),
            'average_interval_days' => $interval !== null ? (int) round($interval) : null,
            'interval_min_days' => $gaps ? (int) round(min($gaps)) : null,
            'interval_max_days' => $gaps ? (int) round(max($gaps)) : null,
            'regularity_pct' => (int) round($regularity * 100),
            'products' => $products,
            'reasons' => $reasons,
            'tickets' => array_map(fn ($index) => [
                'id' => $tickets[$index]['id'],
                'number' => $tickets[$index]['number'],
                'fecha' => Carbon::parse($tickets[$index]['created_at'])->toDateString(),
                'total' => $tickets[$index]['total'],
                'productos' => array_values(array_map(fn ($item) => $item['name'], $tickets[$index]['items'])),
            ], array_slice($indexes, -20)),
        ];
    }

    // ── 4) Productos con recompra predecible ────────────────────────────────────

    /**
     * Un producto "de recompra predecible" es el que varios clientes distintos
     * vuelven a comprar y con un ritmo parecido. El intervalo sale de LAG():
     * la diferencia en días entre compras consecutivas del MISMO cliente sobre
     * el MISMO producto.
     */
    private function buildRepurchaseProducts(int $cid, int $months, int $limit): array
    {
        $desde = Carbon::now()->subMonthsNoOverflow($months)->startOfDay();
        $vacio = ['productos' => [], 'periodo' => ['meses' => $months], 'disponible' => false];

        if (! Schema::hasTable('sale_items') || ! Schema::hasTable('products')) return $vacio;

        $sql = "
            WITH compras AS (
                SELECT si.product_id, s.customer_id, s.created_at::date AS d
                FROM sale_items si
                JOIN sales s ON s.id = si.sale_id
                WHERE si.company_id = ?
                  AND s.company_id = ?
                  AND s.customer_id IS NOT NULL
                  AND s.created_at >= ?
                  AND {$this->notVoid('s')}
                GROUP BY si.product_id, s.customer_id, s.created_at::date
            ),
            gaps AS (
                SELECT product_id, customer_id,
                       (d - LAG(d) OVER (PARTITION BY product_id, customer_id ORDER BY d))::int AS gap
                FROM compras
            ),
            agg AS (
                SELECT g.product_id,
                       COUNT(*) AS recompras,
                       COUNT(DISTINCT g.customer_id) AS clientes,
                       AVG(g.gap) AS dias_prom,
                       STDDEV_POP(g.gap) AS dias_desv,
                       MIN(g.gap) AS dias_min,
                       MAX(g.gap) AS dias_max
                FROM gaps g
                WHERE g.gap IS NOT NULL AND g.gap BETWEEN 3 AND 400
                GROUP BY g.product_id
            )
            SELECT a.*, p.name AS producto, COALESCE(p.price,0) AS precio
            FROM agg a
            JOIN products p ON p.id = a.product_id AND p.company_id = ?
            WHERE a.clientes >= 3
              AND {$this->notService('p')}
            ORDER BY a.clientes DESC, a.recompras DESC
            LIMIT " . (int) $limit . "
        ";

        try {
            $rows = DB::select($sql, [$cid, $cid, $desde, $cid]);
        } catch (\Throwable $e) {
            return $vacio;
        }

        $out = [];
        foreach ($rows as $r) {
            $prom = (float) ($r->dias_prom ?? 0);
            $desv = (float) ($r->dias_desv ?? 0);
            // Regularidad: cuanto menos varía el intervalo, más predecible es.
            $cv = $prom > 0 ? $desv / $prom : 1.0;
            $regularidad = max(0, min(100, (int) round((1 - $cv) * 100)));
            $out[] = [
                'producto_id'   => (int) $r->product_id,
                'producto'      => $r->producto,
                'clientes'      => (int) $r->clientes,
                'recompras'     => (int) $r->recompras,
                'dias_promedio' => (int) round($prom),
                'dias_min'      => (int) $r->dias_min,
                'dias_max'      => (int) $r->dias_max,
                'regularidad'   => $regularidad,
                'predecible'    => $regularidad >= 45,
                'precio'        => round((float) $r->precio, 2),
                'sugerencia'    => 'Recordatorio a los ' . max(1, (int) round($prom * 0.85)) . ' días de la última compra.',
            ];
        }

        // Primero los más predecibles: son los que sirven para recordatorios.
        usort($out, function ($a, $b) {
            $ka = $a['regularidad'] * log(1 + $a['clientes']);
            $kb = $b['regularidad'] * log(1 + $b['clientes']);
            return $kb <=> $ka;
        });

        return [
            'productos'  => $out,
            'periodo'    => ['meses' => $months, 'desde' => $desde->toDateString()],
            'disponible' => true,
            'nota'       => 'Se mide sobre clientes identificados: cada cuántos días la MISMA persona vuelve a llevar el mismo producto.',
        ];
    }

    // ── 4) Utilidades ───────────────────────────────────────────────────────────

    /** ¿Existe la base de clientes con lo mínimo para calcular RFM? */
    private function customersReady(): bool
    {
        return Schema::hasTable('customers')
            && Schema::hasTable('sales')
            && Schema::hasColumn('sales', 'customer_id');
    }

    /** Qué solía llevar cada cliente (top 3), para dar tema de conversación. */
    private function productosHabituales(int $cid, array $ids): array
    {
        if (! $ids || ! Schema::hasTable('sale_items')) return [];

        $ph = implode(',', array_fill(0, count($ids), '?'));
        $bind = array_merge([$cid, $cid], $ids, [$cid]);

        $sql = "
            WITH t AS (
                SELECT s.customer_id AS cid, si.product_id,
                       COALESCE(MAX(p.name), MAX(si.product_name)) AS producto,
                       SUM(si.qty) AS qty,
                       ROW_NUMBER() OVER (PARTITION BY s.customer_id ORDER BY SUM(si.qty) DESC) AS rn
                FROM sale_items si
                JOIN sales s ON s.id = si.sale_id
                LEFT JOIN products p ON p.id = si.product_id AND p.company_id = ?
                WHERE si.company_id = ?
                  AND s.customer_id IN ({$ph})
                  AND {$this->notVoid('s')}
                  AND s.company_id = ?
                GROUP BY s.customer_id, si.product_id
            )
            SELECT cid, producto, qty FROM t WHERE rn <= 3
        ";

        try {
            $rows = DB::select($sql, $bind);
        } catch (\Throwable $e) {
            return [];
        }

        $out = [];
        foreach ($rows as $r) {
            $out[(int) $r->cid][] = (string) ($r->producto ?? 'Producto');
        }
        return $out;
    }

    /**
     * PRIVACIDAD: el documento nunca sale completo. Se dejan los últimos 4
     * dígitos (suficiente para que el boticario reconozca al paciente en su
     * propio sistema) y el resto va en asteriscos.
     */
    private function maskDoc($doc): ?string
    {
        $doc = trim((string) ($doc ?? ''));
        if ($doc === '') return null;
        $len = mb_strlen($doc);
        if ($len <= 4) return str_repeat('*', $len);
        return str_repeat('*', $len - 4) . mb_substr($doc, -4);
    }

    private function nombreVisible($nombre): string
    {
        $nombre = trim((string) ($nombre ?? ''));
        return $nombre !== '' ? $nombre : 'Cliente sin nombre registrado';
    }

    private function telefonoVisible($tel): ?string
    {
        $tel = trim((string) ($tel ?? ''));
        return $tel !== '' ? $tel : null;
    }

    // ── Redacción de respaldo (sin IA) ──────────────────────────────────────────

    /** Mismo mensaje, escrito con plantillas sobre los MISMOS números. */
    private function plantilla(array $d): string
    {
        $s = fn ($v) => 'S/ ' . number_format((float) $v, 2);
        $k = $d['kpis'];
        $p = [];

        if (! $d['disponible'] || $k['clientes_con_compras'] === 0) {
            return 'Todavía no hay clientes identificados con compras registradas. Empieza pidiendo el nombre o el documento en el mostrador: sin eso no se puede saber quién vuelve y quién se va.';
        }

        $p[] = 'Tienes ' . number_format($k['clientes_con_compras']) . ' clientes con compras registradas; '
            . number_format($k['clientes_activos']) . ' compraron dentro del periodo. '
            . 'Cada uno ha gastado en promedio ' . $s($k['gasto_promedio_cliente'])
            . ' en ' . $k['compras_por_cliente'] . ' compras.';

        $p[] = 'El ' . $k['pct_venta_identificada'] . '% de tu venta viene de clientes identificados; el resto ('
            . $s($k['venta_mostrador']) . ') es mostrador anónimo, plata de la que no sabes quién es ni si volverá.';

        $ciclo = $d['ciclo_recompra']['dias_promedio'];
        if ($ciclo) {
            $p[] = 'Quien vuelve, vuelve cada ' . $ciclo . ' días en promedio ('
                . $d['ciclo_recompra']['pct_recurrentes'] . '% de tus clientes ha comprado más de una vez).';
        }

        if ($k['clientes_en_riesgo'] > 0) {
            $p[] = 'Ojo: ' . number_format($k['clientes_en_riesgo']) . ' clientes ya pasaron su ritmo habitual de recompra y suman '
                . $s($k['valor_en_riesgo']) . ' de compras históricas. Ahí es donde conviene llamar primero.';
        }

        if (! empty($d['segmentos'])) {
            $top = $d['segmentos'];
            usort($top, fn ($a, $b) => $b['valor'] <=> $a['valor']);
            $t = $top[0];
            $p[] = 'El grupo que más plata representa es "' . $t['segmento'] . '" con ' . number_format($t['clientes'])
                . ' clientes y ' . $s($t['valor']) . ' (' . $t['pct_valor'] . '% del valor total).';
        }

        return implode(' ', $p);
    }
}
