<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Registro RENIPRESS (SUSALUD) como tabla consultable: los 26,778
 * establecimientos de salud del país con su geocodificación nacional
 * (lat/lng del batch del 2026-07-21). Tabla GLOBAL (registro público, sin
 * company_id — mismo criterio que salud_* y las claves distritales PNP).
 * Se carga sola desde database/data/renipress_ipress.csv + renipress_geocache.json
 * la primera vez que el reporte la consulta y la encuentra vacía.
 */
class CreateRenipressEstablecimientosTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('renipress_establecimientos')) return;
        Schema::create('renipress_establecimientos', function (Blueprint $t) {
            $t->bigIncrements('id');
            $t->string('codigo_unico', 12)->unique();
            $t->string('nombre', 400);
            $t->string('departamento', 100)->index();
            $t->string('provincia', 100)->index();
            $t->string('distrito', 100)->index();
            $t->string('direccion', 500)->nullable();
            $t->string('estado', 40)->nullable();
            $t->decimal('lat', 10, 7)->nullable();
            $t->decimal('lng', 10, 7)->nullable();
            // ROOFTOP | RANGE_INTERPOLATED | GEOMETRIC_CENTER | APPROXIMATE
            $t->string('precision', 30)->nullable();
            $t->string('direccion_google', 500)->nullable();
            $t->timestamps();
            $t->index(['departamento', 'provincia', 'distrito'], 'renipress_ubigeo_idx');
        });
    }

    public function down()
    {
        Schema::dropIfExists('renipress_establecimientos');
    }
}
