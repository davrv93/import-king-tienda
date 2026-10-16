<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Historia Clínica, parte 2: TAREAS que la doctora deja al paciente
 * («sacarse hemograma», «rayos X de tórax») y ADJUNTOS (el resultado del
 * examen, la placa en PDF/foto) colgados de la historia, la consulta o la
 * tarea. Los archivos van a MinIO/S3 con fallback a disco local, en
 * privado (data clínica: la descarga siempre pasa por el endpoint
 * autenticado, nunca por URL pública).
 *
 * Migración manual por pod, como siempre.
 */
class HcTareasAdjuntos extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('hc_tareas')) {
            Schema::create('hc_tareas', function (Blueprint $t) {
                $t->bigIncrements('id');
                $t->unsignedBigInteger('company_id');
                $t->unsignedBigInteger('historia_id');
                $t->unsignedBigInteger('consulta_id')->nullable();
                $t->string('descripcion', 300);
                $t->string('estado', 12)->default('pendiente');   // pendiente|cumplida
                $t->timestamp('cumplida_at')->nullable();
                $t->unsignedBigInteger('creada_por')->nullable(); // users.id (doctor)
                $t->timestamps();
                $t->index(['company_id', 'historia_id']);
            });
        }

        if (! Schema::hasTable('hc_adjuntos')) {
            Schema::create('hc_adjuntos', function (Blueprint $t) {
                $t->bigIncrements('id');
                $t->unsignedBigInteger('company_id');
                $t->unsignedBigInteger('historia_id');
                $t->unsignedBigInteger('consulta_id')->nullable();
                $t->unsignedBigInteger('tarea_id')->nullable();   // resultado de una tarea
                $t->string('disk', 12);                           // s3|local
                $t->string('path', 300);
                $t->string('nombre', 200);                        // nombre original
                $t->string('mime', 120)->nullable();
                $t->unsignedBigInteger('tamano')->default(0);     // bytes
                $t->unsignedBigInteger('subido_por')->nullable();
                $t->timestamps();
                $t->index(['company_id', 'historia_id']);
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('hc_adjuntos');
        Schema::dropIfExists('hc_tareas');
    }
}
