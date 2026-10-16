<?php

namespace App\Console\Commands;

use App\Models\QaSnapshot;
use Illuminate\Console\Command;
use Illuminate\Support\Carbon;

/**
 * Guarda en qa_snapshots el reporte que deja el runner (frontend/qa/report.json).
 * Es el puente por el que un runner local —o el contenedor de la instancia de
 * pruebas— hace visible su corrida en la UI.
 */
class QaImport extends Command
{
    protected $signature = 'qa:import {file? : Ruta del reporte JSON (por defecto config qa.report)}';
    protected $description = 'Importa un reporte del runner QA a la tabla qa_snapshots';

    public function handle()
    {
        $file = $this->argument('file') ?: config('qa.report');
        if (! is_file($file)) {
            $this->error("No existe el reporte: {$file}");
            return 1;
        }

        $data = json_decode(file_get_contents($file), true);
        if (! is_array($data) || ! isset($data['modulos']) || ! is_array($data['modulos'])) {
            $this->error('El archivo no parece un reporte QA (falta «modulos»).');
            return 1;
        }

        $generado = null;
        if (! empty($data['generado'])) {
            // El reporte trae ISO-8601 en UTC (…Z). `generado` es un `timestamp`
            // SIN zona y la app trabaja en America/Lima: hay que convertir el
            // instante a Lima ANTES de guardarlo. Si no, al releerlo se
            // interpreta como Lima y la pantalla lo muestra cinco horas corrido.
            try { $generado = Carbon::parse($data['generado'])->setTimezone(config('app.timezone')); } catch (\Throwable $e) { $generado = null; }
        }

        $snap = QaSnapshot::create([
            'generado' => $generado,
            'motor'    => $data['motor'] ?? null,
            'base'     => $data['base'] ?? null,
            'host'     => $data['host'] ?? null,
            'resumen'  => $data['resumen'] ?? null,
            'payload'  => $data,
        ]);

        $r = $data['resumen'] ?? [];
        $this->info(sprintf(
            'Reporte #%d importado · %d ok · %d falla · %d pendiente · %d error',
            $snap->id,
            $r['ok'] ?? 0, $r['falla'] ?? 0, $r['pendiente'] ?? 0, $r['error'] ?? 0
        ));
        return 0;
    }
}
