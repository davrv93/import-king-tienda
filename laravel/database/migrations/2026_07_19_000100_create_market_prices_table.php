<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Precios de mercado tomados del Observatorio Peruano de Productos
 * Farmacéuticos (DIGEMID). Cada fila es un precio que UNA botica reportó al
 * MINSA para UN producto, en una fecha.
 *
 * Se guarda el crudo tal como llega, sin promediar en la ingesta: los
 * agregados (mínimo, mediana, máximo) se calculan al consultar, así que si
 * mañana cambia el criterio no hay que re-ingestar nada.
 *
 * `match_confianza` es deliberado: emparejar "tu" producto con el del
 * observatorio es una inferencia (nombre + concentración + forma), no un
 * hecho. Comparar tu precio contra un producto que no es el mismo sería peor
 * que no comparar, así que la confianza viaja con el dato y la vista la
 * muestra.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('market_prices', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('company_id')->index();

            // Producto propio contra el que se compara (puede ser null si el
            // observatorio devolvió algo que aún no se emparejó).
            $table->unsignedBigInteger('product_id')->nullable()->index();

            // Identidad del producto en el observatorio.
            $table->string('opm_cod_producto', 40)->nullable()->index();
            $table->string('opm_nombre', 255)->nullable();
            $table->string('opm_concentracion', 120)->nullable();
            $table->string('opm_forma', 120)->nullable();
            $table->string('opm_laboratorio', 180)->nullable();

            // Establecimiento que reportó el precio.
            $table->string('estab_codigo', 40)->nullable()->index();
            $table->string('estab_nombre', 220)->nullable();
            $table->string('estab_direccion', 255)->nullable();
            $table->string('estab_tipo', 60)->nullable();   // PRIVADO / PÚBLICO

            $table->string('ubigeo', 8)->nullable()->index();
            $table->string('departamento', 80)->nullable();
            $table->string('provincia', 80)->nullable();
            $table->string('distrito', 80)->nullable();

            $table->decimal('precio', 12, 2)->nullable();
            // Fecha en que la botica reportó ese precio al MINSA. Un precio de
            // hace ocho meses no compara igual que uno de esta semana.
            $table->date('fecha_reporte')->nullable()->index();

            // 'alta' | 'media' | 'baja' — qué tan seguro es que el producto del
            // observatorio sea el mismo que el tuyo.
            $table->string('match_confianza', 10)->default('baja')->index();
            $table->string('match_motivo', 255)->nullable();

            $table->timestamps();

            $table->index(['company_id', 'product_id']);
            $table->index(['company_id', 'ubigeo', 'fecha_reporte']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('market_prices');
    }
};
