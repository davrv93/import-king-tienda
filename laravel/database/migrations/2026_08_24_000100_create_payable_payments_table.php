<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Abonos individuales a cuentas por pagar (Mejora boticalima).
 *
 * accounts_payable solo acumulaba paid_amount: no quedaba registro de CUÁNDO
 * ni de cuánto fue cada abono. Esta tabla es el espejo de receivable_payments
 * (cobranzas) del lado proveedor. Las reversas (deshacer abono) se guardan
 * como filas NEGATIVAS: el rastro completo queda, nada se borra.
 */
class CreatePayablePaymentsTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('payable_payments')) return;
        Schema::create('payable_payments', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('company_id')->index();
            $table->unsignedBigInteger('payable_id')->index();
            $table->decimal('amount', 12, 2);          // negativo = reversa
            $table->string('method', 30)->nullable();
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('notes', 200)->nullable();
            $table->timestamps();
        });
    }

    public function down()
    {
        Schema::dropIfExists('payable_payments');
    }
}
