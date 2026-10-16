<?php
namespace App\Support\Avisos;

use App\Http\Controllers\Api\MorningReportController;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;

/**
 * La sesión de WhatsApp se cayó.
 *
 * LA PARADOJA, y cómo se resuelve: este aviso avisa de que WhatsApp no
 * funciona. Mandarlo por WhatsApp sería el único aviso del sistema con la
 * garantía de no llegar nunca — se quedaría en la cola esperando justo al
 * canal que se está reportando como muerto. Así que sale por CORREO, por el
 * mismo SMTP que ya usan el botón de pánico y el reporte matutino, a los
 * mismos destinatarios que el reporte matutino
 * (MorningReportController::resolveRecipients: correo de la empresa → variable
 * del servidor → usuarios con correo). Por eso `mensajes()` devuelve [] en
 * operación normal: no hay nada que encolar, el aviso ya salió.
 *
 * Importa avisar rápido porque una sesión caída NO da error hasta que se
 * intenta enviar: el teléfono se desvinculó, los avisos se van acumulando en
 * la cola y nadie se entera hasta que alguien nota que hace días que no llega
 * nada.
 */
class SesionCaidaAviso implements Aviso
{
    /**
     * Horas entre correos mientras dure la caída.
     *
     * El comando corre en continuo —cada pocos minutos—, así que sin freno
     * serían decenas de correos idénticos al día por un problema que se
     * arregla escaneando un QR una sola vez. Seis horas es aproximadamente
     * «te lo recuerdo dos o tres veces en la jornada»: suficiente para que no
     * se pase por alto, poco para que nadie mande el remitente a spam —y si
     * el correo del sistema cae en spam, se pierde también el del pánico.
     */
    private const HORAS_ENTRE_CORREOS = 6;

    /** Estados que NO son una caída. */
    private const ESTADOS_OK = ['open'];

    public static function clave(): string { return 'sesion_caida'; }
    public static function titulo(): string { return 'WhatsApp desconectado'; }
    public static function descripcion(): string
    {
        return 'Avisa POR CORREO cuando el teléfono se desvincula y los mensajes dejan de salir. '
            . 'Por WhatsApp no podría avisarte: es justo lo que está caído.';
    }
    public static function publico(): string { return 'dueno'; }
    public static function porDefecto(): bool { return true; }
    public static function frecuencia(): string { return 'continuo'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $cfg = WhatsApp::config($companyId);

            // Sin servidor o con WhatsApp apagado no hay sesión que vigilar, y
            // avisar de la caída de un canal que la empresa no usa es ruido.
            if (! $cfg['configurado'] || ! $cfg['enabled']) return [];

            $estado = WhatsApp::estado($companyId);
            $caida  = ! in_array($estado, self::ESTADOS_OK, true);

            if ($ejemplo) {
                // El «Probar» va al teléfono del dueño y usa el estado REAL.
                // Si está conectado, el mensaje llega y eso mismo prueba que
                // la vigilancia funciona; si está caído, no llegará — que es
                // exactamente lo que este aviso existe para contar, y por eso
                // el texto explica que en ese caso el aviso sale por correo.
                $destino = WhatsApp::destino($companyId);
                if (! $destino) return [];
                return [['numero' => $destino, 'texto' => self::textoEjemplo($companyId, $estado, $caida)]];
            }

            if (! $caida) {
                // Se limpia la marca al reconectar: si no, una segunda caída
                // dentro de las 6 h siguientes pasaría en silencio.
                GlobalSetting::set(self::claveMarca($companyId), '');
                return [];
            }

            if (self::avisadoHacePoco($companyId)) return [];

            self::enviarCorreo($companyId, $estado);

            // Nada que encolar: este aviso no viaja por WhatsApp.
            return [];
        } catch (\Throwable $e) {
            return [];
        }
    }

    private static function claveMarca(int $companyId): string
    {
        return "aviso.c{$companyId}.sesion_caida.ultimo_correo";
    }

    private static function avisadoHacePoco(int $companyId): bool
    {
        $marca = trim((string) GlobalSetting::get(self::claveMarca($companyId)));
        if ($marca === '') return false;

        $ts = strtotime($marca);
        return $ts && (time() - $ts) < self::HORAS_ENTRE_CORREOS * 3600;
    }

    private static function enviarCorreo(int $companyId, string $estado): void
    {
        $destinos = MorningReportController::resolveRecipients($companyId);
        if (! $destinos) {
            Log::warning("WhatsApp: sesión caída en c{$companyId} y no hay correo donde avisar.");
            return;
        }

        $marca     = self::marca($companyId);
        $pendientes = self::pendientes($companyId);

        try {
            $html = self::html($marca, $estado, $pendientes);
            // Se reusa la plantilla del botón de pánico: es un envoltorio que
            // solo vuelca el HTML ya armado, igual que emails/fraude. Crear
            // una plantilla nueva para el mismo envoltorio sería un archivo
            // más que mantener sin ninguna diferencia visible.
            Mail::send('emails.panico', ['html' => $html], function ($m) use ($destinos, $marca) {
                $m->to($destinos)->subject('⚠️ WhatsApp desconectado — ' . $marca);
            });
            // La marca se pone solo si el correo salió: si el SMTP falló, el
            // siguiente pase debe volver a intentarlo, no callarse 6 horas.
            GlobalSetting::set(self::claveMarca($companyId), now()->toDateTimeString());
        } catch (\Throwable $e) {
            Log::warning("WhatsApp: no se pudo avisar por correo la sesión caída de c{$companyId}: " . $e->getMessage());
        }
    }

    /** Cuántos avisos están esperando en la cola: es la medida del daño. */
    private static function pendientes(int $companyId): int
    {
        if (! Schema::hasTable('whatsapp_queue')) return 0;

        return (int) DB::table('whatsapp_queue')
            ->where('company_id', $companyId)      // DB::table() no aplica el scope de Eloquent
            ->where('estado', 'pendiente')
            ->count();
    }

    private static function marca(int $companyId): string
    {
        if (! Schema::hasTable('companies')) return 'tu negocio';
        $co = DB::table('companies')->where('id', $companyId)->first();
        if (! $co) return 'tu negocio';
        $n = trim((string) ($co->nombre_comercial ?? '')) ?: trim((string) ($co->razon_social ?? ''));
        return $n !== '' ? $n : 'tu negocio';
    }

    /** Qué significa cada estado en castellano, para no mandar jerga. */
    private static function explicar(string $estado): string
    {
        switch ($estado) {
            case 'close':
            case 'closed':
                return 'el teléfono se desvinculó de la sesión';
            case 'connecting':
                return 'la sesión está intentando reconectar y todavía no manda';
            case 'sin_respuesta':
                return 'el servidor de WhatsApp no responde';
            case 'sin_configurar':
                return 'el servidor de WhatsApp no está configurado';
            default:
                return "la sesión figura como «{$estado}»";
        }
    }

    private static function html(string $marca, string $estado, int $pendientes): string
    {
        $cola = $pendientes > 0
            ? '<p style="margin:0 0 14px;font-size:15px;color:#334155;">Hay <strong>' . $pendientes
              . '</strong> aviso(s) esperando en la cola. Se enviarán solos en cuanto reconectes.</p>'
            : '';

        return '<div style="max-width:560px;margin:0 auto;padding:24px;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;">'
            . '<div style="background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:24px;">'
            . '<p style="margin:0 0 6px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#b91c1c;">WhatsApp desconectado</p>'
            . '<h1 style="margin:0 0 16px;font-size:20px;color:#0f172a;">' . e($marca) . ' no está enviando avisos</h1>'
            . '<p style="margin:0 0 14px;font-size:15px;color:#334155;">Revisamos la sesión y ' . e(self::explicar($estado)) . '.</p>'
            . $cola
            . '<p style="margin:0 0 6px;font-size:15px;color:#334155;"><strong>Cómo se arregla:</strong></p>'
            . '<ol style="margin:0 0 16px 18px;padding:0;font-size:15px;color:#334155;line-height:1.6;">'
            . '<li>Entra a Configuración → WhatsApp.</li>'
            . '<li>Escanea el código QR con el teléfono del negocio.</li>'
            . '<li>Deja ese teléfono con datos o wifi: si se apaga, la sesión se vuelve a caer.</li>'
            . '</ol>'
            . '<p style="margin:0;font-size:13px;color:#64748b;">Este correo se repite cada ' . self::HORAS_ENTRE_CORREOS
            . ' horas mientras dure la desconexión. Te llega por correo porque por WhatsApp no saldría.</p>'
            . '</div></div>';
    }

    private static function textoEjemplo(int $companyId, string $estado, bool $caida): string
    {
        if (! $caida) {
            return "✅ *WhatsApp conectado*\n\nLa sesión está activa y los avisos están saliendo. "
                . "Si algún día se desconecta, te aviso por CORREO: por acá no podría.";
        }

        $destinos = MorningReportController::resolveRecipients($companyId);
        $lista = $destinos ? implode(', ', array_slice($destinos, 0, 3)) : 'nadie (no hay correo configurado)';

        return "⚠️ *WhatsApp desconectado*\n\nAhora mismo " . self::explicar($estado) . ", así que este mensaje "
            . "de prueba probablemente no te llegue.\n\nCuando pasa de verdad el aviso sale por CORREO a: "
            . $lista . ".";
    }
}
