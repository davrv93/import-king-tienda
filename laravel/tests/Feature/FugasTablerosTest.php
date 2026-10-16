<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * Fugas entre empresas en los CUATRO tableros (auditoría 26-09-2026):
 * GET /api/sales/advanced, /api/purchases/advanced, /api/inventory/advanced
 * y /api/reports/dashboard.
 *
 * No son lecturas por id (eso lo cubre TenantIsolationTest): son listados y
 * KPIs que salían sin filtro de empresa. En la base de boticalima2 conviven
 * tres empresas y innomax recibía la bitácora de ventas de la Botica Lima con
 * nombres de usuario e IP.
 *
 * Se siembran dos empresas en la misma base. Todo lo de B lleva un marcador
 * «SECRETO-B» que no debe aparecer en ninguna respuesta de A; y cada prueba
 * comprueba además que A sigue viendo LO SUYO (sin eso, devolver vacío
 * siempre sería un arreglo verde).
 */
final class FugasTablerosTest extends TestCase
{
    use DatabaseTransactions;

    private int $empresaA;
    private int $empresaB;
    private int $usuarioA;
    private int $usuarioB;
    private string $tokenA;

    protected function setUp(): void
    {
        parent::setUp();
        $this->empresaA = $this->crearEmpresa('fugas-a', '20999100001');
        $this->empresaB = $this->crearEmpresa('fugas-b', '20999100002');
        [$this->usuarioA, $this->tokenA] = $this->crearAdmin($this->empresaA);
        [$this->usuarioB] = $this->crearAdmin($this->empresaB);
        $this->sembrar($this->empresaA, $this->usuarioA, 'PROPIO-A');
        $this->sembrar($this->empresaB, $this->usuarioB, 'SECRETO-B');
    }

    /* ─────────────────────────── infraestructura ─────────────────────────── */

    private function crearEmpresa(string $slug, string $ruc): int
    {
        $fila = ['slug' => $slug, 'ruc' => $ruc, 'is_active' => true, 'created_at' => now(), 'updated_at' => now()];
        foreach (['name' => 'Botica ' . $slug, 'nombre_comercial' => 'Botica ' . $slug,
                  'razon_social' => 'Botica ' . $slug . ' SAC', 'email' => $slug . '@test.local'] as $col => $val) {
            if (Schema::hasColumn('companies', $col)) $fila[$col] = $val;
        }
        return (int) DB::table('companies')->insertGetId($fila);
    }

    /** @return array{0:int,1:string} [user_id, token] */
    private function crearAdmin(int $companyId): array
    {
        $userId = (int) DB::table('users')->insertGetId([
            'name' => 'Admin ' . $companyId, 'email' => 'admin' . $companyId . '@fugas.test',
            'password' => bcrypt('secret'), 'role' => 'admin', 'is_active' => true,
            'company_id' => $companyId, 'created_at' => now(), 'updated_at' => now(),
        ]);
        $plain = 'tok-' . $companyId . '-' . bin2hex(random_bytes(16));
        DB::table('oauth_access_tokens')->insert([
            'id' => hash('sha256', $plain), 'user_id' => $userId, 'client_id' => 1,
            'name' => 'test', 'scopes' => '[]', 'revoked' => false,
            'expires_at' => now()->addDay(), 'company_id' => $companyId,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        return [$userId, $plain];
    }

    private function comoA(string $uri, array $cabeceras = [])
    {
        return $this->json('GET', $uri, [], ['Authorization' => 'Bearer ' . $this->tokenA] + $cabeceras);
    }

    private function insertar(string $tabla, array $datos): int
    {
        $fila = ['created_at' => now(), 'updated_at' => now()];
        foreach ($datos as $col => $val) {
            if (Schema::hasColumn($tabla, $col)) $fila[$col] = $val;
        }
        return (int) DB::table($tabla)->insertGetId($fila);
    }

    /** Una empresa completa: producto bajo mínimo con lote, compras, CxP, bitácora… */
    private function sembrar(int $cid, int $uid, string $m): void
    {
        $producto = $this->insertar('products', [
            'company_id' => $cid, 'name' => "PRODUCTO-$m", 'price' => 10, 'cost' => 5,
            'stock' => 0, 'min_stock' => 50, 'status' => 'activo', 'active' => true,
        ]);
        $this->insertar('product_lots', [
            'company_id' => $cid, 'product_id' => $producto, 'lot' => "LOTE-$m", 'lot_number' => "LOTE-$m",
            'qty' => 1, 'qty_available' => 1, 'stock' => 1, 'status' => 'ok', 'quality_status' => 'aprobado',
            'expiry_date' => now()->addYear()->toDateString(),
        ]);
        $proveedor = $this->insertar('providers', [
            'company_id' => $cid, 'name' => "PROVEEDOR-$m", 'ruc' => '2077700000' . $cid, 'status' => 'activo', 'delivery_days' => $cid,
        ]);
        $orden = $this->insertar('purchase_orders', [
            'company_id' => $cid, 'provider_id' => $proveedor, 'code' => "OC-$m", 'invoice' => "F-$m",
            'date' => now()->toDateString(), 'status' => 'por_recibir', 'total' => 100 * $cid,
        ]);
        $this->insertar('accounts_payable', [
            'company_id' => $cid, 'provider_id' => $proveedor, 'document' => "CXP-$m",
            'amount' => 10, 'paid_amount' => 0, 'currency' => 'PEN', 'due_date' => now()->addDays(5)->toDateString(), 'status' => 'pendiente',
        ]);
        $this->insertar('reordering_rules', ['company_id' => $cid, 'product_id' => $producto, 'min_qty' => 1, 'max_qty' => 9, 'notes' => "REGLA-$m"]);
        $this->insertar('purchase_tenders', ['company_id' => $cid, 'code' => "LIC-$m", 'title' => "LIC-$m"]);
        $this->insertar('supplier_bills', ['purchase_order_id' => $orden, 'invoice' => "FACT-$m", 'total' => 10, 'status' => 'observada', 'payment_status' => 'pendiente']);
        $this->insertar('purchase_rfqs', ['provider_id' => $proveedor, 'code' => "RFQ-$m", 'title' => "RFQ-$m", 'status' => 'sent']);
        $this->insertar('purchase_audit_events', ['entity_type' => 'x', 'entity_id' => 1, 'event' => 'x', 'user_id' => $uid, 'user_name' => "AUDCOMPRA-$m"]);
        $this->insertar('sale_audit_events', ['entity_type' => 'x', 'entity_id' => 1, 'event' => 'x', 'user_id' => $uid, 'user_name' => "AUDVENTA-$m", 'ip_address' => '10.0.0.' . $cid]);
        $this->insertar('sale_document_attachments', ['entity_type' => 'sale', 'entity_id' => 1, 'path' => "p/$m", 'original_name' => "ADJ-$m", 'uploaded_by' => $uid]);
        $this->insertar('inventory_movements', ['product_id' => $producto, 'type' => 'salida_venta', 'qty' => -1, 'notes' => "KARDEX-$m"]);
        $this->insertar('inventory_stock_counts', ['code' => "CONTEO-$m", 'created_by' => $uid, 'status' => 'posted']);
        $this->insertar('sale_pricelists', ['name' => "TARIFA-$m", 'product_id' => $producto, 'discount_percent' => 5]);
    }

    private function sinSecretos($respuesta): void
    {
        $this->assertStringNotContainsString('SECRETO-B', $respuesta->getContent());
    }

    /* ─────────────────────────────── pruebas ────────────────────────────── */

    public function test_ventas_avanzadas_no_sirve_bitacora_kardex_ni_adjuntos_ajenos(): void
    {
        DB::table('sale_subscriptions')->insert(['code' => 'SUS-1', 'customer_name' => 'SUSCRIPTOR-SECRETO-B', 'plan' => 'x', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('sale_pricelists')->insert(['name' => 'TARIFA-SIN-DUENO-SECRETO-B', 'created_at' => now(), 'updated_at' => now()]);

        $r = $this->comoA('/api/sales/advanced')->assertOk();

        $this->sinSecretos($r);
        $c = $r->getContent();
        foreach (['AUDVENTA-PROPIO-A', 'KARDEX-PROPIO-A', 'ADJ-PROPIO-A', 'TARIFA-PROPIO-A'] as $propio) {
            $this->assertStringContainsString($propio, $c, "A dejó de ver $propio");
        }
    }

    public function test_compras_avanzadas_no_sirve_productos_cxp_ni_kpis_ajenos(): void
    {
        $r = $this->comoA('/api/purchases/advanced')->assertOk();

        $this->sinSecretos($r);
        $c = $r->getContent();
        foreach (['PRODUCTO-PROPIO-A', 'CXP-PROPIO-A', 'REGLA-PROPIO-A', 'LIC-PROPIO-A', 'FACT-PROPIO-A', 'RFQ-PROPIO-A', 'AUDCOMPRA-PROPIO-A'] as $propio) {
            $this->assertStringContainsString($propio, $c, "A dejó de ver $propio");
        }
        $k = $r->json('kpis');
        $this->assertEquals(100 * $this->empresaA, (float) $k['purchase_total']);
        $this->assertEquals(1, (int) $k['rfq_open_count']);
        $this->assertEquals(1, (int) $k['bill_observed_count']);
        $this->assertEquals((float) $this->empresaA, (float) $k['avg_lead_days']);
        $this->assertSame(1, (int) $r->json('buyer_workbench.pending.pending_supplier_bills'));
    }

    public function test_inventario_avanzado_cuenta_solo_lotes_y_conteos_propios(): void
    {
        $r = $this->comoA('/api/inventory/advanced')->assertOk();

        $this->sinSecretos($r);
        $this->assertSame(1, (int) $r->json('kpis.lot_count'));
        $this->assertStringContainsString('CONTEO-PROPIO-A', $r->getContent());
    }

    public function test_dashboard_de_reportes_no_sirve_compras_cxp_ni_salud_de_la_base(): void
    {
        $r = $this->comoA('/api/reports/dashboard?period=month')->assertOk();

        $this->sinSecretos($r);
        $k = $r->json('kpis');
        $this->assertSame(1, (int) $k['lots_count']);
        $this->assertSame(1, (int) $k['kardex_movements_count']);
        $this->assertSame(1, (int) $k['pending_receipt_count']);
        $this->assertSame([], $r->json('health'), 'la salud de la base es del servidor, no de la empresa');
        $c = $r->getContent();
        foreach (['PROVEEDOR-PROPIO-A', 'CXP-PROPIO-A', 'OC-PROPIO-A'] as $propio) {
            $this->assertStringContainsString($propio, $c, "A dejó de ver $propio");
        }
        $this->assertEquals(100 * $this->empresaA, (float) collect($r->json('trends.purchases'))->sum('total'));
    }
}
