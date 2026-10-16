<?php

namespace App\Support\Qa;

use App\Http\Controllers\Api\MorningReportController;
use App\Support\Avisos\Cola;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;

/**
 * Aviso de una corrida de consumo de servicios (panel «Pruebas por módulo»).
 *
 * ── A QUIÉN Y CUÁNDO ────────────────────────────────────────────────────────
 *
 * · Corrida MANUAL (el botón del panel): avisa SIEMPRE, al WhatsApp y al correo
 *   del gerente de la compañía que corrió. Es un acto deliberado de alguien
 *   mirando el panel; callarse el resultado sería lo raro.
 * · Corrida del CRON (`qa:services`): avisa SOLO cuando falla (algún 5xx o la
 *   corrida no completó), y con un freno de 6 h para no inundar el chat cada
 *   intervalo. El éxito del cron es rutina y no se anuncia.
 *
 * Destinatarios, por compañía —nunca un literal compartido en multiempresa—:
 * · WhatsApp: `WhatsApp::destino($companyId)` (Configuración de la empresa o
 *   `companies.telefono`), la misma puerta que usan los demás avisos.
 * · Correo: `MorningReportController::resolveRecipients($companyId)`, que ya
 *   resuelve «correo de la empresa → respaldo del servidor → usuarios».
 *
 * ── POR QUÉ NO SE LLAMA A WHATSAPP DE FRENTE ────────────────────────────────
 *
 * Enviar es lento y falla; encolar es barato y nunca falla. Así que se ENCOLA
 * (Cola::encolar) y se intenta drenar en el acto acotado a este aviso. Si el
 * envío no sale, la fila queda pendiente y el programador (`avisos:despachar`,
 * cada 10 min) la reintenta: el gerente se entera igual, más tarde. Nada de
 * esto lanza: un aviso caído no puede tumbar la corrida ni el panel.
 */
class AvisoQa
{
    /** Clave del aviso en la cola (no está en el Catálogo: se encola a mano). */
    private const AVISO = 'qa';

    /** Horas entre avisos de fallo del cron mientras siga fallando. */
    private const HORAS_ENTRE_FALLOS = 6;

    /** Cuántos servicios que fallan se listan antes de resumir «y N más». */
    private const MAX_LISTADOS = 8;

    /**
     * @param int    $companyId  Compañía que corrió.
     * @param array  $reporte    Reporte de ApiServiceSmoke::correr().
     * @param string $origen     'manual' (avisa siempre) | 'cron' (solo fallo).
     */
    public static function notificar(int $companyId, array $reporte, string $origen = 'manual'): void
    {
        try {
            $esCron = $origen === 'cron';

            if ($esCron) {
                if (! self::fallo($reporte)) return;
                if (self::avisadoHacePoco($companyId)) return;
            }

            $marca = self::marca($companyId);
            $texto = self::texto($marca, $reporte, $esCron);
            $html  = self::html($marca, $reporte, $esCron);

            self::porWhatsApp($companyId, $texto);
            self::porCorreo($companyId, $html, $marca, self::fallo($reporte));

            // La marca se pone al final y solo si todo salió sin lanzar: si el
            // proceso muere a media notificación, el siguiente pase reintenta.
            if ($esCron) {
                GlobalSetting::set(self::claveMarca($companyId), now()->toDateTimeString());
            }
        } catch (\Throwable $e) {
            Log::warning('QA aviso: no se pudo notificar la corrida: ' . $e->getMessage());
        }
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Canales
    // ════════════════════════════════════════════════════════════════════════

    private static function porWhatsApp(int $companyId, string $texto): void
    {
        try {
            if (! WhatsApp::configurado()) return;

            $destino = WhatsApp::destino($companyId);
            if (! $destino) {
                Log::warning("QA aviso: c{$companyId} sin teléfono válido para WhatsApp.");
                return;
            }

            // Sin dedupe: cada corrida notificada es un hecho nuevo.
            Cola::encolar($companyId, self::AVISO, $destino, $texto, null, 1);
            // Intento inmediato, acotado a este aviso y sin pausa (es un solo
            // mensaje). Lo que no salga queda pendiente y lo reintenta el cron.
            Cola::drenar(5, 0, 0, $companyId, self::AVISO);
        } catch (\Throwable $e) {
            Log::warning('QA aviso: WhatsApp no enviado: ' . $e->getMessage());
        }
    }

    private static function porCorreo(int $companyId, string $html, string $marca, bool $fallo): void
    {
        try {
            $destinos = MorningReportController::resolveRecipients($companyId);
            if (! $destinos) {
                Log::warning("QA aviso: c{$companyId} sin correo configurado.");
                return;
            }

            $asunto = ($fallo ? '⚠️ Pruebas con fallas — ' : '🧪 Pruebas del sistema — ') . $marca;
            // Se reusa el envoltorio de `emails.panico`: solo vuelca el HTML ya
            // armado, igual que hace la sesión caída o el fraude.
            Mail::send('emails.panico', ['html' => $html], function ($m) use ($destinos, $asunto) {
                $m->to($destinos)->subject($asunto);
            });
        } catch (\Throwable $e) {
            Log::warning('QA aviso: correo no enviado: ' . $e->getMessage());
        }
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Contenido
    // ════════════════════════════════════════════════════════════════════════

    /** Un fallo real es un 5xx o una corrida que no llegó a completar. */
    private static function fallo(array $reporte): bool
    {
        return ! ($reporte['ok'] ?? false) || (int) ($reporte['resumen']['error'] ?? 0) > 0;
    }

    private static function texto(string $marca, array $reporte, bool $esCron): string
    {
        $r      = $reporte['resumen'] ?? [];
        $total  = (int) ($r['total'] ?? 0);
        $ok     = (int) ($r['ok'] ?? 0);
        $err    = (int) ($r['error'] ?? 0);
        $pend   = (int) ($r['pendiente'] ?? 0);
        $fallas = self::fallas($reporte);

        $lineas = [
            ($esCron ? '⚠️ *Pruebas con fallas*' : '🧪 *Pruebas del sistema*') . ' — ' . $marca,
            '',
            ($esCron ? 'Corrida automática' : 'Corrida manual') . ' · ' . self::fechaLima($reporte['generado'] ?? null),
            'Servicios: ' . $total,
            '✅ Responden: ' . $ok,
        ];
        if ($err > 0)  $lineas[] = '❌ Con error: ' . $err;
        if ($pend > 0) $lineas[] = '⚠️ Pendientes: ' . $pend;

        if ($fallas) {
            $lineas[] = '';
            $lineas[] = 'Fallan:';
            foreach (array_slice($fallas, 0, self::MAX_LISTADOS) as $f) {
                $lineas[] = '• ' . $f['servicio'] . ($f['http'] ? ' — HTTP ' . $f['http'] : '');
            }
            $resto = count($fallas) - self::MAX_LISTADOS;
            if ($resto > 0) $lineas[] = '• … y ' . $resto . ' más';
            $lineas[] = '';
            $lineas[] = 'Revisa el detalle en Pruebas por módulo.';
        }

        return implode("\n", $lineas);
    }

    /** Servicios que fallaron (5xx), con su ruta y código para poder buscar. */
    private static function fallas(array $reporte): array
    {
        $out = [];
        foreach ($reporte['modulos'] ?? [] as $m) {
            foreach ($m['casos'] ?? [] as $c) {
                if (($c['resultado'] ?? '') !== 'error') continue;
                $out[] = [
                    'servicio' => $c['vista'] ?? $c['titulo'] ?? '—',
                    'http'     => $c['http'] ?? null,
                ];
            }
        }
        return $out;
    }

    private static function html(string $marca, array $reporte, bool $esCron): string
    {
        $r      = $reporte['resumen'] ?? [];
        $total  = (int) ($r['total'] ?? 0);
        $ok     = (int) ($r['ok'] ?? 0);
        $err    = (int) ($r['error'] ?? 0);
        $pend   = (int) ($r['pendiente'] ?? 0);
        $fallas = self::fallas($reporte);

        $filas = '';
        foreach (array_slice($fallas, 0, 40) as $f) {
            $filas .= '<tr>'
                . '<td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;font-family:Menlo,Consolas,monospace;font-size:12px;color:#0f172a;">' . e($f['servicio']) . '</td>'
                . '<td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#b91c1c;text-align:right;white-space:nowrap;">' . ($f['http'] ? 'HTTP ' . (int) $f['http'] : '—') . '</td>'
                . '</tr>';
        }
        if (count($fallas) > 40) {
            $filas .= '<tr><td colspan="2" style="padding:6px 10px;font-size:12px;color:#64748b;">… y ' . (count($fallas) - 40) . ' más</td></tr>';
        }

        $tabla = $filas
            ? '<p style="margin:16px 0 6px;font-size:14px;color:#0f172a;"><strong>Servicios que fallan</strong></p>'
              . '<table style="width:100%;border-collapse:collapse;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">' . $filas . '</table>'
            : '';

        return '<div style="max-width:600px;margin:0 auto;padding:24px;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;">'
            . '<div style="background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:24px;">'
            . '<p style="margin:0 0 6px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:' . ($esCron ? '#b91c1c' : '#067a6f') . ';">'
            . ($esCron ? 'Pruebas con fallas' : 'Pruebas del sistema') . '</p>'
            . '<h1 style="margin:0 0 6px;font-size:20px;color:#0f172a;">' . e($marca) . '</h1>'
            . '<p style="margin:0 0 16px;font-size:14px;color:#64748b;">'
            . ($esCron ? 'Corrida automática' : 'Corrida manual') . ' · ' . e(self::fechaLima($reporte['generado'] ?? null)) . '</p>'
            . '<p style="margin:0 0 4px;font-size:15px;color:#334155;">Se consumieron <strong>' . $total . '</strong> servicios:</p>'
            . '<ul style="margin:8px 0 0 18px;padding:0;font-size:15px;color:#334155;line-height:1.7;">'
            . '<li>Responden: <strong style="color:#047857;">' . $ok . '</strong></li>'
            . ($err > 0 ? '<li>Con error: <strong style="color:#b91c1c;">' . $err . '</strong></li>' : '')
            . ($pend > 0 ? '<li>Pendientes: <strong style="color:#c2780a;">' . $pend . '</strong></li>' : '')
            . '</ul>'
            . $tabla
            . '<p style="margin:18px 0 0;font-size:13px;color:#64748b;">Detalle completo en <strong>Pruebas por módulo</strong>.</p>'
            . '</div></div>';
    }

    // ════════════════════════════════════════════════════════════════════════
    //  Apoyo
    // ════════════════════════════════════════════════════════════════════════

    private static function fechaLima(?string $iso): string
    {
        if (! $iso) return '—';
        try {
            return Carbon::parse($iso)->timezone('America/Lima')->format('d/m/Y H:i');
        } catch (\Throwable $e) {
            return '—';
        }
    }

    private static function marca(int $companyId): string
    {
        if (! Schema::hasTable('companies')) return 'tu negocio';
        $co = DB::table('companies')->where('id', $companyId)->first();
        if (! $co) return 'tu negocio';
        $n = trim((string) ($co->nombre_comercial ?? '')) ?: trim((string) ($co->razon_social ?? ''));
        return $n !== '' ? $n : 'tu negocio';
    }

    private static function claveMarca(int $companyId): string
    {
        return "qa.aviso.c{$companyId}.ultimo_fallo";
    }

    private static function avisadoHacePoco(int $companyId): bool
    {
        $marca = trim((string) GlobalSetting::get(self::claveMarca($companyId)));
        if ($marca === '') return false;
        $ts = strtotime($marca);
        return $ts && (time() - $ts) < self::HORAS_ENTRE_FALLOS * 3600;
    }
}
