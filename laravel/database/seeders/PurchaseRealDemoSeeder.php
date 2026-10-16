<?php
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class PurchaseRealDemoSeeder extends Seeder
{
    public function run()
    {
        if (! Schema::hasTable('providers') || ! Schema::hasTable('products')) { return; }
        $now = now();
        $providerIds = DB::table('providers')->orderBy('id')->pluck('id')->all();
        $products = DB::table('products')->orderBy('id')->limit(12)->get();
        if (! count($providerIds) || ! $products->count()) { return; }

        if (Schema::hasTable('supplier_price_lists')) {
            foreach ($products as $idx => $product) {
                foreach (array_slice($providerIds, 0, min(3, count($providerIds))) as $j => $providerId) {
                    $provider = DB::table('providers')->where('id', $providerId)->first();
                    $price = max(0.10, (float) $product->cost * (1 + ($j * 0.04)));
                    DB::table('supplier_price_lists')->updateOrInsert(
                        ['provider_id' => $providerId, 'product_id' => $product->id, 'supplier_sku' => 'SEED-' . $providerId . '-' . $product->id],
                        [
                            'supplier_barcode' => $product->barcode,
                            'variant' => $product->presentation ?: 'Presentación estándar',
                            'min_qty' => $j === 0 ? 1 : (($j + 1) * 12),
                            'price' => round($price, 2),
                            'volume_discount' => $j === 2 ? '5% desde 3 cajas' : ($j === 1 ? '2% desde 24 unidades' : 'Sin descuento'),
                            'lead_time_days' => $provider ? (int) $provider->delivery_days : 3,
                            'payment_terms' => $provider ? $provider->payment_terms : 'Contado',
                            'valid_from' => date('Y-m-d'),
                            'valid_until' => date('Y-m-d', strtotime('+6 months')),
                            'status' => 'vigente',
                            'created_at' => $now,
                            'updated_at' => $now,
                        ]
                    );
                }
            }
        }

        if (Schema::hasTable('reordering_rules')) {
            foreach ($products as $product) {
                DB::table('reordering_rules')->updateOrInsert(
                    ['product_id' => $product->id],
                    [
                        'min_qty' => isset($product->min_stock) ? (float) $product->min_stock : 10,
                        'max_qty' => max(40, ((float) (isset($product->min_stock) ? $product->min_stock : 10)) * 4),
                        'multiple_qty' => 10,
                        'preferred_provider_id' => $product->provider_id ?: $providerIds[0],
                        'route' => 'compra',
                        'active' => true,
                        'created_at' => $now,
                        'updated_at' => $now,
                    ]
                );
            }
        }

        if (Schema::hasTable('purchase_rfqs') && Schema::hasTable('purchase_rfq_items')) {
            $rfqCode = 'RFQ-SEED-0001';
            $providerId = $providerIds[0];
            $rfqId = DB::table('purchase_rfqs')->where('code', $rfqCode)->value('id');
            if (! $rfqId) {
                $rfqId = DB::table('purchase_rfqs')->insertGetId([
                    'provider_id' => $providerId,
                    'code' => $rfqCode,
                    'title' => 'RFQ seed: reposición medicamentos críticos',
                    'status' => 'enviada',
                    'sent_at' => now(),
                    'valid_until' => date('Y-m-d', strtotime('+10 days')),
                    'total' => 0,
                    'lead_time_days' => (int) DB::table('providers')->where('id', $providerId)->value('delivery_days'),
                    'payment_terms' => DB::table('providers')->where('id', $providerId)->value('payment_terms'),
                    'email_to' => DB::table('providers')->where('id', $providerId)->value('contact_email'),
                    'notes' => 'Seed backend. No es mock frontend; se consume desde API.',
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);
            }
            $total = 0;
            foreach ($products->take(2) as $product) {
                $qty = $product->stock <= ($product->min_stock ?: 10) ? 40 : 20;
                $price = (float) $product->cost;
                $total += $qty * $price;
                DB::table('purchase_rfq_items')->updateOrInsert(
                    ['rfq_id' => $rfqId, 'product_id' => $product->id],
                    ['qty' => $qty, 'target_price' => $price, 'quoted_price' => $price, 'supplier_sku' => 'SEED-' . $providerId . '-' . $product->id, 'delivery_days' => 2, 'created_at' => $now, 'updated_at' => $now]
                );
            }
            DB::table('purchase_rfqs')->where('id', $rfqId)->update(['total' => $total, 'updated_at' => $now]);
        }

        if (Schema::hasTable('purchase_orders') && Schema::hasTable('purchase_order_items')) {
            $poCode = 'PO-SEED-0001';
            $poId = DB::table('purchase_orders')->where('code', $poCode)->value('id');
            $providerId = $providerIds[0];
            if (! $poId) {
                $poId = DB::table('purchase_orders')->insertGetId([
                    'provider_id' => $providerId,
                    'user_id' => DB::table('users')->where('email', 'admin@botica.test')->value('id'),
                    'code' => $poCode,
                    'invoice' => null,
                    'date' => date('Y-m-d'),
                    'status' => 'orden_compra',
                    'total' => 0,
                    'billing_policy' => 'received_qty',
                    'lead_time_days' => 2,
                    'payment_terms' => DB::table('providers')->where('id', $providerId)->value('payment_terms'),
                    'dropshipping' => false,
                    'notes' => 'Orden seed consumida desde API.',
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);
            }
            $total = 0;
            foreach ($products->take(2) as $product) {
                $qty = 10;
                $cost = (float) $product->cost;
                $total += $qty * $cost;
                DB::table('purchase_order_items')->updateOrInsert(
                    ['purchase_order_id' => $poId, 'product_id' => $product->id],
                    ['qty' => $qty, 'cost' => $cost, 'status' => 'pendiente', 'created_at' => $now, 'updated_at' => $now]
                );
            }
            DB::table('purchase_orders')->where('id', $poId)->update(['total' => $total, 'updated_at' => $now]);
        }

        if (Schema::hasTable('purchase_tenders')) {
            DB::table('purchase_tenders')->updateOrInsert(['code' => 'LCT-SEED-0001'], [
                'title' => 'Licitación seed: alta rotación trimestral',
                'status' => 'abierta',
                'closing_date' => date('Y-m-d', strtotime('+15 days')),
                'criteria_json' => json_encode(['precio'=>45,'entrega'=>30,'calidad'=>25]),
                'offers_json' => json_encode([]),
                'notes' => 'Seed API. Convertir a flujo real cuando exista endpoint CRUD de licitaciones.',
                'created_at' => $now,
                'updated_at' => $now,
            ]);
        }
    }
}
