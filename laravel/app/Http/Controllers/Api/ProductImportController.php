<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * ProductImportController
 * POST /products/import  — acepta .csv o .xlsx, inserta productos en lote.
 *
 * Columnas reconocidas (primer fila = cabeceras, mayúsculas/minúsculas ignoradas):
 *   nombre, principio_activo, registro_sanitario, concentracion, forma_farmaceutica,
 *   lote, vencimiento, stock, stock_minimo, costo, precio, codigo_barras,
 *   condicion_venta, igv, ubicacion, fabricante, proveedor_id
 *
 * Mínimo requerido: nombre + registro_sanitario + precio
 */
class ProductImportController extends Controller
{
    // ── Alias de columnas (minúsculas, sin tildes) ────────────────────────────
    // Incluye el formato "catálogo unificado" (Codigo, ID Producto, Producto,
    // Laboratorio, Categoria, ..., Lote, F. Vencimiento Lote, Stock Lote /
    // Reporte, Stock Total Producto, ...) — mismas filas repetidas por
    // "ID Producto" cuando un producto tiene varios lotes.
    private array $columnAliases = [
        'external_id'         => ['id producto','id_producto','producto id'],
        'name'                => ['nombre','nombre comercial','name','producto','medicamento'],
        'chemical_compound'   => ['principio activo','principio_activo','p. activo','p activo','active','compuesto quimico','compuesto químico','chemical_compound','dci','generic_name','nombre generico','nombre genérico'],
        'sanitary_registry'   => ['registro sanitario','registro_sanitario','codigo registro sanitario','código registro sanitario','rs','sanitary_registry','registro','r. sanitario','r sanitario'],
        'digemid_code'        => ['codigo digemid','código digemid','digemid','codigo_digemid','c. digemid','c digemid'],
        'therapeutic_group'   => ['categoria terapeutica','categoría terapéutica','grupo terapeutico','grupo terapéutico','therapeutic_group','patologia / categoria terapeutica','patologia','patologia/categoria terapeutica'],
        'category'            => ['categoria','categoría','category'],
        'concentration'       => ['concentracion','concentración','concentration'],
        'pharmaceutical_form' => ['forma farmaceutica','forma farmacéutica','pharmaceutical_form','forma'],
        'lot'                 => ['lote','lot','numero lote','número lote','lote inicial','batch'],
        'expiry'              => ['vencimiento','f. vencimiento','f vencimiento','fecha de vencimiento','expiry','fecha vencimiento','vence','fecha_vencimiento','expiry_date','f. vencimiento lote','f vencimiento lote'],
        // Stock POR LOTE (esta fila) vs stock TOTAL del producto (suma que
        // trae el sistema origen) — deben ir a campos separados: el total
        // se usa como respaldo cuando el producto no trae lotes, y el de
        // lote alimenta cada fila de product_lots.
        'lot_stock'           => ['stock lote','stock lote / reporte','stock lote/reporte','stock lote reporte'],
        'stock'               => ['stock','stock inicial','cantidad','qty','unidades','stock total producto','stock total'],
        'min_stock'           => ['stock minimo','stock mínimo','stock min','min_stock','minimo','mínimo','stock_min','stock min.'],
        'cost'                => ['costo','cost','precio costo','costo unitario','costo.unit','costo unit'],
        'price'               => ['precio','pventa 1','pventa1','p venta 1','precio venta 1','price','precio venta','pvp','precio de venta','precio_venta'],
        'barcode'             => ['codigo','código','codigo barras','código barras','barcode','ean','ean13','codigo_barras'],
        'location'            => ['ubicacion','ubicación','location','anaquel'],
        'condition_sale'      => ['requiere receta','condicion venta','condición de venta','condicion_venta','venta','receta','con_receta','requiere receta base','v. con receta'],
        'igv_condition'       => ['igv','igv_condition','afectacion igv','afectación igv','condicion igv','tipo igv'],
        'manufacturer'        => ['fabricante','laboratorio','manufacturer'],
        'health_notes'        => ['para que sirve','para qué sirve','descripcion','descripción','indicaciones'],
        'provider_id'         => ['proveedor_id','proveedor','provider_id'],
    ];

    public function import(Request $request)
    {
        if (!$request->hasFile('file')) {
            return response()->json(['message' => 'No se envió ningún archivo.'], 422);
        }

        $request->validate(['file' => 'file|max:51200']); // 50 MB

        $file = $request->file('file');
        $ext  = strtolower($file->getClientOriginalExtension());

        if (!in_array($ext, ['csv', 'xlsx', 'xls'])) {
            return response()->json(['message' => 'Formato no soportado. Usa .csv o .xlsx'], 422);
        }

        try {
            $rows = $ext === 'csv'
                ? $this->parseCsv($file->getPathname())
                : $this->parseXlsx($file->getPathname());
        } catch (\Exception $e) {
            return response()->json(['message' => 'Error al leer el archivo: ' . $e->getMessage()], 422);
        }

        if (count($rows) < 2) {
            return response()->json(['message' => 'El archivo está vacío o solo tiene cabeceras.'], 422);
        }

        // Mapear cabeceras
        $headers  = array_shift($rows);
        $colIndex = $this->mapHeaders($headers);

        // El catálogo unificado trae UNA FILA POR LOTE — el mismo producto
        // (mismo "ID Producto") se repite tantas veces como lotes tenga
        // (ver filas 91-92 del ejemplo real: mismo producto, dos lotes).
        // Se agrupan antes de insertar para crear UN producto con VARIOS
        // registros en product_lots, en vez de duplicar el producto por
        // cada fila — que era el bug que pedía corregir el usuario.
        $groups = [];
        $groupOrder = [];
        foreach ($rows as $rowNum => $row) {
            $lineNum = $rowNum + 2;
            if ($this->isEmptyRow($row)) continue;

            $data = $this->extractRow($row, $colIndex);
            if (empty($data['name'])) {
                $groups['__error__' . $lineNum] = ['error_only' => true, 'line' => $lineNum, 'name' => '(sin nombre)', 'error' => 'El campo "Nombre" es obligatorio.'];
                $groupOrder[] = '__error__' . $lineNum;
                continue;
            }

            $key = $this->productGroupKey($data);
            if (!isset($groups[$key])) {
                $groups[$key] = ['error_only' => false, 'header' => $data, 'lines' => [], 'lots' => []];
                $groupOrder[] = $key;
            }
            $groups[$key]['lines'][] = $lineNum;
            $groups[$key]['lots'][] = $data;
        }

        $imported = 0;
        $errors   = [];

        foreach ($groupOrder as $key) {
            $group = $groups[$key];
            if ($group['error_only']) {
                $errors[] = ['row' => $group['line'], 'name' => $group['name'], 'error' => $group['error']];
                continue;
            }
            try {
                $this->upsertProductWithLots($group['header'], $group['lots']);
                $imported++;
            } catch (\Exception $e) {
                $errors[] = ['row' => $group['lines'][0], 'name' => $group['header']['name'], 'error' => $e->getMessage()];
            }
        }

        return response()->json([
            'total'    => count($rows),
            'total_products' => count($groupOrder) - count(array_filter($groups, fn ($g) => $g['error_only'])),
            'imported' => $imported,
            'skipped'  => count($errors),
            'errors'   => array_slice($errors, 0, 50), // máx 50 errores en respuesta
        ]);
    }

    /**
     * Clave para agrupar filas del mismo producto: prioriza el ID del
     * sistema origen (único y estable entre lotes de un mismo producto),
     * luego código DIGEMID, luego código de barras, y como último recurso
     * el nombre normalizado (para catálogos sin ningún identificador).
     */
    private function productGroupKey(array $data): string
    {
        if (!empty($data['external_id'])) return 'ext:' . $data['external_id'];
        if (!empty($data['digemid_code'])) return 'dig:' . $this->normalize($data['digemid_code']);
        if (!empty($data['barcode'])) return 'bar:' . $this->normalize($data['barcode']);
        return 'name:' . $this->normalize($data['name']);
    }

    // Borra TODOS los productos (y sus lotes) de la compañía activa, para
    // volver a importar el catálogo desde cero. Igual que el "clear-all" de
    // ventas: exige escribir una frase de confirmación exacta porque es
    // irreversible y borra TODO el catálogo, no solo lo importado.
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
            $productIds = DB::table('products')->where('company_id', $companyId)->pluck('id');
            $lotsDeleted = 0;
            foreach ($productIds->chunk(500) as $chunk) {
                $lotsDeleted += DB::table('product_lots')->whereIn('product_id', $chunk)->delete();
            }
            $productsDeleted = DB::table('products')->where('company_id', $companyId)->delete();
            return ['products' => $productsDeleted, 'lots' => $lotsDeleted];
        });

        return response()->json([
            'message' => 'Productos eliminados.',
            'products_deleted' => $deleted['products'],
            'lots_deleted' => $deleted['lots'],
        ]);
    }

    // ── Descarga la plantilla CSV ────────────────────────────────────────────
    public function template()
    {
        // Plantilla "catálogo unificado" — el mismo formato que el export
        // real con lotes/precios/DIGEMID. Obligatorio: Producto (nombre).
        // "ID Producto" es opcional pero MUY recomendado: si dos filas
        // comparten el mismo "ID Producto" se tratan como el MISMO
        // producto con dos lotes distintos, en vez de crear un duplicado.
        $headers = [
            'Codigo','ID Producto','Producto','Laboratorio','Categoria','P. Activo',
            'Patologia / Categoria Terapeutica','C. Digemid','R. Sanitario','Lote',
            'F. Vencimiento Lote','Ubicacion','Stock Lote / Reporte','Stock Total Producto',
            'Stock Min.','Costo.Unit','Pventa 1','Requiere Receta Base','Para que Sirve',
        ];

        // Codigo,ID Producto,Producto,Laboratorio,Categoria,P. Activo,Patologia,C. Digemid,R. Sanitario,Lote,F. Vencimiento Lote,Ubicacion,Stock Lote,Stock Total,Stock Min.,Costo.Unit,Pventa 1,Requiere Receta,Para que Sirve
        // Mismo "ID Producto" (18883) en ambas filas = mismo producto, dos lotes distintos.
        $csv = "\xEF\xBB\xBF" . implode(',', $headers) . "\n"
            . implode(',', ['7750304011389','18883','FRUTENZIMA FORTE 80 MG','ABBOT','MEDICAMENTOS','MAGALDRATO SIMETICONA','DIGESTIVO','-','EN-08272','21160114','2026-12-26','M-A4','0','36','5','1.00','1.8','NO','-']) . "\n"
            . implode(',', ['7750304011389','18883','FRUTENZIMA FORTE 80 MG','ABBOT','MEDICAMENTOS','MAGALDRATO SIMETICONA','DIGESTIVO','-','EN-08272','21176395','2027-04-30','M-A4','36','36','5','1.00','1.8','NO','-']) . "\n";

        return response($csv, 200, [
            'Content-Type'        => 'text/csv; charset=utf-8',
            'Content-Disposition' => 'attachment; filename="plantilla_productos_catalogo_unificado.csv"',
        ]);
    }

    // ── Parser CSV ───────────────────────────────────────────────────────────
    private function parseCsv(string $path): array
    {
        $rows = [];
        $handle = fopen($path, 'r');
        if (!$handle) throw new \Exception('No se pudo abrir el archivo CSV.');

        // Detectar y saltar BOM UTF-8 si existe
        $bom = fread($handle, 3);
        if ($bom !== "\xEF\xBB\xBF") rewind($handle);

        // Detectar delimitador (coma o punto y coma)
        $firstLine = fgets($handle);
        rewind($handle);
        if ($bom !== "\xEF\xBB\xBF") rewind($handle);
        else fread($handle, 3); // saltar BOM de nuevo
        $delimiter = substr_count($firstLine, ';') > substr_count($firstLine, ',') ? ';' : ',';

        while (($row = fgetcsv($handle, 0, $delimiter)) !== false) {
            $rows[] = array_map('trim', $row);
        }
        fclose($handle);
        return $rows;
    }

    // ── Parser XLSX (ZipArchive + SimpleXML, sin dependencias externas) ───────
    private function parseXlsx(string $path): array
    {
        if (!class_exists('ZipArchive')) {
            throw new \Exception('El servidor no tiene ZipArchive. Por favor usa formato .csv.');
        }

        $zip = new \ZipArchive();
        if ($zip->open($path) !== true) {
            throw new \Exception('No se pudo abrir el archivo XLSX.');
        }

        // Leer strings compartidos
        $sharedStrings = [];
        $ssXml = $zip->getFromName('xl/sharedStrings.xml');
        if ($ssXml) {
            $ss = @simplexml_load_string($ssXml);
            if ($ss) {
                foreach ($ss->si as $si) {
                    // Un <si> puede tener <t> directa o varios <r><t>
                    $text = '';
                    if (isset($si->t)) {
                        $text = (string) $si->t;
                    } elseif (isset($si->r)) {
                        foreach ($si->r as $r) {
                            $text .= (string) $r->t;
                        }
                    }
                    $sharedStrings[] = $text;
                }
            }
        }

        // Encontrar la primera hoja
        $sheetPath = 'xl/worksheets/sheet1.xml';
        $wbXml = $zip->getFromName('xl/workbook.xml');
        if ($wbXml) {
            $wb = @simplexml_load_string($wbXml);
            if ($wb) {
                $wb->registerXPathNamespace('ns', 'http://schemas.openxmlformats.org/spreadsheetml/2006/main');
                $relsXml = $zip->getFromName('xl/_rels/workbook.xml.rels');
                $rels = [];
                if ($relsXml) {
                    $relsDoc = @simplexml_load_string($relsXml);
                    if ($relsDoc) {
                        foreach ($relsDoc->Relationship as $rel) {
                            $rels[(string) $rel['Id']] = 'xl/' . ltrim((string) $rel['Target'], '/');
                        }
                    }
                }
                $sheets = $wb->xpath('//ns:sheet') ?: $wb->xpath('//*[local-name()="sheet"]') ?: [];
                if (!empty($sheets)) {
                    $rId = (string) ($sheets[0]['r:id'] ?? $sheets[0]->attributes('http://schemas.openxmlformats.org/officeDocument/2006/relationships')['id'] ?? '');
                    if ($rId && isset($rels[$rId])) {
                        $sheetPath = $rels[$rId];
                    }
                }
            }
        }

        $sheetXml = $zip->getFromName($sheetPath);
        $zip->close();

        if (!$sheetXml) {
            throw new \Exception('No se encontró la hoja de cálculo en el archivo XLSX.');
        }

        $sheet = @simplexml_load_string($sheetXml);
        if (!$sheet) {
            throw new \Exception('Error al parsear el archivo XLSX.');
        }

        $rows = [];
        $maxCol = 0;

        // Primera pasada: determinar número de columnas
        foreach (($sheet->sheetData->row ?? []) as $xmlRow) {
            foreach (($xmlRow->c ?? []) as $cell) {
                $col = $this->colLetterToIndex((string) $cell['r']);
                if ($col > $maxCol) $maxCol = $col;
            }
        }

        foreach (($sheet->sheetData->row ?? []) as $xmlRow) {
            $row = array_fill(0, $maxCol + 1, '');
            foreach (($xmlRow->c ?? []) as $cell) {
                $colIdx = $this->colLetterToIndex((string) $cell['r']);
                $type   = (string) ($cell['t'] ?? '');
                $val    = (string) ($cell->v ?? '');

                if ($type === 's') {
                    // Shared string
                    $val = $sharedStrings[(int) $val] ?? '';
                } elseif ($type === 'inlineStr') {
                    $val = (string) ($cell->is->t ?? '');
                } elseif ($type === 'b') {
                    $val = $val === '1' ? 'SI' : 'NO';
                }
                // Para fechas (type='n' con estilo de fecha) dejamos el número serial — el usuario debe poner YYYY-MM-DD en el CSV de cualquier forma
                $row[$colIdx] = trim($val);
            }
            $rows[] = $row;
        }

        return $rows;
    }

    /** Convierte referencia de celda (A1, B3, AA2) al índice de columna 0-based */
    private function colLetterToIndex(string $ref): int
    {
        preg_match('/^([A-Z]+)/i', $ref, $m);
        $letters = strtoupper($m[1] ?? 'A');
        $index = 0;
        foreach (str_split($letters) as $char) {
            $index = $index * 26 + (ord($char) - ord('A') + 1);
        }
        return $index - 1;
    }

    // ── Mapeo de cabeceras ────────────────────────────────────────────────────
    private function mapHeaders(array $headers): array
    {
        $map = [];
        foreach ($headers as $i => $header) {
            $normalized = $this->normalize($header);
            foreach ($this->columnAliases as $field => $aliases) {
                foreach ($aliases as $alias) {
                    if ($this->normalize($alias) === $normalized) {
                        $map[$field] = $i;
                        break 2;
                    }
                }
            }
        }
        return $map;
    }

    private function normalize(string $s): string
    {
        $s = mb_strtolower(trim($s));
        // Quitar tildes — usa Normalizer si está disponible, si no transliteración básica
        if (class_exists('Normalizer')) {
            $s = preg_replace('/[\x{0300}-\x{036f}]/u', '', \Normalizer::normalize($s, \Normalizer::FORM_D) ?: $s);
        } else {
            $s = str_replace(
                ['á','é','í','ó','ú','ü','ñ','à','è','ì','ò','ù'],
                ['a','e','i','o','u','u','n','a','e','i','o','u'],
                $s
            );
        }
        return preg_replace('/\s+/', ' ', $s);
    }

    // ── Extrae un row según el mapa de columnas ──────────────────────────────
    private function extractRow(array $row, array $colIndex): array
    {
        // En estas plantillas los valores vacíos suelen venir como "-" o
        // "P. SIN Lote"/"Sin lote" — se tratan como vacío.
        $get = function (string $field) use ($row, $colIndex): string {
            if (!isset($colIndex[$field])) return '';
            $v = trim((string) ($row[$colIndex[$field]] ?? ''));
            if ($v === '-' || $v === '--') return '';
            return $v;
        };
        $lotRaw = $get('lot');
        if (stripos($lotRaw, 'sin lote') !== false) $lotRaw = '';

        $lotStockRaw = $get('lot_stock');

        return [
            'external_id'         => $get('external_id'),
            'name'                => $get('name'),
            'chemical_compound'   => $get('chemical_compound'),
            'sanitary_registry'   => $get('sanitary_registry'),
            'digemid_code'        => $get('digemid_code'),
            'therapeutic_group'   => $get('therapeutic_group'),
            'category'            => $get('category'),
            'concentration'       => $get('concentration'),
            'pharmaceutical_form' => $get('pharmaceutical_form'),
            'lot'                 => $lotRaw,
            'expiry'              => $this->parseDate($get('expiry')),
            // 'stock' = stock TOTAL del producto (respaldo cuando no hay
            // lotes); 'lot_stock' = stock de ESTA fila/lote específico.
            'stock'               => (int) $get('stock'),
            'lot_stock'           => $lotStockRaw !== '' ? (int) $lotStockRaw : null,
            'min_stock'           => (int) $get('min_stock'),
            'cost'                => (float) str_replace(',', '.', $get('cost')),
            'price'               => (float) str_replace(',', '.', $get('price')),
            'barcode'             => $get('barcode'),
            'location'            => $get('location'),
            'condition_sale'      => $get('condition_sale'),
            'igv_condition'       => $get('igv_condition') ?: 'gravado',
            'manufacturer'        => $get('manufacturer'),
            'health_notes'        => $get('health_notes'),
            'provider_id'         => ($get('provider_id') !== '') ? (int) $get('provider_id') : null,
        ];
    }

    private function parseDate(string $val): ?string
    {
        if (!$val) return null;
        // Intentar DD/MM/YYYY → YYYY-MM-DD
        if (preg_match('/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/', $val, $m)) {
            return sprintf('%04d-%02d-%02d', $m[3], $m[2], $m[1]);
        }
        // Intentar YYYY-MM-DD (ya correcto)
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $val)) return $val;
        // Número serial Excel (días desde 1900-01-01)
        if (is_numeric($val) && (int)$val > 30000 && (int)$val < 100000) {
            $ts = mktime(0, 0, 0, 1, 1, 1900) + ((int)$val - 2) * 86400;
            return date('Y-m-d', $ts);
        }
        return null;
    }

    private function isEmptyRow(array $row): bool
    {
        return empty(array_filter($row, fn($v) => trim((string)$v) !== ''));
    }

    /**
     * Crea o actualiza UN producto y TODOS sus lotes de una sola vez.
     * $header = datos a nivel de producto (de la primera fila del grupo).
     * $lots   = todas las filas del grupo (una por lote, o una sola fila
     *           sin lote real si el producto no trae lotes).
     */
    private function upsertProductWithLots(array $header, array $lots): void
    {
        DB::transaction(function () use ($header, $lots) {
            $sale = 'venta_libre';
            $prescriptionRequired = false;
            $condSale = strtolower(trim($header['condition_sale'] ?? ''));
            if ($condSale && (str_contains($condSale, 'receta') || $condSale === '1' || $condSale === 'si' || $condSale === 'sí')) {
                $sale = 'receta';
                $prescriptionRequired = true;
            }

            $igvCondition = strtolower(trim($header['igv_condition'] ?? 'gravado'));
            if (!in_array($igvCondition, ['gravado', 'inafecto', 'exonerado'])) {
                $igvCondition = 'gravado';
            }

            $tenant = app()->has('tenant') ? app('tenant') : null;
            $companyId = ($tenant && isset($tenant->id)) ? $tenant->id : null;

            // Filas con lote real (no "P. SIN Lote"): estas alimentan
            // product_lots. Si ninguna trae lote, el producto se queda con
            // stock propio (Stock Total Producto) sin registros en lotes.
            $realLots = array_values(array_filter($lots, fn ($l) => !empty($l['lot'])));
            $earliestExpiry = null;
            foreach ($realLots as $l) {
                if ($l['expiry'] && ($earliestExpiry === null || $l['expiry'] < $earliestExpiry)) {
                    $earliestExpiry = $l['expiry'];
                }
            }

            $row = [
                'name'                  => $header['name'],
                'active'                => $header['chemical_compound'] ?: null,
                'generic_name'          => $header['chemical_compound'] ?: null,
                'chemical_compound'     => $header['chemical_compound'] ?: null,
                'rs'                    => $header['sanitary_registry'] ?: null,
                'sanitary_registry'     => $header['sanitary_registry'] ?: null,
                'concentration'         => $header['concentration'] ?: null,
                'pharmaceutical_form'   => $header['pharmaceutical_form'] ?: null,
                'barcode'               => $header['barcode'] ?: null,
                'lot'                   => $realLots[0]['lot'] ?? null,
                'batch_code'            => $realLots[0]['lot'] ?? null,
                'expiry'                => $earliestExpiry ?: ($header['expiry'] ?: null),
                'min_stock'             => $header['min_stock'],
                'cost'                  => $header['cost'],
                'price'                 => $header['price'],
                'location'              => $header['location'] ?: null,
                'condition_sale'        => $condSale ?: null,
                'sale'                  => $sale,
                'prescription_required' => $prescriptionRequired,
                'igv_condition'         => $igvCondition,
                'manufacturer'          => $header['manufacturer'] ?: null,
                'provider_id'           => $header['provider_id'] ?: null,
                'registry_status'       => 'vigente',
                'status'                => 'ok',
                'fefo'                  => true,
                'controlled'            => false,
                'cold_chain'            => false,
                'digemid_alert'         => false,
                'updated_at'            => now(),
            ];

            if (!empty($header['digemid_code']) && Schema::hasColumn('products', 'digemid_code')) {
                $row['digemid_code'] = $header['digemid_code'];
            }
            if (!empty($header['therapeutic_group']) && Schema::hasColumn('products', 'therapeutic_group')) {
                $row['therapeutic_group'] = $header['therapeutic_group'];
            }
            if (!empty($header['health_notes']) && Schema::hasColumn('products', 'health_notes')) {
                $row['health_notes'] = $header['health_notes'];
            }
            if (!empty($header['category']) && Schema::hasColumn('products', 'category_id')) {
                $row['category_id'] = $this->resolveCategoryId($header['category'], $companyId);
            }
            // Principio Activo y Patología como catálogos normalizados: además del
            // texto (chemical_compound / therapeutic_group) se resuelve/crea la
            // fila de catálogo y se guarda el FK (fuente de verdad).
            if (!empty($header['chemical_compound']) && Schema::hasColumn('products', 'principio_activo_id')) {
                $row['principio_activo_id'] = $this->resolveCatalogId('principios_activos', $header['chemical_compound'], $companyId);
            }
            if (!empty($header['therapeutic_group']) && Schema::hasColumn('products', 'patologia_id')) {
                $row['patologia_id'] = $this->resolveCatalogId('patologias', $header['therapeutic_group'], $companyId);
            }
            if ($companyId && Schema::hasColumn('products', 'company_id')) {
                $row['company_id'] = $companyId;
            }

            // FIX principal de este import: buscar si el producto YA EXISTE
            // (mismo código DIGEMID o mismo código de barras, en esta
            // compañía) para actualizarlo en vez de crear un duplicado —
            // así reimportar el mismo catálogo actualiza precios/stock/lotes
            // sin llenar el catálogo de productos repetidos.
            $existingId = $this->findExistingProductId($header, $companyId);

            if ($existingId) {
                DB::table('products')->where('id', $existingId)->update($row);
                $id = $existingId;
            } else {
                $row['created_at'] = now();
                $id = DB::table('products')->insertGetId($row);
                if (Schema::hasColumn('products', 'code')) {
                    DB::table('products')->where('id', $id)->update([
                        'code' => str_pad((string) $id, 12, '0', STR_PAD_LEFT),
                    ]);
                }
            }

            // Upsert de lotes: uno por cada fila con lote real. Usa el
            // constraint único (product_id, lot) — si el lote ya existe se
            // actualiza (stock, vencimiento, costo, precio); si no, se crea.
            if (Schema::hasTable('product_lots')) {
                foreach ($realLots as $lotData) {
                    $lotRow = [
                        'product_id'     => $id,
                        'quality_status' => 'aprobado',
                        'updated_at'     => now(),
                    ];
                    if (Schema::hasColumn('product_lots', 'lot'))           $lotRow['lot']           = $lotData['lot'];
                    if (Schema::hasColumn('product_lots', 'lot_number'))    $lotRow['lot_number']    = $lotData['lot'];
                    if (Schema::hasColumn('product_lots', 'batch_code'))    $lotRow['batch_code']    = $lotData['lot'];
                    if (Schema::hasColumn('product_lots', 'expiry'))        $lotRow['expiry']        = $lotData['expiry'];
                    if (Schema::hasColumn('product_lots', 'expiry_date'))   $lotRow['expiry_date']   = $lotData['expiry'];
                    $lotQty = $lotData['lot_stock'] ?? $lotData['stock'] ?? 0;
                    if (Schema::hasColumn('product_lots', 'qty_available')) $lotRow['qty_available'] = $lotQty;
                    if (Schema::hasColumn('product_lots', 'qty'))           $lotRow['qty']           = $lotQty;
                    if (Schema::hasColumn('product_lots', 'stock'))         $lotRow['stock']         = $lotQty;
                    if (Schema::hasColumn('product_lots', 'cost'))          $lotRow['cost']          = $lotData['cost'];
                    if (Schema::hasColumn('product_lots', 'price'))         $lotRow['price']         = $lotData['price'];
                    if (Schema::hasColumn('product_lots', 'location'))      $lotRow['location']      = $lotData['location'];
                    if ($companyId && Schema::hasColumn('product_lots', 'company_id')) $lotRow['company_id'] = $companyId;

                    $existingLot = DB::table('product_lots')->where('product_id', $id)->where('lot', $lotData['lot'])->first();
                    if ($existingLot) {
                        DB::table('product_lots')->where('id', $existingLot->id)->update($lotRow);
                    } else {
                        $lotRow['created_at'] = now();
                        DB::table('product_lots')->insert($lotRow);
                    }
                }
            }

            // Stock final: suma de lotes si el producto tiene lotes reales;
            // si no, el "Stock Total Producto" que trae la fila directamente
            // (producto sin manejo de lotes, ej. bazar/material médico).
            if (count($realLots) > 0 && Schema::hasTable('product_lots')) {
                $qtyCol = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available' : 'stock';
                $total = (int) DB::table('product_lots')
                    ->where('product_id', $id)
                    ->where(function ($q) {
                        $q->whereNull('quality_status')->orWhere('quality_status', 'aprobado');
                    })
                    ->sum($qtyCol);
                DB::table('products')->where('id', $id)->update(['stock' => $total, 'updated_at' => now()]);
            } else {
                DB::table('products')->where('id', $id)->update(['stock' => $header['stock'], 'updated_at' => now()]);
            }
        });
    }

    private function findExistingProductId(array $header, ?int $companyId)
    {
        $q = DB::table('products');
        if ($companyId && Schema::hasColumn('products', 'company_id')) {
            $q->where('company_id', $companyId);
        }
        if (!empty($header['digemid_code'])) {
            $existing = (clone $q)->whereRaw('lower(coalesce(digemid_code,\'\')) = ?', [strtolower($header['digemid_code'])])->first();
            if ($existing) return $existing->id;
        }
        if (!empty($header['barcode'])) {
            $existing = (clone $q)->whereRaw('lower(coalesce(barcode,\'\')) = ?', [strtolower($header['barcode'])])->first();
            if ($existing) return $existing->id;
        }
        return null;
    }

    private function resolveCategoryId(string $name, ?int $companyId): ?int
    {
        if (!Schema::hasTable('categories')) return null;
        $name = trim($name);
        if ($name === '') return null;

        $q = DB::table('categories')->whereRaw('lower(name) = ?', [strtolower($name)]);
        if ($companyId && Schema::hasColumn('categories', 'company_id')) {
            $q->where('company_id', $companyId);
        }
        $existing = $q->first();
        if ($existing) return $existing->id;

        $insert = ['name' => $name, 'created_at' => now(), 'updated_at' => now()];
        if ($companyId && Schema::hasColumn('categories', 'company_id')) {
            $insert['company_id'] = $companyId;
        }
        return DB::table('categories')->insertGetId($insert);
    }

    /**
     * Resuelve (o crea) una fila de un catálogo tenant-scoped simple
     * (principios_activos / patologias) por nombre, y devuelve su id.
     * Mismo contrato que resolveCategoryId pero reutilizable por tabla.
     */
    private function resolveCatalogId(string $table, string $name, ?int $companyId): ?int
    {
        if (!Schema::hasTable($table)) return null;
        $name = trim($name);
        if ($name === '') return null;

        $q = DB::table($table)->whereRaw('lower(name) = ?', [strtolower($name)]);
        if ($companyId && Schema::hasColumn($table, 'company_id')) {
            $q->where('company_id', $companyId);
        }
        $existing = $q->first();
        if ($existing) return $existing->id;

        $insert = ['name' => $name, 'created_at' => now(), 'updated_at' => now()];
        if ($companyId && Schema::hasColumn($table, 'company_id')) {
            $insert['company_id'] = $companyId;
        }
        return DB::table($table)->insertGetId($insert);
    }
}
