<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * N.º de operación del abono (Yape, Plin, transferencia, tarjeta).
 *
 * Sin esta columna el dato viajaba desde el formulario y se descartaba en
 * silencio, así que un abono electrónico quedaba sin nada con qué conciliarlo
 * contra el extracto del banco. Es opcional a propósito: exigirlo trabaría la
 * caja, y en efectivo no aplica.
 */
class AddReferenceToReceivablePayments extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('receivable_payments')) return;
        if (Schema::hasColumn('receivable_payments', 'reference')) return;

        Schema::table('receivable_payments', function (Blueprint $table) {
            $table->string('reference', 60)->nullable()->after('method');
        });
    }

    public function down()
    {
        if (! Schema::hasTable('receivable_payments')) return;
        if (! Schema::hasColumn('receivable_payments', 'reference')) return;

        Schema::table('receivable_payments', function (Blueprint $table) {
            $table->dropColumn('reference');
        });
    }
}
