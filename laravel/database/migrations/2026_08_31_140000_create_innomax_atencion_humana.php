<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Filtro bot ↔ humano por cliente (módulo 2 de Innomax Pase).
 *
 * Un número marcado aquí NO es atendido por el bot: sus mensajes van al buzón
 * y avisan al titular, como cuando no había bot. Es la decisión «a este
 * cliente lo atiende una persona» que pidió INNOMAX, tomada por número de
 * WhatsApp porque es la identidad real del canal (un cliente corporativo
 * escribe desde varios números y cada uno se decide por separado).
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('innomax_atencion_humana')) return;

        Schema::create('innomax_atencion_humana', function (Blueprint $t) {
            $t->id();
            $t->unsignedBigInteger('company_id');
            $t->string('numero', 20);              // solo dígitos, normalizado
            $t->string('marcado_por', 120)->nullable();
            $t->timestamps();
            $t->unique(['company_id', 'numero']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('innomax_atencion_humana');
    }
};
