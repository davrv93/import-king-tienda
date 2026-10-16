<?php

namespace App\Support;

/**
 * FraudWatch — reglas de las alertas antifraude del plan MICRO.
 *
 * Qué resuelve: el dueño no vive en el local. Mientras no está, alguien puede
 * anular una venta cobrada, hacerse un descuento, sacar plata de la caja o
 * abrir el sistema a medianoche. Todo eso YA quedaba anotado en la auditoría
 * del sistema; lo que faltaba era que alguien lo mirara. Esto lo mira y avisa.
 *
 * REGLA DE ORO DEL MÓDULO: no se instrumenta ningún controlador. Las alertas
 * se DERIVAN de lo que ya se escribe (sale_audit_events, cash_audit_events,
 * sales, sale_items, product_lots). Por eso el módulo se puede apagar, borrar
 * o reescribir sin tocar el POS ni la caja, y por eso no puede romper una
 * venta: si el escaneo falla, la venta ya ocurrió y quedó registrada igual.
 *
 * Configuración por empresa en system_settings, mismo patrón que PanicButton
 * (la tabla es global y el company_id vive en la clave):
 *   fraud.c{companyId}.enabled     → '1' | '0'
 *   fraud.c{companyId}.events      → JSON {evento: bool}
 *   fraud.c{companyId}.thresholds  → JSON {discount_percent, min_sale_amount, …}
 *   fraud.c{companyId}.contacts    → JSON [{name,email,phone}, …] máx. 3
 *   fraud.c{companyId}.cursor      → JSON {sale_audit_id, cash_audit_id, sale_id}
 *   fraud.c{companyId}.digest      → JSON {last_sent_at, sent_date, sent_today}
 *
 * CANALES — igual que PanicButton, sin adornos:
 *   · CORREO: envío REAL por el SMTP ya configurado del sistema.
 *   · WHATSAPP: NO hay proveedor contratado. Se ARMA el texto y el enlace
 *     wa.me y el dueño lo manda en un tap. No se simula un envío que no ocurre.
 */
class FraudWatch
{
    /** El módulo arranca APAGADO: avisar sin que el dueño lo pida es ruido. */
    public const DEFAULT_ENABLED = false;

    /** Máximo de destinatarios. */
    public const MAX_CONTACTS = 3;

    /**
     * ANTI-RUIDO — los tres frenos, en orden de actuación.
     *
     * Un dueño que recibe 40 correos deja de leerlos y la función muere. Por
     * eso NUNCA sale un correo por alerta:
     *   1. VENTANA: las alertas de los últimos DIGEST_MINUTES se juntan en UN
     *      solo correo con todas adentro.
     *   2. TOPE DIARIO: pase lo que pase, no más de DAILY_CAP correos por día.
     *      Lo que queda fuera se REGISTRA igual y se ve en la bandeja: no se
     *      pierde nada, solo no suena el teléfono.
     *   3. IDEMPOTENCIA: cada alerta lleva un source_key único; un mismo hecho
     *      no puede alertar dos veces aunque el escaneo se repita.
     */
    public const DIGEST_MINUTES = 5;
    public const DAILY_CAP = 12;

    /** Cuántas alertas se detallan en el correo antes de resumir el resto. */
    public const DIGEST_MAX_DETAIL = 6;

    /**
     * Catálogo de eventos vigilados.
     *
     * `on` = si viene encendido de fábrica. La apertura de caja viene APAGADA
     * a propósito: pasa todos los días a la misma hora, así que avisarla por
     * defecto sería justo el ruido que mata la función. El dueño la enciende
     * si su caso lo amerita (p. ej. local que abre solo por las tardes).
     */
    public const EVENTS = [
        'anulacion' => [
            'label' => 'Anulación de comprobante',
            'icon' => '🚫', 'severity' => 'alta', 'on' => true,
            'hint' => 'Alguien dejó sin efecto una venta ya emitida.',
        ],
        'nota_credito' => [
            'label' => 'Nota de crédito',
            'icon' => '🧾', 'severity' => 'alta', 'on' => true,
            'hint' => 'Se devolvió total o parcialmente un comprobante.',
        ],
        'descuento' => [
            'label' => 'Descuento sobre el umbral',
            'icon' => '🏷️', 'severity' => 'alta', 'on' => true,
            'hint' => 'Se cobró por debajo del precio de lista más de lo permitido.',
        ],
        'retiro_efectivo' => [
            'label' => 'Retiro de efectivo',
            'icon' => '💸', 'severity' => 'media', 'on' => true,
            'hint' => 'Salió plata de la caja por retiro, gasto o depósito.',
        ],
        'venta_bajo_costo' => [
            'label' => 'Venta por debajo del costo',
            'icon' => '📦', 'severity' => 'media', 'on' => true,
            'hint' => 'Se vendió más barato que el costo del lote. Solo avisa cuando el costo del lote es confiable.',
        ],
        'fuera_horario' => [
            'label' => 'Movimiento fuera de horario',
            'icon' => '🌙', 'severity' => 'media', 'on' => true,
            'hint' => 'Se operó el sistema fuera del horario del local.',
        ],
        'devolucion' => [
            'label' => 'Devolución de venta',
            'icon' => '↩️', 'severity' => 'baja', 'on' => true,
            'hint' => 'El cliente devolvió mercadería y volvió al stock.',
        ],
        'apertura_caja' => [
            'label' => 'Apertura de caja',
            'icon' => '🔓', 'severity' => 'baja', 'on' => false,
            'hint' => 'Pasa todos los días: enciéndelo solo si en tu local NO es rutina.',
        ],
    ];

    /** Umbrales de fábrica. El 20 % de descuento lo pidió el cliente. */
    public const THRESHOLDS = [
        'discount_percent'  => 20,    // % sobre el precio de lista
        'min_sale_amount'   => 30,    // S/ — un descuento en una venta de S/ 5 no vale un correo
        'withdrawal_amount' => 200,   // S/ — retiro de efectivo que amerita aviso
        'below_cost_min'    => 1,     // S/ — pérdida mínima para avisar (evita ruido de centavos)
        'hours_from'        => '08:00',
        'hours_to'          => '22:00',
    ];

    /** Clave de system_settings de ESTA empresa. */
    public static function settingKey(int $companyId, string $key): string
    {
        return "fraud.c{$companyId}.{$key}";
    }

    /** Lista de claves de evento válidas. */
    public static function eventKeys(): array
    {
        return array_keys(self::EVENTS);
    }

    public static function eventLabel(?string $key): string
    {
        return self::EVENTS[$key]['label'] ?? 'Evento';
    }

    public static function eventIcon(?string $key): string
    {
        return self::EVENTS[$key]['icon'] ?? '⚠️';
    }

    public static function eventSeverity(?string $key): string
    {
        return self::EVENTS[$key]['severity'] ?? 'media';
    }

    /** Catálogo listo para la UI, con el estado encendido/apagado actual. */
    public static function eventCatalog(array $enabled): array
    {
        $out = [];
        foreach (self::EVENTS as $key => $meta) {
            $out[] = [
                'key'      => $key,
                'label'    => $meta['label'],
                'icon'     => $meta['icon'],
                'severity' => $meta['severity'],
                'hint'     => $meta['hint'],
                'enabled'  => (bool) ($enabled[$key] ?? $meta['on']),
            ];
        }
        return $out;
    }

    /** Eventos activos de la empresa, ya normalizados contra el catálogo. */
    public static function events(?int $companyId): array
    {
        $out = [];
        foreach (self::EVENTS as $key => $meta) {
            $out[$key] = (bool) $meta['on'];
        }
        if (! $companyId) {
            return $out;
        }
        $raw = GlobalSetting::get(self::settingKey($companyId, 'events'));
        if (! $raw) {
            return $out;
        }
        $dec = json_decode((string) $raw, true);
        if (! is_array($dec)) {
            return $out;
        }
        foreach ($out as $key => $_) {
            if (array_key_exists($key, $dec)) {
                $out[$key] = (bool) filter_var($dec[$key], FILTER_VALIDATE_BOOLEAN);
            }
        }
        return $out;
    }

    /** Sanea el mapa de eventos venido del cliente: solo claves del catálogo. */
    public static function sanitizeEvents($rows): array
    {
        $out = [];
        foreach (self::EVENTS as $key => $meta) {
            $out[$key] = is_array($rows) && array_key_exists($key, $rows)
                ? (bool) filter_var($rows[$key], FILTER_VALIDATE_BOOLEAN)
                : (bool) $meta['on'];
        }
        return $out;
    }

    /** Umbrales vigentes, con los de fábrica como piso. */
    public static function thresholds(?int $companyId): array
    {
        $out = self::THRESHOLDS;
        if (! $companyId) {
            return $out;
        }
        $raw = GlobalSetting::get(self::settingKey($companyId, 'thresholds'));
        if (! $raw) {
            return $out;
        }
        $dec = json_decode((string) $raw, true);
        return is_array($dec) ? self::sanitizeThresholds($dec, $out) : $out;
    }

    /**
     * Sanea umbrales. Los rangos no son decorativos: un umbral de descuento en
     * 0 % alertaría CADA venta (todo redondeo cuenta como descuento) y es
     * exactamente el escenario que hace que el dueño deje de leer los correos.
     */
    public static function sanitizeThresholds($rows, ?array $base = null): array
    {
        $out = $base ?: self::THRESHOLDS;
        if (! is_array($rows)) {
            return $out;
        }

        if (isset($rows['discount_percent']) && is_numeric($rows['discount_percent'])) {
            $out['discount_percent'] = max(1, min(99, (float) $rows['discount_percent']));
        }
        if (isset($rows['min_sale_amount']) && is_numeric($rows['min_sale_amount'])) {
            $out['min_sale_amount'] = max(0, min(100000, (float) $rows['min_sale_amount']));
        }
        if (isset($rows['withdrawal_amount']) && is_numeric($rows['withdrawal_amount'])) {
            $out['withdrawal_amount'] = max(0, min(100000, (float) $rows['withdrawal_amount']));
        }
        if (isset($rows['below_cost_min']) && is_numeric($rows['below_cost_min'])) {
            $out['below_cost_min'] = max(0, min(10000, (float) $rows['below_cost_min']));
        }
        foreach (['hours_from', 'hours_to'] as $k) {
            if (isset($rows[$k])) {
                $t = self::normalizeTime($rows[$k]);
                if ($t !== null) {
                    $out[$k] = $t;
                }
            }
        }
        return $out;
    }

    /** «8:5» → «08:05». Devuelve null si no es una hora válida. */
    public static function normalizeTime($raw): ?string
    {
        $raw = trim((string) $raw);
        if ($raw === '' || ! preg_match('/^(\d{1,2}):(\d{1,2})$/', $raw, $m)) {
            return null;
        }
        $h = (int) $m[1];
        $i = (int) $m[2];
        if ($h < 0 || $h > 23 || $i < 0 || $i > 59) {
            return null;
        }
        return sprintf('%02d:%02d', $h, $i);
    }

    /**
     * ¿Esta hora cae FUERA del horario del local? Soporta franjas que cruzan
     * medianoche (22:00–06:00), que es como opera una botica de turno.
     */
    public static function isOutsideHours(string $hhmm, array $thresholds): bool
    {
        $from = self::normalizeTime($thresholds['hours_from'] ?? '') ?: self::THRESHOLDS['hours_from'];
        $to   = self::normalizeTime($thresholds['hours_to'] ?? '') ?: self::THRESHOLDS['hours_to'];
        if ($from === $to) {
            return false; // franja de 24 h: nada queda fuera
        }
        $t = self::minutes($hhmm);
        $a = self::minutes($from);
        $b = self::minutes($to);
        if ($t === null) {
            return false;
        }
        if ($a < $b) {
            return $t < $a || $t >= $b;
        }
        // Cruza medianoche: dentro es [a..24) ∪ [0..b)
        return $t < $a && $t >= $b;
    }

    private static function minutes(string $hhmm): ?int
    {
        $n = self::normalizeTime($hhmm);
        if ($n === null) {
            return null;
        }
        [$h, $i] = explode(':', $n);
        return ((int) $h) * 60 + (int) $i;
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

        $events = self::events($companyId);

        // Regla dura, igual que el botón de pánico: sin destinatarios el
        // módulo NO se considera activo. Igual seguiría registrando en la
        // bandeja, pero no puede prometer que avisa a alguien.
        return [
            'enabled'      => $enabled && count($contacts) > 0,
            'enabled_flag' => $enabled,
            'events'       => $events,
            'thresholds'   => self::thresholds($companyId),
            'contacts'     => $contacts,
            'active_count' => count(array_filter($events)),
        ];
    }

    /** Marcador de hasta dónde se escaneó. Evita releer y volver a alertar. */
    public static function cursor(?int $companyId): array
    {
        $base = ['sale_audit_id' => 0, 'cash_audit_id' => 0, 'sale_id' => 0];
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
        foreach ($base as $k => $_) {
            if (isset($dec[$k]) && is_numeric($dec[$k])) {
                $base[$k] = (int) $dec[$k];
            }
        }
        return $base;
    }

    public static function saveCursor(int $companyId, array $cursor): void
    {
        GlobalSetting::set(self::settingKey($companyId, 'cursor'), json_encode([
            'sale_audit_id' => (int) ($cursor['sale_audit_id'] ?? 0),
            'cash_audit_id' => (int) ($cursor['cash_audit_id'] ?? 0),
            'sale_id'       => (int) ($cursor['sale_id'] ?? 0),
        ]));
    }

    /** Estado del acumulador de correos del día (freno anti-ruido nº 2). */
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

    /** «S/ 184» si es entero, «S/ 7.50» si no. Reusa la regla de LoyaltyCard. */
    public static function soles(float $v): string
    {
        return LoyaltyCard::soles($v);
    }

    /** «32 %» sin decimales inútiles. */
    public static function pct(float $v): string
    {
        $entero = abs($v - round($v)) < 0.05;
        return ($entero ? (string) (int) round($v) : number_format($v, 1, '.', '')) . ' %';
    }

    /**
     * El texto del aviso. Es LA pieza del módulo: tiene que entenderse de un
     * vistazo en el celular, sin abrir nada. Siempre responde tres cosas en
     * este orden: QUIÉN · QUÉ hizo · CUÁNTO.
     *
     * Ejemplo objetivo del cliente:
     *   «Carlos realizó un descuento del 32 % en una venta de S/ 184.»
     */
    public static function message(string $event, array $ctx): string
    {
        $who = trim((string) ($ctx['user'] ?? '')) ?: 'Alguien';
        $amount = (float) ($ctx['amount'] ?? 0);
        $ref = trim((string) ($ctx['reference'] ?? ''));

        switch ($event) {
            case 'descuento':
                $pct = self::pct((float) ($ctx['percent'] ?? 0));
                return "{$who} realizó un descuento del {$pct} en una venta de " . self::soles($amount) . '.';

            case 'anulacion':
                return $ref !== ''
                    ? "{$who} anuló el comprobante {$ref} de " . self::soles($amount) . '.'
                    : "{$who} anuló una venta de " . self::soles($amount) . '.';

            case 'nota_credito':
                return $ref !== ''
                    ? "{$who} emitió la nota de crédito {$ref} por " . self::soles($amount) . '.'
                    : "{$who} emitió una nota de crédito por " . self::soles($amount) . '.';

            case 'retiro_efectivo':
                $tipo = (string) ($ctx['movement_type'] ?? 'retiro');
                $verbo = $tipo === 'gasto' ? 'registró un gasto de'
                    : ($tipo === 'deposito_banco' ? 'depositó al banco' : 'retiró de la caja');
                return "{$who} {$verbo} " . self::soles($amount) . '.';

            case 'venta_bajo_costo':
                $prod = trim((string) ($ctx['product'] ?? 'un producto'));
                $price = self::soles((float) ($ctx['unit_price'] ?? 0));
                $cost = self::soles((float) ($ctx['unit_cost'] ?? 0));
                return "{$who} vendió {$prod} por debajo del costo del lote ({$price} vs {$cost}).";

            case 'devolucion':
                return $ref !== ''
                    ? "{$who} registró una devolución del comprobante {$ref} por " . self::soles($amount) . '.'
                    : "{$who} registró una devolución por " . self::soles($amount) . '.';

            case 'apertura_caja':
                return "{$who} abrió la caja con " . self::soles($amount) . ' de fondo.';

            case 'fuera_horario':
                $hora = trim((string) ($ctx['time'] ?? ''));
                $rango = trim((string) ($ctx['range'] ?? ''));
                $msg = "{$who} operó el sistema" . ($hora !== '' ? " a las {$hora}" : '') . ', fuera del horario del local';
                return $msg . ($rango !== '' ? " ({$rango})." : '.');
        }

        return "{$who} realizó un movimiento que vigilas.";
    }

    /** Asunto del correo. Lo que se ve en la notificación push, sin abrir nada. */
    public static function mailSubject(string $storeName, int $count, string $headline): string
    {
        $store = trim($storeName) !== '' ? trim($storeName) : 'tu botica';
        if ($count <= 1) {
            // Con un solo aviso, el asunto ES el aviso: se lee sin abrir.
            return '⚠️ ' . $store . ' · ' . rtrim($headline, '.');
        }
        return '⚠️ ' . $store . ' · ' . $count . ' avisos';
    }

    /**
     * Cuerpo HTML del resumen. Sobrio y legible en el móvil del dueño; mismo
     * lenguaje visual que el correo del botón de pánico.
     */
    public static function mailHtml(array $ctx, array $alerts): string
    {
        $store = trim((string) ($ctx['store'] ?? 'tu negocio'));
        $range = trim((string) ($ctx['range'] ?? ''));
        $total = count($alerts);
        $shown = array_slice($alerts, 0, self::DIGEST_MAX_DETAIL);
        $rest  = $total - count($shown);

        $titulo = $total === 1 ? '1 aviso en tu botica' : $total . ' avisos en tu botica';

        $filas = '';
        foreach ($shown as $a) {
            $sev = (string) ($a['severity'] ?? 'media');
            $color = $sev === 'alta' ? '#b3122e' : ($sev === 'media' ? '#b45309' : '#64748b');
            $detalle = trim((string) ($a['detail'] ?? ''));
            $filas .= '<div style="padding-left:12px;border-left:3px solid ' . $color . ';margin-bottom:14px;">'
                . '<div style="font-size:13.5px;font-weight:700;line-height:1.45;color:#0f172a;">⚠️ '
                . e((string) ($a['message'] ?? '')) . '</div>'
                . ($detalle !== ''
                    ? '<div style="font-size:11.5px;color:#64748b;line-height:1.5;margin-top:4px;">' . e($detalle) . '</div>'
                    : '')
                . '</div>';
        }

        if ($rest > 0) {
            $filas .= '<div style="font-size:12px;color:#64748b;padding:10px 12px;background:#f4f7fa;border-radius:9px;">'
                . 'Y ' . $rest . ' aviso' . ($rest === 1 ? '' : 's') . ' más en el mismo lapso. '
                . 'Los ves completos en <b>Alertas antifraude</b> dentro del sistema.'
                . '</div>';
        }

        // Contexto que evita que el dueño saque conclusiones de una sola fila.
        $ctxBox = '';
        $resumen = trim((string) ($ctx['user_summary'] ?? ''));
        if ($resumen !== '') {
            $ctxBox = '<div style="margin-top:16px;padding:12px 14px;background:#f4f7fa;border-radius:10px;">'
                . '<div style="font-size:10.5px;font-weight:bold;letter-spacing:.4px;color:#64748b;">PARA QUE NO SAQUES CONCLUSIONES SOLO</div>'
                . '<div style="font-size:12px;color:#475569;line-height:1.55;margin-top:4px;">' . e($resumen)
                . ' Pregunta antes de asumir: puede haber una explicación.</div>'
                . '</div>';
        }

        return '<div style="margin:0;padding:24px 12px;background:#f6f7f9;font-family:Arial,Helvetica,sans-serif;">'
            . '<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">'
            . '<div style="background:#b3122e;padding:18px 22px;">'
            . '<div style="font-size:11px;font-weight:bold;letter-spacing:1px;color:rgba(255,255,255,.8);">PJGFACTSALUD</div>'
            . '<div style="font-size:18px;font-weight:bold;color:#ffffff;margin-top:2px;">' . e($titulo) . '</div>'
            . '<div style="font-size:11.5px;color:rgba(255,255,255,.85);margin-top:3px;">' . e($store)
            . ($range !== '' ? ' · ' . e($range) : '') . '</div>'
            . '</div>'
            . '<div style="padding:20px 22px;">'
            . $filas
            . $ctxBox
            . '<p style="margin:16px 0 0;font-size:11.5px;color:#94a3b8;line-height:1.6;">'
            . 'Aviso automático del servidor. Una alerta <b>no es una acusación</b>: es una pregunta que vale la pena hacer. '
            . 'Si esto es normal en tu botica, apaga ese evento en <b>Alertas antifraude</b> y dejas de recibirlo.'
            . '</p>'
            . '</div></div></div>';
    }

    /**
     * Enlaces wa.me listos para el registro — uno por destinatario con celular.
     * NO se envía nada: mismo patrón que PanicButton/LoyaltyCard.
     */
    public static function waLinks(array $contacts, string $message): array
    {
        return PanicButton::waLinks($contacts, $message);
    }
}
