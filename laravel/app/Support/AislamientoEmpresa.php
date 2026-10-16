<?php

namespace App\Support;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Aísla por empresa las lecturas hechas con el query builder (`DB::table`),
 * que se saltan el TenantScope de Eloquent.
 *
 * Nació de la auditoría de fugas del 26-09-2026: los tableros
 * `/sales/advanced`, `/purchases/advanced`, `/inventory/advanced` y
 * `/reports/dashboard` devolvían filas de tablas que NO tienen `company_id`
 * (auditoría de ventas, adjuntos, RFQs, facturas de proveedor…) tal cual, y
 * en la base de boticalima2 conviven tres empresas: innomax recibía la
 * bitácora de la Botica Lima con nombres de usuario e IP.
 *
 * Tres reglas, de la más a la menos segura (más `propiasOLegado`, para
 * tablas con `company_id` que aún guardan filas NULL heredadas):
 *  - porColumna: la tabla tiene su propio `company_id`.
 *  - porPadre:   no lo tiene, pero apunta a una fila que sí (usuario,
 *                producto, proveedor, orden). La fila es de la empresa
 *                cuando su padre lo es.
 *  - sinDueno:   no hay forma de saber de quién es. Se sirve sólo en una
 *                base de UNA empresa (instancia dedicada, donde todo es suyo);
 *                en una base compartida no se sirve nada. Es un hueco de
 *                esquema: el arreglo de fondo es añadir `company_id`.
 *
 * Todas fallan CERRADO: sin empresa resuelta no devuelven nada.
 */
final class AislamientoEmpresa
{
    public static function tenantId(): ?int
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $id = ($tenant && isset($tenant->id)) ? (int) $tenant->id : 0;
        return $id > 0 ? $id : null;
    }

    /** ¿La base tiene como mucho una empresa? Se mide una vez por petición. */
    public static function unicaEmpresa(): bool
    {
        $clave = 'pjg.aislamiento.unica_empresa';
        if (app()->bound($clave)) return (bool) app($clave);
        $unica = ! Schema::hasTable('companies') || DB::table('companies')->count() <= 1;
        app()->instance($clave, $unica);
        return $unica;
    }

    /** `<tabla>.company_id = empresa`. Si la tabla no tiene la columna, no toca nada. */
    public static function porColumna($q, string $tabla, ?string $alias = null)
    {
        if (! Schema::hasColumn($tabla, 'company_id')) return $q;
        $tid = self::tenantId();
        if ($tid === null) return $q->whereRaw('1 = 0');
        return $q->where(($alias ?: $tabla) . '.company_id', $tid);
    }

    /**
     * La fila es de la empresa si su padre lo es: EXISTS (padre.id = fk AND
     * padre.company_id = empresa). $fk va calificado ('tabla.columna').
     * Una fila sin padre (fk NULL) no es de nadie: se trata como sinDueno.
     */
    public static function porPadre($q, string $fk, string $padre, string $clavePadre = 'id')
    {
        if (! Schema::hasColumn($padre, 'company_id')) return $q;
        if (self::unicaEmpresa()) return $q;
        $tid = self::tenantId();
        if ($tid === null) return $q->whereRaw('1 = 0');
        return $q->whereExists(function ($sub) use ($fk, $padre, $clavePadre, $tid) {
            $sub->selectRaw('1')->from($padre . ' as pjg_padre')
                ->whereColumn('pjg_padre.' . $clavePadre, $fk)
                ->where('pjg_padre.company_id', $tid);
        });
    }

    /** Tabla sin dueño: todo en una base de una empresa, nada en una compartida. */
    public static function sinDueno($q)
    {
        if (self::tenantId() === null) return $q->whereRaw('1 = 0');
        return self::unicaEmpresa() ? $q : $q->whereRaw('1 = 0');
    }

    /**
     * La tabla tiene `company_id`, pero arrastra filas heredadas con NULL
     * (series de comprobante, formatos…). Sirve las de la empresa y, SÓLO en
     * una base de una empresa, también las NULL: allí son suyas. En una base
     * compartida una fila NULL es de todos a la vez, y eso es justo la fuga
     * (una serie SUNAT común intercala correlativos entre empresas).
     *
     * $empresa permite acotar fuera de una petición (cron, anulación SUNAT),
     * donde no hay tenant pero sí la empresa del documento. Sin ninguna de
     * las dos: falla cerrado.
     */
    public static function propiasOLegado($q, string $tabla, ?string $alias = null, ?int $empresa = null)
    {
        if (! Schema::hasColumn($tabla, 'company_id')) return $q;
        $tid = ($empresa !== null && $empresa > 0) ? $empresa : self::tenantId();
        if ($tid === null) return $q->whereRaw('1 = 0');
        $col = ($alias ?: $tabla) . '.company_id';
        if (! self::unicaEmpresa()) return $q->where($col, $tid);
        return $q->where(function ($w) use ($col, $tid) {
            $w->where($col, $tid)->orWhereNull($col);
        });
    }
}
