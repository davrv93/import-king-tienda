<?php

namespace App\Http\Middleware;

use App\Support\EtagCondicional as Etag;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * ETag por HASH DEL CUERPO para los GET JSON de la API (plan F2).
 *
 * Va en el grupo `api`: cubre las ~40 peticiones de la precarga offline sin
 * tocar cada controlador. El cuerpo se arma igual —solo ahorra red—, pero no
 * puede equivocarse: dos cuerpos con el mismo hash son el mismo cuerpo, sea
 * quien sea el usuario o la sucursal que lo pida.
 *
 * NO actúa (deja la respuesta tal cual) si:
 *  · no es GET/HEAD o no es 200 (los errores no se ratifican);
 *  · el controlador ya puso su ETag (/products y /customers con firma,
 *    /public/company, DIGEMID): ellos ya resolvieron el 304;
 *  · no es JSON, es un flujo (SSE) o un archivo;
 *  · pide `no-store` (reportes que se exportan, caja): quien lo puso no quiere
 *    copia en el navegador y un ETag no le sirve de nada.
 */
class EtagCondicional
{
    public function handle(Request $request, Closure $next)
    {
        $respuesta = $next($request);

        if (! $request->isMethod('GET') && ! $request->isMethod('HEAD')) {
            return $respuesta;
        }
        if ($respuesta->getStatusCode() !== 200
            || $respuesta->headers->has('ETag')
            || $respuesta instanceof StreamedResponse
            || $respuesta instanceof BinaryFileResponse
            || ! str_contains((string) $respuesta->headers->get('Content-Type', ''), 'json')
            || str_contains((string) $respuesta->headers->get('Cache-Control', ''), 'no-store')) {
            return $respuesta;
        }
        $cuerpo = $respuesta->getContent();
        if (! is_string($cuerpo) || $cuerpo === '') {
            return $respuesta;
        }

        $etag = 'W/"b-' . md5($cuerpo) . '"';
        if (Etag::coincide($request, $etag)) {
            return Etag::noModificado($etag);
        }
        $respuesta->headers->set('ETag', $etag);
        // Si el controlador eligió su propia política (max-age, public…), se
        // respeta; solo se fija la de revalidar siempre cuando venía la de
        // Symfony por defecto («no-cache, private»).
        $cc = $respuesta->headers;
        if (! $cc->hasCacheControlDirective('max-age') && ! $cc->hasCacheControlDirective('s-maxage')
            && ! $cc->hasCacheControlDirective('public')) {
            $respuesta->headers->set('Cache-Control', Etag::CACHE_CONTROL);
        }

        return $respuesta;
    }
}
