<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;

/**
 * Empresa DEMO de rubro FRIGORÍFICO ("Frío Sur") — carnes, aves y pescados
 * vendidos por kilo, con cadena de frío, lotes y trazabilidad sanitaria.
 * Idempotente por slug. La UI frigorífico se activa sola por business_type
 * (override de vertical en runtime); no requiere build dedicado.
 *
 *   php artisan db:seed --class=Database\\Seeders\\FrigorificoDemoSeeder --force
 */
class FrigorificoDemoSeeder extends Seeder
{
    private const SLUG = 'frigorifico';

    public function run()
    {
        $now = now();

        // ── Empresa ───────────────────────────────────────────────────────────
        $company = DB::table('companies')->where('slug', self::SLUG)->first();
        $companyData = [
            'slug'             => self::SLUG,
            'nombre_comercial' => 'Frío Sur',
            'razon_social'     => 'FRIGORIFICO FRIO SUR S.A.C.',
            'ruc'              => '20609988771',
            'business_type'    => 'frigorifico',
            'is_active'        => true,
            'telefono'         => '01 555 3344',
            'email'            => 'ventas@friosur.test',
            'direccion'        => 'Av. Defensores del Morro 1200, Chorrillos',
            'distrito'         => 'Chorrillos', 'provincia' => 'Lima', 'departamento' => 'Lima',
            'serie_boleta'     => 'B001', 'serie_factura' => 'F001', 'serie_nota_venta' => 'NV01',
            'updated_at'       => $now,
        ];
        if ($company) {
            DB::table('companies')->where('id', $company->id)->update($companyData);
            $companyId = $company->id;
        } else {
            $companyId = DB::table('companies')->insertGetId($companyData + ['created_at' => $now]);
        }

        // ── Usuario admin ─────────────────────────────────────────────────────
        // ── Series de comprobantes ────────────────────────────────────────
        // Sin esto el POS de esta empresa no puede emitir NADA: la lista de
        // series se filtra por company_id (DocumentSeriesController), así que
        // las series de la empresa 1 no le sirven y el POS responde
        // "no existe una serie válida" (detectado el 23/08/2026).
        if (Schema::hasTable('document_series')) {
            $series = [
                ['boleta',        'B001', '03'],
                ['factura',       'F001', '01'],
                ['nota_venta',    'NV01', 'NV'],
                ['nota_credito',  'BC01', '07'],
                ['nota_debito',   'BD01', '08'],
                ['guia_remision', 'T001', '09'],
            ];
            foreach ($series as [$tipo, $serie, $sunat]) {
                $existe = DB::table('document_series')
                    ->where('company_id', $companyId)->where('document_type', $tipo)->exists();
                if ($existe) continue;
                DB::table('document_series')->insert([
                    'company_id'    => $companyId,
                    'company_ruc'   => $companyData['ruc'],
                    'company_name'  => $companyData['nombre_comercial'],
                    'document_type' => $tipo,
                    'sunat_code'    => $sunat,
                    'series'        => $serie,
                    'next_number'   => 1,
                    'padding'       => 6,
                    'is_default'    => true,
                    'active'        => true,
                    'created_at'    => $now, 'updated_at' => $now,
                ]);
            }
        }

        $userCols = ['name' => 'Administrador Frío Sur', 'email' => 'admin@friosur.test',
                     'password' => Hash::make('PjgFact2026*'), 'company_id' => $companyId, 'updated_at' => $now];
        if (Schema::hasColumn('users', 'role')) $userCols['role'] = 'admin';
        if (Schema::hasColumn('users', 'is_active')) $userCols['is_active'] = true;
        $u = DB::table('users')->where('email', 'admin@friosur.test')->first();
        if ($u) DB::table('users')->where('id', $u->id)->update($userCols);
        else DB::table('users')->insert($userCols + ['created_at' => $now]);

        // ── Categorías ────────────────────────────────────────────────────────
        $catNames = ['Carnes rojas', 'Aves', 'Pescados y mariscos', 'Embutidos y fiambres',
                     'Congelados', 'Menudencias', 'Procesados cárnicos', 'Hielo e insumos'];
        $catId = [];
        foreach ($catNames as $name) {
            $row = DB::table('categories')->where('company_id', $companyId)->where('name', $name)->first();
            $catId[$name] = $row ? $row->id
                : DB::table('categories')->insertGetId(['name' => $name, 'company_id' => $companyId, 'created_at' => $now, 'updated_at' => $now]);
        }

        // ── Productos (precio POR KILO) ───────────────────────────────────────
        // [nombre, categoría, precio/kg, costo/kg, tmin, tmax, sanidad, vida útil días, merma%]
        $F = -22; $R = 0; // congelado / refrigerado (min); max +4 refrig, -18 congelado
        $prods = [
            ['Lomo fino de res',            'Carnes rojas', 38.0, 30.0,  0,  4, 'SENASA', 5,  2.0],
            ['Bistec de res',               'Carnes rojas', 28.0, 22.0,  0,  4, 'SENASA', 5,  2.5],
            ['Carne molida de res',         'Carnes rojas', 22.0, 17.0,  0,  4, 'SENASA', 3,  3.0],
            ['Asado de tira',               'Carnes rojas', 25.0, 19.0,  0,  4, 'SENASA', 5,  2.0],
            ['Pollo entero',                'Aves',          9.5,  7.5,  0,  4, 'SENASA', 4,  1.5],
            ['Pechuga de pollo',            'Aves',         13.0, 10.0,  0,  4, 'SENASA', 4,  2.0],
            ['Pierna de pollo',             'Aves',         11.0,  8.5,  0,  4, 'SENASA', 4,  2.0],
            ['Alitas de pollo',             'Aves',         12.0,  9.0,  0,  4, 'SENASA', 4,  2.0],
            ['Filete de merluza congelado', 'Pescados y mariscos', 16.0, 12.0, -22, -18, 'SANIPES', 180, 6.0],
            ['Jurel entero',                'Pescados y mariscos',  9.0,  6.5,  0,  3, 'SANIPES',   2, 4.0],
            ['Trucha fresca',               'Pescados y mariscos', 22.0, 17.0,  0,  3, 'SANIPES',   3, 3.5],
            ['Langostino congelado',        'Pescados y mariscos', 35.0, 27.0, -22, -18, 'SANIPES', 180, 8.0],
            ['Jamón inglés',                'Embutidos y fiambres', 26.0, 20.0,  0,  4, 'DIGESA',  20, 1.0],
            ['Hot dog de pollo',            'Embutidos y fiambres', 14.0, 10.0,  0,  4, 'DIGESA',  30, 1.0],
            ['Nuggets de pollo congelados', 'Congelados',           16.0, 12.0, -22, -18, 'DIGESA', 365, 1.0],
            ['Hielo en escamas 5 kg',       'Hielo e insumos',       6.0,  3.0, -22, -18, 'DIGESA', 365, 0.0],
        ];

        $hasCol = fn ($c) => Schema::hasColumn('products', $c);
        $i = 0;
        foreach ($prods as [$name, $cat, $price, $cost, $tmin, $tmax, $san, $shelf, $merma]) {
            $i++;
            $data = [
                'name' => $name, 'company_id' => $companyId, 'category_id' => $catId[$cat] ?? null,
                'price' => $price, 'cost' => $cost, 'updated_at' => $now,
            ];
            if ($hasCol('status'))            $data['status'] = 'activo';
            if ($hasCol('sale'))              $data['sale'] = 'venta_libre';
            if ($hasCol('cold_chain'))        $data['cold_chain'] = true;
            if ($hasCol('fefo'))              $data['fefo'] = true;
            if ($hasCol('temperature_min'))   $data['temperature_min'] = $tmin;
            if ($hasCol('temperature_max'))   $data['temperature_max'] = $tmax;
            if ($hasCol('storage_condition')) $data['storage_condition'] = $tmax <= -18 ? 'Congelado' : 'Refrigerado';
            if ($hasCol('presentation'))      $data['presentation'] = 'Por kilo';
            if ($hasCol('barcode'))           $data['barcode'] = '277' . str_pad((string) $i, 10, '0', STR_PAD_LEFT);
            if ($hasCol('code'))              $data['code'] = 'FS-' . str_pad((string) $i, 3, '0', STR_PAD_LEFT);
            if ($hasCol('shelf_life_days'))   $data['shelf_life_days'] = $shelf;
            if ($hasCol('sanitary_category')) $data['sanitary_category'] = $san;
            if ($hasCol('merma_factor'))      $data['merma_factor'] = $merma;

            $row = DB::table('products')->where('company_id', $companyId)->where('name', $name)->first();
            $productId = $row ? tap($row->id, fn ($id) => DB::table('products')->where('id', $id)->update($data))
                              : DB::table('products')->insertGetId($data + ['created_at' => $now]);

            $this->seedLot($productId, $companyId, $i, $tmin, $tmax, $san, $shelf, $now, $cost, $price);
        }

        // Espeja el stock de products = suma de lotes.
        $this->syncStock($companyId);

        $this->seedPresupuesto($companyId, $now);

        $this->command?->info("Frigorífico demo 'Frío Sur' sembrado (empresa #{$companyId}, " . count($prods) . ' productos por kilo).');
    }

    /**
     * Presupuesto mensual por línea, separado en costo de ventas y gasto
     * operativo, más el gasto real imputado a cada una.
     *
     * Los montos NO son cifras traídas de la nada: se derivan de las ventas que
     * el propio demo tiene en cada mes, con la estructura de margen que sale de
     * costear esas ventas por lote (~27% bruto). Así el estado de resultados
     * cuenta una historia coherente con los datos que existen.
     */
    private function seedPresupuesto($companyId, $now)
    {
        if (! Schema::hasTable('expense_budgets') || ! Schema::hasTable('expense_entries')) return;

        // [línea, tipo, naturaleza, % de la venta del mes, desvío del real]
        $plan = [
            ['Compra de carne y pollo',    'variable', 'costo_venta',     0.620,  0.03],
            ['Empaques y bolsas al vacío', 'variable', 'costo_venta',     0.045, -0.08],
            ['Hielo y refrigerantes',      'variable', 'costo_venta',     0.035,  0.12],
            ['Alquiler del local',         'fijo',     'gasto_operativo', 0.080,  0.00],
            ['Planilla',                   'fijo',     'gasto_operativo', 0.070,  0.04],
            ['Energía eléctrica (cámaras)','variable', 'gasto_operativo', 0.040,  0.18],
            ['Movilidad y repartos',       'variable', 'gasto_operativo', 0.015, -0.05],
            ['Útiles de limpieza',         'variable', 'gasto_operativo', 0.005,  0.10],
        ];

        $ventas = DB::table('sales')->where('company_id', $companyId)
            ->whereNotIn('status', ['anulado'])
            ->selectRaw("to_char(created_at,'YYYY-MM') as periodo, sum(total) as total")
            ->groupBy('periodo')->pluck('total', 'periodo');

        if ($ventas->isEmpty()) return;

        $tieneNat = Schema::hasColumn('expense_budgets', 'naturaleza');
        $creadas = 0;

        foreach ($ventas as $periodo => $ventaMes) {
            $ventaMes = (float) $ventaMes;
            $fin = date('Y-m-t', strtotime($periodo . '-01'));

            foreach ($plan as $idx => [$linea, $tipo, $nat, $pct, $desvio]) {
                $presup = round($ventaMes * $pct, 2);
                if ($presup <= 0) continue;

                $ya = DB::table('expense_budgets')->where('company_id', $companyId)
                    ->where('periodo', $periodo)->where('linea', $linea)->first();
                if ($ya) continue;

                $row = [
                    'company_id' => $companyId, 'linea' => $linea, 'tipo' => $tipo,
                    'periodo' => $periodo, 'monto_presupuestado' => $presup,
                    'created_at' => $now, 'updated_at' => $now,
                ];
                if ($tieneNat) $row['naturaleza'] = $nat;
                $budgetId = DB::table('expense_budgets')->insertGetId($row);
                $creadas++;

                // Gasto real: el presupuesto con un desvío fijo por línea. Fijo y
                // no aleatorio para que el demo se vea igual en cada siembra.
                $real = round($presup * (1 + $desvio), 2);
                if ($real <= 0) continue;

                $entry = [
                    'company_id' => $companyId, 'budget_id' => $budgetId,
                    'fecha' => date('Y-m-15', strtotime($periodo . '-01')),
                    'concepto' => $linea . ' — ' . $periodo,
                    'monto' => $real, 'created_at' => $now, 'updated_at' => $now,
                ];
                foreach (['medio_pago' => 'transferencia', 'proveedor' => 'Proveedor demo'] as $c => $v) {
                    if (Schema::hasColumn('expense_entries', $c)) $entry[$c] = $v;
                }
                DB::table('expense_entries')->insert($entry);
            }

            // Meta de venta del mes: 8% por encima de lo vendido, para que la
            // fila de ventas muestre presupuesto contra real y no un cero.
            $this->setMetaMes($companyId, $periodo, round($ventaMes * 1.08, 2));
        }

        $this->command?->info("Presupuesto demo: {$creadas} líneas en " . $ventas->count() . ' meses.');
    }

    /** Escribe la meta del mes donde ya vive: companies.config_json. */
    private function setMetaMes($companyId, $periodo, $monto)
    {
        $raw = DB::table('companies')->where('id', $companyId)->value('config_json');
        $cfg = is_array($raw) ? $raw : (json_decode((string) $raw, true) ?: []);
        if (! is_array($cfg)) $cfg = [];
        if (! isset($cfg['salesGoalsByMonth']) || ! is_array($cfg['salesGoalsByMonth'])) {
            $cfg['salesGoalsByMonth'] = [];
        }
        if (! empty($cfg['salesGoalsByMonth'][$periodo]['branchGoal'])) return;   // no pisar lo del usuario
        $cfg['salesGoalsByMonth'][$periodo]['branchGoal'] = $monto;

        DB::table('companies')->where('id', $companyId)
            ->update(['config_json' => json_encode($cfg), 'updated_at' => now()]);
    }

    /** Un lote por producto con datos sanitarios de trazabilidad. */
    private function seedLot($productId, $companyId, $i, $tmin, $tmax, $san, $shelf, $now, $cost = 0, $price = 0)
    {
        $has = fn ($c) => Schema::hasColumn('product_lots', $c);
        if (DB::table('product_lots')->where('product_id', $productId)->exists()) return;

        $qtyKg = [120, 90, 150, 80, 200, 160, 140, 110, 60, 95, 40, 30, 45, 70, 55, 300][($i - 1) % 16];
        $venceDias = max(2, (int) $shelf);
        $expiry = now()->addDays($venceDias)->toDateString();
        $ingreso = $tmax <= -18 ? number_format($tmin + 3.5, 1) : '2.5';
        $camaras = ['Cámara 1 (Congelados) · A1', 'Cámara 2 (Refrigerados) · B3', 'Cámara 1 (Congelados) · C2', 'Cámara 2 (Refrigerados) · A4'];

        $lot = [
            'product_id' => $productId, 'lot' => 'L-' . now()->format('Ym') . '-' . str_pad((string) $i, 3, '0', STR_PAD_LEFT),
            'updated_at' => $now, 'created_at' => $now,
        ];
        if ($has('lot_number'))    $lot['lot_number'] = $lot['lot'];
        if ($has('company_id'))    $lot['company_id'] = $companyId;
        if ($has('expiry'))        $lot['expiry'] = $expiry;
        if ($has('expiry_date'))   $lot['expiry_date'] = $expiry;
        if ($has('qty'))           $lot['qty'] = $qtyKg;
        if ($has('qty_available')) $lot['qty_available'] = $qtyKg;
        if ($has('stock'))         $lot['stock'] = $qtyKg;
        if ($has('quality_status'))$lot['quality_status'] = 'aprobado';
        // El costo vive en el LOTE, que es donde una compra real lo deja. Sin
        // esto el estado de resultados no puede costear lo vendido: el costo de
        // `products` está por presentación y no es comparable con la unidad
        // vendida.
        if ($has('cost'))          $lot['cost'] = $cost;
        if ($has('price'))         $lot['price'] = $price;
        if ($has('supplier_ruc'))  $lot['supplier_ruc'] = ['20512345671', '20487654322', '20601239873'][$i % 3];
        if ($has('temperature_min')) $lot['temperature_min'] = $tmin;
        if ($has('temperature_max')) $lot['temperature_max'] = $tmax;
        // Campos sanitarios del rubro (migración add_frigorifico_fields).
        if ($has('sanitary_cert'))  $lot['sanitary_cert'] = $san . '-' . rand(100000, 999999) . '-2026';
        if ($has('remision_guide')) $lot['remision_guide'] = 'T001-' . str_pad((string) (1000 + $i), 5, '0', STR_PAD_LEFT);
        if ($has('camara'))         $lot['camara'] = $camaras[$i % 4];
        if ($has('peso_kg'))        $lot['peso_kg'] = $qtyKg;
        if ($has('vehicle_plate'))  $lot['vehicle_plate'] = ['ABC-123', 'XYZ-987', 'FRB-455'][$i % 3];
        if ($has('notes'))          $lot['notes'] = "Temp. ingreso: {$ingreso} °C · Certificado sanitario de origen adjunto.";

        DB::table('product_lots')->insert($lot);
    }

    private function syncStock($companyId)
    {
        $sums = DB::table('product_lots as l')
            ->join('products as p', 'p.id', '=', 'l.product_id')
            ->where('p.company_id', $companyId)
            ->groupBy('l.product_id')
            ->selectRaw('l.product_id, SUM(COALESCE(l.qty_available, l.qty, l.stock, 0)) as s')
            ->pluck('s', 'product_id');
        foreach ($sums as $pid => $s) {
            DB::table('products')->where('id', $pid)->update(['stock' => $s]);
        }
    }
}
