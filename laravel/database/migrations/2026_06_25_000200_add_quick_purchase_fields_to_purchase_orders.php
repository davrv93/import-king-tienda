<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class AddQuickPurchaseFieldsToPurchaseOrders extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('purchase_orders')) {
            return;
        }

        Schema::table('purchase_orders', function (Blueprint $table) {
            if (! Schema::hasColumn('purchase_orders', 'document_type')) {
                $table->string('document_type')->nullable()->default('factura');
            }
            if (! Schema::hasColumn('purchase_orders', 'payment_method')) {
                $table->string('payment_method')->nullable()->default('Contado');
            }
            if (! Schema::hasColumn('purchase_orders', 'due_date')) {
                $table->date('due_date')->nullable();
            }
        });
    }

    public function down()
    {
        if (! Schema::hasTable('purchase_orders')) {
            return;
        }

        Schema::table('purchase_orders', function (Blueprint $table) {
            foreach (['document_type', 'payment_method', 'due_date'] as $column) {
                if (Schema::hasColumn('purchase_orders', $column)) {
                    $table->dropColumn($column);
                }
            }
        });
    }
}
