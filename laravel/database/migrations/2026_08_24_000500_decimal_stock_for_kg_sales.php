<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Venta por KILO (frigorífico): vender 2.5 kg descontaba 87.5 en columnas
 * INTEGER y Postgres reventaba con 22P02 (invalid text representation).
 * Stock de lotes y productos pasa a numeric(12,3): los enteros de farmacia
 * caben tal cual; el frigo gana los 3 decimales de la balanza.
 */
class DecimalStockForKgSales extends Migration
{
    public function up()
    {
        foreach (['qty', 'qty_available', 'qty_reserved', 'stock'] as $col) {
            if (Schema::hasColumn('product_lots', $col)) {
                DB::statement("ALTER TABLE product_lots ALTER COLUMN {$col} TYPE numeric(12,3)");
            }
        }
        if (Schema::hasColumn('products', 'stock')) {
            DB::statement('ALTER TABLE products ALTER COLUMN stock TYPE numeric(12,3)');
        }
    }

    public function down()
    {
        foreach (['qty', 'qty_available', 'qty_reserved', 'stock'] as $col) {
            if (Schema::hasColumn('product_lots', $col)) {
                DB::statement("ALTER TABLE product_lots ALTER COLUMN {$col} TYPE integer USING round({$col})::integer");
            }
        }
        if (Schema::hasColumn('products', 'stock')) {
            DB::statement('ALTER TABLE products ALTER COLUMN stock TYPE integer USING round(stock)::integer');
        }
    }
}
