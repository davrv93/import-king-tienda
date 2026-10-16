<?php

namespace App\Support\Botica;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * ¿La empresa tiene instalada la app «Venta por WhatsApp» del hub?
 *
 * Mismo patrón que Innomax Pase: fail-closed con caché de 30 s. Desinstalar
 * la app apaga TODO (bot, menús) sin borrar nada — pedidos, repartidores y
 * configuración quedan intactos esperando la reactivación.
 */
class VentaWaApp
{
    private const SLUG = 'venta-whatsapp';

    public static function activa(int $companyId): bool
    {
        if ($companyId <= 0) return false;

        return (bool) Cache::remember("venta-whatsapp:{$companyId}", 30, function () use ($companyId) {
            try {
                if (! Schema::hasTable('core_app_installations')) return false;
                return DB::table('core_app_installations')
                    ->where('company_id', $companyId)
                    ->where('app_slug', self::SLUG)
                    ->where('status', 'active')
                    ->exists();
            } catch (\Throwable $e) {
                return false;   // fail-closed: sin certeza, sin app
            }
        });
    }
}
