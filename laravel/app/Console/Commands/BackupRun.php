<?php

namespace App\Console\Commands;

use App\Services\BackupService;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;

class BackupRun extends Command
{
    protected $signature = 'backup:run';
    protected $description = 'Genera un backup (pg_dump) de la base de datos de este backend y aplica retención.';

    public function handle(BackupService $backups): int
    {
        try {
            $result = $backups->run();
            $this->info("Backup OK: {$result['file']} ({$result['size_human']})");
            return 0;
        } catch (\Throwable $e) {
            $this->error('Backup falló: ' . $e->getMessage());
            Log::error('backup:run falló: ' . $e->getMessage());
            return 1;
        }
    }
}
