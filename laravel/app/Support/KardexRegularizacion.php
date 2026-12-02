<?php

namespace App\Support;

use Illuminate\Support\Facades\DB;

/** Movimientos que escribió `kardex:regularizar`: el comando y la pantalla Stock los deshacen igual. */
final class KardexRegularizacion
{
    public static function movimientos(int $empresa)
    {
        return DB::table('inventory_movements')->where('source_type', 'regularizacion')
            ->whereIn('product_id', DB::table('products')->where('company_id', $empresa)->select('id'));
    }
}
