<?php

namespace App\Support;

/**
 * PayableWatch — reglas del aviso de vencimiento de CUENTAS POR PAGAR.
 *
 * Qué resuelve: el calendario de pagos ya decía qué se paga y qué día
 * (GET /finanzas/calendario). Pero un calendario solo sirve si alguien lo
 * mira, y el dueño no lo mira: se entera del vencimiento cuando el proveedor
 * llama. Esto le avisa ANTES, por correo, con la lista de la semana.
 *
 * ÁMBITO: es la pieza de la versión COMPLETA. El plan micro ya tiene su propio
 * calendario financiero (MicroFinanzasView) y este módulo no lo toca; el
 * backend es común porque los compromisos salen de las mismas dos tablas.
 *
 * Configuración por empresa en system_settings, mismo patrón que PanicButton y
 * FraudWatch (la tabla es global y el company_id vive en la clave):
 *   payables.c{companyId}.enabled   → '1' | '0'      (de fábrica: APAGADO)
 *   payables.c{companyId}.days      → días de anticipación, 1..30 (default 3)
 *   payables.c{companyId}.contacts  → JSON [{name,email,phone}, …] máx. 3
 *   payables.c{companyId}.cursor    → JSON {seeded_on: 'YYYY-MM-DD'}
 *   payables.c{companyId}.digest    → JSON {last_sent_at, sent_date, sent_today}
 *
 * CANALES — sin adornos, igual que los otros dos módulos de aviso:
 *   · CORREO: envío REAL por el SMTP ya configurado del sistema.
 *   · WHATSAPP: NO hay proveedor contratado. Se ARMA el texto y el enlace
 *     wa.me para que el dueño lo mande en un tap. No se simula un envío.
 */
class PayableWatch
{
    /** El módulo arranca APAGADO: avisar sin que lo pidan es ruido. */
    public const DEFAULT_ENABLED = false;

    /**
     * Días de anticipación de fábrica.
     *
     * 3 no es un número redondo elegido al azar: es el plazo mínimo para que
     * una transferencia interbancaria en Perú llegue a tiempo si el
     * vencimiento cae un lunes. Menos que eso avisa cuando ya no se puede
     * hacer nada; mucho más convierte el aviso en un recordatorio que se
     * ignora porque «todavía falta».
     */
    public const DEFAULT_DAYS = 3;
    public const MIN_DAYS = 1;
    public const MAX_DAYS = 30;

    /** Máximo de destinatarios. */
    public const MAX_CONTACTS = 3;

    /**
     * ANTI-RUIDO — los cuatro frenos, en orden de actuación.
     *
     * La regla del módulo es una sola: NUNCA sale un correo por compromiso.
     *   1. AGRUPACIÓN: todo lo que entra a la ventana sale en UN correo
     *      («esta semana pagas S/ 4,703 en 6 compromisos»).
     *   2. UNA VEZ POR COMPROMISO: `payable_alerts.source_key` es único. Un
     *      vencimiento avisa una vez cuando entra a la ventana y, a lo sumo,
     *      una segunda cuando efectivamente vence sin haberse pagado. Reprogramar
     *      la fecha sí vuelve a avisar: la fecha es parte de la clave.
     *   3. ESPACIADO: no sale un segundo correo antes de MIN_HOURS horas.
     *   4. TOPE DIARIO: pase lo que pase, DAILY_CAP correos al día. Lo que
     *      queda fuera se REGISTRA igual y se ve en el calendario.
     */
    public const MIN_HOURS = 12;
    public const DAILY_CAP = 2;

    /** Cuántos compromisos se detallan en el correo antes de resumir el resto. */
    public const DIGEST_MAX_DETAIL = 8;

    /** Etapas del aviso. Cada compromiso pasa por cada una como máximo una vez. */
    public const STAGES = ['proximo', 'vencido'];

    /** Clave de system_settings de ESTA empresa. */
    public static function settingKey(int $companyId, string $key): string
    {
        return "payables.c{$companyId}.{$key}";
    }

    /** Días de anticipación vigentes, acotados al rango permitido. */
    public static function days(?int $companyId): int
    {
        if (! $companyId) {
            return self::DEFAULT_DAYS;
        }
        $raw = GlobalSetting::get(self::settingKey($companyId, 'days'));
        return self::sanitizeDays($raw);
    }

    /** Normaliza los días de anticipación. Basura o vacío → el default. */
    public static function sanitizeDays($raw): int
    {
        if ($raw === null || $raw === '' || ! is_numeric($raw)) {
            return self::DEFAULT_DAYS;
        }
        return (int) max(self::MIN_DAYS, min(self::MAX_DAYS, (int) $raw));
    }

    /** Destinatarios saneados. Reusa la regla de PanicButton: sin correo válido no entra. */
    public static function contacts(?int $companyId): array
    {
        if (! $companyId) {
            return [];
        }
        $raw = GlobalSetting::get(self::settingKey($companyId, 'contacts'));
        if (! $raw) {
            return [];
        }
        $dec = json_decode((string) $raw, true);
        return is_array($dec) ? PanicButton::sanitizeContacts($dec) : [];
    }

    /** Configuración vigente de la empresa. */
    public static function config(?int $companyId): array
    {
        $contacts = self::contacts($companyId);

        $enabled = self::DEFAULT_ENABLED;
        if ($companyId) {
            $flag = GlobalSetting::get(self::settingKey($companyId, 'enabled'));
            if ($flag !== null && $flag !== '') {
                $enabled = (bool) filter_var($flag, FILTER_VALIDATE_BOOLEAN);
            }
        }

        // Regla dura, igual que el botón de pánico y el antifraude: sin
        // destinatarios el módulo NO se considera activo. Un aviso que no
        // llega a nadie es peor que ninguno, porque da falsa tranquilidad.
        return [
            'enabled'      => $enabled && count($contacts) > 0,
            'enabled_flag' => $enabled,
            'days'         => self::days($companyId),
            'contacts'     => $contacts,
        ];
    }

    /**
     * Marcador de la siembra anti-histórico.
     * → ['seeded_on' => 'YYYY-MM-DD'] o ['seeded_on' => null] si nunca se sembró.
     */
    public static function cursor(?int $companyId): array
    {
        $base = ['seeded_on' => null];
        if (! $companyId) {
            return $base;
        }
        $raw = GlobalSetting::get(self::settingKey($companyId, 'cursor'));
        if (! $raw) {
            return $base;
        }
        $dec = json_decode((string) $raw, true);
        if (! is_array($dec)) {
            return $base;
        }
        $on = $dec['seeded_on'] ?? null;
        return ['seeded_on' => is_string($on) && $on !== '' ? substr($on, 0, 10) : null];
    }

    public static function saveCursor(int $companyId, ?string $seededOn): void
    {
        GlobalSetting::set(
            self::settingKey($companyId, 'cursor'),
            json_encode(['seeded_on' => $seededOn])
        );
    }

    /** Estado del acumulador de correos del día (frenos 3 y 4). */
    public static function digestState(?int $companyId): array
    {
        $base = ['last_sent_at' => null, 'sent_date' => null, 'sent_today' => 0];
        if (! $companyId) {
            return $base;
        }
        $raw = GlobalSetting::get(self::settingKey($companyId, 'digest'));
        if (! $raw) {
            return $base;
        }
        $dec = json_decode((string) $raw, true);
        if (! is_array($dec)) {
            return $base;
        }
        return [
            'last_sent_at' => $dec['last_sent_at'] ?? null,
            'sent_date'    => $dec['sent_date'] ?? null,
            'sent_today'   => isset($dec['sent_today']) ? (int) $dec['sent_today'] : 0,
        ];
    }

    public static function saveDigestState(int $companyId, array $state): void
    {
        GlobalSetting::set(self::settingKey($companyId, 'digest'), json_encode([
            'last_sent_at' => $state['last_sent_at'] ?? null,
            'sent_date'    => $state['sent_date'] ?? null,
            'sent_today'   => (int) ($state['sent_today'] ?? 0),
        ]));
    }

    /** Clave única del aviso. La FECHA va dentro: reprogramar vuelve a avisar. */
    public static function sourceKey(string $tipo, $refId, ?string $fecha, string $stage): string
    {
        $prefix = $tipo === 'fijo' ? 'eb' : 'ap';
        return $prefix . '-' . (int) $refId . '|' . substr((string) $fecha, 0, 10) . '|' . $stage;
    }

    /**
     * «S/ 184» si es entero, «S/ 7.50» si no — y CON separador de miles.
     *
     * Es la única diferencia con LoyaltyCard::soles(), y está para eso: acá los
     * montos son deudas a proveedores, no vueltos de mostrador. «S/ 4703» se
     * lee mal de un vistazo en el asunto de un correo; «S/ 4,703» no.
     */
    public static function soles(float $v): string
    {
        $entero = abs($v - round($v)) < 0.005;
        return 'S/ ' . ($entero
            ? number_format(round($v), 0, '.', ',')
            : number_format($v, 2, '.', ','));
    }

    /** «en 3 días» · «mañana» · «HOY» · «vencida hace 2 días». */
    public static function cuando(int $dias): string
    {
        if ($dias < -1) return 'vencida hace ' . abs($dias) . ' días';
        if ($dias === -1) return 'venció ayer';
        if ($dias === 0) return 'vence HOY';
        if ($dias === 1) return 'vence mañana';
        return 'vence en ' . $dias . ' días';
    }

    /**
     * El texto de UNA línea del aviso: QUIÉN cobra · CUÁNTO · CUÁNDO.
     *   «Droguería Andina — S/ 1,240 vence en 3 días (05/09).»
     */
    public static function linea(array $c): string
    {
        $etiqueta = trim((string) ($c['etiqueta'] ?? 'Compromiso'));
        $monto = self::soles((float) ($c['monto'] ?? 0));
        $dias = (int) ($c['dias'] ?? 0);
        $fecha = (string) ($c['fecha'] ?? '');
        $dm = $fecha !== '' ? ' (' . date('d/m', strtotime($fecha)) . ')' : '';
        return $etiqueta . ' — ' . $monto . ' ' . self::cuando($dias) . $dm . '.';
    }

    /**
     * Titular del correo: la frase que el cliente pidió oír.
     *   «Esta semana pagas S/ 4,703 en 6 compromisos.»
     * Con vencidos de por medio el titular los antepone: son lo urgente.
     */
    public static function headline(float $total, int $n, int $vencidos, int $dias): string
    {
        if ($vencidos > 0 && $vencidos === $n) {
            return 'Tienes ' . $n . ' pago' . ($n === 1 ? '' : 's') . ' VENCIDO' . ($n === 1 ? '' : 'S')
                . ' por ' . self::soles($total) . '.';
        }
        $ventana = $dias <= 1 ? 'Mañana' : ($dias <= 7 ? 'Estos ' . $dias . ' días' : 'En los próximos ' . $dias . ' días');
        $frase = $ventana . ' pagas ' . self::soles($total) . ' en ' . $n . ' compromiso' . ($n === 1 ? '' : 's') . '.';
        if ($vencidos > 0) {
            $frase .= ' ' . $vencidos . ($vencidos === 1 ? ' ya está vencido.' : ' ya están vencidos.');
        }
        return $frase;
    }

    /** Asunto del correo. Se tiene que entender en la notificación push, sin abrir. */
    public static function mailSubject(string $storeName, float $total, int $n, int $vencidos): string
    {
        $store = trim($storeName) !== '' ? trim($storeName) : 'tu negocio';
        $ico = $vencidos > 0 ? '🔴' : '🗓️';
        if ($n === 1) {
            return $ico . ' ' . $store . ' · 1 pago por ' . self::soles($total);
        }
        return $ico . ' ' . $store . ' · ' . $n . ' pagos por ' . self::soles($total);
    }

    /**
     * Cuerpo HTML del aviso. Mismo lenguaje visual que los correos de pánico y
     * antifraude: sobrio, legible en el móvil del dueño, sin adjuntos.
     *
     * @param array $ctx    ['store', 'headline', 'dias', 'sin_fecha_n', 'sin_fecha_monto']
     * @param array $items  [['etiqueta','detalle','monto','fecha','dias','vencido'], …]
     */
    public static function mailHtml(array $ctx, array $items): string
    {
        $store = trim((string) ($ctx['store'] ?? 'tu negocio'));
        $headline = trim((string) ($ctx['headline'] ?? ''));
        $total = count($items);
        $shown = array_slice($items, 0, self::DIGEST_MAX_DETAIL);
        $rest = $total - count($shown);

        $filas = '';
        foreach ($shown as $c) {
            $vencido = ! empty($c['vencido']);
            $color = $vencido ? '#b3122e' : (((int) ($c['dias'] ?? 9)) <= 1 ? '#b45309' : '#0f766e');
            $detalle = trim((string) ($c['detalle'] ?? ''));
            $dias = (int) ($c['dias'] ?? 0);
            $fecha = (string) ($c['fecha'] ?? '');
            $sub = self::cuando($dias) . ($fecha !== '' ? ' · ' . date('d/m/Y', strtotime($fecha)) : '');
            if ($detalle !== '') {
                $sub .= ' · ' . $detalle;
            }
            $filas .= '<div style="padding-left:12px;border-left:3px solid ' . $color . ';margin-bottom:14px;">'
                . '<table style="width:100%;border-collapse:collapse;"><tr>'
                . '<td style="font-size:13.5px;font-weight:700;line-height:1.45;color:#0f172a;">'
                . e((string) ($c['etiqueta'] ?? 'Compromiso')) . '</td>'
                . '<td style="font-size:13.5px;font-weight:700;color:' . $color . ';text-align:right;white-space:nowrap;">'
                . e(self::soles((float) ($c['monto'] ?? 0))) . '</td>'
                . '</tr></table>'
                . '<div style="font-size:11.5px;color:#64748b;line-height:1.5;margin-top:3px;">' . e($sub) . '</div>'
                . '</div>';
        }

        if ($rest > 0) {
            $filas .= '<div style="font-size:12px;color:#64748b;padding:10px 12px;background:#f4f7fa;border-radius:9px;">'
                . 'Y ' . $rest . ' compromiso' . ($rest === 1 ? '' : 's') . ' más en el mismo lapso. '
                . 'Los ves completos en <b>Compras → Cuentas por pagar → Calendario</b>.'
                . '</div>';
        }

        // Lo que el sistema NO puede programar: se dice, no se rellena.
        $sinFecha = '';
        $sfN = (int) ($ctx['sin_fecha_n'] ?? 0);
        if ($sfN > 0) {
            $sinFecha = '<div style="margin-top:16px;padding:12px 14px;background:#fffbeb;border-radius:10px;">'
                . '<div style="font-size:10.5px;font-weight:bold;letter-spacing:.4px;color:#92400e;">SIN FECHA · NO ENTRAN AL AVISO</div>'
                . '<div style="font-size:12px;color:#78350f;line-height:1.55;margin-top:4px;">'
                . $sfN . ' cuenta' . ($sfN === 1 ? '' : 's') . ' por pagar ('
                . e(self::soles((float) ($ctx['sin_fecha_monto'] ?? 0))) . ') no tiene'
                . ($sfN === 1 ? '' : 'n') . ' fecha de vencimiento cargada. '
                . 'Mientras no la tenga' . ($sfN === 1 ? '' : 'n')
                . ', el sistema no puede avisar de ella' . ($sfN === 1 ? '' : 's')
                . '. El sistema no le inventa una: agéndala tú en el calendario.'
                . '</div></div>';
        }

        return '<div style="margin:0;padding:24px 12px;background:#f6f7f9;font-family:Arial,Helvetica,sans-serif;">'
            . '<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">'
            . '<div style="background:#0f172a;padding:18px 22px;">'
            . '<div style="font-size:11px;font-weight:bold;letter-spacing:1px;color:rgba(255,255,255,.7);">PJGFACTSALUD · CUENTAS POR PAGAR</div>'
            . '<div style="font-size:17px;font-weight:bold;color:#ffffff;margin-top:4px;line-height:1.35;">' . e($headline) . '</div>'
            . '<div style="font-size:11.5px;color:rgba(255,255,255,.8);margin-top:3px;">' . e($store) . '</div>'
            . '</div>'
            . '<div style="padding:20px 22px;">'
            . $filas
            . $sinFecha
            . '<p style="margin:16px 0 0;font-size:11.5px;color:#94a3b8;line-height:1.6;">'
            . 'Aviso automático del servidor, con ' . (int) ($ctx['dias'] ?? self::DEFAULT_DAYS)
            . ' día(s) de anticipación. Cada compromiso se avisa <b>una sola vez</b>; si reprogramas su fecha, vuelve a avisarse con la nueva. '
            . 'Puedes cambiar la anticipación, los destinatarios o apagar el aviso en <b>Cuentas por pagar → Calendario → Alertas</b>.'
            . '</p>'
            . '</div></div></div>';
    }

    /**
     * Enlaces wa.me listos — uno por destinatario con celular. NO se envía
     * nada: mismo patrón honesto que PanicButton/FraudWatch.
     */
    public static function waLinks(array $contacts, string $message): array
    {
        return PanicButton::waLinks($contacts, $message);
    }
}
