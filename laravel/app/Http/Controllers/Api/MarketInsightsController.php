<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Inteligencia operativa del minimarket (vertical market):
 *  · reorder      → Reposición inteligente: qué pedir y cuándo según la
 *    velocidad de venta real y el stock actual (evita quiebres).
 *  · perishables  → Rescate de perecibles: lotes por vencer con descuento
 *    sugerido para venderlos antes de perderlos (convierte merma en venta).
 * Cálculo determinístico sobre Postgres del tenant (no consume IA por carga).
 */
class MarketInsightsController extends Controller
{
    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? abort(403, 'Tenant no resuelto.');
    }

    /* ─── GET /market/reorder?window=30&lead=7 ───────────────────────────── */
    public function reorder(Request $request)
    {
        $tid = $this->tenantId();
        $window = min(120, max(7, (int) $request->query('window', 30)));   // días de historia
        $lead   = min(30, max(1, (int) $request->query('lead', 7)));       // días de cobertura objetivo
        $since  = now()->subDays($window)->toDateString();

        $hasItemsCompany = Schema::hasColumn('sale_items', 'company_id');

        // Velocidad de venta por producto en la ventana.
        $sold = DB::table('sale_items as si')
            ->join('sales as s', 's.id', '=', 'si.sale_id')
            ->when(Schema::hasColumn('sales', 'company_id'), fn ($q) => $q->where('s.company_id', $tid))
            ->whereNotIn('s.status', ['anulado', 'devuelto'])
            ->whereDate('s.created_at', '>=', $since)
            ->groupBy('si.product_id')
            ->selectRaw('si.product_id, SUM(si.qty) as sold_qty');

        $rows = DB::table('products as p')
            ->leftJoinSub($sold, 'v', 'v.product_id', '=', 'p.id')
            ->when(Schema::hasColumn('products', 'company_id'), fn ($q) => $q->where('p.company_id', $tid))
            ->when(Schema::hasColumn('products', 'is_service'), fn ($q) => $q->where('p.is_service', false))
            ->selectRaw('p.id, p.name, p.stock, COALESCE(p.min_stock,0) as min_stock, COALESCE(p.cost,0) as cost, COALESCE(v.sold_qty,0) as sold_qty')
            // WHERE y no HAVING: la condición es sobre la columna de la
            // subconsulta ya agrupada, no sobre un agregado de esta consulta.
            // Postgres rechaza un HAVING sin GROUP BY (42803) — y la pantalla
            // devolvía 500 en toda instancia.
            ->whereRaw('COALESCE(v.sold_qty,0) > 0')
            ->get();

        $out = [];
        foreach ($rows as $r) {
            $avgDaily = (float) $r->sold_qty / $window;
            if ($avgDaily <= 0) continue;
            $stock = (float) $r->stock;
            $daysLeft = $avgDaily > 0 ? $stock / $avgDaily : 999;
            // Objetivo: cubrir 'lead' días de reposición + 3 días de colchón.
            $target = ceil($avgDaily * ($lead + 3));
            $suggest = max(0, (int) ceil($target - $stock));
            $urgent = $stock <= (float) $r->min_stock || $daysLeft <= $lead;
            if (! $urgent && $suggest <= 0) continue;
            $out[] = [
                'product_id'  => $r->id,
                'name'        => $r->name,
                'stock'       => $stock,
                'avg_daily'   => round($avgDaily, 2),
                'days_left'   => $daysLeft >= 999 ? null : round($daysLeft, 1),
                'suggest_qty' => $suggest,
                'cost'        => (float) $r->cost,
                'urgency'     => $daysLeft <= 0 ? 'agotado' : ($daysLeft <= 2 ? 'critico' : ($daysLeft <= $lead ? 'pronto' : 'ok')),
            ];
        }
        usort($out, fn ($a, $b) => ($a['days_left'] ?? 999) <=> ($b['days_left'] ?? 999));

        return response()->json([
            'window' => $window,
            'lead'   => $lead,
            'rows'   => $out,
            'totals' => [
                'to_reorder'   => count($out),
                'invest_est'   => round(collect($out)->sum(fn ($r) => $r['suggest_qty'] * $r['cost']), 2),
                'stockout_soon'=> collect($out)->whereIn('urgency', ['agotado', 'critico', 'pronto'])->count(),
            ],
        ]);
    }

    /* ─── GET /market/perishables?days=30 ────────────────────────────────── */
    public function perishables(Request $request)
    {
        $tid = $this->tenantId();
        $days = min(120, max(1, (int) $request->query('days', 30)));
        $limit = now()->addDays($days)->toDateString();
        $today = now()->toDateString();

        $expCol = Schema::hasColumn('product_lots', 'expiry_date') ? 'expiry_date' : 'expiry';
        $qtyCol = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available' : 'stock';

        $rows = DB::table('product_lots as l')
            ->join('products as p', 'p.id', '=', 'l.product_id')
            ->when(Schema::hasColumn('product_lots', 'company_id'), fn ($q) => $q->where('l.company_id', $tid))
            ->when(Schema::hasColumn('products', 'company_id'), fn ($q) => $q->where('p.company_id', $tid))
            ->whereNotNull("l.$expCol")
            ->whereDate("l.$expCol", '>=', $today)
            ->whereDate("l.$expCol", '<=', $limit)
            ->whereRaw("COALESCE(l.$qtyCol, 0) > 0")
            ->selectRaw("l.id as lot_id, l.lot, l.$expCol as expiry, COALESCE(l.$qtyCol,0) as qty,
                         p.id as product_id, p.name, COALESCE(p.price,0) as price, COALESCE(p.cost,0) as cost")
            ->orderBy("l.$expCol")->limit(200)->get();

        $out = [];
        foreach ($rows as $r) {
            $d = (int) floor((strtotime($r->expiry) - strtotime($today)) / 86400);
            // Descuento sugerido por urgencia (agresivo mientras más cerca vence).
            $disc = $d <= 3 ? 40 : ($d <= 7 ? 25 : ($d <= 15 ? 15 : 10));
            $out[] = [
                'lot_id'        => $r->lot_id,
                'lot'           => $r->lot,
                'product_id'    => $r->product_id,
                'name'          => $r->name,
                'qty'           => (float) $r->qty,
                'expiry'        => $r->expiry,
                'days_to_expiry'=> $d,
                'price'         => (float) $r->price,
                'suggest_discount' => $disc,
                'suggest_price' => round((float) $r->price * (1 - $disc / 100), 2),
                'value_at_risk' => round((float) $r->qty * (float) $r->cost, 2),
            ];
        }

        return response()->json([
            'days'   => $days,
            'rows'   => $out,
            'totals' => [
                'lots'          => count($out),
                'value_at_risk' => round(collect($out)->sum('value_at_risk'), 2),
                'critical'      => collect($out)->where('days_to_expiry', '<=', 7)->count(),
            ],
        ]);
    }
}
