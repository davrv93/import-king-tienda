<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use App\Services\SemanticDispatcher;
use App\Support\ProductoVigente;
use Illuminate\Support\Facades\Schema;

class DiagnosticNlpController extends Controller
{
    private const DEMO_BROWSER_COOKIE = 'pjg_ai_demo_browser_id';
    private const DEMO_BROWSER_COOKIE_MINUTES = 60 * 24 * 30;

    public function analyze(Request $request): JsonResponse
    {
        return $this->runAnalysis($request, 3, 60, false, null);
    }

    public function demo(Request $request, SemanticDispatcher $dispatcher): JsonResponse
    {
        return $this->runAnalysis($request, 3, 15 * 60, true, $dispatcher);
    }

    private function runAnalysis(Request $request, int $maxQueries, int $windowSeconds, bool $includeDispatcher, ?SemanticDispatcher $dispatcher): JsonResponse
    {
        // Rate limiting configurable por modo: la demo pública usa 1 cada 15 min.
        $userId = auth()->id();
        $browserCookie = null;
        $scopeKey = $userId ? "u{$userId}" : $this->resolveBrowserScope($request, $browserCookie);
        $cacheKey = 'diag_rl_' . $scopeKey . "_{$windowSeconds}";
        $now = now()->timestamp;

        /** @var array<int> $timestamps */
        $timestamps = Cache::get($cacheKey) ?? [];
        $timestamps = array_values(array_filter($timestamps, fn(int $t) => ($now - $t) < $windowSeconds));

        if (count($timestamps) >= $maxQueries) {
            $resetIn = $windowSeconds - ($now - $timestamps[0]);
            $perLabel = $maxQueries === 1
                ? '1 diagnóstico cada 15 minutos'
                : "{$maxQueries} diagnósticos cada 15 minutos";
            $response = response()->json([
                'ok' => false,
                'message' => "Límite de prueba alcanzado en este navegador ({$perLabel})",
                'rate_limit' => [
                    'remaining' => 0,
                    'is_limited' => true,
                    'reset_in_seconds' => max(1, (int) $resetIn),
                ]
            ], 429);

            return $this->attachBrowserCookie($response, $browserCookie);
        }

        $query = trim((string) $request->input('query', $request->query('query', '')));
        if (mb_strlen($query) < 2) {
            return response()->json(['ok' => false, 'message' => 'Consulta vacía o demasiado corta.'], 422);
        }

        // Registrar consulta
        $timestamps[] = $now;
        Cache::put($cacheKey, $timestamps, $windowSeconds);

        $limit = (int) $request->input('limit', 5);
        $limit = max(1, min(10, $limit));
        $useGoogleApi = $includeDispatcher ? true : (bool) $request->input('use_google_api', false);

        $payload = [
            'query' => $query,
            'limit' => $limit,
            'patient_flags' => $request->input('patient_flags', $request->input('patientFlags', [])),
            'patient_type' => $request->input('patient_type', $request->input('patientType', null)),
            'patient_context' => $request->input('patient_context', null),
            'is_pediatric' => (bool) $request->input('is_pediatric', false),
            'route_mode' => $request->input('route_mode', $request->input('routeMode', 'duck_response')),
            'use_google_api' => $useGoogleApi,
        ];

        $companyId = 1;
        try {
            if (app()->has('tenant') && app('tenant')) {
                $companyId = app('tenant')->id ?? 1;
            }
        } catch (\Throwable) {}

        $patientCtx = [
            'age'       => $request->input('age'),
            'height_cm' => $request->input('height_cm'),
            'weight_kg' => $request->input('weight_kg'),
            'context'   => $payload['patient_context'] ?? null,
            'flags'     => $payload['patient_flags'] ?? [],
        ];

        // ── Paso 1: Motor NLP local (DuckDB/Python) — siempre corre ──────────
        $dbPath = env('DIAGNOSTIC_DUCKDB_PATH', database_path('data/farmacia_diagnostics.duckdb'));
        $this->ensureDuckDb($dbPath);

        $result = $this->runPythonJson(
            database_path('scripts/query_diagnostic_duckdb.py'),
            ['--db', $dbPath],
            $payload
        );
        $result['route_mode'] = $payload['route_mode'];
        $result['source']     = 'nlp_local';
        $result['ai_enabled'] = false;

        // ── Paso 2: Google AI — diagnóstico principal si está habilitado ──────
        if ($useGoogleApi) {
            $geminiDiag = $this->geminiDiagnose($query, $patientCtx, $result['digemid_matches'] ?? [], $result['safety'] ?? []);
            if ($geminiDiag !== null) {
                $result['top']  = $this->mergeGeminiIntoTop($result['top'] ?? [], $geminiDiag);
                $result['top']  = $this->applyClinicalGuardrails($query, $result['top'] ?? [], $result['safety'] ?? []);
                $result['ai_summary']  = $geminiDiag['resumen'] ?? null;
                $result['ai_enabled']  = true;
                $result['source']      = 'gemini';
                if (! empty($geminiDiag['diagnostico_secundario'])) {
                    $result['diagnostico_secundario'] = $geminiDiag['diagnostico_secundario'];
                }
            }
        }

        // ── Paso 3: Enriquecer con stock real de productos ────────────────────
        $result['stock_hits'] = $this->enrichWithStock(
            $result['top'] ?? null,
            $result['results'] ?? [],
            $companyId,
            $result['digemid_matches'] ?? []
        );

        if ($includeDispatcher && $dispatcher) {
            try {
                $result['dispatcher'] = $dispatcher->diagnose($query);
            } catch (\Throwable $e) {
                $result['dispatcher'] = ['ok' => false, 'error' => 'Dispatcher no disponible'];
            }
        }

        $result['rate_limit'] = [
            'remaining'        => max(0, $maxQueries - count($timestamps)),
            'is_limited'       => false,
            'reset_in_seconds' => 0,
        ];

        $response = response()->json($result);
        return $this->attachBrowserCookie($response, $browserCookie);
    }

    private function resolveBrowserScope(Request $request, ?string &$browserCookie = null): string
    {
        $cookie = trim((string) $request->cookie(self::DEMO_BROWSER_COOKIE, ''));
        if ($cookie === '') {
            $cookie = (string) Str::uuid();
            $browserCookie = $cookie;
        }

        return 'browser_' . hash('sha256', $cookie);
    }

    private function attachBrowserCookie(JsonResponse $response, ?string $browserCookie): JsonResponse
    {
        if (! $browserCookie) {
            return $response;
        }

        $response->cookie(
            self::DEMO_BROWSER_COOKIE,
            $browserCookie,
            self::DEMO_BROWSER_COOKIE_MINUTES,
            '/',
            null,
            false,
            true,
            false,
            'Lax'
        );

        return $response;
    }

    /**
     * Llama a Gemini con un prompt estructurado para obtener diagnóstico presuntivo
     * y medicamentos sugeridos en formato JSON. Es la fuente primaria; el motor NLP
     * local actúa como fallback automático si este método retorna null.
     */
    private function geminiDiagnose(string $query, array $patientCtx, array $digemidMatches, array $safety): ?array
    {
        $apiKey = env('GEMINI_API_KEY');
        if (! $apiKey) {
            return null;
        }

        $allowedLines = [];
        $seenProd     = [];
        foreach ($digemidMatches as $m) {
            $nomProd = trim((string) ($m['nom_prod'] ?? ''));
            if (! $nomProd || isset($seenProd[$nomProd])) {
                continue;
            }
            $seenProd[$nomProd] = true;
            $nomIfa    = trim((string) ($m['nom_ifa'] ?? ''));
            $numRegsan = trim((string) ($m['num_regsan'] ?? ''));
            $line = "- {$nomProd}";
            if ($nomIfa)    $line .= " (IFA: {$nomIfa})";
            if ($numRegsan) $line .= " [DIGEMID: {$numRegsan}]";
            $allowedLines[] = $line;
        }

        $patientLines = [];
        if (! empty($patientCtx['age']))       $patientLines[] = "Edad: {$patientCtx['age']} años";
        if (! empty($patientCtx['height_cm'])) $patientLines[] = "Talla: {$patientCtx['height_cm']} cm";
        if (! empty($patientCtx['weight_kg'])) $patientLines[] = "Peso: {$patientCtx['weight_kg']} kg";
        if (! empty($patientCtx['context']))   $patientLines[] = "Condiciones: {$patientCtx['context']}";
        if (! empty($patientCtx['flags']))     $patientLines[] = "Alertas: " . implode(', ', (array) $patientCtx['flags']);

        $queryWords   = count(array_filter(explode(' ', trim($query)), fn($w) => strlen($w) > 1));
        $isShortQuery = $queryWords <= 2;

        $prompt  = "Eres un asistente de tamizaje farmacéutico clínico para una botica en Perú. ";
        $prompt .= "Analiza el síntoma/consulta y proporciona una orientación diagnóstica.\n\n";
        $prompt .= "CONSULTA: \"{$query}\"\n";
        if ($patientLines) {
            $prompt .= "PACIENTE: " . implode(' | ', $patientLines) . "\n";
        }
        $prompt .= "REGLA CLAVE: si la consulta habla de gripe, resfrío, tos o fiebre sin datos de alarma hepática, NO diagnostiques hepatitis ni enfermedad hepática como primera opción. Prioriza cuadro gripal/resfrío y pide más datos antes de elevar el riesgo.\n";
        if (! empty($safety['warnings'])) {
            $prompt .= "ALERTAS DE SEGURIDAD: " . implode(' · ', $safety['warnings']) . "\n";
        }
        if ($isShortQuery) {
            $prompt .= "\n⚠ NOTA: Consulta muy breve ({$queryWords} palabra). Orienta hacia las causas "
                     . "MÁS FRECUENTES Y COMUNES, no la más grave. Indica que se requieren más detalles.\n";
        }
        $prompt .= "\nPRODUCTOS DIGEMID DISPONIBLES (solo usa estos):\n";
        $prompt .= $allowedLines ? implode("\n", $allowedLines) : '(ninguno registrado)';
        $prompt .= "\n\nResponde EXCLUSIVAMENTE con JSON válido (sin markdown) con esta estructura:\n"
                 . "{\n"
                 . "  \"diagnostico_presuntivo\": \"diagnóstico principal en español\",\n"
                 . "  \"diagnostico_secundario\": \"alternativa o null\",\n"
                 . "  \"medicamentos\": [\"med1\", \"med2\"],\n"
                 . "  \"nivel_riesgo\": \"bajo\",\n"
                 . "  \"necesita_receta\": false,\n"
                 . "  \"tamizaje\": [\"dato clínico a evaluar\"],\n"
                 . "  \"signos_alarma\": [\"señal de alarma\"],\n"
                 . "  \"resumen\": \"2-3 frases para el farmacéutico\"\n"
                 . "}\n"
                 . "nivel_riesgo: solo \"bajo\", \"moderado\" o \"alto\".\n"
                 . "Solo sugiere medicamentos de la lista DIGEMID. Si está vacía, deja medicamentos vacío.\n"
                 . "El resumen debe recordar que no reemplaza al Químico Farmacéutico.\n"
                 . "Responde solo con JSON, nada más.";

        try {
            // Igual que en EuleController: se intenta primero flash-lite y,
            // si falla o no da un JSON usable, se reintenta con gemma antes
            // de rendirse. Además, si la GEMINI_API_KEY principal falla por
            // completo (clave inválida, cuota agotada, etc.) se reintenta
            // la misma cadena de modelos con GEMINI_API_KEY_FALLBACK, si hay
            // una configurada. El motor NLP local sigue siendo el fallback
            // final si ninguna clave funciona.
            $model         = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
            $fallbackModel = env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it');

            $text = $this->callGeminiModel($model, $apiKey, $prompt)
                 ?? $this->callGeminiModel($fallbackModel, $apiKey, $prompt);

            if (! $text) {
                $fallbackKey = env('GEMINI_API_KEY_FALLBACK');
                if ($fallbackKey) {
                    $text = $this->callGeminiModel($model, $fallbackKey, $prompt)
                         ?? $this->callGeminiModel($fallbackModel, $fallbackKey, $prompt);
                }
            }

            if (! $text) {
                return null;
            }

            $text   = preg_replace('/^```(?:json)?\s*/m', '', trim($text));
            $text   = preg_replace('/\s*```$/m', '', $text);
            $parsed = json_decode(trim($text), true);

            if (! is_array($parsed) || empty($parsed['diagnostico_presuntivo'])) {
                return null;
            }

            $parsed['medicamentos']   = array_values(array_filter(
                (array) ($parsed['medicamentos'] ?? []),
                fn($m) => is_string($m) && trim($m) !== ''
            ));
            $parsed['tamizaje']       = array_values((array) ($parsed['tamizaje'] ?? []));
            $parsed['signos_alarma']  = array_values((array) ($parsed['signos_alarma'] ?? []));
            $parsed['nivel_riesgo']   = in_array($parsed['nivel_riesgo'] ?? '', ['bajo', 'moderado', 'alto'], true)
                                            ? $parsed['nivel_riesgo']
                                            : 'bajo';
            $parsed['necesita_receta'] = (bool) ($parsed['necesita_receta'] ?? false);

            return $parsed;
        } catch (\Throwable) {
            return null;
        }
    }

    /**
     * Llama a un modelo Gemini puntual y devuelve el texto crudo de la
     * respuesta, o null si falla — para poder encadenar modelo primario y
     * de respaldo con "??" en el llamador.
     */
    private function callGeminiModel(string $model, string $apiKey, string $prompt): ?string
    {
        try {
            $response = Http::timeout(20)
                ->withHeaders(['Content-Type' => 'application/json'])
                ->post(
                    "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$apiKey}",
                    [
                        'contents'         => [[
                            'role'  => 'user',
                            'parts' => [['text' => $prompt]],
                        ]],
                        // Config simple (sin thinkingConfig/responseMimeType):
                        // esos parámetros son específicos de Gemini y el
                        // modelo de respaldo (gemma) los ignora o falla con
                        // ellos. El prompt ya exige JSON explícitamente.
                        'generationConfig' => [
                            'temperature'     => 0.2,
                            'maxOutputTokens' => 700,
                        ],
                    ]
                );

            if (! $response->successful()) {
                Log::warning("DiagnosticNlp model {$model} HTTP {$response->status()}");
                return null;
            }

            return $response->json('candidates.0.content.parts.0.text') ?: null;
        } catch (\Throwable $e) {
            Log::warning("DiagnosticNlp model {$model} exception: " . $e->getMessage());
            return null;
        }
    }

    /**
     * Fusiona la salida estructurada de Gemini sobre el top del motor NLP local.
     * Sobreescribe diagnóstico y medicamentos; conserva los campos de trazabilidad
     * del motor local (id, consulta_ejemplo, digemid_matches, etc.).
     */
    private function mergeGeminiIntoTop(array $top, array $gemini): array
    {
        $top['diagnostico_presuntivo'] = $gemini['diagnostico_presuntivo'];
        // Reflejar en la UI que este diagnóstico vino de Gemini, no del
        // motor local — antes se quedaba con "Base local" aunque Gemini sí
        // hubiera respondido, confundiendo al usuario sobre qué se usó.
        $top['source_label'] = 'Google AI';

        if (! empty($gemini['medicamentos'])) {
            $top['medications']          = $gemini['medicamentos'];
            $top['medicamento_sugerido'] = implode(', ', $gemini['medicamentos']);
        }

        if (! empty($gemini['nivel_riesgo'])) {
            $top['nivel_riesgo'] = $gemini['nivel_riesgo'];
        }

        $top['necesita_receta'] = $gemini['necesita_receta'] ?? ($top['necesita_receta'] ?? false);

        if (! empty($gemini['tamizaje'])) {
            $top['tamizaje'] = $gemini['tamizaje'];
        }

        if (! empty($gemini['signos_alarma'])) {
            $top['signos_alarma'] = $gemini['signos_alarma'];
        }

        // Preserve local NLP score for audit; Gemini doesn't assign numeric scores
        $top['nlp_score'] = $top['score'] ?? null;
        $top['score']     = 0.88;

        return $top;
    }

    private function applyClinicalGuardrails(string $query, array $top, array $safety = []): array
    {
        $q = mb_strtolower(
            preg_replace('/[áàä]/u', 'a',
            preg_replace('/[éèë]/u', 'e',
            preg_replace('/[íìï]/u', 'i',
            preg_replace('/[óòö]/u', 'o',
            preg_replace('/[úùü]/u', 'u', $query)))))
        );

        $respiratory = preg_match('/\bgripe\b|\bresfriado\b|\bresfrio\b|\btos\b|\bfiebre\b|\bcongestion\b|\bcongestión\b/i', $q);
        $hepaticRedFlags = preg_match('/ictericia|orina oscura|dolor abdominal|dolor en el lado derecho|hepatitis|higado|hígado|color amarillo|ojos amarillos/i', $q);

        if ($respiratory && ! $hepaticRedFlags) {
            $top['diagnostico_presuntivo'] = 'Síndrome gripal / resfrío no complicado';
            $top['nivel_riesgo'] = 'bajo';
            $top['necesita_receta'] = false;

            $guardedMeds = ['paracetamol', 'lavado nasal con suero fisiológico', 'antigripal sintomático'];
            if (! empty($top['medications']) && is_array($top['medications'])) {
                $merged = array_values(array_unique(array_filter(array_map('trim', array_merge($guardedMeds, $top['medications'])))));
                $top['medications'] = array_slice($merged, 0, 4);
                $top['medicamento_sugerido'] = implode(', ', $top['medications']);
            } else {
                $top['medications'] = $guardedMeds;
                $top['medicamento_sugerido'] = implode(', ', $guardedMeds);
            }

            $top['tamizaje'] = array_values(array_unique(array_merge(
                (array) ($top['tamizaje'] ?? []),
                [
                    '¿Desde cuándo tiene fiebre o tos?',
                    '¿Presenta dificultad para respirar o dolor de pecho?',
                    '¿Tiene alergias, embarazo, lactancia o comorbilidades?',
                ]
            )));

            $top['signos_alarma'] = array_values(array_unique(array_merge(
                (array) ($top['signos_alarma'] ?? []),
                [
                    'Falta de aire',
                    'Dolor de pecho',
                    'Fiebre persistente alta',
                    'Empeoramiento rápido',
                ]
            )));
        }

        return $top;
    }

    /**
     * Cruza medicamentos sugeridos por DuckDB + nombres comerciales DIGEMID
     * con el stock real en PostgreSQL. Los hits incluyen el código DIGEMID cuando
     * el match proviene del catálogo (permite trazabilidad regulatoria).
     */
    /**
     * MISMA regla de stock que el POS (ProductController::buildProductsIndex):
     * el stock visible es la SUMA de lotes aprobados (qty_available|stock|qty)
     * y el precio efectivo es el del lote FEFO si trae precio propio.
     * products.stock es solo un espejo y se desfasa — el diagnóstico lo usaba
     * directo y pintaba números distintos a los del POS.
     */
    private function productosConStockPos(int $companyId)
    {
        $q = DB::table('products as p')
            ->where('p.company_id', $companyId)
            ->whereRaw(ProductoVigente::sql('p'));

        $lotsCol = null;
        if (Schema::hasTable('product_lots')) {
            $lotsCol = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available'
                     : (Schema::hasColumn('product_lots', 'stock') ? 'stock'
                        : (Schema::hasColumn('product_lots', 'qty') ? 'qty' : null));
        }

        if (! $lotsCol) {
            return $q->where('p.stock', '>', 0)->select([
                'p.id', 'p.name', 'p.generic_name', 'p.presentation', 'p.status',
                'p.digemid_alert', 'p.alert_code', 'p.price',
                DB::raw('p.stock AS stock_pos'), DB::raw('NULL AS lot_price'),
            ]);
        }

        $q->leftJoin(DB::raw("(
                SELECT product_id,
                       COALESCE(SUM(CASE WHEN quality_status IS NULL OR quality_status = 'aprobado'
                                         THEN {$lotsCol} ELSE 0 END), 0) AS lots_stock
                FROM product_lots
                GROUP BY product_id
            ) AS agg"), 'agg.product_id', '=', 'p.id')
          ->whereRaw('COALESCE(agg.lots_stock, 0) > 0');

        $conPrecioFefo = Schema::hasColumn('product_lots', 'price');
        if ($conPrecioFefo) {
            $expiryCol = Schema::hasColumn('product_lots', 'expiry_date') ? 'expiry_date'
                       : (Schema::hasColumn('product_lots', 'expiry') ? 'expiry' : null);
            $orderExpr = $expiryCol ? "{$expiryCol} ASC NULLS LAST" : 'id ASC';
            $q->leftJoin(DB::raw("(
                    SELECT DISTINCT ON (product_id) product_id, price AS lot_price
                    FROM product_lots
                    WHERE (quality_status IS NULL OR quality_status = 'aprobado')
                      AND {$lotsCol} > 0
                    ORDER BY product_id, {$orderExpr}
                ) AS lp"), 'lp.product_id', '=', 'p.id');
        }

        return $q->select([
            'p.id', 'p.name', 'p.generic_name', 'p.presentation', 'p.status',
            'p.digemid_alert', 'p.alert_code', 'p.price',
            DB::raw('COALESCE(agg.lots_stock, 0) AS stock_pos'),
            DB::raw($conPrecioFefo ? 'lp.lot_price AS lot_price' : 'NULL AS lot_price'),
        ]);
    }

    private function enrichWithStock(?array $top, array $results, int $companyId, array $digemidMatches = []): array
    {
        $hits = [];
        $seen = [];

        // ── Pasada 1: por nombres genéricos sugeridos por el motor DuckDB ────────
        $medNames = [];
        foreach (array_filter([$top, ...$results]) as $r) {
            foreach ($r['medications'] ?? [] as $med) {
                $clean = trim((string) $med);
                if ($clean !== '') $medNames[] = $clean;
            }
            $raw = trim((string) ($r['medicamento_sugerido'] ?? ''));
            if ($raw !== '') {
                foreach (preg_split('/[,\/+]|\bo\b/i', $raw) ?: [] as $m) {
                    $clean = trim($m);
                    if ($clean !== '') $medNames[] = $clean;
                }
            }
        }

        foreach (array_unique($medNames) as $med) {
            $term = trim((string) preg_replace('/\s+\d+\s*mg.*$/i', '', $med));
            if (strlen($term) < 3) continue;

            $rows = $this->productosConStockPos($companyId)   // dados de baja no se sugieren
                ->where(function ($q) use ($term, $med) {
                    $q->where('p.name', 'ILIKE', "%{$term}%")
                      ->orWhere('p.generic_name', 'ILIKE', "%{$term}%")
                      ->orWhere('p.name', 'ILIKE', "%{$med}%");
                })
                ->limit(3)
                ->get();

            foreach ($rows as $p) {
                if (isset($seen[$p->id])) continue;
                $seen[$p->id] = true;
                $hits[] = [
                    'id'            => $p->id,
                    'name'          => $p->name,
                    'generic_name'  => $p->generic_name,
                    'stock'         => round((float) $p->stock_pos, 3),
                    'price'         => (float) ($p->lot_price > 0 ? $p->lot_price : $p->price),
                    'presentation'  => $p->presentation,
                    'matched_med'   => $med,
                    'num_regsan'    => null,
                    'in_stock'      => true,
                    // El motor de stock no filtra por alerta DIGEMID a propósito
                    // (el farmacéutico debe VER que existe, pero no poder
                    // venderlo) — el frontend lo pinta distinto y bloquea el
                    // envío al POS cuando esto es true.
                    'digemid_blocked' => $p->status === 'digemid' || (bool) $p->digemid_alert,
                    'alert_code'       => $p->alert_code,
                ];
            }
        }

        // ── Pasada 2: por nombres comerciales registrados en DIGEMID (nom_prod) ─
        // Permite encontrar el producto por su nombre de marca (ej: "TAMIFLU",
        // "OSELTAMIVIR") aunque el inventario no use el nombre genérico exacto.
        foreach ($digemidMatches as $dm) {
            $nomProd   = trim((string) ($dm['nom_prod'] ?? ''));
            $numRegsan = trim((string) ($dm['num_regsan'] ?? ''));
            if (strlen($nomProd) < 3) continue;

            $rows = $this->productosConStockPos($companyId)
                ->where(function ($q) use ($nomProd) {
                    $q->where('p.name', 'ILIKE', "%{$nomProd}%")
                      ->orWhere('p.generic_name', 'ILIKE', "%{$nomProd}%");
                })
                ->limit(2)
                ->get();

            foreach ($rows as $p) {
                if (isset($seen[$p->id])) continue;
                $seen[$p->id] = true;
                $hits[] = [
                    'id'               => $p->id,
                    'name'             => $p->name,
                    'generic_name'     => $p->generic_name,
                    'stock'            => round((float) $p->stock_pos, 3),
                    'price'            => (float) ($p->lot_price > 0 ? $p->lot_price : $p->price),
                    'presentation'     => $p->presentation,
                    'matched_med'      => $nomProd,
                    'num_regsan'       => $numRegsan ?: null,
                    'in_stock'         => true,
                    'digemid_blocked'  => $p->status === 'digemid' || (bool) $p->digemid_alert,
                    'alert_code'       => $p->alert_code,
                ];
            }
        }

        return $hits;
    }

    public function stats(): JsonResponse
    {
        $dbPath = env('DIAGNOSTIC_DUCKDB_PATH', database_path('data/farmacia_diagnostics.duckdb'));
        $this->ensureDuckDb($dbPath);
        return response()->json($this->runPythonJson(
            database_path('scripts/query_diagnostic_duckdb.py'),
            ['--db', $dbPath, '--stats'],
            []
        ));
    }

    private function ensureDuckDb(string $dbPath): void
    {
        $catalogCsvPath  = env('DIAGNOSTIC_CATALOG_CSV_PATH', database_path('data/catalogo_productos_digemid.csv'));
        $csvCandidates   = [
            env('DIAGNOSTIC_CSV_PATH'),
            database_path('data/consultas_frecuentes_botica.csv'),
            database_path('data/dataset_top_100_enfermedades_peru_nlp.csv'),
        ];
        $extraCandidates = [
            env('DIAGNOSTIC_EXTRA_CSV_PATH'),
            database_path('data/dataset_top_100_enfermedades_peru_nlp.csv'),
            database_path('data/consultas_frecuentes_botica.csv'),
        ];

        $csvPath = $this->resolveFirstExistingPath($csvCandidates);
        $extraCsvPath = $this->resolveFirstExistingPath(array_values(array_filter($extraCandidates, fn ($p) => $p !== $csvPath)));

        if ($csvPath === null) {
            abort(500, 'Dataset de diagnóstico no encontrado. Debe existir consultas_frecuentes_botica.csv o dataset_top_100_enfermedades_peru_nlp.csv.');
        }

        $allSources = array_filter(
            [$csvPath, $extraCsvPath, $catalogCsvPath],
            fn ($p) => is_string($p) && $p !== '' && is_file($p)
        );

        $needsBuild = ! is_file($dbPath);
        if (! $needsBuild) {
            $dbTime = filemtime($dbPath);
            foreach ($allSources as $source) {
                if (filemtime($source) > $dbTime) {
                    $needsBuild = true;
                    break;
                }
            }
        }
        if (! $needsBuild) {
            return;
        }
        // Construir args: --csv principal + --extra-csv para cada fuente adicional
        $args = ['--csv', $csvPath, '--db', $dbPath];
        foreach ([$extraCsvPath] as $extra) {
            if ($extra && is_file($extra) && $extra !== $csvPath) {
                $args[] = '--extra-csv';
                $args[] = $extra;
            }
        }
        if (is_file($catalogCsvPath)) {
            $args[] = '--catalog-csv';
            $args[] = $catalogCsvPath;
        }

        $this->runPythonJson(
            database_path('scripts/build_diagnostic_duckdb.py'),
            $args,
            [],
            false
        );
    }

    private function resolveFirstExistingPath(array $candidates): ?string
    {
        foreach ($candidates as $candidate) {
            if (is_string($candidate) && $candidate !== '' && is_file($candidate)) {
                return $candidate;
            }
        }
        return null;
    }

    private function runPythonJson(string $script, array $args = [], array $payload = [], bool $expectJson = true): array
    {
        if (! is_file($script)) {
            abort(500, 'Script NLP no encontrado: ' . $script);
        }

        $python = env('PYTHON_BIN', '/usr/bin/python3');
        if (! is_executable($python)) {
            $python = 'python3';
        }

        $cmd = escapeshellcmd($python) . ' ' . escapeshellarg($script);
        foreach ($args as $arg) {
            $cmd .= ' ' . escapeshellarg((string) $arg);
        }

        $descriptors = [
            0 => ['pipe', 'r'],
            1 => ['pipe', 'w'],
            2 => ['pipe', 'w'],
        ];

        $process = proc_open($cmd, $descriptors, $pipes, base_path());
        if (! is_resource($process)) {
            abort(500, 'No se pudo iniciar el asistente de diagnóstico.');
        }

        fwrite($pipes[0], json_encode($payload, JSON_UNESCAPED_UNICODE));
        fclose($pipes[0]);
        $stdout = stream_get_contents($pipes[1]);
        fclose($pipes[1]);
        $stderr = stream_get_contents($pipes[2]);
        fclose($pipes[2]);
        $code = proc_close($process);

        if (! $expectJson) {
            if ($code !== 0) {
                abort(500, 'No se pudo preparar la base de diagnóstico: ' . trim($stderr . ' ' . $stdout));
            }
            return ['ok' => true, 'output' => trim($stdout)];
        }

        $decoded = json_decode((string) $stdout, true);
        if ($code !== 0 || ! is_array($decoded)) {
            abort(500, 'Error en el asistente de diagnóstico: ' . trim($stderr . ' ' . $stdout));
        }
        return $decoded;
    }
}
