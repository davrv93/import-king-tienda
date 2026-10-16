<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Historia clínica con la estructura de la NTS N° 139-MINSA/2018/DAIN:
 * anamnesis (filiación, enfermedad actual, antecedentes personales /
 * familiares / hábitos), examen físico (funciones vitales con FR e IMC,
 * examen general y por sistemas), análisis y plan (diagnósticos CIE-10,
 * plan de trabajo, tratamiento) y evolución / epicrisis según el tipo de
 * atención (consulta externa, emergencia, hospitalización).
 *
 * Se guarda como JSON al lado de las columnas existentes (soap_*, cie10,
 * signos_json…) para no multiplicar columnas: `ficha_json` en la consulta y
 * `antecedentes_json` en la historia del paciente.
 */
class HcFichaMinsa extends Migration
{
    public function up()
    {
        if (Schema::hasTable('hc_consultas')) {
            Schema::table('hc_consultas', function (Blueprint $t) {
                if (! Schema::hasColumn('hc_consultas', 'tipo_atencion')) $t->string('tipo_atencion', 16)->default('externa'); // externa|emergencia|hospitalizacion
                if (! Schema::hasColumn('hc_consultas', 'ficha_json')) $t->text('ficha_json')->nullable();
            });
        }
        if (Schema::hasTable('hc_historias')) {
            Schema::table('hc_historias', function (Blueprint $t) {
                if (! Schema::hasColumn('hc_historias', 'antecedentes_json')) $t->text('antecedentes_json')->nullable();
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('hc_consultas')) {
            Schema::table('hc_consultas', function (Blueprint $t) {
                if (Schema::hasColumn('hc_consultas', 'ficha_json')) $t->dropColumn('ficha_json');
                if (Schema::hasColumn('hc_consultas', 'tipo_atencion')) $t->dropColumn('tipo_atencion');
            });
        }
        if (Schema::hasTable('hc_historias')) {
            Schema::table('hc_historias', function (Blueprint $t) {
                if (Schema::hasColumn('hc_historias', 'antecedentes_json')) $t->dropColumn('antecedentes_json');
            });
        }
    }
}
