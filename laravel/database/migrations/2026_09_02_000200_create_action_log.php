<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Fase 3 del plan «Accesos por Rol»: la bitácora de acciones. Cada ejecución
 * o rechazo (403) en los puntos vigilados queda con usuario, acción,
 * superficie, registro afectado y resultado. Solo escribe cuando la empresa
 * tiene la app «personalizar-roles» instalada; retención 90 días.
 */
class CreateActionLog extends Migration
{
    public function up()
    {
        if (Schema::hasTable('action_log')) return;
        Schema::create('action_log', function (Blueprint $t) {
            $t->id();
            $t->unsignedBigInteger('company_id');
            $t->unsignedBigInteger('user_id')->nullable();
            $t->string('user_name', 120)->nullable();
            $t->string('role', 40)->nullable();
            $t->string('accion', 60);
            $t->string('superficie', 20)->nullable();   // pantalla | modal | menu | panel
            $t->string('registro', 160)->nullable();    // «NV01-000318 · S/ 24.50», «vendedor +sales:export»…
            $t->string('resultado', 12);                // permitida | rechazada
            $t->timestamp('created_at')->useCurrent();
            $t->index(['company_id', 'created_at']);
        });
    }

    public function down()
    {
        Schema::dropIfExists('action_log');
    }
}
