<?php

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;

/**
 * BoticaLimaSeeder — deja lista la compañía "boticalima", que ya tiene su
 * propio subdominio en DNS (boticalima.pjgfactsalud.com.pe) y su propio
 * bloque en nginx/host-supreme.conf. El slug DEBE ser exactamente
 * "boticalima" para que coincida con el X-Tenant-Slug que fija nginx.
 *
 * IDEMPOTENTE: updateOrInsert / exists-check en cada registro.
 */
class BoticaLimaSeeder extends Seeder
{
    private const SLUG = 'boticalima';

    public function run()
    {
        if (!Schema::hasTable('companies') || !Schema::hasTable('users')) {
            return;
        }

        $now = now();

        $companyId = DB::table('companies')->where('slug', self::SLUG)->value('id');

        if (!$companyId) {
            $companyId = DB::table('companies')->insertGetId([
                'slug'             => self::SLUG,
                'nombre_comercial' => 'Botica Lima',
                'razon_social'     => 'CAPITAL INVERSIONES LIMA S.A.C.',
                'ruc'              => '20612655393',
                'email'            => 'ventas@boticalima.pe',
                'telefono'         => '01-345-6789',
                'direccion'        => 'Av. del Corregidor Nro. 2957, La Molina',
                'ubigeo'           => '150114',
                'distrito'         => 'LA MOLINA',
                'provincia'        => 'LIMA',
                'departamento'     => 'LIMA',
                'accent_color'     => '#0f6e56',
                'plan_id'          => 'ejecutivo',
                'plan_starts_at'   => $now->toDateString(),
                'sunat_mode'       => 'beta',
                'serie_boleta'     => 'B001',
                'serie_factura'    => 'F001',
                'serie_nota_venta' => 'NV01',
                'serie_nc'         => 'BC01',
                'serie_nd'         => 'BD01',
                'serie_guia_remision' => 'T001',
                'is_active'        => true,
                'created_at'       => $now,
                'updated_at'       => $now,
            ]);
        }

        \App\Services\CompanyProvisioningService::provision($companyId);

        DB::table('users')->updateOrInsert(
            ['email' => 'admin@boticalima.test'],
            [
                'name'       => 'Administrador Botica Lima',
                'password'   => Hash::make('PjgFact2026*'),
                'role'       => 'admin',
                'company_id' => $companyId,
                'is_active'  => true,
                'created_at' => $now,
                'updated_at' => $now,
            ]
        );
    }
}
