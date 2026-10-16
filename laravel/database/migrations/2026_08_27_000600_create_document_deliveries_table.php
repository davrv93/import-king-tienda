<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Mostrador (plan micro, funciones 140 y 142): bitácora de ENVÍOS de un
// comprobante ya emitido y las dos marcas que la venta necesita para contarlo
// en el listado de Ventas.
//
// Hasta hoy no se guardaba nada: si el cliente decía «no me llegó», no había
// forma de saber cuándo, por dónde ni quién lo mandó. Esta tabla es esa prueba
// (una fila por intento, exitoso o fallido) y es lo que llena la columna
// «último envío» y el historial del comprobante.
//
// NO se agrega un `printed_at` genérico: dejarlo NULL en las ventas viejas
// habría marcado como «sin imprimir» todo el histórico. Se usa
// `print_pending_at`, que SOLO se estampa cuando una impresión falló de verdad
// y se borra en cuanto se imprime o se reenvía — las ventas anteriores quedan
// limpias, que es la verdad.
class CreateDocumentDeliveriesTable extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('document_deliveries')) {
            Schema::create('document_deliveries', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('company_id')->nullable();
                $table->unsignedBigInteger('sale_id');
                // correo | whatsapp | impresion
                $table->string('channel', 20);
                // A dónde fue: correo, teléfono, o el nombre del driver de impresión.
                $table->string('destination', 190)->nullable();
                // enviado | abierto | fallo
                //  · 'enviado' = el servidor confirmó la salida (correo, ticket impreso)
                //  · 'abierto' = se dejó listo pero NADIE puede confirmar la entrega
                //                (WhatsApp: se abre con el mensaje escrito, falta el toque)
                //  · 'fallo'   = no salió, con el motivo en `detail`
                $table->string('status', 20)->default('enviado');
                $table->string('detail', 300)->nullable();
                $table->unsignedBigInteger('user_id')->nullable();
                $table->string('user_name', 120)->nullable();
                $table->timestamps();

                $table->index(['company_id', 'sale_id'], 'idx_docdel_company_sale');
                $table->index(['company_id', 'created_at'], 'idx_docdel_company_created');
            });
        }

        if (Schema::hasTable('sales')) {
            Schema::table('sales', function (Blueprint $table) {
                // Token del enlace público del comprobante (pjg.pe/api/public/
                // comprobante/<token>). 40 hex, igual que quotes.public_token:
                // el token ES la autorización, no hay sesión del otro lado.
                if (! Schema::hasColumn('sales', 'public_token')) {
                    $table->string('public_token', 40)->nullable();
                }
                // Impresión fallida que el cajero no resolvió (pill «sin imprimir»).
                if (! Schema::hasColumn('sales', 'print_pending_at')) {
                    $table->timestamp('print_pending_at')->nullable();
                }
                // Denormalización del último envío: la columna «último envío»
                // del listado de Ventas se pinta sin recorrer la bitácora.
                if (! Schema::hasColumn('sales', 'last_delivery_at')) {
                    $table->timestamp('last_delivery_at')->nullable();
                }
                if (! Schema::hasColumn('sales', 'last_delivery_channel')) {
                    $table->string('last_delivery_channel', 20)->nullable();
                }
            });

            // Índices por existencia real: en Postgres un try/catch dentro de
            // una migración transaccional deja la transacción abortada y todo
            // lo que siga también falla (ver 2026_07_01_000004).
            $salesIx = $this->indexNames('sales');
            if (Schema::hasColumn('sales', 'public_token') && ! in_array('sales_public_token_unique', $salesIx, true)) {
                Schema::table('sales', function (Blueprint $table) {
                    // Postgres admite varios NULL en un índice único: las ventas
                    // que nunca generaron enlace no chocan entre sí.
                    $table->unique('public_token', 'sales_public_token_unique');
                });
            }
        }

        // 142: buscar un comprobante por el teléfono que dicta el cliente. Sin
        // este índice la consulta barre customers entera en cada tecleo.
        if (Schema::hasTable('customers') && Schema::hasColumn('customers', 'phone') && Schema::hasColumn('customers', 'company_id')) {
            if (! in_array('idx_customers_company_phone', $this->indexNames('customers'), true)) {
                Schema::table('customers', function (Blueprint $table) {
                    $table->index(['company_id', 'phone'], 'idx_customers_company_phone');
                });
            }
        }
    }

    public function down()
    {
        if (Schema::hasTable('customers') && in_array('idx_customers_company_phone', $this->indexNames('customers'), true)) {
            Schema::table('customers', function (Blueprint $table) {
                $table->dropIndex('idx_customers_company_phone');
            });
        }

        if (Schema::hasTable('sales')) {
            if (in_array('sales_public_token_unique', $this->indexNames('sales'), true)) {
                Schema::table('sales', function (Blueprint $table) {
                    $table->dropUnique('sales_public_token_unique');
                });
            }
            Schema::table('sales', function (Blueprint $table) {
                foreach (['public_token', 'print_pending_at', 'last_delivery_at', 'last_delivery_channel'] as $col) {
                    if (Schema::hasColumn('sales', $col)) $table->dropColumn($col);
                }
            });
        }

        Schema::dropIfExists('document_deliveries');
    }

    /** Nombres de índice existentes de una tabla (Postgres). */
    private function indexNames(string $table): array
    {
        try {
            $rows = Schema::getConnection()->select(
                'select indexname from pg_indexes where tablename = ?',
                [$table]
            );
            return array_map(fn ($r) => $r->indexname, $rows);
        } catch (\Throwable $e) {
            // Otro motor: sin catálogo pg_indexes. Se devuelve vacío y el
            // create/drop se intenta igual.
            return [];
        }
    }
}
