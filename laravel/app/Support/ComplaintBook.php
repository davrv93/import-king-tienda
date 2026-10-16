<?php

namespace App\Support;

use Illuminate\Support\Carbon;

/**
 * ComplaintBook — regla del Libro de Reclamaciones digital (Indecopi).
 *
 * PLAZO DE RESPUESTA. El reglamento del Libro de Reclamaciones fija hoy 15 días
 * hábiles NO PRORROGABLES para que el proveedor responda (el plazo original de
 * 30 días hábiles del D.S. 011-2011-PCM fue reducido a 15 por el D.S.
 * 101-2022-PCM; así lo publica el propio Indecopi en consumidor.gob.pe).
 * Aun así el número NO se hardcodea como si fuera inmutable: vive en
 * system_settings por empresa y el default es 15. Si la norma cambia, la
 * botica lo ajusta sin esperar un despliegue.
 *
 *   complaints.c{companyId}.deadline_days → '15'
 *   complaints.c{companyId}.notify_email  → correo del dueño (si no, users)
 *   complaints.c{companyId}.enabled       → '1' | '0'
 *
 * DÍAS HÁBILES. Se cuentan de lunes a viernes. Los feriados NO se descuentan:
 * el calendario peruano cambia cada año e incluye días no laborables
 * declarados por decreto, y este sistema no tiene esa tabla. Inventarla sería
 * peor que no tenerla. La consecuencia es que el contador va ADELANTADO
 * respecto del cómputo legal — avisa antes de tiempo, nunca después, que es el
 * lado seguro para el boticario. Está dicho así en la UI.
 *
 * CORREO: envío REAL, por el mismo Mail::send que ya usa el sistema. Si falla,
 * el reclamo NO se pierde: queda guardado con notify_error y el boticario lo
 * ve igual en su bandeja.
 */
class ComplaintBook
{
    /** Plazo por defecto, en días hábiles (ver docblock: es editable). */
    public const DEFAULT_DEADLINE_DAYS = 15;

    /** Topes de cordura para el plazo configurable. */
    public const MIN_DEADLINE_DAYS = 1;
    public const MAX_DEADLINE_DAYS = 120;

    /** A cuántos días hábiles restantes se considera «por vencer». */
    public const WARN_DAYS_LEFT = 3;

    public const KINDS = ['reclamo', 'queja'];
    public const ITEM_TYPES = ['producto', 'servicio'];
    public const DOC_TYPES = ['DNI', 'CE', 'PAS', 'RUC'];
    public const STATUSES = ['pendiente', 'respondido'];

    /** Clave de system_settings de ESTA empresa. */
    public static function settingKey(int $companyId, string $key): string
    {
        return "complaints.c{$companyId}.{$key}";
    }

    /** Plazo vigente para la empresa (días hábiles). */
    public static function deadlineDays(?int $companyId): int
    {
        if (! $companyId) {
            return self::DEFAULT_DEADLINE_DAYS;
        }
        $raw = GlobalSetting::get(self::settingKey($companyId, 'deadline_days'));
        if ($raw === null || $raw === '' || ! is_numeric($raw)) {
            return self::DEFAULT_DEADLINE_DAYS;
        }
        $n = (int) $raw;
        if ($n < self::MIN_DEADLINE_DAYS || $n > self::MAX_DEADLINE_DAYS) {
            return self::DEFAULT_DEADLINE_DAYS;
        }
        return $n;
    }

    /** Configuración completa para la pantalla del boticario. */
    public static function config(?int $companyId): array
    {
        $enabled = true;
        $notify = '';
        if ($companyId) {
            $flag = GlobalSetting::get(self::settingKey($companyId, 'enabled'));
            if ($flag !== null && $flag !== '') {
                $enabled = (bool) filter_var($flag, FILTER_VALIDATE_BOOLEAN);
            }
            $notify = trim((string) GlobalSetting::get(self::settingKey($companyId, 'notify_email')));
        }
        return [
            'enabled'          => $enabled,
            'deadline_days'    => self::deadlineDays($companyId),
            'default_deadline' => self::DEFAULT_DEADLINE_DAYS,
            'warn_days_left'   => self::WARN_DAYS_LEFT,
            'notify_email'     => $notify,
        ];
    }

    /**
     * Días hábiles (lun-vie) transcurridos entre dos fechas, sin contar el día
     * inicial: el plazo empieza a correr al día hábil siguiente del registro.
     */
    public static function businessDaysBetween($from, $to): int
    {
        $a = $from instanceof Carbon ? $from->copy() : Carbon::parse($from);
        $b = $to instanceof Carbon ? $to->copy() : Carbon::parse($to);
        $a = $a->startOfDay();
        $b = $b->startOfDay();
        if ($b->lessThanOrEqualTo($a)) {
            return 0;
        }
        $n = 0;
        $cur = $a->copy();
        // Tope duro: una fila corrupta con fecha del año 1900 no debe colgar
        // el listado entero iterando siglos día por día.
        $guard = 0;
        while ($cur->lessThan($b) && $guard < 4000) {
            $cur->addDay();
            $guard++;
            if ($cur->isWeekday()) {
                $n++;
            }
        }
        return $n;
    }

    /**
     * Estado del plazo de un reclamo: días hábiles transcurridos, restantes y
     * semáforo. Un reclamo ya respondido congela el contador en la fecha de
     * respuesta — lo que importa es si se respondió a tiempo, no cuánto lleva.
     */
    public static function deadlineState($row, int $deadlineDays, $now = null): array
    {
        $now = $now ? Carbon::parse($now) : Carbon::now();
        $created = Carbon::parse($row->created_at ?? $now);
        $respondido = (($row->status ?? 'pendiente') === 'respondido');
        $hasta = $respondido && ! empty($row->responded_at)
            ? Carbon::parse($row->responded_at)
            : $now;

        $elapsed = self::businessDaysBetween($created, $hasta);
        $left = $deadlineDays - $elapsed;

        if ($respondido) {
            $level = $left >= 0 ? 'respondido' : 'respondido_tarde';
        } elseif ($left < 0) {
            $level = 'vencido';
        } elseif ($left <= self::WARN_DAYS_LEFT) {
            $level = 'por_vencer';
        } else {
            $level = 'en_plazo';
        }

        return [
            'elapsed_business_days' => $elapsed,
            'days_left'             => $left,
            'deadline_days'         => $deadlineDays,
            'level'                 => $level,
            'overdue'               => $left < 0,
        ];
    }

    /** Correlativo con el formato del libro: AAAA-NNNNNN. */
    public static function formatNumber(int $year, int $seq): string
    {
        return $year . '-' . str_pad((string) $seq, 6, '0', STR_PAD_LEFT);
    }

    /** Etiqueta del tipo, tal como la nombra la norma. */
    public static function kindLabel(?string $kind): string
    {
        return $kind === 'queja' ? 'QUEJA' : 'RECLAMO';
    }

    /** Qué significa cada tipo, para mostrarlo junto a la opción. */
    public static function kindHint(?string $kind): string
    {
        return $kind === 'queja'
            ? 'Malestar o descontento respecto a la atención al público.'
            : 'Disconformidad con el producto o servicio recibido.';
    }

    /** Documento del consumidor listo para mostrar: «DNI 45781233». */
    public static function docLabel($row): string
    {
        $t = trim((string) ($row->consumer_doc_type ?? ''));
        $n = trim((string) ($row->consumer_doc ?? ''));
        if ($n === '') return '';
        return trim($t . ' ' . $n);
    }

    /**
     * Enlace público del libro de esta empresa. `$base` es el origen que ve el
     * cliente (lo manda el frontend, que es quien sabe bajo qué ruta corre la
     * instancia: /micro/{slug}/, un subdominio propio, etc.). Sin base usable
     * se devuelve la ruta relativa y que el frontend la complete.
     */
    public static function publicPath(string $slug): string
    {
        return 'reclamaciones/' . $slug;
    }

    /** Cuerpo HTML de la copia por correo (misma plantilla para ambas partes). */

    /**
     * Cabecera de los correos, con el LOGO y el color de la empresa.
     *
     * Antes iba con el verde de fábrica y sin logo: el consumidor recibía la
     * constancia de su reclamo con la marca del sistema, no la del
     * establecimiento que le vendió. Para INDECOPI el correo ES la constancia,
     * así que tiene que verse de la botica.
     *
     * El color se pasa por Brand::theme() y no crudo: hay empresas con el
     * color en blanco puro, y el texto blanco de siempre las dejaba
     * ilegibles. El logo se incrusta como data-URI —enlazar a una URL del
     * sistema haría que el cliente de correo lo bloqueara— y va sobre un
     * cuadro blanco, porque muchos logos son oscuros y desaparecerían sobre
     * un color de marca oscuro.
     */
    private static function mailHeader(array $ctx): string
    {
        $t = \App\Support\Brand::theme($ctx['accent'] ?? null);
        $logo = \App\Support\Brand::logoDataUri($ctx['logo'] ?? null);
        $sobre = $t['onAccent'];
        $borde = $t['needsEdge'] ? 'border-bottom:1px solid #e2e8f0;' : '';

        $textos = '<div style="font-size:11px;font-weight:bold;letter-spacing:1px;color:' . $sobre . ';opacity:.78;">LIBRO DE RECLAMACIONES</div>'
            . '<div style="font-size:18px;font-weight:bold;color:' . $sobre . ';margin-top:2px;">' . e($ctx['store'] ?? '') . '</div>'
            . (($ctx['number'] ?? '') !== ''
                ? '<div style="font-size:12.5px;color:' . $sobre . ';opacity:.85;margin-top:4px;">Hoja N.° ' . e($ctx['number']) . '</div>'
                : '');

        // Tabla y no flex: Outlook ignora flexbox.
        $cuerpo = $logo
            ? '<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;"><tr>'
                . '<td style="padding-right:14px;vertical-align:middle;">'
                . '<div style="width:52px;height:52px;background:#ffffff;border-radius:11px;border:1px solid rgba(0,0,0,.08);text-align:center;">'
                . '<img src="' . $logo . '" alt="" width="42" style="max-width:42px;max-height:42px;margin-top:5px;display:inline-block;">'
                . '</div></td>'
                . '<td style="vertical-align:middle;">' . $textos . '</td>'
                . '</tr></table>'
            : $textos;

        return '<div style="background:' . $t['accent'] . ';padding:18px 22px;' . $borde . '">' . $cuerpo . '</div>';
    }

    public static function mailHtml(array $ctx): string
    {
        $paraDueno = ! empty($ctx['for_owner']);
        $titulo = $paraDueno
            ? 'Nuevo ' . strtolower(self::kindLabel($ctx['kind'] ?? '')) . ' en tu Libro de Reclamaciones'
            : 'Registro de tu ' . strtolower(self::kindLabel($ctx['kind'] ?? ''));

        $filas = '';
        foreach (($ctx['fields'] ?? []) as $k => $v) {
            $v = trim((string) $v);
            if ($v === '') continue;
            $filas .= '<tr>'
                . '<td style="padding:7px 12px 7px 0;font-size:12px;color:#64748b;width:150px;vertical-align:top;">' . e($k) . '</td>'
                . '<td style="padding:7px 0;font-size:13px;color:#0f172a;font-weight:600;">' . nl2br(e($v)) . '</td>'
                . '</tr>';
        }

        $cierre = $paraDueno
            ? '<p style="margin:0;font-size:12.5px;color:#475569;line-height:1.6;">Tienes <b>' . (int) ($ctx['deadline_days'] ?? self::DEFAULT_DEADLINE_DAYS)
                . ' días hábiles</b> para responder, según el reglamento del Libro de Reclamaciones. '
                . 'Entra al sistema, sección <b>Libro de Reclamaciones</b>, para registrar tu respuesta.</p>'
            : '<p style="margin:0;font-size:12.5px;color:#475569;line-height:1.6;">Guarda este correo: es la constancia de tu registro. '
                . 'El proveedor debe darte respuesta en un plazo de <b>' . (int) ($ctx['deadline_days'] ?? self::DEFAULT_DEADLINE_DAYS)
                . ' días hábiles</b>. Este registro no impide acudir a otras vías de solución de controversias '
                . 'ni denunciar ante el Indecopi.</p>';

        return '<div style="margin:0;padding:24px 12px;background:#f6f7f9;font-family:Arial,Helvetica,sans-serif;">'
            . '<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">'
            . self::mailHeader($ctx)
            . '<div style="padding:20px 22px;">'
            . '<div style="font-size:14px;font-weight:bold;color:#0f172a;margin-bottom:14px;">' . e($titulo) . '</div>'
            . '<table style="width:100%;border-collapse:collapse;">' . $filas . '</table>'
            . '<div style="margin-top:16px;padding:14px 16px;background:#f1f5f9;border-radius:10px;">' . $cierre . '</div>'
            . '</div></div></div>';
    }

    /** Cuerpo HTML del correo de respuesta al consumidor. */
    public static function responseMailHtml(array $ctx): string
    {
        return '<div style="margin:0;padding:24px 12px;background:#f6f7f9;font-family:Arial,Helvetica,sans-serif;">'
            . '<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">'
            . self::mailHeader($ctx)
            . '<div style="padding:20px 22px;">'
            . '<div style="font-size:14px;font-weight:bold;color:#0f172a;margin-bottom:6px;">Respuesta a tu ' . strtolower(self::kindLabel($ctx['kind'] ?? '')) . '</div>'
            . '<p style="margin:0 0 14px;font-size:12.5px;color:#64748b;">Registrado el ' . e($ctx['registered_at'] ?? '') . '</p>'
            . '<div style="padding:14px 16px;background:#f1f5f9;border-radius:10px;font-size:13px;color:#0f172a;line-height:1.65;">'
            . nl2br(e($ctx['response'] ?? '')) . '</div>'
            . '<p style="margin:16px 0 0;font-size:11.5px;color:#94a3b8;line-height:1.6;">'
            . 'Si la respuesta no te satisface, puedes acudir a otras vías de solución de controversias o denunciar ante el Indecopi.'
            . '</p>'
            . '</div></div></div>';
    }
}
