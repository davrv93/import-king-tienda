<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Catalogo de Productos Farmaceuticos de DIGEMID (Observatorio OPM).
 * Tablas GLOBALES (sin company_id): son un catalogo de referencia nacional.
 *
 * La data se genera con digemid_scraping/scrape_catalogo_digemid.py, que
 * produce digemid_catalogo.sql (TRUNCATE + INSERTs) para recargar.
 * Cruce con el maestro propio: products.digemid_code = digemid_productos.codigo.
 * Equivalencias de genericos: mismos principios activos (pivot) + misma
 * concentracion + misma forma_farmaceutica.
 */
class CreateDigemidCatalogTables extends Migration
{
    public function up()
    {
        if (!Schema::hasTable('digemid_principios_activos')) {
            Schema::create('digemid_principios_activos', function (Blueprint $table) {
                $table->id();
                $table->string('nombre_dci')->unique(); // DCI normalizado (mayusculas, sin tildes)
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('digemid_productos')) {
            Schema::create('digemid_productos', function (Blueprint $table) {
                $table->unsignedBigInteger('codigo')->primary(); // Cod_Prod DIGEMID (= products.digemid_code)
                $table->string('nombre_comercial');
                $table->string('concentracion')->nullable();          // texto fuente, ej "500 mg", "0.1 %"
                $table->decimal('concentracion_valor', 12, 4)->nullable(); // solo cuando es "N unidad" simple
                $table->string('concentracion_unidad', 40)->nullable();
                $table->string('forma_farmaceutica')->nullable();
                $table->string('presentacion')->nullable();
                $table->decimal('fraccion', 10, 2)->nullable();
                $table->string('registro_sanitario', 40)->nullable();
                $table->string('titular')->nullable();
                $table->string('fabricante')->nullable();
                $table->text('ifa_raw')->nullable();                  // Nom_IFA tal cual ("A + B" en combos)
                $table->string('rubro', 60)->nullable();
                $table->boolean('es_generico')->default(false);       // rubro = MEDICAMENTO GENERICO
                $table->string('situacion', 10)->nullable();
                $table->string('fecha_actualizacion_fuente', 40)->nullable();
                $table->timestamps();

                $table->index('forma_farmaceutica');
                $table->index('registro_sanitario');
            });
        }

        if (!Schema::hasTable('digemid_producto_principio_activo')) {
            Schema::create('digemid_producto_principio_activo', function (Blueprint $table) {
                $table->unsignedBigInteger('producto_codigo');
                $table->unsignedBigInteger('principio_activo_id');
                $table->primary(['producto_codigo', 'principio_activo_id']);

                $table->foreign('producto_codigo')
                    ->references('codigo')->on('digemid_productos')->onDelete('cascade');
                $table->foreign('principio_activo_id')
                    ->references('id')->on('digemid_principios_activos')->onDelete('cascade');

                $table->index('principio_activo_id');
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('digemid_producto_principio_activo');
        Schema::dropIfExists('digemid_productos');
        Schema::dropIfExists('digemid_principios_activos');
    }
}
