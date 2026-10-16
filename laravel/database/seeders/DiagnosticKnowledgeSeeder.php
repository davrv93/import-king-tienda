<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;

/**
 * DiagnosticKnowledgeSeeder
 *
 * Fuerza el rebuild del DuckDB en el próximo request a /api/diagnostics/nlp
 * tocando el CSV de consultas frecuentes para que sea más nuevo que el .duckdb.
 *
 * IDEMPOTENTE: solo toca el archivo, nunca sobreescribe datos.
 */
class DiagnosticKnowledgeSeeder extends Seeder
{
    public function run(): void
    {
        $dbPath = env('DIAGNOSTIC_DUCKDB_PATH', database_path('data/farmacia_diagnostics.duckdb'));
        $csvCandidates = [
            env('DIAGNOSTIC_CSV_PATH'),
            database_path('data/consultas_frecuentes_botica.csv'),
            database_path('data/dataset_top_100_enfermedades_peru_nlp.csv'),
        ];
        $csvPrincipal = $this->resolveFirstExistingPath($csvCandidates);
        $csvFrecuentes = database_path('data/consultas_frecuentes_botica.csv');

        $this->command?->info('DiagnosticKnowledgeSeeder: verificando base DuckDB…');

        if (! $csvPrincipal) {
            $this->command?->warn('  No se encontró un CSV de diagnóstico válido para rebuild.');
            return;
        }

        if (file_exists($csvFrecuentes)) {
            touch($csvFrecuentes);
            $this->command?->info("  Tocado para rebuild: {$csvFrecuentes}");
        } else {
            $this->command?->warn("  consultas_frecuentes_botica.csv no encontrado en: {$csvFrecuentes}");
        }

        // Borrar .duckdb para rebuild limpio con v4 (search_norm clínico puro)
        if (file_exists($dbPath)) {
            @unlink($dbPath);
            $this->command?->info('  .duckdb eliminado → se reconstruirá en el primer request (v4)');
        } else {
            $this->command?->info('  .duckdb no existe → se creará en el primer request');
        }
        foreach ([$dbPath . '.wal', $dbPath . '.building', $dbPath . '.building.wal'] as $f) {
            if (file_exists($f)) @unlink($f);
        }

        $this->command?->info('  ✓ Listo. Fuentes del DuckDB v4:');
        $this->command?->info('    [1] ' . basename($csvPrincipal));
        $this->command?->info('    [2] dataset_top_100_enfermedades_peru_nlp.csv');
        $this->command?->info('    [3] consultas_frecuentes_botica.csv   ← 25 consultas reales de botica');
        $this->command?->info('    [4] catalogo_productos_digemid.csv');
        $this->command?->info('    search_norm: solo campos clínicos (sin regex de seguridad)');
    }

    private function resolveFirstExistingPath(array $candidates): ?string
    {
        foreach ($candidates as $candidate) {
            if (is_string($candidate) && $candidate !== '' && file_exists($candidate)) {
                return $candidate;
            }
        }
        return null;
    }
}
