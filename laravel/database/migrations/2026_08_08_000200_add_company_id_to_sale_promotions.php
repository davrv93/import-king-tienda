<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Aísla las promociones por empresa. Aditivo/nullable e idempotente.
 */
class AddCompanyIdToSalePromotions extends Migration
{
    public function up()
    {
        if (Schema::hasTable('sale_promotions') && ! Schema::hasColumn('sale_promotions', 'company_id')) {
            Schema::table('sale_promotions', function (Blueprint $table) {
                $table->unsignedBigInteger('company_id')->nullable()->index();
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('sale_promotions') && Schema::hasColumn('sale_promotions', 'company_id')) {
            Schema::table('sale_promotions', function (Blueprint $table) {
                $table->dropColumn('company_id');
            });
        }
    }
}
