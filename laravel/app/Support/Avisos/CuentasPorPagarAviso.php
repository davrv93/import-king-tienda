<?php
namespace App\Support\Avisos;

use App\Support\PayableAlertScanner;
use App\Support\PayableWatch;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\Schema;

/**
 * Cuentas por pagar — letras y facturas de proveedor que vencen pronto.
 *
 * NO REIMPLEMENTA NADA. La ventana de anticipación, qué cuenta como compromiso
 * y cuáles quedan fuera ya están resueltos en PayableWatch y
 * PayableAlertScanner::compromisos(), que es lo mismo que enseña el calendario
 * de Compras y lo mismo que manda el correo. Si acá se escribiera otro criterio,
 * el dueño recibiría por WhatsApp una lista y por correo otra, y tendría que
 * decidir cuál de las dos le cree.
 *
 * LA ANTICIPACIÓN ES LA QUE ÉL CONFIGURÓ: PayableWatch::days(), 3 días de
 * fábrica —el plazo mínimo para que una transferencia interbancaria llegue a
 * tiempo si el vencimiento cae lunes—, ajustable de 1 a 30 desde Cuentas por
 * pagar → Calendario → Alertas.
 *
 * NO se mira PayableWatch::config()['enabled']. Ese interruptor es el del
 * CORREO y exige destinatarios de correo cargados; el de este aviso es el del
 * catálogo de WhatsApp. Atarlos haría que apagar el correo apagara en silencio
 * el WhatsApp, que es justo lo que nadie esperaría.
 *
 * UN SOLO MENSAJE POR DÍA con todo junto. Uno por compromiso convertiría una
 * semana movida en quince mensajes y en un dueño que silencia el chat.
 */
class CuentasPorPagarAviso implements Aviso
{
    /** Cuántos compromisos se detallan antes de resumir el resto. */
    private const MAX_DETALLE = 6;

    public static function clave(): string { return 'cuentas_por_pagar'; }

    public static function titulo(): string { return 'Cuentas por pagar'; }

    public static function descripcion(): string
    {
        return 'Cada mañana, las letras y facturas de proveedor que vencen dentro de tu ventana de aviso, más las que ya vencieron y siguen sin pagarse.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return true; }

    public static function frecuencia(): string { return 'diario'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            if (! Schema::hasTable('accounts_payable') && ! Schema::hasTable('expense_budgets')) {
                if (! $ejemplo) return [];
                return [[
                    'numero'       => $destino,
                    'texto'        => '🗓️ Prueba del aviso de cuentas por pagar. Tu instancia todavía no tiene el registro de cuentas por pagar (falta una actualización del sistema), así que este aviso NO se enviaría. Coméntalo con soporte y luego vuelve a probar.',
                    'dedupe'       => null,
                    'dedupe_horas' => 0,
                ]];
            }

            $dias = PayableWatch::days($companyId);
            $compromisos = PayableAlertScanner::compromisos($companyId, $dias);

            if (! $compromisos) {
                // Día tranquilo: no se manda nada. El silencio ES la
                // información. Solo el botón «Probar» merece respuesta.
                if (! $ejemplo) return [];
                return [[
                    'numero'       => $destino,
                    'texto'        => '🗓️ Prueba del aviso de cuentas por pagar. No tienes ningún pago a proveedor en los próximos '
                        . $dias . ' día' . ($dias === 1 ? '' : 's') . ', así que no hay cifras que mostrarte. '
                        . self::notaSinFecha($companyId)
                        . 'Cuando entre un vencimiento a la ventana, este mensaje te llega con el detalle real.',
                    'dedupe'       => null,
                    'dedupe_horas' => 0,
                ]];
            }

            $texto = self::texto($companyId, $compromisos, $dias);
            if ($ejemplo) {
                $texto .= "\n\n(Mensaje de prueba con tus compromisos reales de hoy.)";
            }

            return [[
                'numero' => $destino,
                'texto'  => $texto,
                // Uno al día. La fecha en la huella es lo que deja que mañana
                // vuelva a salir aunque la lista sea idéntica: un vencimiento
                // que se acerca es noticia nueva cada día.
                'dedupe'       => $ejemplo ? null : 'cxp:' . now()->toDateString(),
                'dedupe_horas' => $ejemplo ? 0 : 20,
            ]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    private static function texto(int $companyId, array $compromisos, int $dias): string
    {
        $total    = 0.0;
        $vencidos = 0;
        foreach ($compromisos as $c) {
            $total += (float) ($c['monto'] ?? 0);
            if (! empty($c['vencido'])) $vencidos++;
        }
        $total = round($total, 2);
        $n = count($compromisos);

        $l = [];
        $l[] = ($vencidos > 0 ? '🔴 ' : '🗓️ ') . self::titular($total, $n, $vencidos, $dias);
        $l[] = '';

        foreach (array_slice($compromisos, 0, self::MAX_DETALLE) as $c) {
            $l[] = '· ' . self::linea($c);
        }
        $resto = $n - self::MAX_DETALLE;
        if ($resto > 0) {
            $l[] = '· y ' . $resto . ' compromiso' . ($resto === 1 ? '' : 's') . ' más en el mismo lapso.';
        }

        $nota = rtrim(self::notaSinFecha($companyId));
        if ($nota !== '') {
            $l[] = '';
            $l[] = $nota;
        }
        $l[] = '';
        $l[] = 'Los ves completos en Compras → Cuentas por pagar → Calendario.';
        return implode("\n", $l);
    }

    /**
     * «Estos 3 días pagas S/ 4,703.00 en 6 compromisos.»
     *
     * Mismo armado que PayableWatch::headline(); se rehace aquí solo por el
     * formato del monto: allá S/ 184 va sin decimales porque es un asunto de
     * correo, y en estos avisos los importes van siempre con dos.
     */
    private static function titular(float $total, int $n, int $vencidos, int $dias): string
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

    /** «Droguería Andina — S/ 1,240.00, vence en 3 días (05/09)». */
    private static function linea(array $c): string
    {
        $etiqueta = trim((string) ($c['etiqueta'] ?? 'Compromiso')) ?: 'Compromiso';
        $detalle  = trim((string) ($c['detalle'] ?? ''));
        $fecha    = (string) ($c['fecha'] ?? '');
        $dm       = $fecha !== '' ? ' (' . date('d/m', strtotime($fecha)) . ')' : '';

        return $etiqueta
            . ($detalle !== '' ? ' ' . $detalle : '')
            . ' — ' . self::soles((float) ($c['monto'] ?? 0))
            // El «cuándo» sale de PayableWatch: es la redacción que el dueño ya
            // lee en el correo y en el calendario.
            . ', ' . PayableWatch::cuando((int) ($c['dias'] ?? 0)) . $dm;
    }

    /**
     * Lo que el sistema NO puede avisar se dice, no se rellena: una cuenta por
     * pagar sin fecha de vencimiento no entra a ninguna ventana, y callarla
     * daría una falsa sensación de estar al día.
     */
    private static function notaSinFecha(int $companyId): string
    {
        $sf = PayableAlertScanner::sinFecha($companyId);
        $n = (int) ($sf['n'] ?? 0);
        if ($n <= 0) return '';
        return '⚠️ ' . $n . ' cuenta' . ($n === 1 ? '' : 's') . ' por pagar ('
            . self::soles((float) ($sf['monto'] ?? 0)) . ') no tiene' . ($n === 1 ? '' : 'n')
            . ' fecha de vencimiento, así que no entra' . ($n === 1 ? '' : 'n')
            . ' a este aviso. Agéndala' . ($n === 1 ? '' : 's') . ' en el calendario. ';
    }

    private static function soles(float $v): string
    {
        return 'S/ ' . number_format($v, 2, '.', ',');
    }
}
