<?php
namespace App\Http\Controllers\Api;

use App\Domain\BusinessProfiles\BusinessProfile;

use App\Http\Controllers\Controller;
use App\Services\SemanticDispatcher;
use App\Support\SunatDocTypes;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

class EuleController extends Controller
{
    private string $geminiKey;
    private string $model         = 'gemini-3.1-flash-lite';
    private string $fallbackModel = 'gemma-4-31b-it';

    public function __construct()
    {
        $this->geminiKey = (string) env('GEMINI_API_KEY', '');
    }

    // ── Entry point ──────────────────────────────────────────────────────────────

    public function ask(Request $request, SemanticDispatcher $dispatcher)
    {
        $query = trim($request->input('query', ''));
        if (!$query) {
            return response()->json(['ok' => false, 'error' => 'Consulta vacía'], 400);
        }

        $mode  = trim((string) $request->input('mode', 'chat'));
        $guide = is_array($request->input('guide')) ? $request->input('guide') : [];

        if ($mode === 'route') {
            return response()->json($this->routeQuery($query, $guide));
        }

        // Camino rápido para VOZ (Alexa): 1 sola llamada a Gemini (salta el
        // routeQuery de navegación, que gasta otra llamada y ~4s). Alexa corta a
        // los 8s, así que aquí priorizamos latencia.
        if ($mode === 'voice') {
            $companyId = $this->resolveCompany();
            // ¿Pregunta por un producto puntual? ("¿tengo/tienes/hay X?") → lo busca
            // en el catálogo y responde con su stock real.
            $productTerm = $this->extractProductTerm($query);
            if ($productTerm !== null) {
                $found = $this->searchProducts($productTerm, $companyId);
                $data = ['summary' => $found ? ('Encontrado: ' . implode(', ', array_map(fn ($p) => $p['name'], array_slice($found, 0, 3)))) : "No encontré \"{$productTerm}\" en el catálogo."];
                $context = $this->buildProductContext($productTerm, $found);
                $intent = 'product_lookup';
            } else {
                $intent = $this->classifyIntent($query);
                if ($intent === 'nav') $intent = 'combined'; // por voz damos resumen, no navegación
                $data = $this->fetchData($intent, $companyId);
                $context = $this->buildContext($intent, $data);
            }
            // Respuesta CORTA para voz: menos tokens = menos latencia (Alexa corta a
            // los 8s) y además se escucha mejor. 1 sola llamada, con fallback.
            $prompt = $context . "\n\nPREGUNTA: " . $query
                . "\n\nResponde en 2 o 3 frases como máximo, claro y natural para escuchar en voz alta (sin listas ni markdown, con cifras redondeadas)."
                . "\n\nMUY IMPORTANTE — NO INVENTES DATOS: básate ÚNICAMENTE en los datos de arriba. Si un valor es 0, está vacío o no aparece en los datos, dilo con claridad (por ejemplo: \"ayer no se registraron ventas\" o \"no tengo ese dato\"). Está PROHIBIDO inventar, estimar o suponer cifras, nombres o cantidades.";
            // UNA sola llamada acotada a 6s (Alexa corta a 8s). Si Gemini tarda o
            // falla, respondemos con el resumen de datos (instantáneo) — sin 2do
            // modelo, para no pasarnos del límite.
            $aiText = $this->callGeminiModel($this->model, $prompt, 140, 0.3, 5.0);
            return response()->json([
                'ok' => true,
                'intent' => $intent,
                'text' => $aiText ?: ($data['summary'] ?? 'No encontré datos por el momento, intenta de nuevo.'),
            ]);
        }

        $companyId = $this->resolveCompany();
        $routeDecision = $this->routeQuery($query, $guide);
        $semantic = $dispatcher->dispatch($query, 'all', 12);
        $intent = $this->resolveIntentFromDecision($routeDecision, $semantic, $query);

        if ($intent === 'nav') {
            return response()->json([
                'ok' => true,
                'intent' => 'nav',
                'decision' => $routeDecision,
                'semantic' => $semantic,
                'text' => $routeDecision['route'] ? "Te llevo a " . ($routeDecision['route']) : 'Voy a la vista correcta.',
            ]);
        }

        $data = $this->fetchData($intent, $companyId);
        $context = $this->buildContext($intent, $data, $guide, $routeDecision, $semantic);
        $aiText = $this->callGemini($query, $context);
        $actions = $this->buildActionItems($intent, $routeDecision, $data, $semantic);
        $reportCards = $this->buildReportCards($intent, $semantic, $data, $routeDecision);

        return response()->json([
            'ok'      => true,
            'intent'  => $intent,
            'text'    => $aiText ?: ($data['summary'] ?? 'Datos obtenidos.'),
            'chart'   => $data['chart']   ?? null,
            'summary' => $data['summary'] ?? null,
            'route'   => $data['route']   ?? null,
            'decision' => $routeDecision,
            'semantic' => $semantic,
            'actions' => $actions,
            'report_cards' => $reportCards,
            'source' => $routeDecision['source'] ?? 'gemini',
        ], 200, [], JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    }

    // ── Route mode (used by guide flow) ─────────────────────────────────────────

    private function routeQuery(string $query, array $guide = []): array
    {
        $fallback = $this->heuristicRoute($query, $guide);
        if (!$this->geminiKey) return $fallback;

        try {
            $routes = 'pos, inventory, reports, sales, sales_daily, sales_items, bestsellers, purchases_report, expiring_products, billing, cash, cash_open, cash_close, purchases, diagnostics, customers, settings, digemid, compliance';
            $prompt = "Eres el enrutador del asistente Eule de PJG Farma.\n"
                    . "Clasifica la consulta en: command, semantic, business, clinical o navigation.\n"
                    . "Responde SOLO JSON con claves: kind, intent, route, confidence, reason.\n"
                    . "route debe ser una de: $routes, o empty.\n";
            if (!empty($guide)) {
                $prompt .= "Guía activa: " . json_encode($guide, JSON_UNESCAPED_UNICODE) . "\n";
            }
            $prompt .= "Consulta: $query\n";

            $text = $this->callGeminiModel($this->model, $prompt, 150, 0.1)
                 ?? $this->callGeminiModel($this->fallbackModel, $prompt, 150, 0.1);

            if ($text !== null) {
                $json = $this->extractJson((string) $text);
                if (is_array($json) && !empty($json['kind'])) {
                    $resolvedGuide = $guide;
                    if (empty($resolvedGuide) && (($json['kind'] ?? '') === 'clinical' || ($fallback['kind'] ?? '') === 'clinical')) {
                        $resolvedGuide = $this->defaultClinicalGuide($query);
                    }
                    return array_merge($fallback, ['ok' => true, 'mode' => 'route',
                        'kind' => $json['kind'], 'intent' => $json['intent'] ?? null,
                        'route' => $json['route'] ?? '', 'confidence' => $json['confidence'] ?? 0.5,
                        'reason' => $json['reason'] ?? '', 'source' => 'gemini',
                        'guide' => $resolvedGuide,
                    ]);
                }
            }
        } catch (\Exception $e) {
            Log::warning('Eule routeQuery: ' . $e->getMessage());
        }
        return $fallback;
    }

    private function heuristicRoute(string $query, array $guide = []): array
    {
        $q = $this->norm($query);
        $kind = 'navigation'; $route = '';
        if (preg_match('/venta|vendido|stock|inventario|receta|caja|sunat|cumple|venc|caduc/i', $q)) { $kind = 'business'; $route = 'reports'; }
        if (preg_match('/fiebre|dolor|tos|gripe|diarrea|alergia|sintoma/i', $q)) { $kind = 'clinical'; $route = 'diagnostics'; }
        if (empty($guide) && $kind === 'clinical') {
            $guide = $this->defaultClinicalGuide($query);
        }
        return ['ok' => true, 'mode' => 'route', 'kind' => $kind, 'intent' => null,
                'route' => $route, 'confidence' => 0.4, 'reason' => 'heuristic', 'source' => 'local',
                'guide' => $guide];
    }

    private function defaultClinicalGuide(string $query = ''): array
    {
        return [
            'id' => 'consulta_sintoma',
            'title' => 'Tamizaje de síntomas',
            'route' => 'diagnostics',
            'module' => 'reports',
            'badge' => 'Clínica',
            'assistant_goal' => 'Hacer 3 a 5 preguntas clave, detectar riesgos y orientar con seguridad. Si aplica, revisar DIGEMID y stock.',
            'step_index' => 0,
            'step_label' => '¿Qué síntomas presenta el cliente?',
            'expected_answer' => 'Primero síntomas, duración y severidad; luego signos de alarma y factores de riesgo.',
            'opening' => '¿Qué síntomas presenta el cliente?',
            'follow_ups' => [
                '¿Desde cuándo empezó y qué tan fuerte es?',
                '¿Tiene fiebre alta, falta de aire, dolor de pecho o empeoramiento rápido?',
                '¿Hay alergias, embarazo, lactancia o enfermedades crónicas?',
            ],
            'suggested_next' => 'Validar DIGEMID y stock antes de sugerir una opción.',
        ];
    }

    // ── Intent classification ─────────────────────────────────────────────────

    private function classifyIntent(string $query): string
    {
        $q = $this->norm($query);

        // Sales / revenue
        if (preg_match('/venta|vendido|vendi|cobro|ingreso|ticket|boleta.*dia|cuanto.*vend|cuanto.*ingres|importe.*dia|cuanto.*hice|cuantas.*venta|ventas.*hoy|hoy.*venta/i', $q)) return 'sales';

        // Stock / inventory
        if (preg_match('/stock|inventario|existencia|disponible|bajo.*stock|stock.*bajo|reponer|agota|minim.*stock|stock.*minim|cuanto.*queda|quedan.*unidad|sin.*stock|quedo|quedamos/i', $q)) return 'stock';

        // Products expiring
        if (preg_match('/venc|caduc|expir|por vencer|pronto.*venc|venc.*pronto|proxim.*venc|dias.*venc|lote.*vence|fecha.*venc|cerca.*venc/i', $q)) return 'expiring';

        // Cash sessions
        if (preg_match('/caja|turno|cajero|arqueo|apertura|cierre.*caja|cuanto.*caja|saldo.*caja|fondo.*caja|caja.*abierta|hay.*caja/i', $q)) return 'cashsession';

        // SUNAT document status
        if (preg_match('/sunat|cdr|enviado.*sunat|sunat.*enviado|rebotado|pendiente.*envio|documento.*enviado|cuantos.*doc|estado.*sunat|cuantos.*enviado|rebote|error.*sunat/i', $q)) return 'sunat_docs';

        // Customer birthdays
        if (preg_match('/cumple|cumplea|nacimiento.*cliente|cliente.*nacimiento|cumple.*hoy|quien.*cumple/i', $q)) return 'birthdays';

        // Prescriptions
        if (preg_match('/receta|prescripcion|libro.*receta/i', $q)) return 'receipts';

        // DIGEMID alerts
        if (preg_match('/digemid|alerta|lote.*falso|falso.*lote|cuarentena|bloqueado|falsificado/i', $q)) return 'alerts';

        // Best sellers / top products
        if (preg_match('/mas vendidos|más vendidos|productos mas vendidos|productos más vendidos|top productos|bestseller|best seller|mayor rotacion|mayor rotación/i', $q)) return 'bestsellers';

        // General summary / dashboard
        if (preg_match('/resumen|reporte|dashboard|como.*voy|situacion|hoy.*resumo|todo.*hoy|que.*paso.*hoy/i', $q)) return 'combined';

        return 'nav';
    }

    private function norm(string $s): string
    {
        return mb_strtolower(
            preg_replace('/[áàä]/u', 'a',
            preg_replace('/[éèë]/u', 'e',
            preg_replace('/[íìï]/u', 'i',
            preg_replace('/[óòö]/u', 'o',
            preg_replace('/[úùü]/u', 'u', $s)))))
        );
    }

    // ── Búsqueda de producto puntual (para voz: "¿tengo/tienes X?") ────────────

    /** Detecta "¿tengo/tienes/hay X?" y devuelve el término del producto, o null. */
    private function extractProductTerm(string $query): ?string
    {
        $q = ' ' . $this->norm($query) . ' ';
        // Preguntas de agregados/negocio → NO son búsqueda de producto.
        if (preg_match('/\b(venta|vendi|vendido|vendimos|caja|resumen|reporte|margen|cliente|cumple|sunat|receta|alerta|digemid|dashboard|ingreso|cuanto vend|por vencer|por agotar|agotad|mas vendid)\b/', $q)) return null;
        // Verbo de disponibilidad.
        $verbs = 'tengo|tienes|tienen|tenemos|hay|venden|vende|manejan|maneja|disponen|dispone|cuentan con|cuenta con|me queda|me quedan|tendras|tendra|consigo|consigue';
        if (! preg_match('/\b(' . $verbs . ')\b/', $q)) return null;
        // Quitar todo hasta el verbo (inclusive) y luego palabras de relleno.
        $q = preg_replace('/^.*\b(' . $verbs . ')\b/', '', $q, 1);
        $q = preg_replace('/\b(de|del|la|el|los|las|un|una|unos|unas|algo|algun|alguna|producto|productos|medicamento|medicamentos|pastilla|pastillas|en|stock|disponible|para|mi|tu|su|botica|farmacia|marca|acaso|todavia|aun|ahora|q|que|aca|aqui)\b/', ' ', $q);
        $q = preg_replace('/[¿?¡!.,;:]/', ' ', $q);
        $q = trim(preg_replace('/\s{2,}/', ' ', $q));
        return ($q !== '' && mb_strlen($q) >= 2) ? $q : null;
    }

    /** Busca productos por nombre (todas las palabras) con su stock real. */
    private function searchProducts(string $term, int $companyId): array
    {
        $words = array_values(array_filter(explode(' ', $term), fn ($w) => mb_strlen($w) >= 3));
        if (! $words) $words = [$term];
        $words = array_slice($words, 0, 4);
        $hasLots = Schema::hasTable('product_lots');
        $stockExpr = $hasLots ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(p.stock, 0)';
        $join = "(SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)),0) AS lots_stock FROM product_lots WHERE quality_status IS NULL OR quality_status = 'aprobado' GROUP BY product_id) AS ls";

        $build = function (array $ws) use ($companyId, $hasLots, $stockExpr, $join) {
            $q = DB::table('products as p')->where('p.company_id', $companyId);
            if ($hasLots) $q->leftJoin(DB::raw($join), 'ls.product_id', '=', 'p.id');
            foreach ($ws as $w) $q->where('p.name', 'ILIKE', '%' . $w . '%');
            return $q->selectRaw("p.name, {$stockExpr} as stock")->orderByRaw("{$stockExpr} DESC")->limit(8)->get();
        };

        $rows = $build($words);
        // Si con TODAS las palabras no hay match, reintenta con la más larga.
        if ($rows->isEmpty() && count($words) > 1) {
            usort($words, fn ($a, $b) => mb_strlen($b) - mb_strlen($a));
            $rows = $build([$words[0]]);
        }
        return $rows->map(fn ($r) => ['name' => $r->name, 'stock' => (float) $r->stock])->all();
    }

    /** Contexto para que Gemini responda sobre la disponibilidad de un producto. */
    private function buildProductContext(string $term, array $found): string
    {
        $out = "Eres el asistente de la botica. Responde en español peruano, claro y natural para escuchar en voz alta, en máximo 2 frases.\n"
             . "El usuario pregunta si la botica tiene un producto. Término buscado: \"{$term}\".\n\n";
        if (! $found) {
            return $out . "RESULTADO: No se encontró ningún producto que coincida en el catálogo.\n"
                 . "Dile amablemente que no encontraste ese producto y sugiere revisar el nombre exacto.";
        }
        $out .= "PRODUCTOS ENCONTRADOS (nombre — stock actual):\n";
        foreach ($found as $p) {
            $st = $p['stock'] > 0 ? (rtrim(rtrim(number_format($p['stock'], 1), '0'), '.') . ' unidades') : 'AGOTADO (0 en stock)';
            $out .= "- {$p['name']} — {$st}\n";
        }
        return $out . "\nConfirma si lo tiene y cuánto stock. Si hay varias presentaciones, menciona 1 o 2. Si todo está en 0, dile que está agotado.";
    }

    // ── Data fetching ─────────────────────────────────────────────────────────

    private function fetchData(string $intent, int $companyId): array
    {
        if ($intent !== 'combined') {
            $duck = $this->fetchFromDuckDb($intent, $companyId);
            if ($duck !== null) return $duck;
        }

        try {
            switch ($intent) {
                case 'sales':       return $this->fetchSales($companyId);
                case 'stock':       return $this->fetchStock($companyId);
                case 'receipts':    return $this->fetchReceipts($companyId);
                case 'alerts':      return $this->fetchAlerts($companyId);
                case 'combined':    return $this->fetchCombined($companyId);
                case 'expiring':    return $this->fetchExpiring($companyId);
                case 'bestsellers': return $this->fetchBestsellers($companyId);
                case 'cashsession': return $this->fetchCashSession($companyId);
                case 'sunat_docs':  return $this->fetchSunatDocs($companyId);
                case 'birthdays':   return $this->fetchBirthdays($companyId);
            }
        } catch (\Exception $e) {
            Log::error("EuleController::fetchData($intent): " . $e->getMessage());
        }
        return [];
    }

    // ─── DuckDB ───────────────────────────────────────────────────────────────

    private function fetchFromDuckDb(string $intent, int $companyId): ?array
    {
        $dbPath = env('EULE_DUCKDB_PATH', database_path('data/eule_business.duckdb'));
        $script = database_path('scripts/query_eule_duckdb.py');
        if (!is_file($dbPath) || !is_file($script)) return null;

        $python = env('PYTHON_BIN', '/usr/bin/python3');
        if (!is_executable($python)) $python = 'python3';

        $cmd = escapeshellcmd($python)
             . ' ' . escapeshellarg($script)
             . ' --db '      . escapeshellarg($dbPath)
             . ' --intent '  . escapeshellarg($intent)
             . ' --company ' . (int)$companyId
             . ' --days 7';
        try {
            $out  = shell_exec($cmd . ' 2>/dev/null');
            $data = $out ? json_decode(trim($out), true) : null;
            if (!is_array($data) || empty($data['ok'])) return null;
            unset($data['ok']);
            return $data;
        } catch (\Throwable) {
            return null;
        }
    }

    // ─── Sales ────────────────────────────────────────────────────────────────

    private function fetchSales(int $companyId): array
    {
        $today   = now()->toDateString();
        $weekAgo = now()->subDays(6)->toDateString();

        $byDay = DB::table('sales')
            ->where('company_id', $companyId)->whereDate('created_at', '>=', $weekAgo)
            ->whereNull('cancelled_at')
            ->selectRaw("DATE(created_at) as day, COUNT(*) as cnt, COALESCE(SUM(total),0) as total")
            ->groupBy('day')->orderBy('day')->get();

        $todayRow = DB::table('sales')
            ->where('company_id', $companyId)->whereDate('created_at', $today)
            ->whereNull('cancelled_at')
            ->selectRaw("COUNT(*) as cnt, COALESCE(SUM(total),0) as total")
            ->first();

        $cnt   = (int)($todayRow->cnt ?? 0);
        $total = round((float)($todayRow->total ?? 0), 2);

        return [
            'today_count' => $cnt, 'today_total' => $total, 'by_day' => $byDay->toArray(),
            'route' => 'sales_daily',
            'chart' => [
                'type' => 'line', 'title' => 'Ventas últimos 7 días (S/.)',
                'color' => '#10b981',
                'labels' => $byDay->pluck('day')->map(fn($d) => date('d/m', strtotime($d)))->toArray(),
                'values' => $byDay->pluck('total')->map(fn($v) => round((float)$v, 2))->toArray(),
            ],
            'summary' => "Hoy: $cnt ventas · S/. " . number_format($total, 2) . " · Semana: S/. " . number_format((float)$byDay->sum('total'), 2),
        ];
    }

    // ─── Stock ────────────────────────────────────────────────────────────────

    private function fetchStock(int $companyId): array
    {
        $hasLots = Schema::hasTable('product_lots');
        $stockExpr = $hasLots ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(p.stock, 0)';

        $low = DB::table('products as p')
            ->where('p.company_id', $companyId)
            ->when($hasLots, function ($q) {
                $q->leftJoin(DB::raw("(
                    SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                    FROM product_lots
                    WHERE quality_status IS NULL OR quality_status = 'aprobado'
                    GROUP BY product_id
                ) AS ls"), 'ls.product_id', '=', 'p.id');
            })
            ->whereRaw("{$stockExpr} <= COALESCE(p.min_stock, 10)")
            ->whereRaw("{$stockExpr} >= 0")
            ->selectRaw("p.name, {$stockExpr} as stock, COALESCE(p.min_stock, 0) as min_stock")
            ->orderByRaw("{$stockExpr}")->limit(15)->get();

        $outOfStock = DB::table('products as p')
            ->where('p.company_id', $companyId)
            ->when($hasLots, function ($q) {
                $q->leftJoin(DB::raw("(
                    SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                    FROM product_lots
                    WHERE quality_status IS NULL OR quality_status = 'aprobado'
                    GROUP BY product_id
                ) AS ls"), 'ls.product_id', '=', 'p.id');
            })
            ->whereRaw("{$stockExpr} <= 0")
            ->count();

        return [
            'low_stock' => $low->toArray(), 'low_stock_count' => $low->count(), 'out_of_stock' => (int)$outOfStock,
            'route' => 'inventory',
            'chart' => $low->count() > 0 ? [
                'type' => 'hbar', 'title' => 'Stock actual (bajo mínimo)',
                'color' => '#f59e0b',
                'labels' => $low->pluck('name')->map(fn($n) => mb_substr($n, 0, 22))->toArray(),
                'values' => $low->pluck('stock')->map(fn($v) => (int)$v)->toArray(),
            ] : null,
            'summary' => $low->count() . " bajo mínimo · $outOfStock sin stock",
        ];
    }

    // ─── Expiring ─────────────────────────────────────────────────────────────

    private function fetchExpiring(int $companyId): array
    {
        $today = now()->toDateString();
        $in60  = now()->addDays(60)->toDateString();
        $in30  = now()->addDays(30)->toDateString();

        $hasLots = Schema::hasTable('product_lots');
        if ($hasLots) {
            $lots = DB::table('product_lots as l')
                ->join('products as p', 'p.id', '=', 'l.product_id')
                ->where('p.company_id', $companyId)
                ->where(function ($q) use ($today, $in60) {
                    $q->whereBetween('l.expiry_date', [$today, $in60])
                      ->orWhereBetween('l.expiry', [$today, $in60]);
                })
                ->where(function ($q) {
                    $q->where('l.qty_available', '>', 0)
                      ->orWhere('l.stock', '>', 0)
                      ->orWhere('l.qty', '>', 0);
                })
                ->selectRaw("p.name as product_name, COALESCE(l.lot_number, l.lot, l.batch_code) as lote, COALESCE(l.expiry_date, l.expiry) as expiry, COALESCE(l.qty_available, l.stock, l.qty, 0) as qty")
                ->orderBy('expiry')
                ->limit(20)->get();
        } else {
            $lots = DB::table('products as p')
                ->where('p.company_id', $companyId)
                ->whereNotNull('p.expiry_date')
                ->whereBetween('p.expiry_date', [$today, $in60])
                ->where('p.stock', '>', 0)
                ->selectRaw("p.name as product_name, null as lote, p.expiry_date as expiry, p.stock as qty")
                ->orderBy('expiry')
                ->limit(20)->get();
        }

        $critical = $lots->filter(fn($l) => $l->expiry <= $in30)->count();

        return [
            'lots'      => $lots->toArray(),
            'count_30d' => $critical,
            'count_60d' => $lots->count(),
            'route'     => 'inventory',
            'chart'     => $lots->count() > 0 ? [
                'type'   => 'hbar',
                'title'  => 'Días para vencer (próximos 60 días)',
                'color'  => '#ef4444',
                'labels' => $lots->pluck('product_name')->map(fn($n) => mb_substr($n, 0, 22))->toArray(),
                'values' => $lots->map(fn($l) => max(0, (int)round((strtotime($l->expiry) - time()) / 86400)))->toArray(),
            ] : null,
            'summary'   => "$critical lotes vencen en ≤30 días · " . $lots->count() . " en riesgo (60d)",
        ];
    }

    // ─── Cash session ─────────────────────────────────────────────────────────

    private function fetchCashSession(int $companyId): array
    {
        $today = now()->toDateString();

        $openSessions = Schema::hasTable('cash_sessions')
            ? DB::table('cash_sessions')
                ->where('status', 'open')
                ->select(['id', 'terminal_code', 'opened_by_name', 'opening_amount', 'opened_at'])
                ->orderBy('opened_at')->get()
            : collect();

        $salesToday = (float) DB::table('sales')
            ->where('company_id', $companyId)->whereDate('created_at', $today)
            ->whereNull('cancelled_at')->sum('total');

        $ticketsToday = (int) DB::table('sales')
            ->where('company_id', $companyId)->whereDate('created_at', $today)
            ->whereNull('cancelled_at')->count();

        $closedToday = Schema::hasTable('cash_sessions')
            ? (int) DB::table('cash_sessions')->where('status', 'closed')->whereDate('closed_at', $today)->count()
            : 0;

        return [
            'open_sessions' => $openSessions->count(),
            'sessions'      => $openSessions->toArray(),
            'sales_today'   => $salesToday,
            'tickets_today' => $ticketsToday,
            'closed_today'  => $closedToday,
            'route'         => 'cash',
            'chart'         => [
                'type'   => 'bar',
                'title'  => 'Resumen de caja hoy',
                'color'  => '#6366f1',
                'labels' => ['Ventas (S/.)', 'Tickets', 'Cajas abiertas', 'Cajas cerradas'],
                'values' => [round($salesToday, 2), $ticketsToday, $openSessions->count(), $closedToday],
            ],
            'summary' => $openSessions->count() . " caja(s) abierta(s) · S/. " . number_format($salesToday, 2) . " vendido hoy · $ticketsToday ticket(s)",
        ];
    }

    // ─── SUNAT documents ─────────────────────────────────────────────────────

    private function fetchSunatDocs(int $companyId): array
    {
        $weekAgo = now()->subDays(7)->toDateString();

        // Se agrupa TAMBIÉN por tipo de documento: contando solo por estado, las
        // notas de venta (documento interno que nunca sale a SUNAT) entraban en
        // "pendientes" e inflaban la tarjeta igual que hacía el KPI de
        // facturación. El criterio de pendiente es el único del proyecto.
        $counts = DB::table('sales')
            ->where('company_id', $companyId)
            ->whereDate('created_at', '>=', $weekAgo)
            ->whereNotNull('sunat_status')
            ->selectRaw('document_type, sunat_status, COUNT(*) as cnt')
            ->groupBy('document_type', 'sunat_status')
            ->get();

        $aceptado = $pendiente = $error = $anulado = 0;

        foreach ($counts as $row) {
            $estado = (string) $row->sunat_status;
            $cnt = (int) $row->cnt;

            if ($estado === 'aceptado') {
                $aceptado += $cnt;
            } elseif ($estado === 'anulado') {
                $anulado += $cnt;
            } elseif (in_array($estado, ['error_envio', 'error'], true)) {
                $error += $cnt;
            } elseif (SunatDocTypes::isPendienteSunat($row->document_type, 'pos_sale', $estado)) {
                $pendiente += $cnt;
            }
        }

        $total = $aceptado + $pendiente + $error + $anulado;

        return [
            'aceptado'  => $aceptado,
            'pendiente' => $pendiente,
            'error'     => $error,
            'anulado'   => $anulado,
            'total'     => $total,
            'route'     => 'billing',
            'chart'     => [
                'type'   => 'bar',
                'title'  => 'Estado SUNAT — últimos 7 días',
                'color'  => '#10b981',
                'labels' => ['Aceptados', 'Pendientes', 'Con error', 'Anulados'],
                'values' => [$aceptado, $pendiente, $error, $anulado],
            ],
            'summary'   => "✅ $aceptado aceptados · ⏳ $pendiente pendientes · ❌ $error con error · 🚫 $anulado anulados (7 días)",
        ];
    }

    // ─── Birthdays ────────────────────────────────────────────────────────────

    private function fetchBirthdays(int $companyId): array
    {
        if (!Schema::hasTable('customers') || !Schema::hasColumn('customers', 'birth_date')) {
            return ['upcoming' => [], 'count' => 0, 'route' => 'customers', 'chart' => null,
                    'summary' => 'No hay datos de cumpleaños disponibles.'];
        }

        $customers = DB::table('customers')
            ->where(function ($q) use ($companyId) {
                $q->where('company_id', $companyId)->orWhereNull('company_id');
            })
            ->whereNotNull('birth_date')->where('status', 'activo')
            ->select(['id', 'customer_name', 'birth_date', 'phone'])
            ->get();

        $today    = now();
        $upcoming = [];
        foreach ($customers as $c) {
            try {
                $bd       = \Carbon\Carbon::parse($c->birth_date);
                $thisYear = \Carbon\Carbon::create($today->year, $bd->month, $bd->day);
                $diff     = (int) $today->startOfDay()->diffInDays($thisYear->startOfDay(), false);
                if ($diff < 0) {
                    $diff = (int) $today->startOfDay()->diffInDays(
                        \Carbon\Carbon::create($today->year + 1, $bd->month, $bd->day)->startOfDay(), false
                    );
                }
                if ($diff >= 0 && $diff <= 30) {
                    $upcoming[] = [
                        'name'      => $c->customer_name,
                        'birth_date' => $c->birth_date,
                        'phone'     => $c->phone,
                        'days_left' => $diff,
                        'label'     => $diff === 0 ? '¡Hoy!' : ($diff === 1 ? 'Mañana' : "en {$diff} días"),
                    ];
                }
            } catch (\Exception) {}
        }
        usort($upcoming, fn($a, $b) => $a['days_left'] - $b['days_left']);
        $upcoming = array_slice($upcoming, 0, 15);

        return [
            'upcoming' => $upcoming,
            'count'    => count($upcoming),
            'route'    => 'customers',
            'chart'    => null,
            'summary'  => count($upcoming) > 0
                ? count($upcoming) . " cliente(s) con cumpleaños en los próximos 30 días"
                : "No hay cumpleaños de clientes en los próximos 30 días.",
        ];
    }

    // ─── Receipts ─────────────────────────────────────────────────────────────

    private function fetchReceipts(int $companyId): array
    {
        $today   = now()->toDateString();
        $weekAgo = now()->subDays(6)->toDateString();

        $byDay = DB::table('receipts')->where('company_id', $companyId)
            ->whereDate('created_at', '>=', $weekAgo)
            ->selectRaw("DATE(created_at) as day, COUNT(*) as cnt, COALESCE(SUM(medicines_count),0) as medicines")
            ->groupBy('day')->orderBy('day')->get();

        $todayRow = DB::table('receipts')->where('company_id', $companyId)
            ->whereDate('created_at', $today)->selectRaw("COUNT(*) as cnt")->first();

        return [
            'total_receipts' => (int)$byDay->sum('cnt'),
            'today_count'    => (int)($todayRow->cnt ?? 0),
            'by_day'         => $byDay->toArray(),
            'route'          => 'receipts_report',
            'chart'          => [
                'type' => 'line', 'title' => 'Recetas médicas últimos 7 días', 'color' => '#6366f1',
                'labels' => $byDay->pluck('day')->map(fn($d) => date('d/m', strtotime($d)))->toArray(),
                'values' => $byDay->pluck('cnt')->map(fn($v) => (int)$v)->toArray(),
            ],
            'summary' => (int)$byDay->sum('cnt') . " recetas esta semana · " . (int)($todayRow->cnt ?? 0) . " hoy",
        ];
    }

    // ─── Alerts ───────────────────────────────────────────────────────────────

    private function fetchAlerts(int $companyId): array
    {
        try {
            $alerts = DB::table('digemid_alerts')->where('company_id', $companyId)
                ->where('status', 'active')
                ->select(['product_name', 'alert_type', 'lot', 'created_at'])
                ->orderByDesc('created_at')->limit(10)->get();
            return ['active_alerts' => $alerts->count(), 'alerts' => $alerts->toArray(),
                    'route' => 'digemid', 'chart' => null,
                    'summary' => $alerts->count() . " alertas DIGEMID activas"];
        } catch (\Exception) {
            return ['active_alerts' => 0, 'alerts' => [], 'route' => 'digemid', 'chart' => null,
                    'summary' => 'Sin alertas DIGEMID activas'];
        }
    }

    // ─── Combined ─────────────────────────────────────────────────────────────

    private function fetchCombined(int $companyId): array
    {
        $today = now()->toDateString();

        $sales = DB::table('sales')->where('company_id', $companyId)
            ->whereDate('created_at', $today)->whereNull('cancelled_at')
            ->selectRaw("COUNT(*) as cnt, COALESCE(SUM(total),0) as total")->first();

        $hasLots = Schema::hasTable('product_lots');
        $stockExpr = $hasLots ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(p.stock, 0)';
        $lowStockQuery = DB::table('products as p')->where('p.company_id', $companyId);
        if ($hasLots) {
            $lowStockQuery->leftJoin(DB::raw("(
                SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                FROM product_lots
                WHERE quality_status IS NULL OR quality_status = 'aprobado'
                GROUP BY product_id
            ) AS ls"), 'ls.product_id', '=', 'p.id');
        }
        $lowStock = (int) $lowStockQuery
            ->whereRaw("{$stockExpr} <= COALESCE(p.min_stock, 10)")
            ->whereRaw("{$stockExpr} >= 0")
            ->count();

        $receipts = (int) DB::table('receipts')->where('company_id', $companyId)
            ->whereDate('created_at', $today)->count();

        $alerts = 0;
        try {
            $alerts = (int) DB::table('digemid_alerts')->where('company_id', $companyId)->where('status', 'active')->count();
        } catch (\Exception) {}

        $pendienteSunat = (int) DB::table('sales')->where('company_id', $companyId)
            ->whereDate('created_at', $today)
            ->whereIn('sunat_status', ['pendiente_envio', 'pendiente', 'error_envio', 'error'])->count();

        $cnt   = (int)($sales->cnt ?? 0);
        $total = round((float)($sales->total ?? 0), 2);

        return [
            'today_sales'    => $cnt, 'today_revenue' => $total, 'low_stock' => $lowStock,
            'receipts_today' => $receipts, 'active_alerts' => $alerts, 'sunat_pending' => $pendienteSunat,
            'route'          => 'reports',
            'chart'          => [
                'type'   => 'bar', 'title' => 'Resumen de hoy', 'color' => '#3b82f6',
                'labels' => ['Ventas', 'Recetas', 'Bajo stock', 'SUNAT pend.', 'Alertas'],
                'values' => [$cnt, $receipts, $lowStock, $pendienteSunat, $alerts],
            ],
            'summary' => "Ventas: $cnt · S/. " . number_format($total, 2)
                       . " · Recetas: $receipts · Bajo stock: $lowStock"
                       . " · SUNAT pend.: $pendienteSunat · Alertas: $alerts",
        ];
    }

    private function fetchBestsellers(int $companyId): array
    {
        $periodStart = now()->startOfMonth();
        $periodEnd = now()->endOfDay();

        if (!Schema::hasTable('sale_items') || !Schema::hasTable('sales')) {
            return [
                'top_products' => [],
                'route' => 'sales_items',
                'summary' => 'No hay tablas de ventas disponibles.',
            ];
        }

        $rows = DB::table('sale_items as si')
            ->join('sales as s', 's.id', '=', 'si.sale_id')
            ->leftJoin('products as p', 'p.id', '=', 'si.product_id')
            ->leftJoin('categories as c', 'c.id', '=', 'p.category_id')
            ->whereBetween('s.created_at', [$periodStart, $periodEnd])
            ->when(Schema::hasColumn('sales', 'company_id'), fn ($q) => $q->where('s.company_id', $companyId))
            ->where(function ($q) {
                $q->whereNull('s.status')->orWhereNotIn('s.status', ['cancelado', 'cancelada', 'anulado', 'anulada', 'void', 'cancelled']);
            })
            ->selectRaw("COALESCE(MAX(NULLIF(p.name,'')), MAX(NULLIF(si.product_name,'')), 'Producto') as name, COALESCE(MAX(c.name),'Sin categoria') as category, COALESCE(SUM(si.qty),0) as qty, COALESCE(SUM(si.total),0) as total")
            ->groupByRaw("COALESCE(p.id, si.product_id)")
            ->orderByDesc('total')
            ->limit(10)
            ->get();

        return [
            'top_products' => $rows->toArray(),
            'route' => 'sales_items',
            'chart' => [
                'type' => 'hbar',
                'title' => 'Top productos del mes',
                'color' => '#0f766e',
                'labels' => $rows->pluck('name')->map(fn($n) => mb_substr($n, 0, 22))->toArray(),
                'values' => $rows->pluck('qty')->map(fn($v) => (int) $v)->toArray(),
            ],
            'summary' => $rows->count() > 0
                ? 'Top productos del mes: ' . $rows->take(5)->pluck('name')->implode(', ')
                : 'Sin ventas registradas para el periodo actual.',
        ];
    }

    // ── Gemini ────────────────────────────────────────────────────────────────

    private function buildContext(string $intent, array $data, array $guide = [], array $routeDecision = [], array $semantic = []): string
    {
        $date = now()->format('d/m/Y H:i');

        // Persona según el rubro del tenant (farmacia: Eule/botica; market:
        // Kipu/minimarket con enfoque en ventas, stock, tendencias y reportes).
        $persona = BusinessProfile::forTenant()->assistantPersona();
        $systemRole = "Eres {$persona['name']}, el asistente operativo inteligente de {$persona['app']}. "
                    . "Guías al equipo del {$persona['business']} con información clara, precisa y accionable, "
                    . "enfocado en {$persona['focus']}. "
                    . "Siempre respondes en español peruano, de forma empática y profesional. "
                    . "Citas datos concretos del negocio cuando están disponibles.";

        $rules = "REGLAS: Máximo 3 oraciones directas. Cita los números reales. "
               . "Termina siempre con 1 acción concreta ('Te recomiendo ir a...' o 'El siguiente paso es...'). "
               . "Si hay algo urgente (vencimiento próximo, error SUNAT, sin stock), resáltalo con urgencia. "
               . "PROHIBIDO INVENTAR: básate SOLO en los datos entregados; NUNCA inventes ni estimes cifras, nombres ni cantidades. "
               . "Si un dato es 0, está vacío o no aparece, dilo con claridad (por ejemplo 'no se registraron ventas' o 'no tengo ese dato').";

        $lines = [
            $systemRole,
            "Fecha: $date",
            $rules,
            "",
            "=== DATOS DE LA {$persona['data_label']} ===",
            $data['summary'] ?? '(sin datos disponibles)',
        ];

        if (!empty($routeDecision)) {
            $lines[] = "";
            $lines[] = "=== DECISIÓN DE ENRUTADO ===";
            $lines[] = "kind: " . ($routeDecision['kind'] ?? 'n/a') . " · intent: " . ($routeDecision['intent'] ?? 'n/a') . " · route: " . ($routeDecision['route'] ?? 'n/a') . " · source: " . ($routeDecision['source'] ?? 'local');
        }

        if (!empty($semantic['results'])) {
            $lines[] = "";
            $lines[] = "=== RESULTADOS SEMÁNTICOS ===";
            foreach (array_slice((array) $semantic['results'], 0, 4) as $row) {
                $lines[] = "  - " . ($row['query'] ?? $row['question'] ?? 'Consulta') . " · " . ($row['route'] ?? 'reports') . " · score " . round((float) ($row['score'] ?? 0), 2);
            }
        }

        switch ($intent) {
            case 'sales':
                if (!empty($data['by_day'])) {
                    $lines[] = "Detalle por día:";
                    foreach ($data['by_day'] as $d) {
                        $d = (object)$d;
                        $lines[] = "  {$d->day}: {$d->cnt} ventas · S/. " . number_format($d->total, 2);
                    }
                }
                break;
            case 'bestsellers':
                if (!empty($data['top_products'])) {
                    $lines[] = "Top productos:";
                    foreach (array_slice((array)$data['top_products'], 0, 8) as $p) {
                        $p = (object) $p;
                        $lines[] = "  {$p->name}: {$p->qty} unid. · S/. " . number_format((float) ($p->total ?? 0), 2);
                    }
                }
                break;
            case 'stock':
                if (!empty($data['low_stock'])) {
                    $lines[] = "Productos bajo mínimo:";
                    foreach (array_slice((array)$data['low_stock'], 0, 8) as $p) {
                        $p = (object)$p;
                        $lines[] = "  {$p->name}: stock {$p->stock} / mín " . ($p->min_stock ?? 10);
                    }
                }
                break;
            case 'expiring':
                if (!empty($data['lots'])) {
                    $lines[] = "Lotes por vencer:";
                    foreach (array_slice((array)$data['lots'], 0, 8) as $l) {
                        $l = (object)$l;
                        $daysLeft = max(0, (int)round((strtotime($l->expiry) - time()) / 86400));
                        $lines[] = "  {$l->product_name} (lote: " . ($l->lote ?? 'N/A') . "): vence {$l->expiry} ({$daysLeft} días) · {$l->qty} unid.";
                    }
                }
                break;
            case 'cashsession':
                if (!empty($data['sessions'])) {
                    $lines[] = "Cajas abiertas:";
                    foreach ((array)$data['sessions'] as $s) {
                        $s = (object)$s;
                        $lines[] = "  Terminal: " . ($s->terminal_code ?? 'N/A') . " · Apertura: " . ($s->opening_amount ?? 0) . " · Por: " . ($s->opened_by_name ?? 'N/A');
                    }
                }
                break;
            case 'sunat_docs':
                $lines[] = "Detalles SUNAT 7 días:";
                $lines[] = "  Aceptados: " . ($data['aceptado'] ?? 0);
                $lines[] = "  Pendientes: " . ($data['pendiente'] ?? 0);
                $lines[] = "  Con error: " . ($data['error'] ?? 0);
                $lines[] = "  Anulados: " . ($data['anulado'] ?? 0);
                if (($data['error'] ?? 0) > 0) {
                    $lines[] = "⚠️ HAY DOCUMENTOS CON ERROR. Requieren atención inmediata en SUNAT.";
                }
                break;
            case 'birthdays':
                if (!empty($data['upcoming'])) {
                    $lines[] = "Cumpleaños próximos:";
                    foreach (array_slice((array)$data['upcoming'], 0, 8) as $c) {
                        $c = (object)$c;
                        $lines[] = "  {$c->name}: {$c->label}" . ($c->phone ? " · Tel: {$c->phone}" : '');
                    }
                }
                break;
            case 'alerts':
                if (!empty($data['alerts'])) {
                    $lines[] = "Alertas activas:";
                    foreach (array_slice((array)$data['alerts'], 0, 5) as $a) {
                        $a = (object)$a;
                        $lines[] = "  {$a->product_name}: {$a->alert_type} · lote {$a->lot}";
                    }
                }
                break;
        }

        if (!empty($guide)) {
            $lines[] = "";
            $lines[] = "Guía activa: " . $this->formatGuideContext($guide);
        }

        return implode("\n", $lines);
    }

    private function resolveIntentFromDecision(array $routeDecision, array $semantic, string $query): string
    {
        $route = (string) ($routeDecision['route'] ?? '');
        $intent = (string) ($routeDecision['intent'] ?? '');
        $kind = (string) ($routeDecision['kind'] ?? '');

        $routeMap = [
            'sales' => 'sales',
            'sales_daily' => 'sales',
            'sales_items' => 'bestsellers',
            'bestsellers' => 'bestsellers',
            'purchases_report' => 'combined',
            'expiring_products' => 'expiring',
            'cash' => 'cashsession',
            'cash_open' => 'cashsession',
            'cash_close' => 'cashsession',
            'billing' => 'sunat_docs',
            'customers' => 'birthdays',
            'diagnostics' => 'combined',
            'inventory' => 'stock',
            'digemid' => 'alerts',
            'reports' => 'combined',
        ];

        if ($kind === 'clinical') {
            return 'combined';
        }

        // El clasificador local por palabras clave es determinista: para consultas de
        // negocio con un intent claro (p.ej. "¿Qué productos vencen pronto?" → expiring)
        // tiene prioridad sobre la clasificación del LLM, que puede caer en un genérico
        // "reports"/"combined" para consultas que sí tienen un intent específico.
        $localIntent = $this->classifyIntent($query);
        if ($localIntent !== 'nav') {
            return $localIntent;
        }

        if ($intent && in_array($intent, ['sales', 'stock', 'receipts', 'alerts', 'combined', 'expiring', 'bestsellers', 'cashsession', 'sunat_docs', 'birthdays'], true)) {
            return $intent;
        }

        if ($route && isset($routeMap[$route])) {
            return $routeMap[$route];
        }

        if (!empty($semantic['route']) && isset($routeMap[(string) $semantic['route']])) {
            return $routeMap[(string) $semantic['route']];
        }

        return 'combined';
    }

    private function buildActionItems(string $intent, array $routeDecision, array $data, array $semantic): array
    {
        $actions = [];
        $route = (string) ($routeDecision['route'] ?? '');
        $actions[] = [
            'label' => 'Abrir vista',
            'route' => $route ?: $this->routeForIntent($intent),
            'kind' => 'navigate',
        ];

        if ($intent === 'sales') {
            $actions[] = ['label' => 'Ventas de hoy', 'route' => 'sales_daily', 'kind' => 'navigate'];
            $actions[] = ['label' => 'Excel hoy', 'url' => '/api/reports/sales/export?period=today&format=xls', 'kind' => 'download'];
            $actions[] = ['label' => 'PDF hoy', 'url' => '/api/reports/sales/export?period=today&format=pdf', 'kind' => 'download'];
            $actions[] = ['label' => 'Excel semana', 'url' => '/api/reports/sales/export?period=week&format=xls', 'kind' => 'download'];
            $actions[] = ['label' => 'PDF semana', 'url' => '/api/reports/sales/export?period=week&format=pdf', 'kind' => 'download'];
        } elseif ($intent === 'bestsellers') {
            $actions[] = ['label' => 'Abrir top productos', 'route' => 'sales_items', 'kind' => 'navigate'];
            $actions[] = ['label' => 'Excel top productos', 'url' => '/api/reports/bestsellers/export?format=xls&period=month', 'kind' => 'download'];
            $actions[] = ['label' => 'PDF top productos', 'url' => '/api/reports/bestsellers/export?format=pdf&period=month', 'kind' => 'download'];
        } elseif ($intent === 'expiring') {
            $actions[] = ['label' => 'PDF por vencer', 'url' => '/api/reports/expiring-products/export?format=pdf&scope=upcoming&days=90', 'kind' => 'download'];
            $actions[] = ['label' => 'Excel por vencer', 'url' => '/api/reports/expiring-products/export?format=xls&scope=upcoming&days=90', 'kind' => 'download'];
            $actions[] = ['label' => 'Abrir vista', 'route' => 'expiring_products', 'kind' => 'navigate'];
        } elseif ($intent === 'cashsession') {
            $actions[] = ['label' => 'Abrir caja', 'route' => 'cash', 'kind' => 'navigate'];
            $actions[] = ['label' => 'Cerrar caja', 'route' => 'cash', 'kind' => 'navigate'];
            $actions[] = ['label' => 'Arqueo', 'route' => 'cash', 'kind' => 'navigate'];
        } elseif ($intent === 'combined') {
            $actions[] = ['label' => 'Dashboard', 'route' => 'reports', 'kind' => 'navigate'];
            $actions[] = ['label' => 'Ventas', 'route' => 'sales', 'kind' => 'navigate'];
            $actions[] = ['label' => 'Compras', 'route' => 'purchases_report', 'kind' => 'navigate'];
        }

        if (!empty($semantic['products'])) {
            $actions[] = [
                'label' => 'Ver productos sugeridos',
                'route' => 'pos',
                'kind' => 'navigate',
            ];
        }

        $unique = [];
        foreach ($actions as $item) {
            $key = ($item['label'] ?? '') . '|' . ($item['route'] ?? '') . '|' . ($item['kind'] ?? '') . '|' . ($item['url'] ?? '');
            $unique[$key] = $item;
        }

        return array_values($unique);
    }

    private function buildReportCards(string $intent, array $semantic, array $data, array $routeDecision): array
    {
        $catalog = [
            ['id' => 'sales_daily', 'title' => 'Ventas del día', 'description' => 'Corte diario, tickets y ticket promedio.', 'badge' => 'Ventas', 'route' => 'sales_daily'],
            ['id' => 'sales_week', 'title' => 'Ventas de la semana', 'description' => 'Evolución de los últimos 7 días.', 'badge' => 'Ventas', 'route' => 'sales_daily'],
            ['id' => 'sales_month', 'title' => 'Ventas del mes', 'description' => 'Resumen mensual con tendencia y totales.', 'badge' => 'Ventas', 'route' => 'sales'],
            ['id' => 'sales_items', 'title' => 'Items POS', 'description' => 'Detalle por línea, producto y lote.', 'badge' => 'POS', 'route' => 'sales_items'],
            ['id' => 'bestsellers', 'title' => 'Productos más vendidos', 'description' => 'Ranking por unidades, ventas o margen.', 'badge' => 'Ranking', 'route' => 'sales_items'],
            ['id' => 'purchases_report', 'title' => 'Reporte de compras', 'description' => 'Órdenes, proveedores y recepción.', 'badge' => 'Compras', 'route' => 'purchases_report'],
            ['id' => 'expiring_products', 'title' => 'Productos por caducar', 'description' => 'Lotes próximos a vencer o vencidos.', 'badge' => 'Caducidad', 'route' => 'expiring_products'],
            ['id' => 'cash', 'title' => 'Caja y arqueo', 'description' => 'Apertura, cierre y diferencias de turno.', 'badge' => 'Caja', 'route' => 'cash'],
            ['id' => 'billing', 'title' => 'SUNAT / CDR', 'description' => 'Pendientes, aceptados y documentos con error.', 'badge' => 'SUNAT', 'route' => 'billing'],
            ['id' => 'inventory', 'title' => 'Inventario', 'description' => 'Stock, quiebres y lotes críticos.', 'badge' => 'Stock', 'route' => 'inventory'],
            ['id' => 'customers', 'title' => 'Clientes y fidelización', 'description' => 'Cumpleaños y recompra.', 'badge' => 'Clientes', 'route' => 'customers'],
            ['id' => 'digemid', 'title' => 'Alertas DIGEMID', 'description' => 'Bloqueos, cuarentena y trazabilidad.', 'badge' => 'DIGEMID', 'route' => 'digemid'],
            ['id' => 'compliance', 'title' => 'Cumplimiento', 'description' => 'Formatos y registros sanitarios.', 'badge' => 'Cumplimiento', 'route' => 'compliance'],
        ];

        $route = (string) ($routeDecision['route'] ?? '');
        $search = $this->norm($route . ' ' . $intent . ' ' . (string) ($semantic['route'] ?? ''));

        $cards = array_map(function ($item) use ($intent, $route, $search) {
            $score = 1;
            if (($item['route'] ?? '') === $route) $score += 4;
            if (($item['id'] ?? '') === $intent) $score += 3;
            if (in_array($item['route'] ?? '', ['sales', 'sales_daily', 'sales_items', 'purchases_report', 'expiring_products', 'cash', 'billing', 'inventory'], true)) {
                $score += 1;
            }
            if (str_contains($search, $this->norm((string) ($item['id'] ?? '')))) {
                $score += 2;
            }
            $item['score'] = $score;
            return $item;
        }, $catalog);

        usort($cards, function ($a, $b) {
            $cmp = ($b['score'] ?? 0) <=> ($a['score'] ?? 0);
            if ($cmp !== 0) return $cmp;
            return strcmp((string) ($a['title'] ?? ''), (string) ($b['title'] ?? ''));
        });

        $cards = array_slice($cards, 0, 12);
        return array_map(function ($item) use ($intent) {
            return [
                'id' => (string) ($item['id'] ?? md5((string) ($item['title'] ?? 'card'))),
                'title' => (string) ($item['title'] ?? 'Reporte'),
                'description' => (string) ($item['description'] ?? 'Abrir reporte'),
                'badge' => (string) ($item['badge'] ?? 'Reporte'),
                'route' => (string) ($item['route'] ?? $this->routeForIntent($intent)),
            ];
        }, $cards);
    }

    private function routeForIntent(string $intent): string
    {
        return match ($intent) {
            'sales' => 'sales_daily',
            'expiring' => 'expiring_products',
            'bestsellers' => 'sales_items',
            'cashsession' => 'cash',
            'sunat_docs' => 'billing',
            'birthdays' => 'customers',
            'stock' => 'inventory',
            'alerts' => 'digemid',
            default => 'reports',
        };
    }

    private function callGemini(string $query, string $context): ?string
    {
        if (!$this->geminiKey) return null;
        $prompt = $context . "\n\nPREGUNTA: " . $query;
        $result = $this->callGeminiModel($this->model, $prompt, 250, 0.3);
        if ($result !== null) return $result;
        return $this->callGeminiModel($this->fallbackModel, $prompt, 250, 0.3);
    }

    private function callGeminiModel(string $model, string $prompt, int $maxTokens = 250, float $temp = 0.3, float $httpTimeout = 10): ?string
    {
        try {
            $url = "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$this->geminiKey}";
            $res = Http::timeout($httpTimeout)->post($url, [
                'contents'         => [['parts' => [['text' => $prompt]]]],
                'generationConfig' => ['maxOutputTokens' => $maxTokens, 'temperature' => $temp],
            ]);
            if (!$res->successful()) {
                Log::warning("Eule model {$model} HTTP {$res->status()}");
                return null;
            }
            return $this->extractGeminiText($res->json('candidates.0.content.parts') ?? []);
        } catch (\Exception $e) {
            Log::warning("Eule model {$model} exception: " . $e->getMessage());
            return null;
        }
    }

    private function extractGeminiText(array $parts): ?string
    {
        foreach ($parts as $part) {
            if (($part['thought'] ?? false) === true) continue;
            $text = $part['text'] ?? null;
            return $text !== null ? $this->sanitizeUtf8($text) : null;
        }
        $text = $parts[0]['text'] ?? null;
        return $text !== null ? $this->sanitizeUtf8($text) : null;
    }

    private function sanitizeUtf8(?string $s): ?string
    {
        if ($s === null) return null;
        $clean = @iconv('UTF-8', 'UTF-8//IGNORE', $s);
        return $clean !== false ? $clean : $s;
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private function resolveCompany(): int
    {
        try {
            if (app()->has('tenant') && app('tenant')) return app('tenant')->id ?? 1;
        } catch (\Exception) {}
        return 1;
    }

    private function formatGuideContext(array $guide): string
    {
        $stringify = function ($value): string {
            if (is_bool($value)) return $value ? 'true' : 'false';
            if (is_scalar($value) || $value === null) return trim((string) $value);
            return json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) ?: '';
        };

        if (array_is_list($guide)) {
            $items = array_values(array_filter(array_map($stringify, $guide)));
            return $items ? implode(' → ', $items) : 'sin detalle';
        }

        $parts = [];
        foreach ([
            'id' => 'id',
            'title' => 'título',
            'route' => 'ruta',
            'module' => 'módulo',
            'badge' => 'etiqueta',
            'assistant_goal' => 'objetivo',
            'step_index' => 'paso',
            'step_label' => 'paso actual',
            'opening' => 'apertura',
            'expected_answer' => 'respuesta esperada',
        ] as $key => $label) {
            if (!array_key_exists($key, $guide) || $guide[$key] === null || $guide[$key] === '') {
                continue;
            }
            if (is_array($guide[$key]) || is_object($guide[$key])) {
                continue;
            }
            $parts[] = "{$label}: " . $stringify($guide[$key]);
        }

        if (!empty($guide['follow_ups']) && is_array($guide['follow_ups'])) {
            $followUps = array_values(array_filter(array_map($stringify, array_slice($guide['follow_ups'], 0, 3))));
            if ($followUps) {
                $parts[] = 'seguimiento: ' . implode(' | ', $followUps);
            }
        }

        return $parts ? implode(' · ', $parts) : ($stringify($guide) ?: 'sin detalle');
    }

    private function extractJson(string $text): ?array
    {
        if (preg_match('/\{.*\}/s', $text, $m)) {
            $decoded = json_decode($m[0], true);
            return is_array($decoded) ? $decoded : null;
        }
        return null;
    }
}
