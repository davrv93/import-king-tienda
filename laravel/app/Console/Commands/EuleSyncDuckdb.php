<?php
namespace App\Console\Commands;

use Illuminate\Console\Command;

class EuleSyncDuckdb extends Command
{
    protected $signature   = 'eule:sync-duckdb {--days=30 : Días de historial a sincronizar} {--company=1 : ID de compañía}';
    protected $description = 'Sincroniza datos de ventas, stock, recetas y alertas desde Postgres a DuckDB para Eule IA';

    public function handle(): int
    {
        $python    = env('PYTHON_BIN', 'python3');
        $script    = database_path('scripts/sync_business_duckdb.py');
        $duckDb    = env('EULE_BUSINESS_DUCKDB_PATH', database_path('data/eule_business.duckdb'));
        $days      = (int)$this->option('days');
        $company   = (int)$this->option('company');

        if (!is_file($script)) {
            $this->error("Script no encontrado: $script");
            return 1;
        }

        $cmd = implode(' ', [
            escapeshellcmd($python),
            escapeshellarg($script),
            '--db',         escapeshellarg($duckDb),
            '--pg-host',    escapeshellarg(env('DB_HOST',     'postgres')),
            '--pg-port',    escapeshellarg(env('DB_PORT',     '5432')),
            '--pg-db',      escapeshellarg(env('DB_DATABASE', 'pjgfact_db')),
            '--pg-user',    escapeshellarg(env('DB_USERNAME', 'pjgfact')),
            '--pg-pass',    escapeshellarg(env('DB_PASSWORD', 'pjgfact_secret')),
            '--company-id', escapeshellarg($company),
            '--days',       escapeshellarg($days),
        ]);

        $output = []; $code = 0;
        exec("$cmd 2>&1", $output, $code);
        $raw = implode('', $output);

        if ($code !== 0) {
            $this->error("sync_business_duckdb.py falló (código $code): $raw");
            return 1;
        }

        $result = json_decode($raw, true);
        if (!($result['ok'] ?? false)) {
            $this->error('Sync falló: ' . ($result['error'] ?? $raw));
            return 1;
        }

        $this->info('Eule DuckDB sync OK · ' . ($result['synced_at'] ?? now()));
        foreach ($result['tables'] ?? [] as $table => $rows) {
            $this->line("  $table: $rows");
        }
        return 0;
    }
}
