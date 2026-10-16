<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up()
    {
        Schema::table('product_lots', function (Blueprint $table) {
            if (! Schema::hasColumn('product_lots', 'supplier_ruc')) {
                $table->string('supplier_ruc', 11)->nullable();
            }
            if (! Schema::hasColumn('product_lots', 'receipt_path')) {
                // Key en MinIO del comprobante de pago (factura/boleta PDF)
                // asociado al ingreso de este lote.
                $table->text('receipt_path')->nullable();
            }
        });
    }

    public function down()
    {
        Schema::table('product_lots', function (Blueprint $table) {
            if (Schema::hasColumn('product_lots', 'supplier_ruc')) {
                $table->dropColumn('supplier_ruc');
            }
            if (Schema::hasColumn('product_lots', 'receipt_path')) {
                $table->dropColumn('receipt_path');
            }
        });
    }
};
