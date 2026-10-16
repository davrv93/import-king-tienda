<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Promociones de productos PRÓXIMOS A VENCER dirigidas a clientes fidelizados.
 * Lista candidatos (company-scoped), sugiere descuento por urgencia y crea una
 * promoción real (sale_promotions, requires_loyalty=true) + un mensaje para
 * difundir a los clientes frecuentes.
 */
class PromoExpiringController extends Controller
{
    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    /** Descuento sugerido por urgencia (días para vencer). */
    private function suggestedPct(int $dias): int
    {
        if ($dias <= 15) return 30;
        if ($dias <= 30) return 20;
        if ($dias <= 60) return 15;
        return 10;
    }

    private function loyaltyCount(int $tid): int
    {
        if (! Schema::hasColumn('customers', 'is_loyalty')) return 0;
        return DB::table('customers')->where('company_id', $tid)->where('is_loyalty', true)->count();
    }

    // GET /promos/expiring/candidates?days=90
    public function candidates(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $days = max(7, min(180, (int) $request->query('days', 90)));

        $expr  = Schema::hasColumn('product_lots', 'expiry_date') ? 'COALESCE(l.expiry_date, l.expiry)' : 'l.expiry';
        $qtyC  = Schema::hasColumn('product_lots', 'qty_available') ? 'l.qty_available' : (Schema::hasColumn('product_lots', 'stock') ? 'l.stock' : 'l.qty');

        $rows = DB::table('product_lots as l')->join('products as p', 'p.id', '=', 'l.product_id')
            ->leftJoin('categories as c', 'c.id', '=', 'p.category_id')
            ->where('p.company_id', $tid)
            ->whereRaw("{$expr} is not null")
            ->whereRaw("{$expr} >= ? and {$expr} <= ?", [today()->toDateString(), today()->addDays($days)->toDateString()])
            ->whereRaw("COALESCE({$qtyC},0) > 0")
            ->selectRaw("p.id, p.name, COALESCE(p.price,0) as price, COALESCE(c.name,'Sin categoría') as categoria, MIN({$expr}) as vence, SUM(COALESCE({$qtyC},0)) as stock")
            ->groupBy('p.id', 'p.name', 'p.price', 'c.name')
            ->orderByRaw("MIN({$expr}) asc")->limit(120)->get();

        $items = $rows->map(function ($r) {
            $dias = (int) today()->diffInDays(\Carbon\Carbon::parse($r->vence), false);
            $pct = $this->suggestedPct((int) $dias);
            $price = (float) $r->price;
            return [
                'product_id' => (int) $r->id, 'producto' => $r->name, 'categoria' => $r->categoria,
                'vence' => (string) $r->vence, 'dias' => (int) $dias, 'stock' => (float) $r->stock,
                'precio' => round($price, 2), 'descuento' => $pct,
                'precio_promo' => round($price * (1 - $pct / 100), 2),
            ];
        })->all();

        // categorías presentes (para el filtro)
        $cats = collect($items)->pluck('categoria')->unique()->values()->all();

        return response()->json([
            'items' => $items,
            'categorias' => $cats,
            'fidelizados' => $this->loyaltyCount($tid),
            'dias' => $days,
        ]);
    }

    /** Nombre del mes en español para el mensaje. */
    private function mesEs(string $date): string
    {
        $m = ['', 'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
        try { $d = \Carbon\Carbon::parse($date); return $d->day . ' de ' . $m[(int) $d->month]; }
        catch (\Throwable $e) { return $date; }
    }

    // POST /promos/expiring/campaign  { items:[{product_id,descuento}], nombre?, valid_until? }
    public function createCampaign(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $items = $request->input('items', []);
        if (! is_array($items) || ! count($items)) return response()->json(['message' => 'Elige al menos un producto.'], 422);

        // Normaliza y valida productos del tenant
        $ids = array_values(array_filter(array_map(fn ($x) => (int) ($x['product_id'] ?? 0), $items)));
        $prods = DB::table('products')->where('company_id', $tid)->whereIn('id', $ids)
            ->select('id', 'name', 'price')->get()->keyBy('id');
        if ($prods->isEmpty()) return response()->json(['message' => 'Productos no encontrados en tu catálogo.'], 422);

        $company = DB::table('companies')->where('id', $tid)->first();
        $validUntil = $request->input('valid_until') ?: today()->addDays(15)->toDateString();
        // Audiencia: 'todos' (cualquier cliente) o 'frecuentes' (requiere fidelidad).
        $reqLoyalty = $request->input('audiencia', 'frecuentes') === 'frecuentes';

        // CADA PRODUCTO CONSERVA SU DESCUENTO: se agrupan por porcentaje y se crea
        // UNA promoción por cada nivel (todas requires_loyalty). La campaña se
        // anuncia como "Hasta X%" (X = el mayor descuento).
        $byPct = [];       // pct => [product_ids]
        $lineItems = [];   // para el mensaje (respeta el orden recibido)
        foreach ($items as $x) {
            $pid = (int) ($x['product_id'] ?? 0);
            $prod = $prods->get($pid); if (! $prod) continue;
            $pct = max(1, min(90, (int) ($x['descuento'] ?? 20)));
            $byPct[$pct][] = $pid;
            $lineItems[] = ['name' => $prod->name, 'price' => (float) $prod->price, 'pct' => $pct,
                'promo' => round((float) $prod->price * (1 - $pct / 100), 2)];
        }
        if (! $byPct) return response()->json(['message' => 'No hay productos válidos.'], 422);
        $maxPct = max(array_keys($byPct));

        $promos = [];
        foreach ($byPct as $pct => $pids) {
            $code = 'VENCE' . strtoupper(substr(md5($tid . $pct . microtime(true)), 0, 6));
            $data = [
                'company_id' => $tid, 'code' => $code,
                'name' => 'Vence pronto -' . $pct . '% (' . ($reqLoyalty ? 'frecuentes' : 'todos') . ')',
                'type' => 'promotion',
                'description' => 'Descuento en productos próximos a vencer' . ($reqLoyalty ? ', para clientes frecuentes.' : '.'),
                'apply_mode' => 'auto', 'reward_type' => 'percent', 'scope_type' => 'product',
                'discount_percent' => $pct, 'status' => 'activo', 'requires_loyalty' => $reqLoyalty, 'auto_apply' => true,
                'valid_from' => today()->toDateString(), 'valid_until' => $validUntil, 'priority' => 20,
                'product_ids_json' => json_encode(array_values($pids)), 'used_count' => 0,
                'audit_json' => json_encode([['event' => 'created', 'source' => 'promo_vencimiento', 'at' => now()->toIso8601String()]]),
                'created_at' => now(), 'updated_at' => now(),
            ];
            foreach (array_keys($data) as $k) { if (! Schema::hasColumn('sale_promotions', $k)) unset($data[$k]); }
            $promos[] = ['code' => $code, 'pct' => (int) $pct, 'count' => count($pids), 'id' => DB::table('sale_promotions')->insertGetId($data)];
        }

        // Mensaje escaneable para WhatsApp
        $marca = $company->nombre_comercial ?? $company->razon_social ?? 'tu botica';
        $bloques = [];
        foreach ($lineItems as $li) {
            $bloques[] = "*{$li['name']}*\nAntes: S/ " . number_format($li['price'], 2)
                . "\nAhora: S/ " . number_format($li['promo'], 2) . "   (-{$li['pct']}%)";
        }
        $exclus = $reqLoyalty ? "✨ Exclusivo para clientes frecuentes.\n\n" : '';
        $mensaje = "🎉 *Oferta especial en {$marca}*\n\n" . $exclus . implode("\n\n", $bloques)
            . "\n\n📅 Disponible hasta el " . $this->mesEs($validUntil) . " o hasta agotar stock.\n¡Te esperamos!";

        return response()->json([
            'ok' => true,
            'promos' => $promos,
            'primary_code' => $promos[0]['code'] ?? null,
            'max_pct' => $maxPct,
            'productos' => count($lineItems),
            'valid_until' => $validUntil,
            'audiencia' => $reqLoyalty ? 'frecuentes' : 'todos',
            'fidelizados' => $this->loyaltyCount($tid),
            'mensaje' => $mensaje,
        ], 201);
    }
}
