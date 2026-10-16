<?php

/*
 * Registro de la aplicación.
 *
 * El canal por defecto es `daily`: un archivo por día que se descarta solo
 * pasados LOG_DAILY_DAYS. Antes era `single`, un laravel.log que crecía sin
 * límite — en producción llegó a 193 MB (2026-08-22).
 *
 * LOG_LEVEL queda en `debug` para no cambiar en silencio QUÉ se registra.
 * Subirlo a `warning` en producción reduce el volumen drásticamente, pero es
 * una decisión aparte: deja de guardarse el detalle que sirve para depurar.
 */
return [

    'default' => env('LOG_CHANNEL', 'daily'),

    'channels' => [

        'stack' => [
            'driver' => 'stack',
            'channels' => ['daily'],
            'ignore_exceptions' => false,
        ],

        'daily' => [
            'driver' => 'daily',
            'path' => storage_path('logs/laravel.log'),
            'level' => env('LOG_LEVEL', 'debug'),
            'days' => (int) env('LOG_DAILY_DAYS', 14),
        ],

        // Se conserva por si alguna instancia lo referencia explícitamente.
        'single' => [
            'driver' => 'single',
            'path' => storage_path('logs/laravel.log'),
            'level' => env('LOG_LEVEL', 'debug'),
        ],
    ],
];
