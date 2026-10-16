<?php

namespace App\Support;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * BelongsToBranch — helpers de scoping por sucursal para tablas que llevan
 * branch_id (sales, cash_sessions, product_stock…).
 *
 * FASE 2 del módulo multi-sucursal. Regla de retrocompat: si no hay sucursal
 * activa (app('branch_id') null — empresa sin branches, ruta pública, comando),
 * el scope NO filtra y el sistema se comporta exactamente como hoy.
 *
 * Uso en un controller:
 *   use \App\Support\BelongsToBranch;
 *   ...
 *   $ventas = $this->queryForBranch(DB::table('sales'))->where(...)->get();
 *
 * Uso en un Model (con HasModifiers o a mano):
 *   public function scopeForBranch($query) {
 *       return \App\Support\BelongsToBranch::apply($query);
 *   }
 */
trait BelongsToBranch
{
    /** Table que usará el scope (solo necesario en el helper de controller). */
    protected string $branchTable = '';

    /**
     * Query de una tabla con branch_id ya scoped por la sucursal activa
     * (y por company_id si la tabla tiene la columna).
     */
    protected function queryForBranch($query, ?string $table = null, ?string $alias = null)
    {
        $table = $table ?: $this->branchTable;
        if (! $table) {
            throw new \LogicException('queryForBranch(): indica la tabla (o define $branchTable).');
        }

        return self::apply($query, $table, $alias);
    }

    /**
     * Versión estática para usar desde Model scopes.
     *
     * $table = la tabla REAL (es la que se consulta en el catálogo para saber
     * si ya tiene la columna). $alias = el prefijo con el que esa tabla aparece
     * en ESTA consulta; por defecto, el propio nombre de la tabla.
     *
     * ⚠️ Los dos argumentos existen por un fallo que no avisa. Antes había uno
     * solo y se usaba para ambas cosas, así que una consulta escrita como
     * `DB::table('sales as s')` obligaba a pasar 's' — y entonces
     * Schema::hasColumn('s', 'branch_id') es false, porque la tabla 's' no
     * existe, y la función devolvía la consulta SIN FILTRAR. Sin excepción y
     * sin log: un reporte que dice ser de una sucursal y trae las ventas de
     * toda la empresa. En ReportController quince de dieciséis consultas usan
     * alias, así que el filtro habría sido decorativo casi siempre.
     */
    public static function apply($query, string $table, ?string $alias = null)
    {
        // Sin branch activo → sin filtro (retrocompat: es el comportamiento de hoy).
        $branchId = app()->has('branch_id') ? app('branch_id') : null;
        if (! $branchId) {
            return $query;
        }
        if (! Schema::hasColumn($table, 'branch_id')) {
            return $query; // tabla aún sin la columna: no reventar
        }

        return $query->where(($alias ?: $table) . '.branch_id', (int) $branchId);
    }

    /** El branch_id a ESTAMPAR al crear filas (null si no hay sucursal activa). */
    protected function branchIdForInsert(): ?int
    {
        $id = app()->has('branch_id') ? app('branch_id') : null;

        return $id ? (int) $id : null;
    }

    // ── Pivote product_stock (FASES 5-6 del plan de sucursales) ──────────
    // product_stock = DISPONIBILIDAD por sucursal; product_lots = global
    // (FEFO, caducidad, valorización). Todo movimiento mueve UNO de los dos:
    // compra/traspaso/anulación mueven el pivot; la venta mueve pivot + lote.

    /**
     * SUMA qty al pivot de una sucursal; si la fila no existe la crea con la
     * MISMA qty (lo recibido/traspasado es exactamente lo que entra).
     * Upsert atómico, seguro ante carreras entre peticiones.
     * No hace nada si la capa no está activa (empresa sin sucursales/sin migrar).
     */
    public static function addBranchStock(int $companyId, int $branchId, int $productId, float $qty): void
    {
        if ($qty == 0.0 || $branchId <= 0 || ! self::stockLayerReady()) {
            return;
        }

        $updated = DB::table('product_stock')
            ->where('company_id', $companyId)
            ->where('branch_id', $branchId)
            ->where('product_id', $productId)
            ->update(['stock' => DB::raw('stock + ' . self::num($qty)), 'updated_at' => now()]);

        if ($updated === 0) {
            try {
                DB::table('product_stock')->insert([
                    'company_id' => $companyId,
                    'branch_id'  => $branchId,
                    'product_id' => $productId,
                    'stock'      => $qty,
                    'min_stock'  => 0,
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);
            } catch (\Throwable $e) {
                // Carrera: otra petición creó la fila entre el update y el insert.
                // El update de arriba ya no aplica; reintentamos la suma.
                DB::table('product_stock')
                    ->where('company_id', $companyId)
                    ->where('branch_id', $branchId)
                    ->where('product_id', $productId)
                    ->update(['stock' => DB::raw('stock + ' . self::num($qty)), 'updated_at' => now()]);
            }
        }
    }

    /**
     * RESTA qty al pivot de una sucursal SIN dejarlo negativo y SIN crear fila
     * (una rebaja nunca debe inventar disponibilidad). No-op si la capa no está.
     */
    public static function subBranchStock(int $companyId, int $branchId, int $productId, float $qty): void
    {
        if ($qty == 0.0 || $branchId <= 0 || ! self::stockLayerReady()) {
            return;
        }

        DB::table('product_stock')
            ->where('company_id', $companyId)
            ->where('branch_id', $branchId)
            ->where('product_id', $productId)
            ->where('stock', '>=', self::num($qty))
            ->update(['stock' => DB::raw('stock - ' . self::num($qty)), 'updated_at' => now()]);
    }

    /**
     * Crea las filas de `product_stock` que le faltan a una sucursal.
     *
     * # POR QUÉ ESTO NO ES OPCIONAL
     *
     * La venta valida contra la pivote y trata «no hay fila» como stock CERO
     * (SaleController::validarStockDeSucursal). El backfill de la migración
     * 2026_09_14_110000 hace un CROSS JOIN contra las sucursales que existen
     * EN EL MOMENTO DE MIGRAR — y en una instancia normal, cuando se migra
     * todavía no hay ninguna. Resultado: el cliente crea su primera sucursal,
     * entra a vender y TODOS los productos responden «stock insuficiente en
     * esta sucursal». El negocio se para y en la base el stock está intacto,
     * así que ni siquiera parece un problema de stock.
     *
     * Regla del reparto, la misma que documenta la migración:
     *  · si la empresa aún no tiene NADA en la pivote, esta sucursal es la que
     *    venía operando y hereda el stock de `products.stock`;
     *  · si ya hay pivote, la sucursal nueva arranca en 0 y se llena con
     *    traspasos, que es como llega la mercadería de verdad.
     *
     * Devuelve cuántas filas creó. Idempotente: no toca las que ya existen.
     */
    public static function sembrarPivoteDeSucursal(int $companyId, int $branchId): int
    {
        if ($companyId <= 0 || $branchId <= 0) {
            return 0;
        }
        if (! Schema::hasTable('product_stock') || ! Schema::hasTable('products')) {
            return 0;
        }

        $yaHayPivote = DB::table('product_stock')->where('company_id', $companyId)->exists();
        $hereda      = ! $yaHayPivote;

        $stockCol = $hereda && Schema::hasColumn('products', 'stock') ? 'COALESCE(p.stock, 0)' : '0';
        $minCol   = $hereda && Schema::hasColumn('products', 'min_stock') ? 'COALESCE(p.min_stock, 0)' : '0';

        return (int) DB::affectingStatement(
            "INSERT INTO product_stock (company_id, branch_id, product_id, stock, min_stock, created_at, updated_at)
             SELECT p.company_id, ?, p.id, {$stockCol}, {$minCol}, NOW(), NOW()
             FROM products p
             WHERE p.company_id = ?
               AND NOT EXISTS (
                   SELECT 1 FROM product_stock ps
                   WHERE ps.branch_id = ? AND ps.product_id = p.id
               )",
            [$branchId, $companyId, $branchId]
        );
    }

    /**
     * Capa lista = tabla existe Y empresa resuelta. add/sub llevan branch_id
     * EXPLÍCITO (la anulación o el traspaso pueden correr desde la vista
     * consolidada, sin sucursal activa), así que aquí NO se exige app('branch_id').
     */
    private static function stockLayerReady(): bool
    {
        return Schema::hasTable('product_stock') && self::companyIdForStock() !== null;
    }

    /** company_id de la petición (tenant o usuario autenticado). */
    private static function companyIdForStock(): ?int
    {
        if (app()->has('tenant') && app('tenant')) {
            return (int) (app('tenant')->id ?? 0) ?: null;
        }

        $uid = auth()->id();
        if ($uid) {
            $cid = DB::table('users')->where('id', $uid)->value('company_id');

            return $cid ? (int) $cid : null;
        }

        return null;
    }

    /** Literal numérico seguro para DB::raw (qty ya viene validada como float). */
    public static function num(float $n): string
    {
        return rtrim(rtrim(number_format($n, 3, '.', ''), '0'), '.') ?: '0';
    }
}
