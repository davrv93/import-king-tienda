<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use App\Services\SunatGreenletService;

/**
 * selectech:regenerar-xml — Regenera y FIRMA localmente (Greenter) el XML de los
 * comprobantes que no tienen XML archivado (boletas/facturas cuyo CPE Selectech
 * ya no conserva). NO envía nada a SUNAT: solo firma y archiva en MinIO.
 *
 * El XML resultante es un CPE válido y firmado con el certificado de la empresa;
 * no es byte-idéntico al original, pero sirve para archivo.
 *
 *   php artisan selectech:regenerar-xml --company=1 --type=boleta
 *   php artisan selectech:regenerar-xml --company=1 --type=all --limit=100
 */
class SelectechRegenerarXml extends Command
{
    protected $signature = 'selectech:regenerar-xml
        {--company=1 : company_id}
        {--type=all : boleta | factura | all}
        {--limit=0 : máximo a procesar (0 = todos)}
        {--mode=beta : modo de firma (beta; no se envía a SUNAT)}';

    protected $description = 'Regenera y firma localmente el XML de comprobantes sin XML (sin enviar a SUNAT)';

    public function handle(): int
    {
        $companyId = (int) $this->option('company');
        $mode = $this->option('mode');
        $type = $this->option('type');
        $svc = app(SunatGreenletService::class);

        // Solo boletas y facturas son CPE SUNAT con XML firmado. Las notas de
        // venta (TICKETs internos) NO tienen XML — se excluyen siempre.
        $q = DB::table('sales')->where('company_id', $companyId)->whereNull('xml_path')
            ->whereIn('document_type', ['boleta', 'factura']);
        if (in_array($type, ['boleta', 'factura'], true)) $q->where('document_type', $type);
        $q->orderBy('document_type')->orderBy('correlative');
        if ((int) $this->option('limit') > 0) $q->limit((int) $this->option('limit'));
        $sales = $q->get(['id', 'number', 'document_type']);

        $total = $sales->count();
        if ($total === 0) { $this->info('No hay comprobantes sin XML para regenerar.'); return 0; }
        $this->info("Regenerando XML de {$total} comprobante(s) (firma local, sin enviar a SUNAT)…");

        $bar = $this->output->createProgressBar($total);
        $ok = 0; $fail = 0; $errs = [];
        foreach ($sales as $s) {
            // Una venta (boleta/factura) SIEMPRE es un UBL <Invoice>. Si por
            // alguna razón sale otra cosa (p.ej. <CreditNote>), se reintenta una
            // vez y si sigue mal se descarta, para no archivar un XML equivocado.
            $xml = null;
            for ($try = 0; $try < 2; $try++) {
                $r = $svc->generateSignedXml('pos_sale', $s->id, ['company_id' => $companyId, 'mode' => $mode]);
                $cand = ($r['ok'] ?? false) ? ($r['xml'] ?? '') : '';
                if ($cand !== '' && preg_match('/<Invoice[ >]/', $cand)) { $xml = $cand; break; }
            }
            if ($xml !== null) {
                $key = "sunat-xml/{$companyId}/{$s->number}.xml";
                try {
                    Storage::disk('s3')->put($key, $xml);
                    DB::table('sales')->where('id', $s->id)->update(['xml_path' => $key, 'updated_at' => now()]);
                    $ok++;
                } catch (\Throwable $e) { $fail++; $errs[$s->number] = $e->getMessage(); }
            } else {
                $fail++;
                if (count($errs) < 15) $errs[$s->number] = $r['message'] ?? 'XML inválido (no es Invoice)';
            }
            $bar->advance();
        }
        $bar->finish();
        $this->newLine(2);
        $this->info("Regenerados: {$ok} · Fallidos: {$fail}");
        if ($errs) {
            $this->warn('Ejemplos de fallos:');
            foreach (array_slice($errs, 0, 15, true) as $num => $msg) $this->line("  {$num}: " . substr($msg, 0, 90));
        }
        return 0;
    }
}
