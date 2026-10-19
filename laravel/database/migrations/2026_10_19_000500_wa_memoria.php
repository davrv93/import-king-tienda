<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Memoria del bot de ventas por cliente (Imports King).
 *
 * Una fila por (empresa, celular real): lo que el bot recuerda entre
 * conversaciones, que la sesión de 30 min no guarda. Solo hechos
 * estructurados (perfumes consultados, pedido en curso, líneas favoritas,
 * contadores); NUNCA el texto de los mensajes. `notas` la edita el vendedor
 * desde el chat y el bot no la escribe. Las filas sin tocar en 12 meses se
 * borran solas (Bot\Memoria::registrar). Idempotente.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('wa_memoria')) return;
        Schema::create('wa_memoria', function (Blueprint $t) {
            $t->id();
            $t->unsignedBigInteger('company_id');
            $t->string('numero', 20);                          // solo dígitos, el celular real (nunca un LID)
            $t->string('nombre', 80)->nullable();              // nombre del perfil de WhatsApp
            // nuevo · minorista · revendedor · desconocido (≥ 2 compras pagadas o ≥ 6 unidades en un mensaje → revendedor)
            $t->string('tipo_cliente', 12)->default('desconocido');
            $t->json('perfumes')->nullable();                  // últimos 10: {id,nombre,linea,veces,ultima_at}
            $t->json('pedido_en_curso')->nullable();           // {id,nombre,cantidad,etapa,actualizado_at}
            $t->json('lineas_favoritas')->nullable();          // {"hawas": 3, "khamrah": 1}
            $t->string('ultima_orden_codigo', 30)->nullable();
            $t->unsignedInteger('compras_pagadas')->default(0);
            $t->text('notas')->nullable();                     // la escribe el vendedor, nunca el bot
            $t->timestamp('primer_contacto_at')->nullable();
            $t->timestamp('ultimo_contacto_at')->nullable();
            $t->unsignedInteger('mensajes')->default(0);
            $t->timestamps();

            $t->unique(['company_id', 'numero']);
            $t->index(['company_id', 'ultimo_contacto_at']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('wa_memoria');
    }
};
