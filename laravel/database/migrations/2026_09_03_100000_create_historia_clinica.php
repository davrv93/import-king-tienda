<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * App del hub «historia-clinica» (vertical farmacia): consultorio en botica.
 *
 * Cita (agenda_citas, módulo existente) → consulta con nota SOAP sobre la
 * historia del paciente → receta con firma adjunta del doctor y su CMP →
 * cobro en el POS (la venta guarda hc_receta_id y la receta pasa a
 * dispensada). La firma y el CMP se SNAPSHOTEAN en la receta: si el doctor
 * cambia su firma después, las recetas ya emitidas no cambian.
 *
 * Migración manual por pod, como siempre.
 */
class CreateHistoriaClinica extends Migration
{
    public function up()
    {
        // La cita de consulta médica conoce a su doctor (users.id).
        if (Schema::hasTable('agenda_citas') && ! Schema::hasColumn('agenda_citas', 'doctor_user_id')) {
            Schema::table('agenda_citas', function (Blueprint $t) {
                $t->unsignedBigInteger('doctor_user_id')->nullable();
            });
        }

        if (! Schema::hasTable('hc_medicos')) {
            // Perfil médico del usuario: sin CMP + firma cargada no se
            // puede emitir receta.
            Schema::create('hc_medicos', function (Blueprint $t) {
                $t->bigIncrements('id');
                $t->unsignedBigInteger('company_id');
                $t->unsignedBigInteger('user_id');
                $t->string('cmp', 20)->nullable();
                $t->string('especialidad', 80)->nullable();
                $t->text('firma_b64')->nullable();   // PNG base64 (sin data:)
                $t->boolean('activo')->default(true);
                $t->timestamps();
                $t->unique(['company_id', 'user_id']);
            });
        }

        if (! Schema::hasTable('hc_historias')) {
            Schema::create('hc_historias', function (Blueprint $t) {
                $t->bigIncrements('id');
                $t->unsignedBigInteger('company_id');
                $t->unsignedBigInteger('customer_id');
                $t->text('antecedentes')->nullable();
                $t->string('alergias', 300)->nullable();
                $t->text('medicacion')->nullable();
                $t->timestamps();
                $t->unique(['company_id', 'customer_id']);
            });
        }

        if (! Schema::hasTable('hc_consultas')) {
            Schema::create('hc_consultas', function (Blueprint $t) {
                $t->bigIncrements('id');
                $t->unsignedBigInteger('company_id');
                $t->unsignedBigInteger('historia_id');
                $t->unsignedBigInteger('cita_id')->nullable();     // agenda_citas.id
                $t->unsignedBigInteger('doctor_user_id');
                $t->string('motivo', 200)->nullable();
                $t->text('soap_s')->nullable();
                $t->text('soap_o')->nullable();
                $t->text('soap_a')->nullable();
                $t->text('soap_p')->nullable();
                $t->string('cie10', 10)->nullable();
                $t->text('signos_json')->nullable();                // {pa, fc, temp, spo2, peso, talla}
                $t->text('examenes')->nullable();                   // órdenes de laboratorio
                $t->unsignedSmallInteger('descanso_dias')->nullable(); // constancia de descanso
                $t->string('referencia', 300)->nullable();          // derivación a especialista/IPRESS
                $t->string('estado', 12)->default('abierta');       // abierta|cerrada
                $t->timestamps();
                $t->index(['company_id', 'doctor_user_id']);
                $t->index(['company_id', 'historia_id']);
            });
        }

        if (! Schema::hasTable('hc_recetas')) {
            Schema::create('hc_recetas', function (Blueprint $t) {
                $t->bigIncrements('id');
                $t->unsignedBigInteger('company_id');
                $t->unsignedBigInteger('consulta_id')->nullable();
                $t->unsignedBigInteger('doctor_user_id');
                $t->unsignedBigInteger('customer_id')->nullable();
                $t->unsignedInteger('numero');                      // correlativo POR empresa
                $t->string('codigo', 24);                           // R-2026-0001
                $t->string('estado', 12)->default('emitida');       // emitida|dispensada|anulada
                $t->text('indicaciones')->nullable();
                $t->string('doctor_nombre', 120);                   // snapshots: la receta no cambia
                $t->string('cmp', 20);
                $t->string('especialidad', 80)->nullable();
                $t->text('firma_b64')->nullable();
                $t->unsignedBigInteger('sale_id')->nullable();      // venta que la dispensó
                $t->date('valida_hasta')->nullable();
                $t->timestamps();
                $t->unique(['company_id', 'codigo']);
                $t->index(['company_id', 'estado']);
            });
        }

        if (! Schema::hasTable('hc_receta_items')) {
            Schema::create('hc_receta_items', function (Blueprint $t) {
                $t->bigIncrements('id');
                $t->unsignedBigInteger('receta_id');
                $t->unsignedBigInteger('product_id')->nullable();   // null = comprar fuera
                $t->string('nombre', 200);
                $t->string('dosis', 220)->nullable();               // 1 tab c/8 h × 3 días
                $t->decimal('cantidad', 10, 2)->default(1);
                $t->decimal('precio', 10, 2)->default(0);
                $t->timestamps();
                $t->index('receta_id');
            });
        }

        // La venta que dispensa una receta la referencia (para el vínculo
        // inverso basta hc_recetas.sale_id, pero el POS manda hc_receta_id
        // en el payload y esto deja rastro también en sales).
        if (Schema::hasTable('sales') && ! Schema::hasColumn('sales', 'hc_receta_id')) {
            Schema::table('sales', function (Blueprint $t) {
                $t->unsignedBigInteger('hc_receta_id')->nullable();
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('hc_receta_items');
        Schema::dropIfExists('hc_recetas');
        Schema::dropIfExists('hc_consultas');
        Schema::dropIfExists('hc_historias');
        Schema::dropIfExists('hc_medicos');
        if (Schema::hasTable('sales') && Schema::hasColumn('sales', 'hc_receta_id')) {
            Schema::table('sales', function (Blueprint $t) { $t->dropColumn('hc_receta_id'); });
        }
        if (Schema::hasTable('agenda_citas') && Schema::hasColumn('agenda_citas', 'doctor_user_id')) {
            Schema::table('agenda_citas', function (Blueprint $t) { $t->dropColumn('doctor_user_id'); });
        }
    }
}
