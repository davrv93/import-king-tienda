<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * FIX 2026-08-26 — `supplier_price_lists.company_id` huérfano.
 *
 * PROBLEMA:
 *   `PurchaseAdvancedController::storeSupplierPrice()` insertaba la cotización
 *   SIN company_id (la columna la agregó 2026_07_01_000002 después de que el
 *   endpoint existiera). Todo precio de proveedor registrado desde entonces
 *   quedó con company_id = NULL, y las lecturas (`bestSupplierOffers`, el
 *   dashboard de compras) no filtraban por tenant: una instancia multi-empresa
 *   veía los precios de las otras.
 *
 * FIX:
 *   1. Este backfill deduce el company_id de cada fila huérfana a partir del
 *      PROVEEDOR y, si no alcanza, del PRODUCTO (ambos ya son tenant-aware).
 *      Si ninguno lo resuelve, la fila se queda como está: no se adivina.
 *   2. El controlador ya setea company_id al insertar y filtra por tenant al
 *      leer (ver PurchaseAdvancedController).
 *
 * Idempotente: solo toca filas con company_id NULL.
 */
class BackfillSupplierPriceListsCompanyId extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('supplier_price_lists')) { return; }
        if (! Schema::hasColumn('supplier_price_lists', 'company_id')) { return; }

        // 1) Por el proveedor de la cotización.
        if (Schema::hasTable('providers') && Schema::hasColumn('providers', 'company_id')) {
            foreach (DB::table('providers')->whereNotNull('company_id')->select('id', 'company_id')->get() as $provider) {
                DB::table('supplier_price_lists')
                    ->whereNull('company_id')
                    ->where('provider_id', $provider->id)
                    ->update(['company_id' => $provider->company_id]);
            }
        }

        // 2) Lo que quede: por el producto cotizado.
        if (Schema::hasTable('products') && Schema::hasColumn('products', 'company_id')) {
            $pending = DB::table('supplier_price_lists')
                ->whereNull('company_id')
                ->whereNotNull('product_id')
                ->pluck('product_id')
                ->unique()
                ->values();
            foreach ($pending as $productId) {
                $companyId = DB::table('products')->where('id', $productId)->value('company_id');
                if (! $companyId) { continue; }
                DB::table('supplier_price_lists')
                    ->whereNull('company_id')
                    ->where('product_id', $productId)
                    ->update(['company_id' => $companyId]);
            }
        }
    }

    public function down(): void
    {
        // No reversible: no sabemos qué filas eran NULL antes del backfill.
    }
}
