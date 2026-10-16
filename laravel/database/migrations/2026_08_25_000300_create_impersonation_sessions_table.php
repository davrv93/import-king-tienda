<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Traza de suplantación de sesión ("ver el sistema como…").
 *
 * Sin esta tabla la función no se despliega: entrar con la sesión de otro y no
 * dejar constancia es exactamente lo que convierte una herramienta de soporte
 * en un problema. Cada inicio deja fila; el cierre la completa.
 *
 * Guarda el token para poder revocarlo desde aquí si alguien deja una sesión
 * abierta, y la IP y el agente por si hay que reconstruir qué pasó.
 */
class CreateImpersonationSessionsTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('impersonation_sessions')) return;

        Schema::create('impersonation_sessions', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('company_id')->nullable();
            $table->unsignedBigInteger('actor_user_id');        // quién suplanta (admin)
            $table->unsignedBigInteger('target_user_id');       // a quién
            $table->string('actor_email')->nullable();
            $table->string('target_email')->nullable();
            $table->string('target_role', 64)->nullable();
            $table->string('token_id', 64)->nullable();         // sha256 del token emitido
            $table->timestamp('started_at')->nullable();
            $table->timestamp('ended_at')->nullable();
            $table->string('ended_reason', 32)->nullable();     // manual | expirado
            $table->string('ip', 64)->nullable();
            $table->string('user_agent', 255)->nullable();
            $table->timestamps();

            $table->index(['company_id', 'started_at']);
            $table->index('actor_user_id');
            $table->index('token_id');
        });
    }

    public function down()
    {
        Schema::dropIfExists('impersonation_sessions');
    }
}
