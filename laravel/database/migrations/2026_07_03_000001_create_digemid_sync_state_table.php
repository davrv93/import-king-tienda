<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Fila única (id=1) que registra la última vez que se intentó sincronizar
 * con el portal de DIGEMID, para poder limitar "Sincronizar ahora" a una
 * vez por hora y evitar que el WAF de DIGEMID banee la IP del servidor.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('digemid_sync_state')) {
            Schema::create('digemid_sync_state', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->timestamp('last_synced_at')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('digemid_sync_state');
    }
};
