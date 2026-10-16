<?php

namespace Tests\Feature;

use App\Services\MonthlyGoal;
use App\Services\SunatGreenletService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * Segunda tanda de la auditoría de fugas del 26-09-2026 (dos empresas en la
 * MISMA base, como boticalima2 o pjgfact_db):
 *
 *  1. /compliance/records listaba los registros de toda la base.
 *  2. /sales/pricelists/{id} (y órdenes, facturas, cupones de ventas
 *     avanzadas) se buscaban por id a secas: A editaba lo de B.
 *  3. GET /reports/financial-dashboard reescribía config_json entero sin
 *     bloqueo al sellar «meta cumplida» y podía pisar un cambio concurrente.
 *  4. GET /document-series creaba series con company_id NULL (comunes a todas
 *     las empresas) y la emisión elegía por «RUC o NULL» sin mirar la
 *     empresa: la serie con RUC NULL de otra empresa era candidata.
 *
 * No habla con SUNAT (servicio sustituido) ni con nada de fuera
 * (Http::preventStrayRequests).
 */
final class FugasSeriesTarifasMetaTest extends TestCase
{
    use DatabaseTransactions;

    private const RUC_A = '20999300001';
    private const RUC_B = '20999300002';

    private int $empresaA;
    private int $empresaB;
    private int $usuarioA;
    private string $tokenA;
    private string $tokenB;

    protected function setUp(): void
    {
        parent::setUp();
        Http::preventStrayRequests();
        $this->empresaA = $this->crearEmpresa('series-a', self::RUC_A);
        $this->empresaB = $this->crearEmpresa('series-b', self::RUC_B);
        [$this->usuarioA, $this->tokenA] = $this->crearAdmin($this->empresaA);
        [, $this->tokenB] = $this->crearAdmin($this->empresaB);

        // Doble del envío SUNAT: nunca saca tráfico.
        $this->app->instance(SunatGreenletService::class, new class extends SunatGreenletService {
            public function preflightCompanyConfig(array $company = [], ?array $doc = null): array
            {
                return ['ok' => false, 'blocking_issues' => ['prueba'], 'warnings' => []];
            }
            protected function transmit(array $doc, array $config, array $payload, string $mode): array
            {
                throw new \RuntimeException('La prueba no debe enviar a SUNAT.');
            }
        });
    }

    /* ─────────────────────────── infraestructura ─────────────────────────── */

    private function crearEmpresa(string $slug, string $ruc): int
    {
        return $this->insertar('companies', [
            'slug' => $slug, 'ruc' => $ruc, 'is_active' => true, 'name' => 'Botica ' . $slug,
            'nombre_comercial' => 'Botica ' . $slug, 'razon_social' => 'Botica ' . $slug . ' SAC',
            'email' => $slug . '@test.local',
        ]);
    }

    /** @return array{0:int,1:string} */
    private function crearAdmin(int $companyId): array
    {
        $userId = $this->insertar('users', [
            'name' => 'Admin ' . $companyId, 'email' => 'admin' . $companyId . '@series.test',
            'password' => bcrypt('secret'), 'role' => 'admin', 'is_active' => true, 'company_id' => $companyId,
        ]);
        $plain = 'tok-series-' . $companyId . '-' . bin2hex(random_bytes(12));
        DB::table('oauth_access_tokens')->insert([
            'id' => hash('sha256', $plain), 'user_id' => $userId, 'client_id' => 1,
            'name' => 'test', 'scopes' => '[]', 'revoked' => false,
            'expires_at' => now()->addDay(), 'company_id' => $companyId,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        return [$userId, $plain];
    }

    private function insertar(string $tabla, array $datos): int
    {
        $fila = ['created_at' => now(), 'updated_at' => now()];
        foreach ($datos as $col => $val) {
            if (Schema::hasColumn($tabla, $col)) $fila[$col] = $val;
        }
        return (int) DB::table($tabla)->insertGetId($fila);
    }

    private function comoA(string $metodo, string $uri, array $datos = [], array $cabeceras = [])
    {
        return $this->json($metodo, $uri, $datos, ['Authorization' => 'Bearer ' . $this->tokenA] + $cabeceras);
    }

    private function comoB(string $metodo, string $uri, array $datos = [])
    {
        return $this->json($metodo, $uri, $datos, ['Authorization' => 'Bearer ' . $this->tokenB]);
    }

    private function serie(int $cid = null, ?string $ruc = null, string $tipo = 'boleta', string $serie = 'B001', int $siguiente = 1, bool $def = true): int
    {
        return $this->insertar('document_series', [
            'company_id' => $cid, 'company_ruc' => $ruc, 'document_type' => $tipo, 'series' => $serie,
            'sunat_code' => '03', 'next_number' => $siguiente, 'padding' => 6, 'is_default' => $def, 'active' => true,
        ]);
    }

    private function fila(string $tabla, int $id): object
    {
        return DB::table($tabla)->where('id', $id)->first();
    }

    /* ─────────────────────── 1. formatos de cumplimiento ─────────────────── */

    public function test_compliance_records_solo_lista_los_de_la_empresa(): void
    {
        $this->insertar('compliance_records', ['company_id' => $this->empresaA, 'template_id' => 'x', 'area' => 'PROPIO-A']);
        $this->insertar('compliance_records', ['company_id' => $this->empresaB, 'template_id' => 'x', 'area' => 'SECRETO-B']);
        $this->insertar('compliance_records', ['company_id' => null, 'template_id' => 'x', 'area' => 'HEREDADO-SECRETO']);

        $r = $this->comoA('GET', '/api/compliance/records')->assertOk();
        $this->assertStringContainsString('PROPIO-A', $r->getContent());
        $this->assertStringNotContainsString('SECRETO', $r->getContent());

        $nuevo = $this->comoA('POST', '/api/compliance/records', ['template_id' => 'limpieza_diaria', 'area' => 'NUEVO-A'])->assertStatus(201);
        $this->assertSame($this->empresaA, (int) $nuevo->json('company_id'));
        $this->assertStringNotContainsString('NUEVO-A', $this->comoB('GET', '/api/compliance/records')->getContent());
    }

    /* ─────────────────────── 2. tarifas, cupones, órdenes ────────────────── */

    public function test_una_empresa_no_edita_la_tarifa_de_otra(): void
    {
        $prodA = $this->insertar('products', ['company_id' => $this->empresaA, 'name' => 'PROD-A', 'price' => 10, 'status' => 'activo', 'active' => true]);
        $prodB = $this->insertar('products', ['company_id' => $this->empresaB, 'name' => 'PROD-B', 'price' => 10, 'status' => 'activo', 'active' => true]);
        $tarifaA = $this->insertar('sale_pricelists', ['name' => 'TARIFA-A', 'product_id' => $prodA, 'discount_percent' => 5]);
        $tarifaB = $this->insertar('sale_pricelists', ['name' => 'TARIFA-B', 'product_id' => $prodB, 'discount_percent' => 5]);

        $this->comoA('PUT', "/api/sales/pricelists/{$tarifaB}", ['name' => 'PISADA', 'discount_percent' => 99])->assertStatus(404);
        $this->assertSame('TARIFA-B', $this->fila('sale_pricelists', $tarifaB)->name);
        $this->assertEquals(5, (float) $this->fila('sale_pricelists', $tarifaB)->discount_percent);

        // Lo propio sí.
        $this->comoA('PUT', "/api/sales/pricelists/{$tarifaA}", ['discount_percent' => 7])->assertOk();
        $this->assertEquals(7, (float) $this->fila('sale_pricelists', $tarifaA)->discount_percent);

        // Y no puede «mudar» su tarifa a un producto ajeno ni crear una sobre él.
        $this->comoA('PUT', "/api/sales/pricelists/{$tarifaA}", ['product_id' => $prodB])->assertStatus(422);
        $this->assertSame($prodA, (int) $this->fila('sale_pricelists', $tarifaA)->product_id);
        $this->comoA('POST', '/api/sales/pricelists', ['name' => 'COLADA', 'product_id' => $prodB])->assertStatus(422);
        $this->assertFalse(DB::table('sale_pricelists')->where('name', 'COLADA')->exists());
    }

    public function test_cupon_orden_y_factura_ajenos_responden_404(): void
    {
        $this->insertar('sale_promotions', ['company_id' => $this->empresaB, 'code' => 'CUPONB', 'type' => 'coupon', 'status' => 'activo', 'discount_percent' => 50]);
        $this->comoA('POST', '/api/sales/promotions/validate', ['code' => 'CUPONB'])->assertStatus(404);
        $this->comoB('POST', '/api/sales/promotions/validate', ['code' => 'CUPONB'])->assertOk()->assertJsonPath('valid', true);

        $cotB = $this->insertar('sale_quotations', ['company_id' => $this->empresaB, 'code' => 'COT-B', 'customer_name' => 'Cliente B', 'status' => 'convertida', 'total' => 10]);
        $ordenB = $this->insertar('sale_orders_advanced', ['quotation_id' => $cotB, 'so_number' => 'SO-SECRETO-B', 'customer_name' => 'Cliente B', 'status' => 'confirmada', 'total' => 10, 'invoice_policy' => 'ordered_qty', 'delivery_status' => 'entregado']);
        $cotA = $this->insertar('sale_quotations', ['company_id' => $this->empresaA, 'code' => 'COT-A', 'customer_name' => 'Cliente A', 'status' => 'convertida', 'total' => 10]);
        $ordenA = $this->insertar('sale_orders_advanced', ['quotation_id' => $cotA, 'so_number' => 'SO-PROPIO-A', 'customer_name' => 'Cliente A', 'status' => 'confirmada', 'total' => 10]);

        $this->comoA('GET', "/api/sales/orders/{$ordenB}")->assertStatus(404);
        $this->comoA('POST', "/api/sales/orders/{$ordenB}/cancel")->assertStatus(404);
        $this->comoA('POST', "/api/sales/orders/{$ordenB}/invoice", ['code' => 'F001-000001'])->assertStatus(404);
        $this->assertSame('confirmada', $this->fila('sale_orders_advanced', $ordenB)->status);
        $this->comoA('GET', "/api/sales/orders/{$ordenA}")->assertOk()->assertJsonPath('so_number', 'SO-PROPIO-A');
        $lista = $this->comoA('GET', '/api/sales/orders')->assertOk()->getContent();
        $this->assertStringContainsString('SO-PROPIO-A', $lista);
        $this->assertStringNotContainsString('SECRETO-B', $lista);
        $this->assertStringNotContainsString('SECRETO-B', $this->comoA('GET', '/api/sales/advanced')->getContent());

        $facturaB = $this->insertar('sale_invoices_advanced', ['company_ruc' => self::RUC_B, 'code' => 'F001-000009', 'status' => 'emitida', 'sunat_status' => 'pendiente_envio', 'total' => 10, 'document_type' => 'factura']);
        $this->comoA('POST', "/api/sales/invoices/{$facturaB}/void", ['reason' => 'x'])->assertStatus(404);
        $this->comoA('POST', "/api/sales/invoices/{$facturaB}/send-sunat")->assertStatus(404);
        $this->assertSame('emitida', $this->fila('sale_invoices_advanced', $facturaB)->status);
        $this->assertSame('pendiente_envio', $this->fila('sale_invoices_advanced', $facturaB)->sunat_status);
    }

    /* ─────────────────────── 3. meta del panel financiero ────────────────── */

    private function venderEsteMes(int $cid, float $total): void
    {
        $this->insertar('sales', [
            'company_id' => $cid, 'number' => 'NV01-' . random_int(100000, 999999), 'document_type' => 'nota_venta',
            'status' => 'emitido', 'total' => $total, 'base' => $total, 'igv' => 0, 'payment_method' => 'efectivo',
        ]);
    }

    private function config(int $cid): array
    {
        return json_decode((string) DB::table('companies')->where('id', $cid)->value('config_json'), true) ?: [];
    }

    public function test_panel_financiero_sella_la_meta_una_vez_sin_pisar_el_resto_de_la_config(): void
    {
        $mes = now()->format('Y-m');
        DB::table('companies')->where('id', $this->empresaA)->update(['config_json' => json_encode([
            'monthly_goal' => 100, 'otraCosa' => ['x' => 1], 'salesGoalsByMonth' => ['2026-01' => ['branchGoal' => 5]],
        ])]);
        $this->venderEsteMes($this->empresaA, 250);

        $r = $this->comoA('GET', '/api/reports/financial-dashboard')->assertOk();
        // Lo visible no cambia: cumplida, sin faltante, con sugerencia.
        $r->assertJsonPath('goal.achieved', true)
          ->assertJsonPath('goal.monthly', 100)
          ->assertJsonPath('goal.month_to_date', 250)
          ->assertJsonPath('goal.remaining', 0)
          ->assertJsonPath('goal.suggest_new_goal', true)
          ->assertJsonPath('goal.goal_reset', false);

        $cfg = $this->config($this->empresaA);
        $this->assertNotEmpty($cfg['salesGoalsByMonth'][$mes]['goalAchievedAt'] ?? null);
        $this->assertEquals(100, $cfg['salesGoalsByMonth'][$mes]['goalAchievedAmount']);
        $this->assertEquals(250, $cfg['salesGoalsByMonth'][$mes]['goalAchievedSales']);
        $this->assertSame(['x' => 1], $cfg['otraCosa']);
        $this->assertSame(['branchGoal' => 5], $cfg['salesGoalsByMonth']['2026-01']);

        // Un segundo GET no vuelve a escribir: ni la marca ni updated_at.
        $marca = $cfg['salesGoalsByMonth'][$mes]['goalAchievedAt'];
        DB::table('companies')->where('id', $this->empresaA)->update(['updated_at' => '2000-01-01 00:00:00']);
        $this->comoA('GET', '/api/reports/financial-dashboard')->assertOk()->assertJsonPath('goal.achieved', true);
        $this->assertSame($marca, $this->config($this->empresaA)['salesGoalsByMonth'][$mes]['goalAchievedAt']);
        $this->assertSame('2000-01-01 00:00:00', (string) DB::table('companies')->where('id', $this->empresaA)->value('updated_at'));
    }

    public function test_marca_de_meta_no_pisa_un_cambio_de_config_concurrente(): void
    {
        $mes = now()->format('Y-m');
        $inicial = ['monthly_goal' => 100];
        DB::table('companies')->where('id', $this->empresaA)->update(['config_json' => json_encode($inicial)]);

        // El GET leyó $inicial… y entre su lectura y su escritura alguien
        // guardó otra clave de configuración (Ajustes, otra pestaña).
        DB::table('companies')->where('id', $this->empresaA)->update(['config_json' => json_encode($inicial + ['ticketFooter' => 'Gracias'])]);
        $this->assertTrue(MonthlyGoal::markAchieved($this->empresaA, 100, 150, $inicial));

        $cfg = $this->config($this->empresaA);
        $this->assertSame('Gracias', $cfg['ticketFooter'] ?? null, 'El cambio concurrente se perdió.');
        $this->assertNotEmpty($cfg['salesGoalsByMonth'][$mes]['goalAchievedAt']);

        // Ya sellada: otro GET rezagado no la reescribe.
        $marca = $cfg['salesGoalsByMonth'][$mes]['goalAchievedAt'];
        $this->assertFalse(MonthlyGoal::markAchieved($this->empresaA, 999, 999, $inicial));
        $this->assertSame($marca, $this->config($this->empresaA)['salesGoalsByMonth'][$mes]['goalAchievedAt']);
        $this->assertEquals(100, $this->config($this->empresaA)['salesGoalsByMonth'][$mes]['goalAchievedAmount']);
    }

    public function test_marca_de_meta_no_sella_una_meta_que_acaban_de_cambiar(): void
    {
        $mes = now()->format('Y-m');
        $leido = ['monthly_goal' => 100];
        // Mientras el GET calculaba contra 100, el usuario puso 5000.
        DB::table('companies')->where('id', $this->empresaB)->update(['config_json' => json_encode([
            'monthly_goal' => 5000, 'salesGoalsByMonth' => [$mes => ['branchGoal' => 5000]],
        ])]);
        $this->assertFalse(MonthlyGoal::markAchieved($this->empresaB, 100, 150, $leido));
        $cfg = $this->config($this->empresaB);
        $this->assertArrayNotHasKey('goalAchievedAt', $cfg['salesGoalsByMonth'][$mes]);
        $this->assertEquals(5000, $cfg['salesGoalsByMonth'][$mes]['branchGoal']);
    }

    public function test_marca_de_meta_con_config_vacia_o_mes_como_lista(): void
    {
        $mes = now()->format('Y-m');
        // config_json NULL y, en la otra, el mes guardado como [] (json_encode de array vacío).
        DB::table('companies')->where('id', $this->empresaA)->update(['config_json' => null]);
        DB::table('companies')->where('id', $this->empresaB)->update(['config_json' => json_encode(['salesGoalsByMonth' => [$mes => []]])]);

        $this->assertTrue(MonthlyGoal::markAchieved($this->empresaA, 10, 20, []));
        $this->assertTrue(MonthlyGoal::markAchieved($this->empresaB, 10, 20, ['salesGoalsByMonth' => [$mes => []]]));
        foreach ([$this->empresaA, $this->empresaB] as $cid) {
            $this->assertNotEmpty($this->config($cid)['salesGoalsByMonth'][$mes]['goalAchievedAt']);
            $this->assertNotNull(MonthlyGoal::achievedThisMonth($cid));
        }
    }

    /* ─────────────────────────── 4. series ───────────────────────────────── */

    public function test_get_series_no_crea_series_sin_dueno_y_cada_empresa_ve_las_suyas(): void
    {
        $serieB = $this->serie($this->empresaB, null, 'boleta', 'B001', 700);        // RUC NULL, de B
        $legado = $this->serie(null, null, 'nota_credito', 'FC01', 1, false);         // sin dueño (pjgfact_db 27)
        $sinDuenoAntes = DB::table('document_series')->whereNull('company_id')->count();

        $r = $this->comoA('GET', '/api/document-series')->assertOk();
        $filas = collect($r->json());
        $this->assertNotEmpty($filas);
        $this->assertSame([$this->empresaA], $filas->pluck('company_id')->unique()->values()->all());
        $this->assertNotContains($serieB, $filas->pluck('id')->all());
        $this->assertNotContains($legado, $filas->pluck('id')->all());
        $this->assertSame($sinDuenoAntes, DB::table('document_series')->whereNull('company_id')->count(), 'El GET creó series sin dueño.');

        // A recibe sus 8 series por defecto, con su empresa y su RUC.
        $propias = DB::table('document_series')->where('company_id', $this->empresaA)->get();
        $this->assertCount(8, $propias);
        $this->assertSame([self::RUC_A], $propias->pluck('company_ruc')->unique()->values()->all());
        $this->assertSame(1, $propias->where('document_type', 'boleta')->where('is_default', true)->count());

        // Idempotente.
        $this->comoA('GET', '/api/document-series')->assertOk();
        $this->assertSame(8, DB::table('document_series')->where('company_id', $this->empresaA)->count());

        // B ya tenía boleta: no se le duplica (su B001 en 700 sigue siendo la única).
        $filasB = collect($this->comoB('GET', '/api/document-series')->assertOk()->json());
        $this->assertSame([$this->empresaB], $filasB->pluck('company_id')->unique()->values()->all());
        $this->assertSame(1, DB::table('document_series')->where('company_id', $this->empresaB)->where('document_type', 'boleta')->count());
        $this->assertSame(700, (int) $this->fila('document_series', $serieB)->next_number);
    }

    public function test_series_ajenas_o_sin_dueno_por_id_responden_404(): void
    {
        $serieB = $this->serie($this->empresaB, self::RUC_B, 'boleta', 'B001', 700);
        $legado = $this->serie(null, null, 'nota_debito', 'FD01', 1, false);
        $propia = $this->serie($this->empresaA, self::RUC_A, 'boleta', 'B001', 3);

        $this->comoA('GET', "/api/document-series/{$serieB}/preview")->assertStatus(404);
        $this->comoA('GET', "/api/document-series/{$legado}/preview")->assertStatus(404);
        $this->comoA('GET', "/api/document-series/{$propia}/preview")->assertOk()->assertJsonPath('preview', 'B001-000003');

        $clave = 'clave-maestra-de-prueba';
        $_SERVER['SUNAT_MASTER_KEY'] = $_ENV['SUNAT_MASTER_KEY'] = $clave;
        try {
            $token = hash_hmac('sha256', $clave, (string) config('app.key', 'eule-sunat'));
            $h = ['X-SUNAT-ACCESS-TOKEN' => $token];
            $this->comoA('PUT', "/api/document-series/{$serieB}", ['next_number' => 1], $h)->assertStatus(404);
            $this->comoA('DELETE', "/api/document-series/{$legado}", [], $h)->assertStatus(404);
            $this->assertSame(700, (int) $this->fila('document_series', $serieB)->next_number);
            $this->assertNotNull($this->fila('document_series', $legado));
            $this->comoA('PUT', "/api/document-series/{$propia}", ['next_number' => 5], $h)->assertOk();
            $this->assertSame(5, (int) $this->fila('document_series', $propia)->next_number);
        } finally {
            unset($_SERVER['SUNAT_MASTER_KEY'], $_ENV['SUNAT_MASTER_KEY']);
        }
    }

    public function test_en_base_de_una_empresa_las_series_heredadas_cuentan_y_no_se_duplican(): void
    {
        // Instancia dedicada: todo lo NULL es suyo. Se simula la medida de
        // AislamientoEmpresa::unicaEmpresa() (en esta base hay más empresas).
        $this->app->instance('pjg.aislamiento.unica_empresa', true);
        $heredada = $this->serie(null, null, 'boleta', 'B001', 5000);

        $filas = collect($this->comoA('GET', '/api/document-series')->assertOk()->json());
        $this->assertContains($heredada, $filas->pluck('id')->all());
        // Una B001 nueva en 1 reiniciaría el correlativo que ya emite: no se crea.
        $this->assertSame(0, DB::table('document_series')->where('company_id', $this->empresaA)->where('document_type', 'boleta')->count());
    }

    /** Venta POS de un servicio (sin lotes) por la ruta real. */
    private function venderPos(array $extra = [])
    {
        static $caja = null;
        $caja = $caja ?: $this->insertar('cash_sessions', [
            'code' => 'CAJA-SERIES-' . bin2hex(random_bytes(3)), 'company_id' => $this->empresaA, 'user_id' => $this->usuarioA,
            'status' => 'open', 'terminal_code' => 'T-SERIES', 'opening_amount' => 0, 'opened_at' => now(),
        ]);
        $prod = $this->insertar('products', ['company_id' => $this->empresaA, 'name' => 'SERVICIO-A', 'price' => 10, 'is_service' => true, 'status' => 'activo', 'active' => true]);
        return $this->comoA('POST', '/api/sales', $extra + [
            'cash_session_id' => $caja, 'document_type' => 'nota_venta', 'terminal_code' => 'T-SERIES',
            'items' => [['product_id' => $prod, 'qty' => 1, 'unit_price' => 10]],
            'payments' => [['method' => 'efectivo', 'amount' => 10]],
        ]);
    }

    public function test_la_venta_pos_no_consume_la_serie_de_otra_empresa(): void
    {
        // La NV01 de B con RUC NULL (como las de la empresa 1 en boticalima2),
        // la primera de la tabla y por defecto: antes era candidata para A.
        $serieB = $this->serie($this->empresaB, null, 'nota_venta', 'NV01', 900);

        // A sin serie propia: antes vendía con la de B (NV01-000900). Ahora no.
        $this->venderPos()->assertStatus(422);
        $this->assertSame(900, (int) $this->fila('document_series', $serieB)->next_number);

        // Con un series_id ajeno explícito, tampoco.
        $this->venderPos(['document_series_id' => $serieB])->assertStatus(422);
        $this->assertSame(900, (int) $this->fila('document_series', $serieB)->next_number);

        // El POS carga /document-series (crea las de A) y vende con la suya.
        $this->comoA('GET', '/api/document-series')->assertOk();
        $propia = DB::table('document_series')->where('company_id', $this->empresaA)->where('document_type', 'nota_venta')->first();
        $r = $this->venderPos()->assertStatus(201);
        $this->assertSame('NV01-000001', $r->json('number'));
        $this->assertSame($propia->id, (int) $r->json('document_series_id'));
        $this->assertSame(2, (int) $this->fila('document_series', $propia->id)->next_number);
        $this->assertSame(900, (int) $this->fila('document_series', $serieB)->next_number);
    }

    public function test_la_nota_de_credito_no_consume_la_serie_de_otra_empresa(): void
    {
        $serieB = $this->serie($this->empresaB, null, 'nota_credito', 'BC01', 700);
        $venta = $this->insertar('sales', [
            'company_id' => $this->empresaA, 'number' => 'B001-000123', 'document_type' => 'boleta',
            'status' => 'emitido', 'sunat_status' => 'aceptado', 'total' => 10, 'base' => 8.47, 'igv' => 1.53,
            'payment_method' => 'efectivo', 'company_ruc' => self::RUC_A,
        ]);
        $prod = $this->insertar('products', ['company_id' => $this->empresaA, 'name' => 'PROD-NC', 'price' => 10, 'status' => 'activo', 'active' => true]);
        $this->insertar('sale_items', [
            'sale_id' => $venta, 'company_id' => $this->empresaA, 'product_id' => $prod,
            'product_name' => 'PROD-NC', 'qty' => 1, 'unit_price' => 10, 'total' => 10,
        ]);
        $r = $this->comoA('POST', "/api/sales/{$venta}/credit-note", [
            'reason_code' => '01', 'reason' => 'Anulación', 'operation_type' => 'total',
            'affects_stock' => false, 'apply_cash_refund' => false,
        ]);
        $this->assertSame(201, $r->status(), $r->getContent());
        // Antes: BC01-000700 de B. Ahora: una BC01 propia, creada con dueño.
        $this->assertSame('BC01-000001', $r->json('code'));
        $usada = $this->fila('document_series', (int) $r->json('document_series_id'));
        $this->assertSame($this->empresaA, (int) $usada->company_id);
        $this->assertSame(700, (int) $this->fila('document_series', $serieB)->next_number);
    }

    public function test_la_anulacion_sunat_numera_con_la_empresa_de_la_venta_sin_tenant(): void
    {
        $serieB = $this->serie($this->empresaB, null, 'nota_credito', 'BC01', 700);
        $propia = $this->serie($this->empresaA, self::RUC_A, 'nota_credito', 'BC01', 41);
        $venta = DB::table('sales')->where('id', $this->insertar('sales', [
            'company_id' => $this->empresaA, 'number' => 'B001-000124', 'document_type' => 'boleta',
            'status' => 'emitido', 'total' => 10, 'terminal_code' => 'BOTICA-01',
        ]))->first();
        $this->app->forgetInstance('tenant');

        $m = new \ReflectionMethod(SunatGreenletService::class, 'nextCreditNoteSeries');
        $out = $m->invoke(app(SunatGreenletService::class), $venta, ['ruc' => self::RUC_A]);
        $this->assertSame($propia, (int) $out['series_id']);
        $this->assertSame('BC01-000041', $out['number']);
        $this->assertSame(700, (int) $this->fila('document_series', $serieB)->next_number);
    }
}
