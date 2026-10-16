<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\ComplaintBook;
use App\Support\GlobalSetting;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Validator;

/**
 * ComplaintBookController — Libro de Reclamaciones digital (Indecopi).
 *
 * Contrato PÚBLICO (sin sesión — el cliente lo llena en su celular; la empresa
 * se resuelve mismo criterio que /public/company):
 *   GET  /public/reclamaciones/{slug}  → cabecera del formulario
 *        { company:{slug,name,ruc,address}, kinds, doc_types, deadline_days }
 *   POST /public/reclamaciones/{slug}  → registra la hoja
 *        → { ok, number, registered_at, deadline_days, notified:{consumer,company} }
 *   GET|POST /public/reclamaciones     → lo mismo, SIN slug: la empresa sale del
 *        DOMINIO. Es la forma de las instancias con subdominio propio
 *        (boticalima.pjgfactsalud.com.pe), donde no hay /micro/<slug> en la
 *        ruta y obligar a poner el slug ensuciaría el cartel y el QR.
 *
 * Contrato INTERNO (con sesión, tenant scope estricto):
 *   GET  /reclamaciones?status=&kind=&search=&limit=  → bandeja del boticario
 *   GET  /reclamaciones/{id}                          → hoja completa
 *   POST /reclamaciones/{id}/respond                  → registra la respuesta
 *   GET  /reclamaciones/config                        → plazo y enlace público
 *   PUT  /reclamaciones/config                        → solo admin
 *
 * El correo es envío REAL (SMTP ya configurado del sistema). Si falla, el
 * reclamo NO se pierde: se guarda igual, con notify_error, y el boticario lo
 * ve en la bandeja. Ese orden —guardar primero, notificar después— es
 * deliberado: perder un reclamo por un SMTP caído es una infracción.
 */
class ComplaintBookController extends Controller
{
    /** Tope anti-spam del formulario público: envíos por IP y hora. */
    private const MAX_PER_IP_HOUR = 5;

    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    private function userId(Request $r)   { return $r->user() ? ($r->user()->id ?? null) : null; }
    private function userName(Request $r) { return $r->user() ? ($r->user()->name ?? 'Usuario') : 'Usuario'; }

    /** Consulta ya acotada al tenant; sin tenant no devuelve NADA. */
    private function scoped()
    {
        $tid = $this->tenantId();
        $q = DB::table('complaint_book');
        return $tid === null ? $q->whereRaw('1 = 0') : $q->where('company_id', $tid);
    }

    private function company($tid)
    {
        if (! $tid || ! Schema::hasTable('companies')) return null;
        return DB::table('companies')->where('id', $tid)->first();
    }

    /** Empresa resuelta por slug para la ruta pública (activa, si no 404). */
    private function companyBySlug($slug)
    {
        if (! Schema::hasTable('companies')) return null;
        $slug = strtolower(trim((string) $slug));
        if ($slug === '') return null;

        $q = DB::table('companies')->where('slug', $slug);
        if (Schema::hasColumn('companies', 'is_active')) {
            $q->where('is_active', true);
        }
        $co = $q->first();
        if ($co) return $co;

        // Fallback: dominio propio (mismo criterio que /public/company).
        if (Schema::hasColumn('companies', 'domain_alias')) {
            $q2 = DB::table('companies')->where('domain_alias', $slug);
            if (Schema::hasColumn('companies', 'is_active')) $q2->where('is_active', true);
            return $q2->first();
        }
        return null;
    }

    /**
     * Resuelve la empresa por el DOMINIO de la petición, para las instancias
     * que viven en su propio subdominio (boticalima.pjgfactsalud.com.pe) y no
     * bajo /micro/<slug>. Mismo criterio y mismo orden que /public/company:
     * alias de dominio y, si no, el subdominio como slug.
     *
     * Es lo que permite que el cartel diga simplemente
     * «boticalima.pjgfactsalud.com.pe» en vez de arrastrar un slug en la ruta.
     */
    private function companyByHost(Request $request)
    {
        if (! Schema::hasTable('companies')) return null;
        $host = strtolower(trim((string) $request->getHost()));
        if ($host === '') return null;

        if (Schema::hasColumn('companies', 'domain_alias')) {
            $q = DB::table('companies')->where('domain_alias', $host);
            if (Schema::hasColumn('companies', 'is_active')) $q->where('is_active', true);
            $co = $q->first();
            if ($co) return $co;
        }

        $parts = explode('.', $host);
        if (count($parts) >= 3) {
            return $this->companyBySlug($parts[0]);
        }
        return null;
    }

    /** La empresa del formulario público: por slug si la ruta lo trae, si no por dominio. */
    private function publicCompany(Request $request, $slug)
    {
        return $slug === null || $slug === ''
            ? $this->companyByHost($request)
            : $this->companyBySlug($slug);
    }

    private function storeName($co)
    {
        if (! $co) return 'el establecimiento';
        return trim((string) ($co->nombre_comercial ?? $co->razon_social ?? 'el establecimiento'));
    }

    /** Cabecera pública de la empresa (lo que ve el cliente en el formulario). */
    private function companyPayload($co)
    {
        return [
            'slug'         => $co->slug ?? '',
            'name'         => $this->storeName($co),
            'razon_social' => (string) ($co->razon_social ?? ''),
            'ruc'          => (string) ($co->ruc ?? ''),
            'address'      => (string) ($co->direccion ?? ''),
            'accent_color' => (string) ($co->accent_color ?? '#067a6f'),
            'logo_data'    => $co->logo_data ?? null,
        ];
    }

    // ═════════════════════════════════════════════════════════════════════════
    // PÚBLICO — sin sesión
    // ═════════════════════════════════════════════════════════════════════════

    /**
     * Encola el aviso de reclamo entrante para el boticario.
     *
     * Envuelto entero: un fallo avisando NO puede tumbar el registro del
     * reclamo, que es lo único con consecuencia legal. Ese orden —guardar
     * primero, avisar después— es el mismo que ya sigue el correo.
     */
    private function encolarAvisoEntrante(int $companyId, $row): void
    {
        try {
            if (! class_exists(\App\Support\Avisos\Catalogo::class)) return;
            if (! \App\Support\Avisos\Catalogo::activo($companyId, 'reclamo_entrante')) return;

            $cfg = \App\Support\WhatsApp::config($companyId);
            if (! $cfg['configurado'] || ! $cfg['enabled']) return;

            $hayAlgo = false;
            foreach (\App\Support\Avisos\ReclamoEntranteAviso::mensajes($companyId, false) as $m) {
                if (empty($m['numero']) || empty($m['texto'])) continue;
                \App\Support\Avisos\Cola::encolar(
                    $companyId,
                    'reclamo_entrante',
                    $m['numero'],
                    $m['texto'],
                    $m['dedupe'] ?? ('reclamo:' . ($row->id ?? '')),
                    (int) ($m['dedupe_horas'] ?? 72)
                );
                $hayAlgo = true;
            }

            // Un reclamo no puede esperar a la siguiente pasada del comando.
            // Se despacha en cuanto la respuesta YA SALIÓ hacia el navegador:
            // `terminating` corre después de responder, así que el consumidor
            // recibe su número de hoja al instante y el aviso sale segundos
            // después, sin que ninguno espere por el otro.
            //
            // Es mejor que acortar el cron: no hay ventana de espera, y si el
            // envío falla la fila sigue encolada y el comando la reintenta.
            if ($hayAlgo) {
                app()->terminating(function () use ($companyId) {
                    try {
                        \App\Support\Avisos\Cola::drenar(5, 0, 0, $companyId, 'reclamo_entrante');
                    } catch (\Throwable $e) {
                        Log::warning('Aviso de reclamo: despacho inmediato falló: ' . $e->getMessage());
                    }
                });
            }
        } catch (\Throwable $e) {
            Log::warning('Libro de reclamaciones: no se pudo encolar el aviso de WhatsApp: ' . $e->getMessage());
        }
    }

    public function publicShow(Request $request, $slug = null)
    {
        $co = $this->publicCompany($request, $slug);
        if (! $co) {
            return response()->json(['message' => 'No encontramos este establecimiento.'], 404);
        }

        $cfg = ComplaintBook::config((int) $co->id);
        if (! $cfg['enabled']) {
            return response()->json(['message' => 'El libro de reclamaciones digital no está habilitado para este establecimiento.'], 404);
        }

        return response()->json([
            'company'       => $this->companyPayload($co),
            'deadline_days' => $cfg['deadline_days'],
            'kinds'         => [
                ['value' => 'reclamo', 'label' => 'RECLAMO', 'hint' => ComplaintBook::kindHint('reclamo')],
                ['value' => 'queja',   'label' => 'QUEJA',   'hint' => ComplaintBook::kindHint('queja')],
            ],
            'item_types'    => ComplaintBook::ITEM_TYPES,
            'doc_types'     => ComplaintBook::DOC_TYPES,
            'legal_note'    => 'Conforme al Código de Protección y Defensa del Consumidor (Ley 29571). '
                             . 'La formulación del reclamo no impide acudir a otras vías de solución de controversias '
                             . 'ni es requisito previo para denunciar ante el Indecopi.',
        ]);
    }

    public function publicStore(Request $request, $slug = null)
    {
        $co = $this->publicCompany($request, $slug);
        if (! $co) {
            return response()->json(['message' => 'No encontramos este establecimiento.'], 404);
        }
        if (! Schema::hasTable('complaint_book')) {
            return response()->json(['message' => 'El libro de reclamaciones aún no está disponible. Inténtalo más tarde.'], 503);
        }

        $tid = (int) $co->id;
        $cfg = ComplaintBook::config($tid);
        if (! $cfg['enabled']) {
            return response()->json(['message' => 'El libro de reclamaciones digital no está habilitado para este establecimiento.'], 404);
        }

        $v = Validator::make($request->all(), [
            'kind'             => 'required|string|in:' . implode(',', ComplaintBook::KINDS),
            'consumer_name'    => 'required|string|max:160',
            'consumer_doc_type'=> 'nullable|string|in:' . implode(',', ComplaintBook::DOC_TYPES),
            'consumer_doc'     => 'nullable|string|max:20',
            'consumer_address' => 'nullable|string|max:220',
            'consumer_phone'   => 'nullable|string|max:30',
            'consumer_email'   => 'nullable|string|email|max:160',
            'is_minor'         => 'nullable|boolean',
            'guardian_name'    => 'nullable|string|max:160',
            'guardian_doc'     => 'nullable|string|max:20',
            'guardian_phone'   => 'nullable|string|max:30',
            'guardian_email'   => 'nullable|string|email|max:160',
            'item_type'        => 'nullable|string|in:' . implode(',', ComplaintBook::ITEM_TYPES),
            'item_description' => 'nullable|string|max:250',
            'claimed_amount'   => 'nullable|numeric|min:0|max:9999999',
            'document_ref'     => 'nullable|string|max:40',
            'detail'           => 'required|string|max:4000',
            'request'          => 'nullable|string|max:2000',
        ], [
            'kind.required'          => 'Indica si es un reclamo o una queja.',
            'kind.in'                => 'El tipo debe ser reclamo o queja.',
            'consumer_name.required' => 'Escribe tu nombre completo.',
            'consumer_email.email'   => 'Revisa tu correo: no parece válido.',
            'guardian_email.email'   => 'Revisa el correo del apoderado: no parece válido.',
            'detail.required'        => 'Cuéntanos qué pasó.',
            'detail.max'             => 'El detalle es demasiado largo; resúmelo un poco.',
            'claimed_amount.numeric' => 'El monto reclamado debe ser un número.',
        ]);

        if ($v->fails()) {
            return response()->json([
                'message' => $v->errors()->first(),
                'errors'  => $v->errors()->toArray(),
            ], 422);
        }
        $data = $v->validated();

        $isMinor = filter_var($request->input('is_minor', false), FILTER_VALIDATE_BOOLEAN);

        // La norma pide los datos del apoderado cuando el consumidor es menor
        // de edad: si marcó menor y no hay apoderado, no se registra a medias.
        if ($isMinor && trim((string) ($data['guardian_name'] ?? '')) === '') {
            return response()->json([
                'message' => 'Si el consumidor es menor de edad, debes indicar el nombre del padre, madre o apoderado.',
                'errors'  => ['guardian_name' => ['Falta el nombre del apoderado.']],
            ], 422);
        }

        // Anti-spam mínimo: el formulario es público y sin captcha.
        $ip = (string) $request->ip();
        try {
            $recent = DB::table('complaint_book')
                ->where('company_id', $tid)
                ->where('ip', $ip)
                ->where('created_at', '>=', now()->subHour())
                ->count();
            if ($recent >= self::MAX_PER_IP_HOUR) {
                return response()->json([
                    'message' => 'Ya registraste varios reclamos desde este dispositivo en la última hora. Si necesitas agregar algo, espera un momento o comunícate con el establecimiento.',
                ], 429);
            }
        } catch (\Throwable $e) {
            // Un fallo del conteo no puede impedir que un cliente reclame.
            Log::warning('Libro de reclamaciones: no se pudo verificar el tope por IP: ' . $e->getMessage());
        }

        $year = (int) now()->format('Y');

        // ── 1) GUARDAR. Va primero; el correo viene después.
        //
        //    El correlativo NO se toma con lockForUpdate: PostgreSQL prohíbe
        //    FOR UPDATE junto a una función de agregado («FOR UPDATE is not
        //    allowed with aggregate functions»), así que un MAX(seq) bloqueado
        //    revienta. La garantía real la da el índice único
        //    (company_id, number): se calcula el siguiente número, se intenta
        //    insertar y, si dos clientes enviaron a la vez, uno choca contra
        //    el único y reintenta con el número siguiente. Portable en
        //    Postgres, MySQL y SQLite, y sin bloquear la tabla entera.
        $row = null;
        $lastError = null;
        for ($intento = 0; $intento < 5 && $row === null; $intento++) {
            try {
                $last = DB::table('complaint_book')
                    ->where('company_id', $tid)
                    ->where('year', $year)
                    ->max('seq');
                $seq = ((int) $last) + 1;
                $number = ComplaintBook::formatNumber($year, $seq);

                $id = DB::table('complaint_book')->insertGetId([
                    'company_id'        => $tid,
                    'number'            => $number,
                    'year'              => $year,
                    'seq'               => $seq,
                    'kind'              => $data['kind'],
                    'consumer_name'     => trim($data['consumer_name']),
                    'consumer_doc_type' => $data['consumer_doc_type'] ?? null,
                    'consumer_doc'      => $data['consumer_doc'] ?? null,
                    'consumer_address'  => $data['consumer_address'] ?? null,
                    'consumer_phone'    => $data['consumer_phone'] ?? null,
                    'consumer_email'    => $data['consumer_email'] ?? null,
                    'is_minor'          => $isMinor,
                    'guardian_name'     => $isMinor ? ($data['guardian_name'] ?? null) : null,
                    'guardian_doc'      => $isMinor ? ($data['guardian_doc'] ?? null) : null,
                    'guardian_phone'    => $isMinor ? ($data['guardian_phone'] ?? null) : null,
                    'guardian_email'    => $isMinor ? ($data['guardian_email'] ?? null) : null,
                    'item_type'         => $data['item_type'] ?? 'producto',
                    'item_description'  => $data['item_description'] ?? null,
                    'claimed_amount'    => isset($data['claimed_amount']) ? round((float) $data['claimed_amount'], 2) : null,
                    'document_ref'      => $data['document_ref'] ?? null,
                    'detail'            => trim($data['detail']),
                    'request'           => $data['request'] ?? null,
                    'status'            => 'pendiente',
                    'notified_consumer' => false,
                    'notified_company'  => false,
                    'ip'                => mb_substr($ip, 0, 45),
                    'created_at'        => now(),
                    'updated_at'        => now(),
                ]);

                $row = DB::table('complaint_book')->where('id', $id)->first();
            } catch (\Illuminate\Database\QueryException $e) {
                $lastError = $e;
                // 23505 (Postgres) / 1062 (MySQL) = violación de índice único:
                // otro cliente se llevó ese número entre el MAX y el INSERT.
                // Se reintenta con el siguiente. Cualquier otro error de BD no
                // se reintenta: es un problema real, no una carrera.
                $sqlState = (string) ($e->errorInfo[0] ?? '');
                $driverCode = (string) ($e->errorInfo[1] ?? '');
                if ($sqlState !== '23505' && $driverCode !== '1062' && stripos($e->getMessage(), 'unique') === false) {
                    break;
                }
            } catch (\Throwable $e) {
                $lastError = $e;
                break;
            }
        }

        if ($row === null) {
            Log::error('Libro de reclamaciones: no se pudo registrar la hoja: '
                . ($lastError ? $lastError->getMessage() : 'sin detalle'));
            return response()->json([
                'message' => 'No pudimos registrar tu reclamo en este momento. Vuelve a intentarlo, por favor.',
            ], 500);
        }

        // ── 2) NOTIFICAR. Nada de lo que pase aquí borra el registro.
        $notified = $this->sendCopies($co, $row, $cfg['deadline_days'], $cfg['notify_email']);

        // Y el aviso por WhatsApp al boticario. Va ENCOLADO, no enviado: el
        // cliente está esperando la respuesta de este formulario y no puede
        // quedarse mirando la pantalla mientras se contacta con WhatsApp.
        //
        // Este aviso es de tipo «evento»: el comando programado NO lo evalúa
        // —no puede adivinar cuándo entra un reclamo—, así que si no se encola
        // aquí no se encola nunca. Es exactamente lo que pasaba: el aviso
        // estaba activado y la cola vacía.
        $this->encolarAvisoEntrante((int) $co->id, $row);

        return response()->json([
            'ok'            => true,
            'number'        => $row->number,
            'kind'          => $row->kind,
            'kind_label'    => ComplaintBook::kindLabel($row->kind),
            'registered_at' => $row->created_at,
            'deadline_days' => $cfg['deadline_days'],
            'company'       => $this->companyPayload($co),
            'notified'      => $notified,
            'message'       => 'Tu ' . strtolower(ComplaintBook::kindLabel($row->kind)) . ' quedó registrado con el número ' . $row->number . '.',
        ]);
    }

    /**
     * Copia al consumidor y al dueño. Devuelve qué se logró enviar y estampa
     * el resultado en la fila. Nunca lanza: el reclamo ya está guardado.
     */
    private function sendCopies($co, $row, int $deadlineDays, string $notifyEmail): array
    {
        $store = $this->storeName($co);
        $fecha = $row->created_at ? date('d/m/Y H:i', strtotime((string) $row->created_at)) : '';

        $fields = [
            'Tipo'              => ComplaintBook::kindLabel($row->kind) . ' — ' . ComplaintBook::kindHint($row->kind),
            'Fecha de registro' => $fecha,
            'Consumidor'        => $row->consumer_name,
            'Documento'         => ComplaintBook::docLabel($row),
            'Domicilio'         => (string) ($row->consumer_address ?? ''),
            'Teléfono'          => (string) ($row->consumer_phone ?? ''),
            'Correo'            => (string) ($row->consumer_email ?? ''),
        ];
        if ($row->is_minor) {
            $fields['Apoderado'] = trim((string) ($row->guardian_name ?? '') . ' ' . (string) ($row->guardian_doc ?? ''));
        }
        $fields['Bien contratado'] = ucfirst((string) ($row->item_type ?? 'producto'))
            . (($row->item_description ?? '') !== '' ? ': ' . $row->item_description : '');
        if ($row->claimed_amount !== null) {
            $fields['Monto reclamado'] = 'S/ ' . number_format((float) $row->claimed_amount, 2, '.', '');
        }
        if (($row->document_ref ?? '') !== '') {
            $fields['Comprobante'] = $row->document_ref;
        }
        $fields['Detalle'] = $row->detail;
        if (($row->request ?? '') !== '') {
            $fields['Pedido del consumidor'] = $row->request;
        }

        $base = [
            'store'         => $store,
            'number'        => $row->number,
            'kind'          => $row->kind,
            'fields'        => $fields,
            'deadline_days' => $deadlineDays,
            // Marca del establecimiento: para INDECOPI este correo ES la
            // constancia del consumidor, así que tiene que verse de la botica
            // y no del sistema.
            'logo'          => $co->logo_data ?? null,
            'accent'        => $co->accent_color ?? null,
        ];

        $okConsumer = false;
        $okCompany  = false;
        $errors = [];

        // Copia al consumidor
        $emailConsumidor = trim((string) ($row->consumer_email ?? ''));
        if ($emailConsumidor !== '' && filter_var($emailConsumidor, FILTER_VALIDATE_EMAIL)) {
            try {
                $html = ComplaintBook::mailHtml($base + ['for_owner' => false]);
                Mail::send('emails.reclamacion', ['html' => $html], function ($m) use ($emailConsumidor, $store, $row) {
                    $m->to($emailConsumidor)
                      ->subject('Tu ' . strtolower(ComplaintBook::kindLabel($row->kind)) . ' N.° ' . $row->number . ' — ' . $store);
                });
                $okConsumer = true;
            } catch (\Throwable $e) {
                $errors[] = 'consumidor: ' . $e->getMessage();
                Log::warning('Libro de reclamaciones: copia al consumidor falló: ' . $e->getMessage());
            }
        }

        // Copia al dueño
        $destinos = $this->ownerRecipients((int) $co->id, $notifyEmail);
        if ($destinos) {
            try {
                $html = ComplaintBook::mailHtml($base + ['for_owner' => true]);
                Mail::send('emails.reclamacion', ['html' => $html], function ($m) use ($destinos, $store, $row) {
                    $m->to($destinos)
                      ->subject('Nuevo ' . strtolower(ComplaintBook::kindLabel($row->kind)) . ' N.° ' . $row->number . ' — ' . $store);
                });
                $okCompany = true;
            } catch (\Throwable $e) {
                $errors[] = 'empresa: ' . $e->getMessage();
                Log::warning('Libro de reclamaciones: copia al dueño falló: ' . $e->getMessage());
            }
        } else {
            $errors[] = 'empresa: sin destinatarios configurados.';
        }

        try {
            DB::table('complaint_book')->where('id', $row->id)->update([
                'notified_consumer' => $okConsumer,
                'notified_company'  => $okCompany,
                'notify_error'      => $errors ? mb_substr(implode(' · ', $errors), 0, 500) : null,
                'updated_at'        => now(),
            ]);
        } catch (\Throwable $e) {
            Log::warning('Libro de reclamaciones: no se pudo estampar el envío: ' . $e->getMessage());
        }

        return ['consumer' => $okConsumer, 'company' => $okCompany];
    }

    /**
     * A quién avisa el sistema en la botica: el correo configurado y, si no
     * hay, los admins del tenant. Nada inventado — si no hay ninguno, no se
     * envía y queda dicho en notify_error.
     */
    private function ownerRecipients(int $tid, string $configured): array
    {
        $out = [];
        foreach (preg_split('/[,;\s]+/', $configured) as $e) {
            $e = trim($e);
            if ($e !== '' && filter_var($e, FILTER_VALIDATE_EMAIL)) $out[] = $e;
        }
        if ($out) return array_values(array_unique($out));

        if (Schema::hasTable('users') && Schema::hasColumn('users', 'email')) {
            $q = DB::table('users')->whereNotNull('email');
            if (Schema::hasColumn('users', 'company_id')) $q->where('company_id', $tid);
            if (Schema::hasColumn('users', 'role')) $q->whereIn('role', ['admin', 'superadmin']);
            foreach ($q->limit(5)->pluck('email') as $e) {
                $e = trim((string) $e);
                if ($e !== '' && filter_var($e, FILTER_VALIDATE_EMAIL)) $out[] = $e;
            }
        }
        return array_values(array_unique($out));
    }

    // ═════════════════════════════════════════════════════════════════════════
    // INTERNO — bandeja del boticario
    // ═════════════════════════════════════════════════════════════════════════

    /** Fila lista para la UI, con el semáforo del plazo ya calculado. */
    private function present($r, int $deadlineDays, bool $full = false)
    {
        $state = ComplaintBook::deadlineState($r, $deadlineDays);

        $out = [
            'id'            => (int) $r->id,
            'number'        => $r->number,
            'kind'          => $r->kind,
            'kind_label'    => ComplaintBook::kindLabel($r->kind),
            'consumer_name' => $r->consumer_name,
            'consumer_doc'  => ComplaintBook::docLabel($r),
            'item_type'     => $r->item_type,
            'item_description' => $r->item_description,
            'claimed_amount'=> $r->claimed_amount !== null ? round((float) $r->claimed_amount, 2) : null,
            'document_ref'  => $r->document_ref,
            'detail'        => $r->detail,
            'status'        => $r->status,
            'created_at'    => $r->created_at,
            'responded_at'  => $r->responded_at,
        ] + $state;

        if ($full) {
            $out += [
                'consumer_doc_type' => $r->consumer_doc_type,
                'consumer_doc_number' => $r->consumer_doc,
                'consumer_address' => $r->consumer_address,
                'consumer_phone'  => $r->consumer_phone,
                'consumer_email'  => $r->consumer_email,
                'is_minor'        => (bool) $r->is_minor,
                'guardian_name'   => $r->guardian_name,
                'guardian_doc'    => $r->guardian_doc,
                'guardian_phone'  => $r->guardian_phone,
                'guardian_email'  => $r->guardian_email,
                'request'         => $r->request,
                'response'        => $r->response,
                'responded_by_name' => $r->responded_by_name,
                'notified_consumer' => (bool) $r->notified_consumer,
                'notified_company'  => (bool) $r->notified_company,
                'notify_error'    => $r->notify_error,
            ];
        }
        return $out;
    }

    public function index(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        $cfg = ComplaintBook::config($tid);
        if (! Schema::hasTable('complaint_book')) {
            return response()->json([
                'items'   => [],
                'summary' => ['total' => 0, 'pendientes' => 0, 'por_vencer' => 0, 'vencidos' => 0, 'respondidos' => 0],
                'config'  => $cfg,
            ]);
        }

        $limit = max(1, min(300, (int) $request->query('limit', 100)));
        $q = $this->scoped();

        $this->aplicarFiltros($q, $request);

        $rows = $q->orderByDesc('id')->limit($limit)->get();
        $days = $cfg['deadline_days'];

        $items = [];
        foreach ($rows as $r) {
            $items[] = $this->present($r, $days);
        }

        // El resumen se calcula sobre TODO el libro de la empresa, no sobre la
        // página filtrada: el boticario necesita saber cuántos vencen aunque
        // esté mirando otra pestaña.
        $summary = ['total' => 0, 'pendientes' => 0, 'por_vencer' => 0, 'vencidos' => 0, 'respondidos' => 0];
        foreach ($this->scoped()->orderByDesc('id')->limit(1000)->get() as $r) {
            $summary['total']++;
            if (($r->status ?? '') === 'respondido') { $summary['respondidos']++; continue; }
            $summary['pendientes']++;
            $st = ComplaintBook::deadlineState($r, $days);
            if ($st['level'] === 'vencido')    $summary['vencidos']++;
            if ($st['level'] === 'por_vencer') $summary['por_vencer']++;
        }

        return response()->json([
            'items'   => $items,
            'summary' => $summary,
            'config'  => $cfg,
        ]);
    }


    /**
     * Filtros de la bandeja. Vive aparte porque la exportación a Excel y el
     * PDF tienen que devolver EXACTAMENTE lo mismo que se ve en pantalla: si
     * el filtro se duplicara, un día el Excel diría otra cosa que la lista y
     * nadie sabría cuál de los dos creer.
     *
     * Las fechas se comparan por DÍA (>= desde 00:00, <= hasta 23:59:59): el
     * usuario elige «del 1 al 15» y espera que el 15 entre completo.
     */
    private function aplicarFiltros($q, Request $request)
    {
        $status = strtolower(trim((string) $request->query('status', '')));
        if (in_array($status, ComplaintBook::STATUSES, true)) {
            $q->where('status', $status);
        }

        $kind = strtolower(trim((string) $request->query('kind', '')));
        if (in_array($kind, ComplaintBook::KINDS, true)) {
            $q->where('kind', $kind);
        }

        $desde = $this->fecha($request->query('desde'));
        if ($desde) $q->where('created_at', '>=', $desde . ' 00:00:00');

        $hasta = $this->fecha($request->query('hasta'));
        if ($hasta) $q->where('created_at', '<=', $hasta . ' 23:59:59');

        $search = trim((string) $request->query('search', ''));
        if ($search !== '') {
            $like = '%' . strtolower($search) . '%';
            $q->where(function ($w) use ($like) {
                $w->whereRaw('LOWER(number) LIKE ?', [$like])
                  ->orWhereRaw('LOWER(consumer_name) LIKE ?', [$like])
                  ->orWhereRaw('LOWER(COALESCE(consumer_doc, \'\')) LIKE ?', [$like])
                  ->orWhereRaw('LOWER(COALESCE(item_description, \'\')) LIKE ?', [$like]);
            });
        }

        return $q;
    }

    /** 'AAAA-MM-DD' válido, o null. No se confía en lo que llega por la URL. */
    private function fecha($v): ?string
    {
        $s = trim((string) ($v ?? ''));
        if (! preg_match('/^\d{4}-\d{2}-\d{2}$/', $s)) return null;
        [$a, $m, $d] = array_map('intval', explode('-', $s));
        return checkdate($m, $d, $a) ? $s : null;
    }

    /**
     * Exportación a Excel del libro filtrado.
     *
     * Se sirve una tabla HTML como application/vnd.ms-excel, que es la técnica
     * que ya usa el resto del sistema (ReceivablesController, ExpensesController):
     * Excel la abre sin problema y no hace falta ninguna librería nueva.
     *
     * Va TODO el detalle de cada hoja, no un resumen: este archivo es lo que la
     * botica entrega si INDECOPI le pide su libro, y una columna que falte es
     * un dato que hay que ir a buscar a mano.
     */
    public function export(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);
        if (! Schema::hasTable('complaint_book')) {
            return response()->json(['message' => 'El libro de reclamaciones no está inicializado.'], 404);
        }

        $co    = $this->company($tid);
        $days  = ComplaintBook::deadlineDays($tid);
        $q     = $this->aplicarFiltros($this->scoped(), $request);
        $rows  = $q->orderBy('id')->limit(5000)->get();

        $desde = $this->fecha($request->query('desde'));
        $hasta = $this->fecha($request->query('hasta'));
        $periodo = $desde || $hasta
            ? 'Del ' . ($desde ? date('d/m/Y', strtotime($desde)) : 'inicio') . ' al ' . ($hasta ? date('d/m/Y', strtotime($hasta)) : 'hoy')
            : 'Todo el libro';

        $enc = function ($x) { return htmlspecialchars((string) $x, ENT_QUOTES, 'UTF-8'); };
        $cols = ['N.° de hoja', 'Fecha', 'Hora', 'Tipo', 'Estado', 'Consumidor', 'Documento', 'N.° documento',
                 'Menor de edad', 'Apoderado', 'Teléfono', 'Correo', 'Dirección', 'Bien contratado',
                 'Descripción', 'Monto reclamado', 'Comprobante', 'Detalle', 'Pedido del consumidor',
                 'Plazo', 'Respuesta', 'Respondido el', 'Respondido por', 'Copia al consumidor', 'Copia a la empresa'];

        $html  = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="UTF-8"></head><body>';
        $html .= '<table border="1"><tr><td colspan="' . count($cols) . '" style="font-size:15px;font-weight:bold;">'
               . $enc($this->storeName($co)) . ' — Libro de Reclamaciones</td></tr>';
        $html .= '<tr><td colspan="' . count($cols) . '">' . $enc($periodo)
               . ' · ' . count($rows) . ' hoja(s) · Generado el ' . date('d/m/Y H:i') . '</td></tr>';
        if ($co && ($co->ruc ?? '') !== '') {
            $html .= '<tr><td colspan="' . count($cols) . '">RUC ' . $enc($co->ruc)
                   . (($co->direccion ?? '') !== '' ? ' · ' . $enc($co->direccion) : '') . '</td></tr>';
        }
        $html .= '<tr></tr><tr style="font-weight:bold;background:#eef2f6;">';
        foreach ($cols as $c) $html .= '<th>' . $enc($c) . '</th>';
        $html .= '</tr>';

        foreach ($rows as $r) {
            // deadlineState devuelve days_left/level, no una etiqueta: se
            // redacta acá con las MISMAS palabras que muestra la pantalla,
            // para que el Excel y la bandeja no se contradigan.
            $st = ComplaintBook::deadlineState($r, $days);
            if (($r->status ?? '') === 'respondido') {
                $plazo = ($st['level'] ?? '') === 'respondido_tarde' ? 'Respondido tarde' : 'Respondido';
            } elseif ((int) $st['days_left'] < 0) {
                $n = abs((int) $st['days_left']);
                $plazo = 'Vencido hace ' . $n . ' día' . ($n === 1 ? '' : 's');
            } else {
                $n = (int) $st['days_left'];
                $plazo = 'Quedan ' . $n . ' día' . ($n === 1 ? '' : 's');
            }
            $celdas = [
                $r->number,
                $r->created_at ? date('d/m/Y', strtotime((string) $r->created_at)) : '',
                $r->created_at ? date('H:i', strtotime((string) $r->created_at)) : '',
                ComplaintBook::kindLabel($r->kind ?? ''),
                ucfirst((string) ($r->status ?? '')),
                $r->consumer_name,
                $r->consumer_doc_type,
                $r->consumer_doc,
                ! empty($r->is_minor) ? 'Sí' : 'No',
                $r->guardian_name,
                $r->consumer_phone,
                $r->consumer_email,
                $r->consumer_address,
                ucfirst((string) ($r->item_type ?? '')),
                $r->item_description,
                $r->claimed_amount === null ? '' : number_format((float) $r->claimed_amount, 2, '.', ''),
                $r->document_ref,
                $r->detail,
                $r->request,
                $plazo,
                $r->response,
                $r->responded_at ? date('d/m/Y H:i', strtotime((string) $r->responded_at)) : '',
                $r->responded_by_name,
                ! empty($r->notified_consumer) ? 'Enviada' : 'No',
                ! empty($r->notified_company) ? 'Enviada' : 'No',
            ];
            $html .= '<tr>';
            foreach ($celdas as $i => $v) {
                // Los números de hoja y de documento van como TEXTO: Excel
                // convierte «2026-000001» en fecha y «00123456» pierde el cero.
                $txt = in_array($i, [0, 7, 10, 16], true) ? ' style="mso-number-format:\'@\';"' : '';
                $html .= '<td' . $txt . '>' . $enc($v) . '</td>';
            }
            $html .= '</tr>';
        }
        $html .= '</table></body></html>';

        $nombre = 'libro_reclamaciones_' . ($desde ?: 'inicio') . '_' . ($hasta ?: date('Y-m-d')) . '.xls';
        return response($html, 200, [
            'Content-Type'        => 'application/vnd.ms-excel; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="' . $nombre . '"',
        ]);
    }

    public function show(Request $request, $id)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);
        if (! Schema::hasTable('complaint_book')) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }

        $row = $this->scoped()->where('id', (int) $id)->first();
        if (! $row) return response()->json(['message' => 'No encontrado.'], 404);

        return response()->json($this->present($row, ComplaintBook::deadlineDays($tid), true));
    }

    /**
     * Encola el aviso de «ya te respondimos» para el consumidor.
     *
     * Mismo trato que el aviso entrante: encolado y envuelto entero. Lo único
     * con consecuencia legal es que la respuesta quede registrada dentro del
     * plazo; que además llegue un WhatsApp es un extra que no puede hacer
     * fallar el registro ni dejar al boticario esperando.
     *
     * Es de frecuencia «evento»: el comando programado no lo evalúa —no puede
     * adivinar cuándo se responde una hoja—, así que si no se encola aquí no se
     * encola nunca. A quién se le escribe y a quién no (teléfono válido, baja
     * pedida) lo decide la propia clase: acá no se duplica ese criterio.
     */
    private function encolarAvisoRespuesta(int $companyId, $row): void
    {
        try {
            if (! class_exists(\App\Support\Avisos\Catalogo::class)) return;
            if (! \App\Support\Avisos\Catalogo::activo($companyId, 'respuesta_reclamo')) return;

            $cfg = \App\Support\WhatsApp::config($companyId);
            if (! $cfg['configurado'] || ! $cfg['enabled']) return;

            foreach (\App\Support\Avisos\RespuestaReclamoAviso::mensajes($companyId, false) as $m) {
                if (empty($m['numero']) || empty($m['texto'])) continue;
                \App\Support\Avisos\Cola::encolar(
                    $companyId,
                    'respuesta_reclamo',
                    $m['numero'],
                    $m['texto'],
                    $m['dedupe'] ?? ('respuesta_reclamo:h' . ($row->id ?? '')),
                    (int) ($m['dedupe_horas'] ?? (24 * 60))
                );
            }
        } catch (\Throwable $e) {
            Log::warning('Libro de reclamaciones: no se pudo encolar el aviso de respuesta por WhatsApp: ' . $e->getMessage());
        }
    }

    public function respond(Request $request, $id)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);
        if (! Schema::hasTable('complaint_book')) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }

        $v = Validator::make($request->all(), [
            'response' => 'required|string|max:4000',
            'notify'   => 'nullable|boolean',
        ], [
            'response.required' => 'Escribe la respuesta para el consumidor.',
            'response.max'      => 'La respuesta es demasiado larga.',
        ]);
        if ($v->fails()) {
            return response()->json([
                'message' => $v->errors()->first(),
                'errors'  => $v->errors()->toArray(),
            ], 422);
        }

        $row = $this->scoped()->where('id', (int) $id)->first();
        if (! $row) return response()->json(['message' => 'No encontrado.'], 404);

        $texto = trim((string) $request->input('response'));

        $this->scoped()->where('id', (int) $id)->update([
            'status'            => 'respondido',
            'response'          => $texto,
            'responded_at'      => now(),
            'responded_by'      => $this->userId($request),
            'responded_by_name' => $this->userName($request),
            'updated_at'        => now(),
        ]);

        // Aviso al consumidor: real, y opcional (puede haber respondido en
        // persona). Si falla, la respuesta YA quedó registrada.
        $notify = $request->exists('notify')
            ? filter_var($request->input('notify'), FILTER_VALIDATE_BOOLEAN)
            : true;
        $sent = false;
        $error = null;

        $email = trim((string) ($row->consumer_email ?? ''));
        if ($notify && $email !== '' && filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $co = $this->company($tid);
            $store = $this->storeName($co);
            try {
                $html = ComplaintBook::responseMailHtml([
                    'store'         => $store,
                    'number'        => $row->number,
                    'kind'          => $row->kind,
                    'registered_at' => $row->created_at ? date('d/m/Y', strtotime((string) $row->created_at)) : '',
                    'response'      => $texto,
                    'logo'          => $co->logo_data ?? null,
                    'accent'        => $co->accent_color ?? null,
                ]);
                Mail::send('emails.reclamacion', ['html' => $html], function ($m) use ($email, $store, $row) {
                    $m->to($email)->subject('Respuesta a tu ' . strtolower(ComplaintBook::kindLabel($row->kind)) . ' N.° ' . $row->number . ' — ' . $store);
                });
                $sent = true;
            } catch (\Throwable $e) {
                $error = $e->getMessage();
                Log::warning('Libro de reclamaciones: aviso de respuesta falló: ' . $error);
            }
        }

        // El WhatsApp va DESPUÉS del update: la clase busca hojas ya marcadas
        // como respondidas, así que antes de guardar no encontraría esta. Y va
        // encolado, no enviado: el boticario está esperando ver la hoja cerrada
        // en su bandeja, no que el sistema termine de hablar con WhatsApp.
        $this->encolarAvisoRespuesta($tid, $row);

        $fresh = $this->scoped()->where('id', (int) $id)->first();

        return response()->json([
            'ok'       => true,
            'item'     => $this->present($fresh, ComplaintBook::deadlineDays($tid), true),
            'notified' => $sent,
            'notify_error' => $error,
        ]);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Configuración
    // ─────────────────────────────────────────────────────────────────────────

    public function showConfig(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        $co = $this->company($tid);
        $cfg = ComplaintBook::config($tid);
        $slug = (string) ($co->slug ?? '');

        return response()->json($cfg + [
            'company'      => $co ? $this->companyPayload($co) : null,
            'public_path'  => $slug !== '' ? ComplaintBook::publicPath($slug) : null,
            'slug'         => $slug,
            'min_deadline' => ComplaintBook::MIN_DEADLINE_DAYS,
            'max_deadline' => ComplaintBook::MAX_DEADLINE_DAYS,
            // Advertencia legal explícita: el sistema NO es la fuente de la
            // norma y así se lo dice al boticario.
            'legal_note'   => 'El reglamento del Libro de Reclamaciones del Indecopi fija hoy 15 días hábiles '
                            . 'no prorrogables para responder. El sistema trae ese valor por defecto y lo deja editable '
                            . 'por si la norma cambia: confirma el plazo vigente antes de modificarlo.',
            'business_days_note' => 'Los días se cuentan de lunes a viernes. Los feriados no se descuentan, '
                            . 'así que el contador va adelantado respecto del cómputo legal — te avisa antes, nunca después.',
        ]);
    }

    public function updateConfig(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        $v = Validator::make($request->all(), [
            'deadline_days' => 'nullable|integer|min:' . ComplaintBook::MIN_DEADLINE_DAYS . '|max:' . ComplaintBook::MAX_DEADLINE_DAYS,
            'notify_email'  => 'nullable|string|max:300',
            'enabled'       => 'nullable|boolean',
        ], [
            'deadline_days.integer' => 'El plazo debe ser un número entero de días hábiles.',
            'deadline_days.min'     => 'El plazo debe ser de al menos ' . ComplaintBook::MIN_DEADLINE_DAYS . ' día hábil.',
            'deadline_days.max'     => 'El plazo no puede superar ' . ComplaintBook::MAX_DEADLINE_DAYS . ' días hábiles.',
        ]);
        if ($v->fails()) {
            return response()->json([
                'message' => $v->errors()->first(),
                'errors'  => $v->errors()->toArray(),
            ], 422);
        }

        if ($request->exists('deadline_days') && $request->input('deadline_days') !== null) {
            GlobalSetting::set(ComplaintBook::settingKey($tid, 'deadline_days'), (string) (int) $request->input('deadline_days'));
        }

        if ($request->exists('notify_email')) {
            $raw = trim((string) $request->input('notify_email', ''));
            $ok = [];
            foreach (preg_split('/[,;\s]+/', $raw) as $e) {
                $e = trim($e);
                if ($e === '') continue;
                if (! filter_var($e, FILTER_VALIDATE_EMAIL)) {
                    return response()->json([
                        'message' => 'El correo «' . $e . '» no es válido.',
                        'errors'  => ['notify_email' => ['Correo no válido.']],
                    ], 422);
                }
                $ok[] = $e;
            }
            GlobalSetting::set(ComplaintBook::settingKey($tid, 'notify_email'), $ok ? implode(', ', $ok) : null);
        }

        if ($request->exists('enabled')) {
            $enabled = (bool) filter_var($request->input('enabled'), FILTER_VALIDATE_BOOLEAN);
            GlobalSetting::set(ComplaintBook::settingKey($tid, 'enabled'), $enabled ? '1' : '0');
        }

        return $this->showConfig($request);
    }
}
