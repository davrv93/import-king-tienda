<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Roles;
use GuzzleHttp\Psr7\Uri;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Pantalla «Analista»: /api/analista/* → pjg_analista /v1/* (CONTRATO.md §11).
 *
 * Mismo esqueleto que FlujosProxyController (método, subruta, query cruda y
 * cuerpo crudo; timeouts; nunca un 500), con dos diferencias que son el motivo
 * de que exista una clase aparte:
 *
 *   1. NO reenvía Authorization, cookies ni ninguna cabecera del navegador que
 *      diga quién es. El analista no sabe de Passport: confía sólo en las
 *      cabeceras X-Analista-* firmadas con HMAC-SHA256 (§11.2).
 *   2. La empresa sale de app('tenant'), que resolvió TenantMiddleware. Jamás
 *      de una cabecera del navegador: un X-Analista-Empresa, X-Tenant-Slug o
 *      X-Company-Id que mande el cliente no llega al analista ni entra en la
 *      firma. Sin tenant resuelto → 403 sin llamar a nadie.
 *
 * La canónica que se firma (§11.2), en este orden y separada por "\n":
 *   v1, MÉTODO, RUTA (/v1/…), QUERY_CRUDA (sin «?»), empresa, usuario, rol,
 *   sucursal, ts (segundos Unix) y hex(SHA256(cuerpo)).
 * La query que se firma es la que Guzzle va a poner en el cable, no la que
 * llegó: Guzzle normaliza la codificación de algunos caracteres y, si se
 * firmara la cadena original, el analista la vería distinta y daría 401.
 *
 * Respuestas: estado y cuerpo del analista sin tocar, salvo:
 *   - sin ANALISTA_URL o sin ANALISTA_SECRET, o analista caído → 503 legible;
 *   - una ESCRITURA que agota el tiempo → 504 «revisa antes de reintentar»;
 *   - un 401 del analista (firma rechazada: secreto distinto, reloj
 *     desfasado) → 503. Si pasara tal cual, apiFetch lo tomaría por sesión
 *     caducada y sacaría al usuario del sistema por un fallo de configuración
 *     que no es suyo.
 *
 * Roles: el cajero (vendedor) no entra (Roles::requiereNegocio). Revertir el
 * aprendizaje es sólo del admin: aquí y en la ruta (role:admin). El analista
 * vuelve a comprobar el rol con la cabecera firmada.
 */
class AnalistaProxyController extends Controller
{
    private const NO_DISPONIBLE = 'El analista no está disponible en esta instancia.';

    /** Subrutas que sólo puede pedir el admin (además de la ruta con role:admin). */
    private const SOLO_ADMIN = ['aprendizaje/revertir'];

    public function reenviar(Request $request, ?string $resto = null)
    {
        $resto = trim((string) $resto, '/');

        $tenant  = app()->bound('tenant') ? app('tenant') : null;
        $empresa = isset($tenant->id) ? (int) $tenant->id : 0;
        if ($empresa <= 0) {
            return response()->json(['message' => 'Empresa no resuelta.'], 403);
        }

        $usuario = $request->user();
        if (! $usuario) {
            // Con el middleware oauth no pasa; sin él, un rol vacío pasaría
            // por «no cajero». Se corta antes de firmar nada.
            return response()->json(['message' => 'Usuario no resuelto.'], 403);
        }
        Roles::requiereNegocio($usuario);
        $rol = Roles::rolDe($usuario);
        if (in_array($resto, self::SOLO_ADMIN, true) && $rol !== 'admin') {
            return response()->json(['message' => 'Solo el administrador puede hacer esto.'], 403);
        }

        $base    = rtrim((string) (config('services.analista.url') ?: env('ANALISTA_URL', '')), '/');
        $secreto = (string) (config('services.analista.secret') ?: env('ANALISTA_SECRET', ''));
        if ($base === '' || $secreto === '' || $resto === '') {
            return $this->noDisponible();
        }

        $ruta   = '/v1/' . implode('/', array_map('rawurlencode', explode('/', $resto)));
        $query  = (string) $request->server('QUERY_STRING', '');
        $uri    = new Uri($base . $ruta . ($query !== '' ? '?' . $query : ''));
        $metodo = strtoupper($request->method());
        $cuerpo = (string) $request->getContent();

        $cabeceras = $this->cabecerasFirmadas($secreto, $metodo, $ruta, $uri->getQuery(), $empresa,
            (string) ($usuario->id ?? ''), $rol, $this->sucursal(), $cuerpo);
        $cabeceras['Accept'] = 'application/json';

        $timeout = max(1, (int) (config('services.analista.timeout') ?: env('ANALISTA_TIMEOUT', 25)));

        try {
            $cliente = Http::withHeaders($cabeceras)
                ->connectTimeout(3)
                ->timeout($timeout)
                ->withOptions(['allow_redirects' => false, 'http_errors' => false]);

            if ($cuerpo !== '') {
                $cliente = $cliente->withBody($cuerpo, $request->header('Content-Type', 'application/json'));
            }

            $res = $cliente->send($metodo, (string) $uri);
        } catch (ConnectionException $e) {
            $agotado = str_contains($e->getMessage(), 'cURL error 28') || stripos($e->getMessage(), 'timed out') !== false;
            Log::warning('analista: sin respuesta', ['metodo' => $metodo, 'ruta' => $ruta, 'agotado' => $agotado, 'error' => $e->getMessage()]);

            if ($agotado && ! in_array($metodo, ['GET', 'HEAD'], true)) {
                return response()->json([
                    'message' => 'El analista no respondió a tiempo. Puede que la acción se haya hecho: revisa antes de reintentar.',
                ], 504);
            }
            return $this->noDisponible();
        } catch (\Throwable $e) {
            Log::warning('analista: error', ['metodo' => $metodo, 'ruta' => $ruta, 'error' => $e->getMessage()]);
            return $this->noDisponible();
        }

        if ($res->status() === 401) {
            // Nunca imprimir el secreto: solo que la firma no cuadró.
            Log::warning('analista: firma rechazada (ANALISTA_SECRET distinto o reloj desfasado)', ['ruta' => $ruta]);
            return $this->noDisponible();
        }

        return response($res->body(), $res->status())
            ->header('Content-Type', $res->header('Content-Type') ?: 'application/json');
    }

    /**
     * Cabeceras X-Analista-* con la firma de §11.2. Pública y estática para que
     * las pruebas (y quien reenvíe desde WhatsApp) calculen exactamente lo mismo.
     */
    public static function cabecerasFirmadas(string $secreto, string $metodo, string $ruta, string $query,
        int $empresa, string $usuario, string $rol, string $sucursal, string $cuerpo, ?int $ts = null): array
    {
        $ts = (string) ($ts ?? time());
        $canonica = implode("\n", [
            'v1', strtoupper($metodo), $ruta, $query,
            (string) $empresa, $usuario, $rol, $sucursal,
            $ts, hash('sha256', $cuerpo),
        ]);

        return [
            'X-Analista-Empresa'  => (string) $empresa,
            'X-Analista-Usuario'  => $usuario,
            'X-Analista-Rol'      => $rol,
            'X-Analista-Sucursal' => $sucursal,
            'X-Analista-Ts'       => $ts,
            'X-Analista-Firma'    => hash_hmac('sha256', $canonica, $secreto),
        ];
    }

    /** Sucursal que resolvió BranchMiddleware (id) o vacío. */
    private function sucursal(): string
    {
        $id = app()->bound('branch_id') ? app('branch_id') : null;
        return $id === null || $id === '' ? '' : (string) $id;
    }

    private function noDisponible()
    {
        return response()->json(['message' => self::NO_DISPONIBLE], 503);
    }
}
