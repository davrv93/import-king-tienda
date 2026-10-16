<?php

namespace App\Support;

/**
 * ActiveRoles — qué roles están ACTIVOS por tenant.
 *
 * Decisión de negocio: por defecto solo 4 roles se ofrecen al dar de alta
 * usuarios y al simular/previsualizar: admin, vendedor, farmaceutico y dr
 * (Dr. médico, nuevo). Los demás (supervisor, contador, compras, visualizador)
 * SIGUEN existiendo y son reactivables sin tocar código; solo quedan inactivos.
 * El admin NUNCA se desactiva.
 *
 * Persistencia: misma convención que los demás settings por empresa
 * (GlobalSetting sobre `system_settings`, clave namespaced por company_id).
 * Valor = JSON array de claves de rol. Espejo de ROLES_ACTIVOS_DEFAULT en
 * frontend/src/core/permissions.js.
 */
class ActiveRoles
{
    /** Roles activos por defecto cuando el tenant nunca configuró la lista. */
    public const DEFAULT = ['admin', 'vendedor', 'farmaceutico', 'dr'];

    /** Todos los roles que EXISTEN (activos + inactivos reactivables). */
    public const ALL = ['admin', 'vendedor', 'farmaceutico', 'dr', 'supervisor', 'contador', 'compras', 'visualizador'];

    public static function settingKey(int $companyId): string
    {
        return "roles.c{$companyId}.activos";
    }

    /**
     * Lista de roles activos del tenant (default si nunca se configuró).
     * Siempre incluye admin y solo devuelve roles conocidos.
     */
    public static function get(?int $companyId): array
    {
        if (! $companyId) {
            return self::DEFAULT;
        }
        $raw = GlobalSetting::get(self::settingKey($companyId));
        if ($raw === null || $raw === '') {
            return self::DEFAULT;
        }
        $list = json_decode($raw, true);
        if (! is_array($list)) {
            return self::DEFAULT;
        }
        return self::normalize($list, $companyId) ?: self::DEFAULT;
    }

    /** ¿La empresa guardó su propia lista de roles activos? */
    public static function guardada(?int $companyId): bool
    {
        if (! $companyId) return false;
        $raw = GlobalSetting::get(self::settingKey($companyId));
        return $raw !== null && $raw !== '' && is_array(json_decode($raw, true));
    }

    /** Slugs de roles PROPIOS de la empresa (tabla company_roles). */
    public static function customs(?int $companyId): array
    {
        if (! $companyId) return [];
        try {
            if (! \Illuminate\Support\Facades\Schema::hasTable('company_roles')) return [];
            return \Illuminate\Support\Facades\DB::table('company_roles')
                ->where('company_id', $companyId)->pluck('slug')->all();
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** Guarda la lista (admin siempre activo, solo roles conocidos, sin duplicados). */
    public static function set(int $companyId, array $list): array
    {
        $clean = self::normalize($list, $companyId);
        GlobalSetting::set(self::settingKey($companyId), json_encode(array_values($clean)));
        return $clean;
    }

    /** Deja solo roles conocidos, sin duplicados, con admin siempre presente y primero. */
    private static function normalize(array $list, ?int $companyId = null): array
    {
        // Conocidos = los del sistema + los roles PROPIOS de la empresa.
        $conocidos = array_merge(self::ALL, self::customs($companyId));
        $clean = array_values(array_unique(array_intersect($conocidos, $list)));
        if (! in_array('admin', $clean, true)) {
            array_unshift($clean, 'admin');
        }
        return $clean;
    }
}
