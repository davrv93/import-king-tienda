<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Segundo resumen del día: el del mediodía.
 *
 * La tabla nació con un único resumen por empresa y fecha, porque solo existía
 * el matutino. Al añadir el de las 12:30 esa restricción deja de ser una
 * garantía y pasa a ser un borrado: `updateOrInsert` por (empresa, fecha)
 * escribiría el resumen del mediodía ENCIMA del de la mañana, y el enlace que
 * el gerente recibió a las 7:30 —que ya está en su chat— empezaría a mostrar
 * cifras de mediodía bajo el título del matutino. Nadie vería un error; vería
 * números distintos a los que leyó, que es peor.
 *
 * Por eso el turno entra en la clave. Sigue habiendo un resumen por empresa,
 * fecha y turno, así que los comandos se pueden reintentar sin duplicar filas.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('morning_reports')) return;

        if (! Schema::hasColumn('morning_reports', 'turno')) {
            Schema::table('morning_reports', function (Blueprint $t) {
                // Las filas que ya existen son todas matutinas: es el único
                // resumen que hubo hasta hoy.
                $t->string('turno', 12)->default('matutino')->after('fecha');
            });
        }

        // El índice viejo se cae ANTES de crear el nuevo: mientras siga vivo,
        // el segundo resumen del día choca contra él y el aviso no sale.
        //
        // Va en try/catch porque esta migración corre sobre siete instancias y
        // no todas tienen por qué llevar el índice con el nombre convencional
        // (una restauración de respaldo puede haberlo renombrado). Si no está,
        // no hay nada que quitar y seguir es lo correcto.
        try {
            Schema::table('morning_reports', function (Blueprint $t) {
                $t->dropUnique('morning_reports_company_id_fecha_unique');
            });
        } catch (\Throwable $e) {
            // Ya no existía.
        }

        try {
            Schema::table('morning_reports', function (Blueprint $t) {
                $t->unique(['company_id', 'fecha', 'turno'], 'morning_reports_company_fecha_turno_unique');
            });
        } catch (\Throwable $e) {
            // Ya existía (migración reejecutada).
        }

        // Defensa por si la columna se creó sin default en algún motor.
        DB::table('morning_reports')->whereNull('turno')->update(['turno' => 'matutino']);
    }

    public function down(): void
    {
        if (! Schema::hasTable('morning_reports')) return;

        // Al revertir solo puede sobrevivir un resumen por día: se quedan los
        // matutinos, que son los que el índice original admitía.
        DB::table('morning_reports')->where('turno', '<>', 'matutino')->delete();

        try {
            Schema::table('morning_reports', function (Blueprint $t) {
                $t->dropUnique('morning_reports_company_fecha_turno_unique');
            });
        } catch (\Throwable $e) {
        }
        try {
            Schema::table('morning_reports', function (Blueprint $t) {
                $t->unique(['company_id', 'fecha'], 'morning_reports_company_id_fecha_unique');
            });
        } catch (\Throwable $e) {
        }

        if (Schema::hasColumn('morning_reports', 'turno')) {
            Schema::table('morning_reports', function (Blueprint $t) {
                $t->dropColumn('turno');
            });
        }
    }
};
