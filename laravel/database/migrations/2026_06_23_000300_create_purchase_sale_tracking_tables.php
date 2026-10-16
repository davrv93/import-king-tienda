<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreatePurchaseSaleTrackingTables extends Migration
{
    public function up()
    {
        if (Schema::hasTable('purchase_orders')) {
            $purchaseOrderColumns = Schema::getColumnListing('purchase_orders');
            Schema::table('purchase_orders', function (Blueprint $table) use ($purchaseOrderColumns) {
                // La migración debe ser idempotente incluso si una corrida anterior
                // dejó columnas creadas parcialmente.
                if (! in_array('tracking_status', $purchaseOrderColumns, true)) { $table->string('tracking_status')->nullable(); }
                if (! in_array('expected_delivery_date', $purchaseOrderColumns, true)) { $table->date('expected_delivery_date')->nullable(); }
                if (! in_array('last_tracking_event_at', $purchaseOrderColumns, true)) { $table->timestamp('last_tracking_event_at')->nullable(); }
            });
        }

        if (Schema::hasTable('sales')) {
            $salesColumns = Schema::getColumnListing('sales');
            Schema::table('sales', function (Blueprint $table) use ($salesColumns) {
                if (! in_array('dispatch_status', $salesColumns, true)) { $table->string('dispatch_status')->default('entregado_mostrador'); }
                if (! in_array('dispatch_method', $salesColumns, true)) { $table->string('dispatch_method')->default('mostrador'); }
                if (! in_array('dispatch_address', $salesColumns, true)) { $table->string('dispatch_address')->nullable(); }
                if (! in_array('dispatch_tracking_code', $salesColumns, true)) { $table->string('dispatch_tracking_code')->nullable(); }
                if (! in_array('prepared_at', $salesColumns, true)) { $table->timestamp('prepared_at')->nullable(); }
                if (! in_array('dispatched_at', $salesColumns, true)) { $table->timestamp('dispatched_at')->nullable(); }
                if (! in_array('delivered_at', $salesColumns, true)) { $table->timestamp('delivered_at')->nullable(); }
                if (! in_array('last_dispatch_event_at', $salesColumns, true)) { $table->timestamp('last_dispatch_event_at')->nullable(); }
            });
        }

        if (Schema::hasTable('sale_deliveries_advanced')) {
            $deliveryColumns = Schema::getColumnListing('sale_deliveries_advanced');
            Schema::table('sale_deliveries_advanced', function (Blueprint $table) use ($deliveryColumns) {
                if (! in_array('dispatch_status', $deliveryColumns, true)) { $table->string('dispatch_status')->nullable(); }
                if (! in_array('current_step', $deliveryColumns, true)) { $table->string('current_step')->nullable(); }
                if (! in_array('prepared_at', $deliveryColumns, true)) { $table->timestamp('prepared_at')->nullable(); }
                if (! in_array('dispatched_at', $deliveryColumns, true)) { $table->timestamp('dispatched_at')->nullable(); }
                if (! in_array('last_tracking_event_at', $deliveryColumns, true)) { $table->timestamp('last_tracking_event_at')->nullable(); }
            });
        }

        if (! Schema::hasTable('purchase_order_tracking_events')) {
            Schema::create('purchase_order_tracking_events', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('purchase_order_id')->nullable();
                $table->string('code');
                $table->string('title');
                $table->string('status')->nullable();
                $table->string('location')->nullable();
                $table->string('responsible')->nullable();
                $table->text('notes')->nullable();
                $table->timestamp('event_at')->nullable();
                $table->json('payload_json')->nullable();
                $table->timestamps();
                $table->foreign('purchase_order_id')->references('id')->on('purchase_orders')->onDelete('cascade');
                $table->index(['purchase_order_id', 'event_at']);
            });
        }

        if (! Schema::hasTable('sale_dispatch_tracking_events')) {
            Schema::create('sale_dispatch_tracking_events', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('sale_id')->nullable();
                $table->unsignedBigInteger('sale_order_id')->nullable();
                $table->unsignedBigInteger('sale_delivery_id')->nullable();
                $table->string('code');
                $table->string('title');
                $table->string('status')->nullable();
                $table->string('carrier')->nullable();
                $table->string('tracking')->nullable();
                $table->string('location')->nullable();
                $table->string('responsible')->nullable();
                $table->string('receiver_name')->nullable();
                $table->string('receiver_document')->nullable();
                $table->text('notes')->nullable();
                $table->timestamp('event_at')->nullable();
                $table->json('payload_json')->nullable();
                $table->timestamps();
                $table->foreign('sale_id')->references('id')->on('sales')->onDelete('set null');
                $table->foreign('sale_order_id')->references('id')->on('sale_orders_advanced')->onDelete('set null');
                $table->foreign('sale_delivery_id')->references('id')->on('sale_deliveries_advanced')->onDelete('set null');
                $table->index(['sale_id', 'event_at']);
                $table->index(['sale_order_id', 'event_at']);
                $table->index(['sale_delivery_id', 'event_at']);
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('sale_dispatch_tracking_events');
        Schema::dropIfExists('purchase_order_tracking_events');

        if (Schema::hasTable('sale_deliveries_advanced')) {
            Schema::table('sale_deliveries_advanced', function (Blueprint $table) {
                foreach (['dispatch_status','current_step','prepared_at','dispatched_at','last_tracking_event_at'] as $col) {
                    if (Schema::hasColumn('sale_deliveries_advanced', $col)) { $table->dropColumn($col); }
                }
            });
        }
        if (Schema::hasTable('sales')) {
            Schema::table('sales', function (Blueprint $table) {
                foreach (['dispatch_status','dispatch_method','dispatch_address','dispatch_tracking_code','prepared_at','dispatched_at','delivered_at','last_dispatch_event_at'] as $col) {
                    if (Schema::hasColumn('sales', $col)) { $table->dropColumn($col); }
                }
            });
        }
        if (Schema::hasTable('purchase_orders')) {
            Schema::table('purchase_orders', function (Blueprint $table) {
                foreach (['tracking_status','expected_delivery_date','last_tracking_event_at'] as $col) {
                    if (Schema::hasColumn('purchase_orders', $col)) { $table->dropColumn($col); }
                }
            });
        }
    }
}
