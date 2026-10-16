<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;

/**
 * QaCasosSeeder — datos mínimos para los casos E2E que exigen API real
 * (los que NO se pueden mockear: permisos, ventas, stock).
 *
 * Corre sobre la empresa `botica-qa` del `QaDemoSeeder`, en la instancia de
 * pruebas/local:
 *
 *     php artisan db:seed --class="Database\Seeders\QaCasosSeeder"
 *
 * IDEMPOTENTE: todo se busca por clave natural (email, número de venta, código
 * de producto) y no se duplica. Nada de esto va a producción: el seeder no se
 * llama desde `DatabaseSeeder`.
 *
 * Lo que deja hoy:
 *   · `vendedor@qa.local` — rol vendedor. Existe por E2E-BOT-040: el contrato
 *     de permisos le da `sales:anular` con alcance «solo lo mío» y condición
 *     «solo tickets del día», así que la prueba comprueba que la API —no el
 *     menú— decide.
 *   · `QA-POS-AJENA` — un ticket del día a nombre del ADMIN. El vendedor que
 *     intente anularlo debe recibir 403.
 *   · Productos y lotes para los casos de POS:
 *       `QA-FEFO-01`   dos lotes (uno vence antes) → E2E-BOT-005
 *       `QA-DIG-OBS`   su único lote está observado por DIGEMID → E2E-BOT-015
 *       `QA-PRECIO-50` precio redondo para descuentos y descuadres → 007 y 008
 *   · Promo `QA-PROMO-20` (20 % automático) → E2E-BOT-007.
 *   · Sucursales `QA-SEDE-A`/`QA-SEDE-B` con stock pivote → E2E-BOT-025.
 *   · Repartidor `QA-REPARTIDOR` + pedido `QA-PED-REPARTO` en camino → 032.
 *   · Pedido `QA-PED-TRACK` con coordenadas (mapa) → E2E-BOT-033.
 *   · Tres ventas con receta (vigente / solo «visto» / anulada) → 014.
 */
class QaCasosSeeder extends Seeder
{
    private const SLUG = 'botica-qa';
    private const VENDEDOR_EMAIL = 'vendedor@qa.local';
    private const PASS = 'PjgFact2026*';

    public function run(): void
    {
        // LA GUARDA ES EL DATO, NO UNA VARIABLE DE ENTORNO.
        //
        // La primera versión de esta guarda exigía QA_RUNNER_ENABLED y en
        // boticalima2 —que es justo donde corre la matriz— no está puesta. El
        // seeder dejó de sembrar, `db:seed` siguió devolviendo éxito, y la
        // matriz corrió contra datos que no existían: ocho casos del Guardián
        // de Vencimientos en rojo que no eran un fallo del producto, sino
        // pruebas mirando una tabla vacía. Silencioso otra vez.
        //
        // Lo que de verdad protege es OTRA cosa: este seeder escribe
        // exclusivamente dentro de la empresa `botica-qa`, y esa empresa la
        // crea QaDemoSeeder, que sí está cerrado. Si no existe, aquí no hay
        // nada que sembrar y es un error de verdad — se LANZA, para que quien
        // llame (qa-matriz.sh) se entere en vez de seguir con datos ausentes.
        if (! Schema::hasTable('companies')) {
            return;
        }

        $companyId = (int) (DB::table('companies')->where('slug', self::SLUG)->value('id') ?? 0);
        if (! $companyId) {
            throw new \RuntimeException(
                'QaCasosSeeder: no existe la empresa ' . self::SLUG . '. Corre antes QaDemoSeeder. '
                . 'No se siembra nada fuera de esa empresa.'
            );
        }

        $adminId = (int) (DB::table('users')->where('email', 'admin@qa.local')->value('id') ?? 0);

        // ── Vendedor QA ─────────────────────────────────────────────────────
        DB::table('users')->updateOrInsert(
            ['email' => self::VENDEDOR_EMAIL],
            [
                'name'       => 'Cajero QA',
                'password'   => Hash::make(self::PASS),
                'role'       => 'vendedor',
                'company_id' => $companyId,
                'is_active'  => true,
                'created_at' => now(),
                'updated_at' => now(),
            ]
        );

        // ── Ticket del día a nombre del admin (venta ajena para el vendedor) ─
        //
        // «DEL DÍA» ES UN REQUISITO, NO UNA DESCRIPCIÓN. E2E-BOT-040 busca esta
        // venta con `date_from=hoy&date_to=hoy`, así que en cuanto pasa la
        // medianoche deja de encontrarla. Como la fila sí existe, el seeder no
        // la tocaba y el caso fallaba diciendo «existe la venta de prueba
        // QA-POS-AJENA — corre el seeder», justo después de correrlo.
        //
        // Si ya está, se le pone la fecha de hoy y se sigue.
        $number = 'QA-POS-AJENA';
        $existe = DB::table('sales')->where('company_id', $companyId)->where('number', $number)->exists();

        $sedeAjena = $this->sedePorDefecto($companyId);

        if ($existe) {
            $refresco = ['created_at' => now(), 'updated_at' => now()];
            if ($sedeAjena && Schema::hasColumn('sales', 'branch_id')) $refresco['branch_id'] = $sedeAjena;
            DB::table('sales')
                ->where('company_id', $companyId)->where('number', $number)
                ->update($refresco);
        }

        if (! $existe) {
            $fila = [
                'company_id'      => $companyId,
                'user_id'         => $adminId ?: null,
                'number'          => $number,
                'document_type'   => 'ticket',
                'customer_name'   => 'Cliente QA',
                'customer_document' => '00000000',
                'payment_method'  => 'efectivo',
                'base'            => 10,
                'igv'             => 0,
                'total'           => 10,
                'status'          => 'emitido',
                'created_at'      => now(),
                'updated_at'      => now(),
            ];
            foreach (['gross_total' => 10, 'discount_total' => 0] as $col => $val) {
                if (Schema::hasColumn('sales', $col)) $fila[$col] = $val;
            }
            if ($sedeAjena && Schema::hasColumn('sales', 'branch_id')) $fila['branch_id'] = $sedeAjena;
            $saleId = (int) DB::table('sales')->insertGetId($fila);

            if (Schema::hasTable('sale_items')) {
                DB::table('sale_items')->insert([
                    'sale_id'      => $saleId,
                    'company_id'   => $companyId,
                    'product_name' => 'Producto QA de venta ajena',
                    'qty'          => 1,
                    'unit_price'   => 10,
                    'total'        => 10,
                    'created_at'   => now(),
                    'updated_at'   => now(),
                ]);
            }
        }

        $this->casosSeries($companyId);
        $this->casosProductos($companyId);
        $this->casosPromo($companyId);
        $this->casosSucursales($companyId);
        $this->casosPedidos($companyId);
        $this->casosRecetas($companyId);

        $this->command->info("Casos QA listos · company_id={$companyId} · " . self::VENDEDOR_EMAIL . " · venta {$number}");
    }

    /* ────────────────────────── series de comprobante ────────────────────
     * Sin series, `SaleController` no puede numerar y toda venta responde 422
     * («No existe una serie válida asociada a la compañía activa»). El
     * provisioner no las crea; en una botica real se cargan al dar de alta.
     */

    private function casosSeries(int $companyId): void
    {
        if (! Schema::hasTable('document_series')) return;

        // Los tipos son EXACTAMENTE los que resuelve `SaleController::normalizeDocType`:
        // «nota» se normaliza a `nota_venta`, y «ticket» —el comprobante por
        // defecto del POS— necesita su propia fila o toda venta responde 422.
        $ruc = (string) (DB::table('companies')->where('id', $companyId)->value('ruc') ?? '');
        $series = [
            'ticket' => 'NV01', 'boleta' => 'B001', 'factura' => 'F001',
            'nota_venta' => 'NV01', 'nota_credito' => 'BC01',
            'nota_debito' => 'BD01', 'guia_remision' => 'T001',
        ];

        foreach ($series as $tipo => $codigo) {
            $existe = DB::table('document_series')
                ->where('document_type', $tipo)
                ->where(function ($q) use ($ruc) {
                    $q->where('company_ruc', $ruc);
                    if ($ruc === '') $q->orWhereNull('company_ruc');
                })->exists();
            if ($existe) continue;

            $fila = [
                // Sin RUC propio la fila se marca GLOBAL (NULL), que es lo que
                // `nextDocumentNumber` acepta como respaldo de la compañía.
                'company_ruc' => $ruc !== '' ? $ruc : null,
                'document_type' => $tipo, 'series' => $codigo,
                'next_number' => 1, 'padding' => 6, 'is_default' => true, 'active' => true,
                'created_at' => now(), 'updated_at' => now(),
            ];
            if (Schema::hasColumn('document_series', 'company_id')) $fila['company_id'] = $companyId;
            DB::table('document_series')->insert($fila);
        }
    }

    /* ───────────────────────── productos y lotes ───────────────────────── */

    /** Crea (o actualiza) un producto QA con las columnas que existan. */
    private function producto(int $companyId, string $code, string $name, float $price, float $stock, array $extra = []): int
    {
        $data = [
            'name' => $name, 'company_id' => $companyId, 'price' => $price,
            'cost' => round($price * 0.6, 2), 'stock' => $stock, 'min_stock' => 0,
            'updated_at' => now(),
        ];
        if (Schema::hasColumn('products', 'status'))        $data['status'] = 'activo';
        if (Schema::hasColumn('products', 'active'))        $data['active'] = 'activo';
        if (Schema::hasColumn('products', 'sale'))          $data['sale'] = 'venta_libre';
        if (Schema::hasColumn('products', 'igv_condition')) $data['igv_condition'] = 'gravado';
        if (Schema::hasColumn('products', 'code'))          $data['code'] = $code;
        if (Schema::hasColumn('products', 'location'))      $data['location'] = 'EST-QA';
        foreach ($extra as $col => $val) {
            if (Schema::hasColumn('products', $col)) $data[$col] = $val;
        }

        $id = DB::table('products')->where('company_id', $companyId)
            ->where(function ($q) use ($code, $name) {
                $q->where('name', $name);
                if (Schema::hasColumn('products', 'code')) $q->orWhere('code', $code);
            })->value('id');

        if ($id) {
            DB::table('products')->where('id', $id)->update($data);
            return (int) $id;
        }
        return (int) DB::table('products')->insertGetId($data + ['created_at' => now()]);
    }

    /** Crea un lote QA (idempotente por producto + código de lote). */
    private function lote(int $companyId, int $productId, string $code, float $qty, string $expiry, array $extra = []): void
    {
        if (! Schema::hasTable('product_lots')) return;

        $data = [
            'company_id' => $companyId, 'product_id' => $productId,
            'lot' => $code, 'lot_number' => $code,
            'expiry' => $expiry, 'expiry_date' => $expiry,
            'stock' => $qty, 'qty' => $qty, 'qty_available' => $qty, 'qty_reserved' => 0,
            'min_stock' => 0, 'cost' => 1, 'price' => 2,
            'status' => 'activo', 'quality_status' => 'aprobado', 'location' => 'EST-QA',
            'created_at' => now(), 'updated_at' => now(),
        ];
        foreach ($extra as $col => $val) {
            if (Schema::hasColumn('product_lots', $col)) $data[$col] = $val;
        }

        $existente = DB::table('product_lots')->where('product_id', $productId)
            ->where(function ($q) use ($code) {
                $q->where('lot', $code);
                if (Schema::hasColumn('product_lots', 'lot_number')) $q->orWhere('lot_number', $code);
            })->value('id');

        if ($existente) {
            // Se repone el stock al valor declarado: estas pruebas lo consumen.
            DB::table('product_lots')->where('id', $existente)->update([
                'qty_available' => $qty, 'stock' => $qty, 'qty' => $qty, 'updated_at' => now(),
            ]);
            return;
        }
        DB::table('product_lots')->insert($data);
    }

    private function casosProductos(int $companyId): void
    {
        // FEFO: dos lotes del mismo producto, uno vence mucho antes.
        $fefo = $this->producto($companyId, 'QA-FEFO-01', 'Producto QA FEFO', 20, 20);
        $this->lote($companyId, $fefo, 'QA-FEFO-A', 5, now()->addDays(30)->toDateString());
        $this->lote($companyId, $fefo, 'QA-FEFO-B', 15, now()->addDays(300)->toDateString());

        // DIGEMID: todo su stock vive en un lote observado.
        $obs = $this->producto($companyId, 'QA-DIG-OBS', 'Producto QA DIGEMID observado', 12, 5);
        $this->lote($companyId, $obs, 'QA-DIG-OBS-L1', 5, now()->addYear()->toDateString(), [
            'quality_status' => 'observado',
        ]);

        // Precio redondo para el descuento sobre umbral y el descuadre de pagos.
        $precio = $this->producto($companyId, 'QA-PRECIO-50', 'Producto QA de S/ 50', 50, 100);
        $this->lote($companyId, $precio, 'QA-PRECIO-50-L1', 100, now()->addYear()->toDateString());

        // Traspaso entre sucursales.
        $trs = $this->producto($companyId, 'QA-TRS-01', 'Producto QA de traspaso', 10, 5);
        $this->lote($companyId, $trs, 'QA-TRS-01-L1', 5, now()->addYear()->toDateString());
        $this->qaTrs = $trs;
    }

    private int $qaTrs = 0;

    /* ─────────────────────────── promoción ────────────────────────────── */

    private function casosPromo(int $companyId): void
    {
        if (! Schema::hasTable('sale_promotions')) return;

        $row = [
            'code' => 'QA-PROMO-20', 'name' => 'QA 20% en todo',
            'description' => 'Promoción QA automática del 20 % (E2E-BOT-007)',
            'type' => 'promotion', 'reward_type' => 'percent', 'discount_percent' => 20,
            'status' => 'activo', 'apply_mode' => 'auto', 'auto_apply' => true,
            'priority' => 5, 'stackable' => false,
            'created_at' => now(), 'updated_at' => now(),
        ];
        if (Schema::hasColumn('sale_promotions', 'company_id')) $row['company_id'] = $companyId;
        $row = array_filter($row, fn ($v, $k) => Schema::hasColumn('sale_promotions', $k), ARRAY_FILTER_USE_BOTH);

        $existe = DB::table('sale_promotions')->where('code', 'QA-PROMO-20')
            ->when(Schema::hasColumn('sale_promotions', 'company_id'), fn ($q) => $q->where('company_id', $companyId))
            ->exists();
        if (! $existe) DB::table('sale_promotions')->insert($row);
    }

    /* ────────────────────────── sucursales ────────────────────────────── */

    /**
     * Sede por defecto de la empresa de pruebas, o null si aún no hay ninguna.
     *
     * TODA FILA CON `branch_id` TIENE QUE LLEVARLO PUESTO. En cuanto la empresa
     * tiene sucursales, `BelongsToBranch` filtra por la sucursal activa y una
     * fila con `branch_id` NULL deja de existir para los informes. Las ventas QA
     * nacían sin sucursal y el 18-09-2026, al instalar la app `sucursales` en
     * botica-qa, desaparecieron de golpe: `/reports/sales` devolvía cero filas y
     * E2E-BOT-014 decía «hay al menos 3 ventas QA con receta — encontradas: 0».
     *
     * El dato llevaba mal desde el principio; lo que cambió fue que el filtro se
     * encendió y dejó de taparlo.
     */
    private function sedePorDefecto(int $companyId): ?int
    {
        if (! Schema::hasTable('branches')) return null;
        $id = DB::table('branches')->where('company_id', $companyId)
            ->orderByDesc('is_default')->orderBy('id')->value('id');
        return $id ? (int) $id : null;
    }

    private function casosSucursales(int $companyId): void
    {
        if (! Schema::hasTable('branches')) return;

        $sede = function (string $code, string $name, bool $defecto = false) use ($companyId): int {
            $id = DB::table('branches')->where('company_id', $companyId)->where('code', $code)->value('id');
            if ($id) return (int) $id;
            return (int) DB::table('branches')->insertGetId([
                'company_id' => $companyId, 'code' => $code, 'name' => $name,
                'address' => 'Av. de Pruebas ' . $code, 'is_active' => true,
                'is_default' => $defecto, 'created_at' => now(), 'updated_at' => now(),
            ]);
        };
        $a = $sede('QA-SEDE-A', 'QA Sede A', true);
        $b = $sede('QA-SEDE-B', 'QA Sede B');

        // Pivote de stock. Importa MÁS de lo que parece: con una sucursal
        // is_default, `BranchMiddleware` la activa aunque el frontend no mande
        // cabecera, y a partir de ahí vender exige fila en `product_stock`
        // (`validarStockDeSucursal`: sin fila = 0 disponible). Así que TODOS los
        // productos QA llevan su stock en la sede A; en la B, cero.
        // QA-TRS-01 (A=5, B=0) es el caso de E2E-BOT-025.
        if (! Schema::hasTable('product_stock')) return;

        $productos = DB::table('products')->where('company_id', $companyId)
            ->where('code', 'like', 'QA-%')->get(['id', 'stock']);

        foreach ($productos as $p) {
            foreach ([[$a, (float) $p->stock], [$b, 0]] as [$branchId, $stock]) {
                DB::table('product_stock')->updateOrInsert(
                    ['company_id' => $companyId, 'branch_id' => $branchId, 'product_id' => $p->id],
                    ['stock' => $stock, 'min_stock' => 0, 'created_at' => now(), 'updated_at' => now()]
                );
            }
        }
    }

    /* ─────────────────────────── pedidos ─────────────────────────────── */

    private function casosPedidos(int $companyId): void
    {
        if (! Schema::hasTable('wa_repartidores')) return;

        $numero = '51900000111';
        DB::table('wa_repartidores')->updateOrInsert(
            ['company_id' => $companyId, 'numero' => $numero],
            ['nombre' => 'Repartidor QA', 'activo' => true, 'disponible' => true,
             'created_at' => now(), 'updated_at' => now()]
        );

        if (! Schema::hasTable('wa_pedidos')) return;

        // Pedido en camino asignado al repartidor: lo ocupa (en_reparto).
        $pedido = [
            'company_id' => $companyId, 'numero' => '51900000222', 'nombre' => 'Cliente QA Reparto',
            'estado' => 'en_camino', 'items' => json_encode([]), 'no_encontrados' => json_encode([]),
            'total' => 15, 'modalidad' => 'delivery', 'direccion_texto' => 'Av. de Pruebas 456',
            'lat' => -12.0464, 'lng' => -77.0428,
            'delivery_numero' => $numero, 'delivery_lat' => -12.0564, 'delivery_lng' => -77.0328,
            'delivery_actualizado_at' => now()->subSeconds(60),
            'created_at' => now(), 'updated_at' => now(),
        ];
        $this->upsertPedido($companyId, 'Cliente QA Reparto', $pedido);

        // Pedido del seguimiento público: coordenadas para que el mapa tenga qué pintar.
        $track = $pedido;
        $track['numero'] = '51900000333';
        $track['nombre'] = 'Cliente QA Seguimiento';
        $track['delivery_numero'] = null;
        $this->upsertPedido($companyId, 'Cliente QA Seguimiento', $track);
    }

    /** Inserta el pedido si no hay otro de la misma empresa con ese nombre. */
    private function upsertPedido(int $companyId, string $nombre, array $fila): void
    {
        $existe = DB::table('wa_pedidos')->where('company_id', $companyId)->where('nombre', $nombre)->exists();
        if ($existe) return;
        $fila = array_filter($fila, fn ($v, $k) => Schema::hasColumn('wa_pedidos', $k), ARRAY_FILTER_USE_BOTH);
        DB::table('wa_pedidos')->insert($fila);
    }

    /* ─────────────────────────── recetas ─────────────────────────────── */

    /**
     * Tres ventas para el control de recetas: una con receta de verdad, una
     * «vista» (solo `acknowledged_without_details`) y una anulada.
     */
    private function casosRecetas(int $companyId): void
    {
        if (! Schema::hasTable('sales') || ! Schema::hasColumn('sales', 'rx_data')) return;
        $adminId = (int) (DB::table('users')->where('email', 'admin@qa.local')->value('id') ?? 0);

        $ventas = [
            ['QA-RX-VIGENTE', 'emitido', ['num' => 'RX-QA-1', 'cmp' => 'CMP-QA-1', 'doctor' => 'Dr. QA', 'patientName' => 'Paciente QA']],
            ['QA-RX-VISTO',   'emitido', ['acknowledged_without_details' => true, 'requires_prescription' => true]],
            ['QA-RX-ANULADA', 'anulado', ['num' => 'RX-QA-3', 'cmp' => 'CMP-QA-3', 'doctor' => 'Dr. QA']],
        ];

        // LA FECHA SE REFRESCA SIEMPRE, Y ESO ES EL PUNTO.
        //
        // Antes era `if ($existe) continue;`: la venta se creaba una vez y se
        // quedaba con la fecha de aquel día. Los informes filtran por el día en
        // curso, así que E2E-BOT-014 pasaba la jornada en que se sembró y
        // fallaba todas las siguientes — sin que nada hubiera cambiado en el
        // código. El 18-09-2026 estas tres ventas eran del 17 y el reporte
        // devolvía cero filas.
        //
        // Un dato de prueba fechado que no se refresca es una prueba con fecha
        // de caducidad, y caduca en silencio.
        $sede = $this->sedePorDefecto($companyId);

        foreach ($ventas as [$number, $status, $rx]) {
            $fila = [
                'user_id' => $adminId ?: null,
                'document_type' => 'nota', 'customer_name' => 'Cliente QA',
                'payment_method' => 'efectivo', 'base' => 10, 'igv' => 0, 'total' => 10,
                'status' => $status, 'rx_data' => json_encode($rx),
                'created_at' => now(), 'updated_at' => now(),
            ];
            if ($sede && Schema::hasColumn('sales', 'branch_id')) $fila['branch_id'] = $sede;

            DB::table('sales')->updateOrInsert(
                ['company_id' => $companyId, 'number' => $number],
                $fila
            );
        }
    }
}
