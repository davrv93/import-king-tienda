<?php

namespace App\Console\Commands;

use App\Services\ApiServiceSmoke;
use Illuminate\Console\Command;

/**
 * Consumo de todos los servicios de la API, para el programador.
 *
 * El panel deja que el usuario fije un intervalo en minutos; este comando lo
 * respeta: el cron lo llama cada minuto y `tocaCorrer()` decide si ya pasó el
 * intervalo. `--forzar` salta esa decisión (lo usa el operador a mano).
 */
class QaServices extends Command
{
    protected $signature = 'qa:services
        {--forzar : Consume aunque el intervalo no se haya cumplido}
        {--empresa= : Slug de la empresa a consumir (por defecto la de la instancia)}';

    protected $description = 'Consume todos los servicios GET de la API y guarda el reporte del panel QA';

    public function handle(ApiServiceSmoke $smoke)
    {
        if (! $this->option('forzar') && ! $smoke->tocaCorrer()) {
            $this->line('QA services: todavía no toca (automático apagado o intervalo sin cumplir).');
            return 0;
        }

        $empresa = (string) ($this->option('empresa') ?: '');
        // El programador avisa SOLO cuando la corrida falla (con freno de 6 h);
        // el éxito por intervalo es rutina y no se anuncia.
        $opciones = ['avisar' => 'cron'];
        if ($empresa !== '') $opciones['slug'] = $empresa;
        $reporte = $smoke->correr($opciones);

        // Otra corrida (típicamente el panel) tiene el candado: no es un fallo,
        // es esperar. La próxima pasada del minuto lo vuelve a intentar.
        if ($reporte['ocupado'] ?? false) {
            $this->line('QA services: ya hay una corrida en curso, se omite esta pasada.');
            return 0;
        }

        if (! ($reporte['ok'] ?? false)) {
            $this->error('QA services: ' . ($reporte['motivo'] ?? 'no se pudo consumir.'));
            return 1;
        }

        $r = $reporte['resumen'] ?? [];
        $this->info(sprintf(
            'QA services · %d servicios · %d ok · %d error · %d pendiente',
            $r['total'] ?? 0, $r['ok'] ?? 0, $r['error'] ?? 0, $r['pendiente'] ?? 0
        ));
        return 0;
    }
}
