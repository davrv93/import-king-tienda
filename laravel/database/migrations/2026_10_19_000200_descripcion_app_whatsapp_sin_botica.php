<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Import King es una tienda de perfumes: la ficha de la app de WhatsApp en
 * Aplicaciones decía «el WhatsApp de la botica». Solo cambia el texto.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('core_apps')) return;
        DB::table('core_apps')->where('slug', 'whatsapp')->update([
            'description' => DB::raw("replace(replace(description, 'WhatsApp de la botica', 'WhatsApp del negocio'), 'la botica', 'el negocio')"),
        ]);
    }

    public function down(): void
    {
        // Solo texto: no hay nada que deshacer.
    }
};
