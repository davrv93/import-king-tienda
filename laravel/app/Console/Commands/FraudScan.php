<?php

namespace App\Console\Commands;

use App\Support\FraudScanner;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * fraud:scan — busca hechos vigilados y manda el resumen agrupado.
 *
 * Corre cada 5 minutos por el scheduler. Ese intervalo NO es casual: coincide
 * con FraudWatch::DIGEST_MINUTES, así que la propia periodicidad del cron es
 * la ventana de agrupación. Todo lo que pasó en esos 5 minutos sale en UN
 * correo, no en uno por hecho.
 *
 * Escanea solo las empresas que tienen el módulo ENCENDIDO (se detectan por
 * su clave fraud.c{id}.enabled en system_settings), así que en una instancia
 * donde nadie lo activó el comando no toca ninguna tabla pesada.
 */
class FraudScan extends Command
{
    protected $signature = 'fraud:scan {--company= : Escanear solo esta empresa}';
    protected $description = 'Detecta alertas antifraude y envía el resumen agrupado a los destinatarios configurados.';

    public function handle(): int
    {
        if (! Schema::hasTable('fraud_alerts') || ! Schema::hasTable('system_settings')) {
            $this->warn('Alertas antifraude no instaladas en esta instancia (falta la tabla). Nada que hacer.');
            return 0;
        }

        $only = $this->option('company');
        $companies = $only ? [(int) $only] : $this->enabledCompanies();

        if (! $companies) {
            $this->line('Ninguna empresa tiene las alertas antifraude activadas.');
            return 0;
        }

        $totalDet = 0;
        $totalNot = 0;

        foreach ($companies as $cid) {
            try {
                $res = FraudScanner::scan($cid, true);
                $totalDet += (int) ($res['detected'] ?? 0);
                $totalNot += (int) ($res['notified'] ?? 0);

                if (! empty($res['seeded'])) {
                    $this->line("c{$cid}: marcador sembrado (primera pasada, sin alertar histórico).");
                } elseif (! empty($res['skipped'])) {
                    $this->line("c{$cid}: omitida ({$res['skipped']}).");
                } else {
                    $this->line("c{$cid}: {$res['detected']} detectadas, {$res['notified']} avisadas.");
                }
            } catch (\Throwable $e) {
                // Una empresa que falla no puede dejar sin vigilancia al resto.
                $this->error("c{$cid}: " . $e->getMessage());
                Log::warning("fraud:scan c{$cid} falló: " . $e->getMessage());
            }
        }

        $this->info("fraud:scan OK — {$totalDet} alertas nuevas, {$totalNot} avisadas por correo.");
        return 0;
    }

    /** Empresas con fraud.c{id}.enabled = 1, leídas de system_settings. */
    private function enabledCompanies(): array
    {
        $out = [];
        try {
            $rows = DB::table('system_settings')
                ->where('key', 'like', 'fraud.c%.enabled')
                ->get(['key', 'value']);

            foreach ($rows as $r) {
                if (! filter_var($r->value, FILTER_VALIDATE_BOOLEAN)) continue;
                if (preg_match('/^fraud\.c(\d+)\.enabled$/', (string) $r->key, $m)) {
                    $out[] = (int) $m[1];
                }
            }
        } catch (\Throwable $e) {
            Log::warning('fraud:scan no pudo listar empresas activas: ' . $e->getMessage());
            return [];
        }
        return array_values(array_unique($out));
    }
}
