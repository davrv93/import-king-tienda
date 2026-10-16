<?php

namespace App\Services;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Se ejecuta una vez, justo después de crear una compañía desde SuperAdmin.
 * Deja lista la data mínima sin la que el módulo de botica no funciona:
 * categorías y proveedores base para poder cargar productos. Todo scoped
 * por company_id e idempotente (correr esto dos veces no duplica nada).
 */
class CompanyProvisioningService
{
    private const CATEGORIES = [
        'Analgésicos', 'Antibióticos', 'Antihistamínicos', 'Vitaminas y Suplementos',
        'Antiinflamatorios', 'Antihipertensivos', 'Antidiabéticos', 'Gastrointestinales',
    ];

    private const PROVIDERS = [
        'DECO S.A.C.', 'Albis S.A.', 'Perufarma S.A.',
    ];

    public static function provision(int $companyId): void
    {
        $now = now();

        if (Schema::hasTable('categories')) {
            foreach (self::CATEGORIES as $name) {
                DB::table('categories')->updateOrInsert(
                    ['company_id' => $companyId, 'name' => $name],
                    ['created_at' => $now, 'updated_at' => $now]
                );
            }
        }

        if (Schema::hasTable('providers')) {
            foreach (self::PROVIDERS as $name) {
                DB::table('providers')->updateOrInsert(
                    ['company_id' => $companyId, 'name' => $name],
                    ['created_at' => $now, 'updated_at' => $now]
                );
            }
        }

        // Carpeta/prefijo de archivos en MinIO (certificados SUNAT, etc.)
        $company = DB::table('companies')->where('id', $companyId)->first();
        if ($company) {
            MinIOService::createCompanyBucket($companyId, $company->nombre_comercial);
        }
    }
}
