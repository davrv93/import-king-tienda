<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * PJG Farma v63 — Controlador de configuración de ticketeras
 *
 * Gestiona la configuración de impresoras térmicas por empresa/terminal.
 * También registra el log de impresiones para trazabilidad DIGEMID.
 */
class PrinterConfigController extends Controller
{
    /* ── GET /api/printer/config ── */
    public function show(Request $request)
    {
        $userId  = $this->userId($request);
        $company = $request->query('company_ruc');
        $terminal = $request->query('terminal_code');

        $q = DB::table('printer_configs')->where('activo', true);
        if ($userId)  $q->where('user_id', $userId);
        if ($company) $q->where('company_ruc', $company);
        if ($terminal) $q->where('terminal_code', $terminal);

        $cfg = $q->orderByDesc('id')->first();
        if (!$cfg) {
            return response()->json($this->defaults());
        }
        return response()->json($cfg);
    }

    /* ── PUT /api/printer/config ── */
    public function update(Request $request)
    {
        $request->validate([
            'printer_method' => 'sometimes|in:browser,serial,server',
            'baud_rate'      => 'sometimes|integer|in:9600,19200,38400,115200',
            'server_url'     => 'sometimes|nullable|url|max:255',
            'ancho_mm'       => 'sometimes|integer|in:58,72,80',
            'copias'         => 'sometimes|integer|min:1|max:3',
            'auto_print'     => 'sometimes|boolean',
        ]);

        $userId   = $this->userId($request);
        $company  = $request->input('company_ruc');
        $terminal = $request->input('terminal_code');

        $data = array_filter([
            'user_id'        => $userId,
            'company_ruc'    => $company,
            'terminal_code'  => $terminal,
            'printer_method' => $request->input('printer_method'),
            'baud_rate'      => $request->input('baud_rate'),
            'server_url'     => $request->input('server_url'),
            'ancho_mm'       => $request->input('ancho_mm'),
            'fuente_ticket'  => $request->input('fuente_ticket'),
            'copias'         => $request->input('copias'),
            'auto_print'     => $request->boolean('auto_print'),
            'pie_linea1'     => $request->input('pie_linea1'),
            'pie_linea2'     => $request->input('pie_linea2'),
            'pie_linea3'     => $request->input('pie_linea3'),
            'activo'         => true,
            'updated_at'     => now(),
        ], fn($v) => !is_null($v));

        // Upsert por usuario + empresa
        $existing = DB::table('printer_configs')
            ->where('user_id', $userId)
            ->where('company_ruc', $company)
            ->first();

        if ($existing) {
            DB::table('printer_configs')->where('id', $existing->id)->update($data);
            $id = $existing->id;
        } else {
            $data['created_at'] = now();
            $id = DB::table('printer_configs')->insertGetId($data);
        }

        return response()->json(DB::table('printer_configs')->where('id', $id)->first());
    }

    /**
     * POST /api/printer/log
     * Registra en BD que se imprimió un comprobante (trazabilidad DIGEMID).
     */
    public function logPrint(Request $request)
    {
        if (!Schema::hasTable('print_jobs')) {
            return response()->json(['logged' => false]);
        }
        $id = DB::table('print_jobs')->insertGetId([
            'sale_id'         => $request->input('sale_id'),
            'document_number' => $request->input('document_number'),
            'document_type'   => $request->input('document_type'),
            'printer_method'  => $request->input('printer_method', 'browser'),
            'status'          => $request->input('status', 'sent'),
            'error_message'   => $request->input('error_message'),
            'user_id'         => $this->userId($request),
            'terminal_code'   => $request->input('terminal_code'),
            'created_at'      => now(),
            'updated_at'      => now(),
        ]);
        return response()->json(['logged' => true, 'id' => $id], 201);
    }

    /**
     * GET /api/printer/logs
     * Historial de impresiones para auditoría.
     */
    public function logs(Request $request)
    {
        if (!Schema::hasTable('print_jobs')) {
            return response()->json([]);
        }
        $q = DB::table('print_jobs')->orderByDesc('id');
        if ($request->filled('sale_id'))    $q->where('sale_id', $request->query('sale_id'));
        if ($request->filled('date_from'))  $q->whereDate('created_at', '>=', $request->query('date_from'));
        if ($request->filled('date_to'))    $q->whereDate('created_at', '<=', $request->query('date_to'));
        return response()->json($q->limit(100)->get());
    }

    /**
     * GET /api/printer/test
     * Endpoint de diagnóstico para verificar que el backend responde.
     * El frontend puede llamarlo antes de enviar al servidor local.
     */
    public function test()
    {
        return response()->json([
            'status'      => 'ok',
            'message'     => 'Backend PJG Farma v63 listo para impresión.',
            'time'        => now()->toIso8601String(),
            'supported'   => ['browser', 'serial', 'server'],
        ]);
    }

    /* ── helpers ── */
    private function userId(Request $r)
    {
        return $r->user() ? ($r->user()->id ?? null) : null;
    }

    private function defaults(): array
    {
        return [
            'printer_method' => 'browser',
            'baud_rate'      => 9600,
            'server_url'     => 'http://localhost:9100/print',
            'ancho_mm'       => 80,
            'fuente_ticket'  => 'monospace',
            'copias'         => 1,
            'auto_print'     => true,
            'pie_linea1'     => 'Gracias por su compra. Conserve su comprobante.',
            'pie_linea2'     => 'Medicamentos con receta: úselos según indicación médica.',
            'pie_linea3'     => '',
        ];
    }
}
