<?php

/*
|--------------------------------------------------------------------------
| Proxies de confianza · B-05 de la auditoría del 13-09-2026
|--------------------------------------------------------------------------
|
| Todas las peticiones llegan por el nginx del borde (`app_nginx`), que es
| quien habla con Internet. Sin esta configuración, `$request->ip()` devuelve
| la IP del contenedor de nginx —siempre la misma, 172.21.0.x— y las bitácoras
| de caja, de anulación de ventas y de permisos guardaban esa dirección para
| todo el mundo. Una bitácora que anota siempre lo mismo no sirve para
| investigar nada: el día que haya que saber desde dónde se cerró una caja, el
| dato estaba ahí y era inútil.
|
| El borde ya manda `X-Forwarded-For` y `X-Real-IP` en cada bloque; lo que
| faltaba era decirle a Laravel que puede creérselos.
|
| `proxies = '*'` es seguro AQUÍ y no en general: el backend PHP no está
| publicado en ningún puerto, sólo escucha dentro de la red de Docker y la
| única forma de llegar a él es atravesando el borde. Nadie de fuera puede
| presentarse directamente con una cabecera inventada.
|
*/

return [
    'proxies' => '*',

    'headers' => Illuminate\Http\Request::HEADER_X_FORWARDED_FOR
        | Illuminate\Http\Request::HEADER_X_FORWARDED_HOST
        | Illuminate\Http\Request::HEADER_X_FORWARDED_PORT
        | Illuminate\Http\Request::HEADER_X_FORWARDED_PROTO,
];
