<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateSaludMorbilidadTables extends Migration
{
    /**
     * Run the migrations.
     */
    public function up(): void
    {
        if (!Schema::hasTable('salud_cie')) {
            Schema::create('salud_cie', function (Blueprint $table) {
                $table->id();
                $table->string('codigo', 20);
                $table->text('descripcion');
                $table->string('categoria', 20)->nullable();
                $table->text('grupo')->nullable();
                $table->text('capitulo')->nullable();
                $table->string('nivel', 20)->default('categoria');
                $table->boolean('activo')->default(true);
                $table->timestamps();
                $table->unique(['codigo', 'nivel']);
            });
        }

        if (!Schema::hasTable('salud_ubigeo')) {
            Schema::create('salud_ubigeo', function (Blueprint $table) {
                $table->id();
                $table->char('codigo_ubigeo', 6)->unique();
                $table->string('departamento', 100);
                $table->string('provincia', 100);
                $table->string('distrito', 150);
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('salud_importacion_lote')) {
            Schema::create('salud_importacion_lote', function (Blueprint $table) {
                $table->id();
                $table->text('nombre_archivo');
                $table->string('hash_archivo', 64)->unique();
                $table->smallInteger('anio')->nullable();
                $table->string('estado', 30)->default('PENDIENTE');
                $table->bigInteger('filas_leidas')->default(0);
                $table->bigInteger('filas_validas')->default(0);
                $table->bigInteger('filas_rechazadas')->default(0);
                $table->bigInteger('total_atenciones')->default(0);
                $table->text('mensaje_error')->nullable();
                $table->timestamp('iniciado_at')->nullable();
                $table->timestamp('finalizado_at')->nullable();
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('salud_importacion_error')) {
            Schema::create('salud_importacion_error', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('lote_importacion_id');
                $table->integer('numero_fila')->nullable();
                $table->text('contenido')->nullable();
                $table->string('campo', 100)->nullable();
                $table->text('error');
                $table->timestamps();
                $table->foreign('lote_importacion_id')->references('id')->on('salud_importacion_lote')->cascadeOnDelete();
            });
        }

        if (!Schema::hasTable('salud_morbilidad_staging')) {
            Schema::create('salud_morbilidad_staging', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('lote_importacion_id');
                $table->smallInteger('anio');
                $table->smallInteger('mes');
                $table->string('codigo_ubigeo', 6);
                $table->string('codigo_cie', 20);
                $table->text('descripcion_cie')->nullable();
                $table->string('tipo_diagnostico', 20)->nullable();
                $table->string('tipo_atencion', 50)->nullable();
                $table->bigInteger('atenciones')->default(0);
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('salud_morbilidad_distrito')) {
            Schema::create('salud_morbilidad_distrito', function (Blueprint $table) {
                $table->id();
                $table->smallInteger('anio');
                $table->smallInteger('mes');
                $table->unsignedBigInteger('ubigeo_residencia_id');
                $table->unsignedBigInteger('cie_id');
                $table->string('tipo_diagnostico', 20)->nullable();
                $table->string('tipo_atencion', 50)->nullable();
                $table->bigInteger('atenciones')->default(0);
                $table->unsignedBigInteger('lote_importacion_id')->nullable();
                $table->timestamps();
                $table->foreign('ubigeo_residencia_id')->references('id')->on('salud_ubigeo')->cascadeOnDelete();
                $table->foreign('cie_id')->references('id')->on('salud_cie')->cascadeOnDelete();
                $table->foreign('lote_importacion_id')->references('id')->on('salud_importacion_lote')->nullOnDelete();
                $table->unique(['anio', 'mes', 'ubigeo_residencia_id', 'cie_id', 'tipo_diagnostico', 'tipo_atencion'], 'salud_morbilidad_unique');
                $table->index(['ubigeo_residencia_id', 'anio', 'mes'], 'idx_morbilidad_ubigeo_periodo');
                $table->index(['cie_id', 'anio', 'mes'], 'idx_morbilidad_cie_periodo');
                $table->index(['anio', 'mes'], 'idx_morbilidad_anio_mes');
            });
        }
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('salud_morbilidad_distrito');
        Schema::dropIfExists('salud_morbilidad_staging');
        Schema::dropIfExists('salud_importacion_error');
        Schema::dropIfExists('salud_importacion_lote');
        Schema::dropIfExists('salud_ubigeo');
        Schema::dropIfExists('salud_cie');
    }
}
