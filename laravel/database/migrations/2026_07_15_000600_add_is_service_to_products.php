<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Productos de tipo SERVICIO (comisión de recarga, delivery, etc.): no llevan
// inventario — la venta no asigna lotes FEFO ni descuenta stock. Default
// false: ningún producto existente cambia de comportamiento.
class AddIsServiceToProducts extends Migration
{
    public function up()
    {
        if (Schema::hasTable('products') && ! Schema::hasColumn('products', 'is_service')) {
            Schema::table('products', function (Blueprint $table) {
                $table->boolean('is_service')->default(false);
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('products') && Schema::hasColumn('products', 'is_service')) {
            Schema::table('products', function (Blueprint $table) {
                $table->dropColumn('is_service');
            });
        }
    }
}
