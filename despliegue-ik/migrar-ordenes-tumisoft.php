<?php
// Migra las órdenes de venta OV01-n de la tienda de Tumisoft a wa_pedidos, con el MISMO número
// (OV01-0000nn), para que el dueño siga su correlativo. Lee el JSON que dejó ts-bajar.mjs
// (detalle de cada orden con cliente, líneas, pago, voucher y a qué NV01 se convirtió).
//
//   CONVERTIDO → estado `pagado` (ya se cobró y se emitió NV01 en Tumisoft: aquí NO se vuelve a vender)
//   ABIERTO    → estado `web` (por confirmar: aparece en Pedidos web con su voucher)
//   ANULADO    → estado `cancelado`
//
// Idempotente: una orden ya migrada (mismo código) no se vuelve a insertar. Deja la secuencia
// en el mayor correlativo migrado. Borra los pedidos de PRUEBA que había (OV01-000001/2 de hoy)
// solo si su nombre es el de prueba, para liberar los números.
//
// Uso (tinker): IK_ORDENES=/tmp/ik-ordenes.json IK_VOUCHERS=/tmp/ik-vouchers php artisan tinker --execute='require "/tmp/migrar.php";'
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Log;

$ruta = getenv('IK_ORDENES') ?: '/tmp/ik-ordenes.json';
$dirV = getenv('IK_VOUCHERS') ?: '/tmp/ik-vouchers';
$cid = (int) DB::table('companies')->where('slug', 'import-king')->value('id');
$det = json_decode(file_get_contents($ruta), true);
if (! $cid || ! is_array($det)) { echo "sin empresa o sin JSON\n"; return; }

// Pedidos de prueba de hoy que ocupan los números 1 y 2.
$borrados = DB::table('wa_pedidos')->where('company_id', $cid)
    ->whereIn('codigo', ['OV01-000001', 'OV01-000002'])
    ->where(fn ($q) => $q->where('nombre', 'like', 'PRUEBA%')->orWhere('nombre', 'david roncal'))
    ->delete();

// Productos por nombre (sin la coletilla «Eau de Parfum … ml» que Tumisoft añade al nombre).
$productos = DB::table('products')->where('company_id', $cid)->get(['id', 'name', 'price']);
$norm = fn ($s) => mb_strtolower(trim(preg_replace('/\s+/', ' ', preg_replace('/\b(eau de parfum|eau de toilette|parfum)\b|\d{2,4}\s*ml\b/iu', '', $s))));
$porNombre = [];
foreach ($productos as $p) $porNombre[$norm($p->name)] = $p;

$metodo = fn ($n) => match (true) {
    str_contains(mb_strtoupper($n), 'YAPE') => 'yape',
    str_contains(mb_strtoupper($n), 'PLIN') => 'plin',
    str_contains(mb_strtoupper($n), 'EFECTIVO') => 'efectivo',
    default => 'transferencia',
};

usort($det, fn ($a, $b) => $a['correlative'] <=> $b['correlative']);
$creados = 0; $saltados = 0; $sinProducto = []; $max = 0;
foreach ($det as $o) {
    $n = (int) $o['correlative'];
    $codigo = sprintf('OV01-%06d', $n);
    $max = max($max, $n);
    if (DB::table('wa_pedidos')->where('company_id', $cid)->where('codigo', $codigo)->exists()) { $saltados++; continue; }

    $bp = $o['businessPartner'] ?? [];
    $nombre = trim(($bp['name'] ?? '') . ' ' . ($bp['lastname'] ?? ''));
    $tel = preg_replace('/\D/', '', (string) ($bp['phone'] ?? ''));
    if (strlen($tel) === 9) $tel = '51' . $tel;
    $doc = preg_replace('/\D/', '', (string) ($bp['contributorId'] ?? ''));

    $items = []; $total = 0.0;
    foreach ($o['details'] ?? [] as $d) {
        $p = $porNombre[$norm($d['name'])] ?? null;
        if (! $p) $sinProducto[$d['name']] = true;
        $q = (int) ($d['quantity'] ?? 1); $precio = round((float) ($d['price'] ?? 0), 2);
        $items[] = [
            'product_id' => $p ? (int) $p->id : 0, 'nombre' => $p ? (string) $p->name : (string) $d['name'],
            'qty' => $q, 'precio' => $precio, 'subtotal' => round($q * $precio, 2), 'sin_stock' => false,
        ];
        $total += $q * $precio;
    }
    $totalTs = (float) ($o['total'] ?? $total);

    $estadoTs = (string) (($o['documentState']['name'] ?? '') ?: '');
    $ref = null;
    foreach ($o['references'] ?? [] as $r) if (! empty($r['document']['series'])) $ref = $r['document']['series'] . '-' . $r['document']['correlative'];
    $estado = match ($estadoTs) { 'CONVERTIDO' => 'pagado', 'ANULADO' => 'cancelado', default => 'web' };

    $pago = $metodo((string) (($o['payments'][0]['paymentMethod']['name'] ?? '') ?: ''));
    $pr = $o['paymentRequest']['details'] ?? [];
    $op = $pr['operation']['code'] ?? null;
    $recojo = (string) ($o['comment'] ?? '');
    $modalidad = stripos($recojo, 'delivery') !== false ? 'delivery' : 'recojo';

    $nota = 'Tienda web · migrado de Tumisoft ' . $codigo
        . ($ref ? " · convertido allí en {$ref}" : '')
        . ($recojo !== '' ? " · {$recojo}" : '');

    // Voucher: ya descargado en $dirV como <correlativo>.<ext>; va al almacén.
    $ruta = null; $disco = null; $mime = null;
    foreach (['jpg', 'jpeg', 'png', 'webp', 'pdf'] as $ext) {
        $f = "{$dirV}/{$n}.{$ext}";
        if (is_file($f)) {
            $clave = "vouchers/{$cid}/{$codigo}-tumisoft.{$ext}";
            $bin = file_get_contents($f);
            foreach (['s3', 'local'] as $dk) {
                try { if (Storage::disk($dk)->put($clave, $bin)) { $disco = $dk; break; } }
                catch (\Throwable $e) { Log::warning("voucher {$codigo} {$dk}: " . $e->getMessage()); }
            }
            if ($disco) { $ruta = $clave; $mime = $ext === 'pdf' ? 'application/pdf' : 'image/' . ($ext === 'jpg' ? 'jpeg' : $ext); }
            break;
        }
    }

    $fecha = \Carbon\Carbon::parse($o['createdAt'] ?? now());
    DB::table('wa_pedidos')->insert([
        'company_id' => $cid, 'codigo' => $codigo, 'numero' => $tel ?: '', 'nombre' => mb_substr($nombre, 0, 120),
        'estado' => $estado, 'origen' => 'web',
        'items' => json_encode($items, JSON_UNESCAPED_UNICODE), 'total' => round($totalTs, 2),
        'modalidad' => $modalidad, 'comprobante_tipo' => 'nota', 'doc_cliente' => $doc ?: null,
        'email' => mb_substr((string) ($bp['email'] ?? ''), 0, 120) ?: null, 'pago_metodo' => $pago,
        'yape_ruta' => $ruta, 'yape_disco' => $disco, 'yape_mime' => $mime,
        'yape_monto' => round($totalTs, 2), 'yape_operacion' => $op ? mb_substr((string) $op, 0, 40) : null,
        'yape_fecha' => $pr['operation']['date'] ?? null,
        'validado_at' => $estado === 'pagado' ? \Carbon\Carbon::parse($o['updatedAt'] ?? $o['createdAt']) : null,
        'rechazo_motivo' => $estado === 'cancelado' ? 'Anulado en Tumisoft' : null,
        'nota' => mb_substr($nota, 0, 300),
        'created_at' => $fecha, 'updated_at' => \Carbon\Carbon::parse($o['updatedAt'] ?? $o['createdAt']),
    ]);
    $creados++;
}

// Secuencia: el siguiente pedido web sale después del último de Tumisoft.
DB::table('pedido_secuencias')->updateOrInsert(['company_id' => $cid], ['prefijo' => 'OV01', 'ultimo' => DB::raw("GREATEST(ultimo, {$max})"), 'updated_at' => now()]);
$seq = DB::table('pedido_secuencias')->where('company_id', $cid)->value('ultimo');

echo json_encode(['pruebas_borradas' => $borrados, 'creados' => $creados, 'ya_estaban' => $saltados, 'secuencia' => (int) $seq,
    'sin_producto' => array_keys($sinProducto)], JSON_UNESCAPED_UNICODE) . "\n";
