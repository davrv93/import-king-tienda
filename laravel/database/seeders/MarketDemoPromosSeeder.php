<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Promos demo de tienda para empresas MARKET, sobre el PromotionEngine
 * existente: 2x1 en galletas (buy_x_pay_y) y six-pack de cerveza a precio
 * de pack (bundle_price). Idempotente por code + company; no toca farmacias.
 *
 * Uso: php artisan db:seed --class=MarketDemoPromosSeeder --force
 */
class MarketDemoPromosSeeder extends Seeder
{
    public function run()
    {
        if (! Schema::hasTable('sale_promotions')) {
            $this->command?->warn('Tabla sale_promotions no existe.');
            return;
        }
        $hasCompany = Schema::hasColumn('sale_promotions', 'company_id');

        foreach (DB::table('companies')->where('business_type', 'market')->get() as $company) {
            $galletas = DB::table('products')->where('company_id', $company->id)->where('barcode', '7750182001789')->value('id');
            $cerveza  = DB::table('products')->where('company_id', $company->id)->where('barcode', '7750182000567')->value('id');
            $cervezaPrice = (float) DB::table('products')->where('id', $cerveza)->value('price');

            $promos = array_filter([
                $galletas ? [
                    'code' => '2X1-GALLETAS', 'name' => '2x1 Galletas Casino',
                    'description' => 'Lleva 2 galletas Casino y paga 1',
                    'type' => 'promotion', 'reward_type' => 'buy_x_pay_y',
                    'scope_type' => 'product', 'product_ids_json' => json_encode([$galletas]),
                    'buy_qty' => 2, 'pay_qty' => 1,
                ] : null,
                ($cerveza && $cervezaPrice > 0) ? [
                    'code' => 'SIXPACK-PILSEN', 'name' => 'Six-pack Pilsen a precio de pack',
                    'description' => 'Lleva 6 Pilsen a precio especial de pack',
                    'type' => 'promotion', 'reward_type' => 'bundle_price',
                    'scope_type' => 'product', 'product_ids_json' => json_encode([$cerveza]),
                    'buy_qty' => 6, 'bundle_price' => round($cervezaPrice * 6 * 0.91, 2),
                ] : null,
            ]);

            $created = 0;
            foreach ($promos as $promo) {
                $exists = DB::table('sale_promotions')->where('code', $promo['code'])
                    ->when($hasCompany, fn ($q) => $q->where('company_id', $company->id))
                    ->exists();
                if ($exists) continue;
                $row = $promo + [
                    'status' => 'activo', 'apply_mode' => 'auto', 'auto_apply' => true,
                    'priority' => 10, 'stackable' => false,
                    'created_at' => now(), 'updated_at' => now(),
                ];
                if ($hasCompany) $row['company_id'] = $company->id;
                // Solo columnas que existan (esquema defensivo del proyecto)
                $row = array_filter($row, fn ($v, $k) => Schema::hasColumn('sale_promotions', $k), ARRAY_FILTER_USE_BOTH);
                DB::table('sale_promotions')->insert($row);
                $created++;
            }
            $this->command?->info("Empresa {$company->slug}: {$created} promos demo creadas.");
        }
    }
}
