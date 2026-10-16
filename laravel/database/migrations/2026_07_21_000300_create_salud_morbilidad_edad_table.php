<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateSaludMorbilidadEdadTable extends Migration
{
    /**
     * Morbilidad por ETAPA DE VIDA (REUNIS/HISMINSA, tablero Tableau).
     *
     * Complementa salud_morbilidad_distrito (que es por mes, sin edad): el
     * tablero público de REUNIS solo expone casos anuales por distrito ×
     * categoría CIE-10 × etapa de vida. Sin ubigeo en la fuente — se guarda
     * el trío departamento/provincia/distrito tal cual llega (los nombres de
     * distrito se REPITEN entre provincias: San Luis, Miraflores, etc.).
     */
    public function up(): void
    {
        if (!Schema::hasTable('salud_morbilidad_edad')) {
            Schema::create('salud_morbilidad_edad', function (Blueprint $table) {
                $table->id();
                $table->smallInteger('anio');
                $table->string('departamento', 100);
                $table->string('provincia', 100);
                $table->string('distrito', 150);
                $table->string('codigo_cie', 20);
                $table->text('descripcion_cie');
                $table->text('grupo_morbilidad')->nullable();
                $table->string('etapa_vida', 15); // 00-11a | 12-17a | 18-29a | 30-59a | 60a >
                $table->bigInteger('casos')->default(0);
                $table->string('fuente', 40)->default('REUNIS-HISMINSA');
                $table->unsignedBigInteger('lote_importacion_id')->nullable();
                $table->timestamps();
                $table->foreign('lote_importacion_id')->references('id')->on('salud_importacion_lote')->nullOnDelete();
                $table->unique(['anio', 'departamento', 'provincia', 'distrito', 'codigo_cie', 'etapa_vida'], 'salud_morb_edad_unique');
                $table->index(['distrito', 'anio'], 'idx_morb_edad_distrito');
                $table->index(['codigo_cie', 'anio'], 'idx_morb_edad_cie');
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('salud_morbilidad_edad');
    }
}
