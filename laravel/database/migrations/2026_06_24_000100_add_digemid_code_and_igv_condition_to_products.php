<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class AddDigemidCodeAndIgvConditionToProducts extends Migration
{
    public function up()
    {
        Schema::table('products', function (Blueprint $table) {
            if (!Schema::hasColumn('products', 'digemid_code')) {
                $table->string('digemid_code')->nullable()->after('atc_code');
            }
            if (!Schema::hasColumn('products', 'igv_condition')) {
                $table->string('igv_condition')->default('gravado')->after('temperature_max');
            }
        });

        if (Schema::hasColumn('products', 'igv_condition')) {
            DB::table('products')->whereNull('igv_condition')->update(['igv_condition' => 'gravado']);
        }
    }

    public function down()
    {
        Schema::table('products', function (Blueprint $table) {
            if (Schema::hasColumn('products', 'digemid_code')) {
                $table->dropColumn('digemid_code');
            }
            if (Schema::hasColumn('products', 'igv_condition')) {
                $table->dropColumn('igv_condition');
            }
        });
    }
}
