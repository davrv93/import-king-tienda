<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class PurchaseGuidedFlowExtensions extends Migration
{
    public function up()
    {
        if (Schema::hasTable('providers')) {
            Schema::table('providers', function (Blueprint $table) {
                if (!Schema::hasColumn('providers', 'fiscal_address')) { $table->string('fiscal_address')->nullable(); }
                if (!Schema::hasColumn('providers', 'commercial_contact')) { $table->string('commercial_contact')->nullable(); }
                if (!Schema::hasColumn('providers', 'credit_limit')) { $table->decimal('credit_limit', 12, 2)->default(0); }
                if (!Schema::hasColumn('providers', 'default_currency')) { $table->string('default_currency')->default('PEN'); }
                if (!Schema::hasColumn('providers', 'ruc_validated_at')) { $table->timestamp('ruc_validated_at')->nullable(); }
            });
        }

        if (Schema::hasTable('supplier_price_lists')) {
            Schema::table('supplier_price_lists', function (Blueprint $table) {
                if (!Schema::hasColumn('supplier_price_lists', 'bonus_buy_qty')) { $table->decimal('bonus_buy_qty', 10, 2)->default(0); }
                if (!Schema::hasColumn('supplier_price_lists', 'bonus_free_qty')) { $table->decimal('bonus_free_qty', 10, 2)->default(0); }
                if (!Schema::hasColumn('supplier_price_lists', 'effective_unit_cost')) { $table->decimal('effective_unit_cost', 12, 4)->default(0); }
                if (!Schema::hasColumn('supplier_price_lists', 'tax_included')) { $table->boolean('tax_included')->default(false); }
                if (!Schema::hasColumn('supplier_price_lists', 'notes')) { $table->text('notes')->nullable(); }
            });
        }

        if (Schema::hasTable('purchase_rfq_items')) {
            Schema::table('purchase_rfq_items', function (Blueprint $table) {
                if (!Schema::hasColumn('purchase_rfq_items', 'bonus_buy_qty')) { $table->decimal('bonus_buy_qty', 10, 2)->default(0); }
                if (!Schema::hasColumn('purchase_rfq_items', 'bonus_free_qty')) { $table->decimal('bonus_free_qty', 10, 2)->default(0); }
                if (!Schema::hasColumn('purchase_rfq_items', 'effective_unit_cost')) { $table->decimal('effective_unit_cost', 12, 4)->default(0); }
            });
        }

        if (Schema::hasTable('purchase_order_items')) {
            Schema::table('purchase_order_items', function (Blueprint $table) {
                if (!Schema::hasColumn('purchase_order_items', 'paid_qty')) { $table->decimal('paid_qty', 10, 2)->default(0); }
                if (!Schema::hasColumn('purchase_order_items', 'bonus_qty')) { $table->decimal('bonus_qty', 10, 2)->default(0); }
                if (!Schema::hasColumn('purchase_order_items', 'effective_unit_cost')) { $table->decimal('effective_unit_cost', 12, 4)->default(0); }
                if (!Schema::hasColumn('purchase_order_items', 'line_type')) { $table->string('line_type')->default('normal'); }
            });
        }

        if (Schema::hasTable('purchase_receipt_items')) {
            Schema::table('purchase_receipt_items', function (Blueprint $table) {
                if (!Schema::hasColumn('purchase_receipt_items', 'warehouse_id')) { $table->unsignedBigInteger('warehouse_id')->nullable(); }
                if (!Schema::hasColumn('purchase_receipt_items', 'location_id')) { $table->unsignedBigInteger('location_id')->nullable(); }
                if (!Schema::hasColumn('purchase_receipt_items', 'unit_cost')) { $table->decimal('unit_cost', 12, 4)->default(0); }
                if (!Schema::hasColumn('purchase_receipt_items', 'effective_unit_cost')) { $table->decimal('effective_unit_cost', 12, 4)->default(0); }
            });
        }

        if (Schema::hasTable('reordering_rules')) {
            Schema::table('reordering_rules', function (Blueprint $table) {
                if (!Schema::hasColumn('reordering_rules', 'auto_rfq')) { $table->boolean('auto_rfq')->default(true); }
                if (!Schema::hasColumn('reordering_rules', 'last_run_at')) { $table->timestamp('last_run_at')->nullable(); }
                if (!Schema::hasColumn('reordering_rules', 'notes')) { $table->text('notes')->nullable(); }
            });
        }

        if (Schema::hasTable('supplier_bills')) {
            Schema::table('supplier_bills', function (Blueprint $table) {
                if (!Schema::hasColumn('supplier_bills', 'perception')) { $table->decimal('perception', 12, 2)->default(0); }
                if (!Schema::hasColumn('supplier_bills', 'retention')) { $table->decimal('retention', 12, 2)->default(0); }
                if (!Schema::hasColumn('supplier_bills', 'tax_details_json')) { $table->json('tax_details_json')->nullable(); }
                if (!Schema::hasColumn('supplier_bills', 'matching_json')) { $table->json('matching_json')->nullable(); }
            });
        }
    }

    public function down()
    {
        // Se conserva información histórica de compras. No se eliminan columnas en rollback.
    }
}
