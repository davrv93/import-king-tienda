<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\DB;

/**
 * FIX 2026-07-02 — Asignar min_stock mínimo a productos que tienen 0 o NULL.
 *
 * PROBLEMA:
 *   La columna min_stock tiene default(0). Productos creados sin setearlo
 *   quedan con 0, y el indicador de "por agotarse" los ignora correctamente
 *   (0 = sin umbral definido). Resultado: el contador muestra 0 aunque haya
 *   productos con stock realmente bajo.
 *
 * FIX:
 *   Actualizar todos los productos con min_stock <= 0 a un valor de 10,
 *   que representa el umbral mínimo razonable para una botica. El personal
 *   puede ajustar producto a producto después.
 *
 *   Sólo toca productos con min_stock <= 0. Si ya tienen un valor > 0, no
 *   se modifica. Es idempotente.
 */
class SetDefaultMinStockForProducts extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('products') || !Schema::hasColumn('products', 'min_stock')) {
            return;
        }

        $updated = DB::table('products')
            ->where(function ($q) {
                $q->whereNull('min_stock')->orWhere('min_stock', '<=', 0);
            })
            ->update(['min_stock' => 10]);

        if ($updated > 0) {
            \Illuminate\Support\Facades\Log::info(
                "SetDefaultMinStockForProducts: {$updated} productos actualizados a min_stock=10."
            );
        }
    }

    public function down(): void
    {
        // No reversible: no sabemos cuáles tenían 0 originalmente vs cuáles
        // fueron cargados sin umbral intencional. Ajustar manualmente si necesario.
    }
}
