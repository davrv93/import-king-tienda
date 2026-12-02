<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * ══════════════════════════════════════════════════════════════════════════
 * Pronóstico de Demanda (slug: demand-forecast)
 *
 * Proyecta cuánto se va a vender de cada producto y avisa qué se va a quebrar
 * antes de que pase.
 *
 * MÉTODO: promedio ponderado de los últimos meses (los recientes pesan más)
 * ajustado por un factor de estacionalidad del MISMO MES del año anterior
 * — con 24 meses de historia esa comparación sí es posible.
 *
 * 🛑 HONESTIDAD ESTADÍSTICA: un pronóstico malo hace comprar de más o de menos,
 * y eso cuesta plata. Por eso cada producto viaja con su nivel de confianza y
 * su banda (mínimo–máximo), y los que no tienen un mes cerrado con ventas NO se
 * pronostican: se marcan "sin historia suficiente" en vez de inventar un número.
 *
 * 02-11: Import King vende desde oct-2026 y pidió el pronóstico desde el primer
 * mes. Con 1–2 meses la confianza es «muy baja» y la banda se abre a ±50 %. La
 * historia empieza en el mes de la PRIMERA venta de la empresa: antes, los meses
 * en que el negocio no existía entraban como ceros y hundían el promedio.
 * ══════════════════════════════════════════════════════════════════════════
 */
class DemandForecastController extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG     = 'demand-forecast';
    private const APP_NAME = 'Pronóstico de Demanda';

    /** Meses de historia que se leen para proyectar. */
    private const MESES_HISTORIA = 24;
    /** Mínimo de meses CON ventas para que un pronóstico sea publicable. */
    private const MIN_MESES_CONFIABLE = 1;
    /**
     * Negocio con menos de estos días de historia: se proyecta por ritmo diario
     * desde la primera venta (un mes incompleto contado como mes entero subestima).
     */
    private const DIAS_MODO_RITMO = 90;
    /** Días CON ventas (de la empresa) para publicar el ritmo diario: mismo mínimo que Forecasting. */
    private const MIN_DIAS_RITMO = 5;

    // ── Endpoints ────────────────────────────────────────────────────────────

    /** GET /overview?horizonte=30&colchon=15&refresh=0 */
    public function overview(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $horizonte = max(7, min(180, (int) $request->query('horizonte', 30)));
        $colchon   = max(0, min(90, (int) $request->query('colchon', 15)));
        $refresh   = (bool) $request->query('refresh', 0);

        $key = "df:overview:{$cid}:{$horizonte}:{$colchon}";
        if ($refresh) { Cache::forget($key); Cache::forget("{$key}:resumen"); }

        $payload = Cache::remember($key, 45 * 60, function () use ($cid, $horizonte, $colchon) {
            return $this->construir($cid, $horizonte, $colchon);
        });

        // La narrativa también se guarda (02-11): con Gemini saturado (503) y el modelo
        // de respaldo colgado 25 s, cada visita esperaba ~50 s y el navegador se rendía.
        // Se guarda junto al cálculo que narra; si la IA falló, la plantilla queda 10 min.
        $resumen = Cache::get("{$key}:resumen");
        if (! is_array($resumen) || ($resumen['generado_en'] ?? null) !== ($payload['generado_en'] ?? null)) {
            $texto = $this->narrarResumen($payload, $horizonte);
            $resumen = ['texto' => $texto, 'ai' => $payload['_ai'] ?? false, 'generado_en' => $payload['generado_en'] ?? null];
            Cache::put("{$key}:resumen", $resumen, $resumen['ai'] ? 45 * 60 : 10 * 60);
        }
        $payload['resumen'] = $resumen['texto'];
        $payload['ai'] = $resumen['texto'] !== null && $resumen['ai'];
        unset($payload['_ai']);

        return response()->json($payload);
    }

    /** GET /product/{id}?horizonte=90 — serie histórica + proyección de un producto. */
    public function product(Request $request, $id)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();
        $horizonte = max(7, min(180, (int) $request->query('horizonte', 90)));

        $prod = DB::table('products')->where('company_id', $cid)->where('id', (int) $id)->first();
        if (! $prod) return response()->json(['message' => 'Producto no encontrado.'], 404);

        $serie = $this->serieMensual($cid, (int) $id);
        $ritmo = $this->ritmoReciente($cid);
        $f = $ritmo
            ? $this->proyectarRitmo((float) ($ritmo['unidades'][(int) $id] ?? 0), $ritmo['dias'], $horizonte)
            : $this->proyectar($serie, $horizonte, $this->mesInicio($cid));

        return response()->json([
            'producto' => [
                'id' => $prod->id, 'name' => $prod->name,
                'stock' => (float) ($prod->stock ?? 0), 'price' => (float) ($prod->price ?? 0),
            ],
            'historia'    => array_map(fn ($m, $u) => ['mes' => $m, 'unidades' => $u], array_keys($serie), array_values($serie)),
            'proyeccion'  => $f,
            'horizonte'   => $horizonte,
        ]);
    }

    // ── Cálculo ──────────────────────────────────────────────────────────────

    private function construir(int $cid, int $horizonte, int $colchon): array
    {
        $desde = now()->subMonths(self::MESES_HISTORIA)->startOfMonth();

        // Serie mensual por producto, en una sola consulta agregada.
        $filas = DB::select(
            "SELECT si.product_id AS pid,
                    to_char(s.created_at,'YYYY-MM') AS mes,
                    COALESCE(SUM(si.qty),0) AS unidades
               FROM sale_items si
               JOIN sales s ON s.id = si.sale_id
              WHERE si.company_id = ? AND {$this->notVoid('s')} AND s.created_at >= ?
              GROUP BY 1,2",
            [$cid, $desde]
        );

        $series = [];   // pid => [ 'YYYY-MM' => unidades ]
        foreach ($filas as $r) {
            $series[(int) $r->pid][$r->mes] = (float) $r->unidades;
        }
        if (! $series) {
            return $this->vacio($horizonte, $colchon, 'Aún no hay ventas suficientes para proyectar.');
        }

        // Negocio nuevo: ritmo diario desde la primera venta válida (02-11, Import King).
        $ritmo = $this->ritmoReciente($cid);
        if ($ritmo && $ritmo['dias_con_venta'] < self::MIN_DIAS_RITMO) {
            return $this->vacio($horizonte, $colchon, "Hay {$ritmo['dias_con_venta']} día(s) con ventas desde el {$ritmo['desde']}: "
                . 'el pronóstico necesita al menos ' . self::MIN_DIAS_RITMO . '.');
        }

        // Datos de producto (stock, precio, costo) solo de los que tuvieron venta.
        $ids = array_keys($series);
        $prods = DB::table('products')
            ->where('company_id', $cid)
            ->whereIn('id', $ids)
            ->get(['id', 'name', 'stock', 'price', 'cost', 'min_stock'])
            ->keyBy('id');

        $quiebres = [];
        $reposicion = [];
        $sinHistoria = 0;
        $inicio = $this->mesInicio($cid);
        $ventaEnRiesgo = 0.0;

        foreach ($series as $pid => $serie) {
            $p = $prods->get($pid);
            if (! $p) continue;

            $f = $ritmo
                ? $this->proyectarRitmo((float) ($ritmo['unidades'][$pid] ?? 0), $ritmo['dias'], $horizonte)
                : $this->proyectar($serie, $horizonte, $inicio);
            if (! $f['confiable']) { $sinHistoria++; continue; }

            $diarioProy = $f['unidades_periodo'] / max(1, $horizonte);
            $stock = (float) ($p->stock ?? 0);
            $dias  = $diarioProy > 0 ? (int) floor($stock / $diarioProy) : null;

            // Quiebre proyectado: el stock no alcanza el horizonte elegido.
            if ($dias !== null && $dias < $horizonte) {
                $faltan = max(0, $f['unidades_periodo'] - $stock);
                $riesgo = $faltan * (float) ($p->price ?? 0);
                $ventaEnRiesgo += $riesgo;
                $quiebres[] = [
                    'producto'       => $p->name,
                    'product_id'     => (int) $pid,
                    'stock'          => round($stock, 1),
                    'demanda_periodo' => round($f['unidades_periodo'], 1),
                    'dias_cobertura' => $dias,
                    'venta_en_riesgo' => round($riesgo, 2),
                    'confianza'      => $f['confianza'],
                ];
                // Reposición: cubrir horizonte + colchón, descontando lo que ya hay.
                $necesario = $diarioProy * ($horizonte + $colchon);
                $pedir = max(0, ceil($necesario - $stock));
                if ($pedir > 0) {
                    $reposicion[] = [
                        'producto'   => $p->name,
                        'product_id' => (int) $pid,
                        'stock'      => round($stock, 1),
                        'pedir'      => (int) $pedir,
                        'costo_estimado' => round($pedir * (float) ($p->cost ?? 0), 2),
                        'cubre_dias' => $horizonte + $colchon,
                        'confianza'  => $f['confianza'],
                    ];
                }
            }
        }

        // Negocio nuevo (Import King vende desde oct-2026): con todos los productos sin
        // historia la pantalla salía en ceros sin decir por qué.
        $nota = null;
        if ($ritmo) {
            $nota = "Negocio nuevo: la demanda se proyecta con el ritmo diario de los últimos {$ritmo['dias']} días "
                . "(desde el {$ritmo['desde']}, {$ritmo['dias_con_venta']} con ventas). Confianza muy baja, rango ±50 %: "
                . 'el método mensual con estacionalidad entra solo cuando haya ' . intdiv(self::DIAS_MODO_RITMO, 30) . ' meses de historia.';
        } elseif ($sinHistoria > 0 && $sinHistoria === count($series)) {
            $primera = DB::table('sales')->where('company_id', $cid)->whereRaw($this->notVoid())->min('created_at');
            $listo = $primera ? \Carbon\Carbon::parse($primera)->startOfMonth()->addMonths(self::MIN_MESES_CONFIABLE) : null;
            $nota = 'Hay ventas desde ' . ($primera ? \Carbon\Carbon::parse($primera)->format('d/m/Y') : 'hace poco')
                . ', pero un pronóstico necesita al menos ' . self::MIN_MESES_CONFIABLE . ' meses cerrados con ventas de cada producto (el mes en curso no cuenta).'
                . ($listo ? ' Los primeros pronósticos aparecen, como pronto, el ' . $listo->format('d/m/Y') . '.' : '');
        }

        usort($quiebres,   fn ($a, $b) => $b['venta_en_riesgo'] <=> $a['venta_en_riesgo']);
        usort($reposicion, fn ($a, $b) => $b['costo_estimado'] <=> $a['costo_estimado']);

        return [
            'kpis' => [
                'productos_analizados' => count($series),
                'sin_historia'         => $sinHistoria,
                'quiebres_proyectados' => count($quiebres),
                'venta_en_riesgo'      => round($ventaEnRiesgo, 2),
                'unidades_a_reponer'   => (int) array_sum(array_column($reposicion, 'pedir')),
                'inversion_reposicion' => round(array_sum(array_column($reposicion, 'costo_estimado')), 2),
            ],
            'quiebres_proyectados' => array_slice($quiebres, 0, 50),
            'reposicion_sugerida'  => array_slice($reposicion, 0, 50),
            'estacionalidad'       => $this->estacionalidad($cid),
            'parametros'           => ['horizonte_dias' => $horizonte, 'colchon_dias' => $colchon,
                                       'meses_historia' => self::MESES_HISTORIA,
                                       'min_meses_confiable' => self::MIN_MESES_CONFIABLE,
                                       'metodo' => $ritmo ? 'ritmo_diario' : 'mensual'],
            'generado_en'          => now()->toDateTimeString(),
            '_ai'                  => false,
        ] + ($nota ? ['nota' => $nota] : []);
    }

    /**
     * Proyección de un producto a partir de su serie mensual.
     * Devuelve unidades esperadas en el horizonte, banda y nivel de confianza.
     */
    /**
     * Historia corta (< DIAS_MODO_RITMO): unidades por producto desde la primera venta
     * válida hasta ayer (hoy está a medias). Null si el negocio ya tiene historia larga.
     */
    private function ritmoReciente(int $cid): ?array
    {
        $primera = DB::table('sales')->where('company_id', $cid)->whereRaw($this->notVoid())->min('created_at');
        if (! $primera) return null;
        $desde = \Carbon\Carbon::parse($primera)->startOfDay();
        $hoy = now()->startOfDay();
        $dias = (int) floor(abs($desde->diffInDays($hoy)));
        if ($dias >= self::DIAS_MODO_RITMO) return null;
        $dias = max(1, $dias);

        $filas = DB::select(
            "SELECT si.product_id AS pid, COALESCE(SUM(si.qty),0) AS unidades
               FROM sale_items si JOIN sales s ON s.id = si.sale_id
              WHERE si.company_id = ? AND {$this->notVoid('s')} AND s.created_at >= ? AND s.created_at < ?
              GROUP BY 1",
            [$cid, $desde, $hoy]
        );
        $unidades = [];
        foreach ($filas as $r) $unidades[(int) $r->pid] = (float) $r->unidades;
        $conVenta = (int) DB::table('sales')->where('company_id', $cid)->whereRaw($this->notVoid())
            ->where('created_at', '>=', $desde)->where('created_at', '<', $hoy)
            ->selectRaw('COUNT(DISTINCT DATE(created_at)) AS n')->value('n');

        return ['dias' => $dias, 'dias_con_venta' => $conVenta, 'desde' => $desde->format('d/m/Y'), 'unidades' => $unidades];
    }

    /** Proyección por ritmo diario (historia corta): unidades del período ÷ días × horizonte, ±50 %. */
    private function proyectarRitmo(float $unidades, int $dias, int $horizonte): array
    {
        if ($unidades <= 0) {
            return ['confiable' => false, 'confianza' => 'sin historia suficiente',
                    'unidades_periodo' => 0.0, 'min' => 0.0, 'max' => 0.0,
                    'nota' => 'Sin ventas desde que empezó a vender la tienda.'];
        }
        $periodo = $unidades / max(1, $dias) * $horizonte;
        return [
            'confiable'        => true,
            'confianza'        => 'muy baja',
            'meses_con_venta'  => 0,
            'unidades_mes'     => round($unidades / max(1, $dias) * 30, 2),
            'unidades_periodo' => round($periodo, 2),
            'min'              => round($periodo * 0.5, 1),
            'max'              => round($periodo * 1.5, 1),
            'factor_estacional' => 1.0,
            'metodo'           => 'ritmo_diario',
        ];
    }

    /** Mes ('YYYY-MM') de la primera venta de la empresa: antes no había negocio que medir. */
    private function mesInicio(int $cid): ?string
    {
        $primera = DB::table('sales')->where('company_id', $cid)->whereRaw($this->notVoid())->min('created_at');
        return $primera ? \Carbon\Carbon::parse($primera)->format('Y-m') : null;
    }

    private function proyectar(array $serie, int $horizonte, ?string $inicio = null): array
    {
        // Rellena los meses sin venta con 0: un mes sin ventas ES información
        // (desde que la empresa empezó a vender; antes, no).
        $meses = [];
        $cursor = now()->subMonths(self::MESES_HISTORIA)->startOfMonth();
        if ($inicio && $inicio > $cursor->format('Y-m')) $cursor = \Carbon\Carbon::createFromFormat('Y-m-d', $inicio . '-01')->startOfMonth();
        $fin = now()->startOfMonth();
        while ($cursor <= $fin) {
            $k = $cursor->format('Y-m');
            $meses[$k] = (float) ($serie[$k] ?? 0);
            $cursor = $cursor->copy()->addMonth();
        }
        // El mes en curso está incompleto: no distorsiona el promedio.
        array_pop($meses);

        $conVenta = count(array_filter($meses, fn ($v) => $v > 0));
        if ($conVenta < self::MIN_MESES_CONFIABLE) {
            return [
                'confiable' => false,
                'confianza' => 'sin historia suficiente',
                'unidades_periodo' => 0.0, 'min' => 0.0, 'max' => 0.0,
                'nota' => "Solo {$conVenta} mes(es) con ventas: no alcanza para proyectar.",
            ];
        }

        $valores = array_values($meses);
        $n = count($valores);

        // Promedio ponderado: los últimos 6 meses pesan más que los antiguos.
        $ventana = array_slice($valores, -6);
        $pesos = [];
        for ($i = 0; $i < count($ventana); $i++) $pesos[] = $i + 1;   // 1,2,3…
        $sumaPesos = array_sum($pesos);
        $base = 0.0;
        foreach ($ventana as $i => $v) $base += $v * $pesos[$i];
        $base = $sumaPesos > 0 ? $base / $sumaPesos : 0.0;            // unidades/mes

        // Estacionalidad: mismo mes del año pasado vs. promedio de ese año.
        $factor = 1.0;
        if ($n >= 13) {
            $mesObjetivo = now()->addDays($horizonte)->format('n');
            $mismoMesAnterior = null;
            foreach ($meses as $k => $v) {
                if (date('n', strtotime($k . '-01')) == $mesObjetivo && $k < now()->format('Y-m')) {
                    $mismoMesAnterior = $v;   // se queda con el más reciente que cumple
                }
            }
            $promAnual = array_sum($valores) / max(1, $n);
            if ($mismoMesAnterior !== null && $promAnual > 0) {
                $factor = $mismoMesAnterior / $promAnual;
                $factor = max(0.5, min(2.0, $factor));   // acota rarezas
            }
        }

        $mensual = $base * $factor;
        $periodo = $mensual * ($horizonte / 30.0);

        // Banda a partir de la desviación de la ventana reciente.
        $media = array_sum($ventana) / max(1, count($ventana));
        $var = 0.0;
        foreach ($ventana as $v) $var += ($v - $media) ** 2;
        $desv = sqrt($var / max(1, count($ventana)));
        $bandaMes = $desv * ($horizonte / 30.0);
        // Con 1–2 meses la desviación no dice nada (con un solo mes es 0): banda de ±50 %.
        if ($conVenta < 3) $bandaMes = max($bandaMes, $periodo * 0.5);

        $confianza = $conVenta >= 12 ? 'alta' : ($conVenta >= 6 ? 'media' : ($conVenta >= 3 ? 'baja' : 'muy baja'));

        return [
            'confiable'        => true,
            'confianza'        => $confianza,
            'meses_con_venta'  => $conVenta,
            'unidades_mes'     => round($mensual, 2),
            'unidades_periodo' => round(max(0, $periodo), 2),
            'min'              => round(max(0, $periodo - $bandaMes), 1),
            'max'              => round($periodo + $bandaMes, 1),
            'factor_estacional' => round($factor, 2),
        ];
    }

    /** Índice de estacionalidad del negocio: qué meses vendes más. */
    private function estacionalidad(int $cid): array
    {
        try {
            $rows = DB::select(
                "SELECT EXTRACT(month FROM created_at)::int AS mes,
                        COALESCE(SUM(total),0) AS total, COUNT(*) AS tickets
                   FROM sales
                  WHERE company_id = ? AND {$this->notVoid()}
                    AND created_at >= ?
                  GROUP BY 1 ORDER BY 1",
                [$cid, now()->subMonths(self::MESES_HISTORIA)]
            );
            if (! $rows) return [];
            $prom = array_sum(array_map(fn ($r) => (float) $r->total, $rows)) / count($rows);
            $nombres = ['', 'Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
            return array_map(fn ($r) => [
                'mes'    => $nombres[(int) $r->mes] ?? (string) $r->mes,
                'total'  => round((float) $r->total, 2),
                'indice' => $prom > 0 ? round(((float) $r->total / $prom) * 100) : 100,
            ], $rows);
        } catch (\Throwable $e) {
            Log::warning('demand-forecast estacionalidad: ' . $e->getMessage());
            return [];
        }
    }

    private function serieMensual(int $cid, int $pid): array
    {
        $rows = DB::select(
            "SELECT to_char(s.created_at,'YYYY-MM') AS mes, COALESCE(SUM(si.qty),0) AS unidades
               FROM sale_items si JOIN sales s ON s.id = si.sale_id
              WHERE si.company_id = ? AND si.product_id = ? AND {$this->notVoid('s')}
                AND s.created_at >= ?
              GROUP BY 1 ORDER BY 1",
            [$cid, $pid, now()->subMonths(self::MESES_HISTORIA)->startOfMonth()]
        );
        $out = [];
        foreach ($rows as $r) $out[$r->mes] = (float) $r->unidades;
        return $out;
    }

    /** Narrativa opcional: la IA solo redacta sobre agregados ya calculados. */
    private function narrarResumen(array &$payload, int $horizonte): ?string
    {
        $k = $payload['kpis'];
        $conHistoria = (int) $k['productos_analizados'] - (int) $k['sin_historia'];
        // Sin un solo producto pronosticable no hay nada que redactar: no se llama a la IA.
        if ($conHistoria <= 0) {
            return $k['productos_analizados'] > 0
                ? "Ningún producto tiene aún " . self::MIN_MESES_CONFIABLE . " meses cerrados con ventas: el pronóstico se activa solo cuando los tenga."
                : null;
        }
        $top = array_slice($payload['quiebres_proyectados'], 0, 3);
        $texto = $this->narrate(
            'analista de inventario de una perfumería peruana',
            [
                'horizonte_dias'       => $horizonte,
                'quiebres_proyectados' => $k['quiebres_proyectados'],
                'venta_en_riesgo'      => $k['venta_en_riesgo'],
                'inversion_reposicion' => $k['inversion_reposicion'],
                'productos_sin_historia' => $k['sin_historia'],
                'top_riesgo'           => array_map(fn ($q) => [$q['producto'], $q['dias_cobertura'], $q['venta_en_riesgo']], $top),
            ],
            'Resume en 2-3 frases qué se va a quebrar, cuánta venta está en riesgo y qué conviene pedir. Español peruano, directo, sin inventar cifras.'
        );
        if ($texto) { $payload['_ai'] = true; return $texto; }

        // Plantilla determinista: la app no depende de la IA.
        if ($k['quiebres_proyectados'] === 0) {
            return "Con el stock actual cubres los próximos {$horizonte} días en todos los productos con historia suficiente.";
        }
        return "Se proyectan {$k['quiebres_proyectados']} quiebres en los próximos {$horizonte} días, con "
            . 'S/ ' . number_format($k['venta_en_riesgo'], 2) . ' en venta en riesgo. Reponer costaría alrededor de S/ '
            . number_format($k['inversion_reposicion'], 2) . '.';
    }

    private function vacio(int $horizonte, int $colchon, string $msg): array
    {
        return [
            'kpis' => ['productos_analizados' => 0, 'sin_historia' => 0, 'quiebres_proyectados' => 0,
                       'venta_en_riesgo' => 0, 'unidades_a_reponer' => 0, 'inversion_reposicion' => 0],
            'quiebres_proyectados' => [], 'reposicion_sugerida' => [], 'estacionalidad' => [],
            'parametros' => ['horizonte_dias' => $horizonte, 'colchon_dias' => $colchon],
            'generado_en' => now()->toDateTimeString(), '_ai' => false, 'nota' => $msg,
        ];
    }
}
