<?php
/**
 * Deja en la base LOCAL una orden que llegó por WhatsApp solo con el pago (y
 * una segunda captura del mismo pago), para mirar la pantalla de Órdenes.
 *   php tests/manual/pagos_whatsapp_demo.php <cid> crear|borrar
 */
use App\Support\Botica\PagoWhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$cid = (int) $argv[1]; $n = '51911111111';
function voucher(string $monto, string $op, int $tono): string
{
    $im = imagecreatetruecolor(360, 640);
    imagefill($im, 0, 0, imagecolorallocate($im, 116, 40 + $tono, 180));
    $blanco = imagecolorallocate($im, 255, 255, 255);
    imagefilledrectangle($im, 30, 160, 330, 470, $blanco);
    $tinta = imagecolorallocate($im, 40, 20, 70);
    imagestring($im, 5, 120, 190, 'Yapeaste!', $tinta);
    imagestring($im, 5, 130, 240, "S/ {$monto}", $tinta);
    imagestring($im, 3, 70, 300, 'Import King Peru', $tinta);
    imagestring($im, 3, 70, 340, "Nro. de operacion: {$op}", $tinta);
    ob_start(); imagejpeg($im, null, 85); return (string) ob_get_clean();
}
if ($argv[2] === 'crear') {
    PagoWhatsApp::anotarMensaje($cid, $n, 'Hola mi king, te yapeé por los 4 Odyssey', 'texto', 'Cliente Demo');
    $lec = fn ($op) => ['es_pago' => true, 'medio' => 'yape', 'monto' => 352, 'nombre' => 'Henrry P.', 'operacion' => $op, 'fecha' => '18 oct. 2026 - 7:41 pm', 'motivo' => null];
    $r1 = PagoWhatsApp::registrarArchivo($cid, $n, 'DEMO1', voucher('352.00', '04512387', 0), 'image/jpeg', 'Cliente Demo', $lec('04512387'));
    $r2 = PagoWhatsApp::registrarArchivo($cid, $n, 'DEMO2', voucher('352.00', '04512387', 30), 'image/jpeg', 'Cliente Demo', $lec('N° 0451-2387'));
    echo $r1['estado'] . ' ' . ($r1['pedido']->codigo ?? '') . ' · ' . $r2['estado'] . "\n";
} else {
    $ids = DB::table('wa_pedidos')->where('company_id', $cid)->where('numero', $n)->pluck('id');
    foreach (DB::table('wa_pedido_pagos')->where('company_id', $cid)->where('numero', $n)->get() as $g) {
        try { Storage::disk($g->disco)->delete($g->ruta); } catch (\Throwable $e) {}
    }
    DB::table('wa_pedido_pagos')->where('company_id', $cid)->where('numero', $n)->delete();
    DB::table('whatsapp_conversaciones')->where('company_id', $cid)->where('numero', $n)->delete();
    DB::table('wa_pedidos')->whereIn('id', $ids)->delete();
    $ultimo = (int) DB::table('wa_pedidos')->where('company_id', $cid)->whereNotNull('codigo')->max(DB::raw('cast(substring(codigo from 6) as int)'));
    DB::table('pedido_secuencias')->where('company_id', $cid)->update(['ultimo' => $ultimo]);
    echo "borrado; correlativo en {$ultimo}\n";
}
