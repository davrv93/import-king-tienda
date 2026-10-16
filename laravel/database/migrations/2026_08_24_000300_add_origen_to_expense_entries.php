<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Origen del gasto en el control de gastos:
 *  - 'manual'            → digitado en Gastos y presupuesto (comportamiento histórico)
 *  - 'planilla_pago'     → generado automáticamente al pagar planilla (worker_payments)
 *  - 'planilla_adelanto' → generado automáticamente al dar un adelanto (worker_advances)
 *
 * `origen_ref_id` guarda el id del pago/adelanto que lo generó: es la llave
 * de la reversa (anular el adelanto retira su gasto) y del candado que impide
 * editar/borrar desde el control lo que se gestiona en Personal.
 */
class AddOrigenToExpenseEntries extends Migration
{
    public function up()
    {
        Schema::table('expense_entries', function (Blueprint $table) {
            $table->string('origen', 24)->default('manual');
            $table->unsignedBigInteger('origen_ref_id')->nullable();
            $table->index(['company_id', 'origen']);
        });
    }

    public function down()
    {
        Schema::table('expense_entries', function (Blueprint $table) {
            $table->dropIndex(['company_id', 'origen']);
            $table->dropColumn(['origen', 'origen_ref_id']);
        });
    }
}
