<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// Doble clic / reintento de red en open() podía crear dos cash_sessions
// 'open' para el mismo terminal_code antes de que el lockForUpdate() del
// controlador alcance a bloquear la segunda petición. Este índice único
// parcial es la defensa a nivel de BD: Laravel no soporta índices
// parciales via el schema builder, por eso se usa DB::statement.
class AddUniqueOpenTerminalIndexToCashSessions extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('cash_sessions')) {
            return;
        }

        DB::statement("
            CREATE UNIQUE INDEX IF NOT EXISTS cash_sessions_open_terminal_unique
            ON cash_sessions (company_id, terminal_code)
            WHERE status = 'open'
        ");
    }

    public function down()
    {
        DB::statement('DROP INDEX IF EXISTS cash_sessions_open_terminal_unique');
    }
}
