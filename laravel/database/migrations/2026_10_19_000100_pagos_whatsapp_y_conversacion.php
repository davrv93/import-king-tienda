<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Pagos que llegan por WhatsApp y la conversación como parámetro de la orden.
 *
 * - wa_pedido_pagos: cada captura (o PDF) que un cliente manda por el chat,
 *   con su huella. La huella única por empresa es el candado final contra
 *   duplicados: la misma foto mandada dos veces nunca cuenta dos veces.
 * - whatsapp_conversaciones gana la orden que se está atendiendo (pedido_id y
 *   su código OV01-…) y la etapa de prospección del cliente.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('whatsapp_conversaciones')) {
            // Misma forma que la crea Avisos v2: así no depende de que esa app esté instalada.
            Schema::create('whatsapp_conversaciones', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->string('numero', 20);
                $t->string('estado', 10)->default('bot');
                $t->unsignedBigInteger('tomada_por')->nullable();
                $t->timestamp('tomada_at')->nullable();
                $t->timestamps();
                $t->unique(['company_id', 'numero'], 'wa_conversaciones_unique');
            });
        }

        Schema::table('whatsapp_conversaciones', function (Blueprint $t) {
            if (! Schema::hasColumn('whatsapp_conversaciones', 'nombre')) $t->string('nombre', 120)->nullable();
            if (! Schema::hasColumn('whatsapp_conversaciones', 'pedido_id')) $t->unsignedBigInteger('pedido_id')->nullable();
            if (! Schema::hasColumn('whatsapp_conversaciones', 'pedido_codigo')) $t->string('pedido_codigo', 20)->nullable();
            // nuevo · interesado · cotizando · orden · pago · cerrada · perdido
            if (! Schema::hasColumn('whatsapp_conversaciones', 'etapa')) $t->string('etapa', 20)->default('nuevo');
            if (! Schema::hasColumn('whatsapp_conversaciones', 'etapa_at')) $t->timestamp('etapa_at')->nullable();
            if (! Schema::hasColumn('whatsapp_conversaciones', 'ultimo_mensaje_at')) $t->timestamp('ultimo_mensaje_at')->nullable();
            if (! Schema::hasColumn('whatsapp_conversaciones', 'ultimo_texto')) $t->string('ultimo_texto', 200)->nullable();
        });

        if (! Schema::hasTable('wa_pedido_pagos')) {
            Schema::create('wa_pedido_pagos', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->unsignedBigInteger('pedido_id')->nullable();   // null = llegó sin orden a la que unirse
                $t->string('numero', 20);                          // celular que lo mandó
                $t->string('origen', 12)->default('whatsapp');
                $t->string('wa_id', 120)->nullable();
                $t->char('huella', 64);                            // sha256 del archivo
                $t->string('ruta')->nullable();
                $t->string('disco', 10)->nullable();
                $t->string('mime', 60)->nullable();
                // Lectura de la IA: es_pago null = sin lectura (la caja mira la foto).
                $t->boolean('es_pago')->nullable();
                $t->string('medio', 20)->nullable();
                $t->decimal('monto', 10, 2)->nullable();
                $t->string('operacion', 40)->nullable();
                $t->string('nombre', 120)->nullable();
                $t->string('fecha', 40)->nullable();
                $t->string('nota', 200)->nullable();
                // Misma operación que otro pago ya registrado: se guarda para que
                // se vea, pero no mueve ninguna orden.
                $t->unsignedBigInteger('duplicado_de')->nullable();
                $t->timestamps();

                $t->unique(['company_id', 'huella'], 'wa_pedido_pagos_huella_unique');
                $t->index(['company_id', 'pedido_id']);
                $t->index(['company_id', 'operacion']);
                $t->index(['company_id', 'numero']);
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('wa_pedido_pagos');
        if (Schema::hasTable('whatsapp_conversaciones')) {
            Schema::table('whatsapp_conversaciones', function (Blueprint $t) {
                foreach (['nombre', 'pedido_id', 'pedido_codigo', 'etapa', 'etapa_at', 'ultimo_mensaje_at', 'ultimo_texto'] as $c) {
                    if (Schema::hasColumn('whatsapp_conversaciones', $c)) $t->dropColumn($c);
                }
            });
        }
    }
};
