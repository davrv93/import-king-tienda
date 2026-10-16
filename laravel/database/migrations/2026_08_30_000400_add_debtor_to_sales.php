<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Separa el DEUDOR del cliente a facturar en las ventas (frío/frigorífico).
 *
 * Hasta ahora `sales.customer_*` era a la vez el destinatario del comprobante
 * y el deudor de la cuenta por cobrar. Ahora:
 *   - `sales.customer_*`   = a quién se EMITE el comprobante (facturado a).
 *   - `sales.debtor_*`     = quién queda con la DEUDA (dueño de la línea de crédito).
 * Cuando ambos son el mismo (caso normal), debtor_* = customer_*.
 * Columnas nullable → las ventas existentes siguen válidas (deudor = customer).
 */
class AddDebtorToSales extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('sales')) return;

        Schema::table('sales', function (Blueprint $t) {
            if (! Schema::hasColumn('sales', 'debtor_customer_id')) $t->unsignedBigInteger('debtor_customer_id')->nullable()->index();
            if (! Schema::hasColumn('sales', 'debtor_name'))        $t->string('debtor_name')->nullable();
            if (! Schema::hasColumn('sales', 'debtor_document'))    $t->string('debtor_document', 20)->nullable();
        });
    }

    public function down()
    {
        if (! Schema::hasTable('sales')) return;
        Schema::table('sales', function (Blueprint $t) {
            foreach (['debtor_customer_id', 'debtor_name', 'debtor_document'] as $c) {
                if (Schema::hasColumn('sales', $c)) $t->dropColumn($c);
            }
        });
    }
}
