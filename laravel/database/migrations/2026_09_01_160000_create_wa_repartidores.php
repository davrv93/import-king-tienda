<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Repartidores de la botica (venta por WhatsApp).
 *
 * «Libre» NO es una columna: un repartidor está libre cuando está activo,
 * disponible y ningún pedido en_camino lleva su número — así el estado nunca
 * se desincroniza al entregar. Migración manual por pod, como siempre.
 */
class CreateWaRepartidores extends Migration
{
    public function up()
    {
        if (Schema::hasTable('wa_repartidores')) return;

        Schema::create('wa_repartidores', function (Blueprint $t) {
            $t->bigIncrements('id');
            $t->unsignedBigInteger('company_id');
            $t->string('nombre', 120);
            $t->string('numero', 20);                       // WhatsApp (51XXXXXXXXX)
            $t->boolean('activo')->default(true);           // baja lógica
            $t->boolean('disponible')->default(true);       // interruptor del día
            $t->timestamp('ultima_asignacion_at')->nullable(); // reparte parejo (round-robin)
            $t->timestamps();

            $t->unique(['company_id', 'numero']);
            $t->index(['company_id', 'activo', 'disponible']);
        });
    }

    public function down()
    {
        Schema::dropIfExists('wa_repartidores');
    }
}
