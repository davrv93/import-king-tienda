<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Snapshot persistente de los datos oficiales que el userscript sincroniza
 * (denuncias PNP puntuales y por distrito, IPRESS RENIPRESS, epidemiología
 * MINSA). Cada sincronización REEMPLAZA las filas de esa empresa+dataset. Sirve
 * al reporte paginado con filtros de GeoMarket Google.
 */
class CreateGeomarketRecordsTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('geomarket_records')) return;
        Schema::create('geomarket_records', function (Blueprint $t) {
            $t->bigIncrements('id');
            $t->unsignedBigInteger('company_id')->index();
            $t->string('dataset', 24);                 // ipress | epidemio | crime_district | crime_point
            $t->string('name', 140)->nullable();
            $t->string('category', 60)->nullable();
            $t->string('kind', 70)->nullable();
            $t->string('distrito', 70)->nullable();
            $t->string('departamento', 70)->nullable();
            $t->string('estado', 40)->nullable();
            $t->string('address', 180)->nullable();
            $t->string('phone', 40)->nullable();
            $t->string('hours', 90)->nullable();
            $t->double('lat')->nullable();
            $t->double('lng')->nullable();
            $t->integer('distance')->nullable();        // metros desde la botica
            $t->integer('metric')->nullable();          // casos / total de denuncias
            $t->integer('anio')->nullable();
            $t->json('meta')->nullable();
            $t->timestamp('synced_at')->nullable();
            $t->timestamps();
            $t->index(['company_id', 'dataset']);
        });
    }

    public function down()
    {
        Schema::dropIfExists('geomarket_records');
    }
}
