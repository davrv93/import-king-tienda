<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Carbon\CarbonImmutable;
use GuzzleHttp\Psr7\Uri;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\RateLimiter;

/**
 * Enlace público del chat del Analista (CONTRATO.md §11.6).
 *
 * Dos caras en una clase, para que la ruta y su controlador viajen juntos
 * (DEPLOY.md §6.1):
 *
 *   ADMIN (grupo oauth + tenant + role:admin, /api/analista-enlaces):
 *     index    GET    lista los enlaces vigentes de SU empresa, con su uso;
 *     store    POST   crea uno: etiqueta, caducidad (24 h, 7 días o 30 días)
 *                     y alcance (general | gerencia). Devuelve el token UNA vez;
 *     revocar  POST   /{id}/revocar: corta el acceso al instante.
 *
 *   PÚBLICO (sin oauth, /api/public/analista/*), solo tres rutas:
 *     POST preguntas, GET preguntas/catalogo, POST feedback.
 *     El token viaja en la cabecera X-Analista-Enlace, nunca en la URL (quedaría
 *     en los registros de nginx). Se busca por su SHA-256 —es lo único que hay
 *     en la base—, vigente y sin revocar, y de la MISMA empresa que resuelve el
 *     dominio. La empresa sale del enlace, jamás del navegador. Después se
 *     firma hacia el analista exactamente como AnalistaProxyController, con
 *     usuario «enlace:<id>» y rol farmaceutico (General: sin costos, márgenes
 *     ni nombres de vendedores) o contador (Gerencia: el menor rol que ve
 *     costos; el analista no le deja aprender, revertir ni nada de admin).
 *
 * Frenos: 60 peticiones por minuto por IP (antes de mirar el token, así que
 * también frena la fuerza bruta) y 30 por minuto por enlace. Todo fallo del
 * token es el mismo 401 «Enlace no válido o caducado.»: no dice si existió, si
 * caducó o si lo revocaron.
 */
class AnalistaEnlaceController extends Controller
{
    public const CABECERA = 'X-Analista-Enlace';

    private const NO_VALIDO = 'Enlace no válido o caducado.';
    private const NO_DISPONIBLE = 'El analista no está disponible en esta instancia.';

    /** Caducidades que se ofrecen (clave → horas). Nunca más de 30 días. */
    public const CADUCIDADES = ['24h' => 24, '7d' => 168, '30d' => 720];

    /** Alcance → rol con que se firma hacia el analista. */
    public const ROLES = ['general' => 'farmaceutico', 'gerencia' => 'contador'];

    /** Tope de enlaces vigentes por empresa: más es perder la cuenta de quién tiene uno. */
    public const MAX_VIGENTES = 20;

    public const POR_MINUTO_IP = 60;
    public const POR_MINUTO_ENLACE = 30;

    private const MAX_CUERPO = 8192;

    /** Campos que el navegador puede mandar en cada ruta pública; el resto se tira. */
    private const CAMPOS = [
        // «contexto»: el estado del diálogo que reenvía la página (analista
        // CONTRATO §12.16); el analista lo valida entero y nunca decide con él
        // la empresa ni el rol, que salen del enlace.
        'preguntas' => ['texto', 'intencion', 'entidades', 'de_pregunta_id', 'contexto'],
        'feedback'  => ['pregunta_id', 'valor', 'comentario'],
    ];

    // ── Admin ────────────────────────────────────────────────────────────────

    public function index(Request $request)
    {
        $empresa = $this->empresaDelTenant();
        if ($empresa <= 0) {
            return response()->json(['message' => 'Empresa no resuelta.'], 403);
        }

        $filas = DB::table('analista.enlace as e')
            ->leftJoin('users as u', 'u.id', '=', 'e.creado_por')
            ->where('e.company_id', $empresa)
            ->whereNull('e.revocado_en')
            ->where('e.expira_en', '>', now())
            ->orderByDesc('e.creado_en')
            ->limit(self::MAX_VIGENTES * 2)
            ->get(['e.id', 'e.etiqueta', 'e.alcance', 'e.creado_en', 'e.expira_en', 'e.usos', 'e.ultimo_uso', 'u.name as creado_por']);

        return $this->sinCache(response()->json([
            'enlaces' => $filas->map(fn ($f) => $this->aJson($f))->values(),
            'max' => self::MAX_VIGENTES,
        ]));
    }

    public function store(Request $request)
    {
        $empresa = $this->empresaDelTenant();
        $usuario = $request->user();
        if ($empresa <= 0 || ! $usuario) {
            return response()->json(['message' => 'Empresa no resuelta.'], 403);
        }

        // Etiqueta: texto de una línea, sin caracteres de control (se pinta en
        // la cabecera de la página pública y en la lista del admin).
        $etiqueta = trim(preg_replace('/[\p{Cc}\p{Cf}]+/u', ' ', (string) $request->input('etiqueta', '')) ?? '');
        $etiqueta = preg_replace('/\s+/u', ' ', $etiqueta) ?? '';
        $caducidad = (string) $request->input('caducidad', '');
        $alcance = (string) $request->input('alcance', 'general');

        $errores = [];
        if ($etiqueta === '' || mb_strlen($etiqueta) > 60) {
            $errores['etiqueta'] = ['Escribe para quién es el enlace (hasta 60 caracteres).'];
        }
        if (! isset(self::CADUCIDADES[$caducidad])) {
            $errores['caducidad'] = ['La caducidad tiene que ser 24 h, 7 días o 30 días.'];
        }
        if (! isset(self::ROLES[$alcance])) {
            $errores['alcance'] = ['El alcance tiene que ser «general» o «gerencia».'];
        }
        if ($errores) {
            return response()->json(['message' => 'Revisa los datos del enlace.', 'errors' => $errores], 422);
        }

        $vigentes = DB::table('analista.enlace')
            ->where('company_id', $empresa)->whereNull('revocado_en')->where('expira_en', '>', now())->count();
        if ($vigentes >= self::MAX_VIGENTES) {
            return response()->json([
                'message' => 'Ya hay ' . self::MAX_VIGENTES . ' enlaces vigentes. Revoca alguno antes de crear otro.',
            ], 422);
        }

        // 32 bytes al azar en base64url sin relleno (43 caracteres). En la base
        // solo queda su SHA-256: quien lea la tabla no puede usar los enlaces.
        $token = self::base64url(random_bytes(32));
        $ahora = CarbonImmutable::now();
        $id = DB::table('analista.enlace')->insertGetId([
            'company_id' => $empresa,
            'hash' => hash('sha256', $token),
            'etiqueta' => $etiqueta,
            'alcance' => $alcance,
            'creado_por' => (int) $usuario->id,
            'creado_en' => $ahora,
            'expira_en' => $ahora->addHours(self::CADUCIDADES[$caducidad]),
        ]);

        Log::info('analista: enlace público creado', [
            'empresa' => $empresa, 'enlace' => $id, 'alcance' => $alcance, 'caducidad' => $caducidad, 'por' => $usuario->id,
        ]);

        $fila = DB::table('analista.enlace as e')
            ->leftJoin('users as u', 'u.id', '=', 'e.creado_por')
            ->where('e.id', $id)
            ->first(['e.id', 'e.etiqueta', 'e.alcance', 'e.creado_en', 'e.expira_en', 'e.usos', 'e.ultimo_uso', 'u.name as creado_por']);

        // El token sale aquí y nunca más: la pantalla arma la dirección con él.
        return $this->sinCache(response()->json(['enlace' => $this->aJson($fila), 'token' => $token], 201));
    }

    public function revocar(Request $request, $id)
    {
        $empresa = $this->empresaDelTenant();
        if ($empresa <= 0) {
            return response()->json(['message' => 'Empresa no resuelta.'], 403);
        }
        $fila = DB::table('analista.enlace')->where('id', (int) $id)->where('company_id', $empresa)->first(['id', 'revocado_en']);
        if (! $fila) {
            return response()->json(['message' => 'Ese enlace no existe.'], 404);
        }
        if ($fila->revocado_en === null) {
            DB::table('analista.enlace')->where('id', $fila->id)->whereNull('revocado_en')->update(['revocado_en' => now()]);
            Log::info('analista: enlace público revocado', ['empresa' => $empresa, 'enlace' => $fila->id, 'por' => $request->user()?->id]);
        }

        return response()->json(['id' => (int) $fila->id, 'revocado' => true]);
    }

    // ── Público ──────────────────────────────────────────────────────────────

    public function preguntar(Request $request)
    {
        return $this->reenviarPublico($request, 'POST', 'preguntas');
    }

    public function catalogo(Request $request)
    {
        return $this->reenviarPublico($request, 'GET', 'preguntas/catalogo');
    }

    public function feedback(Request $request)
    {
        return $this->reenviarPublico($request, 'POST', 'feedback');
    }

    private function reenviarPublico(Request $request, string $metodo, string $resto)
    {
        // 1. Freno por IP, ANTES de mirar el token: la fuerza bruta cuesta aquí.
        $claveIp = 'analista-enlace:ip:' . sha1((string) $request->ip());
        if (RateLimiter::tooManyAttempts($claveIp, self::POR_MINUTO_IP)) {
            return $this->demasiadas(RateLimiter::availableIn($claveIp));
        }
        RateLimiter::hit($claveIp, 60);

        // 2. El token: formato exacto (43 caracteres base64url) o 401.
        $token = (string) $request->header(self::CABECERA, '');
        if (! preg_match('/^[A-Za-z0-9_-]{43}$/', $token)) {
            return $this->noValido();
        }
        $hash = hash('sha256', $token);

        // 3. Freno por enlace (por su hash: exista o no).
        $claveEnlace = 'analista-enlace:tok:' . $hash;
        if (RateLimiter::tooManyAttempts($claveEnlace, self::POR_MINUTO_ENLACE)) {
            return $this->demasiadas(RateLimiter::availableIn($claveEnlace));
        }
        RateLimiter::hit($claveEnlace, 60);

        // 4. El enlace, vigente, y de la empresa que resuelve este dominio.
        $enlace = DB::table('analista.enlace')->where('hash', $hash)->first();
        if (! $enlace || $enlace->revocado_en !== null || CarbonImmutable::parse($enlace->expira_en)->isPast()) {
            return $this->noValido();
        }
        $empresaHost = PublicCompanyController::resolver($request);
        if (! $empresaHost || (int) $empresaHost->id !== (int) $enlace->company_id) {
            Log::warning('analista: enlace usado desde otra empresa', ['enlace' => $enlace->id, 'host' => $request->getHost()]);
            return $this->noValido();
        }

        // 5. Uso contado de forma atómica y con la misma condición: si lo
        //    revocaron entre la lectura y aquí, no pasa.
        $ipHash = substr(hash_hmac('sha256', (string) $request->ip(), (string) config('app.key') . '|analista-enlace-ip'), 0, 32);
        $contado = DB::table('analista.enlace')
            ->where('id', $enlace->id)->whereNull('revocado_en')->where('expira_en', '>', now())
            ->update(['usos' => DB::raw('usos + 1'), 'ultimo_uso' => now(), 'ultimo_ip_hash' => $ipHash]);
        if ($contado !== 1) {
            return $this->noValido();
        }

        $meta = $this->metaPublica($enlace, $empresaHost);

        // 6. Cuerpo: JSON de objeto con solo los campos de esa ruta.
        $cuerpo = '';
        if ($metodo === 'POST') {
            $crudo = (string) $request->getContent();
            if (strlen($crudo) > self::MAX_CUERPO) {
                return $this->sinCache(response()->json(['message' => 'La petición es demasiado grande.'], 413));
            }
            $datos = json_decode($crudo);
            if (! is_object($datos)) {
                return $this->sinCache(response()->json(['message' => 'JSON inválido.'], 400));
            }
            $limpio = new \stdClass();
            foreach (self::CAMPOS[$resto] as $campo) {
                if (property_exists($datos, $campo)) {
                    $limpio->{$campo} = $datos->{$campo};
                }
            }
            $cuerpo = json_encode($limpio, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        }

        // 7. Firma hacia el analista, como AnalistaProxyController (§11.2).
        $base = rtrim((string) (config('services.analista.url') ?: env('ANALISTA_URL', '')), '/');
        $secreto = (string) (config('services.analista.secret') ?: env('ANALISTA_SECRET', ''));
        if ($base === '' || $secreto === '') {
            return $this->noDisponible($resto, $meta);
        }
        $ruta = '/v1/' . $resto;
        $uri = new Uri($base . $ruta);
        $rol = self::ROLES[$enlace->alcance] ?? self::ROLES['general'];
        $cabeceras = AnalistaProxyController::cabecerasFirmadas($secreto, $metodo, $ruta, $uri->getQuery(),
            (int) $enlace->company_id, 'enlace:' . (int) $enlace->id, $rol, '', $cuerpo);
        $cabeceras['Accept'] = 'application/json';
        $timeout = max(1, (int) (config('services.analista.timeout') ?: env('ANALISTA_TIMEOUT', 25)));

        try {
            $cliente = Http::withHeaders($cabeceras)
                ->connectTimeout(3)
                ->timeout($timeout)
                ->withOptions(['allow_redirects' => false, 'http_errors' => false]);
            if ($cuerpo !== '') {
                $cliente = $cliente->withBody($cuerpo, 'application/json');
            }
            $res = $cliente->send($metodo, (string) $uri);
        } catch (ConnectionException $e) {
            $agotado = str_contains($e->getMessage(), 'cURL error 28') || stripos($e->getMessage(), 'timed out') !== false;
            Log::warning('analista: enlace sin respuesta', ['ruta' => $ruta, 'agotado' => $agotado, 'error' => $e->getMessage()]);
            if ($agotado && $metodo !== 'GET') {
                return $this->sinCache(response()->json([
                    'message' => 'El analista no respondió a tiempo. Puede que la acción se haya hecho: revisa antes de reintentar.',
                ], 504));
            }
            return $this->noDisponible($resto, $meta);
        } catch (\Throwable $e) {
            Log::warning('analista: enlace con error', ['ruta' => $ruta, 'error' => $e->getMessage()]);
            return $this->noDisponible($resto, $meta);
        }

        if ($res->status() === 401) {
            Log::warning('analista: firma rechazada (ANALISTA_SECRET distinto o reloj desfasado)', ['ruta' => $ruta]);
            return $this->noDisponible($resto, $meta);
        }

        // La ayuda lleva además quién es el enlace (la cabecera de la página):
        // es la primera llamada de la página y así no hace falta otra ruta.
        // Se decodifica a objetos, no a arrays: un «entidades: {}» tiene que
        // seguir siendo {} (como [] el analista rechazaría el chip).
        if ($resto === 'preguntas/catalogo') {
            $json = json_decode($res->body());
            if ($json instanceof \stdClass) {
                // Segundo cerrojo de lo que ya quita el analista (§11.6): las
                // «imposible» son textos de preguntas de la botica y
                // «pendientes» cuenta las de todos; nada de eso es del enlace.
                if (isset($json->no_puede) && is_array($json->no_puede)) {
                    $json->no_puede = array_values(array_filter($json->no_puede,
                        fn ($e) => is_object($e) && ($e->tipo ?? null) === 'sin_datos'));
                }
                unset($json->pendientes);
                $json->enlace = (object) $meta;
                return $this->json($json, $res->status());
            }
        }

        // Respuesta del chat, segundo cerrojo de lo que ya hace el analista:
        //  - sin «confirmar» (llevaría a /asociar, que enseña; un enlace no enseña);
        //  - alcance General: columnas de costo o margen en null, por si un
        //    analista mal desplegado las mandara.
        if ($resto === 'preguntas' && $res->successful()) {
            $json = json_decode($res->body());
            if ($json instanceof \stdClass) {
                $tocado = property_exists($json, 'confirmar');
                unset($json->confirmar);
                if ($enlace->alcance === 'general' && self::ocultarCostos($json)) {
                    $tocado = true;
                }
                if ($tocado) {
                    return $this->json($json, $res->status());
                }
            }
        }

        return $this->sinCache(response($res->body(), $res->status())
            ->header('Content-Type', $res->header('Content-Type') ?: 'application/json'));
    }

    // ── Piezas ───────────────────────────────────────────────────────────────

    /** Columnas que revelan costo o margen: las de metricas.EsColumnaDeCosto (Go) y algo más. */
    public const RE_COSTO = '/costo|margen|utilidad|ganancia/i';

    /** Pone en null las celdas de costo/margen de `datos`. Devuelve si tocó algo. */
    public static function ocultarCostos(\stdClass $r): bool
    {
        $d = $r->datos ?? null;
        if (! ($d instanceof \stdClass) || ! is_array($d->columnas ?? null) || ! is_array($d->filas ?? null)) {
            return false;
        }
        $idx = [];
        foreach ($d->columnas as $i => $c) {
            if (is_string($c) && preg_match(self::RE_COSTO, $c)) {
                $idx[] = $i;
            }
        }
        if (! $idx) {
            return false;
        }
        foreach ($d->filas as $k => $fila) {
            if (is_array($fila)) {
                foreach ($idx as $i) {
                    if (array_key_exists($i, $fila)) {
                        $fila[$i] = null;
                    }
                }
                $d->filas[$k] = $fila;
            }
        }
        return true;
    }

    public static function base64url(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    private function empresaDelTenant(): int
    {
        $tenant = app()->bound('tenant') ? app('tenant') : null;
        return isset($tenant->id) ? (int) $tenant->id : 0;
    }

    private function aJson(object $f): array
    {
        return [
            'id' => (int) $f->id,
            'etiqueta' => $f->etiqueta,
            'alcance' => $f->alcance,
            'creado_en' => $this->iso($f->creado_en),
            'expira_en' => $this->iso($f->expira_en),
            'usos' => (int) $f->usos,
            'ultimo_uso' => $f->ultimo_uso ? $this->iso($f->ultimo_uso) : null,
            'creado_por' => $f->creado_por ?? null,
        ];
    }

    /** Lo que la página pública sabe del enlace: nada que sirva para otro. */
    private function metaPublica(object $enlace, object $empresa): array
    {
        return [
            'etiqueta' => $enlace->etiqueta,
            'alcance' => $enlace->alcance,
            'expira_en' => $this->iso($enlace->expira_en),
            'botica' => (string) ($empresa->nombre_comercial ?? $empresa->name ?? $empresa->razon_social ?? ''),
        ];
    }

    private function iso($v): string
    {
        return CarbonImmutable::parse($v)->toIso8601String();
    }

    private function noValido()
    {
        return $this->sinCache(response()->json(['message' => self::NO_VALIDO], 401));
    }

    private function demasiadas(int $segundos)
    {
        return $this->sinCache(response()->json(['message' => 'Demasiadas consultas seguidas; espera un minuto.'], 429)
            ->header('Retry-After', (string) max(1, $segundos)));
    }

    private function noDisponible(string $resto, array $meta)
    {
        $cuerpo = ['message' => self::NO_DISPONIBLE];
        if ($resto === 'preguntas/catalogo') {
            $cuerpo['enlace'] = $meta; // la página puede decir de qué botica es aunque el analista no esté
        }
        return $this->sinCache(response()->json($cuerpo, 503));
    }

    private function json(\stdClass $cuerpo, int $estado)
    {
        return $this->sinCache(response(
            json_encode($cuerpo, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION),
            $estado
        )->header('Content-Type', 'application/json'));
    }

    /** Ni caché ni buscadores ni Referer: son cifras de la botica. */
    private function sinCache($respuesta)
    {
        return $respuesta
            ->header('Cache-Control', 'no-store, private')
            ->header('X-Robots-Tag', 'noindex, nofollow')
            ->header('Referrer-Policy', 'no-referrer');
    }
}
