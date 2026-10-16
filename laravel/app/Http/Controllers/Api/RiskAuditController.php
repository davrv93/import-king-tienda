<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * RiskAuditController — microapp "Riesgos y Auditoría" (risk-audit).
 *
 * Detección DETERMINÍSTICA de anomalías operativas sobre un rango: descuentos
 * anómalos, anulaciones repetidas, ventas bajo costo, movimientos de caja fuera
 * de horario, diferencias de caja y cajeros que concentran anulaciones. Cada
 * alerta trae evidencia. No consume IA. Gated + tenant-scoped.
 */
class RiskAuditController extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG = 'risk-audit';

    // Horario "normal" de tienda; fuera de esto una venta/movimiento se marca.
    private const OPEN_HOUR = 6;
    private const CLOSE_HOUR = 23;

    public function overview(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, 'Riesgos y Auditoría')) return $g;
        $cid = $this->companyId();

        $days = max(1, min(180, (int) $request->query('days', 30)));
        $from = Carbon::now()->subDays($days)->startOfDay();
        $to = Carbon::now();

        $hasGross = Schema::hasColumn('sales', 'gross_total');
        $hasDisc = Schema::hasColumn('sales', 'discount_total');

        // KPIs de ventas válidas + anulaciones.
        $s = DB::selectOne(
            "SELECT COUNT(*) FILTER (WHERE {$this->notVoid()}) AS valid_count,
                    COALESCE(SUM(total) FILTER (WHERE {$this->notVoid()}),0) AS valid_amount,
                    " . ($hasGross ? "COALESCE(SUM(gross_total) FILTER (WHERE {$this->notVoid()}),0)" : "0") . " AS gross_amount,
                    " . ($hasDisc ? "COALESCE(SUM(discount_total) FILTER (WHERE {$this->notVoid()}),0)" : "0") . " AS discount_total,
                    COUNT(*) FILTER (WHERE NOT ({$this->notVoid()})) AS void_count
             FROM sales WHERE company_id = ? AND created_at BETWEEN ? AND ?",
            [$cid, $from, $to]
        );

        $validCount = (int) $s->valid_count;
        $voidCount = (int) $s->void_count;
        $discountTotal = (float) $s->discount_total;
        $grossAmount = (float) $s->gross_amount ?: (float) $s->valid_amount;
        $voidRate = ($validCount + $voidCount) > 0 ? $voidCount / ($validCount + $voidCount) : 0;

        $alerts = [];
        $add = function ($sev, $code, $title, $desc, $evidence = []) use (&$alerts) {
            $alerts[] = compact('sev', 'code', 'title', 'desc', 'evidence');
        };

        // 1) Anulaciones repetidas.
        if ($voidCount >= 3 || $voidRate >= 0.1) {
            $add($voidRate >= 0.2 ? 'alta' : 'media', 'anulaciones', 'Anulaciones elevadas',
                "{$voidCount} anulación(es) en {$days} días (" . round($voidRate * 100, 1) . "% del total).",
                ['anulaciones' => $voidCount, 'tasa_pct' => round($voidRate * 100, 1)]);
        }

        // 2) Descuentos anómalos.
        if ($grossAmount > 0 && $discountTotal > 0) {
            $dRate = $discountTotal / $grossAmount;
            if ($dRate >= 0.12 || $discountTotal >= 500) {
                $add($dRate >= 0.2 ? 'alta' : 'media', 'descuentos', 'Descuentos altos',
                    "S/ " . number_format($discountTotal, 2) . " en descuentos (" . round($dRate * 100, 1) . "% de la venta bruta).",
                    ['descuento_total' => round($discountTotal, 2), 'tasa_pct' => round($dRate * 100, 1)]);
            }
        }

        // 3) Ventas bajo costo (con pérdida cuantificada).
        $belowLoss = 0.0;
        if (Schema::hasColumn('products', 'cost')) {
            $bl = DB::selectOne(
                "SELECT COALESCE(SUM((p.cost - si.unit_price) * si.qty),0) AS loss
                 FROM sale_items si
                 JOIN sales s ON s.id = si.sale_id
                 JOIN products p ON p.id = si.product_id
                 WHERE s.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
                   AND COALESCE(p.cost,0) > 0 AND si.unit_price < p.cost",
                [$cid, $from, $to]
            );
            $belowLoss = round((float) $bl->loss, 2);
            $below = DB::select(
                "SELECT p.name, si.unit_price, p.cost, COUNT(*) AS n
                 FROM sale_items si
                 JOIN sales s ON s.id = si.sale_id
                 JOIN products p ON p.id = si.product_id
                 WHERE s.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
                   AND COALESCE(p.cost,0) > 0 AND si.unit_price < p.cost
                 GROUP BY p.name, si.unit_price, p.cost
                 ORDER BY n DESC LIMIT 5",
                [$cid, $from, $to]
            );
            if (! empty($below)) {
                $ej = implode('; ', array_map(fn ($b) => "{$b->name} (S/ " . number_format($b->unit_price, 2) . " < costo S/ " . number_format($b->cost, 2) . ")", array_slice($below, 0, 3)));
                $add('alta', 'bajo_costo', 'Ventas bajo costo', "Se vendió por debajo del costo: {$ej}. Pérdida directa de S/ " . number_format($belowLoss, 2) . '.',
                    ['casos' => array_sum(array_map(fn ($b) => (int) $b->n, $below)), 'perdida' => $belowLoss]);
            }
        }

        // 4) Ventas fuera de horario.
        $off = DB::selectOne(
            "SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS amount FROM sales
             WHERE company_id = ? AND created_at BETWEEN ? AND ? AND {$this->notVoid()}
               AND (EXTRACT(hour FROM created_at) < ? OR EXTRACT(hour FROM created_at) >= ?)",
            [$cid, $from, $to, self::OPEN_HOUR, self::CLOSE_HOUR]
        );
        if ((int) $off->n > 0) {
            $add('media', 'fuera_horario', 'Ventas fuera de horario',
                "{$off->n} venta(s) registradas antes de las " . self::OPEN_HOUR . "h o después de las " . self::CLOSE_HOUR . "h (S/ " . number_format((float) $off->amount, 2) . ").",
                ['ventas' => (int) $off->n, 'monto' => round((float) $off->amount, 2)]);
        }

        // 5) Diferencias de caja.
        $cashDiffTotal = 0.0;
        if (Schema::hasTable('cash_sessions') && Schema::hasColumn('cash_sessions', 'difference')) {
            $hasCsCompany = Schema::hasColumn('cash_sessions', 'company_id');
            $diff = DB::selectOne(
                "SELECT COUNT(*) AS n, COALESCE(SUM(ABS(difference)),0) AS total
                 FROM cash_sessions
                 WHERE " . ($hasCsCompany ? "company_id = ? AND " : "") . "closed_at BETWEEN ? AND ? AND ABS(COALESCE(difference,0)) >= 2",
                $hasCsCompany ? [$cid, $from, $to] : [$from, $to]
            );
            if ((int) $diff->n > 0) {
                $cashDiffTotal = round((float) $diff->total, 2);
                $add((float) $diff->total >= 100 ? 'alta' : 'media', 'descuadre', 'Diferencias de caja',
                    "{$diff->n} cierre(s) con descuadre, S/ " . number_format((float) $diff->total, 2) . " en total.",
                    ['cierres' => (int) $diff->n, 'total' => $cashDiffTotal]);
            }
        }

        // 6) Cajero que concentra anulaciones.
        if ($voidCount >= 2 && Schema::hasColumn('sales', 'user_id')) {
            $top = DB::selectOne(
                "SELECT u.name, COUNT(*) AS n FROM sales s
                 LEFT JOIN users u ON u.id = s.user_id
                 WHERE s.company_id = ? AND s.created_at BETWEEN ? AND ? AND NOT ({$this->notVoid('s')})
                 GROUP BY u.name ORDER BY n DESC LIMIT 1",
                [$cid, $from, $to]
            );
            if ($top && (int) $top->n >= 2) {
                $add('media', 'cajero', 'Patrón de un cajero',
                    ($top->name ?: 'Un usuario') . " concentra {$top->n} anulación(es). Vale la pena revisarlo.",
                    ['usuario' => $top->name ?: 'Desconocido', 'anulaciones' => (int) $top->n]);
            }
        }

        $order = ['alta' => 3, 'media' => 2, 'baja' => 1];
        $maxSev = 0;
        foreach ($alerts as $a) $maxSev = max($maxSev, $order[$a['sev']] ?? 0);
        $level = $maxSev >= 3 ? 'alto' : ($maxSev >= 2 ? 'medio' : ($maxSev >= 1 ? 'bajo' : 'ok'));

        // Ordenar por severidad.
        usort($alerts, fn ($a, $b) => ($order[$b['sev']] ?? 0) <=> ($order[$a['sev']] ?? 0));

        // ── Fuga estimada: dinero que se escapa por prácticas anómalas ────────
        $leak = round($discountTotal + $belowLoss + $cashDiffTotal, 2);
        $leakParts = array_filter([
            $discountTotal > 0 ? 'S/ ' . number_format($discountTotal, 2) . ' en descuentos' : null,
            $belowLoss > 0 ? 'S/ ' . number_format($belowLoss, 2) . ' vendido bajo costo' : null,
            $cashDiffTotal > 0 ? 'S/ ' . number_format($cashDiffTotal, 2) . ' en descuadres de caja' : null,
        ]);

        $kpis = [
            'ventas'          => $validCount,
            'monto'           => round((float) $s->valid_amount, 2),
            'anulaciones'     => $voidCount,
            'tasa_anulacion'  => round($voidRate * 100, 1),
            'descuento_total' => round($discountTotal, 2),
            'perdida_bajo_costo' => $belowLoss,
            'descuadres'      => $cashDiffTotal,
            'fuga_estimada'   => $leak,
            'alertas'         => count($alerts),
        ];

        $fallback = $leak > 0
            ? "En {$days} días se estima una fuga de S/ " . number_format($leak, 2) . ' (' . implode(' + ', $leakParts) . '). Revisa las alertas de mayor severidad y conversa con el equipo: la mayoría de fugas se corta con reglas claras de descuento y arqueos diarios.'
            : "Sin fugas relevantes detectadas en {$days} días: descuentos, precios y caja se ven ordenados.";
        $verdict = $this->narrate(
            'el auditor de confianza de una botica peruana',
            ['periodo_dias' => $days, 'kpis' => $kpis, 'alertas' => array_map(fn ($a) => $a['title'] . ': ' . $a['desc'], array_slice($alerts, 0, 4))],
            'resume en 2 o 3 oraciones cuánto dinero se está fugando, por dónde, y qué corregir primero.'
        ) ?? $fallback;

        return response()->json([
            'period' => ['days' => $days, 'from' => $from->toDateString(), 'to' => $to->toDateString()],
            'level'  => $level,
            'kpis'   => $kpis,
            'impact' => [
                'total'  => $leak,
                'detail' => $leakParts ? implode(' + ', $leakParts) : 'Sin fugas detectadas.',
            ],
            'verdict' => $verdict,
            'ai'      => $verdict !== $fallback,
            'alerts' => $alerts,
        ]);
    }
}
