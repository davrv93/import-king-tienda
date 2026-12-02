<?php
/**
 * El PDF de la nota de venta por la cola, con reintento (ComprobanteWhatsApp).
 * Corre contra la base LOCAL dentro de una transacción que se deshace: no deja nada.
 *
 *   docker exec -i ik_tienda_backend php tests/manual/comprobante_cola_casos.php
 *
 * WhatsApp en modo prueba: nada sale. Ahí el estado de la sesión nunca es «open»,
 * así que cada intento se comporta como con la sesión caída (el caso del 28-10).
 */

use App\Support\Avisos\Cola;
use App\Support\Botica\ComprobanteWhatsApp;
use App\Support\Botica\PedidoCodigo;
use App\Support\Botica\ValidacionPedido;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$cid = (int) ($argv[1] ?? 2);
$ok = 0; $mal = 0;
function caso(string $nombre, bool $cumple, string $detalle = ''): void
{
    global $ok, $mal;
    $cumple ? $ok++ : $mal++;
    echo ($cumple ? '  ✓ ' : '  ✗ ') . $nombre . ($detalle !== '' && ! $cumple ? "  → {$detalle}" : '') . "\n";
}
function fila(int $cid, int $saleId): ?object
{
    return DB::table('whatsapp_queue')->where('company_id', $cid)->where('dedupe', ComprobanteWhatsApp::dedupe($saleId))->first();
}

DB::beginTransaction();
WhatsApp::activarModoPrueba();
try {
    app()->instance('tenant', App\Models\Company::find($cid));
    GlobalSetting::set(WhatsApp::settingKey($cid, 'enabled'), '1');
    GlobalSetting::set(WhatsApp::settingKey($cid, 'piloto'), '');
    $cel = '51987654321';

    $venta = DB::table('sales')->where('company_id', $cid)->where('status', '!=', 'anulado')->orderByDesc('id')->first();
    $anulada = DB::table('sales')->where('company_id', $cid)->where('status', 'anulado')->orderByDesc('id')->first();
    if (! $venta) { echo "Sin ventas en la base local.\n"; exit(1); }

    echo "Cola y reintento\n";
    caso('encolar deja una fila', ComprobanteWhatsApp::encolar($cid, $venta->id, $cel, null, $venta->number));
    // El choque de clave única aborta la transacción en Postgres: va en su propio punto de guardado.
    DB::beginTransaction();
    $otraVez = ComprobanteWhatsApp::encolar($cid, $venta->id, $cel, null, $venta->number);
    DB::rollBack();
    caso('encolar dos veces la misma venta no duplica', ! $otraVez);
    $f = fila($cid, $venta->id);
    caso('la fila lleva la venta en interactivo', (json_decode((string) $f->interactivo, true)['comprobante']['sale_id'] ?? 0) == $venta->id);

    Cola::drenar(10, 0, 0, $cid, ComprobanteWhatsApp::AVISO);
    $f = fila($cid, $venta->id);
    caso('sesión caída: queda pendiente para el siguiente intento', $f->estado === 'pendiente' && (int) $f->intentos === 1, "{$f->estado}/{$f->intentos} {$f->error}");

    DB::table('whatsapp_queue')->where('id', $f->id)->update(['intentos' => 5]);
    Cola::drenar(10, 0, 0, $cid, ComprobanteWhatsApp::AVISO);
    $f = fila($cid, $venta->id);
    caso('pasados los 3 intentos de un aviso, el PDF se sigue intentando', $f->estado === 'pendiente' && (int) $f->intentos === 6, "{$f->estado}/{$f->intentos}");

    DB::table('whatsapp_queue')->where('id', $f->id)->update(['intentos' => ComprobanteWhatsApp::MAX_INTENTOS - 1]);
    Cola::drenar(10, 0, 0, $cid, ComprobanteWhatsApp::AVISO);
    $f = fila($cid, $venta->id);
    caso('en el tope (24 h) se rinde', $f->estado === 'error', $f->estado);

    // Un aviso normal sigue rindiéndose a los 3.
    Cola::encolar($cid, 'venta_wa', $cel, 'prueba tope', 'prueba-tope-aviso', 1);
    DB::table('whatsapp_queue')->where('dedupe', 'prueba-tope-aviso')->update(['intentos' => 3]);
    $r = Cola::drenar(10, 0, 0, $cid, 'venta_wa');
    caso('un aviso normal con 3 intentos ya no se toma', ($r['enviados'] + $r['fallidos']) === 0 || DB::table('whatsapp_queue')->where('dedupe', 'prueba-tope-aviso')->value('intentos') == 3);

    echo "Cuándo no se reintenta\n";
    if ($anulada) {
        ComprobanteWhatsApp::encolar($cid, $anulada->id, $cel, null, $anulada->number);
        Cola::drenar(10, 0, 0, $cid, ComprobanteWhatsApp::AVISO);
        $f = fila($cid, $anulada->id);
        caso('venta anulada: se descarta', $f->estado === 'descartado', "{$f->estado} {$f->error}");
    }
    $otra = DB::table('sales')->where('company_id', $cid)->where('status', '!=', 'anulado')->where('id', '<', $venta->id)->orderByDesc('id')->first();
    if ($otra) {
        DB::table('document_deliveries')->insert(['company_id' => $cid, 'sale_id' => $otra->id, 'channel' => 'whatsapp', 'destination' => $cel, 'status' => 'enviado', 'detail' => 'a mano', 'created_at' => now(), 'updated_at' => now()]);
        ComprobanteWhatsApp::encolar($cid, $otra->id, $cel, null, $otra->number);
        WhatsApp::activarModoPrueba();   // vacía lo capturado en los casos anteriores
        Cola::drenar(10, 0, 0, $cid, ComprobanteWhatsApp::AVISO);
        $f = fila($cid, $otra->id);
        $medios = array_filter(WhatsApp::capturasDePrueba(), fn ($c) => str_contains((string) ($c['ruta'] ?? ''), 'media') || str_contains((string) ($c['ruta'] ?? ''), 'Media'));
        caso('ya enviado desde Ventas: no se manda otra vez', $f->estado === 'enviado' && str_contains((string) $f->error, 'Ventas') && ! $medios, "{$f->estado} {$f->error}");
    }

    echo "Copias al titular\n";
    GlobalSetting::set(WhatsApp::settingKey($cid, 'destino'), $cel);
    $antes = DB::table('whatsapp_queue')->count();
    if ($otra) {
        DB::table('whatsapp_queue')->where('dedupe', ComprobanteWhatsApp::dedupe($otra->id))->delete();
        ComprobanteWhatsApp::encolar($cid, $otra->id, $cel, null, 'X');
    }
    caso('el PDF no se copia a los contactos del titular', DB::table('whatsapp_queue')->count() - $antes <= 1);

    echo "Texto bajo el PDF\n";
    $co = DB::table('companies')->where('id', $cid)->first();
    GlobalSetting::set(ComprobanteWhatsApp::claveTexto($cid), '');
    caso('sin plantilla: null (texto de siempre)', ComprobanteWhatsApp::pie($cid, $venta, 'IMPORT KING', 'Ana Pérez') === null);
    GlobalSetting::set(ComprobanteWhatsApp::claveTexto($cid), "Hola {nombre}, tu {comprobante} por {total}.\nRecojo: {horario}\n{desconocida}");
    $pie = ComprobanteWhatsApp::pie($cid, $venta, 'IMPORT KING', 'Ana Pérez');
    caso('reemplaza nombre, comprobante y total', str_contains($pie, 'Hola Ana, tu ' . $venta->number . ' por S/ ' . number_format((float) $venta->total, 2)), $pie);
    caso('una variable desconocida queda tal cual', str_contains($pie, '{desconocida}'), $pie);
    $pie = ComprobanteWhatsApp::pie($cid, $venta, 'IMPORT KING', '');
    caso('sin nombre no deja «Hola ,»', str_starts_with($pie, 'Hola, tu'), $pie);

    echo "Confirmar una orden\n";
    $admin = ValidacionPedido::administrador($cid);
    $prod = DB::table('products')->where('company_id', $cid)->orderBy('id')->first();
    $pid = DB::table('wa_pedidos')->insertGetId([
        'company_id' => $cid, 'numero' => $cel, 'nombre' => 'Prueba Cola', 'estado' => 'web', 'origen' => 'web',
        'items' => json_encode([['product_id' => $prod->id, 'nombre' => $prod->name ?? 'X', 'qty' => 1, 'precio' => 10, 'subtotal' => 10]]),
        'total' => 10, 'modalidad' => 'recojo', 'comprobante_tipo' => 'nota', 'created_at' => now(), 'updated_at' => now(),
    ]);
    PedidoCodigo::asignar($cid, $pid);
    $p = DB::table('wa_pedidos')->where('id', $pid)->first();
    $t0 = microtime(true);
    $r = ValidacionPedido::aceptar($cid, $p, $admin, ['desde_estado' => 'web', 'metodo' => 'transferencia']);
    $seg = microtime(true) - $t0;
    caso('la venta se crea', $r['ok'] && $r['sale_id'] > 0, $r['message'] ?? '');
    if ($r['ok']) {
        $f = fila($cid, (int) $r['sale_id']);
        caso('el PDF queda en la cola', $f && $f->estado === 'pendiente', $f->estado ?? 'sin fila');
        caso('la pantalla dice que sale solo', ! empty($r['comprobante']['en_cola']), json_encode($r['comprobante'], JSON_UNESCAPED_UNICODE));
        caso('con la sesión caída no se cuelga (< 5 s)', $seg < 5, round($seg, 1) . ' s');
    }
} finally {
    WhatsApp::desactivarModoPrueba();
    DB::rollBack();
}
echo "\n{$ok} bien, {$mal} mal\n";
exit($mal ? 1 : 0);
