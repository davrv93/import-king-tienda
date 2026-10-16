<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Diagnostica (y con --apply repara) lotes cuyo qty_available quedó
 * desincronizado de qty — el bug «físicamente tengo 21 pero el POS valida 19».
 *
 * `qty` es el total físico registrado del lote; `qty_available` es lo vendible
 * (lo que las ventas FEFO validan y descuentan). Se marcan dos anomalías:
 *
 *  · Caso A — qty_available > qty: imposible, nunca puede haber más disponible
 *    que total físico.
 *  · Caso B — qty − qty_reserved − blocked_qty − vendido_enlazado > qty_available:
 *    el «hueco» entre total y disponible NO se explica por ventas registradas
 *    contra el lote (sale_items.product_lot_id, sin anuladas/devueltas) ni por
 *    reservas/bloqueos. Típicamente lo dejó una edición manual vieja que movió
 *    qty sin mover qty_available.
 *
 * OJO (criterio conservador): las ventas antiguas no siempre guardaron
 * product_lot_id en sale_items, así que un hueco del Caso B PUEDE ser una venta
 * real no enlazada. Por eso por defecto SOLO se imprime el diagnóstico;
 * confirma con conteo físico antes de correr con --apply.
 *
 * Con --apply iguala qty_available = qty − qty_reserved − blocked_qty −
 * vendido_enlazado (nunca negativo), espeja la columna `stock` del lote y
 * resincroniza products.stock del producto afectado.
 *
 * Uso:
 *   php artisan lots:fix-availability                 # diagnóstico (no toca nada)
 *   php artisan lots:fix-availability --company=3     # solo esa empresa
 *   php artisan lots:fix-availability --apply         # repara lo diagnosticado
 */
class FixLotAvailability extends Command
{
    protected $signature = 'lots:fix-availability
        {--company= : Solo esta empresa (products.company_id)}
        {--dry-run : Solo diagnóstico, no modifica nada (es el comportamiento por defecto)}
        {--apply : Aplica la reparación; sin esto solo se imprime el diagnóstico}';

    protected $description = 'Detecta lotes con qty_available desincronizado de qty (disponible ≠ físico) y los repara con --apply.';

    public function handle(): int
    {
        if (! Schema::hasTable('product_lots')) {
            $this->error('No existe la tabla product_lots.');
            return 1;
        }
        if (! Schema::hasColumn('product_lots', 'qty') || ! Schema::hasColumn('product_lots', 'qty_available')) {
            $this->error('product_lots no tiene columnas qty/qty_available; nada que diagnosticar.');
            return 1;
        }

        $apply = (bool) $this->option('apply') && ! $this->option('dry-run');
        if ($this->option('apply') && $this->option('dry-run')) {
            $this->warn('Se pasó --apply junto con --dry-run: gana --dry-run, NO se modifica nada.');
        }

        $hasReserved = Schema::hasColumn('product_lots', 'qty_reserved');
        $hasBlocked  = Schema::hasColumn('product_lots', 'blocked_qty');
        $hasStock    = Schema::hasColumn('product_lots', 'stock');
        $hasCompany  = Schema::hasColumn('products', 'company_id');

        $company = $this->option('company');

        $select = ['l.*', 'p.name as product_name'];
        if ($hasCompany) {
            $select[] = 'p.company_id as product_company_id';
        }
        $lots = DB::table('product_lots as l')
            ->leftJoin('products as p', 'p.id', '=', 'l.product_id')
            ->when($company !== null && $company !== '' && $hasCompany,
                fn ($q) => $q->where('p.company_id', (int) $company))
            ->orderBy('p.name')->orderBy('l.id')
            ->select($select)
            ->get();

        // Ventas netas ENLAZADAS a cada lote (sale_items.product_lot_id), sin
        // contar ventas anuladas/devueltas: esas ya repusieron el disponible
        // vía incrementLot() al anular/devolver.
        $soldByLot = [];
        if (Schema::hasTable('sale_items') && Schema::hasColumn('sale_items', 'product_lot_id') && Schema::hasTable('sales')) {
            $rows = DB::table('sale_items as si')
                ->join('sales as s', 's.id', '=', 'si.sale_id')
                ->whereNotNull('si.product_lot_id')
                ->whereNotIn('s.status', ['anulado', 'devuelto'])
                ->groupBy('si.product_lot_id')
                ->selectRaw('si.product_lot_id as lot_id, SUM(si.qty) as sold')
                ->get();
            foreach ($rows as $r) {
                $soldByLot[(int) $r->lot_id] = (float) $r->sold;
            }
        }

        $eps = 0.001;
        $tableRows = [];
        $toFix = [];   // [lotId => [newAvailable, productId]]
        foreach ($lots as $l) {
            $qty      = (float) ($l->qty ?? 0);
            $avail    = (float) ($l->qty_available ?? 0);
            $reserved = $hasReserved ? max(0.0, (float) ($l->qty_reserved ?? 0)) : 0.0;
            $blocked  = $hasBlocked ? max(0.0, (float) ($l->blocked_qty ?? 0)) : 0.0;
            $sold     = (float) ($soldByLot[(int) $l->id] ?? 0.0);

            // Lo que DEBERÍA haber disponible según lo trazable.
            $expected = max(0.0, $qty - $reserved - $blocked - $sold);

            $caseA = ($avail - $qty) > $eps;          // disponible > total físico (imposible)
            $caseB = ($expected - $avail) > $eps;     // hueco sin explicación por ventas/reservas/bloqueos
            if (! $caseA && ! $caseB) {
                continue;
            }

            $newAvailable = round(min($expected, max(0.0, $qty - $reserved - $blocked)), 3);
            $lotName = $l->lot_number ?? $l->lot ?? $l->batch_code ?? ('LOT-' . $l->id);
            $tableRows[] = [
                $l->id,
                ($hasCompany ? (($l->product_company_id ?? '—') . ' · ') : '') . ($l->product_name ?? ('producto #' . $l->product_id)),
                $lotName,
                $qty + 0,
                $avail + 0,
                $reserved + 0,
                $blocked + 0,
                $sold + 0,
                round($caseA ? ($avail - $qty) : ($expected - $avail), 3),
                $newAvailable,
                $caseA ? 'disponible > físico' : 'hueco sin ventas que lo expliquen',
            ];
            if (abs($newAvailable - $avail) > $eps) {
                $toFix[(int) $l->id] = [$newAvailable, (int) $l->product_id];
            }
        }

        if (! $tableRows) {
            $this->info('Sin anomalías: todos los lotes tienen qty_available consistente con qty. ✔');
            return 0;
        }

        $this->table(
            ['Lote id', 'Producto', 'Nro. lote', 'qty (físico)', 'qty_available', 'Reservado', 'Bloqueado', 'Vendido enlazado', 'Diferencia', 'Disponible propuesto', 'Motivo'],
            $tableRows
        );
        $this->line('Lotes con anomalía: ' . count($tableRows) . ' · con corrección propuesta: ' . count($toFix) . '.');

        if (! $apply) {
            $this->warn('Modo diagnóstico: NO se modificó nada. Un «hueco» puede ser una venta antigua no enlazada al lote; '
                . 'confirma con conteo físico y vuelve a correr con --apply para reparar.');
            return 0;
        }

        $fixed = 0;
        $products = [];
        foreach ($toFix as $lotId => [$newAvailable, $productId]) {
            $update = ['qty_available' => $newAvailable, 'updated_at' => now()];
            if ($hasStock) {
                // `stock` del lote es espejo del disponible (las ventas bajan ambos).
                $update['stock'] = $newAvailable;
            }
            DB::table('product_lots')->where('id', $lotId)->update($update);
            $products[$productId] = true;
            $fixed++;
        }
        foreach (array_keys($products) as $productId) {
            $this->syncProductStock($productId);
        }
        $this->info("Reparados {$fixed} lote(s); products.stock resincronizado en " . count($products) . ' producto(s).');

        return 0;
    }

    /**
     * Mismo criterio que ProductLotController::syncProductStock(): products.stock
     * = SUM(qty_available) de los lotes no bloqueados/rechazados del producto.
     */
    private function syncProductStock(int $productId): void
    {
        $col = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available'
            : (Schema::hasColumn('product_lots', 'stock') ? 'stock' : 'qty');
        $q = DB::table('product_lots')->where('product_id', $productId);
        if (Schema::hasColumn('product_lots', 'status')) {
            $q->where(function ($w) {
                $w->whereNull('status')->orWhereNotIn('status', ['cuarentena', 'bloqueado', 'digemid', 'rechazado']);
            });
        }
        if (Schema::hasColumn('product_lots', 'quality_status')) {
            $q->where(function ($w) {
                $w->whereNull('quality_status')->orWhereNotIn('quality_status', ['cuarentena', 'rechazado']);
            });
        }
        DB::table('products')->where('id', $productId)->update([
            'stock'      => round((float) $q->sum($col), 3),
            'updated_at' => now(),
        ]);
    }
}
