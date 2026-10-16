<?php
// Pasa por la IA (LectorVoucher) los vouchers de pedidos web que aún no tienen lectura.
// En los migrados de Tumisoft borra antes la «lectura» que la migración copió del monto
// del pedido (no era una lectura: era el total) para que solo quede lo que diga la IA.
use Illuminate\Support\Facades\DB;
use App\Support\Botica\LectorVoucher;

$cid = (int) DB::table('companies')->where('slug', 'import-king')->value('id');
DB::table('wa_pedidos')->where('company_id', $cid)->where('nota', 'like', '%migrado de Tumisoft%')
    ->whereNull('voucher_valido')->update(['yape_monto' => null, 'yape_nombre' => null, 'yape_fecha' => null]);
$ids = DB::table('wa_pedidos')->where('company_id', $cid)->whereNotNull('yape_ruta')->whereNull('voucher_valido')->orderBy('id')->pluck('id');
$si = 0; $no = 0; $falla = 0;
foreach ($ids as $id) {
    $l = LectorVoucher::revisarPedido((int) $id);
    if (! $l) { $falla++; continue; }
    $l['es_pago'] ? $si++ : $no++;
    usleep(400000);
}
echo json_encode(['revisados' => count($ids), 'son_pago' => $si, 'no_son_pago' => $no, 'sin_respuesta' => $falla]) . "\n";
