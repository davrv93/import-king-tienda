<?php

namespace App\Http\Middleware;

use Illuminate\Http\Middleware\TrustProxies as Middleware;
use Illuminate\Http\Request;

/**
 * Proxies de confianza · B-05 de la auditoría del 13-09-2026.
 *
 * Hasta Laravel 8 esto lo resolvía `fideloper/proxy`, que leía
 * `config/trustedproxy.php`. Desde Laravel 9 el middleware viene en el
 * framework y la configuración se declara aquí, en propiedades de la clase.
 *
 * Se siguen leyendo los mismos valores del mismo fichero para que el
 * comportamiento no cambie con la subida de versión y para que la
 * justificación de por qué `proxies = '*'` es seguro en este montaje siga
 * viviendo junto al valor. Si el fichero desapareciera, los valores por
 * defecto de abajo son los que ese fichero traía.
 */
class TrustProxies extends Middleware
{
    /**
     * @var array<int, string>|string|null
     */
    protected $proxies;

    /**
     * @var int
     */
    protected $headers;

    public function __construct()
    {
        $this->proxies = config('trustedproxy.proxies', '*');

        $this->headers = config('trustedproxy.headers',
            Request::HEADER_X_FORWARDED_FOR
            | Request::HEADER_X_FORWARDED_HOST
            | Request::HEADER_X_FORWARDED_PORT
            | Request::HEADER_X_FORWARDED_PROTO);
    }
}
