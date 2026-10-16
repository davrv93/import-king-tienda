<?php

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;

/**
 * MinimalDemoSeeder — lo mínimo para poder entrar al sistema y probarlo:
 * un usuario admin de la compañía por defecto (pjg, id=1) y un catálogo
 * corto de productos con sus categorías/proveedores. Nada de ventas,
 * compras, cajas ni farmacias adicionales — eso vive en FiveFarmaciasSeeder
 * y DemoDataSeeder, que ya no corren automáticamente.
 *
 * IDEMPOTENTE: updateOrInsert / exists-check en cada registro.
 */
class MinimalDemoSeeder extends Seeder
{
    private $now;
    private $companyId = 1;

    public function run()
    {
        if (!Schema::hasTable('companies') || !Schema::hasTable('users')) {
            return;
        }

        $this->now = now();
        $this->seedAdminUser();

        if (Schema::hasTable('products') && Schema::hasTable('categories') && Schema::hasTable('providers')) {
            $this->seedProviders();
            $this->seedCategories();
            $this->seedProducts();
        }
    }

    private function seedAdminUser(): void
    {
        DB::table('users')->updateOrInsert(
            ['email' => 'admin@pjg.test'],
            [
                'name'       => 'Administrador PJG',
                'password'   => Hash::make('PjgFact2026*'),
                'role'       => 'admin',
                'company_id' => $this->companyId,
                'is_active'  => true,
                'created_at' => $this->now,
                'updated_at' => $this->now,
            ]
        );
    }

    private function seedProviders(): void
    {
        $names = ['DECO S.A.C.', 'Albis S.A.', 'Perufarma S.A.'];
        foreach ($names as $name) {
            DB::table('providers')->updateOrInsert(
                ['name' => $name, 'company_id' => $this->companyId],
                ['created_at' => $this->now, 'updated_at' => $this->now]
            );
        }
    }

    private function seedCategories(): void
    {
        $cats = ['Analgésicos', 'Antibióticos', 'Antihistamínicos', 'Vitaminas y Suplementos'];
        foreach ($cats as $c) {
            DB::table('categories')->updateOrInsert(
                ['name' => $c, 'company_id' => $this->companyId],
                ['created_at' => $this->now, 'updated_at' => $this->now]
            );
        }
    }

    private function seedProducts(): void
    {
        $catId  = fn($n) => DB::table('categories')->where('name', $n)->where('company_id', $this->companyId)->value('id');
        $provId = fn($n) => DB::table('providers')->where('name', $n)->where('company_id', $this->companyId)->value('id');

        $products = [
            ['name' => 'Paracetamol 500mg Tabletas', 'presentation' => 'Tabletas x 100', 'price' => 0.30, 'cost' => 0.12, 'category' => 'Analgésicos', 'provider' => 'DECO S.A.C.'],
            ['name' => 'Ibuprofeno 400mg Tabletas', 'presentation' => 'Tabletas x 100', 'price' => 0.50, 'cost' => 0.20, 'category' => 'Analgésicos', 'provider' => 'Albis S.A.'],
            ['name' => 'Amoxicilina 500mg Cápsulas', 'presentation' => 'Cápsulas x 21', 'price' => 0.85, 'cost' => 0.35, 'category' => 'Antibióticos', 'provider' => 'Perufarma S.A.'],
            ['name' => 'Azitromicina 500mg Tabletas', 'presentation' => 'Tabletas x 3', 'price' => 3.20, 'cost' => 1.50, 'category' => 'Antibióticos', 'provider' => 'DECO S.A.C.'],
            ['name' => 'Loratadina 10mg Tabletas', 'presentation' => 'Tabletas x 10', 'price' => 0.70, 'cost' => 0.25, 'category' => 'Antihistamínicos', 'provider' => 'Albis S.A.'],
            ['name' => 'Cetirizina 10mg Tabletas', 'presentation' => 'Tabletas x 10', 'price' => 0.65, 'cost' => 0.22, 'category' => 'Antihistamínicos', 'provider' => 'Perufarma S.A.'],
            ['name' => 'Vitamina C 1000mg Efervescente', 'presentation' => 'Tabletas x 10', 'price' => 1.50, 'cost' => 0.60, 'category' => 'Vitaminas y Suplementos', 'provider' => 'DECO S.A.C.'],
            ['name' => 'Complejo B Tabletas', 'presentation' => 'Tabletas x 30', 'price' => 0.60, 'cost' => 0.22, 'category' => 'Vitaminas y Suplementos', 'provider' => 'Albis S.A.'],
        ];

        foreach ($products as $p) {
            $exists = DB::table('products')
                ->where('name', $p['name'])
                ->where('company_id', $this->companyId)
                ->exists();

            if (!$exists) {
                DB::table('products')->insert([
                    'name'         => $p['name'],
                    'presentation' => $p['presentation'],
                    'price'        => $p['price'],
                    'cost'         => $p['cost'],
                    'stock'        => 50,
                    'status'       => 'ok',
                    'sale'         => 'venta_libre',
                    'fefo'         => true,
                    'category_id'  => $catId($p['category']),
                    'provider_id'  => $provId($p['provider']),
                    'company_id'   => $this->companyId,
                    'created_at'   => $this->now,
                    'updated_at'   => $this->now,
                ]);
            }
        }
    }
}
