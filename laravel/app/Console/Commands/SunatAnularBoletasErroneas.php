<?php

namespace App\Console\Commands;

use App\Services\SunatGreenletService;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Anula en SUNAT las boletas B001-<id> que se emitieron POR ERROR a partir de
 * notas de venta (bug sunatCode 'nota' -> '03'). Emite una Nota de Credito
 * (tipo 07, motivo 01) que referencia la BOLETA REAL declarada a SUNAT
 * (B001-<id>, NO el numero interno NV01), la envia, y NO toca la venta interna
 * ni repone stock (la nota de venta se mantiene como documento interno valido).
 */
class SunatAnularBoletasErroneas extends Command
{
    protected $signature = 'sunat:anular-boletas-erroneas
        {--company=6 : company_id}
        {--sale-ids= : ids de venta separados por coma (default: las 17 detectadas)}
        {--mode=production : modo SUNAT}
        {--dry-run : solo muestra el plan, sin crear ni enviar}';

    protected $description = 'Crea y envia NC (motivo 01) para anular en SUNAT las boletas B001-<id> emitidas por error desde notas de venta. No toca la venta interna ni el stock.';

    public function handle(SunatGreenletService $sunat): int
    {
        $companyId = (int) $this->option('company');
        $mode = (string) $this->option('mode');
        $dry = (bool) $this->option('dry-run');

        $ids = $this->option('sale-ids')
            ? array_values(array_filter(array_map('intval', explode(',', (string) $this->option('sale-ids')))))
            : [115013, 115018, 115020, 115021, 115022, 115023, 115024, 115025, 115027, 115028, 115029, 115030, 115032, 115033, 115034, 115036, 115037];

        $cfg = $sunat->config(['id' => $companyId, 'company_id' => $companyId]);
        $ruc = $cfg['ruc'] ?? null;
        if (!$ruc) { $this->error('Sin RUC configurado para company ' . $companyId); return 1; }

        $this->info('Empresa ' . $companyId . ' RUC ' . $ruc . ' | modo ' . $mode . ' | ' . count($ids) . ' documentos' . ($dry ? ' | DRY-RUN' : ''));

        $ok = 0; $fail = 0; $skip = 0;
        foreach ($ids as $saleId) {
            $sale = DB::table('sales')->where('id', $saleId)->where('company_id', $companyId)->first();
            if (!$sale) { $this->warn("  [$saleId] venta no encontrada en company $companyId"); $skip++; continue; }
            if (!in_array($sale->document_type, ['nota', 'nota_venta'], true)) { $this->warn("  [$saleId] no es nota de venta (es {$sale->document_type})"); $skip++; continue; }

            // Numero REAL enviado a SUNAT (autoritativo desde el log; fallback reconstruido).
            $log = DB::table('sunat_send_logs')->where('source', 'pos_sale')->where('document_id', $saleId)
                ->where('status', 'aceptado')->where('document_number', 'like', 'B001-%')->orderByDesc('id')->first();
            $boleta = $log->document_number ?? ('B001-' . str_pad((string) $saleId, 6, '0', STR_PAD_LEFT));

            // Dedup: NC previa para esa boleta.
            $existing = DB::table('sale_credit_notes')->where('company_id', $companyId)
                ->where('reference_document_number', $boleta)->where('status', '<>', 'anulada')->orderByDesc('id')->first();
            if ($existing) {
                if ($existing->sunat_status === 'aceptado') { $this->line("  [$saleId] ya anulada: NC {$existing->code} aceptada. skip"); $skip++; continue; }
                $this->line("  [$saleId] NC previa {$existing->code} (sunat={$existing->sunat_status}) -> reenvio");
                if (!$dry) {
                    $r = $sunat->sendOne('credit_note', $existing->id, ['id' => $companyId, 'company_id' => $companyId], ['mode' => $mode]);
                    $st = $r['status'] ?? '?';
                    $this->line('     SUNAT -> ' . $st . ' | ' . ($r['cdr'] ?? '') . ' | ' . substr((string) ($r['message'] ?? ''), 0, 90));
                    $st === 'aceptado' ? $ok++ : $fail++;
                }
                continue;
            }

            $total = round((float) $sale->total, 2);
            $base = round((float) ($sale->base ?? ($total / 1.18)), 2);
            $igv = round((float) ($sale->igv ?? ($total - $base)), 2);
            $refDate = $sale->created_at ? date('Y-m-d', strtotime($sale->created_at)) : date('Y-m-d');

            if ($dry) {
                $this->info("  [$saleId] (dry) NC BC01 motivo 01 -> ref $boleta ($refDate) total S/$total, venta interna {$sale->number} intacta");
                $ok++; continue;
            }

            $noteId = DB::transaction(function () use ($sale, $saleId, $companyId, $ruc, $boleta, $base, $igv, $total, $refDate) {
                $series = DB::table('document_series')->where('document_type', 'nota_credito')->where('series', 'BC01')
                    ->where(function ($q) use ($ruc) { $q->where('company_ruc', $ruc)->orWhereNull('company_ruc'); })
                    ->orderByRaw('case when terminal_code is null then 0 else 1 end desc')->lockForUpdate()->first();
                if (!$series) throw new \RuntimeException('No existe serie BC01 (nota_credito)');
                $corr = max(1, (int) $series->next_number);
                $padding = max(4, (int) ($series->padding ?? 6));
                $code = 'BC01-' . str_pad((string) $corr, $padding, '0', STR_PAD_LEFT);
                DB::table('document_series')->where('id', $series->id)->update(['next_number' => $corr + 1, 'last_issued_at' => now(), 'last_issued_number' => $code, 'updated_at' => now()]);

                $id = DB::table('sale_credit_notes')->insertGetId([
                    'origin_type' => 'pos_sale', 'sale_id' => $saleId, 'sale_invoice_id' => null, 'sale_order_id' => null,
                    'document_series_id' => $series->id, 'code' => $code, 'document_type' => 'nota_credito', 'series' => 'BC01', 'correlative' => $corr,
                    'company_ruc' => $ruc, 'terminal_code' => $sale->terminal_code ?? 'BOTICA-01', 'company_id' => $companyId,
                    'reason_code' => '01', 'reason' => 'Anulacion de la operacion (documento interno emitido a SUNAT como boleta por error de configuracion)',
                    'operation_type' => 'total', 'affects_stock' => false,
                    'customer_name' => $sale->customer_name ?: 'Cliente varios', 'customer_document' => $sale->customer_document,
                    'reference_document_number' => $boleta, 'reference_document_type' => 'boleta', 'reference_document_date' => $refDate,
                    'base' => $base, 'igv' => $igv, 'total' => $total, 'refund_amount' => 0, 'refund_status' => 'no_aplica',
                    'status' => 'emitida', 'sunat_status' => 'pendiente_envio', 'greenter_mode' => 'production',
                    'notes' => 'Correccion SUNAT del bug nota->boleta. Venta interna ' . $sale->number . ' se MANTIENE (no se repone stock).',
                    'created_at' => now(), 'updated_at' => now(),
                ]);

                $items = Schema::hasTable('sale_items') ? DB::table('sale_items')->where('sale_id', $saleId)->get() : collect();
                foreach ($items as $it) {
                    $lineTotal = round((float) $it->total, 2);
                    $lineBase = round($lineTotal / 1.18, 2);
                    DB::table('sale_credit_note_items')->insert([
                        'credit_note_id' => $id, 'sale_item_id' => $it->id ?? null, 'product_id' => $it->product_id ?? null, 'product_lot_id' => $it->product_lot_id ?? null,
                        'product_name' => $it->product_name ?? 'Item', 'lot' => $it->lot ?? null, 'sanitary_registry' => $it->sanitary_registry ?? null,
                        'qty' => (float) $it->qty, 'unit_price' => (float) $it->unit_price, 'base' => $lineBase, 'igv' => round($lineTotal - $lineBase, 2), 'total' => $lineTotal,
                        'created_at' => now(), 'updated_at' => now(),
                    ]);
                    // NO se repone stock: la venta interna se mantiene.
                }
                return $id;
            });

            $nc = DB::table('sale_credit_notes')->where('id', $noteId)->first();
            $this->info("  [$saleId] NC {$nc->code} creada (ref $boleta, S/{$nc->total}) -> enviando a SUNAT...");
            $r = $sunat->sendOne('credit_note', $noteId, ['id' => $companyId, 'company_id' => $companyId], ['mode' => $mode]);
            $st = $r['status'] ?? '?';
            $this->line('     SUNAT -> ' . $st . ' | ' . ($r['cdr'] ?? '') . ' | ' . substr((string) ($r['message'] ?? ''), 0, 90));
            $st === 'aceptado' ? $ok++ : $fail++;
        }

        $this->info("RESUMEN: aceptadas/ok=$ok  fallidas=$fail  omitidas=$skip");
        return $fail > 0 ? 2 : 0;
    }
}
