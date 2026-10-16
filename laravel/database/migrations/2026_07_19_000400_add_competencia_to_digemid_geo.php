<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Marca de "esta botica es mi competencia".
 *
 * Va en la tabla de geo porque ya está por empresa + establecimiento y ahí
 * viven las boticas que el usuario ve en el mapa. La marca es una decisión
 * del boticario (él sabe quién le disputa el cliente de verdad), no algo que
 * se pueda inferir de la distancia sola.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('digemid_establecimiento_geo', function (Blueprint $table) {
            $table->boolean('es_competencia')->default(false)->index();
        });
    }

    public function down(): void
    {
        Schema::table('digemid_establecimiento_geo', function (Blueprint $table) {
            $table->dropColumn('es_competencia');
        });
    }
};
