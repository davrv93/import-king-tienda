<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use App\Services\SunatGreenletService;

/**
 * selectech:set-sol-pass — Lee la clave SOL por STDIN y la guarda cifrada en la
 * config SUNAT de la empresa, SIN que la clave pase por argumentos ni por el
 * terminal. Pensado para canalizar la clave desde el EC2 de prod:
 *
 *   ssh prod "sed -n 's/^SUNAT_SOL_PASSWORD=//p' .env" \
 *     | docker exec -i <backend> php artisan selectech:set-sol-pass --company=1 --user=EULEFARM
 *
 * Deja el modo de EMISIÓN en beta a propósito (la clave real solo se usa para
 * la CONSULTA a producción, que es de solo lectura).
 */
class SelectechSetSolPass extends Command
{
    protected $signature = 'selectech:set-sol-pass {--company=1} {--user=} {--mode=beta}';
    protected $description = 'Carga la clave SOL (por STDIN) en la config SUNAT, cifrada';

    public function handle(): int
    {
        $pw = stream_get_contents(STDIN);
        $pw = trim((string) $pw);
        if ($pw === '') { $this->error('No llegó clave por STDIN.'); return 1; }

        $data = [
            'company_id' => (int) $this->option('company'),
            'mode' => $this->option('mode'),
            'sol_password' => $pw,
        ];
        if ($this->option('user')) $data['sol_user'] = $this->option('user');

        $res = app(SunatGreenletService::class)->saveConfig($data);
        $this->info('saveConfig ok=' . (($res['ok'] ?? false) ? 'SI' : 'NO')
            . ' | clave recibida: ' . strlen($pw) . ' chars | usuario: ' . ($this->option('user') ?: '(sin cambio)'));
        return ($res['ok'] ?? false) ? 0 : 1;
    }
}
