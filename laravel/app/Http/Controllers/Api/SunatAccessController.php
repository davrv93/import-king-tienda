<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;

class SunatAccessController extends Controller
{
    public function verify(Request $request)
    {
        $request->validate([
            'master_key' => 'required|string|min:4',
        ]);

        $expectedKey = trim((string) env('SUNAT_MASTER_KEY', ''));
        if ($expectedKey === '') {
            return response()->json([
                'message' => 'La clave maestra SUNAT no está configurada en el servidor.',
            ], 503);
        }

        $provided = (string) $request->input('master_key', '');
        if (!hash_equals($expectedKey, $provided)) {
            return response()->json([
                'message' => 'Clave maestra incorrecta.',
            ], 403);
        }

        $token = hash_hmac('sha256', $expectedKey, (string) config('app.key', 'eule-sunat'));

        return response()->json([
            'ok' => true,
            'token' => $token,
            'message' => 'Acceso SUNAT autorizado.',
        ]);
    }
}
