<?php

namespace App\Console\Commands;

use App\Support\Avisos\Catalogo;
use App\Support\Avisos\Cola;
use App\Support\Avisos\Procesador;
use App\Support\WhatsApp;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * Evalúa los avisos encendidos y encola lo que toque; después drena la cola.
 *
 * Encolar y enviar van en el MISMO comando pero en dos fases separadas a
 * propósito: si el envío falla o se corta, lo encolado sigue ahí y se
 * reintenta en la siguiente pasada. Si se enviara mientras se evalúa, un corte
 * a mitad dejaría avisos perdidos sin rastro.
 *
 * Los avisos de frecuencia 'evento' NO se evalúan aquí: los encola quien los
 * provoca (un cierre de caja, un reclamo entrante). Este comando solo mira los
 * 'diario' y 'continuo'.
 */
class DespacharAvisos extends Command
{
    protected $signature = 'avisos:despachar
        {--company= : Solo esta empresa (id)}
        {--frecuencia=todas : diario | mediodia | cortes | continuo | todas}
        {--solo-encolar : Encola pero no envía}
        {--min=15 : Pausa mínima entre envíos, en segundos}
        {--max=30 : Pausa máxima entre envíos, en segundos}';

    protected $description = 'Evalúa los avisos de WhatsApp encendidos y despacha la cola.';

    public function handle(): int
    {
        $companies = DB::table('companies')->where('is_active', true)
            ->when($this->option('company'), fn ($q, $c) => $q->where('id', $c))
            ->pluck('id');

        $frecuencia = (string) $this->option('frecuencia');
        $encolados = 0;

        foreach ($companies as $companyId) {
            $companyId = (int) $companyId;

            // El interruptor general de la empresa manda sobre todos los
            // avisos: sin él no se evalúa ni uno, y así apagar WhatsApp para
            // una botica es un solo gesto y no veintitantos.
            $cfg = WhatsApp::config($companyId);
            if (! $cfg['configurado'] || ! $cfg['enabled']) continue;

            // Esta empresa la procesa el pod Go (lo eligió la pantalla, el pod
            // late y su servidor es evolution-go): evaluarla aquí también
            // sería encolar cada aviso dos veces.
            if (Procesador::empresaEnGo($companyId)) continue;

            foreach (Catalogo::clases() as $clase) {
                if ($clase::frecuencia() === 'evento') continue;
                if ($frecuencia !== 'todas' && $clase::frecuencia() !== $frecuencia) continue;
                if (! Catalogo::activo($companyId, $clase::clave())) continue;

                try {
                    foreach ($clase::mensajes($companyId, false) as $m) {
                        if (empty($m['numero']) || empty($m['texto'])) continue;
                        $ok = Cola::encolar(
                            $companyId,
                            $clase::clave(),
                            $m['numero'],
                            $m['texto'],
                            $m['dedupe'] ?? null,
                            (int) ($m['dedupe_horas'] ?? 24)
                        );
                        if ($ok) $encolados++;
                    }
                } catch (\Throwable $e) {
                    // Un aviso roto no puede impedir los demás.
                    $this->warn("[{$companyId}] {$clase::clave()}: " . $e->getMessage());
                }
            }
        }

        $this->info("Encolados: {$encolados}");

        if ($this->option('solo-encolar')) return 0;

        $r = Cola::drenar(50, (int) $this->option('min'), (int) $this->option('max'), null, null, Procesador::empresasEnGoConCola());
        $this->info("Enviados: {$r['enviados']} · fallidos: {$r['fallidos']}");
        return 0;
    }
}
