<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Adelantos y pagos de planilla.
 *
 * Dos reglas mandan acá:
 *
 * 1. El NETO lo calcula el servidor, siempre. Lo que mande el cliente se
 *    ignora: es plata de gente, no puede depender de un input manipulable.
 *
 * 2. Un adelanto se descuenta UNA sola vez. El pago y el marcado de sus
 *    adelantos ocurren en la misma transacción, y los adelantos se toman
 *    con lockForUpdate() para que dos pagos simultáneos no descuenten el
 *    mismo adelanto dos veces.
 *
 * Caja: si la plata sale del cajón (efectivo o yape) y la empresa activó
 * `personalAfectaCaja`, se registra un cash_movement de tipo `gasto` con el
 * id del pago/adelanto en payload_json. Ese es el enganche para cruzar la
 * planilla como GASTO del negocio en los reportes financieros.
 */
class PersonalPayrollController extends Controller
{
    /**
     * Blindaje de rol (refactor de roles). Adelantos y pagos de planilla (sueldos): SOLO admin (ver PersonalController).
     * El middleware `role` corre tras OAuth/Tenant, con el usuario ya fijado.
     */
    public function __construct()
    {
        $this->middleware('role:admin');
    }

    /** Métodos que salen del cajón del turno; lo demás sale del banco. */
    private const METODOS_CAJA = ['efectivo', 'yape'];

    private function tenantId(): int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return (int) ($t->id ?? 0) ?: abort(403, 'Tenant no resuelto.');
    }

    private function userId(Request $r)   { return $r->user() ? ($r->user()->id ?? null) : null; }
    private function userName(Request $r) { return $r->user() ? ($r->user()->name ?? 'Usuario') : 'Usuario'; }

    private function audit(Request $r, $entity, $id, $event, $payload = [])
    {
        if (! Schema::hasTable('worker_audit_events')) return;
        DB::table('worker_audit_events')->insert([
            'entity_type' => $entity, 'entity_id' => $id, 'event' => $event,
            'user_id' => $this->userId($r), 'user_name' => $this->userName($r),
            'ip_address' => $r->ip(), 'user_agent' => substr((string) $r->userAgent(), 0, 500),
            'payload_json' => json_encode($payload),
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    /** ¿La empresa usa el mismo cajón para pagar al personal? Por defecto NO. */
    private function afectaCaja(): bool
    {
        $tenant = app()->bound('tenant') ? app('tenant') : null;
        $raw = $tenant->config_json ?? null;
        $cfg = is_array($raw) ? $raw : (is_string($raw) ? (json_decode($raw, true) ?: []) : []);
        return (bool) ($cfg['personalAfectaCaja'] ?? false);
    }

    private function trabajador(int $tid, $id)
    {
        return DB::table('workers')->where('company_id', $tid)->where('id', (int) $id)->first();
    }

    /**
     * Registra la salida de dinero en la caja del turno. Devuelve el id del
     * movimiento, o null si la empresa no integra caja / el dinero no sale
     * del cajón. Lanza si integra caja pero no hay turno abierto: mejor
     * frenar el pago que dejar el arqueo descuadrado en silencio.
     */
    private function moverCaja(Request $request, int $tid, string $metodo, float $monto, string $motivo, array $payload)
    {
        if (! $this->afectaCaja() || ! in_array($metodo, self::METODOS_CAJA, true)) return null;
        if (! Schema::hasTable('cash_movements')) return null;

        $session = DB::table('cash_sessions')->where('company_id', $tid)->where('status', 'open')
            ->orderByDesc('id')->first();
        if (! $session) {
            throw new \RuntimeException(
                'La empresa descuenta los pagos de personal de la caja, pero no hay un turno abierto. '
                . 'Abre caja o registra el pago por transferencia.'
            );
        }

        $signed = -1 * $monto;   // siempre sale plata
        $movId = DB::table('cash_movements')->insertGetId([
            'cash_session_id' => $session->id,
            'code'            => 'PER-' . date('Ymd-His') . '-' . rand(100, 999),
            'type'            => 'gasto',
            'method'          => $metodo,
            'amount'          => $signed,
            'reason'          => $motivo,
            'reference'       => $payload['referencia'] ?? null,
            'user_id'         => $this->userId($request),
            'user_name'       => $this->userName($request),
            'approval_status' => abs($signed) >= 500 ? 'pending' : 'none',
            'payload_json'    => json_encode($payload),
            'created_at'      => now(),
            'updated_at'      => now(),
        ]);

        $col = $metodo === 'yape' ? 'expected_yape' : 'expected_cash';
        if (Schema::hasColumn('cash_sessions', $col)) {
            DB::table('cash_sessions')->where('id', $session->id)->update([
                $col => (float) $session->{$col} + $signed,
                'updated_at' => now(),
            ]);
        }
        return $movId;
    }

    /* ═══════════════════════ ADELANTOS ═══════════════════════════════════ */

    /** GET /personal/advances */
    public function advances(Request $request)
    {
        $tid = $this->tenantId();
        $q = DB::table('worker_advances as adv')
            ->join('workers as w', 'w.id', '=', 'adv.worker_id')
            ->where('adv.company_id', $tid)
            ->select('adv.*', 'w.nombres', 'w.apellidos', 'w.dni');

        if ($request->filled('worker_id')) $q->where('adv.worker_id', (int) $request->query('worker_id'));
        if ($request->filled('estado'))    $q->where('adv.estado', strtoupper($request->query('estado')));
        if ($request->filled('desde'))     $q->whereDate('adv.fecha', '>=', $request->query('desde'));
        if ($request->filled('hasta'))     $q->whereDate('adv.fecha', '<=', $request->query('hasta'));

        $rows = $q->orderByDesc('adv.fecha')->orderByDesc('adv.id')->limit(500)->get();

        return response()->json([
            'rows'   => $rows,
            'totals' => [
                'pendiente'  => round((float) $rows->where('estado', 'PENDIENTE')->sum('monto'), 2),
                'descontado' => round((float) $rows->where('estado', 'DESCONTADO')->sum('monto'), 2),
                'anulado'    => round((float) $rows->where('estado', 'ANULADO')->sum('monto'), 2),
                'count'      => $rows->count(),
            ],
        ]);
    }

    /** GET /personal/advances/{id} */
    public function advance(Request $request, $id)
    {
        $tid = $this->tenantId();
        $row = DB::table('worker_advances as adv')
            ->join('workers as w', 'w.id', '=', 'adv.worker_id')
            ->where('adv.company_id', $tid)->where('adv.id', (int) $id)
            ->select('adv.*', 'w.nombres', 'w.apellidos', 'w.dni')->first();
        if (! $row) return response()->json(['message' => 'Adelanto no encontrado.'], 404);
        return response()->json($row);
    }

    /** POST /personal/advances */
    /**
     * Registra el pago/adelanto como GASTO del negocio en Gastos y presupuesto,
     * imputado a la línea «Planilla» del periodo (se crea con presupuesto 0 si
     * no existe — el gasto es real; el monto presupuestado lo decide el dueño).
     * Sale del cajón o del banco por igual: TODO pago de personal es gasto.
     * La suma cierra sola: adelanto (al entregarse) + pago NETO (al pagarse)
     * = sueldo bruto del mes.
     */
    private function registrarGastoPlanilla(Request $request, int $tid, string $periodo, string $concepto, float $monto, string $fecha, string $metodo, ?string $comprobante, string $origen, int $refId, ?int $movId): void
    {
        if (! Schema::hasTable('expense_entries') || ! Schema::hasColumn('expense_entries', 'origen')) return;

        $budgetId = null;
        if (Schema::hasTable('expense_budgets')) {
            $budgetId = DB::table('expense_budgets')->where('company_id', $tid)
                ->where('periodo', $periodo)->whereRaw('lower(linea) = ?', ['planilla'])->value('id');
            if (! $budgetId) {
                $fila = [
                    'company_id' => $tid, 'linea' => 'Planilla', 'tipo' => 'fijo',
                    'periodo' => $periodo, 'monto_presupuestado' => 0,
                    'created_at' => now(), 'updated_at' => now(),
                ];
                // La clave solo puede ir si la columna EXISTE: mandarla en null
                // igual la mete al INSERT y Postgres rechaza la columna ausente
                // (el error «column naturaleza» al guardar un adelanto).
                if (Schema::hasColumn('expense_budgets', 'naturaleza')) {
                    $fila['naturaleza'] = 'gasto_operativo';
                }
                $budgetId = DB::table('expense_budgets')->insertGetId($fila);
            }
        }

        DB::table('expense_entries')->insert([
            'company_id' => $tid, 'budget_id' => $budgetId,
            'fecha' => $fecha, 'concepto' => $concepto, 'monto' => $monto,
            'medio_pago' => $metodo, 'comprobante' => $comprobante, 'proveedor' => null,
            'cash_movement_id' => $movId, 'user_id' => $this->userId($request),
            'origen' => $origen, 'origen_ref_id' => $refId,
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    public function storeAdvance(Request $request)
    {
        $tid = $this->tenantId();
        $worker = $this->trabajador($tid, $request->input('worker_id'));
        if (! $worker) return response()->json(['message' => 'Trabajador no encontrado.'], 404);
        if ($worker->estado !== 'ACTIVO') {
            return response()->json(['message' => 'El trabajador está inactivo: no se le pueden dar adelantos.'], 422);
        }

        $monto = round((float) $request->input('monto', 0), 2);
        if ($monto <= 0) return response()->json(['message' => 'El monto debe ser mayor a cero.'], 422);

        $motivo = trim((string) $request->input('motivo'));
        if ($motivo === '') return response()->json(['message' => 'Indica el motivo del adelanto.'], 422);

        $entrega = strtolower(trim((string) $request->input('forma_entrega'))) ?: 'efectivo';
        $fecha = trim((string) $request->input('fecha')) ?: now()->toDateString();

        try {
            return DB::transaction(function () use ($request, $tid, $worker, $monto, $motivo, $entrega, $fecha) {
                $id = DB::table('worker_advances')->insertGetId([
                    'company_id'    => $tid,
                    'worker_id'     => $worker->id,
                    'fecha'         => $fecha,
                    'motivo'        => $motivo,
                    'monto'         => $monto,
                    'forma_entrega' => $entrega,
                    'observacion'   => trim((string) $request->input('observacion')) ?: null,
                    'estado'        => 'PENDIENTE',
                    'user_id'       => $this->userId($request),
                    'created_at'    => now(),
                    'updated_at'    => now(),
                ]);

                $movId = $this->moverCaja(
                    $request, $tid, $entrega, $monto,
                    "Adelanto {$worker->nombres} {$worker->apellidos} · {$motivo}",
                    ['worker_advance_id' => $id, 'worker_id' => $worker->id, 'gasto' => 'personal']
                );
                if ($movId) DB::table('worker_advances')->where('id', $id)->update(['cash_movement_id' => $movId]);

                // El adelanto ES un gasto del negocio desde que se entrega:
                // entra solo al control de gastos, línea Planilla del mes.
                $this->registrarGastoPlanilla(
                    $request, $tid, substr($fecha, 0, 7),
                    "Adelanto — {$worker->nombres} {$worker->apellidos} ({$motivo})",
                    $monto, $fecha, $entrega, null, 'planilla_adelanto', $id, $movId
                );

                $this->audit($request, 'worker_advance', $id, 'created', [
                    'worker_id' => $worker->id, 'monto' => $monto, 'cash_movement_id' => $movId,
                ]);
                return response()->json(DB::table('worker_advances')->where('id', $id)->first(), 201);
            });
        } catch (\RuntimeException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
    }

    /**
     * POST /personal/advances/{id}/anular
     * Un adelanto ya descontado NO se anula: eso cambiaría un pago cerrado.
     */
    public function anularAdvance(Request $request, $id)
    {
        $tid = $this->tenantId();
        $adv = DB::table('worker_advances')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $adv) return response()->json(['message' => 'Adelanto no encontrado.'], 404);
        if ($adv->estado === 'ANULADO') return response()->json(['message' => 'El adelanto ya está anulado.'], 422);
        if ($adv->estado === 'DESCONTADO') {
            return response()->json([
                'message' => 'Este adelanto ya se descontó en un pago; no se puede anular. Corrige el pago.',
            ], 422);
        }

        $motivo = trim((string) $request->input('motivo'));
        if ($motivo === '') return response()->json(['message' => 'Indica el motivo de la anulación.'], 422);

        return DB::transaction(function () use ($request, $adv, $motivo) {
            DB::table('worker_advances')->where('id', $adv->id)->update([
                'estado'      => 'ANULADO',
                'observacion' => trim(($adv->observacion ? $adv->observacion . ' · ' : '') . 'ANULADO: ' . $motivo),
                'updated_at'  => now(),
            ]);
            // El cash_movement NO se borra: el dinero sí salió del cajón. Si
            // el trabajador lo devolvió, eso es un ingreso aparte en caja.
            // El GASTO automático sí se retira: un adelanto anulado no es
            // costo de planilla del mes.
            if (Schema::hasTable('expense_entries') && Schema::hasColumn('expense_entries', 'origen')) {
                DB::table('expense_entries')->where('company_id', $adv->company_id)
                    ->where('origen', 'planilla_adelanto')->where('origen_ref_id', $adv->id)->delete();
            }
            $this->audit($request, 'worker_advance', $adv->id, 'anulado', [
                'motivo' => $motivo, 'monto' => $adv->monto, 'cash_movement_id' => $adv->cash_movement_id,
            ]);
            return response()->json(['ok' => true, 'estado' => 'ANULADO']);
        });
    }

    /* ═══════════════════════ PAGOS / PLANILLA ════════════════════════════ */

    /** GET /personal/payments */
    public function payments(Request $request)
    {
        $tid = $this->tenantId();
        $q = DB::table('worker_payments as p')
            ->join('workers as w', 'w.id', '=', 'p.worker_id')
            ->where('p.company_id', $tid)
            ->select('p.*', 'w.nombres', 'w.apellidos', 'w.dni');

        if ($request->filled('worker_id')) $q->where('p.worker_id', (int) $request->query('worker_id'));
        if ($request->filled('periodo'))   $q->where('p.periodo', $request->query('periodo'));

        $rows = $q->orderByDesc('p.periodo')->orderByDesc('p.id')->limit(500)->get();

        return response()->json([
            'rows'   => $rows,
            'totals' => [
                'neto'       => round((float) $rows->sum('neto'), 2),
                'bruto'      => round((float) $rows->sum('monto_bruto'), 2),
                'adelantos'  => round((float) $rows->sum('adelantos_aplicados'), 2),
                'count'      => $rows->count(),
            ],
        ]);
    }

    /** GET /personal/payments/{id} — pago + los adelantos que descontó. */
    public function payment(Request $request, $id)
    {
        $tid = $this->tenantId();
        $row = DB::table('worker_payments as p')
            ->join('workers as w', 'w.id', '=', 'p.worker_id')
            ->leftJoin('worker_cargos as c', 'c.id', '=', 'w.cargo_id')
            ->where('p.company_id', $tid)->where('p.id', (int) $id)
            ->select('p.*', 'w.nombres', 'w.apellidos', 'w.dni', 'w.banco', 'w.numero_cuenta', 'c.name as cargo')
            ->first();
        if (! $row) return response()->json(['message' => 'Pago no encontrado.'], 404);

        $adelantos = DB::table('worker_advances')->where('payment_id', $row->id)
            ->orderBy('fecha')->get(['id', 'fecha', 'motivo', 'monto']);

        return response()->json(['payment' => $row, 'adelantos' => $adelantos]);
    }

    /**
     * POST /personal/payments
     *
     * neto = bruto + horas_extra × tarifa_hora + bonificación − descuentos − adelantos
     * Todo se recalcula acá; el `neto` que mande el cliente se descarta.
     */
    public function storePayment(Request $request)
    {
        $tid = $this->tenantId();
        $worker = $this->trabajador($tid, $request->input('worker_id'));
        if (! $worker) return response()->json(['message' => 'Trabajador no encontrado.'], 404);
        if ($worker->estado !== 'ACTIVO') {
            return response()->json(['message' => 'El trabajador está inactivo: no se le puede pagar planilla.'], 422);
        }

        $periodo = trim((string) $request->input('periodo'));
        if (! preg_match('/^\d{4}-\d{2}$/', $periodo)) {
            return response()->json(['message' => 'El periodo debe tener el formato AAAA-MM.'], 422);
        }

        $bruto        = round(max(0, (float) $request->input('monto_bruto', $worker->salario_base)), 2);
        $horasExtra   = round(max(0, (float) $request->input('horas_extra', 0)), 2);
        $tarifaHora   = round(max(0, (float) $request->input('tarifa_hora', 0)), 2);
        $bonificacion = round(max(0, (float) $request->input('bonificacion', 0)), 2);
        $descuentos   = round(max(0, (float) $request->input('descuentos', 0)), 2);
        $formaPago    = strtolower(trim((string) $request->input('forma_pago'))) ?: 'efectivo';
        $aplicarAdel  = filter_var($request->input('aplicar_adelantos', true), FILTER_VALIDATE_BOOLEAN);

        try {
            return DB::transaction(function () use (
                $request, $tid, $worker, $periodo, $bruto, $horasExtra, $tarifaHora,
                $bonificacion, $descuentos, $formaPago, $aplicarAdel
            ) {
                // Doble pago del mismo periodo: se comprueba DENTRO de la
                // transacción, y además la tabla tiene el unique como red.
                $yaPagado = DB::table('worker_payments')->where('company_id', $tid)
                    ->where('worker_id', $worker->id)->where('periodo', $periodo)->exists();
                if ($yaPagado) {
                    throw new \DomainException("Ya existe un pago de {$periodo} para este trabajador.");
                }

                // lockForUpdate: si dos cajeros pagan a la vez, el segundo
                // espera y ya no ve estos adelantos como PENDIENTE.
                $adelantos = $aplicarAdel
                    ? DB::table('worker_advances')->where('company_id', $tid)
                        ->where('worker_id', $worker->id)->where('estado', 'PENDIENTE')
                        ->lockForUpdate()->get()
                    : collect();
                $totalAdelantos = round((float) $adelantos->sum('monto'), 2);

                $neto = round($bruto + ($horasExtra * $tarifaHora) + $bonificacion - $descuentos - $totalAdelantos, 2);
                if ($neto < 0) {
                    throw new \DomainException(sprintf(
                        'Los adelantos y descuentos (S/ %s) superan el bruto del periodo (S/ %s). '
                        . 'Descuenta menos adelantos o ajusta el monto.',
                        number_format($totalAdelantos + $descuentos, 2),
                        number_format($bruto + ($horasExtra * $tarifaHora) + $bonificacion, 2)
                    ));
                }

                $numero = $this->siguienteBoleta($tid);

                $id = DB::table('worker_payments')->insertGetId([
                    'company_id'          => $tid,
                    'worker_id'           => $worker->id,
                    'periodo'             => $periodo,
                    'tipo_pago'           => trim((string) $request->input('tipo_pago')) ?: 'Mensual',
                    'monto_bruto'         => $bruto,
                    'horas_extra'         => $horasExtra,
                    'tarifa_hora'         => $tarifaHora,
                    'bonificacion'        => $bonificacion,
                    'descuentos'          => $descuentos,
                    'adelantos_aplicados' => $totalAdelantos,
                    'neto'                => $neto,
                    'forma_pago'          => $formaPago,
                    'observacion'         => trim((string) $request->input('observacion')) ?: null,
                    'numero_boleta'       => $numero,
                    'user_id'             => $this->userId($request),
                    'created_at'          => now(),
                    'updated_at'          => now(),
                ]);

                if ($adelantos->count()) {
                    DB::table('worker_advances')->whereIn('id', $adelantos->pluck('id')->all())->update([
                        'estado'      => 'DESCONTADO',
                        'payment_id'  => $id,
                        'aplicado_at' => now(),
                        'updated_at'  => now(),
                    ]);
                }

                // Solo el NETO sale de la caja: los adelantos ya salieron
                // cuando se entregaron, cobrarlos otra vez sería duplicar.
                $movId = $neto > 0 ? $this->moverCaja(
                    $request, $tid, $formaPago, $neto,
                    "Planilla {$periodo} · {$worker->nombres} {$worker->apellidos}",
                    ['worker_payment_id' => $id, 'worker_id' => $worker->id, 'gasto' => 'planilla', 'referencia' => $numero]
                ) : null;
                if ($movId) DB::table('worker_payments')->where('id', $id)->update(['cash_movement_id' => $movId]);

                // El pago NETO entra solo como gasto del negocio (línea
                // Planilla del periodo pagado). Neto + adelantos ya gastados
                // = costo real del mes, sin doble digitación ni doble conteo.
                if ($neto > 0) {
                    $this->registrarGastoPlanilla(
                        $request, $tid, $periodo,
                        "Pago planilla {$periodo} — {$worker->nombres} {$worker->apellidos} ({$numero})",
                        $neto, now()->toDateString(), $formaPago, $numero, 'planilla_pago', $id, $movId
                    );
                }

                $this->audit($request, 'worker_payment', $id, 'created', [
                    'worker_id' => $worker->id, 'periodo' => $periodo, 'neto' => $neto,
                    'adelantos' => $adelantos->pluck('id')->all(), 'cash_movement_id' => $movId,
                ]);

                return response()->json([
                    'payment'   => DB::table('worker_payments')->where('id', $id)->first(),
                    'adelantos' => $adelantos->pluck('id')->all(),
                ], 201);
            });
        } catch (\DomainException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        } catch (\RuntimeException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
    }


    /* ═══════════════════════ BOLETA EN PDF ═══════════════════════════════ */

    /** FPDF usa CP1252; el texto de la app es UTF-8. */
    private function t($s): string
    {
        $conv = @iconv('UTF-8', 'windows-1252//TRANSLIT//IGNORE', (string) $s);
        return $conv !== false ? $conv : (string) $s;
    }

    private function nf($v): string
    {
        return 'S/ ' . number_format((float) $v, 2);
    }

    /**
     * GET /personal/payments/{id}/boleta-pdf
     *
     * Boleta de pago INTERNA — constancia de la empresa hacia el trabajador.
     * No es un comprobante SUNAT ni reemplaza la boleta de planilla de
     * SUNAFAT/PLAME; el pie del documento lo dice para que nadie la use como
     * si lo fuera.
     */
    public function boletaPdf(Request $request, $id)
    {
        $tid = $this->tenantId();
        $p = DB::table('worker_payments as p')
            ->join('workers as w', 'w.id', '=', 'p.worker_id')
            ->leftJoin('worker_cargos as c', 'c.id', '=', 'w.cargo_id')
            ->leftJoin('worker_areas as a', 'a.id', '=', 'w.area_id')
            ->where('p.company_id', $tid)->where('p.id', (int) $id)
            ->select(
                'p.*', 'w.nombres', 'w.apellidos', 'w.dni', 'w.banco', 'w.numero_cuenta',
                'w.fecha_ingreso', 'w.tipo_contrato', 'c.name as cargo', 'a.name as area'
            )->first();
        if (! $p) return response()->json(['message' => 'Pago no encontrado.'], 404);

        $adelantos = DB::table('worker_advances')->where('payment_id', $p->id)
            ->orderBy('fecha')->get(['fecha', 'motivo', 'monto']);
        $company = DB::table('companies')->where('id', $tid)->first();

        require_once app_path('Libraries/FPDF/fpdf.php');
        $pdf = new \FPDF('P', 'mm', 'A4');
        $pdf->SetAutoPageBreak(true, 16);
        $pdf->AddPage();

        // ── Membrete ──
        $pdf->SetFont('Helvetica', 'B', 13);
        $pdf->Cell(0, 7, $this->t($company->razon_social ?? $company->nombre_comercial ?? 'EMPRESA'), 0, 1);
        $pdf->SetFont('Helvetica', '', 9);
        if (! empty($company->ruc))       $pdf->Cell(0, 5, $this->t('RUC: ' . $company->ruc), 0, 1);
        if (! empty($company->direccion)) $pdf->Cell(0, 5, $this->t($company->direccion), 0, 1);
        $pdf->Ln(2);

        $pdf->SetFont('Helvetica', 'B', 14);
        $pdf->Cell(0, 9, $this->t('BOLETA DE PAGO'), 0, 1, 'C');
        $pdf->SetFont('Helvetica', '', 9);
        $pdf->Cell(0, 5, $this->t($p->numero_boleta . '   ·   Periodo ' . $this->periodoLargo($p->periodo)), 0, 1, 'C');
        $pdf->Ln(3);

        // ── Datos del trabajador ──
        $pdf->SetFillColor(241, 245, 249);
        $pdf->SetFont('Helvetica', 'B', 9);
        $pdf->Cell(0, 6, $this->t('  DATOS DEL TRABAJADOR'), 0, 1, 'L', true);
        $pdf->SetFont('Helvetica', '', 9);
        $filas = [
            ['Trabajador', trim($p->nombres . ' ' . $p->apellidos)],
            ['DNI', $p->dni],
            ['Cargo', $p->cargo ?: '-'],
            ['Área', $p->area ?: '-'],
            ['Fecha de ingreso', $p->fecha_ingreso ? date('d/m/Y', strtotime($p->fecha_ingreso)) : '-'],
            ['Tipo de contrato', $p->tipo_contrato ?: '-'],
        ];
        foreach ($filas as $f) {
            $pdf->Cell(45, 6, $this->t($f[0]), 'LTB', 0);
            $pdf->Cell(0, 6, $this->t($f[1]), 'RTB', 1);
        }
        $pdf->Ln(3);

        // ── Liquidación ──
        $pdf->SetFont('Helvetica', 'B', 9);
        $pdf->Cell(0, 6, $this->t('  LIQUIDACIÓN'), 0, 1, 'L', true);
        $pdf->Cell(120, 6, $this->t('Concepto'), 1, 0);
        $pdf->Cell(0, 6, $this->t('Monto'), 1, 1, 'R');
        $pdf->SetFont('Helvetica', '', 9);

        $extras = round(((float) $p->horas_extra) * ((float) $p->tarifa_hora), 2);
        $conceptos = [
            ['Sueldo bruto', (float) $p->monto_bruto, false],
            [sprintf('Horas extra (%s h × %s)', rtrim(rtrim(number_format((float) $p->horas_extra, 2), '0'), '.'), $this->nf($p->tarifa_hora)), $extras, false],
            ['Bonificación', (float) $p->bonificacion, false],
            ['Otros descuentos', -1 * (float) $p->descuentos, true],
            ['Adelantos descontados', -1 * (float) $p->adelantos_aplicados, true],
        ];
        foreach ($conceptos as $c) {
            if ($c[1] == 0 && $c[0] !== 'Sueldo bruto') continue;   // no ensuciar con ceros
            $pdf->Cell(120, 6, $this->t('  ' . $c[0]), 'LR', 0);
            $pdf->Cell(0, 6, $this->t($this->nf($c[1]) . '  '), 'LR', 1, 'R');
        }
        $pdf->SetFont('Helvetica', 'B', 11);
        $pdf->Cell(120, 8, $this->t('  NETO A PAGAR'), 1, 0);
        $pdf->Cell(0, 8, $this->t($this->nf($p->neto) . '  '), 1, 1, 'R');
        $pdf->Ln(3);

        // ── Detalle de adelantos ──
        if ($adelantos->count()) {
            $pdf->SetFont('Helvetica', 'B', 9);
            $pdf->Cell(0, 6, $this->t('  ADELANTOS DESCONTADOS EN ESTE PAGO'), 0, 1, 'L', true);
            $pdf->SetFont('Helvetica', '', 8);
            foreach ($adelantos as $a) {
                $pdf->Cell(28, 5.5, $this->t(date('d/m/Y', strtotime($a->fecha))), 'LB', 0);
                $pdf->Cell(92, 5.5, $this->t($a->motivo), 'B', 0);
                $pdf->Cell(0, 5.5, $this->t($this->nf($a->monto) . '  '), 'RB', 1, 'R');
            }
            $pdf->Ln(3);
        }

        // ── Pago y firmas ──
        $pdf->SetFont('Helvetica', '', 9);
        $formaPago = ucfirst((string) $p->forma_pago);
        if (in_array($p->forma_pago, ['transferencia', 'banco'], true) && $p->banco) {
            $formaPago .= ' · ' . $p->banco . ($p->numero_cuenta ? ' ' . $p->numero_cuenta : '');
        }
        $pdf->Cell(0, 5, $this->t('Forma de pago: ' . $formaPago), 0, 1);
        if ($p->observacion) $pdf->MultiCell(0, 5, $this->t('Observación: ' . $p->observacion));
        $pdf->Ln(14);

        $y = $pdf->GetY();
        $pdf->Line(20, $y, 85, $y);
        $pdf->Line(115, $y, 180, $y);
        $pdf->SetFont('Helvetica', '', 8);
        $pdf->SetY($y + 1);
        $pdf->Cell(95, 5, $this->t('Empleador'), 0, 0, 'C');
        $pdf->Cell(0, 5, $this->t(trim($p->nombres . ' ' . $p->apellidos) . ' — DNI ' . $p->dni), 0, 1, 'C');

        $pdf->Ln(6);
        $pdf->SetFont('Helvetica', 'I', 7);
        $pdf->MultiCell(0, 4, $this->t(
            'Documento interno de constancia de pago emitido por ' . ($company->razon_social ?? 'la empresa')
            . ' el ' . date('d/m/Y H:i') . '. No es un comprobante de pago SUNAT ni reemplaza la boleta '
            . 'de planilla electrónica (PLAME).'
        ));

        return response((string) $pdf->Output('S'), 200, [
            'Content-Type'        => 'application/pdf',
            'Content-Disposition' => 'inline; filename="boleta-' . $p->numero_boleta . '.pdf"',
        ]);
    }

    /** "2026-08" -> "Agosto 2026" */
    private function periodoLargo($periodo): string
    {
        $meses = ['', 'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
            'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
        [$a, $m] = array_pad(explode('-', (string) $periodo), 2, '');
        $i = (int) $m;
        return ($meses[$i] ?? $periodo) . ' ' . $a;
    }

    /**
     * Correlativo de boleta interna (BOL-000001). Serie propia y no
     * `document_series` porque esa es de comprobantes SUNAT: tiene lista
     * blanca de tipos, valida prefijos y exige token maestro.
     */
    private function siguienteBoleta(int $tid): string
    {
        $serie = DB::table('worker_payment_series')->where('company_id', $tid)->lockForUpdate()->first();
        if (! $serie) {
            DB::table('worker_payment_series')->insert([
                'company_id' => $tid, 'next_number' => 1, 'padding' => 6,
                'created_at' => now(), 'updated_at' => now(),
            ]);
            $serie = DB::table('worker_payment_series')->where('company_id', $tid)->lockForUpdate()->first();
        }
        $n = (int) $serie->next_number;
        DB::table('worker_payment_series')->where('company_id', $tid)
            ->update(['next_number' => $n + 1, 'updated_at' => now()]);
        return 'BOL-' . str_pad((string) $n, (int) $serie->padding, '0', STR_PAD_LEFT);
    }
}
