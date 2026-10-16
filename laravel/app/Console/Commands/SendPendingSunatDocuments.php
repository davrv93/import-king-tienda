<?php

namespace App\Console\Commands;

use App\Services\SunatGreenletService;
use Illuminate\Console\Command;

class SendPendingSunatDocuments extends Command
{
    protected $signature = 'sunat:send-pending {--force : Ejecuta aunque el cron este deshabilitado}';
    protected $description = 'Envia documentos pendientes SUNAT segun estados configurados.';

    public function handle(SunatGreenletService $sunat): int
    {
        $cfg = $sunat->cronConfig();
        if (empty($cfg['enabled']) && !$this->option('force')) {
            $this->info('Cron SUNAT deshabilitado.');
            return 0;
        }
        $result = $sunat->runCronNow();
        $this->info('SUNAT cron: total '.$result['total'].' | enviados '.$result['sent'].' | bloqueados '.$result['blocked']);
        return 0;
    }
}
