<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Guía de remisión (opcional) a nivel de orden de compra. Aditivo/nullable;
 * idempotente. No afecta otros rubros.
 */
class AddGuiaRemisionToPurchaseOrders extends Migration
{
    public function up()
    {
        if (Schema::hasTable('purchase_orders') && ! Schema::hasColumn('purchase_orders', 'guia_remision')) {
            Schema::table('purchase_orders', function (Blueprint $table) {
                $table->string('guia_remision', 40)->nullable();
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('purchase_orders') && Schema::hasColumn('purchase_orders', 'guia_remision')) {
            Schema::table('purchase_orders', function (Blueprint $table) {
                $table->dropColumn('guia_remision');
            });
        }
    }
}
