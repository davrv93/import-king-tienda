<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Asegura `sales_company_client_uuid_unique`, el cerrojo de la idempotencia del POS.
 *
 * ── Por que hace falta una migracion nueva ──────────────────────────────────
 * `2026_07_20_000200_add_offline_sync_to_sales` ya intentaba crearlo, pero en el
 * mismo paso en que ANADE la columna `client_uuid` decide si crear el indice
 * preguntando `Schema::hasColumn('sales','client_uuid')`. Esa pregunta lee el
 * esquema cacheado: en una base donde la columna se acaba de crear responde que
 * no existe, el indice se salta... y la migracion se registra como correcta.
 *
 * Resultado medido el 2026-09-11 sobre las ocho instancias: lo tenian las bases
 * donde `client_uuid` ya existia de antes, y NO lo tenian las dos creadas desde
 * cero mas recientemente — entre ellas un cliente con ventas reales.
 *
 * Sin este indice, dos POST con el mismo `client_uuid` —un reintento tras un
 * corte de red, un doble clic en el POS— crean DOS comprobantes y gastan DOS
 * correlativos fiscales. La aplicacion tiene su propia comprobacion, pero una
 * carrera justa se le cuela: el cerrojo de verdad es este indice.
 *
 * Como esa migracion ya figura corrida, no volvera a ejecutarse nunca. De ahi
 * esta, que es idempotente y se puede pasar por todas las instancias.
 */
return new class extends Migration
{
    private const INDICE = 'sales_company_client_uuid_unique';

    public function up(): void
    {
        if (! Schema::hasTable('sales')) {
            return;
        }

        // Se pregunta al catalogo de Postgres, NO a Schema::hasColumn(): es
        // justo la respuesta cacheada de ese metodo la que causo el problema.
        $falta = DB::selectOne(
            "SELECT 1 AS x FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ?",
            [self::INDICE]
        ) === null;

        if (! $falta) {
            return;
        }

        $columnas = DB::selectOne(
            "SELECT count(*) AS n FROM information_schema.columns
              WHERE table_name = 'sales' AND column_name IN ('company_id','client_uuid')"
        );
        if ((int) ($columnas->n ?? 0) < 2) {
            // Sin las columnas no hay nada que indexar. Se avisa en vez de
            // pasar de largo en silencio, que es como se llego hasta aqui.
            throw new RuntimeException(
                'sales no tiene company_id y/o client_uuid: revisa 2026_07_20_000200 antes de seguir.'
            );
        }

        $dup = DB::selectOne(
            "SELECT count(*) AS n FROM (
                 SELECT company_id, client_uuid FROM sales
                  WHERE client_uuid IS NOT NULL
                  GROUP BY 1, 2 HAVING count(*) > 1
             ) d"
        );
        if ((int) ($dup->n ?? 0) > 0) {
            // Duplicados = ya se cobro algo dos veces. Crear el indice a la
            // fuerza fallaria; callarse seria peor. Que lo vea una persona.
            throw new RuntimeException(sprintf(
                'Hay %d pares (company_id, client_uuid) repetidos en sales: '
                . 'revisalos antes de crear el indice, porque significan comprobantes duplicados.',
                (int) $dup->n
            ));
        }

        DB::statement(sprintf(
            'CREATE UNIQUE INDEX %s ON public.sales USING btree (company_id, client_uuid)',
            self::INDICE
        ));
    }

    public function down(): void
    {
        // No se retira: quitarlo reabre la puerta a cobrar dos veces la misma
        // venta, y ninguna vuelta atras justifica eso.
    }
};
