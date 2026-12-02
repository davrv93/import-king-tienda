<?php

namespace App\Domain\Inventario;

use App\Support\BelongsToBranch;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Escrituras del inventario por lotes. Cada operación:
 *   · corre en UNA transacción y bloquea la cabecera del lote (FOR UPDATE);
 *   · deja su rastro en `inventory_movements` (el kardex, fuente auditable)
 *     y en `lote_auditoria`;
 *   · mantiene `product_lots.qty_available`, `products.stock` y la pivote
 *     `product_stock` de la sucursal en la misma transacción;
 *   · nunca deja stock negativo ni reescribe el costo de una capa con ventas.
 *
 * La idempotencia (misma clave → misma respuesta, sin repetir el efecto) la
 * envuelve el controlador con `idempotente()`.
 */
final class LoteOperaciones
{
    public const MOTIVOS = [
        'merma' => ['danado' => 'Producto dañado', 'filtracion' => 'Filtración', 'rotura' => 'Rotura', 'robo' => 'Robo',
            'extravio' => 'Extravío', 'vencimiento' => 'Vencimiento', 'faltante' => 'Faltante físico',
            // Salida sin venta que no es un accidente: el costo se pierde igual, por eso cuenta como merma.
            'muestra' => 'Muestra o regalo', 'otro' => 'Otro'],
        'correccion' => ['conteo' => 'Conteo físico', 'error_registro' => 'Error de registro', 'sobrante' => 'Sobrante encontrado', 'otro' => 'Otro'],
        'devolucion_proveedor' => ['defectuoso' => 'Producto defectuoso', 'equivocado' => 'Producto equivocado', 'acuerdo' => 'Acuerdo con el proveedor', 'otro' => 'Otro'],
    ];

    public const TIPOS_GASTO = ['transporte' => 'Transporte', 'courier' => 'Courier', 'comision' => 'Comisión', 'aduana' => 'Aduana / impuestos', 'otro' => 'Otro'];

    public function __construct(
        private int $companyId,
        private ?int $branchId,
        private ?int $userId,
        private ?string $userName,
        private ?string $ip = null,
    ) {}

    // ── Cabecera ────────────────────────────────────────────────────────────

    public function crear(array $d): int
    {
        return DB::transaction(function () use ($d) {
            DB::select('SELECT pg_advisory_xact_lock(?)', [crc32('lotes_ingreso:' . $this->companyId)]);
            $ultimo = DB::table('lotes_ingreso')->where('company_id', $this->companyId)
                ->selectRaw("MAX(CAST(NULLIF(regexp_replace(codigo, '\\D', '', 'g'), '') AS integer)) AS n")->value('n');
            $codigo = 'L-' . str_pad((string) (((int) $ultimo) + 1), 4, '0', STR_PAD_LEFT);
            $id = DB::table('lotes_ingreso')->insertGetId([
                'company_id' => $this->companyId,
                'branch_id' => $this->branchId,
                'codigo' => $codigo,
                'nombre' => $d['nombre'] ?? null,
                'fecha_ingreso' => $d['fecha_ingreso'],
                'provider_id' => $d['provider_id'] ?? null,
                'proveedor_texto' => $d['proveedor_texto'] ?? null,
                'documento_tipo' => $d['documento_tipo'] ?? null,
                'documento_numero' => $d['documento_numero'] ?? null,
                'estado' => 'pendiente',
                'observaciones' => $d['observaciones'] ?? null,
                'user_id' => $this->userId,
                'created_at' => now(),
                'updated_at' => now(),
            ]);
            foreach ($d['items'] ?? [] as $it) {
                $this->insertarCapa($id, $codigo, $it, 'inicial', false);
            }
            foreach ($d['gastos'] ?? [] as $g) {
                $this->insertarGasto($id, $g);
            }
            $this->auditar($id, 'crear', ['codigo' => $codigo, 'items' => count($d['items'] ?? [])]);

            return $id;
        });
    }

    public function editarCabecera(int $loteId, array $d): void
    {
        DB::transaction(function () use ($loteId, $d) {
            $lote = $this->bloquear($loteId);
            $campos = array_intersect_key($d, array_flip(['nombre', 'provider_id', 'proveedor_texto', 'documento_tipo', 'documento_numero', 'observaciones']));
            if (array_key_exists('fecha_ingreso', $d) && $d['fecha_ingreso'] !== null && $d['fecha_ingreso'] !== (string) $lote->fecha_ingreso) {
                if ($lote->estado !== 'pendiente') {
                    throw new LoteException('La fecha de ingreso ya ordena las salidas PEPS de este lote; no se puede cambiar después de confirmarlo.');
                }
                $campos['fecha_ingreso'] = $d['fecha_ingreso'];
            }
            if (! $campos) {
                return;
            }
            DB::table('lotes_ingreso')->where('id', $loteId)->update($campos + ['updated_at' => now()]);
            $this->auditar($loteId, 'editar', ['antes' => array_intersect_key((array) $lote, $campos), 'despues' => $campos]);
        });
    }

    /** pendiente → activo: el stock entra al inventario y se guarda la meta original (versión 1). */
    public function confirmar(int $loteId): void
    {
        DB::transaction(function () use ($loteId) {
            $lote = $this->bloquear($loteId);
            if ($lote->estado !== 'pendiente') {
                throw new LoteException('Este lote ya fue confirmado.');
            }
            $capas = DB::table('product_lots')->where('lote_ingreso_id', $loteId)->orderBy('id')->lockForUpdate()->get();
            if ($capas->isEmpty()) {
                throw new LoteException('Agrega al menos un perfume antes de confirmar el lote.');
            }
            foreach ($capas as $c) {
                if (Dinero::q($c->qty) <= 0 || Dinero::c($c->cost) <= 0) {
                    throw new LoteException('Cada perfume necesita cantidad y costo unitario mayores a cero.');
                }
            }
            // Primero el estado: la sincronización del stock del perfume ignora las capas de lotes en borrador.
            DB::table('lotes_ingreso')->where('id', $loteId)->update([
                'estado' => 'activo', 'confirmado_at' => now(), 'confirmado_por' => $this->userId, 'updated_at' => now(),
            ]);
            $base = \Carbon\Carbon::parse($lote->fecha_ingreso)->startOfDay();
            foreach ($capas as $i => $c) {
                $q = Dinero::q($c->qty);
                DB::table('product_lots')->where('id', $c->id)->update([
                    'qty_available' => $q,
                    'stock' => $q,
                    // Misma fecha para todo el lote; el segundo de diferencia solo fija el orden entre perfumes.
                    'ingresado_at' => $base->copy()->addSeconds($i),
                    'updated_at' => now(),
                ]);
                $this->movimiento('ingreso_lote', $c, $q, Dinero::c($c->cost), 'lote_ingreso', $loteId, "Ingreso del lote {$lote->codigo}");
                $this->sumarSucursal((int) $c->product_id, $q);
                $this->sincronizarProducto((int) $c->product_id);
            }
            $this->guardarMeta($loteId, 1, LoteFinanzas::proyeccion($loteId), 'Meta original al confirmar el lote');
            $this->auditar($loteId, 'confirmar', ['capas' => $capas->count()]);
        });
    }

    public function cerrar(int $loteId, ?string $nota): void
    {
        DB::transaction(function () use ($loteId, $nota) {
            $lote = $this->bloquear($loteId);
            if ($lote->estado === 'pendiente') {
                throw new LoteException('Un borrador no se cierra: confírmalo o descártalo.');
            }
            if ($lote->estado === 'cerrado') {
                throw new LoteException('El lote ya está cerrado.');
            }
            $stock = (int) DB::table('product_lots')->where('lote_ingreso_id', $loteId)->sum('qty_available');
            if ($stock > 0) {
                throw new LoteException("Aún quedan {$stock} unidades. Véndelas o regístralas como merma o ajuste antes de cerrar el lote.");
            }
            DB::table('lotes_ingreso')->where('id', $loteId)->update([
                'estado' => 'cerrado', 'cerrado_at' => now(), 'cerrado_por' => $this->userId, 'updated_at' => now(),
            ]);
            $this->auditar($loteId, 'cerrar', ['nota' => $nota]);
        });
    }

    public function reabrir(int $loteId): void
    {
        DB::transaction(function () use ($loteId) {
            $lote = $this->bloquear($loteId);
            if ($lote->estado !== 'cerrado') {
                throw new LoteException('Solo se reabre un lote cerrado.');
            }
            DB::table('lotes_ingreso')->where('id', $loteId)->update(['estado' => 'activo', 'cerrado_at' => null, 'cerrado_por' => null, 'updated_at' => now()]);
            $this->auditar($loteId, 'reabrir', []);
        });
    }

    /** Descartar un borrador: no tiene historia financiera (nunca entró stock). */
    public function descartar(int $loteId): void
    {
        DB::transaction(function () use ($loteId) {
            $lote = $this->bloquear($loteId);
            if ($lote->estado !== 'pendiente') {
                throw new LoteException('Un lote confirmado no se elimina: su historial financiero se conserva. Puedes cerrarlo.');
            }
            $capaIds = DB::table('product_lots')->where('lote_ingreso_id', $loteId)->pluck('id');
            if ($capaIds->isNotEmpty() && DB::table('sale_items')->whereIn('product_lot_id', $capaIds)->exists()) {
                throw new LoteException('Este borrador tiene ventas asociadas y no se puede descartar.');
            }
            DB::table('product_lots')->whereIn('id', $capaIds)->delete();
            DB::table('lote_gastos')->where('lote_ingreso_id', $loteId)->delete();
            DB::table('lotes_ingreso')->where('id', $loteId)->delete();
            $this->auditar(null, 'descartar_borrador', ['lote_id' => $loteId, 'codigo' => $lote->codigo]);
        });
    }

    // ── Capas (perfumes dentro del lote) ────────────────────────────────────

    /**
     * Agrega unidades de un perfume al lote. En un borrador es parte del ingreso
     * inicial; en un lote activo es un ingreso ADICIONAL: capa nueva con su
     * propio costo y fecha (PEPS), sin tocar las capas anteriores.
     */
    public function agregarStock(int $loteId, array $it): int
    {
        return DB::transaction(function () use ($loteId, $it) {
            $lote = $this->bloquear($loteId);
            if ($lote->estado === 'cerrado') {
                throw new LoteException('El lote está cerrado. Reábrelo o crea un lote nuevo para esta compra.');
            }
            $this->exigirProducto((int) $it['product_id']);
            if ($lote->estado === 'pendiente') {
                $existente = DB::table('product_lots')->where('lote_ingreso_id', $loteId)
                    ->where('product_id', $it['product_id'])->lockForUpdate()->first();
                if ($existente) {
                    // En el borrador un perfume es una sola línea: se suma la cantidad.
                    // Con otro costo no se mezcla: pisaría en silencio el costo de lo ya cargado.
                    if (Dinero::c($existente->cost) !== Dinero::c($it['costo_unitario'])) {
                        throw new LoteException('Este perfume ya está en el borrador a S/ ' . Dinero::txt(Dinero::c($existente->cost))
                            . ' por unidad. Si el costo nuevo es para todas las unidades, edita esa línea. Si es otra compra a otro costo, '
                            . 'confirma el lote y registra una Entrada: quedará como un ingreso aparte con su propio costo.');
                    }
                    DB::table('product_lots')->where('id', $existente->id)->update([
                        'qty' => Dinero::q($existente->qty) + (int) $it['cantidad'],
                        'precio_esperado' => $it['precio_esperado'] ?? $existente->precio_esperado,
                        'updated_at' => now(),
                    ]);
                    $this->auditar($loteId, 'borrador_sumar', ['capa_id' => $existente->id, 'cantidad' => (int) $it['cantidad']]);

                    return (int) $existente->id;
                }
                $id = $this->insertarCapa($loteId, $lote->codigo, $it, 'inicial', false);
                $this->auditar($loteId, 'borrador_agregar', ['capa_id' => $id]);

                return $id;
            }
            $id = $this->insertarCapa($loteId, $lote->codigo, $it, 'adicional', true);
            $capa = DB::table('product_lots')->where('id', $id)->first();
            $q = (int) $it['cantidad'];
            $this->movimiento('ingreso_lote_adicional', $capa, $q, Dinero::c($capa->cost), 'lote_ingreso', $loteId,
                trim('Ingreso adicional al lote ' . $lote->codigo . (empty($it['documento']) ? '' : ' · doc. ' . $it['documento']) . (empty($it['observaciones']) ? '' : ' · ' . $it['observaciones'])));
            $this->sumarSucursal((int) $it['product_id'], $q);
            $this->sincronizarProducto((int) $it['product_id']);
            if (! empty($it['gasto_adicional']) && (float) $it['gasto_adicional'] > 0) {
                $this->insertarGasto($loteId, ['tipo' => 'otro', 'monto' => $it['gasto_adicional'], 'de_adquisicion' => true,
                    'descripcion' => 'Gastos del ingreso adicional de ' . DB::table('products')->where('id', $it['product_id'])->value('name'),
                    'fecha' => $it['fecha'] ?? now()->toDateString()]);
            }
            // Precio de venta nuevo para el Punto de venta y la tienda (un solo precio por perfume).
            $precioAnterior = null;
            if (! empty($it['actualizar_precio']) && isset($it['precio_esperado']) && (float) $it['precio_esperado'] > 0) {
                $precioAnterior = DB::table('products')->where('id', $it['product_id'])->value('price');
                DB::table('products')->where('id', $it['product_id'])->update(['price' => $it['precio_esperado'], 'updated_at' => now()]);
            }
            $this->auditar($loteId, 'ingreso_adicional', ['capa_id' => $id, 'cantidad' => $q, 'costo' => $it['costo_unitario']]
                + ($precioAnterior !== null ? ['precio_venta_antes' => $precioAnterior, 'precio_venta_ahora' => $it['precio_esperado']] : []));

            return $id;
        });
    }

    /** En borrador: cantidad, costo y precio. Confirmado: solo el precio esperado (el costo es historia). */
    public function editarCapa(int $loteId, int $capaId, array $d): void
    {
        DB::transaction(function () use ($loteId, $capaId, $d) {
            $lote = $this->bloquear($loteId);
            $capa = $this->capa($loteId, $capaId);
            $campos = [];
            if (array_key_exists('precio_esperado', $d)) {
                $campos['precio_esperado'] = $d['precio_esperado'];
            }
            if ($lote->estado === 'pendiente') {
                if (isset($d['cantidad'])) $campos['qty'] = (int) $d['cantidad'];
                if (isset($d['costo_unitario'])) $campos['cost'] = $d['costo_unitario'];
            } elseif (isset($d['cantidad']) || isset($d['costo_unitario'])) {
                throw new LoteException('Con el lote confirmado, la cantidad cambia con «Agregar stock», «Merma» o «Ajuste», y el costo de una capa no se reescribe.');
            }
            if (! $campos) {
                return;
            }
            DB::table('product_lots')->where('id', $capaId)->update($campos + ['updated_at' => now()]);
            $this->auditar($loteId, 'editar_capa', ['capa_id' => $capaId, 'antes' => ['qty' => $capa->qty, 'cost' => $capa->cost, 'precio_esperado' => $capa->precio_esperado], 'despues' => $campos]);
        });
    }

    public function quitarCapa(int $loteId, int $capaId): void
    {
        DB::transaction(function () use ($loteId, $capaId) {
            $lote = $this->bloquear($loteId);
            if ($lote->estado !== 'pendiente') {
                throw new LoteException('Un perfume de un lote confirmado no se borra: registra una merma, un ajuste o una devolución al proveedor.');
            }
            $this->capa($loteId, $capaId);
            DB::table('product_lots')->where('id', $capaId)->delete();
            $this->auditar($loteId, 'borrador_quitar', ['capa_id' => $capaId]);
        });
    }

    // ── Mermas y ajustes ────────────────────────────────────────────────────

    /**
     * $d: product_id, tipo (merma | correccion | devolucion_proveedor), motivo,
     *     cantidad (merma y devolución) o cantidad_fisica (corrección),
     *     capa_id opcional, fecha, observaciones, evidencia_path.
     *
     * Las salidas consumen las capas del perfume en ESTE lote en orden PEPS
     * (o solo la capa indicada). Una corrección positiva suma a la capa más
     * reciente del perfume en el lote, a su costo.
     *
     * @return array<int> ids de lote_ajustes creados
     */
    public function ajustar(int $loteId, array $d): array
    {
        return DB::transaction(function () use ($loteId, $d) {
            $lote = $this->bloquear($loteId);
            if ($lote->estado === 'pendiente') {
                throw new LoteException('Confirma el lote antes de registrar mermas o ajustes.');
            }
            if ($lote->estado === 'cerrado') {
                throw new LoteException('El lote está cerrado. Reábrelo para registrar movimientos.');
            }
            $productId = (int) $d['product_id'];
            $capas = MotorPeps::capasDelLote($loteId, $productId);
            if (! empty($d['capa_id'])) {
                $capas = $capas->where('id', (int) $d['capa_id'])->values();
            }
            if ($capas->isEmpty()) {
                throw new LoteException('Ese perfume no está en este lote.');
            }
            $stockAntes = (int) $capas->sum(fn ($c) => Dinero::q($c->qty_available));
            $tipo = $d['tipo'];
            if ($tipo === 'correccion') {
                $fisica = (int) $d['cantidad_fisica'];
                $dif = $fisica - $stockAntes;
                if ($dif === 0) {
                    throw new LoteException('La cantidad física coincide con el stock: no hay nada que ajustar.');
                }
                $tipoReal = $dif > 0 ? 'correccion_mas' : 'correccion_menos';
                $cantidad = abs($dif);
            } else {
                $tipoReal = $tipo;
                $cantidad = (int) $d['cantidad'];
                $fisica = null;
            }
            if ($cantidad <= 0) {
                throw new LoteException('La cantidad debe ser un entero mayor a cero.');
            }

            $ids = [];
            if ($tipoReal === 'correccion_mas') {
                $capa = $capas->last();
                $ids[] = $this->registrarAjuste($lote, $capa, $tipoReal, $d, $cantidad, Dinero::q($capa->qty_available), $fisica);
                $this->moverCapa($capa, $cantidad);
            } else {
                if ($cantidad > $stockAntes) {
                    throw new LoteException("Solo hay {$stockAntes} unidades de este perfume en el lote; no se pueden sacar {$cantidad}.");
                }
                $reparto = MotorPeps::repartir($capas, $cantidad);
                foreach ($reparto['asignaciones'] as $a) {
                    $capa = $capas->firstWhere('id', $a['capa_id']);
                    $ids[] = $this->registrarAjuste($lote, $capa, $tipoReal, $d, $a['cantidad'], $a['disponible_antes'], $fisica);
                    $this->moverCapa($capa, -$a['cantidad']);
                }
            }
            $this->sincronizarProducto($productId);
            $this->auditar($loteId, 'ajuste_' . $tipoReal, ['product_id' => $productId, 'cantidad' => $cantidad, 'motivo' => $d['motivo'], 'ajustes' => $ids]);

            return $ids;
        });
    }

    /** Anula un ajuste: devuelve (o retira) sus unidades y deja la reversión en el kardex. El registro se conserva. */
    public function anularAjuste(int $loteId, int $ajusteId, string $motivo): void
    {
        DB::transaction(function () use ($loteId, $ajusteId, $motivo) {
            $lote = $this->bloquear($loteId);
            $aj = DB::table('lote_ajustes')->where('id', $ajusteId)->where('lote_ingreso_id', $loteId)->lockForUpdate()->first();
            if (! $aj) {
                throw new LoteException('Ajuste no encontrado.', 404);
            }
            if ($aj->anulado_at) {
                throw new LoteException('Ese ajuste ya fue anulado.');
            }
            if ($lote->estado === 'cerrado') {
                throw new LoteException('El lote está cerrado. Reábrelo para anular movimientos.');
            }
            $capa = DB::table('product_lots')->where('id', $aj->product_lot_id)->lockForUpdate()->first();
            $delta = $aj->tipo === 'correccion_mas' ? -(int) $aj->cantidad : (int) $aj->cantidad;
            if (Dinero::q($capa->qty_available) + $delta < 0) {
                throw new LoteException('Ya se vendieron esas unidades: no se puede anular el ajuste sin dejar stock negativo.');
            }
            $this->moverCapa($capa, $delta);
            $this->movimiento('lote_reversion', $capa, $delta, Dinero::c($aj->unit_cost), 'lote_ajuste', $aj->id, 'Anulación de ajuste #' . $aj->id . ': ' . $motivo);
            DB::table('lote_ajustes')->where('id', $ajusteId)->update([
                'anulado_at' => now(), 'anulado_por' => $this->userId, 'motivo_anulacion' => mb_substr($motivo, 0, 255), 'updated_at' => now(),
            ]);
            $this->sincronizarProducto((int) $aj->product_id);
            $this->auditar($loteId, 'anular_ajuste', ['ajuste_id' => $ajusteId, 'motivo' => $motivo]);
        });
    }

    // ── Gastos y metas ──────────────────────────────────────────────────────

    public function agregarGasto(int $loteId, array $g): int
    {
        return DB::transaction(function () use ($loteId, $g) {
            $lote = $this->bloquear($loteId);
            if ($lote->estado === 'cerrado') {
                throw new LoteException('El lote está cerrado.');
            }
            $id = $this->insertarGasto($loteId, $g);
            $this->auditar($loteId, 'gasto', ['gasto_id' => $id, 'monto' => $g['monto'], 'tipo' => $g['tipo']]);

            return $id;
        });
    }

    public function anularGasto(int $loteId, int $gastoId, string $motivo): void
    {
        DB::transaction(function () use ($loteId, $gastoId, $motivo) {
            $this->bloquear($loteId);
            $g = DB::table('lote_gastos')->where('id', $gastoId)->where('lote_ingreso_id', $loteId)->lockForUpdate()->first();
            if (! $g) {
                throw new LoteException('Gasto no encontrado.', 404);
            }
            if ($g->anulado_at) {
                throw new LoteException('Ese gasto ya fue anulado.');
            }
            DB::table('lote_gastos')->where('id', $gastoId)->update([
                'anulado_at' => now(), 'anulado_por' => $this->userId, 'motivo_anulacion' => mb_substr($motivo, 0, 255), 'updated_at' => now(),
            ]);
            $this->auditar($loteId, 'anular_gasto', ['gasto_id' => $gastoId, 'motivo' => $motivo]);
        });
    }

    /** Nueva versión de la proyección. La original (v1) nunca se toca. */
    public function nuevaMeta(int $loteId, ?string $nota, ?string $gananciaManual = null): int
    {
        return DB::transaction(function () use ($loteId, $nota, $gananciaManual) {
            $lote = $this->bloquear($loteId);
            if ($lote->estado === 'pendiente') {
                throw new LoteException('La meta original se guarda al confirmar el lote.');
            }
            $version = (int) DB::table('lote_metas')->where('lote_ingreso_id', $loteId)->max('version') + 1;
            $p = LoteFinanzas::proyeccion($loteId, true);
            if ($gananciaManual !== null && $gananciaManual !== '') {
                $p['ganancia'] = Dinero::c($gananciaManual);
                $p['margen'] = Dinero::pct($p['ganancia'], $p['venta']) ?? 0.0;
            }
            $id = $this->guardarMeta($loteId, $version, $p, $nota);
            $this->auditar($loteId, 'nueva_meta', ['version' => $version, 'ganancia' => Dinero::txt($p['ganancia'])]);

            return $id;
        });
    }

    // ── Internos ────────────────────────────────────────────────────────────

    private function bloquear(int $loteId): object
    {
        $lote = DB::table('lotes_ingreso')->where('id', $loteId)->where('company_id', $this->companyId)->lockForUpdate()->first();
        if (! $lote) {
            throw new LoteException('Lote no encontrado.', 404);
        }

        return $lote;
    }

    private function capa(int $loteId, int $capaId): object
    {
        $c = DB::table('product_lots')->where('id', $capaId)->where('lote_ingreso_id', $loteId)->lockForUpdate()->first();
        if (! $c) {
            throw new LoteException('Ese perfume no pertenece al lote.', 404);
        }

        return $c;
    }

    private function exigirProducto(int $productId): void
    {
        $ok = DB::table('products')->where('id', $productId)->where('company_id', $this->companyId)->exists();
        if (! $ok) {
            throw new LoteException('Producto no encontrado en esta empresa.', 404);
        }
    }

    private function insertarCapa(int $loteId, string $codigoLote, array $it, string $origen, bool $activa): int
    {
        $this->exigirProducto((int) $it['product_id']);
        $n = DB::table('product_lots')->where('lote_ingreso_id', $loteId)->where('product_id', $it['product_id'])->count();
        $codigo = $n === 0 ? $codigoLote : $codigoLote . '-' . ($n + 1);
        $q = (int) $it['cantidad'];
        $precio = $it['precio_esperado'] ?? DB::table('products')->where('id', $it['product_id'])->value('price');
        $fila = [
            'company_id' => $this->companyId,
            'product_id' => (int) $it['product_id'],
            'lote_ingreso_id' => $loteId,
            'lot' => $codigo,
            'lot_number' => $codigo,
            'batch_code' => $codigo,
            'qty' => $q,
            'qty_available' => $activa ? $q : 0,
            'stock' => $activa ? $q : 0,
            'cost' => $it['costo_unitario'],
            'precio_esperado' => $precio,
            'origen' => $origen,
            'ingresado_at' => $activa ? (! empty($it['fecha']) && $it['fecha'] !== now()->toDateString()
                ? \Carbon\Carbon::parse($it['fecha'])->endOfDay() : now()) : null,
            'quality_status' => 'aprobado',
            'status' => 'ok',
            'notes' => $it['observaciones'] ?? null,
            'created_at' => now(),
            'updated_at' => now(),
        ];
        if (! empty($it['documento'])) {
            $fila['notes'] = trim(($fila['notes'] ?? '') . ' · Doc. ' . $it['documento'], ' ·');
        }
        $cols = array_flip(Schema::getColumnListing('product_lots'));

        return (int) DB::table('product_lots')->insertGetId(array_intersect_key($fila, $cols));
    }

    private function insertarGasto(int $loteId, array $g): int
    {
        return (int) DB::table('lote_gastos')->insertGetId([
            'company_id' => $this->companyId,
            'lote_ingreso_id' => $loteId,
            'tipo' => $g['tipo'] ?? 'otro',
            'descripcion' => $g['descripcion'] ?? null,
            'monto' => $g['monto'],
            'de_adquisicion' => (bool) ($g['de_adquisicion'] ?? true),
            'fecha' => $g['fecha'] ?? now()->toDateString(),
            'user_id' => $this->userId,
            'user_name' => $this->userName,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function registrarAjuste(object $lote, object $capa, string $tipo, array $d, int $cantidad, int $stockAntes, ?int $fisica): int
    {
        $precio = $capa->precio_esperado ?? DB::table('products')->where('id', $capa->product_id)->value('price') ?? 0;
        $id = (int) DB::table('lote_ajustes')->insertGetId([
            'company_id' => $this->companyId,
            'lote_ingreso_id' => (int) $lote->id,
            'product_lot_id' => (int) $capa->id,
            'product_id' => (int) $capa->product_id,
            'tipo' => $tipo,
            'motivo' => $d['motivo'],
            'cantidad' => $cantidad,
            'unit_cost' => $capa->cost ?? 0,
            'precio_esperado' => $precio,
            'stock_anterior' => $stockAntes,
            'cantidad_fisica' => $fisica,
            'fecha' => $d['fecha'] ?? now()->toDateString(),
            'evidencia_path' => $d['evidencia_path'] ?? null,
            'observaciones' => $d['observaciones'] ?? null,
            'user_id' => $this->userId,
            'user_name' => $this->userName,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
        $signo = $tipo === 'correccion_mas' ? 1 : -1;
        $etiqueta = self::MOTIVOS[$tipo === 'merma' ? 'merma' : ($tipo === 'devolucion_proveedor' ? 'devolucion_proveedor' : 'correccion')][$d['motivo']] ?? $d['motivo'];
        $this->movimiento('lote_' . $tipo, $capa, $signo * $cantidad, Dinero::c($capa->cost), 'lote_ajuste', $id,
            trim($etiqueta . (empty($d['observaciones']) ? '' : ' · ' . $d['observaciones'])));

        return $id;
    }

    /** Suma (o resta) unidades a una capa y a la sucursal. Nunca por debajo de cero. */
    private function moverCapa(object $capa, int $delta): void
    {
        $nuevo = Dinero::q($capa->qty_available) + $delta;
        if ($nuevo < 0) {
            throw new LoteException('La operación dejaría stock negativo.');
        }
        DB::table('product_lots')->where('id', $capa->id)->update(['qty_available' => $nuevo, 'stock' => $nuevo, 'updated_at' => now()]);
        $capa->qty_available = $nuevo;
        if ($delta > 0) {
            $this->sumarSucursal((int) $capa->product_id, $delta);
        } else {
            $this->restarSucursal((int) $capa->product_id, -$delta);
        }
    }

    private function movimiento(string $tipo, object $capa, int $qty, int $costoCentimos, string $origen, int $origenId, string $nota): void
    {
        if (! Schema::hasTable('inventory_movements')) {
            return;
        }
        $fila = [
            'company_id' => $this->companyId,
            'product_id' => (int) $capa->product_id,
            'product_lot_id' => (int) $capa->id,
            'lot' => $capa->lot ?? null,
            'type' => $tipo,
            'qty' => $qty,
            'unit_cost' => Dinero::txt($costoCentimos),
            'unit_price' => 0,
            'source_type' => $origen,
            'source_id' => $origenId,
            'user_id' => $this->userId,
            'notes' => mb_substr($nota, 0, 1000),
            'created_at' => now(),
            'updated_at' => now(),
        ];
        $cols = array_flip(Schema::getColumnListing('inventory_movements'));
        DB::table('inventory_movements')->insert(array_intersect_key($fila, $cols));
    }

    private function sumarSucursal(int $productId, int $q): void
    {
        if ($this->branchId) {
            BelongsToBranch::addBranchStock($this->companyId, $this->branchId, $productId, (float) $q);
        }
    }

    private function restarSucursal(int $productId, int $q): void
    {
        if ($this->branchId) {
            BelongsToBranch::subBranchStock($this->companyId, $this->branchId, $productId, (float) $q);
        }
    }

    /** products.stock = suma del disponible de sus capas vendibles (misma regla que ProductLotController). */
    private function sincronizarProducto(int $productId): void
    {
        $total = DB::table('product_lots')->where('product_id', $productId)
            ->where(fn ($q) => $q->whereNull('status')->orWhereNotIn('status', ['cuarentena', 'bloqueado', 'digemid', 'rechazado']))
            ->where(fn ($q) => $q->whereNull('quality_status')->orWhereNotIn('quality_status', ['cuarentena', 'rechazado']))
            ->whereNotExists(fn ($w) => $w->select(DB::raw(1))->from('lotes_ingreso as lx')
                ->whereColumn('lx.id', 'product_lots.lote_ingreso_id')->where('lx.estado', 'pendiente'))
            ->sum('qty_available');
        DB::table('products')->where('id', $productId)->update(['stock' => round((float) $total, 3), 'updated_at' => now()]);
    }

    private function guardarMeta(int $loteId, int $version, array $p, ?string $nota): int
    {
        return (int) DB::table('lote_metas')->insertGetId([
            'company_id' => $this->companyId,
            'lote_ingreso_id' => $loteId,
            'version' => $version,
            'inversion_esperada' => Dinero::txt($p['inversion']),
            'unidades' => $p['unidades'],
            'venta_esperada' => Dinero::txt($p['venta']),
            'ganancia_esperada' => Dinero::txt($p['ganancia']),
            'margen_esperado' => $p['margen'],
            'detalle_json' => json_encode($p['detalle'], JSON_UNESCAPED_UNICODE),
            'nota' => $nota ? mb_substr($nota, 0, 255) : null,
            'user_id' => $this->userId,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function auditar(?int $loteId, string $accion, array $detalle): void
    {
        DB::table('lote_auditoria')->insert([
            'company_id' => $this->companyId,
            'lote_ingreso_id' => $loteId,
            'accion' => $accion,
            'detalle_json' => json_encode($detalle, JSON_UNESCAPED_UNICODE),
            'user_id' => $this->userId,
            'user_name' => $this->userName,
            'ip' => $this->ip,
            'created_at' => now(),
        ]);
    }
}
