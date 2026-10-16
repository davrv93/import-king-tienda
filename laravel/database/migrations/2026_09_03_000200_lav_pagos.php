<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * P0 lavandería: TOTAL / PAGADO / SALDO como ciudadanos de primera.
 * `pagado` acumula adelantos y cobros parciales; el saldo se deriva.
 */
class LavPagos extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('lav_lotes') || Schema::hasColumn('lav_lotes', 'pagado')) return;
        Schema::table('lav_lotes', function (Blueprint $t) {
            $t->decimal('pagado', 10, 2)->default(0)->after('total');
        });
    }

    public function down()
    {
        if (Schema::hasTable('lav_lotes') && Schema::hasColumn('lav_lotes', 'pagado')) {
            Schema::table('lav_lotes', function (Blueprint $t) { $t->dropColumn('pagado'); });
        }
    }
}
