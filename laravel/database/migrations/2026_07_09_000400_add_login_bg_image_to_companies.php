<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class AddLoginBgImageToCompanies extends Migration
{
    public function up()
    {
        if (Schema::hasTable('companies') && !Schema::hasColumn('companies', 'login_bg_image')) {
            Schema::table('companies', function (Blueprint $table) {
                $table->longText('login_bg_image')->nullable()->after('logo_data');
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('companies') && Schema::hasColumn('companies', 'login_bg_image')) {
            Schema::table('companies', function (Blueprint $table) {
                $table->dropColumn('login_bg_image');
            });
        }
    }
}
