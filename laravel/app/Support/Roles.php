<?php

namespace App\Support;

use Illuminate\Support\Collection;

/**
 * Roles — fuente ÚNICA de verdad para las decisiones de rol del SERVIDOR.
 *
 * Refactor de roles (7 roles): admin, farmaceutico (regente), vendedor
 * (cajero de mostrador), compras, visualizador, supervisor (jefe de tienda)
 * y contador.
 *
 * Objetivo ético central: el CAJERO (rol `vendedor`) solo ve SUS ventas y
 * nada gerencial (costo, margen, utilidad, metas, ventas del negocio,
 * reportes gerenciales). Esta protección vive en el servidor, no en el menú.
 *
 * Reglas duras:
 *  - COSTO / MARGEN / UTILIDAD de venta: SOLO admin y contador (esGerencial).
 *  - Reportes gerenciales / ventas del negocio: todos MENOS el cajero
 *    (verNegocio = !esCajero); el cajero queda limitado a sus propias ventas.
 */
class Roles
{
    /** Ven costo/margen/utilidad y los módulos financieros gerenciales. */
    public const GERENCIALES = ['admin', 'contador'];

    /** Cajero de mostrador: solo sus propias ventas. */
    public const CAJERO = 'vendedor';

    /**
     * Claves de MARGEN/UTILIDAD DE VENTA que ocultarCostos() anula en profundidad
     * cuando el usuario NO es gerencial. A propósito NO incluye 'cost'/'unit_cost'
     * genéricos: el costo de COMPRA es legítimo para el rol `compras` y aparece en
     * las mismas respuestas (dashboard mixto). El costo de PRODUCTO se oculta de
     * forma explícita donde corresponde (ProductController, kardex, bestsellers).
     */
    public const CLAVES_COSTO = [
        'sold_margin', 'margin', 'gross_margin', 'gross_margin_pct',
        'profit', 'gross_profit', 'cogs',
    ];

    /** Rol del usuario (autenticado si no se pasa uno). */
    public static function rolDe($user = null): string
    {
        if ($user === null) {
            $user = auth()->user();
        }
        return (string) ($user->role ?? '');
    }

    /** admin o contador: ven costo/margen/utilidad y módulos financieros. */
    public static function esGerencial($user = null): bool
    {
        return in_array(self::rolDe($user), self::GERENCIALES, true);
    }

    /** vendedor: cajero de mostrador. */
    public static function esCajero($user = null): bool
    {
        return self::rolDe($user) === self::CAJERO;
    }

    /**
     * Ve ventas del NEGOCIO completo (no solo las suyas) y el módulo de
     * reportes. Todos menos el cajero. El detalle por vista (qué reporte
     * puntual) lo sigue afinando role_permissions en el menú; aquí solo se
     * blinda al cajero, que es el foco ético.
     */
    public static function verNegocio($user = null): bool
    {
        return ! self::esCajero($user);
    }

    /** Corta la petición (403) si el rol del usuario no está en $roles. */
    public static function requiere(array $roles, $user = null): void
    {
        if (! in_array(self::rolDe($user), $roles, true)) {
            abort(403, 'No tiene permisos para acceder a este recurso.');
        }
    }

    /** Corta la petición (403) si el usuario no es gerencial (admin/contador). */
    public static function requiereGerencial($user = null): void
    {
        self::requiere(self::GERENCIALES, $user);
    }

    /**
     * Corta la petición (403) si el usuario es el CAJERO (vendedor). Los
     * reportes del negocio los ve todo el mundo menos el cajero; él queda
     * limitado a "mis ventas" (/reports/sales, auto-scopeado a su user_id).
     */
    public static function requiereNegocio($user = null): void
    {
        if (self::esCajero($user)) {
            abort(403, 'No tiene permisos para acceder a este recurso.');
        }
    }

    /**
     * Devuelve $data con las claves de costo/margen/utilidad puestas a null
     * cuando el usuario NO es gerencial. Si es gerencial, devuelve $data tal
     * cual. Recorre arrays, objetos stdClass y Collections en profundidad, sin
     * alterar la forma del JSON (solo anula valores).
     */
    public static function ocultarCostos($data, $user = null)
    {
        // Fase 2 (Accesos por Rol): el juez es Permisos::puede('costs:read').
        // Con los defaults del contrato es EXACTAMENTE esGerencial (admin y
        // contador); con la app «personalizar-roles» instalada, la empresa
        // puede conceder o quitar la visibilidad de costos por rol.
        if ($user === null) { $user = auth()->user(); }
        if (\App\Support\Permisos\Permisos::puede($user, 'costs:read')) {
            return $data;
        }
        return self::nullify($data);
    }

    private static function nullify($node)
    {
        if ($node instanceof Collection) {
            return $node->map(fn ($v) => self::nullify($v));
        }
        if (is_array($node)) {
            foreach ($node as $k => $v) {
                if (is_string($k) && in_array($k, self::CLAVES_COSTO, true)) {
                    $node[$k] = null;
                } elseif (is_array($v) || is_object($v)) {
                    $node[$k] = self::nullify($v);
                }
            }
            return $node;
        }
        if ($node instanceof \stdClass) {
            foreach (get_object_vars($node) as $k => $v) {
                if (in_array($k, self::CLAVES_COSTO, true)) {
                    $node->{$k} = null;
                } elseif (is_array($v) || is_object($v)) {
                    $node->{$k} = self::nullify($v);
                }
            }
            return $node;
        }
        return $node;
    }
}
