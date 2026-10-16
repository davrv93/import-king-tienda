<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\ProductoVigente;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * "Pregúntale a Kipu" (vertical market) — dos capacidades conversacionales:
 *  · Búsqueda de stock: "¿tengo yogurt de fresa?" → stock, precio y ubicación.
 *  · Simulador de precio: "¿qué pasa si subo la gaseosa a 3.50?" → impacto en
 *    margen y venta estimada.
 * Gemini clasifica la intención y extrae términos/precio; el cálculo es
 * determinístico sobre los datos del tenant. Regex de respaldo si no hay IA.
 */
class MarketAskController extends Controller
{
    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? abort(403, 'Tenant no resuelto.');
    }

    public function ask(Request $request)
    {
        $q = trim((string) $request->input('query', ''));
        if ($q === '') return response()->json(['message' => 'Escribe tu pregunta.'], 422);

        $parsed = $this->parse($q);
        if ($parsed['intent'] === 'price') return $this->priceSim($parsed);
        if ($parsed['intent'] === 'general') return $this->generalAnswer($parsed);
        // Búsqueda de stock: si no encuentra el producto, cae al modo general
        // (IA con los datos reales del negocio) en vez de un seco "no encontré".
        $res = $this->stockSearch($parsed, true);
        return $res ?: $this->generalAnswer($parsed);
    }

    /* ─── Búsqueda de stock ──────────────────────────────────────────────── */
    private function stockSearch(array $p, bool $nullIfEmpty = false)
    {
        $tid = $this->tenantId();
        $terms = collect(preg_split('/\s+/', mb_strtolower($p['terms'] ?: $p['raw'])))
            ->reject(fn ($w) => mb_strlen($w) < 3 || in_array($w, ['tengo', 'hay', 'queda', 'quedan', 'stock', 'del', 'las', 'los', 'una', 'que', 'con', 'para']))
            ->take(4)->values();

        $rows = DB::table('products')
            ->when(Schema::hasColumn('products', 'company_id'), fn ($q) => $q->where('company_id', $tid))
            ->when(Schema::hasColumn('products', 'is_service'), fn ($q) => $q->where('is_service', false))
            ->whereRaw(ProductoVigente::sql('products'))   // dados de baja fuera
            ->where(function ($q) use ($terms) {
                foreach ($terms as $t) $q->whereRaw('LOWER(name) LIKE ?', ['%' . $t . '%']);
            })
            ->select('id', 'name', 'stock', 'min_stock', 'price', 'location')
            ->limit(8)->get();

        if ($rows->isEmpty() && $terms->count() > 1) {
            // Relaja: cualquiera de los términos
            $rows = DB::table('products')
                ->when(Schema::hasColumn('products', 'company_id'), fn ($q) => $q->where('company_id', $tid))
                ->when(Schema::hasColumn('products', 'is_service'), fn ($q) => $q->where('is_service', false))
                ->whereRaw(ProductoVigente::sql('products'))
                ->where(function ($q) use ($terms) {
                    foreach ($terms as $t) $q->orWhereRaw('LOWER(name) LIKE ?', ['%' . $t . '%']);
                })
                ->select('id', 'name', 'stock', 'min_stock', 'price', 'location')->limit(8)->get();
        }

        $items = $rows->map(fn ($r) => [
            'name' => $r->name, 'stock' => (float) $r->stock, 'price' => (float) $r->price,
            'location' => $r->location ?: 'Mostrador',
            'low' => (float) $r->stock <= (float) ($r->min_stock ?? 0),
        ])->all();

        if (empty($items) && $nullIfEmpty) return null;

        $answer = empty($items)
            ? "No encontré \"{$p['terms']}\" en tu catálogo. ¿Lo tienes con otro nombre?"
            : (count($items) === 1
                ? "Sí: {$items[0]['name']} — {$items[0]['stock']} u. en {$items[0]['location']} a S/ " . number_format($items[0]['price'], 2) . ($items[0]['low'] ? " (¡stock bajo!)." : ".")
                : "Encontré " . count($items) . ": " . collect($items)->take(3)->map(fn ($i) => "{$i['name']} ({$i['stock']} u.)")->implode(', ') . (count($items) > 3 ? '…' : '.'));

        return response()->json(['type' => 'stock', 'query' => $p['raw'], 'items' => $items, 'answer' => $answer]);
    }

    /* ─── Simulador de precio ────────────────────────────────────────────── */
    private function priceSim(array $p)
    {
        $tid = $this->tenantId();
        $term = $p['product'] ?: $p['terms'] ?: $p['raw'];
        $prod = DB::table('products')
            ->when(Schema::hasColumn('products', 'company_id'), fn ($q) => $q->where('company_id', $tid))
            ->when(Schema::hasColumn('products', 'is_service'), fn ($q) => $q->where('is_service', false))
            ->whereRaw(ProductoVigente::sql('products'))
            ->whereRaw('LOWER(name) LIKE ?', ['%' . mb_strtolower(trim($term)) . '%'])
            ->orderByRaw('LENGTH(name)')->first();

        if (! $prod) {
            return response()->json(['type' => 'price', 'answer' => "No encontré el producto \"{$term}\" para simular. Sé más específico."]);
        }
        $newPrice = (float) $p['target_price'];
        if ($newPrice <= 0) {
            return response()->json(['type' => 'price', 'answer' => "Dime a qué precio: ej. \"¿y si {$prod->name} lo subo a 3.50?\""]);
        }

        $cost = (float) ($prod->cost ?? 0);
        $oldPrice = (float) $prod->price;

        // Velocidad de venta (30 días)
        $sold = 0;
        if (Schema::hasTable('sale_items')) {
            $sold = (float) DB::table('sale_items as si')->join('sales as s', 's.id', '=', 'si.sale_id')
                ->when(Schema::hasColumn('sales', 'company_id'), fn ($q) => $q->where('s.company_id', $tid))
                ->whereNotIn('s.status', ['anulado', 'devuelto'])
                ->whereDate('s.created_at', '>=', now()->subDays(30)->toDateString())
                ->where('si.product_id', $prod->id)->sum('si.qty');
        }
        $unitsDay = $sold / 30;

        // Elasticidad simple (abarrotes ~ -1.3). Impacto acotado.
        $priceChange = $oldPrice > 0 ? ($newPrice - $oldPrice) / $oldPrice : 0;
        $factor = max(0.2, min(2.0, 1 + (-1.3) * $priceChange));
        $newUnitsDay = $unitsDay * $factor;

        $oldMargin = $oldPrice - $cost;
        $newMargin = $newPrice - $cost;
        $oldProfitDay = $oldMargin * $unitsDay;
        $newProfitDay = $newMargin * $newUnitsDay;
        $deltaProfit = $newProfitDay - $oldProfitDay;

        $sim = [
            'product' => $prod->name,
            'cost' => round($cost, 2),
            'old_price' => round($oldPrice, 2), 'new_price' => round($newPrice, 2),
            'old_margin' => round($oldMargin, 2), 'new_margin' => round($newMargin, 2),
            'units_day' => round($unitsDay, 2), 'new_units_day' => round($newUnitsDay, 2),
            'old_profit_day' => round($oldProfitDay, 2), 'new_profit_day' => round($newProfitDay, 2),
            'delta_profit_day' => round($deltaProfit, 2),
            'below_cost' => $newMargin < 0,
        ];

        if ($sim['below_cost']) {
            $answer = "¡Ojo! A S/ " . number_format($newPrice, 2) . ", {$prod->name} quedaría por DEBAJO del costo (S/ " . number_format($cost, 2) . "). Perderías en cada venta.";
        } elseif ($unitsDay <= 0) {
            $answer = "{$prod->name} casi no se vende, así que el precio nuevo (margen S/ " . number_format($newMargin, 2) . ") es más una apuesta. Prueba y observa.";
        } else {
            $dir = $deltaProfit >= 0 ? 'GANARÍAS' : 'perderías';
            $answer = "Si {$prod->name} pasa de S/ " . number_format($oldPrice, 2) . " a S/ " . number_format($newPrice, 2)
                . ", tu margen sube de S/ " . number_format($oldMargin, 2) . " a S/ " . number_format($newMargin, 2)
                . ". Estimo " . round($newUnitsDay, 1) . " u/día (hoy " . round($unitsDay, 1) . "), así que {$dir} ~S/ " . number_format(abs($deltaProfit), 2) . " al día. "
                . ($deltaProfit >= 0 ? "Puede convenir 👍" : "Quizás no compense la caída de venta.");
        }

        return response()->json(['type' => 'price', 'query' => $p['raw'], 'sim' => $sim, 'answer' => $answer]);
    }

    /* ─── Parseo de la pregunta (Gemini con respaldo regex) ──────────────── */
    /* ─── Modo general: IA (Gemini) con los DATOS REALES del negocio ──────── */
    private function generalAnswer(array $p)
    {
        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey === '') {
            return response()->json(['type' => 'answer', 'query' => $p['raw'],
                'answer' => 'Puedo buscar stock ("¿tengo pechuga de pollo?") o simular precios ("¿y si subo el filete a 25?"). Para reportes, vencimientos y consejos necesito la IA (Gemini) configurada.']);
        }
        $ctx = $this->tenantSnapshot();
        // Trato comercial por el NOMBRE del negocio, nunca "jefe" (obs. 3.6 del
        // Informe Ejecutivo). Se toma el nombre comercial real de la empresa.
        $t = app()->bound('tenant') ? app('tenant') : null;
        $negocio = trim((string) ($t->nombre_comercial ?? $t->razon_social ?? '')) ?: 'el negocio';
        $prompt = 'Eres "Charqui", el asistente de un FRIGORÍFICO peruano (venta de carne, pollo y pescado por kilo). '
            . 'El negocio se llama "' . $negocio . '". Dirígete a la empresa por ese nombre con un trato comercial y respetuoso. '
            . 'NUNCA uses "jefe", "jefa", "patrón" ni apelativos informales. '
            . 'Prioriza respuestas sobre CLIENTES, utilidad e insights que sirvan para decidir. '
            . 'Responde en español peruano, claro, concreto y accionable, con cifras (kg, S/). '
            . 'Usa EXCLUSIVAMENTE los DATOS REALES de abajo; si algo no aparece en los datos, dilo y NO lo inventes. '
            . 'Si preguntan por vencimientos/FEFO, lista los lotes por vencer priorizando los más próximos. '
            . 'Si es kardex/movimientos, resume las últimas entradas y salidas. '
            . 'Si piden un reporte o resumen, da los totales clave. '
            . 'Si piden consejo, da 1 a 3 recomendaciones prácticas basadas en los datos (rotación FEFO, mermas, cadena de frío, precios). '
            . "Sé breve: máximo ~8 líneas. Usa viñetas cuando ayuden.\n\n=== DATOS REALES DEL NEGOCIO ===\n"
            . $ctx . "\n\n=== PREGUNTA DEL DUEÑO ===\n\"" . $p['raw'] . '"';

        $model = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $txt = $this->gem($model, $apiKey, $prompt, 700, 0.35)
            ?? $this->gem(env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it'), $apiKey, $prompt, 700, 0.35);

        return response()->json(['type' => 'answer', 'query' => $p['raw'],
            'answer' => $txt ? trim($txt) : 'No pude generar la respuesta ahora. Intenta de nuevo en un momento.']);
    }

    /** Foto compacta y REAL del negocio del tenant (company-scoped) para la IA. */
    private function tenantSnapshot(): string
    {
        $tid = $this->tenantId();
        $hasPeso = Schema::hasColumn('product_lots', 'peso_kg');
        $hasCam  = Schema::hasColumn('product_lots', 'camara');
        $kgExpr  = $hasPeso
            ? 'COALESCE(NULLIF(l.peso_kg,0), l.qty_available, l.qty, l.stock, 0)'
            : 'COALESCE(l.qty_available, l.qty, l.stock, 0)';

        $lots = DB::table('product_lots as l')
            ->join('products as p', 'p.id', '=', 'l.product_id')
            ->leftJoin('categories as c', 'c.id', '=', 'p.category_id')
            ->where('p.company_id', $tid)
            ->selectRaw("p.name, COALESCE(p.price,0) as price, {$kgExpr} as kg, "
                . 'COALESCE(l.expiry_date, l.expiry) as expiry, '
                . ($hasCam ? 'l.camara' : "'—' as camara") . ', '
                . "COALESCE(l.lot, l.lot_number, l.batch_code, '—') as lot, "
                . "COALESCE(c.name,'Sin categoría') as categoria")
            ->limit(500)->get();

        $today = today();
        $totalKg = 0.0; $totalVal = 0.0; $riesgo = 0.0;
        $porCat = []; $porCam = []; $fefo = [];
        foreach ($lots as $l) {
            $kg = (float) $l->kg; $val = $kg * (float) $l->price;
            $totalKg += $kg; $totalVal += $val;
            $porCat[$l->categoria] = ($porCat[$l->categoria] ?? 0) + $val;
            $cam = $l->camara ?: 'Sin asignar';
            $porCam[$cam] = ($porCam[$cam] ?? 0) + $kg;
            $exp = $l->expiry ?? null;
            if ($exp) {
                try { $dias = (int) $today->diffInDays(\Carbon\Carbon::parse($exp), false); } catch (\Throwable $e) { $dias = null; }
                if ($dias !== null && $dias <= 30) {
                    if ($dias <= 7) $riesgo += $val;
                    $fefo[] = ['n' => $l->name, 'lote' => $l->lot, 'dias' => $dias, 'kg' => round($kg, 1), 'cam' => $cam];
                }
            }
        }
        usort($fefo, fn ($a, $b) => $a['dias'] <=> $b['dias']);
        arsort($porCat); arsort($porCam);

        $lines = [];
        $lines[] = 'Fecha de hoy: ' . $today->toDateString() . '.';
        $lines[] = 'INVENTARIO: ' . $lots->count() . ' lotes, ' . round($totalKg) . ' kg en cámaras, valor S/ ' . number_format($totalVal, 2)
            . ' (en riesgo por vencer ≤7 días: S/ ' . number_format($riesgo, 2) . ').';
        $catTxt = [];
        foreach (array_slice($porCat, 0, 8, true) as $cat => $v) $catTxt[] = "{$cat}: S/ " . number_format($v, 0);
        if ($catTxt) $lines[] = 'VALOR POR CATEGORÍA: ' . implode(' · ', $catTxt) . '.';
        $camTxt = [];
        foreach ($porCam as $cam => $kg) $camTxt[] = "{$cam}: " . round($kg) . ' kg';
        if ($camTxt) $lines[] = 'STOCK POR CÁMARA: ' . implode(' · ', $camTxt) . '.';
        if ($fefo) {
            $fefoTxt = [];
            foreach (array_slice($fefo, 0, 12) as $f) {
                $d = $f['dias'] < 0 ? 'VENCIDO' : ($f['dias'] . 'd');
                $fefoTxt[] = "{$f['n']} (lote {$f['lote']}, {$d}, {$f['kg']}kg, {$f['cam']})";
            }
            $lines[] = 'VENCIMIENTOS FEFO (≤30 días, más próximos primero): ' . implode('; ', $fefoTxt) . '.';
        } else {
            $lines[] = 'VENCIMIENTOS FEFO: ningún lote vence en los próximos 30 días.';
        }

        // Stock bajo (producto por debajo de su mínimo)
        if (Schema::hasColumn('products', 'min_stock')) {
            $low = DB::table('products')->where('company_id', $tid)
                ->whereRaw(ProductoVigente::sql('products'))
                ->whereRaw('COALESCE(min_stock,0) > 0 AND COALESCE(stock,0) <= COALESCE(min_stock,0)')
                ->orderByRaw('COALESCE(stock,0) asc')->limit(10)->pluck('name');
            $lines[] = 'STOCK BAJO: ' . ($low->isEmpty() ? 'ninguno.' : $low->implode(', ') . '.');
        }

        // Kardex reciente (movimientos de inventario del tenant vía join a products)
        if (Schema::hasTable('inventory_movements')) {
            $mv = DB::table('inventory_movements as m')->join('products as p', 'p.id', '=', 'm.product_id')
                ->where('p.company_id', $tid)
                ->selectRaw("m.type, m.qty, m.created_at, p.name")
                ->orderByDesc('m.created_at')->limit(8)->get();
            if ($mv->isNotEmpty()) {
                $mvTxt = $mv->map(fn ($x) => date('d/m', strtotime($x->created_at)) . " {$x->type} {$x->name} ({$x->qty})")->implode('; ');
                $lines[] = 'KARDEX RECIENTE (últimos movimientos): ' . $mvTxt . '.';
            }
        }

        // Ventas de hoy
        if (Schema::hasTable('sales') && Schema::hasColumn('sales', 'company_id') && Schema::hasColumn('sales', 'total')) {
            $st = DB::table('sales')->where('company_id', $tid)
                ->whereDate('created_at', $today->toDateString())
                ->selectRaw('COUNT(*) as n, COALESCE(SUM(total),0) as t')->first();
            $lines[] = 'VENTAS DE HOY: ' . (int) ($st->n ?? 0) . ' comprobantes, S/ ' . number_format((float) ($st->t ?? 0), 2) . '.';
        }

        // ── Observación 3.6 del Informe Ejecutivo ────────────────────────────
        // El cliente pidió que el asistente responda "cuántos y qué clientes
        // compraron alita, carne, bife o cerdo en el día" y "la utilidad
        // generada de forma diaria, semanal y mensual". Sin estos datos en el
        // contexto la IA no puede contestarlo sin inventar.
        if (Schema::hasTable('sales') && Schema::hasTable('sale_items')) {
            $noAnulada = function ($q) {
                if (Schema::hasColumn('sales', 'status')) {
                    $q->where(function ($w) {
                        $w->whereNull('s.status')->orWhereNotIn('s.status', ['anulado', 'anulada', 'cancelado', 'cancelada']);
                    });
                }
                return $q;
            };

            // Quién compró hoy y qué se llevó
            $compras = $noAnulada(DB::table('sales as s')
                ->join('sale_items as si', 'si.sale_id', '=', 's.id')
                ->where('s.company_id', $tid)
                ->whereDate('s.created_at', $today->toDateString()))
                ->selectRaw("COALESCE(NULLIF(s.customer_name,''),'Cliente varios') as cliente, "
                    . "COALESCE(si.product_name,'Producto') as producto, "
                    . 'SUM(si.qty) as kg, SUM(si.total) as monto')
                ->groupBy('s.customer_name', 'si.product_name')
                ->orderByDesc('monto')->limit(30)->get();

            if ($compras->isNotEmpty()) {
                $porCliente = [];
                foreach ($compras as $c) {
                    $porCliente[$c->cliente][] = trim($c->producto) . ' ' . rtrim(rtrim(number_format((float) $c->kg, 2), '0'), '.')
                        . ' kg (S/ ' . number_format((float) $c->monto, 2) . ')';
                }
                $lines[] = 'CLIENTES QUE COMPRARON HOY (' . count($porCliente) . '):';
                foreach ($porCliente as $nombre => $items) {
                    $lines[] = '  - ' . $nombre . ': ' . implode(', ', array_slice($items, 0, 6));
                }
            } else {
                $lines[] = 'CLIENTES QUE COMPRARON HOY: ninguno todavía.';
            }

            // Utilidad = venta - costo, por periodo. products.cost es el costo unitario.
            if (Schema::hasColumn('products', 'cost')) {
                $periodos = [
                    'HOY'     => $today->copy()->startOfDay(),
                    'SEMANA'  => $today->copy()->startOfWeek(),
                    'MES'     => $today->copy()->startOfMonth(),
                ];
                $util = [];
                foreach ($periodos as $etiqueta => $desde) {
                    $r = $noAnulada(DB::table('sale_items as si')
                        ->join('sales as s', 's.id', '=', 'si.sale_id')
                        ->join('products as p', 'p.id', '=', 'si.product_id')
                        ->where('s.company_id', $tid)
                        ->where('s.created_at', '>=', $desde))
                        ->selectRaw('COALESCE(SUM(si.total),0) as venta, COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0) as costo')
                        ->first();
                    $venta = (float) ($r->venta ?? 0);
                    $costo = (float) ($r->costo ?? 0);
                    $margen = $venta > 0 ? round(($venta - $costo) / $venta * 100, 1) : 0;
                    $util[] = $etiqueta . ': venta S/ ' . number_format($venta, 2)
                        . ', costo S/ ' . number_format($costo, 2)
                        . ', utilidad S/ ' . number_format($venta - $costo, 2) . ' (' . $margen . '%)';
                }
                $lines[] = 'UTILIDAD POR PERIODO — ' . implode(' | ', $util) . '.';
            }

            // Los que más compran en el mes (para preguntas de "mejores clientes")
            $top = $noAnulada(DB::table('sales as s')
                ->where('s.company_id', $tid)
                ->where('s.created_at', '>=', $today->copy()->startOfMonth()))
                ->selectRaw("COALESCE(NULLIF(s.customer_name,''),'Cliente varios') as cliente, "
                    . 'COUNT(*) as compras, COALESCE(SUM(s.total),0) as monto')
                ->groupBy('s.customer_name')->orderByDesc('monto')->limit(5)->get();
            if ($top->isNotEmpty()) {
                $t = [];
                foreach ($top as $x) $t[] = $x->cliente . ' (' . (int) $x->compras . ' compras, S/ ' . number_format((float) $x->monto, 2) . ')';
                $lines[] = 'TOP 5 CLIENTES DEL MES: ' . implode(' | ', $t) . '.';
            }

            // Productos más vendidos del mes (kg y soles)
            $mas = $noAnulada(DB::table('sale_items as si')
                ->join('sales as s', 's.id', '=', 'si.sale_id')
                ->where('s.company_id', $tid)
                ->where('s.created_at', '>=', $today->copy()->startOfMonth()))
                ->selectRaw("COALESCE(si.product_name,'Producto') as producto, SUM(si.qty) as kg, SUM(si.total) as monto")
                ->groupBy('si.product_name')->orderByDesc('kg')->limit(8)->get();
            if ($mas->isNotEmpty()) {
                $t = [];
                foreach ($mas as $x) {
                    $t[] = $x->producto . ' ' . rtrim(rtrim(number_format((float) $x->kg, 2), '0'), '.')
                        . ' kg (S/ ' . number_format((float) $x->monto, 2) . ')';
                }
                $lines[] = 'MÁS VENDIDOS DEL MES: ' . implode(' | ', $t) . '.';
            }
        }

        // Ventas al crédito: cuánto está pendiente de cobro y cuánto vencido.
        if (Schema::hasTable('accounts_receivable')) {
            $cxc = DB::table('accounts_receivable as r')
                ->leftJoin('customers as c', 'c.id', '=', 'r.customer_id')
                ->where('r.company_id', $tid)
                ->whereIn('r.status', ['pendiente', 'parcial'])
                ->selectRaw('COUNT(*) as n, COUNT(DISTINCT r.customer_id) as clientes, '
                    . 'COALESCE(SUM(r.amount - r.paid_amount),0) as saldo, '
                    . 'COALESCE(SUM(CASE WHEN r.due_date < CURRENT_DATE THEN r.amount - r.paid_amount ELSE 0 END),0) as vencido')
                ->first();
            $saldo = (float) ($cxc->saldo ?? 0);
            if ($saldo > 0) {
                $lines[] = 'VENTAS AL CRÉDITO POR COBRAR: S/ ' . number_format($saldo, 2)
                    . ' en ' . (int) ($cxc->n ?? 0) . ' documentos de ' . (int) ($cxc->clientes ?? 0) . ' clientes'
                    . ' (vencido: S/ ' . number_format((float) ($cxc->vencido ?? 0), 2) . ').';
                $deudores = DB::table('accounts_receivable as r')
                    ->leftJoin('customers as c', 'c.id', '=', 'r.customer_id')
                    ->where('r.company_id', $tid)->whereIn('r.status', ['pendiente', 'parcial'])
                    ->selectRaw("COALESCE(c.customer_name,'Cliente') as cliente, SUM(r.amount - r.paid_amount) as saldo")
                    ->groupBy('c.customer_name')->orderByDesc('saldo')->limit(5)->get();
                $d = [];
                foreach ($deudores as $x) $d[] = $x->cliente . ' S/ ' . number_format((float) $x->saldo, 2);
                if ($d) $lines[] = 'QUIÉNES DEBEN: ' . implode(' | ', $d) . '.';
            } else {
                $lines[] = 'VENTAS AL CRÉDITO POR COBRAR: nada pendiente.';
            }
        }

        return implode("\n", $lines);
    }

    /** Aplana a string un valor que puede venir como array (respuesta de la IA). */
    private function flatten($v): string
    {
        if (is_array($v)) {
            return trim(implode(' ', array_map(fn ($x) => is_scalar($x) ? (string) $x : '', $v)));
        }
        return is_scalar($v) ? trim((string) $v) : '';
    }

    private function parse(string $q): array
    {
        $base = ['raw' => $q, 'intent' => 'stock', 'terms' => $q, 'product' => '', 'target_price' => 0.0];

        // Respaldo regex: detectar precio (con número), luego "general" (reportes,
        // FEFO, kardex, consejos, cámaras, resúmenes) y por defecto búsqueda de stock.
        $isPrice = (bool) preg_match('/\b(precio|sub[oi]|baj[oa]|cost|vend[oa].*a\s*s|a\s*s\/?\s*\d|qu[eé]\s+pasa\s+si|simul)/iu', $q);
        if (preg_match('/(?:a|en)\s*s\/?\s*(\d+[.,]?\d*)/iu', $q, $m)) {
            $base['target_price'] = (float) str_replace(',', '.', $m[1]);
            $isPrice = true;
        }
        $isGeneral = (bool) preg_match('/\b(venc|caduc|fefo|kardex|report|resum|consej|recomien|sugier|c[aá]mara|cu[aá]nto\s+(vend|tengo\s+en|hay\s+en)|c[oó]mo\s+(est|va|van)|caja|m[aá]s\s+vendid|menos\s+vendid|inventari|valor|merma|qu[eé]\s+(debo|hago|conviene|me\s+recomien)|analiz|tendenc|rota|bajo\s+stock|stock\s+bajo|total)/iu', $q);
        $base['intent'] = $isPrice ? 'price' : ($isGeneral ? 'general' : 'stock');

        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey !== '') {
            $prompt = "Clasifica esta pregunta de un frigorífico/bodega peruano y devuelve SOLO JSON:\n"
                . '{"intent":"stock" (pregunta si tiene/cuánto hay de UN producto puntual) | "price" (cambiar/simular el precio de un producto) | "general" (reportes, resumen, vencimientos/FEFO, kardex, stock por cámara, más/menos vendidos, consejos, valor del inventario, cualquier otra),'
                . '"product":"nombre del producto si aplica","terms":"palabras clave del producto","target_price":número o 0}'
                . "\nPregunta: \"{$q}\"";
            $model = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
            $txt = $this->gem($model, $apiKey, $prompt) ?? $this->gem(env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it'), $apiKey, $prompt);
            if ($txt) {
                $txt = preg_replace('/^```(?:json)?\s*|\s*```$/m', '', trim($txt));
                if (preg_match('/\{.*\}/s', $txt, $mm)) {
                    $j = json_decode($mm[0], true);
                    if (is_array($j)) {
                        $intent = is_string($j['intent'] ?? null) ? $j['intent'] : '';
                        if (in_array($intent, ['stock', 'price', 'general'], true)) $base['intent'] = $intent;
                        // Gemini a veces devuelve product/terms como ARRAY de palabras;
                        // aplanar a string o el interpolado revienta ("Array to string").
                        $prod = $this->flatten($j['product'] ?? '');
                        if ($prod !== '') $base['product'] = $prod;
                        $terms = $this->flatten($j['terms'] ?? '');
                        if ($terms !== '') $base['terms'] = $terms;
                        if (! empty($j['target_price']) && is_scalar($j['target_price'])) $base['target_price'] = (float) $j['target_price'];
                    }
                }
            }
        }
        return $base;
    }

    private function gem(string $model, string $key, string $prompt, int $maxTokens = 200, float $temp = 0.1): ?string
    {
        try {
            $r = Http::timeout(20)->withHeaders(['Content-Type' => 'application/json'])
                ->post("https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$key}", [
                    'contents' => [['role' => 'user', 'parts' => [['text' => $prompt]]]],
                    'generationConfig' => ['temperature' => $temp, 'maxOutputTokens' => $maxTokens],
                ]);
            return $r->successful() ? ($r->json('candidates.0.content.parts.0.text') ?: null) : null;
        } catch (\Throwable $e) {
            Log::warning("Ask Gemini {$model}: " . $e->getMessage());
            return null;
        }
    }
}
