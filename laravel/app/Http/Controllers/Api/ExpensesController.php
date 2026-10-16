<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Gastos fijos y variables contra presupuesto.
 *
 * Responde la pregunta que el dueño se hace a fin de mes: en qué me pasé, y
 * cómo quedaron los ingresos contra los egresos.
 *
 * Los gastos pagados por caja chica ya se registran en `cash_movements` con
 * tipo `gasto`; se suman al periodo SIN pedir que se vuelvan a digitar, y se
 * marcan como tales para que se note de dónde salen.
 */
class ExpensesController extends Controller
{
    /**
     * Blindaje de rol (refactor de roles). Gastos/presupuesto (financiero): SOLO gerencial (admin/contador).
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

    /* ─── GET /gastos/resumen ────────────────────────────────────────────── */
    public function resumen(Request $request)
    {
        $tid = $this->tenantId();
        $periodo = $this->periodo($request);
        [$ini, $fin] = [$periodo . '-01', date('Y-m-t', strtotime($periodo . '-01'))];

        $lineas = DB::table('expense_budgets')
            ->where('company_id', $tid)->where('periodo', $periodo)
            ->orderBy('tipo')->orderBy('linea')->get();

        // Gasto real imputado a cada línea
        $gastado = DB::table('expense_entries')
            ->where('company_id', $tid)->whereBetween('fecha', [$ini, $fin])
            ->selectRaw('budget_id, sum(monto) as total, count(*) as n')
            ->groupBy('budget_id')->get()->keyBy('budget_id');

        $filas = [];
        $totPres = 0.0; $totGas = 0.0;
        foreach ($lineas as $l) {
            $g = (float) ($gastado[$l->id]->total ?? 0);
            $p = (float) $l->monto_presupuestado;
            $totPres += $p; $totGas += $g;
            $filas[] = [
                'id' => $l->id, 'linea' => $l->linea, 'tipo' => $l->tipo,
                'presupuestado' => round($p, 2),
                'gastado' => round($g, 2),
                'saldo' => round($p - $g, 2),
                // Sin presupuesto asignado el avance no está definido: se informa
                // null en vez de un 0% o un 100% que darían una lectura falsa.
                'avance_pct' => $p > 0 ? round($g / $p * 100, 1) : null,
                'excedido' => $p > 0 && $g > $p,
                'movimientos' => (int) ($gastado[$l->id]->n ?? 0),
            ];
        }

        // Gastos del periodo sin línea presupuestada asignada
        $sinLinea = (float) DB::table('expense_entries')
            ->where('company_id', $tid)->whereNull('budget_id')
            ->whereBetween('fecha', [$ini, $fin])->sum('monto');

        // ── Ingresos vs egresos ───────────────────────────────────────────
        $ingresos = (float) DB::table('sales')->where('company_id', $tid)
            ->whereNotIn('status', ['anulado'])
            ->whereBetween(DB::raw('date(created_at)'), [$ini, $fin])->sum('total');

        // Gasto menor pagado por caja: vive en cash_movements y se suma aparte
        // para no exigir doble digitación. Los movimientos de PLANILLA se
        // excluyen: desde que Personal registra su propio expense_entry
        // (origen planilla_*), sumarlos aquí los contaría DOS veces.
        $gastoCaja = $this->gastoCajaDelRango($tid, $ini, $fin);

        $egresos = round($totGas + $sinLinea + $gastoCaja, 2);

        return response()->json([
            'periodo' => $periodo,
            'lineas' => $filas,
            'totales' => [
                'presupuestado' => round($totPres, 2),
                'gastado' => round($totGas, 2),
                'saldo' => round($totPres - $totGas, 2),
                'avance_pct' => $totPres > 0 ? round($totGas / $totPres * 100, 1) : null,
                'sin_linea' => round($sinLinea, 2),
                'gasto_caja' => round($gastoCaja, 2),
            ],
            'resultado' => [
                'ingresos' => round($ingresos, 2),
                'egresos' => $egresos,
                'margen' => round($ingresos - $egresos, 2),
                'margen_pct' => $ingresos > 0 ? round(($ingresos - $egresos) / $ingresos * 100, 1) : null,
            ],
        ]);
    }

    /** Gasto de caja chica del rango, EXCLUYENDO los movimientos que YA viven
     *  como expense_entry: los de planilla (origen planilla_*) y los que nacen
     *  del gasto con foto de Finanzas (payload expense_entry_id). En ambos
     *  casos el movimiento de caja y la fila de gasto son la MISMA plata; sin
     *  esta exclusión el egreso del periodo la contaría dos veces. */
    private function gastoCajaDelRango(int $tid, string $ini, string $fin): float
    {
        if (! Schema::hasTable('cash_movements') || ! Schema::hasTable('cash_sessions')) return 0.0;
        return abs((float) DB::table('cash_movements as m')
            ->join('cash_sessions as s', 's.id', '=', 'm.cash_session_id')
            ->where('s.company_id', $tid)->where('m.type', 'gasto')
            ->whereBetween(DB::raw('date(m.created_at)'), [$ini, $fin])
            ->whereRaw("coalesce(m.payload_json::text, '') not like '%worker_payment_id%'")
            ->whereRaw("coalesce(m.payload_json::text, '') not like '%worker_advance_id%'")
            ->whereRaw("coalesce(m.payload_json::text, '') not like '%expense_entry_id%'")
            ->sum('m.amount'));
    }

    /* ─── GET /gastos/presupuesto-anterior ───────────────────────────────────
       El último mes ANTERIOR al pedido que sí tiene líneas: la fuente del
       «Copiar presupuesto» cuando el mes nuevo nace vacío. */
    public function presupuestoAnterior(Request $request)
    {
        $tid = $this->tenantId();
        $periodo = $this->periodo($request);

        $origen = DB::table('expense_budgets')->where('company_id', $tid)
            ->where('periodo', '<', $periodo)->max('periodo');
        if (! $origen) return response()->json(['periodo' => null, 'lineas' => []]);

        $lineas = DB::table('expense_budgets')->where('company_id', $tid)
            ->where('periodo', $origen)->orderBy('linea')
            ->get(['linea', 'tipo', 'monto_presupuestado', 'naturaleza']);

        return response()->json([
            'periodo' => $origen,
            'lineas' => $lineas,
            'total' => round((float) $lineas->sum('monto_presupuestado'), 2),
        ]);
    }

    /* ─── POST /gastos/copiar-presupuesto ────────────────────────────────────
       Crea en el periodo destino las líneas elegidas (nombre+tipo+monto ya
       ajustados por el usuario). Solo LÍNEAS: los gastos jamás se copian. */
    public function copiarPresupuesto(Request $request)
    {
        $tid = $this->tenantId();
        $periodo = preg_match('/^\d{4}-\d{2}$/', (string) $request->input('periodo'))
            ? $request->input('periodo') : now()->format('Y-m');
        $lineas = (array) $request->input('lineas', []);
        if (! $lineas) return response()->json(['message' => 'Elige al menos una línea para copiar.'], 422);

        $creadas = 0; $total = 0.0;
        foreach ($lineas as $l) {
            $nombre = trim((string) ($l['linea'] ?? ''));
            if ($nombre === '') continue;
            $monto = round((float) ($l['monto'] ?? $l['monto_presupuestado'] ?? 0), 2);
            $existe = DB::table('expense_budgets')->where('company_id', $tid)
                ->where('periodo', $periodo)->whereRaw('lower(linea) = ?', [mb_strtolower($nombre)])->exists();
            if ($existe) continue; // el destino manda: no se pisa lo ya digitado
            DB::table('expense_budgets')->insert([
                'company_id' => $tid, 'linea' => $nombre,
                'tipo' => in_array($l['tipo'] ?? '', ['fijo', 'variable'], true) ? $l['tipo'] : 'fijo',
                'periodo' => $periodo, 'monto_presupuestado' => $monto,
                'naturaleza' => $l['naturaleza'] ?? null,
                'created_at' => now(), 'updated_at' => now(),
            ]);
            $creadas++; $total += $monto;
        }

        return response()->json(['ok' => true, 'creadas' => $creadas, 'total' => round($total, 2)]);
    }

    /* ─── GET /gastos/historico ──────────────────────────────────────────────
       Cierre mes a mes (presupuestado vs gastado) + la serie POR LÍNEA, para
       el gráfico del tab Histórico. Nada se recalcula distinto al resumen:
       gastado = entries del mes + caja chica (sin planilla duplicada). */
    public function historico(Request $request)
    {
        $tid = $this->tenantId();
        $h = (string) $request->query('hasta', $request->query('periodo', ''));
        $hasta = preg_match('/^\d{4}-\d{2}$/', $h) ? $h : now()->format('Y-m');
        $n = max(3, min(24, (int) $request->query('meses', 6)));

        $meses = [];
        $cursor = strtotime($hasta . '-01');
        for ($i = $n - 1; $i >= 0; $i--) {
            $meses[] = date('Y-m', strtotime("-$i month", $cursor));
        }
        [$iniTotal, $finTotal] = [$meses[0] . '-01', date('Y-m-t', strtotime(end($meses) . '-01'))];

        $presupuestos = DB::table('expense_budgets')->where('company_id', $tid)
            ->whereIn('periodo', $meses)
            ->selectRaw('periodo, sum(monto_presupuestado) as p')->groupBy('periodo')
            ->pluck('p', 'periodo');

        $gastosMes = DB::table('expense_entries')->where('company_id', $tid)
            ->whereBetween('fecha', [$iniTotal, $finTotal])
            ->selectRaw("to_char(fecha, 'YYYY-MM') as m, sum(monto) as g")->groupBy('m')
            ->pluck('g', 'm');

        $filas = [];
        foreach ($meses as $m) {
            [$ini, $fin] = [$m . '-01', date('Y-m-t', strtotime($m . '-01'))];
            $p = round((float) ($presupuestos[$m] ?? 0), 2);
            $g = round((float) ($gastosMes[$m] ?? 0) + $this->gastoCajaDelRango($tid, $ini, $fin), 2);
            $filas[] = [
                'periodo' => $m,
                'presupuestado' => $p,
                'gastado' => $g,
                'desviacion' => round($g - $p, 2),
                'cumplimiento' => $p > 0 ? round($g / $p * 100) : null,
                'en_curso' => $m === now()->format('Y-m'),
            ];
        }

        // Serie por línea: presupuesto y gasto imputado, mes a mes.
        $porLinea = DB::table('expense_budgets as b')
            ->leftJoin('expense_entries as e', 'e.budget_id', '=', 'b.id')
            ->where('b.company_id', $tid)->whereIn('b.periodo', $meses)
            ->selectRaw('b.linea, b.periodo, max(b.monto_presupuestado) as presupuestado, coalesce(sum(e.monto),0) as gastado')
            ->groupBy('b.linea', 'b.periodo')->orderBy('b.linea')->orderBy('b.periodo')
            ->get()->groupBy('linea')
            ->map(fn ($rows) => $rows->map(fn ($r) => [
                'periodo' => $r->periodo,
                'presupuestado' => round((float) $r->presupuestado, 2),
                'gastado' => round((float) $r->gastado, 2),
            ])->values());

        return response()->json(['meses' => $filas, 'por_linea' => $porLinea]);
    }

    /* ─── POST /gastos/lineas ────────────────────────────────────────────── */
    public function guardarLinea(Request $request)
    {
        $tid = $this->tenantId();
        $linea = trim((string) $request->input('linea'));
        if ($linea === '') return response()->json(['message' => 'Indica el nombre de la línea.'], 422);
        $periodo = preg_match('/^\d{4}-\d{2}$/', (string) $request->input('periodo'))
            ? $request->input('periodo') : now()->format('Y-m');
        $monto = round(max(0, (float) $request->input('monto_presupuestado', 0)), 2);
        $tipo = in_array($request->input('tipo'), ['fijo', 'variable'], true) ? $request->input('tipo') : 'fijo';

        $existe = DB::table('expense_budgets')->where('company_id', $tid)
            ->where('periodo', $periodo)->whereRaw('lower(linea) = ?', [mb_strtolower($linea)])->first();

        if ($existe) {
            DB::table('expense_budgets')->where('id', $existe->id)->update([
                'monto_presupuestado' => $monto, 'tipo' => $tipo,
                'observacion' => trim((string) $request->input('observacion')) ?: null,
                'updated_at' => now(),
            ]);
            return response()->json(DB::table('expense_budgets')->where('id', $existe->id)->first());
        }

        $id = DB::table('expense_budgets')->insertGetId([
            'company_id' => $tid, 'linea' => $linea, 'tipo' => $tipo, 'periodo' => $periodo,
            'monto_presupuestado' => $monto,
            'observacion' => trim((string) $request->input('observacion')) ?: null,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        return response()->json(DB::table('expense_budgets')->where('id', $id)->first(), 201);
    }

    /* ─── GET /gastos ────────────────────────────────────────────────────── */
    public function gastos(Request $request)
    {
        $tid = $this->tenantId();
        $periodo = $this->periodo($request);
        [$ini, $fin] = [$periodo . '-01', date('Y-m-t', strtotime($periodo . '-01'))];

        $rows = DB::table('expense_entries as e')
            ->leftJoin('expense_budgets as b', 'b.id', '=', 'e.budget_id')
            ->where('e.company_id', $tid)->whereBetween('e.fecha', [$ini, $fin])
            ->when($request->filled('budget_id'), fn ($q) => $q->where('e.budget_id', (int) $request->query('budget_id')))
            ->orderByDesc('e.fecha')->orderByDesc('e.id')->limit(500)
            ->get(['e.*', 'b.linea', 'b.tipo']);

        return response()->json([
            'rows' => $rows,
            'total' => round((float) $rows->sum('monto'), 2),
        ]);
    }

    /* ─── POST /gastos ───────────────────────────────────────────────────── */
    public function registrarGasto(Request $request)
    {
        $tid = $this->tenantId();
        $monto = round((float) $request->input('monto', 0), 2);
        if ($monto <= 0) return response()->json(['message' => 'El monto debe ser mayor a cero.'], 422);
        $concepto = trim((string) $request->input('concepto'));
        if ($concepto === '') return response()->json(['message' => 'Indica el concepto del gasto.'], 422);

        $budgetId = $request->input('budget_id') ?: null;
        if ($budgetId) {
            $ok = DB::table('expense_budgets')->where('company_id', $tid)->where('id', (int) $budgetId)->exists();
            if (! $ok) return response()->json(['message' => 'La línea presupuestada no existe.'], 422);
        }

        $id = DB::table('expense_entries')->insertGetId([
            'company_id' => $tid,
            'budget_id' => $budgetId ? (int) $budgetId : null,
            'fecha' => trim((string) $request->input('fecha')) ?: now()->toDateString(),
            'concepto' => $concepto,
            'monto' => $monto,
            'medio_pago' => trim((string) $request->input('medio_pago')) ?: 'efectivo',
            'comprobante' => trim((string) $request->input('comprobante')) ?: null,
            'proveedor' => trim((string) $request->input('proveedor')) ?: null,
            'user_id' => $request->user() ? ($request->user()->id ?? null) : null,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        return response()->json(DB::table('expense_entries')->where('id', $id)->first(), 201);
    }

    /* ─── PUT /gastos/{id} ───────────────────────────────────────────────── */
    public function actualizarGasto(Request $request, $id)
    {
        $tid = $this->tenantId();
        $gasto = DB::table('expense_entries')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $gasto) return response()->json(['message' => 'El gasto no existe.'], 404);
        if (in_array($gasto->origen ?? 'manual', ['planilla_pago', 'planilla_adelanto'], true)) {
            return response()->json(['message' => 'Este gasto lo generó Personal (planilla): se corrige desde ese módulo, no desde aquí.'], 422);
        }

        $monto = round((float) $request->input('monto', $gasto->monto), 2);
        if ($monto <= 0) return response()->json(['message' => 'El monto debe ser mayor a cero.'], 422);
        $concepto = trim((string) $request->input('concepto', $gasto->concepto));
        if ($concepto === '') return response()->json(['message' => 'Indica el concepto del gasto.'], 422);

        // budget_id puede venir null a propósito (quitar la línea): has()
        // distingue "no vino en el request" de "vino vacío".
        $budgetId = $gasto->budget_id;
        if ($request->has('budget_id')) {
            $budgetId = $request->input('budget_id') ?: null;
            if ($budgetId !== null) {
                $ok = DB::table('expense_budgets')->where('company_id', $tid)->where('id', (int) $budgetId)->exists();
                if (! $ok) return response()->json(['message' => 'La línea presupuestada no existe.'], 422);
                $budgetId = (int) $budgetId;
            }
        }

        DB::table('expense_entries')->where('id', $gasto->id)->update([
            'concepto' => $concepto,
            'monto' => $monto,
            'budget_id' => $budgetId,
            'fecha' => trim((string) $request->input('fecha', $gasto->fecha)) ?: $gasto->fecha,
            'medio_pago' => trim((string) $request->input('medio_pago', $gasto->medio_pago)) ?: 'efectivo',
            'comprobante' => trim((string) $request->input('comprobante', (string) $gasto->comprobante)) ?: null,
            'proveedor' => trim((string) $request->input('proveedor', (string) $gasto->proveedor)) ?: null,
            'updated_at' => now(),
        ]);
        return response()->json(DB::table('expense_entries')->where('id', $gasto->id)->first());
    }

    /* ─── DELETE /gastos/{id} ────────────────────────────────────────────── */
    public function eliminarGasto($id)
    {
        $tid = $this->tenantId();
        $gasto = DB::table('expense_entries')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $gasto) return response()->json(['message' => 'El gasto no existe.'], 404);
        if (in_array($gasto->origen ?? 'manual', ['planilla_pago', 'planilla_adelanto'], true)) {
            return response()->json(['message' => 'Este gasto lo generó Personal (planilla): anula el adelanto/pago desde ese módulo y el gasto se retira solo.'], 422);
        }
        DB::table('expense_entries')->where('id', $gasto->id)->delete();
        return response()->json(['ok' => true]);
    }

    /* ─── PUT /gastos/lineas/{id} ────────────────────────────────────────── */
    public function actualizarLinea(Request $request, $id)
    {
        $tid = $this->tenantId();
        $lineaRow = DB::table('expense_budgets')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $lineaRow) return response()->json(['message' => 'La línea no existe.'], 404);

        $nombre = trim((string) $request->input('linea', $lineaRow->linea));
        if ($nombre === '') return response()->json(['message' => 'Indica el nombre de la línea.'], 422);

        // Renombrar no puede chocar con otra línea del mismo período
        $choca = DB::table('expense_budgets')->where('company_id', $tid)
            ->where('periodo', $lineaRow->periodo)->where('id', '<>', $lineaRow->id)
            ->whereRaw('lower(linea) = ?', [mb_strtolower($nombre)])->exists();
        if ($choca) return response()->json(['message' => "Ya existe una línea «{$nombre}» en este período."], 422);

        $tipo = in_array($request->input('tipo'), ['fijo', 'variable'], true) ? $request->input('tipo') : $lineaRow->tipo;
        $monto = $request->has('monto_presupuestado')
            ? round(max(0, (float) $request->input('monto_presupuestado')), 2)
            : (float) $lineaRow->monto_presupuestado;

        DB::table('expense_budgets')->where('id', $lineaRow->id)->update([
            'linea' => $nombre, 'tipo' => $tipo, 'monto_presupuestado' => $monto,
            'observacion' => $request->has('observacion')
                ? (trim((string) $request->input('observacion')) ?: null)
                : $lineaRow->observacion,
            'updated_at' => now(),
        ]);
        return response()->json(DB::table('expense_budgets')->where('id', $lineaRow->id)->first());
    }

    /* ─── DELETE /gastos/lineas/{id} ─────────────────────────────────────── */
    public function eliminarLinea($id)
    {
        $tid = $this->tenantId();
        $lineaRow = DB::table('expense_budgets')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $lineaRow) return response()->json(['message' => 'La línea no existe.'], 404);

        // Los gastos imputados no se pierden: quedan «Sin línea» y se corrigen
        // desde la pestaña Gastos.
        DB::transaction(function () use ($tid, $lineaRow) {
            DB::table('expense_entries')->where('company_id', $tid)
                ->where('budget_id', $lineaRow->id)->update(['budget_id' => null, 'updated_at' => now()]);
            DB::table('expense_budgets')->where('id', $lineaRow->id)->delete();
        });
        return response()->json(['ok' => true]);
    }

    /* ─── GET /gastos/export ─────────────────────────────────────────────── */
    // Excel a la manera del resto del sistema: tabla HTML servida como
    // application/vnd.ms-excel (misma técnica que ReceivablesController).
    // Trae las dos pestañas — presupuesto y gastos — con sus totales.
    public function export(Request $request)
    {
        $tid = $this->tenantId();
        $periodo = $this->periodo($request);
        [$ini, $fin] = [$periodo . '-01', date('Y-m-t', strtotime($periodo . '-01'))];
        $r = $this->resumen($request)->getData(true);

        $gastos = DB::table('expense_entries as e')
            ->leftJoin('expense_budgets as b', 'b.id', '=', 'e.budget_id')
            ->where('e.company_id', $tid)->whereBetween('e.fecha', [$ini, $fin])
            ->orderByDesc('e.fecha')->orderByDesc('e.id')
            ->get(['e.*', 'b.linea']);

        $esc = fn ($v) => htmlspecialchars((string) $v, ENT_QUOTES, 'UTF-8');
        $n = fn ($v) => number_format((float) $v, 2, '.', ',');

        $h = '<html><head><meta charset="UTF-8"></head><body>';
        $h .= '<h2>Gastos y presupuesto — ' . $esc($periodo) . '</h2>';

        $h .= '<h3>Presupuesto</h3><table border="1"><tr><th>Línea</th><th>Tipo</th>'
            . '<th>Presupuestado</th><th>Gastado</th><th>Saldo</th><th>Avance %</th></tr>';
        foreach ($r['lineas'] as $l) {
            $h .= '<tr><td>' . $esc($l['linea']) . '</td><td>' . $esc($l['tipo']) . '</td>'
                . '<td align="right">' . $n($l['presupuestado']) . '</td>'
                . '<td align="right">' . $n($l['gastado']) . '</td>'
                . '<td align="right">' . $n($l['saldo']) . '</td>'
                . '<td align="right">' . ($l['avance_pct'] === null ? '—' : $l['avance_pct'] . '%') . '</td></tr>';
        }
        $t = $r['totales'];
        $h .= '<tr><td colspan="2"><b>Total</b></td>'
            . '<td align="right"><b>' . $n($t['presupuestado']) . '</b></td>'
            . '<td align="right"><b>' . $n($t['gastado']) . '</b></td>'
            . '<td align="right"><b>' . $n($t['saldo']) . '</b></td>'
            . '<td align="right"><b>' . ($t['avance_pct'] === null ? '—' : $t['avance_pct'] . '%') . '</b></td></tr></table>';

        $h .= '<br><h3>Gastos</h3><table border="1"><tr><th>Fecha</th><th>Concepto</th><th>Línea</th>'
            . '<th>Proveedor</th><th>Medio</th><th>Comprobante</th><th>Monto</th></tr>';
        foreach ($gastos as $g) {
            $h .= '<tr><td>' . $esc($g->fecha) . '</td><td>' . $esc($g->concepto) . '</td>'
                . '<td>' . $esc($g->linea ?: 'Sin línea') . '</td><td>' . $esc($g->proveedor) . '</td>'
                . '<td>' . $esc($g->medio_pago) . '</td><td>' . $esc($g->comprobante) . '</td>'
                . '<td align="right">' . $n($g->monto) . '</td></tr>';
        }
        $h .= '<tr><td colspan="6"><b>Total gastos</b></td><td align="right"><b>'
            . $n($gastos->sum('monto')) . '</b></td></tr></table>';

        $res = $r['resultado'];
        $h .= '<br><h3>Ingresos vs egresos</h3><table border="1">'
            . '<tr><td>Ingresos</td><td align="right">' . $n($res['ingresos']) . '</td></tr>'
            . '<tr><td>Egresos</td><td align="right">' . $n($res['egresos']) . '</td></tr>'
            . '<tr><td><b>Margen</b></td><td align="right"><b>' . $n($res['margen']) . '</b></td></tr></table>';
        $h .= '</body></html>';

        return response($h, 200, [
            'Content-Type' => 'application/vnd.ms-excel; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="gastos_' . $periodo . '.xls"',
        ]);
    }
}
