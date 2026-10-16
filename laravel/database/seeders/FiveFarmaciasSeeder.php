<?php

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;

/**
 * FiveFarmaciasSeeder — 5 boticas cliente con datos realistas.
 *
 * IDEMPOTENTE: usa updateOrInsert/insertOrIgnore en cada registro.
 * NO SUNAT: todas las ventas quedan en sunat_status = 'pendiente_envio'.
 * Ejecutar: php artisan db:seed --class=FiveFarmaciasSeeder
 *
 * Empresas creadas:
 *   pjg      → CAPITAL INVERSIONES LIMA (empresa principal, ya existe)
 *   capital  → CAPITAL INVERSIONES LIMA S.A.C. | Botica Lima
 *   nortef   → Farmacias del Norte
 *   vidaplus → Vida Plus Farmacia
 *   mibotica → Mi Botica del Barrio
 *   saluverde→ Salu Verde Farmacia Natural
 */
class FiveFarmaciasSeeder extends Seeder
{
    // ── Constantes ────────────────────────────────────────────────────────────
    private const SUNAT_STATUS = 'pendiente_envio'; // nunca enviar a SUNAT desde seed
    private const GREENTER_MODE = 'dry_run';

    // ── Catálogo de productos compartido (barcodes) ───────────────────────────
    // Todos los productos ya existen en la DB (sembrados por DatabaseSeeder).
    // Aquí sólo los referenciamos para construir ventas y compras.
    private const PRODUCT_BARCODES = [
        '775100000002', // Paracetamol 500mg blíster
        '775100000003', // Paracetamol 500mg unidad
        '775200000001', // Ibuprofeno 400mg
        '775400000001', // Omeprazol 20mg
        '775500000001', // Amoxicilina 500mg
        '775300000001', // Sales de rehidratación
        '775600000001', // Loratadina 10mg
        '775700000001', // Insulina NPH
        '775900000101', // Naproxeno 550mg
        '775900000102', // Diclofenaco gel
        '775900000103', // Cetirizina 10mg
        '775900000104', // Clorfenamina 4mg
        '775900000105', // Salbutamol inhalador
        '775900000106', // Ambroxol jarabe
        '775900000108', // Loperamida 2mg
        '775900000110', // Pantoprazol 40mg
        '775900000111', // Metformina 850mg
        '775900000112', // Losartán 50mg
        '775900000115', // Azitromicina 500mg
        '775900000119', // Povidona yodada
        '775900000120', // Alcohol 70°
        '775900000121', // Suero fisiológico
        '775900000123', // Prueba embarazo
    ];

    // ── Definición de las 5 farmacias nuevas ─────────────────────────────────
    private function farmacias(): array
    {
        return [
            [
                'slug'             => 'capital',
                'nombre_comercial' => 'Botica Lima',
                'razon_social'     => 'CAPITAL INVERSIONES LIMA S.A.C.',
                'ruc'              => '20612655392',
                'email'            => 'ventas@boticalima.pe',
                'telefono'         => '01-345-6789',
                'direccion'        => 'Av. del Corregidor Nro. 2957 Urb. los Molinos del Corregido',
                'ubigeo'           => '150114',
                'distrito'         => 'LA MOLINA',
                'provincia'        => 'Lima',
                'departamento'     => 'Lima',
                'qf_responsable'   => 'Q.F. Patricia Ríos Vega',
                'cmp_qf'           => 'CQF-22341',
                'nro_autorizacion' => 'DIGEMID-LA-MOLINA-0042',
                'accent_color'     => '#0f6e56',
                'sunat_mode'       => 'beta',
            ],
            [
                'slug'             => 'nortef',
                'nombre_comercial' => 'Farmacias del Norte',
                'razon_social'     => 'FARMACIAS DEL NORTE S.R.L.',
                'ruc'              => '20601987652',
                'email'            => 'contacto@farmaciasnorte.pe',
                'telefono'         => '044-222-333',
                'direccion'        => 'Jr. Grau 456, Trujillo',
                'ubigeo'           => '130101',
                'distrito'         => 'TRUJILLO',
                'provincia'        => 'TRUJILLO',
                'departamento'     => 'LA LIBERTAD',
                'qf_responsable'   => 'Q.F. Manuel Torres Lara',
                'cmp_qf'           => 'CQF-18876',
                'nro_autorizacion' => 'DIGEMID-TRU-0187',
                'accent_color'     => '#185fa5',
                'sunat_mode'       => 'beta',
            ],
            [
                'slug'             => 'vidaplus',
                'nombre_comercial' => 'Vida Plus Farmacia',
                'razon_social'     => 'VIDA PLUS FARMACIA E.I.R.L.',
                'ruc'              => '20512345671',
                'email'            => 'atencion@vidaplus.pe',
                'telefono'         => '054-777-888',
                'direccion'        => 'Calle Mercaderes 123, Arequipa',
                'ubigeo'           => '040101',
                'distrito'         => 'AREQUIPA',
                'provincia'        => 'AREQUIPA',
                'departamento'     => 'AREQUIPA',
                'qf_responsable'   => 'Q.F. Rosario Quispe Huanca',
                'cmp_qf'           => 'CQF-31556',
                'nro_autorizacion' => 'DIGEMID-AQP-0293',
                'accent_color'     => '#7c3aed',
                'sunat_mode'       => 'beta',
            ],
            [
                'slug'             => 'mibotica',
                'nombre_comercial' => 'Mi Botica del Barrio',
                'razon_social'     => 'MI BOTICA DEL BARRIO S.A.C.',
                'ruc'              => '20498761234',
                'email'            => 'mibotica@gmail.com',
                'telefono'         => '01-567-8901',
                'direccion'        => 'Psje. Los Rosales 88, San Juan de Lurigancho',
                'ubigeo'           => '150132',
                'distrito'         => 'SAN JUAN DE LURIGANCHO',
                'provincia'        => 'LIMA',
                'departamento'     => 'LIMA',
                'qf_responsable'   => 'Q.F. Jorge Pinedo Mamani',
                'cmp_qf'           => 'CQF-44123',
                'nro_autorizacion' => 'DIGEMID-SJL-0611',
                'accent_color'     => '#b45309',
                'sunat_mode'       => 'beta',
            ],
            [
                'slug'             => 'saluverde',
                'nombre_comercial' => 'Salu Verde Farmacia Natural',
                'razon_social'     => 'SALU VERDE FARMACIA NATURAL S.A.C.',
                'ruc'              => '20567891234',
                'email'            => 'info@saluverde.pe',
                'telefono'         => '064-333-444',
                'direccion'        => 'Av. Giráldez 780, Huancayo',
                'ubigeo'           => '120101',
                'distrito'         => 'HUANCAYO',
                'provincia'        => 'HUANCAYO',
                'departamento'     => 'JUNÍN',
                'qf_responsable'   => 'Q.F. Carmen Flores Asto',
                'cmp_qf'           => 'CQF-55678',
                'nro_autorizacion' => 'DIGEMID-HYO-0109',
                'accent_color'     => '#0f2d55',
                'sunat_mode'       => 'beta',
            ],
        ];
    }

    // ─────────────────────────────────────────────────────────────────────────
    public function run(): void
    {
        $now = now();

        if (DB::getDriverName() === 'pgsql') {
            foreach ([
                'companies',
                'categories',
                'products',
                'product_lots',
                'users',
                'sales',
                'sale_items',
                'purchase_orders',
                'purchase_order_items',
                'cash_sessions',
                'digemid_alerts',
            ] as $table) {
                if (Schema::hasTable($table)) {
                    DB::statement("SELECT setval(pg_get_serial_sequence('{$table}', 'id'), COALESCE((SELECT MAX(id) FROM {$table}), 1), true)");
                }
            }
        }

        // ── 1. Upsert companies ──────────────────────────────────────────────
        $this->command?->info('Sembrando companies…');
        foreach ($this->farmacias() as $f) {
            $existingByRuc = DB::table('companies')->where('ruc', $f['ruc'])->first();
            if ($existingByRuc && $existingByRuc->slug !== $f['slug']) {
                $this->command?->warn("  → saltando {$f['slug']} porque el RUC {$f['ruc']} ya existe en {$existingByRuc->slug}");
                continue;
            }

                DB::table('companies')->updateOrInsert(
                ['slug' => $f['slug']],
                array_merge($f, [
                    'is_active'          => true,
                    'serie_boleta'       => 'B001',
                    'serie_factura'      => 'F001',
                    'serie_nota_venta'   => 'NV01',
                    'serie_nc'           => 'BC01',
                    'serie_nd'           => 'BD01',
                    'serie_guia_remision'=> 'T001',
                    'sunat_sol_user'     => '',
                    'created_at'         => $now,
                    'updated_at'         => $now,
                ])
            );
        }

        // ── 2. Obtener IDs de companies recién creadas ───────────────────────
        $companies = DB::table('companies')
            ->whereIn('slug', array_column($this->farmacias(), 'slug'))
            ->get()
            ->keyBy('slug');

        // ── 3. Obtener catálogo de productos (IDs por barcode) ───────────────
        $products = DB::table('products')
            ->whereIn('barcode', self::PRODUCT_BARCODES)
            ->get()
            ->keyBy('barcode');

        if ($products->isEmpty()) {
            $this->command?->warn('No hay productos en DB. Ejecuta DatabaseSeeder primero.');
            return;
        }

        // ── 4. Obtener providers ─────────────────────────────────────────────
        $providers = DB::table('providers')->orderBy('id')->limit(3)->get();

        // ── 5. Sembrar cada farmacia ──────────────────────────────────────────
        foreach ($companies as $slug => $company) {
            $this->command?->info("  → [{$company->nombre_comercial}] company_id={$company->id}");

            $this->seedUsersForCompany($company, $now);
            $this->seedCategoriesForCompany($company, $now);
            $this->seedProductsForCompany($company, $products, $now);
            $this->seedLotsForCompany($company, $products, $now);
            $this->seedPurchasesForCompany($company, $products, $providers, $now);
            $this->seedSalesForCompany($company, $products, $now);
            $this->seedDigemidAlertsForCompany($company, $now);
        }

        $this->command?->info('FiveFarmaciasSeeder completado.');
    }

    // ─────────────────────────────────────────────────────────────────────────
    // USUARIOS
    // ─────────────────────────────────────────────────────────────────────────
    private function seedUsersForCompany(object $company, $now): void
    {
        $slug = $company->slug;
        $pass = Hash::make("PjgFact{$slug}2026*");
        $maxUsers = 3;
        if (Schema::hasColumn('companies', 'plan_id') && !empty($company->plan_id) && Schema::hasTable('plans')) {
            $plan = DB::table('plans')->where('id', $company->plan_id)->first();
            $maxUsers = $plan?->max_users ?? 3;
        }

        $users = [
            ['name' => "Admin {$company->nombre_comercial}",  'email' => "admin@{$slug}.pjgfact.pe",   'role' => 'admin'],
            ['name' => "QF {$company->nombre_comercial}",     'email' => "qf@{$slug}.pjgfact.pe",      'role' => 'qf'],
            ['name' => "Cajero {$company->nombre_comercial}", 'email' => "caja@{$slug}.pjgfact.pe",    'role' => 'caja'],
        ];
        if ($maxUsers >= 4) {
            $users[] = ['name' => "Almacén {$company->nombre_comercial}", 'email' => "almacen@{$slug}.pjgfact.pe", 'role' => 'almacen'];
        }
        if ($maxUsers >= 6) {
            $users[] = ['name' => "Vendedor {$company->nombre_comercial}", 'email' => "vendedor@{$slug}.pjgfact.pe", 'role' => 'caja'];
        }

        foreach ($users as $u) {
            DB::table('users')->updateOrInsert(
                ['email' => $u['email']],
                array_merge($u, [
                    'company_id' => $company->id,
                    'password'   => $pass,
                    'is_active'  => true,
                    'created_at' => $now,
                    'updated_at' => $now,
                ])
            );
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // CATEGORÍAS (clonar las globales para cada empresa)
    // ─────────────────────────────────────────────────────────────────────────
    private function seedCategoriesForCompany(object $company, $now): void
    {
        $cats = ['Analgésicos','Antiinflamatorios','Antibióticos','Digestivos','Electrolitos','Antialérgicos','Dermatológicos','Diabetes'];
        foreach ($cats as $name) {
            DB::table('categories')->updateOrInsert(
                ['company_id' => $company->id, 'name' => $name],
                ['created_at' => $now, 'updated_at' => $now]
            );
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // PRODUCTOS (copiar catálogo maestro con company_id propio)
    // ─────────────────────────────────────────────────────────────────────────
    private function seedProductsForCompany(object $company, $products, $now): void
    {
        // Obtener categorías de esta empresa
        $catMap = DB::table('categories')
            ->where('company_id', $company->id)
            ->get()
            ->keyBy('name');

        // Obtener providers (globales, sin company_id específico o company_id=1)
        $providers = DB::table('providers')->orderBy('id')->limit(3)->pluck('id')->toArray();
        $prov = function (int $idx) use ($providers): ?int {
            return $providers[$idx % count($providers)] ?? null;
        };

        // Mapa de categoría por barcode (usa la categoría de la empresa propia)
        $catNameMap = [
            '775100000002' => 'Analgésicos',    '775100000003' => 'Analgésicos',
            '775200000001' => 'Antiinflamatorios', '775400000001' => 'Digestivos',
            '775500000001' => 'Antibióticos',   '775300000001' => 'Electrolitos',
            '775600000001' => 'Antialérgicos',  '775700000001' => 'Diabetes',
            '775900000101' => 'Antiinflamatorios', '775900000102' => 'Dermatológicos',
            '775900000103' => 'Antialérgicos',  '775900000104' => 'Antialérgicos',
            '775900000105' => 'Antibióticos',   '775900000106' => 'Digestivos',
            '775900000108' => 'Digestivos',     '775900000110' => 'Digestivos',
            '775900000111' => 'Diabetes',       '775900000112' => 'Diabetes',
            '775900000115' => 'Antibióticos',   '775900000119' => 'Dermatológicos',
            '775900000120' => 'Dermatológicos', '775900000121' => 'Electrolitos',
            '775900000123' => 'Dermatológicos',
        ];

        foreach ($products as $barcode => $p) {
            // Variación realista de stock y precio por empresa
            $stockFactor = [1.0, 0.7, 1.3, 0.5, 0.9][$company->id % 5];
            $stock = (int) max(5, round($p->stock * $stockFactor));
            $price = round($p->price * (0.95 + (($company->id * 7) % 11) * 0.01), 2);

            $catName = $catNameMap[$barcode] ?? 'Analgésicos';
            $categoryId = $catMap[$catName]->id ?? null;

            // Barcode por empresa = barcode_maestro + offset (para unicidad)
            // Usamos el mismo barcode pero con company_id para identificarlo
            $companyBarcode = $barcode . '_' . $company->id;

            DB::table('products')->updateOrInsert(
                ['company_id' => $company->id, 'barcode' => $companyBarcode],
                [
                    'company_id'           => $company->id,
                    'name'                 => $p->name,
                    'generic_name'         => $p->generic_name ?? null,
                    'chemical_compound'    => $p->chemical_compound ?? null,
                    'concentration'        => $p->concentration ?? null,
                    'pharmaceutical_form'  => $p->pharmaceutical_form ?? null,
                    'presentation'         => $p->presentation ?? null,
                    'barcode'              => $companyBarcode,
                    'lot'                  => ($p->lot ?? 'LOT-2026') . '-' . strtoupper($company->slug),
                    'rs'                   => $p->rs ?? null,
                    'sanitary_registry'    => $p->sanitary_registry ?? null,
                    'registry_status'      => $p->registry_status ?? 'vigente',
                    'expiry'               => $p->expiry ?? date('Y-m-d', strtotime('+18 months')),
                    'stock'                => $stock,
                    'min_stock'            => $p->min_stock ?? 10,
                    'price'                => $price,
                    'cost'                 => $p->cost ?? round($price * 0.6, 2),
                    'status'               => $p->status ?? 'ok',
                    'sale'                 => $p->sale ?? 'venta_libre',
                    'condition_sale'       => $p->condition_sale ?? null,
                    'location'             => $p->location ?? 'A1',
                    'fefo'                 => true,
                    'provider_id'          => $prov($p->id ?? 0),
                    'category_id'          => $categoryId,
                    'atc_code'             => $p->atc_code ?? null,
                    'therapeutic_group'    => $p->therapeutic_group ?? null,
                    'manufacturer'         => $p->manufacturer ?? null,
                    'country_origin'       => $p->country_origin ?? 'Perú',
                    'storage_condition'    => $p->storage_condition ?? 'Conservar a temperatura ambiente',
                    'temperature_min'      => $p->temperature_min ?? 15,
                    'temperature_max'      => $p->temperature_max ?? 30,
                    'controlled'           => $p->controlled ?? false,
                    'cold_chain'           => $p->cold_chain ?? false,
                    'prescription_required'=> $p->prescription_required ?? false,
                    'digemid_alert'        => false,
                    'igv_condition'        => $p->igv_condition ?? 'gravado',
                    'created_at'           => $now,
                    'updated_at'           => $now,
                ]
            );
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // LOTES
    // ─────────────────────────────────────────────────────────────────────────
    private function seedLotsForCompany(object $company, $products, $now): void
    {
        if (!Schema::hasTable('product_lots')) return;

        $companyProducts = DB::table('products')
            ->where('company_id', $company->id)
            ->get();

        foreach ($companyProducts as $cp) {
            // Lote principal (vigente)
            $lot1 = ($cp->lot ?: 'LOT-A-' . $cp->id);
            $qty1 = max(10, (int) $cp->stock);

            DB::table('product_lots')->updateOrInsert(
                ['product_id' => $cp->id, 'lot' => $lot1],
                [
                    'company_id'      => $company->id,
                    'product_id'      => $cp->id,
                    'lot'             => $lot1,
                    'lot_number'      => $lot1,
                    'batch_code'      => $lot1,
                    'expiry'          => $cp->expiry ?? date('Y-m-d', strtotime('+18 months')),
                    'expiry_date'     => $cp->expiry ?? date('Y-m-d', strtotime('+18 months')),
                    'stock'           => $qty1,
                    'qty'             => $qty1,
                    'qty_available'   => $qty1,
                    'qty_reserved'    => 0,
                    'blocked_qty'     => 0,
                    'min_stock'       => $cp->min_stock ?? 10,
                    'cost'            => $cp->cost,
                    'price'           => $cp->price,
                    'location'        => $cp->location ?? 'A1',
                    'status'          => $cp->status === 'digemid' ? 'digemid' : 'ok',
                    'quality_status'  => 'aprobado',
                    'digemid_alert'   => false,
                    'manufacturing_date' => date('Y-m-d', strtotime('-6 months')),
                    'created_at'      => $now,
                    'updated_at'      => $now,
                ]
            );

            // Segundo lote (próximo a vencer) para productos de alta rotación
            if (in_array($cp->sale ?? '', ['venta_libre']) && ($cp->stock ?? 0) > 30) {
                $lot2 = str_replace('-' . strtoupper($company->slug), '-OLD-' . strtoupper($company->slug), $lot1);
                $qty2 = (int) max(5, round(($cp->stock ?? 20) * 0.15));
                $expiryWarning = date('Y-m-d', strtotime('+22 days')); // próximo a vencer

                DB::table('product_lots')->updateOrInsert(
                    ['product_id' => $cp->id, 'lot' => $lot2],
                    [
                        'company_id'      => $company->id,
                        'product_id'      => $cp->id,
                        'lot'             => $lot2,
                        'lot_number'      => $lot2,
                        'batch_code'      => $lot2,
                        'expiry'          => $expiryWarning,
                        'expiry_date'     => $expiryWarning,
                        'stock'           => $qty2,
                        'qty'             => $qty2,
                        'qty_available'   => $qty2,
                        'qty_reserved'    => 0,
                        'blocked_qty'     => 0,
                        'min_stock'       => 0,
                        'cost'            => $cp->cost,
                        'price'           => round($cp->price * 0.85, 2), // precio reducido por vencer
                        'location'        => $cp->location ?? 'A1',
                        'status'          => 'warning',
                        'quality_status'  => 'aprobado',
                        'digemid_alert'   => false,
                        'manufacturing_date' => date('Y-m-d', strtotime('-14 months')),
                        'created_at'      => $now,
                        'updated_at'      => $now,
                    ]
                );
            }
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // COMPRAS (órdenes de compra con ítems)
    // ─────────────────────────────────────────────────────────────────────────
    private function seedPurchasesForCompany(object $company, $products, $providers, $now): void
    {
        if (!Schema::hasTable('purchase_orders')) return;

        $companyProducts = DB::table('products')
            ->where('company_id', $company->id)
            ->limit(15)
            ->get()
            ->keyBy('id');

        if ($companyProducts->isEmpty()) return;

        $provIds = $providers->pluck('id')->toArray();
        if (empty($provIds)) $provIds = [1];

        // Usuario admin de la empresa
        $adminUser = DB::table('users')
            ->where('company_id', $company->id)
            ->where('role', 'admin')
            ->first();
        $userId = $adminUser?->id;

        // Generar 4 órdenes de compra en los últimos 90 días
        $orders = [
            ['daysAgo' => 75, 'status' => 'cerrada',    'inv' => "F001-{$company->id}001"],
            ['daysAgo' => 45, 'status' => 'cerrada',    'inv' => "F001-{$company->id}002"],
            ['daysAgo' => 15, 'status' => 'recibida',   'inv' => "F001-{$company->id}003"],
            ['daysAgo' => 3,  'status' => 'confirmada', 'inv' => "F001-{$company->id}004"],
        ];

        foreach ($orders as $idx => $order) {
            $code = "OC-{$company->id}-" . str_pad($idx + 1, 3, '0', STR_PAD_LEFT);
            $providerId = $provIds[$idx % count($provIds)];
            $orderDate = date('Y-m-d', strtotime("-{$order['daysAgo']} days"));

            // Items: 4-7 productos distintos
            $orderProducts = $companyProducts->random(min(6, $companyProducts->count()));

            $total = 0;
            $itemsData = [];
            foreach ($orderProducts as $prod) {
                $qty = rand(10, 50);
                $cost = round($prod->cost * (0.95 + rand(0, 10) / 100), 2);
                $lineTotal = round($qty * $cost, 2);
                $total += $lineTotal;
                $itemsData[] = [
                    'product_id'         => $prod->id,
                    'qty'                => $qty,
                    'cost'               => $cost,
                    'effective_unit_cost'=> $cost,
                    'lot'                => $prod->lot ?? 'LOT-' . date('Ymd', strtotime("-{$order['daysAgo']} days")),
                    'expiry'             => $prod->expiry ?? date('Y-m-d', strtotime('+18 months')),
                    'status'             => 'recibido',
                    'line_type'          => 'normal',
                    'paid_qty'           => $qty,
                    'bonus_qty'          => 0,
                ];
            }

            $existingOc = DB::table('purchase_orders')
                ->where('company_id', $company->id)
                ->where('code', $code)
                ->first();

            if ($existingOc) {
                DB::table('purchase_orders')->where('id', $existingOc->id)->update([
                    'status'     => $order['status'],
                    'total'      => $total,
                    'updated_at' => $now,
                ]);
                $ocId = $existingOc->id;
            } else {
                $ocId = DB::table('purchase_orders')->insertGetId([
                    'company_id'     => $company->id,
                    'code'           => $code,
                    'provider_id'    => $providerId,
                    'user_id'        => $userId,
                    'invoice'        => $order['inv'],
                    'document_type'  => 'factura',
                    'date'           => $orderDate,
                    'due_date'       => date('Y-m-d', strtotime($orderDate . ' +30 days')),
                    'payment_method' => 'Crédito 30 días',
                    'payment_terms'  => 'Crédito 30 días',
                    'status'         => $order['status'],
                    'billing_policy' => 'received_qty',
                    'total'          => $total,
                    'received_total' => in_array($order['status'], ['recibida','cerrada']) ? $total : 0,
                    'pending_total'  => in_array($order['status'], ['confirmada']) ? $total : 0,
                    'notes'          => "Orden de compra demo {$company->nombre_comercial}",
                    'created_at'     => $now,
                    'updated_at'     => $now,
                ]);
            }

            // Items (idempotente: borrar e insertar)
            DB::table('purchase_order_items')
                ->where('purchase_order_id', $ocId)
                ->whereNotExists(function ($q) use ($ocId) {
                    // solo borrar si no hay ventas asociadas (seguridad extra)
                    $q->select(DB::raw(1))
                      ->from('sale_items')
                      ->whereRaw('1=0'); // siempre false = siempre borra
                })
                ->delete();

            foreach ($itemsData as $item) {
                DB::table('purchase_order_items')->insertOrIgnore([
                    'company_id'          => $company->id,
                    'purchase_order_id'   => $ocId,
                    'product_id'          => $item['product_id'],
                    'lot'                 => $item['lot'],
                    'expiry'              => $item['expiry'],
                    'qty'                 => $item['qty'],
                    'paid_qty'            => $item['paid_qty'],
                    'bonus_qty'           => $item['bonus_qty'],
                    'cost'                => $item['cost'],
                    'effective_unit_cost' => $item['effective_unit_cost'],
                    'status'              => $item['status'],
                    'line_type'           => $item['line_type'],
                    'created_at'          => $now,
                    'updated_at'          => $now,
                ]);
            }
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // VENTAS (POS con sesiones de caja y tickets)
    // ─────────────────────────────────────────────────────────────────────────
    private function seedSalesForCompany(object $company, $products, $now): void
    {
        if (!Schema::hasTable('sales') || !Schema::hasTable('cash_sessions')) return;

        $companyProducts = DB::table('products')
            ->where('company_id', $company->id)
            ->limit(20)
            ->get()
            ->values();

        if ($companyProducts->isEmpty()) return;

        $cajaUser = DB::table('users')
            ->where('company_id', $company->id)
            ->where('role', 'caja')
            ->first();
        $userId   = $cajaUser?->id;
        $userName = $cajaUser?->name ?? 'Cajero Demo';

        // Generar 7 días de ventas (últimos 7 días hábiles)
        $diasVentas = 7;
        for ($dia = $diasVentas; $dia >= 1; $dia--) {
            $fecha = date('Y-m-d', strtotime("-{$dia} days"));
            $sessionCode = "CAJA-{$company->id}-{$fecha}";

            // ── Sesión de caja ────────────────────────────────────────────────
            $existingSession = DB::table('cash_sessions')
                ->where('company_id', $company->id)
                ->where('code', $sessionCode)
                ->first();

            $openingAmount = 200.00;
            $openedAt  = $fecha . ' 08:00:00';
            $closedAt  = $fecha . ' 20:00:00';

            if (!$existingSession) {
                $sessionId = DB::table('cash_sessions')->insertGetId([
                    'company_id'          => $company->id,
                    'code'                => $sessionCode,
                    'terminal_code'       => 'TERM-01',
                    'store_code'          => strtoupper($company->slug),
                    'user_id'             => $userId,
                    'opened_by_name'      => $userName,
                    'shift'               => 'completo',
                    'currency'            => 'PEN',
                    'opening_amount'      => $openingAmount,
                    'expected_cash'       => 0, // se actualiza al final
                    'expected_yape'       => 0,
                    'expected_plin'       => 0,
                    'expected_card'       => 0,
                    'expected_transfer'   => 0,
                    'counted_cash'        => null,
                    'total_sales'         => 0,
                    'difference'          => 0,
                    'status'              => 'closed',
                    'approval_status'     => 'none',
                    'opened_at'           => $openedAt,
                    'closed_at'           => $closedAt,
                    'closed_by'           => $userId,
                    'closed_by_name'      => $userName,
                    'created_at'          => $now,
                    'updated_at'          => $now,
                ]);
            } else {
                $sessionId = $existingSession->id;
            }

            // ── Ventas del día (8-15 ventas por día) ──────────────────────────
            $numVentas = rand(8, 15);
            $totalSesion = 0.0;

            for ($v = 1; $v <= $numVentas; $v++) {
                $hora   = rand(8, 19);
                $min    = rand(0, 59);
                $saleTs = $fecha . sprintf(' %02d:%02d:00', $hora, $min);

                // Número de venta único por empresa
                $saleNumber = sprintf('%s-B001-%06d',
                    strtoupper(substr($company->slug, 0, 3)),
                    ($dia * 100 + $v + $company->id * 10000)
                );

                $existingSale = DB::table('sales')
                    ->where('company_id', $company->id)
                    ->where('number', $saleNumber)
                    ->exists();

                if ($existingSale) continue;

                // ── Items de la venta (1-4 productos) ───────────────────────
                $numItems   = rand(1, 4);
                $saleProds  = $companyProducts->random(min($numItems, $companyProducts->count()));
                $methods    = ['efectivo','yape','plin','tarjeta','efectivo','efectivo','yape'];
                $docTypes   = ['boleta','boleta','boleta','boleta','nota_venta','boleta','factura'];

                $base = 0; $igv = 0; $total = 0;
                $itemsForSale = [];

                foreach ($saleProds as $sp) {
                    $qty       = $sp->sale === 'receta' ? rand(1, 2) : rand(1, 4);
                    $unitPrice = $sp->price;
                    $lineTotal = round($qty * $unitPrice, 2);
                    $lineBase  = round($lineTotal / 1.18, 2);
                    $lineIgv   = round($lineTotal - $lineBase, 2);

                    $base  += $lineBase;
                    $igv   += $lineIgv;
                    $total += $lineTotal;

                    $itemsForSale[] = [
                        'company_id'    => $company->id,
                        'product_id'    => $sp->id,
                        'product_name'  => $sp->name,
                        'lot'           => $sp->lot ?? 'LOT-2026',
                        'qty'           => $qty,
                        'unit_price'    => $unitPrice,
                        'gross_total'   => $lineTotal,
                        'discount_amount'=> 0,
                        'total'         => $lineTotal,
                        'created_at'    => $now,
                        'updated_at'    => $now,
                    ];
                }

                $payMethod  = $methods[($v + $company->id) % count($methods)];
                $docType    = $docTypes[($v + $dia) % count($docTypes)];
                $custName   = $this->randomCustomer($v + $company->id);
                $custDoc    = ($docType === 'factura') ? '20' . rand(100000000, 999999999) : null;

                // Datos de receta si hay producto con receta
                $rxData = null;
                foreach ($saleProds as $sp) {
                    if (($sp->prescription_required ?? false) || $sp->sale === 'receta') {
                        $rxData = json_encode([
                            'num'         => 'RX-' . rand(1000, 9999),
                            'doctor'      => 'Dr. ' . $this->randomDoctorName($v),
                            'cmp'         => 'CMP-' . rand(10000, 99999),
                            'date'        => $fecha,
                            'patientName' => $custName,
                            'patientDoc'  => '7' . rand(1000000, 9999999),
                        ]);
                        break;
                    }
                }

                $saleId = DB::table('sales')->insertGetId([
                    'company_id'        => $company->id,
                    'cash_session_id'   => $sessionId,
                    'user_id'           => $userId,
                    'number'            => $saleNumber,
                    'series'            => 'B001',
                    'correlative'       => ($dia * 100 + $v),
                    'document_type'     => $docType,
                    'company_ruc'       => $company->ruc,
                    'terminal_code'     => 'TERM-01',
                    'customer_name'     => $custName,
                    'customer_document' => $custDoc,
                    'payment_method'    => $payMethod,
                    'base'              => round($base, 2),
                    'igv'               => round($igv, 2),
                    'total'             => round($total, 2),
                    'gross_total'       => round($total, 2),
                    'discount_total'    => 0,
                    'loyalty_points_earned' => 0,
                    'loyalty_points_used'   => 0,
                    'rx_data'           => $rxData,
                    'status'            => 'emitido',
                    'sunat_status'      => self::SUNAT_STATUS, // pendiente_envio siempre
                    'greenter_mode'     => self::GREENTER_MODE,
                    'dispatch_status'   => 'entregado_mostrador',
                    'dispatch_method'   => 'mostrador',
                    'credit_note_total' => 0,
                    'debit_note_total'  => 0,
                    'created_at'        => $saleTs,
                    'updated_at'        => $saleTs,
                ]);

                // Insertar items
                foreach ($itemsForSale as $item) {
                    DB::table('sale_items')->insert(array_merge($item, ['sale_id' => $saleId]));
                }

                $totalSesion += $total;
            }

            // ── Actualizar totales de la sesión ──────────────────────────────
            DB::table('cash_sessions')->where('id', $sessionId)->update([
                'total_sales'    => round($totalSesion, 2),
                'expected_cash'  => round($totalSesion * 0.55, 2),
                'expected_yape'  => round($totalSesion * 0.28, 2),
                'expected_plin'  => round($totalSesion * 0.08, 2),
                'expected_card'  => round($totalSesion * 0.09, 2),
                'counted_cash'   => round($totalSesion * 0.55 + $openingAmount, 2),
                'difference'     => 0,
                'updated_at'     => $now,
            ]);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // ALERTAS DIGEMID (por empresa)
    // ─────────────────────────────────────────────────────────────────────────
    private function seedDigemidAlertsForCompany(object $company, $now): void
    {
        if (!Schema::hasTable('digemid_alerts')) return;

        $alerts = [
            [
                'code'         => 'ALERTA DIGEMID Nº 65-2026',
                'title'        => 'NIFEMEDIC (nifedipino) - presunto producto falsificado',
                'product'      => 'NIFEMEDIC',
                'active'       => 'Nifedipino',
                'lot'          => 'SIN DATO',
                'type'         => 'Producto falsificado',
                'severity'     => 'alta',
                'status'       => 'activa',
                'source'       => 'DIGEMID',
                'published_at' => '2026-06-12',
                'url'          => 'https://www.digemid.minsa.gob.pe/webDigemid/publicaciones/alertas-modificaciones/alertas/',
                'action'       => 'Inmovilizar, no dispensar y comunicar al QF responsable.',
            ],
            [
                'code'         => 'ALERTA DIGEMID Nº 64-2026',
                'title'        => 'APRONAX 550 mg (naproxeno sódico) - presunto producto falsificado',
                'product'      => 'APRONAX 550 mg',
                'active'       => 'Naproxeno sódico',
                'lot'          => 'SIN DATO',
                'type'         => 'Producto falsificado',
                'severity'     => 'alta',
                'status'       => 'activa',
                'source'       => 'DIGEMID',
                'published_at' => '2026-06-12',
                'url'          => 'https://www.digemid.minsa.gob.pe/webDigemid/publicaciones/alertas-modificaciones/alertas/',
                'action'       => 'Bloquear venta, separar lote y revisar procedencia.',
            ],
        ];

        foreach ($alerts as $a) {
            DB::table('digemid_alerts')->updateOrInsert(
                ['company_id' => $company->id, 'code' => $a['code']],
                array_merge($a, [
                    'company_id' => $company->id,
                    'created_at' => $now,
                    'updated_at' => $now,
                ])
            );
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Helpers
    // ─────────────────────────────────────────────────────────────────────────
    private function randomCustomer(int $seed): string
    {
        $names = [
            'María García López','Juan Pérez Torres','Ana Rodríguez Silva',
            'Carlos Flores Mamani','Lucía Quispe Huanca','Pedro Huanca Asto',
            'Rosa Torres Vega','Miguel Rios Cruz','Elena Vargas Llanos',
            'Cliente varios','Paciente anónimo','Luis Campos Díaz',
            'Patricia Yupanqui','Roberto Soto Meza','Carmen Apaza Nina',
        ];
        return $names[$seed % count($names)];
    }

    private function randomDoctorName(int $seed): string
    {
        $names = [
            'Jaime Vásquez Ruiz','María Lazo Torres','Carlos Mendoza Paz',
            'Ana Gutiérrez Solis','Pedro Quispe Mamani','Rosa Flores Chávez',
        ];
        return $names[$seed % count($names)];
    }
}
