<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Buzón de mensajes ENTRANTES de WhatsApp.
 *
 * Hasta ahora los mensajes que llegaban al número de la botica no se guardaban
 * en ninguna parte: el webhook los leía al vuelo, buscaba la palabra «baja» y
 * los tiraba. Eso basta para una baja, pero no para avisarle al dueño de que un
 * cliente escribió — si el aviso falla o el canal está caído, el mensaje se
 * pierde y nadie se entera de que alguien preguntó por un producto.
 *
 * Con el buzón el mensaje queda guardado ANTES de intentar avisar, así que el
 * aviso puede fallar y reintentarse sin perder nada. De paso deja el histórico
 * de quién escribió y cuándo, que es la base para el chatbot.
 *
 * NO es un chat completo: guarda lo entrante, no lo que se responde. Para eso
 * está la cola de salida.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('whatsapp_inbox')) return;

        Schema::create('whatsapp_inbox', function (Blueprint $t) {
            $t->id();
            $t->unsignedBigInteger('company_id')->index();

            // Quién escribió. El nombre es el que WhatsApp expone en el perfil;
            // puede venir vacío y no se inventa.
            $t->string('numero', 20)->index();
            $t->string('nombre', 120)->nullable();

            // Si el número está en la cartera, se enlaza para poder decir «te
            // escribió Rosa Pérez» en vez de un número suelto.
            $t->unsignedBigInteger('customer_id')->nullable()->index();

            $t->text('texto');
            $t->string('tipo', 24)->default('texto');   // texto | imagen | audio | otro
            $t->string('instancia', 60)->nullable();

            // Id del mensaje en WhatsApp: es la llave natural contra duplicados.
            // Evolution reintenta el webhook si el backend tarda o falla, y sin
            // esto el mismo mensaje generaría dos avisos.
            $t->string('wa_id', 120)->nullable();

            // Si ya se avisó al titular. Se marca DESPUÉS de encolar, así que un
            // corte a mitad deja el mensaje pendiente y se reintenta.
            $t->boolean('avisado')->default(false)->index();

            $t->timestamp('recibido_at')->nullable();
            $t->timestamps();

            $t->unique(['company_id', 'wa_id'], 'whatsapp_inbox_company_wa_unique');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('whatsapp_inbox');
    }
};
