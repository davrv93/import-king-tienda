<?php

namespace App\Domain\Inventario;

use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Motor de cálculos financieros de los lotes. ÚNICO lugar con las fórmulas:
 * el frontend solo muestra lo que devuelve este servicio.
 *
 * Fuentes (todas ya existentes salvo las tablas lote_*):
 *   capas         product_lots (cantidad ingresada, disponible, costo, precio esperado)
 *   ventas        sale_items de ventas no anuladas, con su unit_cost PEPS
 *   cobros        sales.total menos el saldo pendiente de accounts_receivable
 *   devoluciones  sale_credit_note_items (las anulaciones y devoluciones totales
 *                 cambian el estado de la venta y la excluyen entera)
 *   ajustes       lote_ajustes (mermas, correcciones, devoluciones al proveedor)
 *   gastos        lote_gastos
 *   metas         lote_metas (versión 1 = la original, nunca se pisa)
 *
 * Todo se calcula en céntimos enteros (Dinero) y cantidades enteras.
 *
 * Gastos de adquisición (flete, courier, aduana): entran en la inversión y se
 * IMPUTAN por unidad que sale del lote (vendida, mermada o devuelta). El costo
 * PEPS de cada capa no se reescribe; la parte de gasto de las unidades que aún
 * quedan resta de la ganancia potencial. Así un lote recién comprado no aparece
 * «en pérdida» y, al agotarse, el gasto se descontó entero y una sola vez.
 */
final class LoteFinanzas
{
    /** Claves de capa que se suman al agrupar por perfume, lote o empresa. */
    private const SUMABLES = [
        'unidades_iniciales', 'unidades_adicionales', 'unidades_ingresadas', 'vendidas', 'devueltas',
        'merma_qty', 'corr_mas_qty', 'corr_menos_qty', 'dev_prov_qty', 'stock', 'stock_esperado',
        'inversion_inicial', 'inversion_adicional', 'ventas_brutas', 'descuentos', 'ventas_netas_previas',
        'devoluciones', 'ventas_netas', 'costo_vendido', 'cobrado', 'merma_costo', 'merma_venta_perdida',
        'corr_mas_costo', 'corr_menos_costo', 'dev_prov_costo', 'valor_restante', 'venta_pendiente',
        'venta_total_esperada',
    ];

    /** Claves en céntimos (se presentan en soles). */
    private const DINERO = [
        'inversion_inicial', 'inversion_adicional', 'ventas_brutas', 'descuentos', 'ventas_netas_previas',
        'devoluciones', 'ventas_netas', 'costo_vendido', 'cobrado', 'merma_costo', 'merma_venta_perdida',
        'corr_mas_costo', 'corr_menos_costo', 'dev_prov_costo', 'valor_restante', 'venta_pendiente',
        'costo_unitario', 'precio_esperado', 'inversion_total', 'ganancia_actual', 'ganancia_pendiente',
        'gastos_adquisicion', 'gastos_operativos', 'gastos_total', 'capital_total', 'ganancia_bruta',
        'perdidas_ajustes', 'ganancia_neta', 'ganancia_potencial', 'ganancia_final_proyectada',
        'cobrado_neto', 'por_cobrar', 'cobros_disponibles', 'capital_recuperado', 'capital_pendiente',
        'ganancia_esperada', 'ganancia_esperada_original', 'ganancia_faltante', 'diferencia_meta',
        'diferencia_meta_original', 'venta_esperada', 'inversion_esperada', 'impacto_merma',
        'venta_total_esperada', 'ganancia_total_esperada', 'gastos_adq_imputados', 'gastos_adq_pendientes',
    ];

    /**
     * Cifras de varios lotes en un número fijo de consultas (sin N+1).
     *
     * @param  Collection  $lotes  filas de lotes_ingreso (ya filtradas por empresa)
     * @return array<int, array{metricas: array, items: array, capas: array, raw: array}>
     */
    public static function paraLotes(Collection $lotes): array
    {
        $ids = $lotes->pluck('id')->map(fn ($v) => (int) $v)->all();
        if (! $ids) {
            return [];
        }
        $capas = self::capas($ids);
        $capaIds = $capas->pluck('id')->map(fn ($v) => (int) $v)->all();
        $ventas = self::ventasPorCapa($capaIds);
        $nc = self::notasCreditoPorCapa($capaIds);
        $ajustes = self::ajustesPorCapa($ids);
        $gastos = self::gastosPorLote($ids);
        $metas = self::metasPorLote($ids);

        $porLote = [];
        foreach ($ids as $id) {
            $porLote[$id] = ['capas' => [], 'items' => []];
        }
        foreach ($capas as $c) {
            $raw = self::capaRaw($c, $ventas[$c->id] ?? null, $nc[$c->id] ?? null, $ajustes[$c->id] ?? []);
            $porLote[(int) $c->lote_ingreso_id]['capas'][] = $raw;
        }

        $out = [];
        foreach ($lotes as $l) {
            $id = (int) $l->id;
            $capasLote = $porLote[$id]['capas'];
            $t = self::sumar($capasLote);
            $m = self::metricasLote($t, $gastos[$id] ?? ['adq' => 0, 'op' => 0], $metas[$id] ?? [], $l);
            $out[$id] = [
                'raw' => $t + ['_gastos' => ($gastos[$id] ?? ['adq' => 0, 'op' => 0]) + ['imputados' => $m['gastos_adq_imputados']], '_metas' => $metas[$id] ?? []],
                'metricas' => self::presentar($m),
                'items' => array_map([self::class, 'presentar'], self::items($capasLote)),
                'capas' => array_map([self::class, 'presentar'], $capasLote),
            ];
        }

        return $out;
    }

    /** Resumen general (dashboard): suma los lotes y aplica las MISMAS fórmulas. */
    public static function resumen(array $calculados, Collection $lotes): array
    {
        $t = array_fill_keys(self::SUMABLES, 0);
        $gastos = ['adq' => 0, 'op' => 0, 'imputados' => 0];
        $metaOriginal = 0; $metaVigente = 0; $hayMeta = false;
        foreach ($lotes as $l) {
            $c = $calculados[(int) $l->id] ?? null;
            if (! $c || $l->estado === 'pendiente') {
                continue;                                   // un borrador aún no es inversión
            }
            foreach (self::SUMABLES as $k) {
                $t[$k] += (int) ($c['raw'][$k] ?? 0);
            }
            $gastos['adq'] += $c['raw']['_gastos']['adq'];
            $gastos['op'] += $c['raw']['_gastos']['op'];
            // La imputación es por lote (cada uno con su proporción vendida): se suma, no se recalcula.
            $gastos['imputados'] += (int) ($c['raw']['_gastos']['imputados'] ?? 0);
            $mt = $c['raw']['_metas'];
            if ($mt) {
                $hayMeta = true;
                $metaOriginal += (int) ($mt['original']['ganancia'] ?? 0);
                $metaVigente += (int) ($mt['vigente']['ganancia'] ?? 0);
            }
        }
        $metas = $hayMeta ? [
            'original' => ['ganancia' => $metaOriginal, 'version' => 1],
            'vigente' => ['ganancia' => $metaVigente, 'version' => null],
        ] : [];
        $m = self::metricasLote($t, $gastos, $metas, null);
        $m['lotes_activos'] = $lotes->filter(fn ($l) => self::estadoEfectivo($l, $calculados[(int) $l->id]['raw']['stock'] ?? 0) === 'activo')->count();
        $m['lotes_agotados'] = $lotes->filter(fn ($l) => self::estadoEfectivo($l, $calculados[(int) $l->id]['raw']['stock'] ?? 0) === 'agotado')->count();
        $m['lotes_pendientes'] = $lotes->where('estado', 'pendiente')->count();
        $m['lotes_cerrados'] = $lotes->where('estado', 'cerrado')->count();

        return self::presentar($m);
    }

    /** pendiente | activo | agotado | cerrado. «Agotado» se deduce del stock: una devolución lo revive. */
    public static function estadoEfectivo(object $lote, int $stock): string
    {
        if (in_array($lote->estado, ['pendiente', 'cerrado'], true)) {
            return $lote->estado;
        }

        return $stock > 0 ? 'activo' : 'agotado';
    }

    /**
     * Fotografía de la proyección a partir de las capas (meta). Al confirmar el
     * lote es la versión 1; una versión nueva parte de lo real más lo pendiente.
     *
     * @return array{inversion: int, unidades: int, venta: int, ganancia: int, margen: float, detalle: array}
     */
    public static function proyeccion(int $loteId, bool $desdeReal = false): array
    {
        $lote = DB::table('lotes_ingreso')->where('id', $loteId)->first();
        $calc = self::paraLotes(collect([$lote]))[$loteId] ?? null;
        $raw = $calc['raw'] ?? array_fill_keys(self::SUMABLES, 0);
        $gAdq = (int) ($raw['_gastos']['adq'] ?? 0);
        $gOp = (int) ($raw['_gastos']['op'] ?? 0);
        $detalle = [];
        $inversion = $gAdq; $venta = 0; $unidades = 0;
        foreach (self::capas([$loteId]) as $c) {
            $q = Dinero::q($c->qty);
            $cost = Dinero::c($c->cost);
            $precio = Dinero::c($c->precio_esperado ?? $c->precio_producto);
            $detalle[] = ['capa_id' => (int) $c->id, 'product_id' => (int) $c->product_id, 'producto' => $c->producto,
                'cantidad' => $q, 'costo' => Dinero::s($cost), 'precio' => Dinero::s($precio)];
            $inversion += $q * $cost;
            $venta += $q * $precio;
            $unidades += $q;
        }
        if ($desdeReal) {
            // Lo ya vendido a su precio real + lo que queda a su precio esperado.
            $m = self::metricasLote($raw, ['adq' => $gAdq, 'op' => $gOp], [], $lote);
            $venta = $raw['ventas_netas'] + $raw['venta_pendiente'];
            $inversion = $m['capital_total'] + $gOp;
            $ganancia = $m['ganancia_final_proyectada'];
        } else {
            $ganancia = $venta - $inversion;
        }

        return [
            'inversion' => $inversion,
            'unidades' => $unidades,
            'venta' => $venta,
            'ganancia' => $ganancia,
            'margen' => Dinero::pct($ganancia, $venta) ?? 0.0,
            'detalle' => $detalle,
        ];
    }

    /** Historial cronológico del lote: el kardex de sus capas + gastos + metas. */
    public static function movimientos(int $loteId, int $limite = 500): array
    {
        $capaIds = DB::table('product_lots')->where('lote_ingreso_id', $loteId)->pluck('id')->all();
        $filas = [];
        if ($capaIds && Schema::hasTable('inventory_movements')) {
            $mov = DB::table('inventory_movements as m')
                ->join('product_lots as pl', 'pl.id', '=', 'm.product_lot_id')
                ->leftJoin('products as p', 'p.id', '=', 'm.product_id')
                ->leftJoin('users as u', 'u.id', '=', 'm.user_id')
                ->leftJoin('sales as s', function ($j) {
                    $j->on('s.id', '=', 'm.source_id')->whereIn('m.source_type', ['sale', 'sale_cancel', 'sale_return']);
                })
                ->whereIn('m.product_lot_id', $capaIds)
                ->orderBy('m.created_at')->orderBy('m.id')
                ->limit($limite)
                ->get(['m.id', 'm.type', 'm.qty', 'm.unit_cost', 'm.unit_price', 'm.source_type', 'm.source_id',
                    'm.notes', 'm.created_at', 'p.name as producto', 'pl.lot as capa', 'u.name as usuario', 's.number as venta']);
            foreach ($mov as $r) {
                $q = (float) $r->qty;
                $esVenta = in_array($r->type, ['salida_venta', 'devolucion_anulacion_venta', 'devolucion_cliente', 'nota_credito_devolucion'], true);
                $unit = $esVenta && (float) $r->unit_price > 0 ? Dinero::c($r->unit_price) : Dinero::c($r->unit_cost);
                $filas[] = [
                    'id' => 'm' . $r->id,
                    'fecha' => (string) $r->created_at,
                    'tipo' => self::tipoMovimiento($r->type),
                    'tipo_codigo' => $r->type,
                    'producto' => $r->producto,
                    'capa' => $r->capa,
                    'cantidad' => $q,
                    'importe' => Dinero::s((int) round(abs($q)) * $unit),
                    'responsable' => $r->usuario,
                    'motivo' => $r->notes,
                    'documento' => $r->venta,
                ];
            }
        }
        foreach (DB::table('lote_gastos as g')->leftJoin('users as u', 'u.id', '=', 'g.user_id')
            ->where('g.lote_ingreso_id', $loteId)->get(['g.*', 'u.name as usuario']) as $g) {
            $filas[] = [
                'id' => 'g' . $g->id,
                'fecha' => (string) $g->created_at,
                'tipo' => $g->anulado_at ? 'Gasto anulado' : ($g->de_adquisicion ? 'Gasto de adquisición' : 'Gasto operativo'),
                'tipo_codigo' => $g->anulado_at ? 'gasto_anulado' : 'gasto',
                'producto' => null,
                'capa' => null,
                'cantidad' => null,
                'importe' => Dinero::s(Dinero::c($g->monto)),
                'responsable' => $g->user_name ?: $g->usuario,
                'motivo' => trim(ucfirst($g->tipo) . ($g->descripcion ? ' · ' . $g->descripcion : '') . ($g->anulado_at ? ' · anulado: ' . $g->motivo_anulacion : '')),
                'documento' => null,
            ];
        }
        foreach (DB::table('lote_metas')->where('lote_ingreso_id', $loteId)->get() as $mt) {
            $filas[] = [
                'id' => 't' . $mt->id,
                'fecha' => (string) $mt->created_at,
                'tipo' => $mt->version == 1 ? 'Meta original' : 'Nueva proyección v' . $mt->version,
                'tipo_codigo' => 'meta',
                'producto' => null, 'capa' => null, 'cantidad' => null,
                'importe' => Dinero::s(Dinero::c($mt->ganancia_esperada)),
                'responsable' => null,
                'motivo' => $mt->nota,
                'documento' => null,
            ];
        }
        usort($filas, fn ($a, $b) => strcmp($a['fecha'], $b['fecha']));

        return $filas;
    }

    /** Kardex valorizado PEPS de un perfume: entradas, salidas y saldo por capa. */
    public static function kardexProducto(int $companyId, int $productId): array
    {
        $capas = DB::table('product_lots as pl')
            ->leftJoin('lotes_ingreso as li', 'li.id', '=', 'pl.lote_ingreso_id')
            ->where('pl.product_id', $productId)
            ->whereExists(fn ($q) => $q->select(DB::raw(1))->from('products as p')->whereColumn('p.id', 'pl.product_id')->where('p.company_id', $companyId))
            ->orderByRaw(MotorPeps::ORDEN)
            ->get(['pl.id', 'pl.lot', 'pl.cost', 'pl.qty', 'pl.qty_available', 'pl.ingresado_at', 'pl.created_at', 'li.codigo as lote']);
        $costoDe = [];
        foreach ($capas as $c) {
            $costoDe[(int) $c->id] = Dinero::c($c->cost);
        }
        $filas = [];
        if ($capas->isNotEmpty() && Schema::hasTable('inventory_movements')) {
            $saldoQ = 0; $saldoV = 0;
            $mov = DB::table('inventory_movements as m')
                ->leftJoin('sales as s', function ($j) {
                    $j->on('s.id', '=', 'm.source_id')->whereIn('m.source_type', ['sale', 'sale_cancel', 'sale_return']);
                })
                ->whereIn('m.product_lot_id', array_keys($costoDe))
                ->orderBy('m.created_at')->orderBy('m.id')
                ->get(['m.id', 'm.type', 'm.qty', 'm.product_lot_id', 'm.unit_cost', 'm.notes', 'm.created_at', 's.number as venta']);
            $lotDe = $capas->keyBy('id');
            foreach ($mov as $r) {
                $q = (int) round((float) $r->qty);
                $unit = $costoDe[(int) $r->product_lot_id] ?? Dinero::c($r->unit_cost);
                $saldoQ += $q;
                $saldoV += $q * $unit;
                $filas[] = [
                    'fecha' => (string) $r->created_at,
                    'documento' => $r->venta,
                    'operacion' => self::tipoMovimiento($r->type),
                    'capa' => optional($lotDe->get($r->product_lot_id))->lot,
                    'lote' => optional($lotDe->get($r->product_lot_id))->lote,
                    'entrada_cantidad' => $q > 0 ? $q : null,
                    'entrada_costo_unitario' => $q > 0 ? Dinero::s($unit) : null,
                    'entrada_costo_total' => $q > 0 ? Dinero::s($q * $unit) : null,
                    'salida_cantidad' => $q < 0 ? -$q : null,
                    'salida_costo_unitario' => $q < 0 ? Dinero::s($unit) : null,
                    'salida_costo_total' => $q < 0 ? Dinero::s(-$q * $unit) : null,
                    'saldo_cantidad' => $saldoQ,
                    'saldo_costo_total' => Dinero::s($saldoV),
                    'motivo' => $r->notes,
                ];
            }
        }

        return [
            'capas' => $capas->map(fn ($c) => [
                'id' => (int) $c->id, 'lote' => $c->lote, 'capa' => $c->lot, 'ingresado_at' => $c->ingresado_at ?? $c->created_at,
                'costo_unitario' => Dinero::s(Dinero::c($c->cost)), 'ingresado' => Dinero::q($c->qty), 'disponible' => Dinero::q($c->qty_available),
            ])->values()->all(),
            'movimientos' => $filas,
        ];
    }

    // ── Cálculo ─────────────────────────────────────────────────────────────

    private static function capaRaw(object $c, ?object $v, ?object $n, array $a): array
    {
        $ing = Dinero::q($c->qty);
        $cost = Dinero::c($c->cost);
        $precio = Dinero::c($c->precio_esperado ?? $c->precio_producto);
        $adicional = ($c->origen ?? '') === 'adicional';
        $stock = Dinero::q($c->qty_available);
        $vendidasBrutas = Dinero::q($v->qty ?? 0);
        $devueltas = Dinero::q($n->qty ?? 0);
        $aj = fn (string $tipo, string $campo) => isset($a[$tipo]) ? ($campo === 'qty' ? Dinero::q($a[$tipo]->qty) : Dinero::c($a[$tipo]->{$campo})) : 0;

        $r = [
            'id' => (int) $c->id,
            'lote_ingreso_id' => (int) $c->lote_ingreso_id,
            'product_id' => (int) $c->product_id,
            'producto' => $c->producto,
            'sku' => $c->barcode ?: ('P-' . $c->product_id),
            'capa' => $c->lot,
            'origen' => $c->origen ?: 'inicial',
            'ingresado_at' => $c->ingresado_at ?? null,
            'costo_unitario' => $cost,
            'precio_esperado' => $precio,
            'unidades_iniciales' => $adicional ? 0 : $ing,
            'unidades_adicionales' => $adicional ? $ing : 0,
            'unidades_ingresadas' => $ing,
            'vendidas' => $vendidasBrutas - $devueltas,
            'devueltas' => $devueltas,
            'merma_qty' => $aj('merma', 'qty'),
            'corr_mas_qty' => $aj('correccion_mas', 'qty'),
            'corr_menos_qty' => $aj('correccion_menos', 'qty'),
            'dev_prov_qty' => $aj('devolucion_proveedor', 'qty'),
            'stock' => $stock,
            'inversion_inicial' => $adicional ? 0 : $ing * $cost,
            'inversion_adicional' => $adicional ? $ing * $cost : 0,
            'ventas_brutas' => Dinero::c($v->bruto ?? 0),
            'descuentos' => Dinero::c($v->descuento ?? 0),
            'ventas_netas_previas' => Dinero::c($v->neto ?? 0),
            'devoluciones' => Dinero::c($n->monto ?? 0),
            'ventas_netas' => Dinero::c($v->neto ?? 0) - Dinero::c($n->monto ?? 0),
            'costo_vendido' => Dinero::c($v->costo ?? 0) - Dinero::c($n->costo ?? 0),
            'cobrado' => Dinero::c($v->cobrado ?? 0),
            'merma_costo' => $aj('merma', 'costo'),
            'merma_venta_perdida' => $aj('merma', 'venta'),
            'corr_mas_costo' => $aj('correccion_mas', 'costo'),
            'corr_menos_costo' => $aj('correccion_menos', 'costo'),
            'dev_prov_costo' => $aj('devolucion_proveedor', 'costo'),
            'valor_restante' => $stock * $cost,
            'venta_pendiente' => $stock * $precio,
            'venta_total_esperada' => $ing * $precio,
        ];
        // Stock que debería haber según los movimientos. Si no coincide con el
        // disponible guardado, alguien movió la capa por fuera de este módulo.
        $r['stock_esperado'] = $ing + $r['corr_mas_qty'] - $r['corr_menos_qty'] - $r['merma_qty'] - $r['dev_prov_qty'] - $r['vendidas'];
        $r['diferencia_conciliacion'] = $stock - $r['stock_esperado'];

        return $r;
    }

    private static function sumar(array $filas): array
    {
        $t = array_fill_keys(self::SUMABLES, 0);
        foreach ($filas as $f) {
            foreach (self::SUMABLES as $k) {
                $t[$k] += (int) ($f[$k] ?? 0);
            }
        }

        return $t;
    }

    /** Agrupa las capas de un lote por perfume (el «ítem» que ve Henrry). */
    private static function items(array $capas): array
    {
        $grupos = [];
        foreach ($capas as $c) {
            $grupos[$c['product_id']][] = $c;
        }
        $items = [];
        foreach ($grupos as $productId => $cs) {
            $t = self::sumar($cs);
            // Costo que tomará la próxima venta: la capa más antigua con stock.
            $conStock = array_values(array_filter($cs, fn ($c) => $c['stock'] > 0));
            $siguiente = $conStock[0] ?? end($cs);
            $ultima = end($cs);
            $items[] = $t + [
                'product_id' => $productId,
                'producto' => $cs[0]['producto'],
                'sku' => $cs[0]['sku'],
                'capas' => count($cs),
                'costo_unitario' => $siguiente['costo_unitario'],
                'costos_distintos' => count(array_unique(array_column($cs, 'costo_unitario'))) > 1,
                'precio_esperado' => $ultima['precio_esperado'],
                'otros_ajustes' => $t['corr_mas_qty'] - $t['corr_menos_qty'] - $t['dev_prov_qty'],
                'inversion_total' => $t['inversion_inicial'] + $t['inversion_adicional'] - $t['dev_prov_costo'],
                'ganancia_actual' => $t['ventas_netas'] - $t['costo_vendido'] - $t['merma_costo'] - ($t['corr_menos_costo'] - $t['corr_mas_costo']),
                'ganancia_pendiente' => $t['venta_pendiente'] - $t['valor_restante'],
                'ganancia_total_esperada' => $t['venta_total_esperada'] - ($t['inversion_inicial'] + $t['inversion_adicional'] - $t['dev_prov_costo']),
                'diferencia_conciliacion' => $t['stock'] - $t['stock_esperado'],
                'capa_ids' => array_column($cs, 'id'),
            ];
        }
        usort($items, fn ($a, $b) => strcmp((string) $a['producto'], (string) $b['producto']));

        return $items;
    }

    /** Fórmulas del lote (y del resumen general, con los totales sumados). */
    private static function metricasLote(array $t, array $gastos, array $metas, ?object $lote): array
    {
        $gAdq = (int) $gastos['adq'];
        $gOp = (int) $gastos['op'];
        $capital = $t['inversion_inicial'] + $t['inversion_adicional'] + $gAdq - $t['dev_prov_costo'];
        $bruta = $t['ventas_netas'] - $t['costo_vendido'];
        $perdAjustes = $t['corr_menos_costo'] - $t['corr_mas_costo'];
        // Gasto de adquisición imputado a las unidades que ya salieron del lote.
        $base = $t['unidades_ingresadas'] + $t['corr_mas_qty'];
        $salidas = max(0, min($base, $base - $t['stock']));
        $imputados = array_key_exists('imputados', $gastos)
            ? (int) $gastos['imputados']
            : ($base > 0 ? intdiv($gAdq * $salidas + intdiv($base, 2), $base) : 0);
        $pendientesGasto = $gAdq - $imputados;
        $neta = $bruta - $t['merma_costo'] - $perdAjustes - $imputados - $gOp;
        $potencial = $t['venta_pendiente'] - $t['valor_restante'] - $pendientesGasto;
        $final = $neta + $potencial;
        $cobradoNeto = max(0, $t['cobrado'] - $t['devoluciones']);
        $porCobrar = max(0, $t['ventas_netas'] - $cobradoNeto);
        // Una venta a crédito no es dinero recuperado hasta que se cobra; los
        // gastos operativos ya pagados salen de lo cobrado antes de recuperar.
        $disponible = $cobradoNeto - $gOp;
        $recuperado = max(0, min($capital, $disponible));
        $pendiente = max(0, $capital - $disponible);

        $metaOriginal = isset($metas['original']) ? (int) $metas['original']['ganancia'] : null;
        $metaVigente = isset($metas['vigente']) ? (int) $metas['vigente']['ganancia'] : $metaOriginal;

        $m = $t + [
            'gastos_adquisicion' => $gAdq,
            'gastos_operativos' => $gOp,
            'gastos_total' => $gAdq + $gOp,
            'gastos_adq_imputados' => $imputados,
            'gastos_adq_pendientes' => $pendientesGasto,
            'ganancia_total_esperada' => $t['venta_total_esperada'] - $capital,
            'capital_total' => $capital,
            'ganancia_bruta' => $bruta,
            'perdidas_ajustes' => $perdAjustes,
            'ganancia_neta' => $neta,
            'ganancia_potencial' => $potencial,
            'ganancia_final_proyectada' => $final,
            'cobrado_neto' => $cobradoNeto,
            'por_cobrar' => $porCobrar,
            'cobros_disponibles' => $disponible,
            'capital_recuperado' => $recuperado,
            'capital_pendiente' => $pendiente,
            'recuperacion_pct' => Dinero::pct(max(0, $disponible), $capital),
            'margen_bruto_pct' => Dinero::pct($bruta, $t['ventas_netas']),
            'margen_neto_pct' => Dinero::pct($neta, $t['ventas_netas']),
            'margen_proyectado_pct' => Dinero::pct($final, $t['ventas_netas'] + $t['venta_pendiente']),
            'roi_pct' => Dinero::pct($neta, $capital),
            'roi_proyectado_pct' => Dinero::pct($final, $capital),
            'merma_pct' => Dinero::pct($t['merma_qty'], $t['unidades_ingresadas']),
            'impacto_merma' => $t['merma_venta_perdida'],
            'vendido_pct' => Dinero::pct($t['vendidas'], $t['unidades_ingresadas']),
            'diferencia_conciliacion' => $t['stock'] - $t['stock_esperado'],
            'tiene_meta' => $metaVigente !== null,
        ];
        if ($metaVigente !== null) {
            $m += [
                'ganancia_esperada' => $metaVigente,
                'ganancia_esperada_original' => $metaOriginal,
                'meta_version' => $metas['vigente']['version'] ?? 1,
                'venta_esperada' => (int) ($metas['vigente']['venta'] ?? 0),
                'inversion_esperada' => (int) ($metas['vigente']['inversion'] ?? 0),
                'margen_esperado_pct' => $metas['vigente']['margen'] ?? null,
                'cumplimiento_pct' => Dinero::pct($neta, $metaVigente),
                'ganancia_faltante' => max(0, $metaVigente - $neta),
                'diferencia_meta' => $final - $metaVigente,
                'diferencia_meta_original' => $final - (int) $metaOriginal,
                'impacto_merma_pct' => Dinero::pct($t['merma_venta_perdida'], $metaVigente),
            ];
        }
        $m['estados'] = [
            'inversion_recuperada' => $capital > 0 && $pendiente === 0,
            'inversion_pendiente' => $pendiente > 0,
            'ganancia_positiva' => $neta > 0,
            'perdida_realizada' => $neta < 0,
            'meta_alcanzada' => $metaVigente !== null && $metaVigente > 0 && $neta >= $metaVigente,
            'meta_pendiente' => $metaVigente !== null && $neta < $metaVigente,
            'proyeccion_bajo_meta' => $metaVigente !== null && $final < $metaVigente,
            'proyeccion_sobre_meta' => $metaVigente !== null && $final >= $metaVigente,
        ];
        if ($lote) {
            $m['estado'] = self::estadoEfectivo($lote, $t['stock']);
        }

        return $m;
    }

    /** Céntimos → soles en las claves de dinero; el resto pasa igual. */
    public static function presentar(array $m): array
    {
        foreach ($m as $k => $v) {
            if (in_array($k, self::DINERO, true) && is_int($v)) {
                $m[$k] = Dinero::s($v);
            }
        }

        return $m;
    }

    private static function tipoMovimiento(string $t): string
    {
        return [
            'ingreso_lote' => 'Ingreso',
            'ingreso_lote_adicional' => 'Ingreso adicional',
            'salida_venta' => 'Venta',
            'devolucion_anulacion_venta' => 'Anulación de venta',
            'devolucion_cliente' => 'Devolución de cliente',
            'nota_credito_devolucion' => 'Devolución por nota de crédito',
            'lote_merma' => 'Merma',
            'lote_correccion_mas' => 'Ajuste positivo',
            'lote_correccion_menos' => 'Ajuste negativo',
            'lote_devolucion_proveedor' => 'Devolución al proveedor',
            'lote_reversion' => 'Corrección (anulación de ajuste)',
            'inventory_initial' => 'Ingreso',
        ][$t] ?? ucfirst(str_replace('_', ' ', $t));
    }

    // ── Consultas (una por fuente) ─────────────────────────────────────────

    public static function capas(array $loteIds): Collection
    {
        return DB::table('product_lots as pl')
            ->join('products as p', 'p.id', '=', 'pl.product_id')
            ->whereIn('pl.lote_ingreso_id', $loteIds)
            ->orderByRaw(MotorPeps::ORDEN)
            ->get(['pl.id', 'pl.lote_ingreso_id', 'pl.product_id', 'pl.lot', 'pl.qty', 'pl.qty_available', 'pl.cost',
                'pl.precio_esperado', 'pl.ingresado_at', 'pl.origen', 'pl.created_at', 'p.name as producto',
                'p.barcode', 'p.price as precio_producto']);
    }

    private static function ventasPorCapa(array $capaIds): array
    {
        if (! $capaIds) {
            return [];
        }
        $in = implode(',', array_map('intval', $capaIds));
        $bruto = Schema::hasColumn('sale_items', 'gross_total') ? 'COALESCE(si.gross_total, si.qty * si.unit_price)' : 'si.qty * si.unit_price';
        $desc = Schema::hasColumn('sale_items', 'discount_amount') ? 'COALESCE(si.discount_amount, 0)' : '0';
        $costo = Schema::hasColumn('sale_items', 'unit_cost') ? 'COALESCE(si.unit_cost, pl.cost, 0)' : 'COALESCE(pl.cost, 0)';
        $ar = Schema::hasTable('accounts_receivable')
            ? "LEFT JOIN (SELECT sale_id, SUM(GREATEST(amount - paid_amount, 0)) AS pend FROM accounts_receivable
                 WHERE status <> 'anulado' AND sale_id IN (SELECT sale_id FROM sale_items WHERE product_lot_id IN ($in))
                 GROUP BY sale_id) ar ON ar.sale_id = s.id"
            : 'LEFT JOIN (SELECT NULL::bigint AS sale_id, 0::numeric AS pend) ar ON false';
        $rows = DB::select("
            SELECT si.product_lot_id AS capa,
                   SUM(si.qty) AS qty,
                   SUM($bruto) AS bruto,
                   SUM($desc) AS descuento,
                   SUM(si.total) AS neto,
                   SUM(si.qty * $costo) AS costo,
                   SUM(ROUND(si.total * CASE WHEN s.total > 0
                        THEN GREATEST(0, s.total - COALESCE(ar.pend, 0)) / s.total ELSE 1 END, 4)) AS cobrado
              FROM sale_items si
              JOIN sales s ON s.id = si.sale_id
              JOIN product_lots pl ON pl.id = si.product_lot_id
              $ar
             WHERE si.product_lot_id IN ($in)
               AND COALESCE(s.status, '') NOT IN ('anulado', 'anulada', 'devuelto')
             GROUP BY si.product_lot_id");

        return collect($rows)->keyBy('capa')->all();
    }

    private static function notasCreditoPorCapa(array $capaIds): array
    {
        if (! $capaIds || ! Schema::hasTable('sale_credit_note_items')) {
            return [];
        }
        $in = implode(',', array_map('intval', $capaIds));
        $costo = Schema::hasColumn('sale_items', 'unit_cost') ? 'COALESCE(si.unit_cost, pl.cost, 0)' : 'COALESCE(pl.cost, 0)';
        $rows = DB::select("
            SELECT cni.product_lot_id AS capa,
                   SUM(CASE WHEN cn.affects_stock THEN cni.qty ELSE 0 END) AS qty,
                   SUM(cni.total) AS monto,
                   SUM(CASE WHEN cn.affects_stock THEN cni.qty * $costo ELSE 0 END) AS costo
              FROM sale_credit_note_items cni
              JOIN sale_credit_notes cn ON cn.id = cni.credit_note_id
              JOIN product_lots pl ON pl.id = cni.product_lot_id
              LEFT JOIN sale_items si ON si.id = cni.sale_item_id
              LEFT JOIN sales s ON s.id = cn.sale_id
             WHERE cni.product_lot_id IN ($in)
               AND COALESCE(cn.status, '') NOT IN ('anulada', 'anulado', 'rechazada')
               AND COALESCE(s.status, '') NOT IN ('anulado', 'anulada', 'devuelto')
             GROUP BY cni.product_lot_id");

        return collect($rows)->keyBy('capa')->all();
    }

    private static function ajustesPorCapa(array $loteIds): array
    {
        $out = [];
        $rows = DB::table('lote_ajustes')
            ->whereIn('lote_ingreso_id', $loteIds)
            ->whereNull('anulado_at')
            ->groupBy('product_lot_id', 'tipo')
            ->get([
                'product_lot_id', 'tipo',
                DB::raw('SUM(cantidad) AS qty'),
                DB::raw('SUM(cantidad * unit_cost) AS costo'),
                DB::raw('SUM(cantidad * precio_esperado) AS venta'),
            ]);
        foreach ($rows as $r) {
            $out[(int) $r->product_lot_id][$r->tipo] = $r;
        }

        return $out;
    }

    private static function gastosPorLote(array $loteIds): array
    {
        $out = [];
        $rows = DB::table('lote_gastos')->whereIn('lote_ingreso_id', $loteIds)->whereNull('anulado_at')
            ->groupBy('lote_ingreso_id', 'de_adquisicion')
            ->get(['lote_ingreso_id', 'de_adquisicion', DB::raw('SUM(monto) AS total')]);
        foreach ($rows as $r) {
            $id = (int) $r->lote_ingreso_id;
            $out[$id] ??= ['adq' => 0, 'op' => 0];
            $out[$id][$r->de_adquisicion ? 'adq' : 'op'] += Dinero::c($r->total);
        }

        return $out;
    }

    private static function metasPorLote(array $loteIds): array
    {
        $out = [];
        $rows = DB::table('lote_metas')->whereIn('lote_ingreso_id', $loteIds)->orderBy('version')->get();
        foreach ($rows as $r) {
            $id = (int) $r->lote_ingreso_id;
            $meta = [
                'version' => (int) $r->version,
                'ganancia' => Dinero::c($r->ganancia_esperada),
                'venta' => Dinero::c($r->venta_esperada),
                'inversion' => Dinero::c($r->inversion_esperada),
                'margen' => (float) $r->margen_esperado,
            ];
            if ((int) $r->version === 1) {
                $out[$id]['original'] = $meta;
            }
            $out[$id]['vigente'] = $meta;                    // la de versión más alta
        }

        return $out;
    }
}
