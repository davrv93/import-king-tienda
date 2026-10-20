<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Guiones del bot de ventas (Imports King): conversaciones armadas por el
 * dueño, paso a paso, con texto y fotos. El primero es «evidencia» (opción 6
 * del menú): fotos de productos y de entregas reales con su descripción, para
 * que el cliente vea que el negocio es confiable.
 *
 * Una fila por (empresa, clave). `pasos` es un JSON ordenado de
 * {tipo: texto|foto, texto, pie, imagen: {ruta, disco, nombre, mime}}; las fotos
 * viven en el disco de archivos bajo guiones/{company_id}/. Idempotente.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('wa_guiones')) return;
        Schema::create('wa_guiones', function (Blueprint $t) {
            $t->id();
            $t->unsignedBigInteger('company_id');
            $t->string('clave', 40);                           // evidencia, …  (minúsculas, guion bajo)
            $t->string('titulo', 80);
            $t->string('etiqueta_menu', 24);                   // lo que se ve como opción del menú (WhatsApp: 24 caracteres)
            $t->unsignedTinyInteger('posicion_menu')->default(6);
            $t->boolean('activo')->default(false);
            $t->json('pasos')->nullable();
            $t->timestamps();

            $t->unique(['company_id', 'clave']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('wa_guiones');
    }
};
