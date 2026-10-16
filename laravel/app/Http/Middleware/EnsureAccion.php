<?php

namespace App\Http\Middleware;

use App\Support\Permisos\Permisos;
use Closure;
use Illuminate\Http\Request;

/**
 * Middleware genérico de ACCIÓN (Fase 2 · Accesos por Rol).
 * Uso: ->middleware('puede:sales:export')
 *
 * Complementa (no reemplaza) a 'role:'. El juez es Permisos::puede — defaults
 * del contrato, y overrides SOLO si la empresa instaló «personalizar-roles».
 */
class EnsureAccion
{
    public function handle(Request $request, Closure $next, string ...$partes)
    {
        // Laravel parte los parámetros por comas; una acción 'sales:export'
        // llega entera en $partes[0], pero se re-une por si acaso.
        $accion = implode(',', $partes);

        $superficie = (string) $request->header('X-Superficie', '');

        if (! Permisos::puede($request->user(), $accion)) {
            Permisos::registrar($request->user(), $accion, 'rechazada', $request->path(), $superficie);
            return response()->json([
                'message' => 'No tiene permiso para esta acción.',
                'accion' => $accion,
            ], 403);
        }

        Permisos::registrar($request->user(), $accion, 'permitida', $request->path(), $superficie);
        return $next($request);
    }
}
