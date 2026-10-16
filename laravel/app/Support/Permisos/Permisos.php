<?php

namespace App\Support\Permisos;

use App\Support\Botica\HubApp;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * EL JUEZ de accesos (Fase 2 del plan «Accesos por Rol»).
 *
 * Resuelve qué puede hacer un usuario (acción), qué datos alcanza (alcance)
 * y bajo qué condición — SIEMPRE con los defaults del contrato como piso.
 *
 * La personalización por empresa (tabla role_action_permissions) aplica
 * ÚNICAMENTE si la empresa tiene instalada la app del hub
 * «personalizar-roles»: sin la app, todo el mundo se comporta con los
 * defaults de siempre aunque haya filas guardadas. Doble llave, fail-safe.
 */
final class Permisos
{
    /** Slug de la app del hub que enciende la personalización. */
    public const APP = 'personalizar-roles';

    /** ¿La empresa tiene la personalización de roles encendida? */
    public static function activa(?int $companyId): bool
    {
        return $companyId ? HubApp::activa($companyId, self::APP) : false;
    }

    /**
     * Overrides guardados para (empresa, rol) — o null si la app no está
     * instalada, no hay fila, o la tabla aún no existe en este pod.
     * Caché 30 s: mismo presupuesto que los gates del hub.
     */
    private static function overrides(?int $companyId, string $role): ?array
    {
        if (! $companyId || ! self::activa($companyId)) return null;

        return Cache::remember("permisos:c{$companyId}:{$role}", 30, function () use ($companyId, $role) {
            if (! Schema::hasTable('role_action_permissions')) return null;
            $r = DB::table('role_action_permissions')
                ->where('company_id', $companyId)->where('role', $role)->first();
            if (! $r) return null;
            return [
                'acciones' => json_decode((string) $r->actions, true) ?? [],
                'alcances' => json_decode((string) $r->scopes, true) ?? [],
                'condiciones' => json_decode((string) $r->conditions, true) ?? [],
            ];
        });
    }

    private static function companyDe($user): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return (int) ($t->id ?? $user->company_id ?? 0) ?: null;
    }

    private static function rolDe($user): string
    {
        return (string) ($user->role ?? '');
    }

    /** ¿El usuario puede ejecutar la acción? (admin: siempre.) */
    public static function puede($user, string $accion): bool
    {
        if (! $user) return false;                       // fail-safe: sin usuario, nada
        $role = self::rolDe($user);
        if ($role === 'admin') return true;

        $ov = self::overrides(self::companyDe($user), $role);
        $acciones = $ov['acciones'] ?? (Catalogo::defaults()['acciones'][$role] ?? []);
        return in_array('*', $acciones, true) || in_array($accion, $acciones, true);
    }

    /** Alcance de datos del módulo: 'own' | 'all' | 'camara' (admin: all). */
    public static function alcance($user, string $modulo): string
    {
        if (! $user) return 'own';                       // fail-safe: lo más restrictivo
        $role = self::rolDe($user);
        if ($role === 'admin') return 'all';

        $ov = self::overrides(self::companyDe($user), $role);
        $alcances = $ov['alcances'] ?? (Catalogo::defaults()['alcances'][$role] ?? []);
        $v = $alcances[$modulo] ?? 'all';
        return in_array($v, ['own', 'all', 'camara'], true) ? $v : 'all';
    }

    /** Condición de una acción concedida ('solo_dia', …) o null. */
    public static function condicion($user, string $accion): ?string
    {
        if (! $user) return null;
        $role = self::rolDe($user);
        if ($role === 'admin') return null;

        $ov = self::overrides(self::companyDe($user), $role);
        $condiciones = $ov['condiciones'] ?? (Catalogo::defaults()['condiciones'][$role] ?? []);
        $v = trim((string) ($condiciones[$accion] ?? ''));
        return $v !== '' ? $v : null;
    }

    /**
     * Bitácora (Fase 3): registra una ejecución o un rechazo en los puntos
     * vigilados. Solo escribe con la app «personalizar-roles» instalada, y
     * JAMÁS puede romper la operación (try/catch total, fail-silent).
     */
    public static function registrar($user, string $accion, string $resultado, string $registro = '', string $superficie = '', bool $siempre = false): void
    {
        try {
            $cid = self::companyDe($user);
            // $siempre: los cambios de ROLES (activar/desactivar, crear, borrar,
            // cambiar permisos) se anotan aunque la empresa no tenga instalada
            // la app «Personalizar Roles»: el 13-09-2026 alguien desactivó un
            // rol propio de Botica Lima y no había forma de saber quién.
            if (! $cid || (! $siempre && ! self::activa($cid))) return;
            if (! Schema::hasTable('action_log')) return;
            DB::table('action_log')->insert([
                'company_id' => $cid,
                'user_id' => $user->id ?? null,
                'user_name' => mb_substr((string) ($user->name ?? ''), 0, 120) ?: null,
                'role' => mb_substr(self::rolDe($user), 0, 40) ?: null,
                'accion' => mb_substr($accion, 0, 60),
                'superficie' => mb_substr($superficie, 0, 20) ?: null,
                'registro' => mb_substr($registro, 0, 160) ?: null,
                'resultado' => $resultado === 'rechazada' ? 'rechazada' : 'permitida',
                'created_at' => now(),
            ]);
        } catch (\Throwable $e) {
            // La bitácora nunca tumba una venta.
        }
    }

    /** Invalidar la caché de un rol tras guardar desde el editor. */
    public static function olvidar(int $companyId, string $role): void
    {
        Cache::forget("permisos:c{$companyId}:{$role}");
    }

    /**
     * Umbral de alerta configurado por la empresa (companies.config_json →
     * alertas_umbral.{clave}). null = sin umbral (no se alerta). A diferencia
     * de los overrides de rol, los umbrales NO exigen la app instalada: son
     * configuración del negocio, no personalización de roles.
     */
    public static function umbral(string $clave): ?float
    {
        try {
            $t = app()->bound('tenant') ? app('tenant') : null;
            if (! $t || empty($t->config_json)) return null;
            $cfg = is_array($t->config_json) ? $t->config_json : json_decode((string) $t->config_json, true);
            $v = $cfg['alertas_umbral'][$clave] ?? null;
            return ($v === null || $v === '') ? null : max(0.0, (float) $v);
        } catch (\Throwable $e) {
            return null;
        }
    }
}
