<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Api\Concerns\MicroAppGate;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * ══════════════════════════════════════════════════════════════════════════
 * Consulta Analítica en Lenguaje Natural (slug: nl-analytics)
 *
 * El boticario pregunta en español ("¿cuánto vendí en junio?") y recibe cifras
 * reales de SU empresa.
 *
 * 🛑 DECISIÓN DE SEGURIDAD — por qué la IA NO genera SQL
 * Esta base tiene decenas de miles de clientes y ventas reales. Dejar que un
 * modelo escriba SQL libre sería una vía directa a exfiltrar o borrar datos
 * (basta una inyección en la pregunta). Aquí la IA SOLO CLASIFICA: devuelve
 * `{intent, params}` y el SQL lo escribimos nosotros, parametrizado, con
 * company_id forzado y LIMIT obligatorio. El texto del usuario NUNCA entra al
 * SQL. Si el intent no está en el catálogo, se rechaza.
 *
 * Sin GEMINI_API_KEY la app sigue funcionando: hay un clasificador por
 * palabras clave que cubre las mismas intenciones.
 * ══════════════════════════════════════════════════════════════════════════
 */
class NlAnalyticsController extends Controller
{
    use MicroAppGate;

    private const SLUG     = 'nl-analytics';
    private const APP_NAME = 'Consulta Analítica en Lenguaje Natural';

    /** Tope duro de filas devueltas por cualquier consulta. */
    private const MAX_ROWS = 200;

    /**
     * Catálogo CERRADO de intenciones. Cualquier cosa fuera de estas claves se
     * rechaza: es la lista blanca que hace segura toda la app.
     */
    public const INTENTS = [
        'ventas_periodo'      => 'Ventas totales de un periodo',
        'ventas_por_mes'      => 'Ventas mes a mes',
        'ventas_por_dia'      => 'Ventas día a día del último mes',
        'top_productos'       => 'Productos más vendidos',
        'productos_sin_venta' => 'Productos sin ventas recientes',
        'stock_critico'       => 'Productos en o bajo su stock mínimo',
        'por_vencer'          => 'Productos próximos a vencer',
        'ticket_promedio'     => 'Ticket promedio por mes',
        'ventas_por_hora'     => 'Ventas por hora del día',
        'top_clientes'        => 'Clientes que más compran',
        'clientes_inactivos'  => 'Clientes que no compran hace tiempo',
        'margen_productos'    => 'Productos por margen de utilidad',
        'metodos_pago'        => 'Ventas por método de pago',
        'comparativo_mes'     => 'Este mes contra el anterior',
    ];

    // ── Endpoints ────────────────────────────────────────────────────────────

    /** GET /suggestions — ejemplos clicables para que el usuario arranque. */
    public function suggestions()
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;

        return response()->json(['grupos' => [
            ['titulo' => '💰 Ventas', 'preguntas' => [
                '¿Cuánto vendí este mes?',
                '¿Cómo van mis ventas mes a mes?',
                '¿Cuál es mi ticket promedio?',
                '¿Este mes vendí más que el anterior?',
            ]],
            ['titulo' => '📦 Productos', 'preguntas' => [
                '¿Cuáles son mis productos más vendidos?',
                '¿Qué productos no se venden?',
                '¿Qué productos están por acabarse?',
                '¿Qué productos están por vencer?',
                '¿Qué productos me dejan más margen?',
            ]],
            ['titulo' => '👥 Clientes', 'preguntas' => [
                '¿Quiénes son mis mejores clientes?',
                '¿Qué clientes ya no vienen?',
            ]],
            ['titulo' => '🕒 Operación', 'preguntas' => [
                '¿A qué hora vendo más?',
                '¿Cómo me pagan mis clientes?',
            ]],
        ]]);
    }

    /** POST /ask {question} — clasifica la pregunta y ejecuta la plantilla. */
    public function ask(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $question = trim((string) $request->input('question', ''));
        if (mb_strlen($question) < 3) {
            return response()->json(['message' => 'Escribe una pregunta un poco más larga.'], 422);
        }
        if (mb_strlen($question) > 300) $question = mb_substr($question, 0, 300);

        // 1) Clasificar: IA si hay key, si no palabras clave.
        $porIa = false;
        $clasificacion = $this->classifyWithAi($question);
        if ($clasificacion) {
            $porIa = true;
        } else {
            $clasificacion = $this->classifyWithKeywords($question);
        }

        $intent = (string) ($clasificacion['intent'] ?? '');
        // Lista blanca: si el modelo alucina un intent, muere acá.
        if (! isset(self::INTENTS[$intent])) {
            return response()->json([
                'ok'        => false,
                'entendido' => false,
                'mensaje'   => 'No entendí la pregunta. Prueba con una de las sugerencias.',
                'ai'        => $porIa,
            ]);
        }

        $params = $this->sanitizeParams($intent, (array) ($clasificacion['params'] ?? []));

        try {
            $resultado = $this->runIntent($intent, $cid, $params);
        } catch (\Throwable $e) {
            Log::warning('nl-analytics intent ' . $intent . ': ' . $e->getMessage());
            return response()->json([
                'ok'      => false,
                'mensaje' => 'No se pudo calcular esa consulta. Intenta con otra pregunta.',
            ], 500);
        }

        return response()->json(array_merge($resultado, [
            'ok'        => true,
            'entendido' => true,
            'intent'    => $intent,
            'pregunta'  => $question,
            'ai'        => $porIa,
            // Descripción legible de lo consultado. A propósito NO se expone el
            // SQL: no aporta al boticario y revela la estructura interna.
            'consulta_desc' => self::INTENTS[$intent],
        ]));
    }

    // ── Motor reutilizable ───────────────────────────────────────────────────
    //
    // El bot de WhatsApp y la validación de opciones del menú usan el MISMO
    // dispatcher que la pantalla, sin pasar por HTTP ni por la guardia del
    // microapp: los números salen siempre de los intents preparados (lista
    // blanca), nunca de la IA — la IA solo elige cuál ejecutar.

    /** @return array|null  [titulo, columnas, filas, intent, consulta_desc] o null si no se entendió. */
    public function responder(int $cid, string $pregunta): ?array
    {
        $pregunta = trim($pregunta);
        if (mb_strlen($pregunta) < 3) return null;
        if (mb_strlen($pregunta) > 300) $pregunta = mb_substr($pregunta, 0, 300);

        $c = $this->classifyWithAi($pregunta);
        if (! $c) $c = $this->classifyWithKeywords($pregunta);

        $intent = (string) ($c['intent'] ?? '');
        if (! isset(self::INTENTS[$intent])) return null;

        return $this->responderIntent($cid, $intent, (array) ($c['params'] ?? []));
    }

    /** Ejecuta un intent YA resuelto (opciones dinámicas del menú del bot). */
    public function responderIntent(int $cid, string $intent, array $params = []): ?array
    {
        if (! isset(self::INTENTS[$intent])) return null;

        try {
            $r = $this->runIntent($intent, $cid, $this->sanitizeParams($intent, $params));
        } catch (\Throwable $e) {
            Log::warning('nl-analytics motor ' . $intent . ': ' . $e->getMessage());
            return null;
        }

        return $r + ['intent' => $intent, 'consulta_desc' => self::INTENTS[$intent]];
    }

    // ── Clasificación ────────────────────────────────────────────────────────

    /**
     * La IA solo elige intent + params. Devuelve null si no hay key, falla o
     * responde algo que no parsea: el caller cae a palabras clave.
     */
    private function classifyWithAi(string $question): ?array
    {
        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey === '') return null;

        $lista = [];
        foreach (self::INTENTS as $k => $desc) $lista[] = "- $k: $desc";
        $listaTxt = implode("\n", $lista);

        $prompt = <<<PROMPT
Eres un clasificador. Dada una pregunta de un dueño de botica peruana, elige UNA intención de esta lista cerrada:
$listaTxt

Devuelve SOLO un JSON válido, sin markdown, con esta forma:
{"intent":"<clave_exacta_de_la_lista>","params":{"meses":12,"dias":90,"limite":10}}

Reglas:
- "intent" DEBE ser una clave exacta de la lista. Si ninguna encaja, usa "intent":"".
- "params" es opcional. Solo puede tener: meses (1-36), dias (1-720), limite (1-50).
- No inventes otros campos. No expliques nada.

Pregunta: "$question"
PROMPT;

        $text = $this->askGemini($prompt, $apiKey);
        if (! $text) return null;

        $text = preg_replace('/^```(?:json)?\s*/m', '', trim($text));
        $text = preg_replace('/\s*```$/m', '', $text);
        $decoded = json_decode(trim($text), true);
        if (! is_array($decoded) || empty($decoded['intent'])) return null;

        return $decoded;
    }

    /** Respaldo sin IA: coincidencias de palabras clave sobre la pregunta. */
    private function classifyWithKeywords(string $question): array
    {
        $q = mb_strtolower($question);
        $tiene = function (array $palabras) use ($q) {
            foreach ($palabras as $p) if (mb_strpos($q, $p) !== false) return true;
            return false;
        };

        // El orden importa: lo más específico primero.
        if ($tiene(['vencer', 'vencimiento', 'caducar', 'vence']))            return ['intent' => 'por_vencer'];
        if ($tiene(['no vend', 'sin vent', 'no se vende', 'no rota']))        return ['intent' => 'productos_sin_venta'];
        if ($tiene(['acabar', 'stock mínimo', 'stock minimo', 'quiebre', 'reponer', 'agotar'])) return ['intent' => 'stock_critico'];
        if ($tiene(['margen', 'utilidad', 'ganancia', 'rentab']))             return ['intent' => 'margen_productos'];
        if ($tiene(['no vuelven', 'no vienen', 'inactiv', 'dejaron de']))     return ['intent' => 'clientes_inactivos'];
        if ($tiene(['mejores clientes', 'clientes que más', 'top clientes', 'quién compra', 'quien compra'])) return ['intent' => 'top_clientes'];
        if ($tiene(['hora', 'horario']))                                      return ['intent' => 'ventas_por_hora'];
        if ($tiene(['pago', 'pagan', 'efectivo', 'tarjeta', 'yape', 'plin'])) return ['intent' => 'metodos_pago'];
        if ($tiene(['ticket promedio', 'ticket medio', 'promedio por venta'])) return ['intent' => 'ticket_promedio'];
        if ($tiene(['más vendido', 'mas vendido', 'top producto', 'qué vendo', 'que vendo'])) return ['intent' => 'top_productos'];
        if ($tiene(['mes anterior', 'comparar', 'comparativo', 'versus', 'vs'])) return ['intent' => 'comparativo_mes'];
        if ($tiene(['por día', 'por dia', 'diario', 'cada día']))             return ['intent' => 'ventas_por_dia'];
        if ($tiene(['mes a mes', 'por mes', 'mensual', 'evolución', 'evolucion', 'tendencia'])) return ['intent' => 'ventas_por_mes'];
        if ($tiene(['vend', 'venta', 'factur', 'ingreso']))                   return ['intent' => 'ventas_periodo'];

        return ['intent' => ''];
    }

    /** Castea y acota los params: nada llega al SQL sin pasar por aquí. */
    private function sanitizeParams(string $intent, array $params): array
    {
        $int = function ($v, $min, $max, $def) {
            $n = is_numeric($v) ? (int) $v : $def;
            return max($min, min($max, $n));
        };
        return [
            'meses'  => $int($params['meses']  ?? null, 1, 36,  12),
            'dias'   => $int($params['dias']   ?? null, 1, 720, 90),
            'limite' => $int($params['limite'] ?? null, 1, 50,  10),
        ];
    }

    // ── Ejecución: SQL escrito a mano, parametrizado y acotado ───────────────

    /**
     * Cada rama arma su propia consulta con bindings. `company_id` se pasa como
     * binding en TODAS, y el LIMIT sale de sanitizeParams o de MAX_ROWS.
     */
    private function runIntent(string $intent, int $cid, array $p): array
    {
        $noVoid = $this->notVoid();          // excluye ventas anuladas
        $meses  = $p['meses'];
        $dias   = $p['dias'];
        $limite = $p['limite'];
        // Con 1 va en singular: «Ventas del último mes», «(1 mes)», «en 1 día»;
        // nunca «los últimos 1 meses».
        $nMeses       = $meses === 1 ? '1 mes' : "{$meses} meses";
        $nDias        = $dias === 1 ? '1 día' : "{$dias} días";
        $ultimosMeses = $meses === 1 ? 'del último mes' : "de los últimos {$meses} meses";

        switch ($intent) {
            case 'ventas_periodo': {
                $r = DB::selectOne(
                    "SELECT COALESCE(SUM(total),0) AS total, COUNT(*) AS tickets,
                            COALESCE(AVG(total),0) AS ticket_prom
                       FROM sales
                      WHERE company_id = ? AND {$noVoid}
                        AND created_at >= date_trunc('month', CURRENT_DATE)",
                    [$cid]
                );
                return [
                    'titulo'   => 'Ventas del mes en curso',
                    'columnas' => ['Concepto', 'Valor'],
                    'filas'    => [
                        ['Venta total',     $this->money($r->total ?? 0)],
                        ['Nº de tickets',   (string) ($r->tickets ?? 0)],
                        ['Ticket promedio', $this->money($r->ticket_prom ?? 0)],
                    ],
                    'resumen'  => 'Este mes llevas ' . $this->money($r->total ?? 0) . ' en ' . (int) ($r->tickets ?? 0) . ' tickets.',
                ];
            }

            case 'ventas_por_mes': {
                $rows = DB::select(
                    "SELECT to_char(created_at,'YYYY-MM') AS mes,
                            COALESCE(SUM(total),0) AS total, COUNT(*) AS tickets
                       FROM sales
                      WHERE company_id = ? AND {$noVoid}
                        AND created_at >= (CURRENT_DATE - (? || ' months')::interval)
                      GROUP BY 1 ORDER BY 1 DESC LIMIT ?",
                    [$cid, $meses, self::MAX_ROWS]
                );
                return [
                    'titulo'   => "Ventas {$ultimosMeses}",
                    'columnas' => ['Mes', 'Venta', 'Tickets'],
                    'filas'    => array_map(fn ($r) => [$this->mesNombre($r->mes), $this->money($r->total), (string) $r->tickets], $rows),
                    'resumen'  => (count($rows) === 1 ? '1 mes' : count($rows) . ' meses') . ' con movimiento.',
                ];
            }

            case 'ventas_por_dia': {
                $rows = DB::select(
                    "SELECT to_char(created_at,'YYYY-MM-DD') AS dia,
                            COALESCE(SUM(total),0) AS total, COUNT(*) AS tickets
                       FROM sales
                      WHERE company_id = ? AND {$noVoid}
                        AND created_at >= (CURRENT_DATE - INTERVAL '30 days')
                      GROUP BY 1 ORDER BY 1 DESC LIMIT ?",
                    [$cid, self::MAX_ROWS]
                );
                return [
                    'titulo'   => 'Ventas por día (últimos 30 días)',
                    'columnas' => ['Día', 'Venta', 'Tickets'],
                    'filas'    => array_map(fn ($r) => [$r->dia, $this->money($r->total), (string) $r->tickets], $rows),
                    'resumen'  => count($rows) . ' días con ventas en el último mes.',
                ];
            }

            case 'top_productos': {
                $rows = DB::select(
                    "SELECT si.product_name AS producto,
                            COALESCE(SUM(si.qty),0) AS unidades,
                            COALESCE(SUM(si.total),0) AS venta
                       FROM sale_items si
                       JOIN sales s ON s.id = si.sale_id
                      WHERE si.company_id = ? AND {$this->notVoid('s')}
                        AND s.created_at >= (CURRENT_DATE - (? || ' months')::interval)
                      GROUP BY 1 ORDER BY venta DESC LIMIT ?",
                    [$cid, $meses, $limite]
                );
                return [
                    'titulo'   => "Top {$limite} productos por venta ({$nMeses})",
                    'columnas' => ['Producto', 'Unidades', 'Venta'],
                    'filas'    => array_map(fn ($r) => [$r->producto, (string) (int) $r->unidades, $this->money($r->venta)], $rows),
                    'resumen'  => $rows ? 'El más vendido es ' . $rows[0]->producto . ' con ' . $this->money($rows[0]->venta) . '.' : 'Sin ventas en el periodo.',
                ];
            }

            case 'productos_sin_venta': {
                $rows = DB::select(
                    "SELECT p.name AS producto, COALESCE(p.stock,0) AS stock,
                            COALESCE(p.cost,0) * COALESCE(p.stock,0) AS inmovilizado
                       FROM products p
                      WHERE p.company_id = ? AND COALESCE(p.is_service,false) = false
                        AND COALESCE(p.stock,0) > 0
                        AND NOT EXISTS (
                              SELECT 1 FROM sale_items si
                                JOIN sales s ON s.id = si.sale_id
                               WHERE si.product_id = p.id AND {$this->notVoid('s')}
                                 AND s.created_at >= (CURRENT_DATE - (? || ' days')::interval))
                      ORDER BY inmovilizado DESC LIMIT ?",
                    [$cid, $dias, $limite]
                );
                $total = array_sum(array_map(fn ($r) => (float) $r->inmovilizado, $rows));
                return [
                    'titulo'   => "Productos sin vender en {$nDias}",
                    'columnas' => ['Producto', 'Stock', 'Capital detenido'],
                    'filas'    => array_map(fn ($r) => [$r->producto, (string) (int) $r->stock, $this->money($r->inmovilizado)], $rows),
                    'resumen'  => $rows ? 'Tienes ' . $this->money($total) . ' detenidos en estos ' . count($rows) . ' productos.' : 'Todo tu stock tuvo movimiento.',
                ];
            }

            case 'stock_critico': {
                $rows = DB::select(
                    "SELECT name AS producto, COALESCE(stock,0) AS stock, COALESCE(min_stock,0) AS minimo
                       FROM products
                      WHERE company_id = ? AND COALESCE(is_service,false) = false
                        AND COALESCE(min_stock,0) > 0 AND COALESCE(stock,0) <= COALESCE(min_stock,0)
                      ORDER BY (COALESCE(min_stock,0) - COALESCE(stock,0)) DESC LIMIT ?",
                    [$cid, self::MAX_ROWS]
                );
                return [
                    'titulo'   => 'Productos en o bajo su stock mínimo',
                    'columnas' => ['Producto', 'Stock', 'Mínimo'],
                    'filas'    => array_map(fn ($r) => [$r->producto, (string) (int) $r->stock, (string) (int) $r->minimo], $rows),
                    'resumen'  => count($rows) . ' productos necesitan reposición.',
                ];
            }

            case 'por_vencer': {
                $rows = DB::select(
                    "SELECT name AS producto, COALESCE(stock,0) AS stock, expiry
                       FROM products
                      WHERE company_id = ? AND expiry IS NOT NULL
                        AND expiry <= (CURRENT_DATE + (? || ' days')::interval)
                        AND expiry >= CURRENT_DATE AND COALESCE(stock,0) > 0
                      ORDER BY expiry ASC LIMIT ?",
                    [$cid, $dias, self::MAX_ROWS]
                );
                return [
                    'titulo'   => "Productos que vencen en {$nDias}",
                    'columnas' => ['Producto', 'Stock', 'Vence'],
                    'filas'    => array_map(fn ($r) => [$r->producto, (string) (int) $r->stock, (string) $r->expiry], $rows),
                    'resumen'  => count($rows) . ' productos por vencer en ese plazo.',
                ];
            }

            case 'ticket_promedio': {
                $rows = DB::select(
                    "SELECT to_char(created_at,'YYYY-MM') AS mes,
                            COALESCE(AVG(total),0) AS ticket, COUNT(*) AS tickets
                       FROM sales
                      WHERE company_id = ? AND {$noVoid}
                        AND created_at >= (CURRENT_DATE - (? || ' months')::interval)
                      GROUP BY 1 ORDER BY 1 DESC LIMIT ?",
                    [$cid, $meses, self::MAX_ROWS]
                );
                return [
                    'titulo'   => 'Ticket promedio por mes',
                    'columnas' => ['Mes', 'Ticket promedio', 'Tickets'],
                    'filas'    => array_map(fn ($r) => [$this->mesNombre($r->mes), $this->money($r->ticket), (string) $r->tickets], $rows),
                    'resumen'  => $rows ? 'Último mes: ' . $this->money($rows[0]->ticket) . ' por ticket.' : 'Sin datos.',
                ];
            }

            case 'ventas_por_hora': {
                $rows = DB::select(
                    "SELECT EXTRACT(hour FROM created_at)::int AS hora,
                            COALESCE(SUM(total),0) AS total, COUNT(*) AS tickets
                       FROM sales
                      WHERE company_id = ? AND {$noVoid}
                        AND created_at >= (CURRENT_DATE - (? || ' months')::interval)
                      GROUP BY 1 ORDER BY total DESC LIMIT 24",
                    [$cid, $meses]
                );
                return [
                    'titulo'   => 'Ventas por hora del día',
                    'columnas' => ['Hora', 'Venta', 'Tickets'],
                    'filas'    => array_map(fn ($r) => [str_pad((string) $r->hora, 2, '0', STR_PAD_LEFT) . ':00', $this->money($r->total), (string) $r->tickets], $rows),
                    'resumen'  => $rows ? 'Tu mejor hora es las ' . $rows[0]->hora . ':00.' : 'Sin datos.',
                ];
            }

            case 'top_clientes': {
                $rows = DB::select(
                    "SELECT COALESCE(customer_name,'(sin nombre)') AS cliente,
                            COALESCE(total_spent,0) AS gastado, COALESCE(sales_count,0) AS compras
                       FROM customers
                      WHERE company_id = ? AND COALESCE(total_spent,0) > 0
                      ORDER BY gastado DESC LIMIT ?",
                    [$cid, $limite]
                );
                return [
                    'titulo'   => "Top {$limite} clientes",
                    'columnas' => ['Cliente', 'Total gastado', 'Compras'],
                    'filas'    => array_map(fn ($r) => [$r->cliente, $this->money($r->gastado), (string) (int) $r->compras], $rows),
                    'resumen'  => $rows ? 'Tu mejor cliente lleva ' . $this->money($rows[0]->gastado) . '.' : 'Aún no hay clientes registrados con compras.',
                ];
            }

            case 'clientes_inactivos': {
                $rows = DB::select(
                    "SELECT COALESCE(customer_name,'(sin nombre)') AS cliente,
                            COALESCE(total_spent,0) AS gastado, last_sale_at
                       FROM customers
                      WHERE company_id = ? AND last_sale_at IS NOT NULL
                        AND last_sale_at < (CURRENT_DATE - (? || ' days')::interval)
                        AND COALESCE(total_spent,0) > 0
                      ORDER BY gastado DESC LIMIT ?",
                    [$cid, $dias, $limite]
                );
                return [
                    'titulo'   => "Clientes sin comprar hace más de {$nDias}",
                    'columnas' => ['Cliente', 'Gastó en total', 'Última compra'],
                    'filas'    => array_map(fn ($r) => [$r->cliente, $this->money($r->gastado), substr((string) $r->last_sale_at, 0, 10)], $rows),
                    'resumen'  => $rows ? count($rows) . ' clientes valiosos que dejaron de venir: buen objetivo para recontactar.' : 'Ningún cliente valioso está inactivo.',
                ];
            }

            case 'margen_productos': {
                $rows = DB::select(
                    "SELECT si.product_name AS producto,
                            COALESCE(SUM(si.total),0) AS venta,
                            COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0) AS costo,
                            COALESCE(SUM(si.total),0) - COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0) AS utilidad
                       FROM sale_items si
                       JOIN sales s ON s.id = si.sale_id
                       LEFT JOIN products p ON p.id = si.product_id
                      WHERE si.company_id = ? AND {$this->notVoid('s')}
                        AND s.created_at >= (CURRENT_DATE - (? || ' months')::interval)
                      GROUP BY 1 ORDER BY utilidad DESC LIMIT ?",
                    [$cid, $meses, $limite]
                );
                return [
                    'titulo'   => "Productos que más utilidad dejan ({$nMeses})",
                    'columnas' => ['Producto', 'Venta', 'Utilidad'],
                    'filas'    => array_map(fn ($r) => [$r->producto, $this->money($r->venta), $this->money($r->utilidad)], $rows),
                    'resumen'  => $rows ? $rows[0]->producto . ' es el que más utilidad te deja.' : 'Sin datos de margen.',
                ];
            }

            case 'metodos_pago': {
                $rows = DB::select(
                    "SELECT COALESCE(payment_method,'(sin dato)') AS metodo,
                            COALESCE(SUM(total),0) AS total, COUNT(*) AS tickets
                       FROM sales
                      WHERE company_id = ? AND {$noVoid}
                        AND created_at >= (CURRENT_DATE - (? || ' months')::interval)
                      GROUP BY 1 ORDER BY total DESC LIMIT 20",
                    [$cid, $meses]
                );
                return [
                    'titulo'   => 'Ventas por método de pago',
                    'columnas' => ['Método', 'Venta', 'Tickets'],
                    'filas'    => array_map(fn ($r) => [$r->metodo, $this->money($r->total), (string) $r->tickets], $rows),
                    'resumen'  => $rows ? 'Predomina ' . $rows[0]->metodo . '.' : 'Sin datos.',
                ];
            }

            case 'comparativo_mes': {
                $r = DB::selectOne(
                    "SELECT
                       COALESCE(SUM(total) FILTER (WHERE created_at >= date_trunc('month', CURRENT_DATE)),0) AS actual,
                       COALESCE(SUM(total) FILTER (WHERE created_at >= date_trunc('month', CURRENT_DATE - INTERVAL '1 month')
                                                     AND created_at <  date_trunc('month', CURRENT_DATE)),0) AS anterior
                       FROM sales
                      WHERE company_id = ? AND {$noVoid}
                        AND created_at >= date_trunc('month', CURRENT_DATE - INTERVAL '1 month')",
                    [$cid]
                );
                $act = (float) ($r->actual ?? 0);
                $ant = (float) ($r->anterior ?? 0);
                $var = $ant > 0 ? round((($act - $ant) / $ant) * 100, 1) : null;
                return [
                    'titulo'   => 'Este mes vs. el anterior',
                    'columnas' => ['Periodo', 'Venta'],
                    'filas'    => [
                        ['Mes en curso',  $this->money($act)],
                        ['Mes anterior',  $this->money($ant)],
                    ],
                    'resumen'  => $var === null
                        ? 'No hay ventas del mes anterior para comparar.'
                        : ($var >= 0 ? "Vas {$var}% ARRIBA del mes anterior." : 'Vas ' . abs($var) . '% ABAJO del mes anterior.')
                        . ' Ojo: el mes en curso aún no termina.',
                ];
            }
        }

        return ['titulo' => 'Sin resultados', 'columnas' => [], 'filas' => [], 'resumen' => ''];
    }

    // ── Utilidades ───────────────────────────────────────────────────────────

    private function money($v): string
    {
        return 'S/ ' . number_format((float) $v, 2, '.', ',');
    }

    private function mesNombre(?string $ym): string
    {
        if (! $ym || ! preg_match('/^(\d{4})-(\d{2})$/', $ym, $m)) return (string) $ym;
        $meses = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
        $i = (int) $m[2];
        return ($meses[$i - 1] ?? $ym) . ' ' . $m[1];
    }

    /** Cadena de modelos del proyecto (igual que en DigemidAlertController). */
    private function askGemini(string $prompt, string $apiKey): ?string
    {
        $model    = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $fallback = env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it');

        $text = $this->callGemini($model, $apiKey, $prompt)
             ?? $this->callGemini($fallback, $apiKey, $prompt);

        if (! $text) {
            $altKey = env('GEMINI_API_KEY_FALLBACK');
            if ($altKey) {
                $text = $this->callGemini($model, (string) $altKey, $prompt)
                     ?? $this->callGemini($fallback, (string) $altKey, $prompt);
            }
        }
        return $text;
    }

    private function callGemini(string $model, string $apiKey, string $prompt): ?string
    {
        try {
            $r = Http::timeout(20)->withHeaders(['Content-Type' => 'application/json'])->post(
                "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$apiKey}",
                [
                    'contents'         => [['role' => 'user', 'parts' => [['text' => $prompt]]]],
                    'generationConfig' => ['temperature' => 0.0, 'maxOutputTokens' => 200],
                ]
            );
            if (! $r->successful()) {
                Log::warning("nl-analytics Gemini {$model} HTTP {$r->status()}");
                return null;
            }
            return $r->json('candidates.0.content.parts.0.text') ?: null;
        } catch (\Throwable $e) {
            Log::warning("nl-analytics Gemini {$model}: " . $e->getMessage());
            return null;
        }
    }
}
