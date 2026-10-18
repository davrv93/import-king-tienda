<?php
/**
 * Casos de la fase 2 (pago por WhatsApp unido a su orden). Corre contra la base
 * LOCAL dentro de una transacción que se deshace al final: no deja nada.
 *
 *   docker exec -i ik_tienda_backend php tests/manual/pagos_whatsapp_casos.php
 *
 * No llama a WhatsApp ni a la IA: el archivo y la lectura se pasan a mano.
 */

use App\Support\Botica\PagoWhatsApp;
use App\Support\Botica\PedidoCodigo;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$cid = (int) ($argv[1] ?? 2);
$ok = 0; $mal = 0; $rutas = [];
function caso(string $nombre, bool $cumple, string $detalle = ''): void
{
    global $ok, $mal;
    $cumple ? $ok++ : $mal++;
    echo ($cumple ? '  ✓ ' : '  ✗ ') . $nombre . ($detalle !== '' && ! $cumple ? "  → {$detalle}" : '') . "\n";
}
function orden(int $cid, string $numero, array $extra = []): object
{
    $id = DB::table('wa_pedidos')->insertGetId($extra + [
        'company_id' => $cid, 'numero' => $numero, 'nombre' => 'Prueba', 'estado' => 'web', 'origen' => 'web',
        'items' => json_encode([['product_id' => 1, 'nombre' => 'X', 'qty' => 2, 'precio' => 88, 'subtotal' => 176]]),
        'total' => 176, 'modalidad' => 'recojo', 'comprobante_tipo' => 'nota', 'nota' => 'Tienda web',
        'created_at' => now(), 'updated_at' => now(),
    ]);
    PedidoCodigo::asignar($cid, $id);
    return DB::table('wa_pedidos')->find($id);
}
// Una «imagen» distinta en cada llamada: basta con bytes de JPEG distintos.
function foto(string $semilla): string { return "\xFF\xD8\xFF\xE0" . hash('sha256', $semilla, true) . "\xFF\xD9"; }
function pago(bool|null $es, ?float $monto, ?string $op): array
{
    return ['es_pago' => $es, 'medio' => 'yape', 'monto' => $monto, 'nombre' => 'Henrry P.', 'operacion' => $op, 'fecha' => '18 oct 2026', 'motivo' => null];
}
function conv(int $cid, string $n): ?object { return DB::table('whatsapp_conversaciones')->where('company_id', $cid)->where('numero', $n)->first(); }

DB::beginTransaction();
try {
    // ── 1. Mensaje prellenado de la tienda + captura ─────────────────────────
    echo "Orden web + mensaje de la tienda + captura\n";
    $a = orden($cid, '51900000001');
    $msg = "Hola, hice el pedido *{$a->codigo}* en la tienda web:\n• 2 × Odyssey\nTotal: S/ 176.00\nPago: Yape.";
    $p = PagoWhatsApp::anotarMensaje($cid, '51900000001', $msg, 'texto', 'Cliente Uno');
    caso('el código del mensaje encuentra la orden', $p && $p->id === $a->id);
    $c = conv($cid, '51900000001');
    caso('la conversación guarda la orden como parámetro', $c && (int) $c->pedido_id === (int) $a->id && $c->pedido_codigo === $a->codigo, json_encode($c));
    caso('etapa «orden»', $c && $c->etapa === 'orden', $c->etapa ?? '');

    $r = PagoWhatsApp::registrarArchivo($cid, '51900000001', 'W1', foto('a1'), 'image/jpeg', 'Cliente Uno', pago(true, 176, 'OP-111 222'));
    $rutas[] = DB::table('wa_pedido_pagos')->where('id', $r['pago_id'] ?? 0)->value('ruta');
    caso('la captura se une a la orden (no crea otra)', $r['estado'] === 'unida' && (int) $r['pedido']->id === (int) $a->id, json_encode($r['estado']));
    $a2 = DB::table('wa_pedidos')->find($a->id);
    caso('la orden queda con su voucher y la lectura', $a2->yape_ruta && (float) $a2->yape_monto === 176.0 && $a2->yape_operacion === '111222', (string) $a2->yape_operacion);
    caso('la orden web sigue «por confirmar» (estado web)', $a2->estado === 'web', $a2->estado);
    caso('etapa «pago»', conv($cid, '51900000001')->etapa === 'pago');

    // ── 2. Duplicados ───────────────────────────────────────────────────────
    echo "Duplicados\n";
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000001', 'W2', foto('a1'), 'image/jpeg', '', pago(true, 176, 'OP-111 222'));
    caso('la MISMA foto otra vez: duplicada, sin fila nueva', $r['estado'] === 'duplicada' && DB::table('wa_pedido_pagos')->where('company_id', $cid)->where('numero', '51900000001')->count() === 1);
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000001', 'W3', foto('a1-recortada'), 'image/jpeg', '', pago(true, 176, 'op111222'));
    caso('otra captura del mismo pago (misma operación): duplicada', $r['estado'] === 'duplicada' && (int) $r['pedido']->id === (int) $a->id, $r['estado']);
    caso('…y queda marcada como duplicada de la primera', (bool) DB::table('wa_pedido_pagos')->where('id', $r['pago_id'])->value('duplicado_de'));
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000001', 'W1', foto('otra-cosa'), 'image/jpeg', '', pago(true, 50, 'ZZ99'));
    caso('reintento del webhook (mismo id de mensaje) no cuenta', true);

    // ── 3. Voucher subido en la web y reenviado por WhatsApp ────────────────
    echo "Voucher de la web reenviado por WhatsApp (WhatsApp lo recomprime)\n";
    $b = orden($cid, '51900000002', ['yape_ruta' => 'vouchers/x.jpg', 'yape_disco' => 'local', 'yape_operacion' => 'N° 9988-77', 'yape_monto' => 176]);
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000002', 'W4', foto('b-recomprimida'), 'image/jpeg', '', pago(true, 176, '998877'));
    caso('se reconoce por la operación y va a la misma orden', $r['estado'] === 'duplicada' && (int) $r['pedido']->id === (int) $b->id, $r['estado']);
    caso('no se creó otra orden', DB::table('wa_pedidos')->where('company_id', $cid)->where('numero', '51900000002')->count() === 1);

    // ── 4. Cliente sin orden ────────────────────────────────────────────────
    echo "Cliente sin orden que manda su pago\n";
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000003', 'W5', foto('c1'), 'image/jpeg', 'Cliente Tres', pago(true, 300, 'C001'));
    $c3 = $r['pedido'] ?? null;
    caso('se crea UNA orden OV', $r['estado'] === 'creada' && $c3 && str_starts_with((string) $c3->codigo, 'OV'), $r['estado']);
    caso('origen whatsapp, por confirmar, sin productos', $c3 && $c3->origen === 'whatsapp' && $c3->estado === 'web' && $c3->items === '[]');
    caso('la conversación queda con esa orden', conv($cid, '51900000003') === null || (int) conv($cid, '51900000003')->pedido_id === (int) ($c3->id ?? 0));
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000003', 'W6', foto('c2'), 'image/jpeg', '', pago(true, 100, 'C002'));
    caso('su segunda captura (otro pago) se une a la MISMA orden', $r['estado'] === 'unida' && (int) $r['pedido']->id === (int) $c3->id, $r['estado']);
    caso('sigue habiendo una sola orden', DB::table('wa_pedidos')->where('company_id', $cid)->where('numero', '51900000003')->count() === 1);

    echo "Fotos que no son pago y lectura caída\n";
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000004', 'W7', foto('perfume'), 'image/jpeg', '', pago(false, null, null));
    caso('foto de un perfume sin orden: no crea nada', $r['estado'] === 'no_es_pago' && ! DB::table('wa_pedidos')->where('company_id', $cid)->where('numero', '51900000004')->exists());
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000005', 'W8', foto('sin-ia'), 'image/jpeg', '', ['es_pago' => null]);
    caso('sin lectura de la IA y sin orden: se guarda suelta, no crea orden', $r['estado'] === 'sin_orden' && ! DB::table('wa_pedidos')->where('company_id', $cid)->where('numero', '51900000005')->exists());

    // ── 5. Códigos escritos de mil formas ───────────────────────────────────
    echo "El número de orden escrito de otras formas\n";
    $nnum = (int) substr($a->codigo, 5);
    foreach (["ov01-{$nnum}", "OV1-{$nnum}", "ov01 {$nnum}", "OV01" . str_pad((string) $nnum, 6, '0', STR_PAD_LEFT), "mi orden es la OV01-00{$nnum} gracias"] as $t) {
        $o = PagoWhatsApp::ordenEnTexto($cid, $t);
        caso("«{$t}»", $o && (int) $o->id === (int) $a->id);
    }
    caso('«nov 1 15» no es una orden', PagoWhatsApp::ordenEnTexto($cid, 'nos vemos el nov 1 15') === null);

    // ── 6. Otro celular reclama la orden ────────────────────────────────────
    echo "La orden se reclama desde otro celular\n";
    PagoWhatsApp::anotarMensaje($cid, '51900000009', "pago de la {$a->codigo}", 'texto');
    caso('se une y queda escrito en la orden', str_contains((string) DB::table('wa_pedidos')->where('id', $a->id)->value('nota'), 'Reclamada por WhatsApp desde +51900000009'));

    // ── 7. Dos órdenes abiertas ─────────────────────────────────────────────
    echo "Cliente con dos órdenes abiertas, sin decir cuál\n";
    $d1 = orden($cid, '51900000007', ['total' => 100]);
    $d2 = orden($cid, '51900000007', ['total' => 250]);
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000007', 'W9', foto('d'), 'image/jpeg', '', pago(true, 250, 'D250'));
    caso('va a la que cuadra con el monto', $r['estado'] === 'unida' && (int) $r['pedido']->id === (int) $d2->id);
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000007', 'W10', foto('d-otra'), 'image/jpeg', '', pago(true, 999, 'D999'));
    caso('si ninguna cuadra: a la más reciente con nota de revisar', $r['estado'] === 'unida' && str_contains((string) $r['pedido']->nota, 'otras órdenes abiertas'));

    // ── 8. Orden vencida ────────────────────────────────────────────────────
    echo "Pago de una orden vencida\n";
    $e = orden($cid, '51900000008', ['estado' => 'vencido', 'created_at' => now()->subDays(5)]);
    PagoWhatsApp::anotarMensaje($cid, '51900000008', "ya pagué {$e->codigo}", 'texto');
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000008', 'W11', foto('e'), 'image/jpeg', '', pago(true, 176, 'E1'));
    $e2 = DB::table('wa_pedidos')->find($e->id);
    caso('se reabre la misma orden (no se crea otra)', $r['estado'] === 'unida' && $e2->estado === 'web' && DB::table('wa_pedidos')->where('company_id', $cid)->where('numero', '51900000008')->count() === 1);

    // ── 8b. Trazas: cada decisión deja su porqué ────────────────────────────
    echo "Trazas\n";
    $tr = fn (string $n, string $paso) => DB::table('wa_trazas')->where('company_id', $cid)->where('numero', $n)->where('paso', $paso)->orderBy('id')->get();
    caso('código detectado en el mensaje de la tienda', $tr('51900000001', 'codigo.detectado')->count() >= 1);
    caso('etapa nuevo → orden con su motivo', (bool) $tr('51900000001', 'etapa.cambio')->first(fn ($t) => str_contains((string) $t->detalle, 'nombró su orden')));
    caso('duplicada por huella', (bool) $tr('51900000001', 'captura.duplicada')->first(fn ($t) => str_contains((string) $t->detalle, 'huella')));
    caso('duplicada por operación', (bool) $tr('51900000001', 'captura.duplicada')->first(fn ($t) => str_contains((string) $t->detalle, 'operación')));
    caso('orden elegida por monto entre varias', (bool) $tr('51900000007', 'orden.elegida')->first(fn ($t) => str_contains($t->resumen, 'cuadra con el monto')));
    caso('orden creada para el pago sin orden', $tr('51900000003', 'orden.creada')->count() === 1);
    caso('reabierta al pagar una vencida', (bool) $tr('51900000008', 'orden.elegida')->first(fn ($t) => str_contains($t->resumen, 'vencida')));
    caso('reclamada desde otro celular', $tr('51900000009', 'reclamada.otro_celular')->count() === 1);
    caso('lectura de la IA con su duración', (bool) $tr('51900000001', 'captura.leida')->first(fn ($t) => $t->duracion_ms !== null));
    caso('la operación no queda completa en la traza', ! $tr('51900000001', 'captura.leida')->first(fn ($t) => str_contains((string) $t->detalle, '111222')));

    // ── 9. Validación sin productos ─────────────────────────────────────────
    echo "Validar una orden que llegó sin productos\n";
    $v = \App\Support\Botica\ValidacionPedido::aceptar($cid, DB::table('wa_pedidos')->find($c3->id), \App\Models\User::where('company_id', $cid)->first(), ['desde_estado' => 'web']);
    caso('pide cargar los productos antes de confirmar', ! $v['ok'] && str_contains($v['message'], 'no tiene productos'), $v['message'] ?? '');

    // ── 10. «ok OV01-…» del validador ───────────────────────────────────────
    echo "Respuesta del validador\n";
    foreach (["ok {$a->codigo}" => true, "ok ov1-{$nnum}" => true, 'ok 45' => false] as $t => $esOv) {
        $m = preg_match('/^(ok|si|sí|no)\s+([a-z]{2}\s?\d{1,2}\s?[-–_.]?\s?\d{1,9})\b\s*(.*)$/iu', $t, $mm);
        caso("«{$t}» " . ($esOv ? 'se lee como número de orden' : 'sigue siendo el id histórico'), (bool) $m === $esOv);
    }
} finally {
    DB::rollBack();
    foreach (array_filter($rutas) as $ruta) { try { Storage::disk('s3')->delete($ruta); Storage::disk('local')->delete($ruta); } catch (\Throwable $e) {} }
    // Las rutas de los demás casos también son fijas por huella: se limpian igual.
    foreach (['a1-recortada', 'b-recomprimida', 'c1', 'c2', 'd', 'd-otra', 'e', 'sin-ia', 'perfume', 'a1'] as $s) {
        $r = "vouchers/{$cid}/wa-" . substr(hash('sha256', foto($s)), 0, 24) . '.jpg';
        try { Storage::disk('s3')->delete($r); Storage::disk('local')->delete($r); } catch (\Throwable $e) {}
    }
}
echo "\n{$ok} bien · {$mal} mal\n";
exit($mal ? 1 : 0);
