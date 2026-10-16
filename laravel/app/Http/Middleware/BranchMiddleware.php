<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Schema;

/**
 * BranchMiddleware — resuelve la SUCURSAL ACTIVA del request y la publica
 * como app('branch') (objeto) / app('branch_id') (int|null).
 *
 * FASE 2 del módulo multi-sucursal (PLAN_FASE1_SUCURSALES_STOCK_Y_CONTEXTO.md §2.2).
 *
 * Contrato:
 *  · El frontend manda «X-Branch-Id: <id>» en cada request (apiFetch), igual
 *    que manda X-Tenant-Slug. AUSENTE = trabaja en la sucursal is_default de
 *    la empresa, o sin sucursal si aún no tiene ninguna (retrocompat total:
 *    empresa sin branches se comporta exactamente como antes).
 *  · NUNCA se confía en el id del header sin validar: debe existir, ser de LA
 *    EMPRESA del tenant (nunca del header), estar activa y —si el usuario tiene
 *    branch_ids asignados (JSON, null = todas)— estar entre ellas. Cualquier
 *    fallo → 403 (no 404: es una petición AUTENTICADA que pide lo que no le
 *    corresponde, exactamente como trata EnsureRole un rol vedado).
 *  · DEBE correr DESPUÉS de 'oauth' y 'tenant': necesita $request->user() y
 *    app('tenant'). Se registra en las rutas como middleware 'branch'.
 *
 * Consumo en controllers:  $branchId = app('branch_id');  (null = sin sucursal)
 */
class BranchMiddleware
{
    public function handle(Request $request, Closure $next)
    {
        // Sin tablas (pre-migración) → seguir sin sucursal, como TenantMiddleware.
        if (! Schema::hasTable('branches')) {
            app()->instance('branch', null);
            app()->instance('branch_id', null);

            return $next($request);
        }

        $tenant = app()->has('tenant') ? app('tenant') : null;
        $tenantId = $tenant->id ?? optional($request->user())->company_id;
        if (! $tenantId) {
            // Ruta pública sin empresa: nada que scoper.
            app()->instance('branch', null);
            app()->instance('branch_id', null);

            return $next($request);
        }

        $headerId = $request->header('X-Branch-Id');

        // ¿La empresa tiene branches? Sin ellas (la mayoría de instancias en
        // prod HOY) no hay nada que resolver: app('branch_id') = null y el
        // sistema completo sigue comportándose exactamente como ayer.
        $tieneBranches = \DB::table('branches')->where('company_id', $tenantId)->where('is_active', true)->exists();

        // ── «all» = VISTA CONSOLIDADA, pedida a propósito ────────────────────
        // Sin esto la consolidada no existía y nadie se enteraba: el selector
        // del topbar ofrece «Todas las sucursales», que NO manda cabecera, y
        // la rama de abajo interpreta la ausencia como «usa la default». O sea
        // que el dueño creía estar viendo la empresa entera y estaba viendo un
        // solo local — un 200 afirmando algo falso, que es el fallo que no
        // avisa. La ausencia de cabecera SIGUE significando «default» (así se
        // comportan el POS y cualquier cliente viejo); pedir el consolidado es
        // ahora un acto explícito.
        if ($tieneBranches && is_string($headerId) && strtolower(trim($headerId)) === 'all') {
            if (! $this->puedeVerConsolidado($request->user())) {
                return response()->json([
                    'message' => 'Tu usuario está asignado a sucursales concretas: elige una, no hay vista consolidada.',
                ], 403);
            }
            app()->instance('branch', null);
            app()->instance('branch_id', null);

            return $next($request);
        }

        if ($headerId !== null && $headerId !== '' && $tieneBranches) {
            $branch = $this->resolverValidada((int) $headerId, (int) $tenantId, $request->user());
            if ($branch === null) {
                return response()->json([
                    'message' => 'Sucursal no válida para tu empresa o usuario.',
                ], 403);
            }
        } else {
            // Sin header (o empresa sin branches) → default de la empresa.
            // null si no hay ninguna: retrocompat 1:1 con el comportamiento previo.
            $branch = $tieneBranches
                ? \DB::table('branches')
                    ->where('company_id', $tenantId)
                    ->where('is_active', true)
                    ->orderByDesc('is_default')
                    ->orderBy('id')
                    ->first()
                : null;
        }

        app()->instance('branch', $branch);
        app()->instance('branch_id', $branch->id ?? null);

        return $next($request);
    }

    /**
     * ¿Este usuario puede pedir la vista consolidada (todas las sucursales)?
     *
     * Solo quien NO está acotado a sucursales concretas. Un cajero asignado al
     * local B no puede ver el consolidado, porque el consolidado incluye A: si
     * se le permitiera, la asignación de sucursales dejaría de ser una
     * restricción y pasaría a ser una preferencia de pantalla. Restringido a
     * VARIAS tampoco: app('branch_id') es un id, no una lista, así que no hay
     * forma de expresar «A y B pero no C» sin cambiar el contrato entero.
     */
    private function puedeVerConsolidado($user): bool
    {
        if (! $user) {
            return false;
        }
        $asignadas = $user->branch_ids ?? null;
        if (is_string($asignadas)) {
            $asignadas = json_decode($asignadas, true);
        }

        // null / [] / basura no decodificable = sin restricción = ve todo.
        return ! is_array($asignadas) || $asignadas === [];
    }

    /**
     * Valida el id del header contra empresa/estado/asignación del usuario.
     * Devuelve el objeto branch o null (→ 403).
     */
    private function resolverValidada(int $branchId, int $tenantId, $user): ?object
    {
        $branch = \DB::table('branches')
            ->where('id', $branchId)
            ->where('company_id', $tenantId)   // JAMÁS confiar en un id de otra empresa
            ->where('is_active', true)
            ->first();
        if (! $branch) {
            return null;
        }

        // Usuario con sucursales asignadas (JSON): null/ausente = todas.
        if ($user) {
            $asignadas = $user->branch_ids ?? null;
            if (is_string($asignadas)) {
                $asignadas = json_decode($asignadas, true);
            }
            if (is_array($asignadas) && $asignadas !== []) {
                if (! in_array($branchId, array_map('intval', $asignadas), true)) {
                    return null;
                }
            }
        }

        return $branch;
    }
}
