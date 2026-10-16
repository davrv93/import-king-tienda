<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\GlobalSetting;
use App\Support\PanicButton;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Validator;

/**
 * PanicController — botón de pánico silencioso (plan MICRO).
 *
 * Contrato:
 *   GET  /panic/arm     → { enabled, shortcut, hold, hold_seconds }
 *        Cualquier usuario del tenant: el POS lo necesita para armar el
 *        listener. NO devuelve contactos.
 *   POST /panic/alert   → dispara la alerta. Cualquier usuario del tenant.
 *        body { trigger?: shortcut|hold|manual, test?: bool, terminal?: string }
 *        Responde SIEMPRE 200 con un cuerpo mínimo ({"ok":true}) para que ni
 *        el tamaño de la respuesta ni un error en consola delaten nada.
 *   GET  /panic/config  → configuración completa (solo admin)
 *   PUT  /panic/config  → guarda contactos, atajo e interruptor (solo admin)
 *   GET  /panic/alerts  → registro de alertas con enlaces wa.me (solo admin)
 *
 * Lo que este módulo NO hace: no llama a la policía, no graba audio, no
 * bloquea la caja. Avisa y deja constancia. Nada más — y eso está dicho en la
 * UI para que nadie confíe de más.
 */
class PanicController extends Controller
{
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
        $q = DB::table('panic_alerts');
        return $tid === null ? $q->whereRaw('1 = 0') : $q->where('company_id', $tid);
    }

    /** Empresa del tenant (marca y dirección para el correo). */
    private function company($tid)
    {
        if (! $tid || ! Schema::hasTable('companies')) return null;
        return DB::table('companies')->where('id', $tid)->first();
    }

    private function storeName($co)
    {
        if (! $co) return 'tu negocio';
        return trim((string) ($co->nombre_comercial ?? $co->razon_social ?? 'tu negocio'));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Armado: lo único que el POS consulta
    // ─────────────────────────────────────────────────────────────────────────

    public function arm(Request $request)
    {
        return response()->json(PanicButton::armPayload($this->tenantId()));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Disparo
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Encola la alerta por WhatsApp para los contactos de emergencia.
     *
     * El aviso es de frecuencia 'evento': el comando programado lo salta a
     * propósito —no puede adivinar cuándo alguien aprieta el botón—, así que si
     * no se encola desde acá, no se encola nunca.
     *
     * Todo envuelto: lo que no puede fallar es el REGISTRO de la alerta y el
     * correo. Este es el segundo canal y no puede llevarse por delante a los
     * otros dos.
     *
     * FUERA DEL POD MICRO ESTE AVISO NO EXISTE: sus contactos de emergencia se
     * cargan en una pantalla que solo vive en el menú micro, y por eso el
     * catálogo lo excluye (Catalogo::SOLO_MICRO). Catalogo::activo() ya
     * devuelve false ahí — no hace falta ninguna condición extra.
     */
    private function encolarAvisoPanico(int $companyId): void
    {
        try {
            if (! class_exists(\App\Support\Avisos\Catalogo::class)) return;
            if (! \App\Support\Avisos\Catalogo::activo($companyId, 'panico')) return;

            $cfg = \App\Support\WhatsApp::config($companyId);
            if (! $cfg['configurado'] || ! $cfg['enabled']) return;

            foreach (\App\Support\Avisos\PanicoAviso::mensajes($companyId, false) as $m) {
                if (empty($m['numero']) || empty($m['texto'])) continue;
                \App\Support\Avisos\Cola::encolar(
                    $companyId,
                    'panico',
                    $m['numero'],
                    $m['texto'],
                    $m['dedupe'] ?? null,
                    (int) ($m['dedupe_horas'] ?? 24)
                );
            }

            // No puede esperar a la siguiente pasada del comando: en un asalto
            // o ante una caja descuadrada, diez minutos es demasiado. Se
            // despacha en cuanto la respuesta YA SALIÓ hacia el navegador, así
            // que quien hizo la operación recibe su confirmación al instante y
            // el aviso sale segundos después. Si el envío falla, la fila sigue
            // encolada y el comando la reintenta.
            app()->terminating(function () use ($companyId) {
                try {
                    \App\Support\Avisos\Cola::drenar(5, 0, 0, $companyId, 'panico');
                } catch (\Throwable $e) {
                    \Illuminate\Support\Facades\Log::warning('Pánico: despacho inmediato falló: ' . $e->getMessage());
                }
            });
        } catch (\Throwable $e) {
            Log::warning('Pánico: no se pudo encolar el aviso de WhatsApp: ' . $e->getMessage());
        }
    }

    /**
     * Registra la alerta y manda los correos. Devuelve siempre 200 y un cuerpo
     * mínimo: en un asalto nadie debe poder deducir nada mirando la pantalla,
     * y el frontend ignora la respuesta por completo.
     */
    public function alert(Request $request)
    {
        $tid = $this->tenantId();
        // Sin tenant o sin tabla no hay nada que hacer, pero la respuesta es
        // idéntica a la del caso feliz: no se filtra el estado del sistema.
        if ($tid === null || ! Schema::hasTable('panic_alerts')) {
            return response()->json(['ok' => true]);
        }

        $cfg = PanicButton::config($tid);
        if (! $cfg['enabled']) {
            // Apagado o sin contactos: no se registra nada. Es lo prometido en
            // la pantalla de configuración.
            return response()->json(['ok' => true]);
        }

        $isTest  = filter_var($request->input('test', false), FILTER_VALIDATE_BOOLEAN);
        $trigger = (string) $request->input('trigger', 'shortcut');
        if (! in_array($trigger, PanicButton::TRIGGERS, true)) {
            $trigger = 'shortcut';
        }
        // Una «prueba» solo puede pedirla el admin desde su pantalla; si un
        // cajero manda test=true, se trata como alerta real (más seguro
        // equivocarse hacia avisar de verdad que hacia ignorar).
        if ($isTest && ! $this->isAdmin($request)) {
            $isTest = false;
        }

        $co = $this->company($tid);
        $store = $this->storeName($co);
        $location = $co ? trim((string) ($co->direccion ?? '')) : '';

        $terminal = trim((string) $request->input('terminal', ''));
        $sessionId = null;
        if (Schema::hasTable('cash_sessions')) {
            $q = DB::table('cash_sessions')->where('status', 'open')->orderByDesc('id');
            if (Schema::hasColumn('cash_sessions', 'company_id')) $q->where('company_id', $tid);
            $uid = $this->userId($request);
            if ($uid) $q->where('user_id', $uid);
            $sess = $q->first();
            if ($sess) {
                $sessionId = $sess->id;
                if ($terminal === '') {
                    $terminal = trim((string) ($sess->terminal ?? $sess->code ?? ('Caja #' . $sess->id)));
                }
            }
        }

        $when = now()->format('d/m/Y H:i');
        $ctx = [
            'is_test'       => $isTest,
            'store'         => $store,
            'user'          => $this->userName($request),
            'when'          => $when,
            'terminal'      => $terminal,
            'location'      => $location,
            'trigger_label' => PanicButton::triggerLabel($trigger, $cfg['shortcut']),
        ];

        $contacts = $cfg['contacts'];
        $message  = PanicButton::message($ctx);

        // 1) El REGISTRO va primero y en su propia escritura: si el correo
        //    revienta, la evidencia ya está guardada. Nunca al revés.
        $alertId = null;
        try {
            $alertId = DB::table('panic_alerts')->insertGetId([
                'company_id'      => $tid,
                'user_id'         => $this->userId($request),
                'user_name'       => $this->userName($request),
                'cash_session_id' => $sessionId,
                'terminal'        => $terminal !== '' ? mb_substr($terminal, 0, 80) : null,
                'location'        => $location !== '' ? mb_substr($location, 0, 180) : null,
                'kind'            => $isTest ? 'test' : 'real',
                'trigger'         => $trigger,
                'shortcut'        => $cfg['shortcut'],
                'ip'              => mb_substr((string) $request->ip(), 0, 45),
                'notified_email'  => false,
                'notified_count'  => 0,
                'contacts_json'   => json_encode($contacts),
                'created_at'      => now(),
                'updated_at'      => now(),
            ]);
        } catch (\Throwable $e) {
            Log::warning('Pánico: no se pudo registrar la alerta: ' . $e->getMessage());
        }

        // 1.bis) SEGUNDO CANAL. Va aquí, con la alerta ya registrada y ANTES
        //    del correo: encolar es una escritura local que no falla, mientras
        //    que el SMTP puede tardar o colgarse. Si se pusiera después, un
        //    servidor de correo lento retrasaría —o con una excepción, se
        //    llevaría por delante— el aviso por WhatsApp.
        //
        //    Va ENCOLADO y no enviado por la misma razón que el resto: quien
        //    disparó el botón está en medio de un asalto y la petición tiene
        //    que devolverle el control de inmediato.
        //
        //    Las alertas de PRUEBA no salen por WhatsApp: PanicoAviso solo mira
        //    las de kind='real'. Ese criterio es suyo y no se repite acá.
        $this->encolarAvisoPanico($tid);

        // 2) Correo: envío REAL por el SMTP ya configurado del sistema.
        $sent = 0;
        $error = null;
        $destinos = array_values(array_filter(array_map(function ($c) {
            return $c['email'] ?? null;
        }, $contacts)));

        if ($destinos) {
            $html = PanicButton::mailHtml($ctx, $message);
            $subject = PanicButton::mailSubject($store, $isTest);
            try {
                Mail::send('emails.panico', ['html' => $html], function ($m) use ($destinos, $subject) {
                    $m->to($destinos)->subject($subject);
                });
                $sent = count($destinos);
            } catch (\Throwable $e) {
                $error = $e->getMessage();
                Log::warning('Pánico: no se pudo enviar el correo: ' . $error);
            }
        } else {
            $error = 'No hay contactos con correo configurados.';
        }

        if ($alertId) {
            try {
                DB::table('panic_alerts')->where('id', $alertId)->update([
                    'notified_email' => $sent > 0,
                    'notified_count' => $sent,
                    'notify_error'   => $error ? mb_substr($error, 0, 500) : null,
                    'updated_at'     => now(),
                ]);
            } catch (\Throwable $e) {
                Log::warning('Pánico: no se pudo actualizar el estado de envío: ' . $e->getMessage());
            }
        }

        // Cuerpo mínimo e idéntico en todos los casos. El POS lo descarta.
        return response()->json(['ok' => true]);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Configuración (solo admin)
    // ─────────────────────────────────────────────────────────────────────────

    private function isAdmin(Request $request)
    {
        $u = $request->user();
        if (! $u) return false;
        $role = strtolower((string) ($u->role ?? ''));
        return in_array($role, ['admin', 'superadmin', 'owner'], true);
    }

    public function showConfig(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        $cfg = PanicButton::config($tid);
        $co = $this->company($tid);

        return response()->json([
            'enabled'        => (bool) $cfg['enabled_flag'],
            'active'         => (bool) $cfg['enabled'],   // encendido Y con contactos
            'shortcut'       => $cfg['shortcut'],
            'hold'           => (bool) $cfg['hold'],
            'hold_seconds'   => $cfg['hold_seconds'],
            'contacts'       => $cfg['contacts'],
            'max_contacts'   => PanicButton::MAX_CONTACTS,
            'default_shortcut' => PanicButton::DEFAULT_SHORTCUT,
            'store'          => $this->storeName($co),
            'location'       => $co ? (string) ($co->direccion ?? '') : '',
            // Honestidad sobre los canales: la UI lo muestra tal cual.
            'channels'       => [
                'email'    => ['status' => 'real',      'note' => 'El servidor envía el correo automáticamente.'],
                'whatsapp' => ['status' => 'preparado', 'note' => 'El sistema arma el enlace wa.me y el dueño lo manda en un tap. No hay proveedor de WhatsApp contratado; cuando se contrate, el envío se vuelve automático.'],
            ],
        ]);
    }

    public function updateConfig(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        // Validator manual: el 422 sale SIEMPRE en JSON y en español, aunque
        // el cliente no mande Accept: application/json (mismo criterio que
        // LoyaltyController@updateConfig).
        $v = Validator::make($request->all(), [
            'enabled'            => 'nullable|boolean',
            'hold'               => 'nullable|boolean',
            'shortcut'           => 'nullable|string|max:60',
            'contacts'           => 'nullable|array|max:' . PanicButton::MAX_CONTACTS,
            'contacts.*.name'    => 'nullable|string|max:120',
            'contacts.*.email'   => 'nullable|string|email|max:160',
            'contacts.*.phone'   => 'nullable|string|max:30',
        ], [
            'contacts.array'       => 'Los contactos deben venir como lista.',
            'contacts.max'         => 'Como máximo ' . PanicButton::MAX_CONTACTS . ' contactos de emergencia.',
            'contacts.*.email.email' => 'Revisa el correo de los contactos: hay uno que no es válido.',
            'contacts.*.name.max'  => 'El nombre del contacto es demasiado largo.',
            'shortcut.max'         => 'El atajo es demasiado largo.',
        ]);

        if ($v->fails()) {
            return response()->json([
                'message' => $v->errors()->first(),
                'errors'  => $v->errors()->toArray(),
            ], 422);
        }

        $current = PanicButton::config($tid);

        // Atajo: se normaliza y se exige al menos un modificador. Un atajo de
        // una sola tecla se pulsaría por accidente en plena venta y mandaría
        // una alerta falsa al dueño — justo lo que arruina la confianza en la
        // función.
        $shortcut = $current['shortcut'];
        if ($request->exists('shortcut')) {
            $raw = (string) $request->input('shortcut', '');
            if (trim($raw) === '') {
                $shortcut = PanicButton::DEFAULT_SHORTCUT;
            } else {
                $norm = PanicButton::normalizeShortcut($raw);
                if (! $norm) {
                    return response()->json([
                        'message' => 'El atajo debe combinar al menos un modificador (Ctrl, Alt, Shift) con otra tecla; por ejemplo ' . PanicButton::DEFAULT_SHORTCUT . '. Una sola tecla se pulsaría sin querer.',
                        'errors'  => ['shortcut' => ['Atajo no válido.']],
                    ], 422);
                }
                $shortcut = $norm;
            }
        }

        $contacts = $current['contacts'];
        if ($request->exists('contacts')) {
            $raw = $request->input('contacts');
            $contacts = is_array($raw) ? PanicButton::sanitizeContacts($raw) : [];
        }

        $enabled = $request->exists('enabled')
            ? (bool) filter_var($request->input('enabled'), FILTER_VALIDATE_BOOLEAN)
            : (bool) $current['enabled_flag'];

        // Encender sin contactos deja un botón que no avisa a nadie: se
        // rechaza en vez de guardarlo y aparentar que funciona.
        if ($enabled && count($contacts) === 0) {
            return response()->json([
                'message' => 'Agrega al menos un contacto de emergencia con correo válido antes de activar la alerta silenciosa. Sin contactos el botón no avisaría a nadie.',
                'errors'  => ['contacts' => ['Se necesita al menos un contacto con correo.']],
            ], 422);
        }

        $hold = $request->exists('hold')
            ? (bool) filter_var($request->input('hold'), FILTER_VALIDATE_BOOLEAN)
            : (bool) $current['hold'];

        GlobalSetting::set(PanicButton::settingKey($tid, 'enabled'), $enabled ? '1' : '0');
        GlobalSetting::set(PanicButton::settingKey($tid, 'hold'), $hold ? '1' : '0');
        GlobalSetting::set(PanicButton::settingKey($tid, 'shortcut'), $shortcut);
        GlobalSetting::set(PanicButton::settingKey($tid, 'contacts'), json_encode($contacts));

        return $this->showConfig($request);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Registro de alertas (solo admin) — la evidencia
    // ─────────────────────────────────────────────────────────────────────────

    public function alerts(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);
        if (! Schema::hasTable('panic_alerts')) {
            return response()->json(['items' => [], 'summary' => ['total' => 0, 'real' => 0, 'test' => 0]]);
        }

        $limit = max(1, min(200, (int) $request->query('limit', 50)));
        $rows = $this->scoped()->orderByDesc('id')->limit($limit)->get();

        $co = $this->company($tid);
        $store = $this->storeName($co);

        $items = [];
        $real = 0; $test = 0;
        foreach ($rows as $r) {
            $isTest = ($r->kind ?? 'real') === 'test';
            $isTest ? $test++ : $real++;

            $contacts = [];
            if (! empty($r->contacts_json)) {
                $dec = json_decode((string) $r->contacts_json, true);
                if (is_array($dec)) $contacts = $dec;
            }

            $msg = PanicButton::message([
                'is_test'  => $isTest,
                'store'    => $store,
                'user'     => $r->user_name ?? 'Usuario',
                'when'     => $r->created_at ? date('d/m/Y H:i', strtotime((string) $r->created_at)) : '',
                'terminal' => $r->terminal ?? '',
                'location' => $r->location ?? '',
            ]);

            $items[] = [
                'id'             => (int) $r->id,
                'kind'           => $isTest ? 'test' : 'real',
                'user_name'      => $r->user_name ?? 'Usuario',
                'terminal'       => $r->terminal,
                'location'       => $r->location,
                'trigger'        => $r->trigger,
                'trigger_label'  => PanicButton::triggerLabel($r->trigger ?? null, $r->shortcut ?? null),
                'shortcut'       => $r->shortcut,
                'created_at'     => $r->created_at,
                'notified_email' => (bool) $r->notified_email,
                'notified_count' => (int) $r->notified_count,
                'notify_error'   => $r->notify_error,
                'contacts'       => array_map(function ($c) {
                    return ['name' => $c['name'] ?? '', 'email' => $c['email'] ?? ''];
                }, $contacts),
                // Enlaces wa.me listos para abrir: NO se envió nada por
                // WhatsApp, el dueño los manda en un tap si quiere.
                'wa_links'       => PanicButton::waLinks($contacts, $msg),
            ];
        }

        return response()->json([
            'items'   => $items,
            'summary' => ['total' => count($items), 'real' => $real, 'test' => $test],
        ]);
    }
}
