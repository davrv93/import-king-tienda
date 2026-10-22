<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Aprendizaje del bot de ventas (Imports King): lo que el bot no entendió, analizado con Gemini, para que el dueño
 * apruebe qué se aprende. Una fila por «caso» (frase enmascarada + señal). Ver Bot\Aprendizaje y docs/APRENDIZAJE_BOT.md.
 *
 * Privacidad: aquí NUNCA hay celulares completos, LID, DNI, RUC, cuentas, correos ni imágenes. El texto del cliente y su
 * contexto se guardan ya enmascarados; del cliente solo se conservan los 3 últimos dígitos (`meta.cliente_fin`) y una huella
 * con sal (`meta.clientes`) para contar cuántos clientes distintos lo dijeron.
 *
 * Idempotente.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('bot_aprendizaje')) return;
        Schema::create('bot_aprendizaje', function (Blueprint $t) {
            $t->id();
            $t->unsignedBigInteger('company_id');
            // sha1(texto normalizado + '|' + señal): el mismo texto con la misma señal no se duplica, suma `veces`.
            $t->char('hash', 40);
            // frase_intencion | alias_perfume | dato_faltante | respuesta_mala | sin_respuesta | regla_nueva
            $t->string('tipo', 20);
            // pendiente | aprobada | descartada | aplicada
            $t->string('estado', 12)->default('pendiente');
            // Por qué entró: desconocido, reconduce, derivacion, embedding_difiere, repite, respuesta_repetida, baja_confianza,
            // auditoria, hueco, captura_sin_lectura, config
            $t->string('senal', 30);
            $t->text('texto_cliente');                 // enmascarado
            $t->json('contexto')->nullable();          // los 4 turnos anteriores, enmascarados
            $t->json('lo_que_hizo')->nullable();       // intención, regla, plantilla, respuesta del bot, e5, ms
            $t->json('sugerencia')->nullable();        // intencion, frases (3–6), motivo, respuesta, dato_faltante, confianza…
            $t->unsignedInteger('veces')->default(1);  // clientes distintos que lo dijeron
            $t->timestamp('primera_vez')->nullable();
            $t->timestamp('ultima_vez')->nullable();
            $t->string('modelo', 60)->nullable();
            $t->json('meta')->nullable();              // ids de mensajes ya contados, huellas de clientes, últimos 3 dígitos, intentos
            $t->string('revisado_por', 80)->nullable();
            $t->timestamp('revisado_at')->nullable();
            $t->timestamps();

            $t->unique(['company_id', 'hash'], 'bot_aprendizaje_hash_unique');
            $t->index(['company_id', 'estado'], 'bot_aprendizaje_estado_idx');
            $t->index(['company_id', 'tipo', 'estado'], 'bot_aprendizaje_tipo_idx');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('bot_aprendizaje');
    }
};
