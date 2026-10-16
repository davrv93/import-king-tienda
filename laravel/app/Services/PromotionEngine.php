<?php
namespace App\Services;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class PromotionEngine
{
    public function quote(array $items, array $context = [])
    {
        $lines = $this->normalizeLines($items);
        $gross = 0.0;
        foreach ($lines as $idx => $line) {
            $gross += $line['gross_total'];
            $lines[$idx]['discount_total'] = 0.0;
            $lines[$idx]['net_total'] = $line['gross_total'];
            $lines[$idx]['promotion_details'] = [];
        }

        $promotions = $this->eligiblePromotions($context);
        $applications = [];
        $totalDiscount = 0.0;
        $lockedLines = []; // idx de líneas que ya recibieron un descuento NO acumulable

        foreach ($promotions as $promo) {
            $result = $this->applyPromotion($promo, $lines, $context, $gross);
            if ($result['discount'] <= 0) continue;

            $clampedLineDiscounts = [];
            foreach ($result['line_discounts'] as $idx => $discount) {
                if (!isset($lines[$idx])) continue;
                if (!empty($lockedLines[$idx])) continue; // línea ya con descuento no acumulable
                $discount = min((float) $discount, max(0, $lines[$idx]['gross_total'] - $lines[$idx]['discount_total']));
                if ($discount <= 0) continue;
                $lines[$idx]['discount_total'] += $discount;
                $lines[$idx]['promotion_details'][] = [
                    'promotion_id' => (int) $promo->id,
                    'code' => $promo->code,
                    'description' => $promo->description,
                    'discount' => round($discount, 2),
                ];
                $clampedLineDiscounts[$idx] = $discount;
            }

            // Invariante: sale.total == SUM(sale_items.total) - SUM(line_discounts).
            // $appliedDiscount debe sumar lo realmente aplicado por linea (ya recortado),
            // no los montos propuestos originales en $result['line_discounts'].
            $appliedDiscount = array_sum($clampedLineDiscounts);
            $appliedDiscount = min($appliedDiscount, $gross - $totalDiscount);
            if ($appliedDiscount <= 0) continue;
            $totalDiscount += $appliedDiscount;
            $applications[] = [
                'promotion_id' => (int) $promo->id,
                'code' => $promo->code,
                'description' => $promo->description,
                'reward_type' => $promo->reward_type ?: $promo->type,
                'discount' => round($appliedDiscount, 2),
            ];
            // "No acumulable" = no apilar OTRO descuento sobre la MISMA línea; NO debe
            // frenar las promos de otras líneas (por eso ya no hay break global).
            if (! $this->bool($promo->stackable ?? false)) {
                foreach (array_keys($clampedLineDiscounts) as $idx) $lockedLines[$idx] = true;
            }
        }

        foreach ($lines as $idx => $line) {
            $lines[$idx]['discount_total'] = round(min($line['gross_total'], $line['discount_total']), 2);
            $lines[$idx]['net_total'] = round(max(0, $line['gross_total'] - $lines[$idx]['discount_total']), 2);
            $lines[$idx]['discount_unit'] = $line['qty'] > 0 ? round($lines[$idx]['discount_total'] / $line['qty'], 6) : 0;
            $lines[$idx]['net_unit_price'] = $line['qty'] > 0 ? round($lines[$idx]['net_total'] / $line['qty'], 6) : 0;
        }

        $net = round(max(0, $gross - $totalDiscount), 2);
        $base = round($net / 1.18, 2);
        $igv = round($net - $base, 2);
        $pointsEarned = $this->calculatePoints($net, $context, $applications);

        return [
            'lines' => $lines,
            'applications' => $applications,
            'totals' => [
                'gross' => round($gross, 2),
                'discount' => round($totalDiscount, 2),
                'base' => $base,
                'igv' => $igv,
                'total' => $net,
                'points_earned' => $pointsEarned,
            ],
        ];
    }

    public function eligiblePromotions(array $context = [])
    {
        if (! Schema::hasTable('sale_promotions')) return collect();
        $today = date('Y-m-d');
        $q = DB::table('sale_promotions')->where('status', 'activo');
        // Pod micro multi-tenant: solo promos de la empresa activa (+ legadas
        // sin company_id). Sin esto, el combo de una botica descontaba en TODAS.
        if (Schema::hasColumn('sale_promotions', 'company_id')) {
            $tid = app()->bound('tenant') ? (app('tenant')->id ?? null) : null;
            $q->where(function ($qq) use ($tid) {
                $qq->whereNull('company_id');
                if ($tid !== null) $qq->orWhere('company_id', $tid);
            });
        }
        if (Schema::hasColumn('sale_promotions', 'valid_from')) {
            $q->where(function ($qq) use ($today) { $qq->whereNull('valid_from')->orWhere('valid_from', '<=', $today); });
        }
        if (Schema::hasColumn('sale_promotions', 'valid_until')) {
            $q->where(function ($qq) use ($today) { $qq->whereNull('valid_until')->orWhere('valid_until', '>=', $today); });
        }
        if (Schema::hasColumn('sale_promotions', 'max_uses') && Schema::hasColumn('sale_promotions', 'used_count')) {
            $q->where(function ($qq) { $qq->whereNull('max_uses')->orWhereRaw('used_count < max_uses'); });
        }
        if (Schema::hasColumn('sale_promotions', 'priority')) $q->orderByDesc('priority');
        $q->orderBy('id');
        $rows = $q->get();

        $coupon = strtoupper(trim((string)($context['coupon_code'] ?? $context['coupon'] ?? '')));
        $selectedIds = array_filter(array_map('intval', (array)($context['promotion_ids'] ?? [])));
        $auto = array_key_exists('auto_apply', $context) ? $this->bool($context['auto_apply']) : true;

        return $rows->filter(function ($promo) use ($coupon, $selectedIds, $auto) {
            $code = strtoupper((string)($promo->code ?? ''));
            $isCoupon = in_array(($promo->apply_mode ?? ''), ['coupon','manual'], true) || ($promo->type ?? '') === 'coupon';
            if ($coupon && $code === $coupon) return true;
            if (in_array((int)$promo->id, $selectedIds, true)) return true;
            if (!$auto) return false;
            return $this->bool($promo->auto_apply ?? ! $isCoupon);
        })->values();
    }

    private function normalizeLines(array $items)
    {
        $out = [];
        foreach ($items as $idx => $item) {
            $productId = (int)($item['product_id'] ?? $item['productId'] ?? $item['id'] ?? 0);
            if ($productId <= 0) continue;
            $product = DB::table('products')->where('id', $productId)->first();
            if (! $product) continue;
            $qty = max(0, (float)($item['qty'] ?? 0));
            if ($qty <= 0) continue;
            $unit = (float)($item['unit_price'] ?? $item['unitPrice'] ?? $product->price ?? 0);
            $out[] = [
                'key' => (string)($item['key'] ?? ($productId . '-' . $idx)),
                'product_id' => $productId,
                'product_name' => $product->name ?? ($item['product_name'] ?? 'Producto'),
                'category_id' => $product->category_id ?? null,
                'qty' => $qty,
                'unit_price' => round($unit, 4),
                'gross_total' => round($qty * $unit, 2),
                'cost' => (float)($product->cost ?? 0),
            ];
        }
        return $out;
    }

    private function applyPromotion($promo, array $lines, array $context, $gross)
    {
        $eligible = [];
        foreach ($lines as $idx => $line) {
            if ($this->lineEligible($promo, $line)) $eligible[$idx] = $line;
        }
        if (! count($eligible)) return ['discount' => 0, 'line_discounts' => []];

        $eligibleQty = array_sum(array_map(function ($l) { return (float)$l['qty']; }, $eligible));
        $eligibleGross = array_sum(array_map(function ($l) { return (float)$l['gross_total']; }, $eligible));
        if ($eligibleQty < (float)($promo->min_qty ?? 0)) return ['discount' => 0, 'line_discounts' => []];
        if ($eligibleGross < (float)($promo->min_amount ?? 0)) return ['discount' => 0, 'line_discounts' => []];
        if ($this->bool($promo->requires_loyalty ?? false) && ! $this->bool($context['loyalty_enabled'] ?? false)) return ['discount' => 0, 'line_discounts' => []];

        $type = $promo->reward_type ?: $promo->type ?: 'percent';
        $lineDiscounts = array_fill(0, count($lines), 0.0);

        if (in_array($type, ['percent','coupon','loyalty_percent'], true)) {
            $pct = (float)($promo->discount_percent ?? 0);
            foreach ($eligible as $idx => $line) $lineDiscounts[$idx] = round($line['gross_total'] * $pct / 100, 2);
        } elseif (in_array($type, ['fixed','fixed_total'], true)) {
            $amount = min((float)($promo->discount_amount ?? $promo->value ?? 0), $eligibleGross);
            foreach ($eligible as $idx => $line) $lineDiscounts[$idx] = round($amount * ($line['gross_total'] / max(0.01, $eligibleGross)), 2);
        } elseif ($type === 'bundle_price') {
            $buyQty = max(1, (float)($promo->buy_qty ?? $promo->min_qty ?? 1));
            $bundlePrice = max(0, (float)($promo->bundle_price ?? $promo->value ?? 0));
            $groups = floor($eligibleQty / $buyQty);
            if ($groups > 0) {
                $avgUnitPrice = $eligibleGross / max(0.01, $eligibleQty);
                $normal = $buyQty * $avgUnitPrice;
                $bundleDiscount = round(max(0, $groups * ($normal - $bundlePrice)), 2);
                foreach ($eligible as $idx => $line) {
                    $lineDiscounts[$idx] = round($bundleDiscount * ($line['gross_total'] / max(0.01, $eligibleGross)), 2);
                }
            }
        } elseif ($type === 'buy_x_pay_y') {
            $buyQty = max(1, (float)($promo->buy_qty ?? 2));
            $payQty = max(0, min($buyQty, (float)($promo->pay_qty ?? max(1, $buyQty - 1))));
            $groups = floor($eligibleQty / $buyQty);
            $free = max(0, $buyQty - $payQty);
            $freeUnits = $groups * $free;
            if ($freeUnits > 0) $lineDiscounts = $this->distributeFreeUnits($eligible, $freeUnits, $lineDiscounts);
        } elseif ($type === 'buy_n_free_m') {
            $buyQty = max(1, (float)($promo->buy_qty ?? 2));
            $freeQty = max(1, (float)($promo->free_qty ?? 1));
            $groupSize = $buyQty + $freeQty;
            $groups = floor($eligibleQty / $groupSize);
            $freeUnits = $groups * $freeQty;
            if ($freeUnits > 0) $lineDiscounts = $this->distributeFreeUnits($eligible, $freeUnits, $lineDiscounts);
        }

        $discount = array_sum($lineDiscounts);
        $maxDiscount = (float)($promo->max_discount_amount ?? 0);
        if ($maxDiscount > 0 && $discount > $maxDiscount) {
            foreach ($lineDiscounts as $idx => $val) $lineDiscounts[$idx] = round($val * ($maxDiscount / max(0.01, $discount)), 2);
            $discount = $maxDiscount;
        }

        return ['discount' => round($discount, 2), 'line_discounts' => $lineDiscounts];
    }

    private function distributeFreeUnits(array $eligible, $freeUnits, array $lineDiscounts)
    {
        $sorted = $eligible;
        uasort($sorted, function ($a, $b) { return $a['unit_price'] <=> $b['unit_price']; });
        $remaining = (float) $freeUnits;
        foreach ($sorted as $idx => $line) {
            if ($remaining <= 0) break;
            $units = min($remaining, (float) $line['qty']);
            if ($units <= 0) continue;
            $lineDiscounts[$idx] += round($units * $line['unit_price'], 2);
            $remaining -= $units;
        }
        return $lineDiscounts;
    }

    private function lineEligible($promo, array $line)
    {
        $scope = $promo->scope_type ?? 'all';
        $productIds = $this->jsonList($promo->product_ids_json ?? null);
        $categoryIds = $this->jsonList($promo->category_ids_json ?? null);
        if ($scope === 'product') return in_array((int)$line['product_id'], $productIds, true);
        if ($scope === 'category') return $line['category_id'] && in_array((int)$line['category_id'], $categoryIds, true);
        if ($scope === 'products_or_categories') {
            return in_array((int)$line['product_id'], $productIds, true) || ($line['category_id'] && in_array((int)$line['category_id'], $categoryIds, true));
        }
        return true;
    }

    private function calculatePoints($net, array $context, array $applications)
    {
        if (! $this->bool($context['loyalty_enabled'] ?? false)) return 0;
        $ratio = (float)($context['points_per_sol'] ?? 1);
        return max(0, (int) floor($net * $ratio));
    }

    private function jsonList($value)
    {
        if (is_array($value)) return array_values(array_filter(array_map('intval', $value)));
        if (! $value) return [];
        $decoded = json_decode((string)$value, true);
        if (! is_array($decoded)) return [];
        return array_values(array_filter(array_map('intval', $decoded)));
    }

    private function bool($value)
    {
        return in_array($value, [true, 1, '1', 'true', 'yes', 'si', 'sí'], true);
    }
}
