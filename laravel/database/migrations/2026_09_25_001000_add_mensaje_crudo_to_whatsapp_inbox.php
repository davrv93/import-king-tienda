<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * El mensaje CRUDO del webhook, tal como llegó.
 *
 * Hace falta desde el cambio de motor (F2 del plan de migración a
 * evolution-go): su endpoint de medios —/message/downloadmedia— NO acepta el
 * id del mensaje, exige el CONTENIDO (`{"imageMessage":{…}}`). El Node sí lo
 * acepta por id (getBase64FromMediaMessage), pero ya no se puede depender de
 * eso: si el mensaje crudo no se guarda al entrar, la evidencia de los tickets
 * de INNOMAX, las capturas de Yape, la transcripción de notas de voz y la
 * factura por foto dejarían de funcionar DESPUÉS del corte, en silencio.
 *
 * Se guarda solo cuando el mensaje trae un adjunto (un texto no aporta nada) y
 * con tope de tamaño, aplicado al insertar (AvisosController::guardarEntrante).
 * En una instancia sin esta columna el buzón sigue funcionando igual que antes:
 * el código la comprueba con hasColumn antes de escribirla.
 *
 * Idempotente a propósito: las migraciones de este proyecto se corren a mano
 * por instancia, y repetirlas no debe romper nada.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('whatsapp_inbox')) return;
        if (Schema::hasColumn('whatsapp_inbox', 'mensaje_crudo')) return;

        Schema::table('whatsapp_inbox', function (Blueprint $t) {
            // text y no jsonb: el valor entra por el query builder como cadena y
            // no hay consultas que filtren por dentro del JSON. Guardarlo como
            // texto evita depender del cast implícito de Postgres.
            $t->text('mensaje_crudo')->nullable();
        });
    }

    public function down(): void
    {
        if (! Schema::hasTable('whatsapp_inbox')) return;
        if (! Schema::hasColumn('whatsapp_inbox', 'mensaje_crudo')) return;

        Schema::table('whatsapp_inbox', function (Blueprint $t) {
            $t->dropColumn('mensaje_crudo');
        });
    }
};
