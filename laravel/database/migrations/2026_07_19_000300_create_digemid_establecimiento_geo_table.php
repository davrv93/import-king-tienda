<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Coordenadas de los establecimientos del Observatorio de DIGEMID.
 *
 * Tabla de CACHÉ: geocodificar cuesta dinero real en la cuenta de Google del
 * cliente, así que cada dirección se resuelve UNA sola vez en la vida y
 * reimportar el archivo no vuelve a gastar. La clave única es el
 * establecimiento, no la fila de precio.
 *
 * `precision` no es decorativa. Google devuelve desde ROOFTOP (el número exacto)
 * hasta APPROXIMATE (el centro del distrito). Un APPROXIMATE pondría veinte
 * boticas en el mismo punto y "a 300 m de ti" sería mentira: por eso se guarda
 * y la búsqueda por proximidad puede exigir un mínimo de precisión.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('digemid_establecimiento_geo', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('company_id')->index();

            $table->string('cod_estab', 100)->index();
            $table->string('nombre', 400)->nullable();
            $table->string('direccion', 500)->nullable();
            // Lo que realmente se le mandó a Google, después de limpiarla.
            $table->string('direccion_consultada', 500)->nullable();

            $table->string('distrito', 100)->nullable()->index();
            $table->string('provincia', 100)->nullable();
            $table->string('departamento', 100)->nullable();
            $table->string('ubigeo', 8)->nullable();

            $table->decimal('lat', 10, 7)->nullable();
            $table->decimal('lng', 10, 7)->nullable();
            // ROOFTOP | RANGE_INTERPOLATED | GEOMETRIC_CENTER | APPROXIMATE
            $table->string('precision', 30)->nullable()->index();
            $table->string('direccion_formateada', 500)->nullable();

            // ok | sin_resultado | fuera_de_distrito | error
            $table->string('estado', 30)->default('pendiente')->index();
            $table->string('mensaje', 300)->nullable();
            // Cuántas llamadas se gastaron en esta dirección: sirve para cuadrar
            // contra la factura de Google y para no reintentar sin límite.
            $table->unsignedSmallInteger('intentos')->default(0);
            $table->timestampTz('geocoded_at')->nullable();

            $table->timestamps();

            $table->unique(['company_id', 'cod_estab'], 'digemid_geo_estab_uq');
            $table->index(['company_id', 'estado']);
            $table->index(['company_id', 'lat', 'lng']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('digemid_establecimiento_geo');
    }
};
