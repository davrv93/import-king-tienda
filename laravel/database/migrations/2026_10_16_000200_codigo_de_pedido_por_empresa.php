<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Número de orden por empresa para los pedidos (web y WhatsApp).
 *
 * Antes el código era «WA-<id>», con el autoincremental de wa_pedidos: global
 * a toda la base, así que dos empresas en la misma base se saltaban números y
 * el cliente veía «WA-4817» en su primer pedido. Ahora cada empresa lleva su
 * correlativo en pedido_secuencias («OV01-000001») y el pedido lo guarda en
 * `codigo`. Los pedidos viejos sin código se siguen mostrando como WA-<id>.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('pedido_secuencias')) {
            Schema::create('pedido_secuencias', function (Blueprint $t) {
                $t->unsignedBigInteger('company_id')->primary();
                $t->string('prefijo', 10)->default('OV01');
                $t->unsignedBigInteger('ultimo')->default(0);
                $t->timestamps();
            });
        }

        if (Schema::hasTable('wa_pedidos')) {
            Schema::table('wa_pedidos', function (Blueprint $t) {
                if (! Schema::hasColumn('wa_pedidos', 'codigo')) $t->string('codigo', 30)->nullable();
                // web | whatsapp: de dónde vino el pedido (el reporte los separa).
                if (! Schema::hasColumn('wa_pedidos', 'origen')) $t->string('origen', 12)->nullable();
                if (! Schema::hasColumn('wa_pedidos', 'email')) $t->string('email', 120)->nullable();
                // yape | plin | transferencia | efectivo: lo que eligió en el checkout.
                if (! Schema::hasColumn('wa_pedidos', 'pago_metodo')) $t->string('pago_metodo', 20)->nullable();
            });
            Schema::table('wa_pedidos', function (Blueprint $t) {
                $t->unique(['company_id', 'codigo'], 'wa_pedidos_company_codigo_unique');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('wa_pedidos') && Schema::hasColumn('wa_pedidos', 'codigo')) {
            Schema::table('wa_pedidos', function (Blueprint $t) {
                $t->dropUnique('wa_pedidos_company_codigo_unique');
                $t->dropColumn(['codigo', 'origen', 'email', 'pago_metodo']);
            });
        }
        Schema::dropIfExists('pedido_secuencias');
    }
};
