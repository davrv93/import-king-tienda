<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class AddCodeToProducts extends Migration
{
    public function up()
    {
        if (Schema::hasTable('products') && !Schema::hasColumn('products', 'code')) {
            Schema::table('products', function (Blueprint $table) {
                $table->string('code')->nullable()->after('id');
            });
        }

        if (Schema::hasColumn('products', 'code')) {
            DB::table('products')->whereNull('code')->orderBy('id')->each(function ($p) {
                DB::table('products')->where('id', $p->id)->update([
                    'code' => str_pad((string) $p->id, 12, '0', STR_PAD_LEFT),
                ]);
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('products') && Schema::hasColumn('products', 'code')) {
            Schema::table('products', function (Blueprint $table) {
                $table->dropColumn('code');
            });
        }
    }
}
