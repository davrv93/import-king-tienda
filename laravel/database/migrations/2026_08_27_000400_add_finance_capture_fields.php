<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Las DOS capturas que le faltan al módulo Finanzas (funciones 92 y 149).
 *
 * 1) `expense_budgets.dia_pago` — el presupuesto guarda el PERIODO (YYYY-MM),
 *    no el día. Sin el día no hay calendario: «alquiler de setiembre» no se
 *    puede poner en una casilla del mes. Es nullable a propósito: mientras una
 *    línea no lo tenga, la pantalla la lista como «sin día de pago · asignar»
 *    en vez de inventarle una fecha (regla del proyecto: sin dato no hay cifra).
 *    Se guarda el DÍA (1-31), no una fecha completa, porque la línea se repite
 *    todos los meses: el alquiler es «el 10», no «el 10 de setiembre de 2026».
 *    El día 29, 30 o 31 en un mes que no lo tiene se recorta al último día del
 *    mes en el controlador; no se guarda ninguna fecha imposible.
 *
 * 2) `expense_entries.foto_*` — la foto del recibo. Mismo patrón que
 *    `product_lots.evidence_path`: el binario vive en MinIO (disco `s3`, con
 *    respaldo en `local` si el bucket falla) y la fila guarda solo la ruta.
 *    `foto_mime` y `foto_nombre` se guardan para poder servir el archivo con su
 *    Content-Type real — un recibo puede llegar como JPEG, PNG, HEIC o PDF y
 *    servirlo todo como image/jpeg rompe la vista previa.
 *
 * Sin FK, por convención del proyecto desde 2026_07_15 (multi-tenant por
 * company_id y tablas que se crean en orden distinto según la instancia).
 */
class AddFinanceCaptureFields extends Migration
{
    public function up()
    {
        if (Schema::hasTable('expense_budgets') && ! Schema::hasColumn('expense_budgets', 'dia_pago')) {
            Schema::table('expense_budgets', function (Blueprint $table) {
                $table->unsignedSmallInteger('dia_pago')->nullable()->after('periodo');
            });
        }

        if (Schema::hasTable('expense_entries')) {
            Schema::table('expense_entries', function (Blueprint $table) {
                if (! Schema::hasColumn('expense_entries', 'foto_path')) {
                    $table->string('foto_path', 500)->nullable();
                }
                if (! Schema::hasColumn('expense_entries', 'foto_mime')) {
                    $table->string('foto_mime', 100)->nullable();
                }
                if (! Schema::hasColumn('expense_entries', 'foto_nombre')) {
                    $table->string('foto_nombre', 200)->nullable();
                }
                if (! Schema::hasColumn('expense_entries', 'foto_size')) {
                    $table->unsignedBigInteger('foto_size')->nullable();
                }
            });

            // El filtro «Sin foto (N)» es la consulta que el dueño repite cada
            // mes; sin índice recorre toda la tabla de gastos del tenant.
            $indexName = 'expense_entries_company_id_foto_path_index';
            if (! $this->indexExists('expense_entries', $indexName)) {
                Schema::table('expense_entries', function (Blueprint $table) use ($indexName) {
                    $table->index(['company_id', 'foto_path'], $indexName);
                });
            }
        }
    }

    public function down()
    {
        if (Schema::hasTable('expense_budgets') && Schema::hasColumn('expense_budgets', 'dia_pago')) {
            Schema::table('expense_budgets', function (Blueprint $table) {
                $table->dropColumn('dia_pago');
            });
        }

        if (Schema::hasTable('expense_entries')) {
            $indexName = 'expense_entries_company_id_foto_path_index';
            if ($this->indexExists('expense_entries', $indexName)) {
                Schema::table('expense_entries', function (Blueprint $table) use ($indexName) {
                    $table->dropIndex($indexName);
                });
            }
            $cols = array_values(array_filter(
                ['foto_path', 'foto_mime', 'foto_nombre', 'foto_size'],
                fn ($c) => Schema::hasColumn('expense_entries', $c)
            ));
            if ($cols) {
                Schema::table('expense_entries', function (Blueprint $table) use ($cols) {
                    $table->dropColumn($cols);
                });
            }
        }
    }

    private function indexExists(string $table, string $index): bool
    {
        try {
            return Schema::getConnection()->getDoctrineSchemaManager()
                ->listTableDetails($table)->hasIndex($index);
        } catch (\Throwable $e) {
            // Sin doctrine/dbal disponible: se consulta el catálogo de Postgres.
            try {
                $rows = Schema::getConnection()->select(
                    'select indexname from pg_indexes where tablename = ? and indexname = ?',
                    [$table, $index]
                );
                return count($rows) > 0;
            } catch (\Throwable $e2) {
                return false;
            }
        }
    }
}
