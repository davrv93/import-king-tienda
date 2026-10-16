<?php
// Crea la cartera de CLIENTES a partir de las órdenes (migradas de Tumisoft y las nuevas de
// la tienda web): nombre, DNI/RUC, celular y correo tal como el cliente los escribió.
//
// - Un cliente por documento; sin documento, por celular.
// - Cuenta ventas reales (órdenes convertidas en venta) y suma lo gastado; guarda la última venta.
// - Enlaza cada venta con su cliente (sales.customer_id) para que Clientes y los reportes cuadren.
// - Origen «tienda web». No pisa clientes que ya existan: solo completa lo que les falte.
// Idempotente: se puede volver a correr cuando entren órdenes nuevas.
use Illuminate\Support\Facades\DB;

$cid = (int) DB::table('companies')->where('slug', 'import-king')->value('id');
$ordenes = DB::table('wa_pedidos')->where('company_id', $cid)->whereNotNull('nombre')->orderBy('created_at')->get();

$tituloNombre = function (string $s): string {
    $s = trim(preg_replace('/\s+/', ' ', $s));
    // «JOSE ARCE» / «Julio enrique ramirez vasquez» → «Jose Arce» / «Julio Enrique Ramirez Vasquez»
    return mb_convert_case(mb_strtolower($s), MB_CASE_TITLE, 'UTF-8');
};

$grupos = [];
foreach ($ordenes as $o) {
    $doc = preg_replace('/\D/', '', (string) ($o->doc_cliente ?? ''));
    $tel = preg_replace('/\D/', '', (string) ($o->numero ?? ''));
    if (strlen($tel) === 11 && str_starts_with($tel, '51')) $tel = substr($tel, 2);
    $clave = $doc !== '' ? "doc:{$doc}" : ($tel !== '' ? "tel:{$tel}" : null);
    if (! $clave) continue;
    $g = $grupos[$clave] ?? ['doc' => $doc, 'tel' => $tel, 'nombre' => '', 'email' => '', 'ventas' => [], 'primera' => $o->created_at];
    // El nombre más completo que haya escrito (el más largo).
    $n = $tituloNombre((string) $o->nombre);
    if (mb_strlen($n) > mb_strlen($g['nombre'])) $g['nombre'] = $n;
    if (! $g['email'] && ! empty($o->email)) $g['email'] = strtolower(trim((string) $o->email));
    if (! $g['tel'] && $tel) $g['tel'] = $tel;
    if (! empty($o->sale_id)) $g['ventas'][] = (int) $o->sale_id;
    $grupos[$clave] = $g;
}

$creados = 0; $actualizados = 0; $enlazadas = 0;
foreach ($grupos as $g) {
    $docTipo = strlen($g['doc']) === 11 ? 'RUC' : (strlen($g['doc']) === 8 ? 'DNI' : null);
    $q = DB::table('customers')->where('company_id', $cid);
    $existente = $g['doc'] !== ''
        ? (clone $q)->where('customer_document', $g['doc'])->first()
        : (clone $q)->where('phone', $g['tel'])->first();

    $ventas = $g['ventas'] ? DB::table('sales')->where('company_id', $cid)->whereIn('id', $g['ventas'])
        ->get(['id', 'total', 'created_at']) : collect();
    $ultima = $ventas->sortByDesc('created_at')->first();
    $datos = [
        'sales_count' => $ventas->count(),
        'total_spent' => round((float) $ventas->sum('total'), 2),
        'last_sale_id' => $ultima->id ?? null,
        'last_sale_at' => $ultima->created_at ?? null,
        'updated_at' => now(),
    ];

    if ($existente) {
        $completa = array_filter([
            'customer_name' => $existente->customer_name ?: $g['nombre'],
            'document_type' => $existente->document_type ?: $docTipo,
            'phone' => $existente->phone ?: $g['tel'],
            'email' => $existente->email ?: ($g['email'] ?: null),
        ], fn ($v) => $v !== null && $v !== '');
        DB::table('customers')->where('id', $existente->id)->update($completa + $datos);
        $id = (int) $existente->id; $actualizados++;
    } else {
        $id = DB::table('customers')->insertGetId([
            'company_id' => $cid, 'customer_name' => $g['nombre'] ?: 'Cliente',
            'document_type' => $docTipo, 'customer_document' => $g['doc'] ?: null,
            'phone' => $g['tel'] ?: null, 'email' => $g['email'] ?: null,
            'source' => 'tienda_web', 'status' => 'activo',
            'notes' => 'Creado desde las órdenes de la tienda web (incluye las migradas de Tumisoft).',
            'created_at' => $g['primera'], ] + $datos);
        $creados++;
    }
    if ($g['ventas']) $enlazadas += DB::table('sales')->where('company_id', $cid)->whereIn('id', $g['ventas'])->update(['customer_id' => $id]);
}

echo json_encode(['clientes_creados' => $creados, 'actualizados' => $actualizados, 'ventas_enlazadas' => $enlazadas,
    'total_clientes' => DB::table('customers')->where('company_id', $cid)->count()]) . "\n";
