<?php

namespace App\Console\Commands;

use App\Services\SunatGreenletService;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * Consulta VIVA a SUNAT si las NC existen. Reusa consultSunatStatus() pero
 * limpiando el cdr/sunat_status EN EL ARRAY (no en BD) para saltarse el atajo
 * "confirmado por CDR local" y forzar el getStatusCdr SOAP real.
 */
class SunatVerificarNc extends Command
{
    protected $signature = 'sunat:verificar-nc {--company=6} {--codes=} {--mode=production}';
    protected $description = 'Consulta VIVA a SUNAT (getStatusCdr) si las NC existen.';

    public function handle(SunatGreenletService $sunat): int
    {
        $companyId = (int) $this->option('company');
        $mode = (string) $this->option('mode');

        $q = DB::table('sale_credit_notes')->where('company_id', $companyId);
        if ($this->option('codes')) $q->whereIn('code', array_map('trim', explode(',', (string) $this->option('codes'))));
        else $q->where('reference_document_number', 'like', 'B001-1150%');
        $ncs = $q->orderBy('correlative')->get(['id', 'code', 'reference_document_number']);

        $config = $sunat->config(['id' => $companyId, 'company_id' => $companyId]);
        $config['mode'] = $mode;

        $refl = new \ReflectionClass($sunat);
        $getDoc = $refl->getMethod('getDocument'); $getDoc->setAccessible(true);
        $consult = $refl->getMethod('consultSunatStatus'); $consult->setAccessible(true);

        $this->info('Consulta VIVA a SUNAT ' . $mode . ' (RUC ' . ($config['ruc'] ?? '?') . '), ' . count($ncs) . ' NC:');
        $si = 0; $no = 0; $err = 0;
        foreach ($ncs as $nc) {
            try {
                $doc = $getDoc->invoke($sunat, 'credit_note', $nc->id);
                if (!$doc) { $this->error('  ' . $nc->code . ' -> no encontrada localmente'); $err++; continue; }
                // saltar el atajo: forzar consulta SOAP real
                $doc['cdr'] = null;
                $doc['sunat_status'] = 'pendiente_envio';
                $r = $consult->invoke($sunat, $doc, $config, $mode);
                $exists = $r['exists'] ?? null;
                $code = (string) ($r['code'] ?? '?');
                $op = (string) ($r['operation'] ?? '');
                $msg = trim((string) ($r['message'] ?? ''));
                if ($exists === true) { $si++; $mark = 'EXISTE'; }
                elseif ($exists === false) { $no++; $mark = 'NO EXISTE'; }
                else { $err++; $mark = 'INDETERM.'; }
                $this->line(sprintf('  %-14s (ref %s) -> %-10s code=%s | %s', $nc->code, $nc->reference_document_number, $mark, $code, substr($msg, 0, 60)));
                if ($exists === null) $this->line('       RAW: ' . substr(json_encode($r, JSON_UNESCAPED_UNICODE), 0, 400));
            } catch (\Throwable $e) {
                $err++;
                $this->error('  ' . $nc->code . ' -> ' . substr($e->getMessage(), 0, 120));
            }
        }
        $this->info("RESUMEN: existen=$si  no_existen=$no  indeterm/error=$err  (via consulta SOAP viva)");
        return 0;
    }
}
