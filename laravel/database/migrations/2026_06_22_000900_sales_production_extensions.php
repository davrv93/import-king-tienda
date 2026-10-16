<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class SalesProductionExtensions extends Migration
{
    public function up()
    {
        Schema::table('sales', function (Blueprint $table) {
            if (!Schema::hasColumn('sales', 'mixed_payments_json')) $table->json('mixed_payments_json')->nullable();
            if (!Schema::hasColumn('sales', 'sunat_status')) $table->string('sunat_status')->default('pendiente_envio');
            if (!Schema::hasColumn('sales', 'cdr')) $table->string('cdr')->nullable();
            if (!Schema::hasColumn('sales', 'xml_path')) $table->string('xml_path')->nullable();
            if (!Schema::hasColumn('sales', 'pdf_path')) $table->string('pdf_path')->nullable();
            if (!Schema::hasColumn('sales', 'greenter_mode')) $table->string('greenter_mode')->default('dry_run');
            if (!Schema::hasColumn('sales', 'cancelled_at')) $table->timestamp('cancelled_at')->nullable();
            if (!Schema::hasColumn('sales', 'cancel_reason')) $table->text('cancel_reason')->nullable();
        });

        Schema::table('product_lots', function (Blueprint $table) {
            if (!Schema::hasColumn('product_lots', 'lot_number')) $table->string('lot_number')->nullable();
            if (!Schema::hasColumn('product_lots', 'expiry_date')) $table->date('expiry_date')->nullable();
            if (!Schema::hasColumn('product_lots', 'qty')) $table->integer('qty')->default(0);
            if (!Schema::hasColumn('product_lots', 'qty_available')) $table->integer('qty_available')->default(0);
            if (!Schema::hasColumn('product_lots', 'qty_reserved')) $table->integer('qty_reserved')->default(0);
            if (!Schema::hasColumn('product_lots', 'quality_status')) $table->string('quality_status')->default('aprobado');
            if (!Schema::hasColumn('product_lots', 'notes')) $table->text('notes')->nullable();
        });

        Schema::table('sale_pricelists', function (Blueprint $table) {
            if (!Schema::hasColumn('sale_pricelists', 'product_id')) $table->unsignedBigInteger('product_id')->nullable();
            if (!Schema::hasColumn('sale_pricelists', 'category_id')) $table->unsignedBigInteger('category_id')->nullable();
            if (!Schema::hasColumn('sale_pricelists', 'valid_from')) $table->date('valid_from')->nullable();
            if (!Schema::hasColumn('sale_pricelists', 'valid_until')) $table->date('valid_until')->nullable();
            if (!Schema::hasColumn('sale_pricelists', 'price_override')) $table->decimal('price_override', 12, 2)->nullable();
            if (!Schema::hasColumn('sale_pricelists', 'history_json')) $table->json('history_json')->nullable();
        });

        Schema::table('sale_promotions', function (Blueprint $table) {
            if (!Schema::hasColumn('sale_promotions', 'valid_from')) $table->date('valid_from')->nullable();
            if (!Schema::hasColumn('sale_promotions', 'discount_percent')) $table->decimal('discount_percent', 8, 2)->default(0);
            if (!Schema::hasColumn('sale_promotions', 'max_uses')) $table->integer('max_uses')->nullable();
            if (!Schema::hasColumn('sale_promotions', 'used_count')) $table->integer('used_count')->default(0);
            if (!Schema::hasColumn('sale_promotions', 'customer_limit')) $table->integer('customer_limit')->nullable();
            if (!Schema::hasColumn('sale_promotions', 'audit_json')) $table->json('audit_json')->nullable();
        });

        Schema::table('sale_quotations', function (Blueprint $table) {
            if (!Schema::hasColumn('sale_quotations', 'customer_document')) $table->string('customer_document')->nullable();
            if (!Schema::hasColumn('sale_quotations', 'sent_at')) $table->timestamp('sent_at')->nullable();
            if (!Schema::hasColumn('sale_quotations', 'cancelled_at')) $table->timestamp('cancelled_at')->nullable();
            if (!Schema::hasColumn('sale_quotations', 'cancel_reason')) $table->text('cancel_reason')->nullable();
            if (!Schema::hasColumn('sale_quotations', 'source_channel')) $table->string('source_channel')->default('mostrador');
        });

        Schema::table('sale_orders_advanced', function (Blueprint $table) {
            if (!Schema::hasColumn('sale_orders_advanced', 'customer_document')) $table->string('customer_document')->nullable();
            if (!Schema::hasColumn('sale_orders_advanced', 'customer_email')) $table->string('customer_email')->nullable();
            if (!Schema::hasColumn('sale_orders_advanced', 'address')) $table->string('address')->nullable();
            if (!Schema::hasColumn('sale_orders_advanced', 'reserved_at')) $table->timestamp('reserved_at')->nullable();
            if (!Schema::hasColumn('sale_orders_advanced', 'delivered_at')) $table->timestamp('delivered_at')->nullable();
            if (!Schema::hasColumn('sale_orders_advanced', 'cancelled_at')) $table->timestamp('cancelled_at')->nullable();
            if (!Schema::hasColumn('sale_orders_advanced', 'cancel_reason')) $table->text('cancel_reason')->nullable();
            if (!Schema::hasColumn('sale_orders_advanced', 'payment_status')) $table->string('payment_status')->default('pendiente');
        });

        if (!Schema::hasTable('sale_order_items')) {
            Schema::create('sale_order_items', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('sale_order_id');
                $table->unsignedBigInteger('product_id')->nullable();
                $table->string('product_name');
                $table->decimal('qty', 12, 2)->default(0);
                $table->decimal('reserved_qty', 12, 2)->default(0);
                $table->decimal('delivered_qty', 12, 2)->default(0);
                $table->decimal('unit_price', 12, 2)->default(0);
                $table->decimal('total', 12, 2)->default(0);
                $table->json('lots_json')->nullable();
                $table->timestamps();
            });
        }

        Schema::table('sale_deliveries_advanced', function (Blueprint $table) {
            if (!Schema::hasColumn('sale_deliveries_advanced', 'delivered_at')) $table->timestamp('delivered_at')->nullable();
            if (!Schema::hasColumn('sale_deliveries_advanced', 'receiver_name')) $table->string('receiver_name')->nullable();
            if (!Schema::hasColumn('sale_deliveries_advanced', 'receiver_document')) $table->string('receiver_document')->nullable();
            if (!Schema::hasColumn('sale_deliveries_advanced', 'evidence_path')) $table->string('evidence_path')->nullable();
        });

        Schema::table('sale_invoices_advanced', function (Blueprint $table) {
            if (!Schema::hasColumn('sale_invoices_advanced', 'customer_name')) $table->string('customer_name')->nullable();
            if (!Schema::hasColumn('sale_invoices_advanced', 'customer_document')) $table->string('customer_document')->nullable();
            if (!Schema::hasColumn('sale_invoices_advanced', 'sunat_sent_at')) $table->timestamp('sunat_sent_at')->nullable();
            if (!Schema::hasColumn('sale_invoices_advanced', 'xml_path')) $table->string('xml_path')->nullable();
            if (!Schema::hasColumn('sale_invoices_advanced', 'pdf_path')) $table->string('pdf_path')->nullable();
            if (!Schema::hasColumn('sale_invoices_advanced', 'voided_at')) $table->timestamp('voided_at')->nullable();
            if (!Schema::hasColumn('sale_invoices_advanced', 'void_reason')) $table->text('void_reason')->nullable();
            if (!Schema::hasColumn('sale_invoices_advanced', 'credit_note_code')) $table->string('credit_note_code')->nullable();
            if (!Schema::hasColumn('sale_invoices_advanced', 'greenter_mode')) $table->string('greenter_mode')->default('dry_run');
            if (!Schema::hasColumn('sale_invoices_advanced', 'cdr_json')) $table->json('cdr_json')->nullable();
        });

        Schema::table('sale_subscriptions', function (Blueprint $table) {
            if (!Schema::hasColumn('sale_subscriptions', 'paused_at')) $table->timestamp('paused_at')->nullable();
            if (!Schema::hasColumn('sale_subscriptions', 'cancelled_at')) $table->timestamp('cancelled_at')->nullable();
            if (!Schema::hasColumn('sale_subscriptions', 'last_generated_order_id')) $table->unsignedBigInteger('last_generated_order_id')->nullable();
        });

        if (!Schema::hasTable('inventory_movements')) {
            Schema::create('inventory_movements', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('product_id')->nullable();
                $table->unsignedBigInteger('product_lot_id')->nullable();
                $table->string('lot')->nullable();
                $table->string('type');
                $table->decimal('qty', 12, 2)->default(0);
                $table->decimal('unit_cost', 12, 2)->default(0);
                $table->decimal('unit_price', 12, 2)->default(0);
                $table->string('source_type')->nullable();
                $table->unsignedBigInteger('source_id')->nullable();
                $table->unsignedBigInteger('user_id')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('sale_audit_events')) {
            Schema::create('sale_audit_events', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('entity_type');
                $table->unsignedBigInteger('entity_id')->nullable();
                $table->string('event');
                $table->unsignedBigInteger('user_id')->nullable();
                $table->string('user_name')->nullable();
                $table->string('ip_address')->nullable();
                $table->text('user_agent')->nullable();
                $table->json('payload_json')->nullable();
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('sale_document_attachments')) {
            Schema::create('sale_document_attachments', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('entity_type');
                $table->unsignedBigInteger('entity_id');
                $table->string('disk')->default('s3');
                $table->string('bucket')->nullable();
                $table->string('path');
                $table->string('original_name');
                $table->string('mime_type')->nullable();
                $table->unsignedBigInteger('size_bytes')->default(0);
                $table->unsignedBigInteger('uploaded_by')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('sale_returns')) {
            Schema::create('sale_returns', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('sale_id')->nullable();
                $table->unsignedBigInteger('sale_order_id')->nullable();
                $table->string('code')->unique();
                $table->string('status')->default('registrada');
                $table->text('reason')->nullable();
                $table->decimal('total', 12, 2)->default(0);
                $table->timestamps();
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('sale_returns');
        Schema::dropIfExists('sale_document_attachments');
        Schema::dropIfExists('sale_audit_events');
        Schema::dropIfExists('inventory_movements');
        Schema::dropIfExists('sale_order_items');
    }
}
