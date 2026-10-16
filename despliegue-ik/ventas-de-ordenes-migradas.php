<?php
// Registra como VENTAS (nota de venta) las órdenes migradas de Tumisoft que allá ya se
// convirtieron en NV01-n. Sin esto el Inicio, los reportes y la caja no ven nada: las
// órdenes vivían solo en wa_pedidos.
//
// - Cada venta lleva el MISMO número que tuvo en Tumisoft (NV01-0000nn), la fecha original
//   de la orden, el cliente, el medio de pago y sus líneas.
// - No mueve stock: es historia (la mercadería ya salió cuando se vendió en Tumisoft).
// - No toca caja ni SUNAT (nota de venta interna: sunat_status = validado_local).
// - Enlaza la orden con su venta (wa_pedidos.sale_id).
// - Deja la serie NV01 de la empresa continuando después del mayor número migrado.
// Idempotente: una orden que ya tiene sale_id no se vuelve a registrar.
use Illuminate\Support\Facades\DB;

$cid = (int) DB::table('companies')->where('slug', 'import-king')->value('id');
$ruc = (string) DB::table('companies')->where('id', $cid)->value('ruc');
$serie = DB::table('document_series')->where('company_id', $cid)->where('document_type', 'nota_venta')->first();
$userId = DB::table('users')->where('company_id', $cid)->where('email', 'henrry@import-king.pe')->value('id')
    ?: DB::table('users')->where('company_id', $cid)->orderBy('id')->value('id');

$ordenes = DB::table('wa_pedidos')->where('company_id', $cid)->whereNull('sale_id')
    ->where('nota', 'like', '%migrado de Tumisoft%')->where('nota', 'like', '%convertido allí en NV01-%')
    ->orderBy('id')->get();

$creadas = 0; $max = 0; $saltadas = [];
foreach ($ordenes as $o) {
    if (! preg_match('/convertido allí en NV01-(\d+)/u', (string) $o->nota, $m)) continue;
    $n = (int) $m[1];
    $numero = sprintf('NV01-%06d', $n);
    $max = max($max, $n);
    if (DB::table('sales')->where('company_id', $cid)->where('number', $numero)->exists()) { $saltadas[] = $numero; continue; }

    $items = json_decode((string) $o->items, true) ?: [];
    $total = round((float) $o->total, 2);
    $base = round($total / 1.18, 2);
    $fecha = $o->created_at;
    $pago = $o->pago_metodo ?: 'yape';

    DB::transaction(function () use ($cid, $ruc, $serie, $userId, $o, $items, $total, $base, $fecha, $pago, $numero, $n, &$creadas) {
        $saleId = DB::table('sales')->insertGetId([
            'company_id' => $cid, 'user_id' => $userId, 'cash_session_id' => null,
            'number' => $numero, 'document_type' => 'nota_venta', 'series' => 'NV01', 'correlative' => $n,
            'document_series_id' => $serie->id ?? null, 'company_ruc' => $ruc,
            'customer_name' => $o->nombre, 'customer_document' => $o->doc_cliente,
            'payment_method' => $pago, 'mixed_payments_json' => json_encode([['method' => $pago, 'amount' => $total, 'reference' => 'Tumisoft ' . $o->codigo]]),
            'base' => $base, 'igv' => round($total - $base, 2), 'total' => $total, 'gross_total' => $total, 'discount_total' => 0,
            'status' => 'emitido', 'sunat_status' => 'validado_local', 'greenter_mode' => 'beta',
            'dispatch_status' => 'entregado_mostrador', 'dispatch_method' => $o->modalidad === 'delivery' ? 'delivery' : 'recojo',
            'client_uuid' => 'tumisoft-' . $o->codigo,
            'created_at' => $fecha, 'updated_at' => $fecha,
        ]);
        foreach ($items as $it) {
            $q = (float) ($it['qty'] ?? 1); $pu = (float) ($it['precio'] ?? 0);
            DB::table('sale_items')->insert([
                'sale_id' => $saleId, 'company_id' => $cid, 'product_id' => ! empty($it['product_id']) ? (int) $it['product_id'] : null,
                'product_name' => (string) ($it['nombre'] ?? 'Producto'), 'qty' => $q, 'unit_price' => $pu, 'net_unit_price' => $pu,
                'total' => round($q * $pu, 2), 'gross_total' => round($q * $pu, 2), 'discount_amount' => 0,
                'created_at' => $fecha, 'updated_at' => $fecha,
            ]);
        }
        DB::table('wa_pedidos')->where('id', $o->id)->update(['sale_id' => $saleId]);
        $creadas++;
    });
}

// La serie NV01 sigue después del último número migrado (o del mayor ya emitido).
$mayor = (int) DB::table('sales')->where('company_id', $cid)->where('series', 'NV01')->max('correlative');
if ($serie) DB::table('document_series')->where('id', $serie->id)->update(['next_number' => max((int) $serie->next_number, $mayor + 1), 'updated_at' => now()]);

echo json_encode(['ventas_creadas' => $creadas, 'ya_existian' => $saltadas, 'siguiente_NV01' => $mayor + 1,
    'total_migrado' => (float) DB::table('sales')->where('company_id', $cid)->where('client_uuid', 'like', 'tumisoft-%')->sum('total')]) . "\n";
