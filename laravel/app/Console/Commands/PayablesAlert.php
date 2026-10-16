<?php

namespace App\Console\Commands;

use App\Support\PayableAlertScanner;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * payables:alert — avisa por correo de las cuentas por pagar que están por
 * vencer, agrupadas en UN solo correo por empresa.
 *
 * Corre UNA VEZ AL DÍA por el scheduler (07:45 hora de Perú, antes de abrir).
 * Ese intervalo tampoco es casual: el aviso es un resumen de la semana, no una
 * notificación en tiempo real. Correrlo cada hora no adelantaría nada —los
 * vencimientos son diarios, no horarios— y sí multiplicaría el ruido.
 *
 * Escanea solo las empresas que tienen el módulo ENCENDIDO (se detectan por su
 * clave payables.c{id}.enabled en system_settings), así que en una instancia
 * donde nadie lo activó el comando no toca ninguna tabla pesada.
 *
 *   php artisan payables:alert                 → todas las empresas activas
 *   php artisan payables:alert --company=6     → solo esa empresa
 *   php artisan payables:alert --dry-run       → detecta y registra, sin correo
 */
class PayablesAlert extends Command
{
    protected $signature = 'payables:alert
        {--company= : Escanear solo esta empresa}
        {--dry-run : Detecta y registra los avisos, pero no envía ningún correo}';

    protected $description = 'Avisa por correo de las cuentas por pagar próximas a vencer, agrupadas en un solo mensaje.';

    public function handle(): int
    {
        if (! Schema::hasTable('payable_alerts') || ! Schema::hasTable('system_settings')) {
            $this->warn('Aviso de cuentas por pagar no instalado en esta instancia (falta la tabla). Nada que hacer.');
            return 0;
        }

        $only = $this->option('company');
        $notify = ! $this->option('dry-run');
        $companies = $only ? [(int) $only] : $this->enabledCompanies();

        if (! $companies) {
            $this->line('Ninguna empresa tiene el aviso de cuentas por pagar activado.');
            return 0;
        }

        $totalDet = 0;
        $totalNot = 0;

        foreach ($companies as $cid) {
            try {
                $res = PayableAlertScanner::scan($cid, $notify);
                $totalDet += (int) ($res['detected'] ?? 0);
                $totalNot += (int) ($res['notified'] ?? 0);

                if (! empty($res['seeded'])) {
                    $this->line("c{$cid}: {$res['seeded']} marcador(es) sembrado(s) (primera pasada, sin alertar el histórico).");
                } elseif (! empty($res['skipped'])) {
                    $this->line("c{$cid}: omitida ({$res['skipped']}).");
                } else {
                    $this->line("c{$cid}: {$res['detected']} por vencer detectados, {$res['notified']} avisados.");
                }
            } catch (\Throwable $e) {
                // Una empresa que falla no puede dejar sin aviso al resto.
                $this->error("c{$cid}: " . $e->getMessage());
                Log::warning("payables:alert c{$cid} falló: " . $e->getMessage());
            }
        }

        $this->info("payables:alert OK — {$totalDet} vencimientos nuevos, {$totalNot} avisados por correo.");
        return 0;
    }

    /** Empresas con payables.c{id}.enabled = 1, leídas de system_settings. */
    private function enabledCompanies(): array
    {
        $out = [];
        try {
            $rows = DB::table('system_settings')
                ->where('key', 'like', 'payables.c%.enabled')
                ->get(['key', 'value']);

            foreach ($rows as $r) {
                if (! filter_var($r->value, FILTER_VALIDATE_BOOLEAN)) continue;
                if (preg_match('/^payables\.c(\d+)\.enabled$/', (string) $r->key, $m)) {
                    $out[] = (int) $m[1];
                }
            }
        } catch (\Throwable $e) {
            Log::warning('payables:alert no pudo listar empresas activas: ' . $e->getMessage());
            return [];
        }
        return array_values(array_unique($out));
    }
}
