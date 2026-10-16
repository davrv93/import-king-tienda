<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateSalesAdvancedTables extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('sale_pricelists')) {
            Schema::create('sale_pricelists', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('name');
                $table->string('customer_type')->nullable();
                $table->string('currency')->default('PEN');
                $table->decimal('min_qty', 10, 2)->default(1);
                $table->decimal('discount_percent', 5, 2)->default(0);
                $table->string('season')->nullable();
                $table->text('rule')->nullable();
                $table->boolean('active')->default(true);
                $table->timestamps();
            });
        }

        if (! Schema::hasTable('sale_promotions')) {
            Schema::create('sale_promotions', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('code')->unique();
                $table->string('type')->default('coupon');
                $table->string('description')->nullable();
                $table->string('value')->nullable();
                $table->date('valid_until')->nullable();
                $table->string('status')->default('activo');
                $table->timestamps();
            });
        }

        if (! Schema::hasTable('sale_quotations')) {
            Schema::create('sale_quotations', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('code')->unique();
                $table->string('customer_name');
                $table->string('customer_email')->nullable();
                $table->string('template')->nullable();
                $table->string('status')->default('borrador');
                $table->date('valid_until')->nullable();
                $table->decimal('subtotal', 10, 2)->default(0);
                $table->decimal('discount', 10, 2)->default(0);
                $table->decimal('igv', 10, 2)->default(0);
                $table->decimal('total', 10, 2)->default(0);
                $table->boolean('signed')->default(false);
                $table->timestamp('signed_at')->nullable();
                $table->boolean('paid')->default(false);
                $table->timestamp('paid_at')->nullable();
                $table->string('portal_token')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }

        if (! Schema::hasTable('sale_quotation_items')) {
            Schema::create('sale_quotation_items', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('quotation_id');
                $table->unsignedBigInteger('product_id')->nullable();
                $table->string('product_name');
                $table->decimal('qty', 10, 2)->default(1);
                $table->decimal('unit_price', 10, 2)->default(0);
                $table->decimal('discount_percent', 5, 2)->default(0);
                $table->decimal('total', 10, 2)->default(0);
                $table->string('optional_suggestion')->nullable();
                $table->timestamps();
                $table->foreign('quotation_id')->references('id')->on('sale_quotations')->onDelete('cascade');
                $table->foreign('product_id')->references('id')->on('products')->onDelete('set null');
            });
        }

        if (! Schema::hasTable('sale_orders_advanced')) {
            Schema::create('sale_orders_advanced', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('quotation_id')->nullable();
                $table->string('so_number')->unique();
                $table->string('customer_name');
                $table->string('status')->default('confirmada');
                $table->string('invoice_policy')->default('delivered_qty');
                $table->boolean('stock_reserved')->default(false);
                $table->string('delivery_status')->default('por_preparar');
                $table->string('invoice_status')->default('por_facturar');
                $table->decimal('total', 10, 2)->default(0);
                $table->decimal('margin', 10, 2)->default(0);
                $table->string('salesperson')->nullable();
                $table->json('items_json')->nullable();
                $table->timestamps();
                $table->foreign('quotation_id')->references('id')->on('sale_quotations')->onDelete('set null');
            });
        }

        if (! Schema::hasTable('sale_deliveries_advanced')) {
            Schema::create('sale_deliveries_advanced', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('sale_order_id')->nullable();
                $table->string('code')->unique();
                $table->string('carrier')->nullable();
                $table->string('address')->nullable();
                $table->string('tracking')->nullable();
                $table->string('label_status')->default('pendiente');
                $table->string('status')->default('por_preparar');
                $table->timestamps();
                $table->foreign('sale_order_id')->references('id')->on('sale_orders_advanced')->onDelete('set null');
            });
        }

        if (! Schema::hasTable('sale_invoices_advanced')) {
            Schema::create('sale_invoices_advanced', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('sale_order_id')->nullable();
                $table->string('code')->unique();
                $table->string('document_type')->default('factura');
                $table->string('invoice_policy')->default('delivered_qty');
                $table->string('status')->default('emitida');
                $table->string('sunat_status')->default('pendiente_envio');
                $table->decimal('total', 10, 2)->default(0);
                $table->string('cdr')->nullable();
                $table->timestamps();
                $table->foreign('sale_order_id')->references('id')->on('sale_orders_advanced')->onDelete('set null');
            });
        }

        if (! Schema::hasTable('sale_subscriptions')) {
            Schema::create('sale_subscriptions', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('code')->unique();
                $table->string('customer_name');
                $table->string('plan');
                $table->string('frequency')->default('mensual');
                $table->date('next_invoice')->nullable();
                $table->decimal('amount', 10, 2)->default(0);
                $table->string('status')->default('activo');
                $table->timestamps();
            });
        }

        if (! Schema::hasTable('sale_chatter')) {
            Schema::create('sale_chatter', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('quotation_id')->nullable();
                $table->unsignedBigInteger('sale_order_id')->nullable();
                $table->string('type')->default('nota');
                $table->text('message');
                $table->unsignedBigInteger('user_id')->nullable();
                $table->timestamps();
                $table->foreign('quotation_id')->references('id')->on('sale_quotations')->onDelete('cascade');
                $table->foreign('sale_order_id')->references('id')->on('sale_orders_advanced')->onDelete('cascade');
                $table->foreign('user_id')->references('id')->on('users')->onDelete('set null');
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('sale_chatter');
        Schema::dropIfExists('sale_subscriptions');
        Schema::dropIfExists('sale_invoices_advanced');
        Schema::dropIfExists('sale_deliveries_advanced');
        Schema::dropIfExists('sale_orders_advanced');
        Schema::dropIfExists('sale_quotation_items');
        Schema::dropIfExists('sale_quotations');
        Schema::dropIfExists('sale_promotions');
        Schema::dropIfExists('sale_pricelists');
    }
}
