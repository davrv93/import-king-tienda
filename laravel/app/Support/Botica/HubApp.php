<?php

namespace App\Support\Botica;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Gate genérico de apps del MicroHub para boticas (patrón Innomax Pase:
 * fail-closed, caché 30 s). Las apps con clase propia (VentaWaApp, AgendaApp)
 * se mantienen; las nuevas usan este para no duplicar el mismo query.
 */
class HubApp
{
    public static function activa(int $companyId, string $slug): bool
    {
        if ($companyId <= 0 || $slug === '') return false;

        return (bool) Cache::remember("hubapp:{$slug}:{$companyId}", 30, function () use ($companyId, $slug) {
            try {
                if (! Schema::hasTable('core_app_installations')) return false;
                return DB::table('core_app_installations')
                    ->where('company_id', $companyId)
                    ->where('app_slug', $slug)
                    ->where('status', 'active')
                    ->exists();
            } catch (\Throwable $e) {
                return false;
            }
        });
    }
}
