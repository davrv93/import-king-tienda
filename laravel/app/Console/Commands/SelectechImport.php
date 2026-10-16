<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

/**
 * selectech:import — Importa la data migrada de Selectech (Botica Lima) DEJANDO
 * TODO ENLAZADO: proveedor, categoría, principio activo, patología, producto,
 * lote, cliente, venta (=comprobante), líneas de venta, notas de crédito, y los
 * XML/CDR firmados.
 *
 * Enlaces que garantiza:
 *   cliente ──< venta >── sale_item ──> producto ──> lote
 *   venta ──> xml_path (XML firmado en MinIO) + cdr (respuesta SUNAT)
 *   nota_credito ──> venta/boleta de referencia
 *
 * Lee de storage/app/selectech_import/. Idempotente: hace upsert por claves
 * naturales; --fresh limpia primero los datos de la empresa.
 *
 * NO envía nada a SUNAT: solo inserta en BD y adjunta los XML/CDR ya emitidos.
 */
class SelectechImport extends Command
{
    protected $signature = 'selectech:import
        {--company=1 : company_id destino}
        {--path= : carpeta de staging (default storage/app/selectech_import)}
        {--fresh : limpia los datos importados de la empresa antes de cargar}';

    protected $description = 'Importa la data de Selectech (Botica Lima) con todo enlazado';

    private int $companyId;
    private string $ruc = '20612655392';
    private string $base;
    private int $prodDescontinuados = 0;

    public function handle(): int
    {
        $this->companyId = (int) $this->option('company');
        $this->base = rtrim($this->option('path') ?: storage_path('app/selectech_import'), '/');

        if (!is_dir($this->base)) {
            $this->error("No existe la carpeta de staging: {$this->base}");
            return 1;
        }
        $this->info("Importando a company_id={$this->companyId} desde {$this->base}");

        if ($this->option('fresh')) {
            $this->limpiar();
        }

        $cats  = $this->fase2Categorias();
        $this->fase1Proveedores();
        [$byCodigo, $bySelId] = $this->fase3Productos($cats);
        $this->fase3bLotes($bySelId);
        $byDoc = $this->fase4Clientes();
        $this->fase5Ventas($byCodigo, $byDoc);
        $this->fase6NotasCredito($byDoc);
        $this->fase7Numeracion();

        $this->newLine();
        $this->info('✅ Importación completa.');
        $this->resumen();
        return 0;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Utilidades
    // ─────────────────────────────────────────────────────────────────────────
    private function readCsv(string $file): array
    {
        $path = $this->base . '/' . $file;
        if (!is_file($path)) { $this->warn("  (falta $file, se omite)"); return []; }
        $rows = [];
        if (($h = fopen($path, 'r')) === false) return [];
        $header = null;
        while (($line = fgets($h)) !== false) {
            $line = rtrim($line, "\r\n");
            if ($line === '') continue;
            $cells = str_getcsv($line, ';');
            if ($header === null) {
                $cells[0] = preg_replace('/^\xEF\xBB\xBF/', '', $cells[0]); // BOM
                $header = array_map(fn ($c) => trim($c), $cells);
                continue;
            }
            $row = [];
            foreach ($header as $i => $col) { $row[$col] = $cells[$i] ?? ''; }
            $rows[] = $row;
        }
        fclose($h);
        return $rows;
    }

    private function num($v): float { $v = str_replace([' ', ','], ['', '.'], (string) $v); return is_numeric($v) ? (float) $v : 0.0; }

    private function fecha($v): ?string
    {
        $v = trim((string) $v);
        if ($v === '' || $v === '0000-00-00') return null;
        try { return \Illuminate\Support\Carbon::parse($v)->toDateTimeString(); } catch (\Throwable $e) { return null; }
    }

    // ─────────────────────────────────────────────────────────────────────────
    private function limpiar(): void
    {
        $this->warn('  --fresh: limpiando datos de la empresa…');
        $c = $this->companyId;
        DB::table('sale_items')->whereIn('sale_id', DB::table('sales')->where('company_id', $c)->pluck('id'))->delete();
        DB::table('sales')->where('company_id', $c)->delete();
        if (Schema::hasTable('sale_credit_notes')) DB::table('sale_credit_notes')->where('company_id', $c)->delete();
        DB::table('product_lots')->whereIn('product_id', DB::table('products')->where('company_id', $c)->pluck('id'))->delete();
        DB::table('products')->where('company_id', $c)->delete();
        DB::table('customers')->where('company_id', $c)->delete();
        DB::table('providers')->where('company_id', $c)->delete();
        DB::table('principios_activos')->where('company_id', $c)->delete();
        DB::table('patologias')->where('company_id', $c)->delete();
        // categorias: solo las de la empresa
        DB::table('categories')->where('company_id', $c)->delete();
    }

    // ── Fase 1: Proveedores ───────────────────────────────────────────────────
    private function fase1Proveedores(): void
    {
        $rows = $this->readCsv('distribuidoras_boticalima.csv');
        $n = 0;
        foreach ($rows as $r) {
            $ruc = trim($r['ruc'] ?? '');
            $name = trim($r['razon_social'] ?? '');
            if ($name === '' && $ruc === '') continue;
            $q = DB::table('providers')->where('company_id', $this->companyId);
            $ruc !== '' ? $q->where('ruc', $ruc) : $q->where('name', $name);
            $data = [
                'name' => $name ?: $ruc, 'ruc' => $ruc ?: null,
                'address' => trim($r['direccion'] ?? '') ?: null,
                'company_id' => $this->companyId, 'updated_at' => now(),
            ];
            $ex = $q->first();
            if ($ex) { DB::table('providers')->where('id', $ex->id)->update($data); }
            else { $data['created_at'] = now(); DB::table('providers')->insert($data); }
            $n++;
        }
        $this->line("  Fase 1 · Proveedores: $n");
    }

    // ── Fase 2: Categorías ────────────────────────────────────────────────────
    private function fase2Categorias(): array
    {
        $rows = $this->readCsv('categorias_boticalima.csv');
        $map = []; // categoria_id (selectech) -> category_id (destino)
        foreach ($rows as $r) {
            $selId = trim($r['categoria_id'] ?? '');
            $name = trim($r['nombre'] ?? '');
            if ($name === '') continue;
            $map[$selId] = $this->resolveCatalog('categories', $name);
        }
        $this->line('  Fase 2 · Categorías: ' . count($map));
        return $map;
    }

    private function resolveCatalog(string $table, string $name, ?string $code = null): int
    {
        $name = trim($name);
        $ex = DB::table($table)->where('company_id', $this->companyId)
            ->whereRaw('lower(name) = ?', [mb_strtolower($name)])->first();
        if ($ex) return $ex->id;
        $ins = ['name' => $name, 'company_id' => $this->companyId, 'created_at' => now(), 'updated_at' => now()];
        if ($code !== null && Schema::hasColumn($table, 'code')) $ins['code'] = $code;
        return DB::table($table)->insertGetId($ins);
    }

    // ── Fase 3: Productos (+ principio activo, patología) ─────────────────────
    private function fase3Productos(array $cats): array
    {
        $json = json_decode(file_get_contents($this->base . '/productos_all.json'), true) ?: [];
        $byCodigo = []; $bySelId = [];
        $n = 0;
        foreach ($json as $p) {
            $codigo = trim((string) ($p['codigo'] ?? ''));
            $nombre = trim((string) ($p['nombre'] ?? ''));
            if ($nombre === '') continue;

            $paId = null; $patId = null;
            $pa = trim((string) ($p['nombrepa'] ?? ''));
            $pat = trim((string) ($p['nombrepat'] ?? ''));
            if ($pa !== '')  $paId  = $this->resolveCatalog('principios_activos', $pa, (string) ($p['p_activo'] ?? ''));
            if ($pat !== '') $patId = $this->resolveCatalog('patologias', $pat);

            $catId = $cats[trim((string) ($p['categoria_id'] ?? ''))] ?? null;
            $receta = (string) ($p['receta'] ?? '0');

            $row = [
                'name' => $nombre,
                'barcode' => $codigo ?: null,
                'manufacturer' => trim((string) ($p['laboratorio'] ?? '')) ?: null,
                'chemical_compound' => $pa ?: null,
                'therapeutic_group' => $pat ?: null,
                'principio_activo_id' => $paId,
                'patologia_id' => $patId,
                'category_id' => $catId,
                'digemid_code' => trim((string) ($p['c_digemid'] ?? '')) ?: null,
                'sanitary_registry' => trim((string) ($p['r_sanitario'] ?? '')) ?: null,
                'location' => trim((string) ($p['nombreubi'] ?? '')) ?: null,
                'stock' => (int) $this->num($p['stock'] ?? 0),
                'min_stock' => (int) $this->num($p['stock_min'] ?? 0),
                'cost' => $this->num($p['precio_costo_unitario'] ?? 0),
                'price' => $this->num($p['pvp1'] ?? 0),
                'condition_sale' => ($receta === '1' ? 'receta' : 'venta_libre'),
                'health_notes' => trim((string) ($p['para_que_sirve'] ?? '')) ?: null,
                'status' => 'ok',
                'company_id' => $this->companyId,
                'updated_at' => now(),
            ];

            $ex = $codigo !== ''
                ? DB::table('products')->where('company_id', $this->companyId)->whereRaw('lower(barcode)=?', [mb_strtolower($codigo)])->first()
                : DB::table('products')->where('company_id', $this->companyId)->whereRaw('lower(name)=?', [mb_strtolower($nombre)])->first();

            if ($ex) { DB::table('products')->where('id', $ex->id)->update($row); $id = $ex->id; }
            else {
                $row['created_at'] = now();
                $id = DB::table('products')->insertGetId($row);
                if (Schema::hasColumn('products', 'code')) {
                    DB::table('products')->where('id', $id)->update(['code' => str_pad((string) $id, 12, '0', STR_PAD_LEFT)]);
                }
            }
            if ($codigo !== '') $byCodigo[$codigo] = $id;
            $bySelId[(string) $p['id']] = $id;
            $n++;
        }
        $this->line("  Fase 3 · Productos: $n");
        return [$byCodigo, $bySelId];
    }

    // ── Fase 3b: Lotes (con cantidad real por lote) ───────────────────────────
    private function fase3bLotes(array $bySelId): void
    {
        $rows = $this->readCsv('lotes_boticalima_cantidad.csv');
        $n = 0; $sumaPorProducto = [];
        foreach ($rows as $r) {
            $selId = trim($r['producto_id'] ?? '');
            $pid = $bySelId[$selId] ?? null;
            if (!$pid) continue;
            $lote = trim($r['numero_lote'] ?? '');
            if ($lote === '') continue; // sin lote real: el stock queda a nivel producto
            $qty = (int) $this->num($r['cantidad_lote'] ?? 0);
            $exp = $this->fecha($r['fecha_vencimiento'] ?? '');
            $precio = $this->num($r['precio_lote'] ?? 0);
            $sumaPorProducto[$pid] = ($sumaPorProducto[$pid] ?? 0) + $qty;

            $data = ['product_id' => $pid, 'quality_status' => 'aprobado', 'company_id' => $this->companyId, 'updated_at' => now()];
            foreach (['lot' => $lote, 'lot_number' => $lote, 'batch_code' => $lote] as $c => $v) if (Schema::hasColumn('product_lots', $c)) $data[$c] = $v;
            foreach (['expiry' => $exp, 'expiry_date' => $exp] as $c => $v) if (Schema::hasColumn('product_lots', $c)) $data[$c] = $v;
            foreach (['qty' => $qty, 'qty_available' => $qty, 'stock' => $qty] as $c => $v) if (Schema::hasColumn('product_lots', $c)) $data[$c] = $v;
            if (Schema::hasColumn('product_lots', 'price')) $data['price'] = $precio;

            $ex = DB::table('product_lots')->where('product_id', $pid)->where('lot', $lote)->first();
            if ($ex) { DB::table('product_lots')->where('id', $ex->id)->update($data); }
            else { $data['created_at'] = now(); DB::table('product_lots')->insert($data); }
            $n++;
        }
        // stock del producto = suma de lotes, para los que manejan lote
        foreach ($sumaPorProducto as $pid => $suma) {
            DB::table('products')->where('id', $pid)->update(['stock' => $suma, 'updated_at' => now()]);
        }
        $this->line("  Fase 3b · Lotes: $n (stock re-sumado en " . count($sumaPorProducto) . ' productos)');
    }

    // ── Fase 4: Clientes ──────────────────────────────────────────────────────
    private function fase4Clientes(): array
    {
        $rows = $this->readCsv('clientes_boticalima_full.csv');
        $byDoc = []; $n = 0;
        foreach ($rows as $r) {
            $doc = preg_replace('/\D+/', '', $r['Documento'] ?? '');
            $nombres = trim($r['Nombres'] ?? ''); $apellidos = trim($r['Apellidos'] ?? '');
            $name = trim("$nombres $apellidos") ?: trim($r['Documento'] ?? '');
            if ($name === '' && $doc === '') continue;
            $tipo = strtolower(trim($r['Tipo Documento'] ?? ''));
            $docType = $tipo === 'ruc' ? 'ruc' : ($tipo === 'dni' ? 'dni' : (strlen($doc) === 11 ? 'ruc' : 'dni'));
            $data = [
                'customer_document' => $doc ?: null, 'customer_name' => $name, 'document_type' => $docType,
                'email' => trim($r['Email'] ?? '') ?: null,
                'phone' => trim($r['Celular'] ?? '') ?: (trim($r['Telefono'] ?? '') ?: null),
                'address' => trim($r['Direccion'] ?? '') ?: null,
                'birth_date' => $this->fecha($r['Fecha Nacimiento'] ?? ''),
                'credit_limit' => $this->num($r['Limite Credito'] ?? 0),
                'status' => (mb_strtolower(trim($r['Estado'] ?? '')) === 'activo') ? 'activo' : 'inactivo',
                'source' => 'import_selectech', 'company_id' => $this->companyId, 'updated_at' => now(),
            ];
            $q = DB::table('customers')->where('company_id', $this->companyId);
            $doc !== '' ? $q->where('customer_document', $doc) : $q->whereRaw('lower(customer_name)=?', [mb_strtolower($name)]);
            $ex = $q->first();
            if ($ex) { DB::table('customers')->where('id', $ex->id)->update($data); $id = $ex->id; }
            else {
                $data['created_at'] = now();
                $id = DB::table('customers')->insertGetId($data);
                if (Schema::hasColumn('customers', 'code')) {
                    DB::table('customers')->where('id', $id)->update(['code' => 'CLI-' . str_pad((string) $id, 4, '0', STR_PAD_LEFT)]);
                }
            }
            if ($doc !== '') $byDoc[$doc] = $id;
            $n++;
        }
        $this->line("  Fase 4 · Clientes: $n");
        return $byDoc;
    }

    // ── Fase 5: Ventas + líneas + XML/CDR ─────────────────────────────────────
    private function fase5Ventas(array $byCodigo, array $byDoc): void
    {
        // índice XML/CDR por venta_id de Selectech
        $xmlByVenta = [];
        foreach ($this->readCsv('xml_cdr_manifest.csv') as $m) {
            $xmlByVenta[trim($m['venta_id'])] = $m;
        }
        // líneas agrupadas por venta_id
        $lineasPorVenta = [];
        foreach ($this->readCsv('ventas_detalle.csv') as $d) {
            $lineasPorVenta[trim($d['venta_id'])][] = $d;
        }

        $cab = $this->readCsv('ventas_cabecera.csv');
        $n = 0; $items = 0; $xmls = 0; $cdrs = 0;
        foreach ($cab as $v) {
            $vid = trim($v['venta_id']);
            $serie = trim($v['serie']); $corr = trim($v['correlativo']);
            $number = $serie . '-' . $corr;                    // B001-00000041 (8 díg, como SUNAT)
            $tipo = mb_strtoupper(trim($v['tipo_comprobante']));
            // FACTURA→factura, BOLETA→boleta, TICKET/NOTA→nota_venta (venta interna
            // sin comprobante electrónico SUNAT). El grueso del histórico son TICKETs.
            $docType = str_contains($tipo, 'FACTURA') ? 'factura'
                     : (str_contains($tipo, 'BOLETA') ? 'boleta' : 'nota_venta');
            $fecha = $this->fecha($v['fecha']) ?? now()->toDateTimeString();
            $doc = preg_replace('/\D+/', '', $v['cliente_documento'] ?? '');
            $total = $this->num($v['total']); $igv = $this->num($v['igv']);
            $base = $this->num($v['subtotal']); if ($base <= 0) $base = round($total - $igv, 2);
            $anulada = trim($v['estado']) !== '1';

            $man = $xmlByVenta[$vid] ?? null;
            $tieneCdr = $man && ($man['cdr_guardado'] ?? '') === 'SI';
            $tieneXml = $man && ($man['xml_guardado'] ?? '') === 'SI';

            // XML firmado y CDR se guardan en MinIO; en la BD va solo la CLAVE
            // (las columnas sales.xml_path / sales.cdr son varchar(255)).
            $cdrKey = null; $xmlKey = null;
            if ($tieneXml && !empty($man['xml_ruta'])) {
                $p = $this->base . '/' . $man['xml_ruta'];
                if (is_file($p)) {
                    $xmlKey = "sunat-xml/{$this->companyId}/{$number}.xml";
                    try { Storage::disk('s3')->put($xmlKey, file_get_contents($p)); $xmls++; }
                    catch (\Throwable $e) { $xmlKey = null; }
                }
            }
            if ($tieneCdr && !empty($man['cdr_ruta'])) {
                $p = $this->base . '/' . $man['cdr_ruta'];
                if (is_file($p)) {
                    $cdrKey = "sunat-cdr/{$this->companyId}/R-{$number}.xml";
                    try { Storage::disk('s3')->put($cdrKey, file_get_contents($p)); $cdrs++; }
                    catch (\Throwable $e) { $cdrKey = null; }
                }
            }

            $row = [
                'number' => $number, 'document_type' => $docType, 'series' => $serie,
                'correlative' => is_numeric($corr) ? (int) $corr : null,
                'company_ruc' => $this->ruc,
                'customer_id' => $doc !== '' ? ($byDoc[$doc] ?? null) : null,
                'customer_name' => trim($v['cliente_nombre'] ?? '') ?: 'PUBLICO EN GENERAL',
                'customer_document' => $doc ?: null,
                'payment_method' => mb_strtolower(trim($v['forma_pago'] ?? 'efectivo')),
                'base' => $base, 'igv' => $igv, 'total' => $total, 'gross_total' => $total,
                'discount_total' => $this->num($v['descuento'] ?? 0),
                'status' => $anulada ? 'anulado' : 'emitido',
                'greenter_mode' => 'beta',
                'company_id' => $this->companyId,
                'updated_at' => now(),
            ];
            if ($anulada && Schema::hasColumn('sales', 'cancelled_at')) $row['cancelled_at'] = $fecha;
            // xml_path / cdr: SOLO se setean si tenemos el archivo del origen. NUNCA
            // se ponen en null en un update, para no borrar los XML regenerados ni
            // los CDR recuperados de SUNAT en pases diferenciales posteriores.
            if ($xmlKey !== null) $row['xml_path'] = $xmlKey;
            if ($cdrKey !== null) $row['cdr'] = $cdrKey;
            // sunat_status: aceptado si hay CDR (de origen o recuperado); si no,
            // no se degrada un aceptado previo.
            if (!$anulada && ($cdrKey !== null || $tieneCdr)) $row['sunat_status'] = 'aceptado';
            elseif ($anulada) $row['sunat_status'] = 'anulado';

            $ex = DB::table('sales')->where('number', $number)->first();
            if ($ex) {
                // preserva CDR ya recuperado de SUNAT si este pase no trae uno
                if ($cdrKey === null && !empty($ex->cdr) && ($ex->sunat_status ?? '') === 'aceptado' && !$anulada) {
                    unset($row['sunat_status']);
                }
                DB::table('sales')->where('id', $ex->id)->update($row);
                $saleId = $ex->id;
                DB::table('sale_items')->where('sale_id', $saleId)->delete();
            } else {
                $row['created_at'] = $fecha;
                if (!isset($row['sunat_status'])) $row['sunat_status'] = 'validado_local';
                $saleId = DB::table('sales')->insertGetId($row);
            }
            // created_at debe reflejar la fecha real de la venta (aunque sea update)
            DB::table('sales')->where('id', $saleId)->update(['created_at' => $fecha]);

            foreach ($lineasPorVenta[$vid] ?? [] as $ln) {
                $codigo = trim($ln['producto_codigo'] ?? '');
                $nombreLn = trim($ln['producto_nombre'] ?? '');
                $qty = $this->num($ln['cantidad'] ?? 0); if ($qty <= 0) $qty = 1;
                $pu = $this->num($ln['precio_unitario'] ?? 0);
                $imp = $this->num($ln['importe'] ?? 0); if ($imp <= 0) $imp = round($qty * $pu, 2);
                // Producto vendido que ya no está en el catálogo actual: se crea
                // como producto DESCONTINUADO (estado 'descontinuado', stock 0) y
                // se enlaza, para que la línea histórica quede ligada a un producto.
                $pid = null;
                if ($codigo !== '') {
                    $pid = $byCodigo[$codigo] ?? $this->productoDescontinuado($byCodigo, $codigo, $nombreLn, $pu);
                }
                DB::table('sale_items')->insert([
                    'sale_id' => $saleId,
                    'product_id' => $pid,
                    'product_name' => $nombreLn,
                    'qty' => $qty, 'unit_price' => $pu, 'total' => $imp,
                    'company_id' => $this->companyId,
                    'created_at' => now(), 'updated_at' => now(),
                ]);
                $items++;
            }
            $n++;
        }
        $this->line("  Fase 5 · Ventas: $n · líneas: $items · XML adjuntos: $xmls · CDR adjuntos: $cdrs · productos descontinuados creados: {$this->prodDescontinuados}");
    }

    /**
     * Crea (o reusa) un producto DESCONTINUADO para una línea de venta cuyo
     * código ya no está en el catálogo actual. Se identifica por barcode; si ya
     * existe en BD (corrida previa), se reusa. Se agrega a $byCodigo.
     */
    private function productoDescontinuado(array &$byCodigo, string $codigo, string $nombre, float $precio): ?int
    {
        $ex = DB::table('products')->where('company_id', $this->companyId)
            ->whereRaw('lower(barcode)=?', [mb_strtolower($codigo)])->first();
        if ($ex) { $byCodigo[$codigo] = $ex->id; return $ex->id; }

        $row = [
            'name' => $nombre !== '' ? $nombre : "Producto descontinuado {$codigo}",
            'barcode' => $codigo,
            'price' => $precio > 0 ? $precio : 0,
            'cost' => 0,
            'stock' => 0,
            'status' => 'descontinuado',
            'condition_sale' => 'venta_libre',
            'company_id' => $this->companyId,
            'created_at' => now(), 'updated_at' => now(),
        ];
        $id = DB::table('products')->insertGetId($row);
        if (Schema::hasColumn('products', 'code')) {
            DB::table('products')->where('id', $id)->update(['code' => str_pad((string) $id, 12, '0', STR_PAD_LEFT)]);
        }
        $byCodigo[$codigo] = $id;
        $this->prodDescontinuados++;
        return $id;
    }

    // ── Fase 6: Notas de crédito ──────────────────────────────────────────────
    private function fase6NotasCredito(array $byDoc): void
    {
        if (!Schema::hasTable('sale_credit_notes')) { $this->line('  Fase 6 · (sin tabla sale_credit_notes)'); return; }
        $rows = $this->readCsv('notas_credito_boticalima.csv');
        $n = 0; $ncCdr = 0;
        foreach ($rows as $r) {
            $code = trim($r['nro_doc'] ?? '');
            if ($code === '') continue;
            $serie = trim($r['serie'] ?? ''); $corr = trim($r['correlativo'] ?? '');
            // XML/CDR de la NC: archivo {ruc}-07-{serie}-{correlativo}
            $ncDoc = "{$this->ruc}-07-{$code}";
            $ncCdrKey = null;
            $xmlF = $this->base . "/xml_cdr/xml/{$ncDoc}.xml";
            $cdrF = $this->base . "/xml_cdr/cdr/R-{$ncDoc}.xml";
            if (is_file($xmlF)) { try { Storage::disk('s3')->put("sunat-xml/{$this->companyId}/{$code}.xml", file_get_contents($xmlF)); } catch (\Throwable $e) {} }
            if (is_file($cdrF)) {
                $ncCdrKey = "sunat-cdr/{$this->companyId}/R-{$code}.xml";
                try { Storage::disk('s3')->put($ncCdrKey, file_get_contents($cdrF)); $ncCdr++; } catch (\Throwable $e) { $ncCdrKey = null; }
            }
            $refNum = trim($r['documento_afectado'] ?? '');
            // venta de referencia (por número normalizado B001-######## de 8 díg)
            $saleRef = null;
            if ($refNum !== '') {
                [$rs, $rc] = array_pad(explode('-', $refNum, 2), 2, '');
                $refNorm = $rs . '-' . str_pad(ltrim($rc, '0') ?: '0', 8, '0', STR_PAD_LEFT);
                $saleRef = DB::table('sales')->where('number', $refNorm)->value('id')
                    ?: DB::table('sales')->where('number', $refNum)->value('id');
            }
            $doc = preg_replace('/\D+/', '', $r['cliente_documento'] ?? '');
            $data = [
                'origin_type' => 'pos_sale', 'sale_id' => $saleRef,
                'code' => $code, 'document_type' => 'nota_credito', 'series' => $serie,
                'correlative' => is_numeric($corr) ? (int) $corr : null,
                'company_ruc' => $this->ruc,
                'reason' => trim($r['tipo_nota'] ?? 'TOTAL'),
                'customer_name' => trim($r['cliente_nombre'] ?? '') ?: null,
                'customer_document' => $doc ?: null,
                'reference_document_number' => $refNum ?: null,
                'reference_document_type' => str_contains(mb_strtoupper(trim($r['comprobante_afecta_tipo'] ?? '')), 'FACTURA') ? 'factura' : 'boleta',
                'total' => $this->num($r['total'] ?? 0),
                'igv' => round($this->num($r['total'] ?? 0) - $this->num($r['total'] ?? 0) / 1.18, 2),
                'base' => round($this->num($r['total'] ?? 0) / 1.18, 2),
                'status' => 'emitido', 'sunat_status' => 'aceptado', 'greenter_mode' => 'beta',
                'company_id' => $this->companyId, 'updated_at' => now(),
            ];
            // cdr solo si lo tenemos; nunca borrar un CDR recuperado en otro pase
            if ($ncCdrKey !== null) $data['cdr'] = $ncCdrKey;
            $ex = DB::table('sale_credit_notes')->where('code', $code)->where('company_id', $this->companyId)->first();
            if ($ex) { DB::table('sale_credit_notes')->where('id', $ex->id)->update($data); }
            else { $data['created_at'] = now(); DB::table('sale_credit_notes')->insert($data); }
            $n++;
        }
        $this->line("  Fase 6 · Notas de crédito: $n (CDR adjuntos: $ncCdr)");
    }

    // ── Fase 7: Numeración SUNAT (padding 8 + siguiente correlativo) ──────────
    private function fase7Numeracion(): void
    {
        $map = [
            ['boleta', 'B001'], ['factura', 'F001'],
            ['nota_credito', 'BC01'], ['nota_credito', 'FC01'],
        ];
        foreach ($map as [$tipo, $serie]) {
            $maxCorr = 0;
            if (in_array($serie, ['B001', 'F001'])) {
                $maxCorr = (int) DB::table('sales')->where('company_id', $this->companyId)
                    ->where('series', $serie)->max('correlative');
            } else {
                $maxCorr = (int) DB::table('sale_credit_notes')->where('company_id', $this->companyId)
                    ->where('series', $serie)->max('correlative');
            }
            DB::table('document_series')->where('company_id', $this->companyId)
                ->where('document_type', $tipo)->where('series', $serie)
                ->update(['next_number' => $maxCorr + 1, 'padding' => 8, 'company_ruc' => $this->ruc, 'updated_at' => now()]);
        }
        $this->line('  Fase 7 · Numeración alineada (padding 8, next = último real + 1)');
    }

    private function resumen(): void
    {
        $c = $this->companyId;
        $this->table(['Entidad', 'Filas'], [
            ['Proveedores', DB::table('providers')->where('company_id', $c)->count()],
            ['Categorías', DB::table('categories')->where('company_id', $c)->count()],
            ['Principios activos', DB::table('principios_activos')->where('company_id', $c)->count()],
            ['Patologías', DB::table('patologias')->where('company_id', $c)->count()],
            ['Productos', DB::table('products')->where('company_id', $c)->count()],
            ['Lotes', DB::table('product_lots')->whereIn('product_id', DB::table('products')->where('company_id', $c)->pluck('id'))->count()],
            ['Clientes', DB::table('customers')->where('company_id', $c)->count()],
            ['Ventas', DB::table('sales')->where('company_id', $c)->count()],
            ['Líneas de venta', DB::table('sale_items')->where('company_id', $c)->count()],
            ['Ventas con XML', DB::table('sales')->where('company_id', $c)->whereNotNull('xml_path')->count()],
            ['Ventas con CDR', DB::table('sales')->where('company_id', $c)->whereNotNull('cdr')->count()],
            ['Notas de crédito', Schema::hasTable('sale_credit_notes') ? DB::table('sale_credit_notes')->where('company_id', $c)->count() : 0],
        ]);
    }
}
