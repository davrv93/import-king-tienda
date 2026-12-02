<?php

namespace App\Support\Botica;

/**
 * «Pedidos por cliente» — une en un solo pedido las órdenes del mismo cliente.
 *
 * Henrry (06-11-2026): en una preventa los clientes piden en distintos momentos
 * y cada pedido queda en su propia orden; para repartir la mercadería necesita
 * verlos como uno solo por cliente, del más grande al más pequeño.
 *
 * Esta clase es pura: recibe filas y devuelve arreglos, sin tocar la base. La
 * lectura vive en Api\PedidosClienteController. El reparto del stock («tengo» /
 * «falta») NO se calcula aquí: lo hace la pantalla, porque el dueño corrige a
 * mano cuánto le llegó y el resultado tiene que cambiar al instante.
 */
class PedidosCliente
{
    /** Pagadas que todavía no se entregaron: es lo que hay que repartir. */
    public const POR_ENTREGAR = ['pagado', 'en_camino', 'por_recoger'];
    /** Ya salieron: no consumen stock por repartir. */
    public const ENTREGADAS = ['entregado'];
    /** Esperan el pago: solo entran si se pide el alcance «todas». */
    public const POR_PAGAR = ['web', 'por_validar'];
    /** No llegaron a venta: nunca entran. */
    public const RECHAZADAS = ['rechazado', 'cancelado', 'vencido'];

    public const ALCANCES = ['por_entregar', 'pagadas', 'todas'];

    /**
     * Grupo de una orden: 'por_entregar' | 'entregada' | 'por_pagar' | null (no cuenta).
     * Los pasos del bot (armando, pago…) todavía no son un pedido: quedan fuera.
     */
    public static function grupo(?string $estado, $saleId): ?string
    {
        if (in_array($estado, self::RECHAZADAS, true)) return null;
        if (in_array($estado, self::ENTREGADAS, true)) return 'entregada';
        if ($saleId || in_array($estado, self::POR_ENTREGAR, true)) return 'por_entregar';
        if (in_array($estado, self::POR_PAGAR, true)) return 'por_pagar';
        return null;
    }

    /** ¿El grupo entra en el alcance pedido? */
    public static function entra(?string $grupo, string $alcance): bool
    {
        if ($grupo === null) return false;
        if ($alcance === 'todas') return true;
        if ($alcance === 'pagadas') return $grupo !== 'por_pagar';
        return $grupo === 'por_entregar';
    }

    /**
     * Une las órdenes por cliente.
     *
     * Mismo criterio que «Mismo cliente» de Órdenes (WaPedidoController::juntos):
     * manda el DNI/RUC; una orden sin documento hereda el del celular si ese
     * celular solo usó uno; sin documento, el celular; sin celular, el nombre.
     *
     * @param  iterable $ordenes   filas de wa_pedidos (objeto o arreglo) con id, numero, nombre,
     *                             doc_cliente, estado, items (JSON o arreglo), sale_id, created_at, codigo
     * @param  array    $productos [product_id => ['nombre' => ?, 'marca' => ?, 'stock' => ?]]
     * @return array{clientes: array, productos: array, resumen: array}
     */
    public static function consolidar(iterable $ordenes, array $productos = []): array
    {
        $filas = [];
        foreach ($ordenes as $o) $filas[] = (array) $o;

        $doc = fn (array $f) => preg_replace('/\D/', '', (string) ($f['doc_cliente'] ?? ''));
        $docsDelCelular = [];
        foreach ($filas as $f) {
            $num = trim((string) ($f['numero'] ?? ''));
            if ($doc($f) !== '' && $num !== '') $docsDelCelular[$num][$doc($f)] = true;
        }

        $clientes = [];
        $porProducto = [];
        foreach ($filas as $f) {
            $num = trim((string) ($f['numero'] ?? ''));
            $nombre = trim((string) ($f['nombre'] ?? ''));
            $d = $doc($f);
            if ($d === '' && $num !== '' && count($docsDelCelular[$num] ?? []) === 1) $d = (string) array_key_first($docsDelCelular[$num]);
            $clave = $d !== '' ? "dni:{$d}" : ($num !== '' ? "cel:{$num}" : ($nombre !== '' ? 'nom:' . mb_strtolower($nombre) : 'ord:' . ($f['id'] ?? '')));

            if (! isset($clientes[$clave])) {
                $clientes[$clave] = [
                    'clave' => $clave, 'dni' => $d !== '' ? $d : null, 'numero' => null, 'nombre' => null,
                    'ordenes' => 0, 'ids' => [], 'codigos' => [], 'estados' => [], 'primera' => null,
                    'total' => 0.0, 'unidades' => 0, 'lineas' => [],
                ];
            }
            $c = &$clientes[$clave];
            $c['ordenes']++;
            if (isset($f['id'])) $c['ids'][] = (int) $f['id'];
            if ($num !== '' && $c['numero'] === null) $c['numero'] = $num;
            if ($nombre !== '' && $c['nombre'] === null) $c['nombre'] = $nombre;
            $codigo = trim((string) ($f['codigo'] ?? ''));
            $c['codigos'][] = $codigo !== '' ? $codigo : '#' . ($f['id'] ?? '');
            $estado = (string) ($f['estado'] ?? '');
            $c['estados'][$estado] = ($c['estados'][$estado] ?? 0) + 1;
            $creada = (string) ($f['created_at'] ?? '');
            if ($creada !== '' && ($c['primera'] === null || $creada < $c['primera'])) $c['primera'] = $creada;

            $items = $f['items'] ?? [];
            if (is_string($items)) $items = json_decode($items, true) ?: [];
            foreach ((array) $items as $it) {
                $it = (array) $it;
                $qty = (int) ($it['qty'] ?? 0);
                if ($qty <= 0) continue;
                $pid = (int) ($it['product_id'] ?? 0);
                $nomItem = trim((string) ($it['nombre'] ?? ''));
                $k = $pid > 0 ? "p:{$pid}" : 'n:' . mb_strtolower($nomItem);
                $precio = (float) ($it['precio'] ?? 0);
                $sub = isset($it['subtotal']) ? (float) $it['subtotal'] : $precio * $qty;
                $ficha = $pid > 0 ? ($productos[$pid] ?? null) : null;

                if (! isset($c['lineas'][$k])) {
                    $c['lineas'][$k] = [
                        'clave' => $k, 'product_id' => $pid > 0 ? $pid : null,
                        'nombre' => ($ficha['nombre'] ?? null) ?: ($nomItem !== '' ? $nomItem : 'Sin nombre'),
                        'marca' => $ficha['marca'] ?? null,
                        'cantidad' => 0, 'subtotal' => 0.0,
                    ];
                }
                $c['lineas'][$k]['cantidad'] += $qty;
                $c['lineas'][$k]['subtotal'] += $sub;
                $c['unidades'] += $qty;
                $c['total'] += $sub;

                if (! isset($porProducto[$k])) {
                    $porProducto[$k] = [
                        'clave' => $k, 'product_id' => $pid > 0 ? $pid : null,
                        'nombre' => $c['lineas'][$k]['nombre'], 'marca' => $c['lineas'][$k]['marca'],
                        'stock' => isset($ficha['stock']) ? (int) floor((float) $ficha['stock']) : null,
                        'pedido' => 0,
                    ];
                }
                $porProducto[$k]['pedido'] += $qty;
            }
            unset($c);
        }

        $lista = [];
        foreach ($clientes as $c) {
            if (! $c['lineas']) continue; // órdenes sin ítems: no hay nada que repartir
            $lineas = [];
            foreach ($c['lineas'] as $l) {
                $l['subtotal'] = round($l['subtotal'], 2);
                $l['precio'] = $l['cantidad'] > 0 ? round($l['subtotal'] / $l['cantidad'], 2) : 0.0;
                $lineas[] = $l;
            }
            $c['lineas'] = $lineas;
            $c['total'] = round($c['total'], 2);
            $lista[] = $c;
        }
        // Del pedido más grande al más pequeño; a igual monto, más unidades y luego quien pidió primero.
        usort($lista, fn ($a, $b) => [$b['total'], $b['unidades'], (string) $a['primera']] <=> [$a['total'], $a['unidades'], (string) $b['primera']]);

        $prods = array_values($porProducto);
        usort($prods, fn ($a, $b) => [$b['pedido'], $a['nombre']] <=> [$a['pedido'], $b['nombre']]);

        return [
            'clientes' => $lista,
            'productos' => $prods,
            'resumen' => [
                'clientes' => count($lista),
                'ordenes' => array_sum(array_column($lista, 'ordenes')),
                'con_varias' => count(array_filter($lista, fn ($c) => $c['ordenes'] > 1)),
                'unidades' => array_sum(array_column($lista, 'unidades')),
                'total' => round(array_sum(array_column($lista, 'total')), 2),
            ],
        ];
    }
}
