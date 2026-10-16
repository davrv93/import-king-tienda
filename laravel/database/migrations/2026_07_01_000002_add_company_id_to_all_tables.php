<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\DB;

class AddCompanyIdToAllTables extends Migration
{
    /**
     * Tablas operativas que necesitan company_id.
     * Formato: 'tabla' => 'índice_compuesto' (columnas adicionales para el índice)
     */
    private array $tables = [
        'users'                       => ['email'],
        'products'                    => ['barcode'],
        'categories'                  => ['name'],
        'providers'                   => [],
        'product_lots'                => ['product_id'],
        'sales'                       => ['created_at'],
        'sale_items'                  => ['sale_id'],
        'sale_credit_notes'           => [],
        'sale_debit_notes'            => [],
        'purchase_orders'             => ['created_at'],
        'purchase_order_items'        => ['purchase_order_id'],
        'cash_sessions'               => ['opened_at'],
        'cash_closure_tickets'        => [],
        'digemid_alerts'              => ['code'],
        'app_state'                   => ['user_id', 'state_key'],
        'document_series'             => ['type'],
        'promotions'                  => [],
        'promotion_conditions'        => [],
        'promotion_rewards'           => [],
        'oauth_access_tokens'         => ['user_id'],
        'printer_configs'             => [],
        'inventory_transfers'         => [],
        'inventory_adjustments'       => [],
        'delivery_orders'             => [],
        'quotations'                  => [],
        'quotation_items'             => [],
        'sale_deliveries_advanced'    => [],
        'purchase_receptions'         => [],
        'warehouse_lots'              => [],
        'supplier_price_lists'        => [],
        'reordering_rules'            => [],
        'purchase_tenders'            => [],
        'sunat_documents'             => [],
        'diagnostic_cases'            => [],
    ];

    public function up(): void
    {
        $hasCompanies = Schema::hasTable('companies');
        foreach ($this->tables as $table => $extraCols) {
            if (! Schema::hasTable($table)) continue;
            if (Schema::hasColumn($table, 'company_id')) continue;

            Schema::table($table, function (Blueprint $t) use ($table, $extraCols) {
                $t->unsignedBigInteger('company_id')->nullable()->after('id');

                // Índice compuesto para performance
                $indexCols = array_merge(['company_id'], $extraCols);
                if (count($indexCols) > 1) {
                    // Verificar que las columnas extra existen antes de crear el índice
                    $existingCols = \Illuminate\Support\Facades\Schema::getColumnListing($table);
                    $validCols = array_filter($indexCols, fn($c) => in_array($c, $existingCols));
                    if (count($validCols) > 1) {
                        $t->index(array_values($validCols), "idx_{$table}_tenant_" . implode('_', $extraCols));
                    }
                } else {
                    $t->index('company_id', "idx_{$table}_company_id");
                }
            });
            if ($hasCompanies) {
                Schema::table($table, function (Blueprint $t) {
                    $t->foreign('company_id')->references('id')->on('companies')->onDelete('cascade');
                });
            }
        }

        // ── Asignar company_id=1 a todos los registros existentes ───────────
        // Esto garantiza que los datos pre-existentes pertenezcan a PJG (empresa 1)
        foreach (array_keys($this->tables) as $table) {
            if (! Schema::hasTable($table)) continue;
            DB::table($table)->whereNull('company_id')->update(['company_id' => 1]);
        }
    }

    public function down(): void
    {
        foreach (array_keys($this->tables) as $table) {
            if (! Schema::hasTable($table)) continue;
            if (! Schema::hasColumn($table, 'company_id')) continue;

            // Un try/catch dentro del closure no protege nada en Postgres: la
            // FK real se dropea al cerrar Schema::table(), fuera del try, y
            // un catch ahí solo dejaría la transacción abortada para la
            // siguiente sentencia. Se verifica el constraint antes de dropear.
            if ($this->foreignKeyExists($table, "{$table}_company_id_foreign")) {
                Schema::table($table, function (Blueprint $t) {
                    $t->dropForeign(['company_id']);
                });
            }
            Schema::table($table, function (Blueprint $t) {
                $t->dropColumn('company_id');
            });
        }
    }

    private function foreignKeyExists(string $table, string $constraintName): bool
    {
        $row = DB::selectOne(
            "SELECT 1 FROM information_schema.table_constraints
             WHERE table_name = ? AND constraint_name = ? LIMIT 1",
            [$table, $constraintName]
        );
        return (bool) $row;
    }
}
