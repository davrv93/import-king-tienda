<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class InventoryLogisticsProduction extends Migration
{
    public function up()
    {
        if (!Schema::hasTable('warehouses')) {
            Schema::create('warehouses', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('code')->unique();
                $table->string('name');
                $table->string('type')->default('almacen');
                $table->string('status')->default('activo');
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('warehouse_locations')) {
            Schema::create('warehouse_locations', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('warehouse_id');
                $table->string('code');
                $table->string('name');
                $table->string('zone')->nullable();
                $table->string('type')->default('rack');
                $table->boolean('cold_chain')->default(false);
                $table->decimal('temperature_min', 8, 2)->nullable();
                $table->decimal('temperature_max', 8, 2)->nullable();
                $table->string('status')->default('activo');
                $table->text('notes')->nullable();
                $table->timestamps();
                $table->unique(['warehouse_id', 'code']);
            });
        }

        if (Schema::hasTable('product_lots')) {
            Schema::table('product_lots', function (Blueprint $table) {
                if (!Schema::hasColumn('product_lots', 'warehouse_id')) $table->unsignedBigInteger('warehouse_id')->nullable();
                if (!Schema::hasColumn('product_lots', 'location_id')) $table->unsignedBigInteger('location_id')->nullable();
                if (!Schema::hasColumn('product_lots', 'blocked_qty')) $table->integer('blocked_qty')->default(0);
                if (!Schema::hasColumn('product_lots', 'quarantine_reason')) $table->text('quarantine_reason')->nullable();
                if (!Schema::hasColumn('product_lots', 'last_counted_at')) $table->timestamp('last_counted_at')->nullable();
            });
        }

        if (!Schema::hasTable('inventory_transfers')) {
            Schema::create('inventory_transfers', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('code')->unique();
                $table->unsignedBigInteger('from_warehouse_id')->nullable();
                $table->unsignedBigInteger('to_warehouse_id')->nullable();
                $table->unsignedBigInteger('from_location_id')->nullable();
                $table->unsignedBigInteger('to_location_id')->nullable();
                $table->string('status')->default('posted');
                $table->unsignedBigInteger('created_by')->nullable();
                $table->timestamp('posted_at')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('inventory_transfer_items')) {
            Schema::create('inventory_transfer_items', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('transfer_id');
                $table->unsignedBigInteger('product_id');
                $table->unsignedBigInteger('source_lot_id')->nullable();
                $table->unsignedBigInteger('dest_lot_id')->nullable();
                $table->string('lot')->nullable();
                $table->decimal('qty', 12, 2)->default(0);
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('inventory_stock_counts')) {
            Schema::create('inventory_stock_counts', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('code')->unique();
                $table->unsignedBigInteger('warehouse_id')->nullable();
                $table->unsignedBigInteger('location_id')->nullable();
                $table->string('status')->default('posted');
                $table->unsignedBigInteger('created_by')->nullable();
                $table->timestamp('posted_at')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('inventory_stock_count_items')) {
            Schema::create('inventory_stock_count_items', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('stock_count_id');
                $table->unsignedBigInteger('product_id');
                $table->unsignedBigInteger('product_lot_id')->nullable();
                $table->string('lot')->nullable();
                $table->decimal('system_qty', 12, 2)->default(0);
                $table->decimal('counted_qty', 12, 2)->default(0);
                $table->decimal('difference_qty', 12, 2)->default(0);
                $table->string('action')->default('adjusted');
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('inventory_attachments')) {
            Schema::create('inventory_attachments', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('entity_type');
                $table->unsignedBigInteger('entity_id')->nullable();
                $table->string('filename');
                $table->string('path');
                $table->string('mime')->nullable();
                $table->unsignedBigInteger('size')->default(0);
                $table->unsignedBigInteger('uploaded_by')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('inventory_attachments');
        Schema::dropIfExists('inventory_stock_count_items');
        Schema::dropIfExists('inventory_stock_counts');
        Schema::dropIfExists('inventory_transfer_items');
        Schema::dropIfExists('inventory_transfers');
        Schema::dropIfExists('warehouse_locations');
        Schema::dropIfExists('warehouses');
    }
}
