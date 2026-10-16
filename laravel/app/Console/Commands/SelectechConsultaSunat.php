<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use App\Services\SunatGreenletService;

/**
 * selectech:consulta-sunat — Consulta SOLO LECTURA a SUNAT (getStatusCdr) para
 * recuperar el CDR y confirmar existencia de comprobantes que no tienen XML.
 *
 * NO emite ni reenvía nada: solo consulta. Por defecto usa una muestra de
 * facturas sin XML; se puede pasar --ids=.  --save guarda el CDR recuperado en
 * MinIO (sunat-cdr/{company}/R-{number}.xml) y en sales.cdr.
 *
 *   php artisan selectech:consulta-sunat --company=1 --mode=production --limit=5
 *   php artisan selectech:consulta-sunat --ids=5230,5320 --mode=production --save
 */
class SelectechConsultaSunat extends Command
{
    protected $signature = 'selectech:consulta-sunat
        {--company=1 : company_id}
        {--mode=production : beta|production (los comprobantes reales están en production)}
        {--source=pos_sale : pos_sale (facturas/boletas) | credit_note (notas de crédito)}
        {--ids= : lista de ids separadas por coma (opcional)}
        {--limit=5 : cuántos docs sin CDR consultar si no se pasan --ids}
        {--save : si SUNAT devuelve CDR, guardarlo en MinIO y en la tabla}';

    protected $description = 'Consulta getStatusCdr en SUNAT (solo lectura) para docs sin CDR';

    public function handle(): int
    {
        $companyId = (int) $this->option('company');
        $mode = $this->option('mode');
        $source = $this->option('source');
        $table = $source === 'credit_note' ? 'sale_credit_notes' : 'sales';
        $svc = app(SunatGreenletService::class);

        if ($this->option('ids')) {
            $ids = array_filter(array_map('trim', explode(',', $this->option('ids'))));
        } elseif ($source === 'credit_note') {
            $ids = DB::table('sale_credit_notes')->where('company_id', $companyId)
                ->whereNull('cdr')->orderBy('correlative')->limit((int) $this->option('limit'))->pluck('id')->all();
        } else {
            $ids = DB::table('sales')->where('company_id', $companyId)
                ->where('document_type', 'factura')->whereNull('cdr')
                ->orderBy('correlative')->limit((int) $this->option('limit'))->pluck('id')->all();
        }

        if (!$ids) { $this->warn('No hay documentos para consultar.'); return 0; }
        $this->info("Consultando " . count($ids) . " documento(s) en SUNAT ($mode) — solo lectura…");

        $rows = [];
        foreach ($ids as $id) {
            $r = $svc->verifyExistsInSunat($source, $id, ['company_id' => $companyId, 'mode' => $mode]);
            $num = $r['document']['document_number'] ?? $id;
            $exists = array_key_exists('exists', $r) ? var_export($r['exists'], true) : '?';

            // El CDR viene como ZIP en base64 (getStatusCdr). Se decodifica y se
            // extrae el R-*.xml (ApplicationResponse) para archivarlo.
            $cdrXml = $this->extraerCdrXml($r['cdr_zip_base64'] ?? null);
            $cdrLen = $cdrXml ? strlen($cdrXml) : 0;

            if ($this->option('save') && $cdrLen > 0) {
                $number = $r['document']['document_number'] ?? '';
                if ($number) {
                    $key = "sunat-cdr/{$companyId}/R-{$number}.xml";
                    try {
                        Storage::disk('s3')->put($key, $cdrXml);
                        DB::table($table)->where('id', $id)->update(['cdr' => $key, 'sunat_status' => 'aceptado', 'updated_at' => now()]);
                    } catch (\Throwable $e) {}
                }
            }

            $rows[] = [
                $num,
                ($r['ok'] ?? false) ? 'ok' : 'no',
                $exists,
                (string) ($r['code'] ?? '-'),
                (string) ($r['http_code'] ?? '-'),
                $cdrLen > 0 ? "SÍ ({$cdrLen}b)" : 'no',
                substr(preg_replace('/\s+/', ' ', (string) ($r['message'] ?? '')), 0, 60),
            ];
        }

        $this->table(['Documento', 'ok', 'existe', 'code', 'http', 'CDR', 'mensaje'], $rows);
        $this->line('Recordatorio: getStatusCdr recupera el CDR (respuesta SUNAT), no el XML firmado original.');
        return 0;
    }

    /**
     * El getStatusCdr devuelve el CDR como ZIP en base64. Adentro está el
     * R-{doc}.xml (ApplicationResponse). Se decodifica y se extrae ese XML.
     */
    private function extraerCdrXml(?string $b64): ?string
    {
        if (!$b64) return null;
        $zipBytes = base64_decode($b64, true);
        if ($zipBytes === false || $zipBytes === '') return null;

        $tmp = tempnam(sys_get_temp_dir(), 'cdr_');
        file_put_contents($tmp, $zipBytes);
        $xml = null;
        $zip = new \ZipArchive();
        if ($zip->open($tmp) === true) {
            for ($i = 0; $i < $zip->numFiles; $i++) {
                $name = $zip->getNameIndex($i);
                if (stripos($name, '.xml') !== false) { $xml = $zip->getFromIndex($i) ?: null; break; }
            }
            $zip->close();
        }
        @unlink($tmp);
        return $xml;
    }
}
