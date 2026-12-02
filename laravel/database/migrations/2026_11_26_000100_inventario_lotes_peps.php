<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Inventario por lotes de ingreso con PEPS (docs/PLAN_TRABAJO_LOTES_PEPS.md).
 *
 * No destructiva: solo crea tablas y agrega columnas nulas. Las capas PEPS son
 * las filas de `product_lots` que ya existen (cada ingreso = una fila con su
 * costo y su fecha), así que el POS, la tienda web y Go siguen funcionando.
 *
 *   lotes_ingreso        cabecera del lote (una compra o importación)
 *   product_lots         + lote_ingreso_id, precio_esperado, ingresado_at, origen
 *   lote_ajustes         mermas, correcciones y devoluciones al proveedor
 *   lote_gastos          transporte, courier, comisiones…
 *   lote_metas           fotografía de la proyección (versión 1 = la original)
 *   lote_idempotencia    respuestas ya dadas a una misma operación
 *   lote_auditoria       quién hizo qué en cada lote (cabecera, cierre, anulaciones)
 *   sale_items           + unit_cost: costo PEPS de la capa al vender
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('lotes_ingreso')) {
            Schema::create('lotes_ingreso', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->unsignedBigInteger('branch_id')->nullable()->index();
                $t->string('codigo', 20);
                $t->string('nombre', 160)->nullable();
                $t->date('fecha_ingreso');
                $t->unsignedBigInteger('provider_id')->nullable()->index();
                $t->string('proveedor_texto', 160)->nullable();
                $t->string('documento_tipo', 30)->nullable();
                $t->string('documento_numero', 60)->nullable();
                $t->text('documento_path')->nullable();
                // pendiente (borrador) | activo | agotado | cerrado
                $t->string('estado', 20)->default('pendiente')->index();
                $t->text('observaciones')->nullable();
                $t->unsignedBigInteger('user_id')->nullable();
                $t->timestamp('confirmado_at')->nullable();
                $t->unsignedBigInteger('confirmado_por')->nullable();
                $t->timestamp('cerrado_at')->nullable();
                $t->unsignedBigInteger('cerrado_por')->nullable();
                $t->timestamps();
                $t->unique(['company_id', 'codigo']);
                $t->index(['company_id', 'fecha_ingreso']);
            });
            DB::statement("ALTER TABLE lotes_ingreso ADD CONSTRAINT lotes_ingreso_estado_chk CHECK (estado IN ('pendiente','activo','agotado','cerrado'))");
        }

        Schema::table('product_lots', function (Blueprint $t) {
            if (! Schema::hasColumn('product_lots', 'lote_ingreso_id')) {
                $t->unsignedBigInteger('lote_ingreso_id')->nullable()->index();
            }
            if (! Schema::hasColumn('product_lots', 'precio_esperado')) {
                $t->decimal('precio_esperado', 12, 2)->nullable();
            }
            if (! Schema::hasColumn('product_lots', 'ingresado_at')) {
                // Fecha y hora de la capa: clave del orden PEPS.
                $t->timestamp('ingresado_at')->nullable();
            }
            if (! Schema::hasColumn('product_lots', 'origen')) {
                // inicial | adicional | migracion
                $t->string('origen', 20)->nullable();
            }
        });
        if (Schema::hasColumn('product_lots', 'lote_ingreso_id')) {
            DB::statement('CREATE INDEX IF NOT EXISTS product_lots_peps_idx ON product_lots (product_id, lote_ingreso_id, ingresado_at, id)');
        }

        if (! Schema::hasTable('lote_ajustes')) {
            Schema::create('lote_ajustes', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->unsignedBigInteger('lote_ingreso_id')->index();
                $t->unsignedBigInteger('product_lot_id')->index();
                $t->unsignedBigInteger('product_id')->index();
                // merma | correccion_mas | correccion_menos | devolucion_proveedor
                $t->string('tipo', 30);
                $t->string('motivo', 40);
                $t->integer('cantidad');                       // siempre positiva; el tipo da el signo
                $t->decimal('unit_cost', 12, 4)->default(0);    // costo de la capa al momento
                $t->decimal('precio_esperado', 12, 2)->default(0);
                $t->integer('stock_anterior')->nullable();
                $t->integer('cantidad_fisica')->nullable();     // conteo encontrado (correcciones)
                $t->date('fecha');
                $t->text('evidencia_path')->nullable();
                $t->text('observaciones')->nullable();
                $t->unsignedBigInteger('user_id')->nullable();
                $t->string('user_name', 120)->nullable();
                $t->timestamp('anulado_at')->nullable();
                $t->unsignedBigInteger('anulado_por')->nullable();
                $t->string('motivo_anulacion', 255)->nullable();
                $t->timestamps();
            });
            DB::statement("ALTER TABLE lote_ajustes ADD CONSTRAINT lote_ajustes_cantidad_chk CHECK (cantidad > 0)");
            DB::statement("ALTER TABLE lote_ajustes ADD CONSTRAINT lote_ajustes_tipo_chk CHECK (tipo IN ('merma','correccion_mas','correccion_menos','devolucion_proveedor'))");
        }

        if (! Schema::hasTable('lote_gastos')) {
            Schema::create('lote_gastos', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->unsignedBigInteger('lote_ingreso_id')->index();
                // transporte | courier | comision | aduana | otro
                $t->string('tipo', 30);
                $t->string('descripcion', 200)->nullable();
                $t->decimal('monto', 12, 2);
                // true = gasto de adquisición (entra en la inversión del lote);
                // false = gasto operativo (resta de la ganancia neta).
                $t->boolean('de_adquisicion')->default(true);
                $t->date('fecha');
                $t->unsignedBigInteger('user_id')->nullable();
                $t->string('user_name', 120)->nullable();
                $t->timestamp('anulado_at')->nullable();
                $t->unsignedBigInteger('anulado_por')->nullable();
                $t->string('motivo_anulacion', 255)->nullable();
                $t->timestamps();
            });
            DB::statement('ALTER TABLE lote_gastos ADD CONSTRAINT lote_gastos_monto_chk CHECK (monto > 0)');
        }

        if (! Schema::hasTable('lote_metas')) {
            Schema::create('lote_metas', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->unsignedBigInteger('lote_ingreso_id')->index();
                $t->unsignedInteger('version');
                $t->decimal('inversion_esperada', 14, 2);
                $t->integer('unidades');
                $t->decimal('venta_esperada', 14, 2);
                $t->decimal('ganancia_esperada', 14, 2);
                $t->decimal('margen_esperado', 7, 2);
                $t->json('detalle_json')->nullable();          // por perfume: cantidad, costo, precio
                $t->string('nota', 255)->nullable();
                $t->unsignedBigInteger('user_id')->nullable();
                $t->timestamps();
                $t->unique(['lote_ingreso_id', 'version']);
            });
        }

        if (! Schema::hasTable('lote_idempotencia')) {
            Schema::create('lote_idempotencia', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->string('clave', 80);
                $t->string('operacion', 40);
                $t->json('respuesta_json')->nullable();
                $t->timestamps();
                $t->unique(['company_id', 'clave']);
            });
        }

        if (! Schema::hasTable('lote_auditoria')) {
            Schema::create('lote_auditoria', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->unsignedBigInteger('lote_ingreso_id')->nullable()->index();
                $t->string('accion', 40);
                $t->json('detalle_json')->nullable();
                $t->unsignedBigInteger('user_id')->nullable();
                $t->string('user_name', 120)->nullable();
                $t->string('ip', 45)->nullable();
                $t->timestamp('created_at')->useCurrent();
            });
        }

        if (Schema::hasTable('sale_items') && ! Schema::hasColumn('sale_items', 'unit_cost')) {
            Schema::table('sale_items', function (Blueprint $t) {
                $t->decimal('unit_cost', 12, 4)->nullable();
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('sale_items') && Schema::hasColumn('sale_items', 'unit_cost')) {
            Schema::table('sale_items', fn (Blueprint $t) => $t->dropColumn('unit_cost'));
        }
        Schema::dropIfExists('lote_auditoria');
        Schema::dropIfExists('lote_idempotencia');
        Schema::dropIfExists('lote_metas');
        Schema::dropIfExists('lote_gastos');
        Schema::dropIfExists('lote_ajustes');
        DB::statement('DROP INDEX IF EXISTS product_lots_peps_idx');
        Schema::table('product_lots', function (Blueprint $t) {
            foreach (['lote_ingreso_id', 'precio_esperado', 'ingresado_at', 'origen'] as $c) {
                if (Schema::hasColumn('product_lots', $c)) $t->dropColumn($c);
            }
        });
        Schema::dropIfExists('lotes_ingreso');
    }
};
