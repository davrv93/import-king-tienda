<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class AddLoginStyleAnimationToCompanies extends Migration
{
    public function up()
    {
        if (Schema::hasTable('companies')) {
            Schema::table('companies', function (Blueprint $table) {
                if (!Schema::hasColumn('companies', 'login_style')) {
                    $table->string('login_style', 20)->default('left')->after('login_bg_image');
                }
                if (!Schema::hasColumn('companies', 'login_animation')) {
                    $table->string('login_animation', 20)->default('particles')->after('login_style');
                }
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('companies')) {
            Schema::table('companies', function (Blueprint $table) {
                if (Schema::hasColumn('companies', 'login_animation')) $table->dropColumn('login_animation');
                if (Schema::hasColumn('companies', 'login_style')) $table->dropColumn('login_style');
            });
        }
    }
}
