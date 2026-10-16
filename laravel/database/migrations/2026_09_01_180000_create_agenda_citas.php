<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Citas de servicios de botica (inyectables, presión, glucosa…).
 *
 * El servicio ES un producto con is_service: no se duplica catálogo. La
 * recurrencia vive en la cita (cada N días): al marcarla atendida se siembra
 * la siguiente. Migración manual por pod, como siempre.
 */
class CreateAgendaCitas extends Migration
{
    public function up()
    {
        if (Schema::hasTable('agenda_citas')) return;

        Schema::create('agenda_citas', function (Blueprint $t) {
            $t->bigIncrements('id');
            $t->unsignedBigInteger('company_id');
            $t->unsignedBigInteger('customer_id')->nullable();
            $t->string('cliente_nombre', 120);
            $t->string('numero', 20)->nullable();          // WhatsApp del cliente (recordatorios)
            $t->unsignedBigInteger('service_id')->nullable(); // products.id (is_service)
            $t->string('servicio_nombre', 120);
            $t->decimal('precio', 10, 2)->nullable();
            $t->date('fecha');
            $t->string('hora', 5);                         // HH:MM
            // pendiente → recordada → confirmada → atendida | no_vino | cancelada
            $t->string('estado', 15)->default('pendiente');
            $t->unsignedSmallInteger('recurrente_dias')->nullable(); // crónicos: 30
            $t->string('nota', 300)->nullable();
            $t->timestamp('recordatorio_enviado_at')->nullable();   // la víspera
            $t->timestamp('recordatorio2_enviado_at')->nullable();  // 2 h antes
            $t->unsignedBigInteger('origen_cita_id')->nullable();   // de qué cita nació (recurrencia)
            $t->timestamps();

            $t->index(['company_id', 'fecha']);
            $t->index(['company_id', 'numero', 'estado']);
        });
    }

    public function down()
    {
        Schema::dropIfExists('agenda_citas');
    }
}
