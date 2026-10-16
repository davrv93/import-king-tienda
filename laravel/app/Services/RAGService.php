<?php
namespace App\Services;

use App\Support\ProductoVigente;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Cache;

class RAGService
{
    private $geminiApiKey;
    private $geminiModel = 'gemini-2.0-flash';
    private $duckdbPath;

    public function __construct()
    {
        $this->geminiApiKey = env('GEMINI_API_KEY');
        $this->duckdbPath = env('DUCKDB_PATH', storage_path('duckdb.db'));
    }

    /**
     * Flujo Principal RAG:
     * Paso A: Consulta del usuario
     * Paso B: Buscar en DuckDB datos relevantes
     * Paso C: Enviar a Gemini con contexto
     * Paso D: Respuesta natural de Gemini
     */
    public function processConsultation($query, $companyId = null)
    {
        try {
            // Paso B: Buscar en DuckDB
            $context = $this->searchContext($query, $companyId);

            // Paso C: Llamar a Gemini con contexto
            $response = $this->callGemini($query, $context);

            // Paso D: Extraer respuesta y productos
            return [
                'success' => true,
                'response' => $response['text'],
                'products' => $response['products'] ?? [],
                'source' => 'gemini',
                'context_used' => $context
            ];
        } catch (\Exception $e) {
            // Flujo de Contingencia: Fallback al dispatcher local
            return $this->fallbackToLocalDispatcher($query);
        }
    }

    /**
     * Paso B: Buscar datos relevantes en DuckDB
     */
    private function searchContext($query, $companyId = null)
    {
        $context = [];

        try {
            // Normalizar query
            $searchTerms = $this->extractKeywords($query);

            // 1. Buscar síntomas similares
            $symptoms = $this->searchSymptoms($searchTerms, $companyId);
            if ($symptoms) {
                $context['symptoms'] = $symptoms;
            }

            // 2. Buscar medicamentos relevantes
            $medicines = $this->searchMedicines($searchTerms, $companyId);
            if ($medicines) {
                $context['medicines'] = $medicines;
            }

            // 3. Buscar protocolos/condiciones
            $protocols = $this->searchProtocols($searchTerms, $companyId);
            if ($protocols) {
                $context['protocols'] = $protocols;
            }

            // 4. Buscar contraindicaciones
            $contraindications = $this->searchContraindications($searchTerms);
            if ($contraindications) {
                $context['contraindications'] = $contraindications;
            }

            return $context;
        } catch (\Exception $e) {
            return [];
        }
    }

    /**
     * Extraer palabras clave de la consulta
     */
    private function extractKeywords($query)
    {
        $normalized = preg_replace('/[^a-záéíóú\s]/i', '', $query);
        $words = explode(' ', strtolower(trim($normalized)));
        return array_filter(array_map('trim', $words), fn($w) => strlen($w) > 3);
    }

    /**
     * Buscar síntomas en DuckDB
     */
    private function searchSymptoms($keywords, $companyId = null)
    {
        try {
            $query = "
                SELECT DISTINCT
                    symptom_id,
                    symptom_name,
                    related_conditions,
                    severity
                FROM symptoms
                WHERE ";

            $whereClauses = array_map(fn($kw) => "symptom_name ILIKE '%$kw%'", $keywords);
            $query .= implode(" OR ", $whereClauses);
            $query .= " LIMIT 5";

            // Ejecutar en DuckDB
            $results = $this->executeDuckDB($query);
            return $results ?: null;
        } catch (\Exception $e) {
            return null;
        }
    }

    /**
     * Buscar medicamentos en DuckDB + stock en MySQL
     */
    private function searchMedicines($keywords, $companyId = null)
    {
        try {
            // Buscar en DuckDB
            $duckQuery = "
                SELECT DISTINCT
                    medicine_id,
                    medicine_name,
                    active_ingredient,
                    presentation,
                    indications,
                    contraindications,
                    dosage
                FROM medicines
                WHERE ";

            $whereClauses = array_map(fn($kw) => "medicine_name ILIKE '%$kw%' OR active_ingredient ILIKE '%$kw%'", $keywords);
            $duckQuery .= implode(" OR ", $whereClauses);
            $duckQuery .= " LIMIT 10";

            $medicinesFromDuck = $this->executeDuckDB($duckQuery);

            // Enriquecer con datos de stock de MySQL
            if ($medicinesFromDuck) {
                foreach ($medicinesFromDuck as &$medicine) {
                    $stock = DB::table('products')
                        ->where('company_id', $companyId ?? 1)
                        ->whereRaw(ProductoVigente::sql('products'))
                        ->where(function($q) use ($medicine) {
                            $q->where('name', 'ILIKE', '%' . $medicine['medicine_name'] . '%')
                              ->orWhere('generic_name', 'ILIKE', '%' . $medicine['active_ingredient'] . '%');
                        })
                        ->select(['id', 'name', 'stock', 'min_stock', 'price', 'presentation'])
                        ->first();

                    if ($stock) {
                        $medicine['product_id'] = $stock->id;
                        $medicine['stock_available'] = $stock->stock;
                        $medicine['in_stock'] = $stock->stock > 0;
                        $medicine['price'] = $stock->price;
                    }
                }
            }

            return $medicinesFromDuck ?: null;
        } catch (\Exception $e) {
            return null;
        }
    }

    /**
     * Buscar protocolos/guías clínicas
     */
    private function searchProtocols($keywords, $companyId = null)
    {
        try {
            $query = "
                SELECT DISTINCT
                    protocol_id,
                    condition_name,
                    first_line_treatment,
                    second_line_treatment,
                    duration,
                    warnings
                FROM clinical_protocols
                WHERE ";

            $whereClauses = array_map(fn($kw) => "condition_name ILIKE '%$kw%' OR first_line_treatment ILIKE '%$kw%'", $keywords);
            $query .= implode(" OR ", $whereClauses);
            $query .= " LIMIT 3";

            return $this->executeDuckDB($query) ?: null;
        } catch (\Exception $e) {
            return null;
        }
    }

    /**
     * Buscar contraindicaciones
     */
    private function searchContraindications($keywords)
    {
        try {
            $query = "
                SELECT DISTINCT
                    interaction_id,
                    medicine_1,
                    medicine_2,
                    severity,
                    interaction_description
                FROM medicine_interactions
                WHERE ";

            $whereClauses = array_map(fn($kw) => "medicine_1 ILIKE '%$kw%' OR medicine_2 ILIKE '%$kw%'", $keywords);
            $query .= implode(" OR ", $whereClauses);
            $query .= " LIMIT 5";

            return $this->executeDuckDB($query) ?: null;
        } catch (\Exception $e) {
            return null;
        }
    }

    /**
     * Ejecutar query en DuckDB
     */
    private function executeDuckDB($query)
    {
        try {
            // Ejecutar usando la instancia de DuckDB
            $conn = duckdb_connect($this->duckdbPath);
            $result = duckdb_query($conn, $query);

            if (!$result) {
                return null;
            }

            $rows = [];
            while ($row = duckdb_fetch_assoc($result)) {
                $rows[] = $row;
            }

            duckdb_close($conn);
            return count($rows) > 0 ? $rows : null;
        } catch (\Exception $e) {
            return null;
        }
    }

    /**
     * Paso C: Llamar a Gemini API con contexto
     */
    private function callGemini($query, $context)
    {
        try {
            // Construir prompt con contexto
            $systemPrompt = $this->buildSystemPrompt($context);
            $userMessage = "CONSULTA: $query\n\n" . json_encode($context, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);

            $payload = [
                'contents' => [
                    [
                        'role' => 'user',
                        'parts' => [
                            ['text' => $systemPrompt],
                            ['text' => $userMessage]
                        ]
                    ]
                ],
                'generationConfig' => [
                    'temperature' => 0.7,
                    'topP' => 0.95,
                    'topK' => 64,
                    'maxOutputTokens' => 2048
                ],
                'safetySettings' => [
                    [
                        'category' => 'HARM_CATEGORY_UNSPECIFIED',
                        'threshold' => 'BLOCK_NONE'
                    ]
                ]
            ];

            $response = Http::timeout(30)
                ->withHeaders(['Content-Type' => 'application/json'])
                ->post("https://generativelanguage.googleapis.com/v1beta/models/{$this->geminiModel}:generateContent", [
                    'key' => $this->geminiApiKey,
                    ...$payload
                ]);

            if (!$response->successful()) {
                throw new \Exception('Gemini API Error: ' . $response->body());
            }

            $data = $response->json();
            $text = $data['candidates'][0]['content']['parts'][0]['text'] ?? '';

            // Extraer productos mencionados de la respuesta
            $products = $this->extractProductsFromResponse($text, $context);

            return [
                'text' => $text,
                'products' => $products
            ];
        } catch (\Exception $e) {
            throw $e;
        }
    }

    /**
     * Construir sistema prompt con guías clínicas
     */
    private function buildSystemPrompt($context)
    {
        $prompt = "Eres un asistente farmacéutico profesional y responsable.\n\n";
        $prompt .= "INSTRUCCIONES:\n";
        $prompt .= "1. Responde con información clínica precisa basada en los datos proporcionados.\n";
        $prompt .= "2. Siempre menciona si es necesario consultar con un farmacéutico o médico.\n";
        $prompt .= "3. Si hay contraindicaciones o interacciones, menciónalas SIEMPRE.\n";
        $prompt .= "4. Proporciona dosis recomendadas solo si están en los datos.\n";
        $prompt .= "5. Responde en español, de manera natural y comprensible.\n\n";

        if (!empty($context['contraindications'])) {
            $prompt .= "⚠️ CONTRAINDICACIONES CONOCIDAS:\n";
            foreach ($context['contraindications'] as $interaction) {
                $prompt .= "- {$interaction['medicine_1']} + {$interaction['medicine_2']}: {$interaction['interaction_description']} (Severidad: {$interaction['severity']})\n";
            }
            $prompt .= "\n";
        }

        if (!empty($context['protocols'])) {
            $prompt .= "📋 PROTOCOLOS CLÍNICOS:\n";
            foreach ($context['protocols'] as $protocol) {
                $prompt .= "Para {$protocol['condition_name']}: {$protocol['first_line_treatment']}\n";
            }
            $prompt .= "\n";
        }

        return $prompt;
    }

    /**
     * Extraer productos de la respuesta de Gemini
     */
    private function extractProductsFromResponse($response, $context)
    {
        $products = [];

        if (isset($context['medicines']) && is_array($context['medicines'])) {
            foreach ($context['medicines'] as $medicine) {
                if (isset($medicine['product_id']) && $medicine['in_stock']) {
                    $products[] = [
                        'id' => $medicine['product_id'],
                        'name' => $medicine['medicine_name'] ?? $medicine['name'] ?? '',
                        'stock' => $medicine['stock_available'] ?? 0,
                        'price' => $medicine['price'] ?? 0,
                        'reason' => "Mencionado en respuesta"
                    ];
                }
            }
        }

        return $products;
    }

    /**
     * Flujo de Contingencia: Fallback al dispatcher local
     */
    private function fallbackToLocalDispatcher($query)
    {
        try {
            // Usar el dispatcher semántico local existente
            $semanticData = app('semantic_dispatcher_data');
            $matches = searchSemanticQueries($query, [
                'data' => $semanticData,
                'context' => 'all',
                'limit' => 3
            ]);

            $topMatch = $matches[0] ?? null;

            return [
                'success' => true,
                'response' => $topMatch ?
                    "Basado en nuestros registros: {$topMatch['description']}" :
                    "No encontré información específica. Por favor, consulta con un farmacéutico.",
                'products' => [],
                'source' => 'local_dispatcher',
                'warning' => 'Usando fallback local (conexión con IA no disponible)'
            ];
        } catch (\Exception $e) {
            return [
                'success' => false,
                'response' => 'El servicio de consultas no está disponible. Por favor intenta más tarde.',
                'products' => [],
                'source' => 'error',
                'error' => $e->getMessage()
            ];
        }
    }
}
