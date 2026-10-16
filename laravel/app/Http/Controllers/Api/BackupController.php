<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\BackupService;
use App\Support\SuperAdminAuth;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

/**
 * Gestor de copias de seguridad — accesible solo con X-SuperAdmin-Key (o
 * ?key=), igual que el resto de /api/superadmin/*. Cada backend (farmacia o
 * market) respalda únicamente su propia base de datos.
 */
class BackupController extends Controller
{
    private function checkAuth(Request $request): bool
    {
        $key = $request->header('X-SuperAdmin-Key') ?? $request->query('key');
        return SuperAdminAuth::check($key);
    }

    private function unauthorized()
    {
        return response()->json(['message' => 'No autorizado.'], 401);
    }

    public function index(Request $request, BackupService $backups)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        return response()->json([
            'ok' => true,
            'env' => config('app.env'),
            'database' => config('database.connections.' . config('database.default') . '.database'),
            'status' => $backups->status(),
            'items' => $backups->list(),
        ]);
    }

    public function run(Request $request, BackupService $backups)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        try {
            $result = $backups->run();
            return response()->json(['ok' => true, 'backup' => $result]);
        } catch (\Throwable $e) {
            Log::error('Backup manual falló: ' . $e->getMessage());
            return response()->json(['ok' => false, 'message' => 'No se pudo generar el backup: ' . $e->getMessage()], 500);
        }
    }

    public function download(Request $request, string $file, BackupService $backups)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        $path = $backups->safePath($file);
        if (! $path) return response()->json(['message' => 'Archivo inválido.'], 422);

        return response()->download($path);
    }

    public function destroy(Request $request, string $file, BackupService $backups)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        if (! $backups->delete($file)) {
            return response()->json(['message' => 'No se pudo eliminar el backup.'], 422);
        }
        return response()->json(['ok' => true]);
    }
}
