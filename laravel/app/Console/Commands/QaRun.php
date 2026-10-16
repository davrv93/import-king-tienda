<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Symfony\Component\Process\Process;

/**
 * Ejecuta el runner de la matriz de pruebas (frontend/qa/runner.mjs) y luego
 * importa el reporte. Requiere node + Chrome donde corra: es una capacidad de
 * la máquina de desarrollo o del contenedor runner de la instancia de pruebas,
 * no del backend de producción.
 */
class QaRun extends Command
{
    protected $signature = 'qa:run
        {--module= : Solo un módulo (pos, caja, catalogo…)}
        {--engine= : puppeteer | playwright}
        {--base= : URL de la SPA objetivo}
        {--out= : Ruta del reporte JSON}
        {--no-import : No importar el reporte a la base}';

    protected $description = 'Corre la matriz de pruebas QA e importa el resultado';

    public function handle()
    {
        $runner = config('qa.runner');
        if (! is_file($runner)) {
            $this->error("No existe el runner: {$runner}");
            $this->line('En un contenedor sin el frontend montado, corre el runner fuera y usa: php artisan qa:import <archivo>');
            return 1;
        }

        $out = $this->option('out') ?: config('qa.report');
        $cmd = [config('qa.node_bin'), $runner, '--out=' . $out];
        if ($m = $this->option('module')) $cmd[] = '--module=' . $m;
        if ($e = $this->option('engine')) $cmd[] = '--engine=' . $e;
        $base = $this->option('base') ?: config('qa.base_url');
        if ($base) $cmd[] = '--base=' . $base;

        $this->line('» ' . implode(' ', $cmd));
        $process = new Process($cmd);
        $process->setWorkingDirectory(config('qa.frontend_path'));
        $process->setTimeout(1800);
        $process->run(function ($type, $buffer) {
            $this->output->write($buffer);
        });

        if (! $process->isSuccessful()) {
            $this->error("El runner terminó con código {$process->getExitCode()}.");
            // Un caso falla → el runner sale 1, pero el reporte ya existe y debe
            // quedar visible. Se importa igual y se propaga el rojo.
            if (! $this->option('no-import')) {
                $this->call('qa:import', ['file' => $out]);
            }
            return $process->getExitCode() ?: 1;
        }

        if (! $this->option('no-import')) {
            return $this->call('qa:import', ['file' => $out]);
        }
        return 0;
    }
}
