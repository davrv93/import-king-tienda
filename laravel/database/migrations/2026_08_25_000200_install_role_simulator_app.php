<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Instala el Simulador de Roles en las empresas existentes.
 *
 * Se instala ACTIVA: es una herramienta de administración, ya está gateada por
 * role:admin en el backend, y su utilidad es precisamente que el dueño la
 * encuentre sin tener que ir a buscarla al catálogo.
 */
class InstallRoleSimulatorApp extends Migration
{
    private const SLUG = 'role-simulator';

    public function up()
    {
        if (! Schema::hasTable('core_apps') || ! Schema::hasTable('core_app_installations')) return;

        $app = DB::table('core_apps')->where('slug', self::SLUG)->first();
        if (! $app) return;   // el catálogo lo siembra MicroHubCatalogSeeder

        foreach (DB::table('companies')->pluck('id') as $cid) {
            $ya = DB::table('core_app_installations')
                ->where('company_id', $cid)->where('app_slug', self::SLUG)->exists();
            if ($ya) continue;

            DB::table('core_app_installations')->insert([
                'company_id' => $cid,
                'app_id' => $app->id,
                'app_slug' => self::SLUG,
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
        DB::table('core_app_installations')->where('app_slug', self::SLUG)->delete();
    }
}
