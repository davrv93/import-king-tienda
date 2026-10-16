<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Números autorizados por empresa para el canal de WhatsApp.
 *
 * Hasta ahora el único número con poderes era el «destino» de los avisos (el
 * titular). Esta tabla suma destinatarios adicionales con permisos por número:
 * usar el asistente de gerencia, recibir los avisos del negocio (con
 * granularidad opcional por tipo en `avisos`) y subir facturas por foto.
 * El titular conserva TODOS los poderes implícitamente y es quien administra
 * esta lista (desde el menú del bot, opción «Números autorizados»).
 */
class CreateWhatsappContactosTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('whatsapp_contactos')) return;

        Schema::create('whatsapp_contactos', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('company_id')->index();
            $table->string('numero', 20);              // normalizado: 519XXXXXXXX
            $table->string('nombre', 80)->default('');
            $table->boolean('puede_gerencia')->default(false);
            $table->boolean('recibe_avisos')->default(false);
            $table->boolean('puede_facturas')->default(false);
            // null = todos los tipos de aviso; lista JSON = solo esos tipos.
            $table->json('avisos')->nullable();
            $table->boolean('activo')->default(true);
            $table->timestamps();

            $table->unique(['company_id', 'numero']);
        });
    }

    public function down()
    {
        Schema::dropIfExists('whatsapp_contactos');
    }
}
