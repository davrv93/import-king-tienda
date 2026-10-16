<?php

namespace App\Services;

use DateTime;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Throwable;

/**
 * Integracion SUNAT/Greenter para documentos electronicos Peru.
 *
 * - Prueba local: valida sin enviar a SUNAT.
 * - Beta/Produccion: arma XML UBL con Greenter, firma y envia cuando la libreria esta instalada.
 * - Si faltan datos o una clase no esta disponible, deja un estado explicito y auditable.
 */
class SunatGreenletService
{
    public const DOC_SOURCES = [
        'pos_sale' => ['table' => 'sales', 'id' => 'id', 'number' => 'number', 'type' => 'document_type'],
        'advanced_invoice' => ['table' => 'sale_invoices_advanced', 'id' => 'id', 'number' => 'code', 'type' => 'document_type'],
        'credit_note' => ['table' => 'sale_credit_notes', 'id' => 'id', 'number' => 'code', 'type' => 'document_type'],
        'debit_note' => ['table' => 'sale_debit_notes', 'id' => 'id', 'number' => 'code', 'type' => 'document_type'],
        'delivery_note' => ['table' => 'sale_deliveries_advanced', 'id' => 'id', 'number' => 'code', 'type' => 'document_type'],
    ];

    /** Notas (NC/ND): modifican otro comprobante y SUNAT exige que ese exista antes. */
    public const NOTE_SOURCES = ['credit_note', 'debit_note'];

    /**
     * Estados de un comprobante que todavía va en la cola de envío (o se
     * cayó al enviarse): SUNAT aún no lo tiene. `null`/'' cuenta porque
     * normalizeDocument() lo lee como pendiente_envio y el cron lo manda.
     * `validado_local` NO está: es el histórico importado sin CDR recuperado
     * (SelectechImport, SyncProdSalesGap), que el cron no toca y que SUNAT ya
     * tiene del sistema anterior; bloquear por él dejaría la nota esperando
     * para siempre.
     */
    private const REFERENCE_PENDING_STATUSES = [
        '', 'pendiente', 'pendiente_envio', 'pendiente_integracion', 'pendiente_reintento',
        'pendiente_mapeo_greenter', 'configuracion_incompleta', 'limite_plan_alcanzado',
        'en_proceso', 'error_envio',
    ];

    /** La referencia no llegará nunca a SUNAT: la nota tampoco puede ir. */
    private const REFERENCE_DEAD_STATUSES = ['rechazado', 'anulado_local'];

    public function listDocuments(array $filters = []): array
    {
        $limit = max(20, min(1000, (int)($filters['limit'] ?? 300)));

        $modeFilter = !empty($filters['mode']) && $filters['mode'] === 'all' ? 'all' : (!empty($filters['mode']) ? $this->runtimeMode($filters['mode']) : null);
        $companyIdFilter = !empty($filters['company_id']) ? (int) $filters['company_id'] : null;
        $currentRucFilter = $this->digits((string)($filters['company_ruc'] ?? ''));

        if (!$currentRucFilter && !empty($filters['current_company'])) {
            $cfgForFilter = $this->config([]);
            $currentRucFilter = $this->digits((string)($cfgForFilter['ruc'] ?? ''));
        }

        $rows = [];
        foreach (self::DOC_SOURCES as $source => $meta) {
            if (!Schema::hasTable($meta['table'])) continue;
            if (!empty($filters['source']) && $filters['source'] !== $source) continue;
            $query = DB::table($meta['table'])->orderByDesc('id')->limit($limit);

            if ($modeFilter && $modeFilter !== 'all' && Schema::hasColumn($meta['table'], 'greenter_mode')) {
                $query->where('greenter_mode', $modeFilter);
            }

            if ($companyIdFilter && Schema::hasColumn($meta['table'], 'company_id')) {
                $query->where('company_id', $companyIdFilter);
            }
            if ($currentRucFilter && Schema::hasColumn($meta['table'], 'company_ruc')) {
                $query->where('company_ruc', $currentRucFilter);
            }
            if (!empty($filters['status']) && Schema::hasColumn($meta['table'], 'sunat_status')) {
                if ($filters['status'] === 'pendientes') {
                    $query->where(function ($q) {
                        $q->whereNull('sunat_status')
                          ->orWhereNotIn('sunat_status', ['aceptado', 'anulado', 'validado_local']);
                    });
                } else {
                    $query->where('sunat_status', $filters['status']);
                }
            }
            if (!empty($filters['document_type']) && Schema::hasColumn($meta['table'], $meta['type'])) {
                $query->where($meta['type'], $filters['document_type']);
            }
            if (!empty($filters['date_from']) && Schema::hasColumn($meta['table'], 'created_at')) {
                $query->whereDate('created_at', '>=', $filters['date_from']);
            }
            if (!empty($filters['date_to']) && Schema::hasColumn($meta['table'], 'created_at')) {
                $query->whereDate('created_at', '<=', $filters['date_to']);
            }
            foreach ($query->get() as $row) {
                $rows[] = $this->normalizeDocument($source, $row);
            }
        }
        usort($rows, function ($a, $b) {
            return strcmp((string)($b['created_at'] ?? ''), (string)($a['created_at'] ?? '')) ?: strcmp($b['document_number'], $a['document_number']);
        });
        $rows = array_slice($rows, 0, $limit);

        $cfgForCounter = $currentRucFilter ? $this->config(['ruc' => $currentRucFilter]) : $this->config([]);
        $sunatSendCounter = !empty($cfgForCounter['company_id']) ? $this->sunatSendCounter((int) $cfgForCounter['company_id']) : null;

        return [
            'ok' => true,
            'documents' => $rows,
            'kpis' => $this->kpis($rows),
            'sources' => array_keys(self::DOC_SOURCES),
            'sunat_send_counter' => $sunatSendCounter,
        ];
    }

    /**
     * Cuenta cuántos comprobantes de esta compañía ya fueron aceptados por
     * SUNAT (sunat_status='aceptado') contra el límite de su plan
     * (plans.max_invoices_month) EN EL MES CALENDARIO ACTUAL. Conteo MENSUAL,
     * resetea cada mes (antes acumulaba de por vida y la data migrada topaba
     * el plan para siempre). limit=null significa ilimitado.
     */
    public function sunatSendCounter(int $companyId): array
    {
        $limit = null;
        if (Schema::hasTable('companies') && Schema::hasTable('plans')) {
            $company = DB::table('companies')->where('id', $companyId)->first();
            if ($company && !empty($company->plan_id)) {
                $limit = DB::table('plans')->where('id', $company->plan_id)->value('max_invoices_month');
                $limit = $limit !== null ? (int) $limit : null;
            }
        }

        $count = 0;
        foreach (self::DOC_SOURCES as $meta) {
            if (!Schema::hasTable($meta['table'])) continue;
            if (!Schema::hasColumn($meta['table'], 'sunat_status')) continue;
            $q = DB::table($meta['table'])->where('sunat_status', 'aceptado');
            // Tope MENSUAL: solo cuenta los aceptados del mes en curso (por
            // fecha de emision). Antes sumaba todo el historico de por vida.
            $q->where('created_at', '>=', now()->startOfMonth());
            if (Schema::hasColumn($meta['table'], 'company_id')) {
                $q->where('company_id', $companyId);
            } elseif (Schema::hasColumn($meta['table'], 'company_ruc')) {
                $ruc = DB::table('companies')->where('id', $companyId)->value('ruc');
                if (!$ruc) continue;
                $q->where('company_ruc', preg_replace('/\D+/', '', (string) $ruc));
            } else {
                continue;
            }
            $count += (int) $q->count();
        }

        return [
            'count' => $count,
            'limit' => $limit,
            'remaining' => $limit !== null ? max(0, $limit - $count) : null,
            'period' => now()->format('Y-m'),
        ];
    }

    public function getDocument(string $source, $id): ?array
    {
        $meta = self::DOC_SOURCES[$source] ?? null;
        if (!$meta || !Schema::hasTable($meta['table'])) return null;
        $row = DB::table($meta['table'])->where($meta['id'], $id)->first();
        return $row ? $this->normalizeDocument($source, $row, true) : null;
    }

    public function preview(array $documentRefs, array $company = []): array
    {
        $config = $this->config($company);
        $items = [];
        foreach ($documentRefs as $ref) {
            $doc = $this->getDocument((string)($ref['source'] ?? ''), $ref['id'] ?? null);
            if (!$doc) continue;
            $items[] = [
                'document' => $doc,
                'sunat_payload' => $this->buildPayload($doc, $config),
                'missing' => $this->missingForSend($doc, $config),
            ];
        }
        return [
            'ok' => true,
            'mode' => $config['mode'],
            'send_strategy' => $config['send_strategy'] ?? 'greenter',
            'endpoint_label' => $this->endpointLabel($config['mode']),
            'items' => $items,
            'total' => count($items),
        ];
    }

    public function sendOne(string $source, $id, array $company = [], array $options = []): array
    {
        $doc = $this->getDocument($source, $id);
        if (!$doc) {
            return ['ok' => false, 'sent' => false, 'status' => 'no_encontrado', 'message' => 'Documento no encontrado.'];
        }
        $config = $this->config($company);
        $mode = $this->normalizeMode((string)($options['mode'] ?? $config['mode']));
        $config['mode'] = $mode;
        $missing = $this->missingForSend($doc, $config);
        $payload = $this->buildPayload($doc, $config);
        $greenterPreview = $this->buildGreenterPreview($doc, $config, $mode);
        $preflight = $this->preflightCompanyConfig($company, $doc);
        if (!empty($preflight['blocking_issues'])) {
            $missing = array_values(array_unique(array_merge($missing, $preflight['blocking_issues'])));
        }

        if (($doc['sunat_status'] ?? '') === 'aceptado' && !empty($doc['cdr'])) {
            $result = [
                'ok' => true,
                'sent' => false,
                'already_accepted' => true,
                'status' => 'aceptado',
                'message' => 'El documento ya tiene CDR aceptado. No se reenvia para evitar duplicidad.',
                'cdr' => $doc['cdr'],
                'mode' => $mode,
                'config_snapshot' => $this->safeConfigSnapshot($config),
                'document' => $doc,
                'sunat_payload' => $payload,
                'greenter_preview' => $greenterPreview,
                'preflight' => $preflight,
            ];
            $this->logAttempt($doc, $result, $payload);
            return $result;
        }

        // Guarda (b): un número de nota que SUNAT RECHAZÓ está quemado. Volver
        // a mandarlo con sendBill devuelve HTTP 400 sin cuerpo (NC 45 de
        // boticalima2, BC01-141259, rechazada con 2119): el botón «reenviar»
        // fallaba siempre y, en modo local, además tapaba el rechazo con un
        // «validado_local». Aquí no se llama a SUNAT ni se toca el estado; el
        // camino es emitir la misma nota con otro correlativo
        // (SaleCreditNoteController@reemitir).
        if (in_array($source, self::NOTE_SOURCES, true)) {
            $rechazo = $this->rechazoDefinitivo($doc);
            if ($rechazo) {
                return [
                    'ok' => false,
                    'sent' => false,
                    'blocked' => true,
                    'reemision_requerida' => $source === 'credit_note',
                    'status' => (string)($doc['sunat_status'] ?: 'rechazado'),
                    'message' => $source === 'credit_note'
                        ? 'SUNAT rechazó este número (' . $rechazo['document_number'] . '); usa «Volver a emitir con nuevo número».'
                        : 'SUNAT rechazó este número (' . $rechazo['document_number'] . '); no se puede volver a enviar.',
                    'rechazo' => $rechazo,
                    'mode' => $mode,
                    'document' => $doc,
                ];
            }
        }

        if ($missing) {
            $result = [
                'ok' => true,
                'sent' => false,
                'status' => 'configuracion_incompleta',
                'message' => 'Falta asignar datos SUNAT antes de enviar.',
                'missing' => $missing,
                'mode' => $mode,
                'config_snapshot' => $this->safeConfigSnapshot($config),
                'document' => $doc,
                'sunat_payload' => $payload,
                'greenter_preview' => $greenterPreview,
                'preflight' => $preflight,
            ];
            $this->markDocument($doc, 'configuracion_incompleta', null, $result, $mode);
            $this->logAttempt($doc, $result, $payload);
            return $result;
        }

        // Límite de comprobantes enviados a SUNAT según el plan (ej. 300 para
        // "emprendedor", ilimitado para ejecutivo/corporativo). Se permite
        // seguir emitiendo documentos localmente sin límite — el tope aplica
        // solo al ENVÍO real a SUNAT, no a la creación de la venta/documento.
        if (!empty($config['company_id'])) {
            $counter = $this->sunatSendCounter((int) $config['company_id']);
            if ($counter['limit'] !== null && $counter['count'] >= $counter['limit']) {
                $result = [
                    'ok' => true,
                    'sent' => false,
                    'status' => 'limite_plan_alcanzado',
                    'message' => "Tu plan permite enviar hasta {$counter['limit']} comprobantes a SUNAT ({$counter['count']}/{$counter['limit']} usados). Sube de plan para enviar más.",
                    'sunat_send_counter' => $counter,
                    'mode' => $mode,
                    'config_snapshot' => $this->safeConfigSnapshot($config),
                    'document' => $doc,
                    'sunat_payload' => $payload,
                    'greenter_preview' => $greenterPreview,
                    'preflight' => $preflight,
                ];
                $this->markDocument($doc, 'limite_plan_alcanzado', null, $result, $mode);
                $this->logAttempt($doc, $result, $payload);
                return $result;
            }
        }

        if (in_array($mode, ['dry_run', 'prueba_local', 'local'], true)) {
            $cdr = 'LOCAL-' . $doc['document_number'] . '-' . date('His');
            $result = [
                'ok' => true,
                'sent' => false,
                'simulated' => true,
                'status' => 'validado_local',
                'message' => 'Validacion local correcta. El documento aun no fue enviado a SUNAT.',
                'cdr' => $cdr,
                'mode' => 'prueba_local',
                'config_snapshot' => $this->safeConfigSnapshot($config),
                'document' => $doc,
                'sunat_payload' => $payload,
                'greenter_preview' => $greenterPreview,
                'preflight' => $preflight,
            ];
            $this->markDocument($doc, 'validado_local', $cdr, $result, 'prueba_local');
            $this->logAttempt($doc, $result, $payload);
            return $result;
        }

        // Guarda (a): una nota no sale a SUNAT antes que el comprobante que
        // modifica. La NC 45 se envió a las 03:21:17 y su boleta quedó aceptada
        // a las 03:21:18: SUNAT contestó 2119 («el documento modificado no está
        // registrado») y el número quedó quemado. Si la referencia sigue en
        // cola, la nota se queda en pendiente_envio y el envío programado
        // (sunat:send-pending) la manda cuando la referencia esté aceptada.
        // Va DESPUÉS de la validación local: en prueba_local no hay SUNAT al
        // que adelantarse.
        if (in_array($source, self::NOTE_SOURCES, true)) {
            $referencia = $this->estadoReferencia($doc);
            if ($referencia && !$referencia['aceptada']) {
                $result = [
                    'ok' => true,
                    'sent' => false,
                    'esperando_referencia' => true,
                    'status' => 'pendiente_envio',
                    'message' => $referencia['definitiva']
                        ? 'SUNAT rechazó ' . $referencia['document_number'] . ', el comprobante que modifica esta nota; la nota no se envía.'
                        : 'Esperando que SUNAT acepte ' . $referencia['document_number'] . '. La nota se enviará sola cuando la acepte.',
                    'reference' => $referencia,
                    'mode' => $mode,
                    'config_snapshot' => $this->safeConfigSnapshot($config),
                    'document' => $doc,
                    'sunat_payload' => $payload,
                ];
                $this->markDocument($doc, 'pendiente_envio', null, $result, $mode);
                // El cron lo reintenta cada 10 minutos: una fila por espera
                // igual a la anterior sólo ensucia la bitácora.
                if (!$this->ultimoLogIgual($doc, 'pendiente_envio', (string)$result['message'])) {
                    $this->logAttempt($doc, $result, $payload);
                }
                return $result;
            }
        }

        $result = $this->transmit($doc, $config, $payload, $mode);
        $result['config_snapshot'] = $this->safeConfigSnapshot($config);
        $result['greenter_preview'] = $greenterPreview;
        $result['preflight'] = $preflight;
        $this->markDocument($doc, (string)$result['status'], $result['cdr'] ?? null, $result, $mode);
        $this->logAttempt($doc, $result, $payload);
        return $result;
    }

    public function sendBulk(array $documentRefs, array $company = [], array $options = []): array
    {
        $results = [];
        foreach ($documentRefs as $ref) {
            $source = (string)($ref['source'] ?? '');
            $id = $ref['id'] ?? null;
            $doc = $this->getDocument($source, $id);

            if (!$doc) {
                $results[] = [
                    'ok' => false,
                    'sent' => false,
                    'status' => 'no_encontrado',
                    'message' => 'Documento no encontrado.',
                    'source' => $source,
                    'id' => $id,
                ];
                continue;
            }

            $companyForDoc = $this->companyContextForDocument($doc, $company);
            if (!$companyForDoc) {
                $results[] = [
                    'ok' => false,
                    'sent' => false,
                    'status' => 'configuracion_incompleta',
                    'message' => 'No se pudo determinar la compañía del documento para enviarlo a SUNAT.',
                    'document' => $doc,
                    'source' => $source,
                    'id' => $id,
                ];
                continue;
            }

            $results[] = $this->sendOne($source, $id, $companyForDoc, $options);
        }
        return [
            'ok' => true,
            'total' => count($results),
            'sent' => count(array_filter($results, fn($r) => !empty($r['sent']))),
            'blocked' => count(array_filter($results, fn($r) => empty($r['sent']) && empty($r['simulated']))),
            'results' => $results,
        ];
    }

    public function config(array $company = []): array
    {
        $companyId = $this->resolveCompanyId($company);
        $dbConfig = $this->readBackendConfig($companyId);

        // Prioridad de resolución (de más a menos específico):
        //   1. Dato de la compañía actual en BD (companies / sunat_settings)
        //   2. Dato explícito pasado por el caller (selector de frontend,
        //      útil cuando aún no se guardó nada en BD para esa compañía)
        //   3. Variable de entorno (override global del servidor, opcional)
        //   4. Sin default forzado a una empresa específica: si nada de lo
        //      anterior tiene el dato, queda vacío y `missingForSend()` lo
        //      reportará como configuración incompleta para que el usuario
        //      la complete en Settings → Empresa / SUNAT.
        $mode = $this->firstNonEmpty([
            $dbConfig['mode'] ?? null,
            $company['sunatEnvironment'] ?? null,
            $company['mode'] ?? null,
            env('SUNAT_MODE', env('GREENTER_MODE', null)),
        ]);
        $mode = $this->normalizeMode($mode ?: 'beta');

        // FIX 2026-06-30: el certificado vive en MinIO, no en disco local del
        // contenedor. `certificate_path` ahora es la CLAVE DE OBJETO dentro
        // del bucket (sunat-certs/{company_id}/certificado.pfx), resuelta por
        // resolveSunatCertificateKey(). Ya no hay fallback a env() para una
        // ruta de filesystem fija: cada compañía sube su propio certificado
        // desde Settings/SuperAdmin y queda en MinIO bajo su propia carpeta.
        $certPath = $this->firstNonEmpty([
            $dbConfig['certificate_path'] ?? null,
            $company['certificatePath'] ?? null,
            $company['certificate_path'] ?? null,
        ]);
        $certPath = $this->resolveSunatCertificateKey((string) ($certPath ?: ''), $companyId);

        return [
            'company_id' => $companyId,
            'mode' => $mode,
            'send_strategy' => $this->normalizeSendStrategy($this->firstNonEmpty([
                $dbConfig['send_strategy'] ?? null,
                $company['send_strategy'] ?? null,
                $company['sunatSendStrategy'] ?? null,
                $company['sunat_send_strategy'] ?? null,
                env('SUNAT_SEND_STRATEGY', 'greenter'),
            ]) ?: 'greenter'),
            'ruc' => $this->digits($this->firstNonEmpty([
                $dbConfig['ruc'] ?? null,
                $company['ruc'] ?? null,
                $company['company_ruc'] ?? null,
                $company['companyRuc'] ?? null,
                env('SUNAT_RUC', null),
                env('SUNAT_COMPANY_RUC', null),
            ])) ?: '',
            'razon_social' => $this->firstNonEmpty([
                $dbConfig['razon_social'] ?? null,
                $company['razonSocial'] ?? null,
                $company['businessName'] ?? null,
                $company['name'] ?? null,
                env('SUNAT_RAZON_SOCIAL', null),
            ]) ?: '',
            'nombre_comercial' => $this->firstNonEmpty([
                $dbConfig['nombre_comercial'] ?? null,
                $company['nombreComercial'] ?? null,
                $company['tradeName'] ?? null,
                env('SUNAT_NOMBRE_COMERCIAL', null),
            ]) ?: '',
            'ubigeo' => $this->digits($this->firstNonEmpty([
                $dbConfig['ubigeo'] ?? null,
                $company['ubigeo'] ?? null,
                env('SUNAT_UBIGEO', null),
            ])) ?: '',
            'direccion' => $this->firstNonEmpty([
                $dbConfig['direccion'] ?? null,
                $company['direccion'] ?? null,
                $company['address'] ?? null,
                env('SUNAT_DIRECCION', null),
            ]) ?: '',
            'departamento' => $this->firstNonEmpty([
                $dbConfig['departamento'] ?? null,
                $company['departamento'] ?? null,
                env('SUNAT_DEPARTAMENTO', null),
            ]) ?: '',
            'provincia' => $this->firstNonEmpty([
                $dbConfig['provincia'] ?? null,
                $company['provincia'] ?? null,
                env('SUNAT_PROVINCIA', null),
            ]) ?: '',
            'distrito' => $this->firstNonEmpty([
                $dbConfig['distrito'] ?? null,
                $company['distrito'] ?? null,
                env('SUNAT_DISTRITO', null),
            ]) ?: '',
            'sol_user' => $this->normalizeSolUser($this->firstNonEmpty([
                $dbConfig['sol_user'] ?? null,
                $company['sunatSolUser'] ?? null,
                $company['sol_user'] ?? null,
                env('SUNAT_SOL_USER', null),
                env('SUNAT_USUARIO_SOL', null),
                env('SUNAT_USER', null),
                env('GREENTER_SOL_USER', null),
            ]) ?: '', $this->digits($dbConfig['ruc'] ?? ($company['ruc'] ?? ''))),
            'sol_password' => $this->firstNonEmpty([
                $dbConfig['sol_password'] ?? null,
                $company['sunatSolPassword'] ?? null,
                $company['sol_password'] ?? null,
                env('SUNAT_SOL_PASSWORD', null),
                env('SUNAT_SOL_PASS', null),
                env('SUNAT_CLAVE_SOL', null),
                env('SUNAT_PASSWORD', null),
                env('GREENTER_SOL_PASS', null),
            ]) ?: '',
            'secondary_user' => $this->firstNonEmpty([
                $dbConfig['secondary_user'] ?? null,
                $company['sunatSecondaryUser'] ?? null,
                $company['secondary_user'] ?? null,
                env('SUNAT_SECONDARY_USER', null),
            ]),
            'secondary_password' => $this->firstNonEmpty([
                $dbConfig['secondary_password'] ?? null,
                $company['sunatSecondaryPassword'] ?? null,
                $company['secondary_password'] ?? null,
                env('SUNAT_SECONDARY_PASSWORD', null),
            ]),
            'certificate_password' => $this->firstNonEmpty([
                $dbConfig['certificate_password'] ?? null,
                $company['sunatCertificatePassword'] ?? null,
                $company['certificate_password'] ?? null,
                env('SUNAT_CERT_PASSWORD', null),
                env('GREENTER_CERT_PASSWORD', null),
                env('SUNAT_PFX_PASSWORD', null),
                env('SUNAT_CERT_PASS', null),
                env('SUNAT_CLAVE_CERTIFICADO', null),
            ]) ?: '',
            'certificate_path' => $certPath ?: '',
            'logo_data' => $dbConfig['logo_data'] ?? ($company['logoData'] ?? ($company['logo_data'] ?? '')),
        ];
    }

    /**
     * Guarda la configuración SUNAT de la compañía actual (o la indicada
     * explícitamente en $data['company_id'] / $data['id']).
     *
     * Persiste en dos lugares:
     *   - `companies.sunat_*` → fuente principal, la misma que edita el
     *     frontend en Settings → Empresa / SUNAT.
     *   - `sunat_settings` (fila por company_id) → respaldo y compatibilidad
     *     con el resto del servicio que ya lee de ahí como fallback.
     *
     * Los secretos (sol_password, certificate_password) se cifran antes
     * de guardarse.
     */
    public function saveConfig(array $data): array
    {
        $companyId = $this->resolveCompanyId($data);
        if (!$companyId) {
            return ['ok' => false, 'message' => 'No se pudo determinar la compañía activa para guardar la configuración SUNAT.'];
        }

        $mode = $this->normalizeMode((string) ($data['mode'] ?? $data['sunatEnvironment'] ?? 'beta'));
        $sendStrategy = $this->normalizeSendStrategy((string) ($data['send_strategy'] ?? $data['sunatSendStrategy'] ?? 'greenter'));

        $ruc = $this->digits($this->firstNonEmpty([$data['ruc'] ?? null, $data['company_ruc'] ?? null, $data['companyRuc'] ?? null])) ?: '';
        $razonSocial = (string) $this->firstNonEmpty([$data['razon_social'] ?? null, $data['razonSocial'] ?? null]) ?: '';
        $nombreComercial = (string) $this->firstNonEmpty([$data['nombre_comercial'] ?? null, $data['nombreComercial'] ?? null]) ?: '';
        $ubigeo = $this->digits($this->firstNonEmpty([$data['ubigeo'] ?? null])) ?: '';
        $direccion = (string) $this->firstNonEmpty([$data['direccion'] ?? null]) ?: '';
        $departamento = (string) $this->firstNonEmpty([$data['departamento'] ?? null]) ?: '';
        $provincia = (string) $this->firstNonEmpty([$data['provincia'] ?? null]) ?: '';
        $distrito = (string) $this->firstNonEmpty([$data['distrito'] ?? null]) ?: '';
        $solUser = (string) $this->firstNonEmpty([$data['sol_user'] ?? null, $data['sunatSolUser'] ?? null]) ?: '';
        $solUser = $this->normalizeSolUser($solUser, $ruc);
        $solPasswordRaw = $this->firstNonEmpty([$data['sol_password'] ?? null, $data['sunatSolPassword'] ?? null]);
        $secondaryUser = (string) $this->firstNonEmpty([$data['secondary_user'] ?? null, $data['sunatSecondaryUser'] ?? null]) ?: '';
        $secondaryPasswordRaw = $this->firstNonEmpty([$data['secondary_password'] ?? null, $data['sunatSecondaryPassword'] ?? null]);
        $certPasswordRaw = $this->firstNonEmpty([$data['certificate_password'] ?? null, $data['sunatCertificatePassword'] ?? null]);
        $certPath = (string) $this->firstNonEmpty([$data['certificate_path'] ?? null, $data['certificatePath'] ?? null]) ?: '';

        // ── 1. companies.sunat_* (fuente principal, visible en frontend) ──
        if (Schema::hasTable('companies')) {
            $companyUpdate = ['updated_at' => now()];
            $companyCols = Schema::getColumnListing('companies');

            $maybeSet = function (string $col, $value) use (&$companyUpdate, $companyCols) {
                if (in_array($col, $companyCols, true) && $value !== '' && $value !== null) {
                    $companyUpdate[$col] = $value;
                }
            };

            $maybeSet('sunat_mode', $mode);
            $maybeSet('sunat_send_strategy', $sendStrategy);
            $maybeSet('sunat_sol_user', $solUser);
            $maybeSet('sunat_cert_path', $certPath);
            if ($solPasswordRaw !== null) $maybeSet('sunat_sol_password_enc', $this->encryptSecret($solPasswordRaw));
            if ($certPasswordRaw !== null) $maybeSet('sunat_cert_password_enc', $this->encryptSecret($certPasswordRaw));

            // Datos fiscales generales (no exclusivos de SUNAT, pero se
            // editan en la misma pantalla y deben quedar sincronizados).
            if ($ruc !== '') $maybeSet('ruc', $ruc);
            if ($razonSocial !== '') $maybeSet('razon_social', $razonSocial);
            if ($nombreComercial !== '') $maybeSet('nombre_comercial', $nombreComercial);
            if ($ubigeo !== '') $maybeSet('ubigeo', $ubigeo);
            if ($direccion !== '') $maybeSet('direccion', $direccion);
            if ($departamento !== '') $maybeSet('departamento', $departamento);
            if ($provincia !== '') $maybeSet('provincia', $provincia);
            if ($distrito !== '') $maybeSet('distrito', $distrito);

            if (count($companyUpdate) > 1) {
                DB::table('companies')->where('id', $companyId)->update($companyUpdate);
            }
        }

        // ── 2. sunat_settings por company_id (respaldo / datos sensibles) ──
        if (Schema::hasTable('sunat_settings')) {
            $payload = [
                'mode' => $mode,
                'send_strategy' => $sendStrategy,
                'ruc' => $ruc,
                'razon_social' => $razonSocial,
                'nombre_comercial' => $nombreComercial,
                'ubigeo' => $ubigeo,
                'direccion' => $direccion,
                'departamento' => $departamento,
                'provincia' => $provincia,
                'distrito' => $distrito,
                'sol_user' => $solUser,
                'secondary_user' => $secondaryUser,
                'certificate_path' => $certPath,
                'updated_at' => now(),
            ];
            if ($solPasswordRaw !== null) $payload['sol_password'] = $this->encryptSecret($solPasswordRaw);
            if ($secondaryPasswordRaw !== null) $payload['secondary_password'] = $this->encryptSecret($secondaryPasswordRaw);
            if ($certPasswordRaw !== null) $payload['certificate_password'] = $this->encryptSecret($certPasswordRaw);

            $hasCompanyCol = Schema::hasColumn('sunat_settings', 'company_id');
            $exists = $hasCompanyCol
                ? DB::table('sunat_settings')->where('company_id', $companyId)->exists()
                : DB::table('sunat_settings')->where('id', 1)->exists();

            if ($exists) {
                if ($hasCompanyCol) {
                    DB::table('sunat_settings')->where('company_id', $companyId)->update($payload);
                } else {
                    DB::table('sunat_settings')->where('id', 1)->update($payload);
                }
            } else {
                $insert = array_merge($payload, ['created_at' => now()]);
                if ($hasCompanyCol) $insert['company_id'] = $companyId;
                else $insert['id'] = 1;
                DB::table('sunat_settings')->insert($insert);
            }
        }

        return ['ok' => true, 'config' => $this->config(['id' => $companyId])];
    }

    public function cronConfig(?array $data = null): array
    {
        if (!Schema::hasTable('sunat_cron_settings')) return ['enabled' => false, 'message' => 'Tabla cron no existe.'];
        if ($data !== null) {
            $payload = [
                'enabled' => !empty($data['enabled']),
                'statuses_json' => json_encode($data['statuses'] ?? ['pendiente_envio', 'configuracion_incompleta', 'pendiente_integracion', 'pendiente_reintento']),
                'mode' => $this->normalizeMode($data['mode'] ?? 'beta'),
                'frequency_minutes' => max(5, min(1440, (int)($data['frequency_minutes'] ?? 60))),
                'max_per_run' => max(1, min(100, (int)($data['max_per_run'] ?? 20))),
                'updated_at' => now(),
            ];
            $exists = DB::table('sunat_cron_settings')->where('id', 1)->exists();
            if ($exists) DB::table('sunat_cron_settings')->where('id', 1)->update($payload);
            else DB::table('sunat_cron_settings')->insert(array_merge(['id' => 1, 'created_at' => now()], $payload));
        }
        $row = DB::table('sunat_cron_settings')->where('id', 1)->first();
        if (!$row) return ['enabled' => false, 'statuses' => ['pendiente_envio'], 'mode' => 'beta', 'frequency_minutes' => 60, 'max_per_run' => 20];
        return [
            'enabled' => (bool)$row->enabled,
            'statuses' => json_decode($row->statuses_json ?: '[]', true) ?: ['pendiente_envio'],
            'mode' => $this->normalizeMode($row->mode ?: 'beta'),
            'frequency_minutes' => (int)$row->frequency_minutes,
            'max_per_run' => (int)$row->max_per_run,
            'last_run_at' => $row->last_run_at,
        ];
    }

    public function runCronNow(array $override = []): array
    {
        $cfg = array_merge($this->cronConfig(), $override);
        $statuses = $cfg['statuses'] ?? ['pendiente_envio'];
        $max = max(1, min(100, (int)($cfg['max_per_run'] ?? 20)));
        $documentsFilters = ['limit' => 1000];
        $runtimeCompany = is_array($override['company'] ?? null) ? $override['company'] : [];
        $runtimeCompanyFilter = $this->runtimeCompanyFilter($runtimeCompany);
        if ($runtimeCompanyFilter) {
            $documentsFilters = array_merge($documentsFilters, $runtimeCompanyFilter);
        }
        $docs = [];
        foreach ($this->listDocuments($documentsFilters)['documents'] as $doc) {
            if (in_array($doc['sunat_status'], $statuses, true) && $doc['status'] !== 'anulada') {
                $docs[] = ['source' => $doc['source'], 'id' => $doc['id']];
            }
            if (count($docs) >= $max) break;
        }
        // Las notas, al final de la tanda: si la boleta que modifican va en
        // esta misma pasada, sale primero y la nota ya la encuentra aceptada.
        // listDocuments() ordena por fecha descendente, así que la NC —creada
        // después— iba por delante de su boleta (NC 45, rechazada con 2119 un
        // segundo antes de que la boleta quedara aceptada). usort es estable.
        usort($docs, fn ($a, $b) => (int)in_array($a['source'], self::NOTE_SOURCES, true) <=> (int)in_array($b['source'], self::NOTE_SOURCES, true));
        $result = $this->sendBulk($docs, [], ['mode' => $cfg['mode'] ?? 'beta']);
        if (Schema::hasTable('sunat_cron_settings')) {
            DB::table('sunat_cron_settings')->where('id', 1)->update(['last_run_at' => now(), 'updated_at' => now()]);
        }
        return array_merge($result, ['cron' => $cfg]);
    }

    public function queryStatus(string $source, $id, array $company = []): array
    {
        $doc = $this->getDocument($source, $id);
        if (!$doc) return ['ok' => false, 'message' => 'Documento no encontrado.'];

        $config = $this->config($company);
        $missing = $this->missingForSend($doc, $config);
        $mode = $this->normalizeMode((string)($doc['greenter_mode'] ?: $config['mode']));
        $checks = [
            ['key' => 'serie', 'label' => 'Serie y correlativo', 'ok' => !empty($doc['document_number'])],
            ['key' => 'cliente', 'label' => 'Datos del cliente', 'ok' => !empty(trim((string)($doc['customer_name'] ?? '')))],
            ['key' => 'totales', 'label' => 'Total mayor a cero', 'ok' => ((float)($doc['total'] ?? 0)) > 0],
            ['key' => 'items', 'label' => 'Items del documento', 'ok' => count($doc['items'] ?? []) > 0],
            ['key' => 'empresa', 'label' => 'Datos de empresa configurados', 'ok' => count($missing) === 0],
            ['key' => 'cliente_ruc_factura', 'label' => 'RUC del cliente si es factura', 'ok' => !in_array('RUC del cliente para factura', $missing, true)],
        ];

        $lastLog = null;
        if (Schema::hasTable('sunat_send_logs')) {
            $last = DB::table('sunat_send_logs')->where('source', $source)->where('document_id', $id)->orderByDesc('id')->first();
            $lastLog = $last ? [
                'status' => $last->status,
                'message' => $last->message,
                'mode' => $last->mode,
                'created_at' => $last->created_at,
                'missing' => json_decode($last->missing_json ?: '[]', true) ?: [],
                'response' => json_decode($last->response_json ?: 'null', true),
            ] : null;
        }

        $external = null;
        $canConsultSunat = in_array($mode, ['beta', 'production'], true) && class_exists('Greenter\\See');
        if ($canConsultSunat && $doc['sunat_code'] && $doc['document_number']) {
            $external = $this->consultSunatStatus($doc, $config, $mode);
        }

        $statusText = $doc['sunat_status'] ?: 'pendiente_envio';
        $meaning = [
            'pendiente_envio' => 'Aun no se ha procesado el documento para SUNAT.',
            'configuracion_incompleta' => 'Faltan datos obligatorios antes de enviar el documento.',
            'pendiente_integracion' => 'La app intento el proceso, pero falta activar la comunicacion real con SUNAT.',
            'pendiente_reintento' => 'SUNAT Beta/Produccion no respondio o hubo un problema de red. El documento queda listo para reintento.',
            'pendiente_mapeo_greenter' => 'La libreria de envio esta disponible, pero todavia falta el mapeo final del documento.',
            'validado_local' => 'La validacion local fue correcta, pero el documento no salio a SUNAT.',
            'aceptado' => 'SUNAT acepto el documento y se registro CDR o respuesta positiva.',
            'observado' => 'SUNAT acepto el documento con observaciones.',
            'rechazado' => 'SUNAT rechazo el documento. Se debe corregir y volver a emitir segun el caso.',
            'error_envio' => 'Ocurrio un error al comunicar con SUNAT.',
            'anulado' => 'El documento fue anulado.',
            'anulado_local' => 'El documento fue anulado localmente antes de tener CDR aceptado.',
            'anulado_por_nc' => 'La venta fue anulada mediante Nota de Crédito enviada a SUNAT.',
            'nc_pendiente_sunat' => 'La Nota de Crédito de anulación fue generada y queda pendiente de aceptación SUNAT.',
        ][$statusText] ?? 'Estado registrado localmente.';

        return [
            'ok' => true,
            'document' => $doc,
            'mode' => $mode,
            'status' => $statusText,
            'meaning' => $meaning,
            'missing' => $missing,
            'checks' => $checks,
            'last_log' => $lastLog,
            'latest_response' => $this->latestElectronicResponse($doc),
            'public_url' => $doc['public_url'] ?? $this->publicUrlForDoc($doc),
            'can_consult_sunat' => $canConsultSunat,
            'external_status' => $external,
            'reemision' => $source === 'credit_note' ? $this->reemisionInfo($doc) : null,
            'consultation_note' => $external ? ($external['message'] ?? 'Consulta ejecutada.') : ($canConsultSunat ? 'La consulta real esta disponible; revisa el ultimo intento o envia nuevamente si no existe CDR.' : 'Para consultar el estado real se necesita Greenter instalado y modo Beta o Produccion.'),
            'validation_summary' => [
                'ok_count' => count(array_filter($checks, fn($c) => !empty($c['ok']))),
                'total_count' => count($checks),
            ],
        ];
    }

    public function verifyExistsInSunat(string $source, $id, array $company = []): array
    {
        $doc = $this->getDocument($source, $id);
        if (!$doc) {
            return ['ok' => false, 'exists' => null, 'message' => 'Documento no encontrado.'];
        }

        $config = $this->config($company);
        $mode = $this->normalizeMode((string)($company['mode'] ?? $doc['greenter_mode'] ?? $config['mode'] ?? 'beta'));
        $missing = $this->missingForSend($doc, array_merge($config, ['mode' => $mode]));

        if (!in_array($mode, ['beta', 'production'], true)) {
            return [
                'ok' => false,
                'exists' => null,
                'document' => $doc,
                'mode' => $mode,
                'message' => 'La consulta de existencia solo aplica en SUNAT Beta o Producción.',
                'missing' => [],
            ];
        }

        if ($missing) {
            return [
                'ok' => false,
                'exists' => null,
                'document' => $doc,
                'mode' => $mode,
                'message' => 'Faltan datos antes de consultar SUNAT.',
                'missing' => $missing,
            ];
        }

        if (!class_exists('Greenter\\See')) {
            return [
                'ok' => false,
                'exists' => null,
                'document' => $doc,
                'mode' => $mode,
                'message' => 'Greenter no está instalado o no está cargado en el backend.',
                'missing' => [],
            ];
        }

        $external = $this->consultSunatStatus($doc, $config, $mode);
        return array_merge([
            'ok' => false,
            'exists' => null,
            'document' => $doc,
            'mode' => $mode,
            'message' => 'No se obtuvo respuesta de SUNAT.',
            'missing' => [],
        ], $external ?: []);
    }


    public function deadlineCatalog(): array
    {
        return [
            'invoice_send' => ['label' => 'Factura/NC/ND: envío a SUNAT', 'days' => 1, 'unit' => 'dia calendario siguiente', 'severity' => 'critical'],
            'boleta_send' => ['label' => 'Boleta: envío/resumen hacia SUNAT', 'days' => 1, 'unit' => 'dia calendario siguiente', 'severity' => 'warning'],
            'void_communication' => ['label' => 'Comunicación de baja/anulación técnica', 'days' => 7, 'unit' => 'dias calendario desde emisión', 'severity' => 'critical'],
            'credit_note' => ['label' => 'Nota de crédito por anulación/devolución', 'days' => null, 'unit' => 'usar cuando el CPE ya fue aceptado o entregado', 'severity' => 'info'],
        ];
    }

    private function documentDeadline(array $doc): array
    {
        $created = $this->parseDateTime($doc['created_at'] ?? null) ?: new DateTime('now');
        $code = (string)($doc['sunat_code'] ?? '');
        $sendDays = in_array($code, ['01','07','08'], true) ? 1 : 1;
        $sendDue = (clone $created)->modify('+'.$sendDays.' day')->setTime(23, 59, 59);
        $voidDue = (clone $created)->modify('+7 day')->setTime(23, 59, 59);
        $now = new DateTime('now');
        $sent = in_array(($doc['sunat_status'] ?? ''), ['aceptado','observado','rechazado','anulado','anulado_por_nc','validado_local'], true) || !empty($doc['cdr']);
        $sendState = $sent ? 'cumplido' : ($now > $sendDue ? 'vencido' : ($now->format('Y-m-d') === $sendDue->format('Y-m-d') ? 'vence_hoy' : 'vigente'));
        $voidState = $now > $voidDue ? 'vencido' : ($now->format('Y-m-d') === $voidDue->format('Y-m-d') ? 'vence_hoy' : 'vigente');
        return [
            'send_due_at' => $sendDue->format('Y-m-d H:i:s'),
            'send_state' => $sendState,
            'send_label' => in_array($code, ['01','07','08'], true) ? 'Enviar CPE hasta el día calendario siguiente' : 'Enviar boleta/resumen hasta el día calendario siguiente',
            'void_due_at' => $voidDue->format('Y-m-d H:i:s'),
            'void_state' => $voidState,
            'void_label' => 'Baja/anulación técnica dentro de plazo operativo; si ya fue aceptado, usar nota de crédito',
            'legal_note' => 'Plazos parametrizados para control operativo; valida cambios normativos SUNAT/OSE antes de producción.',
        ];
    }

    private function cancellationPolicy(array $doc): array
    {
        $accepted = ($doc['sunat_status'] ?? '') === 'aceptado' || !empty($doc['cdr']);
        $already = in_array(($doc['status'] ?? ''), ['anulado','anulada'], true) || in_array(($doc['sunat_status'] ?? ''), ['anulado','anulado_por_nc'], true);
        if ($already) {
            return ['allowed' => false, 'method' => 'none', 'label' => 'Documento ya anulado', 'requires_sunat' => false];
        }
        if ($accepted) {
            return ['allowed' => true, 'method' => 'credit_note', 'label' => 'Anular con Nota de Crédito enviada a SUNAT', 'requires_sunat' => true];
        }
        return ['allowed' => true, 'method' => 'local_cancel', 'label' => 'Anulación local; aún no fue aceptado por SUNAT', 'requires_sunat' => false];
    }

    private function parseDateTime($value): ?DateTime
    {
        try { return $value ? new DateTime((string)$value) : null; } catch (Throwable $e) { return null; }
    }

    public function cancelDocument(array $request): array
    {
        $source = (string)($request['source'] ?? '');
        $id = $request['id'] ?? null;
        $reason = trim((string)($request['reason'] ?? 'Anulación de venta'));
        $company = is_array($request['company'] ?? null) ? $request['company'] : [];
        $mode = $this->normalizeMode((string)($request['mode'] ?? ($company['mode'] ?? 'beta')));
        $doc = $this->getDocument($source, $id);
        if (!$doc) return ['ok' => false, 'message' => 'Documento no encontrado.'];
        if ($source !== 'pos_sale') return ['ok' => false, 'message' => 'Por ahora la anulación integrada está habilitada para ventas POS.'];

        $policy = $this->cancellationPolicy($doc);
        if (empty($policy['allowed'])) return ['ok' => false, 'message' => $policy['label'] ?? 'Documento no anulable.', 'document' => $doc];

        if ($policy['method'] === 'local_cancel') {
            $result = $this->cancelLocalSale($doc, $reason);
            $this->logVoidAttempt($doc, 'local_cancel', $result['status'] ?? 'anulado_local', $reason, $result, null);
            return $result;
        }

        $note = $this->createCreditNoteForSale($doc, $reason, $company);
        if (empty($note['ok'])) {
            $this->logVoidAttempt($doc, 'credit_note', 'error', $reason, $note, null);
            return $note;
        }
        $noteId = $note['credit_note']['id'];
        $send = $this->sendOne('credit_note', $noteId, $company, ['mode' => $mode]);
        $status = ($send['status'] ?? '') === 'aceptado' ? 'anulado_por_nc' : 'nc_pendiente_sunat';
        $update = ['sunat_void_status' => $status, 'sunat_void_reason' => $reason, 'sunat_void_at' => now(), 'sunat_void_document_number' => $note['credit_note']['code'] ?? null, 'updated_at' => now()];
        if (($send['status'] ?? '') === 'aceptado') {
            $update['status'] = 'anulado';
            if (Schema::hasColumn('sales','sunat_status')) $update['sunat_status'] = 'anulado_por_nc';
        }
        DB::table('sales')->where('id', $doc['id'])->update($update);
        $this->logVoidAttempt($doc, 'credit_note', $status, $reason, ['note' => $note, 'sunat' => $send], $note['credit_note']['code'] ?? null);
        return [
            'ok' => true,
            'method' => 'credit_note',
            'status' => $status,
            'message' => ($send['status'] ?? '') === 'aceptado' ? 'Venta anulada mediante Nota de Crédito aceptada por SUNAT.' : 'Se generó Nota de Crédito; queda pendiente de aceptación SUNAT.',
            'original_document' => $doc,
            'credit_note' => $note['credit_note'],
            'sunat_result' => $send,
        ];
    }

    private function cancelLocalSale(array $doc, string $reason): array
    {
        return DB::transaction(function () use ($doc, $reason) {
            $sale = DB::table('sales')->where('id', $doc['id'])->lockForUpdate()->first();
            if (!$sale) return ['ok' => false, 'message' => 'Venta no encontrada.'];
            if (in_array($sale->status, ['anulado','anulada'], true)) return ['ok' => true, 'status' => 'anulado_local', 'message' => 'La venta ya estaba anulada localmente.'];
            $items = Schema::hasTable('sale_items') ? DB::table('sale_items')->where('sale_id', $sale->id)->get() : collect();
            foreach ($items as $it) {
                if (!empty($it->product_lot_id) && Schema::hasTable('product_lots') && Schema::hasColumn('product_lots', 'stock')) {
                    DB::table('product_lots')->where('id', $it->product_lot_id)->increment('stock', (float)$it->qty);
                }
                if (!empty($it->product_id) && Schema::hasTable('products') && Schema::hasColumn('products', 'stock')) {
                    DB::table('products')->where('id', $it->product_id)->increment('stock', (float)$it->qty);
                }
            }
            $data = ['status' => 'anulado', 'cancel_reason' => $reason, 'updated_at' => now()];
            if (Schema::hasColumn('sales','cancelled_at')) $data['cancelled_at'] = now();
            if (Schema::hasColumn('sales','sunat_status')) $data['sunat_status'] = 'anulado_local';
            if (Schema::hasColumn('sales','sunat_void_status')) $data['sunat_void_status'] = 'anulado_local';
            if (Schema::hasColumn('sales','sunat_void_reason')) $data['sunat_void_reason'] = $reason;
            if (Schema::hasColumn('sales','sunat_void_at')) $data['sunat_void_at'] = now();
            DB::table('sales')->where('id', $sale->id)->update($data);
            return ['ok' => true, 'method' => 'local_cancel', 'status' => 'anulado_local', 'message' => 'Venta anulada localmente; no se envió a SUNAT porque aún no tenía CDR aceptado.', 'document' => $doc];
        });
    }

    private function createCreditNoteForSale(array $doc, string $reason, array $company = []): array
    {
        if (!Schema::hasTable('sale_credit_notes') || !Schema::hasTable('sale_credit_note_items')) {
            return ['ok' => false, 'message' => 'No existen tablas de notas de crédito. Ejecuta migraciones.'];
        }
        return DB::transaction(function () use ($doc, $reason, $company) {
            $sale = DB::table('sales')->where('id', $doc['id'])->lockForUpdate()->first();
            if (!$sale) return ['ok' => false, 'message' => 'Venta POS no encontrada.'];
            $existing = DB::table('sale_credit_notes')->where('sale_id', $sale->id)->where('status','<>','anulada')->where('operation_type','total')->orderByDesc('id')->first();
            if ($existing) return ['ok' => true, 'reused' => true, 'credit_note' => (array)$existing, 'message' => 'Ya existe una Nota de Crédito total para esta venta.'];
            $config = $this->config($company);
            $series = $this->nextCreditNoteSeries($sale, $config);
            $total = round((float)$sale->total, 2);
            $base = round((float)($sale->base ?? ($total / 1.18)), 2);
            $igv = round((float)($sale->igv ?? ($total - $base)), 2);
            $noteId = DB::table('sale_credit_notes')->insertGetId([
                'origin_type' => 'pos_sale', 'sale_id' => $sale->id, 'sale_invoice_id' => null, 'sale_order_id' => null,
                'document_series_id' => $series['series_id'], 'code' => $series['number'], 'document_type' => 'nota_credito', 'series' => $series['series'], 'correlative' => $series['correlative'],
                'company_ruc' => $config['ruc'], 'terminal_code' => $sale->terminal_code ?? 'BOTICA-01', 'reason_code' => '01', 'reason' => $reason ?: 'Anulación de la operación',
                'operation_type' => 'total', 'affects_stock' => true, 'customer_name' => $sale->customer_name ?: 'Cliente varios', 'customer_document' => $sale->customer_document,
                'reference_document_number' => $sale->number, 'reference_document_type' => $sale->document_type ?: 'boleta', 'reference_document_date' => $sale->created_at ? date('Y-m-d', strtotime($sale->created_at)) : date('Y-m-d'),
                'base' => $base, 'igv' => $igv, 'total' => $total, 'refund_amount' => $total, 'refund_status' => 'pendiente', 'status' => 'emitida', 'sunat_status' => 'pendiente_envio', 'greenter_mode' => $config['mode'], 'notes' => 'Generada por anulación SUNAT de venta '.$sale->number, 'created_at' => now(), 'updated_at' => now(),
            ]);
            $items = Schema::hasTable('sale_items') ? DB::table('sale_items')->where('sale_id', $sale->id)->get() : collect();
            foreach ($items as $it) {
                $lineTotal = round((float)$it->total, 2);
                $lineBase = round($lineTotal / 1.18, 2);
                DB::table('sale_credit_note_items')->insert([
                    'credit_note_id' => $noteId, 'sale_item_id' => $it->id ?? null, 'product_id' => $it->product_id ?? null, 'product_lot_id' => $it->product_lot_id ?? null,
                    'product_name' => $it->product_name ?? 'Item', 'lot' => $it->lot ?? null, 'sanitary_registry' => $it->sanitary_registry ?? null,
                    'qty' => (float)$it->qty, 'unit_price' => (float)$it->unit_price, 'base' => $lineBase, 'igv' => round($lineTotal - $lineBase, 2), 'total' => $lineTotal,
                    'created_at' => now(), 'updated_at' => now(),
                ]);
                if (!empty($it->product_lot_id) && Schema::hasTable('product_lots') && Schema::hasColumn('product_lots', 'stock')) DB::table('product_lots')->where('id', $it->product_lot_id)->increment('stock', (float)$it->qty);
                if (!empty($it->product_id) && Schema::hasTable('products') && Schema::hasColumn('products', 'stock')) DB::table('products')->where('id', $it->product_id)->increment('stock', (float)$it->qty);
            }
            if (Schema::hasColumn('sales', 'credit_note_total')) DB::table('sales')->where('id', $sale->id)->update(['credit_note_total' => $total, 'last_credit_note_code' => $series['number'], 'status' => 'nota_credito_total', 'updated_at' => now()]);
            return ['ok' => true, 'credit_note' => (array)DB::table('sale_credit_notes')->where('id', $noteId)->first(), 'message' => 'Nota de Crédito generada para anulación.'];
        });
    }

    private function nextCreditNoteSeries($sale, array $config): array
    {
        $prefix = in_array(($sale->document_type ?? 'boleta'), ['factura','01'], true) ? 'F' : 'B';
        $defaultSeries = $prefix === 'F' ? 'FC01' : 'BC01';
        if (!Schema::hasTable('document_series')) {
            $corr = (int)(DB::table('sale_credit_notes')->where('series', $defaultSeries)->max('correlative') ?: 0) + 1;
            return ['number' => $defaultSeries.'-'.str_pad((string)$corr, 6, '0', STR_PAD_LEFT), 'series_id' => null, 'series' => $defaultSeries, 'correlative' => $corr];
        }
        // Sólo series de la empresa DUEÑA DE LA VENTA (puede correr sin tenant,
        // desde un comando): antes bastaba «company_ruc = RUC o NULL», y la
        // BC01/FC01 con RUC NULL de otra empresa de la misma base era
        // candidata. Auditoría 26-09-2026.
        $empresaVenta = (int) ($sale->company_id ?? 0) ?: \App\Support\AislamientoEmpresa::tenantId();
        $conDueno = Schema::hasColumn('document_series', 'company_id');
        if ($conDueno && !$empresaVenta) throw new \RuntimeException('No se puede numerar la nota de crédito: la venta no tiene empresa.');
        $q = \App\Support\AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series', null, $empresaVenta ?: null)
            ->where('document_type', 'nota_credito')->where('series', $defaultSeries);
        if (!empty($config['ruc'])) {
            $ruc = $this->digits((string) $config['ruc']);
            $q->where(function ($qq) use ($ruc) {
                $qq->where('company_ruc', $ruc)->orWhereNull('company_ruc');
            });
        }
        $saleTerminal = $sale->terminal_code ?? 'BOTICA-01';
        if ($saleTerminal) {
            $q->where(function ($qq) use ($saleTerminal) {
                $qq->where('terminal_code', $saleTerminal)->orWhereNull('terminal_code');
            });
        }
        $q->orderByRaw($saleTerminal ? 'case when terminal_code is null then 0 else 1 end desc' : 'id asc')->lockForUpdate();
        $series = $q->first();
        if (!$series) {
            $id = DB::table('document_series')->insertGetId(($conDueno ? ['company_id' => $empresaVenta] : []) + ['company_ruc' => $config['ruc'], 'terminal_code' => $saleTerminal, 'document_type' => 'nota_credito', 'sunat_code' => '07', 'series' => $defaultSeries, 'next_number' => 1, 'padding' => 6, 'is_default' => true, 'active' => true, 'description' => 'Serie autogenerada para anulación por Nota de Crédito', 'created_at' => now(), 'updated_at' => now()]);
            $series = DB::table('document_series')->where('id', $id)->lockForUpdate()->first();
        } elseif ($saleTerminal && empty($series->terminal_code)) {
            DB::table('document_series')->where('id', $series->id)->update(['terminal_code' => $saleTerminal, 'updated_at' => now()]);
            $series = DB::table('document_series')->where('id', $series->id)->lockForUpdate()->first();
        }
        $corr = max(1, (int)$series->next_number);
        $padding = max(4, (int)($series->padding ?? 6));
        $number = strtoupper($series->series).'-'.str_pad((string)$corr, $padding, '0', STR_PAD_LEFT);
        DB::table('document_series')->where('id', $series->id)->update(['next_number' => $corr + 1, 'last_issued_at' => now(), 'last_issued_number' => $number, 'updated_at' => now()]);
        return ['number' => $number, 'series_id' => $series->id, 'series' => strtoupper($series->series), 'correlative' => $corr];
    }

    private function logVoidAttempt(array $doc, string $method, string $status, string $reason, array $response, ?string $voidNumber): void
    {
        if (!Schema::hasTable('sunat_void_logs')) return;
        DB::table('sunat_void_logs')->insert(['source' => $doc['source'], 'document_id' => $doc['id'], 'document_number' => $doc['document_number'], 'method' => $method, 'status' => $status, 'void_document_number' => $voidNumber, 'reason' => $reason, 'payload_json' => json_encode($doc, JSON_UNESCAPED_UNICODE), 'response_json' => json_encode($response, JSON_UNESCAPED_UNICODE), 'created_at' => now(), 'updated_at' => now()]);
    }

    /**
     * El único punto de sendOne() por el que sale tráfico hacia SUNAT.
     * Protegido y no privado para que las pruebas lo sustituyan por un doble
     * sin red (tests/Feature/NotaCreditoReemisionTest.php): así se prueban las
     * guardas de envío sin tocar SUNAT real ni beta.
     */
    protected function transmit(array $doc, array $config, array $payload, string $mode): array
    {
        return $this->sendWithGreenter($doc, $config, $payload, $mode);
    }

    /**
     * ¿SUNAT rechazó el número ACTUAL de esta nota? Devuelve el detalle del
     * rechazo o null.
     *
     * Un rechazo con CDR (códigos 2000–3999) es definitivo: SUNAT registra ese
     * serie-correlativo como rechazado y cualquier reenvío del mismo número
     * falla (en producción, HTTP 400 sin cuerpo). Cuenta como rechazado:
     *   · sunat_status = 'rechazado', o
     *   · cualquier otro estado no aceptado (típicamente `error_envio` o
     *     `pendiente_reintento`, que es lo que dejan esos reenvíos fallidos)
     *     si en sunat_send_logs hay un 'rechazado' para ESTE documento y ESTE
     *     número. No basta mirar el ÚLTIMO log: tras el rechazo vienen los
     *     400 de los reenvíos, que lo tapan.
     * El filtro por número es lo que hace que, una vez reemitida la nota con
     * otro correlativo, los rechazos viejos dejen de contar.
     */
    public function rechazoDefinitivo(array $doc): ?array
    {
        $estado = (string)($doc['sunat_status'] ?? '');
        if (in_array($estado, ['aceptado', 'observado', 'anulado'], true)) return null;
        $numero = (string)($doc['document_number'] ?? '');

        $log = null;
        if ($numero !== '' && Schema::hasTable('sunat_send_logs')) {
            $log = DB::table('sunat_send_logs')
                ->where('source', $doc['source'])
                ->where('document_id', $doc['id'])
                ->where('document_number', $numero)
                ->where('status', 'rechazado')
                ->orderByDesc('id')
                ->first();
        }
        if (!$log && $estado !== 'rechazado') return null;

        $respuesta = $log
            ? json_decode((string)($log->response_json ?? ''), true)
            : (is_array($doc['cdr_json'] ?? null) ? $doc['cdr_json'] : null);
        $sunat = is_array($respuesta['sunat_response'] ?? null) ? $respuesta['sunat_response'] : [];

        return [
            'document_number' => $numero,
            'code' => isset($sunat['code']) && $sunat['code'] !== null ? (string)$sunat['code'] : null,
            'description' => $sunat['description'] ?? ($log->message ?? ($respuesta['message'] ?? null)),
            'rejected_at' => $log->created_at ?? ($doc['sunat_sent_at'] ?? null),
            'log_id' => $log->id ?? null,
            'current_status' => $estado,
        ];
    }

    /**
     * Estado en SUNAT del comprobante que modifica una nota (NC/ND).
     *
     * Devuelve null cuando no se puede saber —referencia externa o migrada que
     * no está en esta base, o tabla sin sunat_status—: en ese caso no se
     * bloquea, como hasta ahora. Si no, `aceptada` dice si ya se puede enviar
     * la nota y `definitiva` si la referencia no llegará nunca a SUNAT.
     */
    public function estadoReferencia(array $doc): ?array
    {
        $raw = is_array($doc['raw'] ?? null) ? $doc['raw'] : [];
        $row = null;
        $source = null;

        if (!empty($raw['sale_id']) && Schema::hasTable('sales')) {
            $row = DB::table('sales')->where('id', $raw['sale_id'])->first();
            $source = 'pos_sale';
        }
        if (!$row && !empty($raw['sale_invoice_id']) && Schema::hasTable('sale_invoices_advanced')) {
            $row = DB::table('sale_invoices_advanced')->where('id', $raw['sale_invoice_id'])->first();
            $source = 'advanced_invoice';
        }
        if (!$row) {
            $numero = strtoupper(trim((string)($doc['reference_document_number'] ?? '')));
            if ($numero === '') return null;
            foreach (['pos_sale' => ['sales', 'number'], 'advanced_invoice' => ['sale_invoices_advanced', 'code']] as $src => [$tabla, $col]) {
                if (!Schema::hasTable($tabla) || !Schema::hasColumn($tabla, $col)) continue;
                $q = DB::table($tabla)->whereRaw('upper(' . $col . ') = ?', [$numero]);
                if (!empty($doc['company_id']) && Schema::hasColumn($tabla, 'company_id')) {
                    $q->where('company_id', $doc['company_id']);
                } elseif (!empty($doc['company_ruc']) && Schema::hasColumn($tabla, 'company_ruc')) {
                    $q->where('company_ruc', $doc['company_ruc']);
                }
                $row = $q->orderByDesc('id')->first();
                if ($row) { $source = $src; break; }
            }
        }
        if (!$row || !property_exists($row, 'sunat_status')) return null;

        $estado = Str::lower(trim((string)($row->sunat_status ?? '')));
        $tipo = (string)($row->document_type ?? 'boleta');
        $numeroRef = $this->normalizeSeriesNumber((string)($row->number ?? $row->code ?? ''), $this->sunatCode($tipo, $source), $row->id ?? null);
        $muerta = in_array($estado, self::REFERENCE_DEAD_STATUSES, true);
        $pendiente = in_array($estado, self::REFERENCE_PENDING_STATUSES, true);

        return [
            'source' => $source,
            'id' => $row->id ?? null,
            'document_number' => $numeroRef,
            'sunat_status' => $estado !== '' ? $estado : 'pendiente_envio',
            'aceptada' => !$muerta && !$pendiente,
            'definitiva' => $muerta,
        ];
    }

    /**
     * La fila de document_series de la que salió esta nota (la MISMA serie en
     * la que se reemite). Primero por document_series_id; si falta o no
     * cuadra con la serie de la nota, por serie + RUC, prefiriendo la del
     * mismo terminal. Con $bloquear, la fila queda con FOR UPDATE, igual que
     * en la emisión normal (SaleCreditNoteController::nextCreditNoteNumber),
     * para no chocar con otra nota que se emita a la vez.
     */
    public function serieDeNota(array $raw, bool $bloquear = false): ?object
    {
        if (!Schema::hasTable('document_series')) return null;
        $serie = strtoupper(trim((string)($raw['series'] ?? '')));
        if ($serie === '' && preg_match('/^([A-Z0-9]{4})-\d+$/', strtoupper(trim((string)($raw['code'] ?? ''))), $m)) {
            $serie = $m[1];
        }

        if (!empty($raw['document_series_id'])) {
            $q = DB::table('document_series')->where('id', $raw['document_series_id']);
            if ($bloquear) $q->lockForUpdate();
            $row = $q->first();
            if ($row && ($serie === '' || strtoupper((string)$row->series) === $serie)) return $row;
        }
        if ($serie === '') return null;

        $q = DB::table('document_series')
            ->where('document_type', (string)($raw['document_type'] ?? 'nota_credito') ?: 'nota_credito')
            ->whereRaw('upper(series) = ?', [$serie]);
        $ruc = $this->digits((string)($raw['company_ruc'] ?? ''));
        if ($ruc !== '') {
            $q->where(function ($w) use ($ruc) { $w->where('company_ruc', $ruc)->orWhereNull('company_ruc'); })
              ->orderByRaw('case when company_ruc is null then 1 else 0 end');
        }
        $terminal = trim((string)($raw['terminal_code'] ?? ''));
        if ($terminal !== '') $q->orderByRaw('case when terminal_code = ? then 0 else 1 end', [$terminal]);
        $q->orderByDesc('active')->orderBy('id');
        if ($bloquear) $q->lockForUpdate();
        return $q->first();
    }

    /** «BC01-000123» para el correlativo $corr de la fila de serie. */
    public function numeroDeSerie(object $serie, int $corr): string
    {
        $padding = max(4, (int)($serie->padding ?? 6));
        return strtoupper((string)$serie->series) . '-' . str_pad((string)$corr, $padding, '0', STR_PAD_LEFT);
    }

    /**
     * Lo que la pantalla necesita para ofrecer «Volver a emitir con nuevo
     * número»: si se puede, qué número queda anulado y cuál se usaría. El
     * número propuesto es orientativo: el definitivo lo toma la reemisión con
     * la serie bloqueada, y si otra nota se emite en medio, será el siguiente.
     */
    public function reemisionInfo(array $doc): array
    {
        if (($doc['source'] ?? '') !== 'credit_note') return ['permitida' => false];
        if (in_array((string)($doc['status'] ?? ''), ['anulada', 'anulado'], true)) {
            return ['permitida' => false, 'motivo' => 'La nota está anulada.'];
        }
        $rechazo = $this->rechazoDefinitivo($doc);
        if (!$rechazo) return ['permitida' => false];

        $referencia = $this->estadoReferencia($doc);
        if ($referencia && $referencia['definitiva']) {
            return [
                'permitida' => false,
                'rechazo' => $rechazo,
                'referencia' => $referencia,
                'motivo' => 'SUNAT rechazó ' . $referencia['document_number'] . ', el comprobante que modifica esta nota: con otro número también la rechazaría.',
            ];
        }

        $raw = is_array($doc['raw'] ?? null) ? $doc['raw'] : [];
        $serie = $this->serieDeNota($raw);
        $propuesto = null;
        if ($serie) {
            $corr = max(1, (int)$serie->next_number);
            for ($i = 0; $i < 50; $i++, $corr++) {
                $candidato = $this->numeroDeSerie($serie, $corr);
                if (!DB::table('sale_credit_notes')->where('code', $candidato)->exists()) { $propuesto = $candidato; break; }
            }
        }

        return [
            'permitida' => (bool)$serie,
            'motivo' => $serie ? null : 'No se encontró la serie de la nota en document_series.',
            'numero_rechazado' => $rechazo['document_number'],
            'rechazo' => $rechazo,
            'serie' => $serie ? strtoupper((string)$serie->series) : null,
            'numero_propuesto' => $propuesto,
            'referencia' => $referencia,
        ];
    }

    private function ultimoLogIgual(array $doc, string $status, string $message): bool
    {
        if (!Schema::hasTable('sunat_send_logs')) return false;
        $last = DB::table('sunat_send_logs')
            ->where('source', $doc['source'])
            ->where('document_id', $doc['id'])
            ->orderByDesc('id')
            ->first();
        return $last
            && (string)$last->status === $status
            && (string)$last->message === $message
            && (string)$last->document_number === (string)($doc['document_number'] ?? '');
    }

    private function sendWithGreenter(array $doc, array $config, array $payload, string $mode): array
    {
        $strategy = $this->normalizeSendStrategy((string)($config['send_strategy'] ?? 'greenter'));

        if (!class_exists('Greenter\\See')) {
            return [
                'ok' => true,
                'sent' => false,
                'status' => 'pendiente_integracion',
                'message' => 'El metodo se ejecuto, pero falta instalar/activar Greenter en el backend para comunicar con SUNAT.',
                'mode' => $mode,
                'document' => $doc,
                'sunat_payload' => $payload,
            ];
        }

        if (!in_array($doc['sunat_code'], ['01', '03', '07', '08'], true)) {
            return [
                'ok' => true,
                'sent' => false,
                'status' => 'pendiente_mapeo_greenter',
                'message' => 'Greenter esta activo para facturas, boletas y notas. Guias quedan preparadas para el siguiente mapeo.',
                'mode' => $mode,
                'document' => $doc,
                'sunat_payload' => $payload,
            ];
        }

        try {
            $see = $this->makeGreenterSee($config, $mode);
            $invoice = in_array($doc['sunat_code'], ['07','08'], true) ? $this->makeGreenterNote($doc, $config) : $this->makeGreenterInvoice($doc, $config);
            if ($strategy === 'php_soap') {
                return $this->sendWithPhpSoap($doc, $config, $payload, $mode, $see, $invoice);
            }
            $result = $see->send($invoice);
            $xml = null;
            try { $xml = $see->getFactory()->getLastXml(); } catch (Throwable $e) { $xml = null; }

            if (!$result->isSuccess()) {
                $error = $result->getError();
                $retryable = $this->retryableSunatError($error ?: '');
                $msg = 'SUNAT no recibio el documento: ' . ($error ? ($error->getCode().' - '.$error->getMessage()) : 'error desconocido');
                $rawDebug = $this->extractRawSoapDebug($see);
                if ($rawDebug) {
                    Log::warning('SUNAT sendBill fallo - detalle HTTP crudo', array_merge([
                        'document_number' => $doc['document_number'] ?? null,
                        'source' => $doc['source'] ?? null,
                        'id' => $doc['id'] ?? null,
                        'mode' => $mode,
                        'sunat_error' => $error ? ['code' => $error->getCode(), 'message' => $error->getMessage()] : null,
                    ], $rawDebug));
                }
                return [
                    'ok' => true,
                    'sent' => false,
                    'retryable' => $retryable,
                    'status' => $retryable ? 'pendiente_reintento' : 'error_envio',
                    'message' => $retryable ? ($msg . '. Queda pendiente para reintento automatico/manual.') : $msg,
                    'mode' => $mode,
                    'document' => $doc,
                    'sunat_payload' => $payload,
                    'sunat_error' => $error ? ['code' => $error->getCode(), 'message' => $error->getMessage()] : null,
                    'sunat_raw_debug' => $rawDebug,
                    'xml_name' => method_exists($invoice, 'getName') ? $invoice->getName() : null,
                    'xml' => $xml,
                ];
            }

            $cdr = $result->getCdrResponse();
            $code = $cdr ? (int)$cdr->getCode() : null;
            $status = $code === 0 ? 'aceptado' : (($code >= 2000 && $code <= 3999) ? 'rechazado' : 'observado');
            $cdrId = ($cdr ? (string)$cdr->getCode() : 'CDR') . '-' . $doc['document_number'] . '-' . date('His');
            $cdrZip = null;
            try { $cdrZip = base64_encode($result->getCdrZip()); } catch (Throwable $e) { $cdrZip = null; }
            return [
                'ok' => true,
                'sent' => true,
                'status' => $status,
                'message' => $cdr ? $cdr->getDescription() : 'Documento enviado a SUNAT.',
                'cdr' => $cdrId,
                'mode' => $mode,
                'document' => $doc,
                'sunat_payload' => $payload,
                'sunat_response' => [
                    'code' => $code,
                    'description' => $cdr ? $cdr->getDescription() : null,
                    'notes' => $cdr ? $cdr->getNotes() : [],
                ],
                'xml_name' => method_exists($invoice, 'getName') ? $invoice->getName() : null,
                'xml' => $xml,
                'cdr_zip_base64' => $cdrZip,
            ];
        } catch (Throwable $e) {
            $retryable = $this->retryableSunatError($e->getMessage());
            return [
                'ok' => true,
                'sent' => false,
                'retryable' => $retryable,
                'status' => $retryable ? 'pendiente_reintento' : 'error_envio',
                'message' => ($retryable ? 'SUNAT no respondio o hubo un problema de red: ' : 'Error comunicando con SUNAT/Greenter: ') . $e->getMessage(),
                'mode' => $mode,
                'document' => $doc,
                'sunat_payload' => $payload,
            ];
        }
    }

    /**
     * Genera y FIRMA el XML (UBL) de un documento con Greenter, SIN enviarlo a
     * SUNAT. Sirve para reconstruir el CPE de comprobantes históricos cuyo XML
     * el sistema anterior ya no conserva. El XML resultante es un CPE válido y
     * firmado con el certificado de la empresa; NO es byte-idéntico al original
     * (la firma y timestamps se recalculan), pero es válido para archivo.
     */
    public function generateSignedXml(string $source, $id, array $company = []): array
    {
        $doc = $this->getDocument($source, $id);
        if (!$doc) return ['ok' => false, 'message' => 'Documento no encontrado.'];

        $config = $this->config($company);
        $mode = $this->normalizeMode((string)($company['mode'] ?? $config['mode'] ?? 'beta'));
        $config['mode'] = $mode;

        $missing = $this->missingForSend($doc, $config);
        if ($missing) return ['ok' => false, 'message' => 'Faltan datos para firmar: ' . implode('; ', $missing), 'missing' => $missing];

        try {
            $see = $this->makeGreenterSee($config, $mode);
            $invoice = in_array($doc['sunat_code'], ['07', '08'], true)
                ? $this->makeGreenterNote($doc, $config)
                : $this->makeGreenterInvoice($doc, $config);
            $xml = $see->getXmlSigned($invoice);
            $name = method_exists($invoice, 'getName') ? $invoice->getName() : ($doc['document_number'] ?? '');
            if (!$xml) return ['ok' => false, 'message' => 'Greenter no devolvió XML firmado.'];
            return ['ok' => true, 'xml' => $xml, 'name' => $name, 'document_number' => $doc['document_number'] ?? null];
        } catch (Throwable $e) {
            return ['ok' => false, 'message' => 'Error generando XML: ' . $e->getMessage()];
        }
    }

    private function sendWithPhpSoap(array $doc, array $config, array $payload, string $mode, $see, $invoice): array
    {
        $xml = $see->getXmlSigned($invoice);
        $xmlName = method_exists($invoice, 'getName') ? $invoice->getName() : null;
        if (!$xml || !$xmlName) {
            throw new \RuntimeException('No se pudo generar el XML firmado para envío manual SOAP.');
        }

        $zipContent = $this->compressXmlForSunat($xmlName . '.xml', $xml);
        $response = $this->postBillToSunat(
            $this->sunatBillServiceEndpoint($mode),
            ($config['ruc'] ?? '') . $this->normalizeSolUser((string)($config['sol_user'] ?? '')),
            (string)($config['sol_password'] ?? ''),
            $xmlName . '.zip',
            $zipContent
        );

        if (empty($response['ok'])) {
            $retryable = $this->retryableSunatError($response['message'] ?? '');
            return [
                'ok' => true,
                'sent' => false,
                'retryable' => $retryable,
                'status' => $retryable ? 'pendiente_reintento' : 'error_envio',
                'message' => 'SUNAT no recibio el documento: ' . ($response['message'] ?? 'error desconocido'),
                'mode' => $mode,
                'document' => $doc,
                'sunat_payload' => $payload,
                'sunat_error' => [
                    'code' => $response['error_code'] ?? null,
                    'message' => $response['message'] ?? 'Error SOAP manual',
                ],
                'sunat_raw_debug' => [
                    'response_headers' => $response['headers'] ?? null,
                    'response_body' => isset($response['body']) ? substr((string)$response['body'], 0, 4000) : null,
                    'request_excerpt' => isset($response['request']) ? substr((string)$response['request'], 0, 800) : null,
                ],
                'xml_name' => $xmlName,
                'xml' => $xml,
            ];
        }

        $cdrZip = base64_decode((string)$response['application_response'], true);
        if ($cdrZip === false || $cdrZip === '') {
            throw new \RuntimeException('SUNAT respondió sin applicationResponse (CDR ZIP).');
        }

        $cdr = $this->extractCdrResponse($cdrZip);
        $code = $cdr ? (int)$cdr->getCode() : null;
        $status = $code === 0 ? 'aceptado' : (($code >= 2000 && $code <= 3999) ? 'rechazado' : 'observado');
        $cdrId = ($cdr ? (string)$cdr->getCode() : 'CDR') . '-' . $doc['document_number'] . '-' . date('His');

        return [
            'ok' => true,
            'sent' => true,
            'status' => $status,
            'message' => $cdr ? $cdr->getDescription() : 'Documento enviado a SUNAT.',
            'cdr' => $cdrId,
            'mode' => $mode,
            'document' => $doc,
            'sunat_payload' => $payload,
            'sunat_response' => [
                'code' => $code,
                'description' => $cdr ? $cdr->getDescription() : null,
                'notes' => $cdr ? $cdr->getNotes() : [],
            ],
            'sunat_raw_debug' => [
                'response_headers' => $response['headers'] ?? null,
                'response_body' => isset($response['body']) ? substr((string)$response['body'], 0, 4000) : null,
                'request_excerpt' => isset($response['request']) ? substr((string)$response['request'], 0, 800) : null,
            ],
            'xml_name' => $xmlName,
            'xml' => $xml,
            'cdr_zip_base64' => base64_encode($cdrZip),
        ];
    }

    private function compressXmlForSunat(string $filename, string $xml): string
    {
        $zip = new \Greenter\Zip\ZipFly();
        return (string)$zip->compress($filename, $xml);
    }

    private function extractCdrResponse(string $cdrZip)
    {
        $reader = new \Greenter\Ws\Reader\DomCdrReader(new \Greenter\Ws\Reader\XmlReader());
        $decompressor = new \Greenter\Zip\ZipDecompressDecorator(new \Greenter\Zip\ZipFly());
        $files = $decompressor->decompress($cdrZip, function (?string $filename) {
            return 'xml' === strtolower(pathinfo((string)$filename, PATHINFO_EXTENSION));
        });
        $xml = empty($files) ? '' : ($files[0]['content'] ?? '');
        return $reader->getCdrResponse($xml);
    }

    private function postBillToSunat(string $endpoint, string $username, string $password, string $zipName, string $zipContent): array
    {
        $request = $this->buildSendBillEnvelope($username, $password, $zipName, $zipContent);
        if (!function_exists('curl_init')) {
            return ['ok' => false, 'message' => 'cURL no está disponible para envío SOAP manual.'];
        }

        $ch = curl_init($endpoint);
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $request,
            CURLOPT_HTTPHEADER => [
                'Content-Type: text/xml; charset=utf-8',
                'Accept: text/xml',
                'SOAPAction: "urn:sendBill"',
                'Content-Length: ' . strlen($request),
            ],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HEADER => true,
            CURLOPT_CONNECTTIMEOUT => 25,
            CURLOPT_TIMEOUT => 90,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
        ]);
        $raw = curl_exec($ch);
        $err = curl_error($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $headerSize = (int)curl_getinfo($ch, CURLINFO_HEADER_SIZE);
        curl_close($ch);

        $raw = $raw === false ? '' : (string)$raw;
        $headers = $headerSize > 0 ? substr($raw, 0, $headerSize) : null;
        $body = $headerSize > 0 ? substr($raw, $headerSize) : $raw;
        $fault = $this->extractSoapFaultMessage($body) ?: null;
        $appResponse = $this->extractSoapTag($body, 'applicationResponse');

        return [
            'ok' => $code >= 200 && $code < 300 && !empty($appResponse),
            'http_code' => $code,
            'headers' => $headers,
            'body' => $body,
            'request' => preg_replace('/(<[^:>]*:?Password[^>]*>)[^<]*(<\\/[^:>]*:?Password>)/i', '$1[REDACTED]$2', $request),
            'message' => $fault ?: ($err ?: ('HTTP ' . $code)),
            'error_code' => $this->extractDigits($fault),
            'application_response' => $appResponse,
        ];
    }

    private function buildSendBillEnvelope(string $username, string $password, string $zipName, string $zipContent): string
    {
        $e = fn($v) => htmlspecialchars((string)$v, ENT_XML1 | ENT_QUOTES, 'UTF-8');
        return '<?xml version="1.0" encoding="UTF-8"?>'
            . '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ser="http://service.sunat.gob.pe" xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">'
            . '<soapenv:Header><wsse:Security><wsse:UsernameToken>'
            . '<wsse:Username>'.$e($username).'</wsse:Username>'
            . '<wsse:Password>'.$e($password).'</wsse:Password>'
            . '</wsse:UsernameToken></wsse:Security></soapenv:Header>'
            . '<soapenv:Body><ser:sendBill>'
            . '<fileName>'.$e($zipName).'</fileName>'
            . '<contentFile>'.$e(base64_encode($zipContent)).'</contentFile>'
            . '</ser:sendBill></soapenv:Body></soapenv:Envelope>';
    }

    private function extractSoapTag(string $xml, string $tag): ?string
    {
        if (preg_match('/<[^:>]*:?'.preg_quote($tag, '/').'\b[^>]*>(.*?)<\/[^:>]*:?'.preg_quote($tag, '/').'>/is', $xml, $m)) {
            return html_entity_decode(trim($m[1]), ENT_QUOTES | ENT_XML1, 'UTF-8');
        }
        return null;
    }

    private function extractDigits(?string $text): ?string
    {
        $digits = preg_replace('/\D+/', '', (string)$text);
        return $digits !== '' ? $digits : null;
    }

    private function retryableSunatError($errorOrMessage): bool
    {
        $text = is_object($errorOrMessage) && method_exists($errorOrMessage, 'getMessage')
            ? (($errorOrMessage->getCode() ? $errorOrMessage->getCode().' ' : '').$errorOrMessage->getMessage())
            : (string)$errorOrMessage;
        $text = Str::lower($text);
        foreach (['could not connect', 'connection', 'timeout', 'timed out', 'failed to connect', 'temporary', 'internal error', 'http 500', 'service unavailable'] as $needle) {
            if (Str::contains($text, $needle)) return true;
        }
        return false;
    }

    private function makeGreenterSee(array $config, string $mode)
    {
        $certificate = $this->loadCertificateForGreenter($config);
        $see = new \Greenter\See();
        // Habilita trace en el SoapClient interno para poder recuperar el cuerpo
        // real de la respuesta HTTP de SUNAT cuando el status no es 2xx. Por
        // defecto ext-soap descarta ese cuerpo y solo deja "HTTP - <reason>",
        // ocultando el detalle real (SOAP Fault) que SUNAT sí devuelve.
        try {
            $ref = new \ReflectionProperty($see, 'wsClient');
            $ref->setAccessible(true);
            $ref->setValue($see, new \Greenter\Ws\Services\SoapClient('', [
                'trace' => true,
                'exceptions' => true,
                'stream_context' => stream_context_create([
                    'ssl' => [
                        'verify_peer' => false,
                        'verify_peer_name' => false,
                        'allow_self_signed' => true,
                    ],
                    'http' => ['ignore_errors' => true],
                ]),
            ]));
        } catch (Throwable $e) {
            // Si falla el reflection (p.ej. cambio de version de Greenter),
            // seguimos con el cliente por defecto sin trace.
        }
        $see->setCertificate($certificate);
        $see->setService($this->greenterEndpoint($mode));
        $see->setClaveSOL($config['ruc'], $this->normalizeSolUser($config['sol_user']), $config['sol_password']);
        return $see;
    }

    private function extractRawSoapDebug($see): ?array
    {
        try {
            $ref = new \ReflectionProperty($see, 'wsClient');
            $ref->setAccessible(true);
            $wsClient = $ref->getValue($see);
            if (!$wsClient) return null;
            $lastResponse = method_exists($wsClient, '__getLastResponse') ? $wsClient->__getLastResponse() : null;
            $lastRequest = method_exists($wsClient, '__getLastRequest') ? $wsClient->__getLastRequest() : null;
            $lastHeaders = method_exists($wsClient, '__getLastResponseHeaders') ? $wsClient->__getLastResponseHeaders() : null;
            // Nunca exponer la Clave SOL en claro: el envelope SOAP la lleva
            // en <Password>...</Password> dentro del header WS-Security.
            if ($lastRequest) {
                $lastRequest = preg_replace('/(<[^:>]*:?Password[^>]*>)[^<]*(<\/[^:>]*:?Password>)/i', '$1[REDACTED]$2', $lastRequest);
            }
            return [
                'response_headers' => $lastHeaders,
                'response_body' => $lastResponse ? substr($lastResponse, 0, 4000) : null,
                'request_excerpt' => $lastRequest ? substr($lastRequest, 0, 800) : null,
            ];
        } catch (Throwable $e) {
            return null;
        }
    }

    private function safeConfigSnapshot(array $config): array
    {
        return [
            'company_id' => $config['company_id'] ?? null,
            'mode' => $config['mode'] ?? null,
            'endpoint_label' => $this->endpointLabel((string) ($config['mode'] ?? '')),
            'send_strategy' => $config['send_strategy'] ?? 'greenter',
            'ruc' => $config['ruc'] ?? null,
            'razon_social' => $config['razon_social'] ?? null,
            'nombre_comercial' => $config['nombre_comercial'] ?? null,
            'sol_user' => $config['sol_user'] ?? null,
            'sol_password_masked' => $this->maskSecret((string) ($config['sol_password'] ?? '')),
            'certificate_path' => $config['certificate_path'] ?? null,
            'certificate_password_masked' => $this->maskSecret((string) ($config['certificate_password'] ?? '')),
        ];
    }

    private function maskSecret(string $value): string
    {
        $trimmed = trim($value);
        if ($trimmed === '') return '';
        $len = strlen($trimmed);
        if ($len <= 2) return str_repeat('*', $len);
        return substr($trimmed, 0, 1) . str_repeat('*', max(1, $len - 2)) . substr($trimmed, -1);
    }

    public function preflightCompanyConfig(array $company = [], ?array $doc = null): array
    {
        $config = $this->config($company);
        $issues = [];
        $warnings = [];

        foreach (['ruc', 'razon_social', 'ubigeo', 'direccion', 'sol_user', 'sol_password', 'certificate_path'] as $key) {
            if (trim((string)($config[$key] ?? '')) === '') {
                $issues[] = 'Falta ' . $key . ' en la configuración SUNAT.';
            }
        }

        $certPath = (string)($config['certificate_path'] ?? '');
        $ext = strtolower(pathinfo($certPath, PATHINFO_EXTENSION));
        if ($certPath !== '') {
            if (!in_array($ext, ['pfx', 'p12', 'pem'], true)) {
                $issues[] = 'El certificado debe ser .pfx, .p12 o .pem.';
            } elseif ($ext === 'pem') {
                try {
                    $pem = $this->loadCertificateForGreenter($config);
                    if (!Str::contains($pem, 'BEGIN CERTIFICATE')) {
                        $issues[] = 'El archivo .pem no contiene el certificado público.';
                    }
                    if (!Str::contains($pem, ['BEGIN PRIVATE KEY', 'BEGIN RSA PRIVATE KEY'])) {
                        $issues[] = 'El archivo .pem debe incluir también la clave privada.';
                    }
                    if (Str::contains($pem, 'ENCRYPTED PRIVATE KEY')) {
                        $issues[] = 'El .pem tiene clave privada cifrada. Usa .pfx/.p12 o un .pem combinado sin cifrar.';
                    }
                } catch (Throwable $e) {
                    $issues[] = 'No se pudo validar el certificado cargado: ' . $e->getMessage();
                }
            } else {
                try {
                    $this->loadCertificateForGreenter($config);
                } catch (Throwable $e) {
                    $issues[] = 'No se pudo abrir el certificado digital: ' . $e->getMessage();
                }
            }
        }

        if ($doc) {
            if (($doc['sunat_code'] ?? '') === '01' && strlen($this->digits($doc['customer_document'] ?? '')) !== 11) {
                $issues[] = 'La factura requiere RUC válido de 11 dígitos en el cliente.';
            }
            if (($doc['sunat_code'] ?? '') === '03' && trim((string)($doc['customer_document'] ?? '')) === '') {
                $warnings[] = 'La boleta saldrá sin documento del cliente y se normalizará a 00000000.';
            }
        }

        return [
            'ok' => count($issues) === 0,
            'mode' => $config['mode'] ?? null,
            'send_strategy' => $config['send_strategy'] ?? 'greenter',
            'blocking_issues' => array_values(array_unique($issues)),
            'warnings' => array_values(array_unique($warnings)),
        ];
    }


    /**
     * FIX 2026-06-30: Certificados digitales en MinIO (disco `s3` de Laravel,
     * ya configurado en config/filesystems.php y apuntando al servicio
     * `minio` definido en docker-compose.yml).
     *
     * Antes `certificate_path` era una ruta de archivo en el disco local del
     * contenedor (`/var/www/html/storage/app/sunat/certs/...`), hardcodeada
     * a un único certificado de una compañía específica. Eso tenía dos
     * problemas: (1) no escalaba a multi-compañía con datos reales por
     * tenant, y (2) se perdía si el contenedor se recreaba sin volumen
     * persistente para esa carpeta.
     *
     * Ahora `certificate_path` (guardado en `companies.sunat_cert_path`)
     * es una CLAVE DE OBJETO dentro del bucket de MinIO, con el patrón:
     *   sunat-certs/{company_id}/certificado.pfx
     *
     * Esta función ya no resuelve una ruta de filesystem: simplemente
     * normaliza/genera la clave de objeto esperada para una compañía.
     */
    private function resolveSunatCertificateKey($path, ?int $companyId = null): string
    {
        $path = trim((string) $path);

        if ($path !== '') {
            // Ya viene como clave de objeto completa (ej. guardada previamente).
            return $path;
        }

        if ($companyId) {
            // Buscar con las extensiones soportadas, en orden de preferencia.
            // Si MinIO no responde (no configurado, caído, credenciales
            // inválidas), no reventamos aquí: simplemente no encontramos
            // certificado, y el error claro se da más arriba al intentar
            // usarlo (missingForSend / loadCertificateForGreenter).
            foreach (['pfx', 'p12'] as $ext) {
                $candidate = "sunat-certs/{$companyId}/certificado.{$ext}";
                try {
                    if (\Illuminate\Support\Facades\Storage::disk('s3')->exists($candidate)) {
                        return $candidate;
                    }
                } catch (Throwable $e) {
                    break;
                }
            }
        }

        return '';
    }

    /**
     * Lee el contenido binario del certificado desde MinIO (disco s3) y lo
     * convierte al formato que Greenter necesita (PEM, sin password, ya
     * desempaquetado del .pfx/.p12 original).
     *
     * Antes leía con `file_get_contents($certPath)` asumiendo un archivo en
     * disco local del contenedor. Ahora descarga el objeto desde MinIO a
     * un archivo temporal (Greenter/XMLSecLibs requiere bytes en memoria,
     * lo cual obtenemos directamente de Storage::get(), sin necesidad real
     * de tocar el filesystem local).
     *
     * Si el disco `s3` no está configurado en este entorno (ej. entorno de
     * desarrollo local sin MinIO levantado), se lanza un error explícito en
     * vez de dejar que la excepción de bajo nivel del SDK de AWS confunda
     * al usuario.
     */
    private function loadCertificateForGreenter(array $config): string
    {
        $companyId = $config['company_id'] ?? null;

        try {
            $certKey = $this->resolveSunatCertificateKey($config['certificate_path'] ?? '', $companyId);
        } catch (Throwable $e) {
            throw new \RuntimeException('No se pudo conectar con el almacenamiento de certificados (MinIO). Verifica que el servicio esté disponible: ' . $e->getMessage());
        }

        if ($certKey === '') {
            throw new \RuntimeException('No se encontró certificado digital para esta compañía. Súbelo desde Settings → Certificado (o desde el panel de SuperAdmin).');
        }

        try {
            $exists = \Illuminate\Support\Facades\Storage::disk('s3')->exists($certKey);
        } catch (Throwable $e) {
            throw new \RuntimeException('No se pudo conectar con el almacenamiento de certificados (MinIO) para verificar el archivo: ' . $e->getMessage());
        }

        if (!$exists) {
            throw new \RuntimeException("El certificado digital ya no existe en el almacenamiento (clave: {$certKey}). Vuelve a subirlo.");
        }

        $password = (string) ($config['certificate_password'] ?? '');
        $ext = strtolower(pathinfo($certKey, PATHINFO_EXTENSION));

        try {
            $bytes = \Illuminate\Support\Facades\Storage::disk('s3')->get($certKey);
        } catch (Throwable $e) {
            throw new \RuntimeException('No se pudo descargar el certificado digital desde el almacenamiento: ' . $e->getMessage());
        }

        if ($bytes === null || $bytes === false) {
            throw new \RuntimeException('No se pudo leer el certificado digital desde el almacenamiento.');
        }

        if (in_array($ext, ['pfx', 'p12'], true)) {
            if (!class_exists('Greenter\XMLSecLibs\Certificate\X509Certificate') || !class_exists('Greenter\XMLSecLibs\Certificate\X509ContentType')) {
                throw new \RuntimeException('Greenter XMLSecLibs no esta disponible para leer certificado PFX/P12. Instala greenter/lite.');
            }
            try {
                $certificate = new \Greenter\XMLSecLibs\Certificate\X509Certificate($bytes, $password);
                return $certificate->export(\Greenter\XMLSecLibs\Certificate\X509ContentType::PEM);
            } catch (Throwable $e) {
                throw new \RuntimeException('No se pudo abrir el certificado PFX/P12. Verifica la clave del certificado digital: ' . $e->getMessage());
            }
        }

        if (trim((string) $bytes) === '') {
            throw new \RuntimeException('El certificado digital esta vacio o no se pudo leer.');
        }

        return (string) $bytes;
    }

    /**
     * Determina si el certificado de una compañía requiere contraseña.
     * Antes inspeccionaba un archivo local con `is_file()`/`file_get_contents()`;
     * ahora consulta el objeto en MinIO. Si MinIO no responde, se asume que
     * no se puede determinar (false) en vez de propagar el error — esta
     * función solo se usa como heurística informativa, no bloqueante.
     */
    private function certificateNeedsPassword(string $certKey): bool
    {
        $ext = strtolower(pathinfo($certKey, PATHINFO_EXTENSION));
        if (in_array($ext, ['pfx', 'p12'], true)) return true;

        if ($certKey === '') return false;

        try {
            if (!\Illuminate\Support\Facades\Storage::disk('s3')->exists($certKey)) {
                return false;
            }
            $bytes = \Illuminate\Support\Facades\Storage::disk('s3')->get($certKey);
            $head = is_string($bytes) ? substr($bytes, 0, 512) : '';
            return stripos($head, 'ENCRYPTED PRIVATE KEY') !== false;
        } catch (Throwable $e) {
            return false;
        }
    }

    private function makeGreenterNote(array $doc, array $config)
    {
        if (!class_exists('Greenter\\Model\\Sale\\Note')) {
            throw new \RuntimeException('La versión de Greenter instalada no expone Greenter\\Model\\Sale\\Note para enviar Nota de Crédito/Débito.');
        }
        [$serie, $correlativo] = $this->splitSeries($doc['document_number'], $doc['sunat_code']);
        $correlativo = str_pad((string) $correlativo, 6, '0', STR_PAD_LEFT);
        $refType = $this->sunatCode($doc['reference_document_type'] ?? 'boleta', 'pos_sale');
        $refNumber = $this->normalizeSeriesNumber((string)($doc['reference_document_number'] ?? ''), $refType, null);
        $address = (new \Greenter\Model\Company\Address())
            ->setUbigueo($config['ubigeo'])
            ->setDepartamento($config['departamento'])
            ->setProvincia($config['provincia'])
            ->setDistrito($config['distrito'])
            ->setUrbanizacion('-')
            ->setDireccion($config['direccion'])
            ->setCodLocal('0000');
        $company = (new \Greenter\Model\Company\Company())
            ->setRuc($config['ruc'])
            ->setRazonSocial($config['razon_social'])
            ->setNombreComercial($config['nombre_comercial'] ?: $config['razon_social'])
            ->setAddress($address);
        $clientDoc = $this->digits($doc['customer_document'] ?? '');
        $clientType = $refType === '01' ? '6' : ($clientDoc ? (strlen($clientDoc) === 11 ? '6' : (strlen($clientDoc) === 8 ? '1' : '0')) : '0');
        if ($clientType === '0' && $clientDoc === '') $clientDoc = '00000000';
        if ($clientDoc === '') $clientDoc = '-';
        $client = (new \Greenter\Model\Client\Client())
            ->setTipoDoc($clientType)
            ->setNumDoc($clientDoc)
            ->setRznSocial($doc['customer_name'] ?: 'CLIENTE VARIOS');
        $b = $this->computeIgvBuckets($doc);
        $base = $b['gravadas'];
        $igv = $b['igv'];
        $total = $b['total'];
        $valorVenta = round($b['gravadas'] + $b['exoneradas'] + $b['inafectas'], 2);
        $note = (new \Greenter\Model\Sale\Note())
            ->setUblVersion('2.1')
            ->setTipoDoc($doc['sunat_code'])
            ->setSerie($serie)
            ->setCorrelativo($correlativo)
            ->setFechaEmision(new DateTime(($doc['created_at'] ? substr((string)$doc['created_at'], 0, 19) : date('Y-m-d H:i:s')) . '-05:00'))
            ->setTipDocAfectado($refType)
            ->setNumDocfectado($refNumber)
            ->setCodMotivo($doc['reason_code'] ?: '01')
            ->setDesMotivo($doc['reason'] ?: 'Anulación de la operación')
            ->setTipoMoneda('PEN')
            ->setCompany($company)
            ->setClient($client)
            ->setMtoOperGravadas($base)
            ->setMtoIGV($igv)
            ->setTotalImpuestos($igv)
            ->setMtoImpVenta($total);
        if (method_exists($note, 'setValorVenta')) $note->setValorVenta($valorVenta);
        if (method_exists($note, 'setSubTotal')) $note->setSubTotal($total);
        if ($b['exoneradas'] > 0 && method_exists($note, 'setMtoOperExoneradas')) $note->setMtoOperExoneradas($b['exoneradas']);
        if ($b['inafectas'] > 0 && method_exists($note, 'setMtoOperInafectas')) $note->setMtoOperInafectas($b['inafectas']);
        $legend = (new \Greenter\Model\Sale\Legend())->setCode('1000')->setValue($this->amountLegend($total));
        $note->setDetails($this->makeGreenterDetails($doc))->setLegends([$legend]);
        return $note;
    }

    private function makeGreenterInvoice(array $doc, array $config)
    {
        [$serie, $correlativo] = $this->splitSeries($doc['document_number'], $doc['sunat_code']);
        $correlativo = str_pad((string) $correlativo, 6, '0', STR_PAD_LEFT);
        $address = (new \Greenter\Model\Company\Address())
            ->setUbigueo($config['ubigeo'])
            ->setDepartamento($config['departamento'])
            ->setProvincia($config['provincia'])
            ->setDistrito($config['distrito'])
            ->setUrbanizacion('-')
            ->setDireccion($config['direccion'])
            ->setCodLocal('0000');
        $company = (new \Greenter\Model\Company\Company())
            ->setRuc($config['ruc'])
            ->setRazonSocial($config['razon_social'])
            ->setNombreComercial($config['nombre_comercial'] ?: $config['razon_social'])
            ->setAddress($address);

        $clientDoc = $this->digits($doc['customer_document'] ?? '');
        $clientType = $doc['sunat_code'] === '01' ? '6' : ($clientDoc ? (strlen($clientDoc) === 11 ? '6' : (strlen($clientDoc) === 8 ? '1' : '0')) : '0');
        if ($clientType === '0' && $clientDoc === '') $clientDoc = '00000000';
        if ($clientDoc === '') $clientDoc = '-';
        $client = (new \Greenter\Model\Client\Client())
            ->setTipoDoc($clientType)
            ->setNumDoc($clientDoc)
            ->setRznSocial($doc['customer_name'] ?: 'CLIENTE VARIOS');

        $b = $this->computeIgvBuckets($doc);
        $base = $b['gravadas'];
        $igv = $b['igv'];
        $total = $b['total'];
        $valorVenta = round($b['gravadas'] + $b['exoneradas'] + $b['inafectas'], 2);
        $invoice = (new \Greenter\Model\Sale\Invoice())
            ->setUblVersion('2.1')
            ->setTipoOperacion('0101')
            ->setTipoDoc($doc['sunat_code'])
            ->setSerie($serie)
            ->setCorrelativo($correlativo)
            ->setFechaEmision(new DateTime(($doc['created_at'] ? substr((string)$doc['created_at'], 0, 19) : date('Y-m-d H:i:s')) . '-05:00'))
            ->setTipoMoneda('PEN')
            ->setCompany($company)
            ->setClient($client)
            ->setMtoOperGravadas($base)
            ->setMtoIGV($igv)
            ->setTotalImpuestos($igv)
            ->setValorVenta($valorVenta)
            ->setSubTotal($total)
            ->setMtoImpVenta($total);
        if ($b['exoneradas'] > 0 && method_exists($invoice, 'setMtoOperExoneradas')) $invoice->setMtoOperExoneradas($b['exoneradas']);
        if ($b['inafectas'] > 0 && method_exists($invoice, 'setMtoOperInafectas')) $invoice->setMtoOperInafectas($b['inafectas']);
        if (class_exists('Greenter\\Model\\Sale\\FormaPagos\\FormaPagoContado') && method_exists($invoice, 'setFormaPago')) {
            $invoice->setFormaPago(new \Greenter\Model\Sale\FormaPagos\FormaPagoContado());
        }

        $details = $this->makeGreenterDetails($doc);
        $legend = (new \Greenter\Model\Sale\Legend())
            ->setCode('1000')
            ->setValue($this->amountLegend($total));
        $invoice->setDetails($details)->setLegends([$legend]);
        return $invoice;
    }

    /**
     * Condición de IGV por línea: 'gravado' (default), 'exonerado' o
     * 'inafecto', leída de products.igv_condition por product_id. Un solo
     * query por documento; sin product_id → gravado (comportamiento histórico).
     */
    private function itemIgvConditions(array $items): array
    {
        $ids = array_values(array_filter(array_map(fn ($it) => (int) (((array) $it)['product_id'] ?? 0), $items)));
        if (! $ids || ! \Illuminate\Support\Facades\Schema::hasColumn('products', 'igv_condition')) return [];
        return \Illuminate\Support\Facades\DB::table('products')->whereIn('id', $ids)
            ->pluck('igv_condition', 'id')
            ->map(fn ($c) => strtolower((string) $c))->all();
    }

    /** Desglose fiscal por línea de un item (misma matemática que el detalle). */
    private function itemFiscal(float $total, string $condition): array
    {
        if (in_array($condition, ['exonerado', 'inafecto'])) {
            // Exonerado (20) / Inafecto (30): sin IGV, la base es el total.
            return ['base' => $total, 'igv' => 0.0, 'pct' => 0.00, 'tip' => $condition === 'exonerado' ? '20' : '30'];
        }
        $base = round($total / 1.18, 2);
        return ['base' => $base, 'igv' => round($total - $base, 2), 'pct' => 18.00, 'tip' => '10'];
    }

    /**
     * Totales del comprobante por bucket (gravadas/exoneradas/inafectas).
     * Sin items o todo gravado devuelve exactamente los base/igv históricos.
     */
    private function computeIgvBuckets(array $doc): array
    {
        $items = $doc['items'] ?? [];
        $docTotal = round((float) ($doc['total'] ?? 0), 2);
        if (! $items) {
            return ['gravadas' => round((float) $doc['base'], 2), 'exoneradas' => 0.0, 'inafectas' => 0.0,
                    'igv' => round((float) $doc['igv'], 2), 'total' => $docTotal];
        }
        $conds = $this->itemIgvConditions($items);
        $b = ['gravadas' => 0.0, 'exoneradas' => 0.0, 'inafectas' => 0.0, 'igv' => 0.0, 'total' => $docTotal];
        $hasSpecial = false;
        foreach ($items as $it) {
            $it = (array) $it;
            $qty = max(0.01, (float) ($it['qty'] ?? $it['quantity'] ?? 1));
            $total = round((float) ($it['total'] ?? ($qty * (float) ($it['unit_price'] ?? 0))), 2);
            if ($total <= 0) $total = round($docTotal / max(1, count($items)), 2);
            $cond = $conds[(int) ($it['product_id'] ?? 0)] ?? 'gravado';
            $f = $this->itemFiscal($total, $cond);
            if ($f['tip'] === '20') { $b['exoneradas'] += $f['base']; $hasSpecial = true; }
            elseif ($f['tip'] === '30') { $b['inafectas'] += $f['base']; $hasSpecial = true; }
            else { $b['gravadas'] += $f['base']; $b['igv'] += $f['igv']; }
        }
        if (! $hasSpecial) {
            // Todo gravado: usa los totales ya persistidos (histórico exacto).
            return ['gravadas' => round((float) $doc['base'], 2), 'exoneradas' => 0.0, 'inafectas' => 0.0,
                    'igv' => round((float) $doc['igv'], 2), 'total' => $docTotal];
        }
        foreach (['gravadas', 'exoneradas', 'inafectas', 'igv'] as $k) $b[$k] = round($b[$k], 2);
        return $b;
    }

    private function makeGreenterDetails(array $doc): array
    {
        $items = $doc['items'] ?? [];
        if (!$items) {
            $items = [['product_name' => 'Venta', 'qty' => 1, 'unit_price' => $doc['total'], 'total' => $doc['total']]];
        }
        $details = [];
        $conds = $this->itemIgvConditions($items);
        foreach ($items as $idx => $it) {
            $it = (array)$it;
            $qty = max(0.01, (float)($it['qty'] ?? $it['quantity'] ?? 1));
            $total = round((float)($it['total'] ?? ($qty * (float)($it['unit_price'] ?? 0))), 2);
            if ($total <= 0) $total = round(((float)$doc['total']) / max(1, count($items)), 2);
            // Afectación por producto: gravado 18% (histórico), exonerado (20)
            // o inafecto (30) sin IGV — products.igv_condition.
            $f = $this->itemFiscal($total, $conds[(int)($it['product_id'] ?? 0)] ?? 'gravado');
            $base = $f['base'];
            $igv = $f['igv'];
            $unitBase = round($base / $qty, 6);
            $unitTotal = round($total / $qty, 6);
            $details[] = (new \Greenter\Model\Sale\SaleDetail())
                ->setCodProducto((string)($it['product_id'] ?? ('P' . ($idx + 1))))
                ->setUnidad('NIU')
                ->setCantidad($qty)
                ->setMtoValorUnitario($unitBase)
                ->setDescripcion((string)($it['product_name'] ?? $it['name'] ?? 'Item'))
                ->setMtoBaseIgv($base)
                ->setPorcentajeIgv($f['pct'])
                ->setIgv($igv)
                ->setTipAfeIgv($f['tip'])
                ->setTotalImpuestos($igv)
                ->setMtoValorVenta($base)
                ->setMtoPrecioUnitario($unitTotal);
        }
        return $details;
    }

    private function consultSunatStatus(array $doc, array $config, string $mode): ?array
    {
        if (($doc['sunat_status'] ?? '') === 'aceptado' && !empty($doc['cdr'])) {
            [$serie, $correlativo] = $this->splitSeries($doc['document_number'], $doc['sunat_code']);
            $doc['query_ruc'] = $config['ruc'] ?? env('SUNAT_RUC', '');
            return [
                'ok' => true,
                'exists' => true,
                'accepted' => true,
                'operation' => 'CDR recibido de SUNAT durante el envio',
                'code' => '0',
                'message' => 'Existe en SUNAT. Confirmado por CDR aceptado durante el envio.',
                'cdr' => $doc['cdr'],
                'query' => $this->sunatQueryPayload($doc, $serie, (int)$correlativo, $mode),
                'note' => 'SUNAT ya devolvio CDR positivo. La reconsulta SOAP es secundaria.',
            ];
        }
        try {
            $see = $this->makeGreenterSee($config, $mode);
            [$serie, $correlativo] = $this->splitSeries($doc['document_number'], $doc['sunat_code']);
            $corr = (int)$correlativo;
            $doc['query_ruc'] = $config['ruc'] ?? env('SUNAT_RUC', '');

            if (method_exists($see, 'getStatusCdr')) {
                $result = $see->getStatusCdr($config['ruc'], $doc['sunat_code'], $serie, $corr);
                return $this->normalizeSunatQueryResult($result, 'Greenter See::getStatusCdr', $doc, $serie, $corr);
            }

            $service = method_exists($see, 'getService') ? $see->getService() : null;
            if ($service) {
                foreach (['getStatusCdr', 'getStatus'] as $method) {
                    if (method_exists($service, $method)) {
                        $result = $service->{$method}($config['ruc'], $doc['sunat_code'], $serie, $corr);
                        return $this->normalizeSunatQueryResult($result, 'Greenter service::'.$method, $doc, $serie, $corr);
                    }
                }
            }

            return $this->directSoapGetStatusCdr($doc, $config, $mode, $serie, $corr);
        } catch (Throwable $e) {
            $msg = $e->getMessage();
            return [
                'ok' => false,
                'exists' => $this->looksLikeNotFound(null, $msg) ? false : null,
                'message' => 'No se pudo consultar SUNAT: ' . $msg,
                'error' => $msg,
            ];
        }
    }

    private function directSoapGetStatusCdr(array $doc, array $config, string $mode, string $serie, int $correlativo): array
    {
        $doc['query_ruc'] = $config['ruc'] ?? env('SUNAT_RUC', '');
        $query = $this->sunatQueryPayload($doc, $serie, $correlativo, $mode);

        $ruc = $this->digits($config['ruc'] ?? '');
        $solUser = $this->normalizeSolUser((string)($config['sol_user'] ?? ''));
        $password = (string)($config['sol_password'] ?? '');
        if (!$ruc || !$solUser || !$password) {
            return [
                'ok' => false,
                'exists' => null,
                'operation' => 'SUNAT SOAP directo billService.getStatusCdr',
                'message' => 'Faltan RUC, usuario SOL o clave para consultar SUNAT.',
                'query' => $query,
            ];
        }

        // getStatusCdr vive en el servicio de CONSULTA, no en el de envío.
        $endpoint = $this->sunatConsultServiceEndpoint($mode);
        $username = $ruc . $solUser;

        $soapXml = $this->buildGetStatusCdrEnvelope($username, $password, $ruc, $doc['sunat_code'], $serie, $correlativo);
        $lastError = null;
        foreach (['urn:getStatusCdr', ''] as $soapAction) {
            $response = $this->postSoapEnvelope($endpoint, $soapXml, $soapAction);
            if (!empty($response['ok'])) {
                return $this->normalizeRawSoapStatus(
                    $response['body'],
                    $doc,
                    $serie,
                    $correlativo,
                    $mode,
                    $endpoint,
                    $response['http_code'] ?? null
                );
            }
            $lastError = $response;
        }

        $message = $lastError['message'] ?? 'No se obtuvo respuesta de SUNAT.';
        return [
            'ok' => false,
            'exists' => $this->looksLikeNotFound(null, $message) ? false : null,
            'operation' => 'SUNAT SOAP directo billService.getStatusCdr',
            'message' => 'SUNAT SOAP directo respondió: '.$message,
            'query' => $query,
            'endpoint' => $endpoint,
            'http_code' => $lastError['http_code'] ?? null,
            'raw_response_sample' => isset($lastError['body']) ? substr((string)$lastError['body'], 0, 1800) : null,
        ];
    }

    private function buildGetStatusCdrEnvelope(string $username, string $password, string $ruc, string $tipo, string $serie, int $correlativo): string
    {
        $e = fn($v) => htmlspecialchars((string)$v, ENT_XML1 | ENT_QUOTES, 'UTF-8');
        return '<?xml version="1.0" encoding="UTF-8"?>'
            . '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ser="http://service.sunat.gob.pe" xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">'
            . '<soapenv:Header>'
            . '<wsse:Security>'
            . '<wsse:UsernameToken>'
            . '<wsse:Username>'.$e($username).'</wsse:Username>'
            . '<wsse:Password>'.$e($password).'</wsse:Password>'
            . '</wsse:UsernameToken>'
            . '</wsse:Security>'
            . '</soapenv:Header>'
            . '<soapenv:Body>'
            . '<ser:getStatusCdr>'
            . '<rucComprobante>'.$e($ruc).'</rucComprobante>'
            . '<tipoComprobante>'.$e($tipo).'</tipoComprobante>'
            . '<serieComprobante>'.$e($serie).'</serieComprobante>'
            . '<numeroComprobante>'.$e($correlativo).'</numeroComprobante>'
            . '</ser:getStatusCdr>'
            . '</soapenv:Body>'
            . '</soapenv:Envelope>';
    }

    private function postSoapEnvelope(string $endpoint, string $xml, string $soapAction = ''): array
    {
        if (function_exists('curl_init')) {
            $headers = [
                'Content-Type: text/xml; charset=utf-8',
                'Accept: text/xml',
                'Content-Length: '.strlen($xml),
            ];
            if ($soapAction !== '') $headers[] = 'SOAPAction: "'.$soapAction.'"';

            $ch = curl_init($endpoint);
            curl_setopt_array($ch, [
                CURLOPT_POST => true,
                CURLOPT_POSTFIELDS => $xml,
                CURLOPT_HTTPHEADER => $headers,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_HEADER => false,
                CURLOPT_CONNECTTIMEOUT => 25,
                CURLOPT_TIMEOUT => 60,
                CURLOPT_SSL_VERIFYPEER => true,
                CURLOPT_SSL_VERIFYHOST => 2,
            ]);
            $body = curl_exec($ch);
            $err = curl_error($ch);
            $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
            curl_close($ch);

            if ($body !== false && $code >= 200 && $code < 300) {
                return ['ok' => true, 'body' => $body, 'http_code' => $code];
            }

            return [
                'ok' => false,
                'body' => $body === false ? '' : $body,
                'http_code' => $code,
                'message' => trim(($err ? $err.' · ' : '').($body ? $this->extractSoapFaultMessage((string)$body) : 'HTTP '.$code)),
            ];
        }

        $ctx = stream_context_create([
            'http' => [
                'method' => 'POST',
                'header' => "Content-Type: text/xml; charset=utf-8\r\nAccept: text/xml\r\n".($soapAction !== '' ? 'SOAPAction: "'.$soapAction."\"\r\n" : ''),
                'content' => $xml,
                'timeout' => 60,
            ],
        ]);
        $body = @file_get_contents($endpoint, false, $ctx);
        $code = 0;
        foreach (($http_response_header ?? []) as $header) {
            if (preg_match('/^HTTP\/\S+\s+(\d+)/', $header, $m)) $code = (int)$m[1];
        }
        if ($body !== false && $code >= 200 && $code < 300) {
            return ['ok' => true, 'body' => $body, 'http_code' => $code];
        }
        return [
            'ok' => false,
            'body' => $body === false ? '' : $body,
            'http_code' => $code,
            'message' => $body ? $this->extractSoapFaultMessage((string)$body) : 'No se pudo abrir conexión HTTP con SUNAT.',
        ];
    }

    private function normalizeRawSoapStatus(string $xml, array $doc, string $serie, int $correlativo, string $mode, string $endpoint, ?int $httpCode = null): array
    {
        $fault = $this->extractSoapFaultMessage($xml);
        if ($fault && !Str::contains(Str::lower($xml), ['statuscdr', 'statuscode', 'applicationresponse'])) {
            return [
                'ok' => false,
                'exists' => $this->looksLikeNotFound(null, $fault) ? false : null,
                'operation' => 'SUNAT SOAP directo billService.getStatusCdr',
                'message' => $fault,
                'query' => $this->sunatQueryPayload($doc, $serie, $correlativo, $mode),
                'endpoint' => $endpoint,
                'http_code' => $httpCode,
                'raw_response_sample' => substr($xml, 0, 1800),
            ];
        }

        $parsed = $this->parseSunatStatusXml($xml);
        $code = $parsed['code'] ?? null;
        $message = trim((string)($parsed['message'] ?? ($fault ?: 'Consulta ejecutada en SUNAT.')));
        $content = $parsed['content'] ?? null;
        $notFound = $this->looksLikeNotFound($code, $message);
        $accepted = !$notFound && ($code === '0' || Str::contains(Str::lower($message), ['aceptad', 'existe']) || !empty($content));
        $exists = $notFound ? false : ($accepted || $code !== null || !empty($content) ? true : null);

        return [
            'ok' => $exists !== null,
            'exists' => $exists,
            'accepted' => $accepted,
            'operation' => 'SUNAT SOAP directo billService.getStatusCdr',
            'code' => $code,
            'message' => $message,
            'has_cdr_zip' => !empty($content),
            'cdr_zip_base64' => $content ?: null,   // ZIP del CDR (base64), para archivar el CDR recuperado
            'query' => $this->sunatQueryPayload($doc, $serie, $correlativo, $mode),
            'endpoint' => $endpoint,
            'http_code' => $httpCode,
            'raw_response_sample' => substr($xml, 0, 1800),
        ];
    }

    private function parseSunatStatusXml(string $xml): array
    {
        $out = [];
        foreach ([
            'statusCode' => 'code',
            'statusMessage' => 'message',
            'content' => 'content',
            'applicationResponse' => 'content',
        ] as $tag => $key) {
            if (preg_match('/<[^:>]*:?'.preg_quote($tag, '/').'\b[^>]*>(.*?)<\/[^:>]*:?'.preg_quote($tag, '/').'>/is', $xml, $m)) {
                $value = html_entity_decode(trim($m[1]), ENT_QUOTES | ENT_XML1, 'UTF-8');
                if ($value !== '') $out[$key] = $value;
            }
        }
        return $out;
    }

    private function extractSoapFaultMessage(string $xml): ?string
    {
        if (preg_match('/<[^:>]*:?faultstring\b[^>]*>(.*?)<\/[^:>]*:?faultstring>/is', $xml, $m)) {
            return html_entity_decode(trim(strip_tags($m[1])), ENT_QUOTES | ENT_XML1, 'UTF-8');
        }
        if (preg_match('/<[^:>]*:?Fault\b[^>]*>(.*?)<\/[^:>]*:?Fault>/is', $xml, $m)) {
            return trim(html_entity_decode(strip_tags($m[1]), ENT_QUOTES | ENT_XML1, 'UTF-8'));
        }
        return null;
    }

    private function sunatBillServiceEndpoint(string $mode): string
    {
        $custom = trim((string)env('SUNAT_BILL_SERVICE_URL', ''));
        if ($custom !== '') return preg_replace('/\?(wsdl|ns1\.wsdl)$/i', '', $custom);
        return $mode === 'beta'
            ? 'https://e-beta.sunat.gob.pe/ol-ti-itcpfegem-beta/billService'
            : 'https://e-factura.sunat.gob.pe/ol-ti-itcpfegem/billService';
    }

    /**
     * Endpoint de CONSULTA de comprobantes (getStatus / getStatusCdr). Es un
     * servicio DISTINTO al de envío: getStatusCdr no vive en billService
     * (ol-ti-itcpfegem), sino en el de consulta (ol-it-wsconscpegem). Apuntarlo
     * al de envío devuelve HTTP 500 (nginx "servicio no disponible").
     */
    private function sunatConsultServiceEndpoint(string $mode): string
    {
        $custom = trim((string)env('SUNAT_CONSULT_SERVICE_URL', ''));
        if ($custom !== '') return preg_replace('/\?(wsdl|ns1\.wsdl)$/i', '', $custom);
        return $mode === 'beta'
            ? 'https://e-beta.sunat.gob.pe/ol-it-wsconscpegem-beta/billConsultService'
            : 'https://e-factura.sunat.gob.pe/ol-it-wsconscpegem/billConsultService';
    }

    private function findFirstRecursive($value, array $keys)
    {
        if (is_object($value)) $value = (array)$value;
        if (!is_array($value)) return null;
        foreach ($keys as $key) {
            if (array_key_exists($key, $value) && $value[$key] !== null && $value[$key] !== '') return $value[$key];
        }
        foreach ($value as $child) {
            $found = $this->findFirstRecursive($child, $keys);
            if ($found !== null && $found !== '') return $found;
        }
        return null;
    }

    private function sunatBillServiceWsdl(string $mode): string
    {
        $custom = trim((string)env('SUNAT_BILL_SERVICE_WSDL', ''));
        if ($custom !== '') return $custom;
        return $mode === 'beta'
            ? 'https://e-beta.sunat.gob.pe/ol-ti-itcpfegem-beta/billService?wsdl'
            : 'https://e-factura.sunat.gob.pe/ol-ti-itcpfegem/billService?wsdl';
    }

    private function normalizeSunatQueryResult($result, string $operation, array $doc, string $serie, int $correlativo): array
    {
        if (!$result) {
            return [
                'ok' => false,
                'exists' => null,
                'operation' => $operation,
                'message' => 'SUNAT no devolvió respuesta para la consulta.',
                'query' => $this->sunatQueryPayload($doc, $serie, $correlativo, $doc['greenter_mode'] ?? null),
            ];
        }

        if (is_object($result) && method_exists($result, 'isSuccess') && !$result->isSuccess()) {
            $error = method_exists($result, 'getError') ? $result->getError() : null;
            $code = $error && method_exists($error, 'getCode') ? (string)$error->getCode() : null;
            $message = $error && method_exists($error, 'getMessage') ? (string)$error->getMessage() : 'Consulta no exitosa.';
            return [
                'ok' => false,
                'exists' => $this->looksLikeNotFound($code, $message) ? false : null,
                'operation' => $operation,
                'code' => $code,
                'message' => trim(($code ? $code.' - ' : '').$message),
                'query' => $this->sunatQueryPayload($doc, $serie, $correlativo, $doc['greenter_mode'] ?? null),
            ];
        }

        $cdr = is_object($result) && method_exists($result, 'getCdrResponse') ? $result->getCdrResponse() : null;
        $cdrZip = is_object($result) && method_exists($result, 'getCdrZip') ? $result->getCdrZip() : null;
        if ($cdr) {
            $code = method_exists($cdr, 'getCode') ? (string)$cdr->getCode() : null;
            $description = method_exists($cdr, 'getDescription') ? (string)$cdr->getDescription() : 'Consulta CDR ejecutada.';
            $notes = method_exists($cdr, 'getNotes') ? (array)$cdr->getNotes() : [];
            return [
                'ok' => true,
                'exists' => true,
                'accepted' => $code === '0',
                'operation' => $operation,
                'code' => $code,
                'message' => $description,
                'notes' => $notes,
                'has_cdr_zip' => !empty($cdrZip),
                'query' => $this->sunatQueryPayload($doc, $serie, $correlativo, $doc['greenter_mode'] ?? null),
            ];
        }

        $code = null;
        $message = 'Consulta ejecutada.';
        if (is_object($result)) {
            if (method_exists($result, 'getCode')) $code = (string)$result->getCode();
            if (method_exists($result, 'getMessage')) $message = (string)$result->getMessage();
            elseif (method_exists($result, 'getDescription')) $message = (string)$result->getDescription();
        }

        return [
            'ok' => true,
            'exists' => !$this->looksLikeNotFound($code, $message),
            'operation' => $operation,
            'code' => $code,
            'message' => $message,
            'query' => $this->sunatQueryPayload($doc, $serie, $correlativo, $doc['greenter_mode'] ?? null),
        ];
    }

    private function sunatQueryPayload(array $doc, string $serie, int $correlativo, ?string $mode): array
    {
        return [
            'ruc_emisor' => $doc['query_ruc'] ?? env('SUNAT_RUC', ''),
            'tipo_comprobante' => $doc['sunat_code'],
            'serie' => $serie,
            'correlativo' => $correlativo,
            'documento' => $doc['document_number'],
            'modo' => $mode,
        ];
    }

    private function looksLikeNotFound($code, string $message): bool
    {
        $needle = Str::lower((string)$code.' '.$message);
        foreach (['no existe', 'no encontrado', 'not found', 'not exist', 'no se encuentra', 'no fue encontrado'] as $term) {
            if (Str::contains($needle, $term)) return true;
        }
        return false;
    }


    private function normalizeDocument(string $source, $row, bool $withItems = false): array
    {
        $arr = (array)$row;
        $rawNumber = $arr['number'] ?? $arr['code'] ?? ('DOC-' . ($arr['id'] ?? ''));
        $type = $arr['document_type'] ?? ($source === 'delivery_note' ? 'guia_remision' : 'boleta');
        $code = $this->sunatCode($type, $source);
        $number = $this->normalizeSeriesNumber((string)$rawNumber, $code, $arr['id'] ?? null);
        $total = (float)($arr['total'] ?? 0);
        $base = (float)($arr['base'] ?? round($total / 1.18, 2));
        $igv = (float)($arr['igv'] ?? round($total - $base, 2));
        $doc = [
            'source' => $source,
            'id' => $arr['id'] ?? null,
            'document_number' => $number,
            'raw_document_number' => $rawNumber,
            'document_type' => $type,
            'sunat_code' => $code,
            'sunat_label' => $this->sunatLabel($type, $source),
            'customer_name' => $arr['customer_name'] ?? $arr['receiver_name'] ?? 'Cliente varios',
            'customer_document' => $arr['customer_document'] ?? $arr['receiver_document'] ?? '',
            'total' => $total,
            'base' => $base,
            'igv' => $igv,
            'status' => $arr['status'] ?? 'emitido',
            'sunat_status' => $arr['sunat_status'] ?? 'pendiente_envio',
            'cdr' => $arr['cdr'] ?? null,
            'cdr_json' => $this->decode($arr['cdr_json'] ?? null),
            'greenter_mode' => $arr['greenter_mode'] ?? null,
            'company_id' => $arr['company_id'] ?? null,
            'company_ruc' => $this->digits((string)($arr['company_ruc'] ?? '')) ?: null,
            'company_name' => $arr['company_name'] ?? null,
            'created_at' => $arr['created_at'] ?? null,
            'sunat_sent_at' => $arr['sunat_sent_at'] ?? null,
            'reference_document_number' => $arr['reference_document_number'] ?? null,
            'reference_document_type' => $arr['reference_document_type'] ?? null,
            'reference_document_date' => $arr['reference_document_date'] ?? null,
            'reason_code' => $arr['reason_code'] ?? null,
            'reason' => $arr['reason'] ?? null,
            'sunat_void_status' => $arr['sunat_void_status'] ?? null,
            'sunat_void_reason' => $arr['sunat_void_reason'] ?? null,
            'sunat_void_at' => $arr['sunat_void_at'] ?? null,
            'sunat_void_document_number' => $arr['sunat_void_document_number'] ?? null,
            'raw' => $arr,
        ];
        $doc['public_token'] = $this->publicTokenForDoc($doc);
        $doc['public_url'] = $this->publicUrlForDoc($doc);
        if ($withItems) $doc['items'] = $this->itemsFor($source, $arr['id'] ?? null, $arr);
        $doc['deadline'] = $this->documentDeadline($doc);
        $doc['cancellation'] = $this->cancellationPolicy($doc);
        return $doc;
    }

    private function companyContextForDocument(array $doc, array $fallbackCompany = []): ?array
    {
        $raw = $doc['raw'] ?? [];
        $companyId = $raw['company_id'] ?? $doc['company_id'] ?? $fallbackCompany['id'] ?? $fallbackCompany['company_id'] ?? $fallbackCompany['companyId'] ?? null;
        if ($companyId) {
            $companyId = (int) $companyId;
            if ($companyId > 0) {
                return ['id' => $companyId, 'company_id' => $companyId];
            }
        }

        $companyRuc = $this->digits((string)($raw['company_ruc'] ?? $doc['company_ruc'] ?? $fallbackCompany['company_ruc'] ?? $fallbackCompany['companyRuc'] ?? $fallbackCompany['ruc'] ?? ''));
        if ($companyRuc && Schema::hasTable('companies')) {
            $company = DB::table('companies')->where('ruc', $companyRuc)->first();
            if ($company) {
                return [
                    'id' => (int) $company->id,
                    'company_id' => (int) $company->id,
                    'company_ruc' => $companyRuc,
                    'ruc' => $companyRuc,
                ];
            }
        }

        $explicitFallbackId = $fallbackCompany['id'] ?? $fallbackCompany['company_id'] ?? $fallbackCompany['companyId'] ?? null;
        if ($explicitFallbackId) {
            return $fallbackCompany;
        }

        if (app()->has('tenant')) {
            $tenant = app('tenant');
            if ($tenant && isset($tenant->id)) {
                return ['id' => (int) $tenant->id, 'company_id' => (int) $tenant->id];
            }
        }

        return null;
    }

    private function runtimeCompanyFilter(array $company = []): array
    {
        $companyId = $company['id'] ?? $company['company_id'] ?? $company['companyId'] ?? null;
        if ($companyId && Schema::hasTable('companies')) {
            $ruc = DB::table('companies')->where('id', (int) $companyId)->value('ruc');
            if ($ruc) {
                $rucDigits = $this->digits((string) $ruc);
                return ['company_id' => (int) $companyId, 'company_ruc' => $rucDigits];
            }
            return ['current_company' => true];
        }

        $companyRuc = $this->digits((string) ($company['company_ruc'] ?? $company['companyRuc'] ?? $company['ruc'] ?? ''));
        if (!empty($companyRuc)) {
            if (Schema::hasTable('companies')) {
                $companyRow = DB::table('companies')->where('ruc', $companyRuc)->first();
                if ($companyRow) {
                    return ['company_id' => (int) $companyRow->id, 'company_ruc' => $companyRuc];
                }
            }
            return ['company_ruc' => $companyRuc];
        }

        if (app()->has('tenant')) {
            $tenant = app('tenant');
            if ($tenant && isset($tenant->id) && Schema::hasTable('companies')) {
                $ruc = DB::table('companies')->where('id', (int) $tenant->id)->value('ruc');
                if ($ruc) {
                    return ['company_id' => (int) $tenant->id, 'company_ruc' => $this->digits((string) $ruc)];
                }
                return ['current_company' => true];
            }
        }

        return [];
    }

    private function itemsFor(string $source, $id, array $raw): array
    {
        if (!$id) return [];
        $map = [
            'pos_sale' => ['table' => 'sale_items', 'fk' => 'sale_id'],
            'advanced_invoice' => ['table' => 'sale_order_items', 'fk' => 'sale_order_id', 'advanced' => true],
            'credit_note' => ['table' => 'sale_credit_note_items', 'fk' => 'credit_note_id'],
            'debit_note' => ['table' => 'sale_debit_note_items', 'fk' => 'debit_note_id'],
        ];
        if ($source === 'advanced_invoice' && !empty($raw['sale_order_id']) && Schema::hasTable('sale_order_items')) {
            return DB::table('sale_order_items')->where('sale_order_id', $raw['sale_order_id'])->get()->map(fn($r) => (array)$r)->all();
        }
        if (!isset($map[$source]) || !Schema::hasTable($map[$source]['table'])) return [];
        $table = $map[$source]['table'];
        $q = DB::table($table)->where($map[$source]['fk'], $id);
        // Laboratorio por ítem (PDF de observaciones §3b): sale_items no lo
        // guarda (a diferencia de lote/RS, que sí se copian al vender), así
        // que se trae por join contra el catálogo actual.
        if ($table === 'sale_items' && Schema::hasColumn('sale_items', 'product_id') && Schema::hasColumn('products', 'manufacturer')) {
            $q->leftJoin('products', 'products.id', '=', 'sale_items.product_id')
              ->select('sale_items.*', 'products.manufacturer as manufacturer');
        }
        return $q->get()->map(fn($r) => (array)$r)->all();
    }

    private function buildPayload(array $doc, array $config): array
    {
        return [
            'emisor' => [
                'ruc' => $config['ruc'],
                'razon_social' => $config['razon_social'],
                'nombre_comercial' => $config['nombre_comercial'],
                'ubigeo' => $config['ubigeo'],
                'direccion' => $config['direccion'],
                'departamento' => $config['departamento'],
                'provincia' => $config['provincia'],
                'distrito' => $config['distrito'],
            ],
            'documento' => [
                'tipo' => $doc['sunat_code'],
                'serie_numero' => $doc['document_number'],
                'fecha_emision' => substr((string)($doc['created_at'] ?: date('Y-m-d')), 0, 10),
                'moneda' => 'PEN',
                'cliente' => ['nombre' => $doc['customer_name'], 'documento' => $doc['customer_document']],
                'totales' => ['base' => round((float)$doc['base'], 2), 'igv' => round((float)$doc['igv'], 2), 'total' => round((float)$doc['total'], 2)],
                'referencia' => ['numero' => $doc['reference_document_number'], 'tipo' => $doc['reference_document_type']],
                'items' => array_map(function ($it) {
                    $it = (array)$it;
                    $qty = (float)($it['qty'] ?? $it['quantity'] ?? 1);
                    $unit = (float)($it['unit_price'] ?? 0);
                    $total = (float)($it['total'] ?? ($qty * $unit));
                    return ['descripcion' => $it['product_name'] ?? $it['name'] ?? 'Item', 'cantidad' => $qty, 'valor_unitario' => $unit, 'total' => round($total, 2)];
                }, $doc['items'] ?? []),
            ],
            'modo' => $config['mode'],
            'servicio' => $this->endpointLabel($config['mode']),
        ];
    }

    private function buildGreenterPreview(array $doc, array $config, string $mode): array
    {
        [$serie, $correlativo] = $this->splitSeries($doc['document_number'], $doc['sunat_code']);
        $clientDoc = $this->digits($doc['customer_document'] ?? '');
        $clientType = $doc['sunat_code'] === '01'
            ? '6'
            : ($clientDoc ? (strlen($clientDoc) === 11 ? '6' : (strlen($clientDoc) === 8 ? '1' : '0')) : '0');
        if ($clientType === '0' && $clientDoc === '') {
            $clientDoc = '00000000';
        }
        if ($clientDoc === '') {
            $clientDoc = '-';
        }

        $itemPreview = [];
        foreach (($doc['items'] ?? []) as $idx => $it) {
            $it = (array) $it;
            $qty = max(0.01, (float)($it['qty'] ?? $it['quantity'] ?? 1));
            $total = round((float)($it['total'] ?? ($qty * (float)($it['unit_price'] ?? 0))), 2);
            if ($total <= 0) {
                $total = round(((float)$doc['total']) / max(1, count($doc['items'] ?? [])), 2);
            }
            $fPrev = $this->itemFiscal($total, $this->itemIgvConditions([$it])[(int)($it['product_id'] ?? 0)] ?? 'gravado');
            $base = $fPrev['base'];
            $igv = $fPrev['igv'];
            $itemPreview[] = [
                'item' => $idx + 1,
                'descripcion' => (string)($it['product_name'] ?? $it['name'] ?? 'Item'),
                'cantidad' => $qty,
                'mto_valor_unitario' => round($base / $qty, 6),
                'mto_base_igv' => $base,
                'igv' => $igv,
                'porcentaje_igv' => $fPrev['pct'],
                'tip_afe_igv' => $fPrev['tip'],
                'mto_valor_venta' => $base,
                'mto_precio_unitario' => round($total / $qty, 6),
                'total' => $total,
            ];
        }

        $warnings = [];
        if ($doc['sunat_code'] === '03' && $clientType === '0') {
            $warnings[] = 'Boleta sin documento del cliente: SUNAT recibira 00000000 como numDoc.';
        }
        if ($doc['sunat_code'] === '01' && strlen($this->digits($doc['customer_document'] ?? '')) !== 11) {
            $warnings[] = 'Factura con cliente sin RUC valido de 11 digitos.';
        }
        if (trim((string)($config['certificate_path'] ?? '')) === '') {
            $warnings[] = 'No hay certificado cargado para la compania.';
        }

        return [
            'endpoint' => $this->sunatBillServiceEndpoint($mode),
            'endpoint_label' => $this->endpointLabel($mode),
            'send_strategy' => $config['send_strategy'] ?? 'greenter',
            'soap_username' => ($config['ruc'] ?? '') . $this->normalizeSolUser((string)($config['sol_user'] ?? '')),
            'documento' => [
                'tipo' => $doc['sunat_code'],
                'serie' => $serie,
                'correlativo' => str_pad((string)$correlativo, 6, '0', STR_PAD_LEFT),
                'fecha_emision' => substr((string)($doc['created_at'] ?: date('Y-m-d')), 0, 19),
                'moneda' => 'PEN',
            ],
            'cliente' => [
                'tipo_doc' => $clientType,
                'num_doc' => $clientDoc,
                'nombre' => $doc['customer_name'] ?: 'CLIENTE VARIOS',
            ],
            'totales_greenter' => (function () use ($doc) {
                $b = $this->computeIgvBuckets($doc);
                return [
                    'mto_oper_gravadas' => $b['gravadas'],
                    'mto_oper_exoneradas' => $b['exoneradas'],
                    'mto_oper_inafectas' => $b['inafectas'],
                    'mto_igv' => $b['igv'],
                    'valor_venta' => round($b['gravadas'] + $b['exoneradas'] + $b['inafectas'], 2),
                    'subtotal' => $b['total'],
                    'mto_imp_venta' => $b['total'],
                ];
            })(),
            'certificado' => [
                'path' => $config['certificate_path'] ?? '',
                'extension' => strtolower(pathinfo((string)($config['certificate_path'] ?? ''), PATHINFO_EXTENSION)),
            ],
            'items' => $itemPreview,
            'warnings' => $warnings,
        ];
    }

    private function missingForSend(array $doc, array $config): array
    {
        $missing = [];
        foreach (['ruc' => 'RUC de la empresa', 'razon_social' => 'Razon social', 'ubigeo' => 'Ubigeo fiscal', 'direccion' => 'Direccion fiscal'] as $key => $label) {
            if (trim((string)($config[$key] ?? '')) === '') $missing[] = $label;
        }
        $mode = $this->normalizeMode((string)$config['mode']);
        if (in_array($mode, ['beta', 'production'], true)) {
            if (trim((string)($config['sol_user'] ?? '')) === '') $missing[] = 'Usuario SOL secundario';
            if (trim((string)($config['sol_password'] ?? '')) === '') $missing[] = 'Clave SOL secundaria';
            if (trim((string)($config['certificate_path'] ?? '')) === '') $missing[] = 'Certificado digital para firmar XML (.pem, .pfx o .p12)';
        }
        if ($mode === 'production' && $this->certificateNeedsPassword((string)($config['certificate_path'] ?? '')) && trim((string)($config['certificate_password'] ?? '')) === '') {
            $missing[] = 'Clave de certificado digital';
        }
        if (empty($doc['document_number'])) $missing[] = 'Serie y correlativo';
        if (in_array($doc['sunat_code'], ['01'], true) && strlen($this->digits($doc['customer_document'])) !== 11) {
            $missing[] = 'RUC del cliente para factura';
        }
        return array_values(array_unique($missing));
    }

    private function markDocument(array $doc, string $sunatStatus, ?string $cdr, array $result, string $mode): void
    {
        $meta = self::DOC_SOURCES[$doc['source']] ?? null;
        if (!$meta || !Schema::hasTable($meta['table'])) return;
        $data = ['updated_at' => now()];
        if (Schema::hasColumn($meta['table'], 'sunat_status')) $data['sunat_status'] = $sunatStatus;
        if ($cdr && Schema::hasColumn($meta['table'], 'cdr')) $data['cdr'] = $cdr;
        if (Schema::hasColumn($meta['table'], 'cdr_json')) $data['cdr_json'] = json_encode($result, JSON_UNESCAPED_UNICODE);
        if (Schema::hasColumn($meta['table'], 'greenter_mode')) $data['greenter_mode'] = $mode;
        if (!empty($result['sent']) && Schema::hasColumn($meta['table'], 'sunat_sent_at')) $data['sunat_sent_at'] = now();
        DB::table($meta['table'])->where($meta['id'], $doc['id'])->update($data);
    }

    public function publicSearchByIdentifier(string $identifier): array
    {
        $original = trim($identifier);
        $normalized = $this->normalizePublicIdentifier($original);
        if ($normalized === '' || strlen($normalized) < 5) {
            return [
                'ok' => false,
                'message' => 'Ingresa una serie y correlativo, por ejemplo B001-000005.',
                'query' => $original,
                'documents' => [],
            ];
        }

        // Búsqueda pública SIEMPRE acotada a UNA compañía — sin esto, una
        // instancia con varias compañías activas en la misma BD (producción:
        // boticalima + demo comparten backend/BD) devolvía documentos de
        // TODAS mezclados con solo coincidir la serie-correlativo, que cada
        // empresa numera de forma independiente (bug del 17/08/2026).
        $companyId = $this->resolvePublicCompanyId();
        if (!$companyId) {
            return [
                'ok' => false,
                'message' => 'No se pudo determinar la empresa para esta búsqueda pública.',
                'query' => $original,
                'documents' => [],
            ];
        }

        $found = [];
        foreach ($this->listDocuments(['limit' => 1000, 'company_id' => $companyId])['documents'] ?? [] as $row) {
            $docNumber = $this->normalizePublicIdentifier((string)($row['document_number'] ?? ''));
            $rawNumber = $this->normalizePublicIdentifier((string)($row['raw_document_number'] ?? ''));
            if ($docNumber !== $normalized && $rawNumber !== $normalized) continue;

            $doc = $this->getDocument((string)$row['source'], $row['id']);
            if (!$doc) continue;
            $latest = $this->latestElectronicResponse($doc) ?: [];
            $filesPayload = $this->documentFiles((string)$doc['source'], $doc['id']);
            $files = [];
            foreach (($filesPayload['files'] ?? []) as $file) {
                $type = (string)($file['type'] ?? '');
                $files[] = array_merge($file, [
                    'url' => !empty($file['available']) && $type ? $this->publicUrlForDoc($doc, $type) : null,
                ]);
            }
            $found[] = [
                'source' => $doc['source'],
                'id' => $doc['id'],
                'document_number' => $doc['document_number'],
                'document_type' => $doc['document_type'],
                'sunat_code' => $doc['sunat_code'],
                'sunat_label' => $doc['sunat_label'],
                'customer_name' => $doc['customer_name'],
                'customer_document' => $doc['customer_document'],
                'created_at' => $doc['created_at'],
                'total' => $doc['total'],
                'base' => $doc['base'],
                'igv' => $doc['igv'],
                'sunat_status' => $doc['sunat_status'],
                'status' => $doc['status'],
                'cdr' => $doc['cdr'],
                'accepted' => ($doc['sunat_status'] ?? '') === 'aceptado' || (($latest['sunat_response']['code'] ?? null) === 0) || (($latest['status'] ?? '') === 'aceptado'),
                'public_url' => $this->publicUrlForDoc($doc),
                'status_json_url' => rtrim($this->publicUrlForDoc($doc), '/') . '/status.json',
                'files' => $files,
                'latest_response' => [
                    'status' => $latest['status'] ?? null,
                    'message' => $latest['message'] ?? ($latest['sunat_response']['description'] ?? null),
                    'code' => $latest['sunat_response']['code'] ?? null,
                    'has_xml' => !empty($latest['xml']),
                    'has_cdr' => !empty($latest['cdr_zip_base64']),
                ],
            ];
            if (count($found) >= 10) break;
        }

        return [
            'ok' => true,
            'query' => $original,
            'normalized' => $normalized,
            'count' => count($found),
            'documents' => $found,
            'message' => count($found) ? 'Documento encontrado.' : 'No se encontró un documento con esa serie y correlativo.',
        ];
    }

    private function normalizePublicIdentifier(string $identifier): string
    {
        $value = strtoupper(trim($identifier));
        $value = preg_replace('/\s+/', '', $value);
        if ($value === '') return '';
        if (preg_match('/([A-Z0-9]{4})[-_ ]?0*(\d{1,12})$/', $value, $m)) {
            return $m[1] . '-' . str_pad($m[2], 6, '0', STR_PAD_LEFT);
        }
        if (preg_match('/([A-Z0-9]{4})[-_ ]?(\d{1,12})/', $value, $m)) {
            return $m[1] . '-' . str_pad($m[2], 6, '0', STR_PAD_LEFT);
        }
        return $value;
    }

    public function publicDocument(string $source, $id, string $token): array
    {
        $doc = $this->getDocument($source, $id);
        if (!$doc) return ['ok' => false, 'status' => 404, 'message' => 'Documento no encontrado.'];
        // Acepta el token ESTABLE actual (fields inmutables) y el LEGACY
        // (incluía sunat_code/total, que cambian después de creado el
        // documento — eso hacía que un link ya impreso dejara de validar
        // en cuanto SUNAT asignaba código, sin aviso: "a veces sí, a veces
        // no" reportado por un cliente el 2026-08-18). Nunca se regenera un
        // token legacy nuevo — solo se sigue aceptando para no romper QRs
        // ya impresos/compartidos de antes de este fix.
        $given = (string)$token;
        $isValid = hash_equals($this->publicTokenForDoc($doc), $given)
            || hash_equals($this->publicTokenForDocLegacy($doc), $given);
        if (!$isValid) {
            return ['ok' => false, 'status' => 403, 'message' => 'Enlace publico no valido o expirado.'];
        }
        $latest = $this->latestElectronicResponse($doc) ?: [];
        // La marca mostrada es SIEMPRE la del emisor real del documento (su
        // propio company_id/company_ruc), nunca un fallback global — antes
        // config([]) caía a "primera compañía de la tabla" y mostraba, por
        // ejemplo, el placeholder inactivo en vez de la empresa que emitió
        // el comprobante (bug del 17/08/2026).
        $companyRef = [];
        if (!empty($doc['company_id'])) $companyRef['company_id'] = $doc['company_id'];
        elseif (!empty($doc['company_ruc'])) $companyRef['company_ruc'] = $doc['company_ruc'];
        return [
            'ok' => true,
            'document' => $doc,
            'config' => $this->config($companyRef),
            'latest_response' => $latest,
            'files' => $this->documentFiles($source, $id)['files'] ?? [],
            'public_url' => $this->publicUrlForDoc($doc),
        ];
    }

    private function publicTokenSecret(): string
    {
        $secret = (string)config('app.key');
        if (Str::startsWith($secret, 'base64:')) $secret = substr($secret, 7);
        if ($secret === '') $secret = env('APP_KEY', 'eule-farma-public-cpe');
        return $secret;
    }

    /**
     * Token estable: solo campos que NUNCA cambian tras crear el documento
     * (source/id/document_number). No incluye sunat_code ni total — esos
     * cambian después (SUNAT asigna código async, ver cron sunat:send-pending
     * cada 5 min) y antes hacían que el link/QR ya impreso dejara de validar
     * sin aviso una vez que el documento pasaba a "aceptado".
     */
    public function publicTokenForDoc(array $doc): string
    {
        $payload = implode('|', [
            $doc['source'] ?? '',
            $doc['id'] ?? '',
            $doc['document_number'] ?? '',
        ]);
        return substr(hash_hmac('sha256', $payload, $this->publicTokenSecret()), 0, 32);
    }

    /** Formato anterior (incluye sunat_code/total) — solo para no romper links ya impresos. */
    private function publicTokenForDocLegacy(array $doc): string
    {
        $payload = implode('|', [
            $doc['source'] ?? '',
            $doc['id'] ?? '',
            $doc['document_number'] ?? '',
            $doc['sunat_code'] ?? '',
            $doc['total'] ?? '',
        ]);
        return substr(hash_hmac('sha256', $payload, $this->publicTokenSecret()), 0, 32);
    }

    public function publicUrlForDoc(array $doc, ?string $type = null): string
    {
        $base = trim((string)env('PUBLIC_APP_URL', ''));
        $looksLocal = (bool) preg_match('~^https?://(?:localhost|127\.0\.0\.1)(?::\d+)?$~i', $base);
        if ($base === '' || $looksLocal) $base = trim((string)env('APP_URL', ''));
        if ($base === '' || preg_match('~^https?://(?:localhost|127\.0\.0\.1)(?::\d+)?$~i', $base)) {
            try {
                if (function_exists('request')) {
                    $base = request()->getSchemeAndHttpHost();
                }
            } catch (Throwable $e) {}
        }
        try {
            if ($base === '' && function_exists('request')) $base = request()->getSchemeAndHttpHost();
        } catch (Throwable $e) {}
        $base = rtrim($base ?: '', '/');
        $path = '/cpe/' . rawurlencode((string)($doc['source'] ?? '')) . '/' . rawurlencode((string)($doc['id'] ?? '')) . '/' . $this->publicTokenForDoc($doc);
        if ($type) $path .= '/download?type=' . rawurlencode($type);
        return $base . $path;
    }

    /**
     * Devuelve el HISTORIAL COMPLETO de intentos de envío de un documento
     * (no solo el más reciente, a diferencia de queryStatus() que solo
     * expone last_log). Útil para la UI de Billing que necesita mostrar
     * el log completo: cada intento, su modo, estado, mensaje, payload
     * enviado y respuesta cruda recibida.
     */
    public function documentLogs(string $source, $id): array
    {
        $doc = $this->getDocument($source, $id);
        if (!$doc) {
            return ['ok' => false, 'message' => 'Documento no encontrado.', 'logs' => []];
        }

        if (!Schema::hasTable('sunat_send_logs')) {
            return ['ok' => true, 'document' => $doc, 'logs' => []];
        }

        $rows = DB::table('sunat_send_logs')
            ->where('source', $source)
            ->where('document_id', $id)
            ->orderByDesc('id')
            ->limit(50)
            ->get();

        $logs = $rows->map(function ($row) {
            $payload = json_decode((string) ($row->payload_json ?? ''), true);
            $response = json_decode((string) ($row->response_json ?? ''), true);
            $missing = json_decode((string) ($row->missing_json ?? ''), true);

            return [
                'id' => $row->id,
                'status' => $row->status,
                'mode' => $row->mode,
                'message' => $row->message,
                'document_number' => $row->document_number,
                'document_type' => $row->document_type,
                'missing' => is_array($missing) ? $missing : [],
                'payload' => is_array($payload) ? $payload : null,
                'response_summary' => is_array($response) ? [
                    'ok' => $response['ok'] ?? null,
                    'sent' => $response['sent'] ?? null,
                    'status' => $response['status'] ?? null,
                    'message' => $response['message'] ?? null,
                    'cdr' => $response['cdr'] ?? null,
                    'mode' => $response['mode'] ?? null,
                    'config_snapshot' => $response['config_snapshot'] ?? null,
                    'greenter_preview' => $response['greenter_preview'] ?? null,
                    'preflight' => $response['preflight'] ?? null,
                    'sunat_response' => $response['sunat_response'] ?? null,
                    'sunat_error' => $response['sunat_error'] ?? null,
                    'sunat_payload' => $response['sunat_payload'] ?? $payload,
                    'sunat_raw_debug' => $response['sunat_raw_debug'] ?? null,
                    'has_xml' => !empty($response['xml']),
                    'has_cdr_zip' => !empty($response['cdr_zip_base64']),
                ] : null,
                'created_at' => $row->created_at,
            ];
        })->values()->all();

        return [
            'ok' => true,
            'document' => $doc,
            'total' => count($logs),
            'logs' => $logs,
        ];
    }

    public function documentFiles(string $source, $id): array
    {
        $doc = $this->getDocument($source, $id, true);
        if (!$doc) return ['ok' => false, 'message' => 'Documento no encontrado.', 'files' => []];
        $latest = $this->latestElectronicResponse($doc);
        $xmlName = $this->documentXmlName($doc, $latest);
        $hasXml = !empty($latest['xml']);
        $hasCdr = !empty($latest['cdr_zip_base64']);
        // GRE (guías): el XML/CDR viven en MinIO (xml_path/cdr_zip_path), no en los
        // logs de facturas — deriva la disponibilidad de esas rutas.
        if ($source === 'delivery_note') {
            $hasXml = $hasXml || !empty($doc['raw']['xml_path']);
            $hasCdr = $hasCdr || !empty($doc['raw']['cdr_zip_path']);
        }
        $accepted = ($doc['sunat_status'] ?? '') === 'aceptado' || (($latest['status'] ?? '') === 'aceptado') || (($latest['sunat_response']['code'] ?? null) === 0);
        $files = [
            ['type' => 'pdf', 'label' => 'PDF representativo', 'filename' => $xmlName.'.pdf', 'available' => true],
            ['type' => 'xml', 'label' => 'XML firmado', 'filename' => $xmlName.'.xml', 'available' => $hasXml],
            ['type' => 'cdr', 'label' => 'CDR SUNAT ZIP', 'filename' => 'R-'.$xmlName.'.zip', 'available' => $hasCdr],
            ['type' => 'zip', 'label' => 'Paquete XML + CDR + PDF', 'filename' => $xmlName.'_paquete_sunat.zip', 'available' => true],
        ];
        return [
            'ok' => true,
            'document' => $doc,
            'accepted' => $accepted,
            'xml_name' => $xmlName,
            'files' => $files,
            'message' => $accepted ? 'Archivos listos para descargar y enviar al cliente.' : 'El PDF representativo está disponible. XML/CDR se habilitan cuando SUNAT acepta el documento.',
        ];
    }

    public function downloadDocumentFile(string $source, $id, string $type): array
    {
        $doc = $this->getDocument($source, $id, true);
        if (!$doc) return ['ok' => false, 'status' => 404, 'message' => 'Documento no encontrado.'];
        $type = strtolower(trim($type ?: 'zip'));
        if (!in_array($type, ['xml', 'cdr', 'pdf', 'zip'], true)) {
            return ['ok' => false, 'status' => 422, 'message' => 'Tipo de archivo no permitido.'];
        }
        $latest = $this->latestElectronicResponse($doc) ?: [];
        $xmlName = $this->documentXmlName($doc, $latest);

        // GRE (guías): servir el XML/CDR reales desde MinIO (xml_path/cdr_zip_path)
        // y el PDF con la representación impresa OFICIAL (no el genérico de facturas).
        if ($source === 'delivery_note') {
            $raw = $doc['raw'] ?? [];
            if ($type === 'pdf') {
                try {
                    $row = DB::table('sale_deliveries_advanced')->where('id', $id)->first();
                    if ($row) return ['ok' => true, 'filename' => $xmlName.'.pdf', 'mime' => 'application/pdf', 'content' => app(\App\Services\SunatGreService::class)->representacionPdf($row)];
                } catch (\Throwable $e) {}
            }
            if ($type === 'xml' && ! empty($raw['xml_path'])) {
                try { $xml = \Illuminate\Support\Facades\Storage::disk('s3')->get($raw['xml_path']);
                    return ['ok' => true, 'filename' => $xmlName.'.xml', 'mime' => 'application/xml; charset=utf-8', 'content' => (string) $xml];
                } catch (\Throwable $e) {}
            }
            if ($type === 'cdr' && ! empty($raw['cdr_zip_path'])) {
                try { $zip = \Illuminate\Support\Facades\Storage::disk('s3')->get($raw['cdr_zip_path']);
                    return ['ok' => true, 'filename' => 'R-'.$xmlName.'.zip', 'mime' => 'application/zip', 'content' => (string) $zip];
                } catch (\Throwable $e) {}
            }
        }

        $pdf = null;
        if ($type === 'pdf') {
            $pdf = $this->buildSimplePdf($doc, $latest);
            return ['ok' => true, 'filename' => $xmlName.'.pdf', 'mime' => 'application/pdf', 'content' => $pdf];
        }
        if ($type === 'xml') {
            if (empty($latest['xml'])) return ['ok' => false, 'status' => 404, 'message' => 'No hay XML firmado guardado para este documento. Envia o consulta un documento aceptado.'];
            return ['ok' => true, 'filename' => $xmlName.'.xml', 'mime' => 'application/xml; charset=utf-8', 'content' => (string)$latest['xml']];
        }
        if ($type === 'cdr') {
            if (empty($latest['cdr_zip_base64'])) return ['ok' => false, 'status' => 404, 'message' => 'No hay CDR ZIP guardado para este documento.'];
            $bin = base64_decode((string)$latest['cdr_zip_base64'], true);
            if ($bin === false) return ['ok' => false, 'status' => 500, 'message' => 'El CDR guardado no es base64 válido.'];
            return ['ok' => true, 'filename' => 'R-'.$xmlName.'.zip', 'mime' => 'application/zip', 'content' => $bin];
        }
        if (!class_exists('ZipArchive')) {
            return ['ok' => false, 'status' => 500, 'message' => 'PHP ZipArchive no está disponible en el backend.'];
        }
        $tmp = tempnam(sys_get_temp_dir(), 'sunat_pack_');
        $zip = new \ZipArchive();
        if ($zip->open($tmp, \ZipArchive::OVERWRITE) !== true) {
            return ['ok' => false, 'status' => 500, 'message' => 'No se pudo crear ZIP temporal.'];
        }
        // GRE (guías): PDF oficial + XML/CDR desde MinIO. En facturas se mantiene el flujo previo.
        $greRow = null;
        if ($source === 'delivery_note') { try { $greRow = DB::table('sale_deliveries_advanced')->where('id', $id)->first(); } catch (\Throwable $e) {} }

        $pdfBin = $pdf;
        if (! $pdfBin && $greRow) { try { $pdfBin = app(\App\Services\SunatGreService::class)->representacionPdf($greRow); } catch (\Throwable $e) {} }
        $zip->addFromString($xmlName.'.pdf', $pdfBin ?: $this->buildSimplePdf($doc, $latest));

        $xmlContent = ! empty($latest['xml']) ? (string) $latest['xml'] : null;
        if (! $xmlContent && $greRow && ! empty($greRow->xml_path)) { try { $xmlContent = (string) \Illuminate\Support\Facades\Storage::disk('s3')->get($greRow->xml_path); } catch (\Throwable $e) {} }
        if ($xmlContent) $zip->addFromString($xmlName.'.xml', $xmlContent);

        $cdrBin = null;
        if (! empty($latest['cdr_zip_base64'])) { $cdrBin = base64_decode((string) $latest['cdr_zip_base64'], true) ?: null; }
        if (! $cdrBin && $greRow && ! empty($greRow->cdr_zip_path)) { try { $cdrBin = (string) \Illuminate\Support\Facades\Storage::disk('s3')->get($greRow->cdr_zip_path); } catch (\Throwable $e) {} }
        if ($cdrBin) $zip->addFromString('R-'.$xmlName.'.zip', $cdrBin);
        $manifest = [
            'document_number' => $doc['document_number'],
            'xml_name' => $xmlName,
            'status' => $doc['sunat_status'] ?? null,
            'cdr' => $doc['cdr'] ?? null,
            'sunat_response' => $latest['sunat_response'] ?? null,
            'generated_at' => date('c'),
        ];
        $zip->addFromString('manifest.json', json_encode($manifest, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE));
        $zip->close();
        $content = file_get_contents($tmp);
        @unlink($tmp);
        return ['ok' => true, 'filename' => $xmlName.'_paquete_sunat.zip', 'mime' => 'application/zip', 'content' => $content];
    }

    private function latestElectronicResponse(array $doc): ?array
    {
        $candidates = [];
        if (isset($doc['cdr_json']) && is_array($doc['cdr_json'])) $candidates[] = $doc['cdr_json'];
        if (!empty($doc['raw']['cdr_json'])) {
            $decoded = json_decode((string)$doc['raw']['cdr_json'], true);
            if (json_last_error() === JSON_ERROR_NONE && is_array($decoded)) $candidates[] = $decoded;
        }
        if (Schema::hasTable('sunat_send_logs')) {
            $logs = DB::table('sunat_send_logs')
                ->where('source', $doc['source'])
                ->where('document_id', $doc['id'])
                ->orderByDesc('id')
                ->limit(20)
                ->get();
            foreach ($logs as $log) {
                // Una nota reemitida conserva los logs de su número rechazado:
                // su XML y su CDR no son los de este documento. Sólo en notas,
                // que son lo único que se reemite con otro número.
                if (in_array($doc['source'] ?? '', self::NOTE_SOURCES, true)
                    && !empty($log->document_number) && !empty($doc['document_number'])
                    && (string)$log->document_number !== (string)$doc['document_number']) {
                    continue;
                }
                $decoded = json_decode((string)($log->response_json ?? ''), true);
                if (json_last_error() === JSON_ERROR_NONE && is_array($decoded)) $candidates[] = $decoded;
            }
        }
        // Fallback: XML/CDR archivados en MinIO (histórico migrado), referenciados
        // por sales.xml_path / sales.cdr. Estos documentos no pasaron por el flujo
        // de envío, así que no hay send-logs; se reconstruye el "latest" desde los
        // archivos guardados para que la pestaña Archivos los ofrezca.
        $stored = $this->storedFilesResponse($doc);
        if ($stored) $candidates[] = $stored;

        foreach ($candidates as $candidate) {
            if (!empty($candidate['xml']) || !empty($candidate['cdr_zip_base64'])) return $candidate;
        }
        foreach ($candidates as $candidate) {
            if (($candidate['status'] ?? '') === 'aceptado' || (($candidate['sunat_response']['code'] ?? null) === 0)) return $candidate;
        }
        return $candidates[0] ?? null;
    }

    /**
     * Reconstruye un "latest response" desde los XML/CDR archivados en MinIO
     * (columnas xml_path / cdr del documento), para el histórico migrado que no
     * tiene send-logs. Devuelve null si no hay archivos.
     */
    private function storedFilesResponse(array $doc): ?array
    {
        $raw = $doc['raw'] ?? [];
        $out = [];
        try {
            $disk = \Illuminate\Support\Facades\Storage::disk('s3');
            $xmlKey = trim((string)($raw['xml_path'] ?? ''));
            if ($xmlKey !== '' && \Illuminate\Support\Str::contains($xmlKey, 'sunat-xml/') && $disk->exists($xmlKey)) {
                $out['xml'] = $disk->get($xmlKey);
            }
            $cdrKey = trim((string)($raw['cdr'] ?? ''));
            // sales.cdr guarda la CLAVE del objeto (varchar 255); el CDR se archiva
            // como XML suelto y el frontend lo espera como ZIP en base64.
            if ($cdrKey !== '' && \Illuminate\Support\Str::startsWith($cdrKey, 'sunat-') && $disk->exists($cdrKey)) {
                $cdrXml = $disk->get($cdrKey);
                $out['cdr_zip_base64'] = base64_encode($this->zipSingleFile(basename($cdrKey), $cdrXml));
            }
        } catch (Throwable $e) {
            return null;
        }
        if (empty($out['xml']) && empty($out['cdr_zip_base64'])) return null;
        $out['status'] = ($doc['sunat_status'] ?? '') ?: 'validado_local';
        return $out;
    }

    /** Empaqueta un único archivo en un ZIP en memoria (para el CDR). */
    private function zipSingleFile(string $name, string $content): string
    {
        $tmp = tempnam(sys_get_temp_dir(), 'z_');
        $zip = new \ZipArchive();
        $zip->open($tmp, \ZipArchive::CREATE | \ZipArchive::OVERWRITE);
        $zip->addFromString($name, $content);
        $zip->close();
        $bytes = file_get_contents($tmp);
        @unlink($tmp);
        return $bytes ?: '';
    }

    private function documentXmlName(array $doc, ?array $latest = null): string
    {
        if (!empty($latest['xml_name'])) return (string)$latest['xml_name'];
        [$serie, $correlativo] = $this->splitSeries((string)$doc['document_number'], (string)$doc['sunat_code']);
        $ruc = $this->digits($doc['raw']['company_ruc'] ?? '') ?: ($this->config([])['ruc'] ?? '');
        return $ruc.'-'.$doc['sunat_code'].'-'.$serie.'-'.$correlativo;
    }

    private function buildSimplePdf(array $doc, ?array $latest = null): string
    {
        $fpdfPath = app_path('Libraries/FPDF/fpdf.php');
        if (!class_exists('FPDF') && is_file($fpdfPath)) {
            require_once $fpdfPath;
        }
        if (!class_exists('FPDF')) {
            return $this->buildSimplePdfFallback($doc, $latest);
        }

        $companyRef = [];
        if (!empty($doc['company_id'])) $companyRef['company_id'] = $doc['company_id'];
        elseif (!empty($doc['company_ruc'])) $companyRef['company_ruc'] = $doc['company_ruc'];
        $cfg = $this->config($companyRef);
        $latest = $latest ?: [];
        $ascii = fn ($s) => $this->toPdfAscii((string) $s);
        $money = fn ($v) => 'S/ ' . number_format((float) $v, 2);
        $accepted = ($doc['sunat_status'] ?? '') === 'aceptado';

        $pdf = new \FPDF('P', 'mm', [80, 200]); // formato ticket 80mm, alto flexible
        $pdf->AddPage();
        $pdf->SetAutoPageBreak(true, 6);
        $pdf->SetMargins(4, 4, 4);

        $pdf->SetFont('Arial', 'B', 10);
        $pdf->MultiCell(72, 4.5, $ascii($cfg['razon_social'] ?? 'Empresa sin configurar'), 0, 'C');
        $pdf->SetFont('Arial', '', 8);
        $pdf->Cell(72, 4, $ascii('RUC: ' . ($cfg['ruc'] ?: '-')), 0, 1, 'C');
        $direccion = trim(($cfg['direccion'] ?? '') . ' - ' . ($cfg['distrito'] ?? ''), ' -');
        if ($direccion !== '') $pdf->MultiCell(72, 4, $ascii($direccion), 0, 'C');
        $pdf->Ln(1);

        $pdf->SetFont('Arial', 'B', 9);
        $pdf->Cell(72, 5, $ascii(strtoupper($doc['sunat_label'] ?? 'Documento') . ' ELECTRONICA'), 0, 1, 'C');
        $pdf->SetFont('Arial', 'B', 8);
        $pdf->Cell(72, 4.5, $ascii($doc['document_number'] ?? '-'), 0, 1, 'C');
        $pdf->SetFont('Arial', '', 7.5);
        $pdf->Cell(72, 4, $ascii('Fecha: ' . substr((string) ($doc['created_at'] ?? date('Y-m-d')), 0, 19)), 0, 1);
        $pdf->Cell(72, 4, $ascii('Cliente: ' . ($doc['customer_name'] ?: 'Cliente varios')), 0, 1);
        $pdf->Cell(72, 4, $ascii('Doc. cliente: ' . ($doc['customer_document'] ?: '-')), 0, 1);
        $pdf->Ln(1);
        $pdf->Cell(72, 0, '', 'T', 1);
        $pdf->Ln(1);

        $pdf->SetFont('Arial', 'B', 7.5);
        $pdf->Cell(36, 4, 'Item', 0, 0);
        $pdf->Cell(10, 4, 'Cant', 0, 0, 'R');
        $pdf->Cell(26, 4, 'Total', 0, 1, 'R');
        $pdf->SetFont('Arial', '', 7.5);
        foreach (($doc['items'] ?? []) as $it) {
            $it = (array) $it;
            $name = $ascii($it['product_name'] ?? $it['name'] ?? 'Item');
            $qty = $it['qty'] ?? $it['quantity'] ?? '1';
            $total = $money($it['total'] ?? 0);
            $pdf->Cell(36, 4, mb_substr($name, 0, 22), 0, 0);
            $pdf->Cell(10, 4, (string) $qty, 0, 0, 'R');
            $pdf->Cell(26, 4, $total, 0, 1, 'R');
            // Lote / Registro Sanitario en línea pequeña, igual que el
            // ticket térmico (buildTicketHTML en shared.jsx) — sin esto el
            // PDF y el ticket no coincidían en contenido (17/08/2026).
            $lot = $it['lot'] ?? $it['lote'] ?? null;
            $rs = $it['sanitary_registry'] ?? $it['registro_sanitario'] ?? $it['rs'] ?? null;
            $lab = $it['manufacturer'] ?? null;
            if ($lot || $rs || $lab) {
                $pdf->SetFont('Arial', '', 6.5);
                $pdf->SetTextColor(100, 100, 100);
                $line = 'Lote: ' . ($lot ?: '-') . ' | RS: ' . ($rs ?: '-') . ($lab ? ' | Lab: ' . $lab : '');
                $pdf->Cell(72, 3, $ascii($line), 0, 1);
                $pdf->SetTextColor(0, 0, 0);
                $pdf->SetFont('Arial', '', 7.5);
            }
        }
        $pdf->Ln(1);
        $pdf->Cell(72, 0, '', 'T', 1);
        $pdf->Ln(1);

        $pdf->SetFont('Arial', '', 8);
        $pdf->Cell(46, 4, 'Base:', 0, 0);
        $pdf->Cell(26, 4, $money($doc['base'] ?? 0), 0, 1, 'R');
        $pdf->Cell(46, 4, 'IGV:', 0, 0);
        $pdf->Cell(26, 4, $money($doc['igv'] ?? 0), 0, 1, 'R');
        $pdf->SetFont('Arial', 'B', 9);
        $pdf->Cell(46, 5, 'TOTAL:', 0, 0);
        $pdf->Cell(26, 5, $money($doc['total'] ?? 0), 0, 1, 'R');
        $pdf->Ln(1);

        // Forma de pago — el ticket térmico siempre la muestra; el PDF no la
        // tenía en absoluto (17/08/2026).
        $paymentMethod = $doc['raw']['payment_method'] ?? null;
        $mixedPayments = $this->decode($doc['raw']['mixed_payments_json'] ?? null);
        $pdf->SetFont('Arial', 'B', 7.5);
        $pdf->Cell(72, 4, 'FORMA DE PAGO', 0, 1);
        $pdf->SetFont('Arial', '', 7.5);
        if (is_array($mixedPayments) && count($mixedPayments) > 1) {
            foreach ($mixedPayments as $p) {
                $p = (array) $p;
                $pdf->Cell(46, 4, $ascii($this->paymentLabel((string) ($p['method'] ?? ''))), 0, 0);
                $pdf->Cell(26, 4, $money($p['amount'] ?? 0), 0, 1, 'R');
            }
        } elseif ($paymentMethod) {
            $pdf->Cell(46, 4, $ascii($this->paymentLabel((string) $paymentMethod)), 0, 0);
            $pdf->Cell(26, 4, $money($doc['total'] ?? 0), 0, 1, 'R');
        }
        $pdf->Ln(1);

        $pdf->SetFont('Arial', 'B', 7.5);
        $pdf->SetTextColor($accepted ? 0 : 180, $accepted ? 120 : 0, 0);
        $pdf->Cell(72, 4, $ascii('SUNAT: ' . ($accepted ? 'ACEPTADO' : strtoupper($doc['sunat_status'] ?? 'PENDIENTE'))), 0, 1);
        $pdf->SetTextColor(0, 0, 0);
        $pdf->SetFont('Arial', '', 7);
        if (!empty($doc['cdr'])) $pdf->Cell(72, 3.5, $ascii('Codigo CDR: ' . $doc['cdr']), 0, 1);
        $pdf->Ln(1);

        // QR real (no solo el texto de la URL) — mismo encoder validado que
        // usa el ticket térmico impreso (app/Services/QrMatrix.php, puerto
        // 1:1 del encoder JS de shared.jsx). Antes el PDF solo imprimía la
        // URL como texto plano, sin nada escaneable (17/08/2026).
        $publicUrl = $this->publicUrlForDoc($doc);
        $qr = QrMatrix::build($publicUrl);
        if ($qr) {
            $module = 26 / $qr['size']; // 26mm de lado
            $qrX = (80 - 26) / 2;
            $qrY = $pdf->GetY();
            $pdf->SetFillColor(0, 0, 0);
            foreach ($qr['matrix'] as $r => $row) {
                foreach ($row as $c => $on) {
                    if ($on) $pdf->Rect($qrX + $c * $module, $qrY + $r * $module, $module, $module, 'F');
                }
            }
            $pdf->SetY($qrY + $qr['size'] * $module + 1);
        }
        $pdf->SetFont('Arial', 'I', 6.5);
        $pdf->MultiCell(72, 3.5, 'Representacion impresa de comprobante electronico. Escanea el QR o visita el enlace para validar su vigencia.', 0, 'C');
        $pdf->SetFont('Arial', '', 6);
        $pdf->MultiCell(72, 3, $ascii($publicUrl), 0, 'C');

        return $pdf->Output('S');
    }

    /** Etiqueta legible del método de pago (mismo criterio que labelPago en shared.jsx). */
    private function paymentLabel(string $method): string
    {
        $labels = [
            'efectivo' => 'Efectivo', 'cash' => 'Efectivo',
            'yape' => 'Yape', 'plin' => 'Plin',
            'tarjeta' => 'Tarjeta', 'card' => 'Tarjeta',
            'transferencia' => 'Transferencia',
            // Etiqueta impresa, no valor SUNAT: el XML no lleva este texto.
            // Se dice «Credito» para que el PDF coincida con lo que el POS y
            // el reporte de ventas llaman a este método de pago.
            'fiado' => 'Credito', 'credito' => 'Credito',
        ];
        $key = strtolower(trim($method));
        return $labels[$key] ?? (ucfirst($key) ?: 'Otro');
    }

    /**
     * Fallback si FPDF no está disponible (no debería pasar tras vendorizarlo
     * en app/Libraries/FPDF, pero evita un 500 si el archivo llegara a faltar).
     */
    private function buildSimplePdfFallback(array $doc, ?array $latest = null): string
    {
        $companyRef = [];
        if (!empty($doc['company_id'])) $companyRef['company_id'] = $doc['company_id'];
        elseif (!empty($doc['company_ruc'])) $companyRef['company_ruc'] = $doc['company_ruc'];
        $cfg = $this->config($companyRef);
        $latest = $latest ?: [];
        $lines = [];
        $lines[] = $cfg['razon_social'] ?? 'Empresa sin configurar';
        $lines[] = 'RUC: '.($cfg['ruc'] ?: '-');
        $lines[] = trim(($cfg['direccion'] ?? '').' - '.($cfg['distrito'] ?? ''));
        $lines[] = '';
        $lines[] = strtoupper($doc['sunat_label'] ?? 'DOCUMENTO').' ELECTRONICA';
        $lines[] = 'Documento: '.($doc['document_number'] ?? '-');
        $lines[] = 'Fecha: '.substr((string)($doc['created_at'] ?? date('Y-m-d')), 0, 19);
        $lines[] = 'Cliente: '.($doc['customer_name'] ?: 'Cliente varios');
        $lines[] = 'Doc cliente: '.($doc['customer_document'] ?: '-');
        $lines[] = '';
        $lines[] = 'ITEMS';
        foreach (($doc['items'] ?? []) as $it) {
            $it = (array)$it;
            $lines[] = sprintf('%s x %s  S/ %s', $it['product_name'] ?? $it['name'] ?? 'Item', $it['qty'] ?? $it['quantity'] ?? '1', number_format((float)($it['total'] ?? 0), 2));
        }
        $lines[] = '';
        $lines[] = 'Base: S/ '.number_format((float)($doc['base'] ?? 0), 2);
        $lines[] = 'IGV:  S/ '.number_format((float)($doc['igv'] ?? 0), 2);
        $lines[] = 'Total: S/ '.number_format((float)($doc['total'] ?? 0), 2);
        $lines[] = '';
        $lines[] = 'SUNAT: '.(($doc['sunat_status'] ?? '') === 'aceptado' ? 'ACEPTADO' : strtoupper($doc['sunat_status'] ?? 'PENDIENTE'));
        if (!empty($latest['message'])) $lines[] = 'Mensaje: '.$latest['message'];
        if (!empty($latest['sunat_response']['description'])) $lines[] = 'CDR: '.$latest['sunat_response']['description'];
        if (!empty($doc['cdr'])) $lines[] = 'Codigo CDR: '.$doc['cdr'];
        $lines[] = 'XML: '.$this->documentXmlName($doc, $latest);
        $lines[] = 'Validacion publica: '.$this->publicUrlForDoc($doc);
        $lines[] = '';
        $lines[] = 'Representacion impresa generada por PJG Farma.';
        $lines = $this->pdfWrapLines($lines, 86);
        return $this->makePdfFromLines($lines);
    }

    private function pdfWrapLines(array $lines, int $width = 86): array
    {
        $out = [];
        foreach ($lines as $line) {
            $line = trim((string)$line);
            if ($line === '') { $out[] = ''; continue; }
            $chunks = str_split($line, $width);
            foreach ($chunks as $chunk) $out[] = $chunk;
        }
        return $out;
    }

    private function makePdfFromLines(array $lines): string
    {
        $content = "BT\n/F1 10 Tf\n50 790 Td\n12 TL\n";
        foreach ($lines as $line) {
            $content .= '(' . $this->pdfEscape($this->toPdfAscii($line)) . ") Tj\nT*\n";
        }
        $content .= "ET\n";
        $objects = [];
        $objects[] = "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
        $objects[] = "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n";
        $objects[] = "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n";
        $objects[] = "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n";
        $objects[] = "5 0 obj\n<< /Length ".strlen($content)." >>\nstream\n".$content."endstream\nendobj\n";
        $pdf = "%PDF-1.4\n";
        $offsets = [0];
        foreach ($objects as $obj) { $offsets[] = strlen($pdf); $pdf .= $obj; }
        $xref = strlen($pdf);
        $pdf .= "xref\n0 ".(count($objects)+1)."\n";
        $pdf .= "0000000000 65535 f \n";
        for ($i=1; $i<count($offsets); $i++) $pdf .= sprintf("%010d 00000 n \n", $offsets[$i]);
        $pdf .= "trailer\n<< /Size ".(count($objects)+1)." /Root 1 0 R >>\nstartxref\n".$xref."\n%%EOF";
        return $pdf;
    }

    private function toPdfAscii(string $text): string
    {
        $ascii = @iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', $text);
        return $ascii !== false ? $ascii : preg_replace('/[^\x20-\x7E]/', '', $text);
    }

    private function pdfEscape(string $text): string
    {
        return str_replace(['\\', '(', ')'], ['\\\\', '\\(', '\\)'], $text);
    }

    private function logAttempt(array $doc, array $result, array $payload): void
    {
        if (!Schema::hasTable('sunat_send_logs')) return;
        DB::table('sunat_send_logs')->insert([
            'source' => $doc['source'],
            'document_id' => $doc['id'],
            'document_number' => $doc['document_number'],
            'document_type' => $doc['document_type'],
            'mode' => $result['mode'] ?? 'prueba_local',
            'status' => $result['status'] ?? 'desconocido',
            'message' => $result['message'] ?? null,
            'missing_json' => json_encode($result['missing'] ?? [], JSON_UNESCAPED_UNICODE),
            'payload_json' => json_encode($payload, JSON_UNESCAPED_UNICODE),
            'response_json' => json_encode($result, JSON_UNESCAPED_UNICODE),
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    private function kpis(array $rows): array
    {
        return [
            'total' => count($rows),
            'aceptado' => count(array_filter($rows, fn($r) => ($r['sunat_status'] ?? '') === 'aceptado')),
            'validado_local' => count(array_filter($rows, fn($r) => ($r['sunat_status'] ?? '') === 'validado_local')),
            'pendiente' => count(array_filter($rows, fn($r) => !in_array(($r['sunat_status'] ?? 'pendiente_envio'), ['aceptado', 'anulado', 'validado_local'], true))),
            'configuracion_incompleta' => count(array_filter($rows, fn($r) => ($r['sunat_status'] ?? '') === 'configuracion_incompleta')),
            'anulado' => count(array_filter($rows, fn($r) => ($r['status'] ?? '') === 'anulada' || ($r['sunat_status'] ?? '') === 'anulado')),
        ];
    }

    /**
     * Resuelve el id de la compañía actual (tenant) inyectado por
     * TenantMiddleware. Si no hay tenant resuelto en este contexto
     * (ej. comando de consola, cron sin request HTTP), cae a la primera
     * compañía existente para no romper procesos en background.
     */
    private function resolveCompanyId(array $company = []): ?int
    {
        // 1. EL INQUILINO DE LA PETICIÓN MANDA, y manda primero.
        //
        // Hasta el 13-09-2026 este método miraba ANTES `id`, `company_id` y
        // `company_ruc` del cuerpo de la petición. Como estas rutas solo pedían
        // sesión (ningún rol), cualquier vendedor de la empresa A podía
        // sobreescribir el usuario y la clave SOL, la contraseña del
        // certificado y el modo de envío de la empresa B —misma base, otra
        // botica— o emitir y anular comprobantes a su nombre. El identificador
        // que llega del cliente ya no elige empresa: solo sirve para avisar.
        if (app()->has('tenant')) {
            $tenant = app('tenant');
            if ($tenant && isset($tenant->id)) {
                $pedido = $company['id'] ?? $company['companyId'] ?? $company['company_id'] ?? null;
                if ($pedido && (int) $pedido !== (int) $tenant->id) {
                    \Log::warning('SUNAT: la petición pedía la empresa ' . (int) $pedido
                        . ' y se resolvió con la del inquilino ' . (int) $tenant->id);
                }
                return (int) $tenant->id;
            }
        }

        // 2. Sin inquilino (consola, cron) sí se admite el id explícito: ahí no
        //    hay petición HTTP y quien invoca es código nuestro.
        $explicit = $company['id'] ?? $company['companyId'] ?? $company['company_id'] ?? null;
        if ($explicit) return (int) $explicit;

        $companyRuc = $this->digits((string) ($company['company_ruc'] ?? $company['companyRuc'] ?? $company['ruc'] ?? ''));
        if ($companyRuc && Schema::hasTable('companies')) {
            $row = DB::table('companies')->where('ruc', $companyRuc)->first();
            if ($row) return (int) $row->id;
        }

        // 3. Fallback: primera compañía existente (procesos en background,
        //    comandos artisan, cron sin contexto de request).
        if (Schema::hasTable('companies')) {
            $first = DB::table('companies')->orderBy('id')->first();
            if ($first) return (int) $first->id;
        }

        return null;
    }

    /**
     * Resuelve la compañía para las rutas PÚBLICAS de /cpe/* (sin sesión, sin
     * TenantMiddleware). NUNCA usa "primera compañía por id" como fallback —
     * ese criterio devolvía siempre la MISMA compañía equivocada (a menudo el
     * placeholder inactivo dejado por el clonado) sin importar qué documento
     * se consultara (bug reportado 17/08/2026: branding y búsqueda pública
     * mezclando empresas).
     *
     * Orden: (1) Host real (dominio propio o subdominio, mismo criterio que
     * TenantMiddleware — resuelve producción, que sirve varias compañías
     * activas en una sola BD por subdominio); (2) instancia AISLADA con
     * exactamente una compañía activa (frio, emanuelpharma, boticaate…) → es
     * ella, sin ambigüedad. Si nada de esto resuelve una única compañía
     * (varias activas y el Host no distingue cuál), devuelve null: mejor no
     * encontrar nada que mezclar documentos de compañías distintas.
     */
    private function resolvePublicCompanyId(): ?int
    {
        if (!Schema::hasTable('companies')) return null;

        $host = '';
        try {
            if (function_exists('request') && request()) $host = strtolower((string) request()->getHost());
        } catch (Throwable $e) {}

        if ($host && $host !== 'localhost' && !str_starts_with($host, '127.')) {
            $row = DB::table('companies')->where('domain_alias', $host)->where('is_active', true)->first();
            if ($row) return (int) $row->id;
            $parts = explode('.', $host);
            if (count($parts) >= 3) {
                $row = DB::table('companies')->where('slug', $parts[0])->where('is_active', true)->first();
                if ($row) return (int) $row->id;
            }
        }

        $activeIds = DB::table('companies')->where('is_active', true)->pluck('id');
        if ($activeIds->count() === 1) return (int) $activeIds->first();

        return null;
    }

    /**
     * Lee la configuración SUNAT específica de una compañía, combinando:
     *   a) columnas sunat_* directamente en `companies` (fuente de verdad
     *      principal; es lo que edita el frontend en Settings → Empresa)
     *   b) fila correspondiente en `sunat_settings` por company_id
     *      (datos sensibles que no viven en companies: passwords, etc.)
     *
     * Ya NO lee una fila global id=1 sin company_id salvo que no exista
     * ninguna fila para la compañía actual (compatibilidad retroactiva
     * para instalaciones que no corrieron la migración de backfill).
     */
    private function readBackendConfig(?int $companyId = null): array
    {
        $config = [];

        if ($companyId && Schema::hasTable('companies')) {
            $company = DB::table('companies')->where('id', $companyId)->first();
            if ($company) {
                $company = (array) $company;
                $config['ruc'] = $company['ruc'] ?? null;
                $config['razon_social'] = $company['razon_social'] ?? null;
                $config['nombre_comercial'] = $company['nombre_comercial'] ?? null;
                $config['ubigeo'] = $company['ubigeo'] ?? null;
                $config['direccion'] = $company['direccion'] ?? null;
                $config['departamento'] = $company['departamento'] ?? null;
                $config['provincia'] = $company['provincia'] ?? null;
                $config['distrito'] = $company['distrito'] ?? null;
                $config['mode'] = $company['sunat_mode'] ?? null;
                $config['send_strategy'] = $company['sunat_send_strategy'] ?? null;
                $config['sol_user'] = $company['sunat_sol_user'] ?? null;
                $config['sol_password'] = $this->decryptSecret($company['sunat_sol_password_enc'] ?? null);
                $config['certificate_path'] = $company['sunat_cert_path'] ?? null;
                $config['certificate_password'] = $this->decryptSecret($company['sunat_cert_password_enc'] ?? null);
                $config['logo_data'] = $company['logo_data'] ?? null;
            }
        }

        if (!Schema::hasTable('sunat_settings')) {
            return array_filter($config, fn ($v) => $v !== null && $v !== '');
        }

        // FIX 2026-06-30 (hotfix): si la migración que agrega company_id a
        // sunat_settings todavía no corrió en este entorno, la columna no
        // existe y filtrar por ella lanzaría un SQL error crudo
        // ("column company_id does not exist"). En vez de reventar, se
        // degrada a leer la fila legacy (id=1) como si fuera una
        // instalación pre-multi-compañía, y se deja constancia en el log
        // para que se note que falta correr `php artisan migrate`.
        $hasCompanyCol = Schema::hasColumn('sunat_settings', 'company_id');
        if (!$hasCompanyCol) {
            \Illuminate\Support\Facades\Log::warning(
                'SunatGreenletService: la columna sunat_settings.company_id no existe todavía. ' .
                'Falta correr la migración 2026_06_30_000200_add_company_id_to_sunat_settings. ' .
                'Usando la fila legacy (id=1) como fallback temporal.'
            );
        }

        $row = null;
        if ($companyId && $hasCompanyCol) {
            $row = DB::table('sunat_settings')->where('company_id', $companyId)->first();
        }
        if (!$row) {
            // Compatibilidad retroactiva: instalaciones que aún no migraron
            // a filas por compañía. Solo se usa si no hay nada específico.
            $legacyQuery = DB::table('sunat_settings');
            if ($hasCompanyCol) {
                $legacyQuery->whereNull('company_id');
            }
            $row = $legacyQuery->where('id', 1)->first();
        }

        if ($row) {
            $row = (array) $row;
            foreach ([
                'mode', 'ruc', 'razon_social', 'nombre_comercial', 'ubigeo',
                'direccion', 'departamento', 'provincia', 'distrito',
                'send_strategy',
                'sol_user', 'sol_password', 'secondary_user', 'secondary_password',
                'certificate_password', 'certificate_path',
            ] as $key) {
                // sunat_settings complementa/sobrescribe solo si companies
                // no tenía el dato (companies es la fuente principal para
                // los campos fiscales no sensibles).
                if (empty($config[$key]) && !empty($row[$key])) {
                    $config[$key] = $row[$key];
                }
            }
        }

        return array_filter($config, fn ($v) => $v !== null && $v !== '');
    }

    /**
     * Descifra un secreto guardado con `Crypt::encryptString`, que cifra con
     * APP_KEY. Ojo: NO interviene SUNAT_MASTER_KEY, aunque varios comentarios
     * de este proyecto lo dieron por hecho durante meses. SUNAT_MASTER_KEY es
     * una contrasena de puerta que se compara en SunatAccessController y en
     * DocumentSeriesController; no cifra nada.
     *
     * La distincion importa al mudar una instancia: lo que hace ilegibles estos
     * secretos en otra maquina es perder APP_KEY, no SUNAT_MASTER_KEY.
     *
     * Si el valor no parece cifrado (instalaciones antiguas con texto plano),
     * lo devuelve tal cual para no romper compatibilidad.
     */
    private function decryptSecret(?string $value): ?string
    {
        if (!$value) return null;
        try {
            return \Illuminate\Support\Facades\Crypt::decryptString($value);
        } catch (\Throwable $e) {
            // No estaba cifrado (dato legacy en texto plano) o la clave
            // cambió; se devuelve como vino para no bloquear el flujo.
            return $value;
        }
    }

    /**
     * Cifra un secreto con la clave de la aplicación antes de persistirlo.
     */
    private function encryptSecret(?string $value): ?string
    {
        if ($value === null || $value === '') return null;
        try {
            return \Illuminate\Support\Facades\Crypt::encryptString($value);
        } catch (\Throwable $e) {
            return $value;
        }
    }

    private function normalizeMode(string $mode): string
    {
        $mode = Str::lower(trim($mode));
        if (in_array($mode, ['produccion', 'prod', 'production'], true)) return 'production';
        if (in_array($mode, ['beta', 'prueba', 'sunat_beta'], true)) return 'beta';
        return $mode ?: 'prueba_local';
    }

    private function normalizeSendStrategy(string $strategy): string
    {
        $strategy = Str::lower(trim($strategy));
        if (in_array($strategy, ['php', 'soap', 'php_soap', 'php-soap', 'manual'], true)) {
            return 'php_soap';
        }
        return 'greenter';
    }

    /**
     * Normaliza el "usuario SOL" quitándole el prefijo de RUC si el
     * usuario lo pegó completo (ej. "20612655392MIUSUARIO" → "MIUSUARIO").
     * Recibe el RUC de la compañía actual; si no se provee, solo aplica
     * la heurística genérica de "11 dígitos seguidos de texto".
     */
    private function normalizeSolUser(string $user, ?string $ruc = null): string
    {
        $user = trim($user);
        $ruc = $this->digits((string) $ruc);

        if ($ruc && preg_match('/^' . preg_quote($ruc, '/') . '(.+)$/i', $user, $m)) {
            return trim($m[1]);
        }
        if (preg_match('/^\d{11}(.+)$/', $user, $m)) {
            return trim($m[1]);
        }
        return $user;
    }

    private function firstNonEmpty(array $values): ?string
    {
        foreach ($values as $value) {
            $value = is_string($value) ? trim($value) : $value;
            if ($value !== null && $value !== '') return (string)$value;
        }
        return null;
    }

    private function normalizeSeriesNumber(string $number, string $code, $id = null): string
    {
        $number = trim($number);
        if (preg_match('/^([FBTV][A-Z0-9]{3})[- ]?(\d+)$/i', $number, $m)) {
            return strtoupper($m[1]) . '-' . str_pad($m[2], 6, '0', STR_PAD_LEFT);
        }
        if (preg_match('/^(01|03)[- ]?(\d+)$/', $number, $m)) {
            $serie = $code === '01' ? 'F001' : 'B001';
            return $serie . '-' . str_pad($m[2], 6, '0', STR_PAD_LEFT);
        }
        if (preg_match('/^(\d+)$/', $number, $m)) {
            $serie = $code === '01' ? 'F001' : ($code === '03' ? 'B001' : 'D001');
            return $serie . '-' . str_pad($m[1], 6, '0', STR_PAD_LEFT);
        }
        if ($id) {
            $serie = $code === '01' ? 'F001' : ($code === '03' ? 'B001' : 'D001');
            return $serie . '-' . str_pad((string)$id, 6, '0', STR_PAD_LEFT);
        }
        return $number;
    }

    private function splitSeries(string $number, string $code): array
    {
        $number = $this->normalizeSeriesNumber($number, $code);
        if (preg_match('/^([A-Z0-9]{4})[- ]?(\d+)$/i', $number, $m)) return [strtoupper($m[1]), $m[2]];
        return [$code === '01' ? 'F001' : 'B001', '1'];
    }

    private function greenterEndpoint(string $mode): string
    {
        if (class_exists('Greenter\\Ws\\Services\\SunatEndpoints')) {
            if ($mode === 'beta') return \Greenter\Ws\Services\SunatEndpoints::FE_BETA;
            return \Greenter\Ws\Services\SunatEndpoints::FE_PRODUCCION;
        }
        return $mode === 'beta'
            ? 'https://e-beta.sunat.gob.pe/ol-ti-itcpfegem-beta/billService?wsdl'
            : 'https://e-factura.sunat.gob.pe/ol-ti-itcpfegem/billService?wsdl';
    }

    private function sunatCode($type, string $source): string
    {
        $type = Str::lower((string)$type);
        if ($source === 'credit_note' || Str::contains($type, 'credito')) return '07';
        if ($source === 'debit_note' || Str::contains($type, 'debito')) return '08';
        if ($source === 'delivery_note' || Str::contains($type, 'guia')) return '09';
        if (Str::contains($type, 'factura')) return '01';
        if (Str::contains($type, 'boleta')) return '03';
        // Nota de venta = documento INTERNO, no SUNAT. Nunca debe mapearse a
        // boleta (03): hacerlo provocaba que el cron la enviara a SUNAT como
        // boleta B001-<id> (correlativo = id de BD) y SUNAT la aceptaba. Se
        // devuelve un codigo no-SUNAT para que sendWithGreenter() (chequeo
        // in_array sunat_code en ['01','03','07','08']) la excluya del envio.
        if ($type === 'nota' || $type === 'nv' || Str::contains($type, 'nota_venta')) return 'NV';
        return '03';
    }

    private function sunatLabel($type, string $source): string
    {
        return ['01' => 'Factura', '03' => 'Boleta', '07' => 'Nota de credito', '08' => 'Nota de debito', '09' => 'Guia de remision'][$this->sunatCode($type, $source)] ?? 'Documento';
    }

    private function endpointLabel(string $mode): string
    {
        if ($mode === 'beta') return 'SUNAT Beta - pruebas';
        if ($mode === 'production') return 'SUNAT Produccion';
        return 'Prueba local sin envio externo';
    }

    private function amountLegend(float $amount): string
    {
        $entero = (int)floor($amount);
        $cent = (int)round(($amount - $entero) * 100);
        return 'SON ' . $entero . ' CON ' . str_pad((string)$cent, 2, '0', STR_PAD_LEFT) . '/100 SOLES';
    }

    private function digits($value): string { return preg_replace('/\D+/', '', (string)$value); }
    private function decode($value) { if (!$value) return null; $d = json_decode((string)$value, true); return json_last_error() === JSON_ERROR_NONE ? $d : $value; }

    private function runtimeMode(?string $requested = null): string
    {
        $mode = strtolower((string) (
            $requested
            ?: request()->input('send_mode') ?: request()->input('mode')
            ?: request()->query('mode')
            ?: cache()->get('sunat_send_mode') ?: cache()->get('sunat_runtime_mode')
            ?: env('SUNAT_MODE')
            ?: env('GREENTER_MODE')
            ?: 'production'
        ));

        if (in_array($mode, ['local', 'demo', 'fake'], true)) {
            return 'local';
        }

        if (in_array($mode, ['beta', 'test', 'testing'], true)) {
            return 'beta';
        }

        return 'production';
    }


}
