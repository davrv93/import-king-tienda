<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Fiado / cuaderno de crédito: ventas a crédito por cliente con abonos
// parciales. Espejo de accounts_payable pero por cobrar. Multi-tenant.
// También agrega credit_limit a customers (0 = sin fiado permitido).
class CreateAccountsReceivableTables extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('accounts_receivable')) {
            Schema::create('accounts_receivable', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->index();
                $table->unsignedBigInteger('customer_id')->index();
                $table->unsignedBigInteger('sale_id')->nullable()->index();
                $table->decimal('amount', 12, 2);
                $table->decimal('paid_amount', 12, 2)->default(0);
                $table->date('due_date')->nullable();
                $table->string('status')->default('pendiente'); // pendiente | parcial | pagado
                $table->string('notes')->nullable();
                $table->timestamps();
            });
        }

        if (! Schema::hasTable('receivable_payments')) {
            Schema::create('receivable_payments', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->index();
                $table->unsignedBigInteger('receivable_id')->index();
                $table->unsignedBigInteger('cash_session_id')->nullable();
                $table->unsignedBigInteger('user_id')->nullable();
                $table->decimal('amount', 12, 2);
                $table->string('method')->default('efectivo');
                $table->timestamps();
            });
        }

        if (Schema::hasTable('customers') && ! Schema::hasColumn('customers', 'credit_limit')) {
            Schema::table('customers', function (Blueprint $table) {
                $table->decimal('credit_limit', 12, 2)->default(0);
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('receivable_payments');
        Schema::dropIfExists('accounts_receivable');
        if (Schema::hasTable('customers') && Schema::hasColumn('customers', 'credit_limit')) {
            Schema::table('customers', function (Blueprint $table) {
                $table->dropColumn('credit_limit');
            });
        }
    }
}
