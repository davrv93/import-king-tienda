<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Campos que le faltaban a innomax_ticket_evidencias para que la descarga real
 * del adjunto de WhatsApp (App\Support\Innomax\Evidencia) sea recuperable.
 *
 * POR QUÉ `disco`
 * ---------------
 * El guardado imita al del resto del sistema: se intenta MinIO (disco `s3`) y,
 * si el almacén no responde, se cae a `local` para no perder la foto. Sin
 * anotar en qué disco quedó, quien luego quiera servir el archivo tiene que
 * probar los dos a ciegas —es lo que hoy hace ReceiptsController@archivo, con
 * un `exists()` fallido contra MinIO por cada lectura de un archivo local—.
 * Guardar el disco convierte esa adivinanza en un dato: una columna de 12
 * caracteres contra una llamada de red inútil por cada visita a la galería.
 *
 * POR QUÉ EL UNIQUE (ticket_id, wa_id)
 * ------------------------------------
 * `wa_id` ya nació como «llave natural contra duplicados cuando el webhook se
 * reintenta», pero solo tenía índice normal: nada impedía dos filas iguales.
 * Evolution reintenta el webhook cuando el backend tarda, y la comprobación
 * previa en PHP («¿ya existe esta evidencia?») es un SELECT seguido de un
 * INSERT: dos reintentos simultáneos leen los dos que no existe y ambos
 * insertan. El resultado es la misma foto dos veces en la ficha del técnico.
 * La garantía va a la base, igual que el correlativo de los tickets.
 *
 * Es por TICKET y no global porque la misma foto puede adjuntarse legítimamente
 * a dos incidencias distintas (un tablero que falla dos veces), y porque las
 * subidas manuales desde el panel no traen wa_id: en Postgres los NULL no
 * chocan entre sí, así que un unique con nulos no estorba a las subidas a mano.
 *
 * Idempotente por partida doble (guardas de hasColumn y comprobación del
 * índice en pg_indexes): estas migraciones se reejecutan en siete entornos.
 */
return new class extends Migration
{
    private const TABLA  = 'innomax_ticket_evidencias';
    private const INDICE = 'innomax_evidencias_ticket_wa_unique';

    public function up(): void
    {
        if (! Schema::hasTable(self::TABLA)) return;   // la tabla base aún no está: nada que ampliar

        if (! Schema::hasColumn(self::TABLA, 'disco')) {
            Schema::table(self::TABLA, function (Blueprint $t) {
                // 's3' por defecto porque es el camino normal; 'local' solo
                // queda escrito cuando MinIO no respondió.
                $t->string('disco', 12)->default('s3');
            });
        }

        // El UNIQUE no se puede crear a ciegas: si una instancia ya acumuló
        // duplicados, el CREATE INDEX revienta y tumba el deploy entero. Se
        // comprueba primero y, si los hay, se deja constancia y se sigue: el
        // código ya deduplica en PHP y una migración no puede decidir por su
        // cuenta qué evidencia borrar.
        if (! $this->indiceExiste() && ! $this->hayDuplicados()) {
            Schema::table(self::TABLA, function (Blueprint $t) {
                $t->unique(['ticket_id', 'wa_id'], self::INDICE);
            });
        }
    }

    public function down(): void
    {
        if (! Schema::hasTable(self::TABLA)) return;

        if ($this->indiceExiste()) {
            Schema::table(self::TABLA, function (Blueprint $t) {
                $t->dropUnique(self::INDICE);
            });
        }
        if (Schema::hasColumn(self::TABLA, 'disco')) {
            Schema::table(self::TABLA, function (Blueprint $t) {
                $t->dropColumn('disco');
            });
        }
    }

    /** ¿Ya está el índice? Se pregunta al catálogo, no se asume por el nombre. */
    private function indiceExiste(): bool
    {
        try {
            return DB::table('pg_indexes')
                ->where('tablename', self::TABLA)
                ->where('indexname', self::INDICE)
                ->exists();
        } catch (\Throwable $e) {
            // Otro motor (o sin permiso al catálogo): mejor no crear el índice
            // que arriesgar un CREATE que falle a mitad del deploy.
            return true;
        }
    }

    /**
     * Pares (ticket, wa_id) repetidos que impedirían el UNIQUE.
     *
     * El `select` explícito NO es cosmético. Sin él el query builder emite
     * `select *` junto al `group by`, y Postgres lo rechaza («column id must
     * appear in the GROUP BY clause»). Ese error no se queda en el catch de
     * abajo: aborta la TRANSACCIÓN en la que Laravel envuelve la migración, así
     * que el `ALTER TABLE ... ADD disco` de más arriba se pierde en el rollback
     * mientras la migración se registra igual como aplicada. Resultado
     * observado en boticalima2 (2026-08-28): «Migrated» en verde, y ni la
     * columna ni el índice en la base. Con las dos columnas del GROUP BY
     * proyectadas, la consulta es válida y el catch solo actúa ante fallos de
     * verdad.
     */
    private function hayDuplicados(): bool
    {
        try {
            $dups = DB::table(self::TABLA)
                ->select('ticket_id', 'wa_id')
                ->whereNotNull('wa_id')
                ->groupBy('ticket_id', 'wa_id')
                ->havingRaw('COUNT(*) > 1')
                ->limit(1)
                ->get();

            if ($dups->isEmpty()) return false;

            \Illuminate\Support\Facades\Log::warning(
                'innomax_ticket_evidencias: hay (ticket_id, wa_id) duplicados; '
                . 'no se creó el índice ' . self::INDICE . '. Depúralos y vuelve a migrar.'
            );
            return true;
        } catch (\Throwable $e) {
            return true;   // ante la duda, no crear el índice
        }
    }
};
