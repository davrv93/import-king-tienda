<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Atributos libres del producto para rubros que no son farmacia (perfumería:
 * género, mililitros, familia olfativa, notas, descripción para la tienda web,
 * fotos adicionales y si se publica en la tienda). Un JSON y no diez columnas:
 * cada rubro guarda lo suyo sin tocar la tabla que comparten todos.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasColumn('products', 'atributos')) {
            Schema::table('products', function (Blueprint $t) {
                $t->jsonb('atributos')->nullable();
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasColumn('products', 'atributos')) {
            Schema::table('products', function (Blueprint $t) {
                $t->dropColumn('atributos');
            });
        }
    }
};
