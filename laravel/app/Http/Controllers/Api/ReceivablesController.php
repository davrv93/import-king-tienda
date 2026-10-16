<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;

/**
 * Fiado / cuaderno de crédito — cuentas por cobrar de clientes.
 * Las deudas nacen en la venta (SaleController crea el receivable cuando el
 * pago es método 'fiado'); aquí viven los saldos, abonos y el resumen por
 * cliente. Tenant-scoped por company_id.
 */
class ReceivablesController extends Controller
{
    private function tenantId(): int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return (int) ($t->id ?? 0) ?: abort(403, 'Tenant no resuelto.');
    }

    /** Modo de venta al crédito de la empresa (ver SaleController):
     *  'comprobante' = boleta/factura desde la entrega (estándar).
     *  'nota'        = nota de venta, se factura al cobrar (por defecto). */
    private function creditoModo(): string
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        $raw = $t->config_json ?? null;
        $cfg = is_array($raw) ? $raw : (is_string($raw) ? (json_decode($raw, true) ?: []) : []);
        return ($cfg['credito_modo'] ?? '') === 'comprobante' ? 'comprobante' : 'nota';
    }

    /* ─── GET /receivables?status=&customer_id= ─────────────────────────── */
    public function index(Request $request)
    {
        $tid = $this->tenantId();
        $q = DB::table('accounts_receivable as r')
            ->leftJoin('customers as c', 'c.id', '=', 'r.customer_id')
            ->where('r.company_id', $tid)
            ->select('r.*', 'c.customer_name', 'c.customer_document', 'c.credit_limit');
        if ($request->filled('status'))      $q->where('r.status', $request->query('status'));
        if ($request->filled('customer_id')) $q->where('r.customer_id', $request->query('customer_id'));
        $rows = $q->orderByDesc('r.id')->limit(300)->get();

        $pending = DB::table('accounts_receivable')->where('company_id', $tid)
            ->whereIn('status', ['pendiente', 'parcial'])
            ->selectRaw('coalesce(sum(amount - paid_amount), 0) as total, count(*) as n')->first();

        return response()->json([
            'rows'   => $rows,
            'totals' => ['pending_amount' => (float) $pending->total, 'pending_count' => (int) $pending->n],
        ]);
    }

    /* ─── GET /receivables/summary — el CUADERNO completo ───────────────────
       Lista a todo cliente con LÍNEA de crédito asignada (aunque no deba)
       y/o con deudas abiertas, con su saldo, docs y disponible. */
    public function summary()
    {
        $tid = $this->tenantId();
        $debts = DB::table('accounts_receivable')
            ->where('company_id', $tid)
            ->whereIn('status', ['pendiente', 'parcial'])
            ->groupBy('customer_id')
            ->selectRaw('customer_id, sum(amount - paid_amount) as balance, count(*) as open_docs, min(due_date) as oldest_due');

        $rows = DB::table('customers as c')
            ->leftJoinSub($debts, 'r', 'r.customer_id', '=', 'c.id')
            ->when(Schema::hasColumn('customers', 'company_id'), fn ($q) => $q->where('c.company_id', $tid))
            ->where(function ($q) {
                $q->where('c.credit_limit', '>', 0)->orWhere('r.balance', '>', 0);
            })
            ->selectRaw('c.id as customer_id, c.customer_name, c.customer_document, coalesce(c.credit_limit, 0) as credit_limit,
                         coalesce(r.balance, 0) as balance, coalesce(r.open_docs, 0) as open_docs, r.oldest_due')
            ->orderByDesc('balance')->orderBy('c.customer_name')
            ->limit(500)->get();
        return response()->json($rows);
    }

    /* ─── POST /receivables/{id}/payments — abono ───────────────────────── */
    public function pay(Request $request, $id)
    {
        $tid = $this->tenantId();

        $amount = round((float) $request->input('amount', 0), 2);
        if ($amount <= 0) return response()->json(['message' => 'El abono debe ser mayor a cero.'], 422);

        $method = in_array($request->input('method'), ['efectivo', 'yape', 'plin', 'tarjeta', 'transferencia'])
            ? $request->input('method') : 'efectivo';

        return DB::transaction(function () use ($request, $tid, $id, $amount, $method) {
            $rec = DB::table('accounts_receivable')->where('company_id', $tid)->where('id', $id)
                ->lockForUpdate()->first();
            if (! $rec) return response()->json(['message' => 'Deuda no encontrada.'], 404);

            $balance = round((float) $rec->amount - (float) $rec->paid_amount, 2);
            if ($balance <= 0) return response()->json(['message' => 'La deuda ya está pagada.'], 422);
            if ($amount > $balance) return response()->json(['message' => "El abono excede el saldo (S/ {$balance})."], 422);

            $sessionId = null;
            $session = DB::table('cash_sessions')->where('company_id', $tid)->where('status', 'open')
                ->when($request->filled('cash_session_id'), fn ($q) => $q->where('id', $request->input('cash_session_id')))
                ->orderByDesc('id')->first();
            if ($session) {
                $sessionId = $session->id;
                // El abono entra a caja como movimiento (arqueo cuadrado).
                if (Schema::hasTable('cash_movements')) {
                    DB::table('cash_movements')->insert([
                        'cash_session_id' => $session->id,
                        'code'            => 'FIA-' . date('Ymd-His') . '-' . rand(100, 999),
                        'type'            => 'abono_fiado',
                        'method'          => $method,
                        'amount'          => $amount,
                        'reason'          => 'Abono a crédito deuda #' . $rec->id,
                        'user_id'         => $request->user()->id ?? null,
                        'user_name'       => $request->user()->name ?? null,
                        'approval_status' => 'none',
                        'payload_json'    => json_encode(['receivable_id' => $rec->id]),
                        'created_at'      => now(),
                        'updated_at'      => now(),
                    ]);
                }
                $col = ['efectivo' => 'expected_cash', 'yape' => 'expected_yape', 'plin' => 'expected_plin',
                        'tarjeta' => 'expected_card', 'transferencia' => 'expected_transfer'][$method] ?? 'expected_cash';
                if (Schema::hasColumn('cash_sessions', $col)) {
                    DB::table('cash_sessions')->where('id', $session->id)
                        ->update([$col => (float) $session->{$col} + $amount, 'updated_at' => now()]);
                }
            }

            $fila = [
                'company_id'      => $tid,
                'receivable_id'   => $rec->id,
                'cash_session_id' => $sessionId,
                'user_id'         => $request->user()->id ?? null,
                'amount'          => $amount,
                'method'          => $method,
                'created_at'      => now(),
                'updated_at'      => now(),
            ];
            // N.º de operación: opcional, y solo si la columna existe (instancias
            // que aún no corrieron la migración siguen funcionando igual).
            $ref = trim((string) $request->input('reference', ''));
            if ($ref !== '' && Schema::hasColumn('receivable_payments', 'reference')) {
                $fila['reference'] = mb_substr($ref, 0, 60);
            }
            DB::table('receivable_payments')->insert($fila);

            $newPaid = round((float) $rec->paid_amount + $amount, 2);
            DB::table('accounts_receivable')->where('id', $rec->id)->update([
                'paid_amount' => $newPaid,
                'status'      => $newPaid >= (float) $rec->amount ? 'pagado' : 'parcial',
                'updated_at'  => now(),
            ]);

            return response()->json([
                'receivable_id' => $rec->id,
                'paid_amount'   => $newPaid,
                'balance'       => round((float) $rec->amount - $newPaid, 2),
                'status'        => $newPaid >= (float) $rec->amount ? 'pagado' : 'parcial',
            ], 201);
        });
    }

    /* ─── GET /receivables/creditos — ventas al crédito con su estado ───────
       Lista pensada para la pantalla de cobranza: una fila por venta al
       crédito, con su comprobante, cliente, saldo y estado. Filtrable. */
    public function creditos(Request $request)
    {
        $tid = $this->tenantId();
        $q = DB::table('accounts_receivable as r')
            ->leftJoin('customers as c', 'c.id', '=', 'r.customer_id')
            ->leftJoin('sales as s', 's.id', '=', 'r.sale_id')
            ->where('r.company_id', $tid);

        $estado = (string) $request->query('estado', '');
        if ($estado === 'pendiente')     $q->whereIn('r.status', ['pendiente', 'parcial']);
        elseif ($estado === 'cobrado')   $q->where('r.status', 'pagado');
        elseif ($estado === 'vencido')   $q->whereIn('r.status', ['pendiente', 'parcial'])->whereDate('r.due_date', '<', now()->toDateString());
        if ($request->filled('customer_id')) $q->where('r.customer_id', (int) $request->query('customer_id'));
        if ($request->filled('search')) {
            $t = '%' . strtolower((string) $request->query('search')) . '%';
            $q->where(function ($w) use ($t) {
                $w->whereRaw('lower(coalesce(c.customer_name,\'\')) like ?', [$t])
                  ->orWhereRaw('lower(coalesce(c.customer_document,\'\')) like ?', [$t])
                  ->orWhereRaw('lower(coalesce(s.number,\'\')) like ?', [$t]);
            });
        }

        $rows = $q->select(
            'r.id', 'r.customer_id', 'r.amount', 'r.paid_amount', 'r.due_date', 'r.status', 'r.notes', 'r.created_at',
            'c.customer_name', 'c.customer_document',
            's.id as sale_id', 's.number as comprobante', 's.series', 's.document_type'
        )->orderByDesc('r.id')->limit(300)->get()
        ->map(function ($r) {
            $saldo = round((float) $r->amount - (float) $r->paid_amount, 2);
            $vencido = $saldo > 0 && $r->due_date && $r->due_date < now()->toDateString();
            // 'cobrado' es el estado que ve el usuario; en BD sigue siendo 'pagado'.
            $estado = $saldo <= 0 ? 'cobrado' : ($vencido ? 'vencido' : ((float) $r->paid_amount > 0 ? 'parcial' : 'pendiente'));
            return [
                'id'                => (int) $r->id,
                'sale_id'           => $r->sale_id ? (int) $r->sale_id : null,
                // Necesario para enlazar cada fila al detalle del cliente.
                'customer_id'       => $r->customer_id ? (int) $r->customer_id : null,
                'comprobante'       => $r->comprobante,
                'document_type'     => $r->document_type,
                'ya_facturado'      => in_array($r->document_type, ['boleta', 'factura'], true),
                'cliente'           => $r->customer_name ?: 'Cliente varios',
                'documento_cliente' => $r->customer_document,
                'fecha'             => substr((string) $r->created_at, 0, 10),
                'vence'             => $r->due_date,
                'monto'             => round((float) $r->amount, 2),
                'pagado'            => round((float) $r->paid_amount, 2),
                'saldo'             => $saldo,
                'estado'            => $estado,
                'notas'             => $r->notes,
            ];
        });

        $tot = ['pendiente' => 0.0, 'cobrado' => 0.0, 'vencido' => 0.0];
        foreach ($rows as $r) {
            if ($r['estado'] === 'cobrado') $tot['cobrado'] += $r['monto'];
            else { $tot['pendiente'] += $r['saldo']; if ($r['estado'] === 'vencido') $tot['vencido'] += $r['saldo']; }
        }
        foreach ($tot as $k => $v) $tot[$k] = round($v, 2);

        return response()->json(['rows' => $rows, 'totales' => $tot, 'credito_modo' => $this->creditoModo()]);
    }

    /* ─── GET /receivables/{id}/detalle — documento + abonos + items ────────
       El cuaderno viejo mostraba "#14" (el id interno de la deuda); acá va el
       NÚMERO REAL del comprobante y el historial de abonos. */
    public function detalle($id)
    {
        $tid = $this->tenantId();
        $rec = DB::table('accounts_receivable as r')
            ->leftJoin('customers as c', 'c.id', '=', 'r.customer_id')
            ->leftJoin('sales as s', 's.id', '=', 'r.sale_id')
            ->where('r.company_id', $tid)->where('r.id', $id)
            ->select('r.*', 'c.customer_name', 'c.customer_document', 'c.credit_limit',
                     's.number as comprobante', 's.series', 's.document_type', 's.total as venta_total',
                     's.created_at as venta_fecha', 's.payment_method')
            ->first();
        if (! $rec) return response()->json(['message' => 'Crédito no encontrado.'], 404);

        $abonos = DB::table('receivable_payments as p')
            ->leftJoin('users as u', 'u.id', '=', 'p.user_id')
            ->leftJoin('cash_sessions as cs', 'cs.id', '=', 'p.cash_session_id')
            ->where('p.receivable_id', $rec->id)
            ->orderBy('p.id')
            ->selectRaw('p.id, p.amount, p.method, p.created_at, COALESCE(u.name, \'—\') as usuario, cs.code as caja')
            ->get()->map(fn ($a) => [
                'id'      => (int) $a->id,
                'fecha'   => substr((string) $a->created_at, 0, 16),
                'monto'   => round((float) $a->amount, 2),
                'metodo'  => $a->method,
                'usuario' => $a->usuario,
                'caja'    => $a->caja,
            ]);

        $items = [];
        if ($rec->sale_id && Schema::hasTable('sale_items')) {
            $items = DB::table('sale_items')->where('sale_id', $rec->sale_id)
                ->select('product_name', 'qty', 'unit_price', 'total')->get()
                ->map(fn ($i) => [
                    'producto' => $i->product_name,
                    'cantidad' => round((float) $i->qty, 2),
                    'precio'   => round((float) $i->unit_price, 2),
                    'total'    => round((float) $i->total, 2),
                ])->all();
        }

        $saldo = round((float) $rec->amount - (float) $rec->paid_amount, 2);
        return response()->json([
            'id'                => (int) $rec->id,
            'sale_id'           => $rec->sale_id ? (int) $rec->sale_id : null,
            'comprobante'       => $rec->comprobante,
            'document_type'     => $rec->document_type,
            'venta_fecha'       => substr((string) $rec->venta_fecha, 0, 10),
            'cliente'           => $rec->customer_name ?: 'Cliente varios',
            'documento_cliente' => $rec->customer_document,
            'credit_limit'      => round((float) $rec->credit_limit, 2),
            'monto'             => round((float) $rec->amount, 2),
            'pagado'            => round((float) $rec->paid_amount, 2),
            'saldo'             => $saldo,
            'vence'             => $rec->due_date,
            'estado'            => $saldo <= 0 ? 'cobrado' : ((float) $rec->paid_amount > 0 ? 'parcial' : 'pendiente'),
            'notas'             => $rec->notes,
            'abonos'            => $abonos,
            'items'             => $items,
        ]);
    }

    /** Toma el siguiente número de una serie activa (mismo patrón y bloqueo
     *  que SaleController::nextDocumentNumber, que es privado allá). */
    private function tomarNumero(string $docType, ?string $companyRuc)
    {
        // Sólo series de la empresa. Sin esto, una venta sin company_ruc
        // saltaba el filtro de RUC y tomaba la serie is_default de CUALQUIER
        // empresa de la base (auditoría 26-09-2026).
        $q = \App\Support\AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series', null, $this->tenantId())->where('active', true)->where('document_type', $docType);
        if ($companyRuc) {
            $q->where(function ($w) use ($companyRuc) { $w->where('company_ruc', $companyRuc)->orWhereNull('company_ruc'); });
        }
        $serie = $q->orderByDesc('is_default')
            ->orderByRaw('case when company_ruc is null then 0 else 1 end desc')
            ->orderBy('id')->lockForUpdate()->first();
        if (! $serie) return null;

        $correlativo = max(1, (int) $serie->next_number);
        $padding = max(4, (int) ($serie->padding ?? 6));
        $numero = strtoupper($serie->series) . '-' . str_pad((string) $correlativo, $padding, '0', STR_PAD_LEFT);
        DB::table('document_series')->where('id', $serie->id)->update([
            'next_number'        => $correlativo + 1,
            'last_issued_at'     => now(),
            'last_issued_number' => $numero,
            'updated_at'         => now(),
        ]);
        return ['number' => $numero, 'series' => strtoupper($serie->series), 'correlative' => $correlativo,
                'series_id' => $serie->id, 'company_ruc' => $serie->company_ruc ?: $companyRuc];
    }

    /* ─── POST /receivables/{id}/cobrar — saldar y emitir comprobante ───────
       Cancela el saldo pendiente y CONVIERTE la Nota de Venta en Boleta o
       Factura. Es conversión, no un documento nuevo: la venta ocurrió una
       sola vez, así que duplicarla inflaría los reportes de ventas. El número
       original de la nota queda registrado en las notas de la deuda. */
    public function cobrar(Request $request, $id)
    {
        $tid = $this->tenantId();
        $docType = in_array($request->input('document_type'), ['boleta', 'factura'], true)
            ? $request->input('document_type') : 'boleta';
        $method = in_array($request->input('method'), ['efectivo', 'yape', 'plin', 'tarjeta', 'transferencia'], true)
            ? $request->input('method') : 'efectivo';

        return DB::transaction(function () use ($request, $tid, $id, $docType, $method) {
            $rec = DB::table('accounts_receivable')->where('company_id', $tid)->where('id', $id)
                ->lockForUpdate()->first();
            if (! $rec) return response()->json(['message' => 'Crédito no encontrado.'], 404);

            $saldo = round((float) $rec->amount - (float) $rec->paid_amount, 2);
            if ($saldo <= 0) return response()->json(['message' => 'Este crédito ya está cobrado.'], 422);

            $venta = $rec->sale_id ? DB::table('sales')->where('id', $rec->sale_id)->lockForUpdate()->first() : null;
            // Sin venta enlazada (deuda migrada de otro sistema, o sembrada):
            // el cobro registra el pago igual — entra a caja y el crédito se
            // salda. Solo que no hay comprobante que emitir ni convertir.
            $sinVenta = ! $venta;

            // MODO ESTÁNDAR: la venta ya nació como boleta/factura, así que el
            // cobro es solo un pago — no se emite ni se renumera nada.
            // MODO NOTA: la nota de venta se convierte ahora en el comprobante.
            $yaFacturado = $venta ? in_array($venta->document_type, ['boleta', 'factura'], true) : false;
            $numeroAnterior = $venta->number ?? ('CRÉDITO #' . $rec->id);
            $num = null;

            if ($sinVenta) {
                // nada que emitir
            } elseif ($yaFacturado) {
                DB::table('sales')->where('id', $venta->id)->update(['updated_at' => now()]);
            } else {
                if ($docType === 'factura' && ! trim((string) $venta->customer_document)) {
                    return response()->json(['message' => 'Para emitir factura el cliente debe tener RUC registrado.'], 422);
                }
                $num = $this->tomarNumero($docType, $venta->company_ruc ?: null);
                if (! $num) {
                    return response()->json(['message' => "No hay una serie activa de {$docType} configurada para esta empresa."], 422);
                }
                $upd = [
                    'document_type'  => $docType,
                    'number'         => $num['number'],
                    'payment_method' => $method,
                    'updated_at'     => now(),
                ];
                foreach (['series' => $num['series'], 'correlative' => $num['correlative'],
                          'document_series_id' => $num['series_id'], 'company_ruc' => $num['company_ruc']] as $col => $val) {
                    if (Schema::hasColumn('sales', $col)) $upd[$col] = $val;
                }
                if (Schema::hasColumn('sales', 'sunat_status')) $upd['sunat_status'] = 'pendiente';
                DB::table('sales')->where('id', $venta->id)->update($upd);
            }

            // Cobro del saldo → caja y registro del pago (mismo flujo que un abono).
            $sessionId = null;
            $session = DB::table('cash_sessions')->where('company_id', $tid)->where('status', 'open')
                ->orderByDesc('id')->first();
            if ($session) {
                $sessionId = $session->id;
                if (Schema::hasTable('cash_movements')) {
                    DB::table('cash_movements')->insert([
                        'cash_session_id' => $session->id,
                        'code'            => 'CRE-' . date('Ymd-His') . '-' . rand(100, 999),
                        'type'            => 'abono_fiado',
                        'method'          => $method,
                        'amount'          => $saldo,
                        'reason'          => 'Cobro de crédito #' . $rec->id . ' — ' . ($num['number'] ?? $numeroAnterior),
                        'user_id'         => $request->user()->id ?? null,
                        'user_name'       => $request->user()->name ?? null,
                        'approval_status' => 'none',
                        'payload_json'    => json_encode(['receivable_id' => $rec->id, 'sale_id' => $venta->id ?? null, 'documento' => $num['number'] ?? $numeroAnterior]),
                        'created_at'      => now(),
                        'updated_at'      => now(),
                    ]);
                }
                $col = ['efectivo' => 'expected_cash', 'yape' => 'expected_yape', 'plin' => 'expected_plin',
                        'tarjeta' => 'expected_card', 'transferencia' => 'expected_transfer'][$method] ?? 'expected_cash';
                if (Schema::hasColumn('cash_sessions', $col)) {
                    DB::table('cash_sessions')->where('id', $session->id)
                        ->update([$col => (float) $session->{$col} + $saldo, 'updated_at' => now()]);
                }
            }

            DB::table('receivable_payments')->insert([
                'company_id'      => $tid,
                'receivable_id'   => $rec->id,
                'cash_session_id' => $sessionId,
                'user_id'         => $request->user()->id ?? null,
                'amount'          => $saldo,
                'method'          => $method,
                'created_at'      => now(),
                'updated_at'      => now(),
            ]);

            $traza = trim(($rec->notes ? $rec->notes . ' | ' : '') . 'Cobrado el ' . now()->format('d/m/Y H:i') . ': '
                . ($num ? $numeroAnterior . ' → ' . $num['number'] : 'saldo cancelado de ' . $numeroAnterior));
            DB::table('accounts_receivable')->where('id', $rec->id)->update([
                'paid_amount' => (float) $rec->amount,
                'status'      => 'pagado',
                'notes'       => mb_substr($traza, 0, 255),
                'updated_at'  => now(),
            ]);

            return response()->json([
                'receivable_id'   => (int) $rec->id,
                'sale_id'         => $venta ? (int) $venta->id : null,
                'estado'          => 'cobrado',
                'cobrado'         => $saldo,
                'convertido'      => $num !== null,
                'document_type'   => $num ? $docType : ($venta->document_type ?? null),
                'comprobante'     => $num['number'] ?? $numeroAnterior,
                'numero_anterior' => $numeroAnterior,
                'sin_comprobante' => $sinVenta,
            ], 201);
        });
    }

    /**
     * GET /receivables/cliente/{id}/reporte-360
     *
     * Todo lo financiero de un cliente en una sola respuesta: su línea de
     * crédito, la deuda abierta con su antigüedad, el historial de ventas, los
     * cobros recibidos y en qué categorías compra.
     *
     * Existe para que el dueño responda de un vistazo las tres preguntas de la
     * cobranza: cuánto me debe, desde cuándo, y cuánto más le puedo fiar.
     *
     * Acepta ?desde= y ?hasta= para acotar ventas y cobros. La DEUDA nunca se
     * acota por fecha: se debe completa, sin importar el rango que se mire.
     */
    public function reporte360(Request $request, $id)
    {
        $tid = $this->tenantId();
        $cli = DB::table('customers')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $cli) return response()->json(['message' => 'Cliente no encontrado.'], 404);

        $desde = $request->query('desde') ?: null;
        $hasta = $request->query('hasta') ?: null;
        $hoy   = now()->toDateString();

        // ── Deuda abierta, con antigüedad ─────────────────────────────────
        $deuda = DB::table('accounts_receivable')
            ->where('company_id', $tid)->where('customer_id', $cli->id)
            ->whereIn('status', ['pendiente', 'parcial'])
            ->get(['id', 'sale_id', 'amount', 'paid_amount', 'due_date', 'status', 'created_at']);

        $tramos = ['al_dia' => 0.0, 'd1_30' => 0.0, 'd31_60' => 0.0, 'd61_90' => 0.0, 'd90_mas' => 0.0];
        $saldoTotal = 0.0; $vencido = 0.0;
        foreach ($deuda as $d) {
            $saldo = round((float) $d->amount - (float) $d->paid_amount, 2);
            if ($saldo <= 0) continue;
            $saldoTotal += $saldo;
            $dias = $d->due_date ? (strtotime($hoy) - strtotime($d->due_date)) / 86400 : 0;
            if ($dias <= 0)      $tramos['al_dia']  += $saldo;
            elseif ($dias <= 30) { $tramos['d1_30']  += $saldo; $vencido += $saldo; }
            elseif ($dias <= 60) { $tramos['d31_60'] += $saldo; $vencido += $saldo; }
            elseif ($dias <= 90) { $tramos['d61_90'] += $saldo; $vencido += $saldo; }
            else                 { $tramos['d90_mas'] += $saldo; $vencido += $saldo; }
        }
        $tramos = array_map(fn ($v) => round($v, 2), $tramos);

        // ── Historial de ventas ───────────────────────────────────────────
        $ventasQ = DB::table('sales')->where('company_id', $tid)->where('customer_id', $cli->id)
            ->whereNotIn('status', ['anulado']);
        if ($desde) $ventasQ->whereDate('created_at', '>=', $desde);
        if ($hasta) $ventasQ->whereDate('created_at', '<=', $hasta);
        $ventas = $ventasQ->orderByDesc('id')->limit(300)
            ->get(['id', 'number', 'document_type', 'total', 'payment_method', 'status', 'created_at']);

        // ── Cobros recibidos ──────────────────────────────────────────────
        $cobros = collect();
        if (Schema::hasTable('receivable_payments')) {
            $cobQ = DB::table('receivable_payments as rp')
                ->join('accounts_receivable as r', 'r.id', '=', 'rp.receivable_id')
                ->where('r.company_id', $tid)->where('r.customer_id', $cli->id);
            if ($desde) $cobQ->whereDate('rp.created_at', '>=', $desde);
            if ($hasta) $cobQ->whereDate('rp.created_at', '<=', $hasta);
            // El historial tiene que ser auditable: sin comprobante ni usuario,
            // un listado de montos y métodos no sirve para soporte ni para
            // cuadrar caja. Se traen con LEFT JOIN para no perder filas viejas.
            $cobQ->leftJoin('sales as s2', 's2.id', '=', 'r.sale_id')
                 ->leftJoin('users as u', 'u.id', '=', 'rp.user_id');
            $colRef = Schema::hasColumn('receivable_payments', 'reference')
                ? 'rp.reference as referencia' : DB::raw('null as referencia');
            $cobros = $cobQ->orderByDesc('rp.created_at')->orderByDesc('rp.id')->limit(300)
                ->get([
                    'rp.id', 'rp.receivable_id', 'rp.amount', 'rp.method', 'rp.created_at',
                    's2.number as comprobante', 's2.document_type as tipo',
                    'u.name as usuario', $colRef,
                ]);
        }

        // ── En qué categorías compra ──────────────────────────────────────
        $categorias = collect();
        if (Schema::hasTable('sale_items')) {
            $catQ = DB::table('sale_items as si')
                ->join('sales as s', 's.id', '=', 'si.sale_id')
                ->leftJoin('products as p', 'p.id', '=', 'si.product_id')
                ->leftJoin('categories as c', 'c.id', '=', 'p.category_id')
                ->where('s.company_id', $tid)->where('s.customer_id', $cli->id)
                ->whereNotIn('s.status', ['anulado']);
            if ($desde) $catQ->whereDate('s.created_at', '>=', $desde);
            if ($hasta) $catQ->whereDate('s.created_at', '<=', $hasta);
            $categorias = $catQ->selectRaw("coalesce(nullif(c.name, ''), 'Sin categoría') as categoria,
                                            sum(si.qty * si.unit_price) as total, sum(si.qty) as unidades")
                ->groupBy('categoria')->orderByDesc('total')->limit(30)->get();
        }

        // ── Documentos al crédito del periodo ─────────────────────────────
        // A diferencia de $deuda (que trae SOLO lo abierto para calcular la
        // antigüedad), acá van TODOS los créditos del rango — incluidos los ya
        // pagados — porque la vista de detalle es un histórico: el cliente
        // quiere ver qué compró al crédito y cómo lo fue cancelando.
        // El conteo de abonos va por subconsulta y no por join, para que un
        // documento con 5 abonos no se multiplique en 5 filas.
        $docsQ = DB::table('accounts_receivable as r')
            ->leftJoin('sales as s', 's.id', '=', 'r.sale_id')
            ->where('r.company_id', $tid)
            ->where('r.customer_id', $cli->id);
        // El rango se aplica sobre la EMISIÓN DEL DOCUMENTO (fecha de la venta),
        // no sobre el alta de la cuenta por cobrar. Son fechas distintas: la
        // cuenta puede registrarse después, y el usuario razona por la fecha
        // que figura en el comprobante. Si un crédito no tiene venta asociada
        // se cae a r.created_at para no perder la fila.
        $fechaEmision = "coalesce(s.created_at, r.created_at)";
        if ($desde) $docsQ->whereRaw("date($fechaEmision) >= ?", [$desde]);
        if ($hasta) $docsQ->whereRaw("date($fechaEmision) <= ?", [$hasta]);

        // El conteo de abonos se acota AL MISMO PERÍODO que el resumen de abajo.
        // Antes contaba todo el histórico del documento mientras el resumen solo
        // contaba los del rango: la pantalla mostraba "10 abonos" arriba y
        // "8 abonos" abajo, con S/446.67 de diferencia y sin explicar por qué
        // (detectado el 22/08/2026). Dos cifras del mismo concepto tienen que
        // salir del mismo conjunto.
        // Compromiso de pago: opcional para instancias que aún no migraron.
        $colCompromiso = Schema::hasColumn('accounts_receivable', 'promised_date')
            ? 'r.promised_date, r.promised_note,' : 'null as promised_date, null as promised_note,';

        $tieneAbonos = Schema::hasTable('receivable_payments');
        $rangoAbonos = '';
        $bindAbonos  = [];
        if ($desde) { $rangoAbonos .= ' and date(rp.created_at) >= ?'; $bindAbonos[] = $desde; }
        if ($hasta) { $rangoAbonos .= ' and date(rp.created_at) <= ?'; $bindAbonos[] = $hasta; }

        $selAbonos = $tieneAbonos
            ? "(select count(*) from receivable_payments rp
                 where rp.receivable_id = r.id$rangoAbonos) as n_abonos,
               (select max(rp.created_at) from receivable_payments rp
                 where rp.receivable_id = r.id$rangoAbonos) as ultimo_abono"
            : '0 as n_abonos, null as ultimo_abono';

        // Facturado a (destinatario del comprobante, puede diferir del deudor) y
        // kilos por documento (en frigorífico el peso vive en sale_items.qty).
        $selKilos = Schema::hasTable('sale_items')
            ? "(select coalesce(sum(si.qty), 0) from sale_items si where si.sale_id = r.sale_id) as kilos"
            : "0 as kilos";

        $documentos = $docsQ
            ->selectRaw("r.id, r.sale_id, r.amount, r.paid_amount, r.due_date, r.status,
                         $fechaEmision as emitido,
                         $colCompromiso
                         s.number as comprobante, s.document_type,
                         s.customer_name as facturado_nombre, s.customer_document as facturado_doc,
                         $selKilos, $selAbonos",
                        array_merge($bindAbonos, $bindAbonos))
            ->orderByDesc(DB::raw($fechaEmision))->orderByDesc('r.id')
            ->limit(500)->get()
            ->map(function ($d) use ($hoy, $cli) {
                $dDoc = preg_replace('/\D+/', '', (string) ($d->facturado_doc ?? ''));
                $cDoc = preg_replace('/\D+/', '', (string) ($cli->customer_document ?? ''));
                $facPropio = ($dDoc !== '' && $cDoc !== '')
                    ? ($dDoc === $cDoc)
                    : (trim(mb_strtolower((string) ($d->facturado_nombre ?? ''))) === trim(mb_strtolower((string) ($cli->customer_name ?? ''))));
                $saldo = round((float) $d->amount - (float) $d->paid_amount, 2);
                // Días de atraso: solo cuenta si queda saldo. Un documento
                // pagado tarde ya no está vencido — está cerrado.
                $dias = ($saldo > 0 && $d->due_date)
                    ? (int) floor((strtotime($hoy) - strtotime($d->due_date)) / 86400) : 0;
                return [
                    'id'           => (int) $d->id,
                    'sale_id'      => $d->sale_id ? (int) $d->sale_id : null,
                    'comprobante'  => $d->comprobante ?: ('#' . $d->id),
                    'tipo'         => $d->document_type,
                    'fecha'        => substr((string) $d->emitido, 0, 10),
                    'vence'        => $d->due_date,
                    'total'        => round((float) $d->amount, 2),
                    'pagado'       => round((float) $d->paid_amount, 2),
                    'saldo'        => $saldo,
                    'estado'       => $saldo <= 0 ? 'pagado' : $d->status,
                    'n_abonos'     => (int) $d->n_abonos,
                    'ultimo_abono' => $d->ultimo_abono ? substr((string) $d->ultimo_abono, 0, 10) : null,
                    'dias_atraso'  => max(0, $dias),
                    'compromiso'   => $d->promised_date ? substr((string) $d->promised_date, 0, 10) : null,
                    'compromiso_nota' => $d->promised_note,
                    // Un compromiso vencido y todavía impago es peor señal que
                    // no tener compromiso: la UI lo marca distinto.
                    'compromiso_incumplido' => $d->promised_date && $saldo > 0
                        && substr((string) $d->promised_date, 0, 10) < $hoy,
                    'kilos'         => round((float) ($d->kilos ?? 0), 2),
                    'facturado_propio' => $facPropio,
                    'facturado_a'   => $facPropio ? null : ($d->facturado_nombre ?: null),
                    'facturado_doc' => $facPropio ? null : ($d->facturado_doc ?: null),
                ];
            })->values();

        // Totales del pie: se calculan sobre las MISMAS filas que se muestran,
        // no con una consulta aparte, para que nunca discrepen de la tabla.
        // Abonos del cliente que caen FUERA del rango elegido. Sin este dato la
        // pantalla no puede explicar por qué "pagado" no coincide con la suma de
        // los abonos listados, y el usuario cree que faltan movimientos.
        $fueraRango = ['n' => 0, 'monto' => 0.0];
        if ($tieneAbonos && ($desde || $hasta)) {
            $fq = DB::table('receivable_payments as rp')
                ->join('accounts_receivable as r2', 'r2.id', '=', 'rp.receivable_id')
                ->where('r2.company_id', $tid)->where('r2.customer_id', $cli->id);
            $fq->where(function ($q) use ($desde, $hasta) {
                if ($desde) $q->orWhereRaw('date(rp.created_at) < ?', [$desde]);
                if ($hasta) $q->orWhereRaw('date(rp.created_at) > ?', [$hasta]);
            });
            $fueraRango = [
                'n'     => (int) (clone $fq)->count(),
                'monto' => round((float) (clone $fq)->sum('rp.amount'), 2),
            ];
        }

        // Agrupación por "facturado a" (a nombre de quién salió cada comprobante).
        // El deudor es el mismo cliente; esto desglosa a quién se le emitió.
        $porFacturar = $documentos->groupBy(function ($d) {
            return $d['facturado_propio'] ? '__propio__' : (($d['facturado_doc'] ?: '') . '|' . ($d['facturado_a'] ?: ''));
        })->map(function ($grp) use ($cli) {
            $first  = $grp->first();
            $propio = (bool) $first['facturado_propio'];
            return [
                'facturado_propio' => $propio,
                'nombre'    => $propio ? ($cli->customer_name ?? 'A su nombre') : ($first['facturado_a'] ?: 'Sin nombre'),
                'documento' => $propio ? ($cli->customer_document ?? null) : ($first['facturado_doc'] ?: null),
                'ventas'    => $grp->count(),
                'kilos'     => round((float) $grp->sum('kilos'), 2),
                'total'     => round((float) $grp->sum('total'), 2),
                'saldo'     => round((float) $grp->sum('saldo'), 2),
            ];
        })->sortByDesc('total')->values();

        $totDocs = [
            'documentos' => $documentos->count(),
            'total'      => round((float) $documentos->sum('total'), 2),
            'pagado'     => round((float) $documentos->sum('pagado'), 2),
            'saldo'      => round((float) $documentos->sum('saldo'), 2),
            'kilos'      => round((float) $documentos->sum('kilos'), 2),
            'facturar_a' => $porFacturar->count(),
            'abonos'     => (int) $documentos->sum('n_abonos'),
            'vencidos'   => $documentos->where('dias_atraso', '>', 0)->count(),
            // Para que la UI pueda avisar "hay N abonos fuera del período".
            'abonos_fuera_rango'       => $fueraRango['n'],
            'abonos_fuera_rango_monto' => $fueraRango['monto'],
        ];

        $limite = (float) ($cli->credit_limit ?? 0);

        return response()->json([
            'cliente' => [
                'id' => $cli->id,
                'code' => $cli->code ?? null,
                'nombre' => $cli->customer_name ?? null,
                'documento' => $cli->customer_document ?? null,
                'telefono' => $cli->phone ?? null,
                'email' => $cli->email ?? null,
                'estado' => $cli->status ?? null,
            ],
            'credito' => [
                'limite' => round($limite, 2),
                'usado' => round($saldoTotal, 2),
                'disponible' => round(max(0, $limite - $saldoTotal), 2),
                'vencido' => round($vencido, 2),
                'excedido' => $saldoTotal > $limite,
            ],
            'antiguedad' => $tramos,
            'deuda' => $deuda->map(fn ($d) => [
                'id' => $d->id, 'sale_id' => $d->sale_id,
                'monto' => round((float) $d->amount, 2),
                'pagado' => round((float) $d->paid_amount, 2),
                'saldo' => round((float) $d->amount - (float) $d->paid_amount, 2),
                'vence' => $d->due_date, 'estado' => $d->status,
            ])->values(),
            'documentos' => $documentos,
            'totales_documentos' => $totDocs,
            'por_facturar' => $porFacturar,
            'ventas' => $ventas,
            'cobros' => $cobros,
            'categorias' => $categorias,
            // Tipo de negocio: en el frigorífico la cantidad se vende por peso,
            // así que la vista rotula «Unidades» como «Kilos».
            'business_type' => Schema::hasColumn('companies', 'business_type')
                ? DB::table('companies')->where('id', $tid)->value('business_type')
                : null,
            'totales' => [
                'ventas_periodo' => round((float) $ventas->sum('total'), 2),
                'ventas_count' => $ventas->count(),
                'cobros_periodo' => round((float) $cobros->sum('amount'), 2),
                'saldo_actual' => round($saldoTotal, 2),
            ],
            'rango' => ['desde' => $desde, 'hasta' => $hasta],
        ]);
    }


    /* ─── PUT /receivables/{id}/compromiso ──────────────────────────────────
       Registra (o borra, enviando vacío) la fecha en que el cliente se
       compromete a pagar. No toca due_date a propósito. */
    public function compromiso(Request $request, $id)
    {
        if (! Schema::hasColumn('accounts_receivable', 'promised_date')) {
            return response()->json(['message' => 'Compromiso de pago no disponible: falta migrar.'], 409);
        }
        $tid = $this->tenantId();
        $rec = DB::table('accounts_receivable')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $rec) return response()->json(['message' => 'Documento no encontrado.'], 404);

        $fecha = trim((string) $request->input('promised_date', ''));
        if ($fecha !== '' && ! preg_match('/^\d{4}-\d{2}-\d{2}$/', $fecha)) {
            return response()->json(['message' => 'Fecha inválida. Usa el formato AAAA-MM-DD.'], 422);
        }

        DB::table('accounts_receivable')->where('id', $rec->id)->update([
            'promised_date' => $fecha !== '' ? $fecha : null,
            'promised_note' => mb_substr(trim((string) $request->input('promised_note', '')), 0, 160) ?: null,
            'updated_at'    => now(),
        ]);

        return response()->json(['ok' => true, 'receivable_id' => (int) $rec->id, 'promised_date' => $fecha ?: null]);
    }

    /* ─── GET /receivables/cliente/{id}/export ──────────────────────────────
       Excel con la MISMA técnica del resto del sistema: tabla HTML servida
       como application/vnd.ms-excel (ver ReportController::salesExport). No se
       agrega ninguna librería. */
    public function exportCliente(Request $request, $id)
    {
        $rep = $this->reporte360($request, $id);
        $data = json_decode($rep->getContent(), true);
        if (! is_array($data) || ! isset($data['cliente'])) {
            return response()->json(['message' => 'Cliente no encontrado.'], 404);
        }

        $cli   = $data['cliente'];
        $cred  = $data['credito'];
        $tot   = $data['totales_documentos'];
        $desde = $data['rango']['desde'] ?: '';
        $hasta = $data['rango']['hasta'] ?: '';

        $h = '<html><head><meta charset="UTF-8"></head><body>';
        // El código encabeza el reporte: es lo que liga ventas, pagos y créditos
        // a un mismo cliente (PDF de observaciones, "reporte único por cliente").
        $h .= '<table border="0"><tr><td><b>Codigo</b></td><td>' . $this->xls($cli['code'] ?: '-') . '</td></tr>';
        $h .= '<tr><td><b>Cliente</b></td><td>' . $this->xls($cli['nombre']) . '</td></tr>';
        $h .= '<tr><td><b>Documento</b></td><td>' . $this->xls($cli['documento']) . '</td></tr>';
        $h .= '<tr><td><b>Periodo</b></td><td>' . $this->xls($desde . ' a ' . $hasta) . '</td></tr>';
        $h .= '<tr><td><b>Linea de credito</b></td><td>' . $this->xls($cred['limite']) . '</td></tr>';
        $h .= '<tr><td><b>Saldo pendiente</b></td><td>' . $this->xls($cred['usado']) . '</td></tr>';
        $h .= '<tr><td><b>Deuda vencida</b></td><td>' . $this->xls($cred['vencido']) . '</td></tr></table><br>';

        $h .= '<table border="1"><thead><tr>';
        foreach (['Comprobante','Tipo','Emitido','Vence','Compromiso','Total','Pagado','Falta','Abonos','Dias atraso','Estado'] as $c) {
            $h .= '<th>' . $this->xls($c) . '</th>';
        }
        $h .= '</tr></thead><tbody>';
        foreach ($data['documentos'] as $d) {
            $h .= '<tr>';
            foreach ([$d['comprobante'], $d['tipo'], $d['fecha'], $d['vence'], $d['compromiso'],
                      $d['total'], $d['pagado'], $d['saldo'], $d['n_abonos'], $d['dias_atraso'],
                      $d['dias_atraso'] > 0 ? 'Vencido' : $d['estado']] as $v) {
                $h .= '<td>' . $this->xls($v) . '</td>';
            }
            $h .= '</tr>';
        }
        $h .= '<tr><td colspan="5"><b>TOTAL</b></td><td><b>' . $this->xls($tot['total']) . '</b></td>';
        $h .= '<td><b>' . $this->xls($tot['pagado']) . '</b></td><td><b>' . $this->xls($tot['saldo']) . '</b></td>';
        $h .= '<td><b>' . $this->xls($tot['abonos']) . '</b></td><td colspan="2"></td></tr>';
        $h .= '</tbody></table><br>';

        $h .= '<table border="1"><thead><tr>';
        foreach (['Fecha','Documento','Metodo','N. operacion','Usuario','Monto'] as $c) $h .= '<th>' . $this->xls($c) . '</th>';
        $h .= '</tr></thead><tbody>';
        foreach ($data['cobros'] as $c) {
            $h .= '<tr>';
            foreach ([substr((string) $c['created_at'], 0, 10), $c['comprobante'] ?? '', $c['method'],
                      $c['referencia'] ?? '', $c['usuario'] ?? '', $c['amount']] as $v) {
                $h .= '<td>' . $this->xls($v) . '</td>';
            }
            $h .= '</tr>';
        }
        $h .= '</tbody></table>';

        // Historial de ventas y desglose por categoría: el PDF pide que el
        // reporte por cliente cubra "la totalidad las compras, pagos y detalle"
        // y "que se detalle por categoría". Sin esto el Excel solo traía la
        // deuda y los abonos.
        $h .= '<br><table border="1"><thead><tr>';
        foreach (['Fecha','Comprobante','Tipo','Pago','Estado','Total'] as $c) $h .= '<th>' . $this->xls($c) . '</th>';
        $h .= '</tr></thead><tbody>';
        $totVentas = 0.0;
        foreach ($data['ventas'] as $v) {
            $totVentas += (float) $v['total'];
            $h .= '<tr>';
            foreach ([substr((string) $v['created_at'], 0, 10), $v['number'], $v['document_type'],
                      $v['payment_method'], $v['status'], $v['total']] as $x) {
                $h .= '<td>' . $this->xls($x) . '</td>';
            }
            $h .= '</tr>';
        }
        $h .= '<tr><td colspan="5"><b>TOTAL VENTAS</b></td><td><b>' . $this->xls(round($totVentas, 2)) . '</b></td></tr>';
        $h .= '</tbody></table>';

        $h .= '<br><table border="1"><thead><tr>';
        foreach (['Categoria','Unidades','Total'] as $c) $h .= '<th>' . $this->xls($c) . '</th>';
        $h .= '</tr></thead><tbody>';
        $totCat = 0.0;
        foreach ($data['categorias'] as $c) {
            $totCat += (float) $c['total'];
            $h .= '<tr><td>' . $this->xls($c['categoria']) . '</td><td>' . $this->xls($c['unidades'])
                . '</td><td>' . $this->xls($c['total']) . '</td></tr>';
        }
        $h .= '<tr><td colspan="2"><b>TOTAL</b></td><td><b>' . $this->xls(round($totCat, 2)) . '</b></td></tr>';
        $h .= '</tbody></table></body></html>';

        $slug = preg_replace('/[^A-Za-z0-9]+/', '_', (string) ($cli['documento'] ?: $cli['nombre']));
        return response($h, 200, [
            'Content-Type'        => 'application/vnd.ms-excel; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="credito_' . $slug . '_' . $desde . '_' . $hasta . '.xls"',
            'Cache-Control'       => 'max-age=0, no-cache, must-revalidate, proxy-revalidate',
        ]);
    }

    // Mismo helper que ReportController: escapar para la tabla HTML del .xls.
    private function xls($value)
    {
        return htmlspecialchars((string) $value, ENT_QUOTES, 'UTF-8');
    }

    /* ─── GET /receivables/recordatorio-alertas ─────────────────────────────
       Clientes con deuda VENCIDA cuyo último recordatorio tiene más de N días
       (o nunca se les recordó): la campana de cobranza. Evita dos males:
       olvidarse de cobrar y acosar al que ya se le recordó ayer. */
    public function recordatorioAlertas(Request $request)
    {
        $tid = $this->tenantId();
        if (! Schema::hasColumn('accounts_receivable', 'last_reminder_at')) {
            return response()->json(['count' => 0, 'rows' => []]);
        }
        $dias = max(1, min(30, (int) $request->query('dias', 7)));
        $corte = now()->subDays($dias);

        $rows = DB::table('accounts_receivable as r')
            ->join('customers as c', 'c.id', '=', 'r.customer_id')
            ->where('r.company_id', $tid)
            ->whereRaw('r.amount - r.paid_amount > 0.005')
            ->whereNotNull('r.due_date')->where('r.due_date', '<', now()->toDateString())
            ->groupBy('r.customer_id', 'c.customer_name', 'c.code')
            ->havingRaw('coalesce(max(r.last_reminder_at), \'1970-01-01\') < ?', [$corte])
            ->orderByRaw('sum(r.amount - r.paid_amount) desc')
            ->limit(15)
            ->get([
                DB::raw('r.customer_id'),
                DB::raw('c.customer_name as nombre'),
                DB::raw('c.code as codigo'),
                DB::raw('round(sum(r.amount - r.paid_amount)::numeric, 2) as vencido'),
                DB::raw('max(r.last_reminder_at) as ultimo_recordatorio'),
                DB::raw('max(current_date - r.due_date) as dias_atraso'),
            ]);

        return response()->json(['count' => $rows->count(), 'dias' => $dias, 'rows' => $rows]);
    }

    /* ─── POST /receivables/cliente/{id}/recordatorio ───────────────────────
       Arma y envía el recordatorio de cobro por CORREO. WhatsApp no pasa por
       acá: se resuelve con un enlace wa.me desde el frontend (mismo patrón que
       ExpiringPromosView), sin API ni costo por mensaje.

       Devuelve también el texto plano para que el frontend lo muestre ANTES de
       enviar y pueda reutilizarlo en el enlace de WhatsApp. */
    public function recordatorio(Request $request, $id)
    {
        $tid = $this->tenantId();
        $cli = DB::table('customers')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $cli) return response()->json(['message' => 'Cliente no encontrado.'], 404);

        $ids = array_filter(array_map('intval', (array) $request->input('receivable_ids', [])));
        if (! $ids) return response()->json(['message' => 'Elige al menos un documento.'], 422);

        $docs = DB::table('accounts_receivable as r')
            ->leftJoin('sales as s', 's.id', '=', 'r.sale_id')
            ->where('r.company_id', $tid)->where('r.customer_id', $cli->id)
            ->whereIn('r.id', $ids)
            ->get(['r.id', 'r.amount', 'r.paid_amount', 'r.due_date', 'r.sale_id',
                   's.number as comprobante', 's.document_type', 's.created_at as emitido', 's.total as venta_total']);
        if ($docs->isEmpty()) return response()->json(['message' => 'Los documentos no corresponden a este cliente.'], 422);

        $co    = DB::table('companies')->where('id', $tid)->first();
        $marca = $co->nombre_comercial ?? $co->razon_social ?? 'Tu negocio';
        $total = 0.0;
        $lineas = [];
        foreach ($docs as $d) {
            $saldo  = round((float) $d->amount - (float) $d->paid_amount, 2);
            $total += $saldo;
            $lineas[] = [
                'doc' => $d->comprobante ?: ('#' . $d->id), 'vence' => $d->due_date, 'saldo' => $saldo,
                'sale_id' => $d->sale_id, 'tipo' => $d->document_type, 'emitido' => $d->emitido,
                'total' => (float) ($d->venta_total ?: $d->amount),
            ];
        }
        $total = round($total, 2);

        // Texto plano: es lo que se muestra en pantalla y lo que viaja por WhatsApp.
        $t  = "Hola " . ($cli->customer_name ?: 'cliente') . ", te recordamos que tienes "
            . count($lineas) . " documento" . (count($lineas) === 1 ? '' : 's')
            . " pendiente" . (count($lineas) === 1 ? '' : 's') . " por S/ " . number_format($total, 2)
            . " en " . $marca . ".\n\n";
        foreach ($lineas as $l) {
            $t .= "· " . $l['doc'] . " — S/ " . number_format($l['saldo'], 2)
               . ($l['vence'] ? " (vence " . date('d/m/Y', strtotime($l['vence'])) . ")" : '') . "\n";
        }
        $compromiso = trim((string) $request->input('promised_date', ''));
        if ($compromiso !== '') $t .= "\nQuedamos atentos al pago el " . date('d/m/Y', strtotime($compromiso)) . ".";
        $t .= "\n\nGracias.";

        // Compromiso de pago sobre los documentos elegidos, en el mismo paso.
        if ($compromiso !== '' && Schema::hasColumn('accounts_receivable', 'promised_date')) {
            DB::table('accounts_receivable')->whereIn('id', $ids)->where('company_id', $tid)
                ->update(['promised_date' => $compromiso, 'updated_at' => now()]);
        }

        $canal = (string) $request->input('canal', 'correo');

        // Estampar el recordatorio en los documentos incluidos: alimenta la
        // notificación de cobranza y la columna «último recordatorio». El
        // preview NO estampa (solo arma el texto).
        $estampar = function () use ($ids, $tid) {
            if (Schema::hasColumn('accounts_receivable', 'last_reminder_at')) {
                DB::table('accounts_receivable')->whereIn('id', $ids)->where('company_id', $tid)
                    ->update(['last_reminder_at' => now()]);
            }
        };

        if ($canal !== 'correo') {
            // WhatsApp: el frontend abre wa.me con este texto. No se envía nada acá.
            if ($canal === 'whatsapp') $estampar();
            return response()->json(['ok' => true, 'canal' => $canal, 'texto' => $t,
                                     'telefono' => $cli->phone, 'total' => $total]);
        }

        // Destino reescribible SOLO para este envío: el cajero puede corregir
        // el correo sin tocar la ficha del cliente (no se persiste).
        $destino = trim((string) $request->input('email', ''));
        if ($destino !== '' && ! filter_var($destino, FILTER_VALIDATE_EMAIL)) {
            return response()->json(['ok' => false, 'message' => 'El correo escrito no es válido.'], 422);
        }
        if ($destino === '') $destino = trim((string) ($cli->email ?? ''));
        if ($destino === '') {
            return response()->json(['ok' => false, 'message' => 'Este cliente no tiene correo registrado. Escribe uno para este envío.'], 422);
        }

        // ── Correo con la identidad de la empresa ────────────────────────
        $accent = trim((string) ($co->accent_color ?? '')) ?: '#0f6e56';
        // Si el accent es demasiado claro (cercano al blanco), usar fallback oscuro
        if (preg_match('/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i', $accent, $m)) {
            $lum = (0.299 * hexdec($m[1]) + 0.587 * hexdec($m[2]) + 0.114 * hexdec($m[3])) / 255;
            if ($lum > 0.85) {
                $accent = '#0f6e56';
            }
        }
        $tipoDocN = fn ($tp) => ['boleta' => 'Boleta', 'factura' => 'Factura', 'nota_venta' => 'Nota de venta', 'ticket' => 'Ticket'][$tp] ?? ($tp ?: 'Documento');

        // Logo: companies.logo_data (data-URI o base64 pelado). Se incrusta
        // como adjunto CID — Gmail bloquea las imágenes data: en el cuerpo.
        $logoBin = null; $logoMime = 'image/png';
        $rawLogo = (string) ($co->logo_data ?? '');
        if ($rawLogo !== '') {
            if (preg_match('#^data:(image/[a-z0-9.+-]+);base64,(.+)$#is', $rawLogo, $mm)) {
                $logoMime = $mm[1]; $logoBin = base64_decode($mm[2]) ?: null;
            } else {
                $logoBin = base64_decode($rawLogo, true) ?: null;
            }
        }

        $html = '<div style="background:#f2f4f6;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;">'
              . '<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb;">'
              . '<div style="background:' . e($accent) . ';padding:18px 22px;color:#fff;">'
              . ($logoBin ? '<img src="__LOGO_CID__" alt="" style="height:40px;display:block;margin-bottom:8px;border-radius:6px;background:#fff;padding:3px;">' : '')
              . '<div style="font-size:18px;font-weight:bold;letter-spacing:.2px;">' . e($marca) . '</div>'
              . ($co->ruc ? '<div style="font-size:11px;opacity:.85;">RUC ' . e($co->ruc) . '</div>' : '')
              . '</div>'
              . '<div style="padding:20px 22px;">'
              . '<p style="font-size:14px;margin:0 0 6px;">Hola <b>' . e($cli->customer_name) . '</b>,</p>'
              . '<p style="font-size:13px;color:#475569;margin:0 0 14px;">Te recordamos que tienes '
              . count($lineas) . ' documento' . (count($lineas) === 1 ? '' : 's') . ' pendiente' . (count($lineas) === 1 ? '' : 's') . ' de pago:</p>'
              . '<table style="width:100%;border-collapse:collapse;font-size:12.5px;margin:0 0 6px;">'
              . '<tr>'
              . '<th align="left" style="padding:7px 8px;background:#f8fafc;border-bottom:2px solid ' . e($accent) . ';color:#334155;">Documento</th>'
              . '<th align="left" style="padding:7px 8px;background:#f8fafc;border-bottom:2px solid ' . e($accent) . ';color:#334155;">Emitido</th>'
              . '<th align="left" style="padding:7px 8px;background:#f8fafc;border-bottom:2px solid ' . e($accent) . ';color:#334155;">Vence</th>'
              . '<th align="right" style="padding:7px 8px;background:#f8fafc;border-bottom:2px solid ' . e($accent) . ';color:#334155;">Saldo</th></tr>';
        foreach ($lineas as $l) {
            $html .= '<tr>'
                   . '<td style="padding:7px 8px;border-bottom:1px solid #eef1f4;"><b>' . e($l['doc']) . '</b>'
                   . '<br><span style="color:#94a3b8;font-size:11px;">' . e($tipoDocN($l['tipo'])) . '</span></td>'
                   . '<td style="padding:7px 8px;border-bottom:1px solid #eef1f4;color:#475569;">'
                   . ($l['emitido'] ? date('d/m/Y', strtotime($l['emitido'])) : '—') . '</td>'
                   . '<td style="padding:7px 8px;border-bottom:1px solid #eef1f4;color:#475569;">'
                   . ($l['vence'] ? date('d/m/Y', strtotime($l['vence'])) : '—') . '</td>'
                   . '<td align="right" style="padding:7px 8px;border-bottom:1px solid #eef1f4;"><b>S/ '
                   . number_format($l['saldo'], 2) . '</b></td></tr>';
        }
        $html .= '<tr><td colspan="3" align="right" style="padding:9px 8px;font-size:13px;">Total pendiente</td>'
               . '<td align="right" style="padding:9px 8px;"><b style="font-size:15px;color:' . e($accent) . ';">S/ '
               . number_format($total, 2) . '</b></td></tr></table>';
        if ($compromiso !== '') {
            $html .= '<p style="font-size:13px;background:#fef9c3;border:1px solid #fde68a;border-radius:8px;padding:9px 12px;">'
                   . 'Quedamos atentos al pago el <b>' . date('d/m/Y', strtotime($compromiso)) . '</b>.</p>';
        }
        $html .= '<p style="font-size:12px;color:#64748b;margin:14px 0 0;">Adjuntamos el detalle de tus comprobantes. '
               . 'Si ya realizaste el pago, ignora este mensaje.</p>'
               . '</div>'
               . '<div style="padding:12px 22px;border-top:1px solid #eef1f4;font-size:11px;color:#94a3b8;">'
               . e($marca)
               . ($co->direccion ? ' · ' . e($co->direccion) : '')
               . (($co->telefono ?? '') ? ' · Tel. ' . e($co->telefono) : '')
               . '</div></div></div>';

        // ── Adjuntos: el comprobante de cada documento, en PDF ───────────
        $adjuntos = [];
        foreach (array_slice($lineas, 0, 10) as $l) {
            if (! $l['sale_id']) continue;
            try {
                $venta = DB::table('sales')->where('id', $l['sale_id'])->first();
                if (! $venta) continue;
                $items = Schema::hasTable('sale_items')
                    ? DB::table('sale_items')->where('sale_id', $venta->id)->orderBy('id')->get()
                    : collect();
                $adjuntos[] = [
                    'bin' => $this->comprobantePdf($co, $venta, $items, $cli),
                    'name' => str_replace(['/', ' '], '-', ($venta->number ?: ('doc-' . $venta->id))) . '.pdf',
                ];
            } catch (\Throwable $e) {
                Log::warning('Recordatorio: no se pudo generar el PDF de ' . $l['doc'] . ': ' . $e->getMessage());
            }
        }

        try {
            Mail::send('emails.cobranza', ['html' => $html], function ($m) use ($destino, $marca, $logoBin, $logoMime, $adjuntos) {
                $m->to($destino)->subject('Recordatorio de pago — ' . $marca);
                foreach ($adjuntos as $a) {
                    $m->attachData($a['bin'], $a['name'], ['mime' => 'application/pdf']);
                }
                if ($logoBin) {
                    try {
                        $cid = $m->embedData($logoBin, 'logo.png', $logoMime);
                        // Laravel 9 cambio SwiftMailer por Symfony Mailer: el
                        // mensaje ya no es un Swift_Message con setBody(), sino
                        // un Symfony\Component\Mime\Email con html().
                        $correo = $m->getSymfonyMessage();
                        $correo->html(str_replace('__LOGO_CID__', $cid, (string) $correo->getHtmlBody()));
                    } catch (\Throwable $e) { /* sin logo: el correo sale igual */ }
                }
            });
            $estampar();
            return response()->json(['ok' => true, 'canal' => 'correo', 'sent_to' => $destino,
                                     'texto' => $t, 'total' => $total]);
        } catch (\Throwable $e) {
            return response()->json(['ok' => false, 'message' => 'No se pudo enviar el correo: ' . $e->getMessage()], 500);
        }
    }

    /* ─── GET /receivables/cliente/{id}/reparto ─────────────────────────────
       Propone cómo repartir un monto entre los documentos con saldo.
       Orden: VENCIMIENTO primero (lo que vence antes se cobra antes) y, a
       igualdad de vencimiento, ANTIGÜEDAD de emisión. Es una propuesta: el
       frontend la muestra y deja corregirla antes de confirmar. */
    public function reparto(Request $request, $id)
    {
        $tid = $this->tenantId();
        $cli = DB::table('customers')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $cli) return response()->json(['message' => 'Cliente no encontrado.'], 404);

        $monto = round((float) $request->query('monto', 0), 2);

        $docs = DB::table('accounts_receivable as r')
            ->leftJoin('sales as s', 's.id', '=', 'r.sale_id')
            ->where('r.company_id', $tid)->where('r.customer_id', $cli->id)
            ->whereIn('r.status', ['pendiente', 'parcial'])
            ->selectRaw('r.id, r.amount, r.paid_amount, r.due_date, r.created_at,
                         s.number as comprobante, s.document_type,
                         coalesce(s.created_at, r.created_at) as emitido')
            ->get()
            ->map(fn ($d) => [
                'id'          => (int) $d->id,
                'comprobante' => $d->comprobante ?: ('#' . $d->id),
                'tipo'        => $d->document_type,
                'vence'       => $d->due_date,
                'emitido'     => substr((string) $d->emitido, 0, 10),
                'saldo'       => round((float) $d->amount - (float) $d->paid_amount, 2),
            ])
            ->filter(fn ($d) => $d['saldo'] > 0)
            // Vencimiento asc; sin fecha de vencimiento va al final (no se sabe
            // cuándo urge). Desempate por emisión: lo más viejo primero.
            ->sortBy([
                fn ($a, $b) => strcmp($a['vence'] ?: '9999-12-31', $b['vence'] ?: '9999-12-31'),
                fn ($a, $b) => strcmp($a['emitido'], $b['emitido']),
            ])
            ->values();

        $restante = $monto;
        $reparto = $docs->map(function ($d) use (&$restante) {
            $aplica = $restante > 0 ? min($restante, $d['saldo']) : 0.0;
            $restante = round($restante - $aplica, 2);
            return $d + ['aplica' => round($aplica, 2), 'queda' => round($d['saldo'] - $aplica, 2)];
        })->values();

        return response()->json([
            'monto'      => $monto,
            'documentos' => $reparto,
            'aplicado'   => round($monto - max(0, $restante), 2),
            'sin_asignar'=> round(max(0, $restante), 2),
            'deuda_total'=> round((float) $docs->sum('saldo'), 2),
        ]);
    }

    /* ─── POST /receivables/cliente/{id}/abono-multiple ─────────────────────
       Registra un abono repartido entre varios documentos EN UNA TRANSACCIÓN:
       o entran todos los movimientos o no entra ninguno. Registrarlos de a uno
       desde el frontend dejaría la caja descuadrada si falla el tercero. */
    public function abonoMultiple(Request $request, $id)
    {
        $tid = $this->tenantId();
        $cli = DB::table('customers')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $cli) return response()->json(['message' => 'Cliente no encontrado.'], 404);

        $lineas = collect((array) $request->input('aplicaciones', []))
            ->map(fn ($l) => ['receivable_id' => (int) ($l['receivable_id'] ?? 0),
                              'amount' => round((float) ($l['amount'] ?? 0), 2)])
            ->filter(fn ($l) => $l['receivable_id'] > 0 && $l['amount'] > 0)
            ->values();
        if ($lineas->isEmpty()) {
            return response()->json(['message' => 'No hay nada que aplicar.'], 422);
        }

        $method = strtolower(trim((string) $request->input('method', '')));
        if ($method === '') return response()->json(['message' => 'Elige un método de pago.'], 422);
        // Misma whitelist que pay(): sin esto entraba cualquier texto y el
        // movimiento de caja caía siempre a «efectivo esperado», descuadrando
        // el arqueo por método.
        $metodosOk = ['efectivo', 'yape', 'plin', 'tarjeta', 'transferencia'];
        if (! in_array($method, $metodosOk, true)) {
            return response()->json(['message' => 'Método de pago no permitido.'], 422);
        }
        $ref = mb_substr(trim((string) $request->input('reference', '')), 0, 60);

        $deudaAntes = (float) DB::table('accounts_receivable')
            ->where('company_id', $tid)->where('customer_id', $cli->id)
            ->whereIn('status', ['pendiente', 'parcial'])
            ->selectRaw('coalesce(sum(amount - paid_amount),0) as t')->value('t');

        $tieneRef = Schema::hasColumn('receivable_payments', 'reference');
        $aplicadas = [];

        DB::beginTransaction();
        try {
            foreach ($lineas as $l) {
                $rec = DB::table('accounts_receivable')
                    ->where('company_id', $tid)->where('customer_id', $cli->id)
                    ->where('id', $l['receivable_id'])->lockForUpdate()->first();
                if (! $rec) throw new \RuntimeException('Documento no encontrado o ajeno al cliente.');

                $saldo = round((float) $rec->amount - (float) $rec->paid_amount, 2);
                if ($l['amount'] > $saldo + 0.001) {
                    throw new \RuntimeException('El abono supera el saldo del documento.');
                }

                $fila = [
                    'company_id'    => $tid,
                    'receivable_id' => $rec->id,
                    'user_id'       => $request->user()->id ?? null,
                    'amount'        => $l['amount'],
                    'method'        => $method,
                    'created_at'    => now(), 'updated_at' => now(),
                ];
                if ($ref !== '' && $tieneRef) $fila['reference'] = $ref;
                DB::table('receivable_payments')->insert($fila);

                $nuevoPagado = round((float) $rec->paid_amount + $l['amount'], 2);
                DB::table('accounts_receivable')->where('id', $rec->id)->update([
                    'paid_amount' => $nuevoPagado,
                    'status'      => $nuevoPagado >= (float) $rec->amount - 0.001 ? 'pagado' : 'parcial',
                    'updated_at'  => now(),
                ]);

                $aplicadas[] = [
                    'receivable_id' => (int) $rec->id,
                    'monto'         => $l['amount'],
                    'saldo_antes'   => $saldo,
                    'saldo_despues' => round($saldo - $l['amount'], 2),
                ];
            }

            // ── El abono repartido TAMBIÉN entra a la caja ──────────────────
            // pay() (abono a un solo documento) sí generaba su movimiento y
            // subía el esperado del método; abonoMultiple no hacía ninguna de
            // las dos cosas, así que la plata cobrada al fiado desaparecía del
            // cuadre del turno. Un solo movimiento por el total repartido.
            $totalAbono = round((float) $lineas->sum('amount'), 2);
            $ses = DB::table('cash_sessions')->where('company_id', $tid)->where('status', 'open')
                ->when($request->filled('cash_session_id'), fn ($q) => $q->where('id', $request->input('cash_session_id')))
                ->orderByDesc('id')->lockForUpdate()->first();
            if ($ses && $totalAbono > 0) {
                if (Schema::hasTable('cash_movements')) {
                    DB::table('cash_movements')->insert([
                        'cash_session_id' => $ses->id,
                        'code'            => 'FIA-' . date('Ymd-His') . '-' . rand(100, 999),
                        'type'            => 'abono_fiado',
                        'method'          => $method,
                        'amount'          => $totalAbono,
                        'reason'          => 'Abono a crédito de ' . ($cli->customer_name ?? 'cliente') . ' (' . $lineas->count() . ' documento(s))',
                        'reference'       => $ref !== '' ? $ref : null,
                        'user_id'         => $request->user()->id ?? null,
                        'user_name'       => $request->user()->name ?? null,
                        'approval_status' => 'none',
                        'payload_json'    => json_encode(['receivable_ids' => $lineas->pluck('receivable_id')->all()]),
                        'created_at'      => now(),
                        'updated_at'      => now(),
                    ]);
                }
                $col = ['efectivo' => 'expected_cash', 'yape' => 'expected_yape', 'plin' => 'expected_plin',
                        'tarjeta' => 'expected_card', 'transferencia' => 'expected_transfer'][$method] ?? 'expected_cash';
                if (Schema::hasColumn('cash_sessions', $col)) {
                    DB::table('cash_sessions')->where('id', $ses->id)
                        ->update([$col => (float) $ses->{$col} + $totalAbono, 'updated_at' => now()]);
                }
            }
            DB::commit();
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['message' => $e->getMessage()], 422);
        }

        $total = round((float) $lineas->sum('amount'), 2);
        return response()->json([
            'ok'            => true,
            'total'         => $total,
            'aplicaciones'  => $aplicadas,
            'deuda_antes'   => round($deudaAntes, 2),
            'deuda_despues' => round($deudaAntes - $total, 2),
        ]);
    }

    /* ─── GET /receivables/tendencia ─────────────────────────────────────── */
    /**
     * Serie de los últimos 6 meses para el gráfico de tendencia:
     *   cartera  = deuda viva al cierre del mes (créditos acumulados − abonos acumulados)
     *   abonos   = lo cobrado dentro del mes
     *   creditos = lo prestado dentro del mes
     * Se calcula acumulando TODA la historia (dos GROUP BY chicos), no solo la
     * ventana: la cartera de un mes depende de lo anterior a la ventana.
     */
    public function tendencia(Request $request)
    {
        $tid = $this->tenantId();

        $porMesCreditos = DB::table('accounts_receivable')->where('company_id', $tid)
            ->selectRaw("to_char(created_at, 'YYYY-MM') as mes, sum(amount) as total")
            ->groupBy('mes')->pluck('total', 'mes');

        $porMesAbonos = DB::table('receivable_payments')->where('company_id', $tid)
            ->selectRaw("to_char(created_at, 'YYYY-MM') as mes, sum(amount) as total")
            ->groupBy('mes')->pluck('total', 'mes');

        $mesesConDato = array_unique(array_merge(array_keys($porMesCreditos->all()), array_keys($porMesAbonos->all())));
        sort($mesesConDato);

        // Acumulado previo a la ventana de 6 meses
        $ventana = [];
        for ($i = 5; $i >= 0; $i--) $ventana[] = now()->startOfMonth()->subMonths($i)->format('Y-m');
        $cartera = 0.0;
        foreach ($mesesConDato as $m) {
            if ($m >= $ventana[0]) break;
            $cartera += (float) ($porMesCreditos[$m] ?? 0) - (float) ($porMesAbonos[$m] ?? 0);
        }

        $serie = [];
        foreach ($ventana as $m) {
            $creditos = (float) ($porMesCreditos[$m] ?? 0);
            $abonos = (float) ($porMesAbonos[$m] ?? 0);
            $cartera += $creditos - $abonos;
            $serie[] = [
                'mes' => $m,
                'creditos' => round($creditos, 2),
                'abonos' => round($abonos, 2),
                'cartera' => round(max(0, $cartera), 2),
            ];
        }

        $limiteTotal = (float) DB::table('customers')->where('company_id', $tid)->sum('credit_limit');

        return response()->json(['meses' => $serie, 'limite_total' => round($limiteTotal, 2)]);
    }

    /* ─── GET /receivables/tendencia/lectura ─────────────────────────────── */
    /**
     * Lectura de la tendencia generada por IA (Gemini, la misma integración
     * del resto del sistema). Regla de la casa: si no hay API key o el modelo
     * no responde, se devuelve lectura null y el frontend muestra SOLO el
     * gráfico — nunca un texto inventado en el servidor.
     */
    public function tendenciaLectura(Request $request)
    {
        $tid = $this->tenantId();
        $serie = $this->tendencia($request)->getData(true);
        $meses = $serie['meses'];

        $conDatos = array_filter($meses, fn ($m) => $m['cartera'] > 0 || $m['abonos'] > 0 || $m['creditos'] > 0);
        if (count($conDatos) < 2) {
            return response()->json(['lectura' => null, 'motivo' => 'Todavía no hay historia de crédito suficiente para leer una tendencia.']);
        }

        $lineas = array_map(fn ($m) => sprintf(
            '%s: cartera fin de mes S/ %.2f, prestado S/ %.2f, cobrado S/ %.2f',
            $m['mes'], $m['cartera'], $m['creditos'], $m['abonos']
        ), $meses);

        $prompt = "Eres el analista financiero de una botica en Perú. Estos son los últimos 6 meses de su cartera de créditos a clientes (fiado):\n"
            . implode("\n", $lineas)
            . "\nLímite de crédito total asignado a clientes: S/ " . number_format($serie['limite_total'], 2, '.', '')
            . "\nEscribe una lectura de la tendencia en español, máximo 3 frases cortas y concretas, con cifras. "
            . "Di si la cartera crece o baja, si el ritmo de cobranza acompaña, y una acción concreta si hace falta. "
            . "Sin saludos, sin encabezados, sin markdown.";

        $lectura = $this->askGeminiText($prompt);
        if ($lectura === null) {
            return response()->json(['lectura' => null, 'motivo' => 'La IA no está disponible en este momento.']);
        }
        return response()->json(['lectura' => $lectura, 'modelo' => env('GEMINI_MODEL', 'gemini-3.1-flash-lite')]);
    }

    /** Texto plano vía Gemini con modelo y clave de respaldo (mismo patrón que
     *  DigemidAlertController). Null si no hay key o todos los intentos fallan. */
    private function askGeminiText(string $prompt): ?string
    {
        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey === '') return null;

        $model         = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $fallbackModel = env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it');

        $text = $this->callGeminiModel($model, $apiKey, $prompt)
             ?? $this->callGeminiModel($fallbackModel, $apiKey, $prompt);

        if (! $text) {
            $fallbackKey = env('GEMINI_API_KEY_FALLBACK');
            if ($fallbackKey) {
                $text = $this->callGeminiModel($model, (string) $fallbackKey, $prompt)
                     ?? $this->callGeminiModel($fallbackModel, (string) $fallbackKey, $prompt);
            }
        }
        if (! $text) return null;

        $text = trim($text);
        $text = preg_replace('/^```(?:\w+)?\s*/m', '', $text);
        $text = preg_replace('/\s*```$/m', '', $text);
        $text = trim($text, " \t\n\r\"'");
        return $text !== '' ? $text : null;
    }

    /** PDF simple del comprobante para adjuntar al recordatorio de cobranza. */
    private function comprobantePdf($co, $venta, $items, $cli): string
    {
        require_once app_path('Libraries/FPDF/fpdf.php');
        $tx = fn ($v) => iconv('UTF-8', 'ISO-8859-1//TRANSLIT', (string) $v);
        $tipo = ['boleta' => 'BOLETA DE VENTA', 'factura' => 'FACTURA', 'nota_venta' => 'NOTA DE VENTA'][$venta->document_type] ?? 'DOCUMENTO';

        $pdf = new \FPDF('P', 'mm', 'A4');
        $pdf->AddPage();
        $pdf->SetFont('Arial', 'B', 14);
        $pdf->Cell(0, 7, $tx($co->nombre_comercial ?: $co->razon_social), 0, 1);
        $pdf->SetFont('Arial', '', 9);
        if ($co->razon_social) $pdf->Cell(0, 5, $tx($co->razon_social), 0, 1);
        if ($co->ruc) $pdf->Cell(0, 5, $tx('RUC ' . $co->ruc), 0, 1);
        if ($co->direccion) $pdf->Cell(0, 5, $tx($co->direccion), 0, 1);
        $pdf->Ln(4);
        $pdf->SetFont('Arial', 'B', 12);
        $pdf->Cell(0, 7, $tx($tipo . ' ' . ($venta->number ?: '')), 1, 1, 'C');
        $pdf->Ln(3);
        $pdf->SetFont('Arial', '', 10);
        $pdf->Cell(0, 5, $tx('Cliente: ' . ($venta->customer_name ?: $cli->customer_name)), 0, 1);
        if ($venta->customer_document ?: $cli->customer_document) {
            $pdf->Cell(0, 5, $tx('Doc.: ' . ($venta->customer_document ?: $cli->customer_document)), 0, 1);
        }
        $pdf->Cell(0, 5, $tx('Emitido: ' . date('d/m/Y', strtotime($venta->created_at))), 0, 1);
        $pdf->Ln(3);

        $pdf->SetFont('Arial', 'B', 9);
        $pdf->SetFillColor(240, 242, 245);
        $pdf->Cell(100, 6, $tx('Descripción'), 1, 0, 'L', true);
        $pdf->Cell(20, 6, $tx('Cant.'), 1, 0, 'R', true);
        $pdf->Cell(30, 6, $tx('P. unit.'), 1, 0, 'R', true);
        $pdf->Cell(30, 6, $tx('Importe'), 1, 1, 'R', true);
        $pdf->SetFont('Arial', '', 9);
        if (count($items)) {
            foreach ($items as $it) {
                $nombre = $it->product_name ?? $it->name ?? ('Producto ' . ($it->product_id ?? ''));
                $qty = (float) ($it->qty ?? 1);
                $pu = (float) ($it->unit_price ?? $it->price ?? 0);
                $pdf->Cell(100, 6, $tx(mb_substr($nombre, 0, 55)), 1);
                $pdf->Cell(20, 6, $tx(rtrim(rtrim(number_format($qty, 2), '0'), '.')), 1, 0, 'R');
                $pdf->Cell(30, 6, $tx(number_format($pu, 2)), 1, 0, 'R');
                $pdf->Cell(30, 6, $tx(number_format($qty * $pu, 2)), 1, 1, 'R');
            }
        } else {
            // Documento sin detalle de ítems (venta migrada o sembrada).
            $pdf->Cell(100, 6, $tx('Venta al crédito'), 1);
            $pdf->Cell(20, 6, '1', 1, 0, 'R');
            $pdf->Cell(30, 6, $tx(number_format((float) $venta->total, 2)), 1, 0, 'R');
            $pdf->Cell(30, 6, $tx(number_format((float) $venta->total, 2)), 1, 1, 'R');
        }
        $pdf->SetFont('Arial', 'B', 10);
        $pdf->Cell(150, 7, $tx('TOTAL S/'), 1, 0, 'R');
        $pdf->Cell(30, 7, $tx(number_format((float) $venta->total, 2)), 1, 1, 'R');
        $pdf->Ln(6);
        $pdf->SetFont('Arial', 'I', 8);
        $pdf->Cell(0, 5, $tx('Copia generada para recordatorio de cobranza — ' . date('d/m/Y H:i')), 0, 1);
        return $pdf->Output('S');
    }

    private function callGeminiModel(string $model, string $apiKey, string $prompt): ?string
    {
        try {
            $response = Http::timeout(30)
                ->withHeaders(['Content-Type' => 'application/json'])
                ->post(
                    "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$apiKey}",
                    [
                        'contents' => [[ 'role' => 'user', 'parts' => [['text' => $prompt]] ]],
                        'generationConfig' => ['temperature' => 0.2, 'maxOutputTokens' => 400],
                    ]
                );
            if (! $response->successful()) {
                Log::warning("Tendencia Gemini {$model} HTTP {$response->status()}");
                return null;
            }
            return $response->json('candidates.0.content.parts.0.text') ?: null;
        } catch (\Throwable $e) {
            Log::warning("Tendencia Gemini {$model}: " . $e->getMessage());
            return null;
        }
    }
}
