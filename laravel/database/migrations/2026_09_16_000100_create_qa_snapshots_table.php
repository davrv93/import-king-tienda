<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Resultados de la matriz de pruebas (QA Hub). Una fila por corrida, con el
 * reporte completo en JSON: la verdad de las pruebas es del CÓDIGO, no de la
 * empresa, por eso la tabla es global (sin company_id). La UI muestra la
 * última corrida y su histórico.
 */
class CreateQaSnapshotsTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('qa_snapshots')) return;
        Schema::create('qa_snapshots', function (Blueprint $t) {
            $t->id();
            $t->timestamp('generado')->nullable();      // cuándo corrió (hora del runner)
            $t->string('motor', 20)->nullable();        // puppeteer | playwright | mixto
            $t->string('base', 255)->nullable();        // SPA objetivo
            $t->string('host', 120)->nullable();        // máquina que ejecutó
            $t->jsonb('resumen')->nullable();           // {total, ok, falla, pendiente, error}
            $t->jsonb('payload');                       // reporte completo (módulos + casos)
            $t->timestamps();
            $t->index('generado');
        });
    }

    public function down()
    {
        Schema::dropIfExists('qa_snapshots');
    }
}
