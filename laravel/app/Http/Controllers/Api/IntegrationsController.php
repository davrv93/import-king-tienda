<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\GlobalSetting;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;

/**
 * Administración de integraciones externas configurables desde la UI.
 *
 * Por ahora: Decolecta (RUC SUNAT / DNI RENIEC). La API key es un setting
 * GLOBAL de plataforma (una sola cuenta Decolecta para todas las empresas),
 * guardado en `system_settings` con clave `decolecta.api_key`.
 *
 * Rutas bajo ['oauth','tenant'] + role:admin. La key NUNCA se devuelve en
 * claro: solo enmascarada.
 */
class IntegrationsController extends Controller
{
    private const KEY = 'decolecta.api_key';

    /** GET /api/integrations/decolecta — estado (sin exponer la key). */
    public function showDecolecta(Request $request)
    {
        $db  = trim((string) (GlobalSetting::get(self::KEY) ?: ''));
        $env = trim((string) env('DECOLECTA_API_KEY', ''));
        $effective = $db !== '' ? $db : $env;

        return response()->json([
            'ok'         => true,
            'configured' => $effective !== '',
            'masked'     => $effective !== '' ? $this->mask($effective) : null,
            'source'     => $db !== '' ? 'db' : ($env !== '' ? 'env' : 'none'),
        ]);
    }

    /** PUT /api/integrations/decolecta — guarda/limpia la key. */
    public function updateDecolecta(Request $request)
    {
        $data = $request->validate([
            'api_key' => 'nullable|string|max:200',
        ]);
        $key = trim((string) ($data['api_key'] ?? ''));

        // Vacío = quitar el override de BD (se vuelve a env si existe).
        GlobalSetting::set(self::KEY, $key !== '' ? $key : null);

        $env = trim((string) env('DECOLECTA_API_KEY', ''));
        $effective = $key !== '' ? $key : $env;

        return response()->json([
            'ok'         => true,
            'configured' => $effective !== '',
            'masked'     => $effective !== '' ? $this->mask($effective) : null,
            'source'     => $key !== '' ? 'db' : ($env !== '' ? 'env' : 'none'),
            'message'    => $key !== '' ? 'API key guardada.' : 'API key eliminada.',
        ]);
    }

    /** POST /api/integrations/decolecta/test — prueba la conexión (consume 1 crédito). */
    public function testDecolecta(Request $request)
    {
        $db  = trim((string) (GlobalSetting::get(self::KEY) ?: ''));
        $key = $db !== '' ? $db : trim((string) env('DECOLECTA_API_KEY', ''));
        if ($key === '') {
            return response()->json(['ok' => false, 'error' => 'No hay API key configurada.'], 422);
        }

        try {
            $r = Http::timeout(12)->withToken($key)->acceptJson()
                ->get('https://api.decolecta.com/v1/sunat/ruc', ['numero' => '20131312955']);

            if ($r->successful()) {
                return response()->json(['ok' => true, 'message' => 'Conexión correcta con Decolecta.']);
            }
            if (in_array($r->status(), [401, 403], true)) {
                return response()->json(['ok' => false, 'error' => 'La API key fue rechazada (' . $r->status() . ').']);
            }
            return response()->json(['ok' => false, 'error' => 'Decolecta respondió ' . $r->status() . '.']);
        } catch (\Throwable $e) {
            return response()->json(['ok' => false, 'error' => 'No se pudo conectar con Decolecta.']);
        }
    }

    private function mask(string $key): string
    {
        $key = trim($key);
        if ($key === '') {
            return '';
        }
        if (strlen($key) <= 10) {
            return str_repeat('•', strlen($key));
        }
        return substr($key, 0, 6) . str_repeat('•', 6) . substr($key, -4);
    }
}
