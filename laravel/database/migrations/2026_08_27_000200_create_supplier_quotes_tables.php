<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * FUNCIÓN 98 — la cotización como DOCUMENTO (cabecera + líneas).
 *
 * Hoy `supplier_price_lists` guarda un precio por (empresa, proveedor,
 * producto) y se SOBRESCRIBE en cada re-cotización: sirve para saber «cuánto
 * cuesta hoy», pero no permite decir «la cotización del 20 de agosto, 74
 * productos, vigente 30 días» ni volver a la anterior. El precio viejo solo
 * quedaba como JSON suelto dentro de purchase_audit_events.
 *
 * Esta migración agrega el documento SIN tocar el comparador:
 *   · supplier_quotes        — cabecera: proveedor, fecha, vigencia, estado.
 *   · supplier_quote_items   — lo que ofreció por cada producto, congelado.
 *   · supplier_price_lists.quote_id — de qué documento salió el precio vigente.
 *
 * El comparador de precios (función ya construida) sigue leyendo
 * supplier_price_lists exactamente igual: la cabecera es historial, no un
 * catálogo paralelo.
 *
 * Idempotente y sin FKs duras hacia companies (el esquema multi-tenant las
 * agrega por separado en 2026_07_01_000002_add_company_id_to_all_tables).
 */
class CreateSupplierQuotesTables extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('supplier_quotes')) {
            Schema::create('supplier_quotes', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('company_id')->nullable()->index();
                $table->unsignedBigInteger('provider_id')->nullable()->index();
                $table->string('code')->nullable();
                // La fecha que el visitador puso en la hoja, no la de captura.
                $table->date('quoted_at')->nullable()->index();
                $table->integer('valid_days')->default(30);
                $table->date('valid_until')->nullable();
                // vigente | vencida | anulada
                $table->string('status')->default('vigente');
                // manual (anotada de a una) | bulk (pegada de golpe)
                $table->string('source')->default('manual');
                $table->integer('items_count')->default(0);
                $table->string('reference')->nullable();
                $table->text('notes')->nullable();
                $table->unsignedBigInteger('user_id')->nullable();
                $table->string('user_name')->nullable();
                $table->timestamps();
            });
        }

        if (! Schema::hasTable('supplier_quote_items')) {
            Schema::create('supplier_quote_items', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('company_id')->nullable()->index();
                $table->unsignedBigInteger('quote_id')->index();
                $table->unsignedBigInteger('product_id')->nullable()->index();
                $table->string('supplier_sku')->nullable();
                $table->decimal('price', 12, 4)->default(0);
                $table->decimal('bonus_buy_qty', 10, 2)->default(0);
                $table->decimal('bonus_free_qty', 10, 2)->default(0);
                // Espejo de PurchaseAdvancedController::effectivePurchaseCost:
                // precio × N ÷ (N + M), redondeado a 4 decimales.
                $table->decimal('effective_unit_cost', 12, 4)->default(0);
                $table->decimal('min_qty', 10, 2)->default(1);
                $table->integer('lead_time_days')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }

        if (Schema::hasTable('supplier_price_lists') && ! Schema::hasColumn('supplier_price_lists', 'quote_id')) {
            Schema::table('supplier_price_lists', function (Blueprint $table) {
                $table->unsignedBigInteger('quote_id')->nullable()->index();
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('supplier_price_lists') && Schema::hasColumn('supplier_price_lists', 'quote_id')) {
            Schema::table('supplier_price_lists', function (Blueprint $table) {
                $table->dropColumn('quote_id');
            });
        }
        Schema::dropIfExists('supplier_quote_items');
        Schema::dropIfExists('supplier_quotes');
    }
}
