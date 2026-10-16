<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Marca pública de la empresa: lo que pinta la pantalla de acceso ANTES de que
 * nadie se identifique.
 *
 *   GET /api/public/company                 JSON de la marca (nombre, color, estilo…)
 *   GET /api/public/company?sin_imagenes=1  el mismo JSON SIN logoData/loginBgImage
 *   GET /api/public/company/logo            el logo, binario, con su Content-Type
 *   GET /api/public/company/login-bg        el fondo del login, binario
 *
 * ── POR QUÉ LAS IMÁGENES VAN APARTE (F1.0, 26-09-2026) ───────────────────────
 *
 * El logo y el fondo viven en `companies.logo_data` / `login_bg_image` como
 * data-URI en base64, y viajaban DENTRO de este JSON: 296 KB de los 599 KB que
 * bajaba el login en frío en producción (F0), en la primera petición de la
 * página y sin caché útil — el JSON cambia de ETag con cualquier ajuste de
 * marca. Ahora el JSON trae además `logoUrl` / `loginBgUrl`, que llevan la
 * versión de la imagen (`?v=`): la URL cambia sólo cuando cambia la imagen, así
 * que el navegador la guarda un año y no vuelve a preguntar.
 *
 * `logoData` y `loginBgImage` SIGUEN en la respuesta por omisión: el login
 * React (LoginView) y cualquier otro consumidor los leen. Sólo `?sin_imagenes=1`
 * los omite, y eso lo pide el login nuevo.
 *
 * Las URLs son RELATIVAS A LA BASE DE LA API (`/public/company/logo?v=…`), como
 * las rutas de apiFetch: el backend no sabe si el navegador lo ve como `/api`,
 * `/emanuelpharma/api` o `/micro/api`.
 *
 * La versión es sha256 del valor guardado, recortado a 16 hex. El pod Go
 * (esqueleto-demo/pod, GET de boticalima2) calcula EXACTAMENTE lo mismo: con el
 * motor híbrido, PHP y Go tienen que dar la misma URL o el navegador bajaría la
 * imagen dos veces.
 *
 * La empresa se resuelve igual en las tres rutas: cabecera X-Tenant-Slug (la
 * pone el borde) → alias de dominio → subdominio. `?slug=` sigue retirado
 * (auditoría 13-09-2026 · M-09).
 */
class PublicCompanyController extends Controller
{
    /** Un año: la URL lleva la versión, así que nunca se sirve una imagen vieja. */
    private const CACHE_INMUTABLE = 'public, max-age=31536000, immutable';
    /** Sin versión (o con una vieja) se revalida pronto. */
    private const CACHE_CORTA = 'public, max-age=300, must-revalidate';

    private const MIME_PERMITIDOS = [
        'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif',
        'image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/bmp',
    ];

    public function show(Request $request)
    {
        if (!Schema::hasTable('companies')) {
            return response()->json(['message' => 'No hay compañías registradas.'], 404);
        }

        $company = self::resolver($request);
        if (! $company) {
            return response()->json(['message' => 'Compañía no encontrada para este dominio.'], 404);
        }

        // loginBgOverlay vive en config_json (no tiene columna física).
        $cfg = [];
        if (!empty($company->config_json)) {
            $decoded = is_string($company->config_json) ? json_decode($company->config_json, true) : $company->config_json;
            if (is_array($decoded)) $cfg = $decoded;
        }

        $logo  = $company->logo_data ?? null;
        $fondo = $company->login_bg_image ?? null;

        $payload = [
            'id' => $company->id,
            'slug' => $company->slug,
            'nombreComercial' => $company->nombre_comercial,
            'razonSocial' => $company->razon_social,
            'ruc' => $company->ruc,
            'logoData' => $logo,
            'accentColor' => $company->accent_color ?? '#1e3a5f',
            'loginBgImage' => $fondo,
            'loginStyle' => $company->login_style ?? 'left',
            'loginAnimation' => $company->login_animation ?? 'particles',
            'loginBgOverlay' => $cfg['loginBgOverlay'] ?? true,
            'loginGiro' => $cfg['loginGiro'] ?? null,
            'plan_id' => $company->plan_id ?? null,
            'businessType' => $company->business_type ?? 'farmacia',
            'logoUrl' => self::url('logo', $logo),
            'loginBgUrl' => self::url('login-bg', $fondo),
        ];

        if (self::sinImagenes($request)) {
            unset($payload['logoData'], $payload['loginBgImage']);
        }

        // ETag + 304 (auditoría 13-09-2026 · M-09). Con las imágenes dentro,
        // esta respuesta llegó a pesar 3,1 MB y era la PRIMERA petición del
        // navegador, sin credenciales: pedirla en bucle convertía 3 MB en el
        // tráfico que se quisiera contra una máquina de 2 GiB. La segunda
        // visita recibe un 304 vacío; el día que cambia la marca, cambia el hash.
        $cuerpo = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $etag = '"' . substr(hash('sha256', $cuerpo), 0, 32) . '"';
        if (self::coincideEtag($request, $etag)) {
            return response('', 304)->header('ETag', $etag)->header('Cache-Control', self::CACHE_CORTA);
        }

        return response($cuerpo, 200)
            ->header('Content-Type', 'application/json; charset=utf-8')
            ->header('ETag', $etag)
            ->header('Cache-Control', self::CACHE_CORTA);
    }

    public function logo(Request $request)
    {
        return $this->imagen($request, 'logo_data', 'logo');
    }

    public function fondoLogin(Request $request)
    {
        return $this->imagen($request, 'login_bg_image', 'fondo');
    }

    /* ─────────────────────────────── internos ─────────────────────────────── */

    private function imagen(Request $request, string $columna, string $nombre)
    {
        $noHay = fn () => response()->json(['message' => 'Esta empresa no tiene ' . $nombre . ' configurado.'], 404)
            ->header('Cache-Control', 'no-cache');

        if (!Schema::hasTable('companies')) return $noHay();
        $company = self::resolver($request);
        $raw = $company ? trim((string) ($company->{$columna} ?? '')) : '';
        if ($raw === '') return $noHay();

        // Una URL externa (p. ej. un objeto en Garage) no se proxea: se redirige.
        if (preg_match('#^https?://#i', $raw)) {
            return redirect()->away($raw, 302)->header('Cache-Control', self::CACHE_CORTA);
        }

        $img = self::decodificar($raw);
        if (! $img) return $noHay();

        $version = self::version($raw);
        $etag = '"' . substr(hash('sha256', $raw), 0, 32) . '"';
        $cache = ((string) $request->query('v', '')) === $version ? self::CACHE_INMUTABLE : self::CACHE_CORTA;

        $cabeceras = [
            'ETag' => $etag,
            'Cache-Control' => $cache,
            // La empresa sale de la cabecera del borde: una caché intermedia no
            // puede servir el logo de una botica a otra.
            'Vary' => 'X-Tenant-Slug',
            'X-Content-Type-Options' => 'nosniff',
        ];
        if ($img['mime'] === 'image/svg+xml') {
            // Un SVG abierto directamente se ejecuta como documento del mismo
            // origen: sin esto, un logo con <script> sería un XSS almacenado.
            $cabeceras['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
        }

        if (self::coincideEtag($request, $etag)) {
            return response('', 304)->withHeaders($cabeceras);
        }

        return response($img['bin'], 200)->withHeaders($cabeceras + [
            'Content-Type' => $img['mime'],
            'Content-Length' => (string) strlen($img['bin']),
        ]);
    }

    /** Misma resolución que tuvo siempre /public/company: cabecera → alias → subdominio. */
    public static function resolver(Request $request): ?object
    {
        $company = null;
        $slug = $request->header('X-Tenant-Slug');
        if ($slug) {
            $company = DB::table('companies')
                ->where('slug', strtolower(trim($slug)))
                ->where('is_active', true)
                ->first();
        }

        if (! $company) {
            $host = strtolower($request->getHost());
            $company = DB::table('companies')
                ->where('domain_alias', $host)
                ->where('is_active', true)
                ->first();
        }

        if (! $company) {
            $host = strtolower($request->getHost());
            $parts = explode('.', $host);
            if (count($parts) >= 3) {
                $company = DB::table('companies')
                    ->where('slug', $parts[0])
                    ->where('is_active', true)
                    ->first();
            }
        }

        return $company ?: null;
    }

    /** Versión de una imagen: sha256 del valor guardado, 16 hex. Igual en el pod Go. */
    public static function version(?string $raw): ?string
    {
        $raw = trim((string) $raw);
        return $raw === '' ? null : substr(hash('sha256', $raw), 0, 16);
    }

    private static function url(string $ruta, ?string $raw): ?string
    {
        $v = self::version($raw);
        return $v === null ? null : '/public/company/' . $ruta . '?v=' . $v;
    }

    private static function sinImagenes(Request $request): bool
    {
        return in_array(strtolower((string) $request->query('sin_imagenes', '')), ['1', 'true', 'si', 'sí'], true);
    }

    private static function coincideEtag(Request $request, string $etag): bool
    {
        $enviado = trim((string) $request->headers->get('If-None-Match'));
        return $enviado !== '' && (str_contains($enviado, $etag) || str_contains($enviado, 'W/' . $etag) || $enviado === '*');
    }

    /**
     * data-URI (base64 o texto) o base64 pelado → ['mime' => …, 'bin' => …].
     * null si no es una imagen reconocible.
     */
    public static function decodificar(string $raw): ?array
    {
        $raw = trim($raw);
        $mime = null;
        $bin = null;

        if (preg_match('#^data:([^;,]*)((?:;[^;,]*)*),(.*)$#is', $raw, $m)) {
            $mime = strtolower(trim($m[1]));
            $esBase64 = stripos($m[2], ';base64') !== false;
            $datos = $m[3];
            $bin = $esBase64 ? base64_decode(preg_replace('/\s+/', '', $datos), true) : rawurldecode($datos);
        } else {
            $bin = base64_decode(preg_replace('/\s+/', '', $raw), true);
        }
        if ($bin === false || $bin === null || $bin === '') return null;

        if ($mime === 'image/jpg' || $mime === 'image/pjpeg') $mime = 'image/jpeg';
        if (! in_array($mime, self::MIME_PERMITIDOS, true)) {
            $mime = self::olfatear($bin);
        }
        return $mime ? ['mime' => $mime, 'bin' => $bin] : null;
    }

    /** Tipo por los primeros bytes, para los base64 guardados sin cabecera. */
    private static function olfatear(string $bin): ?string
    {
        $c = substr($bin, 0, 16);
        if (str_starts_with($c, "\x89PNG")) return 'image/png';
        if (str_starts_with($c, "\xFF\xD8\xFF")) return 'image/jpeg';
        if (str_starts_with($c, 'GIF8')) return 'image/gif';
        if (str_starts_with($c, 'RIFF') && substr($c, 8, 4) === 'WEBP') return 'image/webp';
        if (substr($c, 4, 8) === 'ftypavif') return 'image/avif';
        if (str_starts_with($c, "\x00\x00\x01\x00")) return 'image/x-icon';
        if (str_starts_with($c, 'BM')) return 'image/bmp';
        $inicio = ltrim(substr($bin, 0, 256));
        if (str_starts_with($inicio, '<svg') || (str_starts_with($inicio, '<?xml') && str_contains(substr($bin, 0, 1024), '<svg'))) {
            return 'image/svg+xml';
        }
        return null;
    }
}
