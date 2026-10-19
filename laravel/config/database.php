<?php
return [
    'default' => env('DB_CONNECTION', 'pgsql'),
    'connections' => [
        // Base de evolution-go (whatsmeow) en el mismo Postgres: de ahí sale
        // el celular real de un LID de WhatsApp (tabla whatsmeow_lid_map).
        'evogo_auth' => [
            'driver' => 'pgsql',
            'host' => env('DB_HOST', '127.0.0.1'),
            'port' => env('DB_PORT', '5432'),
            'database' => env('EVOGO_AUTH_DB', 'evogo_auth'),
            'username' => env('DB_USERNAME', 'botica'),
            'password' => env('DB_PASSWORD', ''),
            'charset' => 'utf8',
            'prefix' => '',
            'schema' => 'public',
            'sslmode' => 'prefer',
        ],

        'pgsql' => [
            'driver' => 'pgsql',
            'url' => env('DATABASE_URL'),
            'host' => env('DB_HOST', '127.0.0.1'),
            'port' => env('DB_PORT', '5432'),
            'database' => env('DB_DATABASE', 'botica_matriz'),
            'username' => env('DB_USERNAME', 'botica'),
            // Sin valor por defecto (auditoría 13-09-2026 · A-06): una
            // instancia sin la variable conectaba con una contraseña escrita
            // en el repositorio.
            'password' => env('DB_PASSWORD', ''),
            'charset' => 'utf8',
            'prefix' => '',
            'prefix_indexes' => true,
            'schema' => 'public',
            'sslmode' => 'prefer',
        ],
    ],
    'migrations' => 'migrations',
    'redis' => ['client' => env('REDIS_CLIENT', 'phpredis'), 'default' => ['host' => env('REDIS_HOST', '127.0.0.1'), 'password' => env('REDIS_PASSWORD', null), 'port' => env('REDIS_PORT', 6379), 'database' => env('REDIS_DB', 0)]],
];
