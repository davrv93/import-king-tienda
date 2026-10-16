<?php
return [
    // Servicio propio de alertas DIGEMID (digemid-alerts-api). La clave se
    // queda en el servidor: la del navegador viaja en /env.js y cualquiera la
    // ve, ésta no sale de aquí.
    'digemid' => [
        'url' => env('DIGEMID_API_URL', ''),
        'key' => env('DIGEMID_API_KEY', ''),
    ],

];
