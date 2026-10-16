<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Flujos conversacionales de WhatsApp: /api/avisos/flujos* → pod Go.
 *
 * El motor de flujos vive en evolution-go y SOLO el pod sabe hablarle
 * (interno/api/ui_whatsapp_flujos.go: pone la instancia vinculada de la
 * empresa y reenvía a /flow/*). Cuando el nginx del borde está en motor PHP,
 * /api/* entero llega aquí y estas rutas no existían: el GET casaba con el
 * `PUT /avisos/flujos` de la v1 y Laravel contestaba 405 («The GET method is
 * not supported…»). Este controlador cierra ese hueco reenviando la petición
 * TAL CUAL al pod por la red interna de la instancia.
 *
 * Qué se reenvía y por qué:
 *   - método, subruta, query string cruda y cuerpo crudo con su Content-Type;
 *   - Authorization: el pod acepta el token de Passport (PuenteSesionPHP lo
 *     busca en oauth_access_tokens de la MISMA base) y con él resuelve al
 *     usuario, su rol (role:admin) y su empresa (paso 0 del resolutor);
 *   - X-Tenant-Slug, X-Branch-Id y Host: el mismo contexto que traía el
 *     navegador, por si el resolutor tuviera que caer a los pasos 1-3;
 *   - X-Forwarded-For / X-Real-IP: el pod anota la IP del cliente, no la del
 *     contenedor PHP.
 * Cookies no: el frontend se autentica sólo con el Bearer.
 *
 * Respuesta: estado y cuerpo del pod sin tocar (un 400 de validación del
 * motor sigue siendo 400 en la pantalla). Dos excepciones, nunca un 500:
 *   - sin POD_INTERNO_URL, pod caído o sin capa de WhatsApp (su 501
 *     «no portada») → 503 con mensaje legible;
 *   - una ESCRITURA que agota el tiempo → 504 que avisa de revisar antes de
 *     reintentar: el pod pudo haberla hecho (p. ej. /enviar), y repetirla a
 *     ciegas manda los mensajes dos veces.
 */
class FlujosProxyController extends Controller
{
    private const NO_DISPONIBLE = 'Los flujos no están disponibles en esta instancia.';

    public function reenviar(Request $request, ?string $resto = null)
    {
        $base = rtrim((string) (config('services.pod_interno.url') ?: env('POD_INTERNO_URL', '')), '/');
        if ($base === '') {
            return $this->noDisponible();
        }

        $ruta = '/api/avisos/flujos';
        if ($resto !== null && $resto !== '') {
            $ruta .= '/' . implode('/', array_map('rawurlencode', explode('/', $resto)));
        }
        $query = (string) $request->server('QUERY_STRING', '');
        $url   = $base . $ruta . ($query !== '' ? '?' . $query : '');

        $metodo = strtoupper($request->method());

        $cabeceras = array_filter([
            'Accept'          => $request->header('Accept', 'application/json'),
            'Authorization'   => $request->header('Authorization'),
            'X-Tenant-Slug'   => $request->header('X-Tenant-Slug') ?: $this->slugResuelto(),
            'X-Branch-Id'     => $request->header('X-Branch-Id'),
            'Host'            => $request->getHttpHost(),
            'X-Forwarded-Host'  => $request->header('X-Forwarded-Host') ?: $request->getHttpHost(),
            'X-Forwarded-Proto' => $request->header('X-Forwarded-Proto') ?: $request->getScheme(),
            'X-Forwarded-For' => $this->cadenaXff($request),
            'X-Real-IP'       => $request->header('X-Real-IP') ?: $request->server('REMOTE_ADDR'),
            'User-Agent'      => $request->header('User-Agent'),
        ], fn ($v) => $v !== null && $v !== '');

        $timeout = max(1, (int) env('POD_INTERNO_TIMEOUT', 25));

        try {
            $cliente = Http::withHeaders($cabeceras)
                ->connectTimeout(3)
                ->timeout($timeout)
                ->withOptions(['allow_redirects' => false, 'http_errors' => false]);

            $cuerpo = $request->getContent();
            if ($cuerpo !== '') {
                $cliente = $cliente->withBody($cuerpo, $request->header('Content-Type', 'application/json'));
            }

            $res = $cliente->send($metodo, $url);
        } catch (ConnectionException $e) {
            $agotado = str_contains($e->getMessage(), 'cURL error 28') || stripos($e->getMessage(), 'timed out') !== false;
            Log::warning('flujos→pod: sin respuesta', ['metodo' => $metodo, 'ruta' => $ruta, 'agotado' => $agotado, 'error' => $e->getMessage()]);

            if ($agotado && ! in_array($metodo, ['GET', 'HEAD'], true)) {
                return response()->json([
                    'message' => 'El motor de flujos no respondió a tiempo. Puede que la acción se haya hecho: revisa antes de reintentar.',
                ], 504);
            }
            return $this->noDisponible();
        } catch (\Throwable $e) {
            Log::warning('flujos→pod: error', ['metodo' => $metodo, 'ruta' => $ruta, 'error' => $e->getMessage()]);
            return $this->noDisponible();
        }

        // 501 + X-Pjg-No-Portada: el pod de esta instancia no lleva la capa de
        // WhatsApp. Con el motor PHP nadie detrás lo recoge, así que se traduce.
        if ($res->status() === 501 && $res->header('X-Pjg-No-Portada') !== '') {
            return $this->noDisponible();
        }

        return response($res->body(), $res->status())
            ->header('Content-Type', $res->header('Content-Type') ?: 'application/json');
    }

    private function noDisponible()
    {
        return response()->json(['message' => self::NO_DISPONIBLE], 503);
    }

    /** Slug de la empresa que resolvió TenantMiddleware, si el navegador no mandó cabecera. */
    private function slugResuelto(): ?string
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->slug) && $t->slug !== '' ? (string) $t->slug : null;
    }

    /** X-Forwarded-For del borde más el salto de este contenedor; el pod toma la primera. */
    private function cadenaXff(Request $request): ?string
    {
        $previa = trim((string) $request->header('X-Forwarded-For', ''));
        $remota = (string) $request->server('REMOTE_ADDR', '');
        if ($previa === '') return $remota !== '' ? $remota : null;
        return $remota !== '' ? $previa . ', ' . $remota : $previa;
    }
}
