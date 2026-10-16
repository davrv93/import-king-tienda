<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\RAGService;
use App\Support\ProductoVigente;
use Illuminate\Http\Request;

class RAGController extends Controller
{
    protected $ragService;

    public function __construct(RAGService $ragService)
    {
        $this->ragService = $ragService;
    }

    /**
     * POST /api/rag/consult
     * Procesa una consulta usando RAG con fallback
     */
    public function consult(Request $request)
    {
        try {
            $validated = $request->validate([
                'query' => 'required|string|max:1000',
                'patient_data' => 'nullable|array',
                'context' => 'nullable|string'
            ]);

            $companyId = (app()->bound('tenant') ? app('tenant')->id : null) ?? abort(403, 'Tenant no resuelto.');

            // Procesar consulta con RAG
            $result = $this->ragService->processConsultation(
                $validated['query'],
                $companyId
            );

            return response()->json($result);
        } catch (\Exception $e) {
            return response()->json([
                'success' => false,
                'response' => 'Error procesando consulta',
                'error' => $e->getMessage()
            ], 500);
        }
    }

    /**
     * GET /api/rag/medicines?q=search_term
     * Buscar medicamentos con stock
     */
    public function searchMedicines(Request $request)
    {
        try {
            $query = $request->input('q');
            if (!$query || strlen($query) < 2) {
                return response()->json(['medicines' => []]);
            }

            $companyId = (app()->bound('tenant') ? app('tenant')->id : null) ?? abort(403, 'Tenant no resuelto.');

            $medicines = \DB::table('products')
                ->where('company_id', $companyId)
                ->whereRaw(ProductoVigente::sql('products'))   // dados de baja no se sugieren
                ->where(function($q) use ($query) {
                    $q->where('name', 'ILIKE', "%$query%")
                      ->orWhere('generic_name', 'ILIKE', "%$query%")
                      ->orWhere('active_ingredient', 'ILIKE', "%$query%");
                })
                ->select(['id', 'name', 'stock', 'price', 'presentation', 'generic_name'])
                ->where('stock', '>', 0)
                ->limit(10)
                ->get();

            return response()->json(['medicines' => $medicines]);
        } catch (\Exception $e) {
            return response()->json(['error' => $e->getMessage()], 500);
        }
    }

    /**
     * POST /api/rag/send-to-pos
     * Enviar productos al POS
     */
    public function sendToPos(Request $request)
    {
        try {
            $validated = $request->validate([
                'product_ids' => 'required|array',
                'product_ids.*' => 'integer|exists:products,id'
            ]);

            $companyId = (app()->bound('tenant') ? app('tenant')->id : null) ?? abort(403, 'Tenant no resuelto.');

            $products = \DB::table('products')
                ->where('company_id', $companyId)
                ->whereRaw(ProductoVigente::sql('products'))   // el chatbot no manda bajas al POS
                ->whereIn('id', $validated['product_ids'])
                ->select(['id', 'name', 'stock', 'price'])
                ->get();

            return response()->json([
                'success' => true,
                'products' => $products,
                'message' => 'Productos enviados al POS'
            ]);
        } catch (\Exception $e) {
            return response()->json([
                'success' => false,
                'error' => $e->getMessage()
            ], 500);
        }
    }
}
