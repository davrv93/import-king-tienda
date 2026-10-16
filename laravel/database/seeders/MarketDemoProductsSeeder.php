<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Productos de PRUEBA para el punto de venta del vertical MARKET.
 *
 * - Solo empresas con business_type='market' (jamás toca farmacias).
 * - Tenant-scoped: todo insert lleva company_id de la empresa.
 * - Idempotente: si el barcode ya existe para esa empresa, lo salta.
 * - Cada producto recibe un lote activo (el POS exige lote) con vencimiento
 *   real para perecibles (FEFO) y lejano para no perecibles.
 *
 * Uso: php artisan db:seed --class=MarketDemoProductsSeeder --force
 */
class MarketDemoProductsSeeder extends Seeder
{
    public function run()
    {
        if (! Schema::hasColumn('companies', 'business_type')) {
            $this->command?->warn('companies.business_type no existe; corre migraciones.');
            return;
        }

        $items = [
            // [nombre, presentación, categoría, barcode, precio, costo, stock, min, díasVence, extras]
            ['Inca Kola 500 mL',                'Botella 500 mL', 'Bebidas',               '7750182000123', 3.50, 2.40, 48, 12, 540, []],
            ['Coca-Cola 1.5 L',                 'Botella 1.5 L',  'Bebidas',               '7750182000345', 6.50, 4.80, 36, 10, 540, []],
            ['Agua San Luis sin gas 625 mL',    'Botella 625 mL', 'Bebidas',               '7750182000456', 2.00, 1.20, 60, 15, 720, []],
            ['Cerveza Pilsen Callao 355 mL',    'Botella 355 mL', 'Licores',               '7750182000567', 5.50, 3.90, 72, 24, 540, ['modes' => [['mode' => 'unidad', 'units' => 1, 'price' => 5.50], ['mode' => 'sixpack', 'units' => 6, 'price' => 30.00]]]],
            ['Arroz Costeño Extra 5 kg',        'Bolsa 5 kg',     'Abarrotes',             '7750182000678', 26.90, 22.50, 25, 6, 720, []],
            ['Aceite Primor Premium 1 L',       'Botella 1 L',    'Abarrotes',             '7750182000789', 12.90, 10.20, 30, 8, 540, []],
            ['Azúcar rubia 1 kg',               'Bolsa 1 kg',     'Abarrotes',             '7750182000890', 4.20, 3.40, 40, 10, 720, []],
            ['Fideo Don Vittorio Spaghetti 490 g', 'Bolsa 490 g', 'Abarrotes',             '7750182000901', 4.50, 3.30, 45, 12, 720, []],
            ['Leche Gloria Evaporada 400 g',    'Lata 400 g',     'Lácteos y huevos',      '7750182001012', 4.80, 3.90, 50, 15, 365, []],
            ['Huevos pardos x30',               'Plancha x30',    'Lácteos y huevos',      '7750182001123', 18.00, 15.00, 20, 5, 30, ['perishable' => true]],
            ['Yogurt Gloria Fresa 1 L',         'Botella 1 L',    'Lácteos y huevos',      '7750182001234', 8.50, 6.80, 24, 6, 25, ['perishable' => true, 'cold' => true]],
            ['Pan de molde Bimbo Grande',       'Bolsa 620 g',    'Panadería',             '7750182001345', 9.20, 7.10, 15, 4, 15, ['perishable' => true]],
            ['Jamonada San Fernando 90 g',      'Sobre 90 g',     'Embutidos y fiambres',  '7750182001456', 3.20, 2.40, 30, 8, 20, ['perishable' => true, 'cold' => true]],
            ['Papel higiénico Elite Dh x4',     'Pack x4',        'Limpieza del hogar',    '7750182001567', 7.50, 5.60, 40, 10, 1080, ['modes' => [['mode' => 'pack', 'units' => 4, 'price' => 7.50]]]],
            ['Detergente Ariel 780 g',          'Bolsa 780 g',    'Limpieza del hogar',    '7750182001678', 12.50, 9.80, 28, 8, 1080, []],
            ['Galleta Casino Chocolate',        'Paquete 43 g',   'Snacks y golosinas',    '7750182001789', 1.20, 0.80, 120, 30, 365, ['modes' => [['mode' => 'unidad', 'units' => 1, 'price' => 1.20], ['mode' => 'sixpack', 'units' => 6, 'price' => 6.50]]]],
        ];

        $markets = DB::table('companies')->where('business_type', 'market')->get();
        if ($markets->isEmpty()) {
            $this->command?->info('No hay empresas market; nada que sembrar.');
            return;
        }

        foreach ($markets as $company) {
            $categories = DB::table('categories')->where('company_id', $company->id)->pluck('id', 'name');
            $created = 0;
            $seq = 1;

            foreach ($items as [$name, $presentation, $categoryName, $barcode, $price, $cost, $stock, $minStock, $expiryDays, $extra]) {
                $exists = DB::table('products')
                    ->where('company_id', $company->id)
                    ->where('barcode', $barcode)
                    ->exists();
                $code = sprintf('MKT-%03d', $seq++);
                if ($exists) continue;

                $expiry = now()->addDays($expiryDays)->toDateString();
                $modes = $extra['modes'] ?? [['mode' => 'unidad', 'units' => 1, 'price' => $price, 'cost' => $cost]];

                $productId = DB::table('products')->insertGetId([
                    'company_id'         => $company->id,
                    'code'               => $code,
                    'name'               => $name,
                    'presentation'       => $presentation,
                    'presentation_modes' => json_encode(array_map(fn ($m) => $m + ['enabled' => true, 'cost' => $m['cost'] ?? 0], $modes)),
                    'category_id'        => $categories[$categoryName] ?? null,
                    'barcode'            => $barcode,
                    'price'              => $price,
                    'cost'               => $cost,
                    'stock'              => $stock,
                    'min_stock'          => $minStock,
                    'status'             => 'activo',
                    'sale'               => 'venta_libre',
                    'condition_sale'     => 'Venta sin receta médica',
                    'igv_condition'      => 'gravado',
                    'controlled'         => false,
                    'prescription_required' => false,
                    'cold_chain'         => ! empty($extra['cold']),
                    'fefo'               => ! empty($extra['perishable']),
                    'expiry'             => $expiry,
                    'location'           => 'Góndola',
                    'country_origin'     => 'Perú',
                    'created_at'         => now(),
                    'updated_at'         => now(),
                ]);

                DB::table('product_lots')->insert([
                    'company_id'     => $company->id,
                    'product_id'     => $productId,
                    'lot'            => sprintf('MKT-L%03d', $seq - 1),
                    'expiry'         => $expiry,
                    'expiry_date'    => $expiry,
                    'stock'          => $stock,
                    'qty'            => $stock,
                    'qty_available'  => $stock,
                    'qty_reserved'   => 0,
                    'min_stock'      => $minStock,
                    'cost'           => $cost,
                    'price'          => $price,
                    'status'         => 'activo',
                    'quality_status' => 'aprobado',
                    'location'       => 'Góndola',
                    'created_at'     => now(),
                    'updated_at'     => now(),
                ]);

                $created++;
            }
            $this->command?->info("Empresa {$company->slug}: {$created} productos de prueba creados.");
        }
    }
}
