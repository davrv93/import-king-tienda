<?php

namespace App\Console\Commands;

use App\Support\GlobalSetting;
use Illuminate\Console\Command;

/**
 * Fija la clave de activación de las apps con licencia del Hub.
 *
 * Existe como comando y no como algo que se teclee suelto porque la clave se
 * guarda HASHEADA: escribirla a mano en la base dejaría un valor en claro que
 * `password_verify` nunca validaría, y el candado quedaría roto sin avisar.
 *
 * Es el mismo candado que ya usan Frigorífico v2 y Pago dividido. Sin hash
 * configurado no hay candado —es opt-in—, así que este comando es lo que lo
 * enciende para TODAS ellas a la vez.
 */
class ClaveActivacion extends Command
{
    protected $signature = 'apphub:clave {clave : La clave del titular} {--verificar : Solo comprueba, no cambia}';
    protected $description = 'Fija (o verifica) la clave de activación de las apps con licencia.';

    public function handle(): int
    {
        $clave = (string) $this->argument('clave');
        if (strlen($clave) < 6) {
            $this->error('La clave debe tener al menos 6 caracteres.');
            return 1;
        }

        $actual = trim((string) GlobalSetting::get('apphub.activation_hash', ''));

        if ($this->option('verificar')) {
            if ($actual === '') { $this->warn('No hay candado configurado: las apps con licencia se activan sin clave.'); return 0; }
            $this->info(password_verify($clave, $actual) ? 'La clave es correcta.' : 'La clave NO coincide.');
            return 0;
        }

        GlobalSetting::set('apphub.activation_hash', password_hash($clave, PASSWORD_DEFAULT));

        $nuevo = trim((string) GlobalSetting::get('apphub.activation_hash', ''));
        if ($nuevo === '' || ! password_verify($clave, $nuevo)) {
            $this->error('No se pudo guardar el candado.');
            return 1;
        }
        // Nunca se imprime la clave: quedaría en el historial de la terminal.
        $this->info('Candado configurado y verificado. Apps afectadas: frigorifico-v2, split-payment, whatsapp.');
        return 0;
    }
}
