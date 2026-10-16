<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Sugerencias proactivas de Kipu (vertical market). Analiza vencimientos,
 * velocidad de venta, stock, categorías y fiado y devuelve una lista de
 * "optimizaciones" accionables (combos, promos de rescate, reposición,
 * recordatorios). Cada sugerencia trae su acción lista para ejecutar desde
 * el frontend (POST /sales/promotions o navegación). Determinístico y rápido.
 */
class MarketSuggestionsController extends Controller
{
    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? abort(403, 'Tenant no resuelto.');
    }

    public function index(Request $request)
    {
        $tid = $this->tenantId();
        $today = now()->toDateString();
        $expCol = Schema::hasColumn('product_lots', 'expiry_date') ? 'expiry_date' : 'expiry';
        $qtyCol = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available' : 'stock';

        // ── Datos base ──────────────────────────────────────────────────────
        // Lotes por vencer (≤30 días, con stock)
        $expiring = DB::table('product_lots as l')
            ->join('products as p', 'p.id', '=', 'l.product_id')
            ->when(Schema::hasColumn('product_lots', 'company_id'), fn ($q) => $q->where('l.company_id', $tid))
            ->whereNotNull("l.$expCol")
            ->whereDate("l.$expCol", '>=', $today)
            ->whereDate("l.$expCol", '<=', now()->addDays(30)->toDateString())
            ->whereRaw("COALESCE(l.$qtyCol,0) > 0")
            ->selectRaw("l.id lot_id, l.lot, l.$expCol expiry, COALESCE(l.$qtyCol,0) qty,
                         p.id product_id, p.name, COALESCE(p.price,0) price, COALESCE(p.cost,0) cost, p.category_id")
            ->orderBy("l.$expCol")->get()
            ->map(function ($r) use ($today) {
                $r->days = (int) floor((strtotime($r->expiry) - strtotime($today)) / 86400);
                return $r;
            });

        // Ventas por producto (últimos 30 días)
        $sold = DB::table('sale_items as si')
            ->join('sales as s', 's.id', '=', 'si.sale_id')
            ->when(Schema::hasColumn('sales', 'company_id'), fn ($q) => $q->where('s.company_id', $tid))
            ->whereNotIn('s.status', ['anulado', 'devuelto'])
            ->whereDate('s.created_at', '>=', now()->subDays(30)->toDateString())
            ->groupBy('si.product_id')
            ->selectRaw('si.product_id, SUM(si.qty) qty')
            ->pluck('qty', 'product_id');

        $products = DB::table('products')
            ->when(Schema::hasColumn('products', 'company_id'), fn ($q) => $q->where('company_id', $tid))
            ->when(Schema::hasColumn('products', 'is_service'), fn ($q) => $q->where('is_service', false))
            ->select('id', 'name', 'price', 'cost', 'stock', 'min_stock', 'category_id')->get();

        $catName = Schema::hasTable('categories')
            ? DB::table('categories')->pluck('name', 'id')
            : collect();

        $S = [];   // sugerencias

        // ── Lógica 1: Combo del día (dos productos que vencen primero) ───────
        if ($expiring->count() >= 2) {
            $a = $expiring[0]; $b = $expiring[1];
            $sum = round(($a->price + $b->price), 2);
            $comboPrice = round($sum * 0.85, 2);
            $S[] = $this->promoSug(
                "combo_expiry_pair:{$a->product_id}:{$b->product_id}", '🎁',
                'Combo del día',
                "Junta {$a->name} + {$b->name} a {$this->pen($comboPrice)} (−15%) — ambos vencen pronto.",
                [$a->product_id, $b->product_id], 15
            );
        }

        // ── Lógica 2: Rescate urgente (vence ≤3 días) ───────────────────────
        $urgent = $expiring->firstWhere('days', '<=', 3);
        if ($urgent) {
            $S[] = $this->promoSug(
                "rescue_urgent:{$urgent->product_id}", '🚨',
                'Rescate urgente',
                "{$urgent->name} vence en {$urgent->days} día(s) y te quedan {$urgent->qty}. Remátalo −40%.",
                [$urgent->product_id], 40
            );
        }

        // ── Lógica 3: Combo estrella + por vencer (mueve lo lento con lo top)
        $topId = $sold->sortDesc()->keys()->first();
        $topProd = $topId ? $products->firstWhere('id', $topId) : null;
        $expiringSlow = $expiring->first(fn ($e) => (float) ($sold[$e->product_id] ?? 0) <= 1);
        if ($topProd && $expiringSlow && $topProd->id != $expiringSlow->product_id) {
            $S[] = $this->promoSug(
                "combo_top_expiring:{$topProd->id}:{$expiringSlow->product_id}", '⭐',
                'Combo estrella',
                "Ofrece {$topProd->name} + {$expiringSlow->name} juntos con −15% para salir del que vence.",
                [$topProd->id, $expiringSlow->product_id], 15
            );
        }

        // ── Lógica 4: Reposición crítica (se acaba lo que rota) ──────────────
        foreach ($products as $p) {
            $qty30 = (float) ($sold[$p->id] ?? 0);
            if ($qty30 <= 0) continue;
            $avg = $qty30 / 30;
            $daysLeft = $avg > 0 ? (float) $p->stock / $avg : 999;
            if ($daysLeft <= 3) {
                $S[] = [
                    'id' => "reorder:{$p->id}", 'type' => 'reorder', 'icon' => '📦',
                    'title' => 'Se te acaba',
                    'message' => "{$p->name} se agota en ~" . round($daysLeft, 1) . " días (vendes " . round($avg, 1) . "/día). Pide " . (int) ceil($avg * 10) . " u.",
                    'action' => ['kind' => 'goto', 'hash' => 'mk_purchases', 'label' => 'Ir a Compras'],
                ];
                break; // solo el más urgente
            }
        }

        // ── Lógica 5: Producto estancado (con stock, sin ventas en 30 días) ──
        $dead = $products->first(fn ($p) => (float) $p->stock > 0 && (float) ($sold[$p->id] ?? 0) == 0 && (float) $p->price > 0);
        if ($dead) {
            $S[] = $this->promoSug(
                "dead_stock:{$dead->id}", '🐌',
                'Producto estancado',
                "{$dead->name} no se vende hace un mes ({$dead->stock} en stock). Ofrécelo −20% para moverlo.",
                [$dead->id], 20
            );
        }

        // ── Lógica 6: Canasta por categoría (3+ productos de una cat vencen) ─
        $byCat = $expiring->filter(fn ($e) => $e->category_id)->groupBy('category_id')
            ->filter(fn ($g) => $g->count() >= 3)->first();
        if ($byCat) {
            $ids = $byCat->pluck('product_id')->take(4)->all();
            $cat = $catName[$byCat[0]->category_id] ?? 'la categoría';
            $S[] = $this->promoSug(
                'basket:' . implode('-', $ids), '🧺',
                'Canasta por vencer',
                "Arma una canasta de {$cat} (" . count($ids) . " productos por vencer) con −15%.",
                $ids, 15
            );
        }

        // ── Lógica 7: 2da unidad del más vendido (NxM real) ─────────────────
        if ($topProd) {
            $S[] = [
                'id' => "second_unit:{$topProd->id}", 'type' => 'promo', 'icon' => '🔁',
                'title' => 'Vende más del top',
                'message' => "{$topProd->name} es tu más vendido: activa 2x1... digo, lleva 3 paga 2 para subir el ticket.",
                'action' => [
                    'kind' => 'promo', 'label' => 'Crear 3x2',
                    'promo' => [
                        'code' => 'KIPU-3X2-' . $topProd->id, 'name' => "3x2 {$topProd->name} (Kipu)",
                        'type' => 'promotion', 'reward_type' => 'buy_x_pay_y', 'buy_qty' => 3, 'pay_qty' => 2,
                        'scope_type' => 'product', 'product_ids' => [$topProd->id],
                        'apply_mode' => 'auto', 'auto_apply' => true, 'status' => 'activo', 'priority' => 6,
                    ],
                ],
            ];
        }

        // ── Lógica 8: Fiado vencido (recordatorio de cobranza) ──────────────
        if (Schema::hasTable('accounts_receivable')) {
            $od = DB::table('accounts_receivable as r')
                ->leftJoin('customers as c', 'c.id', '=', 'r.customer_id')
                ->where('r.company_id', $tid)
                ->whereIn('r.status', ['pendiente', 'parcial'])
                ->whereNotNull('r.due_date')->whereDate('r.due_date', '<', $today)
                ->selectRaw('c.customer_name, SUM(r.amount - r.paid_amount) debt, MIN(r.due_date) oldest')
                ->groupBy('r.customer_id', 'c.customer_name')->orderByDesc('debt')->first();
            if ($od && $od->debt > 0) {
                $dias = (int) floor((strtotime($today) - strtotime($od->oldest)) / 86400);
                $S[] = [
                    'id' => "fiado_overdue:{$od->customer_name}", 'type' => 'fiado', 'icon' => '📒',
                    'title' => 'Crédito vencido',
                    'message' => ($od->customer_name ?: 'Un cliente') . " te debe {$this->pen($od->debt)} vencido hace {$dias} días. Recuérdale.",
                    'action' => ['kind' => 'goto', 'hash' => 'mk_creditos', 'label' => 'Ver créditos'],
                ];
            }
        }

        return response()->json(['suggestions' => array_slice($S, 0, 8), 'count' => count($S), 'generated_at' => now()->toIso8601String()]);
    }

    /* Sugerencia de promoción por % sobre uno o varios productos. */
    private function promoSug(string $id, string $icon, string $title, string $message, array $productIds, int $discount): array
    {
        return [
            'id' => $id, 'type' => 'promo', 'icon' => $icon, 'title' => $title, 'message' => $message,
            'action' => [
                'kind' => 'promo', 'label' => 'Crear promo',
                'promo' => [
                    'code' => 'KIPU-' . substr(md5($id), 0, 6),
                    'name' => "Kipu · {$title}",
                    'type' => 'promotion', 'reward_type' => 'percent', 'discount_percent' => $discount,
                    'scope_type' => 'product', 'product_ids' => array_values(array_unique($productIds)),
                    'apply_mode' => 'auto', 'auto_apply' => true, 'status' => 'activo', 'priority' => 5,
                ],
            ],
        ];
    }

    private function pen($n): string
    {
        return 'S/ ' . number_format((float) $n, 2);
    }
}
