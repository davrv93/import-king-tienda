<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Cola de envíos por WhatsApp y control de bajas.
 *
 * La cola existe por dos razones que no son la misma:
 *
 *  1. VELOCIDAD. Un envío tarda. Si el cajero espera a WhatsApp para cerrar
 *     una venta, la venta se cae con WhatsApp. El controlador encola y sigue.
 *
 *  2. RASTRO. Sin tabla no hay forma de saber a quién le llegó, ni de
 *     reintentar solo lo fallido. Cuando un cliente diga «no me avisaron»,
 *     esto es lo que responde.
 *
 * `dedupe` es lo que impide repetir: un lote por vencer no puede avisarse
 * todos los días o en una semana nadie lee los avisos. Cada aviso arma su
 * propia huella (por ejemplo «vencimientos:lote-482») y la cola rechaza la
 * repetida dentro de su ventana.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('whatsapp_queue')) {
            Schema::create('whatsapp_queue', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->string('aviso', 60)->index();          // clave del catálogo
                $t->string('numero', 20);
                $t->text('texto');

                // Huella anti-repetición. Nula = siempre se envía.
                $t->string('dedupe', 190)->nullable();
                // Hasta cuándo vale esa huella.
                $t->timestamp('dedupe_hasta')->nullable();

                $t->string('estado', 12)->default('pendiente')->index(); // pendiente|enviado|error|descartado
                $t->unsignedSmallInteger('intentos')->default(0);
                $t->string('error', 300)->nullable();
                $t->timestamp('enviado_at')->nullable();
                $t->timestamps();

                $t->index(['company_id', 'estado']);
                // Una huella viva por empresa: es lo que hace el control de
                // repetición, y en la base y no en el código para que aguante
                // dos ejecuciones a la vez.
                $t->unique(['company_id', 'dedupe'], 'whatsapp_queue_dedupe_unq');
            });
        }

        // La baja del cliente. Sin esto no se puede escribir a nadie que no
        // sea el dueño: quien pide la baja y sigue recibiendo, reporta — y un
        // reporte cuesta el número.
        if (Schema::hasTable('customers') && ! Schema::hasColumn('customers', 'whatsapp_opt_out')) {
            Schema::table('customers', function (Blueprint $t) {
                $t->boolean('whatsapp_opt_out')->default(false);
                $t->timestamp('whatsapp_opt_out_at')->nullable();
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('whatsapp_queue');
        if (Schema::hasTable('customers') && Schema::hasColumn('customers', 'whatsapp_opt_out')) {
            Schema::table('customers', function (Blueprint $t) {
                $t->dropColumn(['whatsapp_opt_out', 'whatsapp_opt_out_at']);
            });
        }
    }
};
