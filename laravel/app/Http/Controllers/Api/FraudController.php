<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\FraudScanner;
use App\Support\FraudWatch;
use App\Support\GlobalSetting;
use App\Support\PanicButton;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Validator;

/**
 * FraudController — alertas antifraude (plan MICRO). TODO es solo-admin: la
 * bandeja dice quién anuló y quién descontó, así que no la puede ver el cajero
 * del que habla.
 *
 * Contrato:
 *   GET   /fraud/alerts        → bandeja + resumen (escanea de paso, sin avisar)
 *   POST  /fraud/alerts/review → marca revisadas ({ids:[…]} o {all:true})
 *   GET   /fraud/config        → configuración completa
 *   PUT   /fraud/config        → guarda interruptor, eventos, umbrales, destinatarios
 *   POST  /fraud/scan          → fuerza un escaneo con envío (lo usa el cron/prueba)
 *
 * El scope de tenant es estricto (patrón RechargeController): sin tenant las
 * consultas no devuelven NADA en vez de devolver todo.
 */
class FraudController extends Controller
{
    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    /** Consulta ya acotada al tenant; sin tenant no devuelve NADA. */
    private function scoped()
    {
        $tid = $this->tenantId();
        $q = DB::table('fraud_alerts');
        return $tid === null ? $q->whereRaw('1 = 0') : $q->where('company_id', $tid);
    }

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
    // Bandeja
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Bandeja de alertas. Escanea de paso PERO sin enviar correo: abrir la
     * pantalla no puede disparar avisos, y así el dueño ve lo último aunque el
     * cron no esté corriendo en esta instancia.
     */
    public function alerts(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);
        if (! Schema::hasTable('fraud_alerts')) {
            return response()->json([
                'items' => [], 'summary' => ['total' => 0, 'unreviewed' => 0, 'week' => 0, 'sent_today' => 0],
                'by_event' => [], 'available' => false,
            ]);
        }

        // notify=false: refrescar la bandeja nunca manda correo.
        try {
            FraudScanner::scan($tid, false);
        } catch (\Throwable $e) {
            // Un fallo de escaneo no puede dejar sin bandeja al dueño.
        }

        $limit = max(1, min(200, (int) $request->query('limit', 60)));
        $event = trim((string) $request->query('event', ''));

        $q = $this->scoped()->orderByDesc('occurred_at')->orderByDesc('id');
        if ($event !== '' && in_array($event, FraudWatch::eventKeys(), true)) {
            $q->where('event', $event);
        }
        $rows = $q->limit($limit)->get();

        $cfg = FraudWatch::config($tid);
        $contacts = $cfg['contacts'];
        $store = $this->storeName($this->company($tid));

        $items = [];
        foreach ($rows as $r) {
            $items[] = [
                'id'           => (int) $r->id,
                'event'        => $r->event,
                'event_label'  => FraudWatch::eventLabel($r->event),
                'icon'         => FraudWatch::eventIcon($r->event),
                'severity'     => $r->severity,
                'user_name'    => $r->user_name,
                'amount'       => (float) $r->amount,
                'percent'      => $r->percent !== null ? (float) $r->percent : null,
                'reference'    => $r->reference,
                'entity_type'  => $r->entity_type,
                'entity_id'    => $r->entity_id !== null ? (int) $r->entity_id : null,
                'message'      => $r->message,
                'detail'       => $r->detail,
                'occurred_at'  => $r->occurred_at,
                'notified'     => (bool) $r->notified,
                'notify_error' => $r->notify_error,
                'reviewed'     => (bool) $r->reviewed,
                'reviewed_at'  => $r->reviewed_at,
                // Enlaces wa.me listos: NO se envió nada por WhatsApp. Mismo
                // patrón honesto que el botón de pánico.
                'wa_links'     => FraudWatch::waLinks($contacts, '⚠️ ' . $store . ': ' . $r->message),
            ];
        }

        $digest = FraudWatch::digestState($tid);
        $sentToday = ($digest['sent_date'] ?? null) === now()->toDateString()
            ? (int) $digest['sent_today'] : 0;

        $byEvent = [];
        try {
            foreach ($this->scoped()->groupBy('event')->get(['event', DB::raw('COUNT(*) as n')]) as $g) {
                $byEvent[] = [
                    'event' => $g->event,
                    'label' => FraudWatch::eventLabel($g->event),
                    'icon'  => FraudWatch::eventIcon($g->event),
                    'count' => (int) $g->n,
                ];
            }
        } catch (\Throwable $e) {
            $byEvent = [];
        }

        return response()->json([
            'items'    => $items,
            'by_event' => $byEvent,
            'summary'  => [
                'total'      => (int) $this->scoped()->count(),
                'unreviewed' => (int) $this->scoped()->where('reviewed', false)->count(),
                'week'       => (int) $this->scoped()->where('occurred_at', '>=', now()->subDays(7))->count(),
                'sent_today' => $sentToday,
                'daily_cap'  => FraudWatch::DAILY_CAP,
            ],
            'available' => true,
        ]);
    }

    /** Marca alertas como revisadas: {ids:[…]} o {all:true}. */
    public function review(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);
        if (! Schema::hasTable('fraud_alerts')) {
            return response()->json(['message' => 'No disponible.'], 422);
        }

        $q = $this->scoped()->where('reviewed', false);

        if (filter_var($request->input('all', false), FILTER_VALIDATE_BOOLEAN)) {
            // «Marcar todo revisado» respeta el filtro por tipo que el dueño
            // tenga puesto: no puede tragarse alertas que no está mirando.
            $event = trim((string) $request->input('event', ''));
            if ($event !== '' && in_array($event, FraudWatch::eventKeys(), true)) {
                $q->where('event', $event);
            }
        } else {
            $ids = $request->input('ids', []);
            if (! is_array($ids) || ! $ids) {
                return response()->json(['message' => 'Indica qué alertas marcar como revisadas.'], 422);
            }
            $ids = array_slice(array_filter(array_map('intval', $ids)), 0, 500);
            if (! $ids) return response()->json(['message' => 'Identificadores no válidos.'], 422);
            $q->whereIn('id', $ids);
        }

        $n = $q->update([
            'reviewed'    => true,
            'reviewed_at' => now(),
            'reviewed_by' => $request->user() ? ($request->user()->id ?? null) : null,
            'updated_at'  => now(),
        ]);

        return response()->json(['ok' => true, 'reviewed' => (int) $n]);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Configuración
    // ─────────────────────────────────────────────────────────────────────────

    public function showConfig(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        $cfg = FraudWatch::config($tid);

        return response()->json([
            'enabled'        => (bool) $cfg['enabled_flag'],
            'active'         => (bool) $cfg['enabled'],   // encendido Y con destinatarios
            'events'         => FraudWatch::eventCatalog($cfg['events']),
            'thresholds'     => $cfg['thresholds'],
            'contacts'       => $cfg['contacts'],
            'max_contacts'   => FraudWatch::MAX_CONTACTS,
            'defaults'       => FraudWatch::THRESHOLDS,
            'store'          => $this->storeName($this->company($tid)),
            // Cómo se controla el ruido: la UI lo explica con estos números.
            'noise'          => [
                'digest_minutes' => FraudWatch::DIGEST_MINUTES,
                'daily_cap'      => FraudWatch::DAILY_CAP,
            ],
            // Honestidad sobre los canales, igual que el botón de pánico.
            'channels'       => [
                'email'    => ['status' => 'real',      'note' => 'El servidor envía el correo automáticamente.'],
                'whatsapp' => ['status' => 'preparado', 'note' => 'El sistema arma el enlace wa.me y lo mandas en un tap. No hay proveedor de WhatsApp contratado; cuando se contrate, el envío se vuelve automático.'],
            ],
        ]);
    }

    public function updateConfig(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        // Validator manual: el 422 sale SIEMPRE en JSON y en español, aunque
        // el cliente no mande Accept: application/json (mismo criterio que
        // PanicController@updateConfig).
        $v = Validator::make($request->all(), [
            'enabled'          => 'nullable|boolean',
            'events'           => 'nullable|array',
            'thresholds'       => 'nullable|array',
            'contacts'         => 'nullable|array|max:' . FraudWatch::MAX_CONTACTS,
            'contacts.*.name'  => 'nullable|string|max:120',
            'contacts.*.email' => 'nullable|string|email|max:160',
            'contacts.*.phone' => 'nullable|string|max:30',
        ], [
            'contacts.array'         => 'Los destinatarios deben venir como lista.',
            'contacts.max'           => 'Como máximo ' . FraudWatch::MAX_CONTACTS . ' destinatarios.',
            'contacts.*.email.email' => 'Revisa el correo de los destinatarios: hay uno que no es válido.',
            'events.array'           => 'Los eventos deben venir como lista.',
            'thresholds.array'       => 'Los umbrales deben venir como lista.',
        ]);

        if ($v->fails()) {
            return response()->json([
                'message' => $v->errors()->first(),
                'errors'  => $v->errors()->toArray(),
            ], 422);
        }

        $current = FraudWatch::config($tid);

        $contacts = $current['contacts'];
        if ($request->exists('contacts')) {
            $raw = $request->input('contacts');
            $contacts = is_array($raw) ? PanicButton::sanitizeContacts($raw) : [];
        }

        $enabled = $request->exists('enabled')
            ? (bool) filter_var($request->input('enabled'), FILTER_VALIDATE_BOOLEAN)
            : (bool) $current['enabled_flag'];

        // Encender sin destinatarios deja un módulo que no avisa a nadie: se
        // rechaza en vez de guardarlo y aparentar que funciona. Misma regla
        // que el botón de pánico.
        if ($enabled && count($contacts) === 0) {
            return response()->json([
                'message' => 'Agrega al menos un destinatario con correo válido antes de activar las alertas. Sin destinatarios no se avisaría a nadie.',
                'errors'  => ['contacts' => ['Se necesita al menos un destinatario con correo.']],
            ], 422);
        }

        $events = $request->exists('events')
            ? FraudWatch::sanitizeEvents($request->input('events'))
            : $current['events'];

        // Encender el módulo sin ningún evento marcado es lo mismo que tenerlo
        // apagado, pero con la falsa sensación de estar vigilando.
        if ($enabled && count(array_filter($events)) === 0) {
            return response()->json([
                'message' => 'Marca al menos un evento que quieras vigilar. Con todos apagados no habría nada que avisar.',
                'errors'  => ['events' => ['Se necesita al menos un evento activo.']],
            ], 422);
        }

        $thresholds = $request->exists('thresholds')
            ? FraudWatch::sanitizeThresholds($request->input('thresholds'), $current['thresholds'])
            : $current['thresholds'];

        GlobalSetting::set(FraudWatch::settingKey($tid, 'enabled'), $enabled ? '1' : '0');
        GlobalSetting::set(FraudWatch::settingKey($tid, 'events'), json_encode($events));
        GlobalSetting::set(FraudWatch::settingKey($tid, 'thresholds'), json_encode($thresholds));
        GlobalSetting::set(FraudWatch::settingKey($tid, 'contacts'), json_encode($contacts));

        // Al ENCENDER por primera vez se siembra el marcador para que el
        // módulo no dispare un correo con el histórico entero de la botica.
        if ($enabled) {
            try {
                FraudScanner::scan($tid, false);
            } catch (\Throwable $e) {
                // sembrar es best-effort: el cron lo hará igual
            }
        }

        return $this->showConfig($request);
    }

    /**
     * Escaneo forzado CON envío. Lo usa el cron y el botón «revisar ahora».
     * Respeta los mismos frenos anti-ruido: si el último correo salió hace
     * menos de la ventana de agrupación, no manda otro.
     */
    public function scan(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        try {
            $res = FraudScanner::scan($tid, true);
        } catch (\Throwable $e) {
            return response()->json(['message' => 'No se pudo completar el escaneo: ' . $e->getMessage()], 500);
        }

        return response()->json([
            'ok'       => true,
            'detected' => (int) ($res['detected'] ?? 0),
            'notified' => (int) ($res['notified'] ?? 0),
            'seeded'   => (bool) ($res['seeded'] ?? false),
            'skipped'  => $res['skipped'] ?? null,
        ]);
    }
}
