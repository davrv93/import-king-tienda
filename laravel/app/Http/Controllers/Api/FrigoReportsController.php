<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\ProductoVigente;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * FrigoReportsController — PDFs de cumplimiento del frigorífico (SENASA/SANIPES/
 * DIGESA), generados con FPDF (mismo motor que el kardex de productos):
 *   1) Acta de Recepción y Control Sanitario (por lote)
 *   2) Kardex por Lote FEFO (por lote)
 *   3) Reporte de Recepciones y Temperaturas (todos los lotes)
 * Datos REALES de product_lots. Tenant-scoped por company_id.
 */
class FrigoReportsController extends Controller
{
    private function companyId(): int
    {
        return (int) (app()->bound('tenant') ? (app('tenant')->id ?? 0) : 0);
    }

    private function company()
    {
        $cid = $this->companyId();
        return $cid ? DB::table('companies')->find($cid) : null;
    }

    /** FPDF usa CP1252; el texto de la app es UTF-8. */
    private function t($s): string
    {
        $conv = @iconv('UTF-8', 'windows-1252//TRANSLIT//IGNORE', (string) $s);
        return $conv !== false ? $conv : (string) $s;
    }

    private function newPdf($orient = 'P')
    {
        require_once app_path('Libraries/FPDF/fpdf.php');
        $pdf = new \FPDF($orient, 'mm', 'A4');
        $pdf->SetAutoPageBreak(true, 14);
        $pdf->AddPage();
        return $pdf;
    }

    private function pdfResponse($pdf, string $name)
    {
        return response((string) $pdf->Output('S'), 200, [
            'Content-Type'        => 'application/pdf',
            'Content-Disposition' => 'inline; filename="' . $name . '"',
        ]);
    }

    private function header($pdf, $title)
    {
        $c = $this->company();
        $pdf->SetFont('Helvetica', 'B', 13);
        $pdf->Cell(0, 7, $this->t($c->razon_social ?? $c->nombre_comercial ?? 'FRIGORÍFICO'), 0, 1);
        $pdf->SetFont('Helvetica', '', 9);
        if ($c && $c->nombre_comercial) $pdf->Cell(0, 5, $this->t($c->nombre_comercial), 0, 1);
        if ($c && $c->ruc) $pdf->Cell(0, 5, $this->t('RUC: ' . $c->ruc), 0, 1);
        if ($c && $c->direccion) $pdf->Cell(0, 5, $this->t($c->direccion), 0, 1);
        $pdf->Ln(2);
        $pdf->SetFont('Helvetica', 'B', 14);
        $pdf->Cell(0, 9, $this->t($title), 0, 1, 'C');
        $pdf->SetFont('Helvetica', '', 8);
        $pdf->Cell(0, 5, $this->t('Emitido: ' . date('d/m/Y H:i')), 0, 1, 'R');
        $pdf->Ln(1);
    }

    private function lotData($lotId)
    {
        $cid = $this->companyId();
        $cols = ['l.*', 'p.name as producto', 'p.company_id'];
        if (Schema::hasColumn('products', 'sanitary_category')) $cols[] = 'p.sanitary_category';
        if (Schema::hasColumn('products', 'temperature_min')) $cols[] = 'p.temperature_min as p_tmin';
        if (Schema::hasColumn('products', 'temperature_max')) $cols[] = 'p.temperature_max as p_tmax';
        return DB::table('product_lots as l')->join('products as p', 'p.id', '=', 'l.product_id')
            ->where('l.id', $lotId)->where('p.company_id', $cid)->whereRaw(ProductoVigente::sql('p'))->select($cols)->first();
    }

    private function ingresoTemp($lot): ?string
    {
        // Columna numérica propia (recepciones nuevas) tiene prioridad; si no,
        // se parsea de notes (así funcionan también los lotes ya sembrados).
        if (isset($lot->temperature_received) && $lot->temperature_received !== null && $lot->temperature_received !== '') {
            return rtrim(rtrim(number_format((float) $lot->temperature_received, 1), '0'), '.');
        }
        if (isset($lot->notes) && preg_match('/ingreso:\s*(-?[\d.]+)/i', (string) $lot->notes, $m)) return $m[1];
        return null;
    }

    // ── 1) Acta de Recepción y Control Sanitario ─────────────────────────────
    public function actaRecepcion($lotId)
    {
        if (! $this->companyId()) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $lot = $this->lotData($lotId);
        if (! $lot) return response()->json(['message' => 'Lote no encontrado.'], 404);

        $pdf = $this->newPdf('P');
        $this->header($pdf, 'ACTA DE RECEPCIÓN Y CONTROL SANITARIO');
        $pdf->SetFont('Helvetica', '', 9);
        $pdf->Cell(0, 6, $this->t('N° Ingreso: ' . str_pad((string) $lot->id, 6, '0', STR_PAD_LEFT)), 0, 1);
        $pdf->Ln(1);

        $tmin = $lot->p_tmin ?? $lot->temperature_min ?? null;
        $tmax = $lot->p_tmax ?? $lot->temperature_max ?? null;
        $rango = ($tmin !== null && $tmax !== null) ? ($tmin . ' °C a ' . $tmax . ' °C') : '—';

        $rows = [
            ['A. PRODUCTO E IDENTIFICACIÓN', null],
            ['Producto / especie', $lot->producto],
            ['Lote / Batch', $lot->lot ?? ($lot->lot_number ?? '—')],
            ['Fecha de vencimiento', $lot->expiry ?? ($lot->expiry_date ?? '—')],
            ['B. CONTROL SANITARIO (SENASA / SANIPES / DIGESA)', null],
            ['Categoría sanitaria', $lot->sanitary_category ?? '—'],
            ['N° Guía de Remisión', $lot->remision_guide ?? '—'],
            ['N° Certificado sanitario de origen', $lot->sanitary_cert ?? '—'],
            ['RUC del proveedor', $lot->supplier_ruc ?? '—'],
            ['Estado sanitario', strtoupper($lot->quality_status ?? 'aprobado')],
            ['C. VARIABLES DE FRÍO Y RECEPCIÓN', null],
            ['Temperatura de ingreso', ($this->ingresoTemp($lot) ?? '—') . ' °C'],
            ['Rango permitido', $rango],
            ['Placa del vehículo reefer', $lot->vehicle_plate ?? '—'],
            ['Peso neto recibido (kg)', $lot->peso_kg ?? ($lot->qty ?? '—')],
            ['Cámara / posición destino', $lot->camara ?? '—'],
        ];
        foreach ($rows as [$label, $val]) {
            if ($val === null) {
                $pdf->Ln(2);
                $pdf->SetFont('Helvetica', 'B', 9);
                $pdf->SetFillColor(225, 235, 240);
                $pdf->Cell(0, 6, $this->t($label), 1, 1, 'L', true);
                $pdf->SetFont('Helvetica', '', 9);
            } else {
                $pdf->Cell(85, 6, $this->t($label), 1, 0, 'L');
                $pdf->Cell(0, 6, $this->t((string) $val), 1, 1, 'L');
            }
        }
        $pdf->Ln(14);
        $y = $pdf->GetY();
        $pdf->Line(20, $y, 90, $y); $pdf->Line(120, $y, 190, $y);
        $pdf->SetFont('Helvetica', '', 8);
        $pdf->SetXY(20, $y + 1); $pdf->Cell(70, 5, $this->t('Firma del transportista'), 0, 0, 'C');
        $pdf->SetXY(120, $y + 1); $pdf->Cell(70, 5, $this->t('Firma del jefe de almacén'), 0, 1, 'C');

        return $this->pdfResponse($pdf, 'Acta_Recepcion_' . $lot->id . '.pdf');
    }

    // ── 2) Kardex por Lote FEFO ──────────────────────────────────────────────
    public function kardexLote($lotId)
    {
        if (! $this->companyId()) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $lot = $this->lotData($lotId);
        if (! $lot) return response()->json(['message' => 'Lote no encontrado.'], 404);

        $movs = [];
        if (Schema::hasTable('inventory_movements')) {
            $movs = DB::table('inventory_movements')->where('product_lot_id', $lotId)
                ->orderBy('created_at')->get()->all();
        }

        $pdf = $this->newPdf('L');
        $this->header($pdf, 'KARDEX POR LOTE (FEFO)');
        $pdf->SetFont('Helvetica', '', 9);
        $pdf->Cell(0, 5, $this->t('Producto: ' . $lot->producto . '   |   Lote: ' . ($lot->lot ?? $lot->lot_number)
            . '   |   Vence: ' . ($lot->expiry ?? $lot->expiry_date) . '   |   Cámara: ' . ($lot->camara ?? '—')), 0, 1);
        $pdf->Ln(1);

        $w = [30, 26, 44, 26, 26, 26, 26, 24];
        $head = ['Fecha y hora', 'Nº Doc', 'Concepto', 'Entra (kg)', 'Sale (kg)', 'Saldo (kg)', 'Cajas/Jabas', 'Temp. °C'];
        $pdf->SetFont('Helvetica', 'B', 8); $pdf->SetFillColor(210, 210, 210);
        foreach ($head as $i => $h) $pdf->Cell($w[$i], 7, $this->t($h), 1, 0, 'C', true);
        $pdf->Ln();
        $pdf->SetFont('Helvetica', '', 8);

        // Fila de INGRESO (recepción) desde el propio lote.
        $entra = (float) ($lot->peso_kg ?? $lot->qty ?? 0);
        $saldo = $entra;
        $ingresoRow = [
            date('d/m/Y', strtotime($lot->created_at ?? 'now')), $lot->remision_guide ?? '—',
            'Ingreso por recepción', number_format($entra, 1), '—', number_format($saldo, 1),
            (string) ($lot->qty ?? '1'), $this->ingresoTemp($lot) ?? '—',
        ];
        foreach ($ingresoRow as $i => $v) $pdf->Cell($w[$i], 6, $this->t($v), 1, 0, ($i >= 3 ? 'R' : 'L'));
        $pdf->Ln();

        foreach ($movs as $m) {
            $q = (float) ($m->qty ?? 0);
            $isOut = ($m->type && strpos($m->type, 'out') !== false) || $q < 0;
            if ($isOut) $saldo -= abs($q); else $saldo += abs($q);
            $row = [
                date('d/m/Y H:i', strtotime($m->created_at)), (string) ($m->source_id ?? '—'),
                $this->t($m->notes ?? $m->type ?? ''),
                $isOut ? '—' : number_format(abs($q), 1),
                $isOut ? number_format(abs($q), 1) : '—',
                number_format($saldo, 1), '—', '—',
            ];
            foreach ($row as $i => $v) $pdf->Cell($w[$i], 6, $this->t($v), 1, 0, ($i >= 3 ? 'R' : 'L'));
            $pdf->Ln();
        }

        return $this->pdfResponse($pdf, 'Kardex_Lote_' . $lot->id . '.pdf');
    }

    // ── 3) Reporte de Recepciones y Temperaturas ─────────────────────────────
    public function reporteRecepciones()
    {
        $cid = $this->companyId();
        if (! $cid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $lots = DB::table('product_lots as l')->join('products as p', 'p.id', '=', 'l.product_id')
            ->where('p.company_id', $cid)
            ->whereRaw(ProductoVigente::sql('p')) // solo productos vigentes (excluye dados de baja)
            ->orderBy('l.expiry')->orderBy('l.expiry_date')
            ->select('l.*', 'p.name as producto', 'p.temperature_min as p_tmin', 'p.temperature_max as p_tmax')
            ->get();

        $pdf = $this->newPdf('L');
        $this->header($pdf, 'REPORTE DE RECEPCIONES Y CADENA DE FRÍO');
        $pdf->SetFont('Helvetica', '', 8);
        $pdf->Cell(0, 5, $this->t('Trazabilidad de lotes: temperatura de ingreso vs. rango permitido, certificado y cámara.'), 0, 1);
        $pdf->Ln(1);

        $w = [42, 24, 24, 24, 26, 30, 26, 24, 22];
        $head = ['Producto', 'Lote', 'Vence', 'Ingreso °C', 'Rango °C', 'Certificado', 'Cámara', 'Estado', 'Peso kg'];
        $pdf->SetFont('Helvetica', 'B', 8); $pdf->SetFillColor(210, 210, 210);
        foreach ($head as $i => $h) $pdf->Cell($w[$i], 7, $this->t($h), 1, 0, 'C', true);
        $pdf->Ln();
        $pdf->SetFont('Helvetica', '', 7);

        foreach ($lots as $l) {
            $temp = $this->ingresoTemp($l);
            $rango = ($l->p_tmin !== null && $l->p_tmax !== null) ? ($l->p_tmin . ' a ' . $l->p_tmax) : '—';
            $fuera = ($temp !== null && $l->p_tmax !== null && (float) $temp > (float) $l->p_tmax + 0.5);
            if ($fuera) $pdf->SetTextColor(200, 0, 0); else $pdf->SetTextColor(0, 0, 0);
            $row = [
                $l->producto, $l->lot ?? $l->lot_number, $l->expiry ?? $l->expiry_date,
                ($temp ?? '—'), $rango, $l->sanitary_cert ?? '—',
                $this->camaraCorta($l->camara), strtoupper($l->quality_status ?? 'aprob.'),
                (string) ($l->peso_kg ?? $l->qty ?? '—'),
            ];
            foreach ($row as $i => $v) $pdf->Cell($w[$i], 6, $this->t((string) $v), 1, 0, ($i === 8 ? 'R' : 'L'));
            $pdf->Ln();
        }
        $pdf->SetTextColor(0, 0, 0);

        return $this->pdfResponse($pdf, 'Reporte_Recepciones.pdf');
    }

    private function camaraCorta(?string $c): string
    {
        if (! $c) return '—';
        if (stripos($c, 'Congelad') !== false) return 'Cám 1 Cong.';
        if (stripos($c, 'Refriger') !== false) return 'Cám 2 Refr.';
        return substr($c, 0, 14);
    }

    // Cambiar SOLO la cámara de un lote (update parcial seguro, tenant-scoped).
    public function updateCamara(Request $request, $lotId)
    {
        $cid = $this->companyId();
        if (! $cid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Schema::hasColumn('product_lots', 'camara')) {
            return response()->json(['message' => 'Esta instalación no maneja cámaras.'], 422);
        }
        $lot = DB::table('product_lots as l')->join('products as p', 'p.id', '=', 'l.product_id')
            ->where('l.id', $lotId)->where('p.company_id', $cid)->whereRaw(ProductoVigente::sql('p'))->select('l.id')->first();
        if (! $lot) return response()->json(['message' => 'Lote no encontrado.'], 404);

        $camara = trim((string) $request->input('camara', ''));
        DB::table('product_lots')->where('id', $lotId)->update([
            'camara'     => $camara !== '' ? $camara : null,
            'updated_at' => now(),
        ]);
        return response()->json(['ok' => true, 'camara' => $camara]);
    }

    // Lista de cámaras existentes (distinct) del tenant, para el autocompletado.
    public function camaras()
    {
        $cid = $this->companyId();
        if (! $cid || ! Schema::hasColumn('product_lots', 'camara')) return response()->json(['camaras' => []]);
        $rows = DB::table('product_lots as l')->join('products as p', 'p.id', '=', 'l.product_id')
            ->where('p.company_id', $cid)->whereRaw(ProductoVigente::sql('p'))->whereNotNull('l.camara')->where('l.camara', '<>', '')
            ->distinct()->orderBy('l.camara')->pluck('l.camara');
        return response()->json(['camaras' => $rows]);
    }

    // Lista de lotes para el selector del frontend.
    public function lots()
    {
        $cid = $this->companyId();
        if (! $cid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $lots = DB::table('product_lots as l')->join('products as p', 'p.id', '=', 'l.product_id')
            ->where('p.company_id', $cid)->whereRaw(ProductoVigente::sql('p'))->orderBy('p.name') // solo productos vigentes (excluye dados de baja)
            ->select('l.id', 'p.name as producto', 'l.lot', 'l.expiry', 'l.expiry_date', 'l.camara',
                     'l.sanitary_cert', 'l.peso_kg', 'l.qty', 'l.quality_status')
            ->limit(300)->get();
        return response()->json(['lots' => $lots]);
    }

    // ── 4) Reporte de ventas (por producto y por documento) + cobranza ──────
    // Reporte NUEVO y aislado: no toca ReportController (compartido por todos
    // los rubros). Misma fuente que ese reporte (sales + sale_items) pero con
    // el formato pedido por el cliente (producto/cant./precio/total + pagos +
    // IGV) y el filtro "por cobrar" (ventas fiadas, join contra
    // accounts_receivable — NUNCA se filtra por document_type, ver nota abajo).
    public function ventasReporte(Request $request)
    {
        $g = $this->ventasGuard($request);
        if (! is_int($g)) return $g;
        return response()->json($this->ventasData($request, $g));
    }

    /** Validaciones comunes a las 3 salidas (JSON, Excel, PDF).
     *  Devuelve el company_id, o una Response de error. */
    private function ventasGuard(Request $request)
    {
        $cid = $this->companyId();
        if (! $cid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Schema::hasTable('sales') || ! Schema::hasTable('sale_items')) {
            return response()->json(['message' => 'Ventas no está migrado en esta instancia.'], 400);
        }
        if ($request->boolean('por_cobrar') && ! Schema::hasTable('accounts_receivable')) {
            return response()->json(['message' => 'El módulo de crédito no está migrado.'], 400);
        }
        return $cid;
    }

    /** Cálculo compartido por JSON, Excel y PDF del reporte de ventas. */
    private function ventasData(Request $request, int $cid): array
    {
        $from = $request->query('date_from') ?: now()->startOfMonth()->toDateString();
        $to = $request->query('date_to') ?: now()->toDateString();
        $porCobrar = $request->boolean('por_cobrar');
        $hasReceivables = Schema::hasTable('accounts_receivable');

        $q = DB::table('sale_items as si')
            ->join('sales as s', 's.id', '=', 'si.sale_id')
            ->leftJoin('products as p', 'p.id', '=', 'si.product_id')
            ->where('s.company_id', $cid)
            ->whereBetween('s.created_at', ["{$from} 00:00:00", "{$to} 23:59:59"]);

        if (Schema::hasColumn('sales', 'status')) {
            $q->where(function ($w) {
                $w->whereNull('s.status')->orWhereNotIn('s.status', ['anulado', 'anulada', 'cancelado', 'cancelada']);
            });
        }
        if ($porCobrar && $hasReceivables) {
            $q->whereExists(function ($sub) {
                $sub->select(DB::raw(1))->from('accounts_receivable as ar')->whereColumn('ar.sale_id', 's.id');
            });
        }

        $rows = $q->leftJoin('categories as c', 'c.id', '=', 'p.category_id')->select(
            'si.id as item_id', 's.id as sale_id', 's.series', 's.number', 's.document_type',
            's.payment_method', 's.created_at',
            DB::raw("COALESCE(si.product_name, p.name, 'Producto') as producto"),
            DB::raw("COALESCE(c.name, 'Sin categoría') as categoria"),
            'si.qty', 'si.unit_price', 'si.total'
        )->orderByDesc('s.created_at')->limit(5000)->get();

        // ── Por producto: una fila por producto, cantidad y valor sumados ──
        $porProducto = [];
        foreach ($rows as $r) {
            $k = $r->producto;
            if (! isset($porProducto[$k])) {
                $porProducto[$k] = ['producto' => $k, 'categoria' => $r->categoria, 'cantidad_kg' => 0.0, 'total' => 0.0];
            }
            $porProducto[$k]['cantidad_kg'] += (float) $r->qty;
            $porProducto[$k]['total'] += (float) $r->total;
        }
        $porProducto = array_values($porProducto);
        foreach ($porProducto as &$pp) {
            $pp['cantidad_kg'] = round($pp['cantidad_kg'], 2);
            $pp['precio_promedio'] = $pp['cantidad_kg'] > 0 ? round($pp['total'] / $pp['cantidad_kg'], 2) : 0;
            $pp['total'] = round($pp['total'], 2);
        }
        unset($pp);
        usort($porProducto, fn ($a, $b) => $b['total'] <=> $a['total']);

        // ── Por categoría: cómo se reparte el total (kg y soles) ─────────────
        // Responde "si vendí 1000, ¿cómo se dividen esos mil?": cada categoría
        // con su parte y el % que representa, más el detalle de sus productos.
        $catAgg = [];
        foreach ($rows as $r) {
            $k = $r->categoria;
            if (! isset($catAgg[$k])) $catAgg[$k] = ['categoria' => $k, 'cantidad_kg' => 0.0, 'total' => 0.0, 'productos' => []];
            $catAgg[$k]['cantidad_kg'] += (float) $r->qty;
            $catAgg[$k]['total'] += (float) $r->total;
            $pn = $r->producto;
            if (! isset($catAgg[$k]['productos'][$pn])) $catAgg[$k]['productos'][$pn] = ['producto' => $pn, 'cantidad_kg' => 0.0, 'total' => 0.0];
            $catAgg[$k]['productos'][$pn]['cantidad_kg'] += (float) $r->qty;
            $catAgg[$k]['productos'][$pn]['total'] += (float) $r->total;
        }
        $totalKgGlobal = array_sum(array_map(fn ($c) => $c['cantidad_kg'], $catAgg));
        $totalSolesGlobal = array_sum(array_map(fn ($c) => $c['total'], $catAgg));
        $porCategoria = [];
        foreach ($catAgg as $c) {
            $prods = array_values($c['productos']);
            foreach ($prods as &$pr) {
                $pr['cantidad_kg'] = round($pr['cantidad_kg'], 2);
                $pr['total'] = round($pr['total'], 2);
            }
            unset($pr);
            usort($prods, fn ($a, $b) => $b['total'] <=> $a['total']);
            $porCategoria[] = [
                'categoria'   => $c['categoria'],
                'cantidad_kg' => round($c['cantidad_kg'], 2),
                'total'       => round($c['total'], 2),
                'pct_kg'      => $totalKgGlobal > 0 ? round($c['cantidad_kg'] / $totalKgGlobal * 100, 1) : 0,
                'pct_total'   => $totalSolesGlobal > 0 ? round($c['total'] / $totalSolesGlobal * 100, 1) : 0,
                'productos'   => $prods,
            ];
        }
        usort($porCategoria, fn ($a, $b) => $b['total'] <=> $a['total']);

        // ── Consolidado: TIPO DE DOCUMENTO → sus categorías ──────────────────
        //   Boleta        S/ 1000
        //     Categoría 1 S/  600
        //     Categoría 2 S/  400
        // Se suma por LÍNEA (sale_items), no por sales.total, porque un mismo
        // documento puede tener varias categorías y tienen que cuadrar entre sí.
        $tipoAgg = [];
        foreach ($rows as $r) {
            $t = $r->document_type ?: 'sin_tipo';
            if (! isset($tipoAgg[$t])) {
                $tipoAgg[$t] = ['tipo' => $t, 'total' => 0.0, 'cantidad_kg' => 0.0, 'docs' => [], 'cats' => []];
            }
            $tipoAgg[$t]['total'] += (float) $r->total;
            $tipoAgg[$t]['cantidad_kg'] += (float) $r->qty;
            $tipoAgg[$t]['docs'][(int) $r->sale_id] = true;
            $c = $r->categoria;
            if (! isset($tipoAgg[$t]['cats'][$c])) {
                $tipoAgg[$t]['cats'][$c] = ['categoria' => $c, 'total' => 0.0, 'cantidad_kg' => 0.0];
            }
            $tipoAgg[$t]['cats'][$c]['total'] += (float) $r->total;
            $tipoAgg[$t]['cats'][$c]['cantidad_kg'] += (float) $r->qty;
        }
        $consolidado = [];
        foreach ($tipoAgg as $t) {
            $cats = array_values($t['cats']);
            foreach ($cats as &$cc) {
                $cc['pct'] = $t['total'] > 0 ? round($cc['total'] / $t['total'] * 100, 1) : 0;
                $cc['total'] = round($cc['total'], 2);
                $cc['cantidad_kg'] = round($cc['cantidad_kg'], 2);
            }
            unset($cc);
            usort($cats, fn ($a, $b) => $b['total'] <=> $a['total']);
            $consolidado[] = [
                'tipo'        => $t['tipo'],
                'documentos'  => count($t['docs']),
                'cantidad_kg' => round($t['cantidad_kg'], 2),
                'total'       => round($t['total'], 2),
                'categorias'  => $cats,
            ];
        }
        usort($consolidado, fn ($a, $b) => $b['total'] <=> $a['total']);

        // ── Por documento: una fila por venta (boleta/nota de venta/etc.) ──
        $porDocumento = [];
        $pagos = [];
        foreach ($rows as $r) {
            $sid = (int) $r->sale_id;
            if (! isset($porDocumento[$sid])) {
                $porDocumento[$sid] = [
                    'num_doc' => trim(($r->series ? $r->series . '-' : '') . $r->number),
                    'tipo' => $r->document_type,
                    'metodo_pago' => $r->payment_method,
                    'fecha' => substr((string) $r->created_at, 0, 10),
                    'total' => 0.0,
                ];
                $pm = $r->payment_method ?: 'sin_pago';
                $pagos[$pm] = ($pagos[$pm] ?? 0);
            }
        }
        // El total por documento se toma UNA vez de `sales.total` (no de la suma
        // de líneas filtradas) para que cuadre con caja aunque el reporte esté
        // filtrado a un producto o rango que no cubra toda la venta.
        $saleIds = array_keys($porDocumento);
        if ($saleIds) {
            $totales = DB::table('sales')->whereIn('id', $saleIds)->pluck('total', 'id');
            foreach ($porDocumento as $sid => &$doc) {
                $doc['total'] = round((float) ($totales[$sid] ?? 0), 2);
                $pm = $doc['metodo_pago'] ?: 'sin_pago';
                $pagos[$pm] = ($pagos[$pm] ?? 0) + $doc['total'];
            }
            unset($doc);
        }
        $porDocumento = array_values($porDocumento);
        usort($porDocumento, fn ($a, $b) => strcmp($b['fecha'], $a['fecha']));

        $totalVentas = round(array_sum(array_column($porDocumento, 'total')), 2);
        $base = round($totalVentas / 1.18, 2);
        $igv = round($totalVentas - $base, 2);
        $porPago = [];
        foreach ($pagos as $metodo => $monto) $porPago[] = ['metodo' => $metodo, 'total' => round($monto, 2)];
        usort($porPago, fn ($a, $b) => $b['total'] <=> $a['total']);

        return [
            'filtros' => ['date_from' => $from, 'date_to' => $to, 'por_cobrar' => $porCobrar],
            'consolidado' => $consolidado,
            'por_categoria' => $porCategoria,
            'por_producto' => $porProducto,
            'por_documento' => $porDocumento,
            'resumen' => [
                'documentos' => count($porDocumento),
                'total' => $totalVentas,
                'base' => $base,
                'igv' => $igv,
                'por_pago' => $porPago,
            ],
        ];
    }

    /** Filas de una vista del reporte de ventas, ya listas para exportar:
     *  [titulo, cabeceras[], filas[], alineación derecha desde col N]. */
    private function ventasVista(array $d, string $vista): array
    {
        $m2 = fn ($n) => 'S/ ' . number_format((float) $n, 2, '.', ',');
        $k2 = fn ($n) => number_format((float) $n, 2, '.', ',') . ' kg';

        if ($vista === 'categoria') {
            $filas = [];
            foreach ($d['por_categoria'] as $c) {
                $filas[] = [$c['categoria'], $k2($c['cantidad_kg']), $c['pct_kg'] . '%', $m2($c['total']), $c['pct_total'] . '%'];
                foreach ($c['productos'] as $p) {
                    $filas[] = ['   • ' . $p['producto'], $k2($p['cantidad_kg']), '', $m2($p['total']), ''];
                }
            }
            return ['Ventas por categoría', ['Categoría / producto', 'Kilos', '% kilos', 'Total', '% soles'], $filas, 1];
        }

        if ($vista === 'producto') {
            $filas = array_map(fn ($p) => [
                $p['producto'], $p['categoria'] ?? '—', $k2($p['cantidad_kg']), $m2($p['precio_promedio']), $m2($p['total']),
            ], $d['por_producto']);
            // Consolidado del periodo. El precio NO se suma: sumar los promedios
            // de cada producto no da un precio. Se pondera (total ÷ kilos).
            $tKg = array_sum(array_column($d['por_producto'], 'cantidad_kg'));
            $tSo = array_sum(array_column($d['por_producto'], 'total'));
            $filas[] = ['CONSOLIDADO (' . count($d['por_producto']) . ' productos)', '',
                        $k2($tKg), $m2($tKg > 0 ? $tSo / $tKg : 0), $m2($tSo)];
            return ['Ventas por producto', ['Producto', 'Categoría', 'Kilos', 'Precio prom. pond.', 'Total'], $filas, 2];
        }

        if ($vista === 'documento') {
            $tipos = ['boleta' => 'Boleta', 'factura' => 'Factura', 'nota' => 'Nota de venta',
                      'nota_venta' => 'Nota de venta', 'nota_credito' => 'Nota de crédito', 'nota_debito' => 'Nota de débito'];
            $filas = array_map(fn ($x) => [
                $x['fecha'], $x['num_doc'], $tipos[$x['tipo']] ?? ($x['tipo'] ?: '—'),
                $x['metodo_pago'] === 'fiado' ? 'A crédito' : ucfirst((string) ($x['metodo_pago'] ?: '—')), $m2($x['total']),
            ], $d['por_documento']);
            $filas[] = ['CONSOLIDADO', count($d['por_documento']) . ' doc.', '', '',
                        $m2(array_sum(array_column($d['por_documento'], 'total')))];
            return ['Ventas por documento', ['Fecha', 'Num-Doc', 'Tipo', 'Pago', 'Total'], $filas, 4];
        }

        // consolidado (por defecto): tipo de documento → sus categorías
        $tipos = ['boleta' => 'BOLETA', 'factura' => 'FACTURA', 'nota' => 'NOTA DE VENTA', 'nota_venta' => 'NOTA DE VENTA'];
        $filas = [];
        $tk = 0; $ts = 0; $td = 0;
        foreach ($d['consolidado'] as $t) {
            $filas[] = [$tipos[$t['tipo']] ?? strtoupper((string) $t['tipo']), (string) $t['documentos'], $k2($t['cantidad_kg']), $m2($t['total']), ''];
            foreach ($t['categorias'] as $c) {
                $filas[] = ['   └ ' . $c['categoria'], '', $k2($c['cantidad_kg']), $m2($c['total']), $c['pct'] . '%'];
            }
            $tk += $t['cantidad_kg']; $ts += $t['total']; $td += $t['documentos'];
        }
        $filas[] = ['TOTAL GENERAL', (string) $td, $k2($tk), $m2($ts), '100%'];
        return ['Consolidado por tipo de documento', ['Tipo de documento / categoría', 'Docs.', 'Kilos', 'Total', '%'], $filas, 1];
    }

    // ── 4b) Reporte de ventas → Excel (respeta la pestaña activa) ───────────
    public function ventasExcel(Request $request)
    {
        $g = $this->ventasGuard($request);
        if (! is_int($g)) return $g;
        $d = $this->ventasData($request, $g);
        $vista = (string) $request->query('vista', 'consolidado');
        [$titulo, $heads, $filas] = $this->ventasVista($d, $vista);
        $c = $this->company();

        $h = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="UTF-8">'
            . '<style>td,th{border:1px solid #999;padding:4px 6px;font-size:12px}'
            . 'th{background:#1e3a8a;color:#fff;font-weight:bold}.r{text-align:right}</style></head><body>';
        $h .= '<h2>' . $this->e($c->nombre_comercial ?? 'Frigorífico') . ' — ' . $this->e($titulo) . '</h2>';
        $h .= '<p>Periodo: ' . $this->e($d['filtros']['date_from']) . ' al ' . $this->e($d['filtros']['date_to'])
            . ($d['filtros']['por_cobrar'] ? ' &nbsp;|&nbsp; <b>Solo ventas al crédito</b>' : '')
            . ' &nbsp;|&nbsp; Generado: ' . date('d/m/Y H:i') . '</p>';
        $h .= '<table><tr>';
        foreach ($heads as $x) $h .= '<th>' . $this->e($x) . '</th>';
        $h .= '</tr>';
        foreach ($filas as $f) {
            $h .= '<tr>';
            foreach ($f as $i => $v) $h .= '<td' . ($i > 0 ? ' class="r"' : '') . '>' . $this->e($v) . '</td>';
            $h .= '</tr>';
        }
        $h .= '</table></body></html>';

        return response($h, 200, [
            'Content-Type'        => 'application/vnd.ms-excel; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="Ventas_' . $vista . '_' . $d['filtros']['date_from'] . '_' . $d['filtros']['date_to'] . '.xls"',
            'Cache-Control'       => 'max-age=0, no-cache, must-revalidate',
        ]);
    }

    // ── 4c) Reporte de ventas → PDF (respeta la pestaña activa) ─────────────
    public function ventasPdf(Request $request)
    {
        $g = $this->ventasGuard($request);
        if (! is_int($g)) return $g;
        $d = $this->ventasData($request, $g);
        $vista = (string) $request->query('vista', 'consolidado');
        [$titulo, $heads, $filas, $rDesde] = $this->ventasVista($d, $vista);

        $pdf = $this->newPdf('P');
        $this->header($pdf, mb_strtoupper($titulo));
        $pdf->SetFont('Helvetica', '', 9);
        $pdf->Cell(0, 5, $this->t('Periodo: ' . $d['filtros']['date_from'] . ' al ' . $d['filtros']['date_to']
            . ($d['filtros']['por_cobrar'] ? '   |   Solo ventas al crédito' : '')), 0, 1);
        $pdf->Ln(2);

        $n = count($heads);
        $wPrimera = 74;
        $resto = (190 - $wPrimera) / max(1, $n - 1);
        $w = array_merge([$wPrimera], array_fill(0, $n - 1, $resto));

        $pdf->SetFont('Helvetica', 'B', 8);
        $pdf->SetFillColor(30, 58, 138); $pdf->SetTextColor(255, 255, 255);
        foreach ($heads as $i => $hh) $pdf->Cell($w[$i], 7, $this->t($hh), 1, 0, 'C', true);
        $pdf->Ln();
        $pdf->SetTextColor(0, 0, 0);

        foreach ($filas as $f) {
            $primera = (string) ($f[0] ?? '');
            $esHijo = str_starts_with($primera, '   ');
            $esTotal = str_starts_with($primera, 'TOTAL');
            $pdf->SetFont('Helvetica', ($esHijo ? '' : 'B'), $esHijo ? 7.5 : 8);
            if ($esTotal) $pdf->SetFillColor(220, 245, 223);
            foreach ($f as $i => $v) {
                $pdf->Cell($w[$i], 6, $this->t($v), 1, 0, ($i >= $rDesde ? 'R' : 'L'), $esTotal);
            }
            $pdf->Ln();
        }

        return $this->pdfResponse($pdf, 'Ventas_' . $vista . '_' . $d['filtros']['date_from'] . '_' . $d['filtros']['date_to'] . '.pdf');
    }

    // ── 7) Reporte de Producto Vendido ─────────────────────────────────────
    // Réplica del reporte que el cliente usa hoy en su sistema anterior:
    // productos agrupados por tipo de venta, con cantidad, precio y total;
    // luego el resumen de Pagos por método y el de Impuestos.
    // El IGV se calcula POR PRODUCTO según products.igv_condition — en el
    // reporte del cliente solo algunas líneas llevan el sello [IGV] y la base
    // imponible es bastante menor que el total, porque la carne suele ir
    // exonerada. Calcularlo sobre el total sería incorrecto.
    private function productoVendidoData(Request $request, int $cid): array
    {
        $from = $request->query('date_from') ?: now()->toDateString();
        $to   = $request->query('date_to') ?: now()->toDateString();

        $q = DB::table('sale_items as si')
            ->join('sales as s', 's.id', '=', 'si.sale_id')
            ->leftJoin('products as p', 'p.id', '=', 'si.product_id')
            ->leftJoin('categories as c', 'c.id', '=', 'p.category_id')
            ->leftJoin('users as u', 'u.id', '=', 's.user_id')
            ->where('s.company_id', $cid)
            ->whereBetween('s.created_at', ["{$from} 00:00:00", "{$to} 23:59:59"]);

        if (Schema::hasColumn('sales', 'status')) {
            $q->where(function ($w) {
                $w->whereNull('s.status')->orWhereNotIn('s.status', ['anulado', 'anulada', 'cancelado', 'cancelada']);
            });
        }
        if ($request->filled('user_id'))       $q->where('s.user_id', (int) $request->query('user_id'));
        if ($request->filled('document_type')) $q->where('s.document_type', $request->query('document_type'));

        $rows = $q->select(
            's.id as sale_id', 's.document_type', 's.payment_method', 's.total as venta_total',
            DB::raw("COALESCE(u.name, 'Sin usuario') as usuario"),
            DB::raw("COALESCE(si.product_name, p.name, 'Producto') as producto"),
            DB::raw("COALESCE(c.name, 'Sin categoría') as categoria"),
            DB::raw("COALESCE(p.igv_condition, 'gravado') as igv_condition"),
            'si.qty', 'si.unit_price', 'si.total'
        )->limit(20000)->get();

        // ── Grupos por tipo de venta, con sus productos ──────────────────────
        $tipos = ['boleta' => 'BOLETA', 'factura' => 'FACTURA', 'nota' => 'NOTA DE VENTA', 'nota_venta' => 'NOTA DE VENTA'];
        $grupos = [];
        $pagos = [];
        $igvTotal = 0.0; $baseGravada = 0.0; $exonerado = 0.0;
        $docs = [];

        foreach ($rows as $r) {
            $g = $tipos[$r->document_type] ?? strtoupper((string) ($r->document_type ?: 'SIN TIPO'));
            if (! isset($grupos[$g])) $grupos[$g] = ['grupo' => $g, 'cantidad' => 0.0, 'total' => 0.0, 'productos' => []];
            $k = $r->producto . '|' . $r->igv_condition . '|' . $r->unit_price;
            if (! isset($grupos[$g]['productos'][$k])) {
                $grupos[$g]['productos'][$k] = [
                    'producto'  => $r->producto,
                    'categoria' => $r->categoria,
                    'grava_igv' => $r->igv_condition === 'gravado',
                    'precio'    => round((float) $r->unit_price, 2),
                    'cantidad'  => 0.0,
                    'total'     => 0.0,
                ];
            }
            $grupos[$g]['productos'][$k]['cantidad'] += (float) $r->qty;
            $grupos[$g]['productos'][$k]['total'] += (float) $r->total;
            $grupos[$g]['cantidad'] += (float) $r->qty;
            $grupos[$g]['total'] += (float) $r->total;

            // Impuestos por línea, según la condición del producto
            $t = (float) $r->total;
            if ($r->igv_condition === 'gravado') {
                $b = $t / 1.18;
                $baseGravada += $b;
                $igvTotal += $t - $b;
            } else {
                $exonerado += $t;
            }
            $docs[(int) $r->sale_id] = ['metodo' => $r->payment_method, 'total' => (float) $r->venta_total];
        }

        // Pagos: se toma UNA vez por documento (no por línea) para no multiplicar.
        foreach ($docs as $d) {
            $m = $d['metodo'] ?: 'sin_pago';
            $pagos[$m] = ($pagos[$m] ?? 0) + $d['total'];
        }

        $salida = [];
        $totCant = 0.0; $totSoles = 0.0;
        foreach ($grupos as $g) {
            $prods = array_values($g['productos']);
            foreach ($prods as &$p) {
                $p['cantidad'] = round($p['cantidad'], 2);
                $p['total'] = round($p['total'], 2);
            }
            unset($p);
            usort($prods, fn ($a, $b) => $b['total'] <=> $a['total']);
            $salida[] = [
                'grupo'     => $g['grupo'],
                'cantidad'  => round($g['cantidad'], 2),
                'total'     => round($g['total'], 2),
                'productos' => $prods,
            ];
            $totCant += $g['cantidad'];
            $totSoles += $g['total'];
        }
        usort($salida, fn ($a, $b) => $b['total'] <=> $a['total']);

        $porPago = [];
        foreach ($pagos as $m => $v) $porPago[] = ['metodo' => $m, 'total' => round($v, 2)];
        usort($porPago, fn ($a, $b) => $b['total'] <=> $a['total']);

        return [
            'filtros' => [
                'date_from' => $from, 'date_to' => $to,
                'user_id' => $request->query('user_id'),
                'usuario' => $request->filled('user_id')
                    ? (DB::table('users')->where('id', (int) $request->query('user_id'))->value('name') ?: 'Usuario')
                    : 'Todos',
                'document_type' => $request->query('document_type'),
            ],
            'grupos'    => $salida,
            'totales'   => ['cantidad' => round($totCant, 2), 'total' => round($totSoles, 2)],
            'pagos'     => $porPago,
            'impuestos' => [
                'igv'        => round($igvTotal, 2),
                'base'       => round($baseGravada, 2),
                'exonerado'  => round($exonerado, 2),
                'total'      => round($totSoles, 2),
            ],
        ];
    }

    public function productoVendido(Request $request)
    {
        $g = $this->ventasGuard($request);
        if (! is_int($g)) return $g;
        return response()->json($this->productoVendidoData($request, $g));
    }

    /** Usuarios que registraron ventas, para el filtro del reporte. */
    public function vendedores()
    {
        $cid = $this->companyId();
        if (! $cid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $rows = DB::table('sales as s')->leftJoin('users as u', 'u.id', '=', 's.user_id')
            ->where('s.company_id', $cid)->whereNotNull('s.user_id')
            ->distinct()->select('s.user_id as id', DB::raw("COALESCE(u.name,'Usuario') as nombre"))
            ->orderBy('nombre')->get();
        return response()->json(['vendedores' => $rows]);
    }

    public function productoVendidoExcel(Request $request)
    {
        $g = $this->ventasGuard($request);
        if (! is_int($g)) return $g;
        $d = $this->productoVendidoData($request, $g);
        $c = $this->company();
        $m2 = fn ($n) => 'S/ ' . number_format((float) $n, 2, '.', ',');
        $n2 = fn ($n) => number_format((float) $n, 2, '.', ',');

        $h = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="UTF-8">'
            . '<style>td,th{border:1px solid #999;padding:4px 6px;font-size:12px}'
            . 'th{background:#1e3a8a;color:#fff;font-weight:bold}.r{text-align:right}.b{font-weight:bold}</style></head><body>';
        $h .= '<h3>' . $this->e($c->razon_social ?? '') . '<br>' . $this->e($c->nombre_comercial ?? '')
            . '<br>RUC ' . $this->e($c->ruc ?? '') . '</h3>';
        $h .= '<h2>REPORTE DE PRODUCTO VENDIDO</h2>';
        $h .= '<p>Fecha Inicio: ' . $this->e($d['filtros']['date_from']) . '<br>Fecha Fin: ' . $this->e($d['filtros']['date_to'])
            . '<br>Usuario: ' . $this->e($d['filtros']['usuario']) . '</p>';
        $h .= '<table><tr><th>Producto</th><th>Cant.</th><th>Precio</th><th>Total</th></tr>';
        foreach ($d['grupos'] as $g2) {
            $h .= '<tr><td colspan="4" class="b">' . $this->e($g2['grupo']) . '</td></tr>';
            foreach ($g2['productos'] as $p) {
                $h .= '<tr><td>' . $this->e($p['producto']) . ($p['grava_igv'] ? ' [IGV]' : '') . '</td>'
                    . '<td class="r">' . $n2($p['cantidad']) . '</td>'
                    . '<td class="r">' . $m2($p['precio']) . '</td>'
                    . '<td class="r">' . $m2($p['total']) . '</td></tr>';
            }
            $h .= '<tr class="b"><td class="r">' . $this->e($g2['grupo']) . ':</td><td class="r">' . $n2($g2['cantidad'])
                . '</td><td></td><td class="r">' . $m2($g2['total']) . '</td></tr>';
        }
        $h .= '<tr class="b"><td class="r">TOTAL GENERAL:</td><td class="r">' . $n2($d['totales']['cantidad'])
            . '</td><td></td><td class="r">' . $m2($d['totales']['total']) . '</td></tr></table>';

        $h .= '<h3>Pagos</h3><table><tr><th>Método de Pago</th><th>Monto</th></tr>';
        foreach ($d['pagos'] as $p) {
            $h .= '<tr><td>' . $this->e($p['metodo'] === 'fiado' ? 'A crédito' : ucfirst((string) $p['metodo']))
                . '</td><td class="r">' . $m2($p['total']) . '</td></tr>';
        }
        $h .= '<tr class="b"><td class="r">TOTAL:</td><td class="r">' . $m2($d['totales']['total']) . '</td></tr></table>';

        $h .= '<h3>Impuestos</h3><table><tr><th>Impuesto</th><th>Importe Impuesto</th><th>Importe Base</th></tr>';
        $h .= '<tr><td>I.G.V. 18%</td><td class="r">' . $m2($d['impuestos']['igv']) . '</td><td class="r">' . $m2($d['impuestos']['base']) . '</td></tr>';
        if ($d['impuestos']['exonerado'] > 0) {
            $h .= '<tr><td>Exonerado / inafecto</td><td class="r">S/ 0.00</td><td class="r">' . $m2($d['impuestos']['exonerado']) . '</td></tr>';
        }
        $h .= '<tr class="b"><td class="r">TOTAL:</td><td class="r">' . $m2($d['impuestos']['igv']) . '</td><td></td></tr></table>';
        $h .= '</body></html>';

        return response($h, 200, [
            'Content-Type'        => 'application/vnd.ms-excel; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="Producto_vendido_' . $d['filtros']['date_from'] . '_' . $d['filtros']['date_to'] . '.xls"',
            'Cache-Control'       => 'max-age=0, no-cache, must-revalidate',
        ]);
    }

    public function productoVendidoPdf(Request $request)
    {
        $g = $this->ventasGuard($request);
        if (! is_int($g)) return $g;
        $d = $this->productoVendidoData($request, $g);
        $m2 = fn ($n) => 'S/ ' . number_format((float) $n, 2, '.', ',');
        $n2 = fn ($n) => number_format((float) $n, 2, '.', ',');

        $pdf = $this->newPdf('P');
        $this->header($pdf, 'REPORTE DE PRODUCTO VENDIDO');
        $pdf->SetFont('Helvetica', '', 9);
        $pdf->Cell(0, 5, $this->t('Fecha Inicio: ' . $d['filtros']['date_from']), 0, 1);
        $pdf->Cell(0, 5, $this->t('Fecha Fin: ' . $d['filtros']['date_to']), 0, 1);
        $pdf->Cell(0, 5, $this->t('Usuario: ' . $d['filtros']['usuario']), 0, 1);
        $pdf->Ln(2);

        $w = [98, 26, 30, 36];
        $pdf->SetFont('Helvetica', 'B', 8);
        $pdf->SetFillColor(30, 58, 138); $pdf->SetTextColor(255, 255, 255);
        foreach (['Producto', 'Cant.', 'Precio', 'Total'] as $i => $hh) $pdf->Cell($w[$i], 7, $this->t($hh), 1, 0, 'C', true);
        $pdf->Ln();
        $pdf->SetTextColor(0, 0, 0);

        foreach ($d['grupos'] as $g2) {
            $pdf->SetFont('Helvetica', 'B', 8);
            $pdf->Cell(array_sum($w), 6, $this->t($g2['grupo']), 1, 1, 'L');
            $pdf->SetFont('Helvetica', '', 8);
            foreach ($g2['productos'] as $p) {
                $nom = $p['producto'] . ($p['grava_igv'] ? ' [IGV]' : '');
                $pdf->Cell($w[0], 6, $this->t($nom), 1, 0, 'L');
                $pdf->Cell($w[1], 6, $this->t($n2($p['cantidad'])), 1, 0, 'R');
                $pdf->Cell($w[2], 6, $this->t($m2($p['precio'])), 1, 0, 'R');
                $pdf->Cell($w[3], 6, $this->t($m2($p['total'])), 1, 1, 'R');
            }
            $pdf->SetFont('Helvetica', 'B', 8);
            $pdf->SetFillColor(235, 240, 245);
            $pdf->Cell($w[0], 6, $this->t($g2['grupo'] . ':'), 1, 0, 'R', true);
            $pdf->Cell($w[1], 6, $this->t($n2($g2['cantidad'])), 1, 0, 'R', true);
            $pdf->Cell($w[2], 6, '', 1, 0, 'R', true);
            $pdf->Cell($w[3], 6, $this->t($m2($g2['total'])), 1, 1, 'R', true);
        }
        $pdf->SetFillColor(220, 245, 223);
        $pdf->Cell($w[0], 7, $this->t('TOTAL GENERAL:'), 1, 0, 'R', true);
        $pdf->Cell($w[1], 7, $this->t($n2($d['totales']['cantidad'])), 1, 0, 'R', true);
        $pdf->Cell($w[2], 7, '', 1, 0, 'R', true);
        $pdf->Cell($w[3], 7, $this->t($m2($d['totales']['total'])), 1, 1, 'R', true);
        $pdf->Ln(4);

        $pdf->SetFont('Helvetica', 'B', 10);
        $pdf->Cell(0, 6, $this->t('Pagos'), 0, 1);
        $pdf->SetFont('Helvetica', '', 8);
        foreach ($d['pagos'] as $p) {
            $pdf->Cell(120, 6, $this->t($p['metodo'] === 'fiado' ? 'A crédito' : ucfirst((string) $p['metodo'])), 1, 0, 'L');
            $pdf->Cell(70, 6, $this->t($m2($p['total'])), 1, 1, 'R');
        }
        $pdf->SetFont('Helvetica', 'B', 8);
        $pdf->Cell(120, 6, $this->t('TOTAL:'), 1, 0, 'R');
        $pdf->Cell(70, 6, $this->t($m2($d['totales']['total'])), 1, 1, 'R');
        $pdf->Ln(4);

        $pdf->SetFont('Helvetica', 'B', 10);
        $pdf->Cell(0, 6, $this->t('Impuestos'), 0, 1);
        $pdf->SetFont('Helvetica', 'B', 8);
        foreach (['Impuesto' => 80, 'Importe Impuesto' => 55, 'Importe Base' => 55] as $hh => $ww) {
            $pdf->Cell($ww, 6, $this->t($hh), 1, 0, 'C');
        }
        $pdf->Ln();
        $pdf->SetFont('Helvetica', '', 8);
        $pdf->Cell(80, 6, $this->t('I.G.V. 18%'), 1, 0, 'L');
        $pdf->Cell(55, 6, $this->t($m2($d['impuestos']['igv'])), 1, 0, 'R');
        $pdf->Cell(55, 6, $this->t($m2($d['impuestos']['base'])), 1, 1, 'R');
        if ($d['impuestos']['exonerado'] > 0) {
            $pdf->Cell(80, 6, $this->t('Exonerado / inafecto'), 1, 0, 'L');
            $pdf->Cell(55, 6, $this->t('S/ 0.00'), 1, 0, 'R');
            $pdf->Cell(55, 6, $this->t($m2($d['impuestos']['exonerado'])), 1, 1, 'R');
        }
        $pdf->SetFont('Helvetica', 'B', 8);
        $pdf->Cell(80, 6, $this->t('TOTAL:'), 1, 0, 'R');
        $pdf->Cell(55, 6, $this->t($m2($d['impuestos']['igv'])), 1, 0, 'R');
        $pdf->Cell(55, 6, '', 1, 1, 'R');

        return $this->pdfResponse($pdf, 'Producto_vendido_' . $d['filtros']['date_from'] . '_' . $d['filtros']['date_to'] . '.pdf');
    }

    // ── 5) Top 10 más vendidos + disponibilidad en kilos + semáforo ─────────
    // Es el reporte matutino del informe (3.4), pero como panel del dashboard
    // en vez de correo: al cliente le interesa esto, no el segundo reporte
    // (ventas/margen de ayer) que también manda MorningReportController.
    // NUEVO y aislado — no toca MorningReportController.php.
    public function topVendidosKg(Request $request)
    {
        $cid = $this->companyId();
        if (! $cid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Schema::hasTable('sales') || ! Schema::hasTable('sale_items')) {
            return response()->json(['message' => 'Ventas no está migrado en esta instancia.'], 400);
        }

        $dias = max(1, min(90, (int) $request->query('dias', 30)));
        $desde = now()->subDays($dias);

        $q = DB::table('sale_items as si')
            ->join('sales as s', 's.id', '=', 'si.sale_id')
            ->join('products as p', 'p.id', '=', 'si.product_id')
            ->where('s.company_id', $cid)
            ->where('s.created_at', '>=', $desde);
        if (Schema::hasColumn('sales', 'status')) {
            $q->where(function ($w) {
                $w->whereNull('s.status')->orWhereNotIn('s.status', ['anulado', 'anulada', 'cancelado', 'cancelada']);
            });
        }
        $top = $q->selectRaw('p.id as product_id, p.name as producto, SUM(si.qty) as vendido_kg')
            ->groupBy('p.id', 'p.name')
            ->orderByDesc('vendido_kg')
            ->limit(10)->get();

        if ($top->isEmpty()) return response()->json(['dias' => $dias, 'productos' => []]);

        $ids = $top->pluck('product_id')->all();
        $hasPeso = Schema::hasColumn('product_lots', 'peso_kg');
        $stock = DB::table('product_lots as l')
            ->whereIn('l.product_id', $ids)
            ->selectRaw('l.product_id, SUM(COALESCE(' . ($hasPeso ? 'l.peso_kg,' : '') . ' l.qty_available, l.qty, l.stock, 0)) as kg')
            ->groupBy('l.product_id')->pluck('kg', 'product_id');

        $productos = $top->map(function ($r) use ($stock) {
            $kg = round((float) ($stock[$r->product_id] ?? 0), 1);
            if ($kg <= 0)      { $nivel = 'sin_stock'; $mensaje = 'Sin stock'; }
            elseif ($kg < 50)  { $nivel = 'critico';   $mensaje = 'Stock bajo'; }
            elseif ($kg < 100) { $nivel = 'alerta';     $mensaje = 'Alerta'; }
            else               { $nivel = 'ok';         $mensaje = 'OK'; }
            return [
                'producto'   => $r->producto,
                'vendido_kg' => round((float) $r->vendido_kg, 1),
                'stock_kg'   => $kg,
                'nivel'      => $nivel,
                'mensaje'    => $mensaje,
            ];
        })->values();

        return response()->json(['dias' => $dias, 'productos' => $productos]);
    }

    // ── 6) Valorización de stock y utilidad bruta, por categoría ────────────
    // Replica el Excel del cliente (kilos, costo/venta por kilo, vendido y
    // utilidad, agrupado por categoría), fórmula idéntica, sobre datos reales:
    //   comprado_kg       = stock_kg + vendido_kg — el Excel no guarda un
    //                       campo de "total comprado" aparte; lo reconstruye
    //                       de la misma manera que su propia hoja (sobrante =
    //                       comprado − vendido), así que se despeja igual acá
    //                       con datos 100% reales (product_lots + sale_items).
    //   stock_kg          = stock ACTUAL en cámara (product_lots) = "sobrante".
    //   valor_stock_costo = comprado_kg × costo_kg (igual que el Excel: total
    //                       comprado a precio de costo, no solo lo que sobra).
    //   utilidad_bruta    = venta_soles del periodo − valor_stock_costo
    //                       (misma fórmula que el Excel: venta del periodo
    //                       menos el valor a costo de lo comprado).
    // "Marca" no está en el reporte: el catálogo aún no tiene ese campo.
    public function reporteValorizacion(Request $request)
    {
        $cid = $this->companyId();
        if (! $cid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        return response()->json($this->valorizacionData($request, $cid));
    }

    /** Cálculo compartido por las 3 salidas: JSON, Excel y PDF. */
    private function valorizacionData(Request $request, int $cid): array
    {
        $from = $request->query('date_from') ?: now()->startOfMonth()->toDateString();
        $to = $request->query('date_to') ?: now()->toDateString();

        $hasPeso = Schema::hasColumn('product_lots', 'peso_kg');
        $stockRows = DB::table('product_lots as l')
            ->join('products as p', 'p.id', '=', 'l.product_id')
            ->where('p.company_id', $cid)
            ->whereRaw(ProductoVigente::sql('p')) // solo productos vigentes (excluye dados de baja)
            ->selectRaw('l.product_id, SUM(COALESCE(' . ($hasPeso ? 'l.peso_kg,' : '') . ' l.qty_available, l.qty, l.stock, 0)) as stock_kg')
            ->groupBy('l.product_id')->pluck('stock_kg', 'product_id');

        $ventaRows = collect();
        if (Schema::hasTable('sales') && Schema::hasTable('sale_items')) {
            $vq = DB::table('sale_items as si')
                ->join('sales as s', 's.id', '=', 'si.sale_id')
                ->where('s.company_id', $cid)
                ->whereBetween('s.created_at', ["{$from} 00:00:00", "{$to} 23:59:59"]);
            if (Schema::hasColumn('sales', 'status')) {
                $vq->where(function ($w) {
                    $w->whereNull('s.status')->orWhereNotIn('s.status', ['anulado', 'anulada', 'cancelado', 'cancelada']);
                });
            }
            $ventaRows = $vq->selectRaw('si.product_id, SUM(si.qty) as vendido_kg, SUM(si.total) as venta_soles')
                ->groupBy('si.product_id')->get()->keyBy('product_id');
        }

        $productos = DB::table('products as p')
            ->leftJoin('categories as c', 'c.id', '=', 'p.category_id')
            ->where('p.company_id', $cid)
            ->whereRaw(ProductoVigente::sql('p')) // solo productos vigentes (excluye dados de baja)
            ->select('p.id', 'p.name', 'p.cost', 'p.price', DB::raw("COALESCE(c.name, 'Sin categoría') as categoria"))
            ->orderBy('c.name')->orderBy('p.name')
            ->get();

        $porCategoria = [];
        foreach ($productos as $p) {
            $cat = $p->categoria;
            if (! isset($porCategoria[$cat])) $porCategoria[$cat] = ['categoria' => $cat, 'productos' => []];
            $stockKg = round((float) ($stockRows[$p->id] ?? 0), 1);
            $venta = $ventaRows[$p->id] ?? null;
            $vendidoKg = round((float) ($venta->vendido_kg ?? 0), 1);
            $ventaSoles = round((float) ($venta->venta_soles ?? 0), 2);
            $costoKg = (float) $p->cost;
            // Cantidad comprada = stock actual (sobrante) + vendido en el
            // periodo — misma relación que usa el Excel del cliente
            // (sobrante = comprado − vendido), reconstruida con datos reales
            // en vez de un campo de "total comprado" que el sistema no lleva.
            $compradoKg = round($stockKg + $vendidoKg, 1);
            $valorStockCosto = round($compradoKg * $costoKg, 2);
            $porCategoria[$cat]['productos'][] = [
                'producto'          => $p->name,
                'comprado_kg'       => $compradoKg,
                'stock_kg'          => $stockKg,
                'costo_kg'          => $costoKg,
                'precio_venta_kg'   => (float) $p->price,
                'vendido_kg'        => $vendidoKg,
                'venta_soles'       => $ventaSoles,
                'valor_stock_costo' => $valorStockCosto,
            ];
        }

        $categorias = [];
        $totGen = ['comprado_kg' => 0.0, 'stock_kg' => 0.0, 'valor_stock_costo' => 0.0, 'vendido_kg' => 0.0, 'venta_soles' => 0.0];
        foreach ($porCategoria as $cat) {
            $tot = ['comprado_kg' => 0.0, 'stock_kg' => 0.0, 'valor_stock_costo' => 0.0, 'vendido_kg' => 0.0, 'venta_soles' => 0.0];
            foreach ($cat['productos'] as $p) {
                $tot['comprado_kg'] += $p['comprado_kg'];
                $tot['stock_kg'] += $p['stock_kg'];
                $tot['valor_stock_costo'] += $p['valor_stock_costo'];
                $tot['vendido_kg'] += $p['vendido_kg'];
                $tot['venta_soles'] += $p['venta_soles'];
            }
            $tot['utilidad_bruta'] = round($tot['venta_soles'] - $tot['valor_stock_costo'], 2);
            foreach (['comprado_kg', 'stock_kg', 'valor_stock_costo', 'vendido_kg', 'venta_soles'] as $k) $tot[$k] = round($tot[$k], 2);
            $cat['totales'] = $tot;
            $categorias[] = $cat;
            foreach (['comprado_kg', 'stock_kg', 'valor_stock_costo', 'vendido_kg', 'venta_soles'] as $k) $totGen[$k] += $tot[$k];
        }
        $totGen['utilidad_bruta'] = round($totGen['venta_soles'] - $totGen['valor_stock_costo'], 2);
        foreach (['comprado_kg', 'stock_kg', 'valor_stock_costo', 'vendido_kg', 'venta_soles'] as $k) $totGen[$k] = round($totGen[$k], 2);

        return [
            'filtros'           => ['date_from' => $from, 'date_to' => $to],
            'categorias'        => $categorias,
            'totales_generales' => $totGen,
        ];
    }

    /** Escapado para el HTML que Excel abre como hoja de cálculo. */
    private function e($v): string
    {
        return htmlspecialchars((string) $v, ENT_QUOTES, 'UTF-8');
    }

    // ── 6b) Valorización → Excel (mismo layout que la "Vista Excel") ────────
    public function valorizacionExcel(Request $request)
    {
        $cid = $this->companyId();
        if (! $cid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $d = $this->valorizacionData($request, $cid);
        $c = $this->company();
        $nf2 = fn ($n) => number_format((float) $n, 2, '.', ',');
        $nf1 = fn ($n) => number_format((float) $n, 2, '.', ',');

        $h = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="UTF-8">'
            . '<style>td,th{border:1px solid #999;padding:4px 6px;font-size:12px}'
            . '.hd{background:#1e3a8a;color:#fff;font-weight:bold}.hl{background:#dcf5df;font-weight:bold}'
            . '.t{font-weight:bold}.r{text-align:right}</style></head><body>';
        $h .= '<h2>' . $this->e($c->nombre_comercial ?? 'Frigorífico') . ' — Valorización de stock y utilidad</h2>';
        $h .= '<p>Periodo: ' . $this->e($d['filtros']['date_from']) . ' al ' . $this->e($d['filtros']['date_to'])
            . ' &nbsp;|&nbsp; Generado: ' . date('d/m/Y H:i') . '</p>';

        foreach ($d['categorias'] as $cat) {
            $t = $cat['totales'];
            $h .= '<table><tr><td class="hd" colspan="7">' . $this->e(mb_strtoupper($cat['categoria'])) . '</td></tr>';
            $h .= '<tr class="hd"><td>Descripción</td><td>Marca</td><td>Cantidad expresada en kilos</td>'
                . '<td>Precio Costo x Kilo</td><td>Precio Venta</td><td>Compra expresada en Kilos</td><td>Venta Diaria</td></tr>';
            foreach ($cat['productos'] as $p) {
                $h .= '<tr><td>' . $this->e($p['producto']) . '</td><td>' . $this->e($p['producto']) . '</td>'
                    . '<td class="r">' . $nf1($p['comprado_kg']) . '</td>'
                    . '<td class="r">S/ ' . $nf2($p['costo_kg']) . '</td>'
                    . '<td class="r">S/ ' . $nf2($p['precio_venta_kg']) . '</td>'
                    . '<td class="r">' . $nf1($p['vendido_kg']) . '</td>'
                    . '<td class="r">S/ ' . $nf2($p['venta_soles']) . '</td></tr>';
            }
            $h .= '<tr><td class="t" colspan="2">TOTAL de ' . $this->e(mb_strtoupper($cat['categoria'])) . ' EN STOCK COMPRADAS</td>'
                . '<td class="r" colspan="5">' . $nf1($t['comprado_kg']) . '</td></tr>';
            foreach ($cat['productos'] as $p) {
                $h .= '<tr><td colspan="2">CANTIDAD SOBRANTE EN KILOS ' . $this->e($p['producto']) . '</td>'
                    . '<td class="r" colspan="5">' . $nf1($p['stock_kg']) . '</td></tr>';
            }
            $h .= '<tr class="hl"><td colspan="2">CANTIDAD TOTAL DE SOBRANTE STOCK KILOS</td>'
                . '<td class="r" colspan="5">' . $nf1($t['stock_kg']) . '</td></tr>';
            foreach ($cat['productos'] as $p) {
                $h .= '<tr><td colspan="2">KILOS EXPRESADO EN SOLES EL STOCK ' . $this->e($p['producto']) . '</td>'
                    . '<td class="r" colspan="5">S/ ' . $nf2($p['valor_stock_costo']) . '</td></tr>';
            }
            $h .= '<tr class="hl"><td colspan="2">TOTAL DE KILOS STOCK EXPRESADO EN SOLES (' . $this->e(mb_strtoupper($cat['categoria'])) . ')</td>'
                . '<td class="r" colspan="5">S/ ' . $nf2($t['valor_stock_costo']) . '</td></tr>';
            $h .= '<tr class="hl"><td colspan="2">UTILIDAD BRUTA</td>'
                . '<td class="r" colspan="5">S/ ' . $nf2($t['utilidad_bruta']) . '</td></tr>';
            $h .= '<tr><td class="t" colspan="5">CUANTOS KILOS SE VENDIO</td><td class="hl r" colspan="2">' . $nf1($t['vendido_kg']) . '</td></tr>';
            $h .= '<tr><td class="t" colspan="5">CUANTO SE VENDIO EXPRESADO EN SOLES</td><td class="hl r" colspan="2">S/ ' . $nf2($t['venta_soles']) . '</td></tr>';
            $h .= '</table><br>';
        }

        $tg = $d['totales_generales'];
        $h .= '<table><tr><td class="hd" colspan="2">REPORTE FINAL JUNTANDO TODAS LAS CATEGORIAS</td></tr>';
        $h .= '<tr><td class="t">TOTAL DE KILOS EN STOCK</td><td class="r">' . $nf1($tg['stock_kg']) . ' KILOS</td></tr>';
        $h .= '<tr><td class="t">TOTAL DE KILOS STOCK EXPRESADO EN SOLES</td><td class="r">S/ ' . $nf2($tg['valor_stock_costo']) . '</td></tr>';
        $h .= '<tr><td class="t">VENTA TOTAL DE TODOS LOS PRODUCTOS</td><td class="r">S/ ' . $nf2($tg['venta_soles']) . '</td></tr>';
        $h .= '<tr class="hl"><td>UTILIDAD BRUTA TOTAL</td><td class="r">S/ ' . $nf2($tg['utilidad_bruta']) . '</td></tr>';
        $h .= '</table></body></html>';

        return response($h, 200, [
            'Content-Type'        => 'application/vnd.ms-excel; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="Valorizacion_' . $d['filtros']['date_from'] . '_' . $d['filtros']['date_to'] . '.xls"',
            'Cache-Control'       => 'max-age=0, no-cache, must-revalidate',
        ]);
    }

    // ── 6c) Valorización → PDF (FPDF, mismo motor que las actas) ────────────
    public function valorizacionPdf(Request $request)
    {
        $cid = $this->companyId();
        if (! $cid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $d = $this->valorizacionData($request, $cid);

        $pdf = $this->newPdf('L');
        $this->header($pdf, 'VALORIZACIÓN DE STOCK Y UTILIDAD');
        $pdf->SetFont('Helvetica', '', 9);
        $pdf->Cell(0, 5, $this->t('Periodo: ' . $d['filtros']['date_from'] . ' al ' . $d['filtros']['date_to']), 0, 1);
        $pdf->Ln(2);

        $w = [58, 40, 34, 30, 30, 34, 40];
        foreach ($d['categorias'] as $cat) {
            $t = $cat['totales'];
            $pdf->SetFont('Helvetica', 'B', 9);
            $pdf->SetFillColor(30, 58, 138); $pdf->SetTextColor(255, 255, 255);
            $pdf->Cell(array_sum($w), 7, $this->t(mb_strtoupper($cat['categoria'])), 1, 1, 'L', true);

            $pdf->SetFont('Helvetica', 'B', 7.5);
            $head = ['Descripción', 'Marca', 'Cantidad (kg)', 'Costo x Kilo', 'Precio Venta', 'Compra (kg)', 'Venta Diaria'];
            foreach ($head as $i => $hh) $pdf->Cell($w[$i], 6, $this->t($hh), 1, 0, 'C', true);
            $pdf->Ln();
            $pdf->SetTextColor(0, 0, 0);
            $pdf->SetFont('Helvetica', '', 8);

            foreach ($cat['productos'] as $p) {
                $row = [
                    $p['producto'], $p['producto'], number_format($p['comprado_kg'], 2),
                    'S/ ' . number_format($p['costo_kg'], 2), 'S/ ' . number_format($p['precio_venta_kg'], 2),
                    number_format($p['vendido_kg'], 2), 'S/ ' . number_format($p['venta_soles'], 2),
                ];
                foreach ($row as $i => $v) $pdf->Cell($w[$i], 6, $this->t($v), 1, 0, ($i >= 2 ? 'R' : 'L'));
                $pdf->Ln();
            }

            $pdf->SetFont('Helvetica', 'B', 8);
            $lbl = array_sum(array_slice($w, 0, 2));
            $val = array_sum(array_slice($w, 2));
            $pdf->Cell($lbl, 6, $this->t('TOTAL EN STOCK COMPRADAS (kg)'), 1, 0, 'L');
            $pdf->Cell($val, 6, $this->t(number_format($t['comprado_kg'], 2)), 1, 1, 'R');

            $pdf->SetFont('Helvetica', '', 8);
            foreach ($cat['productos'] as $p) {
                $pdf->Cell($lbl, 6, $this->t('CANTIDAD SOBRANTE EN KILOS ' . $p['producto']), 1, 0, 'L');
                $pdf->Cell($val, 6, $this->t(number_format($p['stock_kg'], 2)), 1, 1, 'R');
            }
            $pdf->SetFont('Helvetica', 'B', 8);
            $pdf->SetFillColor(220, 245, 223);
            $pdf->Cell($lbl, 6, $this->t('CANTIDAD TOTAL DE SOBRANTE STOCK KILOS'), 1, 0, 'L', true);
            $pdf->Cell($val, 6, $this->t(number_format($t['stock_kg'], 2)), 1, 1, 'R', true);

            $pdf->SetFont('Helvetica', '', 8);
            foreach ($cat['productos'] as $p) {
                $pdf->Cell($lbl, 6, $this->t('KILOS EXPRESADO EN SOLES EL STOCK ' . $p['producto']), 1, 0, 'L');
                $pdf->Cell($val, 6, $this->t('S/ ' . number_format($p['valor_stock_costo'], 2)), 1, 1, 'R');
            }
            $pdf->SetFont('Helvetica', 'B', 8);
            $pdf->Cell($lbl, 6, $this->t('TOTAL DE KILOS STOCK EXPRESADO EN SOLES'), 1, 0, 'L', true);
            $pdf->Cell($val, 6, $this->t('S/ ' . number_format($t['valor_stock_costo'], 2)), 1, 1, 'R', true);
            $pdf->Cell($lbl, 6, $this->t('UTILIDAD BRUTA'), 1, 0, 'L', true);
            $pdf->Cell($val, 6, $this->t('S/ ' . number_format($t['utilidad_bruta'], 2)), 1, 1, 'R', true);
            $pdf->SetFont('Helvetica', '', 8);
            $pdf->Cell($lbl, 6, $this->t('CUANTOS KILOS SE VENDIO'), 1, 0, 'L');
            $pdf->Cell($val, 6, $this->t(number_format($t['vendido_kg'], 2)), 1, 1, 'R');
            $pdf->Cell($lbl, 6, $this->t('CUANTO SE VENDIO EXPRESADO EN SOLES'), 1, 0, 'L');
            $pdf->Cell($val, 6, $this->t('S/ ' . number_format($t['venta_soles'], 2)), 1, 1, 'R');
            $pdf->Ln(4);
        }

        $tg = $d['totales_generales'];
        $pdf->SetFont('Helvetica', 'B', 9);
        $pdf->SetFillColor(30, 58, 138); $pdf->SetTextColor(255, 255, 255);
        $pdf->Cell(array_sum($w), 7, $this->t('REPORTE FINAL JUNTANDO TODAS LAS CATEGORIAS'), 1, 1, 'C', true);
        $pdf->SetTextColor(0, 0, 0);
        $lbl = array_sum(array_slice($w, 0, 4));
        $val = array_sum(array_slice($w, 4));
        $filas = [
            ['TOTAL DE KILOS EN STOCK', number_format($tg['stock_kg'], 2) . ' KILOS', false],
            ['TOTAL DE KILOS STOCK EXPRESADO EN SOLES', 'S/ ' . number_format($tg['valor_stock_costo'], 2), false],
            ['VENTA TOTAL DE TODOS LOS PRODUCTOS', 'S/ ' . number_format($tg['venta_soles'], 2), false],
            ['UTILIDAD BRUTA TOTAL', 'S/ ' . number_format($tg['utilidad_bruta'], 2), true],
        ];
        $pdf->SetFillColor(220, 245, 223);
        foreach ($filas as [$l, $v, $hl]) {
            $pdf->SetFont('Helvetica', $hl ? 'B' : '', 8.5);
            $pdf->Cell($lbl, 6, $this->t($l), 1, 0, 'L', $hl);
            $pdf->Cell($val, 6, $this->t($v), 1, 1, 'R', $hl);
        }

        return $this->pdfResponse($pdf, 'Valorizacion_' . $d['filtros']['date_from'] . '_' . $d['filtros']['date_to'] . '.pdf');
    }
}
