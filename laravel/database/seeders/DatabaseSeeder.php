<?php

use Illuminate\Database\Seeder;

/**
 * DatabaseSeeder — lo mínimo para poder entrar y probar el sistema:
 * un usuario admin (admin@pjg.test / PjgFact2026*) y un puñado de productos
 * para la compañía "pjg", más la compañía "boticalima" (subdominio real ya
 * apuntado en DNS: boticalima.pjgfactsalud.com.pe). Nada de farmacias demo
 * adicionales ni datos transaccionales. Es idempotente: correr esto varias
 * veces no duplica ni borra nada.
 */
class DatabaseSeeder extends Seeder
{
    public function run()
    {
        $this->call(MinimalDemoSeeder::class);
        $this->call(BoticaLimaSeeder::class);
        // Catálogo global del MicroHub (24 microapps). Idempotente; la
        // migración también lo siembra, esto cubre `db:seed` directo.
        $this->call(\Database\Seeders\MicroHubCatalogSeeder::class);
    }
}
