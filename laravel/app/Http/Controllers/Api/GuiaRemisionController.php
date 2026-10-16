<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\SaleDeliveryAdvanced;
use App\Services\SunatGreService;
use App\Services\SunatGreenletService;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Guía de Remisión Electrónica (GRE, tipo 09, serie T) — emisión y envío al
 * API GRE REST de SUNAT. El envío/consulta los hace {@see SunatGreService};
 * aquí vive el CRUD (config del formulario, alta del borrador, disparo).
 */
class GuiaRemisionController extends Controller
{
    private const MOTIVOS = [
        ['code' => '01', 'label' => 'Venta'],
        ['code' => '02', 'label' => 'Compra'],
        ['code' => '04', 'label' => 'Traslado entre establecimientos de la misma empresa'],
        ['code' => '08', 'label' => 'Importación'],
        ['code' => '09', 'label' => 'Exportación'],
        ['code' => '13', 'label' => 'Otros'],
        ['code' => '14', 'label' => 'Venta sujeta a confirmación'],
        ['code' => '18', 'label' => 'Traslado emisor itinerante CP'],
    ];

    private const MODALIDADES = [
        ['code' => '01', 'label' => 'Transporte público'],
        ['code' => '02', 'label' => 'Transporte privado'],
    ];

    private function companyId(): ?int
    {
        if (app()->has('tenant') && app('tenant')) return (int) (app('tenant')->id ?? 0) ?: null;
        return optional(auth()->user())->company_id;
    }

    /** GET /guias/config — catálogos y datos por defecto para el formulario. */
    public function config(Request $request)
    {
        $tid = $this->companyId();
        $co  = $tid ? DB::table('companies')->where('id', $tid)->first() : null;

        $series = Schema::hasTable('document_series')
            // Sólo series de la empresa (antes: cualquiera con RUC NULL).
            ? \App\Support\AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series', null, $tid)->where('active', true)->where('document_type', 'guia_remision')
                ->when($co && $co->ruc, fn ($q) => $q->where(fn ($qq) => $qq->where('company_ruc', preg_replace('/\D/', '', $co->ruc))->orWhereNull('company_ruc')))
                ->orderByDesc('is_default')->get(['id', 'series'])->all()
            : [];
        if (! $series) $series = [['id' => null, 'series' => 'T001']];

        $ruc = $co->ruc ?? '';
        $razon = $co->razon_social ?? $co->nombre_comercial ?? '';
        $ubigeo = $co->ubigeo ?? ($co->sunat_ubigeo ?? '');
        $direccion = $co->direccion ?? ($co->address ?? '');

        return response()->json([
            'series'      => $series,
            'motivos'     => self::MOTIVOS,
            'modalidades' => self::MODALIDADES,
            'empresa'     => ['ruc' => $ruc, 'razon_social' => $razon, 'ubigeo' => $ubigeo, 'direccion' => $direccion],
            'gre_configurada' => $co && ! empty($co->sunat_gre_client_id),
        ]);
    }

    /** POST /guias — crea la guía (borrador) y le asigna correlativo. */
    public function store(Request $request)
    {
        $tid = $this->companyId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Schema::hasTable('sale_deliveries_advanced')) {
            return response()->json(['message' => 'Esta instalación no tiene el módulo de guías.'], 422);
        }

        // El formulario manda el payload ANIDADO (destinatario, peso, partida…);
        // se acepta también la forma plana. Se normaliza a plano acá.
        $p = $request->all();
        $dest = (array) ($p['destinatario'] ?? []);
        $peso = (array) ($p['peso'] ?? []);
        $part = (array) ($p['partida'] ?? []);
        $lleg = (array) ($p['llegada'] ?? []);
        $trans = (array) ($p['transportista'] ?? []);
        $cond = (array) ($p['conductor'] ?? []);
        $veh  = (array) ($p['vehiculo'] ?? []);
        $g = fn ($plano, $anid, $def = null) => $p[$plano] ?? $anid ?? $def;

        $v = [
            'receiver_document'  => trim((string) $g('receiver_document', $dest['numero'] ?? null, '')),
            'receiver_name'      => trim((string) $g('receiver_name', $dest['razon_social'] ?? null, '')),
            'motivo_traslado'    => (string) $g('motivo_traslado', $p['motivo'] ?? null, ''),
            'modalidad_traslado' => (string) $g('modalidad_traslado', $p['modalidad'] ?? null, ''),
            'fecha_traslado'     => $g('fecha_traslado', null, null),
            'peso_total'         => (float) $g('peso_total', $peso['total'] ?? null, 0),
            'partida_ubigeo'     => (string) $g('partida_ubigeo', $part['ubigeo'] ?? null, ''),
            'partida_direccion'  => (string) $g('partida_direccion', $part['direccion'] ?? null, ''),
            'llegada_ubigeo'     => (string) $g('llegada_ubigeo', $lleg['ubigeo'] ?? null, ''),
            'llegada_direccion'  => (string) $g('llegada_direccion', $lleg['direccion'] ?? null, ''),
            'items'              => (array) ($p['items'] ?? []),
        ];

        // Validación manual (los datos ya vienen normalizados).
        $errs = [];
        if ($v['receiver_document'] === '') $errs[] = 'documento del destinatario';
        if ($v['receiver_name'] === '') $errs[] = 'razón social del destinatario';
        if (! in_array($v['motivo_traslado'], ['01','02','04','08','09','13','14','18'], true)) $errs[] = 'motivo de traslado';
        if (! in_array($v['modalidad_traslado'], ['01','02'], true)) $errs[] = 'modalidad de traslado';
        if ($v['peso_total'] <= 0) $errs[] = 'peso total';
        if (strlen($v['partida_ubigeo']) !== 6) $errs[] = 'ubigeo de partida (6 dígitos)';
        if ($v['partida_direccion'] === '') $errs[] = 'dirección de partida';
        if (strlen($v['llegada_ubigeo']) !== 6) $errs[] = 'ubigeo de llegada (6 dígitos)';
        if ($v['llegada_direccion'] === '') $errs[] = 'dirección de llegada';
        if ($errs) return response()->json(['message' => 'Faltan o son inválidos: ' . implode(', ', $errs) . '.'], 422);

        // Correlativo T001 con bloqueo (misma mecánica que los comprobantes).
        [$serie, $corr, $seriesId] = $this->siguienteNumero($request, $tid);

        $data = [
            'company_id'        => $tid,
            'code'              => $serie . '-' . str_pad((string) $corr, 6, '0', STR_PAD_LEFT),
            'carrier'           => (string) $request->input('carrier', 'Transporte'),
            'status'            => 'por_preparar',
            'document_type'     => 'guia_remision',
            'document_series_id'=> $seriesId,
            'series'            => $serie,
            'correlative'       => $corr,
            'company_ruc'       => preg_replace('/\D/', '', (string) DB::table('companies')->where('id', $tid)->value('ruc')),
            'sunat_status'      => 'pendiente_envio',
            'receiver_name'     => $v['receiver_name'],
            'receiver_document' => $v['receiver_document'],
            'motivo_traslado'   => $v['motivo_traslado'],
            'descripcion_motivo'=> $g('descripcion_motivo', $p['motivo_descripcion'] ?? null),
            'modalidad_traslado'=> $v['modalidad_traslado'],
            'fecha_traslado'    => $v['fecha_traslado'] ?: now()->toDateString(),
            'peso_total'        => $v['peso_total'],
            'unidad_peso'       => $g('unidad_peso', $peso['unidad'] ?? null, 'KGM'),
            'num_bultos'        => $g('num_bultos', $peso['bultos'] ?? null),
            'partida_ubigeo'    => $v['partida_ubigeo'],
            'partida_direccion' => $v['partida_direccion'],
            'llegada_ubigeo'    => $v['llegada_ubigeo'],
            'llegada_direccion' => $v['llegada_direccion'],
            'orden_pedido'      => $g('orden_pedido', $p['orden_pedido'] ?? null),
            'observaciones'     => $g('observaciones', $p['observaciones'] ?? null),
            'doc_relacionado_tipo' => $g('doc_relacionado_tipo', ($p['factura_asociada']['doc_tipo'] ?? null)),
            'doc_relacionado_num'  => $g('doc_relacionado_num', ($p['factura_asociada']['numero'] ?? null)),
            'created_at'        => now(),
            'updated_at'        => now(),
        ];

        if ($v['modalidad_traslado'] === '01') {
            $data += [
                'transportista_tipo_doc'     => $g('transportista_tipo_doc', $trans['tipo_doc'] ?? null, '6'),
                'transportista_num_doc'      => $g('transportista_num_doc', $trans['numero'] ?? null),
                'transportista_razon_social' => $g('transportista_razon_social', $trans['razon_social'] ?? null),
                'transportista_mtc'          => $g('transportista_mtc', $trans['registro_mtc'] ?? null),
            ];
            if (! $data['transportista_num_doc'] || ! $data['transportista_razon_social']) {
                return response()->json(['message' => 'Transporte público: faltan datos del transportista.'], 422);
            }
        } else {
            $data += [
                'conductor_tipo_doc'  => $g('conductor_tipo_doc', $cond['tipo_doc'] ?? null, '1'),
                'conductor_num_doc'   => $g('conductor_num_doc', $cond['numero'] ?? null),
                'conductor_nombres'   => $g('conductor_nombres', $cond['nombres'] ?? null),
                'conductor_apellidos' => $g('conductor_apellidos', $cond['apellidos'] ?? null),
                'conductor_licencia'  => $g('conductor_licencia', $cond['licencia'] ?? null),
                'vehiculo_placa'      => strtoupper((string) $g('vehiculo_placa', $veh['placa'] ?? null, '')),
            ];
            if (! $data['conductor_num_doc'] || ! $data['conductor_licencia'] || ! $data['vehiculo_placa']) {
                return response()->json(['message' => 'Transporte privado: faltan datos del conductor o la placa.'], 422);
            }
        }

        // Ítems: si el modelo tiene columna items_json, guardarlos ahí.
        if (Schema::hasColumn('sale_deliveries_advanced', 'items_json')) {
            $data['items_json'] = json_encode($request->input('items', []), JSON_UNESCAPED_UNICODE);
        }

        // Filtrar a columnas que existen (defensivo ante instancias sin migrar del todo).
        $cols = Schema::getColumnListing('sale_deliveries_advanced');
        $data = array_intersect_key($data, array_flip($cols));

        $id = DB::table('sale_deliveries_advanced')->insertGetId($data);

        return response()->json([
            'id'          => $id,
            'series'      => $serie,
            'correlative' => $corr,
            'numero'      => $serie . '-' . str_pad((string) $corr, 6, '0', STR_PAD_LEFT),
        ], 201);
    }

    /** POST /guias/{id}/enviar — emite y envía a SUNAT. */
    public function enviar(Request $request, $id)
    {
        $tid = $this->companyId();
        $guia = SaleDeliveryAdvanced::where('id', $id)->when($tid, fn ($q) => $q->where('company_id', $tid))->first();
        if (! $guia) return response()->json(['message' => 'Guía no encontrada.'], 404);

        $r = app(SunatGreService::class)->emitir((int) $id, ['company_id' => $tid]);
        return response()->json($r, $r['ok'] ? 200 : 422);
    }

    /** GET /guias/{id}/estado — consulta el ticket en SUNAT. */
    public function estado(Request $request, $id)
    {
        $tid = $this->companyId();
        $guia = SaleDeliveryAdvanced::where('id', $id)->when($tid, fn ($q) => $q->where('company_id', $tid))->first();
        if (! $guia) return response()->json(['message' => 'Guía no encontrada.'], 404);

        $r = app(SunatGreService::class)->consultar((int) $id, ['company_id' => $tid]);
        return response()->json($r);
    }

    /** GET /guias — listado de guías de la empresa. */
    public function index(Request $request)
    {
        $tid = $this->companyId();
        if (! $tid || ! Schema::hasTable('sale_deliveries_advanced')) return response()->json(['guias' => []]);

        // Campos del reporte para que el listado pueda abrir el detalle (ticket/PDF)
        // sin una segunda llamada. Solo se piden los que existan en el esquema.
        $cols = ['id', 'series', 'correlative', 'code', 'receiver_name', 'receiver_document',
            'sunat_status', 'created_at', 'gre_ticket', 'cdr', 'cdr_zip_path',
            'motivo_traslado', 'modalidad_traslado', 'peso_total', 'unidad_peso', 'num_bultos',
            'partida_ubigeo', 'partida_direccion', 'llegada_ubigeo', 'llegada_direccion',
            'conductor_num_doc', 'conductor_nombres', 'conductor_apellidos', 'conductor_licencia',
            'transportista_num_doc', 'transportista_razon_social', 'transportista_mtc', 'vehiculo_placa'];
        $cols = array_values(array_filter($cols, fn ($c) => Schema::hasColumn('sale_deliveries_advanced', $c)));

        $guias = DB::table('sale_deliveries_advanced')
            ->where('company_id', $tid)->where('document_type', 'guia_remision')
            ->orderByDesc('id')->limit(200)
            ->get($cols);

        return response()->json(['guias' => $guias]);
    }

    /** Localiza la guía del tenant o aborta. */
    private function guiaDelTenant($id)
    {
        $tid = $this->companyId();
        if (! $tid) abort(403, 'Sin empresa.');
        $g = DB::table('sale_deliveries_advanced')
            ->where('company_id', $tid)->where('id', $id)->where('document_type', 'guia_remision')
            ->first();
        if (! $g) abort(404, 'Guía no encontrada.');
        return [$tid, $g];
    }

    /** GET /guias/{id}/xml — descarga el XML firmado (guardado en MinIO). */
    public function xml(Request $request, $id)
    {
        [$tid, $g] = $this->guiaDelTenant($id);
        $path = $g->xml_path ?? null;
        if (! $path) abort(404, 'El XML aún no está disponible. Emite la guía primero.');
        try { $xml = \Illuminate\Support\Facades\Storage::disk('s3')->get($path); }
        catch (\Throwable $e) { abort(404, 'No se pudo recuperar el XML.'); }
        $num = $g->code ?: ($g->series . '-' . $g->correlative);
        return response($xml, 200)
            ->header('Content-Type', 'application/xml; charset=UTF-8')
            ->header('Content-Disposition', 'attachment; filename="' . preg_replace('/[^A-Za-z0-9_.-]/', '', $num) . '.xml"');
    }

    /** GET /guias/{id}/cdr — descarga el CDR (constancia de SUNAT, ZIP). */
    public function cdr(Request $request, $id)
    {
        [$tid, $g] = $this->guiaDelTenant($id);
        $path = $g->cdr_zip_path ?? null;
        if (! $path) abort(404, 'El CDR aún no está disponible. SUNAT debe aceptar la guía.');
        try { $zip = \Illuminate\Support\Facades\Storage::disk('s3')->get($path); }
        catch (\Throwable $e) { abort(404, 'No se pudo recuperar el CDR.'); }
        $ruc = '';
        try { $ruc = app(\App\Services\SunatGreenletService::class)->config(['company_id' => $tid])['ruc'] ?? ''; } catch (\Throwable $e) {}
        $name = 'R-' . $ruc . '-09-' . $g->series . '-' . $g->correlative . '.zip';
        return response($zip, 200)
            ->header('Content-Type', 'application/zip')
            ->header('Content-Disposition', 'attachment; filename="' . preg_replace('/[^A-Za-z0-9_.-]/', '', $name) . '"');
    }

    /**
     * GET /guias/{id}/pdf — representación impresa OFICIAL de la guía:
     * encabezado del emisor + logo, caja RUC/serie, datos SUNAT, detalle de
     * bienes, código QR validable y resumen (hash del XML). FPDF empaquetado.
     */
    public function pdf(Request $request, $id)
    {
        [$tid, $g] = $this->guiaDelTenant($id);
        require_once app_path('Libraries/FPDF/fpdf.php');

        $base    = app(\App\Services\SunatGreenletService::class);
        $cfg     = $base->config(['company_id' => $tid]);
        $company = \App\Models\Company::find($tid);

        $conv  = fn ($s) => iconv('UTF-8', 'ISO-8859-1//TRANSLIT', (string) $s);
        $num   = $g->code ?: ($g->series . '-' . str_pad((string) $g->correlative, 6, '0', STR_PAD_LEFT));
        $priv  = (string) ($g->modalidad_traslado ?? '') === '02';
        $ac    = $g->sunat_status === 'aceptado';
        $ruc   = $cfg['ruc'] ?? ($company->ruc ?? '');
        $razon = $cfg['razon_social'] ?? ($company->razon_social ?? 'Empresa');
        $direccion = $company->direccion ?? '';
        $motivos = ['01' => 'Venta', '02' => 'Compra', '04' => 'Traslado entre establecimientos', '08' => 'Importación', '09' => 'Exportación', '13' => 'Otros', '14' => 'Venta sujeta a confirmación', '18' => 'Traslado emisor itinerante'];
        $motivoTxt = $motivos[$g->motivo_traslado ?? ''] ?? ($g->motivo_traslado ?? '');

        // Ítems
        $items = [];
        foreach (['items_json', 'items'] as $col) {
            if (isset($g->$col) && $g->$col) { $j = json_decode((string) $g->$col, true); if (is_array($j) && $j) { $items = $j; break; } }
        }

        // Hash (DigestValue) del XML firmado
        $hash = '';
        if (! empty($g->xml_path)) {
            try {
                $xml = \Illuminate\Support\Facades\Storage::disk('s3')->get($g->xml_path);
                if ($xml && preg_match('/<(?:ds:)?DigestValue>([^<]+)<\/(?:ds:)?DigestValue>/', $xml, $m)) $hash = $m[1];
            } catch (\Throwable $e) {}
        }

        // Logo a archivo temporal
        $logoFile = null; $ext = 'png';
        $logo = $company->logo_data ?? '';
        if ($logo) {
            $bin = null;
            if (preg_match('#^data:image/(png|jpe?g);base64,(.+)$#i', $logo, $m)) { $ext = strtolower($m[1]) === 'png' ? 'png' : 'jpg'; $bin = base64_decode($m[2]); }
            elseif (($d = base64_decode($logo, true)) !== false && strlen($d) > 100) { $bin = $d; $ext = (substr($bin, 0, 4) === "\x89PNG") ? 'png' : 'jpg'; }
            if ($bin) { $logoFile = tempnam(sys_get_temp_dir(), 'logo') . '.' . $ext; file_put_contents($logoFile, $bin); }
        }

        $pdf = new \FPDF('P', 'mm', 'A4');
        $pdf->SetAutoPageBreak(true, 15);
        $pdf->AddPage();
        $topY = $pdf->GetY();

        // Emisor (izq)
        if ($logoFile) { try { $pdf->Image($logoFile, 12, $topY, 26, 0, strtoupper($ext) === 'PNG' ? 'PNG' : 'JPG'); } catch (\Throwable $e) {} }
        $lx = $logoFile ? 42 : 12;
        $pdf->SetXY($lx, $topY);
        $pdf->SetFont('Helvetica', 'B', 13); $pdf->SetTextColor(20, 20, 20);
        $pdf->MultiCell(90, 6, $conv($razon), 0, 'L');
        if ($direccion) { $pdf->SetX($lx); $pdf->SetFont('Helvetica', '', 8.5); $pdf->SetTextColor(90, 90, 90); $pdf->MultiCell(90, 4.2, $conv($direccion), 0, 'L'); }

        // Caja derecha
        $bx = 135; $bw = 63;
        $pdf->SetDrawColor(179, 18, 46); $pdf->SetLineWidth(0.5); $pdf->Rect($bx, $topY, $bw, 26);
        $pdf->SetXY($bx, $topY + 3);
        $pdf->SetFont('Helvetica', 'B', 9); $pdf->SetTextColor(179, 18, 46);
        $pdf->MultiCell($bw, 4.5, $conv("GUÍA DE REMISIÓN\nELECTRÓNICA"), 0, 'C');
        $pdf->SetXY($bx, $topY + 13);
        $pdf->SetFont('Helvetica', '', 8.5); $pdf->SetTextColor(40, 40, 40);
        $pdf->Cell($bw, 5, $conv('RUC ' . $ruc), 0, 2, 'C');
        $pdf->SetFont('Helvetica', 'B', 12);
        $pdf->Cell($bw, 7, $conv($num), 0, 2, 'C');

        $pdf->SetY(max($pdf->GetY(), $topY + 30));
        $pdf->Ln(1);
        $estados = ['aceptado' => 'ACEPTADA POR SUNAT', 'en_proceso' => 'EN PROCESO EN SUNAT', 'rechazado' => 'RECHAZADA', 'pendiente_envio' => 'BORRADOR', 'borrador' => 'BORRADOR'];
        $pdf->SetFont('Helvetica', 'B', 8.5);
        $pdf->SetFillColor($ac ? 234 : 253, $ac ? 250 : 238, $ac ? 243 : 240);
        $pdf->SetTextColor($ac ? 4 : 179, $ac ? 120 : 18, $ac ? 87 : 46);
        $pdf->Cell(70, 7, $conv('  ' . ($estados[$g->sunat_status] ?? strtoupper((string) $g->sunat_status))), 0, 1, 'L', true);
        $pdf->SetTextColor(20, 20, 20);

        $row = function ($k, $v) use ($pdf, $conv) {
            if ($v === null || $v === '') return;
            $pdf->SetFont('Helvetica', '', 8.5); $pdf->SetTextColor(110, 110, 110);
            $pdf->Cell(48, 6, $conv($k), 0, 0, 'L');
            $pdf->SetFont('Helvetica', 'B', 8.5); $pdf->SetTextColor(25, 25, 25);
            $pdf->MultiCell(142, 6, $conv($v), 0, 'L');
        };
        $sec = function ($t) use ($pdf, $conv) {
            $pdf->Ln(1.5); $pdf->SetFont('Helvetica', 'B', 8); $pdf->SetTextColor(179, 18, 46);
            $pdf->Cell(0, 5, $conv(strtoupper($t)), 0, 1, 'L');
            $pdf->SetDrawColor(230, 220, 222); $pdf->SetLineWidth(0.2); $y = $pdf->GetY(); $pdf->Line(12, $y, 198, $y); $pdf->Ln(1);
        };

        $sec('Datos del envío');
        $row('Fecha de emisión', $g->created_at ? substr((string) $g->created_at, 0, 10) : null);
        $row('Fecha de traslado', $g->fecha_traslado ? substr((string) $g->fecha_traslado, 0, 10) : null);
        $row('Motivo de traslado', $motivoTxt);
        $row('Modalidad', $priv ? 'Transporte privado (02)' : 'Transporte público (01)');
        $row('Peso total', ($g->peso_total ?: 0) . ' ' . ($g->unidad_peso ?: 'KGM'));
        $row('Número de bultos', ($g->num_bultos ?? '') === '' ? null : (string) $g->num_bultos);

        $sec('Destinatario');
        $row('Documento', $g->receiver_document ?? null);
        $row('Nombre / Razón social', $g->receiver_name ?? null);

        $sec('Puntos de traslado');
        $row('Partida', trim(($g->partida_ubigeo ?: '') . '  ' . ($g->partida_direccion ?: '')));
        $row('Llegada', trim(($g->llegada_ubigeo ?: '') . '  ' . ($g->llegada_direccion ?: '')));

        $sec($priv ? 'Conductor y vehículo' : 'Transportista');
        if ($priv) {
            $row('Conductor', trim(($g->conductor_nombres ?: '') . ' ' . ($g->conductor_apellidos ?: '')) ?: ($g->conductor_num_doc ?? null));
            $row('DNI', $g->conductor_num_doc ?? null);
            $row('Licencia', $g->conductor_licencia ?? null);
            $row('Placa', $g->vehiculo_placa ?? null);
        } else {
            $row('Transportista', $g->transportista_razon_social ?? null);
            $row('RUC', $g->transportista_num_doc ?? null);
            $row('Registro MTC', $g->transportista_mtc ?? null);
        }

        // Detalle de bienes
        $sec('Bienes trasladados');
        $pdf->SetFont('Helvetica', 'B', 8); $pdf->SetFillColor(179, 18, 46); $pdf->SetTextColor(255, 255, 255);
        $pdf->Cell(24, 6, $conv('Código'), 1, 0, 'L', true);
        $pdf->Cell(120, 6, $conv('Descripción'), 1, 0, 'L', true);
        $pdf->Cell(18, 6, $conv('Unidad'), 1, 0, 'C', true);
        $pdf->Cell(24, 6, $conv('Cantidad'), 1, 1, 'R', true);
        $pdf->SetFont('Helvetica', '', 8); $pdf->SetTextColor(30, 30, 30);
        if (! $items) $items = [['codigo' => '', 'descripcion' => 'Bienes trasladados', 'unidad' => 'NIU', 'cantidad' => 1]];
        $fill = false;
        foreach ($items as $it) {
            $pdf->SetFillColor(248, 242, 243);
            $pdf->Cell(24, 6, $conv(substr((string) ($it['codigo'] ?? ''), 0, 12)), 1, 0, 'L', $fill);
            $pdf->Cell(120, 6, $conv(substr((string) ($it['descripcion'] ?? 'Producto'), 0, 72)), 1, 0, 'L', $fill);
            $pdf->Cell(18, 6, $conv((string) ($it['unidad'] ?? 'NIU')), 1, 0, 'C', $fill);
            $pdf->Cell(24, 6, number_format((float) ($it['cantidad'] ?? 1), 2), 1, 1, 'R', $fill);
            $fill = ! $fill;
        }

        // QR validable + resumen (hash) + leyenda
        $pdf->Ln(4);
        $publicUrl = '';
        // Usar el MISMO getDocument() del sistema público para que el token del
        // QR calce (normalizeSeriesNumber puede reformatear el número).
        try { $doc = $base->getDocument('delivery_note', $g->id); if ($doc) $publicUrl = $base->publicUrlForDoc($doc); } catch (\Throwable $e) {}
        $qrY = $pdf->GetY();
        $qr = $publicUrl ? \App\Services\QrMatrix::build($publicUrl) : null;
        if ($qr && ! empty($qr['size'])) {
            $mod = 30 / $qr['size'];
            $pdf->SetFillColor(0, 0, 0);
            foreach ($qr['matrix'] as $r => $rowv) {
                foreach ($rowv as $c => $on) { if ($on) $pdf->Rect(12 + $c * $mod, $qrY + $r * $mod, $mod, $mod, 'F'); }
            }
        }
        $tx = 48;
        $pdf->SetXY($tx, $qrY);
        $pdf->SetFont('Helvetica', 'B', 7.5); $pdf->SetTextColor(120, 120, 120);
        $pdf->MultiCell(150, 4, $conv('Representación impresa de la Guía de Remisión Electrónica.'), 0, 'L');
        if ($hash) { $pdf->SetX($tx); $pdf->SetFont('Helvetica', '', 7); $pdf->SetTextColor(90, 90, 90); $pdf->MultiCell(150, 3.6, $conv('Resumen (hash): ' . $hash), 0, 'L'); }
        if (! empty($g->gre_ticket)) { $pdf->SetX($tx); $pdf->SetFont('Helvetica', '', 7); $pdf->SetTextColor(120, 120, 120); $pdf->MultiCell(150, 3.6, $conv('Ticket SUNAT: ' . $g->gre_ticket), 0, 'L'); }
        if ($publicUrl) { $pdf->SetX($tx); $pdf->SetTextColor(120, 120, 120); $pdf->MultiCell(150, 3.6, $conv('Valida en: ' . $publicUrl), 0, 'L'); }

        $out = $pdf->Output('S');
        if ($logoFile) @unlink($logoFile);
        return response($out, 200)
            ->header('Content-Type', 'application/pdf')
            ->header('Content-Disposition', 'inline; filename="Guia_' . preg_replace('/[^A-Za-z0-9_-]/', '', $num) . '.pdf"');
    }

    /**
     * POST /guias/credenciales — guarda el Client ID/Secret del API GRE.
     * El secreto se cifra con el mismo mecanismo del resto: `Crypt::`, o sea
     * APP_KEY. SUNAT_MASTER_KEY no cifra nada, es una contrasena de puerta.
     */
    public function guardarCredenciales(Request $request)
    {
        $tid = $this->companyId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $clientId = trim((string) $request->input('client_id', ''));
        $secret   = trim((string) $request->input('client_secret', ''));

        $update = [];
        if ($request->has('client_id')) $update['sunat_gre_client_id'] = $clientId ?: null;
        if ($secret !== '') {
            $base = app(SunatGreenletService::class);
            $ref = new \ReflectionMethod($base, 'encryptSecret');
            $ref->setAccessible(true);
            $update['sunat_gre_client_secret_enc'] = $ref->invoke($base, $secret);
        }
        if ($update) DB::table('companies')->where('id', $tid)->update($update);

        $co = DB::table('companies')->where('id', $tid)->first();
        return response()->json([
            'ok' => true,
            'client_id' => $co->sunat_gre_client_id ?? '',
            'gre_configurada' => ! empty($co->sunat_gre_client_id) && ! empty($co->sunat_gre_client_secret_enc),
        ]);
    }

    /**
     * GET /guias/comprobantes?q= — busca facturas/boletas emitidas de la
     * empresa para asociarlas a la guía (documento relacionado). Devuelve
     * número, tipo, cliente y total, más los ítems para prellenar la guía.
     */
    public function comprobantes(Request $request)
    {
        $tid = $this->companyId();
        if (! $tid) return response()->json(['comprobantes' => []]);

        $q = trim((string) $request->input('q', ''));
        $out = [];

        if (Schema::hasTable('sales')) {
            $query = DB::table('sales')->where('company_id', $tid)
                ->whereIn('document_type', ['01', '03', 'factura', 'boleta'])
                ->when($q !== '', function ($w) use ($q) {
                    $w->where(function ($qq) use ($q) {
                        $qq->where('number', 'ILIKE', "%{$q}%")
                           ->orWhere('customer_name', 'ILIKE', "%{$q}%")
                           ->orWhere('customer_document', 'ILIKE', "%{$q}%");
                    });
                })
                ->orderByDesc('id')->limit(25)
                ->get(['id', 'number', 'series', 'correlative', 'document_type', 'customer_name', 'customer_document', 'total']);

            foreach ($query as $r) {
                $num = trim((string) ($r->number ?? ''));
                if ($num === '' && $r->series) $num = $r->series . '-' . str_pad((string) $r->correlative, 6, '0', STR_PAD_LEFT);
                $tipo = in_array((string) $r->document_type, ['01', 'factura'], true) ? 'Factura' : 'Boleta';
                $out[] = [
                    'id'         => $r->id,
                    'numero'     => $num,
                    'tipo'       => $tipo,
                    'doc_tipo'   => in_array((string) $r->document_type, ['01', 'factura'], true) ? '01' : '03',
                    'cliente'    => $r->customer_name ?: 'Cliente varios',
                    'documento'  => $r->customer_document ?: '',
                    'total'      => (float) $r->total,
                ];
            }
        }

        return response()->json(['comprobantes' => $out]);
    }

    /** GET /guias/comprobantes/{id}/items — ítems de un comprobante para prellenar. */
    public function comprobanteItems(Request $request, $id)
    {
        $tid = $this->companyId();
        $items = [];
        if ($tid && Schema::hasTable('sale_items')) {
            $rows = DB::table('sale_items')->where('sale_id', $id)
                ->when(Schema::hasColumn('sale_items', 'company_id'), fn ($w) => $w->where('company_id', $tid))
                ->get(['product_name', 'qty']);
            foreach ($rows as $r) {
                $items[] = ['descripcion' => (string) $r->product_name, 'cantidad' => (float) $r->qty, 'unidad' => 'NIU'];
            }
        }
        return response()->json(['items' => $items]);
    }

    /** @return array{0:string,1:int,2:?int} [serie, correlativo, series_id] con bloqueo. */
    private function siguienteNumero(Request $request, int $tid): array
    {
        $ruc = preg_replace('/\D/', '', (string) DB::table('companies')->where('id', $tid)->value('ruc'));
        if (! Schema::hasTable('document_series')) return ['T001', DB::table('sale_deliveries_advanced')->count() + 1, null];

        return DB::transaction(function () use ($ruc, $tid) {
            // Sólo series de la empresa: una T001 con RUC NULL de otra empresa
            // de la misma base ya no es candidata (auditoría 26-09-2026).
            $s = \App\Support\AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series', null, $tid)->where('active', true)->where('document_type', 'guia_remision')
                ->where(fn ($q) => $q->where('company_ruc', $ruc)->orWhereNull('company_ruc'))
                ->orderByDesc('is_default')->orderByRaw('case when company_ruc is null then 0 else 1 end desc')
                ->lockForUpdate()->first();
            if (! $s) {
                $sid = DB::table('document_series')->insertGetId((Schema::hasColumn('document_series', 'company_id') ? ['company_id' => $tid] : []) + [
                    'company_ruc' => $ruc, 'document_type' => 'guia_remision', 'sunat_code' => '09',
                    'series' => 'T001', 'next_number' => 1, 'padding' => 6, 'is_default' => true,
                    'active' => true, 'description' => 'Serie de guías', 'created_at' => now(), 'updated_at' => now(),
                ]);
                $s = DB::table('document_series')->where('id', $sid)->lockForUpdate()->first();
            }
            $corr = max(1, (int) $s->next_number);
            DB::table('document_series')->where('id', $s->id)->update([
                'next_number' => $corr + 1, 'last_issued_at' => now(), 'updated_at' => now(),
            ]);
            return [strtoupper($s->series), $corr, $s->id];
        });
    }
}
