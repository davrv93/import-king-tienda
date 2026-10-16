<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\DB;

class AddCompanyIdToSalesAndPurchases extends Migration
{
    public function up()
    {
        $hasCompanies = Schema::hasTable('companies');

        // Agregar company_id a sales si no existe
        if (Schema::hasTable('sales') && !Schema::hasColumn('sales', 'company_id')) {
            Schema::table('sales', function (Blueprint $table) {
                $table->unsignedBigInteger('company_id')->default(1)->after('id');
                $table->index('company_id');
            });
            if ($hasCompanies) {
                Schema::table('sales', function (Blueprint $table) {
                    $table->foreign('company_id')->references('id')->on('companies')->onDelete('restrict');
                });
            }
        }

        // Agregar company_id a purchase_orders si no existe
        if (Schema::hasTable('purchase_orders') && !Schema::hasColumn('purchase_orders', 'company_id')) {
            Schema::table('purchase_orders', function (Blueprint $table) {
                $table->unsignedBigInteger('company_id')->default(1)->after('id');
                $table->index('company_id');
            });
            if ($hasCompanies) {
                Schema::table('purchase_orders', function (Blueprint $table) {
                    $table->foreign('company_id')->references('id')->on('companies')->onDelete('restrict');
                });
            }
        }

        // Establecer company_id=1 para todos los registros que tenga NULL
        if (Schema::hasTable('sales')) {
            DB::table('sales')->whereNull('company_id')->update(['company_id' => 1]);
        }

        if (Schema::hasTable('purchase_orders')) {
            DB::table('purchase_orders')->whereNull('company_id')->update(['company_id' => 1]);
        }
    }

    public function down()
    {
        if (Schema::hasTable('sales') && Schema::hasColumn('sales', 'company_id')) {
            Schema::table('sales', function (Blueprint $table) {
                $table->dropForeign(['company_id']);
                $table->dropIndex(['company_id']);
                $table->dropColumn('company_id');
            });
        }

        if (Schema::hasTable('purchase_orders') && Schema::hasColumn('purchase_orders', 'company_id')) {
            Schema::table('purchase_orders', function (Blueprint $table) {
                $table->dropForeign(['company_id']);
                $table->dropIndex(['company_id']);
                $table->dropColumn('company_id');
            });
        }
    }
}
