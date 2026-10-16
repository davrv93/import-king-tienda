<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * La marca de origen del pedido («Tienda web · pago declarado») se guardaba en
 * una columna `nota` que el código de VentaBot/ValidacionPedido ya usaba…
 * pero que la migración original nunca creó: el reclamo de un pedido web
 * («WA-N») reventaba con Undefined column y el bot caía al menú de saludo.
 */
class AddNotaToWaPedidos extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('wa_pedidos') || Schema::hasColumn('wa_pedidos', 'nota')) return;
        Schema::table('wa_pedidos', function (Blueprint $t) {
            $t->string('nota', 160)->nullable()->after('total');
        });
    }

    public function down()
    {
        if (! Schema::hasTable('wa_pedidos') || ! Schema::hasColumn('wa_pedidos', 'nota')) return;
        Schema::table('wa_pedidos', function (Blueprint $t) {
            $t->dropColumn('nota');
        });
    }
}
