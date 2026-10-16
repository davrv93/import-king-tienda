<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Sincroniza la secuencia de `companies` con el id más alto de la tabla.
 *
 * POR QUÉ: `2026_07_01_000001_create_companies_table` inserta la compañía
 * inicial con **id = 1 explícito**. En PostgreSQL eso NO avanza el serial, así
 * que en una base creada desde cero (`php artisan migrate` sobre una vacía) la
 * secuencia quedaba en 1 y el primer alta normal —un seeder, o el `crearEmpresa`
 * de `TenantIsolationTest`— moría con:
 *
 *     duplicate key value violates unique constraint "companies_pkey"
 *     Key (id)=(1) already exists
 *
 * En las instancias ya migradas la secuencia se fue avanzando sola a base de
 * altas, así que allí esto es un no-op; en una base nueva es lo que evita el
 * choque. El mismo `setval` ya se usa en `DemoDataSeeder` y
 * `FiveFarmaciasSeeder` por el mismo motivo.
 *
 * Idempotente: recalcula desde `max(id)` en cada corrida.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (DB::connection()->getDriverName() !== 'pgsql') {
            return; // las secuencias son cosa de PostgreSQL
        }
        if (! Schema::hasTable('companies')) {
            return;
        }

        DB::statement(
            "SELECT setval(pg_get_serial_sequence('companies', 'id'), "
            . "COALESCE((SELECT MAX(id) FROM companies), 1))"
        );
    }

    public function down(): void
    {
        // No se revierte: dejar la secuencia por delante del max(id) es el
        // estado correcto y revertirlo provocaría justo el choque que arregla.
    }
};
