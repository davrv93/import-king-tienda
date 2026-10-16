<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class DemoDataSeeder extends Seeder
{
    private $now;
    private $companyId = 1;

    public function run()
    {
        $this->now = now();
        DB::beginTransaction();
        try {
            $this->seedCompany();
            $this->seedProviders();
            $this->seedCategories();
            $this->seedProducts();
            $this->seedProductLots();
            $this->updateProductStocks();
            $this->seedCustomers();
            $this->seedCashSessions();
            $this->seedSalesAndItems();
            $this->seedPurchaseOrders();
            DB::commit();
            $this->command->info('DemoDataSeeder completado exitosamente.');
        } catch (\Throwable $e) {
            DB::rollBack();
            $this->command->error('Error en DemoDataSeeder: ' . $e->getMessage());
            throw $e;
        }
    }

    private function seedCompany()
    {
        if (!Schema::hasTable('companies')) return;
        $exists = DB::table('companies')->where('id', $this->companyId)->exists();
        if (!$exists) {
            DB::table('companies')->insert([
                'id'          => $this->companyId,
                'name'        => 'Botica San José EIRL',
                'ruc'         => '20601234567',
                'address'     => 'Jr. Lima 245, Juliaca, Puno',
                'phone'       => '051-321456',
                'email'       => 'botica.sanjose@gmail.com',
                'mascot'      => 'saludsito',
                'created_at'  => $this->now,
                'updated_at'  => $this->now,
            ]);
        }
    }

    private function resetSequence(string $table): void
    {
        try {
            DB::statement("SELECT setval('{$table}_id_seq', COALESCE((SELECT MAX(id) FROM \"{$table}\"), 1))");
        } catch (\Throwable $e) {
            // sequence may not exist (SQLite, etc.)
        }
    }

    private function seedProviders()
    {
        $names = ['DECO S.A.C.', 'Albis S.A.', 'Perufarma S.A.', 'Distribuidora QUIMICA SUIZA'];
        $this->resetSequence('providers');
        foreach ($names as $name) {
            if (!DB::table('providers')->where('name', $name)->exists()) {
                DB::table('providers')->insert(['name' => $name, 'created_at' => $this->now, 'updated_at' => $this->now]);
            }
        }
    }

    private function seedCategories()
    {
        $cats = [
            'Analgésicos', 'Antibióticos', 'Antihistamínicos', 'Vitaminas y Suplementos',
            'Antiinflamatorios', 'Antihipertensivos', 'Antidiabéticos', 'Antiparasitarios',
            'Dermatología', 'Gastrointestinales',
        ];
        $this->resetSequence('categories');
        foreach ($cats as $c) {
            if (!DB::table('categories')->where('name', $c)->exists()) {
                DB::table('categories')->insert(['name' => $c, 'created_at' => $this->now, 'updated_at' => $this->now]);
            }
        }
    }

    private function seedProducts()
    {
        $catId  = fn($n) => DB::table('categories')->where('name', $n)->value('id');
        $provId = fn($n) => DB::table('providers')->where('name', $n)->value('id');

        $products = [
            // Analgésicos
            ['name'=>'Paracetamol 500mg Tabletas','generic_name'=>'Paracetamol','presentation'=>'Tabletas x 100','concentration'=>'500mg','pharmaceutical_form'=>'Tableta','price'=>0.30,'cost'=>0.12,'min_stock'=>50,'category'=>'Analgésicos','provider'=>'DECO S.A.C.','sale'=>'venta_libre'],
            ['name'=>'Ibuprofeno 400mg Tabletas','generic_name'=>'Ibuprofeno','presentation'=>'Tabletas x 100','concentration'=>'400mg','pharmaceutical_form'=>'Tableta','price'=>0.50,'cost'=>0.20,'min_stock'=>40,'category'=>'Antiinflamatorios','provider'=>'Albis S.A.','sale'=>'venta_libre'],
            ['name'=>'Tramadol 50mg Cápsulas','generic_name'=>'Tramadol HCl','presentation'=>'Cápsulas x 20','concentration'=>'50mg','pharmaceutical_form'=>'Cápsula','price'=>1.80,'cost'=>0.90,'min_stock'=>10,'category'=>'Analgésicos','provider'=>'Perufarma S.A.','sale'=>'con_receta','controlled'=>true],
            ['name'=>'Metamizol 575mg Tabletas','generic_name'=>'Metamizol sódico','presentation'=>'Tabletas x 20','concentration'=>'575mg','pharmaceutical_form'=>'Tableta','price'=>0.45,'cost'=>0.18,'min_stock'=>30,'category'=>'Analgésicos','provider'=>'DECO S.A.C.','sale'=>'venta_libre'],
            ['name'=>'Ketorolaco 10mg Tabletas','generic_name'=>'Ketorolaco trometamol','presentation'=>'Tabletas x 20','concentration'=>'10mg','pharmaceutical_form'=>'Tableta','price'=>0.90,'cost'=>0.35,'min_stock'=>15,'category'=>'Antiinflamatorios','provider'=>'Albis S.A.','sale'=>'con_receta'],
            // Antibióticos
            ['name'=>'Amoxicilina 500mg Cápsulas','generic_name'=>'Amoxicilina','presentation'=>'Cápsulas x 21','concentration'=>'500mg','pharmaceutical_form'=>'Cápsula','price'=>0.85,'cost'=>0.35,'min_stock'=>30,'category'=>'Antibióticos','provider'=>'Perufarma S.A.','sale'=>'con_receta'],
            ['name'=>'Azitromicina 500mg Tabletas','generic_name'=>'Azitromicina dihidrato','presentation'=>'Tabletas x 3','concentration'=>'500mg','pharmaceutical_form'=>'Tableta','price'=>3.20,'cost'=>1.50,'min_stock'=>20,'category'=>'Antibióticos','provider'=>'DECO S.A.C.','sale'=>'con_receta'],
            ['name'=>'Ciprofloxacino 500mg Tabletas','generic_name'=>'Ciprofloxacino HCl','presentation'=>'Tabletas x 10','concentration'=>'500mg','pharmaceutical_form'=>'Tableta','price'=>1.10,'cost'=>0.45,'min_stock'=>20,'category'=>'Antibióticos','provider'=>'Albis S.A.','sale'=>'con_receta'],
            ['name'=>'Metronidazol 500mg Tabletas','generic_name'=>'Metronidazol','presentation'=>'Tabletas x 14','concentration'=>'500mg','pharmaceutical_form'=>'Tableta','price'=>0.60,'cost'=>0.22,'min_stock'=>20,'category'=>'Antibióticos','provider'=>'Perufarma S.A.','sale'=>'con_receta'],
            // Antihistamínicos
            ['name'=>'Loratadina 10mg Tabletas','generic_name'=>'Loratadina','presentation'=>'Tabletas x 10','concentration'=>'10mg','pharmaceutical_form'=>'Tableta','price'=>0.70,'cost'=>0.25,'min_stock'=>25,'category'=>'Antihistamínicos','provider'=>'DECO S.A.C.','sale'=>'venta_libre'],
            ['name'=>'Cetirizina 10mg Tabletas','generic_name'=>'Cetirizina dihidrocloruro','presentation'=>'Tabletas x 10','concentration'=>'10mg','pharmaceutical_form'=>'Tableta','price'=>0.65,'cost'=>0.22,'min_stock'=>20,'category'=>'Antihistamínicos','provider'=>'Albis S.A.','sale'=>'venta_libre'],
            ['name'=>'Clorfeniramina 4mg Tabletas','generic_name'=>'Clorfeniramina maleato','presentation'=>'Tabletas x 20','concentration'=>'4mg','pharmaceutical_form'=>'Tableta','price'=>0.20,'cost'=>0.07,'min_stock'=>30,'category'=>'Antihistamínicos','provider'=>'DECO S.A.C.','sale'=>'venta_libre'],
            // Vitaminas
            ['name'=>'Vitamina C 1000mg Tabletas Efervescentes','generic_name'=>'Ácido ascórbico','presentation'=>'Tabletas x 10','concentration'=>'1000mg','pharmaceutical_form'=>'Tableta efervescente','price'=>1.50,'cost'=>0.60,'min_stock'=>20,'category'=>'Vitaminas y Suplementos','provider'=>'Perufarma S.A.','sale'=>'venta_libre'],
            ['name'=>'Vitamina D3 1000 UI Tabletas','generic_name'=>'Colecalciferol','presentation'=>'Tabletas x 30','concentration'=>'1000 UI','pharmaceutical_form'=>'Tableta','price'=>0.90,'cost'=>0.35,'min_stock'=>15,'category'=>'Vitaminas y Suplementos','provider'=>'Distribuidora QUIMICA SUIZA','sale'=>'venta_libre'],
            ['name'=>'Complejo B Tabletas','generic_name'=>'Complejo vitamínico B','presentation'=>'Tabletas x 30','concentration'=>'Multidosis','pharmaceutical_form'=>'Tableta','price'=>0.60,'cost'=>0.22,'min_stock'=>20,'category'=>'Vitaminas y Suplementos','provider'=>'DECO S.A.C.','sale'=>'venta_libre'],
            ['name'=>'Hierro + Ácido Fólico Grageas','generic_name'=>'Sulfato ferroso + Ácido fólico','presentation'=>'Grageas x 30','concentration'=>'60mg+0.4mg','pharmaceutical_form'=>'Gragea','price'=>0.55,'cost'=>0.20,'min_stock'=>25,'category'=>'Vitaminas y Suplementos','provider'=>'Perufarma S.A.','sale'=>'venta_libre'],
            // Antihipertensivos
            ['name'=>'Enalapril 10mg Tabletas','generic_name'=>'Enalapril maleato','presentation'=>'Tabletas x 20','concentration'=>'10mg','pharmaceutical_form'=>'Tableta','price'=>0.40,'cost'=>0.15,'min_stock'=>30,'category'=>'Antihipertensivos','provider'=>'Albis S.A.','sale'=>'con_receta'],
            ['name'=>'Losartán 50mg Tabletas','generic_name'=>'Losartán potásico','presentation'=>'Tabletas x 30','concentration'=>'50mg','pharmaceutical_form'=>'Tableta','price'=>0.55,'cost'=>0.20,'min_stock'=>25,'category'=>'Antihipertensivos','provider'=>'Distribuidora QUIMICA SUIZA','sale'=>'con_receta'],
            ['name'=>'Amlodipino 5mg Tabletas','generic_name'=>'Amlodipino besilato','presentation'=>'Tabletas x 30','concentration'=>'5mg','pharmaceutical_form'=>'Tableta','price'=>0.45,'cost'=>0.16,'min_stock'=>20,'category'=>'Antihipertensivos','provider'=>'DECO S.A.C.','sale'=>'con_receta'],
            // Antidiabéticos
            ['name'=>'Metformina 850mg Tabletas','generic_name'=>'Clorhidrato de metformina','presentation'=>'Tabletas x 30','concentration'=>'850mg','pharmaceutical_form'=>'Tableta','price'=>0.35,'cost'=>0.12,'min_stock'=>25,'category'=>'Antidiabéticos','provider'=>'Perufarma S.A.','sale'=>'con_receta'],
            ['name'=>'Glibenclamida 5mg Tabletas','generic_name'=>'Glibenclamida','presentation'=>'Tabletas x 30','concentration'=>'5mg','pharmaceutical_form'=>'Tableta','price'=>0.30,'cost'=>0.10,'min_stock'=>20,'category'=>'Antidiabéticos','provider'=>'Albis S.A.','sale'=>'con_receta'],
            // Antiparasitarios
            ['name'=>'Albendazol 400mg Tabletas','generic_name'=>'Albendazol','presentation'=>'Tabletas x 2','concentration'=>'400mg','pharmaceutical_form'=>'Tableta','price'=>3.50,'cost'=>1.50,'min_stock'=>15,'category'=>'Antiparasitarios','provider'=>'DECO S.A.C.','sale'=>'venta_libre'],
            ['name'=>'Mebendazol 100mg Tabletas','generic_name'=>'Mebendazol','presentation'=>'Tabletas x 6','concentration'=>'100mg','pharmaceutical_form'=>'Tableta','price'=>2.80,'cost'=>1.10,'min_stock'=>15,'category'=>'Antiparasitarios','provider'=>'Perufarma S.A.','sale'=>'venta_libre'],
            // Dermatología
            ['name'=>'Clotrimazol 1% Crema','generic_name'=>'Clotrimazol','presentation'=>'Tubo 20g','concentration'=>'1%','pharmaceutical_form'=>'Crema','price'=>8.50,'cost'=>3.80,'min_stock'=>10,'category'=>'Dermatología','provider'=>'Albis S.A.','sale'=>'venta_libre'],
            ['name'=>'Hidrocortisona 1% Crema','generic_name'=>'Hidrocortisona','presentation'=>'Tubo 10g','concentration'=>'1%','pharmaceutical_form'=>'Crema','price'=>6.50,'cost'=>2.80,'min_stock'=>8,'category'=>'Dermatología','provider'=>'Distribuidora QUIMICA SUIZA','sale'=>'venta_libre'],
            // Gastrointestinales
            ['name'=>'Omeprazol 20mg Cápsulas','generic_name'=>'Omeprazol','presentation'=>'Cápsulas x 14','concentration'=>'20mg','pharmaceutical_form'=>'Cápsula','price'=>1.20,'cost'=>0.50,'min_stock'=>25,'category'=>'Gastrointestinales','provider'=>'DECO S.A.C.','sale'=>'venta_libre'],
            ['name'=>'Metoclopramida 10mg Tabletas','generic_name'=>'Metoclopramida HCl','presentation'=>'Tabletas x 20','concentration'=>'10mg','pharmaceutical_form'=>'Tableta','price'=>0.40,'cost'=>0.14,'min_stock'=>20,'category'=>'Gastrointestinales','provider'=>'Perufarma S.A.','sale'=>'venta_libre'],
            ['name'=>'Loperamida 2mg Cápsulas','generic_name'=>'Loperamida HCl','presentation'=>'Cápsulas x 6','concentration'=>'2mg','pharmaceutical_form'=>'Cápsula','price'=>1.80,'cost'=>0.70,'min_stock'=>15,'category'=>'Gastrointestinales','provider'=>'Albis S.A.','sale'=>'venta_libre'],
            ['name'=>'Ranitidina 150mg Tabletas','generic_name'=>'Ranitidina HCl','presentation'=>'Tabletas x 10','concentration'=>'150mg','pharmaceutical_form'=>'Tableta','price'=>0.60,'cost'=>0.22,'min_stock'=>20,'category'=>'Gastrointestinales','provider'=>'DECO S.A.C.','sale'=>'venta_libre'],
            ['name'=>'Sales de Rehidratación Oral','generic_name'=>'Sales de rehidratación oral','presentation'=>'Sobres x 10','concentration'=>'WHO-ORS','pharmaceutical_form'=>'Polvo para solución','price'=>1.20,'cost'=>0.45,'min_stock'=>30,'category'=>'Gastrointestinales','provider'=>'Perufarma S.A.','sale'=>'venta_libre'],
            // Stock bajo para testear alertas (estos 3 van a estar casi sin stock)
            ['name'=>'Diclofenaco 75mg/3ml Inyectable','generic_name'=>'Diclofenaco sódico','presentation'=>'Ampollas x 3','concentration'=>'75mg/3ml','pharmaceutical_form'=>'Solución inyectable','price'=>2.80,'cost'=>1.10,'min_stock'=>10,'category'=>'Antiinflamatorios','provider'=>'Distribuidora QUIMICA SUIZA','sale'=>'venta_libre'],
            ['name'=>'Dexametasona 4mg/2ml Inyectable','generic_name'=>'Dexametasona','presentation'=>'Ampollas x 1','concentration'=>'4mg/2ml','pharmaceutical_form'=>'Solución inyectable','price'=>3.50,'cost'=>1.40,'min_stock'=>8,'category'=>'Antiinflamatorios','provider'=>'Distribuidora QUIMICA SUIZA','sale'=>'con_receta'],
            ['name'=>'Insulina NPH 100UI/ml','generic_name'=>'Insulina isofánica humana','presentation'=>'Frasco 10ml','concentration'=>'100UI/ml','pharmaceutical_form'=>'Solución inyectable','price'=>32.00,'cost'=>18.00,'min_stock'=>5,'category'=>'Antidiabéticos','provider'=>'Distribuidora QUIMICA SUIZA','sale'=>'con_receta','cold_chain'=>true],
        ];

        $this->resetSequence('products');
        foreach ($products as $p) {
            $catId  = DB::table('categories')->where('name', $p['category'])->value('id');
            $provId = DB::table('providers')->where('name', $p['provider'])->value('id');

            $existing = DB::table('products')->where('name', $p['name'])->first();
            if (!$existing) {
                DB::table('products')->insert([
                    'name'                => $p['name'],
                    'generic_name'        => $p['generic_name'],
                    'presentation'        => $p['presentation'],
                    'concentration'       => $p['concentration'],
                    'pharmaceutical_form' => $p['pharmaceutical_form'],
                    'price'               => $p['price'],
                    'cost'                => $p['cost'],
                    'min_stock'           => $p['min_stock'],
                    'stock'               => 0,
                    'category_id'         => $catId,
                    'provider_id'         => $provId,
                    'status'              => 'ok',
                    'sale'                => $p['sale'],
                    'fefo'                => true,
                    'controlled'          => $p['controlled'] ?? false,
                    'cold_chain'          => $p['cold_chain'] ?? false,
                    'prescription_required' => ($p['sale'] === 'con_receta') ? true : false,
                    'manufacturer'        => $p['provider'],
                    'country_origin'      => 'PE',
                    'created_at'          => $this->now,
                    'updated_at'          => $this->now,
                ]);
            }
        }
    }

    private function seedProductLots()
    {
        $this->resetSequence('product_lots');
        $products = DB::table('products')->orderBy('id')->get();

        // Define lot scenarios per product index (0-based):
        // [stock, expiry_offset_months, min_stock_override]
        // negative offset = already expired (for testing), use positive
        $lotScenarios = [
            // idx 0 Paracetamol - good stock, 2 lots
            [[180, 24, null], [90, 18, null]],
            // idx 1 Ibuprofeno - good stock, 2 lots, 1 nearly expired
            [[120, 20, null], [40, 2, null]],
            // idx 2 Tramadol - medium stock
            [[35, 16, null]],
            // idx 3 Metamizol - good stock
            [[80, 22, null], [60, 14, null]],
            // idx 4 Ketorolaco - medium
            [[45, 18, null]],
            // idx 5 Amoxicilina - good stock, 2 lots
            [[90, 20, null], [50, 12, null]],
            // idx 6 Azitromicina - medium stock
            [[60, 18, null]],
            // idx 7 Ciprofloxacino - medium stock, 1 lot expiring soon
            [[70, 22, null], [20, 1.5, null]],
            // idx 8 Metronidazol - good stock
            [[85, 19, null]],
            // idx 9 Loratadina - good stock
            [[100, 24, null], [60, 16, null]],
            // idx 10 Cetirizina - good stock
            [[80, 20, null]],
            // idx 11 Clorfeniramina - medium
            [[70, 18, null]],
            // idx 12 Vitamina C - good stock
            [[120, 24, null], [80, 18, null]],
            // idx 13 Vitamina D3 - medium
            [[55, 20, null]],
            // idx 14 Complejo B - medium
            [[70, 16, null]],
            // idx 15 Hierro+Fólico - medium
            [[65, 18, null]],
            // idx 16 Enalapril - good stock
            [[90, 22, null], [50, 14, null]],
            // idx 17 Losartán - medium
            [[75, 20, null]],
            // idx 18 Amlodipino - medium
            [[65, 18, null]],
            // idx 19 Metformina - good stock
            [[100, 24, null], [60, 16, null]],
            // idx 20 Glibenclamida - medium
            [[70, 20, null]],
            // idx 21 Albendazol - medium
            [[45, 18, null]],
            // idx 22 Mebendazol - medium
            [[40, 16, null]],
            // idx 23 Clotrimazol - medium
            [[30, 24, null]],
            // idx 24 Hidrocortisona - medium
            [[25, 20, null]],
            // idx 25 Omeprazol - good stock, 2 lots, 1 expiring very soon
            [[90, 18, null], [15, 1, null]],
            // idx 26 Metoclopramida - medium
            [[60, 22, null]],
            // idx 27 Loperamida - medium
            [[40, 18, null]],
            // idx 28 Ranitidina - medium, 1 lot expiring soon
            [[50, 16, null], [12, 2, null]],
            // idx 29 Sales Rehidratación - good
            [[120, 24, null]],
            // idx 30 Diclofenaco inyectable - BAJO STOCK (para alertas)
            [[5, 10, null]],
            // idx 31 Dexametasona inyectable - BAJO STOCK
            [[3, 12, null]],
            // idx 32 Insulina NPH - BAJO STOCK (cadena de frío)
            [[4, 14, null]],
        ];

        foreach ($products as $idx => $product) {
            $scenarios = $lotScenarios[$idx] ?? [[rand(20,60), rand(12,24), null]];
            foreach ($scenarios as $scenarioIdx => $scenario) {
                [$lotStock, $expiryMonths, $minOverride] = $scenario;
                $lotCode = 'L' . date('Ym') . sprintf('%02d', $product->id) . chr(65 + $scenarioIdx);
                $expiryDate = date('Y-m-d', strtotime("+{$expiryMonths} months"));
                $mfgDate    = date('Y-m-d', strtotime("-6 months"));

                $existing = DB::table('product_lots')
                    ->where('product_id', $product->id)
                    ->where('lot', $lotCode)
                    ->exists();

                if (!$existing) {
                    DB::table('product_lots')->insert([
                        'product_id'       => $product->id,
                        'lot'              => $lotCode,
                        'batch_code'       => $lotCode,
                        'manufacturing_date' => $mfgDate,
                        'expiry'           => $expiryDate,
                        'stock'            => $lotStock,
                        'min_stock'        => $minOverride ?? $product->min_stock,
                        'cost'             => $product->cost,
                        'price'            => $product->price,
                        'location'         => $this->pickLocation($idx),
                        'status'           => 'ok',
                        'digemid_alert'    => false,
                        'created_at'       => $this->now,
                        'updated_at'       => $this->now,
                    ]);
                }
            }
        }
    }

    private function pickLocation(int $idx): string
    {
        $zones = ['A1','A2','A3','B1','B2','B3','C1','C2','R1','R2'];
        return $zones[$idx % count($zones)];
    }

    private function updateProductStocks()
    {
        // stock = SUM of product_lots.stock per product
        $totals = DB::table('product_lots')
            ->select('product_id', DB::raw('SUM(stock) as total_stock'))
            ->groupBy('product_id')
            ->get();

        foreach ($totals as $row) {
            DB::table('products')
                ->where('id', $row->product_id)
                ->update(['stock' => $row->total_stock, 'updated_at' => $this->now]);
        }
    }

    private function seedCustomers()
    {
        if (!Schema::hasTable('customers')) return;
        $this->resetSequence('customers');

        $customers = [
            ['customer_name'=>'María Torres Quispe',    'customer_document'=>'29801234','document_type'=>'DNI','phone'=>'951234567','email'=>'mtorres@gmail.com',   'birth_date'=>'1985-07-10','address'=>'Jr. Ayacucho 123, Juliaca'],
            ['customer_name'=>'Juan Carlos Mamani',     'customer_document'=>'44512345','document_type'=>'DNI','phone'=>'952345678','email'=>null,                  'birth_date'=>'1972-03-22','address'=>'Av. Circunvalación 456, Juliaca'],
            ['customer_name'=>'Rosa Elena Condori',     'customer_document'=>'31234567','document_type'=>'DNI','phone'=>'953456789','email'=>'recondori@hotmail.com','birth_date'=>'1990-12-05','address'=>'Calle Puno 78, Juliaca'],
            ['customer_name'=>'Pedro Huanca Flores',    'customer_document'=>'40123456','document_type'=>'DNI','phone'=>null,       'email'=>null,                  'birth_date'=>'1968-04-18','address'=>'Jr. Moquegua 234, Juliaca'],
            ['customer_name'=>'Carmen Lucía Apaza',     'customer_document'=>'29567890','document_type'=>'DNI','phone'=>'955678901','email'=>null,                  'birth_date'=>'1955-09-30','address'=>'Av. Simón Bolívar 567, Juliaca'],
            ['customer_name'=>'Luis Alberto Cari',      'customer_document'=>'45678901','document_type'=>'DNI','phone'=>'956789012','email'=>'lacari@gmail.com',    'birth_date'=>'1995-06-14','address'=>'Jr. Tacna 89, Juliaca'],
            ['customer_name'=>'Ana María Choque',       'customer_document'=>'30456789','document_type'=>'DNI','phone'=>'957890123','email'=>null,                  'birth_date'=>'1978-01-25','address'=>'Calle Arequipa 12, Juliaca'],
            ['customer_name'=>'Carlos Eduardo Quispe',  'customer_document'=>'42345678','document_type'=>'DNI','phone'=>'958901234','email'=>null,                  'birth_date'=>'1988-08-07','address'=>'Av. Ferroviaria 345, Juliaca'],
            ['customer_name'=>'Luz Marina Pilco',       'customer_document'=>'29234567','document_type'=>'DNI','phone'=>'959012345','email'=>'lmpilco@gmail.com',   'birth_date'=>'1963-11-19','address'=>'Jr. Loreto 67, Juliaca'],
            ['customer_name'=>'Efraín Cutipa Mamani',   'customer_document'=>'43456789','document_type'=>'DNI','phone'=>null,       'email'=>null,                  'birth_date'=>'1991-02-28','address'=>'Calle Ilave 23, Juliaca'],
            ['customer_name'=>'Clínica San Miguel S.A.C.','customer_document'=>'20601122334','document_type'=>'RUC','phone'=>'051-321789','email'=>'clinicasm@gmail.com','birth_date'=>null,'address'=>'Av. El Sol 890, Juliaca'],
            ['customer_name'=>'Botica Popular E.I.R.L.','customer_document'=>'20601234556','document_type'=>'RUC','phone'=>'051-323456','email'=>null,             'birth_date'=>null,'address'=>'Jr. Lima 456, Juliaca'],
            ['customer_name'=>'Gladys Roque Ticona',    'customer_document'=>'31890123','document_type'=>'DNI','phone'=>'960123456','email'=>null,                  'birth_date'=>'1975-05-03','address'=>'Jr. Chanchamayo 34, Juliaca'],
            ['customer_name'=>'Marco Antonio Larico',   'customer_document'=>'44890123','document_type'=>'DNI','phone'=>'961234567','email'=>'malarico@gmail.com',  'birth_date'=>'1993-10-12','address'=>'Calle Cusco 56, Juliaca'],
            ['customer_name'=>'Doris Inés Mamani',      'customer_document'=>'29678901','document_type'=>'DNI','phone'=>'962345678','email'=>null,                  'birth_date'=>'1960-07-01','address'=>'Av. Los Incas 78, Juliaca'],
            ['customer_name'=>'Roberto Quispe Loza',    'customer_document'=>'43901234','document_type'=>'DNI','phone'=>null,       'email'=>null,                  'birth_date'=>'1987-04-09','address'=>'Jr. Puno 145, Juliaca'],
            ['customer_name'=>'Nélida Chura Flores',    'customer_document'=>'30901234','document_type'=>'DNI','phone'=>'963456789','email'=>null,                  'birth_date'=>'1970-12-20','address'=>'Calle Ayaviri 23, Juliaca'],
            ['customer_name'=>'Augusto Ticona Ari',     'customer_document'=>'45901234','document_type'=>'DNI','phone'=>'964567890','email'=>'aticona@gmail.com',   'birth_date'=>'1996-03-07','address'=>'Av. Miraflores 89, Juliaca'],
            ['customer_name'=>'Patricia Flores Coila',  'customer_document'=>'29345678','document_type'=>'DNI','phone'=>'965678901','email'=>null,                  'birth_date'=>'1982-09-16','address'=>'Jr. Cusco 234, Juliaca'],
            ['customer_name'=>'David Huanacuni',        'customer_document'=>'43012345','document_type'=>'DNI','phone'=>'966789012','email'=>'dhuanacuni@gmail.com','birth_date'=>'1992-06-28','address'=>'Calle San Martín 67, Juliaca'],
            ['customer_name'=>'Teresa Ccama Sucari',    'customer_document'=>'31012345','document_type'=>'DNI','phone'=>null,       'email'=>null,                  'birth_date'=>'1958-01-14','address'=>'Av. Zarumilla 345, Juliaca'],
            ['customer_name'=>'Elmer Sucari Ticona',    'customer_document'=>'44012345','document_type'=>'DNI','phone'=>'967890123','email'=>null,                  'birth_date'=>'1994-11-02','address'=>'Jr. Arequipa 89, Juliaca'],
            ['customer_name'=>'Sandra Vilca Puma',      'customer_document'=>'30012345','document_type'=>'DNI','phone'=>'968901234','email'=>'svilca@gmail.com',    'birth_date'=>'1979-08-23','address'=>'Calle Tacna 12, Juliaca'],
            ['customer_name'=>'Hugo Tito Catacora',     'customer_document'=>'43112345','document_type'=>'DNI','phone'=>null,       'email'=>null,                  'birth_date'=>'1966-05-30','address'=>'Av. Chullunquiani 456, Juliaca'],
            ['customer_name'=>'Yolanda Aduviri Copa',   'customer_document'=>'29112345','document_type'=>'DNI','phone'=>'969012345','email'=>null,                  'birth_date'=>'1973-02-11','address'=>'Jr. Deustua 78, Juliaca'],
        ];

        foreach ($customers as $c) {
            $data = [
                'company_id'        => $this->companyId,
                'document_type'     => $c['document_type'],
                'customer_document' => $c['customer_document'],
                'customer_name'     => $c['customer_name'],
                'email'             => $c['email'],
                'phone'             => $c['phone'],
                'address'           => $c['address'],
                'source'            => 'pos',
                'status'            => 'activo',
                'sales_count'       => 0,
                'total_spent'       => 0,
                'created_at'        => $this->now,
                'updated_at'        => $this->now,
            ];
            if (Schema::hasColumn('customers', 'birth_date') && $c['birth_date']) {
                $data['birth_date'] = $c['birth_date'];
            }
            DB::table('customers')->updateOrInsert(
                ['customer_document' => $c['customer_document']],
                $data
            );
        }
    }

    private function seedCashSessions()
    {
        $this->resetSequence('cash_sessions');
        $sessions = [
            // Cerradas (histórico)
            ['code'=>'CAJA-2026-001','shift'=>'mañana','opening_amount'=>500,'total_sales'=>1250.80,'status'=>'closed','opened_at'=>date('Y-m-d 08:00:00',strtotime('-6 days')),'closed_at'=>date('Y-m-d 14:00:00',strtotime('-6 days'))],
            ['code'=>'CAJA-2026-002','shift'=>'tarde', 'opening_amount'=>200,'total_sales'=>780.50,'status'=>'closed','opened_at'=>date('Y-m-d 14:00:00',strtotime('-6 days')),'closed_at'=>date('Y-m-d 20:00:00',strtotime('-6 days'))],
            ['code'=>'CAJA-2026-003','shift'=>'mañana','opening_amount'=>500,'total_sales'=>1480.20,'status'=>'closed','opened_at'=>date('Y-m-d 08:00:00',strtotime('-5 days')),'closed_at'=>date('Y-m-d 14:00:00',strtotime('-5 days'))],
            ['code'=>'CAJA-2026-004','shift'=>'tarde', 'opening_amount'=>200,'total_sales'=>920.00,'status'=>'closed','opened_at'=>date('Y-m-d 14:00:00',strtotime('-5 days')),'closed_at'=>date('Y-m-d 20:00:00',strtotime('-5 days'))],
            ['code'=>'CAJA-2026-005','shift'=>'mañana','opening_amount'=>500,'total_sales'=>1320.40,'status'=>'closed','opened_at'=>date('Y-m-d 08:00:00',strtotime('-4 days')),'closed_at'=>date('Y-m-d 14:00:00',strtotime('-4 days'))],
            ['code'=>'CAJA-2026-006','shift'=>'tarde', 'opening_amount'=>200,'total_sales'=>650.70,'status'=>'closed','opened_at'=>date('Y-m-d 14:00:00',strtotime('-4 days')),'closed_at'=>date('Y-m-d 20:00:00',strtotime('-4 days'))],
            ['code'=>'CAJA-2026-007','shift'=>'mañana','opening_amount'=>500,'total_sales'=>1750.90,'status'=>'closed','opened_at'=>date('Y-m-d 08:00:00',strtotime('-3 days')),'closed_at'=>date('Y-m-d 14:00:00',strtotime('-3 days'))],
            ['code'=>'CAJA-2026-008','shift'=>'tarde', 'opening_amount'=>200,'total_sales'=>880.30,'status'=>'closed','opened_at'=>date('Y-m-d 14:00:00',strtotime('-3 days')),'closed_at'=>date('Y-m-d 20:00:00',strtotime('-3 days'))],
            ['code'=>'CAJA-2026-009','shift'=>'mañana','opening_amount'=>500,'total_sales'=>1100.60,'status'=>'closed','opened_at'=>date('Y-m-d 08:00:00',strtotime('-2 days')),'closed_at'=>date('Y-m-d 14:00:00',strtotime('-2 days'))],
            ['code'=>'CAJA-2026-010','shift'=>'tarde', 'opening_amount'=>200,'total_sales'=>590.20,'status'=>'closed','opened_at'=>date('Y-m-d 14:00:00',strtotime('-2 days')),'closed_at'=>date('Y-m-d 20:00:00',strtotime('-2 days'))],
            ['code'=>'CAJA-2026-011','shift'=>'mañana','opening_amount'=>500,'total_sales'=>1430.50,'status'=>'closed','opened_at'=>date('Y-m-d 08:00:00',strtotime('-1 day')),'closed_at'=>date('Y-m-d 14:00:00',strtotime('-1 day'))],
            ['code'=>'CAJA-2026-012','shift'=>'tarde', 'opening_amount'=>200,'total_sales'=>760.80,'status'=>'closed','opened_at'=>date('Y-m-d 14:00:00',strtotime('-1 day')),'closed_at'=>date('Y-m-d 20:00:00',strtotime('-1 day'))],
            // Abierta hoy
            ['code'=>'CAJA-2026-013','shift'=>'mañana','opening_amount'=>500,'total_sales'=>0,'status'=>'open','opened_at'=>date('Y-m-d 08:00:00'),'closed_at'=>null],
        ];

        foreach ($sessions as $s) {
            $igv   = round($s['total_sales'] / 1.18 * 0.18, 2);
            DB::table('cash_sessions')->updateOrInsert(
                ['code' => $s['code']],
                [
                    'shift'          => $s['shift'],
                    'opening_amount' => $s['opening_amount'],
                    'total_sales'    => $s['total_sales'],
                    'expected_cash'  => $s['total_sales'],
                    'counted_cash'   => $s['status'] === 'closed' ? $s['total_sales'] * 0.6 : null,
                    'counted_yape'   => $s['status'] === 'closed' ? $s['total_sales'] * 0.25 : null,
                    'counted_card'   => $s['status'] === 'closed' ? $s['total_sales'] * 0.15 : null,
                    'difference'     => 0,
                    'status'         => $s['status'],
                    'opened_at'      => $s['opened_at'],
                    'closed_at'      => $s['closed_at'],
                    'created_at'     => $this->now,
                    'updated_at'     => $this->now,
                ]
            );
        }
    }

    private function seedSalesAndItems()
    {
        $this->resetSequence('sales');
        $this->resetSequence('sale_items');
        $products    = DB::table('products')->orderBy('id')->get()->keyBy('id');
        $lots        = DB::table('product_lots')->orderBy('id')->get()->groupBy('product_id');
        $customers   = DB::table('customers')->get();
        $sessions    = DB::table('cash_sessions')->orderBy('id')->get();
        $openSession = $sessions->where('status', 'open')->first();
        $closedSessions = $sessions->where('status', 'closed')->values();

        $payMethods   = ['efectivo','efectivo','efectivo','yape','plin','tarjeta'];
        $docTypes     = ['boleta','boleta','boleta','factura'];
        $sunatStatuses = ['aceptado','aceptado','aceptado','aceptado','pendiente_envio','error_envio','anulado'];

        $productIds = $products->keys()->toArray();
        $saleCounter = DB::table('sales')->count() + 1;

        // Generate 30 days of past sales (2-6 sales per session)
        foreach ($closedSessions as $sIdx => $session) {
            $sessionDate = date('Y-m-d', strtotime($session->opened_at));
            $numSales = rand(4, 7);

            for ($i = 0; $i < $numSales; $i++) {
                $customer   = $customers->random();
                $docType    = $docTypes[array_rand($docTypes)];
                $payMethod  = $payMethods[array_rand($payMethods)];
                $sunatSt    = ($docType === 'factura') ? $sunatStatuses[array_rand($sunatStatuses)] : 'pendiente_envio';
                $saleNumber = 'B001-' . str_pad($saleCounter++, 8, '0', STR_PAD_LEFT);
                $saleHour   = rand(8, 19) . ':' . str_pad(rand(0,59),2,'0',STR_PAD_LEFT) . ':00';
                $saleTime   = $sessionDate . ' ' . $saleHour;

                // Pick 1-4 products for this sale
                $pickedIds  = (array)array_rand($productIds, min(rand(1,4), count($productIds)));
                $saleTotal  = 0;
                $saleItems  = [];

                foreach ($pickedIds as $pKey) {
                    $pid     = $productIds[$pKey];
                    $product = $products[$pid];
                    $qty     = rand(1, 4);
                    $price   = (float)$product->price;
                    $total   = round($qty * $price, 2);
                    $saleTotal += $total;

                    $lot = isset($lots[$pid]) ? $lots[$pid]->first() : null;
                    $saleItems[] = [
                        'product_id'     => $pid,
                        'product_lot_id' => $lot ? $lot->id : null,
                        'product_name'   => $product->name,
                        'lot'            => $lot ? $lot->lot : null,
                        'qty'            => $qty,
                        'unit_price'     => $price,
                        'total'          => $total,
                    ];
                }

                $base = round($saleTotal / 1.18, 2);
                $igv  = round($saleTotal - $base, 2);

                $saleId = DB::table('sales')->insertGetId([
                    'cash_session_id' => $session->id,
                    'number'          => $saleNumber,
                    'document_type'   => $docType,
                    'customer_id'     => $customer->id,
                    'customer_name'   => $customer->customer_name,
                    'customer_document' => $customer->customer_document,
                    'payment_method'  => $payMethod,
                    'base'            => $base,
                    'igv'             => $igv,
                    'total'           => $saleTotal,
                    'status'          => 'emitido',
                    'sunat_status'    => $sunatSt,
                    'created_at'      => $saleTime,
                    'updated_at'      => $saleTime,
                ]);

                foreach ($saleItems as $item) {
                    DB::table('sale_items')->insert(array_merge($item, [
                        'sale_id'    => $saleId,
                        'created_at' => $saleTime,
                        'updated_at' => $saleTime,
                    ]));
                }
            }
        }

        // Today's sales in the open session
        if ($openSession) {
            $todayStr = date('Y-m-d');
            $numToday = rand(3, 6);
            for ($i = 0; $i < $numToday; $i++) {
                $customer  = $customers->random();
                $docType   = $docTypes[array_rand($docTypes)];
                $payMethod = $payMethods[array_rand($payMethods)];
                $sunatSt   = 'pendiente_envio';
                $saleNumber = 'B001-' . str_pad($saleCounter++, 8, '0', STR_PAD_LEFT);
                $saleHour  = (8 + $i) . ':' . str_pad(rand(5,55),2,'0',STR_PAD_LEFT) . ':00';
                $saleTime  = $todayStr . ' ' . $saleHour;

                $pickedIds = (array)array_rand($productIds, min(rand(1,3), count($productIds)));
                $saleTotal = 0;
                $saleItems = [];

                foreach ($pickedIds as $pKey) {
                    $pid     = $productIds[$pKey];
                    $product = $products[$pid];
                    $qty     = rand(1, 5);
                    $price   = (float)$product->price;
                    $total   = round($qty * $price, 2);
                    $saleTotal += $total;

                    $lot = isset($lots[$pid]) ? $lots[$pid]->first() : null;
                    $saleItems[] = [
                        'product_id'     => $pid,
                        'product_lot_id' => $lot ? $lot->id : null,
                        'product_name'   => $product->name,
                        'lot'            => $lot ? $lot->lot : null,
                        'qty'            => $qty,
                        'unit_price'     => $price,
                        'total'          => $total,
                    ];
                }

                $base = round($saleTotal / 1.18, 2);
                $igv  = round($saleTotal - $base, 2);

                $saleId = DB::table('sales')->insertGetId([
                    'cash_session_id' => $openSession->id,
                    'number'          => $saleNumber,
                    'document_type'   => $docType,
                    'customer_id'     => $customer->id,
                    'customer_name'   => $customer->customer_name,
                    'customer_document' => $customer->customer_document,
                    'payment_method'  => $payMethod,
                    'base'            => $base,
                    'igv'             => $igv,
                    'total'           => $saleTotal,
                    'status'          => 'emitido',
                    'sunat_status'    => $sunatSt,
                    'created_at'      => $saleTime,
                    'updated_at'      => $saleTime,
                ]);

                foreach ($saleItems as $item) {
                    DB::table('sale_items')->insert(array_merge($item, [
                        'sale_id'    => $saleId,
                        'created_at' => $saleTime,
                        'updated_at' => $saleTime,
                    ]));
                }
            }

            // Update open session total_sales
            $todayTotal = DB::table('sales')
                ->where('cash_session_id', $openSession->id)
                ->sum('total');
            DB::table('cash_sessions')
                ->where('id', $openSession->id)
                ->update(['total_sales' => $todayTotal, 'updated_at' => $this->now]);
        }
    }

    private function seedPurchaseOrders()
    {
        $this->resetSequence('purchase_orders');
        $this->resetSequence('purchase_order_items');
        $providers = DB::table('providers')->get()->keyBy('name');
        $products  = DB::table('products')->orderBy('id')->get();

        $orders = [
            ['provider'=>'DECO S.A.C.',                'invoice'=>'F001-00123','date'=>date('Y-m-d',strtotime('-25 days')),'status'=>'recibido'],
            ['provider'=>'Albis S.A.',                 'invoice'=>'F001-00456','date'=>date('Y-m-d',strtotime('-18 days')),'status'=>'recibido'],
            ['provider'=>'Perufarma S.A.',             'invoice'=>'F002-00089','date'=>date('Y-m-d',strtotime('-12 days')),'status'=>'recibido'],
            ['provider'=>'Distribuidora QUIMICA SUIZA','invoice'=>'F001-00201','date'=>date('Y-m-d',strtotime('-7 days')), 'status'=>'recibido'],
            ['provider'=>'DECO S.A.C.',                'invoice'=>'F001-00134','date'=>date('Y-m-d',strtotime('-2 days')), 'status'=>'pendiente'],
        ];

        foreach ($orders as $o) {
            $provider = $providers[$o['provider']] ?? null;
            if (!$provider) continue;

            $orderId = DB::table('purchase_orders')->insertGetId([
                'provider_id' => $provider->id,
                'invoice'     => $o['invoice'],
                'date'        => $o['date'],
                'status'      => $o['status'],
                'total'       => 0,
                'notes'       => 'Pedido generado por seeder de demostración.',
                'created_at'  => $this->now,
                'updated_at'  => $this->now,
            ]);

            // 3-6 items per order from that provider's products
            $provProds = $products->where('provider_id', $provider->id)->values();
            if ($provProds->isEmpty()) {
                $provProds = $products->random(min(4, $products->count()));
            }
            $count = min(rand(3, 5), $provProds->count());
            $orderTotal = 0;

            for ($i = 0; $i < $count; $i++) {
                $prod = $provProds[$i];
                $qty  = rand(50, 200);
                $cost = (float)$prod->cost;
                $orderTotal += $qty * $cost;
                $expiry = date('Y-m-d', strtotime('+18 months'));

                DB::table('purchase_order_items')->insert([
                    'purchase_order_id' => $orderId,
                    'product_id'        => $prod->id,
                    'lot'               => 'L' . date('Ym') . sprintf('%02d', $prod->id) . 'P',
                    'expiry'            => $expiry,
                    'qty'               => $qty,
                    'cost'              => $cost,
                    'status'            => $o['status'],
                    'created_at'        => $this->now,
                    'updated_at'        => $this->now,
                ]);
            }

            DB::table('purchase_orders')
                ->where('id', $orderId)
                ->update(['total' => round($orderTotal, 2), 'updated_at' => $this->now]);
        }
    }
}
