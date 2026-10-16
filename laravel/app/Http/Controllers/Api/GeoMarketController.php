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

/**
 * GeoMarketController — microapp "GeoMarket OSM" (geomarket).
 *
 * Inteligencia geográfica del mercado con datos REALES de OpenStreetMap:
 *   · Competencia por radio (farmacias/boticas alrededor).
 *   · Generadores de demanda (hospitales, clínicas, consultorios, colegios,
 *     mercados y supermercados).
 *   · Score de potencial 0-100 del punto (demanda vs competencia), explicable.
 *   · Candidatos de expansión: generadores de demanda SIN farmacia cerca.
 *
 * Fuentes públicas (siempre desde el backend, nunca desde el navegador):
 *   - Overpass API (POIs) con mirrors y caché de 24 h por zona.
 *   - Nominatim (geocodificación) con caché de 7 días.
 * Solo recibe información agregada; nunca datos personales de clientes
 * (doc APP-02 §20). La ubicación de la botica se guarda en la configuración
 * de la instalación (core_app_installations.settings).
 */
class GeoMarketController extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG = 'geomarket';
    private const APP_NAME = 'GeoMarket OSM';
    private const UA = 'PjgFactSalud-GeoMarket/1.0 (soporte@pjgfactsalud.com.pe)';

    private const OVERPASS_MIRRORS = [
        'https://overpass-api.de/api/interpreter',
        'https://overpass.private.coffee/api/interpreter',
        'https://overpass.kumi.systems/api/interpreter',
    ];

    // Radio máximo de análisis (m) y umbral de "sin farmacia cerca" para expansión.
    private const SCAN_RADIUS = 2000;
    private const GAP_THRESHOLD = 400;

    // ── Endpoints ─────────────────────────────────────────────────────────────

    /** Análisis completo del punto: score, competencia, demanda, expansión, veredicto. */
    public function overview(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $loc = $this->location($cid);
        if (! $loc) {
            return response()->json(['needs_location' => true, 'message' => 'Configura primero la ubicación de tu botica.']);
        }

        $pois = $this->fetchPois($loc['lat'], $loc['lng']);
        if ($pois === null) {
            return response()->json([
                'message' => 'OpenStreetMap no respondió en este momento. Vuelve a intentar en unos minutos.',
            ], 503);
        }

        // Clasificar y calcular distancia/rumbo desde la botica.
        $pharmacies = [];
        $health = [];
        $generators = [];
        $traffic = [];
        foreach ($pois as $p) {
            $d = $this->haversine($loc['lat'], $loc['lng'], $p['lat'], $p['lng']);
            if ($d > self::SCAN_RADIUS) continue;
            $item = [
                'name'     => $p['name'],
                'kind'     => $p['kind'],
                'lat'      => $p['lat'],
                'lng'      => $p['lng'],
                'distance' => (int) round($d),
                'bearing'  => (int) round($this->bearing($loc['lat'], $loc['lng'], $p['lat'], $p['lng'])),
                'osm_url'  => 'https://www.openstreetmap.org/?mlat=' . $p['lat'] . '&mlon=' . $p['lng'] . '#map=18/' . $p['lat'] . '/' . $p['lng'],
            ];
            if ($p['group'] === 'pharmacy' && $d > 25) {          // >25 m: excluir la propia botica
                $item['is_chain'] = (bool) ($p['is_chain'] ?? false);
                $pharmacies[] = $item;
            } elseif ($p['group'] === 'health') {
                $health[] = $item;
            } elseif ($p['group'] === 'generator') {
                $generators[] = $item;
            } elseif ($p['group'] === 'traffic') {
                $traffic[] = $item;
            }
        }
        usort($pharmacies, fn ($a, $b) => $a['distance'] <=> $b['distance']);
        usort($health, fn ($a, $b) => $a['distance'] <=> $b['distance']);
        usort($generators, fn ($a, $b) => $a['distance'] <=> $b['distance']);
        usort($traffic, fn ($a, $b) => $a['distance'] <=> $b['distance']);

        $within = fn (array $arr, int $m) => count(array_filter($arr, fn ($x) => $x['distance'] <= $m));

        // ── Competencia: cadenas vs independientes ────────────────────────────
        $chains1km = count(array_filter($pharmacies, fn ($p) => $p['is_chain'] && $p['distance'] <= 1000));
        $indep1km = $within($pharmacies, 1000) - $chains1km;

        // ── Cuadrantes: dónde está saturado y dónde no (farmacias ≤1 km) ─────
        $quadrants = ['norte' => 0, 'este' => 0, 'sur' => 0, 'oeste' => 0];
        foreach ($pharmacies as $p) {
            if ($p['distance'] > 1000) continue;
            $b = $p['bearing'];
            if ($b >= 315 || $b < 45) $quadrants['norte']++;
            elseif ($b < 135) $quadrants['este']++;
            elseif ($b < 225) $quadrants['sur']++;
            else $quadrants['oeste']++;
        }
        asort($quadrants);
        $openQuadrant = array_key_first($quadrants);

        // ── Flujo peatonal (paraderos, bancos/cajeros, comida a ≤800 m) ──────
        $busStops = count(array_filter($traffic, fn ($t) => $t['kind'] === 'bus_stop'));
        $banks = count(array_filter($traffic, fn ($t) => in_array($t['kind'], ['bank', 'atm'], true)));
        $food = count(array_filter($traffic, fn ($t) => in_array($t['kind'], ['restaurant', 'fast_food', 'cafe'], true)));

        // ── Score de potencial v2 (0-100, explicable) ─────────────────────────
        $weights = ['hospital' => 3, 'clinic' => 2, 'doctors' => 1, 'dentist' => 1];
        $demandPts = 0;
        foreach ($health as $h) {
            if ($h['distance'] <= 1000) $demandPts += $weights[$h['kind']] ?? 1;
        }
        $demandPts += min(10, $within($generators, 1000));          // colegios/mercados suman hasta 10
        $demandScore = min(30, $demandPts * 2);                      // cap 30

        $trafficScore = min(15, (int) round($busStops * 1 + $banks * 1 + $food * 0.4));

        $comp1km = $within($pharmacies, 1000);
        // Las cadenas pesan más: presión de precios y surtido superior.
        $competitionPenalty = min(40, $chains1km * 5 + $indep1km * 3);

        $nearest = $pharmacies[0]['distance'] ?? null;
        $distanceBonus = $nearest === null ? 10 : ($nearest >= 500 ? 10 : ($nearest >= 250 ? 5 : 0));

        $score = max(0, min(100, 50 + $demandScore + $trafficScore - $competitionPenalty + $distanceBonus));

        // ── Candidatos de expansión: demanda sin farmacia cerca ──────────────
        $expansion = [];
        foreach ($health as $h) {
            $nearestPharm = null;
            foreach ($pharmacies as $ph) {
                $d = $this->haversine($h['lat'], $h['lng'], $ph['lat'], $ph['lng']);
                if ($nearestPharm === null || $d < $nearestPharm) $nearestPharm = $d;
            }
            // También contra la propia botica.
            $dOwn = $this->haversine($h['lat'], $h['lng'], $loc['lat'], $loc['lng']);
            $nearestPharm = $nearestPharm === null ? $dOwn : min($nearestPharm, $dOwn);
            if ($nearestPharm > self::GAP_THRESHOLD) {
                $expansion[] = [
                    'name'      => $h['name'],
                    'kind'      => $h['kind'],
                    'distance'  => $h['distance'],
                    'gap'       => (int) round($nearestPharm),
                    'osm_url'   => $h['osm_url'],
                    'detail'    => 'Genera demanda de salud y la farmacia más cercana está a ' . (int) round($nearestPharm) . ' m.',
                ];
            }
        }
        usort($expansion, fn ($a, $b) => $b['gap'] <=> $a['gap']);
        $expansion = array_slice($expansion, 0, 10);

        $kpis = [
            'score'            => $score,
            'farmacias_500m'   => $within($pharmacies, 500),
            'farmacias_1km'    => $comp1km,
            'farmacias_2km'    => count($pharmacies),
            'cadenas_1km'      => $chains1km,
            'independientes_1km' => $indep1km,
            'centros_salud_1km'=> $within($health, 1000),
            'generadores_1km'  => $within($generators, 1000),
            'paraderos_800m'   => $busStops,
            'bancos_1km'       => $banks,
            'comida_800m'      => $food,
            'farmacia_mas_cercana_m' => $nearest,
            'cuadrante_libre'  => $openQuadrant,
            'zonas_expansion'  => count($expansion),
        ];

        $scoreParts = [
            'base' => 50,
            'demanda' => "+{$demandScore} (centros de salud, colegios y mercados a 1 km)",
            'flujo peatonal' => "+{$trafficScore} ({$busStops} paraderos, {$banks} bancos/cajeros, {$food} locales de comida cerca)",
            'competencia' => "-{$competitionPenalty} ({$chains1km} cadenas y {$indep1km} independientes a 1 km)",
            'distancia' => "+{$distanceBonus} (competidor más cercano a " . ($nearest === null ? '>2 km' : $nearest . ' m') . ')',
        ];

        $fallback = "Tu punto obtiene {$score}/100: " . $within($health, 1000) . ' centros de salud y ' . $within($generators, 1000) . " generadores de tráfico a 1 km, contra {$comp1km} farmacias competidoras ({$chains1km} de cadena). El cuadrante con menos competencia es el {$openQuadrant}. "
            . (count($expansion) ? 'Hay ' . count($expansion) . ' zonas cercanas con demanda de salud y sin farmacia a menos de ' . self::GAP_THRESHOLD . ' m: candidatas para un segundo local o reparto dirigido.' : 'No se detectan zonas desatendidas relevantes en el radio analizado.');
        $verdict = $this->narrate(
            'el analista de expansión de una botica peruana',
            ['kpis' => $kpis, 'score_desglose' => $scoreParts, 'cuadrantes_farmacias_1km' => $quadrants, 'top_expansion' => array_map(fn ($e) => $e['name'] . ' (sin farmacia a ' . $e['gap'] . ' m)', array_slice($expansion, 0, 3))],
            'resume en 2 o 3 oraciones qué tan bueno es el punto actual y dónde está la mejor oportunidad geográfica.'
        ) ?? $fallback;

        return response()->json([
            'location'   => $loc,
            'kpis'       => $kpis,
            'score'      => ['value' => $score, 'parts' => $scoreParts],
            'quadrants'  => $quadrants,
            'verdict'    => $verdict,
            'ai'         => $verdict !== $fallback,
            'pharmacies' => array_slice($pharmacies, 0, 40),
            'health'     => array_slice($health, 0, 40),
            'generators' => array_slice($generators, 0, 40),
            'traffic'    => array_slice($traffic, 0, 60),
            'expansion'  => $expansion,
            'radius'     => self::SCAN_RADIUS,
            'source'     => 'OpenStreetMap (Overpass API) · datos con caché de 24 h',
        ]);
    }

    /**
     * ESTUDIO DE MERCADO completo: cruza la zona (OSM) con las ventas REALES
     * del negocio y lo redacta un analista IA. Secciones cuantitativas siempre
     * determinísticas (verificables); la IA solo interpreta. Caché 24 h.
     */
    public function marketStudy(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $key = "geomkt:study:{$cid}";
        if ($request->boolean('fresh')) Cache::forget($key);
        $cached = Cache::get($key);
        if ($cached !== null) return response()->json($cached);

        // Base geográfica: reutiliza el análisis del overview.
        $ovResp = $this->overview($request);
        $ov = json_decode($ovResp->getContent(), true);
        if ($ovResp->getStatusCode() !== 200 || ! isset($ov['kpis'])) return $ovResp;
        $k = $ov['kpis'];

        // ── Datos INTERNOS reales del negocio (últimos 90 días) ───────────────
        $d90 = now()->subDays(90);
        $s = DB::selectOne(
            "SELECT COALESCE(SUM(total),0) AS ventas, COUNT(*) AS tickets
             FROM sales WHERE company_id = ? AND created_at >= ? AND {$this->notVoid()}",
            [$cid, $d90]
        );
        $topCats = DB::select(
            "SELECT COALESCE(c.name,'Sin categoría') AS name, COALESCE(SUM(si.total),0) AS revenue
             FROM sale_items si JOIN sales s ON s.id = si.sale_id
             LEFT JOIN products p ON p.id = si.product_id LEFT JOIN categories c ON c.id = p.category_id
             WHERE si.company_id = ? AND s.created_at >= ? AND {$this->notVoid('s')}
             GROUP BY COALESCE(c.name,'Sin categoría') ORDER BY revenue DESC LIMIT 3",
            [$cid, $d90]
        );
        $ventas90 = round((float) $s->ventas, 2);
        $tickets90 = (int) $s->tickets;
        $ticketProm = $tickets90 > 0 ? round($ventas90 / $tickets90, 2) : 0;
        $internal = [
            'ventas_90d'      => $ventas90,
            'tickets_90d'     => $tickets90,
            'ticket_promedio' => $ticketProm,
            'ventas_mes_est'  => round($ventas90 / 3, 2),
            'top_categorias'  => array_map(fn ($c) => ['name' => $c->name, 'revenue' => round((float) $c->revenue, 2)], $topCats),
        ];

        // ── Secciones determinísticas (todo verificable) ──────────────────────
        $fmt = fn ($v) => number_format($v, 2);
        $quad = $ov['quadrants'] ?? [];
        $sections = [];
        $sections[] = ['icon' => '📍', 'title' => 'El punto', 'body' =>
            'Ubicación: ' . ($ov['location']['address'] ?: ($ov['location']['lat'] . ', ' . $ov['location']['lng'])) . ". Score de potencial: {$k['score']}/100. "
            . 'Desglose — ' . implode(' · ', array_map(fn ($kk, $v) => "{$kk}: {$v}", array_keys($ov['score']['parts']), $ov['score']['parts'])) . '.'];
        $sections[] = ['icon' => '⚔️', 'title' => 'Competencia', 'body' =>
            "{$k['farmacias_2km']} farmacias en 2 km ({$k['farmacias_500m']} a 500 m, {$k['farmacias_1km']} a 1 km). "
            . "A 1 km: {$k['cadenas_1km']} son cadenas y {$k['independientes_1km']} independientes. "
            . 'Competidor más cercano a ' . ($k['farmacia_mas_cercana_m'] === null ? 'más de 2 km' : $k['farmacia_mas_cercana_m'] . ' m') . '. '
            . 'Por cuadrante (1 km): ' . implode(', ', array_map(fn ($q, $n) => "{$q} {$n}", array_keys($quad), $quad)) . " — el menos saturado es el {$k['cuadrante_libre']}."];
        $sections[] = ['icon' => '🏥', 'title' => 'Demanda y flujo peatonal', 'body' =>
            "{$k['centros_salud_1km']} centros de salud a 1 km (recetas y compra recurrente) y {$k['generadores_1km']} generadores de tráfico (colegios, mercados, supermercados). "
            . "Flujo peatonal cercano: {$k['paraderos_800m']} paraderos (800 m), {$k['bancos_1km']} bancos/cajeros (1 km) y {$k['comida_800m']} locales de comida (800 m)."];
        $sections[] = ['icon' => '🧾', 'title' => 'Tu negocio en este mercado', 'body' =>
            'Últimos 90 días: S/ ' . $fmt($ventas90) . " en {$tickets90} tickets (ticket promedio S/ " . $fmt($ticketProm) . '), ≈ S/ ' . $fmt($internal['ventas_mes_est']) . ' al mes. '
            . ($topCats ? 'Categorías que sostienen la venta: ' . implode(', ', array_map(fn ($c) => $c->name, $topCats)) . '.' : 'Aún sin historia de categorías suficiente.')];
        if (! empty($ov['expansion'])) {
            $sections[] = ['icon' => '🚀', 'title' => 'Oportunidades de expansión', 'body' =>
                count($ov['expansion']) . ' zonas con demanda de salud y SIN farmacia a menos de ' . self::GAP_THRESHOLD . ' m: '
                . implode('; ', array_map(fn ($e) => $e['name'] . ' (farmacia más cercana a ' . $e['gap'] . ' m)', array_slice($ov['expansion'], 0, 5))) . '.'];
        }

        // ── Análisis del analista (IA con contexto controlado) ────────────────
        $analysis = $this->narrate(
            'un analista senior de mercado farmacéutico peruano',
            [
                'zona' => $k, 'cuadrantes' => $quad, 'score_desglose' => $ov['score']['parts'],
                'negocio' => $internal,
                'expansion' => array_map(fn ($e) => $e['name'] . ' gap ' . $e['gap'] . 'm', array_slice($ov['expansion'] ?? [], 0, 5)),
            ],
            'redacta el ANÁLISIS de un estudio de mercado en 3 párrafos cortos: (1) posición competitiva del punto, (2) cómo capitalizar la demanda y el flujo peatonal de la zona conectándolo con las categorías que ya vende, (3) tres recomendaciones concretas y priorizadas (exhibición, convenios con centros de salud cercanos, delivery hacia el cuadrante libre o zonas sin farmacia). Sé específico con los números del JSON.',
            900
        );
        $ai = $analysis !== null;
        if (! $analysis) {
            $analysis = "Posición: con {$k['farmacias_1km']} farmacias a 1 km ({$k['cadenas_1km']} cadenas), la diferenciación debe venir por servicio y disponibilidad, no por precio. "
                . "La demanda cercana ({$k['centros_salud_1km']} centros de salud, {$k['paraderos_800m']} paraderos) favorece la compra de paso: exhibe lo de alta rotación hacia la calle. "
                . "Recomendaciones: 1) prioriza convenios/referencias con los centros de salud a menos de 1 km; 2) refuerza delivery hacia el cuadrante {$k['cuadrante_libre']} y las zonas sin farmacia detectadas; 3) defiende tus categorías fuertes (" . implode(', ', array_map(fn ($c) => $c->name, array_slice($topCats, 0, 2))) . ') con surtido constante.';
        }
        $sections[] = ['icon' => '🧠', 'title' => 'Análisis del analista' . ($ai ? ' (IA)' : ''), 'body' => $analysis];

        $payload = [
            'sections'     => $sections,
            'internal'     => $internal,
            'ai'           => $ai,
            'generated_at' => now()->toIso8601String(),
            'source'       => 'OpenStreetMap + ventas reales del negocio (90 días)',
        ];
        Cache::put($key, $payload, 86400);

        return response()->json($payload);
    }

    /** Busca direcciones (Nominatim) para configurar la ubicación. */
    public function geocode(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;

        $q = trim((string) $request->query('q', ''));
        if (mb_strlen($q) < 4) {
            return response()->json(['message' => 'Escribe al menos 4 caracteres.'], 422);
        }

        $key = 'geomkt:geo:' . md5(mb_strtolower($q));
        $results = Cache::remember($key, 7 * 86400, function () use ($q) {
            try {
                $r = Http::timeout(15)
                    ->withHeaders(['User-Agent' => self::UA])
                    ->get('https://nominatim.openstreetmap.org/search', [
                        'q' => $q, 'format' => 'json', 'limit' => 5,
                        'countrycodes' => 'pe', 'addressdetails' => 0,
                    ]);
                if (! $r->successful()) return null;
                return array_map(fn ($x) => [
                    'label' => $x['display_name'] ?? '',
                    'lat'   => (float) ($x['lat'] ?? 0),
                    'lng'   => (float) ($x['lon'] ?? 0),
                ], $r->json() ?: []);
            } catch (\Throwable $e) {
                Log::warning('GeoMarket Nominatim: ' . $e->getMessage());
                return null;
            }
        });

        if ($results === null) {
            Cache::forget($key);
            return response()->json(['message' => 'El buscador de direcciones no respondió. Intenta de nuevo o ingresa las coordenadas manualmente.'], 503);
        }

        return response()->json(['results' => $results]);
    }

    /** Guarda la ubicación de la botica en la configuración de la instalación. */
    public function saveLocation(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $lat = (float) $request->input('lat');
        $lng = (float) $request->input('lng');
        // Perú continental aprox: lat -18.4..0.1, lng -81.4..-68.6.
        if ($lat < -18.5 || $lat > 0.5 || $lng < -81.5 || $lng > -68.0) {
            return response()->json(['message' => 'Coordenadas fuera de rango para Perú. Verifica latitud y longitud.'], 422);
        }
        $address = mb_substr(trim((string) $request->input('address', '')), 0, 250);

        $install = DB::table('core_app_installations')
            ->where('company_id', $cid)->where('app_slug', self::SLUG)->first();
        if (! $install) {
            return response()->json(['message' => 'La aplicación no está instalada.'], 404);
        }
        $settings = json_decode((string) ($install->settings ?: '{}'), true) ?: [];
        $settings['lat'] = round($lat, 6);
        $settings['lng'] = round($lng, 6);
        $settings['address'] = $address;
        DB::table('core_app_installations')->where('id', $install->id)
            ->update(['settings' => json_encode($settings), 'updated_at' => now()]);

        // El estudio de mercado depende de la ubicación: regenerarlo.
        Cache::forget("geomkt:study:{$cid}");

        return response()->json(['message' => 'Ubicación guardada.', 'location' => ['lat' => $settings['lat'], 'lng' => $settings['lng'], 'address' => $address]]);
    }

    // ── OSM ───────────────────────────────────────────────────────────────────

    private function location(int $cid): ?array
    {
        $settings = DB::table('core_app_installations')
            ->where('company_id', $cid)->where('app_slug', self::SLUG)->value('settings');
        $s = json_decode((string) ($settings ?: '{}'), true) ?: [];
        if (empty($s['lat']) || empty($s['lng'])) return null;
        return ['lat' => (float) $s['lat'], 'lng' => (float) $s['lng'], 'address' => $s['address'] ?? ''];
    }

    /**
     * POIs alrededor (Overpass), cacheados 24 h por celda de ~100 m para no
     * castigar la API pública. Devuelve null si ningún mirror respondió.
     */
    private function fetchPois(float $lat, float $lng): ?array
    {
        $key = 'geomkt:pois:v2:' . round($lat, 3) . ':' . round($lng, 3);
        $cached = Cache::get($key);
        if ($cached !== null) return $cached;

        $r = self::SCAN_RADIUS;
        // Query liviana: solo node+way (sin relations) y regex combinado — las
        // consultas pesadas devuelven 504 en zonas densas como el centro de Lima.
        // Radios diferenciados: el flujo peatonal (paraderos, bancos, comida)
        // solo importa cerca; los POIs grandes se buscan en todo el radio.
        $amenities = 'pharmacy|hospital|clinic|doctors|dentist|school|university|marketplace';
        $query = "[out:json][timeout:40];(
            node[\"amenity\"~\"^({$amenities})$\"](around:{$r},{$lat},{$lng});
            way[\"amenity\"~\"^({$amenities})$\"](around:{$r},{$lat},{$lng});
            node[\"shop\"~\"^(supermarket|convenience)$\"](around:{$r},{$lat},{$lng});
            way[\"shop\"~\"^(supermarket|convenience)$\"](around:{$r},{$lat},{$lng});
            way[\"shop\"~\"^(mall|department_store)$\"](around:{$r},{$lat},{$lng});
            node[\"highway\"=\"bus_stop\"](around:800,{$lat},{$lng});
            node[\"amenity\"~\"^(bank|atm)$\"](around:1000,{$lat},{$lng});
            node[\"amenity\"~\"^(restaurant|fast_food|cafe)$\"](around:800,{$lat},{$lng});
        );out center 700;";

        // Dos vueltas por la lista de mirrors: los 504 por carga suelen pasar
        // al reintentar.
        $attempts = array_merge(self::OVERPASS_MIRRORS, self::OVERPASS_MIRRORS);
        foreach ($attempts as $mirror) {
            try {
                $resp = Http::timeout(45)
                    ->withHeaders(['User-Agent' => self::UA])
                    ->asForm()->post($mirror, ['data' => $query]);
                if (! $resp->successful()) continue;

                $out = [];
                foreach ($resp->json('elements') ?: [] as $el) {
                    $plat = $el['lat'] ?? ($el['center']['lat'] ?? null);
                    $plng = $el['lon'] ?? ($el['center']['lon'] ?? null);
                    if ($plat === null || $plng === null) continue;
                    $tags = $el['tags'] ?? [];
                    [$group, $kind] = $this->classify($tags);
                    if (! $group) continue;
                    $name = $tags['name'] ?? $this->kindLabel($kind);
                    $item = [
                        'name' => $name,
                        'group' => $group, 'kind' => $kind,
                        'lat' => (float) $plat, 'lng' => (float) $plng,
                    ];
                    if ($group === 'pharmacy') {
                        $item['is_chain'] = $this->isChain($name . ' ' . ($tags['brand'] ?? '') . ' ' . ($tags['operator'] ?? ''));
                    }
                    $out[] = $item;
                }
                Cache::put($key, $out, 86400);
                return $out;
            } catch (\Throwable $e) {
                Log::warning("GeoMarket Overpass {$mirror}: " . $e->getMessage());
            }
        }
        return null;
    }

    private function classify(array $tags): array
    {
        $amenity = $tags['amenity'] ?? '';
        if ($amenity === 'pharmacy' || ($tags['healthcare'] ?? '') === 'pharmacy') return ['pharmacy', 'pharmacy'];
        if (in_array($amenity, ['hospital', 'clinic', 'doctors', 'dentist'], true)) return ['health', $amenity];
        if (in_array($amenity, ['school', 'university', 'marketplace'], true)) return ['generator', $amenity];
        if (in_array($amenity, ['bank', 'atm', 'restaurant', 'fast_food', 'cafe'], true)) return ['traffic', $amenity];
        if (($tags['highway'] ?? '') === 'bus_stop') return ['traffic', 'bus_stop'];
        $shop = $tags['shop'] ?? '';
        if (in_array($shop, ['supermarket', 'convenience'], true)) return ['generator', $shop];
        if (in_array($shop, ['mall', 'department_store'], true)) return ['generator', $shop];
        return [null, null];
    }

    /** Cadenas de farmacia conocidas en Perú (presión competitiva distinta). */
    private function isChain(string $haystack): bool
    {
        $h = mb_strtolower($haystack);
        foreach (['inkafarma', 'mifarma', 'inka farma', 'mi farma', 'boticas y salud', 'boticas peru', 'boticas perú', 'arcangel', 'arcángel', 'farmacia universal', 'boticas felicidad', 'boticas similares', 'farmacias peruanas', 'hogar y salud'] as $brand) {
            if (str_contains($h, $brand)) return true;
        }
        return false;
    }

    private function kindLabel(string $kind): string
    {
        return [
            'pharmacy' => 'Farmacia', 'hospital' => 'Hospital', 'clinic' => 'Clínica',
            'doctors' => 'Consultorio', 'dentist' => 'Dental', 'school' => 'Colegio',
            'university' => 'Universidad', 'marketplace' => 'Mercado',
            'supermarket' => 'Supermercado', 'convenience' => 'Minimarket',
            'mall' => 'Centro comercial', 'department_store' => 'Tienda por departamento',
            'bus_stop' => 'Paradero', 'bank' => 'Banco', 'atm' => 'Cajero',
            'restaurant' => 'Restaurante', 'fast_food' => 'Comida rápida', 'cafe' => 'Café',
        ][$kind] ?? 'Punto de interés';
    }

    // ── Geometría ─────────────────────────────────────────────────────────────

    /** Distancia en metros entre dos coordenadas. */
    private function haversine(float $lat1, float $lng1, float $lat2, float $lng2): float
    {
        $R = 6371000;
        $dLat = deg2rad($lat2 - $lat1);
        $dLng = deg2rad($lng2 - $lng1);
        $a = sin($dLat / 2) ** 2 + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * sin($dLng / 2) ** 2;
        return $R * 2 * atan2(sqrt($a), sqrt(1 - $a));
    }

    /** Rumbo 0-360° (0 = norte) desde el punto 1 hacia el 2. */
    private function bearing(float $lat1, float $lng1, float $lat2, float $lng2): float
    {
        $dLng = deg2rad($lng2 - $lng1);
        $y = sin($dLng) * cos(deg2rad($lat2));
        $x = cos(deg2rad($lat1)) * sin(deg2rad($lat2)) - sin(deg2rad($lat1)) * cos(deg2rad($lat2)) * cos($dLng);
        return fmod(rad2deg(atan2($y, $x)) + 360, 360);
    }
}
