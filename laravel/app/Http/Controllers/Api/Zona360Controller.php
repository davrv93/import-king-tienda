<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Zona 360 — jugadas accionables que cruzan las 4 fuentes ya ingeridas por el
 * hub (ventas/stock POS, precios DIGEMID, IPRESS RENIPRESS, denuncias PNP).
 *
 * Principios (validados con investigación jul-2026):
 *  - La unidad es la JUGADA: decisión + evidencia + monto en soles. Los
 *    gráficos solo existen como evidencia de una jugada.
 *  - Guardarraíl de datos (patrón Lightspeed): sin historia suficiente
 *    (≥21 días de venta) una jugada no se emite — nunca se inventa una cifra.
 *  - Cero datos duplicados: esta app NO re-consulta fuentes externas; lee las
 *    tablas que GeoMarket/Datos Oficiales/Precios ya llenaron.
 *  - La IA (GeminiNarrator: flash-lite → gemma fallback, como está seteado)
 *    SOLO redacta sobre el JSON calculado; si falla, hay redacción de respaldo.
 */
class Zona360Controller extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG = 'zona-360';
    private const APP_NAME = 'Zona 360';
    /** La ubicación/los datos oficiales viven en la app de GeoMarket Google. */
    private const GEO_SLUG = 'geomarket-google';

    private const HIST_MIN_DAYS = 21;   // guardarraíl: mínimo de historia de venta
    private const LEAD_DAYS = 7;        // reposición típica del proveedor
    private const PRECIO_ZONA_M = 2000; // m — "tu zona" para comparar precios

    // ── Endpoints ─────────────────────────────────────────────────────────────

    public function health()
    {
        return response()->json(['ok' => true, 'app' => self::SLUG]);
    }

    /** Payload completo de la portada: score, tiles y feed de jugadas. */
    public function pulso(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $fresh = $request->boolean('fresh');
        // v12: distrito/provincia salen del pin de GeoMarket (saveLocation los
        // guarda y limpia ESTE key al cambiar la dirección — mantener versión
        // en sincronía con GeoMarketGoogleController::saveLocation).
        $key = "z360:pulso:v16:{$cid}";
        if ($fresh) Cache::forget($key);

        $payload = Cache::remember($key, 3600, function () use ($cid) {
            $loc = $this->geoLocation($cid);
            $ipress = $this->ipressContext($cid, $loc);
            $crime = $this->crimeContext($cid);
            $precio = $this->precioContext($cid, $loc, $ipress['distrito'] ?? null);
            $quiebres = $this->quiebreContext($cid);
            $horario = $this->horarioContext($cid, $crime);
            $rivales = $this->competenciaContext($cid, $loc, $ipress['distrito'] ?? null);
            $morbilidad = $this->morbilidadContext($loc, $ipress);
            $morbilidad['cobertura'] = $this->coberturaMorbilidad($cid, $morbilidad);

            $jugadas = $this->buildJugadas($cid, $loc, $ipress, $crime, $precio, $quiebres, $horario, $rivales);
            if ($jc = $this->jugadaCobertura($morbilidad)) {
                $jugadas[] = $jc;
            }
            $score = $this->buildScore($ipress, $crime, $precio, $quiebres, $rivales);
            $tiles = [
                'margen_dormido' => $precio['margen_dormido'] ?? 0,
                'margen_dormido_n' => count($precio['bajo_mediana'] ?? []),
                'tiene_import_digemid' => $precio['tiene_import'] ?? false,
                'tiene_match_digemid' => $precio['tiene_match'] ?? false,
                'digemid_filas' => $precio['import_filas'] ?? 0,
                'rivales_tiene_geo' => $rivales['tiene_geo'] ?? false,
                'venta_en_riesgo' => array_sum(array_map(fn($q) => $q['monto'], $quiebres)),
                'venta_en_riesgo_n' => count($quiebres),
                'recetadores_500m' => $ipress['n_500'] ?? 0,
                'recetadores_distrito' => $ipress['n_total'] ?? 0,
                'distrito' => $ipress['distrito'] ?? null,
                'recetadores_top' => array_slice($ipress['cerca'] ?? [], 0, 4),
                'rivales_1km' => $rivales['n_1km'] ?? 0,
                'rivales_top' => array_slice($rivales['cerca'] ?? [], 0, 12),
                'recetadores_all' => $ipress['cerca'] ?? [],
                'roi_mes' => $this->roiMes($cid),
                // Historial REAL por mes (tabla zona360_jugadas) — nada inventado:
                // el primer mes de uso muestra una sola barra y crece con el tiempo.
                'roi_historial' => $this->roiHistorial($cid),
            ];
            $geography = [
                'center' => $loc ? ['lat' => $loc['lat'], 'lng' => $loc['lng'], 'address' => $loc['address'] ?? ''] : null,
                'recetadores' => array_slice($ipress['cerca'] ?? [], 0, 10),
                'rivales' => array_slice($rivales['cerca'] ?? [], 0, 10),
                'risk' => [
                    'total_1km' => (int) ($crime['total_1km'] ?? 0),
                    'level' => $this->riskLevel((int) ($crime['total_1km'] ?? 0)),
                    'radius' => $this->riskRadius((int) ($crime['total_1km'] ?? 0)),
                ],
            ];

            return [
                'location' => $loc,
                'score' => $score,
                'tiles' => $tiles,
                'geography' => $geography,
                'morbilidad' => $morbilidad,
                // Reporte de desabastecimiento: TUS quiebres (lista completa) +
                // productos tuyos que casi nadie más reporta cerca (escasez),
                // cada uno con QUIÉNES lo tienen cerca (nombres + distancia).
                'desabastecimiento' => $this->desabastecimientoDetallado($cid, $loc, $ipress['distrito'] ?? null, $quiebres),
                // Detalle de cada tile (regla: ningún número sin su lista a un clic).
                'tiles_detalle' => [
                    'margen' => array_map(fn($i) => array_diff_key($i, ['tabla' => 1]), $precio['bajo_mediana'] ?? []),
                    'recibo' => $this->reciboItems($cid),
                ],
                'jugadas' => $jugadas,
                'fuentes' => [
                    'ipress' => ($ipress['n_total'] ?? 0) > 0,
                    'crimen' => $crime !== null,
                    'precios' => ($precio['n_comparables'] ?? 0) > 0,
                    'ventas' => ($quiebres !== [] || ($horario['tiene_ventas'] ?? false)),
                ],
                'generated_at' => now()->toIso8601String(),
            ];
        });

        // Estados de jugadas y lectura IA se resuelven FUERA del caché del
        // payload: el estado cambia al instante y la IA tiene su propio TTL.
        $payload['jugadas'] = $this->applyEstados($cid, $payload['jugadas']);
        $payload['ai'] = $this->lecturaSemanal($cid, $payload);

        return response()->json($payload);
    }

    /** Acepta/pospone/descarta una jugada (el ROI del "recibo" sale de aquí). */
    public function jugadaEstado(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $jkey = trim((string) $request->input('key'));
        $estado = (string) $request->input('estado');
        if ($jkey === '' || ! in_array($estado, ['aceptada', 'pospuesta', 'descartada', 'pendiente'], true)) {
            return response()->json(['message' => 'Jugada o estado inválido.'], 422);
        }
        $monto = max(0, (float) $request->input('monto', 0));
        $titulo = mb_substr((string) $request->input('titulo', ''), 0, 140);
        $cat = mb_substr((string) $request->input('categoria', ''), 0, 24);

        $row = [
            'company_id' => $cid,
            'jkey' => mb_substr($jkey, 0, 80),
            'categoria' => $cat,
            'titulo' => $titulo,
            'monto' => $monto,
            'estado' => $estado,
            'decided_at' => now(),
            'updated_at' => now(),
        ];
        try {
            if (Schema::hasTable('zona360_jugadas')) {
                DB::table('zona360_jugadas')->updateOrInsert(
                    ['company_id' => $cid, 'jkey' => $row['jkey']],
                    $row + ['created_at' => now()]
                );
            }
        } catch (\Throwable $e) {
            Log::warning('Zona360 jugadaEstado: ' . $e->getMessage());
        }
        // Respaldo en cache (también cubre el caso sin tabla aún migrada).
        Cache::put("z360:jug:{$cid}:" . $row['jkey'], $row, 60 * 86400);
        $idx = Cache::get("z360:jugidx:{$cid}", []);
        if (! in_array($row['jkey'], $idx, true)) {
            $idx[] = $row['jkey'];
            Cache::put("z360:jugidx:{$cid}", $idx, 60 * 86400);
        }

        return response()->json(['message' => 'Jugada ' . $estado . '.', 'key' => $row['jkey'], 'estado' => $estado]);
    }

    // ── Contextos por fuente (todos tolerantes a datos ausentes) ──────────────

    /** Ubicación guardada por GeoMarket Google (misma fuente, cero duplicado). */
    private function geoLocation(int $cid): ?array
    {
        try {
            $settings = DB::table('core_app_installations')
                ->where('company_id', $cid)->where('app_slug', self::GEO_SLUG)->value('settings');
            $s = json_decode((string) ($settings ?: '{}'), true) ?: [];
            if (empty($s['lat']) || empty($s['lng'])) return null;
            return [
                'lat' => (float) $s['lat'],
                'lng' => (float) $s['lng'],
                'address' => (string) ($s['address'] ?? ''),
                // Guardados por GeoMarket::saveLocation al fijar el pin: son la
                // fuente de verdad territorial (no el último sync RENIPRESS).
                'distrito' => ($s['distrito'] ?? '') !== '' ? (string) $s['distrito'] : null,
                'provincia' => ($s['provincia'] ?? '') !== '' ? (string) $s['provincia'] : null,
            ];
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** IPRESS oficiales sincronizadas (RENIPRESS, dataset 'ipress'). */
    private function ipressContext(int $cid, ?array $loc = null): array
    {
        $out = ['n_total' => 0, 'n_500' => 0, 'cerca' => [], 'distrito' => null];
        try {
            if (! Schema::hasTable('geomarket_records')) return $out;
            $rows = DB::table('geomarket_records')
                ->where('company_id', $cid)->where('dataset', 'ipress')
                ->orderBy('distance')->limit(400)
                ->get(['name', 'category', 'distance', 'distrito', 'estado', 'lat', 'lng']);
            $out['n_total'] = $rows->count();
            $out['distrito'] = optional($rows->first())->distrito;
            // Sin sync RENIPRESS previo (empresa nueva, demo, otro entorno): el
            // distrito se deriva del PIN contra la tabla nacional — el informe
            // y la expansión no deben depender de un paso manual en otra app.
            if (empty($out['distrito']) && $loc && Schema::hasTable('renipress_establecimientos')) {
                $cerca = DB::table('renipress_establecimientos')
                    ->whereNotNull('lat')
                    ->whereBetween('lat', [$loc['lat'] - 0.05, $loc['lat'] + 0.05])
                    ->whereBetween('lng', [$loc['lng'] - 0.05, $loc['lng'] + 0.05])
                    ->selectRaw('distrito, ((lat - ?)^2 + (lng - ?)^2) AS d2', [$loc['lat'], $loc['lng']])
                    ->orderBy('d2')->limit(1)->first();
                if ($cerca) $out['distrito'] = $cerca->distrito;
            }
            $cerca = $rows->filter(fn($r) => (int) $r->distance <= 500)->values();
            $out['n_500'] = $cerca->count();
            $out['cerca'] = $cerca->map(fn($r) => [
                'name' => $r->name,
                'distance' => (int) $r->distance,
                'category' => $r->category,
                'lat' => $r->lat !== null ? (float) $r->lat : null,
                'lng' => $r->lng !== null ? (float) $r->lng : null,
            ])->all();
        } catch (\Throwable $e) {
            Log::warning('Zona360 ipressContext: ' . $e->getMessage());
        }
        return $out;
    }

    /** Denuncias PNP del punto (dataset 'crime_point'). */
    private function crimeContext(int $cid): ?array
    {
        try {
            if (! Schema::hasTable('geomarket_records')) return null;
            $row = DB::table('geomarket_records')
                ->where('company_id', $cid)->where('dataset', 'crime_point')
                ->orderByDesc('synced_at')->first(['metric', 'meta']);
            if (! $row) return null;
            $meta = is_string($row->meta) ? (json_decode($row->meta, true) ?: []) : (array) ($row->meta ?? []);
            return [
                'total_1km' => (int) $row->metric,
                'por_turno' => $meta['por_turno'] ?? [],
                'por_materia' => $meta['por_materia'] ?? [],
            ];
        } catch (\Throwable $e) {
            return null;
        }
    }

    /**
     * Posición de precio vs la zona (Observatorio DIGEMID, match 'alta').
     * Patrón Priceva/Prisync: métrica (posición) → evento → acción (jugada).
     */
    private function precioContext(int $cid, ?array $loc = null, ?string $distritoPin = null): array
    {
        $out = [
            'n_comparables' => 0,
            'bajo_mediana' => [],
            'sobre_mediana' => [],
            'margen_dormido' => 0.0,
            'distrito' => null,
            'tiene_import' => false,
            'import_filas' => 0,
            'tiene_match' => false
        ];
        try {
            // OJO semántica: el import CRUDO del observatorio (lo que el usuario
            // "importó por miles") vive en digemid_precio_detalle; market_prices
            // es el RESULTADO del emparejamiento producto propio ↔ observatorio.
            // Confundirlos hizo decir "importa DIGEMID" a quien ya importó 961k filas.
            if (Schema::hasTable('digemid_precio_detalle')) {
                $out['import_filas'] = (int) DB::table('digemid_precio_detalle')->where('company_id', $cid)->count();
                $out['tiene_import'] = $out['import_filas'] > 0;
            }
            // El emparejamiento NO llena market_prices (tabla difunta — ver nota
            // en MarketPricesController): marca product_id + match_confianza
            // DIRECTO en digemid_precio_detalle. Se lee de ahí, como el reporte.
            $out['tiene_match'] = $out['tiene_import'] && DB::table('digemid_precio_detalle')
                ->where('company_id', $cid)->whereNotNull('product_id')->limit(1)->exists();
            if (! $out['tiene_match']) return $out;
            // TODO por UNIDAD y con ÁMBITO GEOGRÁFICO (regla del usuario: la
            // evidencia debe ser de SU zona, no de Huacho). Jerarquía: boticas
            // geocodificadas a ≤2 km → si un producto no junta 3 ahí, su
            // distrito → si tampoco, ese producto NO genera jugada (mejor vacío).
            // Solo match ALTA: la media mezcla presentaciones de productos
            // distintos ("comparar contra un producto que no es el mismo sería
            // peor que no comparar" — doctrina del propio reporte).
            $unit = $this->exprPrecioUnidad('mp');
            $codsZona = $this->codEstabCerca($cid, $loc, self::PRECIO_ZONA_M);
            $distNorm = $this->distritoNorm($distritoPin);
            $out['ambitos'] = ['zona_boticas' => count($codsZona), 'distrito' => $distritoPin];

            $consulta = function (string $filtroGeo, array $bindsGeo, array $excluirIds) use ($cid, $unit) {
                $noIds = $excluirIds ? 'AND p.id NOT IN (' . implode(',', array_map('intval', $excluirIds)) . ')' : '';
                return DB::select("
                    SELECT p.id, p.name, p.price::numeric AS price,
                           p.presentation, p.presentation_modes,
                           PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY {$unit}) AS mediana,
                           COUNT(DISTINCT mp.cod_estab) AS n_boticas
                      FROM digemid_precio_detalle mp
                      JOIN products p ON p.id = mp.product_id
                     WHERE mp.company_id = ? AND p.company_id = ?
                       AND mp.product_id IS NOT NULL AND mp.match_confianza = 'alta'
                       AND {$unit} > 0 {$filtroGeo} {$noIds}
                     GROUP BY p.id
                    HAVING COUNT(DISTINCT mp.cod_estab) >= 3
                ", array_merge([$cid, $cid], $bindsGeo));
            };

            $lotes = [];
            if (count($codsZona) >= 3) {
                $ph = implode(',', array_fill(0, count($codsZona), '?'));
                $lotes[] = ['rows' => $consulta("AND mp.cod_estab IN ({$ph})", $codsZona, []),
                    'ambito' => 'zona', 'label' => 'tu zona (≤2 km)'];
            }
            if ($distNorm !== null) {
                $ya = array_map(fn($l) => array_map(fn($r) => (int) $r->id, $l['rows']), $lotes);
                $lotes[] = ['rows' => $consulta('AND ' . $this->exprDistritoNorm('mp') . ' = ?', [$distNorm], array_merge([], ...$ya)),
                    'ambito' => 'distrito', 'label' => 'tu distrito (' . mb_convert_case((string) $distritoPin, MB_CASE_TITLE) . ')'];
            }

            $todos = array_merge([], ...array_map(fn($l) => $l['rows'], $lotes));
            $ventas = $this->unidadesMes($cid, array_map(fn($r) => (int) $r->id, $todos));
            foreach ($lotes as $lote) {
                foreach ($lote['rows'] as $r) {
                    $mediana = (float) $r->mediana;
                    if ($mediana <= 0) continue;
                    [$miU, $fuente] = $this->precioUnidadDe($r->presentation_modes ?? null, $r->presentation ?? null, (float) $r->price);
                    if ($miU === null || $miU <= 0) continue;
                    // Guardarraíl de presentación: base asumida + brecha de otro
                    // orden de magnitud = caja-contra-unidad → excluido.
                    $ratio = $miU / $mediana;
                    if (($fuente === 'asumido' && ($ratio < 0.4 || $ratio > 2.5)) || $ratio < 0.125 || $ratio > 8) {
                        $out['presentacion_dudosa'] = ($out['presentacion_dudosa'] ?? 0) + 1;
                        continue;
                    }
                    $out['n_comparables']++;
                    $gapPct = round(($miU - $mediana) / $mediana * 100);
                    $um = $ventas[(int) $r->id] ?? 0.0;
                    $item = [
                        'product_id' => (int) $r->id,
                        'name' => $r->name,
                        'price' => round($miU, 2),           // por UNIDAD
                        'precio_catalogo' => round((float) $r->price, 2),
                        'fuente_unidad' => $fuente,          // unidad|modo|texto|asumido
                        'mediana' => round($mediana, 2),     // por UNIDAD, del ámbito
                        'gap_pct' => $gapPct,
                        'n_boticas' => (int) $r->n_boticas,
                        'match' => 'alta',
                        'ambito' => $lote['ambito'],
                        'ambito_label' => $lote['label'],
                        'unidades_mes' => round($um, 1),
                        'monto_mes' => round(max(0, $mediana - $miU) * $um, 2),
                    ];
                    if ($miU < $mediana * 0.90) $out['bajo_mediana'][] = $item;
                    elseif ($miU > $mediana * 1.10) $out['sobre_mediana'][] = $item;
                }
            }
            $out['distrito'] = $distritoPin;
            usort($out['bajo_mediana'], fn($a, $b) => $b['monto_mes'] <=> $a['monto_mes']);
            usort($out['sobre_mediana'], fn($a, $b) => $b['gap_pct'] <=> $a['gap_pct']);
            $out['bajo_mediana'] = array_slice($out['bajo_mediana'], 0, 12);
            $out['sobre_mediana'] = array_slice($out['sobre_mediana'], 0, 6);
            $out['margen_dormido'] = round(array_sum(array_map(fn($i) => $i['monto_mes'], $out['bajo_mediana'])), 2);
            // La evidencia (tabla de posiciones) se calcula AQUÍ, en el MISMO
            // ámbito del item, solo para los que pueden volverse jugada.
            foreach (array_slice(array_keys($out['bajo_mediana']), 0, 3) as $k) {
                $out['bajo_mediana'][$k]['tabla'] = $this->tablaPrecios($cid, $out['bajo_mediana'][$k], $codsZona, $distNorm);
            }
            if ($out['sobre_mediana']) {
                $out['sobre_mediana'][0]['tabla'] = $this->tablaPrecios($cid, $out['sobre_mediana'][0], $codsZona, $distNorm);
            }
        } catch (\Throwable $e) {
            Log::warning('Zona360 precioContext: ' . $e->getMessage());
        }
        return $out;
    }

    /** Códigos de establecimiento geocodificados a ≤$radioM del pin (excluye la propia). */
    private function codEstabCerca(int $cid, ?array $loc, int $radioM): array
    {
        if (! $loc) return [];
        try {
            if (! Schema::hasTable('digemid_establecimiento_geo')) return [];
            $out = [];
            foreach (DB::table('digemid_establecimiento_geo')
                ->where('company_id', $cid)->where('estado', 'ok')
                ->whereNotNull('lat')->whereNotNull('lng')
                ->get(['cod_estab', 'lat', 'lng']) as $r) {
                $d = $this->haversine($loc['lat'], $loc['lng'], (float) $r->lat, (float) $r->lng);
                if ($d >= 15 && $d <= $radioM) $out[] = (string) $r->cod_estab;
            }
            return array_values(array_unique($out));
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** MAYÚSCULAS sin tildes para casar el distrito del pin con el de DIGEMID. */
    private function distritoNorm(?string $s): ?string
    {
        if ($s === null || trim($s) === '') return null;
        return strtr(mb_strtoupper(trim($s)), ['Á' => 'A', 'É' => 'E', 'Í' => 'I', 'Ó' => 'O', 'Ú' => 'U', 'Ü' => 'U', 'Ñ' => 'N']);
    }

    /** Expresión SQL del distrito normalizado de una fila del observatorio. */
    private function exprDistritoNorm(string $a = 'mp'): string
    {
        $p = $a !== '' ? $a . '.' : '';
        return "translate(upper(COALESCE({$p}distrito,'')), 'ÁÉÍÓÚÜÑ', 'AEIOUUN')";
    }

    /**
     * Boticas rivales georreferenciadas (Precios de Mercado las geocodificó en
     * digemid_establecimiento_geo). Solo precisión confiable — un APPROXIMATE
     * pondría veinte boticas en el mismo punto — y a ≤15 m se asume que es la
     * propia botica y se excluye.
     */
    private function competenciaContext(int $cid, ?array $loc, ?string $distritoPin = null): array
    {
        $out = ['n_1km' => 0, 'cerca' => [], 'tiene_geo' => false];
        if (! $loc) return $out;
        try {
            if (! Schema::hasTable('digemid_establecimiento_geo')) return $out;
            $rows = DB::table('digemid_establecimiento_geo')
                ->where('company_id', $cid)->where('estado', 'ok')
                ->whereNotNull('lat')->whereNotNull('lng')
                ->whereIn('precision', ['ROOFTOP', 'RANGE_INTERPOLATED', 'GEOMETRIC_CENTER'])
                ->get([
                    'cod_estab',
                    'nombre',
                    'distrito',
                    'precision',
                    'lat',
                    'lng',
                    ...(Schema::hasColumn('digemid_establecimiento_geo', 'es_competencia') ? ['es_competencia'] : [])
                ]);
            $out['tiene_geo'] = $rows->isNotEmpty();
            $distNorm = $this->distritoNorm($distritoPin);
            $cerca = [];
            $vistos = [];
            foreach ($rows as $r) {
                $d = (int) round($this->haversine($loc['lat'], $loc['lng'], (float) $r->lat, (float) $r->lng));
                if ($d < 15 || $d > 1500) continue;   // <15 m ≈ tu propia botica
                // Sanidad distrital: una botica REGISTRADA en otro distrito que
                // "aparece" al lado del pin suele ser un geocode fallido (misma
                // calle en dos distritos → cayó en el equivocado). Solo pasa si
                // su precisión es de dirección exacta (borde real de distrito).
                $rDist = $this->distritoNorm((string) ($r->distrito ?? ''));
                if ($distNorm !== null && $rDist !== null && $rDist !== $distNorm
                    && ! in_array((string) $r->precision, ['ROOFTOP', 'RANGE_INTERPOLATED'], true)) {
                    continue;
                }
                // Dedup: mismo nombre en la MISMA coordenada = registro doble.
                $k = mb_strtoupper(trim((string) $r->nombre)) . '|' . round((float) $r->lat, 4) . '|' . round((float) $r->lng, 4);
                if (isset($vistos[$k])) continue;
                $vistos[$k] = true;
                $cerca[] = [
                    'nombre' => (string) $r->nombre,
                    'distance' => $d,
                    'distrito' => (string) ($r->distrito ?? ''),
                    'marcada' => (bool) ($r->es_competencia ?? false),
                    'lat' => $r->lat !== null ? (float) $r->lat : null,
                    'lng' => $r->lng !== null ? (float) $r->lng : null,
                ];
            }
            // Marcadas como competencia primero; luego por cercanía.
            usort($cerca, fn($a, $b) => [$b['marcada'], $a['distance']] <=> [$a['marcada'], $b['distance']]);
            $out['n_1km'] = count(array_filter($cerca, fn($c) => $c['distance'] <= 1000));
            $out['cerca'] = array_slice($cerca, 0, 12);
        } catch (\Throwable $e) {
            Log::warning('Zona360 competenciaContext: ' . $e->getMessage());
        }
        return $out;
    }

    private function haversine(float $lat1, float $lng1, float $lat2, float $lng2): float
    {
        $r = 6371000;
        $dLat = deg2rad($lat2 - $lat1);
        $dLng = deg2rad($lng2 - $lng1);
        $a = sin($dLat / 2) ** 2 + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * sin($dLng / 2) ** 2;
        return 2 * $r * asin(min(1, sqrt($a)));
    }

    private function morbilidadContext(?array $loc, array $ipress): array
    {
        $out = ['distrito' => null, 'ubigeo' => null, 'top' => [], 'edad' => null];
        try {
            // El distrito manda el del PIN de GeoMarket (dirección guardada por
            // el usuario); el del sync RENIPRESS es solo fallback — puede ser
            // de una ubicación anterior.
            $distrito = trim((string) ($loc['distrito'] ?? ''));
            if ($distrito === '') {
                $distrito = trim((string) ($ipress['distrito'] ?? ''));
            }
            if ($distrito === '') {
                return $out;
            }
            $ubigeoRow = DB::table('salud_ubigeo')
                ->where('distrito', 'ilike', $distrito)
                ->orWhere('distrito', 'ilike', '%' . $distrito . '%')
                ->first(['id', 'codigo_ubigeo', 'distrito', 'provincia', 'departamento']);

            // La data por edad (REUNIS) matchea por NOMBRE, no depende de que
            // exista la data mensual por ubigeo — cada bloque cae por su lado.
            $out['edad'] = $this->morbilidadEdad(
                $distrito,
                ($loc['provincia'] ?? null) ?: ($ubigeoRow->provincia ?? null)
            );

            if (! $ubigeoRow) {
                $out['distrito'] = $out['edad']['distrito'] ?? $distrito;
                return $out;
            }
            $out['distrito'] = $ubigeoRow->distrito;
            $out['ubigeo'] = $ubigeoRow->codigo_ubigeo;

            $anio = (int) DB::table('salud_morbilidad_distrito')->max('anio');
            if ($anio <= 0) return $out;

            $rows = DB::select(<<<SQL
                SELECT c.codigo, c.descripcion, SUM(m.atenciones) AS atenciones
                FROM salud_morbilidad_distrito m
                JOIN salud_cie c ON c.id = m.cie_id
                WHERE m.anio = ? AND m.ubigeo_residencia_id = ?
                GROUP BY c.codigo, c.descripcion
                ORDER BY atenciones DESC
                LIMIT 6
            SQL, [$anio, $ubigeoRow->id]);

            $out['top'] = array_map(fn($r) => [
                'codigo' => (string) $r->codigo,
                'descripcion' => (string) $r->descripcion,
                'atenciones' => (int) $r->atenciones,
            ], $rows);
        } catch (\Throwable $e) {
            Log::warning('Zona360 morbilidadContext: ' . $e->getMessage());
        }
        return $out;
    }

    /**
     * Morbilidad por ETAPA DE VIDA del distrito (scraping REUNIS/HISMINSA).
     *
     * Los nombres de distrito se repiten entre provincias (San Luis está en
     * Lima y en Cañete): si hay provincia conocida se usa; si no, se prefiere
     * provincia LIMA (metropolitana) y en último caso la de más casos — la
     * provincia elegida SIEMPRE viaja en la respuesta para que se vea cuál es.
     */
    private function morbilidadEdad(string $distrito, ?string $provincia): ?array
    {
        $anio = (int) DB::table('salud_morbilidad_edad')->where('distrito', 'ilike', $distrito)->max('anio');
        if ($anio <= 0) return null;

        $provs = DB::table('salud_morbilidad_edad')
            ->where('anio', $anio)
            ->where('distrito', 'ilike', $distrito)
            ->groupBy('provincia', 'distrito')
            ->orderByDesc(DB::raw('SUM(casos)'))
            ->get(['provincia', 'distrito', DB::raw('SUM(casos) AS casos')]);
        if ($provs->isEmpty()) return null;

        $match = null;
        if ($provincia) {
            $match = $provs->first(fn($p) => mb_strtoupper($p->provincia) === mb_strtoupper($provincia));
        }
        $match = $match
            ?? $provs->first(fn($p) => mb_strtoupper($p->provincia) === 'LIMA')
            ?? $provs->first();

        $base = DB::table('salud_morbilidad_edad')
            ->where('anio', $anio)
            ->where('provincia', $match->provincia)
            ->where('distrito', $match->distrito);

        $total = (int) (clone $base)->sum('casos');
        if ($total <= 0) return null;

        $etapas = [];
        foreach ((clone $base)->groupBy('etapa_vida')
            ->orderBy('etapa_vida')
            ->get(['etapa_vida', DB::raw('SUM(casos) AS casos')]) as $e) {
            $top = (clone $base)->where('etapa_vida', $e->etapa_vida)
                ->orderByDesc('casos')
                ->limit(3)
                ->get(['codigo_cie', 'descripcion_cie', 'casos']);
            $etapas[] = [
                'etapa' => (string) $e->etapa_vida,
                'casos' => (int) $e->casos,
                'pct' => round($e->casos * 100 / $total, 1),
                'top' => $top->map(fn($t) => [
                    'codigo' => (string) $t->codigo_cie,
                    'descripcion' => (string) $t->descripcion_cie,
                    'casos' => (int) $t->casos,
                ])->all(),
            ];
        }

        // Top de categorías del distrito sumando todas las edades: es la
        // lista contra la que se evalúa la cobertura del inventario.
        $topCat = (clone $base)->groupBy('codigo_cie', 'descripcion_cie')
            ->orderByDesc(DB::raw('SUM(casos)'))
            ->limit(8)
            ->get(['codigo_cie', 'descripcion_cie', DB::raw('SUM(casos) AS casos')])
            ->map(fn($t) => [
                'codigo' => (string) $t->codigo_cie,
                'descripcion' => (string) $t->descripcion_cie,
                'casos' => (int) $t->casos,
            ])->all();

        return [
            'anio' => $anio,
            'distrito' => (string) $match->distrito,
            'provincia' => (string) $match->provincia,
            'total' => $total,
            'etapas' => $etapas,
            'top_categorias' => $topCat,
            'fuente' => 'REUNIS-HISMINSA',
        ];
    }

    /**
     * Cobertura del inventario frente a las enfermedades top del distrito.
     *
     * Gemini SOLO clasifica el cruce (enfermedad ↔ productos que YA existen en
     * el inventario): los productos que devuelva se filtran contra la lista
     * real — si alucina un nombre, se descarta (regla: nada inventado). Los
     * "faltantes" sí son sugerencias de la IA y van etiquetados como tales.
     */
    private function coberturaMorbilidad(int $cid, array $morbilidad): ?array
    {
        $enfermedades = array_slice(
            $morbilidad['edad']['top_categorias'] ?? ($morbilidad['top'] ?? []),
            0, 6
        );
        if ($enfermedades === [] || (string) env('GEMINI_API_KEY', '') === '') {
            return null;
        }

        // El cache va POR DISTRITO: si el usuario mueve su pin en GeoMarket, la
        // cobertura de la zona nueva se genera sola (el key viejo simplemente
        // deja de usarse).
        $distritoRef = mb_strtolower(
            ($morbilidad['edad']['provincia'] ?? '') . '/' . ($morbilidad['edad']['distrito'] ?? ($morbilidad['distrito'] ?? ''))
        );
        try {
            return Cache::remember(
                'z360:cobmorb:v3:' . $cid . ':' . md5($distritoRef),
                24 * 3600,
                fn () => $this->evaluarCobertura($cid, $enfermedades)
            );
        } catch (\Throwable $e) {
            Log::warning('Zona360 coberturaMorbilidad: ' . $e->getMessage());
            return null;
        }
    }

    /**
     * Endpoint bajo demanda: evalúa UNA enfermedad contra el inventario (el
     * "❓" del detalle de morbilidad). Cache 24h por empresa+código CIE.
     */
    public function coberturaEnfermedad(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $codigo = mb_strtoupper(trim((string) $request->input('codigo', '')));
        $descripcion = mb_substr(trim((string) $request->input('descripcion', '')), 0, 150);
        if (! preg_match('/^[A-Z][0-9]{2}(\.[0-9A-Z]{1,2})?$/', $codigo)) {
            return response()->json(['ok' => false, 'message' => 'Código CIE inválido.'], 422);
        }
        if ((string) env('GEMINI_API_KEY', '') === '') {
            return response()->json(['ok' => false, 'message' => 'IA no configurada.']);
        }

        try {
            $res = Cache::remember(
                "z360:cobenf:v2:{$cid}:{$codigo}",
                24 * 3600,
                fn () => $this->evaluarCobertura($cid, [['codigo' => $codigo, 'descripcion' => $descripcion, 'casos' => 0]])
            );
            $item = $res['items'][0] ?? null;
            if (! $item) {
                return response()->json(['ok' => false, 'message' => 'La IA no pudo evaluar esta enfermedad; intenta de nuevo.']);
            }
            return response()->json(['ok' => true, 'item' => $item, 'generado_por' => $res['generado_por'] ?? null]);
        } catch (\Throwable $e) {
            Log::warning('Zona360 coberturaEnfermedad: ' . $e->getMessage());
            return response()->json(['ok' => false, 'message' => 'No se pudo evaluar ahora.']);
        }
    }

    /** Núcleo compartido: cruza N enfermedades contra el inventario con Gemini. */
    private function evaluarCobertura(int $cid, array $enfermedades): ?array
    {
        // Stock como lo calcula el PUNTO DE VENTA: la verdad son los LOTES
        // (qty_available = lo ingresado menos lo vendido, solo calidad
        // aprobada); products.stock es un espejo que puede quedar desfasado.
        // Mismo patrón canónico que Eule/ExecutiveDashboard.
        if (Schema::hasTable('product_lots')) {
            $productos = DB::select("
                SELECT p.name
                FROM products p
                JOIN (
                    SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                    FROM product_lots
                    WHERE quality_status IS NULL OR quality_status = 'aprobado'
                    GROUP BY product_id
                ) ls ON ls.product_id = p.id
                WHERE p.company_id = ? AND ls.lots_stock > 0 AND {$this->notService('p')}
                ORDER BY p.name
                LIMIT 250
            ", [$cid]);
        } else {
            $productos = DB::select("
                SELECT p.name
                FROM products p
                WHERE p.company_id = ? AND COALESCE(p.stock,0) > 0 AND {$this->notService('p')}
                ORDER BY p.name
                LIMIT 250
            ", [$cid]);
        }
        $nombres = array_values(array_unique(array_map(
            fn($p) => mb_substr(trim((string) $p->name), 0, 60),
            $productos
        )));
        if ($nombres === []) return null;

        $prompt = "Eres químico farmacéutico de una botica peruana. "
            . "INVENTARIO (productos con stock, nombres reales):\n" . implode("\n", $nombres)
            . "\n\nENFERMEDADES (top del distrito, CIE-10):\n"
            . implode("\n", array_map(fn($e) => $e['codigo'] . ' ' . $e['descripcion'], $enfermedades))
            . "\n\nPara CADA enfermedad indica qué productos del INVENTARIO sirven para tratarla o aliviar sus síntomas "
            . "(usa los nombres EXACTOS de la lista, no inventes), y hasta 3 medicamentos genéricos que faltarían. "
            . "Responde SOLO un JSON válido, sin markdown: "
            . '[{"codigo":"...","cobertura":"buena|parcial|nula","productos":["..."],"faltantes":["..."]}]';

        $raw = $this->geminiJson($prompt);
        if (! is_array($raw)) return null;

        $porCodigo = [];
        foreach ($raw as $r) {
            if (isset($r['codigo'])) $porCodigo[strtoupper(trim($r['codigo']))] = $r;
        }
        $lookup = [];
        foreach ($nombres as $n) $lookup[mb_strtolower($n)] = $n;

        $items = [];
        foreach ($enfermedades as $e) {
            $r = $porCodigo[strtoupper($e['codigo'])] ?? null;
            // Solo productos que EXISTEN en el inventario real.
            $prods = [];
            foreach ((array) ($r['productos'] ?? []) as $p) {
                $k = mb_strtolower(mb_substr(trim((string) $p), 0, 60));
                if (isset($lookup[$k])) $prods[] = $lookup[$k];
            }
            $cob = in_array($r['cobertura'] ?? '', ['buena', 'parcial', 'nula'], true)
                ? $r['cobertura']
                : ($prods !== [] ? 'parcial' : 'nula');
            if ($prods === [] && $cob === 'buena') $cob = 'nula';
            $items[] = [
                'codigo' => $e['codigo'],
                'descripcion' => $e['descripcion'],
                'casos' => (int) ($e['casos'] ?? ($e['atenciones'] ?? 0)),
                'cobertura' => $cob,
                'productos' => array_slice(array_values(array_unique($prods)), 0, 6),
                'faltantes' => array_slice(array_map(
                    fn($f) => mb_substr(trim((string) $f), 0, 60),
                    (array) ($r['faltantes'] ?? [])
                ), 0, 3),
            ];
        }

        $nulas = count(array_filter($items, fn($i) => $i['cobertura'] === 'nula'));
        $parciales = count(array_filter($items, fn($i) => $i['cobertura'] === 'parcial'));
        return [
            'items' => $items,
            'sin_cobertura' => $nulas,
            'parciales' => $parciales,
            'inventario_evaluado' => count($nombres),
            'generado_por' => 'IA (Gemini) sobre tu inventario real',
        ];
    }

    /**
     * Jugada de cobertura: enfermedades top del distrito para las que el
     * inventario no tiene (o tiene a medias) con qué responder. Sin monto —
     * no hay base real para estimarlo (nada inventado).
     */
    private function jugadaCobertura(array $morbilidad): ?array
    {
        $cob = $morbilidad['cobertura'] ?? null;
        if (! $cob || ($cob['sin_cobertura'] + $cob['parciales']) === 0) {
            return null;
        }
        $peores = array_values(array_filter($cob['items'], fn($i) => $i['cobertura'] !== 'buena'));
        $nombres = implode(', ', array_map(fn($i) => $i['codigo'], array_slice($peores, 0, 3)));
        $distrito = $morbilidad['edad']['distrito'] ?? ($morbilidad['distrito'] ?? 'tu distrito');

        return $this->jugada(
            'cobertura-morbilidad',
            'surtido',
            $cob['sin_cobertura'] > 0 ? 'serious' : 'warning',
            '🩺',
            "Surte para lo que enferma {$distrito}",
            "De las enfermedades top de tu zona, {$cob['sin_cobertura']} no tienen respuesta en tu inventario y {$cob['parciales']} solo parcial ({$nombres}…). La evidencia trae el detalle y qué genéricos faltan.",
            null,
            null,
            [
                'tipo' => 'morbilidad',
                'distrito' => $distrito,
                'anio' => $morbilidad['edad']['anio'] ?? null,
                'etapas' => $morbilidad['edad']['etapas'] ?? [],
                'cobertura' => $cob,
            ],
            ['Revisar faltantes', 'Pedir a tu droguería']
        );
    }

    /** Llama a Gemini esperando JSON puro (tolera fences ```json). */
    private function geminiJson(string $prompt): ?array
    {
        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey === '') return null;
        $model = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $fallbackModel = env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it');
        $text = $this->geminiCall($model, $apiKey, $prompt, 1400)
            ?? $this->geminiCall($fallbackModel, $apiKey, $prompt, 1400);
        if (! $text) {
            $fk = (string) env('GEMINI_API_KEY_FALLBACK', '');
            if ($fk !== '') {
                $text = $this->geminiCall($model, $fk, $prompt, 1400);
            }
        }
        if (! $text) return null;
        $clean = trim(preg_replace('/^```(?:json)?|```$/m', '', trim($text)));
        $start = strpos($clean, '[');
        $end = strrpos($clean, ']');
        if ($start === false || $end === false || $end <= $start) return null;
        $json = json_decode(substr($clean, $start, $end - $start + 1), true);
        return is_array($json) ? $json : null;
    }

    private function riskLevel(int $total): string
    {
        if ($total >= 2500) return 'critical';
        if ($total >= 1200) return 'serious';
        if ($total >= 500) return 'warning';
        return 'good';
    }

    private function riskRadius(int $total): int
    {
        if ($total >= 2500) return 1400;
        if ($total >= 1200) return 1000;
        if ($total >= 500) return 700;
        return 400;
    }

    /**
     * Expresión SQL del precio POR UNIDAD de una fila del observatorio.
     * PORTADA de MarketPricesController::exprPrecioUnidad() — mantener en
     * sincronía (candidata a Concern compartido). precio2 = unitario reportado;
     * si falta, precio1/fracciones; solo al final precio1 tal cual.
     */
    private function exprPrecioUnidad(string $a = 'mp'): string
    {
        $p = $a !== '' ? $a . '.' : '';
        return "COALESCE({$p}precio2,
                         {$p}precio1 / NULLIF(NULLIF(regexp_replace(COALESCE({$p}datos_adicionales->>'fracciones',''), '[^0-9]', '', 'g'), '')::numeric, 0),
                         {$p}precio1)";
    }

    /**
     * Precio POR UNIDAD de un producto propio, con su origen.
     * PORTADA de MarketPricesController::precioUnidadDe() — misma resolución:
     * modo 'unidad' → modo más chico → «x N» del texto → precio tal cual
     * ('asumido', que aquí va con guardarraíl de exclusión).
     */
    private function precioUnidadDe($modesJson, ?string $presentation, float $price): array
    {
        $modos = [];
        if ($modesJson) {
            $raw = is_string($modesJson) ? json_decode($modesJson, true) : (array) $modesJson;
            foreach ((array) $raw as $m) {
                if (! is_array($m)) continue;
                $units = (float) ($m['units'] ?? 0);
                $precio = (float) ($m['price'] ?? 0);
                $enabled = ! (($m['enabled'] ?? true) === false);
                if ($enabled && $units > 0 && $precio > 0) {
                    $modos[] = ['unidades' => (int) $units, 'precio' => round($precio, 2)];
                }
            }
        }
        usort($modos, fn($a, $b) => $a['unidades'] <=> $b['unidades']);
        foreach ($modos as $m) {
            if ($m['unidades'] === 1) return [$m['precio'], 'unidad'];
        }
        if ($modos) {
            $m = $modos[0];
            return [round($m['precio'] / $m['unidades'], 2), 'modo'];
        }
        if (
            $price > 0 && $presentation
            && preg_match('/x\s*(\d{1,4})\s*([a-záéíóúü]*)/iu', $presentation, $mm)
        ) {
            $n = (int) $mm[1];
            $suf = mb_strtolower($mm[2] ?? '');
            $medidas = ['ml', 'mg', 'g', 'gr', 'l', 'lt', 'mcg', 'ui', 'kg', 'oz', 'cc'];
            if ($n > 1 && ! in_array($suf, $medidas, true)) {
                return [round($price / $n, 2), 'texto'];
            }
        }
        return [$price > 0 ? round($price, 2) : null, 'asumido'];
    }

    /** Unidades vendidas por mes (90d/3) por producto. */
    private function unidadesMes(int $cid, array $productIds): array
    {
        if (! $productIds) return [];
        try {
            $rows = DB::select("
                SELECT si.product_id, SUM(si.qty) AS q
                FROM sale_items si JOIN sales s ON s.id = si.sale_id
                WHERE s.company_id = ? AND s.created_at > now() - interval '90 days'
                  AND {$this->notVoid('s')} AND si.product_id IN (" . implode(',', array_map('intval', $productIds)) . ")
                GROUP BY si.product_id
            ", [$cid]);
            $out = [];
            foreach ($rows as $r) $out[(int) $r->product_id] = (float) $r->q / 3.0;
            return $out;
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * Quiebres próximos en lo que SÍ rota ("ventas perdidas" de Lightspeed, en
     * soles). Guardarraíl: ≥21 días de historia de venta o la jugada no existe.
     */
    private function quiebreContext(int $cid): array
    {
        try {
            $rows = DB::select("
                SELECT p.id, p.name, COALESCE(p.stock,0) AS stock, COALESCE(p.min_stock,0) AS min_stock,
                       SUM(si.qty) AS qty90, SUM(si.total) AS rev90,
                       EXTRACT(EPOCH FROM (now() - MIN(s.created_at))) / 86400 AS hist_days
                FROM sale_items si
                JOIN sales s ON s.id = si.sale_id
                JOIN products p ON p.id = si.product_id
                WHERE s.company_id = ? AND p.company_id = ?
                  AND s.created_at > now() - interval '90 days'
                  AND {$this->notVoid('s')} AND {$this->notService('p')}
                GROUP BY p.id, p.name, p.stock, p.min_stock
                HAVING SUM(si.qty) >= 6
                ORDER BY SUM(si.total) DESC
                LIMIT 60
            ", [$cid, $cid]);

            $out = [];
            foreach ($rows as $r) {
                $hist = min(90.0, max(1.0, (float) $r->hist_days));
                if ($hist < self::HIST_MIN_DAYS) continue;           // guardarraíl "–"
                $daily = (float) $r->qty90 / $hist;
                if ($daily <= 0) continue;
                $cover = (float) $r->stock / $daily;
                if ($cover > self::LEAD_DAYS) continue;
                $dailyRev = (float) $r->rev90 / $hist;
                $out[] = [
                    'product_id' => (int) $r->id,
                    'name' => $r->name,
                    'stock' => (float) $r->stock,
                    'min_stock' => (float) $r->min_stock,
                    'cobertura_dias' => round($cover, 1),
                    'venta_dia' => round($dailyRev, 2),
                    'unidades_dia' => round($daily, 2),
                    // Dos semanas de venta en juego si el quiebre se concreta.
                    'monto' => round($dailyRev * 14, 2),
                    'pedido_sugerido' => (int) ceil(max(0, $daily * (self::LEAD_DAYS + 14) - (float) $r->stock)),
                ];
            }
            usort($out, fn($a, $b) => $b['monto'] <=> $a['monto']);
            // Hasta 20: el feed usa el top 4 y el reporte de desabastecimiento
            // muestra la lista completa.
            return array_slice($out, 0, 20);
        } catch (\Throwable $e) {
            Log::warning('Zona360 quiebreContext: ' . $e->getMessage());
            return [];
        }
    }

    /** Jugadas ACEPTADAS de los últimos 30 días (detalle del tile Recibo). */
    private function reciboItems(int $cid): array
    {
        try {
            if (! Schema::hasTable('zona360_jugadas')) return [];
            return DB::table('zona360_jugadas')
                ->where('company_id', $cid)->where('estado', 'aceptada')
                ->where('decided_at', '>', now()->subDays(30))
                ->orderByDesc('decided_at')->limit(20)
                ->get(['titulo', 'categoria', 'monto', 'decided_at'])
                ->map(fn($r) => [
                    'titulo' => $r->titulo, 'categoria' => $r->categoria,
                    'monto' => (float) $r->monto,
                    'fecha' => substr((string) $r->decided_at, 0, 10),
                ])->all();
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * Desabastecimiento con el "quién sí lo tiene": para cada quiebre y cada
     * producto escaso, las boticas cercanas (nombre + distancia) que reportan
     * ese producto al observatorio — a dónde se va el cliente si no lo tienes.
     */
    private function desabastecimientoDetallado(int $cid, ?array $loc, ?string $distritoPin, array $quiebres): array
    {
        $escasez = $this->escasezZona($cid, $loc, $distritoPin);
        $pids = array_values(array_unique(array_merge(
            array_map(fn($q) => (int) $q['product_id'], $quiebres),
            array_map(fn($e) => (int) $e['product_id'], $escasez['items'])
        )));
        $quienes = $this->quienesTienen($cid, $loc, $distritoPin, $pids);
        foreach ($quiebres as &$q) $q['quienes'] = $quienes[(int) $q['product_id']] ?? [];
        unset($q);
        foreach ($escasez['items'] as &$e) $e['quienes'] = $quienes[(int) $e['product_id']] ?? [];
        unset($e);
        return ['quiebres' => $quiebres, 'escasez' => $escasez];
    }

    /** Mapa product_id → hasta 3 boticas cercanas que lo reportan (match alta). */
    private function quienesTienen(int $cid, ?array $loc, ?string $distritoPin, array $pids): array
    {
        if (! $pids) return [];
        try {
            if (! Schema::hasTable('digemid_precio_detalle')) return [];
            $codsZona = $this->codEstabCerca($cid, $loc, self::PRECIO_ZONA_M);
            $distNorm = $this->distritoNorm($distritoPin);
            if (count($codsZona) >= 3) {
                $ph = implode(',', array_fill(0, count($codsZona), '?'));
                $filtro = "AND mp.cod_estab IN ({$ph})"; $binds = $codsZona;
            } elseif ($distNorm !== null) {
                $filtro = 'AND ' . $this->exprDistritoNorm('mp') . ' = ?'; $binds = [$distNorm];
            } else {
                return [];
            }
            $inPids = implode(',', array_map('intval', $pids));
            $rows = DB::select("
                SELECT DISTINCT mp.product_id, mp.cod_estab,
                       g.nombre, g.lat, g.lng
                  FROM digemid_precio_detalle mp
                  LEFT JOIN digemid_establecimiento_geo g
                         ON g.company_id = ? AND g.cod_estab = mp.cod_estab
                 WHERE mp.company_id = ? AND mp.product_id IN ({$inPids})
                   AND mp.match_confianza = 'alta' {$filtro}
            ", array_merge([$cid, $cid], $binds));
            $out = [];
            foreach ($rows as $r) {
                $pid = (int) $r->product_id;
                $d = ($loc && $r->lat !== null)
                    ? (int) round($this->haversine($loc['lat'], $loc['lng'], (float) $r->lat, (float) $r->lng))
                    : null;
                $out[$pid][] = ['nombre' => (string) ($r->nombre ?: $r->cod_estab), 'distance' => $d];
            }
            foreach ($out as $pid => $lista) {
                usort($lista, fn($a, $b) => ($a['distance'] ?? PHP_INT_MAX) <=> ($b['distance'] ?? PHP_INT_MAX));
                $out[$pid] = array_slice($lista, 0, 3);
            }
            return $out;
        } catch (\Throwable $e) {
            Log::warning('Zona360 quienesTienen: ' . $e->getMessage());
            return [];
        }
    }

    /**
     * Escasez en la zona: productos de TU catálogo (con stock) que muy POCAS
     * boticas cercanas reportan al observatorio (1-2). Cero reportes NO se
     * lista: puede significar solo que el producto no está en el observatorio
     * — afirmarlo como "desabastecido" sería inventar.
     */
    private function escasezZona(int $cid, ?array $loc, ?string $distritoPin): array
    {
        $out = ['items' => [], 'ambito_label' => null];
        try {
            if (! Schema::hasTable('digemid_precio_detalle')) return $out;
            $codsZona = $this->codEstabCerca($cid, $loc, self::PRECIO_ZONA_M);
            $distNorm = $this->distritoNorm($distritoPin);
            if (count($codsZona) >= 3) {
                $ph = implode(',', array_fill(0, count($codsZona), '?'));
                $filtro = "AND mp.cod_estab IN ({$ph})"; $binds = $codsZona;
                $out['ambito_label'] = 'tu zona (≤2 km)';
            } elseif ($distNorm !== null) {
                $filtro = 'AND ' . $this->exprDistritoNorm('mp') . ' = ?'; $binds = [$distNorm];
                $out['ambito_label'] = 'tu distrito';
            } else {
                return $out;
            }
            $rows = DB::select("
                SELECT p.id, p.name, COALESCE(p.stock,0) AS stock,
                       COUNT(DISTINCT mp.cod_estab) AS n_boticas
                  FROM digemid_precio_detalle mp
                  JOIN products p ON p.id = mp.product_id
                 WHERE mp.company_id = ? AND p.company_id = ?
                   AND mp.product_id IS NOT NULL AND mp.match_confianza = 'alta'
                   AND COALESCE(p.stock,0) > 0 {$filtro}
                 GROUP BY p.id
                HAVING COUNT(DISTINCT mp.cod_estab) BETWEEN 1 AND 2
                 ORDER BY COUNT(DISTINCT mp.cod_estab) ASC
                 LIMIT 30
            ", array_merge([$cid, $cid], $binds));
            $ventas = $this->unidadesMes($cid, array_map(fn($r) => (int) $r->id, $rows));
            $items = array_map(fn($r) => [
                'product_id' => (int) $r->id, 'name' => $r->name,
                'stock' => (float) $r->stock, 'n_boticas' => (int) $r->n_boticas,
                'unidades_mes' => round($ventas[(int) $r->id] ?? 0, 1),
            ], $rows);
            // Menos boticas primero; a igualdad, lo que TÚ más vendes.
            usort($items, fn($a, $b) => [$a['n_boticas'], -$a['unidades_mes']] <=> [$b['n_boticas'], -$b['unidades_mes']]);
            $out['items'] = array_slice($items, 0, 15);
        } catch (\Throwable $e) {
            Log::warning('Zona360 escasezZona: ' . $e->getMessage());
        }
        return $out;
    }

    /** Ventas por franja horaria vs turnos con denuncias (jugada de horario). */
    private function horarioContext(int $cid, ?array $crime): array
    {
        $out = ['tiene_ventas' => false, 'franjas' => [], 'noche' => null];
        try {
            $rows = DB::select("
                SELECT EXTRACT(HOUR FROM created_at) AS h, COUNT(*) AS n, SUM(total) AS rev
                FROM sales WHERE company_id = ? AND created_at > now() - interval '90 days' AND {$this->notVoid()}
                GROUP BY 1 ORDER BY 1
            ", [$cid]);
            if (! $rows) return $out;
            $out['tiene_ventas'] = true;
            $total = array_sum(array_map(fn($r) => (float) $r->rev, $rows)) ?: 1.0;
            foreach ($rows as $r) {
                $out['franjas'][(int) $r->h] = ['tickets' => (int) $r->n, 'rev' => round((float) $r->rev, 2)];
            }
            $nocheRev = 0.0;
            foreach ([21, 22, 23] as $h) $nocheRev += $out['franjas'][$h]['rev'] ?? 0.0;
            $turnos = $crime['por_turno'] ?? [];
            arsort($turnos);
            $topTurno = $turnos ? array_key_first($turnos) : null;
            $turnoNocturno = $topTurno !== null && preg_match('/noche|madrugada/i', (string) $topTurno);
            $out['noche'] = [
                'rev_90d' => round($nocheRev, 2),
                'rev_dia' => round($nocheRev / 90, 2),
                'share_pct' => round($nocheRev / $total * 100, 1),
                'turno_top' => $topTurno,
                'turno_top_es_nocturno' => (bool) $turnoNocturno,
            ];
        } catch (\Throwable $e) {
            Log::warning('Zona360 horarioContext: ' . $e->getMessage());
        }
        return $out;
    }

    // ── Motor de jugadas ──────────────────────────────────────────────────────

    private function buildJugadas(int $cid, ?array $loc, array $ipress, ?array $crime, array $precio, array $quiebres, array $horario, array $rivales = []): array
    {
        $jugadas = [];

        // Bootstrap: sin ubicación o sin datos oficiales, la primera jugada es conectar fuentes.
        if (! $loc) {
            $jugadas[] = $this->jugada(
                'setup-ubicacion',
                'setup',
                'critical',
                '📍',
                'Configura la ubicación de tu botica en GeoMarket',
                'Sin el pin no hay zona que analizar: es el paso 1 de toda la app.',
                null,
                null,
                ['tipo' => 'link', 'ir_a' => 'geomarket_google'],
                ['Configurar ubicación']
            );
            return $jugadas;
        }
        if (($ipress['n_total'] ?? 0) === 0) {
            $jugadas[] = $this->jugada(
                'setup-renipress',
                'setup',
                'warning',
                '🛰️',
                'Sincroniza las IPRESS oficiales de tu distrito',
                'Un clic en Datos Oficiales: el registro RENIPRESS se carga del CSV oficial y se georreferencia con Google (sin complemento).',
                null,
                null,
                ['tipo' => 'link', 'ir_a' => 'official_data'],
                ['Sincronizar RENIPRESS']
            );
        }
        // Setup de precios en DOS pasos distintos: importar ≠ emparejar. Decirle
        // "importa DIGEMID" a quien ya importó 961k filas destruye la confianza.
        if (! ($precio['tiene_import'] ?? false)) {
            $jugadas[] = $this->jugada(
                'setup-digemid',
                'setup',
                'warning',
                '🏷️',
                'Importa el Observatorio DIGEMID en Precios de Mercado',
                'Activa el margen dormido, el semáforo de precios y las boticas rivales con nombre y distancia.',
                null,
                null,
                ['tipo' => 'link', 'ir_a' => 'market_prices'],
                ['Ir a Precios de Mercado']
            );
        } elseif (! ($precio['tiene_match'] ?? false)) {
            $jugadas[] = $this->jugada(
                'setup-match-digemid',
                'setup',
                'warning',
                '🔗',
                'Empareja tus productos con el Observatorio DIGEMID',
                'Ya importaste ' . number_format($precio['import_filas']) . ' precios de tu zona — falta correr el emparejamiento con TU catálogo (en Precios de Mercado) para activar el margen dormido y el semáforo.',
                null,
                null,
                ['tipo' => 'link', 'ir_a' => 'market_prices'],
                ['Emparejar productos']
            );
        }

        // 💰 Precio (una jugada por producto, top 3 por monto). La tabla de
        // evidencia viene precalculada en el MISMO ámbito del item.
        foreach (array_slice($precio['bajo_mediana'] ?? [], 0, 3) as $p) {
            $target = round(min($p['mediana'], $p['price'] * 1.35), 2);   // subida acotada
            $evid = ['tipo' => 'precios', 'producto' => $p, 'tabla' => $p['tabla'] ?? []];
            $jugadas[] = $this->jugada(
                'precio-' . $p['product_id'],
                'precio',
                'good',
                '💰',
                "Sube {$p['name']} de S/ " . number_format($p['price'], 2) . ' a S/ ' . number_format($target, 2) . ' por unidad',
                abs($p['gap_pct']) . '% bajo la mediana de ' . ($p['ambito_label'] ?? 'tu zona') . ' (por unidad) · ' . $p['n_boticas'] . ' boticas (DIGEMID, match alta)',
                $p['monto_mes'] > 0 ? $p['monto_mes'] : null,
                '/mes',
                $evid,
                ['Aplicar precio', 'Posponer', 'Descartar']
            );
        }

        // 📦 Quiebres (top 4).
        foreach (array_slice($quiebres, 0, 4) as $q) {
            $sub = "Te quedan {$q['cobertura_dias']} días de stock";
            if (($ipress['n_500'] ?? 0) > 0) $sub .= ' · ' . $ipress['n_500'] . ' recetadores a ≤500 m (RENIPRESS)';
            elseif (($ipress['n_total'] ?? 0) > 0) $sub .= ' · ' . $ipress['n_total'] . ' recetadores en tu distrito (RENIPRESS)';
            $jugadas[] = $this->jugada(
                'quiebre-' . $q['product_id'],
                'demanda',
                'warning',
                '📦',
                "Refuerza {$q['name']} antes del quiebre — pide {$q['pedido_sugerido']} unid.",
                $sub,
                $q['monto'],
                'en riesgo',
                ['tipo' => 'stock', 'producto' => $q, 'recetadores' => array_slice($ipress['cerca'] ?? [], 0, 11)],
                ['Crear pedido', 'Posponer', 'Descartar']
            );
        }

        // 🛡️ Horario nocturno vs denuncias.
        $n = $horario['noche'] ?? null;
        if ($n && ($n['turno_top_es_nocturno'] ?? false) && $n['share_pct'] < 8 && $n['rev_dia'] > 0) {
            $jugadas[] = $this->jugada(
                'horario-noche',
                'riesgo',
                'serious',
                '🛡️',
                'Evalúa pasar la franja 21–23 h a delivery',
                "Vende solo {$n['share_pct']}% de tu día y el turno con más denuncias de tu km² es «{$n['turno_top']}» (PNP)",
                $n['rev_dia'],
                '/noche en juego',
                ['tipo' => 'horario', 'noche' => $n, 'por_turno' => $crime['por_turno'] ?? [], 'franjas' => $horario['franjas']],
                ['Ajustar horario', 'Posponer', 'Descartar']
            );
        }

        // 💸 Sobreprecio con competencia (fuga silenciosa) — 1 jugada.
        $sobre = $precio['sobre_mediana'][0] ?? null;
        if ($sobre) {
            $jugadas[] = $this->jugada(
                'sobreprecio-' . $sobre['product_id'],
                'precio',
                'critical',
                '⚠️',
                "Revisa {$sobre['name']}: estás {$sobre['gap_pct']}% sobre " . ($sobre['ambito_label'] ?? 'tu zona'),
                'Con ' . $sobre['n_boticas'] . ' boticas reportando más barato (match alta), el cliente compara y no vuelve.',
                null,
                null,
                ['tipo' => 'precios', 'producto' => $sobre, 'tabla' => $sobre['tabla'] ?? []],
                ['Bajar a mediana', 'Posponer', 'Descartar']
            );
        }

        return array_slice($jugadas, 0, 8);
    }

    /**
     * Tabla de posiciones de precio de UN producto, en el MISMO ámbito
     * geográfico que su mediana (zona ≤2 km o distrito) — nunca boticas de
     * Huacho junto a un pin de La Molina. Por unidad y solo match alta.
     */
    private function tablaPrecios(int $cid, array $p, array $codsZona, ?string $distNorm): array
    {
        $tabla = [];
        try {
            $unit = $this->exprPrecioUnidad('mp');
            if (($p['ambito'] ?? '') === 'zona' && $codsZona) {
                $ph = implode(',', array_fill(0, count($codsZona), '?'));
                $filtro = "AND mp.cod_estab IN ({$ph})";
                $binds = $codsZona;
            } elseif ($distNorm !== null) {
                $filtro = 'AND ' . $this->exprDistritoNorm('mp') . ' = ?';
                $binds = [$distNorm];
            } else {
                return $tabla;
            }
            $rows = DB::select("
                SELECT COALESCE(MAX(g.nombre), mp.cod_estab) AS botica,
                       MAX(COALESCE(g.distrito, mp.distrito)) AS distrito,
                       PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY {$unit}) AS precio
                  FROM digemid_precio_detalle mp
                  LEFT JOIN digemid_establecimiento_geo g
                         ON g.company_id = ? AND g.cod_estab = mp.cod_estab
                 WHERE mp.company_id = ? AND mp.product_id = ?
                   AND {$unit} > 0 AND mp.match_confianza = 'alta'
                   {$filtro}
                 GROUP BY mp.cod_estab
                 ORDER BY 3 ASC LIMIT 9
            ", array_merge([$cid, $cid, $p['product_id']], $binds));
            foreach ($rows as $r) {
                $tabla[] = ['botica' => (string) $r->botica, 'distrito' => (string) ($r->distrito ?? ''), 'precio' => round((float) $r->precio, 2)];
            }
        } catch (\Throwable $e) { /* la jugada vive sin la tabla */
        }
        return $tabla;
    }

    private function jugada(string $key, string $cat, string $sev, string $icon, string $titulo, string $sub, ?float $monto, ?string $montoLabel, array $evidencia, array $acciones): array
    {
        return [
            'key' => $key,
            'categoria' => $cat,
            'sev' => $sev,
            'icon' => $icon,
            'titulo' => $titulo,
            'sub' => $sub,
            'monto' => $monto !== null ? round($monto, 2) : null,
            'monto_label' => $montoLabel,
            'evidencia' => $evidencia,
            'acciones' => $acciones,
            'estado' => 'pendiente',
        ];
    }

    /** Score 0-100 con partes explicables (modelo Esri "Final Score" ponderado). */
    private function buildScore(array $ipress, ?array $crime, array $precio, array $quiebres, array $rivales = []): array
    {
        $parts = [];

        if (($ipress['n_total'] ?? 0) > 0) {
            $parts[] = ['k' => 'demanda', 'label' => 'Demanda', 'v' => min(100, 30 + $ipress['n_500'] * 5 + intdiv($ipress['n_total'], 10))];
        }
        if (($precio['n_comparables'] ?? 0) > 0) {
            $nBajo = count($precio['bajo_mediana']);
            $nSobre = count($precio['sobre_mediana']);
            $parts[] = ['k' => 'precio', 'label' => 'Precio', 'v' => max(20, 100 - $nBajo * 6 - $nSobre * 8)];
        }
        if ($rivales['tiene_geo'] ?? false) {
            // Menos rivales cerca = más zona para ti.
            $parts[] = ['k' => 'competencia', 'label' => 'Competencia', 'v' => max(20, 100 - ($rivales['n_1km'] ?? 0) * 7)];
        }
        if ($crime) {
            $t = $crime['total_1km'];
            $parts[] = ['k' => 'seguridad', 'label' => 'Seguridad', 'v' => $t < 300 ? 78 : ($t < 800 ? 62 : ($t < 1500 ? 48 : ($t < 2500 ? 36 : 25)))];
        }
        $parts[] = ['k' => 'stock', 'label' => 'Stock', 'v' => max(25, 100 - count($quiebres) * 15)];

        $value = $parts ? (int) round(array_sum(array_map(fn($p) => $p['v'], $parts)) / count($parts)) : null;
        return ['value' => $value, 'parts' => $parts];
    }

    // ── Estado de jugadas y ROI ───────────────────────────────────────────────

    private function estadoDe(int $cid, string $jkey): ?array
    {
        try {
            if (Schema::hasTable('zona360_jugadas')) {
                $row = DB::table('zona360_jugadas')->where('company_id', $cid)->where('jkey', $jkey)->first();
                if ($row) return ['estado' => $row->estado, 'decided_at' => $row->decided_at];
            }
        } catch (\Throwable $e) { /* cache abajo */
        }
        $c = Cache::get("z360:jug:{$cid}:{$jkey}");
        return is_array($c) ? ['estado' => $c['estado'], 'decided_at' => $c['decided_at'] ?? null] : null;
    }

    private function applyEstados(int $cid, array $jugadas): array
    {
        $out = [];
        foreach ($jugadas as $j) {
            $e = $this->estadoDe($cid, $j['key']);
            if ($e) {
                $j['estado'] = $e['estado'];
                // Pospuestas reaparecen a los 7 días; descartadas no vuelven.
                if ($e['estado'] === 'pospuesta') {
                    try {
                        if ($e['decided_at'] && (int) now()->diffInDays(\Carbon\Carbon::parse($e['decided_at']), true) >= 7) $j['estado'] = 'pendiente';
                    } catch (\Throwable $x) { /* conserva pospuesta */
                    }
                }
            }
            if ($j['estado'] === 'descartada') continue;
            $out[] = $j;
        }
        return $out;
    }

    /** Suma de montos de jugadas ACEPTADAS en los últimos 30 días (el "recibo"). */
    private function roiMes(int $cid): float
    {
        try {
            if (Schema::hasTable('zona360_jugadas')) {
                return round((float) DB::table('zona360_jugadas')
                    ->where('company_id', $cid)->where('estado', 'aceptada')
                    ->where('decided_at', '>', now()->subDays(30))->sum('monto'), 2);
            }
        } catch (\Throwable $e) { /* cache abajo */
        }
        $sum = 0.0;
        foreach (Cache::get("z360:jugidx:{$cid}", []) as $k) {
            $c = Cache::get("z360:jug:{$cid}:{$k}");
            if (is_array($c) && ($c['estado'] ?? '') === 'aceptada') $sum += (float) ($c['monto'] ?? 0);
        }
        return round($sum, 2);
    }

    /**
     * Historial REAL del recibo: suma mensual de jugadas aceptadas. Sin datos no
     * hay barras (mejor vacío que inventado); los ceros entre el primer registro
     * y hoy sí son ceros reales porque la app ya operaba.
     */
    private function roiHistorial(int $cid): array
    {
        try {
            if (! Schema::hasTable('zona360_jugadas')) return [];
            $rows = DB::select("
                SELECT to_char(date_trunc('month', decided_at), 'YYYY-MM') AS m, SUM(monto) AS v
                FROM zona360_jugadas
                WHERE company_id = ? AND estado = 'aceptada'
                  AND decided_at > now() - interval '6 months'
                GROUP BY 1 ORDER BY 1
            ", [$cid]);
            if (! $rows) return [];
            $map = [];
            foreach ($rows as $r) $map[$r->m] = round((float) $r->v, 2);
            $meses = [
                '01' => 'ene',
                '02' => 'feb',
                '03' => 'mar',
                '04' => 'abr',
                '05' => 'may',
                '06' => 'jun',
                '07' => 'jul',
                '08' => 'ago',
                '09' => 'sep',
                '10' => 'oct',
                '11' => 'nov',
                '12' => 'dic'
            ];
            $out = [];
            $cursor = \Carbon\Carbon::parse(array_key_first($map) . '-01');
            $fin = now()->startOfMonth();
            while ($cursor <= $fin && count($out) < 6) {
                $k = $cursor->format('Y-m');
                $out[] = ['label' => $meses[$cursor->format('m')] . ' ' . $cursor->format('y'), 'value' => $map[$k] ?? 0.0];
                $cursor->addMonth();
            }
            return $out;
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** Lectura de la semana con Gemini (flash-lite → gemma), respaldo determinístico. */
    private function lecturaSemanal(int $cid, array $payload): array
    {
        $top = $payload['jugadas'][0] ?? null;
        $fallback = $top
            ? 'Esta semana prioriza: ' . $top['titulo'] . ($top['monto'] ? ' (S/ ' . number_format($top['monto'], 0) . ' ' . ($top['monto_label'] ?? '') . ').' : '.')
            : 'Sin jugadas pendientes: tu zona está al día. Vuelve tras la próxima sincronización.';

        $texto = Cache::remember("z360:ai:{$cid}", 12 * 3600, function () use ($payload) {
            $data = [
                'score' => $payload['score'],
                'tiles' => $payload['tiles'],
                'jugadas' => array_map(fn($j) => [
                    'titulo' => $j['titulo'],
                    'categoria' => $j['categoria'],
                    'monto' => $j['monto'],
                    'monto_label' => $j['monto_label'],
                ], array_slice($payload['jugadas'], 0, 4)),
            ];
            return $this->narrate(
                'asesor comercial de una botica peruana independiente',
                $data,
                'redacta en máximo 2 frases la lectura de la semana: qué jugada priorizar y por qué, mencionando el monto.',
                180
            ) ?: '';
        });

        return ['texto' => $texto !== '' ? $texto : $fallback, 'ia' => $texto !== ''];
    }

    // ── Informe ejecutivo de estudio de mercado (PDF vía print del navegador) ──
    // Consolida posición en la zona + analítica de EXPANSIÓN a distritos vecinos
    // (métrica nueva: recetadores por botica = demanda desatendida) + mapas
    // estáticos en base64 + conclusiones IA (flash-lite→gemma) con respaldo.

    public function informeData(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();
        if ($request->boolean('fresh')) Cache::forget("z360:informe:v4:{$cid}");

        $payload = Cache::remember("z360:informe:v4:{$cid}", 6 * 3600, function () use ($cid) {
            $loc = $this->geoLocation($cid);
            if (! $loc) return ['error' => 'Configura primero la ubicación en GeoMarket.'];
            $ipress = $this->ipressContext($cid, $loc);
            $crime = $this->crimeContext($cid);
            $precio = $this->precioContext($cid, $loc, $ipress['distrito'] ?? null);
            $quiebres = $this->quiebreContext($cid);
            $rivales = $this->competenciaContext($cid, $loc, $ipress['distrito'] ?? null);
            $score = $this->buildScore($ipress, $crime, $precio, $quiebres, $rivales);
            $expansion = $this->expansionDistritos($cid, $ipress['distrito'] ?? null);
            // Blindados: si un contexto secundario falla, el informe SALE igual
            // (sin esa sección) en vez de morir entero y cachear el error.
            try { $morb = $this->morbilidadContext($loc, $ipress); }
            catch (\Throwable $e) { Log::warning('informe morb: ' . $e->getMessage()); $morb = ['top' => [], 'edad' => null]; }
            try { $escasez = $this->escasezZona($cid, $loc, $ipress['distrito'] ?? null); }
            catch (\Throwable $e) { $escasez = ['items' => [], 'ambito_label' => null]; }

            $empresa = DB::table('companies')->where('id', $cid)->first(['nombre_comercial', 'razon_social']);
            $data = [
                'botica' => $empresa->nombre_comercial ?? 'Tu botica',
                'direccion' => $loc['address'] ?? '',
                'distrito' => $ipress['distrito'] ?? null,
                'generated_at' => now()->toIso8601String(),
                'score' => $score,
                'posicion' => [
                    'recetadores_500m' => $ipress['n_500'], 'recetadores_distrito' => $ipress['n_total'],
                    'recetadores_top' => array_slice($ipress['cerca'], 0, 6),
                    'rivales_1km' => $rivales['n_1km'], 'rivales_top' => array_slice($rivales['cerca'], 0, 8),
                    'denuncias_1km' => $crime['total_1km'] ?? null,
                    'denuncias_turno_top' => $crime ? (array_key_first($crime['por_turno'] ?? []) ?: null) : null,
                    'margen_dormido' => $precio['margen_dormido'], 'margen_n' => count($precio['bajo_mediana']),
                    'margen_top' => array_map(fn($i) => array_diff_key($i, ['tabla' => 1]), array_slice($precio['bajo_mediana'], 0, 5)),
                    'sobreprecio_n' => count($precio['sobre_mediana']),
                    'quiebres_n' => count($quiebres), 'venta_en_riesgo' => round(array_sum(array_map(fn($q) => $q['monto'], $quiebres)), 2),
                    'quiebres_top' => array_slice($quiebres, 0, 5),
                ],
                'morbilidad' => [
                    'top' => array_slice($morb['top'] ?? [], 0, 10),
                    'edad' => $morb['edad'] ?? null,
                ],
                'demanda_recetadores' => $this->demandaRecetadores($cid),
                'escasez' => [
                    'ambito' => $escasez['ambito_label'] ?? null,
                    'items' => array_map(fn($i) => array_diff_key($i, ['quienes' => 1]), array_slice($escasez['items'] ?? [], 0, 6)),
                ],
                'expansion' => $expansion,
                'mapa_zona_b64' => $this->staticMapB64($loc['lat'], $loc['lng'], 15, $rivales['cerca'], array_slice($ipress['cerca'], 0, 10)),
            ];
            foreach ($data['expansion'] as $k => $e) {
                if ($e['centro']) {
                    $data['expansion'][$k]['mapa_b64'] = $this->staticMapB64(
                        $e['centro']['lat'], $e['centro']['lng'], 14,
                        $e['boticas_muestra'], $e['ipress_muestra']
                    );
                }
                unset($data['expansion'][$k]['boticas_muestra'], $data['expansion'][$k]['ipress_muestra']);
            }
            $data['conclusiones'] = $this->conclusionesInforme($data);
            return $data;
        });

        return response()->json($payload);
    }

    /**
     * Analítica de expansión que NO estaba a la vista: distritos de la misma
     * provincia rankeados por "recetadores por botica" (RENIPRESS activas ÷
     * boticas DIGEMID geocodificadas) + denuncias PNP si hay. Ratio alto =
     * demanda clínica desatendida por farmacias = oportunidad.
     */
    private function expansionDistritos(int $cid, ?string $distritoActual): array
    {
        try {
            if (! Schema::hasTable('renipress_establecimientos') || ! $distritoActual) return [];
            $prov = DB::table('renipress_establecimientos')
                ->whereRaw("translate(upper(distrito),'ÁÉÍÓÚÜÑ','AEIOUUN') = ?", [$this->distritoNorm($distritoActual)])
                ->value('provincia');
            if (! $prov) return [];

            $ipressPorDist = DB::table('renipress_establecimientos')
                ->where('provincia', $prov)->where('estado', 'ilike', '%activo%')
                ->groupBy('distrito')->selectRaw('distrito, count(*) n, avg(lat) clat, avg(lng) clng')
                ->havingRaw('count(*) >= 5')->get()->keyBy('distrito');

            $boticasPorDist = Schema::hasTable('digemid_establecimiento_geo')
                ? DB::table('digemid_establecimiento_geo')->where('company_id', $cid)->where('estado', 'ok')
                    ->groupBy('distrito')->selectRaw("translate(upper(COALESCE(distrito,'')),'ÁÉÍÓÚÜÑ','AEIOUUN') d, count(*) n")
                    ->pluck('n', 'd')
                : collect();

            $crimenPorDist = Schema::hasTable('geomarket_records')
                ? DB::table('geomarket_records')->where('company_id', $cid)->where('dataset', 'crime_district')
                    ->pluck('metric', 'distrito')->mapWithKeys(fn($v, $k) => [$this->distritoNorm($k) => (int) $v])
                : collect();

            $actual = $this->distritoNorm($distritoActual);
            $out = [];
            foreach ($ipressPorDist as $dist => $row) {
                $norm = $this->distritoNorm($dist);
                if ($norm === $actual) continue;
                $boticas = (int) ($boticasPorDist[$norm] ?? 0);
                $ratio = round($row->n / max(1, $boticas), 1);
                $out[] = [
                    'distrito' => $dist, 'provincia' => $prov,
                    'ipress_activas' => (int) $row->n,
                    'boticas_geo' => $boticas,
                    'ratio_recetadores_por_botica' => $ratio,
                    'denuncias' => $crimenPorDist[$norm] ?? null,
                    'centro' => ($row->clat && $row->clng) ? ['lat' => round((float) $row->clat, 6), 'lng' => round((float) $row->clng, 6)] : null,
                ];
            }
            // Ratio alto primero; a igualdad, más IPRESS. Solo top 3.
            usort($out, fn($a, $b) => [$b['ratio_recetadores_por_botica'], $b['ipress_activas']] <=> [$a['ratio_recetadores_por_botica'], $a['ipress_activas']]);
            $out = array_slice($out, 0, 3);

            // Muestras de puntos para el mapa de cada candidato.
            foreach ($out as $k => $e) {
                $out[$k]['ipress_muestra'] = DB::table('renipress_establecimientos')
                    ->where('provincia', $prov)->where('distrito', $e['distrito'])
                    ->whereNotNull('lat')->limit(10)->get(['lat', 'lng'])
                    ->map(fn($r) => ['lat' => (float) $r->lat, 'lng' => (float) $r->lng])->all();
                $out[$k]['boticas_muestra'] = Schema::hasTable('digemid_establecimiento_geo')
                    ? DB::table('digemid_establecimiento_geo')->where('company_id', $cid)->where('estado', 'ok')
                        ->whereRaw("translate(upper(COALESCE(distrito,'')),'ÁÉÍÓÚÜÑ','AEIOUUN') = ?", [$this->distritoNorm($e['distrito'])])
                        ->whereNotNull('lat')->limit(8)->get(['lat', 'lng'])
                        ->map(fn($r) => ['lat' => (float) $r->lat, 'lng' => (float) $r->lng, 'nombre' => ''])->all()
                    : [];
            }
            return $out;
        } catch (\Throwable $e) {
            Log::warning('Zona360 expansionDistritos: ' . $e->getMessage());
            return [];
        }
    }

    /** Mix de recetadores por categoría (RENIPRESS sincronizado del distrito). */
    private function demandaRecetadores(int $cid): array
    {
        try {
            if (! Schema::hasTable('geomarket_records')) return [];
            $expr = "COALESCE(NULLIF(category,''), 'Otro')";
            return DB::table('geomarket_records')
                ->where('company_id', $cid)->where('dataset', 'ipress')
                ->groupBy(DB::raw($expr))
                ->orderByDesc(DB::raw('count(*)'))
                ->selectRaw("{$expr} AS categoria, count(*) AS n")
                ->get()->map(fn($r) => ['categoria' => (string) $r->categoria, 'n' => (int) $r->n])->all();
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** Static Map en base64 (key SOLO en servidor; firma portada de GeoMarket). */
    private function staticMapB64(float $lat, float $lng, int $zoom, array $rojos, array $morados): ?string
    {
        try {
            $key = (string) env('GOOGLE_MAPS_API_KEY', '');
            if ($key === '') return null;
            $params = ['center' => $lat . ',' . $lng, 'zoom' => $zoom, 'size' => '640x360', 'scale' => 2,
                       'maptype' => 'roadmap', 'language' => 'es', 'key' => $key];
            $qs = http_build_query($params);
            $qs .= '&markers=' . rawurlencode('size:mid|color:blue|label:B|' . $lat . ',' . $lng);
            $r = array_slice(array_values(array_filter($rojos, fn($x) => isset($x['lat'], $x['lng']))), 0, 10);
            if ($r) $qs .= '&markers=' . rawurlencode('size:small|color:red|' . implode('|', array_map(fn($x) => $x['lat'] . ',' . $x['lng'], $r)));
            $m = array_slice(array_values(array_filter($morados, fn($x) => isset($x['lat'], $x['lng']))), 0, 10);
            if ($m) $qs .= '&markers=' . rawurlencode('size:small|color:purple|' . implode('|', array_map(fn($x) => $x['lat'] . ',' . $x['lng'], $m)));
            $path = '/maps/api/staticmap?' . $qs;
            $secret = (string) env('GOOGLE_MAPS_URL_SECRET', '');
            if ($secret !== '' && ($dec = base64_decode(strtr($secret, '-_', '+/'))) !== false) {
                $sig = strtr(base64_encode(hash_hmac('sha1', $path, $dec, true)), '+/', '-_');
                $path .= '&signature=' . $sig;
            }
            $resp = \Illuminate\Support\Facades\Http::timeout(20)->get('https://maps.googleapis.com' . $path);
            return $resp->successful() ? base64_encode($resp->body()) : null;
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** Conclusiones ejecutivas: IA sobre el JSON consolidado, respaldo determinístico. */
    private function conclusionesInforme(array $data): array
    {
        $p = $data['posicion'];
        $exp = $data['expansion'][0] ?? null;
        $fallback = array_values(array_filter([
            'Posición: tienes ' . $p['recetadores_500m'] . ' recetadores a ≤500 m y ' . $p['rivales_1km'] . ' boticas rivales a ≤1 km en ' . ($data['distrito'] ?? 'tu distrito') . '.',
            $p['margen_dormido'] > 0 ? 'Hay S/ ' . number_format($p['margen_dormido']) . '/mes de margen dormido en ' . $p['margen_n'] . ' productos por debajo de la mediana de tu zona.' : null,
            $p['quiebres_n'] > 0 ? $p['quiebres_n'] . ' productos con quiebre próximo ponen S/ ' . number_format($p['venta_en_riesgo']) . ' en riesgo: reponer es la acción nº 1.' : null,
            $exp ? 'Expansión: ' . $exp['distrito'] . ' es el vecino con más demanda clínica desatendida (' . $exp['ipress_activas'] . ' IPRESS activas y ' . $exp['ratio_recetadores_por_botica'] . ' recetadores por botica geocodificada).' : null,
        ]));
        $edad = $data['morbilidad']['edad'] ?? null;
        $etapaTop = null;
        foreach (($edad['etapas'] ?? []) as $et) {
            if (! $etapaTop || $et['casos'] > $etapaTop['casos']) $etapaTop = $et;
        }
        $ia = $this->narrate(
            'consultor senior de expansión y estrategia de boticas en Perú',
            ['distrito' => $data['distrito'], 'score' => $data['score'], 'posicion' => $p,
             'demanda_recetadores' => array_slice($data['demanda_recetadores'] ?? [], 0, 5),
             'enfermedades_top' => array_slice($edad['top_categorias'] ?? ($data['morbilidad']['top'] ?? []), 0, 5),
             'etapa_vida_dominante' => $etapaTop,
             'escasez_zona' => $data['escasez']['items'] ?? [],
             'expansion_top3' => array_map(fn($e) => array_diff_key($e, ['centro' => 1, 'mapa_b64' => 1]), $data['expansion'])],
            'redacta exactamente 6 conclusiones ejecutivas numeradas (1. a 6.): dos sobre su POSICIÓN en la zona, una sobre la DEMANDA DE SALUD (enfermedades top y etapa de vida dominante → qué surtido priorizar), una sobre PRECIOS o ESCASEZ aprovechable, y dos sobre EXPANSIÓN al mejor distrito vecino. Máximo 2 frases cada una, con cifras del JSON y una acción concreta.',
            900
        );
        if ($ia) {
            $lineas = array_values(array_filter(array_map('trim', preg_split('/\n+|(?=\d\.\s)/u', $ia))));
            $lineas = array_values(array_filter($lineas, fn($l) => mb_strlen($l) > 15));
            if (count($lineas) >= 3) return ['items' => array_slice($lineas, 0, 7), 'ia' => true];
        }
        return ['items' => $fallback, 'ia' => false];
    }
}
