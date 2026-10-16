<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class InventoryWarehouseFlowExtensions extends Migration
{
    public function up()
    {
        if (Schema::hasTable('warehouses')) {
            Schema::table('warehouses', function (Blueprint $table) {
                if (!Schema::hasColumn('warehouses', 'address')) $table->string('address')->nullable();
                if (!Schema::hasColumn('warehouses', 'phone')) $table->string('phone')->nullable();
                if (!Schema::hasColumn('warehouses', 'responsible')) $table->string('responsible')->nullable();
                if (!Schema::hasColumn('warehouses', 'is_default')) $table->boolean('is_default')->default(false);
            });
        }

        if (Schema::hasTable('warehouse_locations')) {
            Schema::table('warehouse_locations', function (Blueprint $table) {
                if (!Schema::hasColumn('warehouse_locations', 'parent_id')) $table->unsignedBigInteger('parent_id')->nullable();
                if (!Schema::hasColumn('warehouse_locations', 'usage')) $table->string('usage')->default('internal');
                if (!Schema::hasColumn('warehouse_locations', 'is_virtual')) $table->boolean('is_virtual')->default(false);
                if (!Schema::hasColumn('warehouse_locations', 'allow_sales')) $table->boolean('allow_sales')->default(true);
                if (!Schema::hasColumn('warehouse_locations', 'allow_receipts')) $table->boolean('allow_receipts')->default(true);
                if (!Schema::hasColumn('warehouse_locations', 'sort_order')) $table->integer('sort_order')->default(0);
            });
        }

        if (!Schema::hasTable('inventory_scraps')) {
            Schema::create('inventory_scraps', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('code')->unique();
                $table->unsignedBigInteger('product_id');
                $table->unsignedBigInteger('product_lot_id')->nullable();
                $table->string('lot')->nullable();
                $table->unsignedBigInteger('warehouse_id')->nullable();
                $table->unsignedBigInteger('location_id')->nullable();
                $table->unsignedBigInteger('scrap_location_id')->nullable();
                $table->decimal('qty', 12, 2)->default(0);
                $table->string('reason');
                $table->string('responsible')->nullable();
                $table->string('status')->default('posted');
                $table->unsignedBigInteger('posted_by')->nullable();
                $table->timestamp('posted_at')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('inventory_scraps');
    }
}
