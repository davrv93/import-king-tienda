<?php

namespace App\Http\Controllers\Api\Concerns;

use App\Models\MicroAppInstallation;

/**
 * MicroAppGate — utilidades compartidas por las microapps del MicroHub.
 *
 * Cada microapp calcula sobre PostgreSQL tenant-scoped y va gated por
 * instalación: si la empresa no tiene la app activa, responde 403. Este trait
 * evita repetir ese andamiaje (resolución de tenant, gate y cláusula de ventas
 * no anuladas) en cada controlador.
 */
trait MicroAppGate
{
    /** Estados de venta que NO cuentan (anulaciones). */
    protected array $voidStatuses = ['cancelado', 'cancelada', 'anulado', 'anulada', 'void', 'cancelled'];

    protected function companyId(): int
    {
        return (int) (app()->bound('tenant') ? (app('tenant')->id ?? 0) : 0);
    }

    /** 400 si no hay tenant; 403 si la app no está instalada+activa. Null si OK. */
    protected function microGuard(string $slug, string $appName)
    {
        if (! $this->companyId()) {
            return response()->json(['message' => 'Empresa no resuelta.'], 400);
        }
        $installed = MicroAppInstallation::where('app_slug', $slug)
            ->where('status', 'active')->exists();
        if (! $installed) {
            return response()->json([
                'message' => $appName . ' no está instalada o activa en tu empresa. Instálala desde Aplicaciones.',
                'code'    => 'app_not_installed',
            ], 403);
        }
        return null;
    }

    /** Cláusula SQL "no anulado" reutilizable (con alias opcional de sales). */
    protected function notVoid(string $alias = ''): string
    {
        $col = ($alias ? $alias . '.' : '') . 'status';
        return "COALESCE(lower({$col}),'') NOT IN ('" . implode("','", $this->voidStatuses) . "')";
    }

    /**
     * Cláusula SQL que excluye SERVICIOS y placeholders del análisis de
     * inventario: los "productos" de servicio (retiro Yape, delivery,
     * inyectables, copias) se registran con stock ficticio enorme
     * (p. ej. 10,000,000) y contaminan sobrestock, cobertura y capital
     * inmovilizado. Filtro: flag is_service (si existe), stock absurdo
     * (≥100,000 unidades no existe en una botica real) y nombres de servicio.
     */
    protected function notService(string $alias = 'p'): string
    {
        $a = $alias ? $alias . '.' : '';
        $sql = "COALESCE({$a}stock,0) < 100000"
            . " AND upper({$a}name) NOT LIKE 'SERVICIO%'"
            . " AND upper({$a}name) NOT LIKE '%RETIRO DE YAPE%'"
            . " AND upper({$a}name) NOT LIKE 'DELIVERY%'"
            . " AND upper({$a}name) NOT LIKE 'COPIA %'"
            . " AND upper({$a}name) NOT LIKE 'IMPRESION%'";
        if (\Illuminate\Support\Facades\Schema::hasColumn('products', 'is_service')) {
            $sql .= " AND COALESCE({$a}is_service, false) = false";
        }
        return '(' . $sql . ')';
    }
}
