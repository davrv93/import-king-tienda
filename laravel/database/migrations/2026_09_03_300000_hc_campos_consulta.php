<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Campos que la NTS 139-MINSA pide en la consulta ambulatoria y que
 * faltaban como campos propios (no todo cabe en el SOAP):
 *  - hc_consultas.indicaciones  → indicaciones NO farmacológicas (dieta,
 *    reposo, cuidados) — las de la receta viven en hc_recetas.
 *  - hc_consultas.observaciones → observaciones libres de la atención.
 *  - hc_historias.notas         → nota general del paciente (lo que el
 *    doctor quiere ver SIEMPRE al abrirlo, independiente de la consulta).
 *
 * Migración manual por pod, como siempre.
 */
class HcCamposConsulta extends Migration
{
    public function up()
    {
        if (Schema::hasTable('hc_consultas') && ! Schema::hasColumn('hc_consultas', 'indicaciones')) {
            Schema::table('hc_consultas', function (Blueprint $t) {
                $t->text('indicaciones')->nullable();
                $t->text('observaciones')->nullable();
            });
        }
        if (Schema::hasTable('hc_historias') && ! Schema::hasColumn('hc_historias', 'notas')) {
            Schema::table('hc_historias', function (Blueprint $t) {
                $t->text('notas')->nullable();
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('hc_consultas') && Schema::hasColumn('hc_consultas', 'indicaciones')) {
            Schema::table('hc_consultas', function (Blueprint $t) { $t->dropColumn(['indicaciones', 'observaciones']); });
        }
        if (Schema::hasTable('hc_historias') && Schema::hasColumn('hc_historias', 'notas')) {
            Schema::table('hc_historias', function (Blueprint $t) { $t->dropColumn('notas'); });
        }
    }
}
