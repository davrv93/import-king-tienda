<?php

namespace App\Http\Controllers\Api;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class DebugController
{
    /**
     * Verificar datos de la empresa actual en BD
     * GET /api/debug/company/{id}
     */
    public function getCompanyFromDb(Request $request, $id)
    {
        $row = DB::table('companies')->where('id', $id)->first();
        
        if (!$row) {
            return response()->json(['error' => 'Compañía no encontrada'], 404);
        }

        return response()->json([
            'ok' => true,
            'id' => $row->id,
            'ruc' => $row->ruc,
            'razon_social' => $row->razon_social,
            'nombre_comercial' => $row->nombre_comercial,
            'direccion' => $row->direccion,
            'serie_boleta' => $row->serie_boleta,
            'serie_factura' => $row->serie_factura,
            'mascot' => $row->mascot,
            'created_at' => $row->created_at,
            'updated_at' => $row->updated_at,
        ]);
    }

    /**
     * Listar todas las empresas en BD
     * GET /api/debug/companies
     */
    public function listAllCompanies(Request $request)
    {
        $rows = DB::table('companies')->get();
        
        return response()->json([
            'ok' => true,
            'total' => count($rows),
            'companies' => $rows->map(fn($r) => [
                'id' => $r->id,
                'ruc' => $r->ruc,
                'razon_social' => $r->razon_social,
                'nombre_comercial' => $r->nombre_comercial,
                'updated_at' => $r->updated_at,
            ])->toArray(),
        ]);
    }
}
