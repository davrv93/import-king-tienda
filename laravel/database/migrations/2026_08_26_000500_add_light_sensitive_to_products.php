<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Medicamentos sensibles a la luz («No exponer al sol»).
 *
 * products ya tenía los cuidados de almacenamiento (storage_condition,
 * temperature_min/max, cold_chain, controlled, prescription_required) pero
 * NINGÚN campo para la fotosensibilidad, que es lo que se degrada en el
 * anaquel pegado a la ventana o a la puerta.
 *
 * Se agrega UNA sola columna booleana. Guardada con hasTable/hasColumn porque
 * la misma migración corre sobre entornos con distinto historial.
 */
class AddLightSensitiveToProducts extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('products')) return;
        if (Schema::hasColumn('products', 'light_sensitive')) return;

        Schema::table('products', function (Blueprint $table) {
            $table->boolean('light_sensitive')->default(false);
        });
    }

    public function down()
    {
        if (! Schema::hasTable('products')) return;
        if (! Schema::hasColumn('products', 'light_sensitive')) return;

        Schema::table('products', function (Blueprint $table) {
            $table->dropColumn('light_sensitive');
        });
    }
}
