<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * product_stock — stock por SUCURSAL (tabla pivote).
 *
 * FASE 1 del módulo multi-sucursal (PLAN_FASE1_SUCURSALES_STOCK_Y_CONTEXTO.md).
 *
 * Dos fuentes, cada una manda en lo suyo:
 *   · product_stock  → DISPONIBILIDAD por sucursal: «¿hay stock en la SUC-02?»
 *     (validación de venta, traspasos, alertas de quiebre por local).
 *   · product_lots   → FEFO / caducidad / valorización (GLOBAL por empresa,
 *     igual que hoy). Al vender se descuentan AMBAS en una sola transacción.
 *
 * Invariante de conciliación: SUM(product_stock.stock) por producto y empresa
 * ≈ SUM(product_lots.qty_available) del mismo producto. Lo vigila el comando
 * `stock:conciliar` (app/Console/Commands/ConciliarStockSucursales.php).
 *
 * La tabla nace con IF NOT EXISTS y guardas hasTable/hasColumn en todo el
 * recorrido: las migraciones de este proyecto corran en empresas con esquemas
 * de distinta antigüedad (ver 2026_06_22_000300 y 2026_07_01_000002).
 */
class CreateProductStockTable extends Migration
{
    public function up()
    {
        // ── 1. Tabla pivote ─────────────────────────────────────────────────
        if (! Schema::hasTable('product_stock')) {
            Schema::create('product_stock', function (Blueprint $t) {
                $t->bigIncrements('id');
                $t->unsignedBigInteger('company_id')->index();
                $t->unsignedBigInteger('branch_id')->index();
                $t->unsignedBigInteger('product_id')->index();
                // numeric(12,3): los enteros de farmacia caben; el frigo gana
                // los 3 decimales de la balanza (mismo criterio que 2026_08_24).
                $t->decimal('stock', 12, 3)->default(0);
                $t->decimal('min_stock', 12, 3)->default(0);
                $t->timestamps();

                // Una fila por (sucursal, producto): el upsert de compras y el
                // descuento de ventas dependen de esta unicidad.
                $t->unique(['branch_id', 'product_id']);
                // Filtra "todo el stock del producto en mi empresa" (reportes).
                $t->index(['company_id', 'product_id']);
            });
        }

        // FKs aparte, con try/catch: en empresas con histórico raro las tablas
        // pueden tener huérfanos y la migración no debe reventar por eso.
        try {
            Schema::table('product_stock', function (Blueprint $t) {
                if (! $this->foreignKeyExists('product_stock', 'branch_id')) {
                    $t->foreign('branch_id')->references('id')->on('branches')->cascadeOnDelete();
                }
            });
        } catch (\Throwable $e) {
            \Log::warning('product_stock: FK branch_id omitida: ' . $e->getMessage());
        }
        try {
            Schema::table('product_stock', function (Blueprint $t) {
                if (! $this->foreignKeyExists('product_stock', 'product_id')) {
                    $t->foreign('product_id')->references('id')->on('products')->cascadeOnDelete();
                }
            });
        } catch (\Throwable $e) {
            \Log::warning('product_stock: FK product_id omitida: ' . $e->getMessage());
        }

        // ── 2. Backfill ─────────────────────────────────────────────────────
        // Idempotente (solo filas que faltan): cada producto × cada sucursal
        // activa de su empresa. El stock inicial de TODAS las sucursales se
        // iguala al stock global del producto (products.stock): en empresas con
        // una sola sucursal es exactamente el stock de hoy; en multi-sucursal
        // el dueño decide el reparto fino con traspasos (criterio conservador:
        // cada local "ve" lo que la empresa tiene, nunca inventario fantasma).
        // min_stock hereda el umbral global del producto; luego se afina por local.
        $hasCompanyOnProducts = Schema::hasColumn('products', 'company_id');
        $colLotSum = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available' : null;

        // Fuente del stock inicial: si hay lotes, su suma disponible es más
        // fiel que products.stock (que a veces quedó viejo); si no, products.stock.
        // (company_id en product_lots llega con 2026_07_01_000002; los esquemas
        // anteriores caen al ELSE y heredan products.stock.)
        if ($colLotSum && Schema::hasTable('product_lots') && $hasCompanyOnProducts) {
            DB::statement("
                INSERT INTO product_stock (company_id, branch_id, product_id, stock, min_stock, created_at, updated_at)
                SELECT p.company_id, b.id, p.id,
                       COALESCE(l.agr, p.stock, 0),
                       COALESCE(p.min_stock, 0),
                       NOW(), NOW()
                FROM products p
                JOIN branches b ON b.company_id = p.company_id AND b.is_active
                LEFT JOIN (
                    SELECT company_id, product_id, SUM(qty_available) AS agr
                    FROM product_lots
                    WHERE company_id IS NOT NULL
                    GROUP BY company_id, product_id
                ) l ON l.company_id = p.company_id AND l.product_id = p.id
                WHERE NOT EXISTS (
                    SELECT 1 FROM product_stock ps
                    WHERE ps.branch_id = b.id AND ps.product_id = p.id
                )
            ");
        } else {
            DB::statement("
                INSERT INTO product_stock (company_id, branch_id, product_id, stock, min_stock, created_at, updated_at)
                SELECT p.company_id, b.id, p.id,
                       COALESCE(p.stock, 0),
                       COALESCE(p.min_stock, 0),
                       NOW(), NOW()
                FROM products p
                JOIN branches b ON b.company_id = p.company_id AND b.is_active
                WHERE NOT EXISTS (
                    SELECT 1 FROM product_stock ps
                    WHERE ps.branch_id = b.id AND ps.product_id = p.id
                )
            ");
        }

        // Nota: productos con company_id NULL no se pueden scoper por empresa y
        // quedan sin fila en la pivote — el comando stock:conciliar los reporta
        // como huérfanos en vez de adivinar su empresa en una migración.
    }

    public function down()
    {
        // La pivote es derivable: borrarla no pierde dato fuente (los lotes
        // quedaron intactos por diseño).
        Schema::dropIfExists('product_stock');
    }

    /**
     * ¿Existe ya una FK con este nombre convención de Laravel?
     * Laravel no tiene API directa; consultar information_schema (Postgres).
     */
    private function foreignKeyExists(string $table, string $column): bool
    {
        try {
            $count = DB::selectOne("
                SELECT COUNT(*) AS n
                FROM information_schema.table_constraints tc
                JOIN information_schema.key_column_usage kcu
                  ON kcu.constraint_name = tc.constraint_name
                 AND kcu.table_name = tc.table_name
                WHERE tc.table_name = ? AND tc.constraint_type = 'FOREIGN KEY'
                  AND kcu.column_name = ?
            ", [$table, $column])->n ?? 0;

            return (int) $count > 0;
        } catch (\Throwable $e) {
            return false; // ante la duda, intentar crearla y que el try/catch decida
        }
    }
}
