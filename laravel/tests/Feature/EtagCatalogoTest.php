<?php

namespace Tests\Feature;

use App\Services\SunatGreenletService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * ETag / 304 de /api/products y /api/customers (plan de rendimiento, F2).
 *
 * Lo que se prueba es la FIRMA (App\Support\FirmaCatalogo): que se mueva con
 * cada escritura que cambia el cuerpo —también las que no tocan updated_at,
 * como la devolución de stock de una NC— y que no se mueva sola. Una firma que
 * no se mueve con una escritura deja al POS con stock viejo sin que nadie lo
 * note, porque el 304 no es un error.
 *
 * Cada escritura va por su ruta REAL (venta, anulación, NC, ajuste, edición de
 * producto, alta de cliente), no por un UPDATE de la prueba: así, si mañana
 * alguien cambia cómo se descuenta un lote, la prueba lo sigue cubriendo.
 */
final class EtagCatalogoTest extends TestCase
{
    use DatabaseTransactions;

    private const PRODUCTOS = '/api/products?with_lots_stock=1';
    private const CLIENTES  = '/api/customers?status=activo&limit=1000';

    private int $empresa;
    private string $ruc;
    private int $admin;
    private string $tokAdmin;
    private string $tokCajero;
    private int $producto;
    private int $lote;

    protected function setUp(): void
    {
        parent::setUp();

        // Nada de SUNAT de verdad: la NC y la venta quedan en pendiente_envio,
        // pero si algún camino intentara transmitir, contesta este doble.
        $this->app->instance(SunatGreenletService::class, new class extends SunatGreenletService {
            protected function transmit(array $doc, array $config, array $payload, string $mode): array
            {
                return ['ok' => true, 'sent' => false, 'status' => 'pendiente_envio', 'message' => 'prueba',
                        'mode' => $mode, 'document' => $doc];
            }
        });

        $this->ruc = '20' . random_int(100000000, 999999999);
        $this->empresa = $this->insertar('companies', [
            'slug' => 'etag-a-' . bin2hex(random_bytes(3)), 'ruc' => $this->ruc, 'is_active' => true,
            'name' => 'Botica ETag A', 'nombre_comercial' => 'Botica ETag A',
            'razon_social' => 'Botica ETag A SAC', 'email' => 'a@etag.test',
        ]);
        [$this->admin, $this->tokAdmin] = $this->usuario($this->empresa, 'admin');
        [, $this->tokCajero] = $this->usuario($this->empresa, 'vendedor');

        $this->producto = $this->insertar('products', [
            'name' => 'Paracetamol 500 mg', 'code' => 'P-ETAG', 'company_id' => $this->empresa,
            'price' => 3.80, 'cost' => 1.5, 'stock' => 50, 'status' => 'activo', 'active' => true,
            'igv_condition' => 'gravado',
        ]);
        $this->lote = $this->insertar('product_lots', [
            'product_id' => $this->producto, 'company_id' => $this->empresa,
            'lot' => 'L-ETAG', 'lot_number' => 'L-ETAG', 'qty' => 50, 'qty_available' => 50, 'stock' => 50,
            'cost' => 1.5, 'price' => 3.80, 'status' => 'ok', 'quality_status' => 'aprobado',
            'expiry_date' => now()->addYear()->toDateString(),
        ]);
        $this->insertar('customers', [
            'company_id' => $this->empresa, 'customer_name' => 'Cliente Uno', 'customer_document' => '12345678',
            'document_type' => 'DNI', 'status' => 'activo',
        ]);
    }

    /* ───────────────────────── infraestructura ───────────────────────── */

    private function insertar(string $tabla, array $datos): int
    {
        $fila = ['created_at' => now(), 'updated_at' => now()];
        foreach ($datos as $col => $val) {
            if (Schema::hasColumn($tabla, $col)) $fila[$col] = $val;
        }
        return (int) DB::table($tabla)->insertGetId($fila);
    }

    /** @return array{0:int,1:string} [user_id, token en claro] */
    private function usuario(int $empresa, string $rol, $sucursales = null): array
    {
        $id = $this->insertar('users', [
            'name' => "ETag {$rol}", 'email' => $rol . bin2hex(random_bytes(4)) . '@etag.test',
            'password' => bcrypt('secret'), 'role' => $rol, 'is_active' => true, 'company_id' => $empresa,
            'branch_ids' => $sucursales === null ? null : json_encode($sucursales),
        ]);
        $plano = 'tok-etag-' . bin2hex(random_bytes(16));
        DB::table('oauth_access_tokens')->insert([
            'id' => hash('sha256', $plano), 'user_id' => $id, 'client_id' => 1, 'name' => 'test',
            'scopes' => '[]', 'revoked' => false, 'expires_at' => now()->addDay(), 'company_id' => $empresa,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        return [$id, $plano];
    }

    private function pedir(string $uri, ?string $etag = null, ?string $token = null, array $extra = [])
    {
        $h = ['Authorization' => 'Bearer ' . ($token ?? $this->tokAdmin)] + $extra;
        if ($etag !== null) $h['If-None-Match'] = $etag;
        return $this->getJson($uri, $h);
    }

    private function api(string $metodo, string $uri, array $datos = [])
    {
        return $this->json($metodo, $uri, $datos, ['Authorization' => 'Bearer ' . $this->tokAdmin]);
    }

    private function etag(string $uri, ?string $token = null, array $extra = []): string
    {
        $r = $this->pedir($uri, null, $token, $extra);
        $r->assertOk();
        $etag = (string) $r->headers->get('ETag');
        $this->assertMatchesRegularExpression('#^W/"[a-z0-9]+-[0-9a-f]{32}"$#', $etag);
        return $etag;
    }

    /** La firma cambió: el ETag viejo ya no da 304 y el nuevo sí. */
    private function assertCambio(string $uri, string $antes, string $que): string
    {
        $r = $this->pedir($uri, $antes);
        $r->assertStatus(200);
        $despues = (string) $r->headers->get('ETag');
        $this->assertNotSame($antes, $despues, "la firma de {$uri} no se movió tras: {$que}");
        $this->pedir($uri, $despues)->assertStatus(304);
        return $despues;
    }

    private function cajaYSerie(): int
    {
        $caja = $this->insertar('cash_sessions', [
            'code' => 'CAJA-ETAG-' . bin2hex(random_bytes(3)), 'company_id' => $this->empresa,
            'user_id' => $this->admin, 'status' => 'open', 'terminal_code' => 'T-ETAG',
            'opening_amount' => 0, 'expected_cash' => 0, 'opened_at' => now(),
        ]);
        $this->insertar('document_series', [
            'company_ruc' => $this->ruc, 'company_id' => $this->empresa, 'document_type' => 'boleta',
            'sunat_code' => '03', 'series' => 'B901', 'next_number' => 1, 'padding' => 6,
            'is_default' => true, 'active' => true, 'terminal_code' => 'T-ETAG',
        ]);
        return $caja;
    }

    private function vender(int $caja, float $qty = 2): int
    {
        $total = round($qty * 3.80, 2);
        $r = $this->api('POST', '/api/sales', [
            'cash_session_id' => $caja, 'terminal_code' => 'T-ETAG', 'document_type' => 'boleta',
            'company_ruc' => $this->ruc, 'customer_name' => 'Cliente varios',
            'items' => [['product_id' => $this->producto, 'qty' => $qty, 'unit_price' => 3.80]],
            'payments' => [['method' => 'efectivo', 'amount' => $total]],
            'auto_apply' => false,
        ]);
        $this->assertContains($r->status(), [200, 201], 'la venta no se registró: ' . $r->getContent());
        return (int) $r->json('id');
    }

    private function stockDelLote(): float
    {
        return (float) DB::table('product_lots')->where('id', $this->lote)->value('qty_available');
    }

    /* ─────────────────────────────── pruebas ─────────────────────────────── */

    public function test_200_con_etag_debil_y_304_con_el_mismo(): void
    {
        foreach ([self::PRODUCTOS, self::CLIENTES, '/api/customers?page=1&per_page=15'] as $uri) {
            $r = $this->pedir($uri);
            $r->assertOk();
            $etag = (string) $r->headers->get('ETag');
            $this->assertStringStartsWith('W/"', $etag, $uri);
            $this->assertStringContainsString('no-cache', (string) $r->headers->get('Cache-Control'));
            $this->assertStringContainsString('private', (string) $r->headers->get('Cache-Control'));

            // Estable: sin cambios, la misma etiqueta.
            $this->assertSame($etag, $this->etag($uri), "{$uri}: la firma se mueve sola");

            $n = $this->pedir($uri, $etag);
            $n->assertStatus(304);
            $this->assertSame('', $n->getContent());
            $this->assertSame($etag, $n->headers->get('ETag'));
            // Por el borde el ETag llega débil y en lista; también coincide.
            $this->pedir($uri, '"otro", ' . $etag)->assertStatus(304);
            $this->pedir($uri, 'W/"otro"')->assertStatus(200);
        }
    }

    public function test_el_304_no_ejecuta_la_consulta_del_catalogo_ni_de_clientes(): void
    {
        $etagP = $this->etag(self::PRODUCTOS);
        $etagC = $this->etag(self::CLIENTES);

        $sql = [];
        DB::listen(function ($q) use (&$sql) { $sql[] = $q->sql; });

        $this->pedir(self::PRODUCTOS, $etagP)->assertStatus(304);
        $this->pedir(self::CLIENTES, $etagC)->assertStatus(304);

        $pesadas = array_filter($sql, fn ($s) =>
            str_contains($s, 'DISTINCT ON') || str_contains($s, 'lots_stock')
            || str_contains($s, '"products" as "p"') || str_contains($s, '"customers" as "c"'));
        $this->assertSame([], array_values($pesadas), 'el 304 armó la respuesta igual');
        // Y la firma es UNA consulta por endpoint.
        $firmas = array_filter($sql, fn ($s) => str_contains($s, 'xmin'));
        $this->assertCount(2, $firmas);
    }

    public function test_venta_y_anulacion_mueven_la_firma_de_productos(): void
    {
        $caja = $this->cajaYSerie();
        $etag = $this->etag(self::PRODUCTOS);

        $venta = $this->vender($caja, 2);
        $this->assertSame(48.0, $this->stockDelLote(), 'la venta no descontó el lote');
        $etag = $this->assertCambio(self::PRODUCTOS, $etag, 'venta');

        $this->api('POST', "/api/sales/{$venta}/cancel", ['reason' => 'prueba ETag'])->assertOk();
        $this->assertSame(50.0, $this->stockDelLote(), 'la anulación no devolvió el lote');
        $this->assertCambio(self::PRODUCTOS, $etag, 'anulación');
    }

    public function test_nota_de_credito_mueve_la_firma_de_productos(): void
    {
        $caja = $this->cajaYSerie();
        $venta = $this->vender($caja, 1);
        DB::table('sales')->where('id', $venta)->update(['sunat_status' => 'aceptado', 'status' => 'emitido']);
        $this->insertar('document_series', [
            'company_ruc' => $this->ruc, 'company_id' => $this->empresa, 'document_type' => 'nota_credito',
            'sunat_code' => '07', 'series' => 'BC91', 'next_number' => 1, 'padding' => 6,
            'is_default' => true, 'active' => true,
        ]);
        $etag = $this->etag(self::PRODUCTOS);
        $antes = $this->stockDelLote();

        $this->api('POST', "/api/sales/{$venta}/credit-note", [
            'reason_code' => '07', 'reason' => 'Devolución', 'operation_type' => 'total',
            'affects_stock' => true, 'apply_cash_refund' => false,
        ])->assertStatus(201);
        $this->assertSame($antes + 1, $this->stockDelLote(), 'la NC no reingresó el stock');
        $this->assertCambio(self::PRODUCTOS, $etag, 'nota de crédito');
    }

    /**
     * El caso que descarta `max(updated_at)`: SunatGreenletService devuelve el
     * stock de una NC/anulación con `->increment('stock', …)`, que NO toca
     * updated_at. Con xmin la firma se mueve igual.
     */
    public function test_un_update_que_no_toca_updated_at_tambien_mueve_la_firma(): void
    {
        $etag = $this->etag(self::PRODUCTOS);
        $marca = DB::table('product_lots')->where('id', $this->lote)->value('updated_at');

        DB::table('product_lots')->where('id', $this->lote)->increment('stock', 1);

        $this->assertSame($marca, DB::table('product_lots')->where('id', $this->lote)->value('updated_at'));
        $this->assertCambio(self::PRODUCTOS, $etag, 'increment sin updated_at');
    }

    public function test_ajuste_de_inventario_y_edicion_de_producto_mueven_la_firma(): void
    {
        $etag = $this->etag(self::PRODUCTOS);

        $this->api('POST', '/api/inventory/adjustments', [
            'product_lot_id' => $this->lote, 'qty_delta' => -3, 'reason' => 'merma (prueba ETag)',
        ])->assertOk();
        $this->assertSame(47.0, $this->stockDelLote());
        $etag = $this->assertCambio(self::PRODUCTOS, $etag, 'ajuste de inventario');

        $this->api('PUT', "/api/products/{$this->producto}", ['name' => 'Paracetamol 500 mg x 100'])->assertOk();
        $etag = $this->assertCambio(self::PRODUCTOS, $etag, 'edición de producto');

        // Producto nuevo (alta directa) y borrado de lote: count(*) los cubre.
        $otro = $this->insertar('products', ['name' => 'Ibuprofeno', 'company_id' => $this->empresa, 'price' => 2]);
        $etag = $this->assertCambio(self::PRODUCTOS, $etag, 'alta de producto');
        DB::table('products')->where('id', $otro)->delete();
        $this->assertCambio(self::PRODUCTOS, $etag, 'baja de producto');
    }

    public function test_clientes_alta_y_edicion_mueven_la_firma(): void
    {
        $etag = $this->etag(self::CLIENTES);

        $r = $this->api('POST', '/api/customers', ['customer_name' => 'Cliente Nuevo', 'customer_document' => '87654321']);
        $r->assertStatus(201);
        $etag = $this->assertCambio(self::CLIENTES, $etag, 'alta de cliente');

        $this->api('PUT', '/api/customers/' . $r->json('id'), ['phone' => '999888777'])->assertOk();
        $this->assertCambio(self::CLIENTES, $etag, 'edición de cliente');
    }

    public function test_otra_empresa_nunca_comparte_etag_ni_recibe_un_304_cruzado(): void
    {
        $otra = $this->insertar('companies', [
            'slug' => 'etag-b-' . bin2hex(random_bytes(3)), 'ruc' => '20' . random_int(100000000, 999999999),
            'is_active' => true, 'name' => 'Botica ETag B', 'nombre_comercial' => 'Botica ETag B',
            'razon_social' => 'Botica ETag B SAC', 'email' => 'b@etag.test',
        ]);
        [, $tokB] = $this->usuario($otra, 'admin');
        $this->insertar('products', ['name' => 'Producto de B', 'company_id' => $otra, 'price' => 9]);

        foreach ([self::PRODUCTOS, self::CLIENTES] as $uri) {
            $etagA = $this->etag($uri);
            $etagB = $this->etag($uri, $tokB);
            $this->assertNotSame($etagA, $etagB, $uri);
            $this->pedir($uri, $etagA, $tokB)->assertStatus(200);
            $this->pedir($uri, $etagB)->assertStatus(200);
        }
        // Y B sigue viendo SOLO lo suyo tras recibir el 200.
        $nombres = array_column($this->pedir(self::PRODUCTOS, null, $tokB)->json(), 'name');
        $this->assertSame(['Producto de B'], $nombres);
    }

    public function test_el_cajero_no_recibe_el_etag_del_admin(): void
    {
        $etagAdmin = $this->etag(self::PRODUCTOS);
        $r = $this->pedir(self::PRODUCTOS, $etagAdmin, $this->tokCajero);
        $r->assertStatus(200);   // su cuerpo es otro: sin costo
        $this->assertNotSame($etagAdmin, $r->headers->get('ETag'));
        $this->assertNull($r->json('0.cost'));
    }

    public function test_otra_sucursal_no_comparte_etag(): void
    {
        if (! Schema::hasTable('branches')) {
            $this->markTestSkipped('Sin tabla branches.');
        }
        $b1 = $this->insertar('branches', ['company_id' => $this->empresa, 'name' => 'Local 1', 'code' => 'L1',
            'is_active' => true, 'is_default' => true]);
        $b2 = $this->insertar('branches', ['company_id' => $this->empresa, 'name' => 'Local 2', 'code' => 'L2',
            'is_active' => true, 'is_default' => false]);

        foreach ([self::PRODUCTOS, self::CLIENTES] as $uri) {
            $e1 = $this->etag($uri, null, ['X-Branch-Id' => (string) $b1]);
            $e2 = $this->etag($uri, null, ['X-Branch-Id' => (string) $b2]);
            $this->assertNotSame($e1, $e2, $uri);
            $this->pedir($uri, $e1, null, ['X-Branch-Id' => (string) $b2])->assertStatus(200);
            $this->pedir($uri, $e1, null, ['X-Branch-Id' => (string) $b1])->assertStatus(304);
        }
    }

    public function test_middleware_hash_del_cuerpo_en_otros_get_y_nunca_en_errores(): void
    {
        $r = $this->pedir('/api/document-series');
        $r->assertOk();
        $etag = (string) $r->headers->get('ETag');
        $this->assertStringStartsWith('W/"b-', $etag);
        $this->pedir('/api/document-series', $etag)->assertStatus(304);

        // Un 404 no lleva ETag (un error no se ratifica).
        $e = $this->pedir('/api/customers/999999999');
        $e->assertStatus(404);
        $this->assertNull($e->headers->get('ETag'));
        // Sin sesión: 401 sin ETag.
        $s = $this->getJson('/api/products?with_lots_stock=1');
        $this->assertSame(401, $s->status());
        $this->assertNull($s->headers->get('ETag'));
    }
}
