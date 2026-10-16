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
 * ExpiryGuardianController — microapp "Guardián de Vencimientos" (expiry-guardian).
 *
 * Control FEFO: lotes próximos a vencer, unidades en riesgo (según la velocidad
 * de venta real, no solo el stock), pérdida estimada, y acción sugerida
 * (promocionar, trasladar o devolver al proveedor). Determinístico, gated,
 * tenant-scoped. Solo aplica si la empresa maneja lotes (product_lots).
 */
class ExpiryGuardianController extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG = 'expiry-guardian';

    public function overview(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, 'Guardián de Vencimientos')) return $g;
        $cid = $this->companyId();

        if (! Schema::hasTable('product_lots')) {
            return response()->json([
                'period' => null, 'kpis' => $this->emptyKpis(),
                'lots' => [], 'note' => 'Tu catálogo no maneja lotes con vencimiento.',
            ]);
        }

        $days = max(7, min(365, (int) $request->query('days', 90)));
        $today = Carbon::now();
        $limit = (clone $today)->addDays($days);

        $expCol = Schema::hasColumn('product_lots', 'expiry_date') ? 'expiry_date' : 'expiry';
        $qtyCol = Schema::hasColumn('product_lots', 'qty_available')
            ? 'qty_available'
            : (Schema::hasColumn('product_lots', 'qty') ? 'qty' : 'stock');
        $hasLotCompany = Schema::hasColumn('product_lots', 'company_id');

        // Velocidad de venta diaria por producto (últimos 90 días) para estimar
        // cuánto se alcanza a vender antes del vencimiento.
        $daily = [];
        foreach (DB::select(
            "SELECT si.product_id, SUM(si.qty) / 90.0 AS d
             FROM sale_items si JOIN sales s ON s.id = si.sale_id
             WHERE si.company_id = ? AND s.created_at >= ? AND {$this->notVoid('s')}
             GROUP BY si.product_id",
            [$cid, (clone $today)->subDays(90)]
        ) as $r) {
            $daily[(int) $r->product_id] = (float) $r->d;
        }

        $rows = DB::select(
            "SELECT l.id AS lot_id, l.lot,
                    l.{$expCol} AS expiry,
                    COALESCE(l.{$qtyCol},0) AS qty,
                    p.id AS product_id, p.name,
                    COALESCE(p.price,0) AS price, COALESCE(p.cost,0) AS cost
             FROM product_lots l
             JOIN products p ON p.id = l.product_id
             WHERE " . ($hasLotCompany ? "l.company_id = ? AND " : "") . "
                   l.{$expCol} IS NOT NULL
                   AND l.{$expCol} >= ? AND l.{$expCol} <= ?
                   AND COALESCE(l.{$qtyCol},0) > 0
             ORDER BY l.{$expCol} ASC
             LIMIT 300",
            $hasLotCompany ? [$cid, $today->toDateString(), $limit->toDateString()] : [$today->toDateString(), $limit->toDateString()]
        );

        $lots = [];
        $valueAtRisk = 0.0;
        $lossExpected = 0.0;
        $critical = 0;
        foreach ($rows as $r) {
            $exp = Carbon::parse($r->expiry);
            $daysLeft = max(0, (int) $today->copy()->startOfDay()->diffInDays($exp, false));
            $qty = (float) $r->qty;
            $cost = (float) $r->cost;
            $sellable = ($daily[(int) $r->product_id] ?? 0) * $daysLeft;
            $atRisk = max(0, $qty - $sellable);
            $loss = $atRisk * $cost;
            $disc = $daysLeft <= 3 ? 40 : ($daysLeft <= 7 ? 25 : ($daysLeft <= 15 ? 15 : 10));

            $valueAtRisk += $qty * $cost;
            $lossExpected += $loss;
            if ($daysLeft <= 15) $critical++;

            $lots[] = [
                'lot_id'          => (int) $r->lot_id,
                'lot'             => $r->lot,
                'product_id'      => (int) $r->product_id,
                'name'            => $r->name,
                'qty'             => $qty,
                'expiry'          => $exp->toDateString(),
                'days_to_expiry'  => $daysLeft,
                'severity'        => $daysLeft <= 7 ? 'alta' : ($daysLeft <= 30 ? 'media' : 'baja'),
                'units_at_risk'   => round($atRisk, 1),
                'value_at_risk'   => round($qty * $cost, 2),
                'estimated_loss'  => round($loss, 2),
                'price'           => (float) $r->price,
                'suggest_discount'=> $disc,
                'suggest_price'   => round((float) $r->price * (1 - $disc / 100), 2),
                'action'          => $atRisk > 0
                    ? ($daysLeft <= 7 ? 'Rematar hoy o devolver al proveedor.' : 'Promocionar o trasladar a otra sucursal.')
                    : 'Vencimiento cercano; priorizar su venta (FEFO).',
            ];
        }

        // Ordenar por pérdida estimada desc.
        usort($lots, fn ($a, $b) => $b['estimated_loss'] <=> $a['estimated_loss']);

        // ── Plan de rescate: pierdes X si no haces nada / recuperas Y con remate ──
        $recoverable = 0.0;   // vender lo en riesgo al precio rematado
        $urgent = 0;          // lotes ≤7 días
        $urgentLoss = 0.0;
        foreach ($lots as $l) {
            $recoverable += $l['units_at_risk'] * $l['suggest_price'];
            if ($l['days_to_expiry'] <= 7) { $urgent++; $urgentLoss += $l['estimated_loss']; }
        }
        $recoverable = round($recoverable, 2);

        $actions = [];
        if ($urgent > 0) {
            $actions[] = [
                'icon' => '🔥', 'title' => "Rematar HOY los {$urgent} lotes que vencen en ≤7 días",
                'impact' => round($urgentLoss, 2), 'impact_label' => 'evitas perder',
                'detail' => 'Ponlos en el mostrador con el descuento sugerido. Vendido con descuento sigue siendo plata; vencido es pérdida total.',
            ];
        }
        $soon = count(array_filter($lots, fn ($l) => $l['days_to_expiry'] > 7 && $l['days_to_expiry'] <= 30 && $l['units_at_risk'] > 0));
        if ($soon > 0) {
            $actions[] = [
                'icon' => '🏷️', 'title' => "Promocionar {$soon} lotes que vencen en 8–30 días",
                'impact' => $recoverable, 'impact_label' => 'recuperable con remate',
                'detail' => 'Descuento moderado (15–25%), exhibición visible y prioridad FEFO en caja. Si el proveedor acepta devoluciones, negocia el canje antes del vencimiento.',
            ];
        }

        $kpis = [
            'lotes_riesgo'    => count($lots),
            'criticos'        => $critical,
            'valor_en_riesgo' => round($valueAtRisk, 2),
            'perdida_estimada'=> round($lossExpected, 2),
            'recuperable'     => $recoverable,
        ];

        $fallback = $kpis['perdida_estimada'] > 0
            ? 'Si no haces nada, perderás aproximadamente S/ ' . number_format($kpis['perdida_estimada'], 2) . ' en productos vencidos. Con el plan de remate puedes recuperar hasta S/ ' . number_format($recoverable, 2) . '. Empieza por los lotes que vencen esta semana.'
            : 'Sin pérdidas relevantes por vencimiento en el horizonte: tu rotación FEFO está funcionando.';
        $verdict = $this->narrate(
            'el asesor de vencimientos de una botica peruana',
            ['kpis' => $kpis, 'lotes_urgentes' => array_map(fn ($l) => $l['name'] . ' (vence ' . $l['expiry'] . ', pierde S/ ' . $l['estimated_loss'] . ')', array_slice($lots, 0, 3))],
            'resume en 2 o 3 oraciones cuánto dinero está en juego por vencimientos y qué hacer primero.'
        ) ?? $fallback;

        return response()->json([
            'period' => ['days' => $days, 'until' => $limit->toDateString()],
            'kpis'   => $kpis,
            'impact' => [
                'total'  => $kpis['perdida_estimada'],
                'detail' => 'Pérdida estimada si no actúas; con el plan de remate recuperas hasta S/ ' . number_format($recoverable, 2) . '.',
            ],
            'actions' => $actions,
            'verdict' => $verdict,
            'ai'      => $verdict !== $fallback,
            'lots'   => array_slice($lots, 0, 200),
        ]);
    }

    private function emptyKpis(): array
    {
        return ['lotes_riesgo' => 0, 'criticos' => 0, 'valor_en_riesgo' => 0, 'perdida_estimada' => 0];
    }
}
