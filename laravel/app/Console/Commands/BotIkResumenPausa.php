<?php

namespace App\Console\Commands;

use App\Support\Avisos\Cola;
use App\Support\Botica\Bot\Config;
use App\Support\Botica\Bot\Pausa;
use App\Support\Botica\PagoWhatsApp;
use App\Support\WhatsApp;
use Carbon\Carbon;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Resumen de lo que pasó durante la pausa semanal (viernes 18:00 → sábado
 * 18:00, hora de Lima) para el dueño: cuántos clientes escribieron y cuántas
 * órdenes esperan. Se programa el sábado a las 18:00; solo sale si el bot de la
 * empresa está encendido y su derivación avisa (Config derivacion.avisar).
 */
class BotIkResumenPausa extends Command
{
    protected $signature = 'bot-ik:resumen-pausa {--company= : Solo esta empresa (id)} {--simular : Muestra el texto sin encolar}';

    protected $description = 'Encola al dueño el resumen de la pausa semanal del bot de ventas.';

    public function handle(): int
    {
        $ids = DB::table('companies')->where('is_active', true)
            ->when($this->option('company'), fn ($q, $c) => $q->where('id', $c))->pluck('id');
        foreach ($ids as $cid) {
            $cid = (int) $cid;
            if (! Config::activo($cid)) continue;
            $cfg = Config::de($cid);
            if (empty($cfg['derivacion']['avisar']) || empty($cfg['pausa']['activa'])) continue;
            $dest = WhatsApp::destino($cid);
            if (! $dest) { $this->warn("[{$cid}] sin número destino"); continue; }

            $fin = Carbon::now(Pausa::TZ);
            $ini = $this->inicio($cfg, $fin);
            $texto = $this->texto($cid, $ini, $fin);
            if ($this->option('simular')) { $this->line("[{$cid}] → {$dest}\n{$texto}\n"); continue; }
            Cola::encolar($cid, 'bot_resumen_pausa', $dest, $texto, 'bot-resumen-pausa:' . $fin->toDateString(), 12);
            Cola::drenar(5, 0, 0, $cid, 'bot_resumen_pausa');
            $this->info("[{$cid}] resumen encolado");
        }
        return self::SUCCESS;
    }

    /** Inicio de la pausa que acaba de terminar (hoy es el día de cierre: mismo cálculo que Pausa). */
    private function inicio(array $cfg, Carbon $fin): Carbon
    {
        $p = $cfg['pausa'];
        [$h, $m] = array_map('intval', explode(':', (string) $p['desde_hora']) + [0, 0]);
        $ini = $fin->copy()->setTime($h, $m, 0);
        for ($i = 0; $i < 8 && $ini->dayOfWeek !== (int) $p['desde_dia']; $i++) $ini->subDay();
        return $ini->gt($fin) ? $ini->subWeek() : $ini;
    }

    private function texto(int $cid, Carbon $ini, Carbon $fin): string
    {
        $clientes = Schema::hasTable('whatsapp_conversaciones') ? DB::table('whatsapp_conversaciones')->where('company_id', $cid)
            ->whereBetween('ultimo_mensaje_at', [$ini->format('Y-m-d H:i:s'), $fin->format('Y-m-d H:i:s')])->orderBy('ultimo_mensaje_at')->get(['numero', 'nombre', 'etapa']) : collect();
        $pendientes = Schema::hasTable('wa_pedidos') ? DB::table('wa_pedidos')->where('company_id', $cid)->whereIn('estado', ['web', 'por_validar'])->count() : 0;

        $l = ['📋 *Resumen de la pausa* (' . $ini->format('d/m H:i') . ' a ' . $fin->format('d/m H:i') . ')', ''];
        $l[] = '👥 Clientes que escribieron: ' . $clientes->count();
        foreach ($clientes->take(10) as $c) $l[] = '• +' . $c->numero . ($c->nombre ? ' (' . $c->nombre . ')' : '') . ' · ' . $c->etapa;
        if ($clientes->count() > 10) $l[] = '… y ' . ($clientes->count() - 10) . ' más en la bandeja.';
        $l[] = '';
        $l[] = '🧾 Órdenes por atender (web o por validar): ' . $pendientes;
        $l[] = 'Ya puedes responderles: la pausa terminó.';
        return implode("\n", $l);
    }
}
