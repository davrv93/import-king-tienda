<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

class ImportarMorbilidadReunis extends Command
{
    protected $signature = 'salud:importar-reunis
        {path : Ruta al CSV largo (provincia,distrito,categoria_cie10,grupo_morbilidad,etapa_vida,casos). Acepta .gz}
        {--anio=2026 : Año al que corresponde la data del tablero REUNIS}
        {--departamento=LIMA : Departamento del que se scrapeó la data}';

    protected $description = 'Importa morbilidad por etapa de vida (scraping del tablero Tableau de REUNIS) a salud_morbilidad_edad';

    public function handle(): int
    {
        $path = (string) $this->argument('path');
        $anio = (int) $this->option('anio');
        $departamento = mb_strtoupper(trim((string) $this->option('departamento')));

        if (! is_file($path)) {
            $this->error("No existe el archivo: {$path}");
            return self::FAILURE;
        }

        $hash = hash_file('sha256', $path);
        $previo = DB::table('salud_importacion_lote')->where('hash_archivo', $hash)->first();
        if ($previo) {
            $this->warn("Este archivo ya fue importado (lote {$previo->id}). Nada que hacer.");
            return self::SUCCESS;
        }

        $loteId = DB::table('salud_importacion_lote')->insertGetId([
            'nombre_archivo' => basename($path),
            'hash_archivo' => $hash,
            'anio' => $anio,
            'estado' => 'PENDIENTE',
            'iniciado_at' => now(),
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $handle = str_ends_with($path, '.gz') ? gzopen($path, 'rb') : fopen($path, 'rb');
        if (! $handle) {
            $this->error('No se pudo abrir el archivo.');
            return self::FAILURE;
        }
        $read = str_ends_with($path, '.gz')
            ? fn () => gzgets($handle)
            : fn () => fgets($handle);

        $header = null;
        $buffer = [];
        $leidas = 0;
        $validas = 0;
        $rechazadas = 0;
        $totalCasos = 0;

        while (($line = $read()) !== false && $line !== null) {
            $row = str_getcsv(rtrim($line, "\r\n"));
            if ($header === null) {
                $header = array_map('trim', $row);
                $idx = array_flip($header);
                foreach (['provincia', 'distrito', 'categoria_cie10', 'etapa_vida', 'casos'] as $col) {
                    if (! isset($idx[$col])) {
                        $this->error("Falta la columna '{$col}' en el CSV.");
                        return self::FAILURE;
                    }
                }
                continue;
            }
            $leidas++;

            $get = fn (string $col) => trim((string) ($row[$idx[$col]] ?? ''));
            $categoria = $get('categoria_cie10');
            // "A09 - OTRAS GASTROENTERITIS..." → código + descripción
            if (! preg_match('/^([A-Z][0-9]{2}(?:\.[0-9A-Z]{1,2})?)\s*-\s*(.+)$/u', $categoria, $m)) {
                $rechazadas++;
                continue;
            }
            $casos = (int) $get('casos');
            if ($casos < 0 || $get('distrito') === '' || $get('etapa_vida') === '') {
                $rechazadas++;
                continue;
            }

            $buffer[] = [
                'anio' => $anio,
                'departamento' => $departamento,
                'provincia' => mb_strtoupper($get('provincia')),
                'distrito' => mb_strtoupper($get('distrito')),
                'codigo_cie' => $m[1],
                'descripcion_cie' => trim($m[2]),
                'grupo_morbilidad' => $get('grupo_morbilidad') !== '' ? $get('grupo_morbilidad') : null,
                'etapa_vida' => $get('etapa_vida'),
                'casos' => $casos,
                'lote_importacion_id' => $loteId,
                'created_at' => now(),
                'updated_at' => now(),
            ];
            $validas++;
            $totalCasos += $casos;

            if (count($buffer) >= 1000) {
                $this->flush($buffer);
                $buffer = [];
            }
        }
        if ($buffer !== []) {
            $this->flush($buffer);
        }
        is_resource($handle) ? fclose($handle) : gzclose($handle);

        DB::table('salud_importacion_lote')->where('id', $loteId)->update([
            'estado' => 'COMPLETADO',
            'filas_leidas' => $leidas,
            'filas_validas' => $validas,
            'filas_rechazadas' => $rechazadas,
            'total_atenciones' => $totalCasos,
            'finalizado_at' => now(),
            'updated_at' => now(),
        ]);

        $this->info("Lote {$loteId}: {$validas} filas válidas de {$leidas} ({$rechazadas} rechazadas), " . number_format($totalCasos) . " casos, año {$anio}.");
        return self::SUCCESS;
    }

    /** Upsert por la clave natural: re-importar un año actualiza, no duplica. */
    private function flush(array $buffer): void
    {
        DB::table('salud_morbilidad_edad')->upsert(
            $buffer,
            ['anio', 'departamento', 'provincia', 'distrito', 'codigo_cie', 'etapa_vida'],
            ['casos', 'descripcion_cie', 'grupo_morbilidad', 'lote_importacion_id', 'updated_at']
        );
    }
}
