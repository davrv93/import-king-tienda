<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class AddStagingCompanyId extends Migration
{
    public function up()
    {
        if (Schema::hasTable('companies') && !Schema::hasColumn('companies', 'staging_company_id')) {
            Schema::table('companies', function (Blueprint $table) {
                $table->unsignedBigInteger('staging_company_id')->nullable()->after('domain_alias');
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('companies') && Schema::hasColumn('companies', 'staging_company_id')) {
            Schema::table('companies', function (Blueprint $table) {
                $table->dropColumn('staging_company_id');
            });
        }
    }
}
