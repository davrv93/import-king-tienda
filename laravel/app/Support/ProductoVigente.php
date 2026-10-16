<?php

namespace App\Support;

/**
 * Filtro único de "producto vigente" para reportes, alertas y sugeridores.
 *
 * Un producto dado de baja (status='baja') no debe aparecer ni contarse en
 * nada "de actualidad": POS, dashboards, quiebres, avisos de WhatsApp,
 * chatbot, sugerencias de compra. El HISTÓRICO (sale_items y joins desde
 * ventas) NO se filtra: el cuadre de ventas queda intacto.
 *
 * Se usa como fragmento SQL porque el 95% del sistema consulta products con
 * DB::table()/DB::select() — un global scope de Eloquent no aplicaría
 * (gotcha documentado en ReportController). 'digemid' NO está en la lista:
 * un producto bloqueado sanitariamente sigue existiendo (y contándose) en el
 * inventario; solo se le bloquea la venta.
 */
final class ProductoVigente
{
    /** Estados que sacan al producto de la "actualidad". */
    public const NO_VIGENTES = ['baja', 'fusionado', 'inactivo', 'inactive', 'eliminado', 'deleted'];

    /** Fragmento SQL (sin AND inicial) para concatenar en SQL crudo. */
    public static function sql(string $alias = 'p'): string
    {
        $col = ($alias !== '' ? $alias . '.' : '') . 'status';
        $lista = "'" . implode("','", self::NO_VIGENTES) . "'";

        return "($col IS NULL OR lower($col) NOT IN ($lista))";
    }

    /** Aplica el filtro a un query builder (tabla o alias de products). */
    public static function aplicar($query, string $alias = 'p')
    {
        return $query->whereRaw(self::sql($alias));
    }

    /** true si la fila/objeto de producto está vigente. */
    public static function es($producto): bool
    {
        $s = strtolower((string) ($producto->status ?? ($producto['status'] ?? '')));

        return $s === '' || ! in_array($s, self::NO_VIGENTES, true);
    }
}
