<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Micro-apps TIPADAS por vertical: el MicroHub de cada empresa muestra solo
 * las apps 'global' + las de SU giro (farmacia no ve producción de
 * lavandería; el café no ve DIGEMID). Backfill honesto de las existentes:
 * lo no listado queda 'global' (comportamiento actual = todos la ven).
 */
class CoreAppsVertical extends Migration
{
    private const MAPA = [
        'farmacia' => ['equivalencias', 'pharma-search', 'digital-prescription'],
        'frigorifico' => ['frigorifico-v2'],
        'lavanderia' => ['lavanderia'],
        'servicio' => ['innomax-pase'],
    ];

    public function up()
    {
        if (! Schema::hasTable('core_apps')) return;
        if (! Schema::hasColumn('core_apps', 'vertical')) {
            Schema::table('core_apps', function (Blueprint $t) {
                $t->string('vertical', 20)->default('global');
            });
        }
        foreach (self::MAPA as $vertical => $slugs) {
            DB::table('core_apps')->whereIn('slug', $slugs)->update(['vertical' => $vertical]);
        }
    }

    public function down()
    {
        if (Schema::hasTable('core_apps') && Schema::hasColumn('core_apps', 'vertical')) {
            Schema::table('core_apps', function (Blueprint $t) {
                $t->dropColumn('vertical');
            });
        }
    }
}
