<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Sanadora: 2026_06_30_000001_add_mascot_to_companies corre ANTES de
// 2026_07_01_000001_create_companies_table (orden por nombre de archivo),
// así que en bases creadas desde cero su guard `hasTable` la salta y
// companies queda sin `mascot` (rompía PUT /companies/{id} con 42703).
// Esta migración, fechada después de la creación, garantiza la columna en
// cualquier despliegue nuevo. Idempotente: no toca bases que ya la tienen.
class EnsureMascotColumnOnCompanies extends Migration
{
    public function up()
    {
        if (Schema::hasTable('companies') && !Schema::hasColumn('companies', 'mascot')) {
            Schema::table('companies', function (Blueprint $table) {
                $table->string('mascot')->default('saludsito');
            });
        }
    }

    public function down()
    {
        // No se elimina: la columna pertenece a la migración original de mascot.
    }
}
