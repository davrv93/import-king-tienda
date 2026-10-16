<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * El índice que impide dos cajas abiertas en el mismo terminal pasa a contar
 * también la SUCURSAL.
 *
 * Por qué: `cash_sessions_open_terminal_unique` (migración 2026_07_16_000200)
 * es UNIQUE (company_id, terminal_code) WHERE status='open'. Con un solo local
 * eso es exactamente lo que se quiere. Con dos, no: los terminales se llaman
 * igual en todas partes —«CAJA-01» es el nombre natural de la primera caja de
 * CUALQUIER tienda— así que al abrir la caja de la segunda sucursal la BD
 * responde violación de índice único y el cajero se queda sin poder vender. El
 * mensaje que vería además es engañoso: «ese terminal ya tiene una caja
 * abierta», señalando a un local en el que no ha estado nunca.
 *
 * COALESCE(branch_id, 0) y no branch_id a secas: en Postgres NULL nunca es
 * igual a NULL, así que un índice sobre la columna cruda dejaría de proteger a
 * las empresas SIN sucursales (todas las filas con branch_id nulo se
 * considerarían distintas entre sí y podrían abrirse dos cajas en el mismo
 * terminal). Con COALESCE, esas filas comparten el valor 0 y la protección
 * de siempre sigue en pie.
 *
 * El índice viejo se borra DESPUÉS de crear el nuevo: entre medias la tabla
 * nunca queda sin protección.
 */
class ScopeOpenTerminalIndexByBranch extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('cash_sessions')) {
            return;
        }

        // Sin la columna (instancia que aún no corrió 2026_09_14_100000) no hay
        // nada que acotar: se deja el índice de empresa tal cual.
        if (! Schema::hasColumn('cash_sessions', 'branch_id')) {
            return;
        }

        DB::statement("
            CREATE UNIQUE INDEX IF NOT EXISTS cash_sessions_open_terminal_branch_unique
            ON cash_sessions (company_id, COALESCE(branch_id, 0), terminal_code)
            WHERE status = 'open'
        ");

        DB::statement('DROP INDEX IF EXISTS cash_sessions_open_terminal_unique');
    }

    public function down()
    {
        if (! Schema::hasTable('cash_sessions')) {
            return;
        }

        // Volver atrás puede fallar legítimamente: si ya hay dos cajas abiertas
        // con el mismo terminal en sucursales distintas, el índice viejo NO
        // puede crearse, y forzarlo significaría borrar una caja abierta. Se
        // avisa y se deja la base como está en vez de destruir datos.
        try {
            DB::statement("
                CREATE UNIQUE INDEX IF NOT EXISTS cash_sessions_open_terminal_unique
                ON cash_sessions (company_id, terminal_code)
                WHERE status = 'open'
            ");
            DB::statement('DROP INDEX IF EXISTS cash_sessions_open_terminal_branch_unique');
        } catch (\Throwable $e) {
            throw new \RuntimeException(
                'No se puede restaurar cash_sessions_open_terminal_unique: hay cajas abiertas '
                . 'con el mismo terminal en sucursales distintas. Ciérralas antes de revertir. '
                . 'Detalle: ' . $e->getMessage()
            );
        }
    }
}
