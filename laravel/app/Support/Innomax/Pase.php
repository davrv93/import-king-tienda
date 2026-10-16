<?php

namespace App\Support\Innomax;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * «Innomax Pase» — la licencia que enciende las mejoras de INNOMAX.
 *
 * Los módulos existentes (notificaciones al cliente, filtro bot/humano,
 * gerencia por WhatsApp, contexto del bot) consultan este flag: con la app
 * del Hub instalada y activa, la mejora corre; sin ella, el comportamiento
 * queda EXACTAMENTE como antes. Es el mismo switch que gobierna el frontend
 * (useInnomaxPase → /apphub/installed), leído del lado del servidor.
 *
 * Cache de 30 s: el flag se consulta en rutas calientes (webhook de WhatsApp)
 * y el estado de una app del hub no cambia a mitad de una conversación.
 */
class Pase
{
    private const SLUG = 'innomax-pase';

    public static function activa(int $companyId): bool
    {
        if ($companyId <= 0) return false;

        return (bool) Cache::remember("innomax-pase:{$companyId}", 30, function () use ($companyId) {
            try {
                if (! Schema::hasTable('core_app_installations')) return false;
                return DB::table('core_app_installations')
                    ->where('company_id', $companyId)
                    ->where('app_slug', self::SLUG)
                    ->where('status', 'active')
                    ->exists();
            } catch (\Throwable $e) {
                return false;   // fail-closed: sin certeza, sin mejora
            }
        });
    }
}
