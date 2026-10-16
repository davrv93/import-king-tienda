<?php

namespace App\Support;

/**
 * PanicButton — regla del botón de pánico silencioso del plan MICRO.
 *
 * Qué resuelve: en un asalto o una extorsión el cajero necesita avisar al dueño
 * SIN que se note. Por eso la función no tiene interfaz: se dispara con un
 * atajo de teclado improbable (por defecto Ctrl+Shift+F12) o manteniendo
 * pulsado 3 s el logo del POS, y la pantalla no cambia en absoluto — ni toast,
 * ni color, ni sonido. El aviso sale del SERVIDOR, no del navegador de la caja.
 *
 * Configuración por empresa en system_settings, mismo patrón que LoyaltyCard
 * (la tabla es global y el company_id vive en la clave):
 *   panic.c{companyId}.enabled    → '1' | '0'
 *   panic.c{companyId}.shortcut   → 'Ctrl+Shift+F12'
 *   panic.c{companyId}.hold       → '1' | '0'  (patrón de 3 s sin teclado)
 *   panic.c{companyId}.contacts   → JSON [{name,email,phone}, …] máx. 3
 *
 * CANALES — qué es real y qué no, sin adornos:
 *   · CORREO: envío REAL. El sistema ya tiene SMTP configurado (config/mail.php
 *     + MAIL_*) y este módulo usa el mismo Mail::send de ReceivablesController.
 *   · WHATSAPP: NO hay proveedor contratado (ni Twilio ni Cloud API). Igual que
 *     LoyaltyCard::waMessage, aquí solo se ARMA el texto y el enlace wa.me; el
 *     dueño lo abre desde el registro de alertas y lo manda en un tap. Cuando
 *     se contrate un proveedor real se enchufa en este builder sin tocar el
 *     resto del módulo. No se simula un envío que no ocurre.
 */
class PanicButton
{
    /** Atajo de fábrica: tres modificadores + F12, improbable sin querer. */
    public const DEFAULT_SHORTCUT = 'Ctrl+Shift+F12';

    /** El módulo arranca APAGADO: sin contactos cargados no sirve de nada. */
    public const DEFAULT_ENABLED = false;

    /** Máximo de contactos de emergencia. */
    public const MAX_CONTACTS = 3;

    /** Segundos de pulsación sostenida del patrón alternativo (sin teclado). */
    public const HOLD_SECONDS = 3;

    /** Tipos de disparo aceptados. */
    public const TRIGGERS = ['shortcut', 'hold', 'manual'];

    /** Clave de system_settings de ESTA empresa. */
    public static function settingKey(int $companyId, string $key): string
    {
        return "panic.c{$companyId}.{$key}";
    }

    /**
     * Normaliza un atajo escrito por el admin a la forma canónica
     * «Ctrl+Shift+F12»: modificadores en orden fijo y una tecla final.
     * Devuelve null si no hay al menos un modificador + una tecla — un atajo
     * sin modificadores se pulsaría sin querer, que es justo lo que no puede
     * pasar aquí.
     */
    public static function normalizeShortcut(?string $raw): ?string
    {
        $raw = trim((string) $raw);
        if ($raw === '') {
            return null;
        }

        $parts = preg_split('/\s*\+\s*/', $raw) ?: [];
        $mods = ['ctrl' => false, 'alt' => false, 'shift' => false, 'meta' => false];
        $key = null;

        foreach ($parts as $p) {
            $p = trim($p);
            if ($p === '') continue;
            $low = strtolower($p);
            if ($low === 'ctrl' || $low === 'control') { $mods['ctrl'] = true; continue; }
            if ($low === 'alt' || $low === 'option')   { $mods['alt'] = true;  continue; }
            if ($low === 'shift')                      { $mods['shift'] = true; continue; }
            if ($low === 'meta' || $low === 'cmd' || $low === 'command' || $low === 'win') { $mods['meta'] = true; continue; }
            // Primera no-modificadora manda; el resto se ignora.
            if ($key === null) {
                $key = preg_match('/^f([1-9]|1[0-2])$/i', $p)
                    ? 'F' . (int) substr($p, 1)
                    : strtoupper(substr($p, 0, 12));
            }
        }

        if ($key === null || $key === '') {
            return null;
        }
        if (! $mods['ctrl'] && ! $mods['alt'] && ! $mods['shift'] && ! $mods['meta']) {
            return null;
        }

        $out = [];
        if ($mods['ctrl'])  $out[] = 'Ctrl';
        if ($mods['alt'])   $out[] = 'Alt';
        if ($mods['shift']) $out[] = 'Shift';
        if ($mods['meta'])  $out[] = 'Meta';
        $out[] = $key;

        return implode('+', $out);
    }

    /**
     * Contactos guardados, ya saneados. Nunca devuelve basura: filas sin
     * correo válido se descartan (el correo es el único canal que envía solo).
     */
    public static function contacts(?int $companyId): array
    {
        if (! $companyId) {
            return [];
        }
        $raw = GlobalSetting::get(self::settingKey($companyId, 'contacts'));
        if (! $raw) {
            return [];
        }
        $decoded = json_decode((string) $raw, true);
        if (! is_array($decoded)) {
            return [];
        }
        return self::sanitizeContacts($decoded);
    }

    /**
     * Sanea una lista de contactos venida del cliente o de la BD: recorta,
     * valida el correo, normaliza el celular y corta en MAX_CONTACTS.
     */
    public static function sanitizeContacts(array $rows): array
    {
        $out = [];
        foreach ($rows as $row) {
            if (! is_array($row)) continue;
            $email = trim((string) ($row['email'] ?? ''));
            if ($email === '' || ! filter_var($email, FILTER_VALIDATE_EMAIL)) {
                continue; // sin correo válido no hay canal real: no se guarda
            }
            $name  = trim((string) ($row['name'] ?? ''));
            $phone = trim((string) ($row['phone'] ?? ''));
            $out[] = [
                'name'  => $name !== '' ? mb_substr($name, 0, 120) : 'Contacto',
                'email' => mb_substr($email, 0, 160),
                'phone' => $phone !== '' ? mb_substr(preg_replace('/[^\d\s+()-]/', '', $phone), 0, 30) : null,
            ];
            if (count($out) >= self::MAX_CONTACTS) break;
        }
        return $out;
    }

    /** Configuración vigente de la empresa (sin fallback global: es privada). */
    public static function config(?int $companyId): array
    {
        $contacts = self::contacts($companyId);

        $enabled = self::DEFAULT_ENABLED;
        $shortcut = self::DEFAULT_SHORTCUT;
        $hold = true;

        if ($companyId) {
            $flag = GlobalSetting::get(self::settingKey($companyId, 'enabled'));
            if ($flag !== null && $flag !== '') {
                $enabled = (bool) filter_var($flag, FILTER_VALIDATE_BOOLEAN);
            }
            $sc = self::normalizeShortcut(GlobalSetting::get(self::settingKey($companyId, 'shortcut')));
            if ($sc) {
                $shortcut = $sc;
            }
            $h = GlobalSetting::get(self::settingKey($companyId, 'hold'));
            if ($h !== null && $h !== '') {
                $hold = (bool) filter_var($h, FILTER_VALIDATE_BOOLEAN);
            }
        }

        // Regla dura: sin contactos NO se considera activo, por más que el
        // interruptor diga que sí. Un botón que no avisa a nadie es peor que
        // ninguno, porque da falsa sensación de seguridad.
        return [
            'enabled'       => $enabled && count($contacts) > 0,
            'enabled_flag'  => $enabled,
            'shortcut'      => $shortcut,
            'hold'          => $hold,
            'hold_seconds'  => self::HOLD_SECONDS,
            'contacts'      => $contacts,
        ];
    }

    /**
     * Lo que el POS necesita para armar el listener: nada más que el atajo y
     * si está encendido. No expone contactos — cualquier cajero lo consulta.
     */
    public static function armPayload(?int $companyId): array
    {
        $cfg = self::config($companyId);
        return [
            'enabled'      => (bool) $cfg['enabled'],
            'shortcut'     => (string) $cfg['shortcut'],
            'hold'         => (bool) $cfg['hold'],
            'hold_seconds' => self::HOLD_SECONDS,
        ];
    }

    /** Asunto del correo. Directo, para que se vea en la notificación push. */
    public static function mailSubject(string $storeName, bool $isTest): string
    {
        return ($isTest ? '[PRUEBA] ' : '🚨 ALERTA — ') . trim($storeName);
    }

    /**
     * Texto plano de la alerta. Se usa tal cual para el enlace wa.me y como
     * base del cuerpo del correo, para que ambos canales digan lo mismo.
     */
    public static function message(array $ctx): string
    {
        $isTest = ! empty($ctx['is_test']);
        $store  = trim((string) ($ctx['store'] ?? 'la botica'));
        $user   = trim((string) ($ctx['user'] ?? 'un usuario'));
        $when   = trim((string) ($ctx['when'] ?? ''));
        $term   = trim((string) ($ctx['terminal'] ?? ''));
        $loc    = trim((string) ($ctx['location'] ?? ''));

        if ($isTest) {
            $msg = '[PRUEBA] Simulacro de alerta silenciosa en ' . $store . '. '
                 . 'No hay emergencia: alguien está probando que el aviso llega. ';
        } else {
            $msg = '🚨 ALERTA SILENCIOSA en ' . $store . '. '
                 . 'Se activó el botón de pánico desde la caja. ';
        }

        $msg .= 'Usuario: ' . $user . '.';
        if ($when !== '') $msg .= ' Hora: ' . $when . '.';
        if ($term !== '') $msg .= ' Caja: ' . $term . '.';
        if ($loc !== '')  $msg .= ' Sede: ' . $loc . '.';

        if (! $isTest) {
            $msg .= ' No llames al local ni respondas por este medio: podrías poner en riesgo a quien está adentro. Comunícate con la policía.';
        }
        return $msg;
    }

    /**
     * Enlaces wa.me listos para el registro de alertas — uno por contacto con
     * celular. NO se envía nada: es el mismo patrón que LoyaltyCard, el dueño
     * los abre y manda en un tap. Reutiliza waPhone/waLink de LoyaltyCard para
     * no duplicar la regla del código de país.
     */
    public static function waLinks(array $contacts, string $message): array
    {
        $links = [];
        foreach ($contacts as $c) {
            $phone = LoyaltyCard::waPhone($c['phone'] ?? null);
            if (! $phone) continue;
            $links[] = [
                'name' => $c['name'] ?? 'Contacto',
                'url'  => LoyaltyCard::waLink($phone, $message),
            ];
        }
        return $links;
    }

    /** Cuerpo HTML del correo. Sobrio y legible en el móvil del dueño. */
    public static function mailHtml(array $ctx, string $message): string
    {
        $isTest = ! empty($ctx['is_test']);
        $accent = $isTest ? '#64748b' : '#b3122e';
        $titulo = $isTest ? 'Prueba del botón de pánico' : 'Alerta silenciosa activada';

        $filas = '';
        $campos = [
            'Negocio' => $ctx['store'] ?? '',
            'Usuario' => $ctx['user'] ?? '',
            'Fecha y hora' => $ctx['when'] ?? '',
            'Caja / terminal' => $ctx['terminal'] ?? '',
            'Sede' => $ctx['location'] ?? '',
            'Disparo' => $ctx['trigger_label'] ?? '',
        ];
        foreach ($campos as $k => $v) {
            $v = trim((string) $v);
            if ($v === '') continue;
            $filas .= '<tr>'
                . '<td style="padding:7px 0;font-size:12px;color:#64748b;width:130px;vertical-align:top;">' . e($k) . '</td>'
                . '<td style="padding:7px 0;font-size:13px;color:#0f172a;font-weight:600;">' . e($v) . '</td>'
                . '</tr>';
        }

        $aviso = $isTest
            ? '<p style="margin:0;font-size:12.5px;color:#475569;line-height:1.6;">Este es un <b>simulacro</b> enviado desde la pantalla de configuración. No hay emergencia. Si recibiste este correo, el aviso funciona.</p>'
            : '<p style="margin:0;font-size:12.5px;color:#7f1d1d;line-height:1.6;"><b>No llames al local ni respondas por este medio.</b> Quien disparó la alerta puede estar siendo observado. Comunícate con la policía y, si puedes, verifica por cámaras.</p>';

        $avisoBg = $isTest ? '#f1f5f9' : '#fef2f2';

        return '<div style="margin:0;padding:24px 12px;background:#f6f7f9;font-family:Arial,Helvetica,sans-serif;">'
            . '<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">'
            . '<div style="background:' . $accent . ';padding:18px 22px;">'
            . '<div style="font-size:11px;font-weight:bold;letter-spacing:1px;color:rgba(255,255,255,.8);">PJGFACTSALUD</div>'
            . '<div style="font-size:18px;font-weight:bold;color:#ffffff;margin-top:2px;">' . e($titulo) . '</div>'
            . '</div>'
            . '<div style="padding:20px 22px;">'
            . '<table style="width:100%;border-collapse:collapse;">' . $filas . '</table>'
            . '<div style="margin-top:16px;padding:14px 16px;background:' . $avisoBg . ';border-radius:10px;">' . $aviso . '</div>'
            . '<p style="margin:16px 0 0;font-size:11.5px;color:#94a3b8;line-height:1.6;">'
            . 'Mensaje generado automáticamente por el servidor de PjgFactSalud. '
            . 'El evento quedó registrado en el sistema y sirve como constancia.'
            . '</p>'
            . '</div></div></div>';
    }

    /** Etiqueta legible del tipo de disparo, para el correo y el registro. */
    public static function triggerLabel(?string $trigger, ?string $shortcut): string
    {
        switch ($trigger) {
            case 'shortcut': return 'Atajo de teclado' . ($shortcut ? ' (' . $shortcut . ')' : '');
            case 'hold':     return 'Pulsación sostenida de ' . self::HOLD_SECONDS . ' s';
            case 'manual':   return 'Prueba desde la pantalla de configuración';
            default:         return '';
        }
    }
}
