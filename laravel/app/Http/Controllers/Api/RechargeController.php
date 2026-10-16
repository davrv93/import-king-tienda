<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * RechargeController — Recargas de celular y punto Yape (mostrador).
 *
 * Contrato del módulo micro «Recargas»:
 *   GET  /recharges?date=YYYY-MM-DD  → { items, summary } del día
 *   POST /recharges                  → registra la operación y, si el cajero
 *                                      tiene caja abierta, su movimiento de
 *                                      efectivo (el cuadre del turno la incluye)
 *   POST /recharges/{id}/cancel      → anula y revierte el efectivo en caja
 *
 * Efecto en efectivo (positivo = entra a la caja):
 *   celular / yape-depósito → +(amount + commission)
 *   yape-retiro             → −(amount − commission)
 */
class RechargeController extends Controller
{
    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    private function userId(Request $r)   { return $r->user() ? ($r->user()->id ?? null) : null; }
    private function userName(Request $r) { return $r->user() ? ($r->user()->name ?? 'Usuario') : 'Usuario'; }

    private function scoped()
    {
        $tid = $this->tenantId();
        $q = DB::table('recharges');
        return $tid === null ? $q->whereRaw('1 = 0') : $q->where('company_id', $tid);
    }

    /** Efecto neto en efectivo; positivo entra a caja. */
    private function cashEffect($kind, $direction, $amount, $commission)
    {
        if ($kind === 'yape' && $direction === 'out') {
            return -1 * ($amount - $commission);
        }
        return $amount + $commission;
    }

    /** La caja abierta DEL cajero (mismo criterio que /cash/current). */
    private function openSessionFor(Request $r)
    {
        if (! Schema::hasTable('cash_sessions')) return null;
        $q = DB::table('cash_sessions')->where('status', 'open')->orderByDesc('id');
        if (Schema::hasColumn('cash_sessions', 'company_id')) {
            $tid = $this->tenantId();
            if ($tid === null) return null;
            $q->where('company_id', $tid);
        }
        $uid = $this->userId($r);
        if ($uid) $q->where('user_id', $uid);
        return $q->first();
    }

    private function bumpExpectedCash($sessionId, $amount)
    {
        if (! $sessionId || ! Schema::hasColumn('cash_sessions', 'expected_cash')) return;
        $s = DB::table('cash_sessions')->where('id', $sessionId)->lockForUpdate()->first();
        if (! $s) return;
        DB::table('cash_sessions')->where('id', $sessionId)
            ->update(['expected_cash' => ((float) $s->expected_cash) + $amount, 'updated_at' => now()]);
    }

    private function pushMovement($sessionId, Request $r, $type, $signed, $reason, $reference)
    {
        if (! $sessionId || ! Schema::hasTable('cash_movements')) return null;
        $movId = DB::table('cash_movements')->insertGetId([
            'cash_session_id' => $sessionId,
            'code'            => 'RCG-' . date('Ymd-His') . '-' . rand(100, 999),
            'type'            => $type,
            'method'          => 'efectivo',
            'amount'          => $signed,
            'reason'          => $reason,
            'reference'       => $reference,
            'user_id'         => $this->userId($r),
            'user_name'       => $this->userName($r),
            'approval_status' => 'none',
            'payload_json'    => json_encode([]),
            'created_at'      => now(),
            'updated_at'      => now(),
        ]);
        $this->bumpExpectedCash($sessionId, $signed);
        return $movId;
    }

    private function summary($rows)
    {
        $s = [
            'celular_total' => 0.0, 'celular_count' => 0,
            'yape_in' => 0.0, 'yape_out' => 0.0, 'yape_in_count' => 0, 'yape_out_count' => 0,
            'commission_total' => 0.0, 'cash_net' => 0.0,
        ];
        foreach ($rows as $r) {
            if (($r->status ?? '') === 'anulada') continue;
            $amount = (float) $r->amount; $comm = (float) $r->commission;
            if ($r->kind === 'celular') { $s['celular_total'] += $amount; $s['celular_count']++; }
            elseif (($r->direction ?? 'in') === 'out') { $s['yape_out'] += $amount; $s['yape_out_count']++; }
            else { $s['yape_in'] += $amount; $s['yape_in_count']++; }
            $s['commission_total'] += $comm;
            $s['cash_net'] += $this->cashEffect($r->kind, $r->direction ?? 'in', $amount, $comm);
        }
        foreach ($s as $k => $v) if (is_float($v)) $s[$k] = round($v, 2);
        return $s;
    }

    public function index(Request $request)
    {
        if (! Schema::hasTable('recharges')) {
            return response()->json(['items' => [], 'summary' => $this->summary([])]);
        }
        $date = $request->query('date') ?: now()->toDateString();
        $rows = $this->scoped()->whereDate('created_at', $date)->orderByDesc('id')->limit(200)->get();
        return response()->json(['items' => $rows, 'summary' => $this->summary($rows)]);
    }

    public function store(Request $request)
    {
        if (! Schema::hasTable('recharges')) {
            return response()->json(['message' => 'El módulo de recargas no está habilitado en esta instancia (falta la migración).'], 503);
        }
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        $kind = strtolower((string) $request->input('kind'));
        if (! in_array($kind, ['celular', 'yape'])) {
            return response()->json(['message' => 'Tipo inválido: usa celular o yape.'], 422);
        }
        $direction = $kind === 'yape'
            ? (strtolower((string) $request->input('direction', 'in')) === 'out' ? 'out' : 'in')
            : 'in';
        $amount = round((float) $request->input('amount', 0), 2);
        if ($amount <= 0) return response()->json(['message' => 'El monto debe ser mayor a cero.'], 422);
        $commission = max(0.0, round((float) $request->input('commission', 0), 2));
        if ($kind === 'yape' && $direction === 'out' && $commission > $amount) {
            return response()->json(['message' => 'La comisión no puede superar el monto del retiro.'], 422);
        }
        $phone = preg_replace('/\D+/', '', (string) $request->input('phone', '')) ?: null;
        $operator = $kind === 'celular' ? (trim((string) $request->input('operator', '')) ?: null) : null;

        return DB::transaction(function () use ($request, $tid, $kind, $direction, $amount, $commission, $phone, $operator) {
            $session = $this->openSessionFor($request);
            $id = DB::table('recharges')->insertGetId([
                'company_id'      => $tid,
                'user_id'         => $this->userId($request),
                'user_name'       => $this->userName($request),
                'cash_session_id' => $session->id ?? null,
                'kind'            => $kind,
                'direction'       => $direction,
                'operator'        => $operator,
                'phone'           => $phone,
                'amount'          => $amount,
                'commission'      => $commission,
                'status'          => 'registrada',
                'notes'           => trim((string) $request->input('notes', '')) ?: null,
                'created_at'      => now(),
                'updated_at'      => now(),
            ]);
            $effect = $this->cashEffect($kind, $direction, $amount, $commission);
            $label = $kind === 'celular'
                ? 'Recarga celular ' . ($operator ?: '') . ($phone ? ' ' . $phone : '')
                : ($direction === 'out' ? 'Retiro Yape' : 'Depósito Yape') . ($phone ? ' ' . $phone : '');
            $movId = $this->pushMovement($session->id ?? null, $request, 'recarga_' . $kind, $effect, trim($label), 'recharge#' . $id);
            if ($movId) {
                DB::table('recharges')->where('id', $id)->update(['cash_movement_id' => $movId, 'updated_at' => now()]);
            }
            $row = DB::table('recharges')->where('id', $id)->first();
            return response()->json(['recharge' => $row, 'in_cash_session' => (bool) $movId], 201);
        });
    }

    public function cancel(Request $request, $id)
    {
        if (! Schema::hasTable('recharges')) {
            return response()->json(['message' => 'El módulo de recargas no está habilitado en esta instancia.'], 503);
        }
        $row = $this->scoped()->where('id', $id)->first();
        if (! $row) return response()->json(['message' => 'Operación no encontrada.'], 404);
        if ($row->status === 'anulada') return response()->json(['message' => 'La operación ya está anulada.'], 422);

        return DB::transaction(function () use ($request, $row) {
            // Revertir en la caja original si sigue abierta; si no, en la caja
            // abierta del cajero actual; sin caja abierta solo se marca anulada.
            $sessionId = null;
            if ($row->cash_movement_id && $row->cash_session_id) {
                $orig = DB::table('cash_sessions')->where('id', $row->cash_session_id)->where('status', 'open')->first();
                $sessionId = $orig->id ?? null;
            }
            if (! $sessionId) {
                $sessionId = $this->openSessionFor($request)->id ?? null;
            }
            $reverse = $row->cash_movement_id
                ? -1 * $this->cashEffect($row->kind, $row->direction ?? 'in', (float) $row->amount, (float) $row->commission)
                : 0.0;
            if ($sessionId && $reverse != 0.0) {
                $this->pushMovement($sessionId, $request, 'recarga_anulacion', $reverse,
                    'Anulación recarga #' . $row->id . ': ' . ($request->input('reason') ?: 'sin motivo'), 'recharge#' . $row->id);
            }
            DB::table('recharges')->where('id', $row->id)->update([
                'status'       => 'anulada',
                'reason'       => substr((string) ($request->input('reason') ?: 'Anulación'), 0, 255),
                'cancelled_at' => now(),
                'updated_at'   => now(),
            ]);
            return response()->json(['recharge' => DB::table('recharges')->where('id', $row->id)->first(), 'cash_reverted' => (bool) ($sessionId && $reverse != 0.0)]);
        });
    }
}
