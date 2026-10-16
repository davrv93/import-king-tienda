<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// El pago dividido pasa a ser una app instalable del MicroHub, para que cada
// empresa decida si su mostrador la usa.
//
// Se instala ACTIVA en las empresas que ya existen: la capacidad ya estaba
// disponible para todas, y gatearla sin instalarla sería quitarles algo que
// hoy funciona. Quien no la quiera, la pausa desde Aplicaciones.
class InstallSplitPaymentApp extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('core_apps') || ! Schema::hasTable('core_app_installations')) return;

        $app = DB::table('core_apps')->where('slug', 'split-payment')->first();
        if (! $app) return;   // el catálogo lo siembra MicroHubCatalogSeeder

        foreach (DB::table('companies')->pluck('id') as $cid) {
            $ya = DB::table('core_app_installations')
                ->where('company_id', $cid)->where('app_slug', 'split-payment')->exists();
            if ($ya) continue;

            DB::table('core_app_installations')->insert([
                'company_id' => $cid,
                'app_id' => $app->id,
                'app_slug' => 'split-payment',
                'version' => $app->version ?? '1.0.0',
                'status' => 'active',
                'installed_at' => now(),
                'activated_at' => now(),
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        }
    }

    public function down()
    {
        if (! Schema::hasTable('core_app_installations')) return;
        DB::table('core_app_installations')->where('app_slug', 'split-payment')->delete();
    }
}
