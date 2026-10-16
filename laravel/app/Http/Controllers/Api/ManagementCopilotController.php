<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * ManagementCopilotController — microapp "Copiloto Gerencial" (management-copilot).
 *
 * El informe de "lunes por la mañana" del dueño: pulso del negocio, riesgos con
 * cifras, las 3 mayores oportunidades, las 3 mayores fugas de plata y un plan de
 * la semana priorizado por impacto en soles.
 *
 * REGLA DE ORO: **la IA redacta, NUNCA calcula**. Todos los números salen de SQL
 * tenant-scoped sobre PostgreSQL; a Gemini se le manda un JSON YA calculado y solo
 * devuelve narrativa. Sin GEMINI_API_KEY (o si falla la cadena de modelos) el texto
 * se arma con plantillas sobre los MISMOS números y la respuesta marca ai:false.
 *
 * Cada sección degrada sola: si falta una tabla (product_lots, digemid_alerts,
 * customers…) esa parte va en cero y el resto del informe se entrega igual.
 */
class ManagementCopilotController extends Controller
{
    /**
     * Blindaje de rol (refactor de roles). Copiloto gerencial (KPIs de negocio): SOLO gerencial (admin/contador).
     * El middleware `role` corre tras OAuth/Tenant, con el usuario ya fijado.
     */
    public function __construct()
    {
        $this->middleware('role:admin,contador');
    }

    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG = 'management-copilot';
    private const APP_NAME = 'Copiloto Gerencial';

    /** TTL del texto redactado por IA (45 min por empresa). */
    private const AI_TTL = 2700;

    private const OVERSTOCK_MONTHS = 6;    // cobertura > 6 meses = sobrestock
    private const HEALTHY_MONTHS = 3;      // cobertura "sana" objetivo
    private const DEAD_STOCK_DAYS = 90;    // sin venta > 90 días = stock muerto
    private const TARGET_MARGIN = 0.25;    // margen objetivo para oportunidades de precio
    private const MAX_PRICE_UP = 0.15;     // tope realista de alza de precio (+15%)
    private const DORMANT_FROM = 60;       // cliente dormido: 60–365 días sin comprar
    private const DORMANT_TO = 365;

    // ── Endpoint ────────────────────────────────────────────────────────────────

    /** GET /apphub/apps/management-copilot/briefing?months=12&refresh=0 */
    public function briefing(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $months = max(3, min(36, (int) $request->query('months', 12)));
        $refresh = (string) $request->query('refresh', '0') === '1';

        $metrics = $this->productMetrics($cid);
        $pulso   = $this->pulso($cid, $months);
        $riesgos = $this->riesgos($cid, $metrics);
        $oportunidades = $this->oportunidades($cid, $metrics, $riesgos);
        $fugas   = $this->fugas($cid, $metrics, $riesgos, $pulso);
        $plan    = $this->plan($oportunidades, $fugas);

        // Lo que ve la IA: solo indicadores ya calculados (nunca datos crudos).
        $contexto = [
            'pulso' => [
                'ventas_mes'            => $pulso['ventas_mes'],
                'ventas_mes_anterior'   => $pulso['ventas_mes_anterior'],
                'variacion_mes_pct'     => $pulso['variacion_mes_pct'],
                'ventas_ano_pasado'     => $pulso['ventas_mismo_mes_ano_pasado'],
                'variacion_anual_pct'   => $pulso['variacion_anual_pct'],
                'margen_bruto'          => $pulso['margen_bruto'],
                'margen_pct'            => $pulso['margen_pct'],
                'ticket_promedio'       => $pulso['ticket_promedio'],
                'tickets'               => $pulso['tickets'],
                'tendencia'             => $pulso['tendencia'],
            ],
            'riesgos' => [
                'capital_inmovilizado'  => $riesgos['capital_inmovilizado']['monto'],
                'por_vencer_90d_valor'  => $riesgos['vencimientos']['valor_total'],
                'lotes_por_vencer'      => $riesgos['vencimientos']['lotes'],
                'quiebres'              => $riesgos['quiebres']['productos'],
                'venta_mensual_en_riesgo' => $riesgos['quiebres']['venta_mensual_en_riesgo'],
                'lotes_bloqueados_digemid' => $riesgos['digemid']['lotes'],
                'semaforo'              => $riesgos['semaforo'],
            ],
            'oportunidades' => array_map(fn ($o) => ['titulo' => $o['titulo'], 'monto' => $o['monto']], $oportunidades),
            'fugas'         => array_map(fn ($f) => ['titulo' => $f['titulo'], 'monto' => $f['monto']], $fugas),
            'plan'          => array_map(fn ($p) => ['accion' => $p['accion'], 'impacto' => $p['impacto']], $plan),
        ];

        $cacheKey = 'mgmt_copilot:briefing_ai:' . $cid . ':' . $months;
        if ($refresh) Cache::forget($cacheKey);

        $texto = Cache::get($cacheKey);
        if (! is_string($texto) || $texto === '') {
            $texto = $this->narrate(
                'el asesor gerencial de una botica peruana que escribe el informe del lunes por la mañana para el dueño',
                $contexto,
                'redacta en 4 o 5 frases: cómo viene el mes, el riesgo más grande con su monto, la oportunidad más rentable y con qué acción debería arrancar la semana. No repitas todos los números, elige los que más pesan.',
                380
            );
            if (is_string($texto) && $texto !== '') {
                Cache::put($cacheKey, $texto, self::AI_TTL);
            }
        }

        $ai = is_string($texto) && $texto !== '';
        if (! $ai) {
            $texto = $this->plantilla($pulso, $riesgos, $oportunidades, $fugas, $plan);
        }

        return response()->json([
            'generado_en'   => Carbon::now()->toIso8601String(),
            'ai'            => $ai,
            'periodo'       => $pulso['periodo'],
            'resumen'       => $texto,
            'pulso'         => $pulso,
            'riesgos'       => $riesgos,
            'oportunidades' => $oportunidades,
            'fugas'         => $fugas,
            'plan'          => $plan,
        ]);
    }

    // ── 1) Pulso ────────────────────────────────────────────────────────────────

    /**
     * Mes en curso vs. mismo tramo del mes anterior vs. mismo tramo del año
     * pasado (comparar un mes a medias contra meses completos exagera la caída).
     */
    private function pulso(int $cid, int $months): array
    {
        $now = Carbon::now();
        $curFrom = $now->copy()->startOfMonth();
        $curTo = $now->copy();

        list($prevFrom, $prevTo) = $this->sameSpan($now, 'month');
        list($yearFrom, $yearTo) = $this->sameSpan($now, 'year');

        $cur  = $this->salesRange($cid, $curFrom, $curTo);
        $prev = $this->salesRange($cid, $prevFrom, $prevTo);
        $year = $this->salesRange($cid, $yearFrom, $yearTo);

        $pct = function ($a, $b) {
            return $b > 0 ? round((($a - $b) / $b) * 100, 1) : null;
        };
        $varMes = $pct($cur['ventas'], $prev['ventas']);
        $varAno = $pct($cur['ventas'], $year['ventas']);

        $tendencia = 'estable';
        if ($varMes !== null) {
            if ($varMes >= 5) $tendencia = 'al alza';
            elseif ($varMes <= -5) $tendencia = 'a la baja';
        }

        return [
            'periodo' => [
                'meses'  => $months,
                'desde'  => $curFrom->toDateString(),
                'hasta'  => $curTo->toDateString(),
                'etiqueta' => 'Del ' . $curFrom->format('d/m') . ' al ' . $curTo->format('d/m/Y'),
            ],
            'ventas_mes'                 => $cur['ventas'],
            'ventas_mes_anterior'        => $prev['ventas'],
            'variacion_mes_pct'          => $varMes,
            'ventas_mismo_mes_ano_pasado'=> $year['ventas'],
            'variacion_anual_pct'        => $varAno,
            'margen_bruto'               => $cur['margen'],
            'margen_pct'                 => $cur['margen_pct'],
            'ticket_promedio'            => $cur['ticket_promedio'],
            'tickets'                    => $cur['tickets'],
            'descuentos'                 => $cur['descuentos'],
            'tendencia'                  => $tendencia,
            'serie'                      => $this->serie($cid, $months),
        ];
    }

    /** Mismo tramo de días del mes/año anterior (recortado si ese mes es más corto). */
    private function sameSpan(Carbon $now, string $unit): array
    {
        $ref = $unit === 'year' ? $now->copy()->subYearNoOverflow() : $now->copy()->subMonthNoOverflow();
        $from = $ref->copy()->startOfMonth();
        $to = $from->copy()->addDays($now->day - 1)->endOfDay();
        $cap = $from->copy()->endOfMonth();
        if ($to->greaterThan($cap)) $to = $cap;
        return [$from, $to];
    }

    /** Ventas, tickets, margen bruto y descuentos de un rango. */
    private function salesRange(int $cid, Carbon $from, Carbon $to): array
    {
        $descCol = Schema::hasColumn('sales', 'discount_total') ? 'COALESCE(SUM(s.discount_total),0)' : '0';

        $s = DB::selectOne(
            "SELECT COALESCE(SUM(s.total),0) AS ventas, COUNT(*) AS tickets, {$descCol} AS descuentos
             FROM sales s
             WHERE s.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}",
            [$cid, $from, $to]
        );

        $i = DB::selectOne(
            "SELECT COALESCE(SUM(si.total),0) AS revenue,
                    COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0) AS cogs
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             LEFT JOIN products p ON p.id = si.product_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}",
            [$cid, $from, $to]
        );

        $ventas  = (float) ($s->ventas ?? 0);
        $tickets = (int) ($s->tickets ?? 0);
        $revenue = (float) ($i->revenue ?? 0);
        $cogs    = (float) ($i->cogs ?? 0);
        $margen  = $revenue - $cogs;

        return [
            'ventas'          => round($ventas, 2),
            'tickets'         => $tickets,
            'ticket_promedio' => $tickets > 0 ? round($ventas / $tickets, 2) : 0.0,
            'margen'          => round($margen, 2),
            'margen_pct'      => $revenue > 0 ? round($margen / $revenue * 100, 1) : 0.0,
            'descuentos'      => round((float) ($s->descuentos ?? 0), 2),
        ];
    }

    /** Serie mensual de ventas para el sparkline del informe. */
    private function serie(int $cid, int $months): array
    {
        $from = Carbon::now()->subMonthsNoOverflow($months)->startOfMonth();
        $rows = DB::select(
            "SELECT to_char(s.created_at,'YYYY-MM') AS ym, COALESCE(SUM(s.total),0) AS total
             FROM sales s
             WHERE s.company_id = ? AND s.created_at >= ? AND {$this->notVoid('s')}
             GROUP BY ym ORDER BY ym",
            [$cid, $from]
        );
        return array_map(fn ($r) => ['mes' => $r->ym, 'total' => round((float) $r->total, 2)], $rows);
    }

    // ── 2) Riesgos con cifras ───────────────────────────────────────────────────

    private function riesgos(int $cid, array $metrics): array
    {
        $inmovilizado = $this->capitalInmovilizado($metrics);
        $vencimientos = $this->vencimientos($cid, $metrics);
        $quiebres     = $this->quiebres($metrics);
        $digemid      = $this->digemidBloqueados($cid);

        // Semáforo: rojo si hay plata perdiéndose ya, ámbar si hay amenaza cerca.
        $semaforo = 'verde';
        if ($digemid['lotes'] > 0 || $vencimientos['d30_valor'] > 0 || $quiebres['productos'] > 0) {
            $semaforo = 'ambar';
        }
        if ($digemid['lotes'] > 0
            || $vencimientos['d30_valor'] >= 500
            || $quiebres['venta_mensual_en_riesgo'] >= 1000) {
            $semaforo = 'rojo';
        }

        return [
            'semaforo' => $semaforo,
            'capital_inmovilizado' => $inmovilizado,
            'vencimientos' => $vencimientos,
            'quiebres' => $quiebres,
            'digemid' => $digemid,
        ];
    }

    /** Sobrestock (excedente sobre 3 meses de cobertura) + productos sin rotación. */
    private function capitalInmovilizado(array $metrics): array
    {
        $sobrestock = 0.0; $nSobre = 0;
        $sinRotacion = 0.0; $nSin = 0;
        $top = [];

        foreach ($metrics as $m) {
            $stock = (float) $m->stock;
            $cost  = (float) $m->cost;
            if ($stock <= 0 || $cost <= 0) continue;

            $mensual = (float) $m->qty_90 / 3.0;
            $dias = $m->days_since_sale;

            if ((float) $m->qty_all <= 0 || ($dias !== null && $dias > self::DEAD_STOCK_DAYS)) {
                $monto = $stock * $cost;
                $sinRotacion += $monto; $nSin++;
                $top[] = ['producto' => $m->name, 'monto' => round($monto, 2), 'motivo' => (float) $m->qty_all <= 0 ? 'nunca vendido' : 'sin venta hace ' . $dias . ' días'];
                continue;
            }

            $cobertura = $mensual > 0 ? $stock / $mensual : null;
            if ($cobertura !== null && $cobertura > self::OVERSTOCK_MONTHS) {
                $exceso = max(0, $stock - $mensual * self::HEALTHY_MONTHS) * $cost;
                if ($exceso > 0) {
                    $sobrestock += $exceso; $nSobre++;
                    $top[] = ['producto' => $m->name, 'monto' => round($exceso, 2), 'motivo' => round($cobertura, 1) . ' meses de cobertura'];
                }
            }
        }

        usort($top, fn ($a, $b) => $b['monto'] <=> $a['monto']);

        return [
            'monto'        => round($sobrestock + $sinRotacion, 2),
            'sobrestock'   => round($sobrestock, 2),
            'sin_rotacion' => round($sinRotacion, 2),
            'productos_sobrestock' => $nSobre,
            'productos_sin_rotacion' => $nSin,
            'top' => array_slice($top, 0, 5),
        ];
    }

    /** Lotes por vencer a 30/60/90 días con el valor que se perdería. */
    private function vencimientos(int $cid, array $metrics): array
    {
        $vacio = [
            'lotes' => 0, 'valor_total' => 0.0,
            'd30' => 0, 'd60' => 0, 'd90' => 0,
            'd30_valor' => 0.0, 'd60_valor' => 0.0, 'd90_valor' => 0.0,
            'top' => [], 'disponible' => false,
        ];

        $c = $this->lotCols();
        if ($c === null) return $vacio;

        // Demanda diaria por producto: lo que alcanza a venderse antes del vencimiento.
        $demanda = [];
        foreach ($metrics as $m) $demanda[(int) $m->id] = (float) $m->qty_90 / 90.0;

        $limite = Carbon::now()->addDays(90)->endOfDay();
        $lotSel = $c['lot'] !== null ? "pl.{$c['lot']}" : "NULL";

        $sql = "SELECT pl.product_id, {$lotSel} AS lote,
                       pl.{$c['exp']} AS vence,
                       COALESCE(pl.{$c['qty']},0) AS qty,
                       COALESCE(p.cost,0) AS cost, p.name AS producto
                FROM product_lots pl
                JOIN products p ON p.id = pl.product_id
                WHERE p.company_id = ?
                  AND COALESCE(pl.{$c['qty']},0) > 0
                  AND pl.{$c['exp']} IS NOT NULL
                  AND pl.{$c['exp']} <= ?";
        $bind = [$cid, $limite];

        if ($c['company']) { $sql .= " AND pl.company_id = ?"; $bind[] = $cid; }
        if ($c['status'])  { $sql .= " AND COALESCE(lower(pl.status),'') NOT IN ('inactivo','anulado','eliminado','vencido')"; }

        $sql .= " ORDER BY pl.{$c['exp']} ASC";

        try {
            $rows = DB::select($sql, $bind);
        } catch (\Throwable $e) {
            return $vacio;
        }

        $hoy = Carbon::now()->startOfDay();
        $out = $vacio;
        $out['disponible'] = true;
        $top = [];

        foreach ($rows as $r) {
            $vence = Carbon::parse($r->vence)->startOfDay();
            $dias = max(0, (int) $hoy->diffInDays($vence, false));
            $qty = (float) $r->qty;
            $cost = (float) $r->cost;

            // Solo es "riesgo" lo que la demanda NO alcanza a vender antes de vencer.
            $vendible = ($demanda[(int) $r->product_id] ?? 0) * $dias;
            $enRiesgo = max(0, $qty - $vendible);
            $valor = round($enRiesgo * $cost, 2);

            $out['lotes']++;
            $out['valor_total'] += $valor;
            if ($dias <= 30)      { $out['d30']++; $out['d30_valor'] += $valor; }
            elseif ($dias <= 60)  { $out['d60']++; $out['d60_valor'] += $valor; }
            else                  { $out['d90']++; $out['d90_valor'] += $valor; }

            if ($valor > 0) {
                $top[] = [
                    'producto' => $r->producto,
                    'lote'     => $r->lote,
                    'vence'    => $vence->toDateString(),
                    'dias'     => $dias,
                    'unidades_en_riesgo' => round($enRiesgo, 1),
                    'monto'    => $valor,
                ];
            }
        }

        usort($top, fn ($a, $b) => $b['monto'] <=> $a['monto']);
        $out['top'] = array_slice($top, 0, 5);
        foreach (['valor_total', 'd30_valor', 'd60_valor', 'd90_valor'] as $k) {
            $out[$k] = round($out[$k], 2);
        }
        return $out;
    }

    /** Quiebres: stock <= min_stock con demanda real → venta mensual en riesgo. */
    private function quiebres(array $metrics): array
    {
        $n = 0; $riesgo = 0.0; $top = [];

        foreach ($metrics as $m) {
            $min = (float) $m->min_stock;
            if ($min <= 0) continue;
            $stock = (float) $m->stock;
            if ($stock > $min) continue;

            $n++;
            $mensual = (float) $m->qty_90 / 3.0;
            $precio = (float) $m->price;
            $monto = round($mensual * $precio, 2);
            $riesgo += $monto;
            if ($monto > 0) {
                $top[] = [
                    'producto' => $m->name,
                    'stock' => $stock,
                    'min_stock' => $min,
                    'venta_mensual' => round($mensual, 1),
                    'monto' => $monto,
                ];
            }
        }

        usort($top, fn ($a, $b) => $b['monto'] <=> $a['monto']);

        return [
            'productos' => $n,
            'venta_mensual_en_riesgo' => round($riesgo, 2),
            'top' => array_slice($top, 0, 5),
        ];
    }

    /** Lotes bloqueados por retiros DIGEMID que TODAVÍA tienen stock en la botica. */
    private function digemidBloqueados(int $cid): array
    {
        $vacio = ['lotes' => 0, 'unidades' => 0.0, 'monto' => 0.0, 'top' => [], 'disponible' => false];

        if (! Schema::hasTable('digemid_alerts')) return $vacio;
        $c = $this->lotCols();
        if ($c === null || $c['lot'] === null) return $vacio;

        $cond = [];
        if (Schema::hasColumn('digemid_alerts', 'blocked')) $cond[] = "COALESCE(da.blocked, false) = true";
        if (Schema::hasColumn('digemid_alerts', 'source'))  $cond[] = "upper(COALESCE(da.source,'')) LIKE '%RETIRO%'";
        $where = $cond ? '(' . implode(' OR ', $cond) . ')' : '1=1';

        $bind = [$cid];
        $extra = '';
        if (Schema::hasColumn('digemid_alerts', 'company_id')) {
            $extra .= " AND (da.company_id IS NULL OR da.company_id = ?)";
            $bind[] = $cid;
        }
        if ($c['company']) { $extra .= " AND pl.company_id = ?"; $bind[] = $cid; }

        $sql = "SELECT p.name AS producto, pl.{$c['lot']} AS lote,
                       COALESCE(pl.{$c['qty']},0) AS qty, COALESCE(p.cost,0) AS cost
                FROM digemid_alerts da
                JOIN product_lots pl ON upper(trim(pl.{$c['lot']})) = upper(trim(da.lot))
                JOIN products p ON p.id = pl.product_id
                WHERE p.company_id = ?
                  AND da.lot IS NOT NULL AND trim(da.lot) <> ''
                  AND COALESCE(pl.{$c['qty']},0) > 0
                  AND {$where}{$extra}";

        try {
            $rows = DB::select($sql, $bind);
        } catch (\Throwable $e) {
            return $vacio;
        }

        $out = $vacio;
        $out['disponible'] = true;
        foreach ($rows as $r) {
            $qty = (float) $r->qty;
            $monto = round($qty * (float) $r->cost, 2);
            $out['lotes']++;
            $out['unidades'] += $qty;
            $out['monto'] += $monto;
            $out['top'][] = ['producto' => $r->producto, 'lote' => $r->lote, 'unidades' => $qty, 'monto' => $monto];
        }
        usort($out['top'], fn ($a, $b) => $b['monto'] <=> $a['monto']);
        $out['top'] = array_slice($out['top'], 0, 5);
        $out['unidades'] = round($out['unidades'], 1);
        $out['monto'] = round($out['monto'], 2);
        return $out;
    }

    // ── 3) Oportunidades y fugas ────────────────────────────────────────────────

    /** Candidatas a "más plata al bolsillo", ordenadas por monto mensual. */
    private function oportunidades(int $cid, array $metrics, array $riesgos): array
    {
        $cands = [];

        // a) Reponer lo que se está quebrando: venta que hoy se pierde por no tener stock.
        $q = $riesgos['quiebres'];
        if ($q['venta_mensual_en_riesgo'] > 0) {
            $nombres = array_slice(array_column($q['top'], 'producto'), 0, 3);
            $cands[] = [
                'titulo' => 'Reponer los productos en quiebre',
                'monto'  => $q['venta_mensual_en_riesgo'],
                'unidad' => 'venta mensual recuperable',
                'detalle' => $q['productos'] . ' productos están en o por debajo de su stock mínimo y siguen teniendo demanda.',
                'evidencia' => $nombres,
            ];
        }

        // b) Precios por debajo del margen objetivo en productos que SÍ rotan.
        $precio = $this->oportunidadPrecio($metrics);
        if ($precio['monto'] > 0) $cands[] = $precio;

        // c) Clientes dormidos: una compra promedio de vuelta cada uno.
        $clientes = $this->oportunidadClientes($cid);
        if ($clientes !== null && $clientes['monto'] > 0) $cands[] = $clientes;

        // d) Empujar los productos de mejor margen (+20% de unidades).
        $fuertes = $this->oportunidadFuertes($metrics);
        if ($fuertes['monto'] > 0) $cands[] = $fuertes;

        usort($cands, fn ($a, $b) => $b['monto'] <=> $a['monto']);
        return array_slice($cands, 0, 3);
    }

    /** Subir a margen objetivo (con tope +15%) los productos que rotan con margen bajo. */
    private function oportunidadPrecio(array $metrics): array
    {
        $ganancia = 0.0; $n = 0; $top = [];

        foreach ($metrics as $m) {
            $price = (float) $m->price;
            $cost = (float) $m->cost;
            $mensual = (float) $m->qty_90 / 3.0;
            if ($price <= 0 || $cost <= 0 || $mensual <= 0) continue;

            $margenPct = ($price - $cost) / $price;
            if ($margenPct >= 0.15) continue;

            $objetivo = $cost / (1 - self::TARGET_MARGIN);
            $tope = $price * (1 + self::MAX_PRICE_UP);
            $nuevo = min($objetivo, $tope);
            $delta = $nuevo - $price;
            if ($delta <= 0) continue;

            $gan = $delta * $mensual;
            $ganancia += $gan; $n++;
            $top[] = ['producto' => $m->name, 'monto' => round($gan, 2), 'precio_actual' => round($price, 2), 'precio_sugerido' => round($nuevo, 2)];
        }

        usort($top, fn ($a, $b) => $b['monto'] <=> $a['monto']);

        return [
            'titulo' => 'Corregir precios con margen muy bajo',
            'monto'  => round($ganancia, 2),
            'unidad' => 'utilidad adicional al mes',
            'detalle' => $n . ' productos que rotan se venden con menos de 15% de margen; ajustarlos hacia 25% (con tope de +15% de precio) rinde esa utilidad.',
            'evidencia' => array_slice(array_column($top, 'producto'), 0, 3),
            'items' => array_slice($top, 0, 5),
        ];
    }

    /** Clientes que compraban y dejaron de venir (60–365 días). */
    private function oportunidadClientes(int $cid): ?array
    {
        if (! Schema::hasTable('customers')) return null;
        if (! Schema::hasColumn('customers', 'last_sale_at')) return null;

        $tieneGasto = Schema::hasColumn('customers', 'total_spent') && Schema::hasColumn('customers', 'sales_count');
        $ticketSql = $tieneGasto
            ? "COALESCE(AVG(CASE WHEN COALESCE(c.sales_count,0) > 0 THEN c.total_spent / c.sales_count END),0)"
            : "0";

        try {
            $r = DB::selectOne(
                "SELECT COUNT(*) AS n, {$ticketSql} AS ticket
                 FROM customers c
                 WHERE c.company_id = ? AND c.last_sale_at IS NOT NULL
                   AND c.last_sale_at < ? AND c.last_sale_at >= ?",
                [$cid, Carbon::now()->subDays(self::DORMANT_FROM), Carbon::now()->subDays(self::DORMANT_TO)]
            );
        } catch (\Throwable $e) {
            return null;
        }

        $n = (int) ($r->n ?? 0);
        $ticket = round((float) ($r->ticket ?? 0), 2);
        if ($n <= 0 || $ticket <= 0) return null;

        return [
            'titulo' => 'Reactivar clientes dormidos',
            'monto'  => round($n * $ticket, 2),
            'unidad' => 'venta potencial si vuelve una compra',
            'detalle' => $n . ' clientes no compran hace más de ' . self::DORMANT_FROM . ' días; su ticket promedio histórico es S/ ' . number_format($ticket, 2) . '.',
            'evidencia' => [],
        ];
    }

    /** Empujar 20% las unidades de los productos con mejor margen. */
    private function oportunidadFuertes(array $metrics): array
    {
        $lista = [];
        foreach ($metrics as $m) {
            $price = (float) $m->price; $cost = (float) $m->cost;
            $mensual = (float) $m->qty_90 / 3.0;
            if ($price <= 0 || $cost <= 0 || $mensual <= 0) continue;
            $margenUnit = $price - $cost;
            if ($margenUnit <= 0 || ($margenUnit / $price) < 0.25) continue;
            if ((float) $m->stock <= 0) continue;
            $lista[] = ['producto' => $m->name, 'monto' => round($margenUnit * $mensual * 0.20, 2)];
        }
        usort($lista, fn ($a, $b) => $b['monto'] <=> $a['monto']);
        $top = array_slice($lista, 0, 10);

        return [
            'titulo' => 'Impulsar tus productos de mejor margen',
            'monto'  => round(array_sum(array_column($top, 'monto')), 2),
            'unidad' => 'utilidad adicional al mes',
            'detalle' => 'Un 20% más de rotación en tus 10 productos de mayor margen (buena ubicación, sugerencia en mostrador) rinde esa utilidad.',
            'evidencia' => array_slice(array_column($top, 'producto'), 0, 3),
        ];
    }

    /** Por dónde se está yendo la plata, ordenado por monto. */
    private function fugas(int $cid, array $metrics, array $riesgos, array $pulso): array
    {
        $cands = [];

        $inm = $riesgos['capital_inmovilizado'];
        if ($inm['monto'] > 0) {
            $cands[] = [
                'titulo' => 'Capital dormido en el almacén',
                'monto'  => $inm['monto'],
                'unidad' => 'plata parada hoy',
                'detalle' => 'S/ ' . number_format($inm['sobrestock'], 2) . ' en sobrestock y S/ ' . number_format($inm['sin_rotacion'], 2) . ' en productos sin rotación (' . ($inm['productos_sobrestock'] + $inm['productos_sin_rotacion']) . ' productos).',
                'evidencia' => array_slice(array_column($inm['top'], 'producto'), 0, 3),
            ];
        }

        $ven = $riesgos['vencimientos'];
        if ($ven['valor_total'] > 0) {
            $cands[] = [
                'titulo' => 'Mercadería que se vence en 90 días',
                'monto'  => $ven['valor_total'],
                'unidad' => 'pérdida si no se vende',
                'detalle' => $ven['lotes'] . ' lotes por vencer; S/ ' . number_format($ven['d30_valor'], 2) . ' vence en menos de 30 días.',
                'evidencia' => array_slice(array_column($ven['top'], 'producto'), 0, 3),
            ];
        }

        $q = $riesgos['quiebres'];
        if ($q['venta_mensual_en_riesgo'] > 0) {
            $cands[] = [
                'titulo' => 'Ventas que se pierden por quiebre',
                'monto'  => $q['venta_mensual_en_riesgo'],
                'unidad' => 'venta que se deja de hacer al mes',
                'detalle' => $q['productos'] . ' productos con demanda están en o bajo su stock mínimo.',
                'evidencia' => array_slice(array_column($q['top'], 'producto'), 0, 3),
            ];
        }

        $perdida = $this->fugaPerdida($metrics);
        if ($perdida['monto'] > 0) $cands[] = $perdida;

        $dig = $riesgos['digemid'];
        if ($dig['monto'] > 0) {
            $cands[] = [
                'titulo' => 'Stock bloqueado por DIGEMID',
                'monto'  => $dig['monto'],
                'unidad' => 'mercadería que no se puede vender',
                'detalle' => $dig['lotes'] . ' lotes alcanzados por retiros sanitarios siguen con stock (' . $dig['unidades'] . ' unidades).',
                'evidencia' => array_slice(array_column($dig['top'], 'producto'), 0, 3),
            ];
        }

        if ($pulso['descuentos'] > 0) {
            $cands[] = [
                'titulo' => 'Descuentos otorgados este mes',
                'monto'  => $pulso['descuentos'],
                'unidad' => 'menos facturado en el mes',
                'detalle' => 'Los descuentos del mes equivalen a ' . ($pulso['ventas_mes'] > 0 ? round($pulso['descuentos'] / $pulso['ventas_mes'] * 100, 1) : 0) . '% de la venta.',
                'evidencia' => [],
            ];
        }

        usort($cands, fn ($a, $b) => $b['monto'] <=> $a['monto']);
        return array_slice($cands, 0, 3);
    }

    /** Productos que se venden por debajo del costo: pérdida mensual directa. */
    private function fugaPerdida(array $metrics): array
    {
        $perdida = 0.0; $n = 0; $top = [];
        foreach ($metrics as $m) {
            $price = (float) $m->price; $cost = (float) $m->cost;
            $mensual = (float) $m->qty_90 / 3.0;
            if ($price <= 0 || $cost <= 0 || $mensual <= 0) continue;
            if ($price >= $cost) continue;
            $p = ($cost - $price) * $mensual;
            $perdida += $p; $n++;
            $top[] = ['producto' => $m->name, 'monto' => round($p, 2)];
        }
        usort($top, fn ($a, $b) => $b['monto'] <=> $a['monto']);

        return [
            'titulo' => 'Productos que se venden por debajo del costo',
            'monto'  => round($perdida, 2),
            'unidad' => 'pérdida al mes',
            'detalle' => $n . ' productos tienen precio de venta menor a su costo: cada unidad vendida resta utilidad.',
            'evidencia' => array_slice(array_column($top, 'producto'), 0, 3),
            'items' => array_slice($top, 0, 5),
        ];
    }

    // ── 4) Plan de la semana ────────────────────────────────────────────────────

    /** 3–5 acciones concretas ordenadas por impacto en soles. */
    private function plan(array $oportunidades, array $fugas): array
    {
        $acciones = [];

        foreach ($oportunidades as $o) {
            $acciones[] = [
                'accion'  => $this->accionDe($o['titulo']),
                'detalle' => $o['detalle'],
                'impacto' => $o['monto'],
                'tipo'    => 'oportunidad',
                'evidencia' => $o['evidencia'] ?? [],
            ];
        }
        foreach ($fugas as $f) {
            $acciones[] = [
                'accion'  => $this->accionDe($f['titulo']),
                'detalle' => $f['detalle'],
                'impacto' => $f['monto'],
                'tipo'    => 'fuga',
                'evidencia' => $f['evidencia'] ?? [],
            ];
        }

        // Un mismo tema puede llegar por los dos lados (quiebre = fuga y oportunidad).
        $vistos = [];
        $unicas = [];
        foreach ($acciones as $a) {
            $k = mb_strtolower($a['accion']);
            if (isset($vistos[$k])) continue;
            $vistos[$k] = true;
            $unicas[] = $a;
        }

        usort($unicas, fn ($a, $b) => $b['impacto'] <=> $a['impacto']);
        $unicas = array_slice($unicas, 0, 5);

        $out = [];
        $i = 0;
        foreach ($unicas as $a) {
            $i++;
            $a['orden'] = $i;
            $a['prioridad'] = $i === 1 ? 'alta' : ($i <= 3 ? 'media' : 'baja');
            $a['plazo'] = $i === 1 ? 'Hoy mismo' : ($i <= 3 ? 'Esta semana' : 'Antes de fin de mes');
            $out[] = $a;
        }

        if (! $out) {
            $out[] = [
                'orden' => 1, 'prioridad' => 'baja', 'plazo' => 'Esta semana',
                'accion' => 'Registrar costos y stock mínimo de tus productos',
                'detalle' => 'Sin costos ni stock mínimo cargados no se puede medir margen, quiebre ni capital inmovilizado.',
                'impacto' => 0.0, 'tipo' => 'oportunidad', 'evidencia' => [],
            ];
        }
        return $out;
    }

    /** Título del hallazgo → verbo de acción para el plan. */
    private function accionDe(string $titulo): string
    {
        $map = [
            'Reponer los productos en quiebre'      => 'Hacer el pedido de reposición de los productos en quiebre',
            'Ventas que se pierden por quiebre'     => 'Hacer el pedido de reposición de los productos en quiebre',
            'Corregir precios con margen muy bajo'  => 'Ajustar la lista de precios de los productos con margen bajo',
            'Productos que se venden por debajo del costo' => 'Corregir de inmediato los precios que están bajo el costo',
            'Reactivar clientes dormidos'           => 'Llamar o escribir a los clientes que dejaron de comprar',
            'Impulsar tus productos de mejor margen'=> 'Dar mejor ubicación y sugerir en mostrador tus productos de mayor margen',
            'Capital dormido en el almacén'         => 'Liquidar o devolver el stock parado y frenar su recompra',
            'Mercadería que se vence en 90 días'    => 'Rematar por FEFO los lotes próximos a vencer',
            'Stock bloqueado por DIGEMID'           => 'Separar y devolver los lotes bloqueados por DIGEMID',
            'Descuentos otorgados este mes'         => 'Revisar la política de descuentos del mostrador',
        ];
        return $map[$titulo] ?? $titulo;
    }

    // ── Datos base ──────────────────────────────────────────────────────────────

    /** Métricas por producto: stock, costo, precio, venta 90d/total y último movimiento. */
    private function productMetrics(int $cid): array
    {
        $d90 = Carbon::now()->subDays(90);

        $rows = DB::select(
            "SELECT p.id, p.name,
                    COALESCE(p.stock,0) AS stock,
                    COALESCE(p.min_stock,0) AS min_stock,
                    COALESCE(p.cost,0) AS cost,
                    COALESCE(p.price,0) AS price,
                    COALESCE(agg.qty_all,0) AS qty_all,
                    COALESCE(agg.qty_90,0) AS qty_90,
                    COALESCE(agg.revenue_all,0) AS revenue_all,
                    agg.last_sold_at
             FROM products p
             LEFT JOIN (
                SELECT si.product_id,
                       SUM(si.qty) AS qty_all,
                       SUM(si.qty) FILTER (WHERE s.created_at >= ?) AS qty_90,
                       SUM(si.total) AS revenue_all,
                       MAX(s.created_at) AS last_sold_at
                FROM sale_items si
                JOIN sales s ON s.id = si.sale_id
                WHERE si.company_id = ? AND {$this->notVoid('s')}
                GROUP BY si.product_id
             ) agg ON agg.product_id = p.id
             WHERE p.company_id = ?
               AND COALESCE(lower(p.status),'ok') NOT IN ('baja','fusionado','inactivo','inactive','eliminado','deleted')
               AND {$this->notService('p')}",
            [$d90, $cid, $cid]
        );

        $now = Carbon::now();
        foreach ($rows as $r) {
            $r->days_since_sale = $r->last_sold_at ? (int) $now->diffInDays(Carbon::parse($r->last_sold_at), true) : null;
        }
        return $rows;
    }

    /**
     * product_lots tiene columnas variables entre instalaciones: se detectan en
     * caliente y, si falta lo esencial (cantidad o vencimiento), la sección de
     * vencimientos simplemente no se calcula.
     */
    private function lotCols(): ?array
    {
        if (! Schema::hasTable('product_lots')) return null;

        $lot = null;
        foreach (['lot', 'lot_number'] as $c) {
            if (Schema::hasColumn('product_lots', $c)) { $lot = $c; break; }
        }
        $qty = null;
        foreach (['qty_available', 'stock', 'qty'] as $c) {
            if (Schema::hasColumn('product_lots', $c)) { $qty = $c; break; }
        }
        $exp = null;
        foreach (['expiry_date', 'expiry'] as $c) {
            if (Schema::hasColumn('product_lots', $c)) { $exp = $c; break; }
        }
        if ($qty === null || $exp === null || ! Schema::hasColumn('product_lots', 'product_id')) return null;

        return [
            'lot' => $lot,
            'qty' => $qty,
            'exp' => $exp,
            'status'  => Schema::hasColumn('product_lots', 'status'),
            'quality' => Schema::hasColumn('product_lots', 'quality_status'),
            'company' => Schema::hasColumn('product_lots', 'company_id'),
        ];
    }

    // ── Redacción de respaldo (sin IA) ──────────────────────────────────────────

    /** Mismo informe, escrito con plantillas sobre los mismos números. */
    private function plantilla(array $pulso, array $riesgos, array $oportunidades, array $fugas, array $plan): string
    {
        $s = fn ($v) => 'S/ ' . number_format((float) $v, 2);
        $p = [];

        $p[] = 'Este mes llevas ' . $s($pulso['ventas_mes']) . ' en ' . $pulso['tickets']
            . ' tickets (ticket promedio ' . $s($pulso['ticket_promedio']) . '), con margen bruto de '
            . $s($pulso['margen_bruto']) . ' (' . $pulso['margen_pct'] . '%).';

        if ($pulso['variacion_mes_pct'] !== null) {
            $p[] = 'Frente al mismo tramo del mes pasado la venta va '
                . ($pulso['variacion_mes_pct'] >= 0 ? 'arriba ' : 'abajo ')
                . abs($pulso['variacion_mes_pct']) . '%'
                . ($pulso['variacion_anual_pct'] !== null
                    ? ' y frente al año pasado ' . ($pulso['variacion_anual_pct'] >= 0 ? 'arriba ' : 'abajo ') . abs($pulso['variacion_anual_pct']) . '%.'
                    : '.');
        }

        $alertas = [];
        if ($riesgos['capital_inmovilizado']['monto'] > 0) $alertas[] = $s($riesgos['capital_inmovilizado']['monto']) . ' de capital parado';
        if ($riesgos['vencimientos']['valor_total'] > 0) $alertas[] = $s($riesgos['vencimientos']['valor_total']) . ' por vencer en 90 días';
        if ($riesgos['quiebres']['productos'] > 0) $alertas[] = $riesgos['quiebres']['productos'] . ' productos en quiebre';
        if ($riesgos['digemid']['lotes'] > 0) $alertas[] = $riesgos['digemid']['lotes'] . ' lotes bloqueados por DIGEMID';
        if ($alertas) $p[] = 'Ojo con: ' . implode(', ', $alertas) . '.';

        if ($oportunidades) {
            $o = $oportunidades[0];
            $p[] = 'La mayor oportunidad es ' . mb_strtolower($o['titulo']) . ': ' . $s($o['monto']) . ' de ' . $o['unidad'] . '.';
        }
        if ($fugas) {
            $f = $fugas[0];
            $p[] = 'La mayor fuga es ' . mb_strtolower($f['titulo']) . ': ' . $s($f['monto']) . '.';
        }
        if ($plan) {
            $p[] = 'Arranca la semana con: ' . $plan[0]['accion'] . '.';
        }

        return implode(' ', $p);
    }
}
