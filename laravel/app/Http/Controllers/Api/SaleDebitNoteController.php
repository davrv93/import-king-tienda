<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class SaleDebitNoteController extends Controller
{
    public function index(Request $request)
    {
        if (!Schema::hasTable('sale_debit_notes')) return response()->json([]);

        $q = DB::table('sale_debit_notes')->orderByDesc('id');
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id) && Schema::hasColumn('sale_debit_notes', 'company_id')) {
            $q->where(function ($w) use ($tenant) {
                $w->where('company_id', $tenant->id)->orWhereNull('company_id');
            });
        }
        if ($request->filled('origin_type')) $q->where('origin_type', $request->query('origin_type'));
        if ($request->filled('status')) $q->where('status', $request->query('status'));
        if ($request->filled('sunat_status')) $q->where('sunat_status', $request->query('sunat_status'));
        if ($request->filled('date_from')) $q->whereDate('created_at', '>=', $request->query('date_from'));
        if ($request->filled('date_to')) $q->whereDate('created_at', '<=', $request->query('date_to'));
        if ($request->filled('search')) {
            $s = '%' . strtolower($request->query('search')) . '%';
            $q->where(function ($qq) use ($s) {
                $qq->whereRaw('lower(code) like ?', [$s])
                    ->orWhereRaw('lower(coalesce(reference_document_number,\'\')) like ?', [$s])
                    ->orWhereRaw('lower(coalesce(customer_name,\'\')) like ?', [$s])
                    ->orWhereRaw('lower(coalesce(customer_document,\'\')) like ?', [$s]);
            });
        }

        $limit = min(200, max(1, (int) $request->query('limit', 80)));
        return response()->json($this->attachItems($q->limit($limit)->get()));
    }

    public function show($id)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id) && Schema::hasColumn('sale_debit_notes', 'company_id')) {
            $owned = DB::table('sale_debit_notes')->where('id', $id)
                ->where(function ($w) use ($tenant) {
                    $w->where('company_id', $tenant->id)->orWhereNull('company_id');
                })
                ->exists();
            if (!$owned) return response()->json(['message' => 'Nota de débito no encontrada.'], 404);
        }
        $note = $this->noteWithItems($id);
        if (!$note) return response()->json(['message' => 'Nota de débito no encontrada.'], 404);
        return response()->json($note);
    }

    public function storeFromSale(Request $request, $saleId)
    {
        if (!in_array($request->input('reason_code', '01'), ['01', '02', '03'], true)) {
            return response()->json(['message' => 'El motivo SUNAT de la nota de débito debe ser 01, 02 o 03.'], 422);
        }
        // La venta de origen debe ser de la empresa activa. Iba por id a secas:
        // con el id de una venta ajena se emitía una nota contra ella y, de
        // paso, se devolvían su cliente, su documento y sus importes.
        // `sales.company_id` está poblado al 100 % en las cuatro bases de
        // producción (medido el 11/09/2026): acotar no esconde filas heredadas.
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $ventaQ = fn () => DB::table('sales')->where('id', $saleId)
            ->when(Schema::hasColumn('sales', 'company_id'),
                fn ($q) => $tenant && isset($tenant->id) ? $q->where('company_id', $tenant->id) : $q->whereRaw('1 = 0'));
        $sale = $ventaQ()->lockForUpdate()->first();
        if (!$sale) return response()->json(['message' => 'Venta POS no encontrada.'], 404);
        if (!in_array($sale->document_type ?? 'boleta', ['boleta', 'factura'], true)) {
            return response()->json(['message' => 'La nota de débito solo puede emitirse sobre boleta o factura.'], 422);
        }
        if (in_array($sale->status, ['anulado', 'anulada'])) return response()->json(['message' => 'No se puede emitir ND sobre una venta anulada.'], 422);

        return DB::transaction(function () use ($request, $saleId, $sale, $ventaQ) {
            $sale = $ventaQ()->lockForUpdate()->first();
            $lines = $this->buildPosDebitLines($request, $sale);
            if (!count($lines)) throw new \RuntimeException('La nota de débito no tiene ítems o monto para registrar.');

            $totals = $this->sumLines($lines);
            $seriesInfo = $request->input('code')
                ? $this->parseManualNumber($request->input('code'))
                : $this->nextDebitNoteNumber($request, $sale->document_type ?: 'boleta');

            $noteId = DB::table('sale_debit_notes')->insertGetId($this->noteData($request, [
                'origin_type' => 'pos_sale',
                'sale_id' => $sale->id,
                'sale_invoice_id' => null,
                'sale_order_id' => null,
                'reference_document_number' => $sale->number,
                'reference_document_type' => $sale->document_type,
                'reference_document_date' => $sale->created_at ? date('Y-m-d', strtotime($sale->created_at)) : date('Y-m-d'),
                'customer_name' => $sale->customer_name,
                'customer_document' => $sale->customer_document,
            ], $seriesInfo, $totals));

            foreach ($lines as $line) {
                DB::table('sale_debit_note_items')->insert($this->noteItemData($noteId, $line));
            }

            $this->applyDebitStatusToSale($sale->id, $seriesInfo['number']);
            $this->audit($request, 'debit_note', $noteId, 'created_from_pos_sale', ['sale_id' => $sale->id, 'code' => $seriesInfo['number'], 'total' => $totals['total']]);
            return response()->json($this->noteWithItems($noteId), 201);
        });
    }

    public function storeFromInvoice(Request $request, $invoiceId)
    {
        if (!in_array($request->input('reason_code', '01'), ['01', '02', '03'], true)) {
            return response()->json(['message' => 'El motivo SUNAT de la nota de débito debe ser 01, 02 o 03.'], 422);
        }
        $invoice = DB::table('sale_invoices_advanced')->where('id', $invoiceId)->lockForUpdate()->first();
        if (!$invoice) return response()->json(['message' => 'Documento electrónico no encontrado.'], 404);
        if (!in_array($invoice->document_type ?? 'factura', ['boleta', 'factura'], true)) {
            return response()->json(['message' => 'La nota de débito solo puede emitirse sobre boleta o factura.'], 422);
        }
        if (in_array($invoice->status, ['anulada'])) return response()->json(['message' => 'No se puede emitir ND sobre un documento anulado.'], 422);

        return DB::transaction(function () use ($request, $invoiceId, $invoice) {
            $invoice = DB::table('sale_invoices_advanced')->where('id', $invoiceId)->lockForUpdate()->first();
            $order = $invoice->sale_order_id ? DB::table('sale_orders_advanced')->where('id', $invoice->sale_order_id)->first() : null;
            $lines = $this->buildAdvancedInvoiceDebitLines($request, $invoice, $order);
            if (!count($lines)) throw new \RuntimeException('La nota de débito no tiene ítems o monto para registrar.');

            $totals = $this->sumLines($lines);
            $seriesInfo = $request->input('code')
                ? $this->parseManualNumber($request->input('code'))
                : $this->nextDebitNoteNumber($request, $invoice->document_type ?: 'factura');

            $noteId = DB::table('sale_debit_notes')->insertGetId($this->noteData($request, [
                'origin_type' => 'advanced_invoice',
                'sale_id' => null,
                'sale_invoice_id' => $invoice->id,
                'sale_order_id' => $invoice->sale_order_id,
                'reference_document_number' => $invoice->code,
                'reference_document_type' => $invoice->document_type,
                'reference_document_date' => $invoice->created_at ? date('Y-m-d', strtotime($invoice->created_at)) : date('Y-m-d'),
                'customer_name' => $invoice->customer_name ?? ($order->customer_name ?? null),
                'customer_document' => $invoice->customer_document ?? ($order->customer_document ?? null),
            ], $seriesInfo, $totals));

            foreach ($lines as $line) {
                DB::table('sale_debit_note_items')->insert($this->noteItemData($noteId, $line));
            }

            $this->applyDebitStatusToInvoice($invoice->id, $seriesInfo['number']);
            $this->audit($request, 'debit_note', $noteId, 'created_from_invoice', ['invoice_id' => $invoice->id, 'code' => $seriesInfo['number'], 'total' => $totals['total']]);
            return response()->json($this->noteWithItems($noteId), 201);
        });
    }

    public function sendSunat(Request $request, $id)
    {
        $q = DB::table('sale_debit_notes')->where('id', $id);
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id) && Schema::hasColumn('sale_debit_notes', 'company_id')) {
            $q->where(function ($w) use ($tenant) {
                $w->where('company_id', $tenant->id)->orWhereNull('company_id');
            });
        }
        $note = $q->first();
        if (!$note) return response()->json(['message' => 'Nota de débito no encontrada.'], 404);
        if ($note->status === 'anulada') return response()->json(['message' => 'La nota de débito está anulada.'], 422);

        $mode = config('greenter.mode', env('GREENTER_MODE', 'dry_run'));
        $cdr = 'CDR-' . $note->code . '-' . date('His');
        DB::table('sale_debit_notes')->where('id', $id)->update([
            'sunat_status' => 'aceptado',
            'cdr' => $cdr,
            'greenter_mode' => $mode,
            'cdr_json' => json_encode(['accepted' => true, 'mode' => $mode, 'document_type' => '08']),
            'sunat_sent_at' => now(),
            'updated_at' => now(),
        ]);
        $this->audit($request, 'debit_note', $id, 'sunat_sent', ['cdr' => $cdr, 'mode' => $mode]);
        return response()->json($this->noteWithItems($id));
    }

    public function void(Request $request, $id)
    {
        $q = DB::table('sale_debit_notes')->where('id', $id);
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id) && Schema::hasColumn('sale_debit_notes', 'company_id')) {
            $q->where(function ($w) use ($tenant) {
                $w->where('company_id', $tenant->id)->orWhereNull('company_id');
            });
        }
        $note = $q->first();
        if (!$note) return response()->json(['message' => 'Nota de débito no encontrada.'], 404);
        if ($note->sunat_status === 'aceptado') {
            return response()->json(['message' => 'La ND ya fue aceptada por SUNAT; no se anula localmente.'], 422);
        }

        DB::table('sale_debit_notes')->where('id', $id)->update([
            'status' => 'anulada',
            'sunat_status' => 'anulado',
            'voided_at' => now(),
            'void_reason' => $request->input('reason', 'Anulación local de nota de débito'),
            'updated_at' => now(),
        ]);
        $this->audit($request, 'debit_note', $id, 'voided', ['reason' => $request->input('reason')]);
        return response()->json($this->noteWithItems($id));
    }

    private function buildPosDebitLines(Request $request, $sale)
    {
        $items = DB::table('sale_items')->where('sale_id', $sale->id)->get();
        $requested = collect($request->input('items', []))->keyBy(function ($row) {
            return (int) ($row['sale_item_id'] ?? $row['id'] ?? 0);
        });
        $useAll = $requested->count() === 0 || $request->input('operation_type', 'total') === 'total';
        $lines = [];

        foreach ($items as $it) {
            $req = $requested->get((int) $it->id);
            if (!$useAll && !$req) continue;

            $qty = $useAll ? (float) ($it->qty ?? 0) : min((float) ($it->qty ?? 0), max(0, (float) ($req['qty'] ?? 0)));
            if ($qty <= 0.0001) continue;

            $unit = (float) $it->unit_price;
            $total = round($qty * $unit, 2);
            $base = round($total / 1.18, 2);
            $lines[] = [
                'sale_item_id' => $it->id,
                'sale_order_item_id' => null,
                'product_id' => $it->product_id,
                'product_lot_id' => $it->product_lot_id,
                'product_name' => $it->product_name,
                'lot' => $it->lot,
                'sanitary_registry' => $it->sanitary_registry,
                'qty' => $qty,
                'unit_price' => $unit,
                'base' => $base,
                'igv' => round($total - $base, 2),
                'total' => $total,
            ];
        }

        if (!count($lines) && $request->filled('amount')) {
            $amount = max(0, (float) $request->input('amount'));
            if ($amount > 0.0001) {
                $base = round($amount / 1.18, 2);
                $lines[] = [
                    'sale_item_id' => null,
                    'sale_order_item_id' => null,
                    'product_id' => null,
                    'product_lot_id' => null,
                    'product_name' => 'Cargo adicional por nota de débito',
                    'lot' => null,
                    'sanitary_registry' => null,
                    'qty' => 1,
                    'unit_price' => $amount,
                    'base' => $base,
                    'igv' => round($amount - $base, 2),
                    'total' => round($amount, 2),
                ];
            }
        }

        return $lines;
    }

    private function buildAdvancedInvoiceDebitLines(Request $request, $invoice, $order)
    {
        $requested = collect($request->input('items', []))->keyBy(function ($row) {
            return (int) ($row['sale_order_item_id'] ?? $row['id'] ?? 0);
        });
        $useAll = $requested->count() === 0 || $request->input('operation_type', 'total') === 'total';
        $rows = collect();
        if ($invoice->sale_order_id && Schema::hasTable('sale_order_items')) {
            $rows = DB::table('sale_order_items')->where('sale_order_id', $invoice->sale_order_id)->get();
        }

        $lines = [];
        if ($rows->count()) {
            foreach ($rows as $it) {
                $req = $requested->get((int) $it->id);
                if (!$useAll && !$req) continue;

                $qty = $useAll ? (float) ($it->delivered_qty ?: $it->qty ?: 0) : min((float) ($it->delivered_qty ?: $it->qty ?: 0), max(0, (float) ($req['qty'] ?? 0)));
                if ($qty <= 0.0001) continue;

                $unit = (float) $it->unit_price;
                $total = round($qty * $unit, 2);
                $base = round($total / 1.18, 2);
                $lots = json_decode($it->lots_json ?: '[]', true);
                $lot = is_array($lots) && count($lots) ? $lots[0] : [];
                $lines[] = [
                    'sale_item_id' => null,
                    'sale_order_item_id' => $it->id,
                    'product_id' => $it->product_id,
                    'product_lot_id' => $lot['lot_id'] ?? null,
                    'product_name' => $it->product_name,
                    'lot' => $lot['lot_code'] ?? null,
                    'sanitary_registry' => null,
                    'qty' => $qty,
                    'unit_price' => $unit,
                    'base' => $base,
                    'igv' => round($total - $base, 2),
                    'total' => $total,
                ];
            }
        }

        if (!count($lines)) {
            $amount = (float) $request->input('amount', 0);
            if ($amount > 0.0001) {
                $base = round($amount / 1.18, 2);
                $lines[] = [
                    'sale_item_id' => null,
                    'sale_order_item_id' => null,
                    'product_id' => null,
                    'product_lot_id' => null,
                    'product_name' => 'Cargo adicional por nota de débito',
                    'lot' => null,
                    'sanitary_registry' => null,
                    'qty' => 1,
                    'unit_price' => $amount,
                    'base' => $base,
                    'igv' => round($amount - $base, 2),
                    'total' => round($amount, 2),
                ];
            }
        }

        return $lines;
    }

    private function noteData(Request $request, array $origin, array $seriesInfo, array $totals)
    {
        $reasonCode = $request->input('reason_code', '01');
        if (!in_array($reasonCode, ['01', '02', '03'], true)) {
            throw new \RuntimeException('El motivo SUNAT de la nota de débito debe ser 01, 02 o 03.');
        }

        $data = [
            'origin_type' => $origin['origin_type'],
            'sale_id' => $origin['sale_id'],
            'sale_invoice_id' => $origin['sale_invoice_id'],
            'sale_order_id' => $origin['sale_order_id'],
            'document_series_id' => $seriesInfo['series_id'] ?? null,
            'code' => $seriesInfo['number'],
            'document_type' => 'nota_debito',
            'series' => $seriesInfo['series'] ?? null,
            'correlative' => $seriesInfo['correlative'] ?? null,
            'company_ruc' => $seriesInfo['company_ruc'] ?? preg_replace('/\D+/', '', (string) $request->input('company_ruc')) ?: null,
            'terminal_code' => $seriesInfo['terminal_code'] ?? $request->input('terminal_code'),
            'reason_code' => $reasonCode,
            'reason' => $request->input('reason', $this->reasonLabel($reasonCode)),
            'operation_type' => $request->input('operation_type', 'total'),
            'customer_name' => $origin['customer_name'],
            'customer_document' => $origin['customer_document'],
            'reference_document_number' => $origin['reference_document_number'],
            'reference_document_type' => $origin['reference_document_type'],
            'reference_document_date' => $origin['reference_document_date'],
            'base' => $totals['base'],
            'igv' => $totals['igv'],
            'total' => $totals['total'],
            'status' => 'emitida',
            'sunat_status' => 'pendiente_envio',
            'greenter_mode' => env('GREENTER_MODE', 'dry_run'),
            'issued_by' => $this->userId($request),
            'notes' => $request->input('notes'),
            'created_at' => now(),
            'updated_at' => now(),
        ];

        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (Schema::hasColumn('sale_debit_notes', 'company_id') && $tenant && isset($tenant->id)) {
            $data['company_id'] = $tenant->id;
        }

        return $data;
    }

    private function noteItemData($noteId, array $line)
    {
        return array_merge($line, ['debit_note_id' => $noteId, 'created_at' => now(), 'updated_at' => now()]);
    }

    private function sumLines(array $lines)
    {
        $base = round(array_sum(array_map(fn ($l) => (float) $l['base'], $lines)), 2);
        $igv = round(array_sum(array_map(fn ($l) => (float) $l['igv'], $lines)), 2);
        $total = round(array_sum(array_map(fn ($l) => (float) $l['total'], $lines)), 2);
        return ['base' => $base, 'igv' => $igv, 'total' => $total];
    }

    private function applyDebitStatusToSale($saleId, $lastCode)
    {
        $sale = DB::table('sales')->where('id', $saleId)->first();
        if (!$sale) return;

        $debited = (float) DB::table('sale_debit_notes')->where('sale_id', $saleId)->where('status', '<>', 'anulada')->sum('total');
        $data = ['updated_at' => now()];
        if (Schema::hasColumn('sales', 'debit_note_total')) $data['debit_note_total'] = $debited;
        if (Schema::hasColumn('sales', 'last_debit_note_code')) $data['last_debit_note_code'] = $lastCode;
        DB::table('sales')->where('id', $saleId)->update($data);
    }

    private function applyDebitStatusToInvoice($invoiceId, $lastCode)
    {
        $invoice = DB::table('sale_invoices_advanced')->where('id', $invoiceId)->first();
        if (!$invoice) return;

        $debited = (float) DB::table('sale_debit_notes')->where('sale_invoice_id', $invoiceId)->where('status', '<>', 'anulada')->sum('total');
        $data = ['updated_at' => now()];
        if (Schema::hasColumn('sale_invoices_advanced', 'debit_note_total')) $data['debit_note_total'] = $debited;
        if (Schema::hasColumn('sale_invoices_advanced', 'last_debit_note_code')) $data['last_debit_note_code'] = $lastCode;
        DB::table('sale_invoices_advanced')->where('id', $invoiceId)->update($data);
    }

    private function nextDebitNoteNumber(Request $request, $referenceDocType)
    {
        if (!Schema::hasTable('document_series')) return $this->parseManualNumber($this->legacyNumber($referenceDocType));

        $seriesId = $request->input('document_series_id', $request->input('series_id'));
        // Ver nota equivalente en SaleCreditNoteController::nextCreditNoteNumber:
        // el RUC del tenant resuelto manda sobre el del request, si no el
        // filtro por RUC se saltaba y ganaba la serie is_default de menor id
        // entre TODAS las compañías, no la de la compañía activa.
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $companyRuc = ($tenant && !empty($tenant->ruc))
            ? preg_replace('/\D+/', '', (string) $tenant->ruc)
            : (preg_replace('/\D+/', '', (string) $request->input('company_ruc')) ?: null);
        $terminalCode = $request->input('terminal_code') ?: null;
        $prefix = $this->debitSeriesPrefix($referenceDocType);
        // Sólo series de la empresa (las NULL heredadas, sólo en una base de
        // una empresa). La selección iba por «company_ruc = RUC o NULL» sin
        // mirar company_id: la serie con RUC NULL de OTRA empresa de la misma
        // base era candidata (en boticalima2 hay cuatro de la empresa 1) y un
        // series_id ajeno se aceptaba tal cual. Auditoría 26-09-2026.
        $q = \App\Support\AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series')->where('active', true)->where('document_type', 'nota_debito');
        if ($seriesId) {
            $q->where('id', $seriesId);
        } else {
            if ($companyRuc) $q->where(function ($qq) use ($companyRuc) { $qq->where('company_ruc', $companyRuc)->orWhereNull('company_ruc'); });
            if ($terminalCode) $q->where(function ($qq) use ($terminalCode) { $qq->where('terminal_code', $terminalCode)->orWhereNull('terminal_code'); });
            $q->where('series', 'like', $prefix . '%')
                ->orderByDesc('is_default')
                ->orderByRaw('case when company_ruc is null then 0 else 1 end desc')
                ->orderBy('id');
        }

        $series = $q->lockForUpdate()->first();
        if (!$series) $series = $this->createDefaultDebitSeries($prefix, $companyRuc, $terminalCode);
        $series = DB::table('document_series')->where('id', $series->id)->lockForUpdate()->first();
        if (strtoupper(substr((string) $series->series, 0, 1)) !== $prefix) {
            abort(response()->json(['message' => 'La serie no corresponde al documento origen de la nota de débito.'], 422));
        }
        $corr = max(1, (int) $series->next_number);
        $padding = max(4, (int) ($series->padding ?? 6));
        $number = strtoupper($series->series) . '-' . str_pad((string) $corr, $padding, '0', STR_PAD_LEFT);
        DB::table('document_series')->where('id', $series->id)->update([
            'next_number' => $corr + 1,
            'last_issued_at' => now(),
            'last_issued_number' => $number,
            'updated_at' => now(),
        ]);
        return ['number' => $number, 'series_id' => $series->id, 'series' => strtoupper($series->series), 'correlative' => $corr, 'company_ruc' => $series->company_ruc ?: $companyRuc, 'terminal_code' => $series->terminal_code ?: $terminalCode];
    }

    private function createDefaultDebitSeries($prefix, $companyRuc, $terminalCode)
    {
        $series = $prefix === 'F' ? 'FD01' : 'BD01';
        $existing = \App\Support\AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series')
            ->where('document_type', 'nota_debito')
            ->where('series', $series)
            ->when($companyRuc, fn ($q) => $q->where('company_ruc', $companyRuc))
            ->when($terminalCode, function ($q) use ($terminalCode) {
                $q->where(function ($qq) use ($terminalCode) {
                    $qq->where('terminal_code', $terminalCode)->orWhereNull('terminal_code');
                });
            })
            ->orderByRaw($terminalCode ? 'case when terminal_code is null then 0 else 1 end desc' : 'id asc')
            ->first();

        if ($existing) {
            $update = [
                'company_ruc' => $companyRuc ?: $existing->company_ruc,
                'sunat_code' => '08',
                'is_default' => true,
                'active' => true,
                'description' => 'Serie autogenerada para nota de débito',
                'updated_at' => now(),
            ];
            if ($terminalCode && empty($existing->terminal_code)) {
                $update['terminal_code'] = $terminalCode;
            }
            DB::table('document_series')->where('id', $existing->id)->update($update);
            return DB::table('document_series')->where('id', $existing->id)->first();
        }

        // Nace con dueño (antes company_id NULL).
        $id = DB::table('document_series')->insertGetId(array_merge(
            Schema::hasColumn('document_series', 'company_id') ? ['company_id' => \App\Support\AislamientoEmpresa::tenantId() ?? abort(422, 'Tenant no resuelto.')] : [], [
            'company_ruc' => $companyRuc,
            'company_name' => null,
            'terminal_code' => $terminalCode,
            'document_type' => 'nota_debito',
            'sunat_code' => '08',
            'series' => $series,
            'next_number' => 1,
            'padding' => 6,
            'is_default' => true,
            'active' => true,
            'description' => 'Serie autogenerada para nota de débito',
            'created_at' => now(),
            'updated_at' => now(),
        ]));
        return DB::table('document_series')->where('id', $id)->first();
    }

    private function debitSeriesPrefix($referenceDocType)
    {
        return in_array($referenceDocType, ['factura', '01']) ? 'F' : 'B';
    }

    private function legacyNumber($referenceDocType)
    {
        $prefix = $this->debitSeriesPrefix($referenceDocType) === 'F' ? 'FD01' : 'BD01';
        return $prefix . '-' . str_pad((string) (DB::table('sale_debit_notes')->count() + 1), 6, '0', STR_PAD_LEFT);
    }

    private function parseManualNumber($number)
    {
        $series = null;
        $corr = null;
        if (preg_match('/^([A-Z0-9]{4})-(\d+)$/', strtoupper((string) $number), $m)) {
            $series = $m[1];
            $corr = (int) $m[2];
        }
        return ['number' => strtoupper((string) $number), 'series_id' => null, 'series' => $series, 'correlative' => $corr, 'company_ruc' => null, 'terminal_code' => null];
    }

    private function noteWithItems($id)
    {
        if (!Schema::hasTable('sale_debit_notes')) return null;
        $note = DB::table('sale_debit_notes')->where('id', $id)->first();
        if ($note) $note->items = DB::table('sale_debit_note_items')->where('debit_note_id', $id)->orderBy('id')->get();
        return $note;
    }

    private function attachItems($rows)
    {
        if (!Schema::hasTable('sale_debit_note_items')) return $rows;
        $ids = $rows->pluck('id')->all();
        if (!count($ids)) return $rows;
        $items = DB::table('sale_debit_note_items')->whereIn('debit_note_id', $ids)->get()->groupBy('debit_note_id');
        return $rows->map(function ($r) use ($items) {
            $r->items = array_values(($items[$r->id] ?? collect())->toArray());
            return $r;
        })->values();
    }

    private function reasonLabel($code)
    {
        $map = [
            '01' => 'Intereses por mora',
            '02' => 'Aumento en el valor',
            '03' => 'Penalidades / otros conceptos',
        ];
        return $map[$code] ?? 'Nota de débito';
    }

    private function audit(Request $request, $entity, $id, $event, $payload = [])
    {
        if (!Schema::hasTable('sale_audit_events')) return;
        DB::table('sale_audit_events')->insert([
            'entity_type' => $entity,
            'entity_id' => $id,
            'event' => $event,
            'user_id' => $this->userId($request),
            'user_name' => $request->user() ? ($request->user()->name ?? null) : null,
            'ip_address' => $request->ip(),
            'user_agent' => substr((string) $request->userAgent(), 0, 500),
            'payload_json' => json_encode($payload),
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function userId(Request $request)
    {
        return $request->user() ? ($request->user()->id ?? null) : null;
    }
}
