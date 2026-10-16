<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Estado de resultados: presupuesto contra real, por mes y acumulado.
 *
 * Responde la pregunta del dueño: «gano 10 mil, pero la materia prima me cuesta
 * 7 mil — ¿me conviene?». Para partir la utilidad en BRUTA y NETA hace falta
 * saber si cada línea es costo de vender o gasto de operar; ese es el eje
 * `expense_budgets.naturaleza`, distinto de `tipo` (fijo/variable).
 *
 *   Ventas − Costo de ventas = UTILIDAD BRUTA
 *   Utilidad bruta − Gastos operativos = UTILIDAD NETA
 *
 * ── Sobre el costo real de lo vendido ────────────────────────────────────────
 * El costo se toma de los LOTES, no de `products.cost`. Medido en producción:
 * `products.cost` suele estar en unidad de EMPAQUE (caja) mientras el lote está
 * en unidad de VENTA, y `sale_items.qty` también. Ejemplos reales: ALOPURINOL
 * 100 MG 7.50 contra 0.22 el lote (34×), GLUCOPHAGE XR 65.00 contra 2.17 (30×).
 * Costear con `products.cost` daría un costo 34 veces mayor que el real y una
 * utilidad bruta negativa. Por eso el lote manda y `products.cost` NO se usa
 * como reemplazo silencioso.
 *
 * El enlace exacto venta→lote (`sale_items.product_lot_id`) casi no está
 * poblado (9 de 36.676 en producción), así que se usa el costo del lote cuando
 * existe y, si no, el promedio ponderado por stock de los lotes de ese producto.
 * Lo que no alcanza ninguno de los dos NO se estima: se cuenta y se informa como
 * cobertura, para que nadie lea como dato lo que sería una suposición.
 */
class ProfitAndLossController extends Controller
{
    /**
     * Blindaje de rol (refactor de roles). Estado de resultados (financiero): SOLO gerencial (admin/contador).
     * El middleware `role` corre tras OAuth/Tenant, con el usuario ya fijado.
     */
    public function __construct()
    {
        $this->middleware('role:admin,contador');
    }

    private function tenantId(): int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return (int) ($t->id ?? 0) ?: abort(403, 'Tenant no resuelto.');
    }

    private function periodo(Request $r): string
    {
        $p = (string) $r->query('periodo', '');
        return preg_match('/^\d{4}-\d{2}$/', $p) ? $p : now()->format('Y-m');
    }

    /* ─── GET /apps/estado-resultados/resumen ─────────────────────────────── */
    public function resumen(Request $request)
    {
        $tid     = $this->tenantId();
        $periodo = $this->periodo($request);

        return response()->json($this->armarPeriodo($tid, $periodo) + [
            'sin_clasificar' => $this->lineasSinClasificar($tid, $periodo),
        ]);
    }

    /* ─── GET /apps/estado-resultados/acumulado ───────────────────────────── */
    public function acumulado(Request $request)
    {
        $tid  = $this->tenantId();
        $anio = (int) $request->query('anio', now()->format('Y'));
        if ($anio < 2000 || $anio > 2100) $anio = (int) now()->format('Y');

        // Solo meses ya transcurridos: proyectar un mes que no ocurrió daría una
        // fila con ceros que se lee como pérdida, no como "todavía no pasó".
        $hasta = ($anio === (int) now()->format('Y')) ? (int) now()->format('n') : 12;

        $meses = [];
        $acum  = [
            'ventas_pres' => 0.0, 'ventas_real' => 0.0,
            'cv_pres' => 0.0, 'cv_real' => 0.0,
            'go_pres' => 0.0, 'go_real' => 0.0,
            'cogs_lotes' => 0.0, 'ventas_con_costo' => 0.0, 'ventas_costeables' => 0.0,
        ];
        $hayCosto = false;   // ¿algún mes del año declaró costo de ventas?

        for ($m = 1; $m <= $hasta; $m++) {
            $p = sprintf('%04d-%02d', $anio, $m);
            $d = $this->armarPeriodo($tid, $p);

            $acum['ventas_pres']       += $d['ventas']['presupuestado'];
            $acum['ventas_real']       += $d['ventas']['real'];
            $acum['cv_pres']           += $d['costo_ventas']['presupuestado'];
            $acum['cv_real']           += $d['costo_ventas']['real'];
            $acum['go_pres']           += $d['gastos_operativos']['presupuestado'];
            $acum['go_real']           += $d['gastos_operativos']['real'];
            $acum['cogs_lotes']        += $d['costeo']['cogs'];
            $acum['ventas_con_costo']  += $d['costeo']['ventas_con_costo'];
            $acum['ventas_costeables'] += $d['costeo']['ventas_evaluadas'];
            if (! empty($d['costo_ventas']['lineas'])) $hayCosto = true;

            $meses[] = [
                'periodo'          => $p,
                'ventas'           => $d['ventas'],
                'costo_ventas'     => ['presupuestado' => $d['costo_ventas']['presupuestado'], 'real' => $d['costo_ventas']['real']],
                'utilidad_bruta'   => $d['utilidad_bruta'],
                'gastos_operativos'=> ['presupuestado' => $d['gastos_operativos']['presupuestado'], 'real' => $d['gastos_operativos']['real']],
                'utilidad_neta'    => $d['utilidad_neta'],
                'con_datos'        => $d['ventas']['real'] > 0 || $d['costo_ventas']['real'] > 0 || $d['gastos_operativos']['real'] > 0,
            ];
        }

        // Misma regla que en el mes: sin costo declarado la utilidad no existe.
        $ubPres = ($acum['ventas_pres'] > 0 && $acum['cv_pres'] > 0)
            ? $acum['ventas_pres'] - $acum['cv_pres'] : null;
        $ubReal = $hayCosto ? $acum['ventas_real'] - $acum['cv_real'] : null;

        return response()->json([
            'anio'  => $anio,
            'meses' => $meses,
            'total' => [
                'ventas'            => ['presupuestado' => round($acum['ventas_pres'], 2), 'real' => round($acum['ventas_real'], 2)],
                'costo_ventas'      => ['presupuestado' => round($acum['cv_pres'], 2), 'real' => round($acum['cv_real'], 2)],
                'utilidad_bruta'    => $this->utilidad($ubPres, $ubReal, $acum['ventas_pres'], $acum['ventas_real']),
                'gastos_operativos' => ['presupuestado' => round($acum['go_pres'], 2), 'real' => round($acum['go_real'], 2)],
                'utilidad_neta'     => $this->utilidad(
                    $ubPres === null ? null : $ubPres - $acum['go_pres'],
                    $ubReal === null ? null : $ubReal - $acum['go_real'],
                    $acum['ventas_pres'], $acum['ventas_real']),
            ],
            'costeo' => [
                'cogs'          => round($acum['cogs_lotes'], 2),
                'cobertura_pct' => $acum['ventas_costeables'] > 0
                    ? round($acum['ventas_con_costo'] / $acum['ventas_costeables'] * 100, 1) : null,
            ],
            'meses_con_datos' => count(array_filter($meses, fn ($m) => $m['con_datos'])),
        ]);
    }

    /* ─── POST /apps/estado-resultados/clasificar ─────────────────────────── */
    public function clasificar(Request $request)
    {
        $tid = $this->tenantId();
        $request->validate([
            'id'         => 'required|integer',
            'naturaleza' => 'required|in:costo_venta,gasto_operativo',
        ]);

        if (! Schema::hasColumn('expense_budgets', 'naturaleza')) {
            return response()->json(['message' => 'Falta la migración de naturaleza.'], 409);
        }

        // El filtro por company_id es obligatorio: DB::table() no pasa por el
        // scope de Eloquent, así que sin esto una empresa podría reclasificar la
        // línea de otra.
        $n = DB::table('expense_budgets')
            ->where('company_id', $tid)->where('id', (int) $request->input('id'))
            ->update(['naturaleza' => $request->input('naturaleza'), 'updated_at' => now()]);

        if (! $n) return response()->json(['message' => 'Línea no encontrada.'], 404);

        return response()->json(['ok' => true]);
    }

    /* ─── Armado de un período ────────────────────────────────────────────── */
    private function armarPeriodo(int $tid, string $periodo): array
    {
        [$ini, $fin] = [$periodo . '-01', date('Y-m-t', strtotime($periodo . '-01'))];

        $tieneNat = Schema::hasColumn('expense_budgets', 'naturaleza');

        $lineas = DB::table('expense_budgets')
            ->where('company_id', $tid)->where('periodo', $periodo)
            ->orderBy('linea')->get();

        $gastado = DB::table('expense_entries')
            ->where('company_id', $tid)->whereBetween('fecha', [$ini, $fin])
            ->selectRaw('budget_id, sum(monto) as total, count(*) as n')
            ->groupBy('budget_id')->get()->keyBy('budget_id');

        $grupos = ['costo_venta' => [], 'gasto_operativo' => []];
        $sumPres = ['costo_venta' => 0.0, 'gasto_operativo' => 0.0];
        $sumReal = ['costo_venta' => 0.0, 'gasto_operativo' => 0.0];

        foreach ($lineas as $l) {
            $nat = $tieneNat ? ($l->naturaleza ?? null) : null;
            if (! in_array($nat, ['costo_venta', 'gasto_operativo'], true)) continue;

            $p = (float) $l->monto_presupuestado;
            $g = (float) ($gastado[$l->id]->total ?? 0);
            $sumPres[$nat] += $p;
            $sumReal[$nat] += $g;

            $grupos[$nat][] = [
                'id'            => $l->id,
                'linea'         => $l->linea,
                'tipo'          => $l->tipo,
                'presupuestado' => round($p, 2),
                'real'          => round($g, 2),
                'diferencia'    => round($g - $p, 2),
                // Sin presupuesto el avance no está definido: null, no 0 ni 100.
                'avance_pct'    => $p > 0 ? round($g / $p * 100, 1) : null,
                'excedido'      => $p > 0 && $g > $p,
                'movimientos'   => (int) ($gastado[$l->id]->n ?? 0),
            ];
        }

        // Gastos de caja chica: viven en cash_movements y no se re-digitan. Son
        // operativos por naturaleza (movilidad, útiles).
        $gastoCaja = $this->gastoCajaChica($tid, $ini, $fin);
        $sumReal['gasto_operativo'] += $gastoCaja;

        // Gastos del período sin línea asignada: también son egresos reales.
        $sinLinea = (float) DB::table('expense_entries')
            ->where('company_id', $tid)->whereNull('budget_id')
            ->whereBetween('fecha', [$ini, $fin])->sum('monto');
        $sumReal['gasto_operativo'] += $sinLinea;

        $ventasReal = (float) DB::table('sales')->where('company_id', $tid)
            ->whereNotIn('status', ['anulado'])
            ->whereBetween(DB::raw('date(created_at)'), [$ini, $fin])->sum('total');

        $ventasPres = $this->metaVentas($tid, $periodo);

        $costeo = $this->costoRealVendido($tid, $ini, $fin);

        // Una utilidad bruta solo existe si el costo de ventas está DECLARADO.
        // Sin ninguna línea de costo, `ventas - 0` daría "100% de margen", que no
        // significa que se ganó todo: significa que no se cargó el costo. Se
        // devuelve null con su motivo, y la vista lo muestra como pendiente.
        $hayLineaCosto = count($grupos['costo_venta']) > 0;
        $ubPres = ($ventasPres > 0 && $sumPres['costo_venta'] > 0)
            ? $ventasPres - $sumPres['costo_venta'] : null;
        $ubReal = $hayLineaCosto ? $ventasReal - $sumReal['costo_venta'] : null;

        $motivo = null;
        if (! $hayLineaCosto) {
            $motivo = $lineas->isEmpty()
                ? 'Todavía no hay líneas de presupuesto para este mes.'
                : 'Ninguna línea está marcada como costo de ventas.';
        }

        return [
            'periodo' => $periodo,
            'ventas'  => ['presupuestado' => round($ventasPres, 2), 'real' => round($ventasReal, 2)],
            'costo_ventas' => [
                'presupuestado' => round($sumPres['costo_venta'], 2),
                'real'          => round($sumReal['costo_venta'], 2),
                'lineas'        => $grupos['costo_venta'],
            ],
            'utilidad_bruta' => $this->utilidad($ubPres, $ubReal, $ventasPres, $ventasReal) + ['motivo' => $motivo],
            'gastos_operativos' => [
                'presupuestado'  => round($sumPres['gasto_operativo'], 2),
                'real'           => round($sumReal['gasto_operativo'], 2),
                'lineas'         => $grupos['gasto_operativo'],
                'caja_chica'     => round($gastoCaja, 2),
                'sin_linea'      => round($sinLinea, 2),
            ],
            'utilidad_neta' => $this->utilidad(
                $ubPres === null ? null : $ubPres - $sumPres['gasto_operativo'],
                $ubReal === null ? null : $ubReal - $sumReal['gasto_operativo'],
                $ventasPres, $ventasReal
            ) + ['motivo' => $motivo],
            'costeo' => $costeo,
        ];
    }

    /** null en pres/real significa «no se puede calcular», nunca «vale cero». */
    private function utilidad(?float $pres, ?float $real, float $vPres, float $vReal): array
    {
        return [
            'presupuestado'       => $pres === null ? null : round($pres, 2),
            'real'                => $real === null ? null : round($real, 2),
            'diferencia'          => ($pres === null || $real === null) ? null : round($real - $pres, 2),
            'margen_presupuestado'=> ($pres !== null && $vPres > 0) ? round($pres / $vPres * 100, 1) : null,
            'margen_real'         => ($real !== null && $vReal > 0) ? round($real / $vReal * 100, 1) : null,
        ];
    }

    private function metaVentas(int $tid, string $periodo): float
    {
        // Reusa la meta mensual que ya existe en companies.config_json — la misma
        // que edita el tablero "Metas de ventas" y el Dashboard. Crear otra meta
        // en paralelo garantizaría que se desincronicen.
        $raw = DB::table('companies')->where('id', $tid)->value('config_json');
        $cfg = is_array($raw) ? $raw : (json_decode((string) $raw, true) ?: []);
        if (! is_array($cfg)) return 0.0;

        $porMes = (float) ($cfg['salesGoalsByMonth'][$periodo]['branchGoal'] ?? 0);
        if ($porMes > 0) return $porMes;

        // `monthly_goal` no lleva mes: solo vale para el mes en curso.
        return $periodo === now()->format('Y-m') ? (float) ($cfg['monthly_goal'] ?? 0) : 0.0;
    }

    private function gastoCajaChica(int $tid, string $ini, string $fin): float
    {
        if (! Schema::hasTable('cash_movements') || ! Schema::hasTable('cash_sessions')) return 0.0;

        return abs((float) DB::table('cash_movements as m')
            ->join('cash_sessions as s', 's.id', '=', 'm.cash_session_id')
            ->where('s.company_id', $tid)->where('m.type', 'gasto')
            ->whereBetween(DB::raw('date(m.created_at)'), [$ini, $fin])->sum('m.amount'));
    }

    /**
     * Costo real de lo vendido, tomado de los lotes. Devuelve además con cuánta
     * cobertura se calculó: sin ese dato el margen no es interpretable.
     */
    private function costoRealVendido(int $tid, string $ini, string $fin): array
    {
        $vacio = ['cogs' => 0.0, 'cobertura_pct' => null, 'ventas_con_costo' => 0.0,
                  'ventas_evaluadas' => 0.0, 'items_sin_costo' => 0, 'items' => 0,
                  'utilidad_bruta' => null, 'margen_pct' => null, 'disponible' => false];

        if (! Schema::hasTable('sale_items') || ! Schema::hasTable('product_lots')) return $vacio;

        $stockCol = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available'
                  : (Schema::hasColumn('product_lots', 'stock') ? 'stock' : null);
        if (! $stockCol) return $vacio;

        $servicio = Schema::hasColumn('products', 'is_service')
            ? 'coalesce(p.is_service, false)' : 'false';

        // Promedio ponderado por stock; si el producto quedó sin stock (todo
        // vendido) el ponderado es indefinido y cae al promedio simple de sus
        // lotes, que sigue siendo costo real de compra y no una estimación.
        $sql = "
            with costo_unitario as (
                select l.product_id,
                       coalesce(
                           sum(l.cost * greatest(l.$stockCol, 0)) / nullif(sum(greatest(l.$stockCol, 0)), 0),
                           avg(l.cost)
                       ) as unitario
                from product_lots l
                where l.cost > 0
                group by l.product_id
            )
            select
                coalesce(sum(si.qty * coalesce(lot.cost, cu.unitario)) filter (where coalesce(lot.cost, cu.unitario) is not null), 0) as cogs,
                coalesce(sum(si.qty * si.unit_price) filter (where coalesce(lot.cost, cu.unitario) is not null), 0) as ventas_con_costo,
                coalesce(sum(si.qty * si.unit_price) filter (where $servicio = false), 0) as ventas_evaluadas,
                count(*) filter (where coalesce(lot.cost, cu.unitario) is null and $servicio = false) as items_sin_costo,
                count(*) as items
            from sale_items si
            join sales s on s.id = si.sale_id
            left join products p on p.id = si.product_id
            left join product_lots lot on lot.id = si.product_lot_id and lot.cost > 0
            left join costo_unitario cu on cu.product_id = si.product_id
            where s.company_id = ?
              and s.status <> 'anulado'
              and date(s.created_at) between ? and ?
        ";

        try {
            $r = DB::selectOne($sql, [$tid, $ini, $fin]);
        } catch (\Throwable $e) {
            return $vacio;
        }
        if (! $r) return $vacio;

        $cogs      = round((float) $r->cogs, 2);
        $conCosto  = (float) $r->ventas_con_costo;
        $evaluadas = (float) $r->ventas_evaluadas;
        $cobertura = $evaluadas > 0 ? round($conCosto / $evaluadas * 100, 1) : null;

        // La utilidad bruta por costo real solo se publica si el costeo cubre la
        // mayor parte de lo vendido. Por debajo de eso el número diría que se
        // ganó casi todo, cuando lo cierto es que falta el costo.
        $confiable = $cobertura !== null && $cobertura >= 80;

        return [
            'cogs'             => $cogs,
            'cobertura_pct'    => $cobertura,
            'ventas_con_costo' => round($conCosto, 2),
            'ventas_evaluadas' => round($evaluadas, 2),
            'items_sin_costo'  => (int) $r->items_sin_costo,
            'items'            => (int) $r->items,
            'utilidad_bruta'   => $confiable ? round($conCosto - $cogs, 2) : null,
            'margen_pct'       => $confiable && $conCosto > 0
                ? round(($conCosto - $cogs) / $conCosto * 100, 1) : null,
            'disponible'       => $confiable,
        ];
    }

    private function lineasSinClasificar(int $tid, string $periodo): array
    {
        if (! Schema::hasColumn('expense_budgets', 'naturaleza')) return [];

        return DB::table('expense_budgets')
            ->where('company_id', $tid)->where('periodo', $periodo)
            ->where(function ($q) {
                $q->whereNull('naturaleza')->orWhereNotIn('naturaleza', ['costo_venta', 'gasto_operativo']);
            })
            ->orderBy('linea')
            ->get(['id', 'linea', 'tipo', 'monto_presupuestado'])
            ->map(fn ($l) => [
                'id' => $l->id, 'linea' => $l->linea, 'tipo' => $l->tipo,
                'presupuestado' => round((float) $l->monto_presupuestado, 2),
            ])->all();
    }
}
