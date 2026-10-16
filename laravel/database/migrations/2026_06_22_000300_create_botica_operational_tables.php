<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateBoticaOperationalTables extends Migration
{
    public function up()
    {
        if (Schema::hasTable('products')) {
            Schema::table('products', function (Blueprint $table) {
                if (! Schema::hasColumn('products', 'generic_name')) { $table->string('generic_name')->nullable(); }
                if (! Schema::hasColumn('products', 'chemical_compound')) { $table->string('chemical_compound')->nullable(); }
                if (! Schema::hasColumn('products', 'concentration')) { $table->string('concentration')->nullable(); }
                if (! Schema::hasColumn('products', 'pharmaceutical_form')) { $table->string('pharmaceutical_form')->nullable(); }
                if (! Schema::hasColumn('products', 'sanitary_registry')) { $table->string('sanitary_registry')->nullable(); }
                if (! Schema::hasColumn('products', 'registry_status')) { $table->string('registry_status')->default('vigente'); }
                if (! Schema::hasColumn('products', 'condition_sale')) { $table->string('condition_sale')->nullable(); }
                if (! Schema::hasColumn('products', 'atc_code')) { $table->string('atc_code')->nullable(); }
                if (! Schema::hasColumn('products', 'sanitary_group')) { $table->string('sanitary_group')->nullable(); }
                if (! Schema::hasColumn('products', 'therapeutic_group')) { $table->string('therapeutic_group')->nullable(); }
                if (! Schema::hasColumn('products', 'manufacturer')) { $table->string('manufacturer')->nullable(); }
                if (! Schema::hasColumn('products', 'registry_holder')) { $table->string('registry_holder')->nullable(); }
                if (! Schema::hasColumn('products', 'country_origin')) { $table->string('country_origin')->nullable(); }
                if (! Schema::hasColumn('products', 'batch_code')) { $table->string('batch_code')->nullable(); }
                if (! Schema::hasColumn('products', 'manufacturing_date')) { $table->date('manufacturing_date')->nullable(); }
                if (! Schema::hasColumn('products', 'min_stock')) { $table->integer('min_stock')->default(0); }
                if (! Schema::hasColumn('products', 'storage_condition')) { $table->text('storage_condition')->nullable(); }
                if (! Schema::hasColumn('products', 'temperature_min')) { $table->decimal('temperature_min', 5, 2)->nullable(); }
                if (! Schema::hasColumn('products', 'temperature_max')) { $table->decimal('temperature_max', 5, 2)->nullable(); }
                if (! Schema::hasColumn('products', 'controlled')) { $table->boolean('controlled')->default(false); }
                if (! Schema::hasColumn('products', 'cold_chain')) { $table->boolean('cold_chain')->default(false); }
                if (! Schema::hasColumn('products', 'prescription_required')) { $table->boolean('prescription_required')->default(false); }
                if (! Schema::hasColumn('products', 'digemid_alert')) { $table->boolean('digemid_alert')->default(false); }
                if (! Schema::hasColumn('products', 'alert_code')) { $table->string('alert_code')->nullable(); }
                if (! Schema::hasColumn('products', 'health_notes')) { $table->text('health_notes')->nullable(); }
            });
        }

        if (!Schema::hasTable('product_lots')) {
            Schema::create('product_lots', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('product_id');
            $table->string('lot');
            $table->string('batch_code')->nullable();
            $table->date('manufacturing_date')->nullable();
            $table->date('expiry')->nullable();
            $table->integer('stock')->default(0);
            $table->integer('min_stock')->default(0);
            $table->decimal('cost', 10, 2)->default(0);
            $table->decimal('price', 10, 2)->default(0);
            $table->string('location')->nullable();
            $table->string('status')->default('ok');
            $table->boolean('digemid_alert')->default(false);
            $table->string('alert_code')->nullable();
            $table->string('storage_condition')->nullable();
            $table->decimal('temperature_min', 5, 2)->nullable();
            $table->decimal('temperature_max', 5, 2)->nullable();
            $table->timestamps();
            if (Schema::hasTable('products')) {
                $table->foreign('product_id')->references('id')->on('products')->onDelete('cascade');
            }
            $table->unique(['product_id', 'lot']);
        });
        }

        if (!Schema::hasTable('cash_sessions')) {
            Schema::create('cash_sessions', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->string('code')->unique();
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('shift')->nullable();
            $table->decimal('opening_amount', 10, 2)->default(0);
            $table->decimal('expected_cash', 10, 2)->default(0);
            $table->decimal('counted_cash', 10, 2)->nullable();
            $table->decimal('counted_yape', 10, 2)->nullable();
            $table->decimal('counted_plin', 10, 2)->nullable();
            $table->decimal('counted_card', 10, 2)->nullable();
            $table->decimal('total_sales', 10, 2)->default(0);
            $table->decimal('difference', 10, 2)->default(0);
            $table->string('status')->default('open');
            $table->text('notes')->nullable();
            $table->timestamp('opened_at')->nullable();
            $table->timestamp('closed_at')->nullable();
            $table->timestamps();
            if (Schema::hasTable('users')) {
                $table->foreign('user_id')->references('id')->on('users')->onDelete('set null');
            }
        });
        }

        if (!Schema::hasTable('sales')) {
            Schema::create('sales', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('cash_session_id')->nullable();
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('number')->unique();
            $table->string('document_type')->default('boleta');
            $table->string('customer_name')->nullable();
            $table->string('customer_document')->nullable();
            $table->string('payment_method')->default('efectivo');
            $table->decimal('base', 10, 2)->default(0);
            $table->decimal('igv', 10, 2)->default(0);
            $table->decimal('total', 10, 2)->default(0);
            $table->string('status')->default('emitido');
            $table->json('rx_data')->nullable();
            $table->timestamps();
            if (Schema::hasTable('cash_sessions')) {
                $table->foreign('cash_session_id')->references('id')->on('cash_sessions')->onDelete('set null');
            }
            if (Schema::hasTable('users')) {
                $table->foreign('user_id')->references('id')->on('users')->onDelete('set null');
            }
        });
        }

        if (!Schema::hasTable('sale_items')) {
            Schema::create('sale_items', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('sale_id');
            $table->unsignedBigInteger('product_id')->nullable();
            $table->unsignedBigInteger('product_lot_id')->nullable();
            $table->string('product_name');
            $table->string('lot')->nullable();
            $table->string('sanitary_registry')->nullable();
            $table->decimal('qty', 10, 2)->default(1);
            $table->decimal('unit_price', 10, 2)->default(0);
            $table->decimal('total', 10, 2)->default(0);
            $table->timestamps();
            if (Schema::hasTable('sales')) {
                $table->foreign('sale_id')->references('id')->on('sales')->onDelete('cascade');
            }
            if (Schema::hasTable('products')) {
                $table->foreign('product_id')->references('id')->on('products')->onDelete('set null');
            }
            if (Schema::hasTable('product_lots')) {
                $table->foreign('product_lot_id')->references('id')->on('product_lots')->onDelete('set null');
            }
        });
        }

        if (!Schema::hasTable('purchase_orders')) {
            Schema::create('purchase_orders', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('provider_id')->nullable();
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('invoice')->nullable();
            $table->date('date')->nullable();
            $table->string('status')->default('recibido');
            $table->decimal('total', 10, 2)->default(0);
            $table->text('notes')->nullable();
            $table->timestamps();
            if (Schema::hasTable('providers')) {
                $table->foreign('provider_id')->references('id')->on('providers')->onDelete('set null');
            }
            if (Schema::hasTable('users')) {
                $table->foreign('user_id')->references('id')->on('users')->onDelete('set null');
            }
        });
        }

        if (!Schema::hasTable('purchase_order_items')) {
            Schema::create('purchase_order_items', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('purchase_order_id');
            $table->unsignedBigInteger('product_id')->nullable();
            $table->string('lot')->nullable();
            $table->date('expiry')->nullable();
            $table->decimal('qty', 10, 2)->default(1);
            $table->decimal('cost', 10, 2)->default(0);
            $table->decimal('temperature_received', 5, 2)->nullable();
            $table->string('status')->default('recibido');
            $table->timestamps();
            if (Schema::hasTable('purchase_orders')) {
                $table->foreign('purchase_order_id')->references('id')->on('purchase_orders')->onDelete('cascade');
            }
            if (Schema::hasTable('products')) {
                $table->foreign('product_id')->references('id')->on('products')->onDelete('set null');
            }
        });
        }

        if (!Schema::hasTable('digemid_alerts')) {
            Schema::create('digemid_alerts', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->string('code')->nullable();
            $table->string('title');
            $table->string('product')->nullable();
            $table->string('active')->nullable();
            $table->string('lot')->nullable();
            $table->string('type')->default('Producto falsificado');
            $table->string('severity')->default('alta');
            $table->string('status')->default('activa');
            $table->string('source')->default('DIGEMID');
            $table->date('published_at')->nullable();
            $table->text('url')->nullable();
            $table->text('action')->nullable();
            $table->timestamps();
        });
        }

        if (!Schema::hasTable('stock_movements')) {
            Schema::create('stock_movements', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('product_id')->nullable();
            $table->string('lot')->nullable();
            $table->string('movement_type');
            $table->decimal('qty', 10, 2);
            $table->decimal('unit_cost', 10, 2)->default(0);
            $table->string('reference_type')->nullable();
            $table->unsignedBigInteger('reference_id')->nullable();
            $table->text('notes')->nullable();
            $table->timestamps();
            if (Schema::hasTable('products')) {
                $table->foreign('product_id')->references('id')->on('products')->onDelete('set null');
            }
        });
        }
    }

    public function down()
    {
        Schema::dropIfExists('stock_movements');
        Schema::dropIfExists('digemid_alerts');
        Schema::dropIfExists('purchase_order_items');
        Schema::dropIfExists('purchase_orders');
        Schema::dropIfExists('sale_items');
        Schema::dropIfExists('sales');
        Schema::dropIfExists('cash_sessions');
        Schema::dropIfExists('product_lots');
    }
}
