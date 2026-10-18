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
 * su banda (mínimo–máximo), y los que tienen menos de 3 meses con ventas NO se
 * pronostican: se marcan "sin historia suficiente" en vez de inventar un número.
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
    private const MIN_MESES_CONFIABLE = 3;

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
        if ($refresh) Cache::forget($key);

        $payload = Cache::remember($key, 45 * 60, function () use ($cid, $horizonte, $colchon) {
            return $this->construir($cid, $horizonte, $colchon);
        });

        // La narrativa va fuera del caché pesado: es barata y se apoya en agregados.
        $payload['resumen'] = $this->narrarResumen($payload, $horizonte);
        $payload['ai'] = $payload['resumen'] !== null && ($payload['_ai'] ?? false);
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
        $f = $this->proyectar($serie, $horizonte);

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
        $ventaEnRiesgo = 0.0;

        foreach ($series as $pid => $serie) {
            $p = $prods->get($pid);
            if (! $p) continue;

            $f = $this->proyectar($serie, $horizonte);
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
                                       'min_meses_confiable' => self::MIN_MESES_CONFIABLE],
            'generado_en'          => now()->toDateTimeString(),
            '_ai'                  => false,
        ];
    }

    /**
     * Proyección de un producto a partir de su serie mensual.
     * Devuelve unidades esperadas en el horizonte, banda y nivel de confianza.
     */
    private function proyectar(array $serie, int $horizonte): array
    {
        // Rellena los meses sin venta con 0: un mes sin ventas ES información.
        $meses = [];
        $cursor = now()->subMonths(self::MESES_HISTORIA)->startOfMonth();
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

        $confianza = $conVenta >= 12 ? 'alta' : ($conVenta >= 6 ? 'media' : 'baja');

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
