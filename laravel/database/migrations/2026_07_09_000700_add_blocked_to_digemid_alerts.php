<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up()
    {
        Schema::table('digemid_alerts', function (Blueprint $table) {
            if (! Schema::hasColumn('digemid_alerts', 'blocked')) {
                $table->boolean('blocked')->default(false)->after('status');
            }
        });
    }

    public function down()
    {
        Schema::table('digemid_alerts', function (Blueprint $table) {
            if (Schema::hasColumn('digemid_alerts', 'blocked')) {
                $table->dropColumn('blocked');
            }
        });
    }
};
