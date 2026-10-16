<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// CashSessionController nunca escribía company_id: todas las cajas quedaron
// huérfanas (NULL). Ahora que el controlador filtra por tenant, esas filas
// desaparecerían de sus dueños — se les asigna la company del usuario que
// abrió la caja (o la company mínima como último recurso). Idempotente:
// solo toca filas con company_id NULL.
class BackfillCompanyIdOnCashSessions extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('cash_sessions') || ! Schema::hasColumn('cash_sessions', 'company_id')) {
            return;
        }

        DB::statement("
            UPDATE cash_sessions cs
            SET company_id = u.company_id
            FROM users u
            WHERE cs.user_id = u.id
              AND cs.company_id IS NULL
              AND u.company_id IS NOT NULL
        ");

        $fallback = DB::table('companies')->min('id');
        if ($fallback) {
            DB::table('cash_sessions')->whereNull('company_id')->update(['company_id' => $fallback]);
        }
    }

    public function down()
    {
        // Sin reversa: no hay forma de distinguir las filas backfilleadas.
    }
}
