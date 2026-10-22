<?php

namespace App\Console\Commands;

use App\Support\Botica\Bot\Aprendizaje;
use App\Support\Botica\Bot\Config;
use Carbon\Carbon;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * Aprendizaje del bot (Bot\Aprendizaje): recolecta lo que no se entendió en los últimos días, lo analiza con Gemini y deja las
 * sugerencias pendientes de aprobación en Tienda → WhatsApp → Bot → Aprendizaje. Corre de noche (hora de Lima) desde el
 * programador y SOLO en las empresas que encendieron `ia.aprendizaje` (apagado por defecto). Tiene tope de llamadas por corrida y por día.
 *
 *   php artisan bot:aprender [--empresa=2] [--dias=2] [--tope=40] [--solo-recolectar]
 */
class BotAprender extends Command
{
    protected $signature = 'bot:aprender {--empresa= : Solo esta empresa (id)} {--dias=2 : Cuántos días hacia atrás} {--tope=40 : Casos como máximo por corrida} {--solo-recolectar : Guarda los casos sin llamar a Gemini}';

    protected $description = 'Analiza con Gemini lo que el bot de ventas no entendió y deja sugerencias para aprobar (Aprendizaje).';

    public function handle(): int
    {
        if (! Aprendizaje::disponible()) { $this->warn('Falta la migración de bot_aprendizaje.'); return self::SUCCESS; }
        $ids = DB::table('companies')->where('is_active', true)->when($this->option('empresa'), fn ($q, $c) => $q->where('id', (int) $c))->pluck('id');
        $dias = max(1, min(14, (int) $this->option('dias')));
        $tope = max(1, min(200, (int) $this->option('tope')));
        foreach ($ids as $cid) {
            $cid = (int) $cid;
            if (! $this->option('empresa') && (! Config::activo($cid) || ! Aprendizaje::encendido($cid))) continue;     // sin pedirlo, solo las que lo encendieron
            if ($this->option('empresa') && ! Aprendizaje::encendido($cid) && ! $this->option('solo-recolectar')) {
                $this->warn("[{$cid}] «Aprendizaje (Gemini)» está apagado en la configuración del bot: no se llama a Gemini.");
                continue;
            }
            $r = Aprendizaje::analizar($cid, Carbon::now()->subDays($dias), $tope, ['sin_gemini' => (bool) $this->option('solo-recolectar')]);
            $this->info(sprintf('[%d] turnos %d · casos nuevos %d (+%d repetidos) · enviados %d · sugeridos %d · llamadas %d · tokens %d · %d ms%s%s',
                $cid, $r['turnos'], $r['nuevos'], $r['actualizados'], $r['enviados'], $r['sugeridos'], $r['llamadas'], $r['tokens'], $r['ms'],
                $r['error'] ? ' · error ' . $r['error'] : '', $r['aviso'] ? ' · ' . $r['aviso'] : ''));
        }
        return self::SUCCESS;
    }
}
