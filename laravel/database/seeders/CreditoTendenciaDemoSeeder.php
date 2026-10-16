<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Datos de demostración para el gráfico de tendencia de cartera
 * (Créditos y cobranzas → panel «Tendencia de cartera»).
 *
 * SOLO para ambientes locales/demo: siembra 6 meses de historia de crédito
 * (créditos otorgados y abonos) para que el gráfico y la lectura de IA tengan
 * algo real que contar. Todo lo sembrado queda marcado con [demo-tendencia]
 * en notes y es idempotente: correrlo de nuevo borra y recrea.
 *
 *   docker exec <backend> php artisan db:seed --class=CreditoTendenciaDemoSeeder
 *
 * La empresa se elige por DEMO_COMPANY_SLUG del entorno; sin eso, la primera.
 */
class CreditoTendenciaDemoSeeder extends Seeder
{
    private const MARCA = '[demo-tendencia]';

    public function run(): void
    {
        $slug = (string) env('DEMO_COMPANY_SLUG', '');
        $companyId = $slug !== ''
            ? DB::table('companies')->where('slug', $slug)->value('id')
            : DB::table('companies')->orderBy('id')->value('id');
        if (! $companyId) {
            $this->command?->warn('No hay empresa para sembrar; nada que hacer.');
            return;
        }

        // Idempotencia: fuera lo sembrado antes (pagos primero por la FK lógica)
        $previos = DB::table('accounts_receivable')->where('company_id', $companyId)
            ->where('notes', 'like', self::MARCA . '%')->pluck('id');
        if ($previos->isNotEmpty()) {
            $ventasPrevias = DB::table('accounts_receivable')->whereIn('id', $previos)
                ->whereNotNull('sale_id')->pluck('sale_id');
            DB::table('receivable_payments')->whereIn('receivable_id', $previos)->delete();
            DB::table('accounts_receivable')->whereIn('id', $previos)->delete();
            if ($ventasPrevias->isNotEmpty()) {
                DB::table('sale_items')->whereIn('sale_id', $ventasPrevias)->delete();
                DB::table('sales')->whereIn('id', $ventasPrevias)->delete();
            }
        }
        // Compat: ventas sembradas por versiones anteriores (serie NV99)
        DB::table('sales')->where('company_id', $companyId)->where('number', 'like', 'NV99-%')->delete();

        // ── Clientes de demo con línea de crédito ─────────────────────────
        $clientes = [
            ['doc' => '45781236', 'nombre' => 'ROSA QUISPE HUAMANI',      'limite' => 800.00],
            ['doc' => '40125987', 'nombre' => 'JORGE LUIS TICONA APAZA',  'limite' => 500.00],
            ['doc' => '47859611', 'nombre' => 'MARIA ELENA CCOPA FLORES', 'limite' => 650.00],
        ];
        $ids = [];
        foreach ($clientes as $c) {
            $id = DB::table('customers')->where('company_id', $companyId)
                ->where('customer_document', $c['doc'])->value('id');
            if (! $id) {
                $fila = [
                    'company_id' => $companyId,
                    'customer_name' => $c['nombre'],
                    'customer_document' => $c['doc'],
                    'credit_limit' => $c['limite'],
                    'created_at' => now(), 'updated_at' => now(),
                ];
                foreach (array_keys($fila) as $col) {
                    if (! Schema::hasColumn('customers', $col)) unset($fila[$col]);
                }
                $id = DB::table('customers')->insertGetId($fila);
            } else {
                DB::table('customers')->where('id', $id)->update(['credit_limit' => $c['limite'], 'updated_at' => now()]);
            }
            $ids[] = $id;
        }

        // ── 6 meses de historia: la cartera crece y la cobranza se atrasa ──
        // [mes atrás, cliente idx, monto crédito, abonos => [mes atrás => monto]]
        $historia = [
            [5, 0, 320.00, [5 => 120.00, 4 => 200.00]],                 // pagado
            [5, 1, 180.00, [4 => 180.00]],                              // pagado
            [4, 0, 250.00, [3 => 100.00]],                              // parcial
            [4, 2, 300.00, [3 => 150.00, 2 => 150.00]],                 // pagado
            [3, 1, 280.00, [2 => 90.00]],                               // parcial
            [3, 2, 220.00, [1 => 110.00]],                              // parcial
            [2, 0, 350.00, [1 => 120.00]],                              // parcial
            [2, 1, 150.00, []],                                         // pendiente
            [1, 2, 310.00, [0 => 80.00]],                               // parcial
            [1, 0, 190.00, []],                                         // pendiente
            [0, 1, 260.00, [0 => 20.00]],                               // parcial: agosto cobra poco
            [0, 2, 140.00, []],                                         // pendiente
        ];

        foreach ($historia as $i => [$mesAtras, $cli, $monto, $abonos]) {
            $emision = now()->startOfMonth()->subMonths($mesAtras)->addDays(3 + ($i * 2) % 18)->setTime(10 + $i % 7, 15);
            $pagado = round(array_sum($abonos), 2);
            $status = $pagado >= $monto ? 'pagado' : ($pagado > 0 ? 'parcial' : 'pendiente');

            // La venta al fiado de la que nace el crédito (serie NV99 propia
            // del seed, para no chocar con la numeración real de NV01).
            $cliente = $clientes[$cli];
            $base = round($monto / 1.18, 2);
            $venta = [
                'company_id' => $companyId,
                'number' => sprintf('NV99-%06d', $i + 1),
                'document_type' => 'nota_venta',
                'customer_name' => $cliente['nombre'],
                'customer_document' => $cliente['doc'],
                'payment_method' => 'fiado',
                'base' => $base,
                'igv' => round($monto - $base, 2),
                'total' => $monto,
                'status' => 'emitido',
                'created_at' => $emision, 'updated_at' => $emision,
            ];
            foreach (array_keys($venta) as $col) {
                if (! Schema::hasColumn('sales', $col)) unset($venta[$col]);
            }
            $saleId = DB::table('sales')->insertGetId($venta);

            // Detalle de productos de la venta: 2 líneas con nombres reales
            // (del catálogo si existe; si no, del botiquín típico) que suman
            // exactamente el total — así el PDF del recordatorio trae ítems.
            if (Schema::hasTable('sale_items')) {
                $catalogo = DB::table('products')->where('company_id', $companyId)
                    ->where('price', '>', 0)->orderBy('id')->limit(30)->pluck('name')->all();
                if (! $catalogo) {
                    $catalogo = ['PARACETAMOL 500MG X 100 TABLETAS', 'AMOXICILINA 500MG X 100 CAPSULAS',
                                 'IBUPROFENO 400MG X 100 TABLETAS', 'LOSARTAN 50MG X 30 COMPRIMIDOS',
                                 'OMEPRAZOL 20MG X 50 CAPSULAS', 'COMPLEJO B X 100 TABLETAS'];
                }
                $n1 = $catalogo[($i * 2) % count($catalogo)];
                $n2 = $catalogo[($i * 2 + 1) % count($catalogo)];
                $m1 = round($monto * 0.6, 2);
                $m2 = round($monto - $m1, 2);
                foreach ([[$n1, 2, $m1], [$n2, 1, $m2]] as [$nom, $qty, $importe]) {
                    $item = [
                        'sale_id' => $saleId,
                        'company_id' => $companyId,
                        'product_name' => $nom,
                        'qty' => $qty,
                        'unit_price' => round($importe / $qty, 2),
                        'total' => $importe,
                        'created_at' => $emision, 'updated_at' => $emision,
                    ];
                    foreach (array_keys($item) as $col) {
                        if (! Schema::hasColumn('sale_items', $col)) unset($item[$col]);
                    }
                    DB::table('sale_items')->insert($item);
                }
            }

            $rid = DB::table('accounts_receivable')->insertGetId([
                'company_id' => $companyId,
                'customer_id' => $ids[$cli],
                'sale_id' => $saleId,
                'amount' => $monto,
                'paid_amount' => min($pagado, $monto),
                'due_date' => $emision->copy()->addDays(30)->toDateString(),
                'status' => $status,
                'notes' => self::MARCA . ' crédito de demostración',
                'created_at' => $emision, 'updated_at' => $emision,
            ]);

            foreach ($abonos as $abonoMesAtras => $abonoMonto) {
                $fechaAbono = now()->startOfMonth()->subMonths($abonoMesAtras)->addDays(8 + ($i * 3) % 16)->setTime(11 + $i % 6, 40);
                if ($fechaAbono->lt($emision)) $fechaAbono = $emision->copy()->addDays(5);
                DB::table('receivable_payments')->insert([
                    'company_id' => $companyId,
                    'receivable_id' => $rid,
                    'cash_session_id' => null,
                    'user_id' => null,
                    'amount' => $abonoMonto,
                    'method' => ['efectivo', 'yape', 'transferencia'][$i % 3],
                    'created_at' => $fechaAbono, 'updated_at' => $fechaAbono,
                ]);
            }
        }

        $this->command?->info('Tendencia de cartera: 12 créditos y sus abonos sembrados para la empresa ' . $companyId . '.');
    }
}
