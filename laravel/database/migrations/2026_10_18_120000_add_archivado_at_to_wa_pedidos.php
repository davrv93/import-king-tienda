<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Archivar órdenes cerradas (anuladas, rechazadas, vencidas o entregadas): salen
 * de la lista de «Órdenes» y de sus contadores, pero no se borran. Se ven con el
 * filtro «Archivadas» y se pueden restaurar.
 */
class AddArchivadoAtToWaPedidos extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('wa_pedidos') || Schema::hasColumn('wa_pedidos', 'archivado_at')) return;
        Schema::table('wa_pedidos', function (Blueprint $t) {
            $t->timestamp('archivado_at')->nullable();
        });
    }

    public function down()
    {
        if (! Schema::hasTable('wa_pedidos') || ! Schema::hasColumn('wa_pedidos', 'archivado_at')) return;
        Schema::table('wa_pedidos', function (Blueprint $t) {
            $t->dropColumn('archivado_at');
        });
    }
}
