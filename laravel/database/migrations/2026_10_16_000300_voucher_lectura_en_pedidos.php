<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Resultado de la lectura del voucher con IA (LectorVoucher): si la imagen es de
 * verdad un comprobante de pago y por qué no, cuando no lo es.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('wa_pedidos')) return;
        Schema::table('wa_pedidos', function (Blueprint $t) {
            if (! Schema::hasColumn('wa_pedidos', 'voucher_valido')) $t->boolean('voucher_valido')->nullable();
            if (! Schema::hasColumn('wa_pedidos', 'voucher_nota')) $t->string('voucher_nota', 200)->nullable();
        });
    }

    public function down(): void
    {
        if (! Schema::hasTable('wa_pedidos')) return;
        Schema::table('wa_pedidos', function (Blueprint $t) {
            foreach (['voucher_valido', 'voucher_nota'] as $c) if (Schema::hasColumn('wa_pedidos', $c)) $t->dropColumn($c);
        });
    }
};
