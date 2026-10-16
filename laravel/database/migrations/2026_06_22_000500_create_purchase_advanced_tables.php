<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreatePurchaseAdvancedTables extends Migration
{
    public function up()
    {
        Schema::table('providers', function (Blueprint $table) {
            if (! Schema::hasColumn('providers', 'ruc')) { $table->string('ruc')->nullable(); }
            if (! Schema::hasColumn('providers', 'contact_email')) { $table->string('contact_email')->nullable(); }
            if (! Schema::hasColumn('providers', 'phone')) { $table->string('phone')->nullable(); }
            if (! Schema::hasColumn('providers', 'payment_terms')) { $table->string('payment_terms')->nullable(); }
            if (! Schema::hasColumn('providers', 'delivery_days')) { $table->integer('delivery_days')->default(3); }
            if (! Schema::hasColumn('providers', 'quality_score')) { $table->decimal('quality_score', 5, 2)->default(0); }
            if (! Schema::hasColumn('providers', 'on_time_rate')) { $table->decimal('on_time_rate', 5, 2)->default(0); }
            if (! Schema::hasColumn('providers', 'status')) { $table->string('status')->default('activo'); }
            if (! Schema::hasColumn('providers', 'notes')) { $table->text('notes')->nullable(); }
        });

        if (! Schema::hasTable('supplier_price_lists')) {
            Schema::create('supplier_price_lists', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('provider_id')->nullable();
                $table->unsignedBigInteger('product_id')->nullable();
                $table->string('supplier_sku')->nullable();
                $table->string('supplier_barcode')->nullable();
                $table->string('variant')->nullable();
                $table->decimal('min_qty', 10, 2)->default(1);
                $table->decimal('price', 10, 2)->default(0);
                $table->string('volume_discount')->nullable();
                $table->integer('lead_time_days')->default(3);
                $table->string('payment_terms')->nullable();
                $table->date('valid_from')->nullable();
                $table->date('valid_until')->nullable();
                $table->string('status')->default('vigente');
                $table->timestamps();
                $table->foreign('provider_id')->references('id')->on('providers')->onDelete('set null');
                $table->foreign('product_id')->references('id')->on('products')->onDelete('set null');
            });
        }

        if (! Schema::hasTable('purchase_tenders')) {
            Schema::create('purchase_tenders', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('code')->unique();
                $table->string('title');
                $table->string('status')->default('abierta');
                $table->date('closing_date')->nullable();
                $table->unsignedBigInteger('selected_provider_id')->nullable();
                $table->json('criteria_json')->nullable();
                $table->json('offers_json')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
                $table->foreign('selected_provider_id')->references('id')->on('providers')->onDelete('set null');
            });
        }

        if (! Schema::hasTable('purchase_rfqs')) {
            Schema::create('purchase_rfqs', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('tender_id')->nullable();
                $table->unsignedBigInteger('provider_id')->nullable();
                $table->string('code')->unique();
                $table->string('title')->nullable();
                $table->string('status')->default('borrador');
                $table->timestamp('sent_at')->nullable();
                $table->date('valid_until')->nullable();
                $table->decimal('total', 10, 2)->default(0);
                $table->integer('lead_time_days')->default(3);
                $table->string('payment_terms')->nullable();
                $table->string('email_to')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
                $table->foreign('tender_id')->references('id')->on('purchase_tenders')->onDelete('set null');
                $table->foreign('provider_id')->references('id')->on('providers')->onDelete('set null');
            });
        }

        if (! Schema::hasTable('purchase_rfq_items')) {
            Schema::create('purchase_rfq_items', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('rfq_id');
                $table->unsignedBigInteger('product_id')->nullable();
                $table->decimal('qty', 10, 2)->default(1);
                $table->decimal('target_price', 10, 2)->default(0);
                $table->decimal('quoted_price', 10, 2)->default(0);
                $table->string('supplier_sku')->nullable();
                $table->integer('delivery_days')->default(3);
                $table->timestamps();
                $table->foreign('rfq_id')->references('id')->on('purchase_rfqs')->onDelete('cascade');
                $table->foreign('product_id')->references('id')->on('products')->onDelete('set null');
            });
        }

        Schema::table('purchase_orders', function (Blueprint $table) {
            if (! Schema::hasColumn('purchase_orders', 'code')) { $table->string('code')->nullable()->unique(); }
            if (! Schema::hasColumn('purchase_orders', 'rfq_id')) { $table->unsignedBigInteger('rfq_id')->nullable(); }
            if (! Schema::hasColumn('purchase_orders', 'billing_policy')) { $table->string('billing_policy')->default('received_qty'); }
            if (! Schema::hasColumn('purchase_orders', 'lead_time_days')) { $table->integer('lead_time_days')->nullable(); }
            if (! Schema::hasColumn('purchase_orders', 'payment_terms')) { $table->string('payment_terms')->nullable(); }
            if (! Schema::hasColumn('purchase_orders', 'dropshipping')) { $table->boolean('dropshipping')->default(false); }
            if (! Schema::hasColumn('purchase_orders', 'ship_to_customer')) { $table->string('ship_to_customer')->nullable(); }
            if (! Schema::hasColumn('purchase_orders', 'match_status')) { $table->string('match_status')->nullable(); }
        });

        if (! Schema::hasTable('purchase_receipts')) {
            Schema::create('purchase_receipts', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('purchase_order_id')->nullable();
                $table->string('code')->unique();
                $table->string('status')->default('recibido');
                $table->timestamp('received_at')->nullable();
                $table->string('quality_status')->default('pendiente');
                $table->text('notes')->nullable();
                $table->timestamps();
                $table->foreign('purchase_order_id')->references('id')->on('purchase_orders')->onDelete('set null');
            });
        }

        if (! Schema::hasTable('purchase_receipt_items')) {
            Schema::create('purchase_receipt_items', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('receipt_id');
                $table->unsignedBigInteger('product_id')->nullable();
                $table->string('lot')->nullable();
                $table->date('expiry')->nullable();
                $table->decimal('ordered_qty', 10, 2)->default(0);
                $table->decimal('received_qty', 10, 2)->default(0);
                $table->decimal('accepted_qty', 10, 2)->default(0);
                $table->decimal('rejected_qty', 10, 2)->default(0);
                $table->decimal('temperature_received', 5, 2)->nullable();
                $table->timestamps();
                $table->foreign('receipt_id')->references('id')->on('purchase_receipts')->onDelete('cascade');
                $table->foreign('product_id')->references('id')->on('products')->onDelete('set null');
            });
        }

        if (! Schema::hasTable('purchase_quality_checks')) {
            Schema::create('purchase_quality_checks', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('receipt_id')->nullable();
                $table->unsignedBigInteger('product_id')->nullable();
                $table->string('lot')->nullable();
                $table->json('checklist_json')->nullable();
                $table->string('status')->default('pendiente');
                $table->string('inspector')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
                $table->foreign('receipt_id')->references('id')->on('purchase_receipts')->onDelete('set null');
                $table->foreign('product_id')->references('id')->on('products')->onDelete('set null');
            });
        }

        if (! Schema::hasTable('reordering_rules')) {
            Schema::create('reordering_rules', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('product_id')->nullable();
                $table->decimal('min_qty', 10, 2)->default(0);
                $table->decimal('max_qty', 10, 2)->default(0);
                $table->decimal('multiple_qty', 10, 2)->default(1);
                $table->unsignedBigInteger('preferred_provider_id')->nullable();
                $table->string('route')->default('compra');
                $table->boolean('active')->default(true);
                $table->timestamps();
                $table->foreign('product_id')->references('id')->on('products')->onDelete('cascade');
                $table->foreign('preferred_provider_id')->references('id')->on('providers')->onDelete('set null');
            });
        }

        if (! Schema::hasTable('supplier_bills')) {
            Schema::create('supplier_bills', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('purchase_order_id')->nullable();
                $table->string('invoice')->nullable();
                $table->decimal('subtotal', 10, 2)->default(0);
                $table->decimal('igv', 10, 2)->default(0);
                $table->decimal('total', 10, 2)->default(0);
                $table->string('billing_policy')->default('received_qty');
                $table->string('match_status')->nullable();
                $table->string('status')->default('borrador');
                $table->text('notes')->nullable();
                $table->timestamps();
                $table->foreign('purchase_order_id')->references('id')->on('purchase_orders')->onDelete('set null');
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('supplier_bills');
        Schema::dropIfExists('reordering_rules');
        Schema::dropIfExists('purchase_quality_checks');
        Schema::dropIfExists('purchase_receipt_items');
        Schema::dropIfExists('purchase_receipts');
        Schema::dropIfExists('purchase_rfq_items');
        Schema::dropIfExists('purchase_rfqs');
        Schema::dropIfExists('purchase_tenders');
        Schema::dropIfExists('supplier_price_lists');
    }
}
