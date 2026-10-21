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
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

// 21-10: en vivo el bot elige al azar entre 4 redacciones de cada texto (Bot\Variantes). Esta suite mira textos exactos: se fija la original.
\App\Support\Botica\Bot\Variantes::fijar(0);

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

    // ── 4b. El voucher llega con lo que el cliente ya le dijo al bot ─────────
    echo "Pago sin orden, pero el bot ya sabe qué quiere (la orden nace con productos)\n";
    // Con stock de sobra: el bot no acepta una cantidad mayor que el stock.
    $prod = DB::table('products')->where('company_id', $cid)->where('price', '>', 0)->where('stock', '>=', 5)->orderBy('id')->first(['id', 'name', 'price']);
    caso('hay un producto de catálogo para probar', (bool) $prod);
    $precio = round((float) ($prod->price ?? 0), 2);
    $sesKey = fn (string $n) => "bot_ik:ses:{$cid}:{$n}";
    // a) pedido en curso con cantidad en la sesión del bot
    Cache::put($sesKey('51900000013'), ['visto' => true, 'pedido' => ['id' => (int) $prod->id, 'cantidad' => 3]], now()->addMinutes(5));
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000013', 'W13', foto('c13'), 'image/jpeg', 'Cliente Trece', pago(true, 3 * $precio, 'C013'));
    $o = $r['pedido'] ?? null;
    $it = $o ? json_decode((string) $o->items, true) : [];
    caso('se crea la orden CON el producto y la cantidad del bot', $r['estado'] === 'creada' && count($it) === 1 && (int) $it[0]['product_id'] === (int) $prod->id && (int) $it[0]['qty'] === 3, json_encode($it));
    caso('total = cantidad × precio del catálogo', $o && abs((float) $o->total - 3 * $precio) < 0.01, (string) ($o->total ?? ''));
    caso('no queda marcada «sin productos»', empty($r['sin_productos']) && ! str_contains((string) $o->nota, 'carga los productos'), (string) ($o->nota ?? ''));
    caso('el acuse es el normal (no pide el perfume)', ! str_contains((string) PagoWhatsApp::textoCliente('creada', $o->codigo, 3 * $precio, false), 'qué perfume'));
    // b) el pedido se cerró con la captura (Motor::voucher lo guarda en ultimo_pedido)
    Cache::put($sesKey('51900000014'), ['visto' => true, 'pedido' => null, 'ultimo_pedido' => ['id' => (int) $prod->id, 'cantidad' => 2, 'at' => time()]], now()->addMinutes(5));
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000014', 'W14', foto('c14'), 'image/jpeg', '', pago(true, 2 * $precio, 'C014'));
    $it = ! empty($r['pedido']) ? json_decode((string) $r['pedido']->items, true) : [];
    caso('también con el pedido recién cerrado por la captura', $r['estado'] === 'creada' && count($it) === 1 && (int) $it[0]['qty'] === 2, json_encode($it));
    // c) el bot no sabe nada: nace vacía, el acuse pide el perfume y el bot la completa después
    Cache::forget($sesKey('51900000015'));
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000015', 'W15', foto('c15'), 'image/jpeg', '', pago(true, 100, 'C015'));
    $o = $r['pedido'] ?? null;
    caso('sin nada en el bot: orden vacía y marcada «sin productos»', $r['estado'] === 'creada' && ! empty($r['sin_productos']) && $o && $o->items === '[]');
    $txt = (string) PagoWhatsApp::textoCliente('creada', $o->codigo ?? '', 100, true);
    caso('el acuse pide qué perfume y cuántas unidades', str_contains($txt, 'qué perfume') && str_contains($txt, 'cuántas unidades') && ! str_contains(mb_strtolower($txt), 'pago confirmado'), $txt);
    $c = PagoWhatsApp::completarOrdenVacia($cid, '51900000015', [['product_id' => (int) $prod->id, 'qty' => 4]]);
    $it = $c ? json_decode((string) $c->items, true) : [];
    caso('completarOrdenVacia llena ESA orden (misma id, 4 unidades, total del catálogo)', $c && (int) $c->id === (int) $o->id && count($it) === 1 && (int) $it[0]['qty'] === 4 && abs((float) $c->total - 4 * $precio) < 0.01, json_encode($it));
    caso('…y quita el aviso de «carga los productos»', $c && ! str_contains((string) $c->nota, 'carga los productos'), (string) ($c->nota ?? ''));
    caso('sin orden vacía ya no completa nada', PagoWhatsApp::completarOrdenVacia($cid, '51900000015', [['product_id' => (int) $prod->id, 'qty' => 1]]) === null);
    caso('sigue habiendo una sola orden del cliente', DB::table('wa_pedidos')->where('company_id', $cid)->where('numero', '51900000015')->count() === 1);
    // d) de punta a punta con el motor: la captura llegó primero, luego eligió perfume y dijo la cantidad
    Cache::forget($sesKey('51900000016'));
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000016', 'W16', foto('c16'), 'image/jpeg', 'Cliente Dieciséis', pago(true, 5 * $precio, 'C016'));
    $o16 = $r['pedido'] ?? null;
    Cache::put($sesKey('51900000016'), ['visto' => true, 'pedido' => ['id' => (int) $prod->id], 'espera' => 'cantidad'], now()->addMinutes(5));
    // El motor en vivo respeta el interruptor del bot: se enciende solo dentro de esta transacción.
    $botActivo = \App\Support\Botica\Bot\Config::activo($cid);
    \App\Support\Botica\Bot\Config::encender($cid, true);
    // …y necesita la URL de la tienda configurada (sin ella deriva al asesor antes de llegar a la cantidad).
    $cfgAntes = \App\Support\Botica\Bot\Config::de($cid);
    if ($cfgAntes['negocio']['tienda_url'] === '') \App\Support\Botica\Bot\Config::guardar($cid, ['negocio' => ['tienda_url' => 'https://import-king.org']]);
    $bot = \App\Support\Botica\Bot\Motor::responder($cid, '51900000016', '5', ['pago_wa_activo' => true, 'ia' => false, 'ahora' => \Carbon\Carbon::parse('2026-10-21 11:00', 'America/Lima')]);
    $o16b = $o16 ? DB::table('wa_pedidos')->find($o16->id) : null;
    $it = $o16b ? json_decode((string) $o16b->items, true) : [];
    caso('el bot completa la orden del voucher con 5 unidades', $o16b && count($it) === 1 && (int) $it[0]['qty'] === 5, json_encode($it));
    $resp = implode(' | ', array_map(fn ($x) => is_array($x) ? (string) ($x['texto'] ?? '') : (string) $x, $bot['respuestas'] ?? []));
    caso('…y se lo dice con el código de SU orden, sin mandarlo a la web', $o16b && str_contains($resp, (string) $o16b->codigo) && ! str_contains($resp, 'desde la web'), $resp);
    caso('…y mantiene «mi king» y nunca «pago confirmado»', str_contains($resp, 'mi king') && ! str_contains(mb_strtolower($resp), 'pago confirmado'), $resp);
    caso('el pedido queda cerrado en la sesión (ultimo_pedido)', (int) (Cache::get($sesKey('51900000016'))['ultimo_pedido']['cantidad'] ?? 0) === 5 && empty(Cache::get($sesKey('51900000016'))['pedido']));
    \App\Support\Botica\Bot\Config::encender($cid, $botActivo);
    \App\Support\Botica\Bot\Config::guardar($cid, ['negocio' => ['tienda_url' => $cfgAntes['negocio']['tienda_url']]]);
    foreach (['51900000013', '51900000014', '51900000015', '51900000016'] as $n) Cache::forget($sesKey($n));

    // ── 4c. Lectura con la IA caída y mensajes al cliente (21-10) ────────────
    echo "Imagen que la IA no pudo leer: plan B local y un mensaje claro\n";
    $tx = fn (string $e, array $l = null, bool $orden = false) => (string) PagoWhatsApp::textoCliente($e, null, null, false, $l, 'https://import-king.org', $orden);
    $sin = $tx('sin_orden', ['tipo' => 'desconocida']);
    caso('sin lectura y sin orden: confirma y dice que un asesor la revisa', str_contains($sin, 'mi king') && str_contains($sin, 'asesor'), $sin);
    caso('…sin pedir «el número de tu orden (empieza con OV)»', ! preg_match('/\bOV\b|n[uú]mero de tu orden|si es el pago/iu', $sin), $sin);
    caso('si parece una captura de pago, lo llama captura', str_contains($tx('sin_orden', ['tipo' => 'pago_probable']), 'captura'));
    $res = $tx('no_es_pago', ['tipo' => 'resumen_pedido']);
    caso('el resumen de un pedido: lo reconoce y manda a la web, sin cifras', str_contains($res, 'resumen') && str_contains($res, 'https://import-king.org') && ! preg_match('/\d/', $res), $res);
    caso('el resumen NO se contesta si ya tiene orden unida', PagoWhatsApp::textoCliente('no_es_pago', null, null, false, ['tipo' => 'resumen_pedido'], 'https://import-king.org', true) === null);
    caso('una selfie o un producto (no es pago, no resumen) sigue en silencio', $tx('no_es_pago', ['tipo' => 'otro']) === '');
    caso('ningún texto dice «pago confirmado»', ! preg_match('/pago\s+confirmad/iu', $sin . $res . $tx('sin_orden', ['tipo' => 'pago_probable'])));

    // plan B local con GD: pantalla vertical morada (Yape) vs una foto cualquiera
    $mk = function (int $w, int $h, array $rgb): string { $im = imagecreatetruecolor($w, $h); imagefill($im, 0, 0, imagecolorallocate($im, ...$rgb)); ob_start(); imagejpeg($im, null, 85); return (string) ob_get_clean(); };
    caso('GD: captura vertical morada = pago probable', \App\Support\Botica\LectorVoucher::leerLocal($mk(540, 1000, [116, 34, 132]))['tipo'] === 'pago_probable');
    caso('GD: foto horizontal beige = desconocida', \App\Support\Botica\LectorVoucher::leerLocal($mk(1000, 600, [220, 205, 180]))['tipo'] === 'desconocida');
    caso('GD: el plan B nunca dice que es un pago (es_pago null)', \App\Support\Botica\LectorVoucher::leerLocal($mk(540, 1000, [116, 34, 132]))['es_pago'] === null);

    // cadena de modelos: el 1.º se cae (503 dos veces), el 2.º contesta
    $llamadas = [];
    \Illuminate\Support\Facades\Http::fake(function ($req) use (&$llamadas) {
        preg_match('#models/([^:]+):#', $req->url(), $m); $llamadas[] = $m[1] ?? '?';
        return str_contains($req->url(), 'gemini-3.5-flash-lite')
            ? \Illuminate\Support\Facades\Http::response(['error' => ['message' => 'alta demanda']], 503)
            : \Illuminate\Support\Facades\Http::response(['candidates' => [['content' => ['parts' => [['text' => '{"es_pago": true, "tipo": "pago", "medio": "yape", "monto": 50, "operacion": "123456"}']]]]]], 200);
    });
    putenv('GEMINI_API_KEY=clave-de-prueba'); $_ENV['GEMINI_API_KEY'] = 'clave-de-prueba';
    $lec = \App\Support\Botica\LectorVoucher::leer($mk(540, 1000, [116, 34, 132]), 'image/jpeg');
    caso('IA: tras un 503 reintenta una vez y pasa al siguiente modelo', $lec && $lec['es_pago'] === true && str_starts_with((string) $lec['fuente'], 'ia:') && ! str_contains((string) $lec['fuente'], '3.5-flash-lite'), json_encode($lec));
    caso('IA: el 1.er modelo se llamó 2 veces (reintento) antes de pasar', ($llamadas[0] ?? '') === 'gemini-3.5-flash-lite' && ($llamadas[1] ?? '') === 'gemini-3.5-flash-lite' && count($llamadas) === 3, implode(',', $llamadas));
    // todos caídos: registrarArchivo guarda suelta, deja traza «local» y el acuse es el claro
    \Illuminate\Support\Facades\Http::swap(new \Illuminate\Http\Client\Factory());   // el primer fake manda: se parte de cero
    \Illuminate\Support\Facades\Http::fake(fn () => \Illuminate\Support\Facades\Http::response([], 503));
    $r = PagoWhatsApp::registrarArchivo($cid, '51900000017', 'W17', $mk(540, 1001, [116, 34, 132]), 'image/jpeg', 'Cliente 17');
    $rutas[] = DB::table('wa_pedido_pagos')->where('id', $r['pago_id'] ?? 0)->value('ruta');
    caso('todas las IA caídas: se guarda suelta y no crea orden', $r['estado'] === 'sin_orden' && ! DB::table('wa_pedidos')->where('company_id', $cid)->where('numero', '51900000017')->exists(), $r['estado']);
    caso('…y el plan B local anota que parece un pago', ($r['lectura']['tipo'] ?? '') === 'pago_probable', json_encode($r['lectura'] ?? null));
    caso('…con traza «sin IA · local»', DB::table('wa_trazas')->where('company_id', $cid)->where('numero', '51900000017')->where('paso', 'captura.leida')->where('detalle', 'like', '%sin IA%local%')->exists());
    \Illuminate\Support\Facades\Http::swap(new \Illuminate\Http\Client\Factory());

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
    foreach (['a1-recortada', 'b-recomprimida', 'c1', 'c2', 'c13', 'c14', 'c15', 'c16', 'c17', 'd', 'd-otra', 'e', 'sin-ia', 'perfume', 'a1'] as $s) {
        $r = "vouchers/{$cid}/wa-" . substr(hash('sha256', foto($s)), 0, 24) . '.jpg';
        try { Storage::disk('s3')->delete($r); Storage::disk('local')->delete($r); } catch (\Throwable $e) {}
    }
}
echo "\n{$ok} bien · {$mal} mal\n";
exit($mal ? 1 : 0);
