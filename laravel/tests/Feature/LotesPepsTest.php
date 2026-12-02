<?php

namespace Tests\Feature;

use App\Services\SunatGreenletService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * Inventario por lotes de ingreso con PEPS (docs/PLAN_TRABAJO_LOTES_PEPS.md).
 *
 * Las ventas pasan por la ruta REAL del POS (POST /api/sales): así se prueba
 * que el motor PEPS está enganchado donde vende Import King, no en un atajo.
 * Cada prueba corre en una transacción que se revierte.
 */
final class LotesPepsTest extends TestCase
{
    use DatabaseTransactions;

    private int $empresa;
    private string $ruc;
    private int $admin;
    private string $tok;
    private string $tokVendedor;
    private int $caja;
    private array $p = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->app->instance(SunatGreenletService::class, new class extends SunatGreenletService {
            protected function transmit(array $doc, array $config, array $payload, string $mode): array
            {
                return ['ok' => true, 'sent' => false, 'status' => 'pendiente_envio', 'message' => 'prueba', 'mode' => $mode, 'document' => $doc];
            }
        });
        $this->ruc = '20' . random_int(100000000, 999999999);
        $this->empresa = $this->insertar('companies', [
            'slug' => 'peps-' . bin2hex(random_bytes(3)), 'ruc' => $this->ruc, 'is_active' => true,
            'name' => 'Perfumería PEPS', 'nombre_comercial' => 'Perfumería PEPS', 'razon_social' => 'Perfumería PEPS SAC',
            'email' => 'peps@test.local', 'business_type' => 'perfumeria',
        ]);
        [$this->admin, $this->tok] = $this->usuario('admin');
        [, $this->tokVendedor] = $this->usuario('vendedor');
        foreach (['beach' => ['Beach Party', 160], 'woman' => ['Club de Nuit Woman', 94], 'maleka' => ['Club de Nuit Maleka', 108]] as $k => [$n, $precio]) {
            $this->p[$k] = $this->insertar('products', [
                'name' => $n, 'company_id' => $this->empresa, 'price' => $precio, 'cost' => 0, 'stock' => 0,
                'status' => 'activo', 'active' => true, 'igv_condition' => 'gravado', 'barcode' => 'SKU-' . strtoupper($k),
            ]);
        }
        $this->caja = $this->insertar('cash_sessions', [
            'code' => 'CAJA-PEPS-' . bin2hex(random_bytes(3)), 'company_id' => $this->empresa, 'user_id' => $this->admin,
            'status' => 'open', 'terminal_code' => 'T-PEPS', 'opening_amount' => 0, 'expected_cash' => 0, 'opened_at' => now(),
        ]);
        $this->insertar('document_series', [
            'company_ruc' => $this->ruc, 'company_id' => $this->empresa, 'document_type' => 'boleta', 'sunat_code' => '03',
            'series' => 'B777', 'next_number' => 1, 'padding' => 6, 'is_default' => true, 'active' => true, 'terminal_code' => 'T-PEPS',
        ]);
    }

    // ── 1. Crear un lote con varios productos ──────────────────────────────

    public function test_crear_lote_con_varios_perfumes_entra_al_stock_solo_al_confirmar(): void
    {
        $r = $this->api('POST', '/api/lotes-ingreso', [
            'nombre' => 'Importación Dubai', 'fecha_ingreso' => '2026-11-01', 'proveedor_texto' => 'Armaf',
            'items' => [
                ['product_id' => $this->p['beach'], 'cantidad' => 10, 'costo_unitario' => 100, 'precio_esperado' => 160],
                ['product_id' => $this->p['woman'], 'cantidad' => 6, 'costo_unitario' => 55.50, 'precio_esperado' => 94],
            ],
            'gastos' => [['tipo' => 'courier', 'monto' => 40, 'de_adquisicion' => true]],
        ]);
        $r->assertStatus(201);
        $id = (int) $r->json('id');
        $this->assertSame('L-0001', DB::table('lotes_ingreso')->where('id', $id)->value('codigo'));
        $this->assertSame(0.0, $this->stockProducto('beach'), 'un borrador no suma stock');

        $this->api('POST', "/api/lotes-ingreso/{$id}/confirmar")->assertOk();
        $this->assertSame(10.0, $this->stockProducto('beach'));
        $this->assertSame(6.0, $this->stockProducto('woman'));

        $d = $this->api('GET', "/api/lotes-ingreso/{$id}")->assertOk()->json();
        $m = $d['metricas'];
        $this->assertSame('activo', $d['estado']);
        $this->assertEquals(16, $m['unidades_ingresadas']);
        $this->assertEquals(1000 + 333 + 40, $m['capital_total']);          // 10×100 + 6×55.50 + courier
        $this->assertEquals(10 * 160 + 6 * 94, $m['venta_pendiente']);
        $this->assertEquals(1, DB::table('lote_metas')->where('lote_ingreso_id', $id)->count(), 'meta original guardada');
        $this->assertEquals((10 * 160 + 6 * 94) - 1373, $m['ganancia_esperada']);
        $this->assertEquals(0, $m['ganancia_neta'], 'un lote recién comprado no está en pérdida por su flete');
        $this->assertEquals($m['ganancia_esperada'], $m['ganancia_final_proyectada']);
        $this->assertCount(2, $d['items']);
        $this->assertSame(2, DB::table('inventory_movements')->whereIn('product_lot_id', array_column($d['capas'], 'id'))->where('type', 'ingreso_lote')->count());
    }

    // ── 2. Aumentar cantidades a un costo diferente ────────────────────────

    public function test_agregar_stock_a_otro_costo_crea_capa_nueva_sin_tocar_la_anterior(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 10, 100]]);
        $capaVieja = DB::table('product_lots')->where('lote_ingreso_id', $l)->first();

        $r = $this->api('POST', "/api/lotes-ingreso/{$l}/stock", ['product_id' => $this->p['beach'], 'cantidad' => 5, 'costo_unitario' => 110, 'precio_esperado' => 165]);
        $r->assertStatus(201);
        $this->assertEquals('100.00', DB::table('product_lots')->where('id', $capaVieja->id)->value('cost'), 'el costo histórico no se reescribe');
        $this->assertSame(2, DB::table('product_lots')->where('lote_ingreso_id', $l)->count());

        $m = $this->metricas($l);
        $this->assertEquals(1000, $m['inversion_inicial']);
        $this->assertEquals(550, $m['inversion_adicional']);
        $this->assertEquals(15, $m['stock']);
        $item = $this->item($l, 'beach');
        $this->assertEquals(10, $item['unidades_iniciales']);
        $this->assertEquals(5, $item['unidades_adicionales']);
        $this->assertTrue($item['costos_distintos']);
    }

    public function test_entrada_a_otro_costo_puede_cambiar_el_precio_de_venta_y_el_borrador_no_pisa_costos(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 4, 100]]);
        $this->api('POST', "/api/lotes-ingreso/{$l}/stock", ['product_id' => $this->p['beach'], 'cantidad' => 6, 'costo_unitario' => 120, 'precio_esperado' => 190, 'actualizar_precio' => true])->assertStatus(201);
        $this->assertEquals('190.00', DB::table('products')->where('id', $this->p['beach'])->value('price'), 'el POS cobra el precio nuevo');
        $this->assertEquals(['100.00', '120.00'], DB::table('product_lots')->where('lote_ingreso_id', $l)->orderBy('id')->pluck('cost')->all(), 'cada entrada conserva su costo');
        // Sin la casilla, el precio del catálogo no cambia.
        $this->api('POST', "/api/lotes-ingreso/{$l}/stock", ['product_id' => $this->p['beach'], 'cantidad' => 1, 'costo_unitario' => 125, 'precio_esperado' => 200])->assertStatus(201);
        $this->assertEquals('190.00', DB::table('products')->where('id', $this->p['beach'])->value('price'));

        // En un borrador, el mismo perfume a otro costo se rechaza en vez de pisar el costo.
        $r = $this->api('POST', '/api/lotes-ingreso', ['fecha_ingreso' => '2026-11-20', 'items' => [['product_id' => $this->p['woman'], 'cantidad' => 2, 'costo_unitario' => 50]]]);
        $b = (int) $r->json('id');
        $this->api('POST', "/api/lotes-ingreso/{$b}/stock", ['product_id' => $this->p['woman'], 'cantidad' => 1, 'costo_unitario' => 60])->assertStatus(422);
        $this->api('POST', "/api/lotes-ingreso/{$b}/stock", ['product_id' => $this->p['woman'], 'cantidad' => 1, 'costo_unitario' => 50])->assertStatus(201);
        $this->assertEquals(3, (int) DB::table('product_lots')->where('lote_ingreso_id', $b)->value('qty'));

        // Muestra o regalo: salida sin venta, cuenta como merma.
        $this->api('POST', "/api/lotes-ingreso/{$l}/ajustes", ['tipo' => 'merma', 'product_id' => $this->p['beach'], 'cantidad' => 1, 'motivo' => 'muestra'])->assertStatus(201);
        $this->assertEquals(1, $this->metricas($l)['merma_qty']);
    }

    // ── 3. Vender de una sola capa ─────────────────────────────────────────

    public function test_venta_de_una_capa_guarda_el_costo_de_esa_capa(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 10, 100]]);
        $venta = $this->vender([['beach', 3, 160]]);

        $it = DB::table('sale_items')->where('sale_id', $venta)->get();
        $this->assertCount(1, $it);
        $this->assertEquals('100.0000', $it[0]->unit_cost);
        $m = $this->metricas($l);
        $this->assertEquals(3, $m['vendidas']);
        $this->assertEquals(480, $m['ventas_netas']);
        $this->assertEquals(300, $m['costo_vendido']);
        $this->assertEquals(180, $m['ganancia_bruta']);
        $this->assertEquals(7, $m['stock']);
        $this->assertEquals(480, $m['cobrado']);
    }

    // ── 4. Vender de varios lotes: el ejemplo de la especificación ─────────

    public function test_venta_que_cruza_dos_lotes_consume_primero_el_mas_antiguo(): void
    {
        $l1 = $this->lote('2026-11-01', [['beach', 10, 100]]);
        $l2 = $this->lote('2026-11-20', [['beach', 20, 120]]);

        $prev = $this->api('POST', '/api/lotes-ingreso/simular', ['accion' => 'venta', 'items' => [['product_id' => $this->p['beach'], 'cantidad' => 15, 'precio' => 160]]])->assertOk()->json();
        $this->assertEquals(2400, $prev['venta_total']);
        $this->assertEquals(1600, $prev['costo_peps']);
        $this->assertSame([10, 5], array_column($prev['lineas'][0]['capas'], 'cantidad'));

        $venta = $this->vender([['beach', 15, 160]]);
        $items = DB::table('sale_items')->where('sale_id', $venta)->orderBy('id')->get();
        $this->assertCount(2, $items, 'una línea por capa consumida');
        $this->assertEquals([10, 5], $items->pluck('qty')->map(fn ($q) => (int) $q)->all());

        $a = $this->metricas($l1);
        $b = $this->metricas($l2);
        $this->assertEquals(2400, $a['ventas_netas'] + $b['ventas_netas']);
        $this->assertEquals(1600, $a['costo_vendido'] + $b['costo_vendido']);
        $this->assertEquals(800, $a['ganancia_bruta'] + $b['ganancia_bruta']);
        $this->assertEquals(15, $a['stock'] + $b['stock']);
        $this->assertEquals(1800, $a['valor_restante'] + $b['valor_restante']);
        $this->assertSame('agotado', $this->api('GET', "/api/lotes-ingreso/{$l1}")->json('estado'));
    }

    public function test_unidades_agregadas_hoy_a_un_lote_viejo_salen_despues_de_un_lote_mas_nuevo(): void
    {
        $viejo = $this->lote('2026-11-01', [['beach', 2, 100]]);
        $nuevo = $this->lote('2026-11-20', [['beach', 2, 120]]);
        $this->api('POST', "/api/lotes-ingreso/{$viejo}/stock", ['product_id' => $this->p['beach'], 'cantidad' => 2, 'costo_unitario' => 130])->assertStatus(201);

        $venta = $this->vender([['beach', 5, 160]]);
        $costos = DB::table('sale_items')->where('sale_id', $venta)->orderBy('id')->pluck('unit_cost')->map(fn ($c) => (float) $c)->all();
        $this->assertSame([100.0, 120.0, 130.0], $costos, 'orden PEPS por fecha de la capa');
    }

    // ── 5. Merma ───────────────────────────────────────────────────────────

    public function test_merma_resta_stock_y_no_cuenta_como_venta(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 10, 100]], 160);
        $prev = $this->api('POST', '/api/lotes-ingreso/simular', ['accion' => 'merma', 'lote_id' => $l, 'product_id' => $this->p['beach'], 'cantidad' => 2])->json();
        $this->assertEquals(200, $prev['costo']);
        $this->assertEquals(320, $prev['venta_potencial_perdida']);

        $this->api('POST', "/api/lotes-ingreso/{$l}/ajustes", ['tipo' => 'merma', 'product_id' => $this->p['beach'], 'cantidad' => 2, 'motivo' => 'rotura'])->assertStatus(201);
        $m = $this->metricas($l);
        $this->assertEquals(8, $m['stock']);
        $this->assertEquals(2, $m['merma_qty']);
        $this->assertEquals(200, $m['merma_costo']);
        $this->assertEquals(0, $m['vendidas']);
        $this->assertEquals(0, $m['ventas_netas']);
        $this->assertEquals(-200, $m['ganancia_neta']);
        $this->assertEquals(20.0, $m['merma_pct']);
        $this->assertSame(8.0, $this->stockProducto('beach'));
    }

    // ── 6. Devolución (nota de crédito parcial) ────────────────────────────

    public function test_devolucion_por_nota_de_credito_revierte_el_costo_de_la_capa_original(): void
    {
        $l1 = $this->lote('2026-11-01', [['beach', 2, 100]]);
        $l2 = $this->lote('2026-11-20', [['beach', 5, 120]]);
        $venta = $this->vender([['beach', 4, 160]]);                     // 2 de L1 + 2 de L2
        $itemL2 = DB::table('sale_items')->where('sale_id', $venta)->orderByDesc('id')->first();
        $this->insertar('document_series', [
            'company_ruc' => $this->ruc, 'company_id' => $this->empresa, 'document_type' => 'nota_credito', 'sunat_code' => '07',
            'series' => 'BC77', 'next_number' => 1, 'padding' => 6, 'is_default' => true, 'active' => true,
        ]);
        $r = $this->api('POST', "/api/sales/{$venta}/credit-note", [
            'reason_code' => '07', 'reason' => 'Devolución de 1 frasco', 'operation_type' => 'parcial', 'affects_stock' => true,
            'items' => [['sale_item_id' => $itemL2->id, 'qty' => 1]],
        ]);
        $this->assertContains($r->status(), [200, 201], $r->getContent());

        $b = $this->metricas($l2);
        $this->assertEquals(1, $b['vendidas'], '2 vendidas − 1 devuelta');
        $this->assertEquals(120, $b['costo_vendido'], 'la devolución vuelve al costo de SU capa (120), no al de L1');
        $this->assertEquals(4, $b['stock']);
        $this->assertEquals(0, $b['diferencia_conciliacion']);
        $this->assertEquals(0, $this->metricas($l1)['diferencia_conciliacion']);
    }

    // ── 7. Corregir inventario ─────────────────────────────────────────────

    public function test_correccion_por_conteo_fisico_ajusta_en_los_dos_sentidos(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 10, 100]]);
        $this->api('POST', "/api/lotes-ingreso/{$l}/ajustes", ['tipo' => 'correccion', 'product_id' => $this->p['beach'], 'cantidad_fisica' => 8, 'motivo' => 'conteo', 'observaciones' => 'conteo semanal'])->assertStatus(201);
        $this->api('POST', "/api/lotes-ingreso/{$l}/ajustes", ['tipo' => 'correccion', 'product_id' => $this->p['beach'], 'cantidad_fisica' => 9, 'motivo' => 'sobrante', 'observaciones' => 'apareció en vitrina'])->assertStatus(201);
        $m = $this->metricas($l);
        $this->assertEquals(9, $m['stock']);
        $this->assertEquals(2, $m['corr_menos_qty']);
        $this->assertEquals(1, $m['corr_mas_qty']);
        $this->assertEquals(100, $m['perdidas_ajustes']);
        $this->assertEquals(0, $m['diferencia_conciliacion']);
        // Sin motivo escrito no hay corrección.
        $this->api('POST', "/api/lotes-ingreso/{$l}/ajustes", ['tipo' => 'correccion', 'product_id' => $this->p['beach'], 'cantidad_fisica' => 5, 'motivo' => 'conteo'])->assertStatus(422);
        // Anular el ajuste negativo devuelve las 2 unidades y deja el registro.
        $neg = DB::table('lote_ajustes')->where('lote_ingreso_id', $l)->where('tipo', 'correccion_menos')->value('id');
        $this->api('POST', "/api/lotes-ingreso/{$l}/ajustes/{$neg}/anular", ['motivo' => 'conteo mal hecho'])->assertOk();
        $this->assertEquals(11, $this->metricas($l)['stock']);
        $this->assertNotNull(DB::table('lote_ajustes')->where('id', $neg)->value('anulado_at'));
        $this->assertSame(1, DB::table('inventory_movements')->where('type', 'lote_reversion')->where('source_id', $neg)->count());
    }

    // ── 8. Recuperar completamente la inversión ────────────────────────────

    public function test_recuperacion_total_de_la_inversion(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 10, 100]]);
        $this->api('POST', "/api/lotes-ingreso/{$l}/gastos", ['tipo' => 'transporte', 'monto' => 60, 'de_adquisicion' => true])->assertStatus(201);
        $this->vender([['beach', 6, 160]]);                               // 960 cobrado < 1060 de capital
        $m = $this->metricas($l);
        $this->assertEquals(1060, $m['capital_total']);
        // El flete se imputa por unidad que sale: 6 de 10 → 36 de 60.
        $this->assertEquals(36, $m['gastos_adq_imputados']);
        $this->assertEquals(960 - 600 - 36, $m['ganancia_neta']);
        $this->assertEquals(10 * 160 - 1000 - 60, $m['ganancia_final_proyectada'], 'al venderlo todo, el gasto se descuenta entero y una vez');
        $this->assertEquals(100, $m['capital_pendiente']);
        $this->assertFalse($m['estados']['inversion_recuperada']);
        $this->vender([['beach', 1, 160]]);
        $m = $this->metricas($l);
        $this->assertEquals(0, $m['capital_pendiente']);
        $this->assertEquals(1060, $m['capital_recuperado']);
        $this->assertTrue($m['estados']['inversion_recuperada']);
        $this->assertGreaterThanOrEqual(100, $m['recuperacion_pct']);
    }

    // ── 9. Alcanzar la meta de ganancia ────────────────────────────────────

    public function test_meta_de_ganancia_alcanzada_y_nueva_version_sin_perder_la_original(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 4, 100]], 150);         // meta = 4×(150−100) = 200
        $this->assertEquals(200, $this->metricas($l)['ganancia_esperada']);
        $this->vender([['beach', 4, 160]]);                               // ganancia real 240
        $m = $this->metricas($l);
        $this->assertTrue($m['estados']['meta_alcanzada']);
        $this->assertEquals(120.0, $m['cumplimiento_pct']);
        $this->assertEquals(0, $m['ganancia_faltante']);

        $this->api('POST', "/api/lotes-ingreso/{$l}/metas", ['nota' => 'subimos el precio', 'ganancia_esperada' => 300])->assertStatus(201);
        $m = $this->metricas($l);
        $this->assertEquals(300, $m['ganancia_esperada']);
        $this->assertEquals(200, $m['ganancia_esperada_original'], 'la meta original se conserva');
        $this->assertEquals(60, $m['ganancia_faltante']);
    }

    // ── 10. Cerrar un lote con pérdidas ────────────────────────────────────

    public function test_cerrar_lote_con_perdidas(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 5, 100]]);
        $this->vender([['beach', 2, 90]]);                                // vendido por debajo del costo
        $this->api('POST', "/api/lotes-ingreso/{$l}/cerrar")->assertStatus(422);   // aún quedan 3
        $this->api('POST', "/api/lotes-ingreso/{$l}/ajustes", ['tipo' => 'merma', 'product_id' => $this->p['beach'], 'cantidad' => 3, 'motivo' => 'filtracion'])->assertStatus(201);
        $this->api('POST', "/api/lotes-ingreso/{$l}/cerrar", ['nota' => 'fin del lote'])->assertOk();
        $m = $this->metricas($l);
        $this->assertSame('cerrado', $m['estado']);
        $this->assertEquals(180 - 200 - 300, $m['ganancia_neta']);
        $this->assertTrue($m['estados']['perdida_realizada']);
        // Un lote cerrado no admite movimientos ni se vende.
        $this->api('POST', "/api/lotes-ingreso/{$l}/stock", ['product_id' => $this->p['beach'], 'cantidad' => 1, 'costo_unitario' => 1])->assertStatus(422);
    }

    // ── 11. Descuentos ─────────────────────────────────────────────────────

    public function test_descuentos_bajan_la_venta_neta_y_la_ganancia(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 10, 100]]);
        $capa = DB::table('product_lots')->where('lote_ingreso_id', $l)->value('id');
        // Venta con promoción aplicada (como la deja el PromotionEngine): bruto 320, descuento 20.
        $venta = $this->insertar('sales', [
            'company_id' => $this->empresa, 'number' => 'B777-900001', 'document_type' => 'boleta', 'status' => 'emitido',
            'total' => 300, 'cash_session_id' => $this->caja, 'company_ruc' => $this->ruc,
        ]);
        $this->insertar('sale_items', [
            'sale_id' => $venta, 'company_id' => $this->empresa, 'product_id' => $this->p['beach'], 'product_lot_id' => $capa,
            'product_name' => 'Beach Party', 'qty' => 2, 'unit_price' => 160, 'gross_total' => 320, 'discount_amount' => 20, 'total' => 300, 'unit_cost' => 100,
        ]);
        DB::table('product_lots')->where('id', $capa)->update(['qty_available' => 8]);
        $m = $this->metricas($l);
        $this->assertEquals(320, $m['ventas_brutas']);
        $this->assertEquals(20, $m['descuentos']);
        $this->assertEquals(300, $m['ventas_netas']);
        $this->assertEquals(100, $m['ganancia_bruta']);
    }

    // ── 12. Ventas a crédito y cobros parciales ────────────────────────────

    public function test_venta_a_credito_no_es_dinero_recuperado_hasta_cobrarla(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 10, 100]]);
        $venta = $this->vender([['beach', 5, 160]]);                      // 800
        $cliente = $this->insertar('customers', ['company_id' => $this->empresa, 'name' => 'Cliente crédito', 'customer_name' => 'Cliente crédito', 'document' => '12345678']);
        $cxc = $this->insertar('accounts_receivable', [
            'company_id' => $this->empresa, 'customer_id' => $cliente, 'sale_id' => $venta, 'amount' => 800, 'paid_amount' => 0, 'status' => 'pendiente',
        ]);
        $m = $this->metricas($l);
        $this->assertEquals(800, $m['ventas_netas']);
        $this->assertEquals(0, $m['cobrado']);
        $this->assertEquals(800, $m['por_cobrar']);
        $this->assertEquals(1000, $m['capital_pendiente']);

        DB::table('accounts_receivable')->where('id', $cxc)->update(['paid_amount' => 300, 'status' => 'parcial']);
        $m = $this->metricas($l);
        $this->assertEquals(300, $m['cobrado']);
        $this->assertEquals(500, $m['por_cobrar']);
        $this->assertEquals(700, $m['capital_pendiente']);
    }

    // ── 13 y 14. Ventas que compiten por el último stock / nunca negativo ──

    public function test_no_se_vende_mas_de_lo_que_hay_ni_queda_stock_negativo(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 3, 100]]);
        $this->vender([['beach', 2, 160]]);
        $r = $this->ventaApi([['beach', 2, 160]]);                         // pide 2, queda 1
        $this->assertGreaterThanOrEqual(400, $r->status());
        $this->assertEquals(1, $this->metricas($l)['stock']);
        $this->api('POST', "/api/lotes-ingreso/{$l}/ajustes", ['tipo' => 'merma', 'product_id' => $this->p['beach'], 'cantidad' => 5, 'motivo' => 'robo'])->assertStatus(422);
        $this->assertGreaterThanOrEqual(0, (int) DB::table('product_lots')->where('lote_ingreso_id', $l)->min('qty_available'));
    }

    // ── 15. Reconciliar cantidades físicas y financieras ───────────────────

    public function test_conciliacion_detecta_un_cambio_hecho_por_fuera_del_modulo(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 10, 100], ['woman', 4, 50]]);
        $this->vender([['beach', 3, 160], ['woman', 1, 94]]);
        $this->api('POST', "/api/lotes-ingreso/{$l}/ajustes", ['tipo' => 'merma', 'product_id' => $this->p['woman'], 'cantidad' => 1, 'motivo' => 'danado'])->assertStatus(201);
        $m = $this->metricas($l);
        $this->assertEquals(0, $m['diferencia_conciliacion']);
        $this->assertEquals($m['unidades_ingresadas'], $m['vendidas'] + $m['merma_qty'] + $m['stock']);

        DB::table('product_lots')->where('lote_ingreso_id', $l)->where('product_id', $this->p['beach'])->update(['qty_available' => 20]);
        $this->assertEquals(13, $this->metricas($l)['diferencia_conciliacion']);
    }

    // ── 16. Anular una venta sin perder la trazabilidad ────────────────────

    public function test_anular_venta_devuelve_stock_y_conserva_el_rastro(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 10, 100]]);
        $venta = $this->vender([['beach', 4, 160]]);
        $this->api('POST', "/api/sales/{$venta}/cancel", ['reason' => 'cliente se arrepintió'])->assertOk();
        $m = $this->metricas($l);
        $this->assertEquals(0, $m['vendidas']);
        $this->assertEquals(10, $m['stock']);
        $this->assertEquals(0, $m['diferencia_conciliacion']);
        $this->assertSame(1, DB::table('sale_items')->where('sale_id', $venta)->count(), 'las líneas de la venta se conservan');
        $mov = DB::table('inventory_movements')->where('source_type', 'sale_cancel')->where('source_id', $venta)->first();
        $this->assertNotNull($mov);
        $this->assertEquals(100.0, (float) $mov->unit_cost, 'la reversión lleva el costo PEPS de la capa');
        $tipos = array_column($this->api('GET', "/api/lotes-ingreso/{$l}/movimientos")->json('movimientos'), 'tipo_codigo');
        $this->assertContains('salida_venta', $tipos);
        $this->assertContains('devolucion_anulacion_venta', $tipos);
    }

    // ── Reglas transversales ───────────────────────────────────────────────

    public function test_idempotencia_la_misma_clave_no_registra_dos_veces(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 10, 100]]);
        $body = ['tipo' => 'merma', 'product_id' => $this->p['beach'], 'cantidad' => 1, 'motivo' => 'rotura', 'idempotency_key' => 'merma-abc-1'];
        $this->api('POST', "/api/lotes-ingreso/{$l}/ajustes", $body)->assertStatus(201);
        $this->api('POST', "/api/lotes-ingreso/{$l}/ajustes", $body)->assertOk()->assertJson(['repetida' => true]);
        $this->assertSame(1, DB::table('lote_ajustes')->where('lote_ingreso_id', $l)->count());
        $this->assertEquals(9, $this->metricas($l)['stock']);
    }

    public function test_vendedor_no_ve_ni_modifica_lotes(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 10, 100]]);
        $h = ['Authorization' => 'Bearer ' . $this->tokVendedor];
        $this->json('GET', '/api/lotes-ingreso', [], $h)->assertStatus(403);
        $this->json('POST', "/api/lotes-ingreso/{$l}/ajustes", ['tipo' => 'merma', 'product_id' => $this->p['beach'], 'cantidad' => 1, 'motivo' => 'rotura'], $h)->assertStatus(403);
    }

    public function test_capa_confirmada_no_cambia_de_costo_ni_se_borra(): void
    {
        $l = $this->lote('2026-11-01', [['beach', 10, 100]]);
        $capa = DB::table('product_lots')->where('lote_ingreso_id', $l)->value('id');
        $this->api('PUT', "/api/lotes-ingreso/{$l}/capas/{$capa}", ['costo_unitario' => 80])->assertStatus(422);
        $this->api('DELETE', "/api/lotes-ingreso/{$l}/capas/{$capa}")->assertStatus(422);
        $this->api('DELETE', "/api/lotes-ingreso/{$l}")->assertStatus(422);
        $this->api('PUT', "/api/lotes-ingreso/{$l}/capas/{$capa}", ['precio_esperado' => 170])->assertOk();
        // Tampoco por la vía vieja de «Administrar lotes» del producto.
        $this->api('PUT', "/api/products/{$this->p['beach']}/lots/{$capa}", ['qty' => 50, 'qty_available' => 50, 'cost' => 1])->assertStatus(422);
        $this->api('DELETE', "/api/products/{$this->p['beach']}/lots/{$capa}")->assertStatus(422);
        $this->assertEquals('100.00', DB::table('product_lots')->where('id', $capa)->value('cost'));
    }

    public function test_dashboard_suma_los_lotes_con_las_mismas_formulas(): void
    {
        $l1 = $this->lote('2026-11-01', [['beach', 10, 100]]);
        $l2 = $this->lote('2026-11-20', [['woman', 5, 50]]);
        $this->vender([['beach', 2, 160], ['woman', 1, 94]]);
        $r = $this->api('GET', '/api/lotes-ingreso')->assertOk()->json();
        $a = $this->metricas($l1); $b = $this->metricas($l2);
        $this->assertEquals($a['capital_total'] + $b['capital_total'], $r['resumen']['capital_total']);
        $this->assertEquals($a['ganancia_neta'] + $b['ganancia_neta'], $r['resumen']['ganancia_neta']);
        $this->assertEquals(2, $r['resumen']['lotes_activos']);
        $this->assertCount(2, $r['lotes']);
        $this->assertNotEmpty($r['productos']);
    }

    public function test_farmacia_sigue_vendiendo_en_fefo(): void
    {
        DB::table('companies')->where('id', $this->empresa)->update(['business_type' => 'farmacia']);
        $nueva = $this->insertar('product_lots', ['product_id' => $this->p['beach'], 'company_id' => $this->empresa, 'lot' => 'NUEVO', 'lot_number' => 'NUEVO',
            'qty' => 5, 'qty_available' => 5, 'stock' => 5, 'cost' => 10, 'status' => 'ok', 'quality_status' => 'aprobado', 'expiry_date' => '2027-01-01']);
        $vieja = $this->insertar('product_lots', ['product_id' => $this->p['beach'], 'company_id' => $this->empresa, 'lot' => 'VENCE', 'lot_number' => 'VENCE',
            'qty' => 5, 'qty_available' => 5, 'stock' => 5, 'cost' => 20, 'status' => 'ok', 'quality_status' => 'aprobado', 'expiry_date' => '2026-12-01']);
        DB::table('products')->where('id', $this->p['beach'])->update(['stock' => 10]);
        $venta = $this->vender([['beach', 1, 160]]);
        $this->assertEquals($vieja, (int) DB::table('sale_items')->where('sale_id', $venta)->value('product_lot_id'), 'farmacia: sale primero el que vence antes');
    }

    // ── Infraestructura ────────────────────────────────────────────────────

    /** Crea y confirma un lote. $items: [[clave, cantidad, costo]]. */
    private function lote(string $fecha, array $items, ?float $precio = null): int
    {
        $r = $this->api('POST', '/api/lotes-ingreso', [
            'fecha_ingreso' => $fecha,
            'items' => array_map(fn ($i) => ['product_id' => $this->p[$i[0]], 'cantidad' => $i[1], 'costo_unitario' => $i[2]]
                + ($precio !== null ? ['precio_esperado' => $precio] : []), $items),
        ]);
        $r->assertStatus(201);
        $id = (int) $r->json('id');
        $this->api('POST', "/api/lotes-ingreso/{$id}/confirmar")->assertOk();

        return $id;
    }

    private function ventaApi(array $lineas)
    {
        $items = []; $total = 0;
        foreach ($lineas as [$k, $q, $precio]) {
            $items[] = ['product_id' => $this->p[$k], 'qty' => $q, 'unit_price' => $precio];
            $total += $q * $precio;
        }

        return $this->api('POST', '/api/sales', [
            'cash_session_id' => $this->caja, 'terminal_code' => 'T-PEPS', 'document_type' => 'boleta', 'company_ruc' => $this->ruc,
            'customer_name' => 'Cliente varios', 'items' => $items, 'payments' => [['method' => 'efectivo', 'amount' => $total]], 'auto_apply' => false,
        ]);
    }

    private function vender(array $lineas): int
    {
        $r = $this->ventaApi($lineas);
        $this->assertContains($r->status(), [200, 201], 'la venta no se registró: ' . $r->getContent());

        return (int) $r->json('id');
    }

    private function metricas(int $lote): array
    {
        return $this->api('GET', "/api/lotes-ingreso/{$lote}")->assertOk()->json('metricas');
    }

    private function item(int $lote, string $k): array
    {
        return collect($this->api('GET', "/api/lotes-ingreso/{$lote}")->json('items'))->firstWhere('product_id', $this->p[$k]);
    }

    private function stockProducto(string $k): float
    {
        return (float) DB::table('products')->where('id', $this->p[$k])->value('stock');
    }

    private function api(string $metodo, string $uri, array $datos = [])
    {
        return $this->json($metodo, $uri, $datos, ['Authorization' => 'Bearer ' . $this->tok]);
    }

    private function usuario(string $rol): array
    {
        $id = $this->insertar('users', [
            'name' => "PEPS {$rol}", 'email' => $rol . bin2hex(random_bytes(4)) . '@peps.test', 'password' => bcrypt('secret'),
            'role' => $rol, 'is_active' => true, 'company_id' => $this->empresa,
        ]);
        $plano = 'tok-peps-' . bin2hex(random_bytes(16));
        DB::table('oauth_access_tokens')->insert([
            'id' => hash('sha256', $plano), 'user_id' => $id, 'client_id' => 1, 'name' => 'test', 'scopes' => '[]', 'revoked' => false,
            'expires_at' => now()->addDay(), 'company_id' => $this->empresa, 'created_at' => now(), 'updated_at' => now(),
        ]);

        return [$id, $plano];
    }

    private function insertar(string $tabla, array $datos): int
    {
        $fila = ['created_at' => now(), 'updated_at' => now()];
        foreach ($datos as $col => $val) {
            if (Schema::hasColumn($tabla, $col)) $fila[$col] = $val;
        }

        return (int) DB::table($tabla)->insertGetId($fila);
    }
}
