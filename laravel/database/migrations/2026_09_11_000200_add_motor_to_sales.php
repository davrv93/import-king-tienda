<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * `sales.motor` — qué runtime escribió cada venta.
 *
 * ╔══════════════════════════════════════════════════════════════════════════╗
 * ║ CONTRATO — lo lee el panel de estadisticas. No cambiar a la ligera.       ║
 * ║                                                                          ║
 * ║   Columna : sales.motor                                                  ║
 * ║   Tipo    : varchar(8) NULL                                              ║
 * ║   Valores : 'php'  -> la escribio Laravel (SaleController@store)          ║
 * ║             'go'   -> la escribio el pod Go (emitirComprobante)           ║
 * ║             NULL   -> "no se sabe". Cubre TRES casos: venta anterior a    ║
 * ║                       esta migracion; instancia donde no ha pasado; y     ║
 * ║                       fila creada por un IMPORTADOR o un comando de       ║
 * ║                       consola (SaleImportController, SelectechImport,     ║
 * ║                       SyncProdSalesGap, SalesProductSyncController), que  ║
 * ║                       NO marcan a proposito: no son una peticion de un    ║
 * ║                       cajero y contarlas como "motor PHP" inflaria el     ║
 * ║                       recuento con una carga masiva.                      ║
 * ║                                                                          ║
 * ║   NULL NO SIGNIFICA PHP. Significa "no se sabe". Contar los NULL como PHP ║
 * ║   mete todo el historico en el motor viejo y hace creer que el nuevo no   ║
 * ║   se usa. Un recuento honesto agrupa por `motor` y ensena los tres:       ║
 * ║       SELECT motor, count(*) FROM sales                                   ║
 * ║        WHERE company_id = ? AND created_at >= ? GROUP BY motor;           ║
 * ║                                                                          ║
 * ║   La misma definicion, en el pod:                                         ║
 * ║     pjgfarma/esqueleto-demo/pod/interno/api/motor.go                      ║
 * ╚══════════════════════════════════════════════════════════════════════════╝
 *
 * ── Por que una columna nueva y no una que ya existe ────────────────────────
 * La tentacion era `terminal_code`: es texto, es opcional y casi nadie la mira.
 * Secuestrarla sale gratis hoy y carisimo el dia que alguien cuadre una caja
 * por terminal y le aparezcan ventas de una caja que no existe. Una columna
 * que significa dos cosas segun quien la escribio no es una columna, es una
 * trampa. Aditiva, anulable, con su nombre.
 *
 * ── Por que no se usa Schema::hasColumn para comprobar ──────────────────────
 * `Schema::hasColumn` lee un esquema CACHEADO: preguntar por una columna justo
 * despues de anadirla en la misma migracion contesta que no existe. Eso ya
 * costo un indice de idempotencia que se salto en silencio en dos instancias
 * con ventas reales (ver 2026_09_11_000100). Aqui se pregunta al catalogo de
 * Postgres, que no miente.
 *
 * ── Por que nullable y sin defecto ─────────────────────────────────────────
 * Un DEFAULT 'php' marcaria como PHP las ventas que el pod inserte en una base
 * donde su INSERT todavia no nombre la columna. Preferimos el hueco honesto:
 * NULL se ve, un 'php' falso no.
 *
 * Idempotente: se puede pasar por las ocho instancias sin mirar cual la tiene.
 */
return new class extends Migration
{
    private const TABLA   = 'sales';
    private const COLUMNA = 'motor';

    public function up(): void
    {
        if (! Schema::hasTable(self::TABLA)) {
            return;
        }

        if ($this->existeColumna()) {
            return;
        }

        DB::statement(sprintf(
            'ALTER TABLE public.%s ADD COLUMN %s varchar(8) NULL',
            self::TABLA,
            self::COLUMNA
        ));

        // Indice parcial: el panel siempre pregunta por las ventas MARCADAS
        // ("cuantas hizo cada motor"), nunca por las NULL, que son el historico
        // entero y no dicen nada. Un indice sobre toda la columna seria casi
        // todo NULL y no ahorraria una sola lectura.
        DB::statement(sprintf(
            'CREATE INDEX IF NOT EXISTS %s_%s_idx ON public.%s (company_id, %s, created_at)
              WHERE %s IS NOT NULL',
            self::TABLA,
            self::COLUMNA,
            self::TABLA,
            self::COLUMNA,
            self::COLUMNA
        ));
    }

    public function down(): void
    {
        // Se retira, a diferencia del indice de idempotencia: esta columna no
        // protege ningun dato, solo explica quien lo escribio. Perder la
        // explicacion es reversible; perder un correlativo no.
        if (! Schema::hasTable(self::TABLA) || ! $this->existeColumna()) {
            return;
        }
        DB::statement(sprintf('DROP INDEX IF EXISTS public.%s_%s_idx', self::TABLA, self::COLUMNA));
        DB::statement(sprintf('ALTER TABLE public.%s DROP COLUMN %s', self::TABLA, self::COLUMNA));
    }

    private function existeColumna(): bool
    {
        return DB::selectOne(
            'SELECT 1 AS x FROM information_schema.columns
              WHERE table_schema = current_schema()
                AND table_name = ? AND column_name = ?',
            [self::TABLA, self::COLUMNA]
        ) !== null;
    }
};
