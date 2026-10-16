<?php

namespace App\Http\Controllers\Api;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * SalesProductSyncController — "Sincronizar productos".
 *
 * Importa el reporte de VENTAS POR PRODUCTO (formato del export de selectechpe:
 * cada fila = un producto vendido dentro de una venta) y hace DOS cosas que son
 * justo lo que el BI necesita:
 *
 *   1) Upsert de PRODUCTOS (por código de barras y, si no, por nombre): fija
 *      laboratorio, costo, precio y stock. Sin costo el BI no calcula margen;
 *      sin stock no detecta rotación/stock muerto/sobrestock.
 *
 *   2) Crea VENTAS agrupadas por venta, con sus sale_items LIGADOS al
 *      product_id. Sin product_id, Analítica 360 no puede agrupar por producto.
 *
 * Semántica REAL del formato (verificada sobre datos de producción):
 *   - "Comprobante" NO es un número: es el TIPO de documento (TICKET/BOLETA/
 *     FACTURA). No sirve para agrupar.
 *   - "Doc. Venta" es el número de venta, pero SE REINICIA (el mismo '00000041'
 *     aparece en varias fechas). Por eso la clave de una venta es
 *     Doc. Venta + Fecha exacta (todas las líneas de una venta comparten la
 *     misma marca de tiempo).
 *
 * `sales.number` tiene un índice UNIQUE GLOBAL, así que el número guardado se
 * construye único por empresa ("IMP-{companyId}-{docVenta}-{timestamp}") para
 * (a) no colisionar entre líneas de ventas distintas que reusan el mismo
 * Doc. Venta y (b) no pisar ventas de otra empresa.
 *
 * Todo se hace en BULK (insert/delete masivos): un archivo de 36k filas puede
 * generar ~21k ventas + 36k líneas; insertarlas una a una excede el
 * max_execution_time de php-fpm (el 500 que se veía). company_id se fija
 * explícito en sales y sale_items (los insert por DB::table saltan el hook de
 * tenant), condición para que el BI —que filtra por company_id— vea la data.
 *
 * POST /sales/sync-products
 * GET  /sales/sync-products/template
 */
class SalesProductSyncController extends SpreadsheetImportController
{
    private array $columnAliases = [
        'date'         => ['fecha', 'fecha venta', 'f. venta', 'fecha documento', 'fecha y hora'],
        'seller'       => ['usuario', 'vendedor', 'cajero', 'seller'],
        'manufacturer' => ['laboratorio', 'lab', 'fabricante', 'marca'],
        'barcode'      => ['codigo', 'cod', 'codigo barras', 'barcode', 'ean', 'ean13', 'cod. barras', 'cod barras'],
        'product_name' => ['producto', 'nombre', 'descripcion', 'medicamento', 'nombre producto', 'articulo'],
        'doc_venta'    => ['doc. venta', 'doc venta', 'documento venta', 'nro venta', 'id venta', 'nro. venta', 'n venta'],
        'comprobante'  => ['comprobante', 'tipo comprobante', 'tipo documento', 'tipo'],
        'payment'      => ['pago', 'forma pago', 'forma de pago', 'metodo pago', 'metodo de pago', 'tipo pago'],
        'status'       => ['estado', 'status'],
        'qty'          => ['c. vendida', 'c vendida', 'c.vendida', 'cantidad vendida', 'cantidad', 'cant', 'unidades', 'qty'],
        'unit_cost'    => ['costo unitario', 'costo unit', 'costo.unit', 'costo', 'c. unitario', 'costo u.'],
        'total_cost'   => ['total costo', 'costo total'],
        'unit_price'   => ['precio venta', 'precio de venta', 'precio', 'p. venta', 'pventa', 'pventa 1', 'precio unitario', 'p unitario'],
        'discount'     => ['descuento', 'desc', 'dscto'],
        'total_sale'   => ['total venta', 'total', 'importe', 'importe total', 'monto', 'subtotal'],
        'profit'       => ['ganancia', 'utilidad'],
        'profit_pct'   => ['% ganancia', 'porcentaje ganancia', '% gan', 'margen', '% margen'],
        'stock'        => ['stock actual', 'stock', 'stock actual producto', 'existencia'],
    ];

    private const VOID_HINTS = ['ANULA', 'CANCEL', 'RECHAZA'];

    // Chunks de inserción: por debajo del límite de parámetros de Postgres
    // (65535); 500 ventas x ~20 cols y 1000 líneas x ~9 cols quedan holgados.
    private const SALES_CHUNK = 500;
    private const ITEMS_CHUNK = 1000;
    private const PRODUCTS_CHUNK = 500;

    public function import(Request $request)
    {
        if (! $request->hasFile('file')) {
            return response()->json(['message' => 'No se envió ningún archivo.'], 422);
        }

        $request->validate(['file' => 'file|max:51200']); // 50 MB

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

        $tenant = app()->has('tenant') ? app('tenant') : null;
        $companyId = ($tenant && isset($tenant->id)) ? (int) $tenant->id : null;
        if (! $companyId) {
            return response()->json(['message' => 'No se pudo determinar la compañía activa.'], 422);
        }

        $headers = array_shift($rows);
        $map = $this->mapHeaders($headers, $this->columnAliases);

        if (! isset($map['product_name']) && ! isset($map['barcode'])) {
            return response()->json([
                'message' => 'No se encontró la columna "Producto" ni "Código". Descarga la plantilla para ver el formato esperado.',
            ], 422);
        }

        // ── Parseo de filas ───────────────────────────────────────────────────
        $parsed = [];
        foreach ($rows as $i => $row) {
            $line = $i + 2;
            if ($this->isEmptyRow($row)) {
                continue;
            }
            $data = $this->extractRow($row, $map);

            // Fila de pie "TOTALES" del export: se ignora.
            if (strtoupper(trim((string) $data['product_name'])) === 'TOTALES'
                || strtoupper(trim((string) $data['barcode'])) === 'TOTALES') {
                continue;
            }
            if ($data['product_name'] === '' && $data['barcode'] === '') {
                continue;
            }
            $data['line'] = $line;
            $data['ts'] = $this->parseTimestamp($data['date_raw']); // 'Y-m-d H:i:s'
            $parsed[] = $data;
        }
        unset($rows);

        if (! count($parsed)) {
            return response()->json(['message' => 'No se encontraron filas de productos válidas en el archivo.'], 422);
        }

        try {
            // ── FASE 1: productos (bulk) ─────────────────────────────────────
            $productSync = $this->syncProducts($parsed, $companyId);

            // ── FASE 2: ventas + líneas (bulk, idempotente) ──────────────────
            $userId = $this->resolveUserId($request, $companyId);
            $saleSync = $this->syncSales($parsed, $companyId, $userId, $productSync['map']);
        } catch (\Throwable $e) {
            return response()->json([
                'message' => 'Error al sincronizar: ' . $e->getMessage(),
            ], 500);
        }

        return response()->json([
            'total' => count($parsed),
            'total_documents' => $saleSync['documents'],
            'imported_documents' => $saleSync['documents'],
            'imported_rows' => $saleSync['rows'],
            'updated_documents' => 0,
            'skipped' => 0,
            'errors' => [],
            'products_synced' => $productSync['total'],
            'products_created' => $productSync['created'],
            'products_updated' => $productSync['updated'],
        ]);
    }

    public function template()
    {
        $headers = [
            'Fecha', 'Usuario', 'Laboratorio', 'Código', 'Producto', 'Doc. Venta',
            'Comprobante', 'Pago', 'Estado', 'C. Vendida', 'Costo Unitario',
            'Total Costo', 'Precio Venta', 'Descuento', 'Total Venta', 'Ganancia',
            '% Ganancia', 'Stock Actual',
        ];

        $rows = [
            ['2024-08-20 14:21:00', 'GABRIELA CARANTOÑA', 'PROCTER', '7500435173667', 'HEPABIONTA FORTE', '00000041', 'BOLETA', 'EFECTIVO', 'PAGADO', '2', '3.50', '7.00', '6.00', '0.00', '12.00', '5.00', '41.67', '36'],
            ['2024-08-20 14:21:00', 'GABRIELA CARANTOÑA', 'BAYER', '7501234567890', 'ASPIRINA 100 MG', '00000041', 'BOLETA', 'EFECTIVO', 'PAGADO', '1', '0.50', '0.50', '1.00', '0.00', '1.00', '0.50', '50.00', '120'],
        ];

        $csv = "\xEF\xBB\xBF" . implode(',', $headers) . "\n";
        foreach ($rows as $r) {
            $csv .= implode(',', $r) . "\n";
        }

        return response($csv, 200, [
            'Content-Type' => 'text/csv; charset=utf-8',
            'Content-Disposition' => 'attachment; filename="plantilla_ventas_por_producto.csv"',
        ]);
    }

    // ── Extracción ────────────────────────────────────────────────────────────

    private function extractRow(array $row, array $map): array
    {
        $get = function (string $field) use ($row, $map): string {
            if (! isset($map[$field])) {
                return '';
            }
            $v = trim((string) ($row[$map[$field]] ?? ''));
            if ($v === '-' || $v === '--') {
                return '';
            }
            return $v;
        };

        $stockRaw = $get('stock');

        return [
            'date_raw'      => $get('date'),
            'manufacturer'  => $get('manufacturer'),
            'barcode'       => $get('barcode'),
            'product_name'  => $get('product_name'),
            'doc_venta'     => $get('doc_venta'),
            'comprobante'   => strtoupper($get('comprobante')),
            'payment'       => $get('payment'),
            'status'        => strtoupper($get('status')),
            'qty'           => $this->amount($get('qty')),
            'unit_cost'     => $this->amount($get('unit_cost')),
            'unit_price'    => $this->amount($get('unit_price')),
            'discount'      => $this->amount($get('discount')),
            'total_sale'    => $this->amount($get('total_sale')),
            'stock'         => $stockRaw !== '' ? $this->amount($stockRaw) : 0.0,
            'stock_present' => $stockRaw !== '',
        ];
    }

    /** Clave estable de producto: código de barras si hay, si no el nombre normalizado. */
    private function productKey(array $d): string
    {
        $barcode = trim((string) ($d['barcode'] ?? ''));
        if ($barcode !== '') {
            return 'bar:' . strtolower($barcode);
        }
        return 'name:' . $this->normalize((string) $d['product_name']);
    }

    /** Deriva [total, unit_price, qty, discount] de una fila del reporte. */
    private function lineFrom(array $d): array
    {
        $qty = $d['qty'] > 0 ? $d['qty'] : 1.0;
        $discount = max(0, $d['discount']);
        $unitPrice = $d['unit_price'];
        $lineTotal = $d['total_sale'] > 0 ? $d['total_sale'] : round($qty * $unitPrice - $discount, 2);
        if ($lineTotal < 0) $lineTotal = 0.0;
        if ($unitPrice <= 0 && $qty > 0 && $lineTotal > 0) $unitPrice = round($lineTotal / $qty, 2);
        return [$lineTotal, $unitPrice, $qty, $discount];
    }

    // ── FASE 1: productos (bulk) ──────────────────────────────────────────────

    private function syncProducts(array $parsed, int $companyId): array
    {
        // Agregar por producto: costo/precio/stock de la fila más reciente.
        $agg = [];
        foreach ($parsed as $d) {
            $key = $this->productKey($d);
            if (! isset($agg[$key])) {
                $agg[$key] = [
                    'name'         => $d['product_name'] ?: ('Producto ' . ($d['barcode'] ?: '')),
                    'barcode'      => $d['barcode'] ?: null,
                    'manufacturer' => $d['manufacturer'] ?: null,
                    'cost'         => $d['unit_cost'],
                    'price'        => $d['unit_price'],
                    'stock'        => $d['stock'],
                    'has_stock'    => $d['stock_present'],
                    'ts'           => $d['ts'] ?? '',
                ];
                continue;
            }
            $a = $agg[$key];
            if (empty($a['name']) && $d['product_name']) $a['name'] = $d['product_name'];
            if (empty($a['barcode']) && $d['barcode']) $a['barcode'] = $d['barcode'];
            if (empty($a['manufacturer']) && $d['manufacturer']) $a['manufacturer'] = $d['manufacturer'];
            if (($d['ts'] ?? '') >= ($a['ts'] ?? '')) {
                if ($d['unit_cost'] > 0) $a['cost'] = $d['unit_cost'];
                if ($d['unit_price'] > 0) $a['price'] = $d['unit_price'];
                if ($d['stock_present']) { $a['stock'] = $d['stock']; $a['has_stock'] = true; }
                $a['ts'] = $d['ts'] ?? $a['ts'];
            }
            $agg[$key] = $a;
        }

        $hasCompany = Schema::hasColumn('products', 'company_id');
        $hasManufacturer = Schema::hasColumn('products', 'manufacturer');
        $hasCode = Schema::hasColumn('products', 'code');
        $now = $this->nowStr();

        // Índices de productos existentes (2 consultas, no 2 por producto).
        [$existingByBarcode, $existingByName] = $this->loadProductIndexes($companyId, $hasCompany);

        $inserts = [];
        $updatesById = [];
        foreach ($agg as $p) {
            $id = $this->matchProductId($p, $existingByBarcode, $existingByName);
            if ($id) {
                // Varias filas del archivo pueden resolver al MISMO producto
                // existente (p.ej. mismo nombre con códigos distintos, o código
                // que no calza y cae al match por nombre). Hay que FUSIONARLAS
                // en una sola fila por id: Postgres rechaza un upsert con el
                // mismo id repetido ("ON CONFLICT DO UPDATE cannot affect row a
                // second time" / cardinality violation).
                $u = $updatesById[$id] ?? ['id' => $id, 'name' => $p['name'] ?: 'Producto', 'updated_at' => $now];
                if (! empty($p['name'])) $u['name'] = $p['name'];
                if ($p['cost'] > 0) $u['cost'] = round($p['cost'], 2);
                if ($p['price'] > 0) $u['price'] = round($p['price'], 2);
                if ($p['has_stock']) $u['stock'] = (int) round($p['stock']);
                if ($hasManufacturer && ! empty($p['manufacturer'])) $u['manufacturer'] = $p['manufacturer'];
                $updatesById[$id] = $u;
            } else {
                $row = [
                    'name'       => $p['name'] ?: 'Producto',
                    'barcode'    => $p['barcode'] ?: null,
                    'cost'       => $p['cost'] > 0 ? round($p['cost'], 2) : 0,
                    'price'      => $p['price'] > 0 ? round($p['price'], 2) : 0,
                    'stock'      => $p['has_stock'] ? (int) round($p['stock']) : 0,
                    'status'     => 'ok',
                    'sale'       => 'venta_libre',
                    'created_at' => $now,
                    'updated_at' => $now,
                ];
                if ($hasManufacturer) $row['manufacturer'] = $p['manufacturer'] ?: null;
                if ($hasCompany) $row['company_id'] = $companyId;
                $inserts[] = $row;
            }
        }

        $updates = array_values($updatesById);
        $created = count($inserts);
        $updated = count($updates);

        foreach (array_chunk($inserts, self::PRODUCTS_CHUNK) as $chunk) {
            DB::table('products')->insert($chunk);
        }
        // Código interno (= id con relleno) para los recién creados.
        if ($hasCode && $created > 0) {
            $where = $hasCompany ? 'company_id = ? and ' : '';
            $params = $hasCompany ? [$companyId] : [];
            DB::update("update products set code = lpad(id::text, 12, '0') where {$where}(code is null or code = '')", $params);
        }
        // Update masivo de existentes (ON CONFLICT(id) DO UPDATE).
        $updateCols = ['name', 'cost', 'price', 'stock', 'updated_at'];
        if ($hasManufacturer) $updateCols[] = 'manufacturer';
        foreach (array_chunk($updates, self::PRODUCTS_CHUNK) as $chunk) {
            $rowsForUpsert = array_map(function ($u) use ($hasCompany, $companyId, $hasManufacturer) {
                $r = [
                    'id' => $u['id'], 'name' => $u['name'],
                    'cost' => $u['cost'] ?? 0, 'price' => $u['price'] ?? 0, 'stock' => $u['stock'] ?? 0,
                    'status' => 'ok', 'sale' => 'venta_libre', 'updated_at' => $u['updated_at'],
                ];
                if ($hasManufacturer) $r['manufacturer'] = $u['manufacturer'] ?? null;
                if ($hasCompany) $r['company_id'] = $companyId;
                return $r;
            }, $chunk);
            DB::table('products')->upsert($rowsForUpsert, ['id'], $updateCols);
        }

        // Mapa completo productKey -> id (incluye recién creados).
        [$existingByBarcode, $existingByName] = $this->loadProductIndexes($companyId, $hasCompany);
        $map = [];
        foreach ($agg as $key => $p) {
            $id = $this->matchProductId($p, $existingByBarcode, $existingByName);
            if ($id) $map[$key] = $id;
        }

        return ['map' => $map, 'created' => $created, 'updated' => $updated, 'total' => count($agg)];
    }

    /** [barcode(lower)=>id, name(lower)=>id] de los productos de la empresa. */
    private function loadProductIndexes(int $companyId, bool $hasCompany): array
    {
        $byBarcode = [];
        $byName = [];
        $q = DB::table('products')->select('id', 'barcode', 'name');
        if ($hasCompany) $q->where('company_id', $companyId);
        foreach ($q->cursor() as $p) {
            if (! empty($p->barcode)) $byBarcode[strtolower($p->barcode)] = (int) $p->id;
            if (! empty($p->name)) $byName[strtolower($p->name)] ??= (int) $p->id;
        }
        return [$byBarcode, $byName];
    }

    private function matchProductId(array $p, array $byBarcode, array $byName): ?int
    {
        if (! empty($p['barcode']) && isset($byBarcode[strtolower($p['barcode'])])) {
            return $byBarcode[strtolower($p['barcode'])];
        }
        if (! empty($p['name']) && isset($byName[strtolower($p['name'])])) {
            return $byName[strtolower($p['name'])];
        }
        return null;
    }

    // ── FASE 2: ventas (bulk, delete+insert idempotente) ──────────────────────

    private function syncSales(array $parsed, int $companyId, ?int $userId, array $productMap): array
    {
        // Agrupar por VENTA física: Doc. Venta + marca de tiempo exacta.
        // (Doc. Venta se reinicia, así que la fecha lo desambigua.)
        $groups = [];
        foreach ($parsed as $d) {
            $doc = trim((string) $d['doc_venta']);
            $key = $doc !== '' ? ('D:' . strtoupper($doc) . '|' . $d['ts']) : ('L:' . $d['line']);
            if (! isset($groups[$key])) {
                $groups[$key] = ['header' => $d, 'rows' => []];
            }
            $groups[$key]['rows'][] = $d;
        }

        $hasSalesCompany = $this->hasSalesColumn('company_id');
        $hasItemsCompany = $this->hasSaleItemsColumn('company_id');
        $now = $this->nowStr();
        $prefix = 'IMP-' . $companyId . '-';

        // Cabeceras de venta. El número (único por empresa) se guarda en el grupo
        // para construir sus líneas en un segundo pase, sin duplicar 36k líneas
        // en memoria.
        $saleRows = [];
        $rowCount = 0;
        foreach ($groups as $key => $group) {
            $header = $group['header'];
            $doc = trim((string) $header['doc_venta']);
            $stampDigits = preg_replace('/\D/', '', $header['ts']) ?: '';
            $number = $prefix . ($doc !== '' ? strtoupper($doc) : ('L' . $header['line'])) . '-' . $stampDigits;
            if (isset($saleRows[$number])) {
                $number .= '-' . $header['line'];
            }

            $statusRaw = strtoupper((string) ($header['status'] ?? ''));
            $isVoid = false;
            foreach (self::VOID_HINTS as $h) {
                if (str_contains($statusRaw, $h)) { $isVoid = true; break; }
            }

            $total = 0.0;
            $discountTotal = 0.0;
            foreach ($group['rows'] as $d) {
                [$lineTotal, , , $discount] = $this->lineFrom($d);
                $total += $lineTotal;
                $discountTotal += $discount;
            }
            $total = round($total, 2);
            $base = round($total / 1.18, 2);

            $sale = [
                'cash_session_id'   => null,
                'user_id'           => $userId,
                'number'            => $number,
                'document_type'     => $this->documentType((string) $header['comprobante']),
                'customer_name'     => 'Cliente (sync ventas)',
                'customer_document' => null,
                'payment_method'    => $this->normalizePayment((string) ($header['payment'] ?? '')),
                'base'              => $base,
                'igv'               => round($total - $base, 2),
                'total'             => $total,
                'status'            => $isVoid ? 'anulado' : 'emitido',
                'rx_data'           => null,
                'created_at'        => $header['ts'],
                'updated_at'        => $now,
            ];
            if ($hasSalesCompany) $sale['company_id'] = $companyId;
            if ($this->hasSalesColumn('gross_total')) $sale['gross_total'] = round($total + $discountTotal, 2);
            if ($this->hasSalesColumn('discount_total')) $sale['discount_total'] = round($discountTotal, 2);
            if ($this->hasSalesColumn('sunat_status')) $sale['sunat_status'] = $isVoid ? 'anulado' : 'validado_local';
            if ($this->hasSalesColumn('series')) $sale['series'] = null;
            if ($this->hasSalesColumn('correlative')) $sale['correlative'] = ($doc !== '' && ctype_digit($doc)) ? (int) $doc : null;
            if ($this->hasSalesColumn('dispatch_status')) $sale['dispatch_status'] = 'entregado_mostrador';
            if ($this->hasSalesColumn('dispatch_method')) $sale['dispatch_method'] = 'mostrador';

            $saleRows[$number] = $sale;
            $groups[$key]['number'] = $number;
            $rowCount += count($group['rows']);
        }

        $gtCol = $this->hasSaleItemsColumn('gross_total');
        $daCol = $this->hasSaleItemsColumn('discount_amount');
        $nuCol = $this->hasSaleItemsColumn('net_unit_price');

        // Todo en UNA transacción: idempotente (borra el sync previo de esta
        // empresa y reinserta) y atómico (si algo falla, se revierte entero).
        DB::transaction(function () use ($companyId, $prefix, $saleRows, $groups, $productMap, $hasItemsCompany, $now, $gtCol, $daCol, $nuCol) {
            // 1) Borrar el sync anterior de esta empresa (no toca ventas POS).
            DB::table('sale_items')->whereIn('sale_id', function ($q) use ($companyId, $prefix) {
                $q->from('sales')->select('id')->where('company_id', $companyId)->where('number', 'like', $prefix . '%');
            })->delete();
            DB::table('sales')->where('company_id', $companyId)->where('number', 'like', $prefix . '%')->delete();

            // 2) Insert masivo de ventas.
            foreach (array_chunk(array_values($saleRows), self::SALES_CHUNK) as $chunk) {
                DB::table('sales')->insert($chunk);
            }

            // 3) Mapear number -> id (solo las recién insertadas de esta empresa).
            $numberToId = [];
            DB::table('sales')
                ->where('company_id', $companyId)
                ->where('number', 'like', $prefix . '%')
                ->select('id', 'number')
                ->orderBy('id')
                ->chunk(5000, function ($rows) use (&$numberToId) {
                    foreach ($rows as $r) $numberToId[$r->number] = (int) $r->id;
                });

            // 4) Insert masivo de líneas ligadas a producto (se recomputan desde
            //    los grupos: así no se almacenaron 36k líneas en memoria).
            $buffer = [];
            foreach ($groups as $group) {
                $saleId = $numberToId[$group['number']] ?? null;
                if (! $saleId) continue;
                foreach ($group['rows'] as $d) {
                    [$lineTotal, $unitPrice, $qty, $discount] = $this->lineFrom($d);
                    $row = [
                        'sale_id'      => $saleId,
                        'product_id'   => $productMap[$this->productKey($d)] ?? null,
                        'product_name' => $d['product_name'] ?: 'Producto',
                        'qty'          => $qty,
                        'unit_price'   => $unitPrice,
                        'total'        => $lineTotal,
                        'created_at'   => $now,
                        'updated_at'   => $now,
                    ];
                    // CRÍTICO para el BI: Analytics360 filtra sale_items por company_id.
                    if ($hasItemsCompany) $row['company_id'] = $companyId;
                    if ($gtCol) $row['gross_total'] = round($lineTotal + $discount, 2);
                    if ($daCol) $row['discount_amount'] = round($discount, 2);
                    if ($nuCol) $row['net_unit_price'] = $unitPrice;
                    $buffer[] = $row;
                    if (count($buffer) >= self::ITEMS_CHUNK) {
                        DB::table('sale_items')->insert($buffer);
                        $buffer = [];
                    }
                }
            }
            if ($buffer) {
                DB::table('sale_items')->insert($buffer);
            }
        });

        return ['documents' => count($saleRows), 'rows' => $rowCount];
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private ?array $salesColumns = null;
    private ?array $saleItemsColumns = null;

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

    private function documentType(string $comprobante): string
    {
        $c = strtoupper(trim($comprobante));
        if (str_contains($c, 'FACTURA')) return 'factura';
        if (str_contains($c, 'BOLETA')) return 'boleta';
        if (str_contains($c, 'TICKET') || str_contains($c, 'NOTA')) return 'nota_venta';
        return 'boleta';
    }

    /** Parseo de importes tolerante (símbolos, miles con coma, decimal europeo). */
    private function amount(string $v): float
    {
        $v = trim($v);
        if ($v === '' || $v === '-') return 0.0;
        $v = preg_replace('/[^0-9,.\-]/', '', $v);
        if ($v === '' || $v === '-') return 0.0;
        if (strpos($v, ',') !== false && strpos($v, '.') !== false) {
            $v = str_replace(',', '', $v);            // "1,234.56"
        } elseif (strpos($v, ',') !== false) {
            $v = str_replace(',', '.', $v);           // "1,80"
        }
        return (float) $v;
    }

    private function parseTimestamp(string $raw): string
    {
        $raw = trim($raw);
        if ($raw === '') return $this->nowStr();
        // Fast path SIN Carbon (99% de las filas: 'YYYY-MM-DD[ HH:MM[:SS]]').
        // Carbon::parse por cada una de 36k+ filas era el cuello de botella.
        if (preg_match('/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/', $raw, $m)) {
            return sprintf('%s-%s-%s %02d:%02d:%02d', $m[1], $m[2], $m[3], (int) ($m[4] ?? 0), (int) ($m[5] ?? 0), (int) ($m[6] ?? 0));
        }
        if (preg_match('#^(\d{1,2})/(\d{1,2})/(\d{4})(.*)$#', $raw, $m)) {
            try {
                return \Carbon\Carbon::parse(sprintf('%04d-%02d-%02d%s', $m[3], $m[2], $m[1], $m[4]))->toDateTimeString();
            } catch (\Throwable $e) {
                // sigue abajo
            }
        }
        try {
            return \Carbon\Carbon::parse($raw)->toDateTimeString();
        } catch (\Throwable $e) {
            return $this->nowStr();
        }
    }

    private ?string $nowStr = null;

    /** now() como string, cacheado: evita instanciar Carbon decenas de miles de veces. */
    private function nowStr(): string
    {
        return $this->nowStr ??= now()->toDateTimeString();
    }

    private function normalizePayment(string $raw): string
    {
        $p = strtolower(trim($raw));
        if ($p === '') return 'efectivo';
        if (str_contains($p, 'efect') || str_contains($p, 'cash') || str_contains($p, 'contado')) return 'efectivo';
        if (str_contains($p, 'yape')) return 'yape';
        if (str_contains($p, 'plin')) return 'plin';
        if (str_contains($p, 'tarj') || str_contains($p, 'visa') || str_contains($p, 'card') || str_contains($p, 'master') || str_contains($p, 'pos')) return 'tarjeta';
        if (str_contains($p, 'transf') || str_contains($p, 'depos') || str_contains($p, 'bcp') || str_contains($p, 'interban')) return 'transferencia';
        if (str_contains($p, 'credit')) return 'credito';
        return $p;
    }

    /**
     * Usuario válido para asociar las ventas. sales.user_id es nullable y tiene
     * FK a users, así que nunca se debe insertar un id inexistente.
     */
    private function resolveUserId(Request $request, int $companyId): ?int
    {
        foreach ([$request->attributes->get('oauth_user_id'), optional($request->user())->id] as $candidate) {
            $candidate = (int) $candidate;
            if ($candidate > 0 && DB::table('users')->where('id', $candidate)->exists()) {
                return $candidate;
            }
        }
        $q = DB::table('users');
        if (Schema::hasColumn('users', 'company_id')) {
            $q->where('company_id', $companyId);
        }
        $fallback = $q->orderBy('id')->value('id');
        return $fallback ? (int) $fallback : null;
    }
}
