<?php

namespace App\Http\Controllers\Api;

use App\Services\SunatGreenletService;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class SaleCreditNoteController extends SpreadsheetImportController
{
    private array $importColumnAliases = [
        'source_type' => ['source_type', 'origin_type', 'tipo_origen', 'origen'],
        'source_document_number' => ['source_document_number', 'documento_origen', 'comprobante_origen', 'reference_document_number', 'referencia'],
        'reason_code' => ['reason_code', 'motivo_codigo', 'codigo_motivo'],
        'reason' => ['reason', 'motivo', 'detalle_motivo'],
        'operation_type' => ['operation_type', 'tipo', 'operacion'],
        'affects_stock' => ['affects_stock', 'reingresa_stock', 'stock', 'stock_lote'],
        'apply_cash_refund' => ['apply_cash_refund', 'devolucion_caja', 'caja'],
        'refund_method' => ['refund_method', 'metodo_devolucion', 'medio_devolucion'],
        'refund_amount' => ['refund_amount', 'monto_devolucion', 'monto'],
        'code' => ['code', 'serie', 'numero', 'comprobante'],
        'notes' => ['notes', 'nota', 'observaciones', 'comentarios'],
    ];

    public function index(Request $request)
    {
        if (!Schema::hasTable('sale_credit_notes')) return response()->json([]);
        $q = DB::table('sale_credit_notes')->orderByDesc('id');
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id) && Schema::hasColumn('sale_credit_notes', 'company_id')) {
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
        $limit = min(200, max(1, (int)$request->query('limit', 80)));
        $rows = $q->limit($limit)->get();
        return response()->json($this->attachItems($rows));
    }

    public function import(Request $request)
    {
        if (!Schema::hasTable('sale_credit_notes')) {
            return response()->json(['message' => 'La tabla de notas de crédito no existe.'], 422);
        }
        if (! $request->hasFile('file')) {
            return response()->json(['message' => 'No se envió ningún archivo.'], 422);
        }

        $file = $request->file('file');
        $ext = strtolower($file->getClientOriginalExtension());
        if (! in_array($ext, ['csv', 'xlsx', 'xls'])) {
            return response()->json(['message' => 'Formato no soportado. Usa .csv o .xlsx'], 422);
        }

        try {
            $rows = $this->parseSpreadsheet($file->getPathname(), $ext);
        } catch (\Throwable $e) {
            return response()->json(['message' => 'Error al leer el archivo: ' . $e->getMessage()], 422);
        }

        if (count($rows) < 2) {
            return response()->json(['message' => 'El archivo está vacío o solo tiene cabeceras.'], 422);
        }

        $headers = array_shift($rows);
        $map = $this->mapHeaders($headers, $this->importColumnAliases);
        $errors = [];
        $importedDocuments = 0;
        $importedRows = 0;

        foreach ($rows as $rowNum => $row) {
            $line = $rowNum + 2;
            if ($this->isEmptyRow($row)) {
                continue;
            }

            $data = $this->extractImportRow($row, $map);
            $sourceKey = trim((string) ($data['source_document_number'] ?: ''));
            if ($sourceKey === '') {
                $errors[] = ['row' => $line, 'name' => $data['code'] ?: '(sin comprobante)', 'error' => 'Falta el comprobante origen.'];
                continue;
            }

            try {
                $result = $this->importSingleRow($request, $data);
                $importedDocuments++;
                $importedRows += $result['rows'];
            } catch (\Throwable $e) {
                $errors[] = [
                    'row' => $line,
                    'name' => $data['code'] ?: $sourceKey,
                    'error' => $e->getMessage(),
                ];
            }
        }

        return response()->json([
            'total' => count($rows),
            'imported_documents' => $importedDocuments,
            'imported_rows' => $importedRows,
            'updated_documents' => 0,
            'skipped' => count($errors),
            'errors' => array_slice($errors, 0, 50),
        ]);
    }

    public function template()
    {
        $headers = [
            'source_type',
            'source_document_number',
            'reason_code',
            'reason',
            'operation_type',
            'affects_stock',
            'apply_cash_refund',
            'refund_method',
            'refund_amount',
            'code',
            'notes',
        ];

        $example = [
            'pos_sale',
            'P001-000123',
            '07',
            'Devolución por ítem',
            'total',
            'SI',
            'SI',
            'efectivo',
            '0',
            'BC01-000123',
            'Importación histórica',
        ];

        $csv = "\xEF\xBB\xBF" . implode(',', $headers) . "\n" . implode(',', $example) . "\n";
        return response($csv, 200, [
            'Content-Type' => 'text/csv; charset=utf-8',
            'Content-Disposition' => 'attachment; filename="plantilla_importacion_notas_credito.csv"',
        ]);
    }

    public function show($id)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id) && Schema::hasColumn('sale_credit_notes', 'company_id')) {
            $owned = DB::table('sale_credit_notes')->where('id', $id)
                ->where(function ($w) use ($tenant) {
                    $w->where('company_id', $tenant->id)->orWhereNull('company_id');
                })
                ->exists();
            if (!$owned) return response()->json(['message' => 'Nota de crédito no encontrada.'], 404);
        }
        $note = $this->noteWithItems($id);
        if (!$note) return response()->json(['message' => 'Nota de crédito no encontrada.'], 404);
        return response()->json($note);
    }

    public function storeFromSale(Request $request, $saleId)
    {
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
        if (in_array($sale->status, ['anulado', 'anulada'])) return response()->json(['message' => 'No se puede emitir NC sobre una venta anulada.'], 422);

        try {
            return DB::transaction(function () use ($request, $saleId, $sale, $ventaQ) {
                $sale = $ventaQ()->lockForUpdate()->first();
                $lines = $this->buildPosCreditLines($request, $sale);
                if (!count($lines)) throw new \RuntimeException('La nota de crédito no tiene ítems con saldo disponible.');

                $totals = $this->sumLines($lines);
                $seriesInfo = $request->input('code')
                    ? $this->parseManualNumber($request->input('code'))
                    : $this->nextCreditNoteNumber($request, $sale->document_type ?: 'boleta');

                $noteId = DB::table('sale_credit_notes')->insertGetId($this->noteData($request, [
                    'origin_type' => 'pos_sale',
                    'sale_id' => $sale->id,
                    'sale_invoice_id' => null,
                    'sale_order_id' => null,
                    'reference_document_number' => $sale->number,
                    'reference_document_type' => $sale->document_type,
                    'reference_document_date' => $sale->created_at ? date('Y-m-d', strtotime($sale->created_at)) : date('Y-m-d'),
                    'customer_name' => $sale->customer_name,
                    'customer_document' => $sale->customer_document,
                    'cash_session_id' => $sale->cash_session_id ?? null,
                ], $seriesInfo, $totals));

                foreach ($lines as $line) {
                    DB::table('sale_credit_note_items')->insert($this->noteItemData($noteId, $line));
                    if ($request->input('affects_stock', true) && !empty($line['product_lot_id'])) {
                        $this->incrementLot($line['product_lot_id'], (float)$line['qty']);
                        $this->movement($request, 'nota_credito_devolucion', $line['product_id'], $line['product_lot_id'], $line['lot'], (float)$line['qty'], 0, (float)$line['unit_price'], 'credit_note', $noteId, 'Ingreso por nota de crédito ' . $seriesInfo['number']);
                        $this->syncProductStock($line['product_id']);
                    }
                }

                $this->applyCreditStatusToSale($sale->id, $seriesInfo['number']);
                if ($request->input('apply_cash_refund', false)) $this->registerCashRefund($request, $sale, $noteId, $seriesInfo['number'], $totals['total']);
                $this->audit($request, 'credit_note', $noteId, 'created_from_pos_sale', ['sale_id' => $sale->id, 'code' => $seriesInfo['number'], 'total' => $totals['total']]);
                return response()->json($this->noteWithItems($noteId), 201);
            });
        } catch (\RuntimeException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
    }

    public function storeFromInvoice(Request $request, $invoiceId)
    {
        $invoice = DB::table('sale_invoices_advanced')->where('id', $invoiceId)->lockForUpdate()->first();
        if (!$invoice) return response()->json(['message' => 'Documento electrónico no encontrado.'], 404);
        if (in_array($invoice->status, ['anulada'])) return response()->json(['message' => 'No se puede emitir NC sobre un documento anulado.'], 422);

        try {
            return DB::transaction(function () use ($request, $invoiceId, $invoice) {
                $invoice = DB::table('sale_invoices_advanced')->where('id', $invoiceId)->lockForUpdate()->first();
                $order = $invoice->sale_order_id ? DB::table('sale_orders_advanced')->where('id', $invoice->sale_order_id)->first() : null;
                $lines = $this->buildAdvancedInvoiceCreditLines($request, $invoice, $order);
                if (!count($lines)) throw new \RuntimeException('La nota de crédito no tiene ítems con saldo disponible.');

                $totals = $this->sumLines($lines);
                $seriesInfo = $request->input('code')
                    ? $this->parseManualNumber($request->input('code'))
                    : $this->nextCreditNoteNumber($request, $invoice->document_type ?: 'factura');

                $noteId = DB::table('sale_credit_notes')->insertGetId($this->noteData($request, [
                    'origin_type' => 'advanced_invoice',
                    'sale_id' => null,
                    'sale_invoice_id' => $invoice->id,
                    'sale_order_id' => $invoice->sale_order_id,
                    'reference_document_number' => $invoice->code,
                    'reference_document_type' => $invoice->document_type,
                    'reference_document_date' => $invoice->created_at ? date('Y-m-d', strtotime($invoice->created_at)) : date('Y-m-d'),
                    'customer_name' => $invoice->customer_name ?? ($order->customer_name ?? null),
                    'customer_document' => $invoice->customer_document ?? ($order->customer_document ?? null),
                    'cash_session_id' => null,
                ], $seriesInfo, $totals));

                foreach ($lines as $line) {
                    DB::table('sale_credit_note_items')->insert($this->noteItemData($noteId, $line));
                    if ($request->input('affects_stock', false) && !empty($line['product_lot_id'])) {
                        $this->incrementLot($line['product_lot_id'], (float)$line['qty']);
                        $this->movement($request, 'nota_credito_devolucion', $line['product_id'], $line['product_lot_id'], $line['lot'], (float)$line['qty'], 0, (float)$line['unit_price'], 'credit_note', $noteId, 'Ingreso por nota de crédito ' . $seriesInfo['number']);
                        $this->syncProductStock($line['product_id']);
                    }
                }

                $this->applyCreditStatusToInvoice($invoice->id, $seriesInfo['number']);
                $this->audit($request, 'credit_note', $noteId, 'created_from_invoice', ['invoice_id' => $invoice->id, 'code' => $seriesInfo['number'], 'total' => $totals['total']]);
                return response()->json($this->noteWithItems($noteId), 201);
            });
        } catch (\RuntimeException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
    }

    public function sendSunat(Request $request, $id)
    {
        $q = DB::table('sale_credit_notes')->where('id', $id);
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id) && Schema::hasColumn('sale_credit_notes', 'company_id')) {
            $q->where(function ($w) use ($tenant) {
                $w->where('company_id', $tenant->id)->orWhereNull('company_id');
            });
        }
        $note = $q->first();
        if (!$note) return response()->json(['message' => 'Nota de crédito no encontrada.'], 404);
        if ($note->status === 'anulada') return response()->json(['message' => 'La nota de crédito está anulada.'], 422);

        // Hasta el 26-09-2026 este método NO hablaba con SUNAT: escribía
        // sunat_status = 'aceptado' con un CDR inventado ('CDR-<código>-His').
        // Sobre una nota rechazada, eso borraba el rechazo y la daba por buena;
        // sobre una pendiente, la sacaba de la cola del cron sin que llegara
        // nunca a SUNAT. Ahora pasa por el flujo real (sendOne), con sus
        // guardas: no reenvía un número rechazado ni se adelanta a la boleta.
        $result = app(SunatGreenletService::class)->sendOne('credit_note', $note->id, $this->sunatCompanyFor($note), ['mode' => $request->input('mode')]);
        $this->audit($request, 'credit_note', $id, 'sunat_sent', ['status' => $result['status'] ?? null, 'mode' => $result['mode'] ?? null, 'cdr' => $result['cdr'] ?? null]);

        $body = $this->noteWithItems($id);
        $body->sunat = $this->sunatSummary($result);
        if (!in_array($result['status'] ?? '', ['aceptado', 'observado', 'validado_local'], true)) {
            $body->message = $result['message'] ?? 'SUNAT no aceptó la nota de crédito.';
            return response()->json($body, 422);
        }
        return response()->json($body);
    }

    /**
     * «Volver a emitir con nuevo número» para una nota que SUNAT RECHAZÓ.
     *
     * Un número rechazado está quemado: SUNAT no acepta otro envío con ese
     * serie-correlativo. Pero la nota ya hizo su efecto dentro del sistema
     * —reingresó stock (storeFromSale / storeFromInvoice: incrementLot +
     * movement), marcó la venta (applyCreditStatusToSale) y registró la
     * devolución en caja (registerCashRefund)—, así que emitir una NC NUEVA
     * duplicaría las tres cosas. Aquí se renumera la MISMA fila: los items,
     * el reembolso, el movimiento de inventario y la caja siguen colgando de
     * su id una sola vez, y este método no llama a ninguno de esos cuatro.
     *
     * Solo si SunatGreenletService::rechazoDefinitivo() lo confirma (estado
     * `rechazado`, o `error_envio`/`pendiente_reintento` con un rechazo de
     * SUNAT registrado para el número actual). El número viejo queda en
     * `notes` y en sale_audit_events; sus sunat_send_logs no se tocan.
     */
    public function reemitir(Request $request, $id)
    {
        if (!Schema::hasTable('sale_credit_notes')) return response()->json(['message' => 'Nota de crédito no encontrada.'], 404);
        if (!$this->scopedNoteQuery($id)->exists()) return response()->json(['message' => 'Nota de crédito no encontrada.'], 404);
        $sunat = app(SunatGreenletService::class);

        try {
            $hecho = DB::transaction(function () use ($request, $id, $sunat) {
                $note = $this->scopedNoteQuery($id)->lockForUpdate()->first();
                if (in_array($note->status, ['anulada', 'anulado'], true)) {
                    throw new \RuntimeException('La nota de crédito está anulada; no se vuelve a emitir.');
                }

                $doc = $sunat->getDocument('credit_note', $note->id);
                $rechazo = $doc ? $sunat->rechazoDefinitivo($doc) : null;
                if (!$rechazo) {
                    $estado = $note->sunat_status ?: 'pendiente_envio';
                    throw new \RuntimeException(in_array($estado, ['aceptado', 'observado'], true)
                        ? 'SUNAT ya aceptó esta nota; no hay nada que volver a emitir.'
                        : 'Solo se vuelve a emitir una nota que SUNAT rechazó. Esta está en «' . $estado . '»: usa el envío normal.');
                }
                $referencia = $sunat->estadoReferencia($doc);
                if ($referencia && $referencia['definitiva']) {
                    throw new \RuntimeException('SUNAT rechazó ' . $referencia['document_number'] . ', el comprobante que modifica esta nota: con otro número también la rechazaría.');
                }

                $serie = $sunat->serieDeNota((array)$note, true);
                if (!$serie) throw new \RuntimeException('No encontré la serie ' . ($note->series ?: $note->code) . ' en las series de comprobantes.');

                // El correlativo sale igual que en la emisión normal. Si la
                // serie quedó por detrás de un número ya usado (importaciones),
                // se salta: SUNAT no exige correlativos sin huecos.
                $nuevo = null;
                for ($i = 0; $i < 50; $i++) {
                    $info = $this->takeNumberFromSeries($serie->id, $note->company_ruc, $note->terminal_code);
                    if ($info['number'] !== $note->code && !DB::table('sale_credit_notes')->where('code', $info['number'])->exists()) { $nuevo = $info; break; }
                }
                if (!$nuevo) throw new \RuntimeException('La serie ' . $serie->series . ' no tiene un correlativo libre cerca de su siguiente número; revisa document_series.');

                $anterior = $note->code;
                $cuando = $rechazo['rejected_at'] ? \Carbon\Carbon::parse($rechazo['rejected_at'])->format('d-m-Y H:i') : now()->format('d-m-Y H:i');
                $rastro = 'Reemitida: ' . $anterior . ' rechazada por SUNAT'
                    . ($rechazo['code'] ? ' (' . $rechazo['code'] . ')' : '')
                    . ' el ' . $cuando . '. Nuevo número: ' . $nuevo['number'] . '.';

                $data = [
                    'code' => $nuevo['number'],
                    'series' => $nuevo['series'],
                    'correlative' => $nuevo['correlative'],
                    'document_series_id' => $nuevo['series_id'],
                    'sunat_status' => 'pendiente_envio',
                    'cdr' => null,
                    'cdr_json' => null,
                    'sunat_sent_at' => null,
                    'notes' => trim(($note->notes ? $note->notes . "\n" : '') . $rastro),
                    'updated_at' => now(),
                ];
                DB::table('sale_credit_notes')->where('id', $note->id)->update($data);

                // Los punteros «última NC» del comprobante de origen, si
                // señalaban el número viejo. La caja y el kardex apuntan a la
                // nota por id (payload_json.credit_note_id / source_id), así
                // que siguen bien; su texto conserva el número con el que se
                // registraron, como todo asiento ya hecho.
                if ($note->sale_id && Schema::hasTable('sales')) {
                    foreach (['last_credit_note_code', 'sunat_void_document_number'] as $col) {
                        if (Schema::hasColumn('sales', $col)) {
                            DB::table('sales')->where('id', $note->sale_id)->where($col, $anterior)->update([$col => $nuevo['number']]);
                        }
                    }
                }
                if ($note->sale_invoice_id && Schema::hasTable('sale_invoices_advanced') && Schema::hasColumn('sale_invoices_advanced', 'credit_note_code')) {
                    DB::table('sale_invoices_advanced')->where('id', $note->sale_invoice_id)->where('credit_note_code', $anterior)->update(['credit_note_code' => $nuevo['number']]);
                }

                $this->audit($request, 'credit_note', $note->id, 'sunat_reemitida', [
                    'numero_anterior' => $anterior,
                    'numero_nuevo' => $nuevo['number'],
                    'rechazo' => $rechazo,
                    'document_series_id' => $nuevo['series_id'],
                ]);

                return ['anterior' => $anterior, 'nuevo' => $nuevo['number'], 'rechazo' => $rechazo, 'note' => $note];
            });
        } catch (\RuntimeException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }

        // Fuera de la transacción: el número nuevo ya está guardado pase lo
        // que pase con SUNAT. El envío es el flujo normal, con su guarda de
        // referencia: si la boleta aún no está aceptada, la nota queda en
        // pendiente_envio y la manda el cron.
        $envio = $sunat->sendOne('credit_note', $hecho['note']->id, $this->sunatCompanyFor($hecho['note']), ['mode' => $request->input('mode')]);
        $estado = $envio['status'] ?? null;
        if (in_array($estado, ['aceptado', 'observado'], true)) {
            $mensaje = 'SUNAT aceptó la nota como ' . $hecho['nuevo'] . '. ' . $hecho['anterior'] . ' queda anulado.';
        } elseif (!empty($envio['esperando_referencia'])) {
            $mensaje = 'Nota reemitida como ' . $hecho['nuevo'] . '. ' . ($envio['message'] ?? '');
        } else {
            $mensaje = 'Nota reemitida como ' . $hecho['nuevo'] . '; SUNAT respondió: ' . ($envio['message'] ?? $estado ?? 'sin respuesta') . '.';
        }

        return response()->json([
            'ok' => true,
            'message' => trim($mensaje),
            'numero_anterior' => $hecho['anterior'],
            'numero_nuevo' => $hecho['nuevo'],
            'rechazo' => $hecho['rechazo'],
            'sunat' => $this->sunatSummary($envio),
            'credit_note' => $this->noteWithItems($hecho['note']->id),
        ]);
    }

    private function scopedNoteQuery($id)
    {
        $q = DB::table('sale_credit_notes')->where('id', $id);
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id) && Schema::hasColumn('sale_credit_notes', 'company_id')) {
            $q->where(function ($w) use ($tenant) {
                $w->where('company_id', $tenant->id)->orWhereNull('company_id');
            });
        }
        return $q;
    }

    private function sunatCompanyFor($note): array
    {
        return !empty($note->company_id) ? ['id' => (int)$note->company_id, 'company_id' => (int)$note->company_id] : [];
    }

    /** Lo que la pantalla necesita del envío, sin XML ni payload. */
    private function sunatSummary(array $result): array
    {
        return [
            'sent' => (bool)($result['sent'] ?? false),
            'status' => $result['status'] ?? null,
            'message' => $result['message'] ?? null,
            'cdr' => $result['cdr'] ?? null,
            'mode' => $result['mode'] ?? null,
            'esperando_referencia' => (bool)($result['esperando_referencia'] ?? false),
            'reference' => $result['reference'] ?? null,
            'reemision_requerida' => (bool)($result['reemision_requerida'] ?? false),
            'sunat_response' => $result['sunat_response'] ?? null,
            'sunat_error' => $result['sunat_error'] ?? null,
        ];
    }

    public function void(Request $request, $id)
    {
        $q = DB::table('sale_credit_notes')->where('id', $id);
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id) && Schema::hasColumn('sale_credit_notes', 'company_id')) {
            $q->where(function ($w) use ($tenant) {
                $w->where('company_id', $tenant->id)->orWhereNull('company_id');
            });
        }
        $note = $q->first();
        if (!$note) return response()->json(['message' => 'Nota de crédito no encontrada.'], 404);
        if ($note->sunat_status === 'aceptado') return response()->json(['message' => 'La NC ya fue aceptada por SUNAT; no se anula localmente. Genere comunicación de baja/ajuste según corresponda.'], 422);
        DB::table('sale_credit_notes')->where('id', $id)->update([
            'status' => 'anulada',
            'sunat_status' => 'anulado',
            'voided_at' => now(),
            'void_reason' => $request->input('reason', 'Anulación local de nota de crédito'),
            'updated_at' => now(),
        ]);
        $this->audit($request, 'credit_note', $id, 'voided', ['reason' => $request->input('reason')]);
        return response()->json($this->noteWithItems($id));
    }

    private function importSingleRow(Request $request, array $data): array
    {
        $sourceType = $this->normalizeImportSourceType($data['source_type'], $data['source_document_number']);
        $sourceKey = trim((string) $data['source_document_number']);
        if (!$sourceType) {
            throw new \RuntimeException('No se pudo identificar el tipo de comprobante origen.');
        }

        $payload = [
            'reason_code' => $data['reason_code'] ?: ($sourceType === 'invoice' ? '01' : '07'),
            'reason' => $data['reason'] ?: $this->reasonLabel($data['reason_code'] ?: ($sourceType === 'invoice' ? '01' : '07')),
            'operation_type' => $data['operation_type'] ?: 'total',
            'affects_stock' => $this->boolFromSpreadsheet($data['affects_stock'], true),
            'refund_method' => $data['refund_method'] ?: 'efectivo',
            'apply_cash_refund' => $this->boolFromSpreadsheet($data['apply_cash_refund'], false),
            'refund_amount' => trim((string) $data['refund_amount']) !== '' ? $this->parseNumber($data['refund_amount']) : null,
            'notes' => $data['notes'] ?: '',
            'code' => $data['code'] ?: null,
        ];

        $rowRequest = Request::create('/', 'POST', $payload);
        $rowRequest->setUserResolver(fn() => $request->user());

        return DB::transaction(function () use ($request, $rowRequest, $sourceType, $sourceKey) {
            if ($sourceType === 'invoice') {
                $invoice = $this->findInvoiceByKey($sourceKey);
                if (!$invoice) throw new \RuntimeException('No se encontró el documento origen "' . $sourceKey . '".');
                $response = $this->storeFromInvoice($rowRequest, $invoice->id);
                if (method_exists($response, 'getStatusCode') && (int) $response->getStatusCode() >= 400) {
                    $payload = method_exists($response, 'getData') ? $response->getData(true) : [];
                    throw new \RuntimeException($payload['message'] ?? 'No se pudo importar la nota de crédito.');
                }
                return ['rows' => 1];
            }

            $sale = $this->findSaleByKey($sourceKey);
            if (!$sale) throw new \RuntimeException('No se encontró la venta origen "' . $sourceKey . '".');
            $response = $this->storeFromSale($rowRequest, $sale->id);
            if (method_exists($response, 'getStatusCode') && (int) $response->getStatusCode() >= 400) {
                $payload = method_exists($response, 'getData') ? $response->getData(true) : [];
                throw new \RuntimeException($payload['message'] ?? 'No se pudo importar la nota de crédito.');
            }
            return ['rows' => 1];
        });
    }

    private function extractImportRow(array $row, array $map): array
    {
        $get = function (string $field) use ($row, $map): string {
            if (! isset($map[$field])) {
                return '';
            }
            return trim((string) ($row[$map[$field]] ?? ''));
        };

        return [
            'source_type' => $get('source_type'),
            'source_document_number' => $get('source_document_number'),
            'reason_code' => $get('reason_code'),
            'reason' => $get('reason'),
            'operation_type' => strtolower($get('operation_type')) ?: 'total',
            'affects_stock' => $get('affects_stock'),
            'apply_cash_refund' => $get('apply_cash_refund'),
            'refund_method' => strtolower($get('refund_method')) ?: 'efectivo',
            'refund_amount' => $get('refund_amount'),
            'code' => $get('code'),
            'notes' => $get('notes'),
        ];
    }

    private function normalizeImportSourceType(?string $value, ?string $sourceKey = null): ?string
    {
        $value = strtolower(trim((string) $value));
        if (in_array($value, ['invoice', 'advanced_invoice', 'factura', 'documento', 'doc'])) {
            return 'invoice';
        }
        if (in_array($value, ['pos_sale', 'pos', 'sale', 'venta'])) {
            return 'pos';
        }

        $sourceKey = strtoupper(trim((string) $sourceKey));
        if ($sourceKey !== '' && preg_match('/^F\d{3}[-\s]?\d+/i', $sourceKey)) {
            return 'invoice';
        }
        return $sourceKey !== '' ? 'pos' : null;
    }

    private function boolFromSpreadsheet($value, bool $default = false): bool
    {
        $value = strtolower(trim((string) $value));
        if ($value === '') return $default;
        return in_array($value, ['1', 'si', 'sí', 's', 'true', 'yes', 'y']);
    }

    private function findSaleByKey(string $key)
    {
        $normalized = strtoupper(trim($key));
        if ($normalized === '') return null;
        $q = DB::table('sales');
        $q->where(function ($qq) use ($normalized) {
            $applied = false;
            if (Schema::hasColumn('sales', 'number')) {
                $applied ? $qq->orWhereRaw('upper(coalesce(number, \'\')) = ?', [$normalized]) : $qq->whereRaw('upper(coalesce(number, \'\')) = ?', [$normalized]);
                $applied = true;
            }
            if (Schema::hasColumn('sales', 'code')) {
                $applied ? $qq->orWhereRaw('upper(coalesce(code, \'\')) = ?', [$normalized]) : $qq->whereRaw('upper(coalesce(code, \'\')) = ?', [$normalized]);
                $applied = true;
            }
            if (! $applied) {
                $qq->whereRaw('1 = 0');
            }
        });
        return $q->lockForUpdate()->first();
    }

    private function findInvoiceByKey(string $key)
    {
        $normalized = strtoupper(trim($key));
        if ($normalized === '') return null;
        $q = DB::table('sale_invoices_advanced');
        $q->where(function ($qq) use ($normalized) {
            $applied = false;
            if (Schema::hasColumn('sale_invoices_advanced', 'code')) {
                $applied ? $qq->orWhereRaw('upper(coalesce(code, \'\')) = ?', [$normalized]) : $qq->whereRaw('upper(coalesce(code, \'\')) = ?', [$normalized]);
                $applied = true;
            }
            if (Schema::hasColumn('sale_invoices_advanced', 'number')) {
                $applied ? $qq->orWhereRaw('upper(coalesce(number, \'\')) = ?', [$normalized]) : $qq->whereRaw('upper(coalesce(number, \'\')) = ?', [$normalized]);
                $applied = true;
            }
            if (! $applied) {
                $qq->whereRaw('1 = 0');
            }
        });
        return $q->lockForUpdate()->first();
    }

    private function buildPosCreditLines(Request $request, $sale)
    {
        $items = DB::table('sale_items')->where('sale_id', $sale->id)->get();
        $requested = collect($request->input('items', []))->keyBy(function ($row) { return (int)($row['sale_item_id'] ?? $row['id'] ?? 0); });
        $useAll = $requested->count() === 0 || $request->input('operation_type', 'total') === 'total';
        $credited = $this->creditedQtyBy('sale_item_id', $items->pluck('id')->all());
        $lines = [];
        foreach ($items as $it) {
            $already = (float)($credited[$it->id] ?? 0);
            $available = max(0, (float)$it->qty - $already);
            if ($available <= 0.0001) continue;
            $req = $requested->get((int)$it->id);
            if (!$useAll && !$req) continue;
            $qty = $useAll ? $available : min($available, max(0, (float)($req['qty'] ?? 0)));
            if ($qty <= 0.0001) continue;
            $unit = (float)$it->unit_price;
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
        return $lines;
    }

    private function buildAdvancedInvoiceCreditLines(Request $request, $invoice, $order)
    {
        $requested = collect($request->input('items', []))->keyBy(function ($row) { return (int)($row['sale_order_item_id'] ?? $row['id'] ?? 0); });
        $useAll = $requested->count() === 0 || $request->input('operation_type', 'total') === 'total';
        $rows = collect();
        if ($invoice->sale_order_id && Schema::hasTable('sale_order_items')) {
            $rows = DB::table('sale_order_items')->where('sale_order_id', $invoice->sale_order_id)->get();
        }
        $lines = [];
        if ($rows->count()) {
            $credited = $this->creditedQtyBy('sale_order_item_id', $rows->pluck('id')->all());
            foreach ($rows as $it) {
                $already = (float)($credited[$it->id] ?? 0);
                $originalQty = (float)($it->delivered_qty ?: $it->qty ?: 0);
                $available = max(0, $originalQty - $already);
                if ($available <= 0.0001) continue;
                $req = $requested->get((int)$it->id);
                if (!$useAll && !$req) continue;
                $qty = $useAll ? $available : min($available, max(0, (float)($req['qty'] ?? 0)));
                if ($qty <= 0.0001) continue;
                $unit = (float)$it->unit_price;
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
        } else {
            $remaining = $this->remainingInvoiceAmount($invoice->id, (float)$invoice->total);
            $amount = $useAll ? $remaining : min($remaining, max(0, (float)$request->input('amount', 0)));
            if ($amount > 0.0001) {
                $base = round($amount / 1.18, 2);
                $lines[] = [
                    'sale_item_id' => null,
                    'sale_order_item_id' => null,
                    'product_id' => null,
                    'product_lot_id' => null,
                    'product_name' => 'Ajuste de comprobante ' . $invoice->code,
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
        $reasonCode = $request->input('reason_code', $request->input('motivo_codigo', '07'));
        $reason = $request->input('reason', $this->reasonLabel($reasonCode));
        $data = [
            'origin_type' => $origin['origin_type'],
            'sale_id' => $origin['sale_id'],
            'sale_invoice_id' => $origin['sale_invoice_id'],
            'sale_order_id' => $origin['sale_order_id'],
            'document_series_id' => $seriesInfo['series_id'] ?? null,
            'code' => $seriesInfo['number'],
            'document_type' => 'nota_credito',
            'series' => $seriesInfo['series'] ?? null,
            'correlative' => $seriesInfo['correlative'] ?? null,
            'company_ruc' => $seriesInfo['company_ruc'] ?? preg_replace('/\D+/', '', (string)$request->input('company_ruc')) ?: null,
            'terminal_code' => $seriesInfo['terminal_code'] ?? $request->input('terminal_code'),
            'reason_code' => $reasonCode,
            'reason' => $reason,
            'operation_type' => $request->input('operation_type', 'total'),
            'affects_stock' => $request->input('affects_stock', true) ? true : false,
            'customer_name' => $origin['customer_name'],
            'customer_document' => $origin['customer_document'],
            'reference_document_number' => $origin['reference_document_number'],
            'reference_document_type' => $origin['reference_document_type'],
            'reference_document_date' => $origin['reference_document_date'],
            'base' => $totals['base'],
            'igv' => $totals['igv'],
            'total' => $totals['total'],
            'refund_method' => $request->input('refund_method'),
            'refund_amount' => $request->filled('refund_amount') ? (float)$request->input('refund_amount') : $totals['total'],
            'refund_status' => $request->input('refund_status', $request->input('apply_cash_refund', false) ? 'devuelto' : 'pendiente'),
            'status' => 'emitida',
            'sunat_status' => 'pendiente_envio',
            'greenter_mode' => env('GREENTER_MODE', 'dry_run'),
            'issued_by' => $this->userId($request),
            'notes' => $request->input('notes'),
            'created_at' => now(),
            'updated_at' => now(),
        ];

        if (Schema::hasColumn('sale_credit_notes', 'cash_session_id')) {
            $data['cash_session_id'] = $origin['cash_session_id'] ?? null;
        }

        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (Schema::hasColumn('sale_credit_notes', 'company_id') && $tenant && isset($tenant->id)) {
            $data['company_id'] = $tenant->id;
        }

        return $data;
    }

    private function noteItemData($noteId, array $line)
    {
        return array_merge($line, ['credit_note_id' => $noteId, 'created_at' => now(), 'updated_at' => now()]);
    }

    private function sumLines(array $lines)
    {
        $base = round(array_sum(array_map(function ($l) { return (float)$l['base']; }, $lines)), 2);
        $igv = round(array_sum(array_map(function ($l) { return (float)$l['igv']; }, $lines)), 2);
        $total = round(array_sum(array_map(function ($l) { return (float)$l['total']; }, $lines)), 2);
        return ['base' => $base, 'igv' => $igv, 'total' => $total];
    }

    private function creditedQtyBy($column, array $ids)
    {
        if (!Schema::hasTable('sale_credit_note_items') || !count($ids)) return [];
        return DB::table('sale_credit_note_items')
            ->join('sale_credit_notes', 'sale_credit_notes.id', '=', 'sale_credit_note_items.credit_note_id')
            ->where('sale_credit_notes.status', '<>', 'anulada')
            ->whereIn('sale_credit_note_items.' . $column, $ids)
            ->groupBy('sale_credit_note_items.' . $column)
            ->selectRaw('sale_credit_note_items.' . $column . ' as item_key, sum(sale_credit_note_items.qty) as credited_qty')
            ->pluck('credited_qty', 'item_key')
            ->toArray();
    }

    private function remainingInvoiceAmount($invoiceId, $invoiceTotal)
    {
        $credited = (float)DB::table('sale_credit_notes')
            ->where('sale_invoice_id', $invoiceId)
            ->where('status', '<>', 'anulada')
            ->sum('total');
        return max(0, round($invoiceTotal - $credited, 2));
    }

    private function applyCreditStatusToSale($saleId, $lastCode)
    {
        $sale = DB::table('sales')->where('id', $saleId)->first();
        if (!$sale) return;
        $credited = (float)DB::table('sale_credit_notes')->where('sale_id', $saleId)->where('status', '<>', 'anulada')->sum('total');
        $status = $credited >= ((float)$sale->total - 0.05) ? 'nota_credito_total' : 'nota_credito_parcial';
        $data = ['status' => $status, 'updated_at' => now()];
        if (Schema::hasColumn('sales', 'credit_note_total')) $data['credit_note_total'] = $credited;
        if (Schema::hasColumn('sales', 'last_credit_note_code')) $data['last_credit_note_code'] = $lastCode;
        DB::table('sales')->where('id', $saleId)->update($data);
    }

    private function applyCreditStatusToInvoice($invoiceId, $lastCode)
    {
        $invoice = DB::table('sale_invoices_advanced')->where('id', $invoiceId)->first();
        if (!$invoice) return;
        $credited = (float)DB::table('sale_credit_notes')->where('sale_invoice_id', $invoiceId)->where('status', '<>', 'anulada')->sum('total');
        $status = $credited >= ((float)$invoice->total - 0.05) ? 'nota_credito_total' : 'nota_credito_parcial';
        $data = ['status' => $status, 'credit_note_code' => $lastCode, 'updated_at' => now()];
        if (Schema::hasColumn('sale_invoices_advanced', 'credit_note_total')) $data['credit_note_total'] = $credited;
        DB::table('sale_invoices_advanced')->where('id', $invoiceId)->update($data);
    }

    private function registerCashRefund(Request $request, $sale, $noteId, $code, $total)
    {
        if (empty($sale->cash_session_id) || !Schema::hasTable('cash_movements')) return;
        $method = $request->input('refund_method', $sale->payment_method ?: 'efectivo');
        $amount = (float)$request->input('refund_amount', $total);
        if ($amount <= 0) return;
        $movId = DB::table('cash_movements')->insertGetId([
            'cash_session_id' => $sale->cash_session_id,
            'code' => 'MOV-NC-' . date('Ymd-His') . '-' . rand(100, 999),
            'type' => 'retiro',
            'method' => $method,
            'amount' => -1 * $amount,
            'reason' => 'Devolución por nota de crédito ' . $code,
            'reference' => $code,
            'user_id' => $this->userId($request),
            'user_name' => $request->user() ? ($request->user()->name ?? null) : null,
            'approval_status' => abs($amount) >= 500 ? 'pending' : 'none',
            'payload_json' => json_encode(['credit_note_id' => $noteId, 'sale_id' => $sale->id]),
            'created_at' => now(),
            'updated_at' => now(),
        ]);
        $this->incrementCashExpected($sale->cash_session_id, $method, -1 * $amount);
        $this->audit($request, 'cash_movement', $movId, 'created_from_credit_note', ['credit_note_id' => $noteId, 'amount' => -1 * $amount]);
    }

    private function incrementCashExpected($cashId, $method, $signedAmount)
    {
        $map = ['efectivo' => 'expected_cash', 'yape' => 'expected_yape', 'plin' => 'expected_plin', 'tarjeta' => 'expected_card', 'card' => 'expected_card', 'transferencia' => 'expected_transfer'];
        $col = $map[strtolower($method)] ?? 'expected_cash';
        if (!Schema::hasColumn('cash_sessions', $col)) return;
        $session = DB::table('cash_sessions')->where('id', $cashId)->lockForUpdate()->first();
        if (!$session) return;
        $data = [$col => ((float)($session->{$col} ?? 0)) + $signedAmount, 'updated_at' => now()];
        if (Schema::hasColumn('cash_sessions', 'total_sales')) $data['total_sales'] = max(0, ((float)$session->total_sales) + $signedAmount);
        DB::table('cash_sessions')->where('id', $cashId)->update($data);
    }

    private function nextCreditNoteNumber(Request $request, $referenceDocType)
    {
        if (!Schema::hasTable('document_series')) return $this->parseManualNumber($this->legacyNumber($referenceDocType));
        $seriesId = $request->input('document_series_id', $request->input('series_id'));
        // El RUC del tenant resuelto manda sobre lo que mande el cliente: sin
        // esto, si el request no trae company_ruc explícito, el filtro por RUC
        // se saltaba entero y la serie ganadora era la de menor id entre todas
        // las "is_default" de cualquier compañía — así una nota de crédito de
        // Botica Lima terminaba usando la serie de otra compañía.
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $companyRuc = ($tenant && !empty($tenant->ruc))
            ? preg_replace('/\D+/', '', (string) $tenant->ruc)
            : (preg_replace('/\D+/', '', (string)$request->input('company_ruc')) ?: null);
        $terminalCode = $request->input('terminal_code') ?: null;
        $prefix = $this->creditSeriesPrefix($referenceDocType);
        // Sólo series de la empresa (las NULL heredadas, sólo en una base de
        // una empresa). La selección iba por «company_ruc = RUC o NULL» sin
        // mirar company_id: la serie con RUC NULL de OTRA empresa de la misma
        // base era candidata (en boticalima2 hay cuatro de la empresa 1) y un
        // series_id ajeno se aceptaba tal cual. Auditoría 26-09-2026.
        $q = \App\Support\AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series')->where('active', true)->where('document_type', 'nota_credito');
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
        if (!$series) $series = $this->createDefaultCreditSeries($prefix, $companyRuc, $terminalCode);
        return $this->takeNumberFromSeries($series->id, $companyRuc, $terminalCode);
    }

    /**
     * Toma el siguiente correlativo de UNA fila de document_series: la bloquea
     * (FOR UPDATE), lee next_number y lo avanza. Lo comparten la emisión
     * normal y la reemisión, para que dos notas simultáneas —o una nota y una
     * reemisión— nunca reciban el mismo número. Debe llamarse dentro de una
     * transacción.
     */
    private function takeNumberFromSeries($seriesId, $companyRuc = null, $terminalCode = null): array
    {
        $series = DB::table('document_series')->where('id', $seriesId)->lockForUpdate()->first();
        $corr = max(1, (int)$series->next_number);
        $padding = max(4, (int)($series->padding ?? 6));
        $number = strtoupper($series->series) . '-' . str_pad((string)$corr, $padding, '0', STR_PAD_LEFT);
        DB::table('document_series')->where('id', $series->id)->update(['next_number' => $corr + 1, 'last_issued_at' => now(), 'last_issued_number' => $number, 'updated_at' => now()]);
        return ['number' => $number, 'series_id' => $series->id, 'series' => strtoupper($series->series), 'correlative' => $corr, 'company_ruc' => $series->company_ruc ?: $companyRuc, 'terminal_code' => $series->terminal_code ?: $terminalCode];
    }

    private function createDefaultCreditSeries($prefix, $companyRuc, $terminalCode)
    {
        $series = $prefix === 'F' ? 'FC01' : 'BC01';
        $existing = \App\Support\AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series')
            ->where('document_type', 'nota_credito')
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
                'sunat_code' => '07',
                'is_default' => true,
                'active' => true,
                'description' => 'Serie autogenerada para nota de crédito',
                'updated_at' => now(),
            ];
            if ($terminalCode && empty($existing->terminal_code)) {
                $update['terminal_code'] = $terminalCode;
            }
            DB::table('document_series')->where('id', $existing->id)->update($update);
            return DB::table('document_series')->where('id', $existing->id)->first();
        }

        // Nace con dueño (antes company_id NULL: una serie común a todas las
        // empresas de la base).
        $id = DB::table('document_series')->insertGetId(array_merge(
            Schema::hasColumn('document_series', 'company_id') ? ['company_id' => \App\Support\AislamientoEmpresa::tenantId() ?? abort(422, 'Tenant no resuelto.')] : [], [
            'company_ruc' => $companyRuc,
            'company_name' => null,
            'terminal_code' => $terminalCode,
            'document_type' => 'nota_credito',
            'sunat_code' => '07',
            'series' => $series,
            'next_number' => 1,
            'padding' => 6,
            'is_default' => true,
            'active' => true,
            'description' => 'Serie autogenerada para nota de crédito',
            'created_at' => now(),
            'updated_at' => now(),
        ]));
        return DB::table('document_series')->where('id', $id)->first();
    }

    private function creditSeriesPrefix($referenceDocType)
    {
        return in_array($referenceDocType, ['factura', '01']) ? 'F' : 'B';
    }

    private function legacyNumber($referenceDocType)
    {
        $prefix = $this->creditSeriesPrefix($referenceDocType) === 'F' ? 'FC01' : 'BC01';
        return $prefix . '-' . str_pad((string)(DB::table('sale_credit_notes')->count() + 1), 6, '0', STR_PAD_LEFT);
    }

    private function parseManualNumber($number)
    {
        $series = null; $corr = null;
        if (preg_match('/^([A-Z0-9]{4})-(\d+)$/', strtoupper((string)$number), $m)) { $series = $m[1]; $corr = (int)$m[2]; }
        return ['number' => strtoupper((string)$number), 'series_id' => null, 'series' => $series, 'correlative' => $corr, 'company_ruc' => null, 'terminal_code' => null];
    }

    private function noteWithItems($id)
    {
        if (!Schema::hasTable('sale_credit_notes')) return null;
        $note = DB::table('sale_credit_notes')->where('id', $id)->first();
        if ($note) $note->items = DB::table('sale_credit_note_items')->where('credit_note_id', $id)->orderBy('id')->get();
        return $note;
    }

    private function attachItems($rows)
    {
        if (!Schema::hasTable('sale_credit_note_items')) return $rows;
        $ids = $rows->pluck('id')->all();
        if (!count($ids)) return $rows;
        $items = DB::table('sale_credit_note_items')->whereIn('credit_note_id', $ids)->get()->groupBy('credit_note_id');
        return $rows->map(function ($r) use ($items) { $r->items = array_values(($items[$r->id] ?? collect())->toArray()); return $r; })->values();
    }

    private function reasonLabel($code)
    {
        $map = [
            '01' => 'Anulación de la operación',
            '02' => 'Anulación por error en el RUC',
            '03' => 'Corrección por error en la descripción',
            '06' => 'Devolución total',
            '07' => 'Devolución por ítem',
            '13' => 'Ajustes de operaciones de exportación',
        ];
        return $map[$code] ?? 'Nota de crédito';
    }

    private function incrementLot($lotId, $qty)
    {
        $lot = DB::table('product_lots')->where('id', $lotId)->lockForUpdate()->first();
        if (!$lot) return;
        $data = ['updated_at' => now()];
        if (Schema::hasColumn('product_lots', 'qty_available')) $data['qty_available'] = ((float)$lot->qty_available) + $qty;
        if (Schema::hasColumn('product_lots', 'stock')) $data['stock'] = ((float)$lot->stock) + $qty;
        DB::table('product_lots')->where('id', $lotId)->update($data);
    }

    private function syncProductStock($productId)
    {
        if (!$productId || !Schema::hasTable('product_lots')) return;
        $col = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available' : 'stock';
        DB::table('products')->where('id', $productId)->update(['stock' => (int)DB::table('product_lots')->where('product_id', $productId)->sum($col), 'updated_at' => now()]);
    }

    private function movement(Request $request, $type, $productId, $lotId, $lot, $qty, $cost, $price, $sourceType, $sourceId, $notes)
    {
        if (!Schema::hasTable('inventory_movements')) return;
        DB::table('inventory_movements')->insert(['product_id' => $productId, 'product_lot_id' => $lotId, 'lot' => $lot, 'type' => $type, 'qty' => $qty, 'unit_cost' => $cost, 'unit_price' => $price, 'source_type' => $sourceType, 'source_id' => $sourceId, 'user_id' => $this->userId($request), 'notes' => $notes, 'created_at' => now(), 'updated_at' => now()]);
    }

    private function audit(Request $request, $entity, $id, $event, $payload = [])
    {
        if (!Schema::hasTable('sale_audit_events')) return;
        DB::table('sale_audit_events')->insert(['entity_type' => $entity, 'entity_id' => $id, 'event' => $event, 'user_id' => $this->userId($request), 'user_name' => $request->user() ? ($request->user()->name ?? null) : null, 'ip_address' => $request->ip(), 'user_agent' => substr((string)$request->userAgent(), 0, 500), 'payload_json' => json_encode($payload), 'created_at' => now(), 'updated_at' => now()]);
    }

    private function userId(Request $request)
    {
        return $request->user() ? ($request->user()->id ?? null) : null;
    }
}
