<?php

namespace App\Http\Controllers\Api;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class PurchaseImportController extends SpreadsheetImportController
{
    private array $columnAliases = [
        'document_key'   => ['document_key', 'documento', 'doc', 'oc', 'orden', 'orden_compra', 'purchase_order', 'code', 'numero', 'número', 'invoice'],
        'document_date'  => ['document_date', 'date', 'fecha', 'fecha_documento'],
        'provider_name'  => ['provider_name', 'proveedor', 'supplier', 'razon_social', 'razon social'],
        'provider_ruc'   => ['provider_ruc', 'ruc_proveedor', 'ruc', 'supplier_ruc'],
        'invoice'        => ['invoice', 'factura', 'comprobante', 'serie'],
        'notes'          => ['notes', 'nota', 'observaciones', 'comentarios'],
        'product_id'     => ['product_id', 'id_producto', 'producto_id'],
        'product_name'   => ['product_name', 'producto', 'name', 'nombre', 'medicamento'],
        'barcode'        => ['barcode', 'codigo_barras', 'código barras', 'ean', 'ean13'],
        'qty'            => ['qty', 'cantidad', 'cant', 'unidades', 'quantity'],
        'cost'           => ['cost', 'costo', 'precio', 'unit_cost', 'precio_costo'],
        'lot'            => ['lot', 'lote', 'batch'],
        'expiry'         => ['expiry', 'vencimiento', 'fecha_vencimiento', 'expiry_date'],
        'payment_mode'   => ['payment_mode', 'forma_pago', 'forma de pago', 'condicion_pago', 'pago'],
        'due_date'       => ['due_date', 'vence_pago', 'vencimiento_pago', 'fecha_vencimiento_pago'],
    ];

    public function import(Request $request)
    {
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
        $map = $this->mapHeaders($headers, $this->columnAliases);
        $groups = [];
        $errors = [];

        foreach ($rows as $rowNum => $row) {
            $line = $rowNum + 2;
            if ($this->isEmptyRow($row)) {
                continue;
            }

            $data = $this->extractRow($row, $map);
            $documentKey = $this->documentKey($data, $line);
            if (! $documentKey) {
                $errors[] = ['row' => $line, 'name' => $data['product_name'] ?: '(sin producto)', 'error' => 'Falta el código del documento.'];
                continue;
            }

            if (! $data['product_name'] && ! $data['barcode']) {
                $errors[] = ['row' => $line, 'name' => $documentKey, 'error' => 'Falta el producto. Usa nombre o código de barras.'];
                continue;
            }

            $groups[$documentKey]['header'] ??= $data;
            $groups[$documentKey]['rows'][] = ['line' => $line, 'data' => $data];
        }

        $importedDocuments = 0;
        $importedRows = 0;
        $updatedDocuments = 0;

        foreach ($groups as $documentKey => $group) {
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
                    ];
                }
            }
        }

        return response()->json([
            'total' => count($rows),
            'imported_documents' => $importedDocuments,
            'imported_rows' => $importedRows,
            'updated_documents' => $updatedDocuments,
            'skipped' => count($errors),
            'errors' => array_slice($errors, 0, 50),
        ]);
    }

    public function template()
    {
        $headers = [
            'document_key', 'document_date', 'provider_name', 'provider_ruc', 'invoice', 'notes',
            'product_name', 'barcode', 'qty', 'cost', 'lot', 'expiry', 'forma_pago', 'vence_pago',
        ];

        // costo SIN IGV (el sistema agrega el 18%); forma_pago contado|credito —
        // al crédito con vence_pago, la cuenta por pagar se crea sola.
        $example = [
            'OC-2026-0001', '2026-06-24', 'Proveedor Salud SAC', '20123456789', 'F001-000123', 'Carga inicial desde Excel',
            'Amoxicilina 500mg', '7751234567890', '12', '1.20', 'L-2026-001', '2027-06-30', 'credito', '2026-07-09',
        ];

        $csv = "﻿" . implode(',', $headers) . "\n" . implode(',', $example) . "\n";
        return response($csv, 200, [
            'Content-Type' => 'text/csv; charset=utf-8',
            'Content-Disposition' => 'attachment; filename="plantilla_importacion_compras.csv"',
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
            'provider_name' => $get('provider_name'),
            'provider_ruc' => $get('provider_ruc'),
            'invoice' => $get('invoice'),
            'notes' => $get('notes'),
            'product_id' => $get('product_id') !== '' ? (int) $get('product_id') : null,
            'product_name' => $get('product_name'),
            'barcode' => $get('barcode'),
            'qty' => $this->parseNumber($get('qty')),
            'cost' => $this->parseNumber($get('cost')),
            'lot' => $get('lot'),
            'expiry' => $this->parseDate($get('expiry')),
            'payment_mode' => $get('payment_mode'),
            'due_date' => $this->parseDate($get('due_date')),
        ];
    }

    private function documentKey(array $data, int $line): string
    {
        $raw = trim((string) ($data['document_key'] ?: $data['invoice'] ?: ''));
        if ($raw !== '') {
            return $this->normalizeDocumentKey($raw);
        }

        return 'OC-IMP-' . now()->format('Ymd-His') . '-' . str_pad((string) $line, 3, '0', STR_PAD_LEFT);
    }

    private function normalizeDocumentKey(string $value): string
    {
        $value = strtoupper(trim($value));
        return preg_replace('/\s+/', '-', $value);
    }

    private function importGroup(Request $request, string $documentKey, array $group): array
    {
        $header = $group['header'] ?? [];
        $providerId = $this->resolveProviderId($header['provider_name'] ?? '', $header['provider_ruc'] ?? '');
        $documentDate = $header['document_date'] ?: now()->toDateString();
        $stamp = $this->stampFromDate($documentDate);
        $items = [];
        $total = 0;

        foreach ($group['rows'] as $row) {
            $data = $row['data'];
            $product = $this->resolveProduct($data);
            if (! $product) {
                throw new \RuntimeException('No se encontró el producto "' . ($data['product_name'] ?: $data['barcode'] ?: 'desconocido') . '".');
            }

            $qty = max(0.01, (float) $data['qty']);
            $cost = max(0, (float) $data['cost']);
            $total += round($qty * $cost, 2);
            $items[] = [
                'product_id' => (int) $product->id,
                'lot' => $data['lot'] ?: null,
                'expiry' => $data['expiry'] ?: null,
                'qty' => $qty,
                'cost' => $cost,
            ];
        }

        return DB::transaction(function () use ($request, $documentKey, $providerId, $header, $documentDate, $stamp, $items, $total) {
            $existing = Schema::hasColumn('purchase_orders', 'code')
                ? DB::table('purchase_orders')->where('code', $documentKey)->lockForUpdate()->first()
                : null;

            $tenant = app()->bound('tenant') ? app('tenant') : null;
            // Convención del sistema: el costo viene SIN IGV; el total con IGV,
            // igual que las compras manuales y el escaneo de factura.
            $esCredito = (bool) preg_match('/cr[eé]dito/iu', (string) ($header['payment_mode'] ?? ''));
            $totalConIgv = round($total * 1.18, 2);
            $poData = [
                'provider_id' => $providerId,
                'user_id' => $this->userId($request),
                'code' => $documentKey,
                'invoice' => $header['invoice'] ?: $documentKey,
                'date' => $documentDate,
                'status' => 'received',
                'total' => $totalConIgv,
                'notes' => $header['notes'] ?: 'Importado desde Excel/CSV',
                'created_at' => $stamp,
                'updated_at' => now(),
            ];
            if (Schema::hasColumn('purchase_orders', 'company_id') && $tenant) $poData['company_id'] = $tenant->id;
            if (Schema::hasColumn('purchase_orders', 'payment_method')) $poData['payment_method'] = $esCredito ? 'credito' : 'contado';
            if (Schema::hasColumn('purchase_orders', 'due_date')) $poData['due_date'] = $esCredito ? ($header['due_date'] ?: null) : null;

            if (Schema::hasColumn('purchase_orders', 'billing_policy')) {
                $poData['billing_policy'] = 'received_qty';
            }
            if (Schema::hasColumn('purchase_orders', 'match_status')) {
                $poData['match_status'] = 'importado';
            }
            if (Schema::hasColumn('purchase_orders', 'tracking_status')) {
                $poData['tracking_status'] = 'received';
            }
            if (Schema::hasColumn('purchase_orders', 'lead_time_days')) {
                $poData['lead_time_days'] = null;
            }
            if (Schema::hasColumn('purchase_orders', 'payment_terms')) {
                $poData['payment_terms'] = $header['payment_terms'] ?? null;
            }
            if (Schema::hasColumn('purchase_orders', 'rfq_id')) {
                $poData['rfq_id'] = null;
            }

            $updated = false;
            if ($existing) {
                DB::table('purchase_order_items')->where('purchase_order_id', $existing->id)->delete();
                DB::table('purchase_orders')->where('id', $existing->id)->update($poData);
                $poId = $existing->id;
                $updated = true;
            } else {
                $poId = DB::table('purchase_orders')->insertGetId($poData);
            }

            // Compra al crédito importada → su cuenta por pagar, como en el
            // flujo manual y el escaneo (Mejora boticalima, punto 7).
            if ($esCredito && Schema::hasTable('accounts_payable') && $totalConIgv > 0) {
                $docAp = $poData['invoice'];
                $apQ = DB::table('accounts_payable')->where('document', $docAp);
                if (Schema::hasColumn('accounts_payable', 'company_id') && $tenant) $apQ->where('company_id', $tenant->id);
                if (! $apQ->exists()) {
                    $ap = [
                        'provider_id' => $providerId ?: null,
                        'document' => $docAp,
                        'amount' => $totalConIgv,
                        'paid_amount' => 0,
                        'currency' => 'PEN',
                        'due_date' => $header['due_date'] ?: null,
                        'status' => 'pendiente',
                        'notes' => 'Compra ' . $documentKey . ' (importada)',
                        'created_at' => now(), 'updated_at' => now(),
                    ];
                    if (Schema::hasColumn('accounts_payable', 'company_id') && $tenant) $ap['company_id'] = $tenant->id;
                    foreach (array_keys($ap) as $k) { if (! Schema::hasColumn('accounts_payable', $k)) unset($ap[$k]); }
                    DB::table('accounts_payable')->insert($ap);
                }
            }

            foreach ($items as $item) {
                $itemData = [
                    'purchase_order_id' => $poId,
                    'product_id' => $item['product_id'],
                    'lot' => $item['lot'],
                    'expiry' => $item['expiry'],
                    'qty' => $item['qty'],
                    'cost' => $item['cost'],
                    'temperature_received' => null,
                    'status' => 'received',
                    'created_at' => now(),
                    'updated_at' => now(),
                ];
                DB::table('purchase_order_items')->insert($itemData);

                if (! $updated) {
                    $lot = $item['lot'] ?: ('IMP-' . $poId . '-' . $item['product_id']);
                    $lotId = $this->upsertProductLot($item['product_id'], $lot, $item['expiry'], $item['qty'], $item['cost']);
                    $this->inventoryMovement($request, 'purchase_receipt', $item['product_id'], $lotId, $lot, $item['qty'], $item['cost'], 'purchase_order', $poId, 'Ingreso por importación de compra');
                    $this->syncProductStock($item['product_id']);
                }
            }

            return ['id' => $poId, 'rows' => count($items), 'updated' => $updated];
        });
    }

    private function resolveProviderId(string $name, string $ruc): ?int
    {
        $query = DB::table('providers');
        if (trim($ruc) !== '') {
            $provider = $query->where('ruc', trim($ruc))->first();
            if ($provider) {
                return (int) $provider->id;
            }
        }

        $name = trim($name);
        if ($name === '') {
            return null;
        }

        $provider = DB::table('providers')
            ->whereRaw('lower(coalesce(name, \'\')) = ?', [strtolower($name)])
            ->orWhereRaw('lower(coalesce(name, \'\')) like ?', ['%' . strtolower($name) . '%'])
            ->first();

        if ($provider) {
            return (int) $provider->id;
        }

        return DB::table('providers')->insertGetId([
            'name' => $name,
            'ruc' => $ruc ?: null,
            'status' => 'activo',
            'payment_terms' => 'Crédito 15 días',
            'delivery_days' => 3,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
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

    private function userId(Request $request)
    {
        return $request->attributes->get('oauth_user_id') ?: optional($request->user())->id ?: 1;
    }

    private function upsertProductLot($productId, $lot, $expiry, $qty, $cost)
    {
        if (! Schema::hasTable('product_lots')) { return null; }
        $product = DB::table('products')->where('id', $productId)->first();
        $query = DB::table('product_lots')->where('product_id', $productId);
        if (Schema::hasColumn('product_lots', 'lot')) { $query->where('lot', $lot); }
        elseif (Schema::hasColumn('product_lots', 'lot_number')) { $query->where('lot_number', $lot); }
        $existing = $query->lockForUpdate()->first();

        $data = ['updated_at' => now()];
        if (Schema::hasColumn('product_lots', 'expiry')) { $data['expiry'] = $expiry; }
        if (Schema::hasColumn('product_lots', 'expiry_date')) { $data['expiry_date'] = $expiry; }
        if (Schema::hasColumn('product_lots', 'stock')) { $data['stock'] = ($existing ? (float) $existing->stock : 0) + $qty; }
        if (Schema::hasColumn('product_lots', 'qty')) { $data['qty'] = ($existing ? (float) $existing->qty : 0) + $qty; }
        if (Schema::hasColumn('product_lots', 'qty_available')) { $data['qty_available'] = ($existing ? (float) $existing->qty_available : 0) + $qty; }
        if (Schema::hasColumn('product_lots', 'qty_reserved')) { $data['qty_reserved'] = $existing ? (float) ($existing->qty_reserved ?? 0) : 0; }
        if (Schema::hasColumn('product_lots', 'cost')) { $data['cost'] = $cost; }
        if (Schema::hasColumn('product_lots', 'price')) { $data['price'] = $product ? (float) $product->price : 0; }
        if (Schema::hasColumn('product_lots', 'quality_status')) { $data['quality_status'] = 'aprobado'; }

        if ($existing) {
            DB::table('product_lots')->where('id', $existing->id)->update($data);
            return $existing->id;
        }

        $defaultLocation = Schema::hasTable('warehouse_locations') ? DB::table('warehouse_locations')->orderBy('id')->first() : null;
        $data['product_id'] = $productId;
        if (Schema::hasColumn('product_lots', 'company_id') && $product) { $data['company_id'] = $product->company_id ?? null; }
        if (Schema::hasColumn('product_lots', 'lot')) { $data['lot'] = $lot; }
        if (Schema::hasColumn('product_lots', 'lot_number')) { $data['lot_number'] = $lot; }
        if (Schema::hasColumn('product_lots', 'batch_code')) { $data['batch_code'] = $lot; }
        if (Schema::hasColumn('product_lots', 'status')) { $data['status'] = 'ok'; }
        if ($defaultLocation && Schema::hasColumn('product_lots', 'warehouse_id')) { $data['warehouse_id'] = $defaultLocation->warehouse_id; }
        if ($defaultLocation && Schema::hasColumn('product_lots', 'location_id')) { $data['location_id'] = $defaultLocation->id; }
        $data['created_at'] = now();
        foreach (array_keys($data) as $key) { if (! Schema::hasColumn('product_lots', $key)) { unset($data[$key]); } }
        return DB::table('product_lots')->insertGetId($data);
    }

    private function syncProductStock($productId)
    {
        if (! Schema::hasTable('product_lots')) { return; }
        $col = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available' : (Schema::hasColumn('product_lots', 'stock') ? 'stock' : 'qty');
        $total = DB::table('product_lots')
            ->where('product_id', $productId)
            ->where(function ($q) { $q->whereNull('status')->orWhereNotIn('status', ['cuarentena','bloqueado','digemid','rechazado']); })
            ->sum($col);
        DB::table('products')->where('id', $productId)->update(['stock' => (int) $total, 'updated_at' => now()]);
    }

    private function inventoryMovement(Request $request, $type, $productId, $lotId, $lot, $qty, $unitCost, $sourceType, $sourceId, $notes)
    {
        if (! Schema::hasTable('inventory_movements')) { return; }
        DB::table('inventory_movements')->insert([
            'product_id' => $productId,
            'product_lot_id' => $lotId,
            'lot' => $lot,
            'type' => $type,
            'qty' => $qty,
            'unit_cost' => $unitCost,
            'unit_price' => 0,
            'source_type' => $sourceType,
            'source_id' => $sourceId,
            'user_id' => $this->userId($request),
            'notes' => $notes,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }
}
