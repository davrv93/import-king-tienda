<?php
/**
 * Pedidos por cliente — casos de la unión de órdenes (clase pura, sin base de datos).
 *
 *   php laravel/tests/manual/pedidos_cliente_casos.php
 */
require __DIR__ . '/../../app/Support/Botica/PedidosCliente.php';

use App\Support\Botica\PedidosCliente as PC;

$ok = 0; $mal = 0;
function caso(string $nombre, bool $cond): void
{
    global $ok, $mal;
    if ($cond) { $ok++; echo "  ✓ {$nombre}\n"; } else { $mal++; echo "  ✗ {$nombre}\n"; }
}
$item = fn ($pid, $nombre, $qty, $precio) => ['product_id' => $pid, 'nombre' => $nombre, 'qty' => $qty, 'precio' => $precio, 'subtotal' => $qty * $precio];

echo "Grupos y alcance\n";
caso('pagado sin entregar es por_entregar', PC::grupo('pagado', null) === 'por_entregar');
caso('por_recoger y en_camino también', PC::grupo('por_recoger', null) === 'por_entregar' && PC::grupo('en_camino', null) === 'por_entregar');
caso('con venta creada cuenta como pagada aunque el estado sea otro', PC::grupo('por_validar', 55) === 'por_entregar');
caso('entregado es entregada, tenga o no venta', PC::grupo('entregado', 55) === 'entregada');
caso('web y por_validar esperan el pago', PC::grupo('web', null) === 'por_pagar' && PC::grupo('por_validar', null) === 'por_pagar');
caso('rechazado, cancelado y vencido no cuentan ni con venta', PC::grupo('rechazado', 9) === null && PC::grupo('cancelado', null) === null && PC::grupo('vencido', null) === null);
caso('los pasos del bot todavía no son pedido', PC::grupo('armando', null) === null && PC::grupo('pago', null) === null);
caso('alcance por_entregar solo deja las pagadas sin entregar', PC::entra('por_entregar', 'por_entregar') && ! PC::entra('entregada', 'por_entregar') && ! PC::entra('por_pagar', 'por_entregar'));
caso('alcance pagadas suma las entregadas', PC::entra('entregada', 'pagadas') && ! PC::entra('por_pagar', 'pagadas'));
caso('alcance todas suma las por pagar y nunca lo que no cuenta', PC::entra('por_pagar', 'todas') && ! PC::entra(null, 'todas'));

echo "Unión por cliente\n";
$ordenes = [
    // Mismo celular, dos momentos: debe quedar un solo pedido con el Ice sumado.
    ['id' => 1, 'codigo' => 'OV01-1', 'numero' => '51943537128', 'nombre' => 'Ana', 'doc_cliente' => null, 'estado' => 'pagado', 'sale_id' => 1, 'created_at' => '2026-11-02 10:00:00',
        'items' => json_encode([$item(10, 'hawas ice', 2, 102), $item(11, 'hawas diva', 1, 97)])],
    ['id' => 2, 'codigo' => 'OV01-2', 'numero' => '51943537128', 'nombre' => 'Ana', 'doc_cliente' => null, 'estado' => 'pagado', 'sale_id' => 2, 'created_at' => '2026-11-04 18:00:00',
        'items' => json_encode([$item(10, 'hawas ice', 3, 102)])],
    // Mismo DNI desde dos celulares: manda el documento.
    ['id' => 3, 'codigo' => 'OV01-3', 'numero' => '51900000001', 'nombre' => 'Beto', 'doc_cliente' => '12345678', 'estado' => 'pagado', 'sale_id' => 3, 'created_at' => '2026-11-01 09:00:00',
        'items' => json_encode([$item(10, 'hawas ice', 1, 102)])],
    ['id' => 4, 'codigo' => 'OV01-4', 'numero' => '51900000002', 'nombre' => 'Beto P.', 'doc_cliente' => '12.345.678', 'estado' => 'por_recoger', 'sale_id' => null, 'created_at' => '2026-11-03 09:00:00',
        'items' => [$item(12, 'malachite', 4, 95)]],
    // Sin documento pero su celular solo usó uno: hereda el DNI de Beto.
    ['id' => 5, 'codigo' => 'OV01-5', 'numero' => '51900000001', 'nombre' => 'Beto', 'doc_cliente' => '', 'estado' => 'pagado', 'sale_id' => 5, 'created_at' => '2026-11-05 09:00:00',
        'items' => json_encode([$item(11, 'hawas diva', 2, 97)])],
    // Solo con nombre (sin celular ni documento): se une por nombre, sin importar mayúsculas.
    ['id' => 6, 'codigo' => '', 'numero' => '', 'nombre' => 'KronosMC11', 'doc_cliente' => null, 'estado' => 'pagado', 'sale_id' => 6, 'created_at' => '2026-11-02 12:00:00',
        'items' => json_encode([$item(0, 'Perfume sin ficha', 1, 50)])],
    ['id' => 7, 'codigo' => '', 'numero' => '', 'nombre' => 'kronosmc11', 'doc_cliente' => null, 'estado' => 'pagado', 'sale_id' => 7, 'created_at' => '2026-11-02 13:00:00',
        'items' => json_encode([$item(0, 'perfume sin ficha', 2, 50), ['product_id' => 10, 'nombre' => 'hawas ice', 'qty' => 0, 'precio' => 102]])],
    // Orden sin ítems: no hay nada que repartir, no debe aparecer.
    ['id' => 8, 'codigo' => 'OV01-8', 'numero' => '51911111111', 'nombre' => 'Vacío', 'doc_cliente' => null, 'estado' => 'pagado', 'sale_id' => 8, 'created_at' => '2026-11-02 12:00:00', 'items' => null],
];
$productos = [10 => ['nombre' => 'Hawas Ice', 'marca' => 'Rasasi', 'stock' => '4.000'], 11 => ['nombre' => 'Hawas Diva', 'marca' => 'Rasasi', 'stock' => 0], 12 => ['nombre' => 'Malachite', 'marca' => 'Rasasi', 'stock' => 25]];
$r = PC::consolidar($ordenes, $productos);
$por = []; foreach ($r['clientes'] as $c) $por[$c['clave']] = $c;

caso('quedan 3 clientes (la orden vacía no aparece)', count($r['clientes']) === 3 && ! isset($por['cel:51911111111']));
$ana = $por['cel:51943537128'] ?? null;
caso('las dos órdenes de Ana son un solo pedido', $ana && $ana['ordenes'] === 2 && $ana['codigos'] === ['OV01-1', 'OV01-2']);
$ice = $ana ? array_values(array_filter($ana['lineas'], fn ($l) => $l['product_id'] === 10))[0] : null;
caso('el Ice de Ana se suma: 2 + 3 = 5 a S/ 102', $ice && $ice['cantidad'] === 5 && $ice['subtotal'] === 510.0 && $ice['precio'] === 102.0);
caso('Ana: 6 unidades y S/ 607', $ana && $ana['unidades'] === 6 && $ana['total'] === 607.0);
caso('el nombre del perfume sale de la ficha, no de lo que escribió el bot', $ice && $ice['nombre'] === 'Hawas Ice' && $ice['marca'] === 'Rasasi');
$beto = $por['dni:12345678'] ?? null;
caso('Beto une tres órdenes: dos celulares con el mismo DNI y una sin DNI que lo hereda', $beto && $beto['ordenes'] === 3 && $beto['dni'] === '12345678');
caso('Beto: 7 unidades y S/ 676; su primera orden es la del 1 de noviembre', $beto && $beto['unidades'] === 7 && $beto['total'] === 676.0 && $beto['primera'] === '2026-11-01 09:00:00');
$kro = $por['nom:kronosmc11'] ?? null;
caso('sin celular ni DNI se une por nombre', $kro && $kro['ordenes'] === 2 && $kro['unidades'] === 3);
caso('el ítem sin ficha se une por nombre y el de cantidad 0 se omite', $kro && count($kro['lineas']) === 1 && $kro['lineas'][0]['product_id'] === null && $kro['lineas'][0]['cantidad'] === 3);
caso('una orden sin código se cita por su id', $kro && $kro['codigos'] === ['#6', '#7']);
caso('van del pedido más grande al más pequeño', array_column($r['clientes'], 'total') === [676.0, 607.0, 150.0]);
$pp = []; foreach ($r['productos'] as $p) $pp[$p['clave']] = $p;
caso('por perfume: Ice 6 pedidas con stock 4; Diva 3 con stock 0; Malachite 4 con stock 25', ($pp['p:10']['pedido'] ?? 0) === 6 && $pp['p:10']['stock'] === 4 && $pp['p:11']['pedido'] === 3 && $pp['p:11']['stock'] === 0 && $pp['p:12']['stock'] === 25);
caso('un perfume sin ficha no tiene stock (null), no un cero inventado', array_key_exists('n:perfume sin ficha', $pp) && $pp['n:perfume sin ficha']['stock'] === null);
caso('resumen: 3 clientes, 7 órdenes, 3 con más de una, 16 unidades, S/ 1433', $r['resumen'] === ['clientes' => 3, 'ordenes' => 7, 'con_varias' => 3, 'unidades' => 16, 'total' => 1433.0]);
caso('sin órdenes devuelve listas vacías y ceros', PC::consolidar([])['resumen'] === ['clientes' => 0, 'ordenes' => 0, 'con_varias' => 0, 'unidades' => 0, 'total' => 0.0]);

echo "\n{$ok} bien, {$mal} mal\n";
exit($mal ? 1 : 0);
