<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class TenantMiddleware
{
    public function handle(Request $request, Closure $next)
    {
        // Si la tabla companies aún no existe (pre-migración), pasar sin resolver
        if (! Schema::hasTable('companies')) {
            return $next($request);
        }

        $company = $this->resolveCompany($request);

        if (! $company) {
            return response()->json([
                'message' => 'Botica no encontrada. Verifica el subdominio o dominio.',
                'slug'    => $request->header('X-Tenant-Slug') ?? $request->getHost(),
            ], 404);
        }

        // Inyectar en el contenedor — disponible en toda la request
        app()->instance('tenant', $company);

        // Exponer en el request para controllers
        $request->attributes->set('tenant', $company);

        return $next($request);
    }

    private function resolveCompany(Request $request): ?object
    {
        // ── 0. Usuario autenticado: SIEMPRE su propia company, sin excepción.
        // Antes esto era el paso 4 (último), y los pasos 1/3/5 confiaban en
        // valores que el propio cliente controla (header X-Tenant-Slug, o
        // company_ruc en el body/query). Un usuario autenticado con un
        // Bearer token válido de la Company A podía mandar
        // "X-Tenant-Slug: <slug-de-B>" y quedar operando como si fuera de
        // la Company B — bypaseando CUALQUIER scoping por company_id en
        // todos los controllers, sin importar cuán bien filtren por
        // app('tenant')->id (ese id ya venía envenenado). El middleware
        // 'oauth' siempre corre antes que 'tenant' (ver routes/api.php), así
        // que $request->user() ya está resuelto aquí para toda ruta
        // autenticada; las rutas públicas (login, lookup por subdominio)
        // no tienen usuario y siguen resolviendo por los pasos de abajo
        // exactamente igual que antes.
        $user = $request->user();
        if ($user && ! empty($user->company_id)) {
            $company = DB::table('companies')
                ->where('id', (int) $user->company_id)
                ->where('is_active', true)
                ->first();
            if ($company) return $company;
            // Usuario autenticado pero su company no existe/está inactiva:
            // no caer a los pasos de abajo (evitaría terminar operando bajo
            // OTRA company distinta a la suya). Tratar como tenant no resuelto.
            return null;
        }

        // ── 1. Header X-Tenant-Slug (puesto por nginx desde el subdominio) ──
        $slug = $request->header('X-Tenant-Slug');
        if ($slug) {
            $company = DB::table('companies')
                ->where('slug', strtolower(trim($slug)))
                ->where('is_active', true)
                ->first();
            if ($company) return $company;
        }

        // ── 2. Dominio alias propio (ej: botica.cliente.pe) ─────────────────
        $host = strtolower($request->getHost());
        if ($host && $host !== 'localhost' && ! str_starts_with($host, '127.')) {
            $company = DB::table('companies')
                ->where('domain_alias', $host)
                ->where('is_active', true)
                ->first();
            if ($company) return $company;
        }

        // ── 3. Extracción directa del subdominio desde el Host ───────────────
        // pjg.pjgfact.pe → slug = "pjg"
        $parts = explode('.', $host);
        if (count($parts) >= 3) {
            $subdomain = $parts[0];
            $company = DB::table('companies')
                ->where('slug', $subdomain)
                ->where('is_active', true)
                ->first();
            if ($company) return $company;
        }

        // ── 4. company_ruc explícito en payload/query (POS / integraciones,
        //      SIEMPRE sin usuario autenticado — ver paso 0) ─────────────────
        $companyRuc = preg_replace('/\D+/', '', (string) ($request->input('company_ruc') ?? $request->query('company_ruc') ?? ''));
        if ($companyRuc !== '') {
            $company = DB::table('companies')
                ->where('ruc', $companyRuc)
                ->where('is_active', true)
                ->first();
            if ($company) return $company;
        }

        return null;
    }
}
