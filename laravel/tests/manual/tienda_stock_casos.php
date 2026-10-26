<?php
/**
 * Pedido de la tienda web con stock bajo (21-10: «me quedan 3 y en la página puedes agregar más»).
 * Transacción con rollback; no deja nada. Llama al controlador igual que el router.
 *
 *   docker exec -i ik_tienda_backend php tests/manual/tienda_stock_casos.php
 */

use App\Http\Controllers\Api\TiendaController;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\RateLimiter;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$ok = 0; $mal = 0;
$chk = function (string $n, bool $c, string $d = '') use (&$ok, &$mal) { $c ? $ok++ : $mal++; echo ($c ? 'ok   ' : 'FAIL ') . $n . ($c ? '' : "  → {$d}") . "\n"; };

$tenant = DB::table('companies')->where('id', 2)->first();
app()->instance('tenant', $tenant);
$a = DB::table('products')->where('company_id', 2)->where('price', '>', 0)->orderBy('id')->limit(2)->get(['id', 'name']);
[$pA, $pB] = [$a[0], $a[1]];

$png = base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==');
$pedir = function (array $items) use ($tenant) {
    RateLimiter::clear("tienda-pedido-m:{$tenant->id}:127.0.0.1"); RateLimiter::clear("tienda-pedido-h:{$tenant->id}:127.0.0.1");
    $f = tempnam(sys_get_temp_dir(), 'v') . '.png'; file_put_contents($f, base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='));
    $datos = ['web' => '', 'cliente' => ['nombre' => 'Prueba Stock', 'telefono' => '987654321'], 'items' => $items, 'modalidad' => 'recojo', 'pago' => 'yape'];
    $req = Request::create('/api/public/tienda/pedido', 'POST', ['datos' => json_encode($datos)], [], ['voucher' => new UploadedFile($f, 'v.png', 'image/png', null, true)], ['REMOTE_ADDR' => '127.0.0.1']);
    $r = app(TiendaController::class)->pedido($req);
    @unlink($f);
    return [$r->getStatusCode(), json_decode($r->getContent(), true)];
};

DB::beginTransaction();
try {
    DB::table('products')->where('id', $pA->id)->update(['stock' => 3]);
    DB::table('products')->where('id', $pB->id)->update(['stock' => 10000]);

    [$st, $r] = $pedir([['id' => $pA->id, 'q' => 3]]);
    $chk('exactamente lo que queda (3 de 3): se acepta', in_array($st, [200, 201], true) && ! empty($r['codigo']), json_encode([$st, $r]));
    [$st, $r] = $pedir([['id' => $pA->id, 'q' => 4]]);
    $chk('uno más de lo que queda (4 de 3): se rechaza con 422', $st === 422, json_encode([$st, $r]));
    $chk('…el mensaje dice cuánto queda', str_contains((string) ($r['message'] ?? ''), 'solo quedan 3'), (string) ($r['message'] ?? ''));
    $chk('…y manda el ajuste para corregir la bolsa', ($r['ajustes'][0]['id'] ?? null) === (int) $pA->id && ($r['ajustes'][0]['max'] ?? null) === 3, json_encode($r['ajustes'] ?? null));
    [$st, $r] = $pedir([['id' => $pA->id, 'q' => 50]]);
    $chk('pedir 50 con 3 en stock: se rechaza', $st === 422);
    $antes = DB::table('wa_pedidos')->where('company_id', 2)->count();
    [$st, $r] = $pedir([['id' => $pA->id, 'q' => 5], ['id' => $pB->id, 'q' => 20]]);
    $chk('una línea pasada de stock frena TODO el pedido (no se crea orden a medias)', $st === 422 && DB::table('wa_pedidos')->where('company_id', 2)->count() === $antes, json_encode([$st, $r]));
    [$st, $r] = $pedir([['id' => $pB->id, 'q' => 500]]);
    $chk('stock «sin límite» (10000): 500 unidades siguen yendo (venta por mayor)', in_array($st, [200, 201], true), json_encode([$st, $r]));
    DB::table('products')->where('id', $pA->id)->update(['stock' => 0]);
    [$st, $r] = $pedir([['id' => $pA->id, 'q' => 1]]);
    $chk('agotado (stock 0): se rechaza y dice que se agotó', $st === 422 && str_contains((string) ($r['message'] ?? ''), 'se agotó') && ($r['ajustes'][0]['max'] ?? null) === 0, json_encode([$st, $r]));
} finally {
    DB::rollBack();
}
echo "\nComprobaciones: {$ok}/" . ($ok + $mal) . "\n";
exit($mal === 0 ? 0 : 1);
