<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * Aislamiento entre inquilinos — un caso por fuga confirmada.
 *
 * Todas las instancias comparten una sola base por empresa: en
 * `pjg_micro_postgres` conviven 20 boticas con ids correlativos, así que
 * acertar el id de un documento ajeno no requiere adivinar nada. Estas pruebas
 * montan DOS empresas, piden con el token de la empresa A un recurso de la
 * empresa B y exigen **404**.
 *
 * 404 y no 403: para quien no es el dueño, el documento no existe — un 403
 * confirmaría que ese id existe en otra botica. Y desde luego no 200 con datos
 * ajenos, ni 500.
 *
 * Cada prueba falla contra el código anterior al arreglo y pasa con él.
 * El último bloque son controles positivos: la empresa A sigue viendo y
 * tocando LO SUYO. Sin ellos, `return 404` siempre sería un arreglo verde.
 */
final class TenantIsolationTest extends TestCase
{
    use DatabaseTransactions;

    private int $empresaA;
    private int $empresaB;
    private string $tokenA;

    protected function setUp(): void
    {
        parent::setUp();

        $this->empresaA = $this->crearEmpresa('aislamiento-a', '20999000001');
        $this->empresaB = $this->crearEmpresa('aislamiento-b', '20999000002');
        $this->tokenA   = $this->crearTokenAdmin($this->empresaA);
    }

    /* ─────────────────────── infraestructura de la prueba ────────────────── */

    private function crearEmpresa(string $slug, string $ruc): int
    {
        $fila = ['slug' => $slug, 'ruc' => $ruc, 'is_active' => true,
                 'created_at' => now(), 'updated_at' => now()];
        foreach (['name' => 'Botica ' . $slug, 'nombre_comercial' => 'Botica ' . $slug,
                  'razon_social' => 'Botica ' . $slug . ' SAC', 'email' => $slug . '@test.local'] as $col => $val) {
            if (Schema::hasColumn('companies', $col)) $fila[$col] = $val;
        }
        return (int) DB::table('companies')->insertGetId($fila);
    }

    private function crearTokenAdmin(int $companyId): string
    {
        $userId = (int) DB::table('users')->insertGetId([
            'name' => 'Admin ' . $companyId, 'email' => 'admin' . $companyId . '@aislamiento.test',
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

        return $plain;
    }

    /** Petición autenticada como la empresa A. */
    private function comoA(string $metodo, string $uri, array $datos = [])
    {
        return $this->json($metodo, $uri, $datos, [
            'Authorization' => 'Bearer ' . $this->tokenA,
        ]);
    }

    /** Inserta una fila con sólo las columnas que existan en este esquema. */
    private function insertar(string $tabla, array $datos): int
    {
        $fila = ['created_at' => now(), 'updated_at' => now()];
        foreach ($datos as $col => $val) {
            if (Schema::hasColumn($tabla, $col)) $fila[$col] = $val;
        }
        return (int) DB::table($tabla)->insertGetId($fila);
    }

    private function productoDe(int $companyId): int
    {
        return $this->insertar('products', [
            'name' => 'Producto de ' . $companyId, 'company_id' => $companyId,
            'price' => 10, 'cost' => 5, 'stock' => 100, 'status' => 'activo', 'active' => true,
        ]);
    }

    private function loteDe(int $companyId, ?int $productId = null, bool $companyIdNulo = false): int
    {
        $productId = $productId ?: $this->productoDe($companyId);
        return $this->insertar('product_lots', [
            'product_id' => $productId,
            // `company_id` a NULL reproduce las filas heredadas de producción
            // (13 de 74 en micro, 21 de 1647 en demo, 11 de 28 en frio).
            'company_id' => $companyIdNulo ? null : $companyId,
            'lot' => 'L-' . $companyId, 'lot_number' => 'L-' . $companyId,
            'qty' => 50, 'qty_available' => 50, 'stock' => 50,
            'cost' => 5, 'price' => 10, 'status' => 'ok', 'quality_status' => 'aprobado',
            'expiry_date' => now()->addYear()->toDateString(),
        ]);
    }

    private function ventaDe(int $companyId): int
    {
        $ventaId = $this->insertar('sales', [
            'company_id' => $companyId, 'number' => 'B001-' . $companyId,
            'document_type' => 'boleta', 'status' => 'emitido',
            'customer_name' => 'Cliente secreto de ' . $companyId,
            'customer_document' => '4000000' . $companyId,
            'subtotal' => 100, 'igv' => 18, 'total' => 118, 'payment_method' => 'efectivo',
        ]);
        $this->insertar('sale_items', [
            'sale_id' => $ventaId, 'company_id' => $companyId,
            'product_id' => $this->productoDe($companyId), 'product_name' => 'Item reservado',
            'qty' => 1, 'unit_price' => 100, 'total' => 100,
        ]);
        return $ventaId;
    }

    private function ordenDeCompraDe(int $companyId): int
    {
        $proveedor = $this->insertar('providers', [
            'company_id' => $companyId, 'name' => 'Proveedor de ' . $companyId,
            'ruc' => '2088800000' . $companyId, 'status' => 'activo',
        ]);
        $ordenId = $this->insertar('purchase_orders', [
            'company_id' => $companyId, 'provider_id' => $proveedor,
            'code' => 'OC-' . $companyId, 'invoice' => 'F001-' . $companyId,
            'date' => now()->toDateString(), 'status' => 'approved', 'total' => 500,
        ]);
        // `purchase_order_items.company_id` va a NULL a propósito: en producción
        // está a NULL en el 100 % de las filas (micro y boticalima2). Se entra
        // por la orden, nunca por la columna propia de la línea.
        $this->insertar('purchase_order_items', [
            'purchase_order_id' => $ordenId, 'product_id' => $this->productoDe($companyId),
            'qty' => 10, 'cost' => 50, 'status' => 'pending',
        ]);
        return $ordenId;
    }

    private function cotizacionDe(int $companyId): int
    {
        return $this->insertar('sale_quotations', [
            'company_id' => $companyId, 'code' => 'COT-' . $companyId,
            'customer_name' => 'Cliente de ' . $companyId, 'status' => 'borrador',
            'subtotal' => 100, 'igv' => 18, 'total' => 118,
            'signed' => false, 'paid' => false,
        ]);
    }

    private function entregaDe(int $companyId): int
    {
        return $this->insertar('sale_deliveries_advanced', [
            'company_id' => $companyId, 'code' => 'GR-' . $companyId,
            'carrier' => 'Transportista de ' . $companyId,
            'address' => 'Dirección reservada de ' . $companyId,
            'tracking' => 'TRK-' . $companyId, 'status' => 'por_preparar',
        ]);
    }

    /* ════════════════ 1 · LECTURAS QUE SERVÍAN DATOS AJENOS ═══════════════ */

    /** GET /api/sales/{id}/dispatch-tracking — SaleController::saleWithItems */
    public function test_despacho_de_venta_ajena_da_404(): void
    {
        $venta = $this->ventaDe($this->empresaB);

        $r = $this->comoA('GET', "/api/sales/{$venta}/dispatch-tracking");

        $r->assertStatus(404);
        $this->assertStringNotContainsString('Cliente secreto', $r->getContent());
    }

    /** GET /api/reports/purchases/{id} — ReportController::purchaseDocument */
    public function test_documento_de_compra_ajena_da_404(): void
    {
        $orden = $this->ordenDeCompraDe($this->empresaB);

        $r = $this->comoA('GET', "/api/reports/purchases/{$orden}");

        $r->assertStatus(404);
        $this->assertStringNotContainsString('Proveedor de ' . $this->empresaB, $r->getContent());
    }

    /** GET /api/sales/deliveries/{id}/tracking — SaleAdvancedController */
    public function test_seguimiento_de_guia_ajena_da_404(): void
    {
        $entrega = $this->entregaDe($this->empresaB);

        $r = $this->comoA('GET', "/api/sales/deliveries/{$entrega}/tracking");

        $r->assertStatus(404);
        $this->assertStringNotContainsString('Dirección reservada', $r->getContent());
    }

    /* ═══════════ 2 · ESCRITURAS SOBRE STOCK AJENO (InventoryAdvanced) ═════ */

    /** PUT /api/inventory/lots/{id} — cambiaba coste, precio y disponible. */
    public function test_editar_lote_ajeno_da_404_y_no_toca_el_stock(): void
    {
        $lote = $this->loteDe($this->empresaB);

        $this->comoA('PUT', "/api/inventory/lots/{$lote}", [
            'cost' => 99999, 'qty_available' => 0,
        ])->assertStatus(404);

        $fila = DB::table('product_lots')->where('id', $lote)->first();
        $this->assertEquals(5, (float) $fila->cost, 'el coste del lote ajeno no debe cambiar');
        $this->assertEquals(50, (float) $fila->qty_available, 'el stock ajeno no debe cambiar');
    }

    /** POST /api/inventory/adjustments — movía existencias ajenas. */
    public function test_ajustar_stock_de_lote_ajeno_da_404(): void
    {
        $lote = $this->loteDe($this->empresaB);

        $this->comoA('POST', '/api/inventory/adjustments', [
            'product_lot_id' => $lote, 'qty_delta' => -50, 'reason' => 'intento cruzado',
        ])->assertStatus(404);

        $this->assertEquals(50, (float) DB::table('product_lots')->where('id', $lote)->value('qty_available'));
    }

    /** POST /api/inventory/scrap — daba de baja stock ajeno. */
    public function test_mermar_lote_ajeno_da_404(): void
    {
        $lote = $this->loteDe($this->empresaB);

        $this->comoA('POST', '/api/inventory/scrap', [
            'product_lot_id' => $lote, 'qty' => 50, 'reason' => 'intento cruzado',
        ])->assertStatus(404);

        $this->assertEquals(50, (float) DB::table('product_lots')->where('id', $lote)->value('qty_available'));
    }

    /** POST /api/inventory/stock-counts — recontaba stock ajeno. */
    public function test_recontar_lote_ajeno_da_404(): void
    {
        $lote = $this->loteDe($this->empresaB);

        $this->comoA('POST', '/api/inventory/stock-counts', [
            'product_lot_id' => $lote, 'counted_qty' => 0,
        ])->assertStatus(404);

        $this->assertEquals(50, (float) DB::table('product_lots')->where('id', $lote)->value('qty_available'));
    }

    /** POST /api/inventory/lots/{id}/status — ponía en cuarentena stock ajeno. */
    public function test_cambiar_estado_de_lote_ajeno_da_404(): void
    {
        $lote = $this->loteDe($this->empresaB);

        $this->comoA('POST', "/api/inventory/lots/{$lote}/status", [
            'status' => 'cuarentena', 'reason' => 'intento cruzado',
        ])->assertStatus(404);

        $this->assertSame('ok', DB::table('product_lots')->where('id', $lote)->value('status'));
    }

    /** POST /api/inventory/transfers — se llevaba el lote ajeno a otro almacén. */
    public function test_transferir_lote_ajeno_da_404(): void
    {
        $lote = $this->loteDe($this->empresaB);
        $almacen = $this->insertar('warehouses', ['code' => 'W-A', 'name' => 'Almacén A']);
        $destino = $this->insertar('warehouse_locations', [
            'warehouse_id' => $almacen, 'code' => 'L-A', 'name' => 'Ubicación A',
        ]);

        $this->comoA('POST', '/api/inventory/transfers', [
            'product_lot_id' => $lote, 'to_location_id' => $destino, 'qty' => 10,
        ])->assertStatus(404);

        $this->assertEquals(50, (float) DB::table('product_lots')->where('id', $lote)->value('qty_available'));
    }

    /* ══════════════ 3 · COTIZACIONES AJENAS (SaleAdvanced) ════════════════ */

    /** POST /api/sales/quotations/{id}/sign */
    public function test_firmar_cotizacion_ajena_da_404(): void
    {
        $cot = $this->cotizacionDe($this->empresaB);

        $this->comoA('POST', "/api/sales/quotations/{$cot}/sign")->assertStatus(404);

        $fila = DB::table('sale_quotations')->where('id', $cot)->first();
        $this->assertFalse((bool) $fila->signed, 'la cotización ajena no debe quedar firmada');
        $this->assertSame('borrador', $fila->status);
    }

    /** POST /api/sales/quotations/{id}/pay */
    public function test_marcar_pagada_cotizacion_ajena_da_404(): void
    {
        $cot = $this->cotizacionDe($this->empresaB);

        $this->comoA('POST', "/api/sales/quotations/{$cot}/pay")->assertStatus(404);

        $fila = DB::table('sale_quotations')->where('id', $cot)->first();
        $this->assertFalse((bool) $fila->paid);
        $this->assertSame('borrador', $fila->status);
    }

    /** POST /api/sales/quotations/{id}/cancel */
    public function test_cancelar_cotizacion_ajena_da_404(): void
    {
        $cot = $this->cotizacionDe($this->empresaB);

        $this->comoA('POST', "/api/sales/quotations/{$cot}/cancel", ['reason' => 'intento cruzado'])
             ->assertStatus(404);

        $this->assertSame('borrador', DB::table('sale_quotations')->where('id', $cot)->value('status'));
    }

    /* ═══════════ 4 · ÓRDENES DE COMPRA AJENAS (PurchaseAdvanced) ══════════ */

    /** POST /api/purchases/orders/{id}/approve */
    public function test_aprobar_orden_de_compra_ajena_da_404(): void
    {
        $orden = $this->ordenDeCompraDe($this->empresaB);

        $this->comoA('POST', "/api/purchases/orders/{$orden}/approve")->assertStatus(404);

        $this->assertSame('approved', DB::table('purchase_orders')->where('id', $orden)->value('status'));
    }

    /** POST /api/purchases/orders/{id}/cancel — escritura a ciegas, sin lectura previa. */
    public function test_anular_orden_de_compra_ajena_da_404(): void
    {
        $orden = $this->ordenDeCompraDe($this->empresaB);

        $this->comoA('POST', "/api/purchases/orders/{$orden}/cancel", ['reason' => 'intento cruzado'])
             ->assertStatus(404);

        $this->assertNotSame('cancelled', DB::table('purchase_orders')->where('id', $orden)->value('status'));
    }

    /** PUT /api/purchases/orders/{id} */
    public function test_editar_orden_de_compra_ajena_da_404(): void
    {
        $orden = $this->ordenDeCompraDe($this->empresaB);

        $this->comoA('PUT', "/api/purchases/orders/{$orden}", ['notes' => 'pisado desde otra botica'])
             ->assertStatus(404);

        $this->assertNotSame('pisado desde otra botica',
            DB::table('purchase_orders')->where('id', $orden)->value('notes'));
    }

    /* ═════════ 5 · NOTAS DE CRÉDITO / DÉBITO SOBRE VENTA AJENA ════════════ */

    /** POST /api/sales/{id}/credit-note */
    public function test_nota_de_credito_sobre_venta_ajena_da_404(): void
    {
        $venta = $this->ventaDe($this->empresaB);
        $antes = DB::table('sale_credit_notes')->count();

        $r = $this->comoA('POST', "/api/sales/{$venta}/credit-note", [
            'reason_code' => '01', 'reason' => 'intento cruzado',
        ]);

        $r->assertStatus(404);
        $this->assertStringNotContainsString('Cliente secreto', $r->getContent());
        $this->assertSame($antes, DB::table('sale_credit_notes')->count());
    }

    /** POST /api/sales/{id}/debit-note */
    public function test_nota_de_debito_sobre_venta_ajena_da_404(): void
    {
        $venta = $this->ventaDe($this->empresaB);
        $antes = DB::table('sale_debit_notes')->count();

        $r = $this->comoA('POST', "/api/sales/{$venta}/debit-note", [
            'reason_code' => '01', 'amount' => 10, 'reason' => 'intento cruzado',
        ]);

        $r->assertStatus(404);
        $this->assertStringNotContainsString('Cliente secreto', $r->getContent());
        $this->assertSame($antes, DB::table('sale_debit_notes')->count());
    }

    /* ═══════════════════ 6 · CONTROLES POSITIVOS ══════════════════════════ */
    /* Un `return 404` siempre también pasaría todo lo de arriba. Esto exige
       que la empresa A siga viendo y tocando LO SUYO.                        */

    public function test_la_empresa_sigue_viendo_su_propio_despacho_de_venta(): void
    {
        $venta = $this->ventaDe($this->empresaA);

        $this->comoA('GET', "/api/sales/{$venta}/dispatch-tracking")
             ->assertStatus(200)
             ->assertJsonPath('sale.id', $venta);
    }

    public function test_la_empresa_sigue_viendo_su_propio_documento_de_compra(): void
    {
        $orden = $this->ordenDeCompraDe($this->empresaA);

        $this->comoA('GET', "/api/reports/purchases/{$orden}")
             ->assertStatus(200)
             ->assertJsonPath('id', $orden);
    }

    public function test_la_empresa_sigue_firmando_su_propia_cotizacion(): void
    {
        $cot = $this->cotizacionDe($this->empresaA);

        $this->comoA('POST', "/api/sales/quotations/{$cot}/sign")->assertStatus(200);

        $this->assertTrue((bool) DB::table('sale_quotations')->where('id', $cot)->value('signed'));
    }

    public function test_la_empresa_sigue_editando_su_propio_lote(): void
    {
        $lote = $this->loteDe($this->empresaA);

        $this->comoA('PUT', "/api/inventory/lots/{$lote}", ['cost' => 7])->assertStatus(200);

        $this->assertEquals(7, (float) DB::table('product_lots')->where('id', $lote)->value('cost'));
    }

    /**
     * La «tercera categoría»: un lote heredado con `company_id` a NULL.
     *
     * Es la prueba que justifica entrar por el producto y no por la columna
     * propia del lote. Si se acotara por `product_lots.company_id`, este lote
     * —legítimo, del dueño— devolvería 404 y el arreglo habría cambiado una
     * fuga por una avería invisible.
     */
    public function test_lote_heredado_con_company_id_nulo_sigue_siendo_editable_por_su_dueno(): void
    {
        $producto = $this->productoDe($this->empresaA);
        $lote = $this->loteDe($this->empresaA, $producto, companyIdNulo: true);

        $this->comoA('PUT', "/api/inventory/lots/{$lote}", ['cost' => 11])->assertStatus(200);

        $this->assertEquals(11, (float) DB::table('product_lots')->where('id', $lote)->value('cost'));
    }

    /** …y ese mismo lote huérfano sigue siendo inalcanzable desde otra botica. */
    public function test_lote_heredado_con_company_id_nulo_no_es_alcanzable_desde_otra_botica(): void
    {
        $lote = $this->loteDe($this->empresaB, null, companyIdNulo: true);

        $this->comoA('PUT', "/api/inventory/lots/{$lote}", ['cost' => 99999])->assertStatus(404);

        $this->assertEquals(5, (float) DB::table('product_lots')->where('id', $lote)->value('cost'));
    }
}
