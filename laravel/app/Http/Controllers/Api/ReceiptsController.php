<?php

namespace App\Http\Controllers\Api;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;

class ReceiptsController
{
    /**
     * Listar recetas con paginación, filtros e indicadores
     * GET /api/receipts/list?page=1&per_page=20&start_date=2026-06-01&end_date=2026-06-30&search=query
     */
    public function listReceipts(Request $request)
    {
        try {
            $companyId = (app()->has('tenant') && app('tenant')) ? (app('tenant')->id ?? null) : null;
            if ($companyId === null) {
                abort(403, 'Tenant no resuelto.');
            }

            $page = (int)($request->query('page', 1));
            $perPage = (int)($request->query('per_page', 20));
            $startDate = $request->query('start_date');
            $endDate = $request->query('end_date');
            $search = $request->query('search', '');

            // Query base
            $query = DB::table('receipts')
                ->where('company_id', $companyId);

            // Filtro por período
            if ($startDate) {
                $query->whereDate('created_at', '>=', $startDate);
            }
            if ($endDate) {
                $query->whereDate('created_at', '<=', $endDate);
            }

            // Búsqueda semántica
            if ($search) {
                $query->where(function ($q) use ($search) {
                    $q->where('sale_number', 'ilike', "%{$search}%")
                      ->orWhere('customer_name', 'ilike', "%{$search}%")
                      ->orWhere('patient_name', 'ilike', "%{$search}%");
                });
            }

            // Contar total antes de paginar
            $total = $query->count();

            // Obtener registros paginados
            $receipts = $query
                ->orderBy('created_at', 'desc')
                ->offset(($page - 1) * $perPage)
                ->limit($perPage)
                ->get()
                ->map(function ($receipt) {
                    $minioUrl = null;
                    if (!empty($receipt->file_path)) {
                        try {
                            $minioUrl = Storage::disk('s3')->url($receipt->file_path);
                        } catch (\Exception $e) {
                            // Silently fail
                        }
                    }

                    return [
                        'id' => $receipt->id,
                        'sale_number' => $receipt->sale_number,
                        'customer_name' => $receipt->customer_name,
                        'patient_name' => $receipt->patient_name,
                        'medicines_count' => (int)($receipt->medicines_count ?? 0),
                        'file_path' => $receipt->file_path,
                        'minio_url' => $minioUrl,
                        'created_at' => $receipt->created_at,
                    ];
                });

            // Calcular indicadores
            $statsQuery = DB::table('receipts')
                ->where('company_id', $companyId);

            if ($startDate) {
                $statsQuery->whereDate('created_at', '>=', $startDate);
            }
            if ($endDate) {
                $statsQuery->whereDate('created_at', '<=', $endDate);
            }

            $indicators = [
                'total_receipts' => $statsQuery->count(),
                'total_medicines' => (int)($statsQuery->sum('medicines_count') ?? 0),
                'avg_medicines_per_receipt' => round(
                    (int)($statsQuery->sum('medicines_count') ?? 0) / max($statsQuery->count(), 1),
                    2
                ),
            ];

            return response()->json([
                'ok' => true,
                'receipts' => $receipts->toArray(),
                'pagination' => [
                    'total' => $total,
                    'page' => $page,
                    'per_page' => $perPage,
                    'total_pages' => ceil($total / $perPage),
                ],
                'indicators' => $indicators,
            ]);
        } catch (\Exception $e) {
            return response()->json([
                'ok' => false,
                'error' => $e->getMessage(),
            ], 500);
        }
    }

    /**
     * Exportar recetas a Excel
     * GET /api/receipts/export?format=xlsx&start_date=2026-06-01&end_date=2026-06-30
     */
    public function export(Request $request)
    {
        try {
            $companyId = (app()->has('tenant') && app('tenant')) ? (app('tenant')->id ?? null) : null;
            if ($companyId === null) {
                abort(403, 'Tenant no resuelto.');
            }

            $format = $request->query('format', 'xlsx');
            $startDate = $request->query('start_date');
            $endDate = $request->query('end_date');

            $query = DB::table('receipts')
                ->where('company_id', $companyId);

            if ($startDate) {
                $query->whereDate('created_at', '>=', $startDate);
            }
            if ($endDate) {
                $query->whereDate('created_at', '<=', $endDate);
            }

            $receipts = $query->orderBy('created_at', 'desc')->get();

            if ($format === 'csv') {
                return $this->exportCsv($receipts);
            } else {
                return $this->exportExcel($receipts);
            }
        } catch (\Exception $e) {
            return response()->json([
                'ok' => false,
                'error' => $e->getMessage(),
            ], 500);
        }
    }

    /**
     * Servir el archivo de la receta a través del backend.
     * GET /api/receipts/{id}/file
     *
     * MinIO no es alcanzable desde el navegador (solo puertos 127.0.0.1 del
     * EC2), así que Storage::url() genera https://minio:9000/... que da
     * ERR_NAME_NOT_RESOLVED. El backend sí llega por la red docker: aquí se
     * lee el objeto y se responde inline, con el tenant como filtro.
     */
    public function fileDownload($id)
    {
        $companyId = (app()->has('tenant') && app('tenant')) ? (app('tenant')->id ?? null) : null;
        if ($companyId === null) {
            abort(403, 'Tenant no resuelto.');
        }
        $receipt = DB::table('receipts')
            ->where('company_id', $companyId)
            ->where('id', (int) $id)
            ->first();
        if (! $receipt || empty($receipt->file_path)) {
            abort(404, 'Receta sin archivo adjunto.');
        }
        $name = basename($receipt->file_path);
        $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
        $mimes = ['jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp', 'gif' => 'image/gif', 'pdf' => 'application/pdf'];
        $mime = $mimes[$ext] ?? 'application/octet-stream';
        // uploadAttachment guarda en s3 con fallback a local: probar ambos.
        foreach (['s3', 'local'] as $disk) {
            try {
                if (Storage::disk($disk)->exists($receipt->file_path)) {
                    return response(Storage::disk($disk)->get($receipt->file_path), 200, [
                        'Content-Type' => $mime,
                        'Content-Disposition' => 'inline; filename="' . $name . '"',
                        'Cache-Control' => 'private, max-age=300',
                    ]);
                }
            } catch (\Throwable $e) {
                // disco no disponible: probar el siguiente
            }
        }
        abort(404, 'Archivo no encontrado en el almacenamiento.');
    }

    private function exportCsv($receipts)
    {
        $csv = "Comprobante,Cliente,Paciente,Cantidad de Medicinas,Fecha\n";
        foreach ($receipts as $receipt) {
            $csv .= sprintf(
                "%s,\"%s\",\"%s\",%d,%s\n",
                $receipt->sale_number,
                $receipt->customer_name,
                $receipt->patient_name ?? '',
                $receipt->medicines_count ?? 0,
                \Carbon\Carbon::parse($receipt->created_at)->format('Y-m-d H:i:s')
            );
        }

        return response()->streamDownload(
            function () use ($csv) {
                echo $csv;
            },
            'recetas_' . now()->format('Ymd_His') . '.csv',
            ['Content-Type' => 'text/csv']
        );
    }

    private function exportExcel($receipts)
    {
        // Para Excel necesitamos una librería. Por ahora retornamos CSV.
        // Si quieres soporte completo de Excel, instala: composer require maatwebsite/excel
        return $this->exportCsv($receipts);
    }

    /**
     * Guardar una receta
     * POST /api/receipts
     */
    public function store(Request $request)
    {
        try {
            $companyId = (app()->has('tenant') && app('tenant')) ? (app('tenant')->id ?? null) : null;
            if ($companyId === null) {
                abort(403, 'Tenant no resuelto.');
            }

            $data = [
                'company_id' => $companyId,
                'sale_number' => $request->input('sale_number'),
                'customer_name' => $request->input('customer_name'),
                'patient_name' => $request->input('patient_name'),
                'medicines_count' => count($request->input('medicines', [])),
                'file_path' => $request->input('file_path'),
                'created_at' => now(),
                'updated_at' => now(),
            ];

            $id = DB::table('receipts')->insertGetId($data);

            return response()->json([
                'ok' => true,
                'id' => $id,
                'message' => 'Receta guardada correctamente',
            ], 201);
        } catch (\Exception $e) {
            return response()->json([
                'ok' => false,
                'error' => $e->getMessage(),
            ], 500);
        }
    }
}
