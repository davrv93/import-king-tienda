<?php

namespace App\Console\Commands;

use App\Http\Controllers\Api\MorningReportController;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;

/**
 * Despacha el reporte del negocio a la HORA que cada empresa configuró desde
 * su pantalla (Reporte → «enviar automático a las HH:MM»).
 *
 * Corre cada minuto (lo llama el programador de Laravel). Para cada empresa con
 * una hora propia configurada, si la hora de Lima coincide y aún no se envió
 * hoy, manda el correo a sus destinatarios. Reemplaza a los crons fijos: la
 * hora la manda el dueño, no el servidor.
 *
 * DEDUPE por día: se marca `report.c{id}.ultimo_dia` para no reenviar aunque el
 * comando corra 60 veces dentro del minuto configurado.
 */
class SendScheduledReports extends Command
{
    protected $signature = 'report:programados';
    protected $description = 'Envía el reporte del negocio a la hora que cada empresa configuró.';

    public function handle(): int
    {
        if (! Schema::hasTable('companies') || ! class_exists(\App\Support\GlobalSetting::class)) return 0;

        $ahora = now();                 // TZ America/Lima (config/app.php)
        $hhmm  = $ahora->format('H:i');
        $hoy   = $ahora->toDateString();

        foreach (DB::table('companies')->where('is_active', true)->pluck('id') as $tid) {
            $tid = (int) $tid;
            $hora = trim((string) \App\Support\GlobalSetting::get("report.c{$tid}.hora"));
            if ($hora === '' || $hora !== $hhmm) continue;               // sin hora propia, o aún no toca
            if (! MorningReportController::programadoDe($tid)) continue;  // el dueño lo pausó
            if (\App\Support\GlobalSetting::get("report.c{$tid}.ultimo_dia") === $hoy) continue; // ya salió hoy

            $recipients = MorningReportController::resolveRecipients($tid);
            if (! $recipients) { $this->info("[{$tid}] sin destinatarios, omitido."); continue; }

            try {
                $co = DB::table('companies')->where('id', $tid)->first();
                $marca = $co->nombre_comercial ?? $co->razon_social ?? 'Tu negocio';
                $ctrl = app(MorningReportController::class);
                $brief = $ctrl->buildBrief($tid);
                $html = MorningReportController::renderHtml($brief, $marca);
                $texto = MorningReportController::toText($brief);
                MorningReportController::guardarSnapshot($tid, $hoy, $html, $texto);

                $subject = ($ahora->hour >= 18 || $ahora->hour < 5) ? '🌙 Reporte nocturno — ' : '☀️ Reporte matutino — ';
                Mail::send('emails.morning', ['html' => $html, 'text' => $texto], function ($m) use ($recipients, $subject, $marca) {
                    $m->to($recipients)->subject($subject . $marca);
                });

                \App\Support\GlobalSetting::set("report.c{$tid}.ultimo_dia", $hoy);
                MorningReportController::registrarEnvio($tid, 'correo', $recipients, true);
                $this->info("[{$tid}] enviado a las {$hhmm} a " . count($recipients) . ' destinatario(s).');
            } catch (\Throwable $e) {
                MorningReportController::registrarEnvio($tid, 'correo', $recipients ?? [], false, $e->getMessage());
                $this->warn("[{$tid}] no enviado: " . $e->getMessage());
            }
        }
        return 0;
    }
}
