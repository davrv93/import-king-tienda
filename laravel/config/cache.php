<?php
return [
    'default' => env('CACHE_DRIVER', 'file'),
    'stores' => [
        'file' => [
            'driver' => 'file',
            'path'   => storage_path('framework/cache/data'),
        ],
        // Cache en Redis (en memoria) — quita la escritura/lectura de cientos
        // de archivos por hit del store file en el EC2 y reduce CPU/IO. Se
        // activa con CACHE_DRIVER=redis en el compose (ver docker-compose.yml);
        // la conexión vive en config/database.php ('redis' => ['default']).
        'redis' => [
            'driver'     => 'redis',
            'connection' => 'default',
            'lock_connection' => 'default',
        ],
    ],
    'prefix' => env('CACHE_PREFIX', 'botica_cache'),
];
