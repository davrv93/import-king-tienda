<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * Preview PÚBLICO (sin login) de la Inteligencia de Precios.
 *
 * Sirve para mostrarle a un cliente la sección REAL con datos REALES, sin que
 * tenga que entrar con usuario. Reutiliza la lógica de MarketPricesController;
 * no reimplementa nada.
 *
 * BLINDAJE (importante):
 *  · Solo funciona si existe PREVIEW_COMPANY_ID en el entorno. Se define SOLO en
 *    staging. En producción la variable no está → todo responde 404. Así este
 *    preview jamás expone los datos de una botica en producción.
 *  · Fuerza la empresa a esa ID; no confía en el tenant del dominio ni en nada
 *    que mande el cliente.
 *  · Solo GET / solo lectura. Marcar competencia queda del lado del navegador.
 */
class MarketPreviewController extends Controller
{
    /** La empresa que se muestra en el preview, o null si está deshabilitado. */
    private function previewCompanyId(): ?int
    {
        $id = (int) env('PREVIEW_COMPANY_ID', 0);
        return $id > 0 ? $id : null;
    }

    /**
     * Prepara el tenant forzado y devuelve una instancia del controlador real.
     * Aborta con 404 si el preview no está habilitado en este entorno.
     */
    private function real(): MarketPricesController
    {
        $cid = $this->previewCompanyId();
        if (! $cid) abort(404);

        $company = DB::table('companies')->where('id', $cid)->first();
        if (! $company) abort(404);
        app()->instance('tenant', $company);

        return app(MarketPricesController::class);
    }

    public function nearby(Request $request)        { return $this->real()->nearby($request); }
    public function nearbyInsight(Request $request) { return $this->real()->nearbyInsight($request); }
    public function byDistrict(Request $request)     { return $this->real()->byDistrict($request); }
    public function versus(Request $request)         { return $this->real()->versus($request); }
    public function boticasList(Request $request)    { return $this->real()->boticasList($request); }
}
