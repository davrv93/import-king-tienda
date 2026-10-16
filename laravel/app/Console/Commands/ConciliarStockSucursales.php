<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * ConciliarStockSucursales — vigila el invariante del módulo multi-sucursal:
 *
 *     SUM(product_stock.stock)  ≈  SUM(product_lots.qty_available)
 *     por empresa y producto.
 *
 * Las dos fuentes mandan en cosas distintas (pivote = disponibilidad por
 * sucursal; lotes = FEFO/caducidad global), pero el TOTAL debe cuadrar: si
 * difiere, algo descontó una fuente y no la otra (bug de código, import
 * legacy, edición manual). Este comando lo DETECTA y lo reporta; solo con
 * --apply repara, y la reparación conservadora reparte el stock de los lotes
 * hacia la pivote de la sucursal default (nunca toca los lotes: son la
 * fuente histórica de trazabilidad).
 *
 * Conciliación por defecto NO destruye: con --apply reescribe la pivote al
 * total de lotes SOLO en la sucursal is_default de la empresa y deja las
 * demás en su valor, dejando la diferencia anotada en la salida para que el
 * operador reparta con traspasos.
 *
 * Uso:
 *   php artisan stock:conciliar                    # diagnóstico completo
 *   php artisan stock:conciliar --company=8        # solo esa empresa
 *   php artisan stock:conciliar --apply            # repara la sucursal default
 *   php artisan stock:conciliar --quiet-fine       # sin ruido si todo cuadra
 *
 * Schedule: semanal (Kernel.php, domingo 04:10) + aviso solo si hay diferencias.
 */
class ConciliarStockSucursales extends Command
{
    protected $signature = 'stock:conciliar
        {--company= : Solo esta empresa (companies.id)}
        {--apply : Repara: iguala la pivote de la sucursal default al total de lotes}
        {--limit=200 : Máximo de productos discordantes a listar en detalle}';

    protected $description = 'Compara el stock por sucursal (product_stock) contra los lotes globales (product_lots) y reporta —o repara con --apply— las diferencias.';

    public function handle(): int
    {
        if (! Schema::hasTable('product_stock')) {
            $this->error('No existe la tabla product_stock. Corre primero la migración 2026_09_14_110000.');

            return 1;
        }
        if (! Schema::hasTable('product_lots')) {
            $this->error('No existe la tabla product_lots; nada que conciliar.');

            return 1;
        }

        $hasCompanyLots = Schema::hasColumn('product_lots', 'company_id');
        $lotAvailCol    = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available'
            : (Schema::hasColumn('product_lots', 'stock') ? 'stock' : null);

        if (! $lotAvailCol) {
            $this->error('product_lots no tiene qty_available ni stock; no hay fuente que conciliar.');

            return 1;
        }

        $companyFilter = $this->option('company');
        $apply         = (bool) $this->option('apply');
        $limit         = max(1, (int) $this->option('limit'));

        // ── Diferencias por empresa+producto ────────────────────────────────
        // pivote = SUM(product_stock) | lotes = SUM(product_lots.disponible)
        // Solo empresas CON sucursales: una empresa sin el módulo activo
        // (pivote vacía) no tiene nada que conciliar y no debe recibir
        // avisos espurios cada semana.
        $conSucursales = DB::table('branches')
            ->when($companyFilter !== null && $companyFilter !== '',
                fn ($q) => $q->where('company_id', (int) $companyFilter))
            ->distinct()->pluck('company_id');
        if ($conSucursales->isEmpty()) {
            $this->info('Ninguna empresa tiene sucursales configuradas; nada que conciliar.');

            return 0;
        }

        $pivote = DB::table('product_stock')
            ->selectRaw('company_id, product_id, SUM(stock) AS total')
            ->whereIn('company_id', $conSucursales)
            ->when($companyFilter !== null && $companyFilter !== '',
                fn ($q) => $q->where('company_id', (int) $companyFilter))
            ->groupBy('company_id', 'product_id');

        $lotes = DB::table('product_lots')
            ->selectRaw('company_id, product_id, SUM(' . $lotAvailCol . ') AS total')
            ->whereIn('company_id', $conSucursales)
            ->when($hasCompanyLots && $companyFilter !== null && $companyFilter !== '',
                fn ($q) => $q->where('company_id', (int) $companyFilter))
            ->when(! $hasCompanyLots,
                fn ($q) => $q->whereNotNull('company_id')) // sin columna no hay modo de scoper: excluir
            ->groupBy('company_id', 'product_id');

        $pivoteSql   = $pivote->toSql();
        $lotesSql    = $lotes->toSql();
        $pivoteBinds = $pivote->getBindings();
        $lotesBinds  = $lotes->getBindings();

        // FULL OUTER JOIN manual (Postgres lo soporta nativamente):
        $sql = "
            SELECT COALESCE(p.company_id, l.company_id) AS company_id,
                   COALESCE(p.product_id, l.product_id) AS product_id,
                   COALESCE(p.total, 0)  AS stock_pivote,
                   COALESCE(l.total, 0)  AS stock_lotes
            FROM ({$pivoteSql}) p
            FULL OUTER JOIN ({$lotesSql}) l
              ON l.company_id = p.company_id AND l.product_id = p.product_id
            WHERE ABS(COALESCE(p.total, 0) - COALESCE(l.total, 0)) > 0.001
            ORDER BY ABS(COALESCE(p.total, 0) - COALESCE(l.total, 0)) DESC
            LIMIT {$limit}
        ";

        $rows = DB::select($sql, array_merge($pivoteBinds, $lotesBinds));

        // ── Reporte ─────────────────────────────────────────────────────────
        $this->line('Empresas con sucursales: ' . count($conSucursales));
        if ($rows === []) {
            $this->info('✓ Sin diferencias: la pivote cuadra con los lotes.');

            return 0;
        }

        $this->warn(sprintf('✗ %d producto(s) con diferencia pivote↔lotes (límite de listado %d):', count($rows), $limit));
        $names = $this->productNames(array_column($rows, 'product_id'));

        $headers = ['empresa', 'producto', 'pivote', 'lotes', 'dif'];
        $out     = [];
        foreach ($rows as $r) {
            $out[] = [
                $r->company_id ?? '—',
                ($names[$r->product_id] ?? ('#' . $r->product_id)),
                rtrim(rtrim(number_format((float) $r->stock_pivote, 3, '.', ''), '0'), '.'),
                rtrim(rtrim(number_format((float) $r->stock_lotes, 3, '.', ''), '0'), '.'),
                rtrim(rtrim(number_format((float) $r->stock_lotes - (float) $r->stock_pivote, 3, '.', ''), '0'), '.'),
            ];
        }
        $this->table($headers, $out);

        if (! $apply) {
            $this->line('Diagnóstico ONLY. Revisa y corre con --apply para reparar la sucursal default.');

            return 0;
        }

        // ── Reparación conservadora (--apply) ───────────────────────────────
        // Por cada empresa afectada: la sucursal is_default recibe el TOTAL de
        // lotes; las demás sucursales quedan como están (la diferencia que
        // ellas acumulaban pasa a ser responsabilidad del operador, que la
        // reparte con traspasos o la corrige a mano).
        $reparadas = 0;
        foreach ($rows as $r) {
            $cid = (int) ($r->company_id ?? 0);
            $pid = (int) ($r->product_id ?? 0);
            if (! $cid || ! $pid) continue;

            $default = DB::table('branches')
                ->where('company_id', $cid)->where('is_default', true)
                ->orderBy('id')->first();
            if (! $default) {
                // Sin default definida: la de menor id hace de tal (igual que
                // resuelve el front el "main branch" implícito).
                $default = DB::table('branches')
                    ->where('company_id', $cid)->where('is_active', true)
                    ->orderBy('id')->first();
            }
            if (! $default) {
                $this->error("Empresa {$cid}: sin sucursales activas; producto {$pid} sin reparar.");

                continue;
            }

            DB::table('product_stock')->updateOrInsert(
                ['company_id' => $cid, 'branch_id' => $default->id, 'product_id' => $pid],
                ['stock' => (float) $r->stock_lotes, 'updated_at' => now()]
            );
            $reparadas++;
        }

        $this->info("✓ Reparadas {$reparadas} fila(s) en sucursales default. Las diferencias de OTRAS sucursales quedan SIN tocar: repártelas con traspasos.");

        return 0;
    }

    /** Nombres de producto para el reporte (un solo query, tolerante a fallos). */
    private function productNames(array $ids): array
    {
        try {
            return DB::table('products')
                ->whereIn('id', array_unique(array_map('intval', $ids)))
                ->pluck('name', 'id')
                ->all();
        } catch (\Throwable $e) {
            return [];
        }
    }
}
