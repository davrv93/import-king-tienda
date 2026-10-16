<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;

/**
 * Empresa DEMO COMPLETA del rubro BOLSAS Y PLÁSTICOS ("Pecolsa"): deja la
 * instancia lista para usar, no solo con catálogo. Siembra, todo con
 * company_id real y de forma idempotente:
 *
 *   · empresa, usuario admin y series de comprobantes
 *   · sucursal + stock por sucursal
 *   · proveedores, categorías y los 24 productos del landing (con lote)
 *   · clientes (mayoristas) y cuentas de fidelidad
 *   · caja: turnos cerrados de las últimas dos semanas y uno ABIERTO hoy
 *   · ventas de 14 días + ítems (base para dashboard y reportes)
 *   · compras a proveedores + ítems
 *   · créditos por cobrar y sus abonos
 *   · listas de precios de proveedor y promociones
 *   · metas de venta mensuales
 *
 * Se corre después de las migraciones. Re-ejecutarlo no duplica lo que ya
 * existe (guardas por existencia); para empezar de cero, se recrea la BD.
 *
 *   php artisan db:seed --class=Database\\Seeders\\PecolsaDemoSeeder --force
 */
class PecolsaDemoSeeder extends Seeder
{
    private const SLUG = 'pecolsa';

    private $now;
    private $companyId;
    private $adminId;
    private $branchId;
    private $providerIds = [];
    private $productIds = [];

    public function run()
    {
        $this->now = now();

        $this->seedEmpresa();
        $this->seedAdmin();
        $this->seedSeries();
        $this->seedSucursal();
        $this->seedProveedores();
        $this->seedCategoriasYProductos();
        $this->seedStockSucursal();
        $this->seedClientes();
        $this->seedCaja();
        $this->seedVentas();
        $this->seedCompras();
        $this->seedCobranzas();
        $this->seedListasDePrecios();
        $this->seedPromociones();
        $this->seedMetas();

        $this->command?->info("Pecolsa demo completo sembrado (empresa #{$this->companyId}).");
    }

    // ───────────────────────────── empresa y usuario ─────────────────────────────

    private function seedEmpresa()
    {
        // La migración base ya siembra una empresa con id=1 y deja el sequence
        // detrás; si es la única, se reaprovecha para Pecolsa.
        $company = DB::table('companies')->where('slug', self::SLUG)->first();
        if (! $company && DB::table('companies')->count() === 1) {
            $company = DB::table('companies')->where('id', 1)->first();
        }

        $data = [
            'slug'             => self::SLUG,
            'nombre_comercial' => 'Pecolsa',
            'razon_social'     => 'PECOLSA S.A.C.',
            'ruc'              => '20601234567',
            'business_type'    => 'market',
            'is_active'        => true,
            'telefono'         => '+51 961 42 5400',
            'email'            => 'ventas@pecolsa.test',
            'direccion'        => 'Av. Los Plásticos 250, Ate',
            'distrito'         => 'Ate', 'provincia' => 'Lima', 'departamento' => 'Lima',
            'serie_boleta'     => 'B001', 'serie_factura' => 'F001', 'serie_nota_venta' => 'NV01',
            'updated_at'       => $this->now,
        ];

        if ($company) {
            DB::table('companies')->where('id', $company->id)->update($data);
            $this->companyId = $company->id;
        } else {
            $this->companyId = DB::table('companies')->insertGetId($data + ['created_at' => $this->now]);
        }
    }

    private function seedAdmin()
    {
        $cols = [
            'name' => 'Administrador Pecolsa',
            'email' => 'admin@pecolsa.test',
            'password' => Hash::make('PjgFact2026*'),
            'company_id' => $this->companyId,
            'updated_at' => $this->now,
        ];
        if (Schema::hasColumn('users', 'role')) $cols['role'] = 'admin';
        if (Schema::hasColumn('users', 'is_active')) $cols['is_active'] = true;

        $u = DB::table('users')->where('email', 'admin@pecolsa.test')->first();
        if ($u) {
            DB::table('users')->where('id', $u->id)->update($cols);
            $this->adminId = $u->id;
        } else {
            $this->adminId = DB::table('users')->insertGetId($cols + ['created_at' => $this->now]);
        }
    }

    private function seedSeries()
    {
        if (! Schema::hasTable('document_series')) return;
        $series = [
            ['boleta', 'B001', '03'], ['factura', 'F001', '01'], ['nota_venta', 'NV01', 'NV'],
            ['nota_credito', 'BC01', '07'], ['nota_debito', 'BD01', '08'], ['guia_remision', 'T001', '09'],
        ];
        foreach ($series as [$tipo, $serie, $sunat]) {
            $existe = DB::table('document_series')
                ->where('company_id', $this->companyId)->where('document_type', $tipo)->exists();
            if ($existe) continue;
            DB::table('document_series')->insert([
                'company_id' => $this->companyId, 'company_ruc' => '20601234567',
                'company_name' => 'Pecolsa', 'document_type' => $tipo, 'sunat_code' => $sunat,
                'series' => $serie, 'next_number' => 1, 'padding' => 6,
                'is_default' => true, 'active' => true, 'created_at' => $this->now, 'updated_at' => $this->now,
            ]);
        }
    }

    private function seedSucursal()
    {
        if (! Schema::hasTable('branches')) return;

        $code = 'PRINCIPAL';
        $row = DB::table('branches')->where('company_id', $this->companyId)->where('code', $code)->first();
        $data = [
            'company_id' => $this->companyId, 'code' => $code, 'name' => 'Planta y tienda Ate',
            'address' => 'Av. Los Plásticos 250, Ate', 'ubigeo' => '150103',
            'phone' => '+51 961 42 5400', 'is_active' => true, 'is_default' => true,
            'sunat_establecimiento' => '000', 'updated_at' => $this->now,
        ];
        if ($row) {
            DB::table('branches')->where('id', $row->id)->update($data);
            $this->branchId = $row->id;
        } else {
            $this->branchId = DB::table('branches')->insertGetId($data + ['created_at' => $this->now]);
        }
    }

    // ───────────────────────────── catálogo ─────────────────────────────

    private function seedProveedores()
    {
        if (! Schema::hasTable('providers')) return;
        $provs = [
            ['Polímeros del Perú S.A.C.', '20512345671', 'ventas@polimerosperu.test', 'Crédito 30 días', 5],
            ['Resinas Andinas S.A.',      '20487654322', 'contacto@resinasandinas.test', 'Crédito 15 días', 4],
            ['Masterbatch Perú E.I.R.L.', '20601239873', 'pedidos@masterbatchperu.test', 'Contado', 7],
            ['Distribuidora Plásticos Lima', '20658741236', 'ventas@displastlima.test', 'Crédito 30 días', 6],
        ];
        foreach ($provs as [$nombre, $ruc, $email, $cond, $dias]) {
            $row = DB::table('providers')->where('company_id', $this->companyId)->where('name', $nombre)->first();
            $data = [
                'company_id' => $this->companyId, 'name' => $nombre, 'ruc' => $ruc,
                'contact_email' => $email, 'email' => $email, 'phone' => '+51 1 555 0100',
                'payment_terms' => $cond, 'delivery_days' => $dias, 'status' => 'activo',
                'active' => true, 'quality_score' => 90, 'on_time_rate' => 95,
                'address' => 'Av. Industrial 100, Lima', 'updated_at' => $this->now,
            ];
            if ($row) {
                DB::table('providers')->where('id', $row->id)->update($data);
                $this->providerIds[] = $row->id;
            } else {
                $this->providerIds[] = DB::table('providers')->insertGetId($data + ['created_at' => $this->now]);
            }
        }
    }

    private function seedCategoriasYProductos()
    {
        $catNames = ['Bolsas', 'Mangas y films', 'Agro y minería', 'Amarres'];
        $catId = [];
        foreach ($catNames as $name) {
            $row = DB::table('categories')->where('company_id', $this->companyId)->where('name', $name)->first();
            $catId[$name] = $row ? $row->id
                : DB::table('categories')->insertGetId(['name' => $name, 'company_id' => $this->companyId, 'created_at' => $this->now, 'updated_at' => $this->now]);
        }

        // [nombre, categoría, presentación, precio, costo, stock, min]
        $prods = [
            ['Bolsa asa camiseta',             'Bolsas',         'Paquete x100',  0.35, 0.24, 5000, 500],
            ['Bolsa asa troquel',              'Bolsas',         'Paquete x100',  0.42, 0.30, 4000, 500],
            ['Bolsa asa reforzada',            'Bolsas',         'Paquete x100',  0.55, 0.40, 3000, 400],
            ['Bolsa biodegradable',            'Bolsas',         'Paquete x100',  0.60, 0.45, 2500, 300],
            ['Bolsa celofán',                  'Bolsas',         'Rollo 500 g',   0.30, 0.20, 3500, 400],
            ['Bolsa con adhesivo',             'Bolsas',         'Paquete x100',  0.28, 0.18, 3000, 300],
            ['Bolsa de polietileno',           'Bolsas',         'Kilo',          0.18, 0.11, 8000, 800],
            ['Bolsa liner',                    'Bolsas',         'Unidad',        0.65, 0.48, 1500, 200],
            ['Bolsa notex',                    'Bolsas',         'Unidad',        0.75, 0.55, 1200, 150],
            ['Bolsa para basura',              'Bolsas',         'Paquete x10',   0.40, 0.28, 6000, 600],
            ['Bolsa para hielo',               'Bolsas',         'Kilo',          0.22, 0.14, 4000, 500],
            ['Bolsa pavonada',                 'Bolsas',         'Paquete x100',  0.33, 0.22, 3000, 300],
            ['Bolsa trilaminada',              'Bolsas',         'Unidad',        0.85, 0.64, 1000, 150],
            ['Bolsa ziploc',                   'Bolsas',         'Paquete x50',   0.45, 0.32, 3500, 400],
            ['Termocontraíble de PVC',         'Mangas y films', 'Rollo 1 kg',    0.50, 0.36,  900, 100],
            ['Termocontraíble de polietileno', 'Mangas y films', 'Rollo 1 kg',    0.48, 0.34,  900, 100],
            ['Stretch film',                   'Mangas y films', 'Rollo 500 mm', 12.90, 9.80,  250,  40],
            ['Saco de rafia',                  'Mangas y films', 'Unidad',        1.20, 0.85, 2000, 250],
            ['Manga plástica',                 'Mangas y films', 'Rollo 1 kg',    0.38, 0.26, 1500, 200],
            ['Bolsa para almácigo',            'Agro y minería', 'Paquete x100',  0.25, 0.16, 2500, 300],
            ['Bolsa para muestreo minero',     'Agro y minería', 'Unidad',        0.70, 0.50, 1200, 150],
            ['Manga flexible para riego',      'Agro y minería', 'Rollo 100 m',   0.90, 0.66,  600,  80],
            ['Malla raschel',                  'Agro y minería', 'Rollo 2 m',     3.50, 2.60,  200,  30],
            ['Amarres plastificados',          'Amarres',        'Paquete x100',  4.20, 3.10,  400,  60],
        ];

        $hasCol = fn ($c) => Schema::hasColumn('products', $c);
        $i = 0;
        foreach ($prods as [$name, $cat, $presentation, $price, $cost, $stock, $min]) {
            $i++;
            $provider = $this->providerIds[($i - 1) % max(1, count($this->providerIds))] ?? null;
            $data = [
                'name' => $name, 'company_id' => $this->companyId, 'category_id' => $catId[$cat] ?? null,
                'presentation' => $presentation, 'price' => $price, 'cost' => $cost,
                'stock' => $stock, 'min_stock' => $min, 'updated_at' => $this->now,
            ];
            if ($hasCol('provider_id'))   $data['provider_id'] = $provider;
            if ($hasCol('status'))        $data['status'] = 'activo';
            if ($hasCol('sale'))          $data['sale'] = 'venta_libre';
            if ($hasCol('active'))        $data['active'] = 'activo';
            if ($hasCol('igv_condition')) $data['igv_condition'] = 'gravado';
            if ($hasCol('barcode'))       $data['barcode'] = '279' . str_pad((string) $i, 10, '0', STR_PAD_LEFT);
            if ($hasCol('code'))          $data['code'] = 'PEC-' . str_pad((string) $i, 3, '0', STR_PAD_LEFT);
            if ($hasCol('location'))      $data['location'] = 'Almacén';

            $row = DB::table('products')->where('company_id', $this->companyId)->where('name', $name)->first();
            $this->productIds[$i] = $row ? tap($row->id, fn ($id) => DB::table('products')->where('id', $id)->update($data))
                                         : DB::table('products')->insertGetId($data + ['created_at' => $this->now]);

            if (Schema::hasTable('product_lots')
                && ! DB::table('product_lots')->where('product_id', $this->productIds[$i])->exists()) {
                $expiry = now()->addYears(3)->toDateString();
                DB::table('product_lots')->insert([
                    'company_id' => $this->companyId, 'product_id' => $this->productIds[$i],
                    'lot' => 'PEC-L' . str_pad((string) $i, 3, '0', STR_PAD_LEFT),
                    'expiry' => $expiry, 'expiry_date' => $expiry,
                    'stock' => $stock, 'qty' => $stock, 'qty_available' => $stock, 'qty_reserved' => 0,
                    'min_stock' => $min, 'cost' => $cost, 'price' => $price,
                    'status' => 'activo', 'quality_status' => 'aprobado', 'location' => 'Almacén',
                    'created_at' => $this->now, 'updated_at' => $this->now,
                ]);
            }
        }
    }

    private function seedStockSucursal()
    {
        if (! Schema::hasTable('product_stock') || ! $this->branchId) return;
        $prods = DB::table('products')->where('company_id', $this->companyId)->get();
        foreach ($prods as $p) {
            DB::table('product_stock')->updateOrInsert(
                ['branch_id' => $this->branchId, 'product_id' => $p->id],
                ['company_id' => $this->companyId, 'stock' => $p->stock, 'min_stock' => $p->min_stock,
                 'created_at' => $this->now, 'updated_at' => $this->now]
            );
        }
    }

    // ───────────────────────────── clientes ─────────────────────────────

    private function seedClientes()
    {
        if (! Schema::hasTable('customers')) return;
        $clientes = [
            ['20123456789', 'RUC', 'Ferretería El Tornillo S.A.C.', '987 111 222', 'Av. Grau 120, Ate'],
            ['20234567890', 'RUC', 'Restaurante Sabor Criollo E.I.R.L.', '987 222 333', 'Av. La Molina 340, La Molina'],
            ['20345678901', 'RUC', 'Agroindustrias del Sur S.A.C.', '987 333 444', 'Carretera Central Km 20, Ate'],
            ['20456789012', 'RUC', 'Distribuidora Santa Rosa', '987 444 555', 'Jr. Comercio 55, Santa Anita'],
            ['20567890123', 'RUC', 'Constructora Los Andes S.A.', '987 555 666', 'Av. Javier Prado 1200, San Borja'],
            ['20987654321', 'RUC', 'Mercados Unidos S.A.C.', '987 666 777', 'Mercado Mayorista, Santa Anita'],
            ['45678901', 'DNI', 'María Quispe Ramos', '987 777 888', 'Calle Los Olivos 12, Ate'],
            ['46789012', 'DNI', 'Juan Carlos Mamani', '987 888 999', 'Av. Perú 890, San Juan de Lurigancho'],
            ['47890123', 'DNI', 'Rosa Elena Condori', '987 999 000', 'Jr. Amazonas 45, Ate'],
            ['48901234', 'DNI', 'Pedro Huanca Flores', '986 111 333', 'Calle Las Flores 78, Chaclacayo'],
            ['49012345', 'DNI', 'Carmen Apaza Loza', '986 222 444', 'Av. Los Ángeles 230, Ate'],
            ['40123456', 'DNI', 'Luis Alberto Cari', '986 333 555', 'Jr. Puno 56, Santa Anita'],
        ];
        foreach ($clientes as $idx => [$doc, $tipo, $nombre, $tel, $dir]) {
            DB::table('customers')->updateOrInsert(
                ['company_id' => $this->companyId, 'customer_document' => $doc],
                [
                    'document_type' => $tipo, 'customer_name' => $nombre,
                    'phone' => $tel, 'address' => $dir, 'email' => null,
                    'source' => 'pos', 'status' => 'activo',
                    'sales_count' => 0, 'total_spent' => 0,
                    'code' => 'CL-' . str_pad((string) ($idx + 1), 3, '0', STR_PAD_LEFT),
                    'created_at' => $this->now, 'updated_at' => $this->now,
                ]
            );
        }

        // Fidelidad para los tres primeros.
        if (Schema::hasTable('customer_loyalty_accounts')) {
            foreach (array_slice($clientes, 0, 3) as [$doc, , $nombre]) {
                DB::table('customer_loyalty_accounts')->updateOrInsert(
                    ['customer_document' => $doc],
                    ['customer_name' => $nombre, 'level' => 'plata', 'points_balance' => 120,
                     'points_lifetime' => 480, 'status' => 'activo',
                     'created_at' => $this->now, 'updated_at' => $this->now]
                );
            }
        }
    }

    // ───────────────────────────── caja ─────────────────────────────

    /** ¿Hay ya un turno de caja abierto para esta sucursal/terminal? */
    private function cajaAbierta(): bool
    {
        return DB::table('cash_sessions')->where('company_id', $this->companyId)
            ->where('branch_id', $this->branchId)->where('status', 'open')->exists();
    }

    private function seedCaja()
    {
        if (! Schema::hasTable('cash_sessions')) return;
        // Si ya hay datos de caja, no se toca (idempotente).
        if (DB::table('cash_sessions')->where('company_id', $this->companyId)->exists()) return;

        $terminal = 'CAJA-01';
        $store = 'PRINCIPAL';

        // Histórico: dos turnos por día, 14 días hacia atrás.
        for ($d = 14; $d >= 1; $d--) {
            foreach ([['M', 'mañana', 500, '08:00', '14:00'], ['T', 'tarde', 200, '14:00', '20:00']] as [$suf, $shift, $apertura, $h1, $h2]) {
                $dia = date('Y-m-d', strtotime("-{$d} days"));
                $ventas = rand(900, 2200);
                DB::table('cash_sessions')->insert([
                    'code' => "PEC-CAJ-{$dia}-{$suf}", 'user_id' => $this->adminId, 'shift' => $shift,
                    'opening_amount' => $apertura, 'total_sales' => $ventas,
                    'expected_cash' => round($ventas * 0.5, 2), 'counted_cash' => round($ventas * 0.5, 2),
                    'counted_yape' => round($ventas * 0.3, 2), 'counted_plin' => round($ventas * 0.1, 2),
                    'counted_card' => round($ventas * 0.1, 2), 'difference' => 0,
                    'status' => 'closed', 'terminal_code' => $terminal, 'store_code' => $store,
                    'currency' => 'PEN', 'company_id' => $this->companyId, 'branch_id' => $this->branchId,
                    'opened_at' => "{$dia} {$h1}:00", 'closed_at' => "{$dia} {$h2}:00",
                    'created_at' => $this->now, 'updated_at' => $this->now,
                ]);
            }
        }

        // Turno ABIERTO de hoy, para que el POS venda sin tener que abrirlo a mano.
        $hoy = date('Y-m-d');
        DB::table('cash_sessions')->insert([
            'code' => "PEC-CAJ-{$hoy}-M", 'user_id' => $this->adminId, 'shift' => 'mañana',
            'opening_amount' => 500, 'total_sales' => 0, 'expected_cash' => 0, 'difference' => 0,
            'status' => 'open', 'terminal_code' => $terminal, 'store_code' => $store,
            'currency' => 'PEN', 'company_id' => $this->companyId, 'branch_id' => $this->branchId,
            'opened_by_name' => 'Administrador Pecolsa', 'opened_at' => "{$hoy} 08:00:00",
            'created_at' => $this->now, 'updated_at' => $this->now,
        ]);
    }

    // ───────────────────────────── ventas ─────────────────────────────

    private function seedVentas()
    {
        if (! Schema::hasTable('sales') || ! Schema::hasTable('sale_items')) return;
        if (DB::table('sales')->where('company_id', $this->companyId)->exists()) return;

        $products = DB::table('products')->where('company_id', $this->companyId)->orderBy('id')->get();
        if ($products->isEmpty()) return;
        $customers = DB::table('customers')->where('company_id', $this->companyId)->get();
        $sessions = DB::table('cash_sessions')->where('company_id', $this->companyId)->orderBy('id')->get();
        if ($sessions->isEmpty()) return;

        $metodos = ['efectivo', 'efectivo', 'yape', 'plin', 'tarjeta', 'transferencia'];
        $corr = ['B001' => 0, 'F001' => 0];
        $creadas = 0;

        foreach ($sessions as $s) {
            $numVentas = rand(3, 6);
            $horaBase = strtotime($s->opened_at) + 600;
            for ($i = 0; $i < $numVentas; $i++) {
                $fecha = date('Y-m-d H:i:s', $horaBase + ($i * rand(700, 1500)));
                $cliente = $customers->isNotEmpty() ? $customers->random() : null;
                $tipo = (rand(1, 10) <= 8) ? 'boleta' : 'factura';
                $serie = $tipo === 'boleta' ? 'B001' : 'F001';
                $metodo = $metodos[array_rand($metodos)];
                $corr[$serie]++;

                $items = [];
                $total = 0;
                foreach ((array) array_rand($products->keys()->toArray(), min(rand(1, 4), $products->count())) as $k) {
                    $p = $products[$k];
                    $qty = rand(2, 40);
                    $unit = (float) $p->price;
                    $sub = round($qty * $unit, 2);
                    $total += $sub;
                    $items[] = ['product' => $p, 'qty' => $qty, 'unit' => $unit, 'total' => $sub];
                }
                $base = round($total / 1.18, 2);
                $igv = round($total - $base, 2);
                $numero = $serie . '-' . str_pad((string) $corr[$serie], 8, '0', STR_PAD_LEFT);

                $saleId = DB::table('sales')->insertGetId([
                    'cash_session_id' => $s->id, 'user_id' => $this->adminId, 'number' => $numero,
                    'document_type' => $tipo, 'customer_id' => $cliente?->id,
                    'customer_name' => $cliente?->customer_name ?? 'Cliente varios',
                    'customer_document' => $cliente?->customer_document,
                    'payment_method' => $metodo, 'base' => $base, 'igv' => $igv, 'total' => $total,
                    'status' => 'emitido', 'sunat_status' => $tipo === 'factura' ? 'aceptado' : 'pendiente_envio',
                    'series' => $serie, 'correlative' => $corr[$serie], 'company_ruc' => '20601234567',
                    'terminal_code' => 'CAJA-01', 'company_id' => $this->companyId, 'branch_id' => $this->branchId,
                    'created_at' => $fecha, 'updated_at' => $fecha,
                ]);

                foreach ($items as $it) {
                    $lot = DB::table('product_lots')->where('product_id', $it['product']->id)->first();
                    DB::table('sale_items')->insert([
                        'sale_id' => $saleId, 'product_id' => $it['product']->id,
                        'product_lot_id' => $lot?->id, 'product_name' => $it['product']->name,
                        'lot' => $lot?->lot, 'qty' => $it['qty'], 'unit_price' => $it['unit'],
                        'total' => $it['total'], 'company_id' => $this->companyId,
                        'created_at' => $fecha, 'updated_at' => $fecha,
                    ]);
                }

                // El turno abierto suma sus ventas del día.
                if ($s->status === 'open') {
                    DB::table('cash_sessions')->where('id', $s->id)->increment('total_sales', $total);
                    DB::table('cash_sessions')->where('id', $s->id)->increment('expected_cash', $metodo === 'efectivo' ? $total : 0);
                }
                $creadas++;
            }
        }

        // Deja las series apuntando al correlativo siguiente a lo sembrado.
        foreach ($corr as $serie => $ultimo) {
            DB::table('document_series')->where('company_id', $this->companyId)
                ->where('series', $serie)->update(['next_number' => $ultimo + 1, 'updated_at' => $this->now]);
        }

        $this->command?->info("  ventas sembradas: {$creadas}");
    }

    // ───────────────────────────── compras ─────────────────────────────

    private function seedCompras()
    {
        if (! Schema::hasTable('purchase_orders') || ! Schema::hasTable('purchase_order_items')) return;
        if (DB::table('purchase_orders')->where('company_id', $this->companyId)->exists()) return;
        if (empty($this->providerIds)) return;
        $products = DB::table('products')->where('company_id', $this->companyId)->orderBy('id')->get();
        if ($products->isEmpty()) return;

        $estados = ['recibido', 'recibido', 'recibido', 'pendiente'];
        for ($k = 0; $k < 6; $k++) {
            $prov = $this->providerIds[$k % count($this->providerIds)];
            $estado = $estados[$k % count($estados)];
            $fecha = date('Y-m-d', strtotime('-' . (24 - $k * 4) . ' days'));
            $code = 'OC-PEC-' . str_pad((string) ($k + 1), 4, '0', STR_PAD_LEFT);

            $orderId = DB::table('purchase_orders')->insertGetId([
                'provider_id' => $prov, 'user_id' => $this->adminId, 'code' => $code,
                'invoice' => 'F001-' . str_pad((string) (100 + $k), 5, '0', STR_PAD_LEFT),
                'document_type' => 'factura', 'date' => $fecha, 'status' => $estado, 'total' => 0,
                'payment_method' => 'credito', 'payment_terms' => '30 días',
                'expected_delivery_date' => date('Y-m-d', strtotime($fecha . ' +5 days')),
                'notes' => 'Compra de insumos y reposición de stock.',
                'company_id' => $this->companyId, 'branch_id' => $this->branchId,
                'created_at' => $this->now, 'updated_at' => $this->now,
            ]);

            $total = 0;
            $count = min(rand(3, 5), $products->count());
            $picked = $products->random($count);
            foreach ($picked as $idx => $p) {
                $qty = rand(50, 300);
                $cost = (float) $p->cost;
                $total += $qty * $cost;
                $expiry = date('Y-m-d', strtotime('+24 months'));
                DB::table('purchase_order_items')->insert([
                    'purchase_order_id' => $orderId, 'product_id' => $p->id,
                    'lot' => 'PEC-C' . str_pad((string) ($k + 1), 2, '0', STR_PAD_LEFT) . '-' . ($idx + 1),
                    'expiry' => $expiry, 'qty' => $qty, 'cost' => $cost,
                    'paid_qty' => $estado === 'recibido' ? $qty : 0, 'bonus_qty' => 0,
                    'line_type' => 'producto', 'status' => $estado, 'company_id' => $this->companyId,
                    'created_at' => $this->now, 'updated_at' => $this->now,
                ]);
            }
            DB::table('purchase_orders')->where('id', $orderId)->update([
                'total' => round($total, 2),
                'received_total' => $estado === 'recibido' ? round($total, 2) : 0,
                'pending_total' => $estado === 'recibido' ? 0 : round($total, 2),
                'updated_at' => $this->now,
            ]);
        }
    }

    // ───────────────────────────── cobranzas (créditos) ─────────────────────────────

    private function seedCobranzas()
    {
        if (! Schema::hasTable('accounts_receivable')) return;
        if (DB::table('accounts_receivable')->where('company_id', $this->companyId)->exists()) return;

        $clientes = DB::table('customers')->where('company_id', $this->companyId)
            ->where('document_type', 'RUC')->get();
        if ($clientes->isEmpty()) return;

        $plan = [
            [1500.00, 1500.00, '-5 days',  'pagado'],
            [2300.00, 1000.00, '+7 days',  'parcial'],
            [980.50,  0.00,    '-2 days',  'vencido'],
            [1750.00, 0.00,    '+12 days', 'pendiente'],
            [3200.00, 3200.00, '-20 days', 'pagado'],
        ];
        foreach ($plan as $i => [$monto, $pagado, $vencimiento, $estado]) {
            $cliente = $clientes[$i % $clientes->count()];
            $recId = DB::table('accounts_receivable')->insertGetId([
                'company_id' => $this->companyId, 'customer_id' => $cliente->id,
                'amount' => $monto, 'paid_amount' => $pagado,
                'due_date' => date('Y-m-d', strtotime($vencimiento)),
                'status' => $estado, 'notes' => 'Crédito de demostración.',
                'created_at' => $this->now, 'updated_at' => $this->now,
            ]);

            if ($pagado > 0 && Schema::hasTable('receivable_payments')) {
                $sesion = DB::table('cash_sessions')->where('company_id', $this->companyId)->where('status', 'closed')->value('id');
                DB::table('receivable_payments')->insert([
                    'company_id' => $this->companyId, 'receivable_id' => $recId,
                    'cash_session_id' => $sesion, 'user_id' => $this->adminId,
                    'amount' => $pagado, 'method' => 'efectivo', 'reference' => 'ABONO-DEMO',
                    'created_at' => $this->now, 'updated_at' => $this->now,
                ]);
            }
        }
    }

    // ───────────────────────────── precios y promociones ─────────────────────────────

    private function seedListasDePrecios()
    {
        if (! Schema::hasTable('supplier_price_lists') || empty($this->providerIds)) return;
        $products = DB::table('products')->where('company_id', $this->companyId)->orderBy('id')->limit(12)->get();
        foreach ($products as $p) {
            foreach (array_slice($this->providerIds, 0, 2) as $j => $prov) {
                $precio = round((float) $p->cost * (1 + $j * 0.05), 2);
                DB::table('supplier_price_lists')->updateOrInsert(
                    ['provider_id' => $prov, 'product_id' => $p->id, 'supplier_sku' => 'PEC-' . $prov . '-' . $p->id],
                    [
                        'supplier_barcode' => $p->barcode, 'variant' => $p->presentation ?: 'Estándar',
                        'min_qty' => $j === 0 ? 1 : 24, 'price' => $precio,
                        'volume_discount' => $j === 0 ? 'Sin descuento' : '3% desde 100 unidades',
                        'lead_time_days' => 4, 'payment_terms' => 'Crédito 30 días',
                        'valid_from' => date('Y-m-d'), 'valid_until' => date('Y-m-d', strtotime('+6 months')),
                        'status' => 'vigente', 'tax_included' => true, 'company_id' => $this->companyId,
                        'created_at' => $this->now, 'updated_at' => $this->now,
                    ]
                );
            }
        }
    }

    private function seedPromociones()
    {
        if (! Schema::hasTable('sale_promotions')) return;
        $promos = [
            ['PEC-MAYOREO10', '10% en compras por mayor', 'descuento_monto', 10, 500.0, 'Descuento del 10% en compras desde S/ 500.'],
            ['PEC-PACK6X5',   'Paga 5, lleva 6 (paquetes)', 'combina', 0, 0, 'Lleva 6 paquetes y paga 5 en bolsas de basura.'],
            ['PEC-ENVIOGRATIS', 'Envío gratis en Lima', 'envio_gratis', 0, 800.0, 'Envío gratuito en Lima en pedidos desde S/ 800.'],
        ];
        foreach ($promos as [$code, $name, $tipo, $pct, $min, $desc]) {
            DB::table('sale_promotions')->updateOrInsert(
                ['code' => $code],
                [
                    'name' => $name, 'type' => $tipo, 'description' => $desc, 'value' => $pct,
                    'discount_percent' => $pct, 'min_amount' => $min, 'status' => 'activo',
                    'auto_apply' => true, 'stackable' => false, 'priority' => 5,
                    'valid_from' => date('Y-m-d', strtotime('-10 days')),
                    'valid_until' => date('Y-m-d', strtotime('+6 months')),
                    'company_id' => $this->companyId, 'created_at' => $this->now, 'updated_at' => $this->now,
                ]
            );
        }
    }

    // ───────────────────────────── metas ─────────────────────────────

    private function seedMetas()
    {
        $raw = DB::table('companies')->where('id', $this->companyId)->value('config_json');
        $cfg = is_array($raw) ? $raw : (json_decode((string) $raw, true) ?: []);
        if (! is_array($cfg)) $cfg = [];
        if (! isset($cfg['salesGoalsByMonth']) || ! is_array($cfg['salesGoalsByMonth'])) {
            $cfg['salesGoalsByMonth'] = [];
        }
        for ($m = 3; $m >= 0; $m--) {
            $periodo = date('Y-m', strtotime("-{$m} months"));
            if (! empty($cfg['salesGoalsByMonth'][$periodo]['branchGoal'])) continue;
            $cfg['salesGoalsByMonth'][$periodo]['branchGoal'] = round(rand(30000, 60000), 2);
        }
        DB::table('companies')->where('id', $this->companyId)
            ->update(['config_json' => json_encode($cfg), 'updated_at' => now()]);
    }
}
