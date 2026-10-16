<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Detalle de bienes de la Guía de Remisión (GRE, tipo 09).
 *
 * Sin esta columna, store() no persistía los ítems y tanto el XML enviado a
 * SUNAT como la representación impresa caían al ítem genérico "Bienes
 * trasladados x1". Guardamos el arreglo tal cual lo manda el formulario
 * (código/descripción/unidad/cantidad).
 */
class AddItemsJsonToSaleDeliveriesAdvanced extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('sale_deliveries_advanced')) return;
        if (Schema::hasColumn('sale_deliveries_advanced', 'items_json')) return;

        Schema::table('sale_deliveries_advanced', function (Blueprint $t) {
            $t->json('items_json')->nullable();
        });
    }

    public function down()
    {
        if (! Schema::hasTable('sale_deliveries_advanced')) return;
        if (! Schema::hasColumn('sale_deliveries_advanced', 'items_json')) return;

        Schema::table('sale_deliveries_advanced', function (Blueprint $t) {
            $t->dropColumn('items_json');
        });
    }
}
