<?php

namespace App\Services;

use App\Models\SaleDeliveryAdvanced;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Emisión de Guías de Remisión Electrónicas (GRE, tipo 09) al API REST de SUNAT.
 *
 * POR QUÉ UN SERVICIO APARTE. Las guías NO van por el web service SOAP de las
 * facturas (Greenter\See): desde 2023 SUNAT las migró al API GRE REST
 * (api-seguridad + api-cpe) con OAuth propio. La librería trae la fachada
 * {@see \Greenter\Api} para eso; aquí se mapea la guía local a los modelos
 * Despatch de Greenter y se envía por esa vía.
 *
 * QUÉ SE REUTILIZA. Toda la resolución por empresa (config, certificado en
 * MinIO, descifrado de secretos) vive en {@see SunatGreenletService} y se llama
 * desde aquí — no se duplica.
 *
 * FLUJO ASÍNCRONO. A diferencia del SOAP síncrono de facturas, el API GRE
 * responde con un TICKET; el CDR (aceptación) se consulta después con
 * getStatus(). Por eso `emitir()` puede dejar la guía en 'en_proceso' con su
 * ticket, y `consultar()` la cierra cuando SUNAT resuelve.
 */
class SunatGreService
{
    /**
     * Credenciales de PRUEBA públicas de SUNAT para homologación GRE. Son las
     * mismas que publica SUNAT/Greenter para todos en el ambiente beta; no son
     * secretas y solo sirven contra gre-test. Producción exige las propias.
     */
    private const CREDS_HOMOLOGACION = ['test-85e5b0ae-255c-4891-a595-0b98c65c9854', 'test-Hty/M6QshYvPgItX2P0+Kw=='];

    /** Usuario SOL de PRUEBA de SUNAT (homologación): username = {ruc}MODDATOS, clave MODDATOS. */
    private const SOL_HOMOLOGACION = ['MODDATOS', 'MODDATOS'];

    private SunatGreenletService $base;

    public function __construct(?SunatGreenletService $base = null)
    {
        $this->base = $base ?: app(SunatGreenletService::class);
    }

    /** Endpoints del API GRE según el ambiente (beta = homologación). */
    private function endpoints(string $mode): array
    {
        // Greenter añade por su cuenta el resto del path
        // (/clientessol/{client_id}/oauth2/token/ y /contribuyente/gem/...),
        // así que aquí SOLO va la base .../v1.
        return $mode === 'production'
            ? [
                'auth' => 'https://api-seguridad.sunat.gob.pe/v1',
                'cpe'  => 'https://api-cpe.sunat.gob.pe/v1',
              ]
            : [
                'auth' => 'https://gre-test.nubefact.com/v1',
                'cpe'  => 'https://gre-test.nubefact.com/v1',
              ];
    }

    /**
     * Emite y envía una guía a SUNAT. Devuelve un array con el resultado.
     * NUNCA lanza hacia afuera: cada fallo se traduce a un estado legible.
     *
     * @return array{ok:bool, estado:string, ticket?:string, mensaje:string}
     */
    public function emitir(int $deliveryId, array $company = []): array
    {
        $guia = SaleDeliveryAdvanced::find($deliveryId);
        if (! $guia) return ['ok' => false, 'estado' => 'error', 'mensaje' => 'Guía no encontrada.'];

        try {
            $cfg = $this->base->config($company + ['company_id' => $guia->company_id]);
        } catch (Throwable $e) {
            return ['ok' => false, 'estado' => 'error', 'mensaje' => 'No se pudo leer la configuración SUNAT: ' . $e->getMessage()];
        }

        $mode0 = $cfg['mode'] ?? 'beta';

        // Credenciales GRE (client_id/secret) — distintas del usuario SOL.
        [$clientId, $clientSecret] = $this->greCredentials($guia->company_id);

        // En HOMOLOGACIÓN (beta), si la empresa aún no cargó sus credenciales
        // propias se usan las de PRUEBA públicas de SUNAT: así se prueba el
        // ciclo completo sin registrar nada. En PRODUCCIÓN sí son obligatorias.
        $homolog = false;
        if (($clientId === '' || $clientSecret === '') && $mode0 !== 'production') {
            [$clientId, $clientSecret] = self::CREDS_HOMOLOGACION;
            $homolog = true;
        }

        // Con las credenciales de PRUEBA hay que usar también el usuario SOL de
        // PRUEBA (MODDATOS/moddatos); el propio de la empresa no está autorizado
        // en el ambiente beta de SUNAT.
        [$solUser, $solPass] = $homolog
            ? self::SOL_HOMOLOGACION
            : [(string) $cfg['sol_user'], (string) $cfg['sol_password']];

        if ($clientId === '' || $clientSecret === '') {
            return [
                'ok' => false, 'estado' => 'sin_credenciales',
                'mensaje' => 'Para PRODUCCIÓN falta el Client ID / Secret del API GRE de esta empresa. Genéralos gratis en tu Clave SOL (Comprobantes → Guías → credenciales de API) y cárgalos en Configuración → SUNAT. El usuario SOL y el certificado de tus facturas ya se reutilizan.',
            ];
        }

        $faltan = $this->faltantes($guia);
        if ($faltan) {
            return ['ok' => false, 'estado' => 'incompleta', 'mensaje' => 'Faltan datos obligatorios: ' . implode(', ', $faltan) . '.'];
        }

        if (! class_exists(\Greenter\Api::class)) {
            return ['ok' => false, 'estado' => 'error', 'mensaje' => 'La librería GRE (greenter/lite) no está instalada.'];
        }

        $mode = $cfg['mode'] ?? 'beta';

        try {
            $pem = $this->certificatePem($cfg);
        } catch (Throwable $e) {
            return ['ok' => false, 'estado' => 'error', 'mensaje' => $e->getMessage()];
        }

        try {
            $despatch = $this->makeDespatch($guia, $cfg);
        } catch (Throwable $e) {
            Log::warning('GRE makeDespatch: ' . $e->getMessage());
            return ['ok' => false, 'estado' => 'error', 'mensaje' => 'No se pudo armar la guía: ' . $e->getMessage()];
        }

        $ep = $this->endpoints($mode);
        try {
            $api = (new \Greenter\Api([
                'auth' => $ep['auth'],
                'cpe'  => $ep['cpe'],
            ]))
                ->setBuilderOptions([
                    'strict_variables' => true,
                    'optimizations'    => 0,
                    'debug'            => false,
                ])
                ->setApiCredentials($clientId, $clientSecret)
                ->setClaveSOL((string) $cfg['ruc'], $solUser, $solPass)
                ->setCertificate($pem);

            $res = $api->send($despatch);
        } catch (Throwable $e) {
            Log::warning('GRE send: ' . $e->getMessage());
            return ['ok' => false, 'estado' => 'error', 'mensaje' => 'SUNAT rechazó la conexión: ' . $e->getMessage()];
        }

        // Persistir el XML firmado si lo hay.
        $xml = $api->getLastXml();
        if ($xml) $this->guardarXml($guia, $xml);

        if (! $res || ! $res->isSuccess()) {
            $err = $res && $res->getError() ? ($res->getError()->getCode() . ' · ' . $res->getError()->getMessage()) : 'respuesta vacía';
            $guia->update(['sunat_status' => 'rechazado', 'greenter_mode' => $mode]);
            return ['ok' => false, 'estado' => 'rechazado', 'mensaje' => 'SUNAT no aceptó la guía: ' . $err];
        }

        // El envío devuelve un TICKET; el CDR se consulta después.
        $ticket = method_exists($res, 'getTicket') ? (string) $res->getTicket() : '';
        $guia->update([
            'sunat_status'  => $ticket !== '' ? 'en_proceso' : 'aceptado',
            'gre_ticket'    => $ticket ?: null,
            'greenter_mode' => $mode,
        ]);

        if ($ticket !== '') {
            return ['ok' => true, 'estado' => 'en_proceso', 'ticket' => $ticket,
                    'mensaje' => 'Guía enviada. SUNAT la está procesando; consulta el estado en unos segundos.'];
        }
        return ['ok' => true, 'estado' => 'aceptado', 'mensaje' => 'Guía aceptada por SUNAT.'];
    }

    /**
     * Consulta el ticket de una guía en proceso y guarda el CDR si ya resolvió.
     *
     * @return array{ok:bool, estado:string, cdr_disponible:bool, mensaje:string}
     */
    public function consultar(int $deliveryId, array $company = []): array
    {
        $guia = SaleDeliveryAdvanced::find($deliveryId);
        if (! $guia) return ['ok' => false, 'estado' => 'error', 'cdr_disponible' => false, 'mensaje' => 'Guía no encontrada.'];
        if (! $guia->gre_ticket) {
            return ['ok' => true, 'estado' => $guia->sunat_status ?: 'pendiente_envio', 'cdr_disponible' => (bool) $guia->cdr, 'mensaje' => 'Esta guía aún no tiene ticket de SUNAT.'];
        }

        try {
            $cfg = $this->base->config($company + ['company_id' => $guia->company_id]);
            $mode = $cfg['mode'] ?? 'beta';
            [$clientId, $clientSecret] = $this->greCredentials($guia->company_id);
            $homolog = false;
            if (($clientId === '' || $clientSecret === '') && $mode !== 'production') {
                [$clientId, $clientSecret] = self::CREDS_HOMOLOGACION;
                $homolog = true;
            }
            [$solUser, $solPass] = $homolog
                ? self::SOL_HOMOLOGACION
                : [(string) $cfg['sol_user'], (string) $cfg['sol_password']];
            $pem  = $this->certificatePem($cfg);
            $ep   = $this->endpoints($mode);

            $api = (new \Greenter\Api(['auth' => $ep['auth'], 'cpe' => $ep['cpe']]))
                ->setApiCredentials($clientId, $clientSecret)
                ->setClaveSOL((string) $cfg['ruc'], $solUser, $solPass)
                ->setCertificate($pem);

            $res = $api->getStatus($guia->gre_ticket);
        } catch (Throwable $e) {
            Log::warning('GRE getStatus: ' . $e->getMessage());
            return ['ok' => false, 'estado' => 'en_proceso', 'cdr_disponible' => false, 'mensaje' => 'No se pudo consultar todavía: ' . $e->getMessage()];
        }

        if (! $res || ! $res->isSuccess()) {
            // Código 98 = aún en proceso; no es un fallo.
            $code = $res && $res->getError() ? $res->getError()->getCode() : '';
            if ((string) $code === '98') {
                return ['ok' => true, 'estado' => 'en_proceso', 'cdr_disponible' => false, 'mensaje' => 'SUNAT sigue procesando la guía.'];
            }
            $guia->update(['sunat_status' => 'rechazado']);
            $msg = $res && $res->getError() ? $res->getError()->getMessage() : 'sin detalle';
            return ['ok' => false, 'estado' => 'rechazado', 'cdr_disponible' => false, 'mensaje' => 'SUNAT rechazó la guía: ' . $msg];
        }

        // Aceptada: guardar el CDR (zip).
        $cdr = method_exists($res, 'getCdrZip') ? $res->getCdrZip() : null;
        $ruta = $cdr ? $this->guardarCdr($guia, $cdr) : null;
        $guia->update([
            'sunat_status'  => 'aceptado',
            'cdr'           => 'CDR-GRE-' . $guia->series . '-' . $guia->correlative,
            'cdr_zip_path'  => $ruta,
            'last_tracking_event_at' => now(),
        ]);

        return ['ok' => true, 'estado' => 'aceptado', 'cdr_disponible' => (bool) $ruta, 'mensaje' => 'Guía aceptada por SUNAT.'];
    }

    // ═════════════════════════ mapeo Greenter ═════════════════════════

    private function makeDespatch(SaleDeliveryAdvanced $g, array $cfg): \Greenter\Model\Despatch\Despatch
    {
        $company = (new \Greenter\Model\Company\Company())
            ->setRuc((string) $cfg['ruc'])
            ->setRazonSocial((string) $cfg['razon_social'])
            ->setNombreComercial((string) ($cfg['nombre_comercial'] ?? $cfg['razon_social']));

        $tipoDestino = strlen(preg_replace('/\D/', '', (string) $g->receiver_document)) === 11 ? '6' : '1';
        $destinatario = (new \Greenter\Model\Client\Client())
            ->setTipoDoc($tipoDestino)
            ->setNumDoc((string) $g->receiver_document)
            ->setRznSocial((string) ($g->receiver_name ?: 'CLIENTE'));

        $partida = new \Greenter\Model\Despatch\Direction(
            (string) $g->partida_ubigeo,
            (string) $g->partida_direccion
        );
        $llegada = new \Greenter\Model\Despatch\Direction(
            (string) $g->llegada_ubigeo,
            (string) $g->llegada_direccion
        );

        $envio = (new \Greenter\Model\Despatch\Shipment())
            ->setCodTraslado((string) $g->motivo_traslado)
            ->setDesTraslado((string) ($g->descripcion_motivo ?: $this->motivoLabel((string) $g->motivo_traslado)))
            ->setModTraslado((string) $g->modalidad_traslado)
            ->setFecTraslado($g->fecha_traslado ? \DateTime::createFromFormat('Y-m-d', $g->fecha_traslado->format('Y-m-d')) : new \DateTime())
            ->setPesoTotal((float) $g->peso_total)
            ->setUndPesoTotal((string) ($g->unidad_peso ?: 'KGM'))
            ->setNumBultos($g->num_bultos !== null ? (int) $g->num_bultos : null)
            ->setPartida($partida)
            ->setLlegada($llegada);

        // Transporte público (01) → transportista · privado (02) → conductor + vehículo.
        if ((string) $g->modalidad_traslado === '01') {
            $envio->setTransportista(
                (new \Greenter\Model\Despatch\Transportist())
                    ->setTipoDoc((string) ($g->transportista_tipo_doc ?: '6'))
                    ->setNumDoc((string) $g->transportista_num_doc)
                    ->setRznSocial((string) $g->transportista_razon_social)
                    ->setNroMtc($g->transportista_mtc ?: null)
            );
        } else {
            $envio->setChoferes([
                (new \Greenter\Model\Despatch\Driver())
                    ->setTipo('Principal')
                    ->setTipoDoc((string) ($g->conductor_tipo_doc ?: '1'))
                    ->setNroDoc((string) $g->conductor_num_doc)
                    ->setNombres((string) $g->conductor_nombres)
                    ->setApellidos((string) $g->conductor_apellidos)
                    ->setLicencia((string) $g->conductor_licencia),
            ]);
            $envio->setVehiculo(
                (new \Greenter\Model\Despatch\Vehicle())->setPlaca((string) $g->vehiculo_placa)
            );
        }

        $details = [];
        foreach ($this->items($g) as $it) {
            $details[] = (new \Greenter\Model\Despatch\DespatchDetail())
                ->setCodigo((string) ($it['codigo'] ?? 'ITEM'))
                ->setDescripcion((string) ($it['descripcion'] ?? 'Producto'))
                ->setUnidad((string) ($it['unidad'] ?? 'NIU'))
                ->setCantidad((float) ($it['cantidad'] ?? 1));
        }
        if (! $details) {
            $details[] = (new \Greenter\Model\Despatch\DespatchDetail())
                ->setCodigo('ITEM')->setDescripcion('Bienes trasladados')->setUnidad('NIU')->setCantidad(1);
        }

        $despatch = (new \Greenter\Model\Despatch\Despatch())
            ->setVersion('2022')
            ->setTipoDoc('09')
            ->setSerie((string) $g->series)
            ->setCorrelativo((string) $g->correlative)
            ->setFechaEmision(new \DateTime())
            ->setCompany($company)
            ->setDestinatario($destinatario)
            ->setEnvio($envio)
            ->setDetails($details);

        if ($g->observaciones) $despatch->setObservacion((string) $g->observaciones);

        return $despatch;
    }

    // ═════════════════════════ helpers ═════════════════════════

    /** @return array{0:string,1:string} [client_id, client_secret] descifrados. */
    private function greCredentials(int $companyId): array
    {
        $row = DB::table('companies')->where('id', $companyId)->first();
        if (! $row) return ['', ''];

        $id  = trim((string) ($row->sunat_gre_client_id ?? ''));
        $sec = '';
        if (! empty($row->sunat_gre_client_secret_enc)) {
            try {
                $ref = new \ReflectionMethod($this->base, 'decryptSecret');
                $ref->setAccessible(true);
                $sec = (string) $ref->invoke($this->base, $row->sunat_gre_client_secret_enc);
            } catch (Throwable $e) {
                $sec = '';
            }
        }
        return [$id, $sec];
    }

    /**
     * Representación impresa OFICIAL de una guía (binario PDF). Reutilizada por
     * el endpoint autenticado /guias/{id}/pdf y por la descarga pública
     * /cpe/.../download?type=pdf. Recibe la fila de sale_deliveries_advanced.
     */
    public function representacionPdf($g): string
    {
        require_once app_path('Libraries/FPDF/fpdf.php');
        $tid     = (int) ($g->company_id ?? 0);
        $cfg     = $this->base->config(['company_id' => $tid]);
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

        $items = [];
        foreach (['items_json', 'items'] as $col) {
            if (isset($g->$col) && $g->$col) { $j = json_decode((string) $g->$col, true); if (is_array($j) && $j) { $items = $j; break; } }
        }

        $hash = '';
        if (! empty($g->xml_path)) {
            try {
                $xml = \Illuminate\Support\Facades\Storage::disk('s3')->get($g->xml_path);
                if ($xml && preg_match('/<(?:ds:)?DigestValue>([^<]+)<\/(?:ds:)?DigestValue>/', $xml, $m)) $hash = $m[1];
            } catch (\Throwable $e) {}
        }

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

        if ($logoFile) { try { $pdf->Image($logoFile, 12, $topY, 26, 0, strtoupper($ext) === 'PNG' ? 'PNG' : 'JPG'); } catch (\Throwable $e) {} }
        $lx = $logoFile ? 42 : 12;
        $pdf->SetXY($lx, $topY);
        $pdf->SetFont('Helvetica', 'B', 13); $pdf->SetTextColor(20, 20, 20);
        $pdf->MultiCell(90, 6, $conv($razon), 0, 'L');
        if ($direccion) { $pdf->SetX($lx); $pdf->SetFont('Helvetica', '', 8.5); $pdf->SetTextColor(90, 90, 90); $pdf->MultiCell(90, 4.2, $conv($direccion), 0, 'L'); }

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

        $pdf->Ln(4);
        $publicUrl = '';
        try { $doc = $this->base->getDocument('delivery_note', $g->id); if ($doc) $publicUrl = $this->base->publicUrlForDoc($doc); } catch (\Throwable $e) {}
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
        return (string) $out;
    }

    private function certificatePem(array $cfg): string
    {
        $ref = new \ReflectionMethod($this->base, 'loadCertificateForGreenter');
        $ref->setAccessible(true);
        try {
            $pem = (string) $ref->invoke($this->base, $cfg);
            if (trim($pem) !== '') {
                return $pem;
            }
        } catch (\Throwable $e) {
            // La empresa aún no cargó su certificado. En HOMOLOGACIÓN (beta)
            // caemos a uno de PRUEBA para poder emitir guías de demostración;
            // en PRODUCCIÓN el certificado propio sigue siendo obligatorio.
        }
        if (($cfg['mode'] ?? 'beta') !== 'production') {
            return $this->certificadoHomologacion();
        }
        throw new \RuntimeException('No se encontró certificado digital para esta compañía. Súbelo desde Settings → Certificado (o desde el panel de SuperAdmin).');
    }

    /**
     * Certificado de PRUEBA para HOMOLOGACIÓN. SUNAT beta no valida la cadena
     * del certificado, así que un autofirmado sirve para emitir GRE de demo
     * cuando la empresa aún no cargó el suyo. Se genera UNA vez por instancia y
     * se cachea en disco; nunca se usa en PRODUCCIÓN.
     */
    private function certificadoHomologacion(): string
    {
        $ruta = storage_path('app/gre-homologacion/certificado_prueba.pem');
        if (is_file($ruta)) {
            $pem = (string) @file_get_contents($ruta);
            if (trim($pem) !== '') {
                return $pem;
            }
        }

        $key = openssl_pkey_new([
            'private_key_bits' => 2048,
            'private_key_type' => OPENSSL_KEYTYPE_RSA,
        ]);
        $dn = [
            'countryName'            => 'PE',
            'organizationName'       => 'PjgFactSalud Homologacion',
            'organizationalUnitName' => 'GRE',
            'commonName'             => 'CERTIFICADO DE PRUEBA SUNAT',
        ];
        $csr  = openssl_csr_new($dn, $key, ['digest_alg' => 'sha256']);
        $x509 = openssl_csr_sign($csr, null, $key, 3650, ['digest_alg' => 'sha256']);
        openssl_x509_export($x509, $certOut);
        openssl_pkey_export($key, $keyOut);
        $pem = (string) $keyOut . (string) $certOut;

        @mkdir(dirname($ruta), 0775, true);
        @file_put_contents($ruta, $pem);

        return $pem;
    }

    /** Ítems de la guía: los guardados en el JSON de la guía o los del sale_order. */
    private function items(SaleDeliveryAdvanced $g): array
    {
        // Si la guía guarda sus propios ítems (columna JSON opcional), úsalos.
        foreach (['items_json', 'items'] as $col) {
            if (isset($g->$col) && $g->$col) {
                $j = is_array($g->$col) ? $g->$col : json_decode((string) $g->$col, true);
                if (is_array($j) && $j) return $j;
            }
        }
        return [];
    }

    /** Qué falta para poder emitir, en lenguaje del usuario. */
    private function faltantes(SaleDeliveryAdvanced $g): array
    {
        $f = [];
        if (! $g->series || $g->correlative === null) $f[] = 'serie/correlativo';
        if (! $g->receiver_document) $f[] = 'documento del destinatario';
        if (! $g->motivo_traslado) $f[] = 'motivo de traslado';
        if (! $g->modalidad_traslado) $f[] = 'modalidad de traslado';
        if (! $g->peso_total || (float) $g->peso_total <= 0) $f[] = 'peso total';
        if (! $g->partida_ubigeo || ! $g->partida_direccion) $f[] = 'punto de partida';
        if (! $g->llegada_ubigeo || ! $g->llegada_direccion) $f[] = 'punto de llegada';
        if ((string) $g->modalidad_traslado === '01') {
            if (! $g->transportista_num_doc || ! $g->transportista_razon_social) $f[] = 'datos del transportista';
        } elseif ((string) $g->modalidad_traslado === '02') {
            if (! $g->conductor_num_doc || ! $g->conductor_licencia) $f[] = 'datos del conductor';
            if (! $g->vehiculo_placa) $f[] = 'placa del vehículo';
        }
        return $f;
    }

    private function motivoLabel(string $code): string
    {
        return [
            '01' => 'VENTA', '02' => 'COMPRA', '04' => 'TRASLADO ENTRE ESTABLECIMIENTOS DE LA MISMA EMPRESA',
            '08' => 'IMPORTACION', '09' => 'EXPORTACION', '13' => 'OTROS', '14' => 'VENTA SUJETA A CONFIRMACION',
            '18' => 'TRASLADO EMISOR ITINERANTE CP',
        ][$code] ?? 'TRASLADO';
    }

    private function guardarXml(SaleDeliveryAdvanced $g, string $xml): void
    {
        try {
            $key = 'gre/' . $g->company_id . '/' . $g->series . '-' . $g->correlative . '.xml';
            \Illuminate\Support\Facades\Storage::disk('s3')->put($key, $xml);
            $g->update(['xml_path' => $key]);
        } catch (Throwable $e) {
            Log::info('GRE guardarXml: ' . $e->getMessage());
        }
    }

    private function guardarCdr(SaleDeliveryAdvanced $g, string $zip): ?string
    {
        try {
            $key = 'gre/' . $g->company_id . '/R-' . $g->series . '-' . $g->correlative . '.zip';
            \Illuminate\Support\Facades\Storage::disk('s3')->put($key, $zip);
            return $key;
        } catch (Throwable $e) {
            Log::info('GRE guardarCdr: ' . $e->getMessage());
            return null;
        }
    }
}
