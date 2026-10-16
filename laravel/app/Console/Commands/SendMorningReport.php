<?php

namespace App\Console\Commands;

use App\Http\Controllers\Api\MorningReportController;
use App\Support\WhatsApp;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;

/**
 * Envía el reporte matutino a cada empresa activa. Best-effort: si el canal no
 * está configurado (o falla), no rompe — solo lo registra.
 *
 * Dos canales, con --via:
 *   correo   (por defecto) → usuarios de la empresa con correo + REPORT_EMAIL
 *   whatsapp             → al teléfono de la empresa, con enlace al resumen
 *
 * Van en HORARIOS DISTINTOS y como ejecuciones separadas a propósito: si
 * compartieran una, un fallo de WhatsApp podría llevarse por delante el correo
 * que hoy funciona.
 *
 * El resumen se calcula UNA vez por empresa y se guarda como instantánea: el
 * enlace que viaja por WhatsApp tiene que enseñar los números del día en que se
 * mandó, no los de cuando alguien lo abra.
 */
class SendMorningReport extends Command
{
    protected $signature = 'report:morning
        {--company= : Solo esta empresa (id)}
        {--via=correo : Canal de envío: correo | whatsapp}';
    protected $description = 'Envía el reporte matutino (ventas, stock, vencimientos, top 10) por correo o WhatsApp.';

    public function handle(): int
    {
        $companies = DB::table('companies')->where('is_active', true)
            ->when($this->option('company'), fn ($q, $c) => $q->where('id', $c))
            ->get(['id', 'razon_social', 'nombre_comercial']);

        $via = strtolower(trim((string) $this->option('via'))) ?: 'correo';
        if (! in_array($via, ['correo', 'whatsapp'], true)) {
            $this->error("Canal desconocido: «{$via}». Usa correo o whatsapp.");
            return 1;
        }

        $ctrl = new MorningReportController();
        $fecha = now()->toDateString();

        foreach ($companies as $co) {
            $id = (int) $co->id;
            $marca = $co->nombre_comercial ?? $co->razon_social ?? 'Tu negocio';

            try {
                $brief = $ctrl->buildBrief($id);
                $html  = MorningReportController::renderHtml($brief, $marca);
                $texto = MorningReportController::toText($brief);

                // La instantánea se guarda SIEMPRE, mande por donde mande: es lo
                // que sostiene el enlace público y el histórico.
                MorningReportController::guardarSnapshot($id, $fecha, $html, $texto);

                if ($via === 'whatsapp') {
                    $this->porWhatsApp($id, $marca, $texto, $fecha);
                    continue;
                }

                // El dueño pudo apagar el envío automático desde la pantalla del
                // reporte. La instantánea igual se guardó arriba (sostiene el
                // enlace público); solo se omite el correo.
                if (! \App\Http\Controllers\Api\MorningReportController::programadoDe($id)) {
                    $this->info("[{$id}] envío automático apagado por el dueño, omitido.");
                    continue;
                }

                $recipients = MorningReportController::resolveRecipients($id);
                if (! $recipients) { $this->info("[{$id}] sin destinatarios, omitido."); continue; }
                Mail::send('emails.morning', ['html' => $html, 'text' => $texto], function ($m) use ($recipients, $marca) {
                    $m->to($recipients)->subject('☀️ Reporte matutino — ' . $marca);
                });
                MorningReportController::registrarEnvio($id, 'correo', $recipients, true);
                $this->info("[{$id}] enviado a " . count($recipients) . ' destinatario(s).');
            } catch (\Throwable $e) {
                MorningReportController::registrarEnvio($id, 'correo', $recipients ?? [], false, $e->getMessage());
                $this->warn("[{$id}] no enviado: " . $e->getMessage());
            }
        }
        return 0;
    }

    /**
     * Envío por WhatsApp al teléfono de la empresa.
     *
     * Se comprueba el interruptor de la empresa antes que nada: encenderlo para
     * todas porque una lo pidió sería mandar mensajes que nadie autorizó.
     */
    private function porWhatsApp(int $id, string $marca, string $texto, string $fecha): void
    {
        $cfg = WhatsApp::config($id);

        if (! $cfg['configurado']) {
            $this->warn("[{$id}] WhatsApp sin configurar en el servidor (EVOLUTION_URL / EVOLUTION_API_KEY).");
            return;
        }
        if (! $cfg['enabled']) {
            $this->line("[{$id}] WhatsApp apagado para esta empresa, omitido.");
            return;
        }

        $destino = WhatsApp::destino($id);
        if (! $destino) {
            $msg = 'sin teléfono válido en Configuración';
            $this->warn("[{$id}] {$msg}.");
            MorningReportController::marcarEnvio($id, $fecha, false, null, $msg);
            return;
        }

        // Aviso temprano si la sesión se cayó: sin esto el fallo solo se vería
        // cuando ya se perdió el resumen del día.
        $estado = WhatsApp::estado($id);
        if ($estado !== 'open') {
            $msg = "la sesión de WhatsApp no está conectada (estado: {$estado})";
            $this->warn("[{$id}] {$msg}.");
            MorningReportController::marcarEnvio($id, $fecha, false, $destino, $msg);
            return;
        }

        $enlace = MorningReportController::publicUrl($id, $fecha, MorningReportController::hostDe($id));
        $mensaje = "*{$marca}* — resumen de hoy\n\n{$texto}\n\nVer el detalle completo:\n{$enlace}";

        [$ok, $error] = WhatsApp::enviar($id, $destino, $mensaje);
        MorningReportController::marcarEnvio($id, $fecha, $ok, $destino, $error);
        MorningReportController::registrarEnvio($id, 'whatsapp', $destino ? [$destino] : [], $ok, $error);

        if ($ok) {
            $this->info("[{$id}] WhatsApp enviado a {$destino}.");
        } else {
            $this->warn("[{$id}] WhatsApp no enviado: {$error}");
        }
    }

}
