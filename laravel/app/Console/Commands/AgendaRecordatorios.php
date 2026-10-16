<?php

namespace App\Console\Commands;

use App\Http\Controllers\Api\AgendaCitaController;
use App\Support\Avisos\Cola;
use App\Support\Botica\AgendaApp;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Recordatorios de la agenda de servicios. Corre cada 10 min por el scheduler:
 * - La VÍSPERA (desde las 5 p. m.): cita de mañana, pendiente y sin recordar
 *   → «responde 1 para confirmar o 2 para cambiar», estado recordada.
 * - DOS HORAS ANTES: cita de hoy aún viva → segundo toque, una sola vez.
 * El sello en la fila (recordatorio_*_at) hace las corridas idempotentes.
 */
class AgendaRecordatorios extends Command
{
    protected $signature = 'agenda:recordatorios';
    protected $description = 'Envía los recordatorios de citas de la agenda de servicios';

    public function handle(): int
    {
        if (! Schema::hasTable('agenda_citas')) {
            $this->line('Sin tabla agenda_citas en esta instancia.');
            return 0;
        }

        $enviados = 0;
        $empresas = DB::table('agenda_citas')->distinct()->pluck('company_id');

        foreach ($empresas as $cid) {
            $cid = (int) $cid;
            if (! AgendaApp::activa($cid)) continue;

            try {
                $marca = DB::table('companies')->where('id', $cid)->value('nombre_comercial')
                    ?: DB::table('companies')->where('id', $cid)->value('razon_social') ?: 'la botica';

                // ── Víspera (desde las 17:00) ──
                if (now()->hour >= 17) {
                    $citas = DB::table('agenda_citas')->where('company_id', $cid)
                        ->where('fecha', now()->addDay()->toDateString())
                        ->where('estado', 'pendiente')->whereNull('recordatorio_enviado_at')
                        ->whereNotNull('numero')->limit(50)->get();
                    foreach ($citas as $c) {
                        Cola::encolar($cid, 'agenda', $c->numero,
                            AgendaCitaController::textoRecordatorio($c, $marca, false),
                            "agenda:v:{$c->id}", 24);
                        DB::table('agenda_citas')->where('id', $c->id)->update([
                            'estado' => 'recordada', 'recordatorio_enviado_at' => now(), 'updated_at' => now(),
                        ]);
                        $enviados++;
                    }
                }

                // ── Dos horas antes ──
                $ventana = now()->addHours(2)->format('H:i');
                $citas = DB::table('agenda_citas')->where('company_id', $cid)
                    ->where('fecha', now()->toDateString())
                    ->whereIn('estado', ['pendiente', 'recordada', 'confirmada'])
                    ->whereNull('recordatorio2_enviado_at')
                    ->where('hora', '>=', now()->format('H:i'))
                    ->where('hora', '<=', $ventana)
                    ->whereNotNull('numero')->limit(50)->get();
                foreach ($citas as $c) {
                    Cola::encolar($cid, 'agenda', $c->numero,
                        AgendaCitaController::textoRecordatorio($c, $marca, true),
                        "agenda:h:{$c->id}", 24);
                    DB::table('agenda_citas')->where('id', $c->id)->update([
                        'estado' => $c->estado === 'pendiente' ? 'recordada' : $c->estado,
                        'recordatorio2_enviado_at' => now(), 'updated_at' => now(),
                    ]);
                    $enviados++;
                }

                if ($enviados) Cola::drenar(60, 2, 5, $cid, 'agenda');
            } catch (\Throwable $e) {
                Log::warning("agenda:recordatorios c{$cid}: " . $e->getMessage());
            }
        }

        $this->line("Recordatorios encolados: {$enviados}.");
        return 0;
    }
}
