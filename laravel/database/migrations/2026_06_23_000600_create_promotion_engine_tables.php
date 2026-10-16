<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreatePromotionEngineTables extends Migration
{
    public function up()
    {
        if (Schema::hasTable('sale_promotions')) {
            Schema::table('sale_promotions', function (Blueprint $table) {
                if (! Schema::hasColumn('sale_promotions', 'name')) $table->string('name')->nullable();
                if (! Schema::hasColumn('sale_promotions', 'apply_mode')) $table->string('apply_mode')->default('auto');
                if (! Schema::hasColumn('sale_promotions', 'reward_type')) $table->string('reward_type')->default('percent');
                if (! Schema::hasColumn('sale_promotions', 'scope_type')) $table->string('scope_type')->default('all');
                if (! Schema::hasColumn('sale_promotions', 'product_ids_json')) $table->json('product_ids_json')->nullable();
                if (! Schema::hasColumn('sale_promotions', 'category_ids_json')) $table->json('category_ids_json')->nullable();
                if (! Schema::hasColumn('sale_promotions', 'min_qty')) $table->decimal('min_qty', 10, 2)->default(0);
                if (! Schema::hasColumn('sale_promotions', 'min_amount')) $table->decimal('min_amount', 10, 2)->default(0);
                if (! Schema::hasColumn('sale_promotions', 'buy_qty')) $table->decimal('buy_qty', 10, 2)->nullable();
                if (! Schema::hasColumn('sale_promotions', 'pay_qty')) $table->decimal('pay_qty', 10, 2)->nullable();
                if (! Schema::hasColumn('sale_promotions', 'free_qty')) $table->decimal('free_qty', 10, 2)->nullable();
                if (! Schema::hasColumn('sale_promotions', 'bundle_price')) $table->decimal('bundle_price', 10, 2)->nullable();
                if (! Schema::hasColumn('sale_promotions', 'discount_amount')) $table->decimal('discount_amount', 10, 2)->default(0);
                if (! Schema::hasColumn('sale_promotions', 'max_discount_amount')) $table->decimal('max_discount_amount', 10, 2)->nullable();
                if (! Schema::hasColumn('sale_promotions', 'priority')) $table->integer('priority')->default(10);
                if (! Schema::hasColumn('sale_promotions', 'stackable')) $table->boolean('stackable')->default(false);
                if (! Schema::hasColumn('sale_promotions', 'auto_apply')) $table->boolean('auto_apply')->default(true);
                if (! Schema::hasColumn('sale_promotions', 'requires_loyalty')) $table->boolean('requires_loyalty')->default(false);
                if (! Schema::hasColumn('sale_promotions', 'loyalty_level')) $table->string('loyalty_level')->nullable();
                if (! Schema::hasColumn('sale_promotions', 'points_multiplier')) $table->decimal('points_multiplier', 10, 2)->default(1);
                if (! Schema::hasColumn('sale_promotions', 'notes')) $table->text('notes')->nullable();
            });
        }

        if (Schema::hasTable('sales')) {
            Schema::table('sales', function (Blueprint $table) {
                if (! Schema::hasColumn('sales', 'gross_total')) $table->decimal('gross_total', 10, 2)->default(0);
                if (! Schema::hasColumn('sales', 'discount_total')) $table->decimal('discount_total', 10, 2)->default(0);
                if (! Schema::hasColumn('sales', 'promotion_summary_json')) $table->json('promotion_summary_json')->nullable();
                if (! Schema::hasColumn('sales', 'loyalty_customer_code')) $table->string('loyalty_customer_code')->nullable();
                if (! Schema::hasColumn('sales', 'loyalty_points_earned')) $table->integer('loyalty_points_earned')->default(0);
                if (! Schema::hasColumn('sales', 'loyalty_points_used')) $table->integer('loyalty_points_used')->default(0);
            });
        }

        if (Schema::hasTable('sale_items')) {
            Schema::table('sale_items', function (Blueprint $table) {
                if (! Schema::hasColumn('sale_items', 'gross_total')) $table->decimal('gross_total', 10, 2)->default(0);
                if (! Schema::hasColumn('sale_items', 'discount_amount')) $table->decimal('discount_amount', 10, 2)->default(0);
                if (! Schema::hasColumn('sale_items', 'net_unit_price')) $table->decimal('net_unit_price', 12, 6)->nullable();
                if (! Schema::hasColumn('sale_items', 'promotion_details_json')) $table->json('promotion_details_json')->nullable();
            });
        }

        if (! Schema::hasTable('sale_promotion_applications')) {
            Schema::create('sale_promotion_applications', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('sale_id')->nullable();
                $table->unsignedBigInteger('promotion_id')->nullable();
                $table->string('promotion_code')->nullable();
                $table->string('reward_type')->nullable();
                $table->decimal('discount_amount', 10, 2)->default(0);
                $table->json('details_json')->nullable();
                $table->timestamps();
            });
        }

        if (! Schema::hasTable('customer_loyalty_accounts')) {
            Schema::create('customer_loyalty_accounts', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('customer_document')->unique();
                $table->string('customer_name')->nullable();
                $table->string('level')->default('base');
                $table->integer('points_balance')->default(0);
                $table->integer('points_lifetime')->default(0);
                $table->string('status')->default('activo');
                $table->timestamps();
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('customer_loyalty_accounts');
        Schema::dropIfExists('sale_promotion_applications');
    }
}
