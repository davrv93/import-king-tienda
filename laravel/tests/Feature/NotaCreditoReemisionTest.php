<?php

namespace Tests\Feature;

use App\Services\SunatGreenletService;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * «Volver a emitir con nuevo número» y las dos guardas de envío de notas.
 *
 * El caso que lo motiva (boticalima2, 26-09-2026): la NC 45, BC01-141259,
 * devolución por ítem de la boleta B001-1314280, S/ 3,80 por Yape. El cron la
 * mandó un segundo ANTES de que la boleta quedara aceptada y SUNAT la rechazó
 * con 2119. Ese número ya no se puede volver a enviar, y la nota ya había
 * devuelto el stock y registrado el reembolso: emitir una NC nueva los
 * duplicaría.
 *
 * NO HABLA CON SUNAT. El servicio de envío se sustituye por un doble que
 * sobreescribe tres cosas: config() (datos completos, modo beta),
 * preflightCompanyConfig() (sin sondear el certificado) y transmit() —el único
 * punto por el que sendOne() saca tráfico—, que apunta qué número se habría
 * enviado y devuelve la respuesta que la prueba le encola. Tampoco se llama a
 * /sunat/documents/status: en beta consulta SUNAT de verdad.
 */
final class NotaCreditoReemisionTest extends TestCase
{
    use DatabaseTransactions;

    private const RUC = '20999000045';

    private int $empresa;
    private string $token;
    private object $sunat;

    protected function setUp(): void
    {
        parent::setUp();

        $this->empresa = $this->insertar('companies', [
            'slug' => 'reemision-nc', 'ruc' => self::RUC, 'is_active' => true,
            'name' => 'Botica reemisión', 'nombre_comercial' => 'Botica reemisión',
            'razon_social' => 'Botica reemisión SAC', 'email' => 'reemision@test.local',
        ]);
        $this->token = $this->crearTokenAdmin($this->empresa);

        $this->sunat = new class extends SunatGreenletService {
            /** Números que habrían salido hacia SUNAT, en orden. */
            public array $enviados = [];
            /** Respuestas encoladas: [código CDR, descripción]. Vacía = aceptado. */
            public array $respuestas = [];

            public function config(array $company = []): array
            {
                return [
                    'company_id' => null, 'mode' => 'beta', 'send_strategy' => 'greenter',
                    'ruc' => '20999000045', 'razon_social' => 'Botica reemisión SAC',
                    'nombre_comercial' => 'Botica reemisión', 'ubigeo' => '150101',
                    'direccion' => 'Av. Prueba 123', 'departamento' => 'LIMA', 'provincia' => 'LIMA',
                    'distrito' => 'LIMA', 'sol_user' => 'MODDATOS', 'sol_password' => 'x',
                    'secondary_user' => '', 'secondary_password' => '', 'certificate_password' => '',
                    'certificate_path' => 'sunat-certs/prueba/certificado.pfx', 'logo_data' => '',
                ];
            }

            public function preflightCompanyConfig(array $company = [], ?array $doc = null): array
            {
                return ['ok' => true, 'blocking_issues' => [], 'warnings' => []];
            }

            protected function transmit(array $doc, array $config, array $payload, string $mode): array
            {
                $this->enviados[] = $doc['document_number'];
                [$code, $desc] = array_shift($this->respuestas) ?? [0, 'La Nota de credito ha sido aceptada'];
                return [
                    'ok' => true, 'sent' => true,
                    'status' => $code === 0 ? 'aceptado' : 'rechazado',
                    'message' => $desc,
                    'cdr' => $code . '-' . $doc['document_number'] . '-000000',
                    'mode' => $mode, 'document' => $doc, 'sunat_payload' => $payload,
                    'sunat_response' => ['code' => $code, 'description' => $desc, 'notes' => []],
                ];
            }
        };
        $this->app->instance(SunatGreenletService::class, $this->sunat);
    }

    /* ─────────────────────── infraestructura de la prueba ────────────────── */

    private function insertar(string $tabla, array $datos): int
    {
        $fila = ['created_at' => now(), 'updated_at' => now()];
        foreach ($datos as $col => $val) {
            if (Schema::hasColumn($tabla, $col)) $fila[$col] = $val;
        }
        return (int) DB::table($tabla)->insertGetId($fila);
    }

    private function crearTokenAdmin(int $companyId): string
    {
        $userId = $this->insertar('users', [
            'name' => 'Admin reemisión', 'email' => 'admin' . $companyId . '@reemision.test',
            'password' => bcrypt('secret'), 'role' => 'admin', 'is_active' => true,
            'company_id' => $companyId,
        ]);
        $plain = 'tok-reemision-' . bin2hex(random_bytes(16));
        DB::table('oauth_access_tokens')->insert([
            'id' => hash('sha256', $plain), 'user_id' => $userId, 'client_id' => 1,
            'name' => 'test', 'scopes' => '[]', 'revoked' => false,
            'expires_at' => now()->addDay(), 'company_id' => $companyId,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        return $plain;
    }

    private function api(string $metodo, string $uri, array $datos = [])
    {
        return $this->json($metodo, $uri, $datos, ['Authorization' => 'Bearer ' . $this->token]);
    }

    /**
     * Boleta con un ítem de S/ 3,80 cobrado por Yape, caja abierta y la serie
     * BC01 en 141259. Devuelve los ids que miran las pruebas.
     */
    private function escenario(string $estadoBoleta = 'aceptado'): array
    {
        $producto = $this->insertar('products', [
            'name' => 'Paracetamol 500 mg', 'company_id' => $this->empresa,
            'price' => 3.80, 'cost' => 1.5, 'stock' => 50, 'status' => 'activo', 'active' => true,
        ]);
        $lote = $this->insertar('product_lots', [
            'product_id' => $producto, 'company_id' => $this->empresa,
            'lot' => 'L-45', 'lot_number' => 'L-45', 'qty' => 50, 'qty_available' => 50, 'stock' => 50,
            'cost' => 1.5, 'price' => 3.80, 'status' => 'ok', 'quality_status' => 'aprobado',
            'expiry_date' => now()->addYear()->toDateString(),
        ]);
        $caja = $this->insertar('cash_sessions', [
            'code' => 'CAJA-REEMISION-' . bin2hex(random_bytes(3)), 'company_id' => $this->empresa,
            'status' => 'open', 'terminal_code' => 'T-REEMISION', 'opening_amount' => 0,
            'expected_cash' => 0, 'expected_yape' => 3.80, 'total_sales' => 3.80, 'opened_at' => now(),
        ]);
        $venta = $this->insertar('sales', [
            'company_id' => $this->empresa, 'number' => 'B001-1314280', 'document_type' => 'boleta',
            'status' => 'emitido', 'sunat_status' => $estadoBoleta, 'customer_name' => 'Cliente varios',
            'customer_document' => '', 'subtotal' => 3.22, 'igv' => 0.58, 'total' => 3.80,
            'payment_method' => 'yape', 'cash_session_id' => $caja, 'company_ruc' => self::RUC,
        ]);
        $this->insertar('sale_items', [
            'sale_id' => $venta, 'company_id' => $this->empresa, 'product_id' => $producto,
            'product_lot_id' => $lote, 'lot' => 'L-45', 'product_name' => 'Paracetamol 500 mg',
            'qty' => 1, 'unit_price' => 3.80, 'total' => 3.80,
        ]);
        $serie = $this->insertar('document_series', [
            'company_ruc' => self::RUC, 'company_id' => $this->empresa, 'document_type' => 'nota_credito',
            'sunat_code' => '07', 'series' => 'BC01', 'next_number' => 141259, 'padding' => 6,
            'is_default' => true, 'active' => true,
        ]);
        return compact('producto', 'lote', 'caja', 'venta', 'serie');
    }

    /** Emite la NC por la ruta real del POS: aquí se aplican stock y reembolso. */
    private function emitirNota(int $venta): int
    {
        $r = $this->api('POST', "/api/sales/{$venta}/credit-note", [
            'reason_code' => '07', 'reason' => 'Devolución por ítem', 'operation_type' => 'total',
            'affects_stock' => true, 'apply_cash_refund' => true, 'refund_method' => 'yape',
        ]);
        $r->assertStatus(201);
        $this->assertSame('BC01-141259', $r->json('code'));
        return (int) $r->json('id');
    }

    /** Lo que la nota movió fuera de sí misma. Debe ser idéntico antes y después de reemitir. */
    private function efectos(array $e, int $nota): array
    {
        return [
            'lote' => (float) DB::table('product_lots')->where('id', $e['lote'])->value('qty_available'),
            'producto' => (float) DB::table('products')->where('id', $e['producto'])->value('stock'),
            'kardex' => DB::table('inventory_movements')->where('source_type', 'credit_note')->where('source_id', $nota)->count(),
            'caja_movs' => DB::table('cash_movements')->where('cash_session_id', $e['caja'])->count(),
            'caja_yape' => (float) DB::table('cash_sessions')->where('id', $e['caja'])->value('expected_yape'),
            'items' => DB::table('sale_credit_note_items')->where('credit_note_id', $nota)->count(),
            'notas_de_la_venta' => DB::table('sale_credit_notes')->where('sale_id', $e['venta'])->count(),
            'venta_estado' => DB::table('sales')->where('id', $e['venta'])->value('status'),
        ];
    }

    private function nota(int $id): object
    {
        return DB::table('sale_credit_notes')->where('id', $id)->first();
    }

    /* ─────────────────────────────── pruebas ─────────────────────────────── */

    public function test_reemision_toma_el_siguiente_correlativo_y_no_duplica_stock_ni_reembolso(): void
    {
        $e = $this->escenario('aceptado');
        $nota = $this->emitirNota($e['venta']);

        $trasEmitir = $this->efectos($e, $nota);
        $this->assertSame(51.0, $trasEmitir['lote'], 'la emisión reingresa la unidad devuelta');
        $this->assertSame(1, $trasEmitir['kardex']);
        $this->assertSame(1, $trasEmitir['caja_movs'], 'la emisión registra el reembolso por Yape');
        $this->assertEqualsWithDelta(0.0, $trasEmitir['caja_yape'], 0.001);

        // SUNAT rechaza BC01-141259 con 2119.
        $this->sunat->respuestas[] = [2119, 'El documento modificado en la Nota de credito no esta registrado.'];
        $this->api('POST', '/api/sunat/documents/send', ['source' => 'credit_note', 'id' => $nota])->assertOk();
        $this->assertSame(['BC01-141259'], $this->sunat->enviados);
        $this->assertSame('rechazado', $this->nota($nota)->sunat_status);

        // La pantalla ofrece la reemisión con el número que tocaría.
        $info = $this->sunat->reemisionInfo($this->sunat->getDocument('credit_note', $nota));
        $this->assertTrue($info['permitida']);
        $this->assertSame('BC01-141259', $info['numero_rechazado']);
        $this->assertSame('BC01-141260', $info['numero_propuesto']);

        $r = $this->api('POST', "/api/sales/credit-notes/{$nota}/reemitir");
        $r->assertOk()
          ->assertJsonPath('numero_anterior', 'BC01-141259')
          ->assertJsonPath('numero_nuevo', 'BC01-141260')
          ->assertJsonPath('sunat.status', 'aceptado');

        // Se envió el número nuevo, una vez, por el flujo normal.
        $this->assertSame(['BC01-141259', 'BC01-141260'], $this->sunat->enviados);

        // Misma fila, número nuevo, rastro del rechazado.
        $fila = $this->nota($nota);
        $this->assertSame('BC01-141260', $fila->code);
        $this->assertSame(141260, (int) $fila->correlative);
        $this->assertSame((int) $e['serie'], (int) $fila->document_series_id);
        $this->assertSame('aceptado', $fila->sunat_status);
        $this->assertStringContainsString('Reemitida: BC01-141259 rechazada por SUNAT (2119)', (string) $fila->notes);
        $this->assertSame(141261, (int) DB::table('document_series')->where('id', $e['serie'])->value('next_number'));
        $this->assertSame('BC01-141260', DB::table('sales')->where('id', $e['venta'])->value('last_credit_note_code'));

        // Los logs del número rechazado se conservan.
        $this->assertSame(1, DB::table('sunat_send_logs')->where('source', 'credit_note')->where('document_id', $nota)
            ->where('document_number', 'BC01-141259')->where('status', 'rechazado')->count());
        $this->assertTrue(DB::table('sale_audit_events')->where('entity_type', 'credit_note')
            ->where('entity_id', $nota)->where('event', 'sunat_reemitida')->exists());

        // Y lo que importa: ni stock, ni kardex, ni caja, ni ítems se repiten.
        $this->assertSame($trasEmitir, $this->efectos($e, $nota));

        // Aceptada ya, no se reemite otra vez.
        $this->api('POST', "/api/sales/credit-notes/{$nota}/reemitir")->assertStatus(422);
        $this->assertCount(2, $this->sunat->enviados);
    }

    public function test_no_se_reemite_una_nota_que_sunat_no_rechazo(): void
    {
        $e = $this->escenario('aceptado');
        $nota = $this->emitirNota($e['venta']);

        foreach (['pendiente_envio', 'error_envio', 'aceptado', 'validado_local'] as $estado) {
            DB::table('sale_credit_notes')->where('id', $nota)->update(['sunat_status' => $estado]);
            $this->api('POST', "/api/sales/credit-notes/{$nota}/reemitir")->assertStatus(422);
            $this->assertSame('BC01-141259', $this->nota($nota)->code, "en «{$estado}» no cambia el número");
        }
        $this->assertSame(141260, (int) DB::table('document_series')->where('id', $e['serie'])->value('next_number'),
            'ninguna negativa consume correlativo');
        $this->assertSame([], $this->sunat->enviados);

        DB::table('sale_credit_notes')->where('id', $nota)->update(['sunat_status' => 'rechazado', 'status' => 'anulada']);
        $this->api('POST', "/api/sales/credit-notes/{$nota}/reemitir")->assertStatus(422);
    }

    public function test_error_envio_tras_un_rechazo_del_mismo_numero_si_se_reemite(): void
    {
        // Así está la NC 45 después de los reenvíos: el rechazo con CDR y, detrás,
        // los HTTP 400 que dejan la nota en error_envio.
        $e = $this->escenario('aceptado');
        $nota = $this->emitirNota($e['venta']);
        $this->sunat->respuestas[] = [2119, 'El documento modificado en la Nota de credito no esta registrado.'];
        $this->api('POST', '/api/sunat/documents/send', ['source' => 'credit_note', 'id' => $nota])->assertOk();
        DB::table('sale_credit_notes')->where('id', $nota)->update(['sunat_status' => 'error_envio']);
        DB::table('sunat_send_logs')->insert([
            'source' => 'credit_note', 'document_id' => $nota, 'document_number' => 'BC01-141259',
            'document_type' => 'nota_credito', 'mode' => 'production', 'status' => 'error_envio',
            'message' => 'SUNAT no recibio el documento: HTTP 400', 'created_at' => now(), 'updated_at' => now(),
        ]);

        $this->api('POST', "/api/sales/credit-notes/{$nota}/reemitir")
            ->assertOk()->assertJsonPath('numero_nuevo', 'BC01-141260');

        // Sin rechazo registrado para el número, un error_envio se reintenta, no se reemite.
        DB::table('sale_credit_notes')->where('id', $nota)->update(['sunat_status' => 'error_envio']);
        $this->api('POST', "/api/sales/credit-notes/{$nota}/reemitir")->assertStatus(422);
    }

    public function test_reenviar_una_nota_rechazada_no_llama_a_sunat(): void
    {
        $e = $this->escenario('aceptado');
        $nota = $this->emitirNota($e['venta']);
        $this->sunat->respuestas[] = [2119, 'El documento modificado en la Nota de credito no esta registrado.'];
        $this->api('POST', '/api/sunat/documents/send', ['source' => 'credit_note', 'id' => $nota])->assertOk();
        $this->assertCount(1, $this->sunat->enviados);

        // Bandeja SUNAT (send y send-bulk) y el botón «SUNAT» de la lista de notas.
        $r = $this->api('POST', '/api/sunat/documents/send', ['source' => 'credit_note', 'id' => $nota]);
        $r->assertOk()->assertJsonPath('blocked', true)->assertJsonPath('reemision_requerida', true);
        $this->assertStringContainsString('Volver a emitir con nuevo número', $r->json('message'));

        $this->api('POST', '/api/sunat/documents/send-bulk', ['documents' => [['source' => 'credit_note', 'id' => $nota]]])->assertOk();

        $r = $this->api('POST', "/api/sales/credit-notes/{$nota}/send-sunat");
        $r->assertStatus(422);
        $this->assertStringContainsString('Volver a emitir con nuevo número', $r->json('message'));

        // Ni una llamada más, y el rechazo sigue a la vista (antes send-sunat lo
        // pisaba con un 'aceptado' inventado).
        $this->assertCount(1, $this->sunat->enviados);
        $this->assertSame('rechazado', $this->nota($nota)->sunat_status);
        $this->assertStringStartsWith('2119-', (string) $this->nota($nota)->cdr);
    }

    public function test_la_nota_espera_a_que_sunat_acepte_su_boleta(): void
    {
        $e = $this->escenario('pendiente_envio');
        $nota = $this->emitirNota($e['venta']);

        $r = $this->api('POST', '/api/sunat/documents/send', ['source' => 'credit_note', 'id' => $nota]);
        $r->assertOk()->assertJsonPath('esperando_referencia', true)->assertJsonPath('status', 'pendiente_envio');
        $this->assertStringContainsString('Esperando que SUNAT acepte B001-1314280', $r->json('message'));
        $this->assertSame([], $this->sunat->enviados, 'la nota no sale antes que su boleta');
        $this->assertSame('pendiente_envio', $this->nota($nota)->sunat_status, 'queda en la cola del cron');

        // Reintentos mientras espera: una sola fila en la bitácora.
        $this->api('POST', '/api/sunat/documents/send', ['source' => 'credit_note', 'id' => $nota])->assertOk();
        $this->assertSame(1, DB::table('sunat_send_logs')->where('source', 'credit_note')->where('document_id', $nota)->count());

        // Aceptada la boleta, la nota sale.
        DB::table('sales')->where('id', $e['venta'])->update(['sunat_status' => 'aceptado']);
        $this->api('POST', '/api/sunat/documents/send', ['source' => 'credit_note', 'id' => $nota])
            ->assertOk()->assertJsonPath('status', 'aceptado');
        $this->assertSame(['BC01-141259'], $this->sunat->enviados);
    }

    public function test_reemitir_con_la_boleta_aun_en_cola_renumera_pero_no_envia(): void
    {
        $e = $this->escenario('aceptado');
        $nota = $this->emitirNota($e['venta']);
        $this->sunat->respuestas[] = [2119, 'El documento modificado en la Nota de credito no esta registrado.'];
        $this->api('POST', '/api/sunat/documents/send', ['source' => 'credit_note', 'id' => $nota])->assertOk();
        DB::table('sales')->where('id', $e['venta'])->update(['sunat_status' => 'pendiente_reintento']);

        $r = $this->api('POST', "/api/sales/credit-notes/{$nota}/reemitir");
        $r->assertOk()
          ->assertJsonPath('numero_nuevo', 'BC01-141260')
          ->assertJsonPath('sunat.esperando_referencia', true);
        $this->assertStringContainsString('Esperando que SUNAT acepte B001-1314280', $r->json('message'));
        $this->assertSame(['BC01-141259'], $this->sunat->enviados, 'el número nuevo no sale hasta que la boleta esté aceptada');
        $this->assertSame('pendiente_envio', $this->nota($nota)->sunat_status);

        // Una boleta RECHAZADA no se arregla con otro número de nota: no se reemite.
        DB::table('sale_credit_notes')->where('id', $nota)->update(['sunat_status' => 'rechazado']);
        DB::table('sales')->where('id', $e['venta'])->update(['sunat_status' => 'rechazado']);
        $this->api('POST', "/api/sales/credit-notes/{$nota}/reemitir")->assertStatus(422);
        $this->assertSame('BC01-141260', $this->nota($nota)->code);
    }

    public function test_el_envio_programado_manda_la_boleta_antes_que_su_nota(): void
    {
        // Lo que pasó a las 03:21: boleta y nota pendientes en la misma tanda.
        $e = $this->escenario('pendiente_envio');
        $nota = $this->emitirNota($e['venta']);

        $this->sunat->runCronNow(['statuses' => ['pendiente_envio'], 'mode' => 'beta', 'max_per_run' => 20]);

        $this->assertSame(['B001-1314280', 'BC01-141259'], $this->sunat->enviados);
        $this->assertSame('aceptado', $this->nota($nota)->sunat_status);
    }
}
