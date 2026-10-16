<?php

$appUrl    = rtrim(env('APP_URL', 'http://localhost:39768'), '/');
$publicUrl = rtrim(env('PUBLIC_APP_URL', 'http://localhost:41871'), '/');

// Build allowlist from env — always include both the API origin and the frontend origin.
// In production set APP_URL and PUBLIC_APP_URL to the real server addresses.
// El landing comercial vive en el dominio raíz y NO puede hablar con el
// backend por su propia ruta: el `/api/` del apex apunta a app_backend, que
// está detenido. Así que su formulario de contacto llama a un backend vivo
// desde otro origen, y ese origen tiene que estar en la lista.
//
// Va por variable de entorno y no fijo en el código porque cada instancia
// decide si atiende al landing o no: dejarlo abierto en todas sería ampliar la
// superficie de todas para el beneficio de una.
$landingUrl = rtrim((string) env('LANDING_URL', ''), '/');

$origins = array_values(array_unique(array_filter([$appUrl, $publicUrl, $landingUrl])));

return [
    'paths'                => ['api/*', 'oauth/*'],
    'allowed_methods'      => ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    'allowed_origins'      => $origins,
    'allowed_origins_patterns' => [],
    'allowed_headers'      => ['Content-Type', 'Authorization', 'X-Requested-With', 'X-SuperAdmin-Key', 'X-Sunat-Master-Key'],
    'exposed_headers'      => [],
    'max_age'              => 3600,
    'supports_credentials' => true,
];
