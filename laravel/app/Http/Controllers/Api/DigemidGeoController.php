<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Api\Concerns\MicroAppGate;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Geocodificación de las boticas del Observatorio de DIGEMID.
 *
 * ESTO GASTA DINERO REAL de la cuenta de Google del cliente (Geocoding API,
 * facturado contra GOOGLE_MAPS_API_KEY). Todo el diseño gira alrededor de eso:
 *
 *   · Se resuelve UNA vez por establecimiento y queda cacheado para siempre.
 *   · Toda corrida tiene tope duro; nunca puede desbocarse.
 *   · `estimate` dice cuántas llamadas se harían ANTES de hacer ninguna.
 *   · Cada intento queda contado para poder cuadrar con la factura.
 *
 * Sobre la IA: NO se usa para obtener coordenadas. Un modelo devuelve lat/lng
 * plausibles y equivocados, y un pin mal puesto en un mapa que promete
 * "a 300 m" es peor que no tener mapa. La IA solo puede limpiar el texto de la
 * dirección; quien resuelve la coordenada es Google, siempre.
 */
class DigemidGeoController extends Controller
{
    use MicroAppGate;

    private const SLUG     = 'market-prices';
    private const APP_NAME = 'Precios de Mercado';

    /** Tope absoluto por corrida, pase lo que pase pida quien pida. */
    private const TOPE_MAXIMO = 1000;

    /** Reintentos por dirección antes de darla por perdida (cada uno cuesta). */
    private const MAX_INTENTOS = 2;

    /**
     * Precisiones que sirven para hablar de proximidad.
     * APPROXIMATE es el centroide del distrito: pondría todas las boticas del
     * distrito en el mismo punto, así que se guarda pero no se usa para decir
     * "a X metros".
     */
    private const PRECISION_UTIL = ['ROOFTOP', 'RANGE_INTERPOLATED', 'GEOMETRIC_CENTER'];

    // ── Antes de gastar: cuántas llamadas serían ─────────────────────────────

    /** GET /geocode/estimate?ambito=… — cuánto costaría, sin llamar a Google. */
    public function estimate(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        [$filtro, $args] = $this->filtroAmbito($request, $cid);

        $pendientes = DB::selectOne(
            "SELECT COUNT(DISTINCT d.cod_estab) AS n
               FROM digemid_precio_detalle d
               LEFT JOIN digemid_establecimiento_geo g
                      ON g.company_id = d.company_id AND g.cod_estab = d.cod_estab
              WHERE d.company_id = ? AND d.cod_estab IS NOT NULL
                AND (d.datos_adicionales->>'direccion') IS NOT NULL
                AND (g.id IS NULL OR (g.estado <> 'ok' AND g.intentos < ?))
                {$filtro}",
            array_merge([$cid, self::MAX_INTENTOS], $args)
        );

        $yaResueltas = DB::table('digemid_establecimiento_geo')
            ->where('company_id', $cid)->where('estado', 'ok')->count();

        $n = (int) ($pendientes->n ?? 0);

        return response()->json([
            'pendientes'      => $n,
            'ya_en_cache'     => $yaResueltas,
            'llamadas_google' => $n,
            // Referencia de tarifa pública; la cuenta real manda. Se muestra
            // como orden de magnitud, no como factura.
            'costo_referencia_usd' => round($n * 0.005, 2),
            'aviso' => 'Cada dirección se cobra una sola vez: las que ya están en caché no se vuelven a '
                . 'consultar. El costo real depende de tu cupo gratuito mensual en Google Cloud — '
                . 'revísalo en Billing → Reports filtrando por Geocoding API.',
        ]);
    }

    // ── Geocodificar ────────────────────────────────────────────────────────

    /** POST /geocode — resuelve hasta `limite` direcciones pendientes. */
    public function geocode(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $apiKey = (string) config('services.google_maps.key', env('GOOGLE_MAPS_API_KEY', ''));
        if ($apiKey === '') {
            return response()->json(['message' => 'No hay GOOGLE_MAPS_API_KEY configurada.'], 422);
        }

        // El tope lo pide el cliente pero lo acota el servidor: una corrida no
        // puede vaciar la cuenta de Google por un parámetro mal puesto.
        $limite = min(self::TOPE_MAXIMO, max(1, (int) $request->input('limite', 100)));

        [$filtro, $args] = $this->filtroAmbito($request, $cid);

        $pendientes = DB::select(
            "SELECT DISTINCT ON (d.cod_estab)
                    d.cod_estab, d.nombre_comercial, d.distrito, d.provincia, d.departamento,
                    d.datos_adicionales->>'direccion' AS direccion,
                    d.datos_adicionales->>'ubicodigo' AS ubigeo,
                    g.intentos
               FROM digemid_precio_detalle d
               LEFT JOIN digemid_establecimiento_geo g
                      ON g.company_id = d.company_id AND g.cod_estab = d.cod_estab
              WHERE d.company_id = ? AND d.cod_estab IS NOT NULL
                AND (d.datos_adicionales->>'direccion') IS NOT NULL
                AND (g.id IS NULL OR (g.estado <> 'ok' AND g.intentos < ?))
                {$filtro}
              ORDER BY d.cod_estab
              LIMIT ?",
            array_merge([$cid, self::MAX_INTENTOS], $args, [$limite])
        );

        $ok = 0; $sin = 0; $err = 0; $llamadas = 0;
        $porPrecision = [];

        foreach ($pendientes as $p) {
            $consulta = $this->armarConsulta($p);
            $llamadas++;

            try {
                $res = Http::timeout(15)->get('https://maps.googleapis.com/maps/api/geocode/json', [
                    'address'    => $consulta,
                    'key'        => $apiKey,
                    'region'     => 'pe',
                    // Acota a Perú: sin esto, "AV. LA MOLINA" puede resolver en
                    // otro país y devolver una coordenada perfectamente válida
                    // y perfectamente inútil.
                    'components' => 'country:PE',
                ]);
                $j = $res->json();
                $status = $j['status'] ?? 'ERROR';

                if ($status === 'OK' && ! empty($j['results'][0])) {
                    $r0 = $j['results'][0];
                    $loc = $r0['geometry']['location'] ?? [];
                    $prec = $r0['geometry']['location_type'] ?? 'APPROXIMATE';
                    $porPrecision[$prec] = ($porPrecision[$prec] ?? 0) + 1;

                    $this->guardar($cid, $p, $consulta, [
                        'lat' => $loc['lat'] ?? null, 'lng' => $loc['lng'] ?? null,
                        'precision' => $prec,
                        'direccion_formateada' => $r0['formatted_address'] ?? null,
                        'estado' => 'ok', 'mensaje' => null,
                    ]);
                    $ok++;
                } elseif ($status === 'ZERO_RESULTS') {
                    $this->guardar($cid, $p, $consulta, ['estado' => 'sin_resultado', 'mensaje' => 'Google no encontró la dirección.']);
                    $sin++;
                } else {
                    $this->guardar($cid, $p, $consulta, ['estado' => 'error', 'mensaje' => $status . ' ' . ($j['error_message'] ?? '')]);
                    $err++;
                    // OVER_QUERY_LIMIT / REQUEST_DENIED: seguir gastando sería
                    // tirar dinero. Se corta la corrida.
                    if (in_array($status, ['OVER_QUERY_LIMIT', 'REQUEST_DENIED', 'OVER_DAILY_LIMIT'], true)) {
                        Log::warning('digemid geocode cortado: ' . $status);
                        break;
                    }
                }
            } catch (\Throwable $e) {
                $this->guardar($cid, $p, $consulta, ['estado' => 'error', 'mensaje' => mb_substr($e->getMessage(), 0, 200)]);
                $err++;
            }

            usleep(120000);   // ~8 por segundo: gentileza con la API
        }

        $utiles = DB::table('digemid_establecimiento_geo')
            ->where('company_id', $cid)->where('estado', 'ok')
            ->whereIn('precision', self::PRECISION_UTIL)->count();

        return response()->json([
            'ok' => true,
            'llamadas_google'  => $llamadas,
            'resueltas'        => $ok,
            'sin_resultado'    => $sin,
            'errores'          => $err,
            'por_precision'    => $porPrecision,
            'total_en_cache'   => DB::table('digemid_establecimiento_geo')->where('company_id', $cid)->where('estado', 'ok')->count(),
            'utiles_proximidad' => $utiles,
            'mensaje' => "{$ok} de {$llamadas} direcciones resueltas. Las de precisión APPROXIMATE quedan "
                . 'guardadas pero NO se usan para distancias: son el centro del distrito, no la botica.',
        ]);
    }

    /** GET /geocode/status — cómo va la caché. */
    public function status(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $porEstado = DB::table('digemid_establecimiento_geo')->where('company_id', $cid)
            ->selectRaw('estado, COUNT(*) AS n')->groupBy('estado')->pluck('n', 'estado');

        $porPrecision = DB::table('digemid_establecimiento_geo')->where('company_id', $cid)
            ->where('estado', 'ok')->selectRaw('precision, COUNT(*) AS n')
            ->groupBy('precision')->pluck('n', 'precision');

        return response()->json([
            'por_estado'    => $porEstado,
            'por_precision' => $porPrecision,
            'utiles_proximidad' => DB::table('digemid_establecimiento_geo')->where('company_id', $cid)
                ->where('estado', 'ok')->whereIn('precision', self::PRECISION_UTIL)->count(),
        ]);
    }

    /**
     * GET /geo/establecimientos — lista paginada de las boticas geocodificadas,
     * con su dirección. Alimenta la pestaña «Direcciones» de Precios de Mercado.
     * Filtros: q (nombre/dirección/código/distrito), estado, distrito, solo_utiles.
     */
    public function establecimientos(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $perPage = min(100, max(10, (int) $request->query('per_page', 25)));
        $page    = max(1, (int) $request->query('page', 1));
        $q       = trim((string) $request->query('q', ''));
        $estado  = (string) $request->query('estado', '');
        $distrito = trim((string) $request->query('distrito', ''));
        $soloUtiles = $request->boolean('solo_utiles');

        $base = DB::table('digemid_establecimiento_geo')->where('company_id', $cid);
        if ($q !== '') {
            $like = '%' . str_replace(['\\', '%', '_'], ['\\\\', '\%', '\_'], $q) . '%';
            $base->where(function ($w) use ($like) {
                $w->where('nombre', 'ilike', $like)
                  ->orWhere('direccion', 'ilike', $like)
                  ->orWhere('direccion_formateada', 'ilike', $like)
                  ->orWhere('cod_estab', 'ilike', $like)
                  ->orWhere('distrito', 'ilike', $like);
            });
        }
        if ($estado !== '')   $base->where('estado', $estado);
        if ($distrito !== '') $base->where('distrito', 'ilike', $distrito);
        if ($soloUtiles)      $base->where('estado', 'ok')->whereIn('precision', self::PRECISION_UTIL);

        $total = (clone $base)->count();

        // Facetas (para poblar los filtros sin depender del filtro actual).
        $porEstado = DB::table('digemid_establecimiento_geo')->where('company_id', $cid)
            ->selectRaw('estado, COUNT(*) AS n')->groupBy('estado')->pluck('n', 'estado');
        $distritos = DB::table('digemid_establecimiento_geo')->where('company_id', $cid)
            ->whereNotNull('distrito')->where('distrito', '!=', '')
            ->distinct()->orderBy('distrito')->limit(200)->pluck('distrito');
        $utiles = DB::table('digemid_establecimiento_geo')->where('company_id', $cid)
            ->where('estado', 'ok')->whereIn('precision', self::PRECISION_UTIL)->count();

        $rows = $base->orderBy('distrito')->orderBy('nombre')
            ->forPage($page, $perPage)
            ->get(['cod_estab', 'nombre', 'direccion', 'direccion_formateada', 'distrito',
                   'provincia', 'departamento', 'lat', 'lng', 'precision', 'estado', 'mensaje', 'geocoded_at']);

        return response()->json([
            'data'          => $rows,
            'total'         => $total,
            'page'          => $page,
            'per_page'      => $perPage,
            'por_estado'    => $porEstado,
            'distritos'     => $distritos,
            'utiles_proximidad' => $utiles,
            'precision_util'    => self::PRECISION_UTIL,
        ]);
    }

    /**
     * POST /geo/regeocode — reintenta UNA botica con una dirección corregida a
     * mano. GASTA 1 llamada a Google. La corrección pasa a ser la dirección del
     * establecimiento (marcada como editada) y se re-resuelve la coordenada.
     */
    public function regeocode(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $cod = trim((string) $request->input('cod_estab', ''));
        $dir = trim((string) $request->input('direccion', ''));
        if ($cod === '') return response()->json(['message' => 'Falta el código del establecimiento.'], 422);
        if (mb_strlen($dir) < 5) return response()->json(['message' => 'Escribe una dirección más completa (avenida, número, distrito).'], 422);

        $apiKey = (string) config('services.google_maps.key', env('GOOGLE_MAPS_API_KEY', ''));
        if ($apiKey === '') return response()->json(['message' => 'No hay GOOGLE_MAPS_API_KEY configurada.'], 422);

        $row = DB::table('digemid_establecimiento_geo')->where('company_id', $cid)->where('cod_estab', $cod)->first();
        if (! $row) return response()->json(['message' => 'Ese establecimiento no está en la caché de geocodificación.'], 404);

        // Añade distrito/provincia/país si la corrección no los trae: sube mucho
        // la tasa de acierto (sin distrito, Google adivina entre calles homónimas).
        $consulta = $dir;
        $up = mb_strtoupper($dir);
        foreach (array_filter([$row->distrito, $row->provincia, $row->departamento, 'Perú']) as $e) {
            if (mb_strpos($up, mb_strtoupper((string) $e)) === false) $consulta .= ', ' . $e;
        }
        $consulta = mb_substr($consulta, 0, 480);

        try {
            $res = Http::timeout(15)->get('https://maps.googleapis.com/maps/api/geocode/json', [
                'address' => $consulta, 'key' => $apiKey, 'region' => 'pe', 'components' => 'country:PE',
            ]);
            $j = $res->json(); $status = $j['status'] ?? 'ERROR';
        } catch (\Throwable $e) {
            return response()->json(['message' => 'No se pudo consultar Google: ' . mb_substr($e->getMessage(), 0, 120)], 502);
        }

        if ($status === 'OK' && ! empty($j['results'][0])) {
            $r0 = $j['results'][0]; $loc = $r0['geometry']['location'] ?? [];
            $prec = $r0['geometry']['location_type'] ?? 'APPROXIMATE';
            DB::table('digemid_establecimiento_geo')->where('id', $row->id)->update([
                'direccion'            => mb_substr($dir, 0, 500),
                'direccion_consultada' => mb_substr($consulta, 0, 500),
                'direccion_formateada' => $r0['formatted_address'] ?? null,
                'lat' => $loc['lat'] ?? null, 'lng' => $loc['lng'] ?? null,
                'precision' => $prec, 'estado' => 'ok', 'mensaje' => 'editada_manual',
                'geocoded_at' => now(), 'updated_at' => now(),
            ]);
            return response()->json([
                'ok' => true, 'estado' => 'ok', 'precision' => $prec,
                'direccion' => mb_substr($dir, 0, 500),
                'direccion_formateada' => $r0['formatted_address'] ?? null,
                'lat' => $loc['lat'] ?? null, 'lng' => $loc['lng'] ?? null,
                'mensaje' => 'editada_manual',
                'util' => in_array($prec, self::PRECISION_UTIL, true),
                'aviso' => 'Dirección recalculada con Google.',
            ]);
        }

        if ($status === 'ZERO_RESULTS') {
            return response()->json(['ok' => false, 'estado' => 'sin_resultado',
                'message' => 'Google no encontró esa dirección. Agrega avenida/jirón, número y referencia del distrito.'], 200);
        }
        return response()->json(['ok' => false, 'estado' => 'error',
            'message' => 'Google respondió: ' . $status . ' ' . ($j['error_message'] ?? '')], 200);
    }

    // ── Apoyo ───────────────────────────────────────────────────────────────

    /**
     * Arma lo que se le manda a Google.
     *
     * Las direcciones del observatorio vienen pegadas y con ruido de urbanización
     * ("AV. LA MOLINA EL SAUCE DE LA RINCONADA 2810INT. 26"). Se limpia lo obvio
     * y se le añade distrito/provincia/país, que es lo que más sube la tasa de
     * acierto: sin el distrito, Google adivina entre veinte calles homónimas.
     */
    private function armarConsulta($p): string
    {
        $dir = (string) $p->direccion;

        // "2810INT. 26" → "2810" : el interior no ayuda a ubicar y confunde.
        $dir = preg_replace('/(\d)\s*(INT\.?|INTERIOR|DPTO\.?|OFIC\.?|LC|LOCAL|TDA\.?)\b.*$/iu', '$1', $dir) ?: $dir;
        // Manzana/lote son referencias de urbanización, no de calle.
        $dir = preg_replace('/\b(MZ\.?|MZA\.?|LT\.?|LOTE|ETAPA|SUB\s*LOTE)\b.*$/iu', '', $dir) ?: $dir;
        $dir = preg_replace('/\s+/', ' ', trim($dir, " ,-")) ?: $dir;

        $partes = array_filter([$dir, $p->distrito, $p->provincia, $p->departamento, 'Perú']);
        return mb_substr(implode(', ', $partes), 0, 480);
    }

    private function guardar(int $cid, $p, string $consulta, array $datos): void
    {
        $existe = DB::table('digemid_establecimiento_geo')
            ->where('company_id', $cid)->where('cod_estab', $p->cod_estab)->first();

        $fila = array_merge([
            'company_id'   => $cid,
            'cod_estab'    => $p->cod_estab,
            'nombre'       => mb_substr((string) $p->nombre_comercial, 0, 400),
            'direccion'    => mb_substr((string) $p->direccion, 0, 500),
            'direccion_consultada' => mb_substr($consulta, 0, 500),
            'distrito'     => $p->distrito,
            'provincia'    => $p->provincia,
            'departamento' => $p->departamento,
            'ubigeo'       => $p->ubigeo,
            'intentos'     => (int) ($existe->intentos ?? 0) + 1,
            'geocoded_at'  => now(),
            'updated_at'   => now(),
        ], $datos);

        if ($existe) {
            DB::table('digemid_establecimiento_geo')->where('id', $existe->id)->update($fila);
        } else {
            $fila['created_at'] = now();
            DB::table('digemid_establecimiento_geo')->insert($fila);
        }
    }

    /** Acota qué establecimientos entran, para no gastar fuera de la zona útil. */
    private function filtroAmbito(Request $request, int $cid): array
    {
        $ambito = (string) $request->input('ambito', 'todo');
        $empresa = DB::table('companies')->where('id', $cid)->first();

        if ($ambito === 'distrito' && ! empty($empresa->distrito)) {
            return ['AND upper(trim(d.distrito)) = ?', [mb_strtoupper(trim($empresa->distrito))]];
        }
        if ($ambito === 'provincia' && ! empty($empresa->provincia)) {
            return ['AND upper(trim(d.provincia)) = ?', [mb_strtoupper(trim($empresa->provincia))]];
        }
        if ($ambito === 'distritos' && $request->filled('distritos')) {
            $lista = array_map(fn ($x) => mb_strtoupper(trim($x)), (array) $request->input('distritos'));
            $ph = implode(',', array_fill(0, count($lista), '?'));
            return ["AND upper(trim(d.distrito)) IN ({$ph})", $lista];
        }
        return ['', []];
    }
}
