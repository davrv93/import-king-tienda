<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Ubicaciones de GeoMarket: cada punto guardado de la botica es una fila. Los
 * datos oficiales sincronizados (seguridad PNP, IPRESS, epidemiología) se
 * vinculan a la ubicación para la que se trajeron (geomarket_records.location_id).
 * Así, al cambiar de ubicación, solo se muestran los datos de la ubicación
 * ACTUAL — sin confundir la epidemiología de San Martín con una botica de Lima.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('geomarket_locations')) {
            Schema::create('geomarket_locations', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->index();
                $table->decimal('lat', 10, 7);
                $table->decimal('lng', 10, 7);
                $table->string('address', 300)->nullable();
                $table->string('departamento', 120)->nullable();
                $table->string('provincia', 120)->nullable();
                $table->string('distrito', 120)->nullable();
                $table->timestamps();
                $table->unique(['company_id', 'lat', 'lng']);
            });
        }

        if (Schema::hasTable('geomarket_records') && ! Schema::hasColumn('geomarket_records', 'location_id')) {
            Schema::table('geomarket_records', function (Blueprint $table) {
                $table->unsignedBigInteger('location_id')->nullable()->index();
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('geomarket_records') && Schema::hasColumn('geomarket_records', 'location_id')) {
            Schema::table('geomarket_records', function (Blueprint $table) {
                $table->dropColumn('location_id');
            });
        }
        Schema::dropIfExists('geomarket_locations');
    }
};
