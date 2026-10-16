<?php

namespace App\Http\Controllers\Api;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class SaleImportController extends SpreadsheetImportController
{
    private array $columnAliases = [
        'document_key'     => ['document_key', 'documento', 'comprobante', 'number', 'numero', 'número', 'code', 'invoice', 'nro doc'],
        'document_date'    => ['document_date', 'date', 'fecha', 'fecha_documento'],
        'document_type'    => ['document_type', 'tipo', 'tipo_documento', 'doctype', 'tipo de comprobante'],
        'customer_name'    => ['customer_name', 'cliente', 'razon_social', 'razon social', 'customer'],
        'customer_document'=> ['customer_document', 'dni', 'ruc', 'documento_cliente', 'documento', 'nro. documento', 'nro documento'],
        'seller_name'      => ['seller_name', 'vendedor', 'seller', 'cajero'],
        // "Estado" en un export resumen (PAGADO/ANULADO) o el texto de
        // respuesta de SUNAT en un export de documentos tributarios
        // ("Aceptada--> ... Aceptada" / "Rechazada" / "Anulada--> ... Anulada Total").
        'status'           => ['status', 'estado', 'respuestasunat(cdr)'],
        // Timestamp preciso de envío a SUNAT (fecha+hora); si viene, se usa
        // para la fecha/hora de la venta en vez de solo la fecha del documento.
        'sunat_sent_at'    => ['sunat_sent_at', 'hora envio a sunat'],
        'discount'         => ['discount', 'descuento'],
        // "Total" en un export resumen de ventas (1 fila = 1 comprobante,
        // sin detalle de productos) — distinto del total calculado a partir
        // de items (qty × unit_price) cuando sí hay detalle.
        'summary_total'    => ['summary_total', 'total'],
        'payment_method'   => ['payment_method', 'pago', 'metodo_pago', 'método_pago'],
        'payment_amount'   => ['payment_amount', 'monto_pago', 'importe_pago'],
        'payment_cash'     => ['payment_cash', 'efectivo'],
        'payment_yape'     => ['payment_yape', 'yape'],
        'payment_plin'     => ['payment_plin', 'plin'],
        'payment_card'     => ['payment_card', 'tarjeta'],
        'payment_transfer' => ['payment_transfer', 'transferencia', 'transfer'],
        'product_id'       => ['product_id', 'id_producto', 'producto_id'],
        'product_name'     => ['product_name', 'producto', 'name', 'nombre', 'medicamento'],
        'barcode'          => ['barcode', 'codigo_barras', 'código barras', 'ean', 'ean13'],
        'qty'              => ['qty', 'cantidad', 'cant', 'unidades', 'quantity'],
        'unit_price'       => ['unit_price', 'precio', 'precio_unitario', 'price', 'vunit'],
        'lot'              => ['lot', 'lote', 'batch'],
        'sanitary_registry'=> ['sanitary_registry', 'registro_sanitario', 'rs', 'registro'],
        'notes'            => ['notes', 'nota', 'observacion', 'observaciones', 'comentarios'],
    ];

    public function import(Request $request)
    {
        if (! $request->hasFile('file')) {
            return response()->json(['message' => 'No se envió ningún archivo.'], 422);
        }

        $request->validate(['file' => 'file|max:51200']); // 50 MB — historiales de ventas de 20k+ filas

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

        // "Corregir automáticamente y reintentar": el modal reenvía el mismo
        // archivo con este flag tras el primer intento para resolver solas
        // las filas que solo fallaron por falta de producto.
        $relaxed = $request->boolean('relaxed');

        $headers = array_shift($rows);
        $map = $this->mapHeaders($headers, $this->columnAliases);
        $groups = [];
        $errors = [];

        foreach ($rows as $rowNum => $row) {
            $line = $rowNum + 2;
            if ($this->isEmptyRow($row)) {
                continue;
            }

            $data = $this->extractRow($row, $map);

            // Los exports resumen de ventas traen una fila de pie "TOTALES"
            // (sin comprobante, con la suma de todo el archivo) — se ignora.
            if (strtoupper(trim((string) $data['customer_name'])) === 'TOTALES') {
                continue;
            }

            $documentKey = $this->documentKey($data, $line);
            if (! $documentKey) {
                $errors[] = ['row' => $line, 'name' => $data['product_name'] ?: '(sin producto)', 'error' => 'Falta el código del comprobante.', 'error_code' => 'missing_document_key'];
                continue;
            }

            // Un export resumen (1 fila = 1 comprobante, sin líneas de
            // producto) es válido: se importa como venta con un item
            // genérico usando el total de la fila. Solo se exige producto
            // cuando el archivo SÍ trae columnas de detalle (qty/precio) y
            // la fila las dejó vacías por error.
            $hasDetailColumns = isset($map['qty']) || isset($map['unit_price']);
            if ($hasDetailColumns && ! $data['product_name'] && ! $data['barcode']) {
                // "Corregir automáticamente y reintentar" en el frontend
                // reenvía el mismo archivo con relaxed=1: en vez de fallar,
                // la fila se importa con un producto genérico usando su
                // cantidad/precio (no se pierde la venta por un dato faltante).
                if ($relaxed) {
                    $data['product_name'] = 'Producto no especificado (fila ' . $line . ')';
                } else {
                    $errors[] = ['row' => $line, 'name' => $documentKey, 'error' => 'Falta el producto. Usa nombre o código de barras.', 'error_code' => 'missing_product'];
                    continue;
                }
            }

            $groups[$documentKey]['header'] ??= $data;
            $groups[$documentKey]['rows'][] = ['line' => $line, 'data' => $data];
        }

        $importedDocuments = 0;
        $importedRows = 0;
        $updatedDocuments = 0;

        // PERF: antes cada documento abría/cerraba su propia transacción
        // (BEGIN+COMMIT por comprobante). Con archivos de 20k+ filas eso son
        // 20k round-trips de commit/fsync a Postgres — a ese ritmo un import
        // real tardaba varios minutos y el proxy (nginx) cortaba la conexión
        // a mitad de camino, dejando solo una fracción ya confirmada en BD
        // (lo que el usuario veía como "solo se importaron 2000 de 20000").
        // Agrupar los documentos en lotes con UNA transacción por lote baja
        // el número de commits ~200x sin cambiar la lógica de import/update
        // por documento.
        $chunkSize = 200;
        foreach (array_chunk(array_keys($groups), $chunkSize, true) as $keyChunk) {
            DB::transaction(function () use ($request, $groups, $keyChunk, &$importedDocuments, &$importedRows, &$updatedDocuments, &$errors) {
                foreach ($keyChunk as $documentKey) {
                    $group = $groups[$documentKey];
                    try {
                        $result = $this->importGroup($request, $documentKey, $group);
                        $importedDocuments++;
                        $importedRows += $result['rows'];
                        if (! empty($result['updated'])) {
                            $updatedDocuments++;
                        }
                    } catch (\Throwable $e) {
                        foreach ($group['rows'] as $row) {
                            $errors[] = [
                                'row' => $row['line'],
                                'name' => $row['data']['product_name'] ?: $documentKey,
                                'error' => $e->getMessage(),
                                'error_code' => 'exception',
                            ];
                        }
                    }
                }
            });
        }

        // Se devuelven TODOS los errores (no solo los primeros 50): el
        // usuario necesita ver el listado completo para decidir fila por
        // fila, no solo una muestra — el frontend los pagina en el modal.
        $missingProductCount = count(array_filter($errors, fn ($e) => ($e['error_code'] ?? null) === 'missing_product'));

        return response()->json([
            'total' => count($rows),
            'total_documents' => count($groups),
            'imported_documents' => $importedDocuments,
            'imported_rows' => $importedRows,
            'updated_documents' => $updatedDocuments,
            'skipped' => count($errors),
            'errors' => $errors,
            'fixable_missing_product_count' => $missingProductCount,
            'relaxed_applied' => $relaxed,
        ]);
    }

    // Borra TODAS las ventas (y sus items) de la compañía activa, para
    // volver a importar desde cero sin arrastrar restos de intentos previos
    // fallidos/parciales. Exige escribir una frase de confirmación exacta
    // (no un simple booleano) porque es irreversible y borra TODO el
    // historial de ventas de la compañía, no solo lo importado.
    public function clearAll(Request $request)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (! $tenant || empty($tenant->id)) {
            return response()->json(['message' => 'No se pudo determinar la compañía activa.'], 422);
        }

        $confirm = trim((string) $request->input('confirm', ''));
        if ($confirm !== 'BORRAR TODO') {
            return response()->json(['message' => 'Confirmación inválida. Escribe exactamente "BORRAR TODO".'], 422);
        }

        $companyId = $tenant->id;

        $deleted = DB::transaction(function () use ($companyId) {
            $saleIds = DB::table('sales')->where('company_id', $companyId)->pluck('id');
            $itemsDeleted = 0;
            foreach ($saleIds->chunk(500) as $chunk) {
                $itemsDeleted += DB::table('sale_items')->whereIn('sale_id', $chunk)->delete();
            }
            $salesDeleted = DB::table('sales')->where('company_id', $companyId)->delete();
            return ['sales' => $salesDeleted, 'sale_items' => $itemsDeleted];
        });

        return response()->json([
            'message' => 'Ventas eliminadas.',
            'sales_deleted' => $deleted['sales'],
            'sale_items_deleted' => $deleted['sale_items'],
        ]);
    }

    public function template()
    {
        // Formato "export resumen" (1 fila = 1 comprobante, sin detalle de
        // productos) — el que usan los reportes de venta exportados del
        // sistema. También se acepta el formato detallado con columnas de
        // producto (product_name/barcode/qty/unit_price) si se prefiere
        // importar línea por línea.
        $headers = ['Cliente', 'Vendedor', 'Comprobante', 'Pago', 'Estado', 'Fecha', 'Descuento', 'Total', 'Total Parcial', 'Observación'];

        $example = ['PUBLICO EN GENERAL', 'ARACELI SUAREZ BURGOS', 'T001-00018785', 'YAPE', 'PAGADO', '2026-07-09 08:56:17', '0.00', '2.00', '0.00', ''];

        $csv = "﻿" . implode(',', $headers) . "\n" . implode(',', $example) . "\n";
        return response($csv, 200, [
            'Content-Type' => 'text/csv; charset=utf-8',
            'Content-Disposition' => 'attachment; filename="plantilla_importacion_ventas.csv"',
        ]);
    }

    private function extractRow(array $row, array $map): array
    {
        $get = function (string $field) use ($row, $map): string {
            if (! isset($map[$field])) {
                return '';
            }
            return trim((string) ($row[$map[$field]] ?? ''));
        };

        return [
            'document_key' => $get('document_key'),
            'document_date' => $this->parseDate($get('document_date')),
            'sunat_sent_at' => $get('sunat_sent_at'),
            'document_type' => $this->normalizeDocumentType($get('document_type')),
            'customer_name' => $get('customer_name'),
            'customer_document' => $get('customer_document'),
            'seller_name' => $get('seller_name'),
            'status' => strtoupper(trim($get('status'))),
            'discount' => $this->parseNumber($get('discount')),
            'summary_total' => $this->parseNumber($get('summary_total')),
            'payment_method' => strtolower(trim($get('payment_method'))) ?: 'efectivo',
            'payment_amount' => $this->parseNumber($get('payment_amount')),
            'payment_cash' => $this->parseNumber($get('payment_cash')),
            'payment_yape' => $this->parseNumber($get('payment_yape')),
            'payment_plin' => $this->parseNumber($get('payment_plin')),
            'payment_card' => $this->parseNumber($get('payment_card')),
            'payment_transfer' => $this->parseNumber($get('payment_transfer')),
            'product_id' => $get('product_id') !== '' ? (int) $get('product_id') : null,
            'product_name' => $get('product_name'),
            'barcode' => $get('barcode'),
            'qty' => $this->parseNumber($get('qty')),
            'unit_price' => $this->parseNumber($get('unit_price')),
            'lot' => $get('lot'),
            'sanitary_registry' => $get('sanitary_registry'),
            'notes' => $get('notes'),
        ];
    }

    private function documentKey(array $data, int $line): string
    {
        $raw = trim((string) ($data['document_key'] ?: ''));
        if ($raw !== '') {
            return $this->normalizeDocumentKey($raw);
        }

        return 'VENTA-IMP-' . now()->format('Ymd-His') . '-' . str_pad((string) $line, 3, '0', STR_PAD_LEFT);
    }

    private function normalizeDocumentKey(string $value): string
    {
        $value = strtoupper(trim($value));
        return preg_replace('/\s+/', '-', $value);
    }

    private function normalizeDocumentType(string $value): string
    {
        $value = strtolower(trim($value));
        if (in_array($value, ['factura', 'invoice', '01'])) {
            return 'factura';
        }
        if (in_array($value, ['nota_venta', 'nota venta', 'nota', 'nv'])) {
            return 'nota_venta';
        }
        return 'boleta';
    }

    private ?array $salesColumns = null;
    private ?array $saleItemsColumns = null;

    // PERF: Schema::hasColumn() consulta information_schema en cada llamada
    // (no cachea entre llamadas). importGroup() lo invocaba ~19 veces POR
    // DOCUMENTO — con 550 documentos eso son ~10,000 queries de metadata
    // adicionales, y era el cuello de botella real detrás de "el import
    // tarda minutos" (medido: 79s para solo 550 filas antes de este fix).
    // Se calcula una sola vez por request y se reutiliza como array en memoria.
    private function hasSalesColumn(string $column): bool
    {
        $this->salesColumns ??= Schema::getColumnListing('sales');
        return in_array($column, $this->salesColumns, true);
    }

    private function hasSaleItemsColumn(string $column): bool
    {
        $this->saleItemsColumns ??= Schema::getColumnListing('sale_items');
        return in_array($column, $this->saleItemsColumns, true);
    }

    private function importGroup(Request $request, string $documentKey, array $group): array
    {
        $header = $group['header'] ?? [];
        $documentDate = $header['document_date'] ?: now()->toDateString();
        // Si el archivo trae timestamp preciso de envío a SUNAT (fecha+hora),
        // se usa directo en vez de forzar mediodía sobre la fecha del documento.
        $sentAt = trim((string) ($header['sunat_sent_at'] ?? ''));
        $stamp = $sentAt !== '' ? $this->stampFromTimestamp($sentAt, $documentDate) : $this->stampFromDate($documentDate);
        $items = [];
        $total = 0;

        foreach ($group['rows'] as $row) {
            $data = $row['data'];
            if (! $data['product_name'] && ! $data['barcode']) {
                // Fila de un export resumen (sin detalle de productos): no
                // genera item aquí, se agrega un único item genérico abajo.
                continue;
            }
            $product = $this->resolveProduct($data);
            $qty = max(0.01, (float) $data['qty']);
            $unitPrice = max(0, (float) $data['unit_price']);
            $lineTotal = round($qty * $unitPrice, 2);
            $total += $lineTotal;

            $items[] = [
                'product_id' => $product ? (int) $product->id : null,
                'product_name' => $product ? ($product->name ?? $data['product_name'] ?: 'Producto') : ($data['product_name'] ?: 'Producto'),
                'lot' => $data['lot'] ?: null,
                'sanitary_registry' => $data['sanitary_registry'] ?: null,
                'qty' => $qty,
                'unit_price' => $unitPrice,
                'total' => $lineTotal,
            ];
        }

        // Sin detalle de productos: usa el total del resumen (columna
        // "Total") y crea un único item genérico para que la venta quede
        // completa en reportes que dependen de sale_items.
        if (! count($items)) {
            $total = max(0, (float) ($header['summary_total'] ?? 0));
            $items[] = [
                'product_id' => null,
                'product_name' => 'Venta importada (sin detalle de productos)',
                'lot' => null,
                'sanitary_registry' => null,
                'qty' => 1,
                'unit_price' => $total,
                'total' => $total,
            ];
        }

        $payments = $this->buildPayments($header, $total);

        // Estado del comprobante: soporta tanto "Estado" simple (PAGADO/ANULADO)
        // como el texto de respuesta SUNAT ("Aceptada--> ... Aceptada",
        // "Rechazada", "Anulada--> ... Anulada Total").
        $statusRaw = strtoupper($header['status'] ?? '');
        $isAnulado = str_contains($statusRaw, 'ANULA') || str_contains($statusRaw, 'CANCEL');
        $isRechazado = str_contains($statusRaw, 'RECHAZA');
        $saleStatus = $isAnulado ? 'anulado' : 'emitido';
        // sunat_status alimenta el badge visible en Facturación (BillingView):
        // solo acepta 'aceptado' | 'error_envio' | 'validado_local' | 'anulado'.
        $sunatStatus = $isRechazado ? 'error_envio' : ($isAnulado ? 'anulado' : (str_contains($statusRaw, 'ACEPTADA') ? 'aceptado' : 'validado_local'));

        // import() ya agrupa varios documentos en una transacción por lote;
        // esta transacción anida como SAVEPOINT (barato, sin fsync) para que
        // si UN documento falla a mitad de sus inserts, solo se revierta ese
        // documento y no arrastre a los demás del lote.
        return DB::transaction(function () use ($request, $documentKey, $header, $documentDate, $stamp, $items, $total, $payments, $saleStatus, $sunatStatus) {
            $existing = DB::table('sales')->where('number', $documentKey)->lockForUpdate()->first();

            $saleData = [
                'cash_session_id' => null,
                'user_id' => $this->userId($request),
                'number' => $documentKey,
                'document_type' => $header['document_type'] ?: 'boleta',
                'customer_name' => $header['customer_name'] ?: 'Cliente importado',
                'customer_document' => $header['customer_document'] ?: null,
                'payment_method' => count($payments) > 1 ? 'mixto' : ($payments[0]['method'] ?? 'efectivo'),
                'base' => round($total / 1.18, 2),
                'igv' => round($total - round($total / 1.18, 2), 2),
                'total' => round($total, 2),
                'status' => $saleStatus,
                'rx_data' => null,
                'created_at' => $stamp,
                'updated_at' => now(),
            ];

            // FIX: sin esto la venta importada quedaba con company_id NULL —
            // invisible para la compañía que la importó (mismo bug de tenant
            // ya corregido en productos/proveedores).
            $tenant = app()->has('tenant') ? app('tenant') : null;
            if ($this->hasSalesColumn('company_id') && $tenant && isset($tenant->id)) {
                $saleData['company_id'] = $tenant->id;
            }

            if ($this->hasSalesColumn('mixed_payments_json')) {
                $saleData['mixed_payments_json'] = json_encode($payments);
            }
            if ($this->hasSalesColumn('sunat_status')) {
                $saleData['sunat_status'] = $sunatStatus;
            }
            if ($this->hasSalesColumn('gross_total')) {
                $saleData['gross_total'] = round($total, 2);
            }
            if ($this->hasSalesColumn('discount_total')) {
                $saleData['discount_total'] = round((float) ($header['discount'] ?? 0), 2);
            }
            if ($this->hasSalesColumn('promotion_summary_json')) {
                $saleData['promotion_summary_json'] = null;
            }
            if ($this->hasSalesColumn('loyalty_customer_code')) {
                $saleData['loyalty_customer_code'] = null;
            }
            if ($this->hasSalesColumn('loyalty_points_earned')) {
                $saleData['loyalty_points_earned'] = 0;
            }
            if ($this->hasSalesColumn('loyalty_points_used')) {
                $saleData['loyalty_points_used'] = 0;
            }

            if ($this->hasSalesColumn('series')) {
                $saleData['series'] = preg_match('/^([A-Z0-9]{4})-/', $documentKey, $m) ? $m[1] : null;
            }
            if ($this->hasSalesColumn('correlative')) {
                $saleData['correlative'] = preg_match('/-(\d+)$/', $documentKey, $m) ? (int) $m[1] : null;
            }
            if ($this->hasSalesColumn('company_ruc')) {
                $saleData['company_ruc'] = null;
            }
            if ($this->hasSalesColumn('terminal_code')) {
                $saleData['terminal_code'] = null;
            }
            if ($this->hasSalesColumn('dispatch_status')) {
                $saleData['dispatch_status'] = 'entregado_mostrador';
            }
            if ($this->hasSalesColumn('dispatch_method')) {
                $saleData['dispatch_method'] = 'mostrador';
            }
            if ($this->hasSalesColumn('dispatch_tracking_code')) {
                $saleData['dispatch_tracking_code'] = null;
            }

            $updated = false;
            if ($existing) {
                DB::table('sale_items')->where('sale_id', $existing->id)->delete();
                DB::table('sales')->where('id', $existing->id)->update($saleData);
                $saleId = $existing->id;
                $updated = true;
            } else {
                $saleId = DB::table('sales')->insertGetId($saleData);
            }

            foreach ($items as $item) {
                $itemData = [
                    'sale_id' => $saleId,
                    'product_id' => $item['product_id'],
                    'product_name' => $item['product_name'],
                    'lot' => $item['lot'],
                    'sanitary_registry' => $item['sanitary_registry'],
                    'qty' => $item['qty'],
                    'unit_price' => $item['unit_price'],
                    'total' => $item['total'],
                    'created_at' => now(),
                    'updated_at' => now(),
                ];
                if ($this->hasSaleItemsColumn('gross_total')) {
                    $itemData['gross_total'] = $item['total'];
                }
                if ($this->hasSaleItemsColumn('discount_amount')) {
                    $itemData['discount_amount'] = 0;
                }
                if ($this->hasSaleItemsColumn('net_unit_price')) {
                    $itemData['net_unit_price'] = $item['unit_price'];
                }
                if ($this->hasSaleItemsColumn('promotion_details_json')) {
                    $itemData['promotion_details_json'] = null;
                }
                DB::table('sale_items')->insert($itemData);
            }

            return ['id' => $saleId, 'rows' => count($items), 'updated' => $updated];
        });
    }

    private function buildPayments(array $header, float $total): array
    {
        $payments = [];
        foreach ([
            'efectivo' => 'payment_cash',
            'yape' => 'payment_yape',
            'plin' => 'payment_plin',
            'tarjeta' => 'payment_card',
            'transferencia' => 'payment_transfer',
        ] as $method => $field) {
            $amount = (float) ($header[$field] ?? 0);
            if ($amount > 0) {
                $payments[] = ['method' => $method, 'amount' => round($amount, 2)];
            }
        }

        if (! count($payments)) {
            $amount = (float) ($header['payment_amount'] ?? 0);
            $payments[] = [
                'method' => $header['payment_method'] ?: 'efectivo',
                'amount' => round($amount > 0 ? $amount : $total, 2),
            ];
        }

        return $payments;
    }

    private function resolveProduct(array $data)
    {
        if (! empty($data['product_id'])) {
            $product = DB::table('products')->where('id', (int) $data['product_id'])->first();
            if ($product) {
                return $product;
            }
        }

        $barcode = trim((string) ($data['barcode'] ?? ''));
        if ($barcode !== '') {
            $product = DB::table('products')
                ->whereRaw('lower(coalesce(barcode, \'\')) = ?', [strtolower($barcode)])
                ->orWhereRaw('lower(coalesce(barcode, \'\')) like ?', ['%' . strtolower($barcode) . '%'])
                ->first();
            if ($product) {
                return $product;
            }
        }

        $name = trim((string) ($data['product_name'] ?? ''));
        if ($name === '') {
            return null;
        }

        return DB::table('products')
            ->whereRaw('lower(coalesce(name, \'\')) = ?', [strtolower($name)])
            ->orWhereRaw('lower(coalesce(name, \'\')) like ?', ['%' . strtolower($name) . '%'])
            ->first();
    }

    private function stampFromDate(?string $date): string
    {
        try {
            return \Carbon\Carbon::parse($date ?: now())->setTime(12, 0, 0)->toDateTimeString();
        } catch (\Throwable $e) {
            return now()->toDateTimeString();
        }
    }

    /**
     * Usa un timestamp preciso ("2026-01-01 12:45:08") si es parseable;
     * si no, cae de vuelta a la fecha del documento a mediodía.
     */
    private function stampFromTimestamp(string $raw, ?string $fallbackDate): string
    {
        try {
            return \Carbon\Carbon::parse($raw)->toDateTimeString();
        } catch (\Throwable $e) {
            return $this->stampFromDate($fallbackDate);
        }
    }

    private function userId(Request $request)
    {
        return $request->attributes->get('oauth_user_id') ?: optional($request->user())->id ?: 1;
    }
}
