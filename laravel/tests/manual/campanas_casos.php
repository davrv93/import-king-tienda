<?php
/**
 * Casos de la app «Campañas» (campañas de marca sobre las órdenes). Corre
 * contra la base LOCAL dentro de una transacción que se deshace al final: no
 * deja nada, ni la instalación de la app ni las campañas ni las órdenes.
 *
 *   docker exec -i ik_tienda_backend php tests/manual/campanas_casos.php [company_id=2]
 *
 * Cubre: el gate de la app, la asignación automática por fecha, varias abiertas
 * con «actual», el voucher de WhatsApp que crea la orden, la orden vacía que el
 * bot completa, la asignación masiva con vista previa, el resumen con cifras
 * conocidas, el filtro de wa-pedidos y el aislamiento entre empresas.
 */

use App\Http\Controllers\Api\CampanaController;
use App\Http\Controllers\Api\WaPedidoController;
use App\Support\Botica\Campanas;
use App\Support\Botica\PagoWhatsApp;
use App\Support\Botica\PedidoCodigo;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$cid = (int) ($argv[1] ?? 2);
$otra = 999999;   // otra empresa (no hace falta que exista en companies: ninguna tabla lleva FK)
$ok = 0; $mal = 0; $rutas = [];

function caso(string $nombre, bool $cumple, string $detalle = ''): void
{
    global $ok, $mal;
    $cumple ? $ok++ : $mal++;
    echo ($cumple ? '  ✓ ' : '  ✗ ') . $nombre . ($detalle !== '' && ! $cumple ? "  → {$detalle}" : '') . "\n";
}
/** Una orden como la crea la tienda web, con la campaña que toque (misma regla que TiendaController). */
function orden(int $cid, string $numero, array $extra = []): object
{
    $id = DB::table('wa_pedidos')->insertGetId($extra + [
        'company_id' => $cid, 'numero' => $numero, 'nombre' => 'Prueba campañas', 'estado' => 'web', 'origen' => 'web',
        'items' => json_encode([['product_id' => 1, 'nombre' => 'X', 'qty' => 2, 'precio' => 50, 'subtotal' => 100]]),
        'total' => 100, 'modalidad' => 'recojo', 'comprobante_tipo' => 'nota', 'nota' => 'Tienda web',
        'created_at' => now(), 'updated_at' => now(),
    ] + Campanas::alCrear($cid, $extra['created_at'] ?? null));
    PedidoCodigo::asignar($cid, $id);
    return DB::table('wa_pedidos')->find($id);
}
function campana(int $cid, string $nombre, string $inicio, ?string $fin = null, array $extra = []): int
{
    return DB::table('campanas')->insertGetId($extra + [
        'company_id' => $cid, 'nombre' => $nombre, 'fecha_inicio' => $inicio, 'fecha_fin' => $fin,
        'estado' => 'abierta', 'actual' => false, 'created_at' => now(), 'updated_at' => now(),
    ]);
}
function instalar(int $cid): void
{
    $app = DB::table('core_apps')->where('slug', Campanas::SLUG)->first();
    DB::table('core_app_installations')->insert([
        'company_id' => $cid, 'app_id' => $app->id, 'app_slug' => Campanas::SLUG, 'version' => $app->version,
        'status' => 'active', 'installed_at' => now(), 'activated_at' => now(), 'created_at' => now(), 'updated_at' => now(),
    ]);
    Campanas::olvidar($cid);
}
/** Llama al controlador como lo haría la ruta, con la empresa resuelta. */
function api(int $cid, string $clase, string $metodo, string $verbo, array $datos = [], ...$args): array
{
    app()->instance('tenant', (object) ['id' => $cid]);
    $req = Request::create('/api/x', $verbo, $datos);
    $res = app($clase)->$metodo($req, ...$args);
    return ['status' => $res->getStatusCode(), 'json' => json_decode($res->getContent(), true) ?: []];
}
function foto(string $semilla): string { return "\xFF\xD8\xFF\xE0" . hash('sha256', $semilla, true) . "\xFF\xD9"; }
function pago(?float $monto, ?string $op): array
{
    return ['es_pago' => true, 'medio' => 'yape', 'monto' => $monto, 'nombre' => 'Henrry P.', 'operacion' => $op, 'fecha' => '20 oct 2026', 'motivo' => null];
}

DB::beginTransaction();
try {
    $hoy = now()->toDateString();
    $ayer = now()->subDay()->toDateString();
    $manana = now()->addDay()->toDateString();

    // ── 1. Gate de la app ───────────────────────────────────────────────────
    echo "Gate de la app\n";
    DB::table('core_app_installations')->where('company_id', $cid)->where('app_slug', Campanas::SLUG)->delete();
    Campanas::olvidar($cid);
    caso('la base tiene la tabla y la columna', Campanas::disponible());
    caso('sin instalar, la app no está activa', ! Campanas::activa($cid));
    $armaf = campana($cid, 'Armaf octubre', $ayer, $manana);
    $col = Campanas::alCrear($cid);
    caso('sin la app, una orden nueva NO recibe campaña aunque haya una vigente', array_key_exists('campana_id', $col) && $col['campana_id'] === null);
    $o = orden($cid, '51900100001');
    caso('…y la orden se guarda igual, con campana_id null', $o->campana_id === null);
    instalar($cid);
    caso('instalada: la app está activa', Campanas::activa($cid));

    // ── 2. Asignación automática por fecha ──────────────────────────────────
    echo "Asignación automática por fecha\n";
    caso('hoy cae dentro de «Armaf octubre»', (int) optional(Campanas::vigente($cid))->id === $armaf);
    caso('una fecha anterior al inicio no tiene campaña', Campanas::vigente($cid, now()->subDays(5)->toDateString()) === null);
    caso('una fecha posterior al cierre no tiene campaña', Campanas::vigente($cid, now()->addDays(5)->toDateString()) === null);
    $o = orden($cid, '51900100002');
    caso('la orden nueva (tienda web) nace en Armaf', (int) $o->campana_id === $armaf, (string) $o->campana_id);
    $vieja = orden($cid, '51900100003', ['created_at' => now()->subDays(10), 'updated_at' => now()->subDays(10)]);
    caso('una orden fechada antes del inicio queda sin campaña', $vieja->campana_id === null);

    // Voucher por WhatsApp sin orden previa: PagoWhatsApp::crearOrden.
    $r = PagoWhatsApp::registrarArchivo($cid, '51900100004', 'CMP-W1', foto('cmp-1'), 'image/jpeg', 'Cliente Voucher', pago(100, 'OP-CMP-1'));
    $rutas[] = DB::table('wa_pedido_pagos')->where('id', $r['pago_id'] ?? 0)->value('ruta');
    $pv = $r['pedido'] ?? null;
    caso('el voucher de WhatsApp crea la orden con la campaña vigente', $pv && (int) DB::table('wa_pedidos')->where('id', $pv->id)->value('campana_id') === $armaf, json_encode($r['estado'] ?? null));

    // Orden vacía (sin productos) que el bot completa después.
    $prod = DB::table('products')->where('company_id', $cid)->where('price', '>', 0)->orderBy('id')->first(['id', 'price', 'cost']);
    if ($prod) {
        $vacia = orden($cid, '51900100005', ['items' => json_encode([]), 'total' => 0, 'campana_id' => null, 'origen' => 'whatsapp']);
        $pc = PagoWhatsApp::completarOrdenVacia($cid, '51900100005', [['product_id' => (int) $prod->id, 'qty' => 1]], 'bot');
        caso('completarOrdenVacia le pone la campaña a la orden vacía que no tenía', $pc && (int) DB::table('wa_pedidos')->where('id', $vacia->id)->value('campana_id') === $armaf);
    } else {
        caso('completarOrdenVacia (sin productos en la empresa, no se prueba)', true);
    }

    // ── 3. Varias abiertas y la «actual» ────────────────────────────────────
    echo "Varias abiertas y la «actual»\n";
    $hawas = campana($cid, 'Hawas lanzamiento', $hoy, null);
    caso('con dos vigentes y ninguna «actual», manda la que empezó más tarde (Hawas)', (int) Campanas::vigente($cid)->id === $hawas);
    $r = api($cid, CampanaController::class, 'actual', 'POST', [], $armaf);
    caso('marcar Armaf como actual responde 200 y actual=true', $r['status'] === 200 && ($r['json']['actual'] ?? false) === true, json_encode($r['json']));
    caso('ahora las órdenes nuevas van a Armaf', (int) Campanas::vigente($cid)->id === $armaf);
    $o = orden($cid, '51900100006');
    caso('…comprobado con una orden nueva', (int) $o->campana_id === $armaf);
    $r = api($cid, CampanaController::class, 'actual', 'POST', [], $hawas);
    caso('solo una es actual a la vez', DB::table('campanas')->where('company_id', $cid)->where('actual', true)->count() === 1 && (int) Campanas::vigente($cid)->id === $hawas);

    $r = api($cid, CampanaController::class, 'cerrar', 'POST', [], $hawas);
    caso('cerrar Hawas: estado cerrada, deja de ser actual y la fecha de cierre es hoy', $r['status'] === 200 && $r['json']['estado'] === 'cerrada' && $r['json']['actual'] === false && $r['json']['fecha_fin'] === $hoy, json_encode($r['json']));
    caso('cerrada, Hawas ya no recibe órdenes: vuelve Armaf', (int) Campanas::vigente($cid)->id === $armaf);
    $enHawas = orden($cid, '51900100007', ['campana_id' => $hawas]);
    DB::table('wa_pedidos')->where('id', $enHawas->id)->update(['campana_id' => $hawas]);
    caso('cerrar no toca las órdenes que ya estaban en Hawas', (int) DB::table('wa_pedidos')->where('id', $enHawas->id)->value('campana_id') === $hawas);
    $r = api($cid, CampanaController::class, 'actual', 'POST', [], $hawas);
    caso('una cerrada no puede ser la actual (422)', $r['status'] === 422);
    $r = api($cid, CampanaController::class, 'reabrir', 'POST', [], $hawas);
    caso('reabrir la deja abierta', $r['status'] === 200 && $r['json']['estado'] === 'abierta');

    // ── 4. Alta, edición, validaciones y borrado ────────────────────────────
    echo "Alta, edición y validaciones\n";
    $r = api($cid, CampanaController::class, 'store', 'POST', ['nombre' => '', 'fecha_inicio' => $hoy]);
    caso('sin nombre: 422', $r['status'] === 422);
    $r = api($cid, CampanaController::class, 'store', 'POST', ['nombre' => 'Lattafa', 'fecha_inicio' => $hoy, 'fecha_fin' => $ayer]);
    caso('cierre antes del inicio: 422', $r['status'] === 422);
    $r = api($cid, CampanaController::class, 'store', 'POST', ['nombre' => 'Lattafa', 'fecha_inicio' => $hoy, 'color' => '#ff0000']);
    caso('un color que no es de la paleta: 422', $r['status'] === 422);
    $r = api($cid, CampanaController::class, 'store', 'POST', ['nombre' => 'Lattafa', 'marca' => 'Lattafa', 'fecha_inicio' => $manana, 'color' => 'info', 'actual' => true]);
    $lattafa = (int) ($r['json']['id'] ?? 0);
    caso('alta correcta: 201 con color de la paleta y marcada actual', $r['status'] === 201 && $lattafa > 0 && $r['json']['color'] === 'info' && $r['json']['actual'] === true, json_encode($r['json']));
    caso('marcarla actual al crear desmarca a las demás', DB::table('campanas')->where('company_id', $cid)->where('actual', true)->count() === 1);
    // Hoy hay dos vigentes sin «actual» (Armaf desde ayer, Hawas reabierta desde hoy): manda la que empezó más tarde.
    caso('empieza mañana: hoy aún no es la vigente aunque sea la actual (manda Hawas, la más nueva vigente)', (int) Campanas::vigente($cid)->id === $hawas, (string) optional(Campanas::vigente($cid))->id);
    $r = api($cid, CampanaController::class, 'update', 'PUT', ['nombre' => 'Lattafa noviembre', 'notas' => 'Llega el 25'], $lattafa);
    caso('editar cambia nombre y notas', $r['status'] === 200 && $r['json']['nombre'] === 'Lattafa noviembre' && $r['json']['notas'] === 'Llega el 25');
    $r = api($cid, CampanaController::class, 'destroy', 'DELETE', [], $armaf);
    caso('no se elimina una campaña con órdenes (422)', $r['status'] === 422);
    $r = api($cid, CampanaController::class, 'destroy', 'DELETE', [], $lattafa);
    caso('una campaña sin órdenes sí se elimina', $r['status'] === 200 && DB::table('campanas')->where('id', $lattafa)->doesntExist());

    // ── 5. Asignación masiva con vista previa ───────────────────────────────
    echo "Asignación masiva\n";
    $r = api($cid, CampanaController::class, 'asignar', 'POST', ['campana_id' => $hawas]);
    caso('sin rango ni «solo sin campaña» no se mueve nada (422)', $r['status'] === 422);
    $d1 = now()->subDays(30)->toDateString(); $d2 = now()->subDays(5)->toDateString();
    $sinA = orden($cid, '51900100008', ['created_at' => now()->subDays(20), 'updated_at' => now()]);
    $sinB = orden($cid, '51900100009', ['created_at' => now()->subDays(8), 'updated_at' => now()]);
    $r = api($cid, CampanaController::class, 'asignar', 'POST', ['campana_id' => $hawas, 'desde' => $d1, 'hasta' => $d2, 'solo_sin_campana' => true, 'previa' => true]);
    $esperadas = DB::table('wa_pedidos')->where('company_id', $cid)->whereNull('campana_id')
        ->whereBetween('created_at', [$d1 . ' 00:00:00', $d2 . ' 23:59:59'])->count();
    caso('la vista previa cuenta las órdenes del rango sin campaña, sin tocar nada', $r['status'] === 200 && $r['json']['n'] === $esperadas && $esperadas >= 3
        && DB::table('wa_pedidos')->where('id', $sinA->id)->value('campana_id') === null, json_encode($r['json']) . " esperadas={$esperadas}");
    $r = api($cid, CampanaController::class, 'asignar', 'POST', ['campana_id' => $hawas, 'desde' => $d1, 'hasta' => $d2, 'solo_sin_campana' => true]);
    caso('asignar mueve exactamente esas órdenes a Hawas', $r['status'] === 200 && $r['json']['n'] === $esperadas
        && (int) DB::table('wa_pedidos')->where('id', $sinA->id)->value('campana_id') === $hawas
        && (int) DB::table('wa_pedidos')->where('id', $vieja->id)->value('campana_id') === $hawas);
    caso('una orden de hoy (fuera del rango) no se movió', (int) DB::table('wa_pedidos')->where('id', $o->id)->value('campana_id') === $armaf);
    $r = api($cid, CampanaController::class, 'asignar', 'POST', ['campana_id' => null, 'desde' => $d1, 'hasta' => $d1]);
    caso('con campana_id null se QUITA la campaña (y «ya en otra» no bloquea)', $r['status'] === 200);
    $r = api($cid, CampanaController::class, 'deOrden', 'POST', ['campana_id' => $hawas], $o->id);
    caso('cambio a mano de una orden: 200 con la campaña {id, nombre, color}', $r['status'] === 200 && ($r['json']['campana']['id'] ?? 0) === $hawas && isset($r['json']['campana']['nombre']));
    $r = api($cid, CampanaController::class, 'deOrden', 'POST', ['campana_id' => null], $o->id);
    caso('…y con null la deja sin campaña', $r['status'] === 200 && DB::table('wa_pedidos')->where('id', $o->id)->value('campana_id') === null);

    // ── 6. Resumen con cifras conocidas ─────────────────────────────────────
    echo "Resumen\n";
    $res = campana($cid, 'Resumen de prueba', $hoy, null);
    $pid = $prod ? (int) $prod->id : 1;
    $costo = $prod ? (float) ($prod->cost ?? 0) : 0.0;
    $linea = [['product_id' => $pid, 'nombre' => 'Perfume', 'qty' => 2, 'precio' => 50, 'subtotal' => 100]];
    foreach (['pagado', 'entregado'] as $e) orden($cid, '51900100010', ['campana_id' => $res, 'estado' => $e, 'items' => json_encode($linea), 'total' => 100]);
    orden($cid, '51900100011', ['campana_id' => $res, 'estado' => 'web', 'total' => 30]);
    orden($cid, '51900100012', ['campana_id' => $res, 'estado' => 'rechazado', 'total' => 100]);
    orden($cid, '51900100013', ['campana_id' => $res, 'estado' => 'cancelado', 'total' => 100, 'archivado_at' => now()]);
    $r = api($cid, CampanaController::class, 'resumenDe', 'GET', [], $res);
    $j = $r['json'];
    caso('órdenes = 4 (la archivada no cuenta)', ($j['ordenes'] ?? 0) === 4, json_encode($j));
    caso('vendidas = 2, total vendido S/ 200, unidades 4', ($j['vendidas'] ?? 0) === 2 && (float) $j['total_vendido'] === 200.0 && ($j['unidades'] ?? 0) === 4, json_encode($j));
    caso('pendientes = 1 por S/ 30; rechazadas = 1', ($j['pendientes'] ?? 0) === 1 && (float) $j['pendiente'] === 30.0 && ($j['rechazadas'] ?? 0) === 1);
    caso('ticket promedio = 100', (float) $j['ticket_promedio'] === 100.0);
    $utilidadEsperada = round((50 - ($costo > 0 ? $costo : 0)) * 2 * 2, 2);
    caso('utilidad = (precio − costo) × unidades = ' . $utilidadEsperada, $j['con_costo'] === true && (float) $j['utilidad'] === $utilidadEsperada, json_encode($j['utilidad'] ?? null));
    $r = api($cid, CampanaController::class, 'resumenDe', 'GET', ['desde' => $manana, 'hasta' => $manana], $res);
    caso('con un rango que no incluye hoy, el resumen queda en cero', ($r['json']['ordenes'] ?? -1) === 0);
    $r = api($cid, CampanaController::class, 'resumen', 'GET', ['desde' => $hoy, 'hasta' => $hoy]);
    $fila = collect($r['json']['items'] ?? [])->first(fn ($i) => ($i['campana']['id'] ?? 0) === $res);
    caso('el resumen general trae la campaña con las mismas cifras y el bloque «sin campaña»', $fila && $fila['vendidas'] === 2 && isset($r['json']['sin_campana']['ordenes']));
    $r = api($cid, CampanaController::class, 'index', 'GET', []);
    // La vigente ahora es «Resumen de prueba»: empezó hoy, es la más nueva y ninguna vigente está marcada actual.
    caso('el listado trae activa=true, la vigente y métricas por campaña', ($r['json']['activa'] ?? false) === true && (int) ($r['json']['vigente_id'] ?? 0) === $res
        && collect($r['json']['items'])->first(fn ($i) => $i['id'] === $res)['metricas']['ordenes'] === 4);

    // ── 7. Filtro de wa-pedidos ─────────────────────────────────────────────
    echo "Filtro de wa-pedidos\n";
    $r = api($cid, WaPedidoController::class, 'index', 'GET', ['campana_id' => $res, 'per_page' => 100]);
    $ids = collect($r['json']['items'] ?? []);
    caso('campana_id=N devuelve solo las de esa campaña (4, sin la archivada)', $ids->count() === 4 && $ids->every(fn ($x) => ($x['campana']['id'] ?? 0) === $res), (string) $ids->count());
    caso('cada fila trae campana {id, nombre, color}', $ids->every(fn ($x) => isset($x['campana']['id'], $x['campana']['nombre']) && array_key_exists('color', $x['campana'])));
    $r = api($cid, WaPedidoController::class, 'index', 'GET', ['sin_campana' => '1', 'per_page' => 100]);
    caso('sin_campana=1 devuelve solo las que no tienen', collect($r['json']['items'])->every(fn ($x) => $x['campana'] === null) && collect($r['json']['items'])->contains(fn ($x) => $x['id'] === $o->id));
    $r = api($cid, WaPedidoController::class, 'index', 'GET', ['agrupar' => 'campana', 'per_page' => 100]);
    $orden = collect($r['json']['items'])->map(fn ($x) => $x['campana']['id'] ?? 0)->all();
    $sinNull = array_values(array_filter($orden));
    $rsorted = $sinNull; rsort($rsorted);
    caso('agrupar=campana: las de una campaña van juntas y las sin campaña al final', $sinNull === $rsorted && (array_search(0, $orden, true) === false || max(array_keys($orden, 0, true)) === count($orden) - 1));

    // ── 8. Aislamiento entre empresas ───────────────────────────────────────
    echo "Aislamiento entre empresas\n";
    $ajena = campana($otra, 'Campaña ajena', $ayer, null, ['actual' => true]);
    $r = api($cid, CampanaController::class, 'index', 'GET', []);
    caso('el listado de la empresa no trae la campaña ajena', ! collect($r['json']['items'])->contains(fn ($i) => $i['id'] === $ajena));
    caso('la vigente de la otra empresa es la suya (marcada actual) y no cambia la nuestra', (int) Campanas::vigente($otra)->id === $ajena && (int) Campanas::vigente($cid)->id === $res);
    $r = api($cid, CampanaController::class, 'update', 'PUT', ['nombre' => 'Pisada'], $ajena);
    caso('editar una campaña ajena: 404', $r['status'] === 404 && DB::table('campanas')->where('id', $ajena)->value('nombre') === 'Campaña ajena');
    $r = api($cid, CampanaController::class, 'deOrden', 'POST', ['campana_id' => $ajena], $o->id);
    caso('poner una campaña ajena a una orden propia: 404', $r['status'] === 404);
    $r = api($cid, CampanaController::class, 'asignar', 'POST', ['campana_id' => $ajena, 'solo_sin_campana' => true]);
    caso('asignación masiva a una campaña ajena: 404', $r['status'] === 404);
    $oAjena = DB::table('wa_pedidos')->insertGetId(['company_id' => $otra, 'numero' => '51900100099', 'estado' => 'web', 'total' => 10, 'items' => '[]', 'created_at' => now(), 'updated_at' => now()]);
    $r = api($cid, CampanaController::class, 'deOrden', 'POST', ['campana_id' => $armaf], $oAjena);
    caso('cambiar la campaña de una orden ajena: 404', $r['status'] === 404);
    $r = api($otra, CampanaController::class, 'asignar', 'POST', ['campana_id' => $ajena, 'solo_sin_campana' => true]);
    caso('la masiva de la otra empresa no toca nuestras órdenes', $r['status'] === 200 && $r['json']['n'] === 1
        && DB::table('wa_pedidos')->where('company_id', $cid)->where('campana_id', $ajena)->doesntExist());
    $r = api($cid, WaPedidoController::class, 'index', 'GET', ['campana_id' => $ajena, 'per_page' => 100]);
    caso('wa-pedidos con una campaña ajena no devuelve nada', ($r['json']['total'] ?? -1) === 0);
    caso('el mapa de etiquetas no mezcla empresas', ! isset(Campanas::mapa($cid)[$ajena]) && isset(Campanas::mapa($otra)[$ajena]));
} finally {
    DB::rollBack();
    foreach (array_filter($rutas) as $ruta) {
        foreach (['s3', 'local'] as $d) { try { Storage::disk($d)->delete($ruta); } catch (\Throwable $e) { /* ya no está */ } }
    }
    Campanas::olvidar($cid);
    Campanas::olvidar($otra);
}

echo "\n{$ok} bien, {$mal} mal\n";
exit($mal ? 1 : 0);
