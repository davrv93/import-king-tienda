<?php

namespace App\Support;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Agencias de Shalom cerca de una ciudad o de la ubicación del cliente, para el
 * checkout de la tienda web (envío a provincia): el cliente busca su ciudad,
 * ve las sedes en el mapa y escoge la que le queda cerca.
 *
 * Fuentes, en este orden:
 *
 * 1. El CATÁLOGO OFICIAL de agencias de Shalom (~500, con coordenadas):
 *    a) por la API de Mathyu's Solutions, si hay SHALOM_CATALOGO_API_KEY (listar
 *       agencias no consume cuota; se baja entero una vez al día), o
 *    b) el archivo storage/app/agencias-shalom.json: la lista que muestra
 *       shalom.com.pe/agencias, leída como lo haría una persona con
 *       despliegue-ik/agencias-shalom/leer-agencias.cjs (nombre, distrito,
 *       dirección, referencia, horario y el punto de su botón «Cómo llegar»).
 *       Su API cifra las respuestas por sesión y eso no se toca: se lee la página.
 *    Se busca por distancia aquí mismo: solo sedes reales, y todas.
 * 2. Si no hay catálogo: Google Places (Text Search) con
 *    la clave de Google Maps del servidor, la misma de Botica Lima. Ahí «Shalom»
 *    también es el nombre de panaderías, iglesias y spas, y hay sedes viejas o
 *    mal puestas: el filtro descarta lo obvio, pero no todo (en Tarapoto, 3 de
 *    9 no eran agencias). Por eso el checkout deja escribir la sede a mano.
 *
 * Google se usa siempre para ubicar la ciudad que escribe el cliente
 * (Geocoding) y para el mapa (Static Maps). Todo se guarda en caché y hay un
 * tope diario por empresa: un abuso no se cobra en la cuenta de Google de
 * Botica Lima. Las claves NUNCA salen al navegador; el mapa es una imagen que
 * arma el servidor.
 */
final class AgenciasShalom
{
    /** Llamadas a Google por empresa y por día (búsquedas + mapas sin caché). */
    public const TOPE_DIA = 800;
    private const DIAS = 15;
    private const RADIO_M = 20000;
    private const MAX_KM = 45;
    /** Más allá de esto la sede va en la lista pero no encuadra el mapa (salvo las 3 más cercanas). */
    private const KM_MAPA = 12;
    /** API del catálogo oficial (Mathyu's Solutions). */
    private const CATALOGO_URL = 'https://mathyu-apis-vzuxpxsama-rj.a.run.app/v1/shalom';
    /** Un catálogo con menos agencias que esto no es el completo (p. ej. la demo de 20): no se usa. */
    private const CATALOGO_MIN = 100;

    /** Tipos de Google que delatan que NO es una agencia (salvo que además sea de envíos). */
    private const TIPOS_FUERA = [
        'bakery', 'food', 'food_store', 'restaurant', 'cafe', 'bar', 'meal_takeaway', 'meal_delivery',
        'beauty_salon', 'hair_care', 'hair_salon', 'spa', 'nail_salon', 'gym',
        'furniture_store', 'home_goods_store', 'home_improvement_store', 'hardware_store', 'clothing_store',
        'shoe_store', 'jewelry_store', 'book_store', 'electronics_store', 'cell_phone_store',
        'church', 'place_of_worship', 'university', 'school', 'primary_school', 'secondary_school',
        'educational_institution', 'tourist_attraction', 'car_repair', 'auto_parts_store', 'car_dealer',
        'real_estate_agency', 'tailor', 'lodging', 'hotel', 'motel', 'guest_house', 'hostel',
        'pharmacy', 'drugstore', 'doctor', 'dentist', 'hospital', 'medical_lab', 'veterinary_care',
        'grocery_store', 'supermarket', 'convenience_store', 'laundry', 'lawyer', 'accounting',
    ];

    /** Tipos de envío: si los trae, se queda aunque también tenga uno de arriba. */
    private const TIPOS_ENVIO = ['courier_service', 'shipping_service', 'moving_company', 'storage', 'post_office', 'transportation_service'];

    /** Palabras del nombre que no son de una agencia de Shalom. */
    private const NOMBRE_FUERA = '/panader|bodega|muebl|\bspa\b|sal[oó]n|academia|librer|bazar|iglesia|evang|cristian|jehov|\bccm\b|ministerio|hostal|hotel|repuesto|decorac|restaur|multiservicio|servicios generales|colegio|ferreter|farmacia|botica|consultorio|inmobiliari|sastr|\bbus\b|market|poller|cevich|[oó]ptica|cl[ií]nica|dental|veterinari|lavander|gr[aá]fica|textil|boutique|\bs\.?\s?a\.?\s?c\b|\be\.?\s?i\.?\s?r\.?\s?l\b/iu';

    public static function disponible(): bool
    {
        return self::clave() !== '';
    }

    /** Agencias cerca de lo que escribió el cliente («Tarapoto», «Cayma, Arequipa»). */
    public static function enCiudad(int $tid, string $q): array
    {
        $q = trim(preg_replace('/\s+/u', ' ', $q));
        if (mb_strlen($q) < 3) throw new \RuntimeException('Escribe tu ciudad o distrito.', 422);
        // Dos pistas: el catálogo de Shalom (distrito, provincia o nombre de la sede: «Huaycan»,
        // «Morales») y Google. Si coinciden (≤ 30 km) manda el catálogo, que nombra como Shalom;
        // si no, Google: «Miraflores» es Lima para casi todos, aunque la única sede con ese
        // distrito esté en Arequipa. Sin Google (nombre raro, errata), queda el catálogo.
        $texto = self::centroPorTexto($q);
        try {
            $google = self::geocodificar($tid, $q);
        } catch (\RuntimeException $e) {
            if (! $texto) throw $e;
            $google = null;
        }
        $centro = $texto && (! $google || self::km($texto['lat'], $texto['lng'], $google['lat'], $google['lng']) <= 30) ? $texto : $google;
        return self::alrededor($tid, $centro['lat'], $centro['lng'], $centro['etiqueta'], false);
    }

    /** Agencias cerca de la ubicación del teléfono del cliente. */
    public static function cerca(int $tid, float $lat, float $lng): array
    {
        if (! self::enPeru($lat, $lng)) throw new \RuntimeException('Tu ubicación está fuera del Perú: busca tu ciudad.', 422);
        return self::alrededor($tid, $lat, $lng, 'Cerca de tu ubicación', true);
    }

    /**
     * PNG del mapa de una búsqueda ya hecha (la que guarda la caché bajo `$clave`).
     * `$sel` resalta una agencia; `$yo` marca el punto del cliente.
     */
    public static function mapa(int $tid, string $clave, ?int $sel, bool $yo): ?string
    {
        if (! preg_match('/^-?\d{1,2}\.\d{3},-?\d{2,3}\.\d{3}$/', $clave)) return null;
        $fuente = 'shalom';
        $lista = Cache::get(self::kPuntos('shalom', $clave));
        if (! is_array($lista)) {
            $fuente = 'google';
            $lista = Cache::get(self::kPuntos('google', $clave));
        }
        if (! is_array($lista)) return null;

        $kPng = 'agencias_shalom:png:' . md5($fuente . '|' . $clave . '|' . ($sel ?? '-') . '|' . ($yo ? 1 : 0));
        $b64 = Cache::get($kPng);
        if (is_string($b64)) return base64_decode($b64);

        $qs = http_build_query(['size' => '640x400', 'scale' => 2, 'maptype' => 'roadmap', 'language' => 'es', 'region' => 'pe', 'key' => self::clave()]);
        // Mapa limpio: sin los íconos de comercios de Google que compiten con los marcadores.
        $qs .= '&style=' . rawurlencode('feature:poi|element:labels|visibility:off');
        // El mapa se encuadra solo en las sedes de la ciudad: una a 40 km lo alejaría
        // tanto que las de la ciudad quedarían encimadas. Siguen en la lista; si el
        // cliente escoge una lejana, entra al mapa.
        foreach ($lista as $i => $a) {
            if ($i >= 3 && $a['km'] > self::KM_MAPA && $sel !== $i) continue;
            $color = $sel === $i ? 'red' : '0x1f1f1f';
            $qs .= '&markers=' . rawurlencode("size:mid|color:{$color}|label:" . self::etiqueta($i) . "|{$a['lat']},{$a['lng']}");
        }
        [$clat, $clng] = array_map('floatval', explode(',', $clave));
        if ($yo || ! $lista) $qs .= '&markers=' . rawurlencode("size:small|color:0x2563eb|{$clat},{$clng}");
        if (! $lista) $qs .= '&zoom=13';

        if (! self::gastar($tid)) return null;
        try {
            $resp = Http::timeout(20)->get('https://maps.googleapis.com' . self::firmar('/maps/api/staticmap?' . $qs));
            if (! $resp->successful() || ! str_starts_with((string) $resp->header('Content-Type'), 'image/')) {
                Log::warning('AgenciasShalom mapa: HTTP ' . $resp->status());
                return null;
            }
            Cache::put($kPng, base64_encode($resp->body()), now()->addDays(self::DIAS));
            return $resp->body();
        } catch (\Throwable $e) {
            Log::warning('AgenciasShalom mapa: ' . $e->getMessage());
            return null;
        }
    }

    /** 1–9 y luego A–Z: el mismo rótulo en el mapa y en la lista. */
    public static function etiqueta(int $i): string
    {
        return $i < 9 ? (string) ($i + 1) : chr(ord('A') + min(25, $i - 9));
    }

    // ─── internos ──────────────────────────────────────────────────────────────

    private static function alrededor(int $tid, float $lat, float $lng, string $etiqueta, bool $yo): array
    {
        $clave = sprintf('%.3f,%.3f', $lat, $lng);
        $catalogo = self::catalogo();
        if ($catalogo !== null) {
            // Catálogo oficial: calcularlo es barato; se guarda unas horas para el mapa.
            $fuente = 'shalom';
            $lista = self::cercanasDelCatalogo($catalogo, $lat, $lng);
            Cache::put(self::kPuntos($fuente, $clave), $lista, now()->addHours(12));
        } else {
            $fuente = 'google';
            $lista = Cache::get(self::kPuntos($fuente, $clave));
            if (! is_array($lista)) {
                $lista = self::buscarEnGoogle($tid, $lat, $lng);
                Cache::put(self::kPuntos($fuente, $clave), $lista, now()->addDays(self::DIAS));
            }
        }
        return [
            'centro' => ['lat' => $lat, 'lng' => $lng, 'etiqueta' => $etiqueta],
            'clave' => $clave,
            'yo' => $yo,
            // shalom = catálogo oficial · google = Google Maps (puede traer sedes que no son)
            'fuente' => $fuente,
            'agencias' => array_map(fn ($a, $i) => $a + ['n' => self::etiqueta($i)], $lista, array_keys($lista)),
        ];
    }

    private static function buscarEnGoogle(int $tid, float $lat, float $lng): array
    {
        if (! self::gastar($tid)) throw new \RuntimeException('El buscador de agencias descansa por hoy. Escribe tu agencia.', 503);
        try {
            $resp = Http::timeout(15)->withHeaders([
                'X-Goog-Api-Key' => self::clave(),
                'X-Goog-FieldMask' => 'places.id,places.displayName,places.formattedAddress,places.shortFormattedAddress,places.location,places.types,places.primaryType,places.businessStatus',
            ])->post('https://places.googleapis.com/v1/places:searchText', [
                'textQuery' => 'Shalom',
                'languageCode' => 'es',
                'regionCode' => 'PE',
                'pageSize' => 20,
                'locationBias' => ['circle' => ['center' => ['latitude' => $lat, 'longitude' => $lng], 'radius' => self::RADIO_M]],
            ]);
        } catch (\Throwable $e) {
            Log::warning('AgenciasShalom places: ' . $e->getMessage());
            throw new \RuntimeException('No pudimos consultar las agencias. Escribe tu agencia.', 503);
        }
        if (! $resp->successful()) {
            Log::warning('AgenciasShalom places: HTTP ' . $resp->status() . ' ' . mb_substr((string) data_get($resp->json(), 'error.status', ''), 0, 60));
            throw new \RuntimeException('No pudimos consultar las agencias. Escribe tu agencia.', 503);
        }

        $out = [];
        foreach ((array) data_get($resp->json(), 'places', []) as $p) {
            $nombre = trim((string) data_get($p, 'displayName.text', ''));
            $plat = data_get($p, 'location.latitude');
            $plng = data_get($p, 'location.longitude');
            if (! is_numeric($plat) || ! is_numeric($plng)) continue;
            if (! self::esAgencia($nombre, (array) data_get($p, 'types', []), (string) data_get($p, 'primaryType', ''), (string) data_get($p, 'businessStatus', ''))) continue;
            $km = self::km($lat, $lng, (float) $plat, (float) $plng);
            if ($km > self::MAX_KM) continue;
            $dir = trim((string) (data_get($p, 'shortFormattedAddress') ?: data_get($p, 'formattedAddress', '')));
            // A veces la dirección corta es solo el código postal («12003»): mejor la larga.
            if (! preg_match('/\p{L}/u', $dir)) $dir = trim((string) data_get($p, 'formattedAddress', $dir));
            // Plus Code al inicio («GJ6P+4J3, Jr. Tahuantinsuyo…»): no le dice nada al cliente.
            $dir = trim(preg_replace('/^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3},?\s*/u', '', $dir));
            if (! preg_match('/\p{L}/u', $dir)) $dir = '';
            $out[] = [
                'id' => mb_substr((string) data_get($p, 'id', ''), 0, 300),
                'nombre' => mb_substr($nombre, 0, 120),
                'direccion' => mb_substr(preg_replace('/,?\s*Per[uú]$/u', '', $dir), 0, 200),
                'lat' => round((float) $plat, 7),
                'lng' => round((float) $plng, 7),
                'km' => round($km, 1),
            ];
        }
        usort($out, fn ($a, $b) => $a['km'] <=> $b['km']);
        return array_slice($out, 0, 20);
    }

    private static function esAgencia(string $nombre, array $tipos, string $primario, string $estado): bool
    {
        if ($estado === 'CLOSED_PERMANENTLY') return false;
        if (! preg_match('/shalom/iu', $nombre)) return false;
        if (preg_match(self::NOMBRE_FUERA, $nombre)) return false;
        $deEnvio = (bool) array_intersect($tipos, self::TIPOS_ENVIO);
        if (in_array($primario, self::TIPOS_FUERA, true) && ! $deEnvio) return false;
        if (array_intersect($tipos, self::TIPOS_FUERA) && ! $deEnvio) return false;
        return true;
    }

    private static function geocodificar(int $tid, string $q): array
    {
        $k = 'agencias_shalom:geo:' . md5(mb_strtolower($q));
        $c = Cache::get($k);
        if (is_array($c)) return $c;
        if (! self::gastar($tid)) throw new \RuntimeException('El buscador de agencias descansa por hoy. Escribe tu agencia.', 503);
        try {
            $j = Http::timeout(15)->get('https://maps.googleapis.com/maps/api/geocode/json', [
                'address' => $q, 'components' => 'country:PE', 'region' => 'pe', 'language' => 'es', 'key' => self::clave(),
            ])->json();
        } catch (\Throwable $e) {
            Log::warning('AgenciasShalom geocode: ' . $e->getMessage());
            throw new \RuntimeException('No pudimos consultar las agencias. Escribe tu agencia.', 503);
        }
        $st = (string) data_get($j, 'status', '');
        if ($st === 'ZERO_RESULTS') throw new \RuntimeException('No encontramos esa ciudad. Prueba con otro nombre o con tu distrito.', 422);
        if ($st !== 'OK') {
            Log::warning("AgenciasShalom geocode: {$st}");
            throw new \RuntimeException('No pudimos consultar las agencias. Escribe tu agencia.', 503);
        }
        $r = data_get($j, 'results.0');
        // «Perú» a secas (o algo que Google no reconoce y resuelve al país) centra el
        // mapa en la selva: pide algo más preciso.
        if (in_array('country', (array) data_get($r, 'types', []), true)) {
            throw new \RuntimeException('No encontramos esa ciudad. Prueba con tu distrito o tu provincia.', 422);
        }
        $c = [
            'lat' => (float) data_get($r, 'geometry.location.lat'),
            'lng' => (float) data_get($r, 'geometry.location.lng'),
            'etiqueta' => mb_substr(preg_replace('/,?\s*Per[uú]$/u', '', (string) data_get($r, 'formatted_address', $q)), 0, 120),
        ];
        Cache::put($k, $c, now()->addDays(30));
        return $c;
    }

    /** Cuenta una llamada a Google de la empresa; false si ya llegó al tope de hoy. */
    private static function gastar(int $tid): bool
    {
        $k = "agencias_shalom:tope:{$tid}:" . now()->format('Ymd');
        Cache::add($k, 0, now()->addDays(2));
        $n = (int) Cache::increment($k);
        if ($n === self::TOPE_DIA + 1) Log::warning("AgenciasShalom: la empresa {$tid} llegó al tope diario de Google (" . self::TOPE_DIA . ').');
        return $n <= self::TOPE_DIA;
    }

    /** Firma de URL de Google (GOOGLE_MAPS_URL_SECRET), igual que el mapa de seguimiento. */
    private static function firmar(string $path): string
    {
        $secret = (string) env('GOOGLE_MAPS_URL_SECRET', '');
        if ($secret === '' || ($dec = base64_decode(strtr($secret, '-_', '+/'))) === false) return $path;
        return $path . '&signature=' . strtr(base64_encode(hash_hmac('sha1', $path, $dec, true)), '+/', '-_');
    }

    private static function clave(): string
    {
        return (string) env('GOOGLE_MAPS_API_KEY', '');
    }

    private static function kPuntos(string $fuente, string $clave): string
    {
        return "agencias_shalom:pts:{$fuente}:{$clave}";
    }

    // ─── catálogo oficial ──────────────────────────────────────────────────────

    /**
     * Las agencias habilitadas de Shalom, normalizadas, o null si no hay clave o el
     * servicio no responde y no queda copia. Se baja una vez al día; si falla, se
     * sigue con la última copia buena (y no se reintenta en cada búsqueda).
     */
    private static function catalogo(): ?array
    {
        $key = (string) env('SHALOM_CATALOGO_API_KEY', '');
        if ($key === '') return self::catalogoArchivo();
        $vigente = Cache::get('agencias_shalom:catalogo');
        if (is_array($vigente)) return $vigente ?: null;

        $lista = self::bajarCatalogo($key);
        if ($lista !== null) {
            Cache::put('agencias_shalom:catalogo', $lista, now()->addDay());
            Cache::forever('agencias_shalom:catalogo_ultimo', $lista);
            return $lista;
        }
        $ultimo = Cache::get('agencias_shalom:catalogo_ultimo');
        // Una hora sin reintentar: con la copia anterior, el archivo o, sin nada, Google.
        Cache::put('agencias_shalom:catalogo', is_array($ultimo) ? $ultimo : [], now()->addHour());
        return is_array($ultimo) && $ultimo ? $ultimo : self::catalogoArchivo();
    }

    /** Ruta de la lista leída de la página de Shalom (despliegue-ik/agencias-shalom/leer-agencias.cjs). */
    public static function rutaArchivo(): string
    {
        return storage_path('app/agencias-shalom.json');
    }

    /**
     * La lista leída de shalom.com.pe/agencias y subida al servidor, normalizada. Se
     * normaliza una vez por versión del archivo (la caché va por fecha de modificación).
     */
    private static function catalogoArchivo(): ?array
    {
        $f = self::rutaArchivo();
        if (! is_file($f)) return null;
        return Cache::remember('agencias_shalom:archivo:' . filemtime($f) . ':' . filesize($f), now()->addDays(30), function () use ($f) {
            $j = json_decode((string) file_get_contents($f), true);
            $items = is_array($j) ? (array) ($j['agencias'] ?? $j) : [];
            $porId = [];
            foreach ($items as $it) {
                $a = self::normalizarAgencia((array) $it);
                if ($a) $porId[$a['id']] = $a;
            }
            if (count($porId) < self::CATALOGO_MIN) {
                Log::warning('AgenciasShalom: el archivo de agencias trae solo ' . count($porId) . '; se ignora.');
                return [];
            }
            return array_values($porId);
        }) ?: null;
    }

    private static function bajarCatalogo(string $key): ?array
    {
        $porCodigo = [];
        try {
            // Se piden páginas hasta que una no traiga nada nuevo (si la API no pagina, basta la primera).
            for ($pag = 1; $pag <= 15; $pag++) {
                $r = Http::timeout(25)->withHeaders(['x-api-key' => $key, 'Accept' => 'application/json'])
                    ->get(self::CATALOGO_URL . '/agencies', ['page' => $pag, 'per_page' => 1000, 'limit' => 1000]);
                if (! $r->successful()) {
                    Log::warning('AgenciasShalom catálogo: HTTP ' . $r->status());
                    break;
                }
                $j = $r->json();
                $items = is_array($j) && array_is_list($j) ? $j : (array) ($j['data'] ?? $j['items'] ?? $j['agencies'] ?? []);
                $nuevos = 0;
                foreach ($items as $it) {
                    $a = self::normalizarAgencia((array) $it);
                    if ($a && ! isset($porCodigo[$a['id']])) { $porCodigo[$a['id']] = $a; $nuevos++; }
                }
                if ($nuevos === 0 || count($items) < 50) break;
            }
        } catch (\Throwable $e) {
            Log::warning('AgenciasShalom catálogo: ' . $e->getMessage());
        }
        if (count($porCodigo) < self::CATALOGO_MIN) {
            if ($porCodigo) Log::warning('AgenciasShalom catálogo: solo ' . count($porCodigo) . ' agencias, no parece el completo.');
            return null;
        }
        return array_values($porCodigo);
    }

    /** Un registro del catálogo (acepta los nombres de campo de Mathyu y los de Shalom). */
    private static function normalizarAgencia(array $a): ?array
    {
        $v = fn (string ...$k) => collect($k)->map(fn ($x) => $a[$x] ?? null)->first(fn ($x) => $x !== null && $x !== '');
        $lat = $v('latitude', 'latitud', 'lat');
        $lng = $v('longitude', 'longitud', 'lng');
        $nombre = trim((string) $v('name', 'lugar_over', 'nombre'));
        if (! is_numeric($lat) || ! is_numeric($lng) || $nombre === '' || ! self::enPeru((float) $lat, (float) $lng)) return null;
        foreach (['enabled', 'habilitado', 'active'] as $k) {
            if (array_key_exists($k, $a) && in_array($a[$k], [false, 0, '0', 'false'], true)) return null;
        }
        $titulo = fn ($s) => mb_convert_case(mb_strtolower(trim((string) $s)), MB_CASE_TITLE);
        // La dirección viene en mayúsculas con la referencia pegada: se separa.
        $dir = trim(preg_replace('/\s+/u', ' ', (string) $v('address', 'direccion')));
        $ref = trim((string) $v('referencia', 'reference'));
        if (preg_match('/^(.*?)[,.\s-]*\bREF(?:ERENCIA)?\b\.?:?\s*(.*)$/iu', $dir, $m)) { $dir = trim($m[1], " ,.-"); $ref = $ref ?: trim($m[2]); }
        $distrito = (string) $v('district', 'zona', 'distrito');
        if ($distrito !== '' && ! str_contains(mb_strtoupper($dir), mb_strtoupper($distrito))) $dir .= ($dir !== '' ? ', ' : '') . $titulo($distrito);
        $codigo = (string) $v('code', 'ter_id', 'id');
        return [
            // La lista leída de la página no trae código: se identifica por nombre y punto.
            'id' => 'shalom:' . ($codigo !== '' ? $codigo : substr(md5(mb_strtoupper($nombre) . '|' . round((float) $lat, 5) . ',' . round((float) $lng, 5)), 0, 12)),
            'horario' => mb_substr(trim((string) $v('horario', 'hora_atencion')), 0, 160),
            'nombre' => mb_substr(preg_replace('/\bCo\b/u', 'CO', $titulo($nombre)), 0, 120),
            'direccion' => mb_substr($dir, 0, 200),
            'referencia' => mb_substr($ref, 0, 200),
            'distrito' => $titulo($distrito),
            'provincia' => $titulo($v('province', 'provincia')),
            'departamento' => $titulo($v('department', 'departamento')),
            'lat' => round((float) $lat, 7),
            'lng' => round((float) $lng, 7),
        ];
    }

    /** Las del catálogo a ≤ 45 km; si no hay ninguna, las 5 más cercanas (pueblos lejos de una sede). */
    private static function cercanasDelCatalogo(array $catalogo, float $lat, float $lng): array
    {
        $todas = array_map(fn ($a) => ['km' => round(self::km($lat, $lng, $a['lat'], $a['lng']), 1)] + $a, $catalogo);
        usort($todas, fn ($a, $b) => $a['km'] <=> $b['km']);
        $cerca = array_values(array_filter($todas, fn ($a) => $a['km'] <= self::MAX_KM));
        $lista = $cerca ?: array_slice(array_values(array_filter($todas, fn ($a) => $a['km'] <= 150)), 0, 5);
        return array_map(fn ($a) => array_intersect_key($a, array_flip(['id', 'nombre', 'direccion', 'referencia', 'horario', 'lat', 'lng', 'km'])), array_slice($lista, 0, 20));
    }

    /**
     * Centro de las sedes cuyo distrito o provincia es lo escrito, o, si no, cuyo nombre
     * lo contiene. Solo si quedan juntas (≤ 30 km del centro): «Centro» aparece en sedes de
     * todo el país y su promedio caería en medio de la nada; eso lo resuelve Google.
     */
    private static function centroPorTexto(string $q): ?array
    {
        $catalogo = self::catalogo();
        if (! $catalogo) return null;
        $norm = fn ($s) => trim(preg_replace('/\s+/', ' ', preg_replace('/[^a-z0-9 ]+/', ' ', strtolower(\Illuminate\Support\Str::ascii((string) $s)))));
        $nq = $norm(preg_replace('/,.*$/u', '', $q));   // «Cayma, Arequipa» → «cayma»
        if (strlen($nq) < 3) return null;
        $hay = array_values(array_filter($catalogo, fn ($a) => $norm($a['distrito']) === $nq));
        if (! $hay) $hay = array_values(array_filter($catalogo, fn ($a) => $norm($a['provincia']) === $nq));
        if (! $hay) $hay = array_values(array_filter($catalogo, fn ($a) => preg_match('/\b' . preg_quote($nq, '/') . '\b/', $norm($a['nombre']))));
        if (! $hay) return null;
        $lat = array_sum(array_column($hay, 'lat')) / count($hay);
        $lng = array_sum(array_column($hay, 'lng')) / count($hay);
        foreach ($hay as $a) if (self::km($lat, $lng, $a['lat'], $a['lng']) > 30) return null;
        $et = $norm($hay[0]['distrito']) === $nq ? $hay[0]['distrito'] : ($norm($hay[0]['provincia']) === $nq ? $hay[0]['provincia'] : mb_convert_case(trim($q), MB_CASE_TITLE));
        return ['lat' => $lat, 'lng' => $lng, 'etiqueta' => $et . ($hay[0]['departamento'] && $hay[0]['departamento'] !== $et ? ', ' . $hay[0]['departamento'] : '')];
    }

    private static function enPeru(float $lat, float $lng): bool
    {
        return $lat > -18.5 && $lat < 0.1 && $lng > -81.5 && $lng < -68.5;
    }

    private static function km(float $a1, float $o1, float $a2, float $o2): float
    {
        $r = 6371.0;
        $da = deg2rad($a2 - $a1);
        $do = deg2rad($o2 - $o1);
        $h = sin($da / 2) ** 2 + cos(deg2rad($a1)) * cos(deg2rad($a2)) * sin($do / 2) ** 2;
        return 2 * $r * asin(min(1.0, sqrt($h)));
    }
}
