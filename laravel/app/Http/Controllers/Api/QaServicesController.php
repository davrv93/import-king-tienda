<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\ApiServiceSmoke;
use Illuminate\Http\Request;

/**
 * Dispara el consumo de TODOS los servicios de la API.
 *
 * Vive bajo `superadmin.key`: la clave maestra (X-SuperAdmin-Key) autoriza a
 * recorrer el catálogo entero apuntando a cualquier empresa. El panel dispara
 * lo mismo por otra puerta (`QaController@runServices`, rol admin y acotado a
 * su tenant) y lee el resultado sin clave.
 */
class QaServicesController extends Controller
{
    public function run(Request $request, ApiServiceSmoke $smoke)
    {
        $opciones = array_filter([
            'slug'        => $request->input('slug') ?: $request->query('slug'),
            'company_id'  => $request->input('company_id') ?: $request->query('company_id'),
            'solo'        => $request->input('solo') ?: $request->query('solo'),
            'limite'      => $request->input('limite') ?: $request->query('limite'),
            'presupuesto' => $request->input('presupuesto') ?: $request->query('presupuesto'),
            // Opcional: 'manual' o 'cron' para avisar al gerente. Ausente = sin
            // aviso (una corrida de diagnóstico no manda mensajes que nadie pidió).
            'avisar'      => $request->input('avisar') ?: $request->query('avisar'),
        ], fn ($v) => $v !== null && $v !== '');

        $reporte = $smoke->correr($opciones);

        return response()->json($reporte, ($reporte['ok'] ?? false) ? 200 : 422);
    }
}
