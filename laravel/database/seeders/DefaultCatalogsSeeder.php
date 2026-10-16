<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Catálogos base (proveedor genérico + categorías) por empresa. Sin esto,
 * crear un producto da 500 por FK en provider_id/category_id: el frontend
 * asume que siempre existe un proveedor/categoría con id=1 (ver providerId:1
 * / categoryId:1 en ProductCatalogView.jsx y core/shared.jsx). El
 * provisioner ya trae este mismo fix para instancias nuevas ("visto en
 * boticaate", provision.py); este seeder replica el mismo criterio para
 * bases locales/de desarrollo que no pasan por el provisioner. Idempotente
 * y tenant-scoped: no siembra si la empresa ya tiene proveedores/categorías.
 *
 * Uso: php artisan db:seed --class=DefaultCatalogsSeeder --force
 */
class DefaultCatalogsSeeder extends Seeder
{
    private const CATEGORIAS_BASE = ['MEDICAMENTOS', 'GENERICOS', 'PERFUMERIA', 'ABARROTES', 'OTROS'];

    public function run()
    {
        if (! Schema::hasTable('providers') || ! Schema::hasTable('categories')) {
            $this->command?->warn('Faltan las tablas providers/categories.');
            return;
        }

        foreach (DB::table('companies')->get() as $company) {
            $cid = $company->id;
            $now = now();

            $hadProvider = DB::table('providers')->where('company_id', $cid)->exists();
            if (! $hadProvider) {
                DB::table('providers')->insert([
                    'name' => 'PROVEEDOR GENERAL', 'company_id' => $cid,
                    'created_at' => $now, 'updated_at' => $now,
                ]);
            }

            $hadCategory = DB::table('categories')->where('company_id', $cid)->exists();
            if (! $hadCategory) {
                foreach (self::CATEGORIAS_BASE as $cat) {
                    DB::table('categories')->insert([
                        'name' => $cat, 'company_id' => $cid,
                        'created_at' => $now, 'updated_at' => $now,
                    ]);
                }
            }

            if (! $hadProvider || ! $hadCategory) {
                $this->command?->info("Empresa {$company->slug}: catálogos base listos (proveedor " . ($hadProvider ? 'ya existía' : 'creado') . ', categorías ' . ($hadCategory ? 'ya existían' : 'creadas') . ').');
            }
        }
    }
}
