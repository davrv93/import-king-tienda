<?php
/**
 * Tres capturas del mismo cliente al mismo tiempo deben dar UNA orden.
 * Uso: lanzar 3 veces en paralelo con semillas distintas, luego «revisar» y «limpiar».
 *   php tests/manual/pagos_whatsapp_simultaneas.php <cid> enviar <semilla>
 *   php tests/manual/pagos_whatsapp_simultaneas.php <cid> revisar|limpiar
 */
use App\Support\Botica\PagoWhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$cid = (int) $argv[1]; $accion = $argv[2]; $n = '51900000066';
if ($accion === 'enviar') {
    $bin = "\xFF\xD8\xFF\xE0" . hash('sha256', 'sim-' . $argv[3], true) . "\xFF\xD9";
    // La IA tarda: se simula con una pausa distinta en cada proceso.
    usleep(random_int(0, 300) * 1000);
    $r = PagoWhatsApp::registrarArchivo($cid, $n, 'SIM' . $argv[3], $bin, 'image/jpeg', 'Simultáneo',
        ['es_pago' => true, 'medio' => 'yape', 'monto' => 100, 'operacion' => 'SIM' . $argv[3] . '777', 'nombre' => null, 'fecha' => null, 'motivo' => null]);
    echo $argv[3] . ': ' . $r['estado'] . ' → ' . ($r['pedido']->codigo ?? '-') . "\n";
} elseif ($accion === 'revisar') {
    $ordenes = DB::table('wa_pedidos')->where('company_id', $cid)->where('numero', $n)->pluck('codigo');
    $pagos = DB::table('wa_pedido_pagos')->where('company_id', $cid)->where('numero', $n)->count();
    echo 'órdenes: ' . $ordenes->count() . ' (' . $ordenes->implode(', ') . ") · pagos: {$pagos}\n";
    exit($ordenes->count() === 1 && $pagos === 3 ? 0 : 1);
} else {
    $ids = DB::table('wa_pedidos')->where('company_id', $cid)->where('numero', $n)->pluck('id');
    foreach (DB::table('wa_pedido_pagos')->where('company_id', $cid)->where('numero', $n)->pluck('ruta') as $r) {
        try { Storage::disk('s3')->delete($r); Storage::disk('local')->delete($r); } catch (\Throwable $e) {}
    }
    DB::table('wa_pedido_pagos')->where('company_id', $cid)->where('numero', $n)->delete();
    DB::table('whatsapp_conversaciones')->where('company_id', $cid)->where('numero', $n)->delete();
    $max = DB::table('wa_pedidos')->whereIn('id', $ids)->pluck('codigo');
    DB::table('wa_pedidos')->whereIn('id', $ids)->delete();
    // El correlativo vuelve a donde estaba: la orden de prueba no se «come» un número.
    $ultimo = (int) DB::table('wa_pedidos')->where('company_id', $cid)->whereNotNull('codigo')->max(DB::raw("cast(substring(codigo from 6) as int)"));
    DB::table('pedido_secuencias')->where('company_id', $cid)->update(['ultimo' => $ultimo]);
    echo "limpio ({$max->implode(', ')}); correlativo en {$ultimo}\n";
}
