<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Importación de los archivos que produce `digemid_top_productos.py`.
 *
 * Cinco archivos (catálogo, selecciones, detalle, resumen, errores) que se
 * cargan por lotes. Cada carga es un `digemid_import_batch`: todas las tablas
 * cuelgan de él, y las claves únicas lo incluyen a propósito — el mismo
 * establecimiento puede reportar el mismo precio en fechas distintas, y perder
 * eso convertiría un histórico de precios en una foto.
 *
 * Los códigos van como TEXTO (no enteros) para no comer ceros a la izquierda:
 * '01' de departamento es Amazonas, 1 no es nada.
 */
return new class extends Migration
{
    public function up(): void
    {
        // ── Lote de importación ──────────────────────────────────────────────
        Schema::create('digemid_import_batch', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('company_id')->index();
            $table->string('nombre_archivo', 255);
            $table->string('tipo_archivo', 30)->index();   // catalogo|resumen|detalle|errores|selecciones
            $table->timestampTz('fecha_importacion')->nullable();
            $table->timestampTz('fecha_captura_minima')->nullable();
            $table->timestampTz('fecha_captura_maxima')->nullable();
            $table->integer('cantidad_registros')->default(0);
            $table->integer('cantidad_insertados')->default(0);
            $table->integer('cantidad_actualizados')->default(0);
            $table->integer('cantidad_rechazados')->default(0);
            $table->string('estado', 20)->default('pendiente');  // pendiente|ok|error
            $table->text('mensaje')->nullable();
            // SHA-256 del archivo: detecta que ya se subió exactamente lo mismo.
            $table->string('hash_archivo', 64)->nullable()->index();
            $table->unsignedBigInteger('importado_por')->nullable();
            $table->timestamps();

            $table->index(['company_id', 'tipo_archivo', 'created_at']);
        });

        // ── 1. Catálogo ──────────────────────────────────────────────────────
        Schema::create('digemid_catalogo', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('company_id')->index();
            $table->unsignedBigInteger('import_batch_id')->index();
            $table->string('categoria', 150);
            $table->string('consulta', 300);
            $table->string('producto', 250);
            $table->integer('ranking');
            $table->timestamps();

            // El nombre del producto NO sirve de clave: el mismo puede repetirse
            // con distintas concentraciones (paracetamol tableta y jarabe).
            $table->unique(['import_batch_id', 'ranking'], 'digemid_catalogo_batch_ranking_uq');
        });

        // ── 2. Selecciones (JSON) ────────────────────────────────────────────
        Schema::create('digemid_seleccion_producto', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('company_id')->index();
            $table->unsignedBigInteger('import_batch_id')->index();
            $table->integer('ranking');
            $table->string('consulta_solicitada', 300)->nullable();
            $table->string('consulta_utilizada', 300)->nullable();
            $table->string('producto_referencial', 250)->nullable();
            $table->string('categoria', 150)->nullable();
            $table->string('codigo_grupo', 100)->nullable();
            $table->string('nombre_seleccionado', 300)->nullable();
            $table->string('concentracion_seleccionada', 150)->nullable();
            $table->string('forma_seleccionada', 250)->nullable();
            $table->string('cod_grupo_ff', 50)->nullable();
            $table->decimal('puntaje', 8, 2)->nullable();
            // Se guarda completo: su forma depende de lo que devuelva DIGEMID.
            $table->jsonb('candidato')->nullable();
            $table->timestamps();

            $table->unique(['import_batch_id', 'ranking'], 'digemid_seleccion_batch_ranking_uq');
        });

        // ── 3. Detalle (el archivo principal) ────────────────────────────────
        Schema::create('digemid_precio_detalle', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('company_id')->index();
            $table->unsignedBigInteger('import_batch_id')->index();

            // Columnas que agrega el extractor (prefijo _ en el CSV).
            $table->integer('ranking')->nullable()->index();
            $table->string('categoria', 150)->nullable();
            $table->string('consulta_solicitada', 300)->nullable();
            $table->string('producto_referencial', 250)->nullable();
            $table->string('producto_seleccionado', 300)->nullable();
            $table->string('concentracion_seleccionada', 150)->nullable();
            $table->string('forma_seleccionada', 250)->nullable();
            $table->string('codigo_grupo', 100)->nullable();
            $table->string('cod_grupo_ff', 50)->nullable();
            $table->char('departamento_codigo', 2)->nullable()->index();
            $table->string('departamento_nombre', 100)->nullable();
            $table->integer('pagina')->nullable();
            $table->timestampTz('fecha_captura')->nullable()->index();

            // Columnas que devuelve DIGEMID.
            $table->string('nombre_comercial', 400)->nullable();
            $table->string('nombre_producto', 400)->nullable();
            $table->string('nombre_sustancia', 400)->nullable();
            $table->string('concent', 150)->nullable();
            $table->string('nombre_forma_farmaceutica', 250)->nullable();
            $table->string('nombre_laboratorio', 300)->nullable();
            $table->string('departamento', 100)->nullable();
            $table->string('provincia', 100)->nullable();
            $table->string('distrito', 100)->nullable()->index();
            $table->decimal('precio1', 12, 4)->nullable();   // presentación / envase
            $table->decimal('precio2', 12, 4)->nullable();   // unitario / fraccionado
            $table->string('cod_prod_e', 100)->nullable()->index();
            $table->string('cod_estab', 100)->nullable()->index();

            // Todo lo que DIGEMID mande y no esté arriba. No se rechaza el
            // archivo por traer columnas nuevas.
            $table->jsonb('datos_adicionales')->nullable();

            // Producto propio con el que se emparejó (se resuelve después de
            // importar; la importación en sí no depende de esto).
            $table->unsignedBigInteger('product_id')->nullable()->index();
            $table->string('match_confianza', 10)->nullable();

            $table->timestamps();

            $table->index(['company_id', 'distrito', 'fecha_captura'], 'digemid_det_comp_dist_fecha_idx');
            $table->index(['company_id', 'product_id'], 'digemid_det_comp_prod_idx');
        });

        // La clave de deduplicación del extractor, más el lote: sin el lote,
        // reimportar la misma consulta otro día pisaría el histórico.
        DB::statement(
            'CREATE UNIQUE INDEX digemid_detalle_dedup_uq ON digemid_precio_detalle '
            . '(import_batch_id, ranking, departamento_codigo, cod_prod_e, cod_estab, precio1, precio2)'
        );

        // ── 4. Resumen ───────────────────────────────────────────────────────
        Schema::create('digemid_precio_resumen', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('company_id')->index();
            $table->unsignedBigInteger('import_batch_id')->index();

            $table->integer('ranking');
            $table->string('categoria', 150)->nullable();
            $table->string('cod_grupo_ff', 50)->nullable();
            $table->string('codigo_grupo', 100)->nullable();
            $table->string('concentracion_seleccionada', 150)->nullable();
            $table->string('consulta_solicitada', 300)->nullable();
            $table->char('departamento_codigo', 2)->nullable();
            $table->string('departamento_nombre', 100)->nullable();
            $table->integer('establecimientos')->nullable();
            $table->string('estado', 20)->nullable();
            $table->string('extraccion_completa', 2)->nullable();   // SI | NO
            $table->timestampTz('fecha_captura')->nullable();
            $table->string('forma_seleccionada', 250)->nullable();
            $table->integer('ofertas_extraidas')->nullable();
            $table->integer('paginas_extraidas')->nullable();

            foreach (['precio1', 'precio2'] as $p) {
                $table->integer($p . '_cantidad')->nullable();
                $table->decimal($p . '_maximo', 12, 4)->nullable();
                $table->decimal($p . '_mediana', 12, 4)->nullable();
                $table->decimal($p . '_minimo', 12, 4)->nullable();
                $table->decimal($p . '_promedio', 12, 4)->nullable();
            }

            $table->string('producto_referencial', 250)->nullable();
            $table->string('producto_seleccionado', 300)->nullable();
            $table->integer('total_reportado_digemid')->nullable();
            $table->timestamps();

            $table->unique(['import_batch_id', 'ranking', 'departamento_codigo'], 'digemid_resumen_uq');
        });

        // ── 5. Errores del extractor ─────────────────────────────────────────
        Schema::create('digemid_import_error', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('company_id')->index();
            $table->unsignedBigInteger('import_batch_id')->index();
            $table->integer('ranking')->nullable();
            $table->string('producto', 250)->nullable();
            $table->string('consulta', 300)->nullable();
            $table->string('categoria', 150)->nullable();
            $table->text('error')->nullable();
            // Fila del archivo que falló al importar (distinto de un error del
            // extractor): permite decir QUÉ fila y POR QUÉ sin abortar el resto.
            $table->integer('fila_archivo')->nullable();
            $table->text('detalle_fila')->nullable();
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('digemid_import_error');
        Schema::dropIfExists('digemid_precio_resumen');
        Schema::dropIfExists('digemid_precio_detalle');
        Schema::dropIfExists('digemid_seleccion_producto');
        Schema::dropIfExists('digemid_catalogo');
        Schema::dropIfExists('digemid_import_batch');
    }
};
