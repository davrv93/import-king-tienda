<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Impulso 360 — consultoría de APERTURA de boticas: evalúa CUALQUIER dirección
 * del Perú con las mismas fuentes oficiales de Zona 360 pero SIN datos de la
 * botica propia (no hay productos ni ventas: el cliente aún no abre).
 *
 * Flujo: buscador Google (autocomplete → lat/lng) → mapa movible con zoom vía
 * proxy (key SOLO en el servidor) → evaluación con data real (RENIPRESS,
 * DIGEMID geo, PNP, morbilidad REUNIS) → veredicto + conclusiones IA.
 */
class Impulso360Controller extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG = 'impulso-360';
    private const APP_NAME = 'Impulso 360';

    public function health()
    {
        return response()->json(['ok' => true, 'app' => self::SLUG]);
    }

    // ── Buscador Google (proxy: la key nunca llega al navegador) ─────────────

    public function buscar(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $q = trim((string) $request->query('q', ''));
        if (mb_strlen($q) < 4) return response()->json(['results' => []]);
        $token = (string) $request->query('token', '');
        $key = 'i360:ac:' . md5(mb_strtolower($q));
        $results = Cache::remember($key, 6 * 3600, function () use ($q, $token) {
            $j = $this->google('https://maps.googleapis.com/maps/api/place/autocomplete/json', [
                'input' => $q, 'components' => 'country:pe', 'language' => 'es',
                'sessiontoken' => $token ?: null,
            ]);
            return collect($j['predictions'] ?? [])->take(6)->map(fn ($p) => [
                'place_id' => $p['place_id'] ?? '',
                'label' => $p['description'] ?? '',
            ])->values()->all();
        });
        return response()->json(['results' => $results]);
    }

    public function lugar(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $pid = trim((string) $request->query('place_id', ''));
        if ($pid === '') return response()->json(['message' => 'place_id requerido'], 422);
        $token = (string) $request->query('token', '');
        $out = Cache::remember('i360:pl:' . md5($pid), 7 * 86400, function () use ($pid, $token) {
            $j = $this->google('https://maps.googleapis.com/maps/api/place/details/json', [
                'place_id' => $pid, 'fields' => 'geometry,formatted_address', 'language' => 'es',
                'sessiontoken' => $token ?: null,
            ]);
            $r = $j['result'] ?? null;
            if (! $r) return null;
            return [
                'lat' => (float) ($r['geometry']['location']['lat'] ?? 0),
                'lng' => (float) ($r['geometry']['location']['lng'] ?? 0),
                'label' => (string) ($r['formatted_address'] ?? ''),
            ];
        });
        if (! $out) return response()->json(['message' => 'No se pudo resolver el lugar.'], 422);
        return response()->json($out);
    }

    // ── Mapa movible con zoom (Static Maps proxy por punto arbitrario) ───────

    public function mapa(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        if (env('GOOGLE_MAPS_API_KEY', '') === '') {
            return response()->json(['message' => 'GOOGLE_MAPS_API_KEY no configurada.'], 503);
        }
        $lat = (float) $request->query('lat', 0);
        $lng = (float) $request->query('lng', 0);
        if ($lat < -18.5 || $lat > 0.5 || $lng < -81.5 || $lng > -68.0) {
            return response()->json(['message' => 'Punto fuera del Perú.'], 422);
        }
        $zoom = max(12, min(18, (int) $request->query('zoom', 15)));
        $dlat = max(-0.03, min(0.03, (float) $request->query('dlat', 0)));
        $dlng = max(-0.03, min(0.03, (float) $request->query('dlng', 0)));
        $cLat = $lat + $dlat;
        $cLng = $lng + $dlng;

        $key = 'i360:map:' . round($lat, 5) . ':' . round($lng, 5) . ':' . round($cLat, 4) . ':' . round($cLng, 4) . ":z{$zoom}";
        $cid = $this->companyId();
        $payload = Cache::remember($key, 12 * 3600, function () use ($cid, $lat, $lng, $cLat, $cLng, $zoom) {
            [$recetadores, $rivales] = $this->puntosCercanos($cid, $lat, $lng, 1500);
            $qs = http_build_query([
                'center' => $cLat . ',' . $cLng, 'zoom' => $zoom, 'size' => '640x400',
                'scale' => 2, 'maptype' => 'roadmap', 'language' => 'es',
                'key' => (string) env('GOOGLE_MAPS_API_KEY', ''),
            ]);
            $qs .= '&markers=' . rawurlencode('size:mid|color:blue|label:N|' . $lat . ',' . $lng);
            $r = array_slice($rivales, 0, 12);
            if ($r) $qs .= '&markers=' . rawurlencode('size:small|color:red|' . implode('|', array_map(fn ($x) => $x['lat'] . ',' . $x['lng'], $r)));
            $m = array_slice($recetadores, 0, 12);
            if ($m) $qs .= '&markers=' . rawurlencode('size:small|color:purple|' . implode('|', array_map(fn ($x) => $x['lat'] . ',' . $x['lng'], $m)));
            $path = '/maps/api/staticmap?' . $qs;
            $secret = (string) env('GOOGLE_MAPS_URL_SECRET', '');
            if ($secret !== '' && ($dec = base64_decode(strtr($secret, '-_', '+/'))) !== false) {
                $sig = strtr(base64_encode(hash_hmac('sha1', $path, $dec, true)), '+/', '-_');
                $path .= '&signature=' . $sig;
            }
            try {
                $resp = Http::timeout(20)->get('https://maps.googleapis.com' . $path);
                return $resp->successful() ? ['b64' => base64_encode($resp->body())] : null;
            } catch (\Throwable $e) {
                return null;
            }
        });
        if (! $payload) return response()->json(['message' => 'No se pudo generar el mapa.'], 503);
        return response(base64_decode($payload['b64']), 200, ['Content-Type' => 'image/png', 'Cache-Control' => 'private, max-age=3600']);
    }

    // ── Evaluación de la dirección: data real + veredicto + IA ───────────────

    public function evaluar(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $lat = (float) $request->query('lat', 0);
        $lng = (float) $request->query('lng', 0);
        $address = trim((string) $request->query('address', ''));
        if ($lat < -18.5 || $lat > 0.5 || $lng < -81.5 || $lng > -68.0) {
            return response()->json(['message' => 'Busca primero una dirección válida en el Perú.'], 422);
        }
        $cid = $this->companyId();
        $key = 'i360:eval:v3:' . round($lat, 5) . ':' . round($lng, 5);
        if ($request->boolean('fresh')) Cache::forget($key);

        $payload = Cache::remember($key, 6 * 3600, function () use ($cid, $lat, $lng, $address) {
            // Distrito/provincia derivados del punto contra la tabla nacional.
            $ubi = $this->ubicacionDesdePunto($lat, $lng);
            [$recetadores, $rivales] = $this->puntosCercanos($cid, $lat, $lng, 1500);

            $rec500 = array_values(array_filter($recetadores, fn ($r) => $r['distance'] <= 500));
            $rec1k = array_values(array_filter($recetadores, fn ($r) => $r['distance'] <= 1000));
            $riv1k = array_values(array_filter($rivales, fn ($r) => $r['distance'] <= 1000));
            $rivalMasCercano = $rivales[0]['distance'] ?? null;

            $distNorm = $ubi ? $this->norm($ubi['distrito']) : null;
            $ipressDistrito = $ubi ? (int) DB::table('renipress_establecimientos')
                ->whereRaw("translate(upper(distrito),'ÁÉÍÓÚÜÑ','AEIOUUN') = ?", [$distNorm])
                ->where('estado', 'ilike', '%activo%')->count() : 0;
            $boticasDistrito = ($ubi && Schema::hasTable('digemid_establecimiento_geo'))
                ? (int) DB::table('digemid_establecimiento_geo')->where('company_id', $cid)->where('estado', 'ok')
                    ->whereRaw("translate(upper(COALESCE(distrito,'')),'ÁÉÍÓÚÜÑ','AEIOUUN') = ?", [$distNorm])->count()
                : 0;
            $ratio = $boticasDistrito > 0 ? round($ipressDistrito / $boticasDistrito, 1) : null;

            $crimen = $this->crimenDistrito($cid, $ubi['distrito'] ?? null);
            $morb = $this->morbilidadDistrito($ubi['distrito'] ?? null, $ubi['provincia'] ?? null);

            $score = $this->scoreApertura(count($rec500), count($rec1k), count($riv1k), $rivalMasCercano, $crimen['total'] ?? null, $ratio);
            $veredicto = $score['value'] >= 65 ? 'RECOMENDADA' : ($score['value'] >= 45 ? 'CONDICIONAL' : 'NO RECOMENDADA');

            $data = [
                'address' => $address,
                'lat' => $lat, 'lng' => $lng,
                'distrito' => $ubi['distrito'] ?? null,
                'provincia' => $ubi['provincia'] ?? null,
                'score' => $score,
                'veredicto' => $veredicto,
                'recetadores' => [
                    'n_300' => count(array_filter($recetadores, fn ($r) => $r['distance'] <= 300)),
                    'n_500' => count($rec500), 'n_1000' => count($rec1k),
                    'distrito_activas' => $ipressDistrito,
                    'top' => array_slice($recetadores, 0, 10),
                ],
                'competencia' => [
                    'n_500' => count(array_filter($rivales, fn ($r) => $r['distance'] <= 500)),
                    'n_1000' => count($riv1k),
                    'mas_cercano_m' => $rivalMasCercano,
                    'distrito_total' => $boticasDistrito,
                    'top' => array_slice($rivales, 0, 10),
                ],
                'ratio_recetadores_por_botica' => $ratio,
                'seguridad' => $crimen,
                'morbilidad' => $morb,
                'generated_at' => now()->toIso8601String(),
            ];
            // 💰 Paisaje de precios de los rivales futuros (observatorio puro,
            // sin catálogo propio: el cliente aún no tiene botica).
            $codsRiv = array_values(array_unique(array_map(fn ($x) => $x['cod_estab'] ?? '', $riv1k)));
            $data['precios_zona'] = $this->preciosZona($cid, array_filter($codsRiv));
            // 🌍 Zonas sugeridas cerca, con mapa y motivos.
            $data['zonas_sugeridas'] = $this->zonasSugeridas($cid, $ubi['distrito'] ?? null);
            // 🧭 Plan de arranque: surtido, población objetivo y convenios.
            $data['plan_inicial'] = $this->planInicial($morb, array_slice($recetadores, 0, 25), $data['precios_zona']);
            $data['conclusiones'] = $this->conclusionesApertura($data);
            return $data;
        });

        return response()->json($payload);
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    private function norm(?string $s): ?string
    {
        if ($s === null || trim($s) === '') return null;
        return strtr(mb_strtoupper(trim($s)), ['Á' => 'A', 'É' => 'E', 'Í' => 'I', 'Ó' => 'O', 'Ú' => 'U', 'Ü' => 'U', 'Ñ' => 'N']);
    }

    private function haversine(float $lat1, float $lng1, float $lat2, float $lng2): float
    {
        $dLat = deg2rad($lat2 - $lat1);
        $dLng = deg2rad($lng2 - $lng1);
        $a = sin($dLat / 2) ** 2 + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * sin($dLng / 2) ** 2;
        return 2 * 6371000 * asin(min(1, sqrt($a)));
    }

    /** Distrito/provincia del punto: el establecimiento RENIPRESS más cercano. */
    private function ubicacionDesdePunto(float $lat, float $lng): ?array
    {
        try {
            if (! Schema::hasTable('renipress_establecimientos')) return null;
            $r = DB::table('renipress_establecimientos')
                ->whereNotNull('lat')
                ->whereBetween('lat', [$lat - 0.06, $lat + 0.06])
                ->whereBetween('lng', [$lng - 0.06, $lng + 0.06])
                ->selectRaw('distrito, provincia, departamento, ((lat - ?)^2 + (lng - ?)^2) AS d2', [$lat, $lng])
                ->orderBy('d2')->limit(1)->first();
            return $r ? ['distrito' => (string) $r->distrito, 'provincia' => (string) $r->provincia, 'departamento' => (string) $r->departamento] : null;
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** [recetadores, rivales] a ≤$radioM del punto, con nombre y distancia. */
    private function puntosCercanos(int $cid, float $lat, float $lng, int $radioM): array
    {
        $recetadores = [];
        $rivales = [];
        try {
            if (Schema::hasTable('renipress_establecimientos')) {
                $d = $radioM / 111000 + 0.002;
                foreach (DB::table('renipress_establecimientos')
                    ->whereNotNull('lat')->where('estado', 'ilike', '%activo%')
                    ->whereBetween('lat', [$lat - $d, $lat + $d])
                    ->whereBetween('lng', [$lng - $d, $lng + $d])
                    ->limit(400)->get(['nombre', 'distrito', 'lat', 'lng']) as $r) {
                    $m = (int) round($this->haversine($lat, $lng, (float) $r->lat, (float) $r->lng));
                    if ($m > $radioM) continue;
                    $recetadores[] = ['nombre' => (string) $r->nombre, 'distance' => $m, 'distrito' => (string) $r->distrito, 'lat' => (float) $r->lat, 'lng' => (float) $r->lng];
                }
                usort($recetadores, fn ($a, $b) => $a['distance'] <=> $b['distance']);
            }
            if (Schema::hasTable('digemid_establecimiento_geo')) {
                $vistos = [];
                foreach (DB::table('digemid_establecimiento_geo')
                    ->where('company_id', $cid)->where('estado', 'ok')
                    ->whereNotNull('lat')
                    ->whereIn('precision', ['ROOFTOP', 'RANGE_INTERPOLATED', 'GEOMETRIC_CENTER'])
                    ->get(['cod_estab', 'nombre', 'distrito', 'lat', 'lng']) as $r) {
                    $m = (int) round($this->haversine($lat, $lng, (float) $r->lat, (float) $r->lng));
                    if ($m > $radioM) continue;
                    $k = mb_strtoupper(trim((string) $r->nombre)) . '|' . round((float) $r->lat, 4) . '|' . round((float) $r->lng, 4);
                    if (isset($vistos[$k])) continue;
                    $vistos[$k] = true;
                    $rivales[] = ['cod_estab' => (string) $r->cod_estab, 'nombre' => (string) $r->nombre, 'distance' => $m, 'distrito' => (string) ($r->distrito ?? ''), 'lat' => (float) $r->lat, 'lng' => (float) $r->lng];
                }
                usort($rivales, fn ($a, $b) => $a['distance'] <=> $b['distance']);
            }
        } catch (\Throwable $e) {
            Log::warning('Impulso360 puntosCercanos: ' . $e->getMessage());
        }
        return [$recetadores, $rivales];
    }

    private function crimenDistrito(int $cid, ?string $distrito): array
    {
        $out = ['total' => null, 'tipo_top' => null, 'turno_top' => null];
        try {
            if (! $distrito || ! Schema::hasTable('geomarket_records')) return $out;
            $norm = $this->norm($distrito);
            $row = DB::table('geomarket_records')
                ->where('company_id', $cid)->where('dataset', 'crime_district')
                ->get(['distrito', 'metric', 'meta'])
                ->first(fn ($r) => $this->norm((string) $r->distrito) === $norm);
            if (! $row) return $out;
            $meta = is_string($row->meta) ? (json_decode($row->meta, true) ?: []) : [];
            $mat = $meta['por_materia'] ?? [];
            $tur = $meta['por_turno'] ?? [];
            arsort($mat);
            arsort($tur);
            return ['total' => (int) $row->metric, 'tipo_top' => array_key_first($mat), 'turno_top' => array_key_first($tur)];
        } catch (\Throwable $e) {
            return $out;
        }
    }

    private function morbilidadDistrito(?string $distrito, ?string $provincia): ?array
    {
        try {
            if (! $distrito || ! Schema::hasTable('salud_morbilidad_edad')) return null;
            $anio = (int) DB::table('salud_morbilidad_edad')->where('distrito', 'ilike', $distrito)->max('anio');
            if ($anio <= 0) return null;
            $base = DB::table('salud_morbilidad_edad')->where('anio', $anio)->where('distrito', 'ilike', $distrito);
            if ($provincia) $base->where('provincia', 'ilike', $provincia);
            $total = (int) (clone $base)->sum('casos');
            if ($total <= 0) return null;
            $top = (clone $base)->groupBy('codigo_cie', 'descripcion_cie')
                ->orderByDesc(DB::raw('SUM(casos)'))->limit(6)
                ->get(['codigo_cie', 'descripcion_cie', DB::raw('SUM(casos) AS casos')])
                ->map(fn ($t) => ['codigo' => (string) $t->codigo_cie, 'descripcion' => (string) $t->descripcion_cie, 'casos' => (int) $t->casos])->all();
            $etapas = [];
            foreach ((clone $base)->groupBy('etapa_vida')->orderByDesc(DB::raw('SUM(casos)'))
                ->get(['etapa_vida', DB::raw('SUM(casos) AS casos')]) as $e) {
                $topE = (clone $base)->where('etapa_vida', $e->etapa_vida)
                    ->groupBy('codigo_cie', 'descripcion_cie')
                    ->orderByDesc(DB::raw('SUM(casos)'))->limit(3)
                    ->get(['codigo_cie', 'descripcion_cie', DB::raw('SUM(casos) AS casos')])
                    ->map(fn ($t) => ['codigo' => (string) $t->codigo_cie, 'descripcion' => (string) $t->descripcion_cie, 'casos' => (int) $t->casos])->all();
                $etapas[] = ['etapa' => (string) $e->etapa_vida, 'casos' => (int) $e->casos, 'pct' => round($e->casos * 100 / $total, 1), 'top' => $topE];
            }
            return ['anio' => $anio, 'total' => $total, 'top' => $top, 'etapas' => $etapas, 'fuente' => 'REUNIS-HISMINSA'];
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** Score de apertura 0-100 con partes explicables (sin datos propios). */
    private function scoreApertura(int $rec500, int $rec1k, int $riv1k, ?int $rivalCercaM, ?int $denuncias, ?float $ratio): array
    {
        $parts = [];
        $parts[] = ['k' => 'demanda', 'label' => 'Demanda clínica', 'v' => min(100, 25 + $rec500 * 8 + $rec1k * 2)];
        // Competencia: menos rivales cerca = mejor; un rival a <100 m castiga.
        $comp = max(15, 95 - $riv1k * 9 - (($rivalCercaM !== null && $rivalCercaM < 100) ? 20 : 0));
        $parts[] = ['k' => 'competencia', 'label' => 'Espacio competitivo', 'v' => $comp];
        if ($denuncias !== null) {
            $parts[] = ['k' => 'seguridad', 'label' => 'Seguridad', 'v' => $denuncias < 300 ? 78 : ($denuncias < 800 ? 62 : ($denuncias < 1500 ? 48 : ($denuncias < 2500 ? 36 : 25)))];
        }
        if ($ratio !== null) {
            $parts[] = ['k' => 'gap', 'label' => 'Demanda desatendida', 'v' => min(100, (int) round($ratio * 18))];
        }
        $value = (int) round(array_sum(array_map(fn ($p) => $p['v'], $parts)) / max(1, count($parts)));
        return ['value' => $value, 'parts' => $parts];
    }

    /** Conclusiones de apertura: IA sobre el JSON, respaldo determinístico. */
    private function conclusionesApertura(array $d): array
    {
        $r = $d['recetadores'];
        $c = $d['competencia'];
        $fallback = array_values(array_filter([
            'Veredicto preliminar: apertura ' . mb_strtolower($d['veredicto']) . ' con score ' . $d['score']['value'] . '/100 en ' . ($d['distrito'] ?? 'la zona') . '.',
            'Demanda: ' . $r['n_500'] . ' recetadores a ≤500 m y ' . $r['n_1000'] . ' a ≤1 km (' . $r['distrito_activas'] . ' IPRESS activas en el distrito).',
            'Competencia: ' . $c['n_1000'] . ' boticas a ≤1 km' . ($c['mas_cercano_m'] !== null ? ', la más cercana a ' . $c['mas_cercano_m'] . ' m' : '') . '.',
            $d['ratio_recetadores_por_botica'] !== null ? 'El distrito tiene ' . $d['ratio_recetadores_por_botica'] . ' recetadores por botica: ' . ($d['ratio_recetadores_por_botica'] >= 3 ? 'demanda desatendida a favor.' : 'mercado ya bien servido.') : null,
            ($d['seguridad']['total'] ?? null) !== null ? 'Seguridad: ' . number_format($d['seguridad']['total']) . ' denuncias PNP en el distrito' . ($d['seguridad']['turno_top'] ? ' (turno crítico: ' . $d['seguridad']['turno_top'] . ')' : '') . '.' : null,
        ]));
        $ia = $this->narrate(
            'consultor senior de factibilidad y apertura de boticas en Perú',
            array_diff_key($d, ['conclusiones' => 1]),
            'redacta un VEREDICTO ejecutivo para tu cliente que evalúa abrir una botica en esta dirección: exactamente 6 puntos numerados (1. a 6.) — 1) veredicto claro (abrir / abrir con condiciones / no abrir) con el porqué, 2) demanda clínica y población objetivo (usa plan_inicial.poblacion_objetivo), 3) competencia y precios de la zona, 4) surtido inicial concreto (usa plan_inicial.productos_ancla y categorias_por_salud), 5) convenios recomendados con nombres (usa plan_inicial.convenios_sugeridos), 6) riesgos y siguiente paso. Máximo 2 frases por punto, siempre con cifras y nombres del JSON.',
            800
        );
        if ($ia) {
            $lineas = array_values(array_filter(array_map('trim', preg_split('/\n+|(?=\d\.\s)/u', $ia)), fn ($l) => mb_strlen($l) > 15));
            if (count($lineas) >= 3) return ['items' => array_slice($lineas, 0, 6), 'ia' => true];
        }
        return ['items' => $fallback, 'ia' => false];
    }

    /**
     * Paisaje de precios de la zona: los productos MÁS presentes entre los
     * rivales cercanos con su precio por unidad (mediana/min/max). Observatorio
     * puro — no requiere emparejamiento ni catálogo propio.
     */
    private function preciosZona(int $cid, array $cods): array
    {
        $out = ['n_boticas_muestra' => count($cods), 'items' => []];
        try {
            if (! $cods || ! Schema::hasTable('digemid_precio_detalle')) return $out;
            $ph = implode(',', array_fill(0, count($cods), '?'));
            $unit = "COALESCE(mp.precio2, mp.precio1 / NULLIF(NULLIF(regexp_replace(COALESCE(mp.datos_adicionales->>'fracciones',''), '[^0-9]', '', 'g'), '')::numeric, 0), mp.precio1)";
            $rows = DB::select("
                SELECT mp.nombre_producto, COALESCE(mp.concent,'') AS concent,
                       COUNT(DISTINCT mp.cod_estab) AS n_boticas,
                       PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY {$unit}) AS mediana,
                       MIN({$unit}) AS minimo, MAX({$unit}) AS maximo
                  FROM digemid_precio_detalle mp
                 WHERE mp.company_id = ? AND mp.cod_estab IN ({$ph})
                   AND mp.nombre_producto IS NOT NULL AND {$unit} > 0
                 GROUP BY mp.nombre_producto, COALESCE(mp.concent,'')
                HAVING COUNT(DISTINCT mp.cod_estab) >= 2
                 ORDER BY COUNT(DISTINCT mp.cod_estab) DESC, mp.nombre_producto
                 LIMIT 10
            ", array_merge([$cid], array_values($cods)));
            $out['items'] = array_map(fn ($r) => [
                'producto' => (string) $r->nombre_producto,
                'concent' => (string) $r->concent,
                'n_boticas' => (int) $r->n_boticas,
                'mediana' => round((float) $r->mediana, 2),
                'minimo' => round((float) $r->minimo, 2),
                'maximo' => round((float) $r->maximo, 2),
            ], $rows);
        } catch (\Throwable $e) {
            Log::warning('Impulso360 preciosZona: ' . $e->getMessage());
        }
        return $out;
    }

    /** Top 3 distritos vecinos por demanda desatendida, con mapa y motivos. */
    private function zonasSugeridas(int $cid, ?string $distritoActual): array
    {
        try {
            if (! $distritoActual || ! Schema::hasTable('renipress_establecimientos')) return [];
            $norm = $this->norm($distritoActual);
            $prov = DB::table('renipress_establecimientos')
                ->whereRaw("translate(upper(distrito),'ÁÉÍÓÚÜÑ','AEIOUUN') = ?", [$norm])
                ->value('provincia');
            if (! $prov) return [];

            $ipress = DB::table('renipress_establecimientos')
                ->where('provincia', $prov)->where('estado', 'ilike', '%activo%')
                ->groupBy('distrito')->selectRaw('distrito, count(*) n, avg(lat) clat, avg(lng) clng')
                ->havingRaw('count(*) >= 5')->get();
            $boticas = Schema::hasTable('digemid_establecimiento_geo')
                ? DB::table('digemid_establecimiento_geo')->where('company_id', $cid)->where('estado', 'ok')
                    ->groupBy(DB::raw("translate(upper(COALESCE(distrito,'')),'ÁÉÍÓÚÜÑ','AEIOUUN')"))
                    ->selectRaw("translate(upper(COALESCE(distrito,'')),'ÁÉÍÓÚÜÑ','AEIOUUN') d, count(*) n")
                    ->pluck('n', 'd')
                : collect();

            $out = [];
            foreach ($ipress as $row) {
                $dn = $this->norm($row->distrito);
                if ($dn === $norm) continue;
                $b = (int) ($boticas[$dn] ?? 0);
                $ratio = round($row->n / max(1, $b), 1);
                $crimen = $this->crimenDistrito($cid, $row->distrito);
                $motivos = array_values(array_filter([
                    $row->n . ' IPRESS activas generando recetas (RENIPRESS)',
                    $b > 0 ? "solo {$b} boticas geocodificadas compitiendo" : 'sin boticas geocodificadas registradas — mercado por mapear',
                    "{$ratio} recetadores por botica: " . ($ratio >= 3 ? 'demanda desatendida' : 'mercado competido'),
                    ($crimen['total'] ?? null) !== null ? number_format($crimen['total']) . ' denuncias PNP en el distrito' : null,
                ]));
                $out[] = [
                    'distrito' => (string) $row->distrito, 'provincia' => (string) $prov,
                    'ipress_activas' => (int) $row->n, 'boticas_geo' => $b,
                    'ratio' => $ratio, 'denuncias' => $crimen['total'],
                    'motivos' => $motivos,
                    'centro' => ($row->clat && $row->clng) ? ['lat' => round((float) $row->clat, 6), 'lng' => round((float) $row->clng, 6)] : null,
                ];
            }
            usort($out, fn ($a, $b2) => [$b2['ratio'], $b2['ipress_activas']] <=> [$a['ratio'], $a['ipress_activas']]);
            $out = array_slice($out, 0, 3);

            foreach ($out as $k => $z) {
                if (! $z['centro']) continue;
                [$recM, $rivM] = $this->puntosCercanos($cid, $z['centro']['lat'], $z['centro']['lng'], 1500);
                $out[$k]['mapa_b64'] = $this->staticMapB64($z['centro']['lat'], $z['centro']['lng'], 14, array_slice($rivM, 0, 10), array_slice($recM, 0, 10));
            }
            return $out;
        } catch (\Throwable $e) {
            Log::warning('Impulso360 zonasSugeridas: ' . $e->getMessage());
            return [];
        }
    }

    /** Static Map base64 (key SOLO en servidor). */
    private function staticMapB64(float $lat, float $lng, int $zoom, array $rojos, array $morados): ?string
    {
        try {
            $key = (string) env('GOOGLE_MAPS_API_KEY', '');
            if ($key === '') return null;
            $qs = http_build_query(['center' => $lat . ',' . $lng, 'zoom' => $zoom, 'size' => '640x300',
                'scale' => 2, 'maptype' => 'roadmap', 'language' => 'es', 'key' => $key]);
            $qs .= '&markers=' . rawurlencode('size:mid|color:blue|' . $lat . ',' . $lng);
            $r = array_values(array_filter($rojos, fn ($x) => isset($x['lat'], $x['lng'])));
            if ($r) $qs .= '&markers=' . rawurlencode('size:small|color:red|' . implode('|', array_map(fn ($x) => $x['lat'] . ',' . $x['lng'], $r)));
            $m = array_values(array_filter($morados, fn ($x) => isset($x['lat'], $x['lng'])));
            if ($m) $qs .= '&markers=' . rawurlencode('size:small|color:purple|' . implode('|', array_map(fn ($x) => $x['lat'] . ',' . $x['lng'], $m)));
            $path = '/maps/api/staticmap?' . $qs;
            $secret = (string) env('GOOGLE_MAPS_URL_SECRET', '');
            if ($secret !== '' && ($dec = base64_decode(strtr($secret, '-_', '+/'))) !== false) {
                $sig = strtr(base64_encode(hash_hmac('sha1', $path, $dec, true)), '+/', '-_');
                $path .= '&signature=' . $sig;
            }
            $resp = Http::timeout(20)->get('https://maps.googleapis.com' . $path);
            return $resp->successful() ? base64_encode($resp->body()) : null;
        } catch (\Throwable $e) {
            return null;
        }
    }

    /**
     * Plan de arranque para el cliente que abre: población objetivo (etapas de
     * vida dominantes), surtido inicial (productos ANCLA = los que ya venden
     * los rivales cercanos, + categorías derivadas de la morbilidad por reglas
     * CIE-10) y candidatos a CONVENIO (solo recetadores privados: los públicos
     * MINSA no derivan a boticas). Nada inventado: cada sugerencia lleva su
     * evidencia (casos, nº de boticas o distancia).
     */
    private function planInicial(?array $morb, array $recetadores, array $preciosZona): array
    {
        $plan = ['poblacion_objetivo' => [], 'productos_ancla' => [], 'categorias_por_salud' => [], 'convenios_sugeridos' => []];

        // 👥 Población objetivo: etapas dominantes de la morbilidad.
        $etiquetas = ['00-11a' => 'niños (0-11)', '12-17a' => 'adolescentes (12-17)', '18-29a' => 'jóvenes (18-29)', '30-59a' => 'adultos (30-59)', '60a >' => 'adultos mayores (60+)', '60a>' => 'adultos mayores (60+)'];
        foreach (array_slice($morb['etapas'] ?? [], 0, 2) as $e) {
            $plan['poblacion_objetivo'][] = [
                'segmento' => $etiquetas[$e['etapa']] ?? $e['etapa'],
                'pct' => $e['pct'],
                'motivo' => implode(', ', array_map(fn ($t) => $t['descripcion'], array_slice($e['top'] ?? [], 0, 2))),
            ];
        }

        // 📦 Productos ANCLA: lo que ya venden los rivales cercanos (con precio
        // de referencia de la zona) — el arranque de stock más seguro que existe.
        foreach (array_slice($preciosZona['items'] ?? [], 0, 8) as $it) {
            $plan['productos_ancla'][] = [
                'producto' => trim($it['producto'] . ' ' . $it['concent']),
                'precio_ref' => $it['mediana'],
                'evidencia' => $it['n_boticas'] . ' boticas cercanas lo venden',
            ];
        }

        // 🩺 Categorías por morbilidad: mapa por prefijo CIE-10 (reglas, no IA).
        $mapa = [
            ['J', 'Respiratorio', 'antigripales, antitusivos, paracetamol/ibuprofeno, descongestionantes'],
            ['A0', 'Digestivo/EDA', 'sales de rehidratación, antidiarreicos, probióticos'],
            ['K0', 'Salud bucal', 'analgésicos dentales, colutorios, higiene oral'],
            ['K2', 'Gastritis/digestivo', 'omeprazol, antiácidos, dimeticona'],
            ['K5', 'Digestivo', 'antiespasmódicos, laxantes suaves, probióticos'],
            ['I1', 'Hipertensión', 'losartán, enalapril, amlodipino (genéricos de receta continua)'],
            ['E1', 'Diabetes', 'metformina, glibenclamida, tiras reactivas'],
            ['E6', 'Metabólico/sobrepeso', 'multivitamínicos, suplementos, control de peso'],
            ['M', 'Dolor osteomuscular', 'AINEs, relajantes musculares, parches y geles'],
            ['N3', 'Urinario', 'antibióticos de receta común, fitoterapia urinaria'],
            ['L', 'Dermatológico', 'cremas dérmicas, antihistamínicos, protectores'],
            ['F', 'Salud mental', 'derivación con receta; magnesio, valeriana en libre'],
            ['H1', 'Oftálmico', 'lágrimas artificiales, antialérgicos oculares'],
            ['R05', 'Tos', 'antitusivos y expectorantes'],
        ];
        $vistos = [];
        foreach (array_slice($morb['top'] ?? [], 0, 8) as $t) {
            $cie = mb_strtoupper((string) $t['codigo']);
            foreach ($mapa as [$pref, $cat, $det]) {
                if (str_starts_with($cie, $pref) && ! isset($vistos[$cat])) {
                    $vistos[$cat] = true;
                    $plan['categorias_por_salud'][] = [
                        'categoria' => $cat, 'productos' => $det,
                        'evidencia' => $t['descripcion'] . ' (' . number_format($t['casos']) . ' casos)',
                    ];
                    break;
                }
            }
        }

        // 🤝 Convenios: recetadores PRIVADOS cercanos (públicos MINSA fuera).
        $publico = '/HOSPITAL|CENTRO DE SALUD|PUESTO DE SALUD|\bC\.?S\.?\b|\bP\.?S\.?\b|MICRO RED|ESSALUD/u';
        $tipos = [
            ['ODONTO', 'Odontológico'], ['DENTAL', 'Odontológico'], ['CLINICA', 'Clínica'],
            ['POLICLINICO', 'Policlínico'], ['CENTRO MEDICO', 'Centro médico'], ['CENTRO MÉDICO', 'Centro médico'],
            ['LABORATORIO', 'Laboratorio'], ['CONSULTORIO', 'Consultorio'], ['OFTALMOLOG', 'Oftalmológico'],
            ['VETERINAR', null], // fuera
        ];
        foreach ($recetadores as $r) {
            if (count($plan['convenios_sugeridos']) >= 6) break;
            $n = mb_strtoupper($r['nombre']);
            if (preg_match($publico, $n)) continue;
            $tipo = 'Centro privado';
            $excluir = false;
            foreach ($tipos as [$kw, $lbl]) {
                if (str_contains($n, $kw)) { if ($lbl === null) { $excluir = true; } else { $tipo = $lbl; } break; }
            }
            if ($excluir) continue;
            $plan['convenios_sugeridos'][] = [
                'nombre' => $r['nombre'], 'tipo' => $tipo, 'distance' => $r['distance'],
                'accion' => $tipo === 'Odontológico' ? 'convenio de derivación + línea de salud bucal'
                    : ($tipo === 'Laboratorio' ? 'derivación cruzada de pacientes' : 'convenio de derivación de recetas'),
            ];
        }
        return $plan;
    }

    /** GET a Google con la key del servidor. */
    private function google(string $url, array $params): ?array
    {
        $params = array_filter($params, fn ($v) => $v !== null);
        $params['key'] = (string) env('GOOGLE_MAPS_API_KEY', '');
        if ($params['key'] === '') return null;
        try {
            $r = Http::timeout(15)->get($url, $params);
            if (! $r->successful()) return null;
            $j = $r->json();
            return in_array($j['status'] ?? '', ['OK', 'ZERO_RESULTS'], true) ? $j : null;
        } catch (\Throwable $e) {
            Log::warning('Impulso360 google: ' . $e->getMessage());
            return null;
        }
    }
}
