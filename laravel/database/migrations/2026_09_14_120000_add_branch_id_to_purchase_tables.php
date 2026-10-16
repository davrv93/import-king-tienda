<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * FASES 5-6 del módulo multi-sucursal: columnas de sucursal para trazabilidad.
 *
 * El stock por sucursal vive en product_stock (pivot, FASE 1); aquí solo se
 * agregan columnas de trazabilidad, todas NULLABLE (lo histórico y las
 * empresas sin sucursales quedan como están — retrocompat):
 *
 *  · purchase_orders / purchase_receipts / purchase_receipt_items → branch_id
 *    (qué sucursal compró/recibió; la recepción incrementa SU pivot).
 *  · inventory_transfers → from_branch_id / to_branch_id (el traspaso mueve
 *    pivot entre sucursales; la referencia por código de string se queda
 *    corta para filtros y GRE).
 */
class AddBranchIdToPurchaseTables extends Migration
{
    /** @var array<string, array<string, string>> tabla → [columna → columna 'after'] */
    private array $targets = [
        'purchase_orders'        => ['branch_id' => 'company_id'],
        'purchase_receipts'      => ['branch_id' => 'purchase_order_id'],
        'purchase_receipt_items' => ['branch_id' => 'receipt_id'],
        'inventory_transfers'    => ['from_branch_id' => 'company_id', 'to_branch_id' => 'company_id'],
    ];

    public function up()
    {
        foreach ($this->targets as $table => $columns) {
            if (! Schema::hasTable($table)) {
                continue;
            }
            foreach ($columns as $column => $after) {
                if (Schema::hasColumn($table, $column)) {
                    continue;
                }
                Schema::table($table, function (Blueprint $t) use ($table, $column, $after) {
                    $col = $t->foreignId($column)->nullable()->constrained('branches')->nullOnDelete();
                    // 'after' es cosmético en Postgres; solo aplica si existe.
                    if (Schema::hasColumn($table, $after)) {
                        $col->after($after);
                    }
                });
            }
        }
    }

    public function down()
    {
        foreach (array_reverse($this->targets) as $table => $columns) {
            if (! Schema::hasTable($table)) {
                continue;
            }
            foreach (array_keys($columns) as $column) {
                if (! Schema::hasColumn($table, $column)) {
                    continue;
                }
                Schema::table($table, function (Blueprint $t) use ($column) {
                    $t->dropConstrainedForeignId($column);
                });
            }
        }
    }
}
