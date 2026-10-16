<?php

namespace App\Support\Botica;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * ¿La empresa tiene instalada la app «Agenda de Servicios» del hub?
 * Patrón Innomax Pase: fail-closed, caché 30 s. Desinstalarla apaga
 * recordatorios y confirmaciones sin borrar ninguna cita.
 */
class AgendaApp
{
    private const SLUG = 'agenda-servicios';

    public static function activa(int $companyId): bool
    {
        if ($companyId <= 0) return false;

        return (bool) Cache::remember("agenda-servicios:{$companyId}", 30, function () use ($companyId) {
            try {
                if (! Schema::hasTable('core_app_installations')) return false;
                return DB::table('core_app_installations')
                    ->where('company_id', $companyId)
                    ->where('app_slug', self::SLUG)
                    ->where('status', 'active')
                    ->exists();
            } catch (\Throwable $e) {
                return false;
            }
        });
    }
}
