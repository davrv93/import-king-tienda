<?php

namespace Database\Seeders;

use App\Domain\BusinessProfiles\BusinessProfile;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Siembra las categorías de abarrotes/minimarket en las empresas con
 * business_type='market'. 100% no destructivo e idempotente: solo INSERTA
 * las categorías que falten (por nombre + company_id); nunca borra ni
 * modifica categorías ni productos existentes, ni toca empresas farmacia.
 *
 * Uso:
 *   php artisan db:seed --class=MarketCategoriesSeeder
 *
 * No está registrado en DatabaseSeeder a propósito, para que un `db:seed`
 * global jamás lo ejecute por accidente en producción.
 */
class MarketCategoriesSeeder extends Seeder
{
    public function run()
    {
        if (! Schema::hasTable('companies') || ! Schema::hasTable('categories')) {
            $this->command?->warn('Tablas companies/categories no disponibles; nada que sembrar.');
            return;
        }
        if (! Schema::hasColumn('companies', 'business_type')) {
            $this->command?->warn('companies.business_type no existe aún (corre las migraciones primero).');
            return;
        }

        $markets = DB::table('companies')->where('business_type', 'market')->get();
        if ($markets->isEmpty()) {
            $this->command?->info('No hay empresas con business_type=market; nada que sembrar.');
            return;
        }

        $hasCompanyId = Schema::hasColumn('categories', 'company_id');
        foreach ($markets as $company) {
            $profile = BusinessProfile::for($company);
            $created = 0;
            foreach ($profile->defaultCategories() as $name) {
                $exists = DB::table('categories')->where('name', $name)
                    ->when($hasCompanyId, fn ($q) => $q->where('company_id', $company->id))
                    ->exists();
                if ($exists) continue;
                $row = ['name' => $name, 'created_at' => now(), 'updated_at' => now()];
                if ($hasCompanyId) $row['company_id'] = $company->id;
                DB::table('categories')->insert($row);
                $created++;
            }
            $this->command?->info("Empresa {$company->slug}: {$created} categorías market creadas.");
        }
    }
}
