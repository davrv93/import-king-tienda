<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Compromiso de pago: la fecha en que el CLIENTE dijo que va a pagar.
 *
 * Es distinta de due_date (el vencimiento del documento) y por eso va en su
 * propia columna: pisar el vencimiento falsearía la antigüedad y el reporte de
 * vencidos. Este dato es el que convierte la lista de deuda en agenda de
 * cobranza — "a quién llamo hoy" sale de acá, no del vencimiento.
 */
class AddPromisedDateToReceivables extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('accounts_receivable')) return;

        Schema::table('accounts_receivable', function (Blueprint $table) {
            if (! Schema::hasColumn('accounts_receivable', 'promised_date')) {
                $table->date('promised_date')->nullable()->after('due_date');
            }
            if (! Schema::hasColumn('accounts_receivable', 'promised_note')) {
                $table->string('promised_note', 160)->nullable()->after('promised_date');
            }
        });
    }

    public function down()
    {
        if (! Schema::hasTable('accounts_receivable')) return;

        Schema::table('accounts_receivable', function (Blueprint $table) {
            foreach (['promised_note', 'promised_date'] as $col) {
                if (Schema::hasColumn('accounts_receivable', $col)) $table->dropColumn($col);
            }
        });
    }
}
