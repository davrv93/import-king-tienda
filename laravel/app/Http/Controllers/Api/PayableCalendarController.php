<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\GlobalSetting;
use App\Support\PanicButton;
use App\Support\PayableAlertScanner;
use App\Support\PayableWatch;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Validator;

/**
 * PayableCalendarController — lo que el calendario de CUENTAS POR PAGAR de la
 * versión completa necesita ADEMÁS de lo que ya existe.
 *
 * Deliberadamente NO reimplementa el calendario. Los compromisos, el acumulado
 * por semana, la caja proyectada y el aviso de «del 15 no alcanza» ya los
 * devuelve GET /finanzas/calendario (FinanceController), y la vista completa
 * consume ESE endpoint tal cual. Acá viven solo las tres piezas que faltaban:
 *
 *   PUT  /payables/{id}/fecha-pago     agendar/reprogramar una cuenta por pagar
 *   GET  /payables/alertas             configuración + bitácora de lo avisado
 *   PUT  /payables/alertas             guarda anticipación, destinatarios, interruptor
 *   POST /payables/alertas/prueba      manda el correo AHORA, con datos reales
 *
 * El día de pago de las líneas FIJAS del presupuesto ya se asigna con
 * PUT /finanzas/lineas/{id}/dia-pago; la vista usa ese, no uno nuevo.
 *
 * El scope de tenant es estricto (patrón FraudController): sin tenant no se
 * devuelve NADA, en vez de devolver todo.
 */
class PayableCalendarController extends Controller
{
    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    private function storeName($tid): string
    {
        if (! $tid || ! Schema::hasTable('companies')) return 'tu negocio';
        $co = DB::table('companies')->where('id', $tid)->first();
        if (! $co) return 'tu negocio';
        return trim((string) ($co->nombre_comercial ?? $co->razon_social ?? 'tu negocio')) ?: 'tu negocio';
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Agendar
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * PUT /payables/{id}/fecha-pago   { "fecha": "2026-09-05" | null }
     *
     * Fija o cambia el vencimiento de una cuenta por pagar. Es lo que hace el
     * arrastre en el calendario y el «agendar» de la lista de sin fecha.
     *
     * `fecha: null` la devuelve a «sin fecha»: hay cuentas que efectivamente no
     * tienen vencimiento pactado y forzarles uno sería inventar el dato.
     *
     * Reprogramar tiene una consecuencia buscada en las alertas: la fecha forma
     * parte de la clave del aviso, así que un pago movido vuelve a avisarse con
     * su fecha nueva en lugar de quedarse callado.
     */
    public function setDueDate(Request $request, $id)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);
        if (! Schema::hasTable('accounts_payable')) {
            return response()->json(['message' => 'Cuentas por pagar no disponible en esta instancia.'], 503);
        }

        $q = DB::table('accounts_payable')->where('id', (int) $id);
        if (Schema::hasColumn('accounts_payable', 'company_id')) {
            $q->where('company_id', $tid);
        }
        $ap = $q->first();
        if (! $ap) return response()->json(['message' => 'La cuenta por pagar no existe.'], 404);

        $raw = $request->input('fecha');
        if ($raw === null || $raw === '') {
            $fecha = null;
        } else {
            $fecha = substr(trim((string) $raw), 0, 10);
            if (! preg_match('/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/', $fecha)
                || date('Y-m-d', strtotime($fecha)) !== $fecha) {
                return response()->json(['message' => 'La fecha de pago debe ser una fecha real (AAAA-MM-DD).'], 422);
            }
        }

        // Una cuenta ya pagada no se reprograma: la fecha de un pago hecho es
        // parte del historial, no una casilla del calendario.
        if ((string) $ap->status === 'pagado') {
            return response()->json(['message' => 'Esta cuenta ya está pagada: su fecha no se reprograma.'], 422);
        }

        DB::table('accounts_payable')->where('id', $ap->id)->update([
            'due_date'   => $fecha,
            'updated_at' => now(),
        ]);

        return response()->json([
            'id'       => (int) $ap->id,
            'due_date' => $fecha,
            'saldo'    => round((float) $ap->amount - (float) $ap->paid_amount, 2),
        ]);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Alertas
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * GET /payables/alertas — configuración vigente + lo último avisado.
     *
     * Escanea de paso PERO sin enviar correo: abrir la pantalla nunca puede
     * disparar un aviso, y así el dueño ve el estado real aunque el cron no
     * esté corriendo en esta instancia (que es el caso en demos y en prod
     * congelado, donde el programa [scheduler] está detenido a propósito).
     */
    public function showAlertas(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        $cfg = PayableWatch::config($tid);

        if (Schema::hasTable('payable_alerts')) {
            try {
                PayableAlertScanner::scan($tid, false); // notify=false
            } catch (\Throwable $e) {
                // Un fallo de escaneo no puede dejar sin pantalla al dueño.
            }
        }

        $recientes = [];
        $enviadosHoy = 0;
        if (Schema::hasTable('payable_alerts')) {
            $rows = DB::table('payable_alerts')
                ->where('company_id', $tid)
                ->orderByDesc('id')
                ->limit((int) max(1, min(100, (int) $request->query('limit', 30))))
                ->get();
            foreach ($rows as $r) {
                $recientes[] = [
                    'id'           => (int) $r->id,
                    'tipo'         => $r->tipo,
                    'stage'        => $r->stage,
                    'ref_id'       => $r->ref_id !== null ? (int) $r->ref_id : null,
                    'etiqueta'     => $r->etiqueta,
                    'detalle'      => $r->detalle,
                    'monto'        => (float) $r->monto,
                    'due_date'     => $r->due_date ? substr((string) $r->due_date, 0, 10) : null,
                    'notified'     => (bool) $r->notified,
                    'notified_at'  => $r->notified_at,
                    'notify_error' => $r->notify_error,
                    'created_at'   => $r->created_at,
                ];
            }
        }

        $digest = PayableWatch::digestState($tid);
        if (($digest['sent_date'] ?? null) === now()->toDateString()) {
            $enviadosHoy = (int) $digest['sent_today'];
        }

        $cursor = PayableWatch::cursor($tid);
        $sinFecha = PayableAlertScanner::sinFecha((int) $tid);

        // Los compromisos que HOY caen dentro de la ventana: la pantalla los
        // muestra como «esto es lo que se avisaría», sin prometer más.
        $ventana = [];
        try {
            $ventana = PayableAlertScanner::compromisos((int) $tid, (int) $cfg['days']);
        } catch (\Throwable $e) {
            $ventana = [];
        }

        return response()->json([
            'enabled'      => (bool) $cfg['enabled_flag'],
            'active'       => (bool) $cfg['enabled'],   // encendido Y con destinatarios
            'days'         => (int) $cfg['days'],
            'contacts'     => $cfg['contacts'],
            'max_contacts' => PayableWatch::MAX_CONTACTS,
            'defaults'     => [
                'days'     => PayableWatch::DEFAULT_DAYS,
                'min_days' => PayableWatch::MIN_DAYS,
                'max_days' => PayableWatch::MAX_DAYS,
            ],
            'store'        => $this->storeName($tid),
            'seeded_on'    => $cursor['seeded_on'],
            'ventana'      => $ventana,
            'ventana_total' => round(array_sum(array_column($ventana, 'monto')), 2),
            'sin_fecha'    => $sinFecha,
            'recientes'    => $recientes,
            'sent_today'   => $enviadosHoy,
            // Cómo se controla el ruido: la UI lo explica con estos números.
            'noise'        => [
                'min_hours'  => PayableWatch::MIN_HOURS,
                'daily_cap'  => PayableWatch::DAILY_CAP,
                'once_per'   => 'compromiso + fecha + etapa',
            ],
            // Honestidad sobre los canales, igual que pánico y antifraude.
            'channels'     => [
                'email'    => ['status' => 'real',      'note' => 'El servidor envía el correo automáticamente una vez al día.'],
                'whatsapp' => ['status' => 'preparado', 'note' => 'El sistema arma el enlace wa.me y lo mandas en un tap. No hay proveedor de WhatsApp contratado; cuando se contrate, el envío se vuelve automático.'],
            ],
            'available'    => Schema::hasTable('payable_alerts'),
        ]);
    }

    /**
     * PUT /payables/alertas — guarda interruptor, anticipación y destinatarios.
     */
    public function updateAlertas(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        // Validator manual: el 422 sale SIEMPRE en JSON y en español, aunque el
        // cliente no mande Accept: application/json (mismo criterio que
        // FraudController@updateConfig).
        $v = Validator::make($request->all(), [
            'enabled'          => 'nullable|boolean',
            'days'             => 'nullable|integer|min:' . PayableWatch::MIN_DAYS . '|max:' . PayableWatch::MAX_DAYS,
            'contacts'         => 'nullable|array|max:' . PayableWatch::MAX_CONTACTS,
            'contacts.*.name'  => 'nullable|string|max:120',
            'contacts.*.email' => 'nullable|string|email|max:160',
            'contacts.*.phone' => 'nullable|string|max:30',
        ], [
            'days.integer'           => 'La anticipación se mide en días enteros.',
            'days.min'               => 'La anticipación mínima es de ' . PayableWatch::MIN_DAYS . ' día.',
            'days.max'               => 'La anticipación máxima es de ' . PayableWatch::MAX_DAYS . ' días.',
            'contacts.array'         => 'Los destinatarios deben venir como lista.',
            'contacts.max'           => 'Como máximo ' . PayableWatch::MAX_CONTACTS . ' destinatarios.',
            'contacts.*.email.email' => 'Revisa el correo de los destinatarios: hay uno que no es válido.',
        ]);

        if ($v->fails()) {
            return response()->json([
                'message' => $v->errors()->first(),
                'errors'  => $v->errors()->toArray(),
            ], 422);
        }

        $actual = PayableWatch::config($tid);

        $contacts = $actual['contacts'];
        if ($request->has('contacts')) {
            $contacts = PanicButton::sanitizeContacts((array) $request->input('contacts', []));
            GlobalSetting::set(PayableWatch::settingKey($tid, 'contacts'), json_encode($contacts));
        }

        if ($request->has('days')) {
            GlobalSetting::set(
                PayableWatch::settingKey($tid, 'days'),
                (string) PayableWatch::sanitizeDays($request->input('days'))
            );
        }

        if ($request->has('enabled')) {
            $on = (bool) filter_var($request->input('enabled'), FILTER_VALIDATE_BOOLEAN);
            GlobalSetting::set(PayableWatch::settingKey($tid, 'enabled'), $on ? '1' : '0');

            // APAGAR limpia la siembra. Así, si el dueño lo vuelve a encender
            // meses después, la próxima pasada siembra de nuevo con el estado
            // de ESE día y no le llega de golpe todo lo que se acumuló
            // mientras estuvo apagado.
            if (! $on) {
                PayableWatch::saveCursor($tid, null);
            }
        }

        $nuevo = PayableWatch::config($tid);

        // Encender no manda nada todavía: la primera pasada del cron siembra
        // los marcadores del histórico y recién la siguiente avisa. Se dice acá
        // para que la UI no prometa un correo que no va a llegar hoy.
        $aviso = null;
        if ($nuevo['enabled_flag'] && ! $actual['enabled_flag']) {
            $aviso = 'Aviso encendido. Lo que ya está vencido o dentro de la ventana NO se avisa: '
                . 'se marca como histórico en la primera pasada. Los avisos empiezan con el próximo vencimiento que entre a los '
                . $nuevo['days'] . ' días.';
        } elseif ($nuevo['enabled_flag'] && ! $nuevo['enabled']) {
            $aviso = 'El aviso está encendido pero no hay destinatarios: no se enviará ningún correo hasta que agregues uno.';
        }

        return response()->json([
            'ok'       => true,
            'enabled'  => (bool) $nuevo['enabled_flag'],
            'active'   => (bool) $nuevo['enabled'],
            'days'     => (int) $nuevo['days'],
            'contacts' => $contacts,
            'message'  => $aviso,
        ]);
    }

    /**
     * POST /payables/alertas/prueba — manda el correo AHORA.
     *
     * Usa los compromisos REALES de la ventana; si no hay ninguno, el correo va
     * vacío y lo dice. No se fabrica una factura de ejemplo para que la prueba
     * se vea bonita. No toca marcadores ni contadores: probar no consume el
     * tope diario ni marca nada como avisado.
     */
    public function probarAlerta(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        $cfg = PayableWatch::config($tid);
        $res = PayableAlertScanner::enviarPrueba((int) $tid, $cfg);

        return response()->json($res, $res['ok'] ? 200 : 422);
    }
}
