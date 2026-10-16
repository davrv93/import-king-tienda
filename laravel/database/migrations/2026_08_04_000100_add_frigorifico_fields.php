<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Campos del rubro FRIGORÍFICO — trazabilidad sanitaria (SENASA/SANIPES/DIGESA)
 * y cadena de frío. Aditivos, nullable e idempotentes: no afectan otros rubros.
 * La cadena de frío base (temperature_min/max en products, temperature_received
 * en product_lots) ya existe; esto agrega lo específico del rubro cárnico.
 */
class AddFrigorificoFields extends Migration
{
    public function up()
    {
        if (Schema::hasTable('products')) {
            Schema::table('products', function (Blueprint $table) {
                if (! Schema::hasColumn('products', 'shelf_life_days')) {
                    $table->integer('shelf_life_days')->nullable(); // vida útil estándar
                }
                if (! Schema::hasColumn('products', 'sanitary_category')) {
                    $table->string('sanitary_category', 20)->nullable(); // SENASA | SANIPES | DIGESA
                }
                if (! Schema::hasColumn('products', 'merma_factor')) {
                    $table->decimal('merma_factor', 5, 2)->nullable(); // % merma por descongelado
                }
            });
        }

        if (Schema::hasTable('product_lots')) {
            Schema::table('product_lots', function (Blueprint $table) {
                if (! Schema::hasColumn('product_lots', 'sanitary_cert')) {
                    $table->string('sanitary_cert', 60)->nullable();  // N° certificado sanitario de origen
                }
                if (! Schema::hasColumn('product_lots', 'remision_guide')) {
                    $table->string('remision_guide', 40)->nullable(); // N° guía de remisión
                }
                if (! Schema::hasColumn('product_lots', 'camara')) {
                    $table->string('camara', 40)->nullable();          // cámara / posición (rack)
                }
                if (! Schema::hasColumn('product_lots', 'peso_kg')) {
                    $table->decimal('peso_kg', 10, 2)->nullable();     // peso neto en kg (unidad doble)
                }
                if (! Schema::hasColumn('product_lots', 'vehicle_plate')) {
                    $table->string('vehicle_plate', 12)->nullable();   // placa del furgón reefer
                }
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('products')) {
            Schema::table('products', function (Blueprint $table) {
                foreach (['shelf_life_days', 'sanitary_category', 'merma_factor'] as $c) {
                    if (Schema::hasColumn('products', $c)) $table->dropColumn($c);
                }
            });
        }
        if (Schema::hasTable('product_lots')) {
            Schema::table('product_lots', function (Blueprint $table) {
                foreach (['sanitary_cert', 'remision_guide', 'camara', 'peso_kg', 'vehicle_plate'] as $c) {
                    if (Schema::hasColumn('product_lots', $c)) $table->dropColumn($c);
                }
            });
        }
    }
}
