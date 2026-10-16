<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * PricingLabController — microapp "Laboratorio de Precios y Promociones" (pricing-lab).
 *
 * Responde tres preguntas que en una botica se pagan caro cuando se responden
 * "al ojo": ¿dónde estoy vendiendo por debajo del costo?, ¿cuánto estoy
 * regalando en descuentos? y ¿qué pasa si muevo este precio?
 *
 * REGLAS DE ORO
 * ─────────────
 * 1. **La IA redacta, NUNCA calcula.** Todos los números salen de SQL
 *    tenant-scoped sobre PostgreSQL. A Gemini se le manda un JSON ya calculado
 *    y solo devuelve narrativa; sin API key la respuesta marca ai:false y el
 *    texto se arma con plantillas sobre los MISMOS números.
 * 2. **Dato histórico ≠ proyección.** Todo lo que es estimación va etiquetado
 *    (`tipo` => 'estimacion') y con su supuesto explícito al lado. Esto toca el
 *    precio de venta de un negocio real: no se promete nada.
 * 3. **Sin evidencia no hay número.** La elasticidad solo se reporta cuando el
 *    producto se vendió a ≥2 precios distintos con suficientes observaciones en
 *    cada nivel; si no, se devuelve `sin evidencia suficiente` y punto. Tampoco
 *    se sugiere precio sobre productos sin costo registrado o sin rotación.
 *
 * Cada bloque degrada solo: si falta una tabla o columna opcional
 * (discount_amount, gross_total, discount_total, status de producto) esa parte
 * va en cero y el resto de la respuesta se entrega igual.
 */
class PricingLabController extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG = 'pricing-lab';
    private const APP_NAME = 'Laboratorio de Precios y Promociones';

    /** TTL del bloque pesado del overview (40 min) y del texto de IA (45 min). */
    private const DATA_TTL = 2400;
    private const AI_TTL = 2700;

    /** Umbrales de salud del margen. */
    private const LOW_MARGIN = 0.15;      // margen < 15% = sospechosamente bajo
    private const DEFAULT_TARGET = 0.25;  // margen objetivo por defecto
    private const MAX_PRICE_UP = 0.15;    // tope de alza sugerida (+15%), nada de disparates

    /** Evidencia mínima para hablar de elasticidad. */
    private const ELA_MIN_OBS_LEVEL = 3;   // ventas mínimas EN CADA nivel de precio
    private const ELA_MIN_OBS_TOTAL = 8;   // ventas mínimas del producto en el periodo
    private const ELA_MIN_SPREAD = 0.03;   // diferencia mínima entre precios (3%)

    /** Rotación mínima para atreverse a sugerir un precio (unidades/mes). */
    private const MIN_ROTATION = 1.0;
    /** Precio absoluto máximo para considerar "poco riesgo" subir. */
    private const LOW_RISK_PRICE = 60.0;

    // ════════════════════════════════════════════════════════════════════════
    // Endpoints
    // ════════════════════════════════════════════════════════════════════════

    /** GET /apphub/apps/pricing-lab/overview?months=12&margen_objetivo=25&refresh=0 */
    public function overview(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $months  = max(1, min(36, (int) $request->query('months', 12)));
        $target  = max(0.05, min(0.60, ((float) $request->query('margen_objetivo', 25)) / 100));
        $limit   = max(5, min(200, (int) $request->query('limit', 50)));
        $refresh = (string) $request->query('refresh', '0') === '1';

        [$from, $to] = $this->window($months);

        $cacheKey = 'pricing_lab:overview:' . $cid . ':' . $months . ':' . round($target * 100) . ':' . $limit;
        if ($refresh) Cache::forget($cacheKey);

        $payload = Cache::get($cacheKey);
        if (! is_array($payload)) {
            $payload = $this->buildOverview($cid, $from, $to, $months, $target, $limit);
            Cache::put($cacheKey, $payload, self::DATA_TTL);
        }

        // ── Narrativa (la IA solo ve indicadores ya calculados) ──────────────
        $k = $payload['kpis'];
        $contexto = [
            'periodo_meses'            => $months,
            'margen_objetivo_pct'      => round($target * 100, 1),
            'margen_promedio_pct'      => $k['margen_promedio_pct'],
            'productos_bajo_costo'     => $k['productos_bajo_costo'],
            'perdida_bajo_costo'       => $k['perdida_bajo_costo'],
            'productos_margen_bajo'    => $k['productos_margen_bajo'],
            'descuento_regalado'       => $k['descuento_regalado'],
            'descuento_pct_venta'      => $k['descuento_pct_venta'],
            'oportunidad_estimada'     => $k['oportunidad_estimada'],
            'productos_sin_costo'      => $k['productos_sin_costo'],
            'peores_bajo_costo'        => array_map(
                fn ($r) => ['producto' => $r['name'], 'precio' => $r['price'], 'costo' => $r['cost'], 'perdida' => $r['perdida']],
                array_slice($payload['margen_negativo'], 0, 3)
            ),
            'mejores_sugerencias'      => array_map(
                fn ($r) => ['producto' => $r['name'], 'de' => $r['price'], 'a' => $r['precio_sugerido'], 'impacto_estimado' => $r['impacto_estimado']],
                array_slice($payload['sugerencias'], 0, 3)
            ),
        ];

        $aiKey = 'pricing_lab:overview_ai:' . $cid . ':' . $months . ':' . round($target * 100);
        if ($refresh) Cache::forget($aiKey);
        $texto = Cache::get($aiKey);
        if (! is_string($texto) || $texto === '') {
            $texto = $this->narrate(
                'el asesor de precios de una botica peruana que le habla claro al dueño y jamás promete resultados',
                $contexto,
                'redacta 4 o 5 frases: dónde se está yendo la plata (productos bajo costo y descuentos), qué tan sano está el margen y por dónde conviene empezar a corregir. '
                . 'Deja claro que las cifras de oportunidad son ESTIMACIONES que asumen que el volumen se mantiene, no una promesa. No repitas todos los números, elige los que más pesan.',
                380
            );
            if (is_string($texto) && $texto !== '') Cache::put($aiKey, $texto, self::AI_TTL);
        }
        $ai = is_string($texto) && $texto !== '';
        if (! $ai) $texto = $this->plantillaOverview($payload, $target, $months);

        return response()->json(array_merge($payload, [
            'generado_en' => Carbon::now()->toIso8601String(),
            'ai'          => $ai,
            'resumen'     => $texto,
            'periodo'     => [
                'meses' => $months,
                'desde' => $from->toDateString(),
                'hasta' => $to->toDateString(),
            ],
            'parametros'  => [
                'margen_objetivo_pct' => round($target * 100, 1),
                'tope_alza_pct'       => round(self::MAX_PRICE_UP * 100, 1),
                'margen_bajo_pct'     => round(self::LOW_MARGIN * 100, 1),
                'limite'              => $limit,
            ],
        ]));
    }

    /** GET /apphub/apps/pricing-lab/elasticity?months=12&limit=30 */
    public function elasticity(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $months  = max(1, min(36, (int) $request->query('months', 12)));
        $limit   = max(5, min(100, (int) $request->query('limit', 30)));
        $refresh = (string) $request->query('refresh', '0') === '1';

        [$from, $to] = $this->window($months);

        $cacheKey = 'pricing_lab:elasticity:' . $cid . ':' . $months . ':' . $limit;
        if ($refresh) Cache::forget($cacheKey);

        $out = Cache::get($cacheKey);
        if (! is_array($out)) {
            $out = $this->buildElasticity($cid, $from, $to, $limit);
            Cache::put($cacheKey, $out, self::DATA_TTL);
        }

        return response()->json(array_merge($out, [
            'generado_en' => Carbon::now()->toIso8601String(),
            'periodo'     => ['meses' => $months, 'desde' => $from->toDateString(), 'hasta' => $to->toDateString()],
        ]));
    }

    /** GET /apphub/apps/pricing-lab/simulate?product_id=123&price=12.50&months=12 */
    public function simulate(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $productId = (int) $request->query('product_id', 0);
        $nuevo     = round((float) $request->query('price', 0), 2);
        $months    = max(1, min(36, (int) $request->query('months', 12)));

        if ($productId <= 0) {
            return response()->json(['message' => 'Falta el producto a simular.'], 422);
        }
        if ($nuevo <= 0) {
            return response()->json(['message' => 'El precio a simular debe ser mayor que cero.'], 422);
        }

        [$from, $to] = $this->window($months);

        try {
            $p = DB::selectOne(
                "SELECT p.id, p.name, COALESCE(p.price,0) AS price, COALESCE(p.cost,0) AS cost, COALESCE(p.stock,0) AS stock
                 FROM products p WHERE p.id = ? AND p.company_id = ? LIMIT 1",
                [$productId, $cid]
            );
        } catch (\Throwable $e) {
            Log::warning('PricingLab simulate producto: ' . $e->getMessage());
            $p = null;
        }
        if (! $p) {
            return response()->json(['message' => 'Producto no encontrado en tu empresa.'], 404);
        }

        $precio = (float) $p->price;
        $costo  = (float) $p->cost;

        // Volumen histórico REAL del periodo (esto es dato, no estimación).
        $hist = $this->historicoProducto($cid, $productId, $from, $to);
        $unidades = (float) $hist['unidades'];

        $margenActual = $precio > 0 ? ($precio - $costo) / $precio : null;
        $margenNuevo  = ($nuevo - $costo) / $nuevo;
        $deltaPct     = $precio > 0 ? ($nuevo - $precio) / $precio : null;

        // Elasticidad observada del producto (si la hay). Nunca se inventa.
        $ela = $this->elasticidadProducto($cid, $productId, $from, $to);

        $escenarios = $this->escenarios($unidades, $precio, $nuevo, $costo, $deltaPct, $ela);

        // Punto de equilibrio: cuántas unidades necesitas al precio nuevo para
        // igualar la utilidad histórica. Es aritmética pura, no una proyección.
        $utilidadActual = ($precio - $costo) * $unidades;
        $margenUnitNuevo = $nuevo - $costo;
        $breakeven = null;
        $breakevenVarPct = null;
        if ($margenUnitNuevo > 0 && $unidades > 0) {
            $breakeven = $utilidadActual > 0 ? $utilidadActual / $margenUnitNuevo : 0.0;
            $breakevenVarPct = round((($breakeven - $unidades) / $unidades) * 100, 1);
            $breakeven = round($breakeven, 1);
        }

        $avisos = [];
        if ($costo <= 0) {
            $avisos[] = 'Este producto no tiene costo registrado, así que el margen mostrado no es confiable. Registra el costo antes de decidir el precio.';
        }
        if ($nuevo < $costo && $costo > 0) {
            $avisos[] = 'Ese precio queda POR DEBAJO del costo: cada unidad vendida te haría perder S/ ' . number_format($costo - $nuevo, 2) . '.';
        }
        if ($unidades <= 0) {
            $avisos[] = 'No hay ventas de este producto en el periodo, por lo que no se puede proyectar utilidad: solo se muestra el margen.';
        } elseif ($hist['ventas'] < self::ELA_MIN_OBS_TOTAL) {
            $avisos[] = 'Hay pocas ventas registradas (' . (int) $hist['ventas'] . ') en el periodo: tómalo como referencia gruesa.';
        }
        if ($deltaPct !== null && abs($deltaPct) > 0.30) {
            $avisos[] = 'Es un cambio de precio grande (' . round($deltaPct * 100, 1) . '%). Mientras más grande el salto, menos sirve el histórico para anticipar la reacción del cliente.';
        }

        return response()->json([
            'generado_en' => Carbon::now()->toIso8601String(),
            'producto'    => [
                'id'    => (int) $p->id,
                'name'  => (string) $p->name,
                'stock' => (float) $p->stock,
            ],
            'periodo' => ['meses' => $months, 'desde' => $from->toDateString(), 'hasta' => $to->toDateString()],

            // ── Dato histórico (hecho) ───────────────────────────────────────
            'historico' => [
                'tipo'                  => 'dato',
                'unidades'              => round($unidades, 2),
                'unidades_por_mes'      => round($unidades / max(1, $months), 2),
                'ventas'                => (int) $hist['ventas'],
                'ingreso'               => round((float) $hist['ingreso'], 2),
                'precio_promedio_real'  => $hist['precio_promedio'] !== null ? round((float) $hist['precio_promedio'], 2) : null,
                'utilidad_estimada'     => round($utilidadActual, 2),
                'nota'                  => 'Unidades e ingreso son ventas reales del periodo. La utilidad usa el costo actual registrado del producto.',
            ],

            // ── Márgenes (aritmética sobre precio/costo) ─────────────────────
            'margen_actual' => [
                'tipo'            => 'dato',
                'precio'          => round($precio, 2),
                'costo'           => round($costo, 2),
                'margen_unitario' => round($precio - $costo, 2),
                'margen_pct'      => $margenActual !== null ? round($margenActual * 100, 1) : null,
            ],
            'margen_nuevo' => [
                'tipo'            => 'dato',
                'precio'          => round($nuevo, 2),
                'costo'           => round($costo, 2),
                'margen_unitario' => round($nuevo - $costo, 2),
                'margen_pct'      => round($margenNuevo * 100, 1),
                'variacion_precio_pct' => $deltaPct !== null ? round($deltaPct * 100, 1) : null,
            ],

            // ── Proyección (estimación, con supuesto explícito) ──────────────
            'escenarios'  => $escenarios,
            'equilibrio'  => [
                'tipo'                 => 'dato',
                'unidades_necesarias'  => $breakeven,
                'variacion_pct'        => $breakevenVarPct,
                'nota'                 => $breakeven === null
                    ? 'No calculable: se necesita margen positivo al precio nuevo y ventas históricas.'
                    : 'Al precio nuevo necesitas vender ' . $breakeven . ' unidades para ganar lo mismo que ganaste en el periodo. Esto es aritmética, no una predicción.',
            ],
            'elasticidad' => $ela,
            'avisos'      => $avisos,
            'supuestos'   => [
                'Todo escenario asume que el costo se mantiene en S/ ' . number_format($costo, 2) . '.',
                'El volumen base son las ' . round($unidades, 2) . ' unidades vendidas en los últimos ' . $months . ' meses.',
                $ela['con_evidencia']
                    ? 'La reacción del cliente usa la elasticidad observada en TUS ventas (' . $ela['elasticidad'] . '), calculada sobre ' . $ela['observaciones'] . ' ventas a ' . $ela['niveles_precio'] . ' precios distintos.'
                    : 'No hay evidencia suficiente de cómo reacciona tu cliente a este precio, así que los escenarios usan sensibilidades genéricas de referencia (no medidas en tu botica).',
                'No se consideran quiebres de stock, estacionalidad, competencia ni promociones. Son proyecciones aritméticas, NO una promesa de resultado.',
            ],
            'disclaimer'  => 'Simulación referencial. Los márgenes son exactos; las utilidades proyectadas son estimaciones basadas en supuestos. Prueba el precio nuevo unas semanas y compara antes de darlo por bueno.',
        ]);
    }

    // ════════════════════════════════════════════════════════════════════════
    // 1) Overview: salud del margen, descuentos y sugerencias
    // ════════════════════════════════════════════════════════════════════════

    private function buildOverview(int $cid, Carbon $from, Carbon $to, int $months, float $target, int $limit): array
    {
        $rows = $this->productMetrics($cid, $from, $to);

        $margenNegativo = [];
        $margenBajo     = [];
        $sugerencias    = [];

        $revTotal = 0.0; $cogsTotal = 0.0;
        $sinCosto = 0; $conCosto = 0;
        $sumMargenPond = 0.0; $sumUnid = 0.0;

        foreach ($rows as $r) {
            $price = (float) $r->price;
            $cost  = (float) $r->cost;
            $qty   = (float) $r->qty;
            $rev   = (float) $r->revenue;

            if ($price <= 0) continue;
            if ($cost <= 0) { $sinCosto++; continue; }
            $conCosto++;

            $revTotal  += $rev;
            $cogsTotal += $qty * $cost;
            $sumMargenPond += (($price - $cost) / $price) * $qty;
            $sumUnid += $qty;

            $margen = ($price - $cost) / $price;
            $rotMes = $qty / max(1, $months);

            $base = [
                'id'         => (int) $r->id,
                'name'       => (string) $r->name,
                'code'       => (string) ($r->code ?? ''),
                'price'      => round($price, 2),
                'cost'       => round($cost, 2),
                'stock'      => round((float) $r->stock, 2),
                'unidades'   => round($qty, 2),
                'rotacion_mes' => round($rotMes, 2),
                'ingreso'    => round($rev, 2),
                'margen_pct' => round($margen * 100, 1),
            ];

            // (a) Margen NEGATIVO: vendes por debajo del costo. Fuga directa.
            if ($price < $cost) {
                $perdidaUnit = $cost - $price;
                $margenNegativo[] = $base + [
                    'perdida_unitaria' => round($perdidaUnit, 2),
                    'perdida'          => round($perdidaUnit * $qty, 2), // dato: unidades ya vendidas
                    'tipo_perdida'     => 'dato',
                    'precio_minimo'    => round($cost, 2),
                    'precio_sugerido'  => $this->precioComercial($cost / max(0.01, 1 - $target)),
                    'severidad'        => $qty > 0 ? 'alta' : 'media',
                    'detalle'          => $qty > 0
                        ? 'Ya vendiste ' . round($qty, 0) . ' unidades bajo costo en el periodo.'
                        : 'Aún no se ha vendido en el periodo, pero el precio está mal puesto.',
                ];
                continue;
            }

            // (b) Margen sospechosamente bajo (0% – 15%).
            if ($margen < self::LOW_MARGIN) {
                $precioPiso = $cost / (1 - self::LOW_MARGIN);
                $margenBajo[] = $base + [
                    'precio_piso_15'    => $this->precioComercial($precioPiso),
                    'brecha_unitaria'   => round(max(0, $precioPiso - $price), 2),
                    'margen_soles'      => round(($price - $cost) * $qty, 2),
                    'brecha_estimada'   => round(max(0, $precioPiso - $price) * $qty, 2),
                    'tipo_brecha'       => 'estimacion',
                    'severidad'         => $margen < 0.05 ? 'alta' : 'media',
                ];
            }

            // (c) Sugerencia de precio: solo donde subir es de bajo riesgo.
            if ($margen < $target && $rotMes >= self::MIN_ROTATION && $qty >= 6) {
                $porMargen = $cost / (1 - $target);
                $tope      = $price * (1 + self::MAX_PRICE_UP);
                $sug       = $this->precioComercial(min($porMargen, $tope));
                if ($sug > $price + 0.049) {
                    $subidaPct = ($sug - $price) / $price;
                    $riesgo = ($rotMes >= 3 && $price <= self::LOW_RISK_PRICE && $subidaPct <= 0.08) ? 'bajo'
                        : (($rotMes >= self::MIN_ROTATION && $price <= self::LOW_RISK_PRICE) ? 'medio' : 'alto');
                    if ($riesgo !== 'alto') {
                        $sugerencias[] = $base + [
                            'precio_sugerido'    => $sug,
                            'subida_pct'         => round($subidaPct * 100, 1),
                            'margen_nuevo_pct'   => round((($sug - $cost) / $sug) * 100, 1),
                            'impacto_estimado'   => round(($sug - $price) * $qty, 2),
                            'impacto_mensual'    => round((($sug - $price) * $qty) / max(1, $months), 2),
                            'tipo_impacto'       => 'estimacion',
                            'riesgo'             => $riesgo,
                            'alcanza_objetivo'   => $porMargen <= $tope,
                            'supuesto'           => 'Asume que se siguen vendiendo las mismas ' . round($qty, 0) . ' unidades. Si el cliente se va a la competencia, el impacto real es menor.',
                        ];
                    }
                }
            }
        }

        usort($margenNegativo, fn ($a, $b) => $b['perdida'] <=> $a['perdida']);
        usort($margenBajo,     fn ($a, $b) => $b['brecha_estimada'] <=> $a['brecha_estimada']);
        usort($sugerencias,    fn ($a, $b) => $b['impacto_estimado'] <=> $a['impacto_estimado']);

        $perdidaBajoCosto = array_sum(array_column($margenNegativo, 'perdida'));
        $oportunidad      = array_sum(array_column($sugerencias, 'impacto_estimado'));

        $descuentos = $this->descuentos($cid, $from, $to, $limit);

        $margenPromedio = $revTotal > 0 ? (($revTotal - $cogsTotal) / $revTotal) * 100 : null;
        $margenSimple   = $sumUnid > 0 ? ($sumMargenPond / $sumUnid) * 100 : null;

        $kpis = [
            'margen_promedio_pct'   => $margenPromedio !== null ? round($margenPromedio, 1) : null,
            'margen_ponderado_pct'  => $margenSimple !== null ? round($margenSimple, 1) : null,
            'utilidad_bruta'        => round($revTotal - $cogsTotal, 2),
            'ingreso'               => round($revTotal, 2),
            'productos_bajo_costo'  => count($margenNegativo),
            'perdida_bajo_costo'    => round($perdidaBajoCosto, 2),
            'productos_margen_bajo' => count($margenBajo),
            'descuento_regalado'    => $descuentos['total'],
            'descuento_pct_venta'   => $descuentos['pct_sobre_venta'],
            'oportunidad_estimada'  => round($oportunidad, 2),
            'productos_analizados'  => $conCosto,
            'productos_sin_costo'   => $sinCosto,
        ];

        return [
            'kpis'            => $kpis,
            'margen_negativo' => array_slice($margenNegativo, 0, $limit),
            'margen_bajo'     => array_slice($margenBajo, 0, $limit),
            'sugerencias'     => array_slice($sugerencias, 0, $limit),
            'descuentos'      => $descuentos,
            'notas'           => array_values(array_filter([
                'El margen se calcula con el precio de lista y el costo registrados hoy en cada producto: si un costo está desactualizado, el margen también lo estará.',
                'La "pérdida por vender bajo costo" es dato histórico: son unidades que YA se vendieron por debajo del costo en el periodo.',
                'Los impactos de las sugerencias son ESTIMACIONES que asumen que el volumen no cambia. No son una promesa.',
                $sinCosto > 0 ? $sinCosto . ' producto(s) quedaron fuera del análisis por no tener costo registrado.' : null,
            ])),
        ];
    }

    /** Métricas por producto: precio/costo actual + ventas del periodo. */
    private function productMetrics(int $cid, Carbon $from, Carbon $to): array
    {
        $hasDisc  = $this->hasCol('sale_items', 'discount_amount');
        $discExpr = $hasDisc ? 'SUM(COALESCE(si.discount_amount,0))' : '0';
        $codeExpr = $this->hasCol('products', 'code') ? 'p.code' : "'' AS code";
        $statusFilter = $this->hasCol('products', 'status')
            ? " AND COALESCE(lower(p.status),'ok') NOT IN ('inactivo','inactive','eliminado','deleted')"
            : '';

        try {
            return DB::select(
                "SELECT p.id, p.name, {$codeExpr},
                        COALESCE(p.price,0) AS price,
                        COALESCE(p.cost,0)  AS cost,
                        COALESCE(p.stock,0) AS stock,
                        COALESCE(a.qty,0) AS qty,
                        COALESCE(a.revenue,0) AS revenue,
                        COALESCE(a.descuento,0) AS descuento,
                        COALESCE(a.ventas,0) AS ventas
                 FROM products p
                 LEFT JOIN (
                    SELECT si.product_id,
                           SUM(si.qty)   AS qty,
                           SUM(si.total) AS revenue,
                           {$discExpr}   AS descuento,
                           COUNT(*)      AS ventas
                    FROM sale_items si
                    JOIN sales s ON s.id = si.sale_id
                    WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
                    GROUP BY si.product_id
                 ) a ON a.product_id = p.id
                 WHERE p.company_id = ? AND {$this->notService('p')}{$statusFilter}",
                [$cid, $from, $to, $cid]
            );
        } catch (\Throwable $e) {
            Log::warning('PricingLab productMetrics: ' . $e->getMessage());
            return [];
        }
    }

    // ════════════════════════════════════════════════════════════════════════
    // 2) Descuentos: cuánto se está regalando y qué margen queda
    // ════════════════════════════════════════════════════════════════════════

    private function descuentos(int $cid, Carbon $from, Carbon $to, int $limit): array
    {
        $vacio = [
            'total' => 0.0, 'en_items' => 0.0, 'en_ventas' => 0.0,
            'pct_sobre_venta' => null, 'venta_bruta' => 0.0, 'venta_neta' => 0.0,
            'margen_post_descuento_pct' => null, 'productos' => [],
            'disponible' => false,
            'nota' => 'Tu sistema no registra descuentos por ítem ni por venta, así que este bloque no se puede calcular.',
        ];

        $hasItemDisc = $this->hasCol('sale_items', 'discount_amount');
        $hasSaleDisc = $this->hasCol('sales', 'discount_total');
        if (! $hasItemDisc && ! $hasSaleDisc) return $vacio;

        $enItems = 0.0; $enVentas = 0.0; $ventaNeta = 0.0; $productos = [];

        try {
            $tot = DB::selectOne(
                "SELECT COALESCE(SUM(s.total),0) AS neto"
                . ($hasSaleDisc ? ", COALESCE(SUM(s.discount_total),0) AS descuento" : ", 0 AS descuento")
                . " FROM sales s
                   WHERE s.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}",
                [$cid, $from, $to]
            );
            $ventaNeta = (float) ($tot->neto ?? 0);
            $enVentas  = (float) ($tot->descuento ?? 0);
        } catch (\Throwable $e) {
            Log::warning('PricingLab descuentos (sales): ' . $e->getMessage());
        }

        if ($hasItemDisc) {
            try {
                $rows = DB::select(
                    "SELECT si.product_id AS id,
                            MAX(COALESCE(p.name, si.product_name)) AS name,
                            SUM(COALESCE(si.discount_amount,0)) AS descuento,
                            SUM(si.qty)   AS unidades,
                            SUM(si.total) AS neto,
                            MAX(COALESCE(p.cost,0))  AS cost,
                            MAX(COALESCE(p.price,0)) AS price
                     FROM sale_items si
                     JOIN sales s ON s.id = si.sale_id
                     LEFT JOIN products p ON p.id = si.product_id
                     WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
                       AND COALESCE(si.discount_amount,0) > 0
                     GROUP BY si.product_id
                     ORDER BY SUM(COALESCE(si.discount_amount,0)) DESC
                     LIMIT {$limit}",
                    [$cid, $from, $to]
                );

                foreach ($rows as $r) {
                    $neto  = (float) $r->neto;
                    $unid  = (float) $r->unidades;
                    $cost  = (float) $r->cost;
                    $cogs  = $unid * $cost;
                    $margenPost = ($neto > 0 && $cost > 0) ? (($neto - $cogs) / $neto) * 100 : null;
                    $productos[] = [
                        'id'          => (int) $r->id,
                        'name'        => (string) ($r->name ?? 'Producto'),
                        'descuento'   => round((float) $r->descuento, 2),
                        'unidades'    => round($unid, 2),
                        'venta_neta'  => round($neto, 2),
                        'precio'      => round((float) $r->price, 2),
                        'costo'       => round($cost, 2),
                        'margen_post_descuento_pct' => $margenPost !== null ? round($margenPost, 1) : null,
                        'bajo_costo_tras_descuento' => $margenPost !== null && $margenPost < 0,
                        'descuento_pct' => ($neto + (float) $r->descuento) > 0
                            ? round(((float) $r->descuento / ($neto + (float) $r->descuento)) * 100, 1)
                            : null,
                    ];
                }
                $totalItems = DB::selectOne(
                    "SELECT COALESCE(SUM(COALESCE(si.discount_amount,0)),0) AS d
                     FROM sale_items si JOIN sales s ON s.id = si.sale_id
                     WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}",
                    [$cid, $from, $to]
                );
                $enItems = (float) ($totalItems->d ?? 0);
            } catch (\Throwable $e) {
                Log::warning('PricingLab descuentos (items): ' . $e->getMessage());
            }
        }

        // Los dos registros pueden solaparse (descuento de línea vs. de la boleta).
        // Se toma el mayor como "plata regalada" para no inflar la cifra.
        $total = max($enItems, $enVentas);
        $bruta = $ventaNeta + $total;

        $margenPostGlobal = null;
        try {
            $mg = DB::selectOne(
                "SELECT COALESCE(SUM(si.total),0) AS neto,
                        COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0) AS cogs
                 FROM sale_items si
                 JOIN sales s ON s.id = si.sale_id
                 LEFT JOIN products p ON p.id = si.product_id
                 WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}"
                . ($hasItemDisc ? " AND COALESCE(si.discount_amount,0) > 0" : ''),
                [$cid, $from, $to]
            );
            $n = (float) ($mg->neto ?? 0);
            if ($n > 0) $margenPostGlobal = round((($n - (float) ($mg->cogs ?? 0)) / $n) * 100, 1);
        } catch (\Throwable $e) {
            Log::warning('PricingLab descuentos (margen): ' . $e->getMessage());
        }

        return [
            'total'           => round($total, 2),
            'en_items'        => round($enItems, 2),
            'en_ventas'       => round($enVentas, 2),
            'venta_neta'      => round($ventaNeta, 2),
            'venta_bruta'     => round($bruta, 2),
            'pct_sobre_venta' => $bruta > 0 ? round(($total / $bruta) * 100, 2) : null,
            'margen_post_descuento_pct' => $margenPostGlobal,
            'productos'       => $productos,
            'disponible'      => true,
            'tipo'            => 'dato',
            'nota'            => 'Plata efectivamente descontada en el periodo (dato histórico). El descuento por ítem y el de la boleta pueden solaparse: se muestra el mayor de los dos para no inflar la cifra.',
        ];
    }

    // ════════════════════════════════════════════════════════════════════════
    // 3) Elasticidad observada — solo con evidencia real
    // ════════════════════════════════════════════════════════════════════════

    private function buildElasticity(int $cid, Carbon $from, Carbon $to, int $limit): array
    {
        $niveles = $this->nivelesPrecio($cid, $from, $to, null);

        $porProducto = [];
        foreach ($niveles as $n) {
            $pid = (int) $n->product_id;
            if (! isset($porProducto[$pid])) $porProducto[$pid] = [];
            $porProducto[$pid][] = $n;
        }

        $conEvidencia = []; $sinEvidencia = 0; $motivos = [];

        foreach ($porProducto as $pid => $lvls) {
            $res = $this->analizarNiveles($lvls);
            if (! $res['con_evidencia']) {
                $sinEvidencia++;
                $motivos[$res['motivo']] = ($motivos[$res['motivo']] ?? 0) + 1;
                continue;
            }
            $conEvidencia[] = array_merge($res, [
                'id'   => $pid,
                'name' => (string) ($lvls[0]->name ?? 'Producto'),
            ]);
        }

        // Se ordena por evidencia (observaciones) y no por "mejor" elasticidad:
        // lo que más vale es aquello sobre lo que sí se puede opinar.
        usort($conEvidencia, fn ($a, $b) => $b['observaciones'] <=> $a['observaciones']);

        arsort($motivos);

        return [
            'productos'      => array_slice($conEvidencia, 0, $limit),
            'con_evidencia'  => count($conEvidencia),
            'sin_evidencia'  => $sinEvidencia,
            'motivos_sin_evidencia' => $motivos,
            'criterio'       => [
                'niveles_minimos'         => 2,
                'ventas_minimas_por_nivel' => self::ELA_MIN_OBS_LEVEL,
                'ventas_minimas_producto' => self::ELA_MIN_OBS_TOTAL,
                'diferencia_minima_precio_pct' => round(self::ELA_MIN_SPREAD * 100, 1),
            ],
            'advertencia'    => 'La elasticidad se estima comparando lo que se vendió por día a un precio y a otro, usando el precio real de cada venta (sale_items.unit_price). '
                . 'Que precio y volumen se muevan juntos NO prueba causalidad: pueden haber influido la estacionalidad, quiebres de stock, promociones o la competencia. '
                . 'Úsalo como pista para probar, nunca como certeza.',
            'como_leer'      => [
                'elastico'      => 'El cliente es sensible: si subes, se va. Cuidado con tocar el precio.',
                'poco_sensible' => 'El volumen casi no cambió con el precio. Ahí hay margen para corregir hacia arriba.',
                'sin_relacion'  => 'Los datos no muestran un patrón claro. Probablemente pesó más otra cosa que el precio.',
            ],
        ];
    }

    /** Niveles de precio por producto (opcionalmente uno solo). */
    private function nivelesPrecio(int $cid, Carbon $from, Carbon $to, ?int $productId): array
    {
        $params = [$cid, $from, $to];
        $filtro = '';
        if ($productId !== null) {
            $filtro = ' AND si.product_id = ?';
            $params[] = $productId;
        }
        $minLevel = self::ELA_MIN_OBS_LEVEL;

        try {
            return DB::select(
                "SELECT si.product_id,
                        MAX(COALESCE(p.name, si.product_name)) AS name,
                        ROUND(si.unit_price::numeric, 2) AS precio,
                        SUM(si.qty) AS unidades,
                        COUNT(*)    AS ventas,
                        COUNT(DISTINCT s.created_at::date) AS dias,
                        MIN(s.created_at) AS desde,
                        MAX(s.created_at) AS hasta
                 FROM sale_items si
                 JOIN sales s ON s.id = si.sale_id
                 LEFT JOIN products p ON p.id = si.product_id
                 WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
                   AND si.unit_price > 0 AND si.qty > 0 AND si.product_id IS NOT NULL{$filtro}
                 GROUP BY si.product_id, ROUND(si.unit_price::numeric, 2)
                 HAVING COUNT(*) >= {$minLevel}
                 ORDER BY si.product_id, precio",
                $params
            );
        } catch (\Throwable $e) {
            Log::warning('PricingLab nivelesPrecio: ' . $e->getMessage());
            return [];
        }
    }

    /**
     * Elasticidad de arco entre el nivel de precio más barato y el más caro.
     * Se compara la VELOCIDAD (unidades por día con venta), no el total, para
     * que un precio que estuvo vigente más tiempo no gane por default.
     */
    private function analizarNiveles(array $lvls): array
    {
        $sinEvidencia = fn (string $motivo, array $extra = []) => array_merge([
            'con_evidencia' => false,
            'elasticidad'   => null,
            'lectura'       => 'sin evidencia suficiente',
            'motivo'        => $motivo,
            'observaciones' => 0,
            'niveles_precio' => count($lvls),
            'niveles'       => [],
        ], $extra);

        $obsTotal = 0;
        foreach ($lvls as $l) $obsTotal += (int) $l->ventas;

        if (count($lvls) < 2) return $sinEvidencia('un_solo_precio', ['observaciones' => $obsTotal]);
        if ($obsTotal < self::ELA_MIN_OBS_TOTAL) return $sinEvidencia('pocas_ventas', ['observaciones' => $obsTotal]);

        // Nivel más barato y más caro (ambos ya cumplen el mínimo por nivel).
        $lo = $lvls[0]; $hi = $lvls[0];
        foreach ($lvls as $l) {
            if ((float) $l->precio < (float) $lo->precio) $lo = $l;
            if ((float) $l->precio > (float) $hi->precio) $hi = $l;
        }

        $pLo = (float) $lo->precio; $pHi = (float) $hi->precio;
        if ($pLo <= 0 || $pHi <= 0) return $sinEvidencia('precio_invalido', ['observaciones' => $obsTotal]);

        $spread = ($pHi - $pLo) / $pLo;
        if ($spread < self::ELA_MIN_SPREAD) {
            return $sinEvidencia('precios_casi_iguales', ['observaciones' => $obsTotal]);
        }

        $vLo = (float) $lo->unidades / max(1, (int) $lo->dias);
        $vHi = (float) $hi->unidades / max(1, (int) $hi->dias);
        if ($vLo <= 0 || $vHi <= 0) return $sinEvidencia('sin_volumen', ['observaciones' => $obsTotal]);

        // Elasticidad de arco (midpoint): robusta al orden de comparación.
        $dQ = ($vHi - $vLo) / (($vHi + $vLo) / 2);
        $dP = ($pHi - $pLo) / (($pHi + $pLo) / 2);
        if ($dP == 0.0) return $sinEvidencia('precios_casi_iguales', ['observaciones' => $obsTotal]);
        $e = $dQ / $dP;

        if ($e <= -1.2)      { $lectura = 'elastico';      $texto = 'Muy sensible al precio: cuando subió, el movimiento cayó bastante.'; }
        elseif ($e <= -0.4)  { $lectura = 'sensible';      $texto = 'Algo sensible: el precio sí movió el volumen, pero de forma moderada.'; }
        elseif ($e < 0.4)    { $lectura = 'poco_sensible'; $texto = 'Poco sensible: el volumen casi no cambió con el precio. Aquí hay espacio para corregir el margen.'; }
        else                 { $lectura = 'sin_relacion';  $texto = 'Se vendió MÁS caro y también más rápido: el precio no explica el volumen (pesó la temporada, el stock o la demanda).'; }

        // Confianza: cantidad de evidencia, no calidad del resultado.
        $confianza = 'baja';
        if ($obsTotal >= 40 && count($lvls) >= 3) $confianza = 'alta';
        elseif ($obsTotal >= 18) $confianza = 'media';

        $niveles = array_map(fn ($l) => [
            'precio'       => round((float) $l->precio, 2),
            'unidades'     => round((float) $l->unidades, 2),
            'ventas'       => (int) $l->ventas,
            'dias'         => (int) $l->dias,
            'unidades_dia' => round((float) $l->unidades / max(1, (int) $l->dias), 2),
        ], $lvls);

        return [
            'con_evidencia'  => true,
            'elasticidad'    => round($e, 2),
            'lectura'        => $lectura,
            'interpretacion' => $texto,
            'confianza'      => $confianza,
            'observaciones'  => $obsTotal,
            'niveles_precio' => count($lvls),
            'precio_min'     => round($pLo, 2),
            'precio_max'     => round($pHi, 2),
            'variacion_precio_pct'   => round($spread * 100, 1),
            'variacion_volumen_pct'  => round((($vHi - $vLo) / $vLo) * 100, 1),
            'unidades_dia_barato'    => round($vLo, 2),
            'unidades_dia_caro'      => round($vHi, 2),
            'niveles'        => $niveles,
            'tipo'           => 'estimacion',
            'motivo'         => null,
        ];
    }

    /** Elasticidad de un producto puntual (para el simulador). */
    private function elasticidadProducto(int $cid, int $productId, Carbon $from, Carbon $to): array
    {
        $lvls = $this->nivelesPrecio($cid, $from, $to, $productId);
        if (! $lvls) {
            return [
                'con_evidencia' => false, 'elasticidad' => null,
                'lectura' => 'sin evidencia suficiente', 'motivo' => 'sin_ventas',
                'observaciones' => 0, 'niveles_precio' => 0, 'niveles' => [],
                'nota' => 'Este producto no registra suficientes ventas para medir cómo reacciona tu cliente al precio.',
            ];
        }
        $r = $this->analizarNiveles($lvls);
        if (! $r['con_evidencia']) {
            $r['nota'] = 'No hay evidencia suficiente (' . $this->motivoTexto($r['motivo']) . '), así que no se estima elasticidad para este producto.';
        } else {
            $r['nota'] = 'Medido sobre ' . $r['observaciones'] . ' ventas a ' . $r['niveles_precio'] . ' precios distintos. Correlación observada, no causalidad probada.';
        }
        return $r;
    }

    private function motivoTexto(?string $m): string
    {
        switch ($m) {
            case 'un_solo_precio':        return 'siempre se vendió al mismo precio';
            case 'pocas_ventas':          return 'hay muy pocas ventas en el periodo';
            case 'precios_casi_iguales':  return 'los precios usados son casi idénticos';
            case 'sin_volumen':           return 'no hay volumen comparable';
            case 'sin_ventas':            return 'no hay ventas registradas';
            default:                      return 'faltan datos';
        }
    }

    // ════════════════════════════════════════════════════════════════════════
    // 4) Simulador: escenarios explícitos
    // ════════════════════════════════════════════════════════════════════════

    private function historicoProducto(int $cid, int $productId, Carbon $from, Carbon $to): array
    {
        try {
            $r = DB::selectOne(
                "SELECT COALESCE(SUM(si.qty),0) AS unidades,
                        COALESCE(SUM(si.total),0) AS ingreso,
                        COUNT(*) AS ventas,
                        CASE WHEN SUM(si.qty) > 0 THEN SUM(si.unit_price * si.qty) / SUM(si.qty) END AS precio_promedio
                 FROM sale_items si
                 JOIN sales s ON s.id = si.sale_id
                 WHERE si.company_id = ? AND si.product_id = ?
                   AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}",
                [$cid, $productId, $from, $to]
            );
            return [
                'unidades'        => (float) ($r->unidades ?? 0),
                'ingreso'         => (float) ($r->ingreso ?? 0),
                'ventas'          => (int) ($r->ventas ?? 0),
                'precio_promedio' => $r && $r->precio_promedio !== null ? (float) $r->precio_promedio : null,
            ];
        } catch (\Throwable $e) {
            Log::warning('PricingLab historicoProducto: ' . $e->getMessage());
            return ['unidades' => 0.0, 'ingreso' => 0.0, 'ventas' => 0, 'precio_promedio' => null];
        }
    }

    /**
     * Tres escenarios con su supuesto de reacción del cliente EXPLÍCITO.
     * Se etiquetan conservador/base/optimista según la utilidad resultante,
     * para no vender el mejor caso como si fuera el esperado.
     */
    private function escenarios(float $unidades, float $precio, float $nuevo, float $costo, ?float $deltaPct, array $ela): array
    {
        $eObs = $ela['con_evidencia'] ? (float) $ela['elasticidad'] : null;

        $defs = [
            [
                'clave'    => 'volumen_igual',
                'nombre'   => 'Se venden las mismas unidades',
                'e'        => 0.0,
                'supuesto' => 'El cliente no reacciona al cambio de precio: se venden exactamente las mismas unidades.',
                'origen'   => 'supuesto',
            ],
            [
                'clave'    => 'reaccion_moderada',
                'nombre'   => 'Reacción moderada del cliente',
                'e'        => $eObs !== null ? $eObs : -0.8,
                'supuesto' => $eObs !== null
                    ? 'Usa la elasticidad observada en tus propias ventas (' . round($eObs, 2) . ').'
                    : 'Sin evidencia en tus datos: usa una sensibilidad genérica de referencia (-0.8), típica de retail. NO está medida en tu botica.',
                'origen'   => $eObs !== null ? 'observado' : 'referencia',
            ],
            [
                'clave'    => 'reaccion_fuerte',
                'nombre'   => 'Reacción fuerte del cliente',
                'e'        => $eObs !== null ? min($eObs * 1.8, -0.3) : -1.6,
                'supuesto' => 'El cliente reacciona bastante más de lo observado (competencia cerca, producto muy comparado).',
                'origen'   => 'referencia',
            ],
        ];

        $out = [];
        foreach ($defs as $d) {
            $e = (float) $d['e'];
            $varUnid = ($deltaPct === null) ? 0.0 : $e * $deltaPct;   // %Δq = E × %Δp
            if ($varUnid < -0.95) $varUnid = -0.95;                    // tope: no se cae el 100%
            $unidProy = max(0.0, $unidades * (1 + $varUnid));
            $ingreso  = $unidProy * $nuevo;
            $utilidad = $unidProy * ($nuevo - $costo);

            $out[] = [
                'clave'                  => $d['clave'],
                'nombre'                 => $d['nombre'],
                'supuesto'               => $d['supuesto'],
                'origen_supuesto'        => $d['origen'],
                'elasticidad_usada'      => round($e, 2),
                'variacion_unidades_pct' => round($varUnid * 100, 1),
                'unidades_proy'          => round($unidProy, 1),
                'ingreso_proy'           => round($ingreso, 2),
                'utilidad_proy'          => round($utilidad, 2),
                'tipo'                   => 'estimacion',
            ];
        }

        // Etiqueta por resultado: el peor es el conservador, el mejor el optimista.
        $idx = array_keys($out);
        usort($idx, fn ($a, $b) => $out[$a]['utilidad_proy'] <=> $out[$b]['utilidad_proy']);
        $etiquetas = ['conservador', 'base', 'optimista'];
        foreach ($idx as $pos => $i) {
            $out[$i]['etiqueta'] = $etiquetas[$pos] ?? 'base';
        }

        $utilidadActual = ($precio - $costo) * $unidades;
        foreach ($out as $i => $row) {
            $out[$i]['utilidad_actual'] = round($utilidadActual, 2);
            $out[$i]['diferencia']      = round($row['utilidad_proy'] - $utilidadActual, 2);
            $out[$i]['diferencia_pct']  = $utilidadActual != 0.0
                ? round((($row['utilidad_proy'] - $utilidadActual) / abs($utilidadActual)) * 100, 1)
                : null;
        }

        return $out;
    }

    // ════════════════════════════════════════════════════════════════════════
    // Utilidades
    // ════════════════════════════════════════════════════════════════════════

    private function window(int $months): array
    {
        $to = Carbon::now();
        $from = (clone $to)->subMonthsNoOverflow($months)->startOfDay();
        return [$from, $to];
    }

    private function hasCol(string $table, string $col): bool
    {
        try {
            return Schema::hasTable($table) && Schema::hasColumn($table, $col);
        } catch (\Throwable $e) {
            return false;
        }
    }

    /** Redondeo a precio "de mostrador": múltiplos de 0.10 (o 0.50 si es caro). */
    private function precioComercial(float $v): float
    {
        if ($v <= 0) return 0.0;
        $step = $v >= 20 ? 0.5 : 0.1;
        return round(ceil($v / $step) * $step, 2);
    }

    /** Redacción de respaldo (sin IA), sobre los MISMOS números. */
    private function plantillaOverview(array $p, float $target, int $months): string
    {
        $k = $p['kpis'];
        $f = fn ($v) => 'S/ ' . number_format((float) $v, 2);
        $partes = [];

        $partes[] = 'En los últimos ' . $months . ' meses tu margen promedio fue de '
            . ($k['margen_promedio_pct'] !== null ? $k['margen_promedio_pct'] . '%' : 'no calculable')
            . ' sobre ' . $f($k['ingreso']) . ' vendidos.';

        if ($k['productos_bajo_costo'] > 0) {
            $peor = $p['margen_negativo'][0] ?? null;
            $partes[] = 'Tienes ' . $k['productos_bajo_costo'] . ' producto(s) con precio POR DEBAJO del costo; en el periodo eso ya te costó ' . $f($k['perdida_bajo_costo']) . '.'
                . ($peor ? ' El peor es "' . $peor['name'] . '" (precio ' . $f($peor['price']) . ' vs. costo ' . $f($peor['cost']) . ').' : '');
        } else {
            $partes[] = 'Ningún producto se está vendiendo por debajo del costo: eso está bien cuidado.';
        }

        if ($k['productos_margen_bajo'] > 0) {
            $partes[] = $k['productos_margen_bajo'] . ' producto(s) trabajan con margen menor al ' . round(self::LOW_MARGIN * 100) . '%, muy pegados al costo.';
        }

        if (! empty($p['descuentos']['disponible']) && (float) $k['descuento_regalado'] > 0) {
            $partes[] = 'En descuentos regalaste ' . $f($k['descuento_regalado'])
                . ($k['descuento_pct_venta'] !== null ? ' (' . $k['descuento_pct_venta'] . '% de tu venta bruta)' : '') . '.';
        }

        if ((float) $k['oportunidad_estimada'] > 0) {
            $partes[] = 'Ajustando a un margen objetivo de ' . round($target * 100) . '% (con tope de +' . round(self::MAX_PRICE_UP * 100) . '%) en los productos de alta rotación, la oportunidad ESTIMADA es de '
                . $f($k['oportunidad_estimada']) . ' en el mismo periodo, asumiendo que el volumen se mantiene. Es una estimación, no una promesa: prueba con pocos productos y mide.';
        } else {
            $partes[] = 'No hay subidas de precio de bajo riesgo que sugerir con los datos actuales.';
        }

        return implode(' ', $partes);
    }
}
