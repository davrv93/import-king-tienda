<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

/**
 * Finanzas del plan micro — funciones 92, 151 y 149.
 *
 * Caja responde «cuánto hay». Este módulo responde «cuánto voy a necesitar»:
 *
 *   92  Calendario financiero  → qué pagos vienen, qué día, y si la caja
 *                                proyectada llega a cada uno.
 *   151 Punto de equilibrio    → cuánto hay que vender AL DÍA para no perder,
 *                                con los tres pasos a la vista.
 *   149 Gasto con foto         → el recibo se adjunta al registrar el gasto;
 *                                el filtro «Sin foto» dice qué quedó sin
 *                                sustento y de quién.
 *
 * NADA se inventa. Cada endpoint devuelve `disponible: false` con un `motivo`
 * legible cuando le falta un insumo, en vez de un promedio o un cero. Las tres
 * ausencias que importan:
 *   · sin presupuesto cargado  → no hay punto de equilibrio, se pide cargarlo
 *   · sin día de pago en una línea → no va al calendario, va a «asignar día»
 *   · sin lote enlazado en la venta → ese ítem no entra al margen, y se dice
 *     cuántas ventas quedaron fuera
 *
 * EL MARGEN SALE DEL LOTE, NUNCA DE products.cost. En buena parte del catálogo
 * `products.cost` está por CAJA mientras el precio de venta es por unidad: el
 * costo puede mentir hasta 34×, y un punto de equilibrio construido sobre ese
 * número manda a un negocio a vender a pérdida creyendo que gana. El único
 * costo confiable es el del lote con el que efectivamente salió el producto:
 * sale_items.product_lot_id → product_lots.cost.
 *
 * La aritmética de la pantalla (proyección semanal, semáforo, simulaciones)
 * vive en frontend/src/core/finanzas.js, pura y con tests. Acá se devuelven
 * los HECHOS; la vista los compone.
 */
class FinanceController extends Controller
{
    /** Ventana del «ritmo» del negocio para proyectar el excedente diario. */
    private const DIAS_RITMO = 30;

    /** Tamaño máximo de la foto del recibo (8 MB: una foto de celular cabe). */
    private const FOTO_MAX_BYTES = 8388608;

    private const FOTO_MIMES = [
        'image/jpeg', 'image/pjpeg', 'image/png', 'image/webp',
        'image/heic', 'image/heif', 'application/pdf',
    ];

    private function tenantId(): int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        $id = (int) ($t->id ?? 0);
        if ($id <= 0) abort(403, 'Tenant no resuelto.');
        return $id;
    }

    private function periodo(Request $r): string
    {
        $p = (string) $r->query('periodo', '');
        return preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $p) ? $p : now()->format('Y-m');
    }

    /** [primer día, último día] de un periodo YYYY-MM. */
    private function rango(string $periodo): array
    {
        return [$periodo . '-01', date('Y-m-t', strtotime($periodo . '-01'))];
    }

    /** Estados de venta que NO cuentan: una venta anulada no vendió nada. */
    private function ventasVigentes($query, string $alias = 'sales')
    {
        return $query->whereNotIn($alias . '.status', ['anulado', 'anulada', 'cancelado']);
    }

    /* ═════════════════════════════════════════════════════════════════════
     * 92 · GET /finanzas/calendario?periodo=YYYY-MM
     *
     * Los pagos que vienen, la caja de hoy y el ritmo del negocio. La
     * proyección semanal la arma la vista con core/finanzas.js: acá van los
     * hechos crudos para que ese cálculo sea auditable y testeable.
     * ═════════════════════════════════════════════════════════════════════ */
    public function calendario(Request $request)
    {
        $tid = $this->tenantId();
        $periodo = $this->periodo($request);
        [$ini, $fin] = $this->rango($periodo);
        $diasMes = (int) date('t', strtotime($ini));
        $hoy = now()->toDateString();

        /* ── Compromisos con fecha ───────────────────────────────────────── */
        $compromisos = [];

        // (a) Facturas de proveedor: cuentas por pagar con vencimiento y saldo.
        if (Schema::hasTable('accounts_payable')) {
            $q = DB::table('accounts_payable as ap')
                ->leftJoin('providers as p', 'p.id', '=', 'ap.provider_id')
                ->whereNotNull('ap.due_date')
                ->whereBetween('ap.due_date', [$ini, $fin])
                ->whereRaw('(ap.amount - coalesce(ap.paid_amount, 0)) > 0.005')
                ->select('ap.id', 'ap.document', 'ap.amount', 'ap.paid_amount', 'ap.due_date',
                         'ap.status', 'p.name as provider_name');
            // DB::table() se salta el scope de Eloquent: el company_id va a mano.
            if (Schema::hasColumn('accounts_payable', 'company_id')) $q->where('ap.company_id', $tid);
            foreach ($q->orderBy('ap.due_date')->get() as $ap) {
                $saldo = round((float) $ap->amount - (float) $ap->paid_amount, 2);
                $fecha = substr((string) $ap->due_date, 0, 10);
                $compromisos[] = [
                    'id' => 'ap-' . $ap->id,
                    'tipo' => 'proveedor',
                    'etiqueta' => $ap->provider_name ?: 'Proveedor',
                    'detalle' => $ap->document ?: null,
                    'monto' => $saldo,
                    'fecha' => $fecha,
                    'dia' => (int) substr($fecha, 8, 2),
                    'vencido' => $fecha < $hoy,
                    'ref_id' => (int) $ap->id,
                ];
            }
        }

        // (b) Líneas FIJAS del presupuesto que ya tienen día de pago asignado.
        $tieneDiaPago = Schema::hasColumn('expense_budgets', 'dia_pago');
        $lineas = DB::table('expense_budgets')
            ->where('company_id', $tid)->where('periodo', $periodo)
            ->where('tipo', 'fijo')
            ->where('monto_presupuestado', '>', 0)
            ->orderBy('linea')->get();

        $sinDiaPago = [];
        $montoSinDia = 0.0;
        foreach ($lineas as $l) {
            $dia = $tieneDiaPago ? ($l->dia_pago === null ? null : (int) $l->dia_pago) : null;
            $monto = round((float) $l->monto_presupuestado, 2);
            if ($dia === null) {
                // Sin día no hay casilla en el calendario. Se lista aparte para
                // que alguien lo asigne, en vez de colgarlo del día 1 o del 15
                // y hacer pasar una suposición por un compromiso.
                $sinDiaPago[] = ['id' => (int) $l->id, 'linea' => $l->linea, 'monto' => $monto];
                $montoSinDia += $monto;
                continue;
            }
            // Día 31 en un mes de 30: se paga el último día. Nunca una fecha
            // que no existe.
            $diaReal = max(1, min($dia, $diasMes));
            $fecha = $periodo . '-' . str_pad((string) $diaReal, 2, '0', STR_PAD_LEFT);
            $compromisos[] = [
                'id' => 'eb-' . $l->id,
                'tipo' => 'fijo',
                'etiqueta' => $l->linea,
                'detalle' => 'Gasto fijo del presupuesto',
                'monto' => $monto,
                'fecha' => $fecha,
                'dia' => $diaReal,
                'vencido' => $fecha < $hoy,
                'ref_id' => (int) $l->id,
            ];
        }

        usort($compromisos, fn ($a, $b) => [$a['fecha'], $a['etiqueta']] <=> [$b['fecha'], $b['etiqueta']]);

        $totalProgramado = round(array_sum(array_column($compromisos, 'monto')), 2);
        $mayorDia = null;
        $mayorMonto = 0.0;
        $porDia = [];
        foreach ($compromisos as $c) {
            $porDia[$c['dia']] = ($porDia[$c['dia']] ?? 0) + $c['monto'];
        }
        foreach ($porDia as $d => $m) {
            if ($m > $mayorMonto) { $mayorMonto = $m; $mayorDia = (int) $d; }
        }

        /* ── Caja de hoy ─────────────────────────────────────────────────── */
        $caja = $this->cajaHoy($tid);

        /* ── Ritmo: cuánto deja un día normal, antes de los pagos ─────────── */
        $margen = $this->margenDelRango($tid, date('Y-m-d', strtotime('-' . (self::DIAS_RITMO - 1) . ' days')), $hoy);
        $ventas30 = $this->ventasDelRango($tid, date('Y-m-d', strtotime('-' . (self::DIAS_RITMO - 1) . ' days')), $hoy);

        // Gastos del mes que NO están en el calendario: si se restaran también
        // acá, las líneas fijas CON día de pago se cobrarían dos veces (una en
        // su casilla y otra en el excedente diario).
        $variables = (float) DB::table('expense_budgets')
            ->where('company_id', $tid)->where('periodo', $periodo)
            ->where('tipo', 'variable')->sum('monto_presupuestado');
        $noProgramados = round($montoSinDia + $variables, 2);

        $excedenteDiario = null;
        $motivoRitmo = null;
        if ($margen['pct'] === null) {
            $motivoRitmo = 'sin_margen';
        } else {
            $excedenteDiario = round(
                ($ventas30 * $margen['pct'] / 100 / self::DIAS_RITMO) - ($noProgramados / max(1, $diasMes)),
                2
            );
        }

        return response()->json([
            'periodo' => $periodo,
            'hoy' => $hoy,
            'dias_mes' => $diasMes,
            'compromisos' => $compromisos,
            'sin_dia_pago' => $sinDiaPago,
            'totales' => [
                'programado' => $totalProgramado,
                'n_compromisos' => count($compromisos),
                'n_sin_dia_pago' => count($sinDiaPago),
                'monto_sin_dia_pago' => round($montoSinDia, 2),
                'mayor_dia' => $mayorDia,
                'mayor_monto' => round($mayorMonto, 2),
            ],
            'caja_hoy' => $caja,
            'ritmo' => [
                'dias' => self::DIAS_RITMO,
                'ventas' => round($ventas30, 2),
                'margen_pct' => $margen['pct'],
                'gastos_no_programados_mes' => $noProgramados,
                'excedente_diario' => $excedenteDiario,
                'excedente_mes' => $excedenteDiario === null ? null : round($excedenteDiario * $diasMes, 2),
                'motivo' => $motivoRitmo,
            ],
            'margen' => $margen,
        ]);
    }

    /* ═════════════════════════════════════════════════════════════════════
     * 92 · PUT /finanzas/lineas/{id}/dia-pago   { "dia": 10 | null }
     *
     * La captura que faltaba: qué día del mes se paga cada línea fija. Se
     * guarda el DÍA, no una fecha: el alquiler es «el 10», todos los meses.
     * `dia: null` la devuelve a «sin día de pago».
     * ═════════════════════════════════════════════════════════════════════ */
    public function asignarDiaPago(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! Schema::hasColumn('expense_budgets', 'dia_pago')) {
            return response()->json(['message' => 'Falta la migración del día de pago en esta instancia.'], 503);
        }

        $linea = DB::table('expense_budgets')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $linea) return response()->json(['message' => 'La línea no existe.'], 404);

        $raw = $request->input('dia');
        if ($raw === null || $raw === '') {
            $dia = null;
        } else {
            $dia = (int) $raw;
            if ($dia < 1 || $dia > 31) {
                return response()->json(['message' => 'El día de pago va del 1 al 31.'], 422);
            }
        }

        DB::table('expense_budgets')->where('id', $linea->id)
            ->update(['dia_pago' => $dia, 'updated_at' => now()]);

        return response()->json(DB::table('expense_budgets')->where('id', $linea->id)->first());
    }

    /* ═════════════════════════════════════════════════════════════════════
     * 151 · GET /finanzas/punto-equilibrio?periodo=YYYY-MM
     *
     *   gastos fijos del mes ÷ días con venta = cuesta abrir un día
     *   ese costo ÷ margen real               = cuánto hay que VENDER
     *
     * Los tres pasos van en la respuesta con sus insumos: un dueño no confía
     * en una cifra que no puede desarmar, y con razón.
     * ═════════════════════════════════════════════════════════════════════ */
    public function puntoEquilibrio(Request $request)
    {
        $tid = $this->tenantId();
        $periodo = $this->periodo($request);
        [$ini, $fin] = $this->rango($periodo);
        $hoy = now()->toDateString();
        // En el mes en curso el corte es hoy: contar los días que faltan como
        // «días que abres» bajaría artificialmente el costo por día.
        $corte = min($fin, $hoy) < $ini ? $fin : min($fin, $hoy);

        $lineasFijas = DB::table('expense_budgets')
            ->where('company_id', $tid)->where('periodo', $periodo)
            ->where('tipo', 'fijo')->where('monto_presupuestado', '>', 0)
            ->orderByDesc('monto_presupuestado')->orderBy('linea')
            ->get(['id', 'linea', 'monto_presupuestado', 'naturaleza', 'observacion']);

        $gastosFijos = round((float) $lineasFijas->sum('monto_presupuestado'), 2);

        // Ventas del mes, día a día: sirven para contar los días que abres y
        // para la barra de «18 días por encima · 8 por debajo».
        $porDia = $this->ventasPorDia($tid, $ini, $corte);
        $diasConVenta = count($porDia);

        $margen = $this->margenDelRango($tid, $ini, $corte);

        $base = [
            'periodo' => $periodo,
            'corte' => $corte,
            'gastos_fijos' => [
                'total' => $gastosFijos,
                'n_lineas' => $lineasFijas->count(),
                'lineas' => $lineasFijas->map(fn ($l) => [
                    'id' => (int) $l->id,
                    'linea' => $l->linea,
                    'monto' => round((float) $l->monto_presupuestado, 2),
                ])->values(),
            ],
            'dias_con_venta' => $diasConVenta,
            'margen' => $margen,
            'ventas_por_dia' => $porDia,
        ];

        // ── Las tres ausencias que se declaran, no se rellenan ─────────────
        if ($gastosFijos <= 0) {
            return response()->json($base + [
                'disponible' => false,
                'motivo' => 'sin_presupuesto',
                'mensaje' => 'Sin gastos fijos cargados no hay punto de equilibrio. Carga el presupuesto del mes (alquiler, planilla, servicios) y la cifra sale sola.',
            ]);
        }
        if ($diasConVenta <= 0) {
            return response()->json($base + [
                'disponible' => false,
                'motivo' => 'sin_dias_con_venta',
                'mensaje' => 'Este mes todavía no hay un solo día con venta: no hay contra qué medir.',
            ]);
        }
        if ($margen['pct'] === null) {
            return response()->json($base + [
                'disponible' => false,
                'motivo' => 'sin_margen',
                'mensaje' => 'Ninguna venta del mes tiene lote enlazado, así que el margen real no se puede calcular. El costo de la ficha del producto no sirve acá: está por caja en buena parte del catálogo.',
            ]);
        }
        if ($margen['pct'] <= 0) {
            return response()->json($base + [
                'disponible' => false,
                'motivo' => 'margen_no_positivo',
                'mensaje' => 'El margen del mes es ' . $margen['pct'] . ' %: vender más no acerca el equilibrio, lo aleja. El problema no es el volumen, son los precios o los costos.',
            ]);
        }

        $costoDia = round($gastosFijos / $diasConVenta, 2);
        $ventaDiaria = round($costoDia / ($margen['pct'] / 100), 2);

        $ventaHoy = 0.0;
        foreach ($porDia as $d) if ($d['fecha'] === $hoy) $ventaHoy = (float) $d['venta'];
        $diferencia = round($ventaHoy - $ventaDiaria, 2);

        $encima = 0; $debajo = 0;
        foreach ($porDia as $d) {
            if ((float) $d['venta'] >= $ventaDiaria) $encima++; else $debajo++;
        }

        return response()->json($base + [
            'disponible' => true,
            'motivo' => null,
            'costo_dia' => $costoDia,
            'venta_diaria' => $ventaDiaria,
            'hoy' => [
                'fecha' => $hoy,
                'venta' => round($ventaHoy, 2),
                'diferencia' => $diferencia,
                'cubierto' => $diferencia >= 0,
                'utilidad' => round($diferencia * $margen['pct'] / 100, 2),
                'en_periodo' => substr($hoy, 0, 7) === $periodo,
            ],
            'resumen_dias' => ['encima' => $encima, 'debajo' => $debajo],
        ]);
    }

    /* ═════════════════════════════════════════════════════════════════════
     * 149 · GET /finanzas/gastos?periodo=YYYY-MM&filtro=sin_foto
     * ═════════════════════════════════════════════════════════════════════ */
    public function gastos(Request $request)
    {
        $tid = $this->tenantId();
        $periodo = $this->periodo($request);
        [$ini, $fin] = $this->rango($periodo);
        $tieneFoto = Schema::hasColumn('expense_entries', 'foto_path');

        $cols = ['e.id', 'e.fecha', 'e.concepto', 'e.monto', 'e.medio_pago', 'e.comprobante',
                 'e.proveedor', 'e.budget_id', 'e.cash_movement_id', 'e.origen', 'e.user_id',
                 'b.linea', 'b.tipo as linea_tipo'];
        if ($tieneFoto) array_push($cols, 'e.foto_path', 'e.foto_mime', 'e.foto_nombre', 'e.foto_size');
        if (Schema::hasTable('users')) $cols[] = 'u.name as user_name';

        $q = DB::table('expense_entries as e')
            ->leftJoin('expense_budgets as b', 'b.id', '=', 'e.budget_id')
            ->where('e.company_id', $tid)
            ->whereBetween('e.fecha', [$ini, $fin]);
        if (Schema::hasTable('users')) $q->leftJoin('users as u', 'u.id', '=', 'e.user_id');

        $todos = $q->orderByDesc('e.fecha')->orderByDesc('e.id')->limit(500)->get($cols);

        $rows = $todos->map(function ($g) use ($tieneFoto) {
            $origen = $g->origen ?? 'manual';
            return [
                'id' => (int) $g->id,
                'fecha' => substr((string) $g->fecha, 0, 10),
                'concepto' => $g->concepto,
                'monto' => round((float) $g->monto, 2),
                'medio_pago' => $g->medio_pago,
                'comprobante' => $g->comprobante,
                'proveedor' => $g->proveedor,
                'budget_id' => $g->budget_id ? (int) $g->budget_id : null,
                'linea' => $g->linea,
                'cash_movement_id' => $g->cash_movement_id ? (int) $g->cash_movement_id : null,
                'origen' => $origen,
                // Lo que viene de Personal no se toca desde acá: se corrige en
                // su módulo y el gasto se mueve solo.
                'bloqueado' => in_array($origen, ['planilla_pago', 'planilla_adelanto'], true),
                'user_name' => $g->user_name ?? null,
                'tiene_foto' => $tieneFoto ? ! empty($g->foto_path) : false,
                'foto_nombre' => $tieneFoto ? $g->foto_nombre : null,
                'foto_mime' => $tieneFoto ? $g->foto_mime : null,
                'foto_size' => $tieneFoto && $g->foto_size !== null ? (int) $g->foto_size : null,
            ];
        })->values();

        $filtro = (string) $request->query('filtro', 'todos');
        $filtradas = $filtro === 'sin_foto' ? $rows->where('tiene_foto', false)->values()
            : ($filtro === 'con_foto' ? $rows->where('tiene_foto', true)->values() : $rows);

        $presupuestado = round((float) DB::table('expense_budgets')
            ->where('company_id', $tid)->where('periodo', $periodo)->sum('monto_presupuestado'), 2);

        return response()->json([
            'periodo' => $periodo,
            'filtro' => in_array($filtro, ['todos', 'sin_foto', 'con_foto'], true) ? $filtro : 'todos',
            'rows' => $filtradas,
            'totales' => [
                'n' => $rows->count(),
                'total' => round((float) $rows->sum('monto'), 2),
                'sin_foto' => $rows->where('tiene_foto', false)->count(),
                'presupuestado' => $presupuestado,
                'soporte_foto' => $tieneFoto,
            ],
            // Las líneas del periodo, para el desplegable del formulario y para
            // la tarjeta «Línea Movilidad: S/ 358 de S/ 500».
            'lineas' => $this->lineasConGasto($tid, $periodo, $ini, $fin),
        ]);
    }

    /* ═════════════════════════════════════════════════════════════════════
     * 149 · POST /finanzas/gastos    (multipart/form-data)
     *
     * Lo registra quien paga, desde el celular, con la foto del recibo en el
     * mismo envío. Con `medio_pago = efectivo_caja` además SALE DEL CAJÓN: se
     * crea el movimiento de caja y se ajusta el esperado del turno, para que
     * nadie tenga que digitarlo dos veces.
     * ═════════════════════════════════════════════════════════════════════ */
    public function registrarGasto(Request $request)
    {
        $tid = $this->tenantId();

        $monto = round((float) $request->input('monto', 0), 2);
        if ($monto <= 0) return response()->json(['message' => 'El monto debe ser mayor a cero.'], 422);
        $concepto = trim((string) $request->input('concepto'));
        if ($concepto === '') return response()->json(['message' => 'Indica el concepto del gasto.'], 422);

        $fecha = trim((string) $request->input('fecha')) ?: now()->toDateString();
        if (! preg_match('/^\d{4}-\d{2}-\d{2}$/', $fecha)) $fecha = now()->toDateString();

        $budgetId = $request->input('budget_id') ?: null;
        if ($budgetId) {
            $ok = DB::table('expense_budgets')->where('company_id', $tid)->where('id', (int) $budgetId)->exists();
            if (! $ok) return response()->json(['message' => 'La línea presupuestada no existe.'], 422);
            $budgetId = (int) $budgetId;
        }

        $medio = $this->normalizaMedio($request->input('medio_pago'));

        if ($request->hasFile('foto')) {
            $err = $this->validaFoto($request->file('foto'));
            if ($err) return response()->json(['message' => $err], 422);
        }

        $sesion = null;
        if ($medio === 'efectivo_caja') {
            $sesion = $this->sesionAbierta($tid);
            if (! $sesion) {
                return response()->json([
                    'message' => 'No hay caja abierta: no se puede sacar efectivo del cajón. Ábrela, o registra el gasto como Yape, transferencia o «del bolsillo».',
                ], 422);
            }
        }

        $entryId = DB::transaction(function () use ($tid, $request, $concepto, $monto, $fecha, $budgetId, $medio, $sesion) {
            $id = DB::table('expense_entries')->insertGetId([
                'company_id' => $tid,
                'budget_id' => $budgetId,
                'fecha' => $fecha,
                'concepto' => $concepto,
                'monto' => $monto,
                'medio_pago' => $medio,
                'comprobante' => trim((string) $request->input('comprobante')) ?: null,
                'proveedor' => trim((string) $request->input('proveedor')) ?: null,
                'cash_movement_id' => null,
                'user_id' => $request->user()->id ?? null,
                'origen' => 'manual',
                'created_at' => now(), 'updated_at' => now(),
            ]);

            // El gasto primero, el movimiento después: así el payload del
            // movimiento puede llevar el id real del gasto, que es la marca
            // que impide contarlo dos veces en el control de gastos.
            if ($sesion) {
                $movId = $this->movimientoDeCaja($request, $sesion, $concepto, $monto, $id);
                if ($movId) {
                    DB::table('expense_entries')->where('id', $id)
                        ->update(['cash_movement_id' => $movId, 'updated_at' => now()]);
                }
            }
            return $id;
        });

        if ($request->hasFile('foto')) {
            $this->guardaFoto($tid, $entryId, $request->file('foto'));
        }

        return response()->json($this->gastoPayload($tid, $entryId), 201);
    }

    /* ═════════════════════════════════════════════════════════════════════
     * 149 · POST /finanzas/gastos/{id}/foto   (multipart)
     * El botón «Adjuntar» de la fila sin foto: el gasto ya está, faltaba el
     * respaldo.
     * ═════════════════════════════════════════════════════════════════════ */
    public function subirFoto(Request $request, $id)
    {
        $tid = $this->tenantId();
        $gasto = DB::table('expense_entries')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $gasto) return response()->json(['message' => 'El gasto no existe.'], 404);
        if (! Schema::hasColumn('expense_entries', 'foto_path')) {
            return response()->json(['message' => 'Falta la migración de la foto del gasto en esta instancia.'], 503);
        }
        if (! $request->hasFile('foto')) {
            return response()->json(['message' => 'Adjunta la foto del recibo.'], 422);
        }
        $err = $this->validaFoto($request->file('foto'));
        if ($err) return response()->json(['message' => $err], 422);

        if (! $this->guardaFoto($tid, (int) $gasto->id, $request->file('foto'))) {
            return response()->json(['message' => 'No se pudo guardar la foto. Intenta de nuevo.'], 500);
        }
        return response()->json($this->gastoPayload($tid, (int) $gasto->id));
    }

    /* ═════════════════════════════════════════════════════════════════════
     * 149 · GET /finanzas/gastos/{id}/foto
     * Sirve la imagen desde el bucket PRIVADO, con la sesión del usuario y el
     * scope del tenant. No es una URL pública: mismo patrón que la evidencia
     * de lotes (ProductLotController@evidence).
     * ═════════════════════════════════════════════════════════════════════ */
    public function foto($id)
    {
        $tid = $this->tenantId();
        $gasto = DB::table('expense_entries')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $gasto || empty($gasto->foto_path)) {
            return response()->json(['message' => 'Este gasto no tiene foto adjunta.'], 404);
        }

        $path = $gasto->foto_path;
        foreach (['s3', 'local'] as $disk) {
            try {
                if (Storage::disk($disk)->exists($path)) {
                    $binary = Storage::disk($disk)->get($path);
                    $nombre = str_replace('"', '', (string) ($gasto->foto_nombre ?: ('recibo-' . $gasto->id)));
                    return response($binary, 200, [
                        'Content-Type' => $gasto->foto_mime ?: 'application/octet-stream',
                        'Content-Disposition' => 'inline; filename="' . $nombre . '"',
                        'Cache-Control' => 'private, max-age=300',
                    ]);
                }
            } catch (\Throwable $e) {
                Log::warning('FinanceController@foto disco ' . $disk . ': ' . $e->getMessage());
            }
        }

        return response()->json(['message' => 'La foto ya no está disponible en el almacenamiento.'], 404);
    }

    /* ══════════════════ Piezas internas ═══════════════════════════════════ */

    /**
     * MARGEN REAL DEL RANGO — el número que sostiene todo el módulo.
     *
     * Solo entran los ítems con `product_lot_id`: el costo del LOTE es el
     * único que corresponde a la unidad que efectivamente salió. `products.cost`
     * está por caja en buena parte del catálogo y llega a mentir 34×.
     *
     * Lo que queda fuera NO se estima: se cuenta y se declara, para que quien
     * lee la cifra sepa sobre qué porcentaje de sus ventas está construida.
     */
    private function margenDelRango(int $tid, string $desde, string $hasta): array
    {
        $vacio = [
            'pct' => null, 'venta_con_lote' => 0.0, 'costo_con_lote' => 0.0,
            'items_con_lote' => 0, 'items_sin_lote' => 0,
            'ventas_evaluadas' => 0, 'ventas_sin_lote' => 0, 'cobertura_pct' => null,
            'motivo' => 'sin_ventas',
        ];
        if (! Schema::hasTable('sale_items') || ! Schema::hasTable('product_lots')) {
            return array_merge($vacio, ['motivo' => 'sin_tablas']);
        }

        $base = fn () => $this->ventasVigentes(
            DB::table('sale_items as si')->join('sales as s', 's.id', '=', 'si.sale_id')
                ->where('s.company_id', $tid)
                ->whereBetween(DB::raw('date(s.created_at)'), [$desde, $hasta]),
            's'
        );

        // Con lote: venta neta y costo real (costo del lote × cantidad).
        $conLote = $base()
            ->join('product_lots as pl', 'pl.id', '=', 'si.product_lot_id')
            ->selectRaw('coalesce(sum(si.total), 0) as venta,
                         coalesce(sum(pl.cost * si.qty), 0) as costo,
                         count(*) as n,
                         count(distinct si.sale_id) as ventas')
            ->first();

        // Sin lote: se cuentan, no se estiman.
        $sinLote = $base()->whereNull('si.product_lot_id')
            ->selectRaw('count(*) as n, count(distinct si.sale_id) as ventas, coalesce(sum(si.total), 0) as venta')
            ->first();

        $venta = round((float) ($conLote->venta ?? 0), 2);
        $costo = round((float) ($conLote->costo ?? 0), 2);
        $itemsCon = (int) ($conLote->n ?? 0);
        $itemsSin = (int) ($sinLote->n ?? 0);
        $ventaSin = round((float) ($sinLote->venta ?? 0), 2);
        $totalVenta = round($venta + $ventaSin, 2);

        $out = [
            'venta_con_lote' => $venta,
            'costo_con_lote' => $costo,
            'venta_sin_lote' => $ventaSin,
            'items_con_lote' => $itemsCon,
            'items_sin_lote' => $itemsSin,
            'ventas_evaluadas' => (int) ($conLote->ventas ?? 0),
            'ventas_sin_lote' => (int) ($sinLote->ventas ?? 0),
            'cobertura_pct' => $totalVenta > 0 ? round($venta / $totalVenta * 100, 1) : null,
            'desde' => $desde, 'hasta' => $hasta,
        ];

        if ($venta <= 0) {
            return array_merge($out, [
                'pct' => null,
                'motivo' => $itemsSin > 0 ? 'todo_sin_lote' : 'sin_ventas',
            ]);
        }

        return array_merge($out, [
            'pct' => round(($venta - $costo) / $venta * 100, 1),
            'motivo' => null,
        ]);
    }

    /** Venta vigente del rango (sin anuladas). */
    private function ventasDelRango(int $tid, string $desde, string $hasta): float
    {
        return (float) $this->ventasVigentes(
            DB::table('sales')->where('company_id', $tid)
                ->whereBetween(DB::raw('date(created_at)'), [$desde, $hasta])
        )->sum('total');
    }

    /** Ventas día a día del rango: solo los días que SÍ tuvieron venta. */
    private function ventasPorDia(int $tid, string $desde, string $hasta): array
    {
        $rows = $this->ventasVigentes(
            DB::table('sales')->where('company_id', $tid)
                ->whereBetween(DB::raw('date(created_at)'), [$desde, $hasta])
        )->selectRaw("to_char(created_at, 'YYYY-MM-DD') as fecha, sum(total) as venta, count(*) as n")
            ->groupBy('fecha')->orderBy('fecha')->get();

        return $rows->map(fn ($r) => [
            'fecha' => $r->fecha,
            'venta' => round((float) $r->venta, 2),
            'n' => (int) $r->n,
        ])->values()->all();
    }

    /** Caja de la sesión abierta: efectivo esperado ahora mismo. */
    private function cajaHoy(int $tid): array
    {
        if (! Schema::hasTable('cash_sessions')) {
            return ['monto' => null, 'fuente' => 'sin_tabla', 'session_id' => null];
        }
        $q = DB::table('cash_sessions')->where('status', 'open');
        if (Schema::hasColumn('cash_sessions', 'company_id')) $q->where('company_id', $tid);
        $sesiones = $q->orderByDesc('id')->get(['id', 'code', 'expected_cash', 'opening_amount']);

        if ($sesiones->isEmpty()) {
            // Sin caja abierta no hay «cuánto hay»: la proyección arranca en
            // cero y la pantalla pide abrir caja, en vez de suponer un saldo.
            return ['monto' => null, 'fuente' => 'sin_caja_abierta', 'session_id' => null];
        }
        return [
            'monto' => round((float) $sesiones->sum('expected_cash'), 2),
            'fuente' => 'sesion_abierta',
            'session_id' => (int) $sesiones->first()->id,
            'n_sesiones' => $sesiones->count(),
        ];
    }

    private function sesionAbierta(int $tid)
    {
        if (! Schema::hasTable('cash_sessions')) return null;
        $q = DB::table('cash_sessions')->where('status', 'open');
        if (Schema::hasColumn('cash_sessions', 'company_id')) $q->where('company_id', $tid);
        return $q->orderByDesc('id')->first();
    }

    /**
     * Movimiento de caja del gasto pagado con efectivo del cajón.
     *
     * Réplica deliberada de CashSessionController@movement (el importe de un
     * gasto entra NEGATIVO y baja el esperado del turno). `expense_entry_id` en
     * el payload es la marca que impide contarlo dos veces en el control de
     * gastos: ExpensesController lo excluye de la suma de caja chica porque ya
     * está como expense_entry.
     */
    private function movimientoDeCaja(Request $request, $sesion, string $concepto, float $monto, int $entryId): ?int
    {
        if (! Schema::hasTable('cash_movements')) return null;

        $movId = DB::table('cash_movements')->insertGetId([
            'cash_session_id' => $sesion->id,
            'code' => 'MOV-' . date('Ymd-His') . '-' . rand(100, 999),
            'type' => 'gasto',
            'method' => 'efectivo',
            'amount' => -1 * $monto,
            'reason' => mb_substr('Gasto: ' . $concepto, 0, 200),
            'reference' => null,
            'user_id' => $request->user()->id ?? null,
            'user_name' => $request->user()->name ?? null,
            'approval_status' => $monto >= 500 ? 'pending' : 'none',
            'payload_json' => json_encode(['origen' => 'finanzas_gasto', 'expense_entry_id' => $entryId]),
            'created_at' => now(), 'updated_at' => now(),
        ]);

        if (Schema::hasColumn('cash_sessions', 'expected_cash')) {
            DB::table('cash_sessions')->where('id', $sesion->id)->update([
                'expected_cash' => round((float) $sesion->expected_cash - $monto, 2),
                'updated_at' => now(),
            ]);
        }
        return $movId;
    }

    /** Foto del recibo a MinIO (`s3`), con respaldo en `local` si el bucket
     *  falla: perder el respaldo por un bucket caído sería el peor final para
     *  la única función de este módulo que depende de que alguien la alimente. */
    private function guardaFoto(int $tid, int $entryId, $file): bool
    {
        if (! Schema::hasColumn('expense_entries', 'foto_path')) return false;

        $nombre = $file->getClientOriginalName() ?: 'recibo';
        $safe = preg_replace('/[^A-Za-z0-9._-]/', '_', $nombre);
        $key = 'expense-receipts/' . $tid . '/' . $entryId . '/' . date('Ymd-His') . '-' . $safe;

        $bytes = @file_get_contents($file->getRealPath());
        if ($bytes === false) return false;

        $guardado = false;
        try {
            Storage::disk('s3')->put($key, $bytes);
            $guardado = true;
        } catch (\Throwable $e) {
            Log::warning('FinanceController foto s3 falló, usando local: ' . $e->getMessage());
            try {
                Storage::disk('local')->put($key, $bytes);
                $guardado = true;
            } catch (\Throwable $e2) {
                Log::error('FinanceController foto local también falló: ' . $e2->getMessage());
            }
        }
        if (! $guardado) return false;

        DB::table('expense_entries')->where('id', $entryId)->where('company_id', $tid)->update([
            'foto_path' => $key,
            'foto_mime' => $file->getClientMimeType() ?: 'application/octet-stream',
            'foto_nombre' => mb_substr($nombre, 0, 200),
            'foto_size' => (int) strlen($bytes),
            'updated_at' => now(),
        ]);
        return true;
    }

    /** Mensaje de error si la foto no sirve; null si está bien. */
    private function validaFoto($file): ?string
    {
        if (! $file || ! $file->isValid()) return 'La foto no llegó completa. Intenta de nuevo.';
        if ($file->getSize() > self::FOTO_MAX_BYTES) {
            return 'La foto no puede pesar más de 8 MB.';
        }
        $mime = strtolower((string) $file->getClientMimeType());
        $ext = strtolower((string) $file->getClientOriginalExtension());
        // El HEIC del iPhone llega a veces como application/octet-stream: se
        // acepta por extensión antes de rechazar un recibo legítimo.
        $extOk = in_array($ext, ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'pdf'], true);
        if (! in_array($mime, self::FOTO_MIMES, true) && ! $extOk) {
            return 'Sube una imagen (JPG, PNG, WEBP, HEIC) o un PDF del recibo.';
        }
        return null;
    }

    /** Una fila de gasto tal como la devuelve el listado. */
    private function gastoPayload(int $tid, int $id): array
    {
        $g = DB::table('expense_entries as e')
            ->leftJoin('expense_budgets as b', 'b.id', '=', 'e.budget_id')
            ->where('e.company_id', $tid)->where('e.id', $id)
            ->first(['e.*', 'b.linea']);
        if (! $g) return ['id' => $id];
        return [
            'id' => (int) $g->id,
            'fecha' => substr((string) $g->fecha, 0, 10),
            'concepto' => $g->concepto,
            'monto' => round((float) $g->monto, 2),
            'medio_pago' => $g->medio_pago,
            'budget_id' => $g->budget_id ? (int) $g->budget_id : null,
            'linea' => $g->linea,
            'cash_movement_id' => $g->cash_movement_id ? (int) $g->cash_movement_id : null,
            'origen' => $g->origen ?? 'manual',
            'bloqueado' => in_array($g->origen ?? 'manual', ['planilla_pago', 'planilla_adelanto'], true),
            'tiene_foto' => ! empty($g->foto_path ?? null),
            'foto_nombre' => $g->foto_nombre ?? null,
            'foto_mime' => $g->foto_mime ?? null,
            'foto_size' => isset($g->foto_size) && $g->foto_size !== null ? (int) $g->foto_size : null,
        ];
    }

    /** Líneas del periodo con lo presupuestado y lo ya gastado. */
    private function lineasConGasto(int $tid, string $periodo, string $ini, string $fin): array
    {
        $tieneDiaPago = Schema::hasColumn('expense_budgets', 'dia_pago');
        $lineas = DB::table('expense_budgets')
            ->where('company_id', $tid)->where('periodo', $periodo)
            ->orderBy('tipo')->orderBy('linea')->get();

        $gastado = DB::table('expense_entries')
            ->where('company_id', $tid)->whereBetween('fecha', [$ini, $fin])
            ->selectRaw('budget_id, sum(monto) as total')->groupBy('budget_id')
            ->pluck('total', 'budget_id');

        return $lineas->map(function ($l) use ($gastado, $tieneDiaPago) {
            $p = round((float) $l->monto_presupuestado, 2);
            $g = round((float) ($gastado[$l->id] ?? 0), 2);
            return [
                'id' => (int) $l->id,
                'linea' => $l->linea,
                'tipo' => $l->tipo,
                'dia_pago' => $tieneDiaPago && $l->dia_pago !== null ? (int) $l->dia_pago : null,
                'presupuestado' => $p,
                'gastado' => $g,
                'saldo' => round($p - $g, 2),
                'avance_pct' => $p > 0 ? round($g / $p * 100, 1) : null,
            ];
        })->values()->all();
    }

    /** Medios de pago del formulario del artboard. */
    private function normalizaMedio($valor): string
    {
        $m = strtolower(trim((string) $valor));
        $mapa = [
            'efectivo_caja' => 'efectivo_caja', 'efectivo de caja' => 'efectivo_caja',
            'efectivo' => 'efectivo_caja',
            'yape' => 'yape', 'plin' => 'plin',
            'transferencia' => 'transferencia', 'transfer' => 'transferencia',
            'bolsillo' => 'bolsillo', 'del bolsillo' => 'bolsillo',
        ];
        return $mapa[$m] ?? 'bolsillo';
    }
}
