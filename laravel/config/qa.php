<?php

return [
    // Matriz de pruebas (fuente única que también lee el runner de Node).
    'manifest' => base_path('qa/manifest.json'),

    // Runner y frontend. En un contenedor donde el frontend no está montado,
    // `qa:run` falla en voz alta; el camino robusto es correr el runner fuera y
    // subir el reporte con `qa:import`.
    'runner'        => env('QA_RUNNER', base_path('../frontend/qa/runner.mjs')),
    'frontend_path' => env('QA_FRONTEND_PATH', base_path('../frontend')),
    'node_bin'      => env('QA_NODE_BIN', 'node'),
    'report'        => env('QA_REPORT', base_path('../frontend/qa/report.json')),

    // Ejecutar desde la app (POST /qa/run) es una capacidad de local/instancia
    // de pruebas. Jamás encendida por defecto: en producción el backend no
    // lanza Chrome.
    'runner_enabled' => env('QA_RUNNER_ENABLED', false),

    // ── Matriz delegada al host ─────────────────────────────────────────────
    // En una instancia real el backend vive en un contenedor sin Chrome ni
    // node: no puede correr la matriz. El host sí los tiene (Chrome real + node).
    // Con esto encendido, POST /qa/run NO lanza Chrome: deja un fichero de
    // trabajo en `storage/app/qa/matriz.job` y un vigilante del host (cron,
    // /home/ubuntu/qa-matriz.sh) siembra los datos QA, corre la matriz y
    // importa el reporte. El avance se lee de `matriz.estado.json`.
    'watcher_enabled' => env('QA_WATCHER_ENABLED', false),
    'job'             => env('QA_JOB', storage_path('app/qa/matriz.job')),
    'job_status'      => env('QA_JOB_STATUS', storage_path('app/qa/matriz.estado.json')),

    // Reiniciar los datos de prueba (POST /qa/seed) corre QaDemoSeeder +
    // QaCasosSeeder: deja botica-qa con sus productos, lotes, sucursales,
    // series y pedidos en el estado declarado. Lo necesitan los casos E2E que
    // consumen stock, cierran cajas o mueven un pedido de estado: sin esto, la
    // segunda pasada de la matriz mide el desgaste de la primera. Separado de
    // `runner_enabled` a propósito: reiniciar fixtures no lanza Chrome.
    'seed_enabled' => env('QA_SEED_ENABLED', false),

    // Corrida diaria programada (solo si runner_enabled). Hora de Lima.
    'schedule_at' => env('QA_SCHEDULE_AT', '03:30'),

    // URL de la SPA contra la que corren los specs (vacío = default del runner).
    'base_url' => env('QA_BASE_URL', ''),
];
