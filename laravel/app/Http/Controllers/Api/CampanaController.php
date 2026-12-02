<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Botica\Campanas;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Campañas de marca (app «campanas» del Hub): crear, cerrar, marcar la actual,
 * resumir cuánto rindió cada una y asignar órdenes en masa.
 *
 * Toda consulta lleva company_id: las campañas y las órdenes son de la
 * empresa del tenant y de nadie más. La asignación automática a una orden
 * nueva NO vive aquí: está en Campanas::alCrear(), que llaman la tienda web,
 * el voucher de WhatsApp y el bot.
 */
class CampanaController extends Controller
{
    /** Estados de una orden que ya es venta (cuentan como vendido). */
    private const VENDIDAS = ['pagado', 'en_camino', 'entregado'];
    /** Órdenes que esperan el pago o el cobro en tienda. */
    private const PENDIENTES = ['web', 'por_validar', 'por_recoger'];
    /** Órdenes que no llegaron a venta. */
    private const RECHAZADAS = ['rechazado', 'cancelado', 'vencido'];

    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    /** Tenant resuelto y base con la migración; si no, la respuesta que corresponde. */
    private function listo()
    {
        $tid = $this->tenantId();
        if (! $tid) return [null, response()->json(['message' => 'Empresa no resuelta.'], 400)];
        if (! Campanas::disponible()) return [null, response()->json(['message' => 'Las campañas aún no están instaladas en esta instancia (falta la migración).', 'sin_tabla' => true], 400)];
        return [$tid, null];
    }

    private function campana(int $tid, $id): ?object
    {
        return DB::table('campanas')->where('company_id', $tid)->where('id', (int) $id)->first();
    }

    // ═════════════════════════ Listado y ficha ═════════════════════════

    /** GET /botica/campanas — todas las de la empresa con sus cifras básicas. */
    public function index(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Campanas::disponible()) {
            return response()->json(['items' => [], 'activa' => false, 'sin_tabla' => true, 'sin_campana' => 0, 'colores' => Campanas::COLORES]);
        }

        $porCampana = $this->metricasPorCampana($tid, null, null);
        $items = DB::table('campanas')->where('company_id', $tid)
            ->orderByDesc('actual')->orderByRaw("CASE WHEN estado = 'abierta' THEN 0 ELSE 1 END")
            ->orderByDesc('fecha_inicio')->orderByDesc('id')->get()
            ->map(fn ($c) => $this->fila($c) + ['metricas' => $porCampana[(int) $c->id] ?? $this->metricasVacias()])
            ->values()->all();

        return response()->json([
            'items' => $items,
            'activa' => Campanas::activa($tid),
            'vigente_id' => optional(Campanas::vigente($tid))->id,
            'sin_campana' => ($porCampana[0] ?? $this->metricasVacias())['ordenes'],
            'colores' => Campanas::COLORES,
        ]);
    }

    /** POST /botica/campanas — crear. */
    public function store(Request $request)
    {
        [$tid, $err] = $this->listo();
        if ($err) return $err;
        [$datos, $fallo] = $this->validar($request, null);
        if ($fallo) return response()->json(['message' => $fallo], 422);

        $id = DB::transaction(function () use ($tid, $datos, $request) {
            $hacerActual = $request->boolean('actual');
            if ($hacerActual) DB::table('campanas')->where('company_id', $tid)->update(['actual' => false, 'updated_at' => now()]);
            return DB::table('campanas')->insertGetId($datos + [
                'company_id' => $tid, 'estado' => 'abierta', 'actual' => $hacerActual,
                'created_at' => now(), 'updated_at' => now(),
            ]);
        });
        Log::info('campanas: creada', ['company_id' => $tid, 'id' => $id, 'nombre' => $datos['nombre'], 'user_id' => optional($request->user())->id]);
        return response()->json($this->fila($this->campana($tid, $id)), 201);
    }

    /** PUT /botica/campanas/{id} — editar nombre, marca, fechas, color, notas y orden. */
    public function update(Request $request, $id)
    {
        [$tid, $err] = $this->listo();
        if ($err) return $err;
        $c = $this->campana($tid, $id);
        if (! $c) return response()->json(['message' => 'Campaña no encontrada.'], 404);
        [$datos, $fallo] = $this->validar($request, $c);
        if ($fallo) return response()->json(['message' => $fallo], 422);

        DB::table('campanas')->where('id', $c->id)->update($datos + ['updated_at' => now()]);
        return response()->json($this->fila($this->campana($tid, $c->id)));
    }

    /** POST /botica/campanas/{id}/cerrar — deja de recibir órdenes; las suyas no se tocan. */
    public function cerrar(Request $request, $id)
    {
        [$tid, $err] = $this->listo();
        if ($err) return $err;
        $c = $this->campana($tid, $id);
        if (! $c) return response()->json(['message' => 'Campaña no encontrada.'], 404);
        $cambios = ['estado' => 'cerrada', 'actual' => false, 'updated_at' => now()];
        // Si cierra antes de la fecha prevista, la fecha de cierre pasa a ser hoy (el rango que se ve es el real).
        if (! $c->fecha_fin || $c->fecha_fin > now()->toDateString()) $cambios['fecha_fin'] = now()->toDateString();
        DB::table('campanas')->where('id', $c->id)->update($cambios);
        Log::info('campanas: cerrada', ['company_id' => $tid, 'id' => $c->id, 'user_id' => optional($request->user())->id]);
        return response()->json($this->fila($this->campana($tid, $c->id)));
    }

    /** POST /botica/campanas/{id}/reabrir — vuelve a abierta (sin fecha de cierre). */
    public function reabrir(Request $request, $id)
    {
        [$tid, $err] = $this->listo();
        if ($err) return $err;
        $c = $this->campana($tid, $id);
        if (! $c) return response()->json(['message' => 'Campaña no encontrada.'], 404);
        $cambios = ['estado' => 'abierta', 'updated_at' => now()];
        if ($c->fecha_fin && $c->fecha_fin < now()->toDateString()) $cambios['fecha_fin'] = null;
        DB::table('campanas')->where('id', $c->id)->update($cambios);
        return response()->json($this->fila($this->campana($tid, $c->id)));
    }

    /** POST /botica/campanas/{id}/actual — la que recibe las órdenes nuevas cuando hay varias abiertas. */
    public function actual(Request $request, $id)
    {
        [$tid, $err] = $this->listo();
        if ($err) return $err;
        $c = $this->campana($tid, $id);
        if (! $c) return response()->json(['message' => 'Campaña no encontrada.'], 404);
        if ($c->estado !== 'abierta') return response()->json(['message' => 'Solo una campaña abierta puede ser la actual. Reábrela primero.'], 422);
        DB::transaction(function () use ($tid, $c) {
            DB::table('campanas')->where('company_id', $tid)->update(['actual' => false, 'updated_at' => now()]);
            DB::table('campanas')->where('id', $c->id)->update(['actual' => true, 'updated_at' => now()]);
        });
        return response()->json($this->fila($this->campana($tid, $c->id)));
    }

    /** DELETE /botica/campanas/{id} — solo si ninguna orden la usa. */
    public function destroy(Request $request, $id)
    {
        [$tid, $err] = $this->listo();
        if ($err) return $err;
        $c = $this->campana($tid, $id);
        if (! $c) return response()->json(['message' => 'Campaña no encontrada.'], 404);
        $n = DB::table('wa_pedidos')->where('company_id', $tid)->where('campana_id', $c->id)->count();
        if ($n > 0) {
            return response()->json(['message' => "La campaña «{$c->nombre}» tiene {$n} " . ($n === 1 ? 'orden' : 'órdenes') . '. Ciérrala, o pasa sus órdenes a otra campaña antes de eliminarla.'], 422);
        }
        DB::table('campanas')->where('id', $c->id)->delete();
        Log::info('campanas: eliminada', ['company_id' => $tid, 'id' => $c->id, 'nombre' => $c->nombre, 'user_id' => optional($request->user())->id]);
        return response()->json(['ok' => true]);
    }

    // ═════════════════════════ Resumen ═════════════════════════

    /**
     * GET /botica/campanas/resumen[?desde=YYYY-MM-DD&hasta=YYYY-MM-DD]
     * Cuánto rindió cada campaña (y las órdenes sin campaña). Con rango, solo
     * las órdenes creadas en esas fechas: sirve para comparar semanas iguales.
     */
    public function resumen(Request $request)
    {
        [$tid, $err] = $this->listo();
        if ($err) return $err;
        [$desde, $hasta, $fallo] = $this->rango($request);
        if ($fallo) return response()->json(['message' => $fallo], 422);

        $porCampana = $this->metricasPorCampana($tid, $desde, $hasta);
        $items = DB::table('campanas')->where('company_id', $tid)
            ->orderByDesc('actual')->orderByRaw("CASE WHEN estado = 'abierta' THEN 0 ELSE 1 END")
            ->orderByDesc('fecha_inicio')->orderByDesc('id')->get()
            ->map(fn ($c) => ['campana' => $this->fila($c)] + ($porCampana[(int) $c->id] ?? $this->metricasVacias()))
            ->values()->all();

        return response()->json([
            'items' => $items,
            'sin_campana' => $porCampana[0] ?? $this->metricasVacias(),
            'rango' => ['desde' => $desde, 'hasta' => $hasta],
            'con_costo' => Schema::hasColumn('products', 'cost'),
        ]);
    }

    /** GET /botica/campanas/{id}/resumen[?desde&hasta] — la ficha de una sola. */
    public function resumenDe(Request $request, $id)
    {
        [$tid, $err] = $this->listo();
        if ($err) return $err;
        $c = $this->campana($tid, $id);
        if (! $c) return response()->json(['message' => 'Campaña no encontrada.'], 404);
        [$desde, $hasta, $fallo] = $this->rango($request);
        if ($fallo) return response()->json(['message' => $fallo], 422);
        $m = $this->metricasPorCampana($tid, $desde, $hasta, (int) $c->id);
        return response()->json(['campana' => $this->fila($c), 'rango' => ['desde' => $desde, 'hasta' => $hasta], 'con_costo' => Schema::hasColumn('products', 'cost')]
            + ($m[(int) $c->id] ?? $this->metricasVacias()));
    }

    // ═════════════════════════ Asignación ═════════════════════════

    /**
     * POST /botica/campanas/asignar {campana_id|null, por_marca?, desde?, hasta?, solo_sin_campana?, previa?}
     * Pasa a una campaña (o quita la campaña, con null) las órdenes creadas en
     * el rango y/o las que no tienen campaña. Con `previa: true` solo cuenta.
     * Con `por_marca` solo cuentan las órdenes con algún perfume de la marca de
     * la campaña, y el rango pasa a ser opcional: en unas mismas fechas se venden
     * varias marcas. Hace falta al menos un criterio, para que un clic no mueva
     * todas las órdenes de la empresa.
     */
    public function asignar(Request $request)
    {
        [$tid, $err] = $this->listo();
        if ($err) return $err;
        [$desde, $hasta, $fallo] = $this->rango($request);
        if ($fallo) return response()->json(['message' => $fallo], 422);
        $soloSin = $request->boolean('solo_sin_campana');
        $porMarca = $request->boolean('por_marca');
        if (! $desde && ! $hasta && ! $soloSin && ! $porMarca) {
            return response()->json(['message' => 'Elige un rango de fechas o marca «solo las órdenes sin campaña».'], 422);
        }

        $campanaId = $request->input('campana_id');
        $campana = null;
        if ($campanaId !== null && $campanaId !== '') {
            $campana = $this->campana($tid, $campanaId);
            if (! $campana) return response()->json(['message' => 'Campaña no encontrada.'], 404);
        }
        $marca = $porMarca ? trim((string) ($campana->marca ?? '')) : '';
        if ($porMarca && $marca === '') {
            return response()->json(['message' => 'Esta campaña no tiene marca. Ponle una o elige un rango de fechas.'], 422);
        }

        $q = DB::table('wa_pedidos')->where('company_id', $tid);
        if ($desde) $q->where('created_at', '>=', $desde . ' 00:00:00');
        if ($hasta) $q->where('created_at', '<=', $hasta . ' 23:59:59');
        if ($soloSin) $q->whereNull('campana_id');
        if ($campana) $q->where(fn ($w) => $w->whereNull('campana_id')->orWhere('campana_id', '<>', $campana->id));

        $mixtas = 0;
        if ($marca !== '') {
            [$ids, $mixtas] = $this->ordenesDeMarca(clone $q, $tid, $marca);
            $q->whereIn('id', $ids);
        }

        if ($request->boolean('previa')) {
            $filas = (clone $q)->get(['id', 'estado', 'total', 'campana_id']);
            return response()->json([
                'n' => $filas->count(),
                'total' => round((float) $filas->sum(fn ($p) => (float) ($p->total ?? 0)), 2),
                'ya_en_otra' => $filas->filter(fn ($p) => $p->campana_id !== null)->count(),
                'mixtas' => $mixtas,
                'campana' => $campana ? $this->fila($campana) : null,
            ]);
        }

        $n = $q->update(['campana_id' => $campana ? (int) $campana->id : null, 'updated_at' => now()]);
        Log::info('campanas: asignación masiva', ['company_id' => $tid, 'campana_id' => $campana->id ?? null, 'n' => $n, 'desde' => $desde, 'hasta' => $hasta, 'solo_sin' => $soloSin, 'user_id' => optional($request->user())->id]);
        return response()->json(['ok' => true, 'n' => $n, 'campana' => $campana ? $this->fila($campana) : null]);
    }

    /** POST /botica/wa-pedidos/{id}/campana {campana_id|null} — cambio a mano de una orden. */
    public function deOrden(Request $request, $id)
    {
        [$tid, $err] = $this->listo();
        if ($err) return $err;
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('id', (int) $id)->first(['id', 'codigo', 'campana_id']);
        if (! $p) return response()->json(['message' => 'Orden no encontrada.'], 404);

        $campanaId = $request->input('campana_id');
        $campana = null;
        if ($campanaId !== null && $campanaId !== '') {
            $campana = $this->campana($tid, $campanaId);
            if (! $campana) return response()->json(['message' => 'Campaña no encontrada.'], 404);
        }
        DB::table('wa_pedidos')->where('id', $p->id)->update(['campana_id' => $campana ? (int) $campana->id : null, 'updated_at' => now()]);
        return response()->json(['ok' => true, 'campana' => $campana ? ['id' => (int) $campana->id, 'nombre' => $campana->nombre, 'color' => Campanas::color($campana->color)] : null]);
    }

    /**
     * Ids de las órdenes con algún perfume de la marca, y cuántas llevan además
     * otras marcas. En perfumería la marca es la categoría del producto.
     *
     * @return array{0:int[],1:int}
     */
    private function ordenesDeMarca($q, int $tid, string $marca): array
    {
        $deLaMarca = DB::table('products as p')
            ->join('categories as c', 'c.id', '=', 'p.category_id')
            ->where('p.company_id', $tid)
            ->whereRaw('LOWER(c.name) = ?', [mb_strtolower($marca)])
            ->pluck('p.id')->map(fn ($id) => (int) $id)->flip();

        $ids = [];
        $mixtas = 0;
        foreach ($q->get(['id', 'items']) as $orden) {
            $lineas = is_string($orden->items) ? json_decode($orden->items, true) : $orden->items;
            $productos = array_map(fn ($l) => (int) ($l['product_id'] ?? 0), is_array($lineas) ? $lineas : []);
            $propios = array_filter($productos, fn ($id) => $deLaMarca->has($id));
            if (! $propios) continue;
            $ids[] = (int) $orden->id;
            if (count($propios) < count($productos)) $mixtas++;
        }

        return [$ids, $mixtas];
    }

    // ═════════════════════════ Internos ═════════════════════════

    /** Campos del alta/edición ya limpios, o el mensaje de lo que falta. */
    private function validar(Request $request, ?object $actual): array
    {
        $datos = [];
        $nombre = mb_substr(trim((string) $request->input('nombre', $actual->nombre ?? '')), 0, 120);
        if ($nombre === '') return [[], 'Escribe el nombre de la campaña (por ejemplo, la marca y el mes).'];
        $datos['nombre'] = $nombre;

        if ($request->has('marca') || ! $actual) {
            $marca = mb_substr(trim((string) $request->input('marca', '')), 0, 120);
            $datos['marca'] = $marca !== '' ? $marca : null;
        }

        $inicio = (string) $request->input('fecha_inicio', $actual->fecha_inicio ?? now()->toDateString());
        if (! $this->esFecha($inicio)) return [[], 'La fecha de inicio no es válida (usa AAAA-MM-DD).'];
        $datos['fecha_inicio'] = $inicio;

        $fin = $request->has('fecha_fin') ? (string) $request->input('fecha_fin', '') : (string) ($actual->fecha_fin ?? '');
        if ($fin !== '' && ! $this->esFecha($fin)) return [[], 'La fecha de cierre no es válida (usa AAAA-MM-DD).'];
        if ($fin !== '' && $fin < $inicio) return [[], 'La fecha de cierre no puede ser anterior a la de inicio.'];
        $datos['fecha_fin'] = $fin !== '' ? $fin : null;

        if ($request->has('color')) {
            $color = (string) $request->input('color', '');
            if ($color !== '' && Campanas::color($color) === null) return [[], 'Ese color no está en la paleta.'];
            $datos['color'] = Campanas::color($color);
        }
        if ($request->has('notas')) {
            $notas = mb_substr(trim((string) $request->input('notas', '')), 0, 1000);
            $datos['notas'] = $notas !== '' ? $notas : null;
        }
        if ($request->has('orden')) $datos['orden'] = (int) $request->input('orden', 0);
        return [$datos, null];
    }

    private function esFecha(string $v): bool
    {
        return (bool) preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) && checkdate((int) substr($v, 5, 2), (int) substr($v, 8, 2), (int) substr($v, 0, 4));
    }

    /** [desde, hasta, error] del query/body: fechas AAAA-MM-DD o null. */
    private function rango(Request $request): array
    {
        $desde = trim((string) $request->input('desde', ''));
        $hasta = trim((string) $request->input('hasta', ''));
        if ($desde !== '' && ! $this->esFecha($desde)) return [null, null, 'La fecha «desde» no es válida.'];
        if ($hasta !== '' && ! $this->esFecha($hasta)) return [null, null, 'La fecha «hasta» no es válida.'];
        if ($desde !== '' && $hasta !== '' && $hasta < $desde) return [null, null, 'El rango está al revés: «hasta» es anterior a «desde».'];
        return [$desde ?: null, $hasta ?: null, null];
    }

    private function fila(object $c): array
    {
        return [
            'id' => (int) $c->id,
            'nombre' => $c->nombre,
            'marca' => $c->marca,
            'fecha_inicio' => (string) $c->fecha_inicio,
            'fecha_fin' => $c->fecha_fin ? (string) $c->fecha_fin : null,
            'estado' => $c->estado,
            'actual' => (bool) $c->actual,
            'color' => Campanas::color($c->color),
            'notas' => $c->notas,
            'orden' => (int) $c->orden,
            'creado_at' => (string) $c->created_at,
        ];
    }

    private function metricasVacias(): array
    {
        return [
            'ordenes' => 0, 'vendidas' => 0, 'pendientes' => 0, 'rechazadas' => 0,
            'unidades' => 0, 'total_vendido' => 0.0, 'pendiente' => 0.0, 'ticket_promedio' => null,
            'utilidad' => null, 'items_sin_costo' => 0,
        ];
    }

    /**
     * Cifras por campaña a partir de las órdenes NO archivadas de la empresa
     * (clave 0 = sin campaña). Con `$solo` se limita a una campaña.
     *
     * - vendidas / total_vendido / unidades: órdenes que ya son venta (pagado,
     *   en camino, entregado, o con comprobante emitido).
     * - pendientes / pendiente: esperan el pago o el cobro en tienda.
     * - rechazadas: rechazadas, anuladas o vencidas.
     * - ticket_promedio = total_vendido / vendidas.
     * - utilidad = Σ (precio − costo) × cantidad de lo vendido, con el costo de
     *   la ficha del producto; null si la base no tiene `products.cost`.
     *   `items_sin_costo` dice cuántas líneas no tenían costo (van con costo 0).
     */
    private function metricasPorCampana(int $tid, ?string $desde, ?string $hasta, ?int $solo = null): array
    {
        $q = DB::table('wa_pedidos')->where('company_id', $tid);
        if (Schema::hasColumn('wa_pedidos', 'archivado_at')) $q->whereNull('archivado_at');
        if ($desde) $q->where('created_at', '>=', $desde . ' 00:00:00');
        if ($hasta) $q->where('created_at', '<=', $hasta . ' 23:59:59');
        if ($solo !== null) $q->where('campana_id', $solo);
        $filas = $q->get(['id', 'estado', 'total', 'items', 'sale_id', 'campana_id']);

        $conCosto = Schema::hasColumn('products', 'cost');
        $costos = [];
        if ($conCosto) {
            $ids = [];
            foreach ($filas as $p) {
                foreach ((array) (json_decode((string) $p->items, true) ?: []) as $it) {
                    if (! empty($it['product_id'])) $ids[(int) $it['product_id']] = true;
                }
            }
            if ($ids) {
                $costos = DB::table('products')->where('company_id', $tid)->whereIn('id', array_keys($ids))
                    ->pluck('cost', 'id')->map(fn ($v) => $v === null ? null : (float) $v)->all();
            }
        }

        $out = [];
        foreach ($filas as $p) {
            $k = (int) ($p->campana_id ?? 0);
            $m = $out[$k] ?? $this->metricasVacias() + ['_utilidad' => 0.0];
            $m['ordenes']++;
            $total = (float) ($p->total ?? 0);
            $vendida = $p->sale_id || in_array($p->estado, self::VENDIDAS, true);
            if ($vendida) {
                $m['vendidas']++;
                $m['total_vendido'] += $total;
                foreach ((array) (json_decode((string) $p->items, true) ?: []) as $it) {
                    $qty = (int) ($it['qty'] ?? 0);
                    $m['unidades'] += $qty;
                    if ($conCosto) {
                        $pid = (int) ($it['product_id'] ?? 0);
                        $costo = $costos[$pid] ?? null;
                        if ($costo === null || $costo <= 0) { $m['items_sin_costo']++; $costo = 0.0; }
                        $m['_utilidad'] += ((float) ($it['precio'] ?? 0) - $costo) * $qty;
                    }
                }
            } elseif (in_array($p->estado, self::RECHAZADAS, true)) {
                $m['rechazadas']++;
            } elseif (in_array($p->estado, self::PENDIENTES, true)) {
                $m['pendientes']++;
                $m['pendiente'] += $total;
            } else {
                // Pasos del bot (armando, pago…): aún no es ni pendiente de validar ni venta.
                $m['pendientes']++;
                $m['pendiente'] += $total;
            }
            $out[$k] = $m;
        }
        foreach ($out as $k => $m) {
            $m['total_vendido'] = round($m['total_vendido'], 2);
            $m['pendiente'] = round($m['pendiente'], 2);
            $m['ticket_promedio'] = $m['vendidas'] > 0 ? round($m['total_vendido'] / $m['vendidas'], 2) : null;
            $m['utilidad'] = $conCosto ? round($m['_utilidad'], 2) : null;
            unset($m['_utilidad']);
            $out[$k] = $m;
        }
        return $out;
    }
}
