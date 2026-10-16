<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Aterriza en ESTA instancia (boticalima2) las ventas exportadas desde prod
 * (company 6) y decrementa el stock por barcode + FEFO. Idempotente por numero.
 * Las ventas ya se declararon en la SUNAT de prod -> se marcan validado_local
 * (no se reenvian desde aqui). Producto no hallado por barcode -> la linea se
 * guarda con product_id NULL y se reporta (no se inventa stock).
 */
class SyncProdSalesGap extends Command
{
    protected $signature = 'sync:prod-sales-gap
        {--file=/tmp/prod_sales_gap.json}
        {--company=1}
        {--dry-run}';

    protected $description = 'Importa ventas de prod (company 6) a boticalima2 y baja stock (barcode/FEFO). Idempotente por numero.';

    public function handle(): int
    {
        $companyId = (int) $this->option('company');
        $dry = (bool) $this->option('dry-run');
        $file = (string) $this->option('file');
        if (!is_file($file)) { $this->error("No existe $file"); return 1; }
        $sales = json_decode((string) file_get_contents($file), true);
        if (!is_array($sales)) { $this->error('JSON invalido'); return 1; }
        $this->info('Ventas a procesar: ' . count($sales) . ($dry ? ' (DRY-RUN)' : ''));

        $ins = 0; $skip = 0; $lines = 0; $noProd = 0; $short = 0;
        foreach ($sales as $s) {
            $num = $s['number'] ?? null;
            if (!$num) { $this->warn('  venta sin numero, skip'); $skip++; continue; }
            if (DB::table('sales')->where('company_id', $companyId)->where('number', $num)->exists()) {
                $this->line("  [$num] ya existe, skip"); $skip++; continue;
            }
            $items = is_array($s['items'] ?? null) ? $s['items'] : [];
            if ($dry) { $this->info("  [$num] (dry) " . count($items) . ' lineas, total S/' . ($s['total'] ?? 0)); $ins++; $lines += count($items); continue; }

            DB::transaction(function () use ($s, $num, $items, $companyId, &$ins, &$lines, &$noProd, &$short) {
                $total = round((float) ($s['total'] ?? 0), 2);
                $base = round((float) ($s['base'] ?? ($total / 1.18)), 2);
                $igv = round((float) ($s['igv'] ?? ($total - $base)), 2);
                $saleId = DB::table('sales')->insertGetId([
                    'company_id' => $companyId, 'number' => $num, 'document_type' => $s['document_type'] ?? 'nota',
                    'customer_name' => $s['customer_name'] ?: 'Cliente varios', 'customer_document' => $s['customer_document'] ?? null,
                    'payment_method' => $s['payment_method'] ?: 'efectivo',
                    'base' => $base, 'igv' => $igv, 'total' => $total, 'gross_total' => round((float) ($s['gross_total'] ?? $total), 2), 'discount_total' => 0,
                    'status' => 'emitido', 'sunat_status' => 'validado_local', 'greenter_mode' => 'production',
                    'dispatch_status' => 'entregado_mostrador', 'dispatch_method' => 'mostrador',
                    'credit_note_total' => 0, 'debit_note_total' => 0, 'loyalty_points_earned' => 0, 'loyalty_points_used' => 0,
                    'client_uuid' => 'prodsync-6-' . ($s['prod_id'] ?? ''),
                    'created_at' => $s['created_at'] ?? now(), 'updated_at' => now(),
                ]);
                foreach ($items as $it) {
                    $lines++;
                    $bc = trim((string) ($it['barcode'] ?? ''));
                    $qty = (float) ($it['qty'] ?? 0);
                    $unit = (float) ($it['unit_price'] ?? 0);
                    $lineTotal = round((float) ($it['total'] ?? ($qty * $unit)), 2);
                    $prod = $bc !== '' ? DB::table('products')->where('company_id', $companyId)->where('barcode', $bc)->first() : null;
                    $lotId = null;
                    if (!$prod) {
                        $noProd++;
                        $this->warn("     ! sin producto barcode=$bc (" . ($it['name'] ?? '') . ") -> linea sin stock");
                    } else {
                        $lotId = $this->decrementFefo($companyId, (int) $prod->id, $qty, (string) ($it['lot'] ?? ''), $short);
                        $this->syncProductStock((int) $prod->id);
                    }
                    DB::table('sale_items')->insert([
                        'sale_id' => $saleId, 'company_id' => $companyId, 'product_id' => $prod->id ?? null, 'product_lot_id' => $lotId,
                        'product_name' => $it['name'] ?? ($prod->name ?? 'Item'), 'lot' => $it['lot'] ?? null,
                        'qty' => $qty, 'unit_price' => $unit, 'total' => $lineTotal, 'gross_total' => $lineTotal, 'discount_amount' => 0, 'net_unit_price' => $unit,
                        'created_at' => now(), 'updated_at' => now(),
                    ]);
                }
                $ins++;
                $this->info("  [$num] insertada (" . count($items) . ' lineas)');
            });
        }
        $this->info("RESUMEN: insertadas=$ins skip=$skip lineas=$lines lineas_sin_producto=$noProd lineas_con_faltante_stock=$short");
        return 0;
    }

    private function decrementFefo(int $companyId, int $productId, float $qty, string $lotCode, int &$short): ?int
    {
        $col = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available' : 'stock';
        $q = DB::table('product_lots')->where('product_id', $productId);
        if (Schema::hasColumn('product_lots', 'company_id')) {
            $q->where(function ($w) use ($companyId) { $w->where('company_id', $companyId)->orWhereNull('company_id'); });
        }
        $lots = $q->orderByRaw("case when $col > 0 then 0 else 1 end")
                  ->orderByRaw("coalesce(expiry, expiry_date, '2999-12-31') asc")
                  ->lockForUpdate()->get();
        if ($lotCode !== '') {
            $lots = $lots->sortByDesc(function ($l) use ($lotCode) {
                return (trim((string) $l->lot) === trim($lotCode) || trim((string) ($l->batch_code ?? '')) === trim($lotCode)) ? 1 : 0;
            })->values();
        }
        $firstLot = $lots->first()->id ?? null;
        $remaining = $qty;
        foreach ($lots as $l) {
            if ($remaining <= 0.0001) break;
            $avail = (float) $l->$col;
            if ($avail <= 0) continue;
            $take = min($avail, $remaining);
            $data = ['updated_at' => now()];
            if (Schema::hasColumn('product_lots', 'qty_available')) $data['qty_available'] = max(0, (float) $l->qty_available - $take);
            if (Schema::hasColumn('product_lots', 'stock')) $data['stock'] = max(0, (float) $l->stock - $take);
            DB::table('product_lots')->where('id', $l->id)->update($data);
            $remaining -= $take;
            $firstLot = $l->id;
        }
        if ($remaining > 0.0001) $short++;
        return $firstLot;
    }

    private function syncProductStock(int $productId): void
    {
        $col = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available' : 'stock';
        $total = DB::table('product_lots')->where('product_id', $productId)->sum($col);
        DB::table('products')->where('id', $productId)->update(['stock' => round((float) $total, 3), 'updated_at' => now()]);
    }
}
