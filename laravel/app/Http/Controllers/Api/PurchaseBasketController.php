<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\GlobalSetting;
use App\Support\ProductoVigente;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Validation\ValidationException;

/**
 * ══════════════════════════════════════════════════════════════════════════
 * LA ORDEN COMPLETA (99) + COTIZACIONES COMO DOCUMENTO (98)
 * ══════════════════════════════════════════════════════════════════════════
 *
 * El comparador de precios responde «para ESTE producto, ¿quién está más
 * barato?». Acá se responde la pregunta semanal del dueño: «tengo 80
 * productos que reponer, ¿a quién le compro y cuánto me ahorro si parto el
 * pedido?».
 *
 * REPARTO DE RESPONSABILIDADES (a propósito, para no duplicar la fórmula):
 *   · Este controlador entrega DATOS crudos: las mismas filas de
 *     `supplier_price_lists` (precio + bonificación N+M + fecha) que ya usa
 *     el comparador, los proveedores con su mínimo y su entrega, y el umbral
 *     configurado por la empresa.
 *   · El REPARTO ÓPTIMO, el ahorro y la recomendación de no partir los
 *     calcula el módulo puro `frontend/src/core/ordenCompra.js`, que a su vez
 *     reusa `proveedorPrecios.js` — espejo exacto de
 *     PurchaseAdvancedController::effectivePurchaseCost().
 *   · Cuando hace falta ESCRIBIR un precio (cotización nueva), no se replica
 *     la fórmula: se delega en el endpoint que ya existe,
 *     PurchaseAdvancedController::storeComparisonQuote(), que hace el upsert
 *     con `effective_unit_cost` y su auditoría.
 *   · Cuando hace falta CREAR una orden de compra, se delega en
 *     PurchaseAdvancedController::createQuickOrder() — el mismo flujo que usa
 *     Compras, con su código OC, su tracking y su auditoría.
 *
 * NADA INVENTADO: un producto sin cotización no se estima; un proveedor solo
 * suma las líneas que cotiza; el mínimo de factura solo pesa si la columna
 * existe (la agrega otro trabajo en `providers`) y si no, se dice.
 */
class PurchaseBasketController extends Controller
{
    /** Nombres posibles de la columna «mínimo de pedido en soles» en providers. */
    private const MIN_ORDER_COLUMNS = [
        'min_order_amount', 'minimum_order_amount', 'min_order_value',
        'min_purchase_amount', 'order_min_amount', 'monto_minimo',
    ];

    /** Umbral por defecto para sugerir partir el pedido (espejo del front). */
    private const DEFAULT_SPLIT_MIN_AMOUNT = 150.0;
    private const DEFAULT_SPLIT_MIN_PCT = 3.0;

    /** Ventana de vigencia de una cotización (la misma del comparador). */
    private const STALE_DAYS = 90;

    /* ── infraestructura mínima ─────────────────────────────────────────── */

    private function tenantId()
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        return ($tenant && isset($tenant->id)) ? $tenant->id : null;
    }

    private function applyTenant($q, $table)
    {
        if (! Schema::hasColumn($table, 'company_id')) { return; }
        $tid = $this->tenantId();
        if ($tid) { $q->where("$table.company_id", $tid); }
        else { $q->whereRaw('1 = 0'); }
    }

    private function addIfColumn(array &$data, $table, $column, $value)
    {
        if (Schema::hasColumn($table, $column)) { $data[$column] = $value; }
    }

    /** La columna del mínimo de factura, o null si nadie la creó todavía. */
    private function minOrderColumn()
    {
        if (! Schema::hasTable('providers')) { return null; }
        foreach (self::MIN_ORDER_COLUMNS as $col) {
            if (Schema::hasColumn('providers', $col)) { return $col; }
        }
        return null;
    }

    /**
     * Marca una orden recién creada con la empresa activa.
     *
     * `createQuickOrder()` inserta con DB::table() sin company_id, así que
     * PostgreSQL aplica el DEFAULT de la columna (1) y la orden queda en otra
     * empresa: fuga multi-tenant clásica de DB::table (ver la nota del
     * proyecto sobre DB::table y el scope de Eloquent). Se corrige acá, sobre
     * la fila que acabamos de crear, sin editar el controlador ajeno.
     */
    private function stampCompany($orderId)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $orderId) { return; }
        if (Schema::hasColumn('purchase_orders', 'company_id')) {
            DB::table('purchase_orders')->where('id', $orderId)->update(['company_id' => $tid]);
        }
        if (Schema::hasColumn('purchase_order_items', 'company_id')) {
            DB::table('purchase_order_items')->where('purchase_order_id', $orderId)->update(['company_id' => $tid]);
        }
    }

    /** El controlador que YA tiene la fórmula y el flujo de órdenes. */
    private function advanced()
    {
        return app(PurchaseAdvancedController::class);
    }

    /** Sub-request para delegar en otro controlador conservando el usuario. */
    private function subRequest(Request $request, $uri, array $payload)
    {
        $sub = Request::create($uri, 'POST', $payload, [], [], [
            'REMOTE_ADDR' => $request->ip(),
            'HTTP_USER_AGENT' => (string) $request->userAgent(),
        ]);
        $sub->setUserResolver($request->getUserResolver());
        $sub->headers->set('Accept', 'application/json');
        return $sub;
    }

    /* ── el umbral, guardado por empresa ────────────────────────────────── */

    private function settingKey($name)
    {
        $tid = $this->tenantId();
        return 'purchase_basket.c' . ($tid ?: '0') . '.' . $name;
    }

    /**
     * El umbral de partir el pedido: S/ 150 o 3 % por defecto. Es una REGLA DE
     * PRODUCTO, no un dato — vive en system_settings por empresa (igual que la
     * config de fidelización) y se muestra cada vez que se sugiere partir.
     */
    private function splitSettings()
    {
        $amount = GlobalSetting::get($this->settingKey('split_min_amount'));
        $pct = GlobalSetting::get($this->settingKey('split_min_pct'));
        return [
            'split_min_amount' => is_numeric($amount) ? (float) $amount : self::DEFAULT_SPLIT_MIN_AMOUNT,
            'split_min_pct'    => is_numeric($pct) ? (float) $pct : self::DEFAULT_SPLIT_MIN_PCT,
            'stale_days'       => self::STALE_DAYS,
            'is_default'       => ! is_numeric($amount) && ! is_numeric($pct),
        ];
    }

    /**
     * POST /purchases/basket/settings — el dueño ajusta su umbral (admin).
     */
    public function updateSettings(Request $request)
    {
        if ($this->tenantId() === null) {
            return response()->json(['message' => 'Empresa no resuelta.'], 422);
        }
        $request->validate([
            'split_min_amount' => 'required|numeric|min:0|max:100000',
            'split_min_pct'    => 'required|numeric|min:0|max:100',
        ]);
        GlobalSetting::set($this->settingKey('split_min_amount'), (string) (float) $request->input('split_min_amount'));
        GlobalSetting::set($this->settingKey('split_min_pct'), (string) (float) $request->input('split_min_pct'));
        return response()->json(['settings' => $this->splitSettings()]);
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 99 · COMPARAR LA ORDEN COMPLETA
     * ═════════════════════════════════════════════════════════════════════*/

    /** Proveedores del tenant con lo que hace falta para repartir el pedido. */
    private function providersForBasket()
    {
        $minCol = $this->minOrderColumn();
        $cols = ['providers.id', 'providers.name', 'providers.ruc', 'providers.payment_terms', 'providers.delivery_days'];
        if ($minCol) { $cols[] = 'providers.' . $minCol . ' as min_order_amount'; }

        $q = DB::table('providers')->select($cols)
            ->where(function ($w) { $w->whereNull('providers.status')->orWhere('providers.status', '<>', 'inactivo'); })
            ->orderBy('providers.name');
        $this->applyTenant($q, 'providers');
        return $q->get()->map(function ($p) use ($minCol) {
            // null = «no anotado». Nunca 0: 0 significaría «sin mínimo».
            $p->min_order_amount = $minCol && $p->min_order_amount !== null && (float) $p->min_order_amount > 0
                ? (float) $p->min_order_amount
                : null;
            return $p;
        })->values();
    }

    /**
     * GET /purchases/basket/suggestion
     *
     * La lista de reposición: lo que está en o por debajo de su mínimo. La
     * cantidad sugerida sale de `reordering_rules` cuando la hay (max_qty −
     * stock) y si no, de la brecha contra `products.min_stock`. No se inventa
     * un «pedido típico»: si no hay regla ni mínimo, el producto no entra.
     */
    public function suggestion(Request $request)
    {
        $limit = max(1, min(300, (int) $request->input('limit', 120)));
        $hasRules = Schema::hasTable('reordering_rules');

        $q = DB::table('products')
            ->select('products.id', 'products.name', 'products.barcode', 'products.stock', 'products.min_stock', 'products.cost')
            ->whereNotNull('products.min_stock')
            ->where('products.min_stock', '>', 0)
            ->whereRaw('COALESCE(products.stock, 0) <= products.min_stock')
            ->orderByRaw('COALESCE(products.stock, 0) - products.min_stock')
            ->limit($limit);
        $this->applyTenant($q, 'products');
        if (Schema::hasColumn('products', 'status')) {
            // Vigencia completa: además de 'inactivo', fuera 'baja', 'fusionado', etc.
            $q->whereRaw(ProductoVigente::sql('products'));
        }
        $products = $q->get();

        $rules = collect();
        if ($hasRules && $products->count()) {
            $rq = DB::table('reordering_rules')
                ->whereIn('product_id', $products->pluck('id')->all())
                ->where(function ($w) { $w->whereNull('active')->orWhere('active', true); });
            $this->applyTenant($rq, 'reordering_rules');
            $rules = $rq->get()->keyBy('product_id');
        }

        // Cuántas cotizaciones vigentes tiene cada uno (para avisar antes de
        // comparar que N productos no tienen precio de nadie).
        $quotes = collect();
        if (Schema::hasTable('supplier_price_lists') && $products->count()) {
            $cq = DB::table('supplier_price_lists')
                ->selectRaw('product_id, COUNT(DISTINCT provider_id) as providers_count')
                ->whereIn('product_id', $products->pluck('id')->all())
                ->where(function ($w) { $w->whereNull('status')->orWhereIn('status', ['vigente','activo','active']); })
                ->groupBy('product_id');
            $this->applyTenant($cq, 'supplier_price_lists');
            $quotes = $cq->get()->keyBy('product_id');
        }

        $items = $products->map(function ($p) use ($rules, $quotes) {
            $rule = $rules->get($p->id);
            $stock = (float) ($p->stock ?? 0);
            $qty = null;
            $basis = null;
            if ($rule && (float) ($rule->max_qty ?? 0) > 0) {
                $qty = (float) $rule->max_qty - $stock;
                $basis = 'reordering_rules.max_qty';
            } elseif ((float) ($p->min_stock ?? 0) > 0) {
                $qty = (float) $p->min_stock - $stock;
                $basis = 'products.min_stock';
            }
            if ($qty !== null && $rule && (float) ($rule->multiple_qty ?? 0) > 1) {
                $mult = (float) $rule->multiple_qty;
                $qty = ceil($qty / $mult) * $mult;
            }
            return [
                'product_id'      => (int) $p->id,
                'name'            => $p->name,
                'barcode'         => $p->barcode,
                'stock'           => $stock,
                'min_stock'       => (float) ($p->min_stock ?? 0),
                'qty'             => $qty !== null ? max(0, round($qty, 2)) : 0,
                'qty_basis'       => $basis,
                'providers_count' => (int) ($quotes->get($p->id)->providers_count ?? 0),
            ];
        })->filter(fn ($i) => $i['qty'] > 0)->values();

        return response()->json([
            'items'        => $items,
            'settings'     => $this->splitSettings(),
            'source'       => $hasRules ? 'reordering_rules + products.min_stock' : 'products.min_stock',
            'without_quotes' => $items->where('providers_count', 0)->count(),
        ]);
    }

    /**
     * POST /purchases/basket/compare
     *
     * Body: { items: [{ product_id, qty }], ... }
     *
     * Devuelve TODO lo necesario para repartir el pedido, sin repartirlo acá:
     * las cotizaciones crudas (precio + bonificación + fecha), los proveedores
     * con su mínimo y su entrega, el umbral de la empresa, y las cabeceras de
     * cotización que cubren esos productos. El cálculo lo hace el módulo puro
     * del frontend, que es también donde está testeado.
     */
    public function compare(Request $request)
    {
        $request->validate([
            'items'              => 'required|array|min:1',
            'items.*.product_id' => 'required|integer',
            'items.*.qty'        => 'required|numeric|min:0.0001',
        ]);
        if ($this->tenantId() === null) {
            return response()->json(['message' => 'Empresa no resuelta.'], 422);
        }
        if (! Schema::hasTable('supplier_price_lists')) {
            return response()->json(['message' => 'El módulo de precios de proveedores no está instalado.'], 422);
        }

        // Cantidad por producto (si el mismo producto viene dos veces, suma).
        $wanted = [];
        foreach ($request->input('items', []) as $it) {
            $pid = (int) ($it['product_id'] ?? 0);
            $qty = (float) ($it['qty'] ?? 0);
            if ($pid <= 0 || $qty <= 0) { continue; }
            $wanted[$pid] = ($wanted[$pid] ?? 0) + $qty;
        }
        if (! count($wanted)) {
            return response()->json(['message' => 'La lista no tiene productos con cantidad.'], 422);
        }
        $ids = array_keys($wanted);

        // Solo productos de ESTA empresa (un id ajeno simplemente no aparece).
        $pq = DB::table('products')->select('id', 'name', 'barcode', 'stock', 'min_stock', 'cost')->whereIn('id', $ids);
        $this->applyTenant($pq, 'products');
        $products = $pq->get()->keyBy('id');

        $items = [];
        $unknown = [];
        foreach ($wanted as $pid => $qty) {
            $p = $products->get($pid);
            if (! $p) { $unknown[] = $pid; continue; }
            $items[] = [
                'product_id' => (int) $pid,
                'name'       => $p->name,
                'barcode'    => $p->barcode,
                'qty'        => round($qty, 2),
                'stock'      => (float) ($p->stock ?? 0),
                'min_stock'  => (float) ($p->min_stock ?? 0),
            ];
        }

        $oq = DB::table('supplier_price_lists')
            ->leftJoin('providers', 'providers.id', '=', 'supplier_price_lists.provider_id')
            ->select(
                'supplier_price_lists.*',
                'providers.name as provider',
                'providers.ruc as provider_ruc',
                'providers.payment_terms as provider_payment_terms',
                'providers.delivery_days as provider_delivery_days'
            )
            ->whereIn('supplier_price_lists.product_id', array_column($items, 'product_id'))
            ->whereNotNull('supplier_price_lists.provider_id')
            ->where(function ($w) { $w->whereNull('supplier_price_lists.status')->orWhereIn('supplier_price_lists.status', ['vigente','activo','active']); })
            ->orderBy('supplier_price_lists.product_id')
            ->orderBy('supplier_price_lists.id');
        $this->applyTenant($oq, 'supplier_price_lists');

        $offers = $oq->get()->map(function ($row) {
            // Misma convención que el comparador: la fecha de la cotización es
            // valid_from y si no se anotó, la última escritura. Nunca se inventa.
            $row->quoted_at = $row->valid_from ?: ($row->updated_at ?: $row->created_at);
            if (($row->lead_time_days ?? null) === null) { $row->lead_time_days = $row->provider_delivery_days; }
            if (! ($row->payment_terms ?? null)) { $row->payment_terms = $row->provider_payment_terms; }
            return $row;
        })->values();

        $minCol = $this->minOrderColumn();
        $providerIds = $offers->pluck('provider_id')->unique()->filter()->values()->all();

        return response()->json([
            'source'    => 'supplier_price_lists',
            'items'     => $items,
            'offers'    => $offers,
            'providers' => $this->providersForBasket(),
            'quotes'    => $this->quoteHeadersFor($providerIds),
            'settings'  => $this->splitSettings(),
            'minimums'  => [
                // Si la columna no existe, el reparto se calcula solo por
                // precio — y el front lo dice en pantalla, no lo esconde.
                'available' => $minCol !== null,
                'column'    => $minCol,
                'note'      => $minCol === null
                    ? 'Sin mínimos de pedido anotados: el reparto se calcula solo por precio.'
                    : null,
            ],
            'unknown_products' => $unknown,
            'stats' => [
                'lines'            => count($items),
                'lines_with_price' => $offers->pluck('product_id')->unique()->count(),
                'providers'        => count($providerIds),
            ],
        ]);
    }

    /**
     * POST /purchases/basket/orders
     *
     * Body: { groups: [{ provider_id, items: [{ product_id, qty, cost }],
     *                    lead_time_days, payment_terms, notes }], notes }
     *
     * Convierte el reparto aceptado en órdenes de compra: UNA por proveedor,
     * en borrador, con el precio real ya puesto en cada línea. No reimplementa
     * nada: delega en PurchaseAdvancedController::createQuickOrder(), el mismo
     * flujo de Compras (código OC, tracking, auditoría).
     */
    public function createOrders(Request $request)
    {
        $request->validate([
            'groups'                     => 'required|array|min:1',
            'groups.*.provider_id'       => 'required|integer',
            'groups.*.items'             => 'required|array|min:1',
            'groups.*.items.*.product_id' => 'required|integer',
            'groups.*.items.*.qty'       => 'required|numeric|min:0.0001',
            'groups.*.items.*.cost'      => 'required|numeric|min:0',
        ]);
        if ($this->tenantId() === null) {
            return response()->json(['message' => 'Empresa no resuelta.'], 422);
        }

        $notes = $request->input('notes');
        $advanced = $this->advanced();
        $created = [];
        $failed = [];

        foreach ($request->input('groups', []) as $group) {
            $providerId = (int) ($group['provider_id'] ?? 0);
            $check = DB::table('providers')->where('id', $providerId);
            $this->applyTenant($check, 'providers');
            if (! $check->exists()) {
                $failed[] = ['provider_id' => $providerId, 'message' => 'Proveedor no encontrado en esta empresa.'];
                continue;
            }

            // Los productos también tienen que ser del tenant: un id ajeno no
            // entra a la orden (se reporta, no se ignora en silencio).
            $items = [];
            $total = 0.0;
            foreach ($group['items'] as $it) {
                $pid = (int) $it['product_id'];
                $pq = DB::table('products')->where('id', $pid);
                $this->applyTenant($pq, 'products');
                if (! $pq->exists()) {
                    $failed[] = ['provider_id' => $providerId, 'product_id' => $pid, 'message' => 'Producto no encontrado en esta empresa.'];
                    continue;
                }
                $qty = (float) $it['qty'];
                $cost = (float) $it['cost'];
                $total += $qty * $cost;
                $items[] = ['product_id' => $pid, 'qty' => $qty, 'cost' => $cost];
            }
            if (! count($items)) { continue; }

            $payload = [
                'provider_id'    => $providerId,
                'items'          => $items,
                'total'          => round($total, 2),
                'status'         => 'draft',
                'notes'          => $group['notes'] ?? $notes,
                'payment_terms'  => $group['payment_terms'] ?? null,
            ];
            if (isset($group['lead_time_days']) && is_numeric($group['lead_time_days'])) {
                $payload['lead_time_days'] = (int) $group['lead_time_days'];
            }

            $response = $advanced->createQuickOrder($this->subRequest($request, '/api/purchases/orders', $payload));
            $data = method_exists($response, 'getData') ? $response->getData(true) : null;
            if ($response->getStatusCode() >= 400) {
                $failed[] = ['provider_id' => $providerId, 'message' => $data['message'] ?? 'No se pudo crear la orden.'];
                continue;
            }
            // FIX multi-tenant: createQuickOrder() inserta con DB::table() y no
            // pone company_id, así que la fila cae en el DEFAULT de la columna
            // (company 1) y la orden queda en la empresa equivocada. Detectado
            // en el E2E del pod (boticaandes = empresa 7 → orden en la 1). Se
            // corrige acá, sin tocar el controlador ajeno.
            $orderId = $data['id'] ?? null;
            if ($orderId) { $this->stampCompany((int) $orderId); }

            $created[] = [
                'provider_id' => $providerId,
                'order'       => $data,
                'items'       => count($items),
                'total'       => round($total, 2),
            ];
        }

        if (! count($created)) {
            return response()->json([
                'message' => 'No se pudo crear ninguna orden.',
                'failed'  => $failed,
            ], 422);
        }

        return response()->json([
            'orders' => $created,
            'failed' => $failed,
            'count'  => count($created),
        ], 201);
    }

    /* ══════════════════════════════════════════════════════════════════════
     * 98 · COTIZACIONES COMO DOCUMENTO
     * ═════════════════════════════════════════════════════════════════════*/

    private function quotesInstalled()
    {
        return Schema::hasTable('supplier_quotes') && Schema::hasTable('supplier_quote_items');
    }

    private function nextQuoteCode()
    {
        $q = DB::table('supplier_quotes')->where('code', 'like', 'COT-%');
        $this->applyTenant($q, 'supplier_quotes');
        $max = 0;
        foreach ($q->pluck('code') as $code) {
            $num = (int) preg_replace('/\D+/', '', (string) $code);
            if ($num > $max) { $max = $num; }
        }
        return 'COT-' . str_pad((string) ($max + 1), 6, '0', STR_PAD_LEFT);
    }

    /** Estado vivo de la cabecera: vencida cuando pasó su vigencia. */
    private function decorateQuote($row)
    {
        $row->items_count = (int) ($row->items_count ?? 0);
        $expired = $row->valid_until ? (strtotime($row->valid_until) < strtotime(date('Y-m-d'))) : false;
        if ($row->status === 'anulada') {
            $row->state = 'anulada';
        } else {
            $row->state = $expired ? 'vencida' : 'vigente';
        }
        $row->days_old = $row->quoted_at ? (int) floor((time() - strtotime($row->quoted_at)) / 86400) : null;
        return $row;
    }

    /** Cabeceras de cotización de un conjunto de proveedores (para el reparto). */
    private function quoteHeadersFor(array $providerIds)
    {
        if (! $this->quotesInstalled() || ! count($providerIds)) { return collect(); }
        $q = DB::table('supplier_quotes')
            ->leftJoin('providers', 'providers.id', '=', 'supplier_quotes.provider_id')
            ->select('supplier_quotes.*', 'providers.name as provider')
            ->whereIn('supplier_quotes.provider_id', $providerIds)
            ->where('supplier_quotes.status', '<>', 'anulada')
            ->orderByDesc('supplier_quotes.quoted_at')
            ->orderByDesc('supplier_quotes.id')
            ->limit(30);
        $this->applyTenant($q, 'supplier_quotes');
        return $q->get()->map(fn ($r) => $this->decorateQuote($r))->values();
    }

    /**
     * GET /purchases/quotes — el historial que hoy no existe.
     *
     * `supplier_price_lists` guarda el precio VIGENTE y se sobrescribe. Estas
     * cabeceras son el documento: «la cotización del 20 ago, 74 productos».
     */
    public function quotesIndex(Request $request)
    {
        if (! $this->quotesInstalled()) {
            return response()->json([
                'quotes' => [],
                'installed' => false,
                'message' => 'Falta la migración de cotizaciones (supplier_quotes).',
            ]);
        }
        $limit = max(1, min(100, (int) $request->input('limit', 40)));
        $q = DB::table('supplier_quotes')
            ->leftJoin('providers', 'providers.id', '=', 'supplier_quotes.provider_id')
            ->select('supplier_quotes.*', 'providers.name as provider', 'providers.ruc as provider_ruc')
            ->orderByDesc('supplier_quotes.quoted_at')
            ->orderByDesc('supplier_quotes.id')
            ->limit($limit);
        $this->applyTenant($q, 'supplier_quotes');
        if ($request->filled('provider_id')) { $q->where('supplier_quotes.provider_id', (int) $request->input('provider_id')); }
        if ($request->filled('status')) { $q->where('supplier_quotes.status', $request->input('status')); }

        return response()->json([
            'installed' => true,
            'quotes'    => $q->get()->map(fn ($r) => $this->decorateQuote($r))->values(),
            'providers' => $this->providersForBasket(),
        ]);
    }

    /**
     * GET /purchases/quotes/{id} — cabecera + líneas congeladas.
     */
    public function quotesShow(Request $request, $id)
    {
        if (! $this->quotesInstalled()) {
            return response()->json(['message' => 'Falta la migración de cotizaciones (supplier_quotes).'], 422);
        }
        $q = DB::table('supplier_quotes')
            ->leftJoin('providers', 'providers.id', '=', 'supplier_quotes.provider_id')
            ->select('supplier_quotes.*', 'providers.name as provider', 'providers.ruc as provider_ruc')
            ->where('supplier_quotes.id', (int) $id);
        $this->applyTenant($q, 'supplier_quotes');
        $quote = $q->first();
        if (! $quote) { return response()->json(['message' => 'Cotización no encontrada.'], 404); }

        $iq = DB::table('supplier_quote_items')
            ->leftJoin('products', 'products.id', '=', 'supplier_quote_items.product_id')
            ->select('supplier_quote_items.*', 'products.name as product', 'products.barcode')
            ->where('supplier_quote_items.quote_id', (int) $id)
            ->orderBy('supplier_quote_items.id');

        return response()->json([
            'quote' => $this->decorateQuote($quote),
            'items' => $iq->get(),
        ]);
    }

    /**
     * POST /purchases/quotes — anotar lo que ofreció un proveedor.
     *
     * Body: { provider_id, quoted_at, valid_days, reference, notes,
     *         items: [{ product_id, price, bonus_buy_qty, bonus_free_qty,
     *                   min_qty, lead_time_days, supplier_sku }] }
     *
     * Hace DOS cosas y por eso vale la pena:
     *   1. Guarda el DOCUMENTO (cabecera + líneas): historial que hoy se pierde.
     *   2. Deja el precio vigente en `supplier_price_lists` delegando en
     *      PurchaseAdvancedController::storeComparisonQuote() — sin duplicar la
     *      fórmula del costo efectivo ni las validaciones de tenant.
     */
    public function quotesStore(Request $request)
    {
        if (! $this->quotesInstalled()) {
            return response()->json(['message' => 'Falta la migración de cotizaciones (supplier_quotes).'], 422);
        }
        $request->validate([
            'provider_id'            => 'required|integer',
            'quoted_at'              => 'nullable|date',
            'valid_days'             => 'nullable|integer|min:1|max:365',
            'reference'              => 'nullable|string|max:120',
            'notes'                  => 'nullable|string|max:2000',
            'items'                  => 'required|array|min:1',
            'items.*.product_id'     => 'required|integer',
            'items.*.price'          => 'required|numeric|min:0.0001',
            'items.*.bonus_buy_qty'  => 'nullable|numeric|min:0',
            'items.*.bonus_free_qty' => 'nullable|numeric|min:0',
            'items.*.min_qty'        => 'nullable|numeric|min:0',
            'items.*.lead_time_days' => 'nullable|integer|min:0',
        ]);
        $companyId = $this->tenantId();
        if ($companyId === null) {
            return response()->json(['message' => 'Empresa no resuelta.'], 422);
        }

        $providerId = (int) $request->input('provider_id');
        $pq = DB::table('providers')->where('id', $providerId);
        $this->applyTenant($pq, 'providers');
        $provider = $pq->first();
        if (! $provider) { return response()->json(['message' => 'Proveedor no encontrado en esta empresa.'], 404); }

        $quotedAt = $request->input('quoted_at') ?: date('Y-m-d');
        $validDays = (int) ($request->input('valid_days') ?: 30);
        $advanced = $this->advanced();
        $user = $request->user();

        return DB::transaction(function () use ($request, $providerId, $quotedAt, $validDays, $companyId, $advanced, $user) {
            $header = [
                'provider_id' => $providerId,
                'code'        => $this->nextQuoteCode(),
                'quoted_at'   => $quotedAt,
                'valid_days'  => $validDays,
                'valid_until' => date('Y-m-d', strtotime($quotedAt . ' +' . $validDays . ' days')),
                'status'      => 'vigente',
                'source'      => $request->input('source', 'manual'),
                'reference'   => $request->input('reference'),
                'notes'       => $request->input('notes'),
                'items_count' => 0,
                'user_id'     => $user ? $user->id : null,
                'user_name'   => $user ? $user->name : null,
                'created_at'  => now(),
                'updated_at'  => now(),
            ];
            $this->addIfColumn($header, 'supplier_quotes', 'company_id', $companyId);
            $quoteId = DB::table('supplier_quotes')->insertGetId($header);

            $saved = 0;
            $rejected = [];
            foreach ($request->input('items', []) as $it) {
                $payload = [
                    'provider_id'    => $providerId,
                    'product_id'     => (int) $it['product_id'],
                    'price'          => (float) $it['price'],
                    'bonus_buy_qty'  => (float) ($it['bonus_buy_qty'] ?? 0),
                    'bonus_free_qty' => (float) ($it['bonus_free_qty'] ?? 0),
                    'min_qty'        => (float) ($it['min_qty'] ?? 1),
                    'lead_time_days' => (int) ($it['lead_time_days'] ?? ($provider->delivery_days ?? 3)),
                    'quoted_at'      => $quotedAt,
                    'supplier_sku'   => $it['supplier_sku'] ?? null,
                ];

                // El upsert del precio vigente y el costo efectivo los hace el
                // controlador que YA tiene la fórmula. Cero duplicación.
                try {
                    $resp = $advanced->storeComparisonQuote($this->subRequest($request, '/api/purchases/price-comparison/quote', $payload));
                } catch (ValidationException $e) {
                    $rejected[] = ['product_id' => $payload['product_id'], 'message' => implode(' ', array_merge(...array_values($e->errors())))];
                    continue;
                }
                $data = $resp->getData(true);
                if ($resp->getStatusCode() >= 400) {
                    $rejected[] = ['product_id' => $payload['product_id'], 'message' => $data['message'] ?? 'Rechazado.'];
                    continue;
                }
                $priceRow = $data['quote'] ?? [];

                $line = [
                    'quote_id'            => $quoteId,
                    'product_id'          => $payload['product_id'],
                    'supplier_sku'        => $payload['supplier_sku'],
                    'price'               => $payload['price'],
                    'bonus_buy_qty'       => (float) ($priceRow['bonus_buy_qty'] ?? $payload['bonus_buy_qty']),
                    'bonus_free_qty'      => (float) ($priceRow['bonus_free_qty'] ?? $payload['bonus_free_qty']),
                    // Viene calculado por effectivePurchaseCost(), no acá.
                    'effective_unit_cost' => (float) ($priceRow['effective_unit_cost'] ?? 0),
                    'min_qty'             => $payload['min_qty'],
                    'lead_time_days'      => $payload['lead_time_days'],
                    'notes'               => $it['notes'] ?? null,
                    'created_at'          => now(),
                    'updated_at'          => now(),
                ];
                $this->addIfColumn($line, 'supplier_quote_items', 'company_id', $companyId);
                DB::table('supplier_quote_items')->insert($line);

                // Traza: de qué documento salió el precio vigente.
                if (! empty($priceRow['id']) && Schema::hasColumn('supplier_price_lists', 'quote_id')) {
                    DB::table('supplier_price_lists')->where('id', $priceRow['id'])->update(['quote_id' => $quoteId]);
                }
                $saved++;
            }

            if ($saved === 0) {
                // Una cabecera sin líneas no es una cotización: se deshace.
                DB::table('supplier_quotes')->where('id', $quoteId)->delete();
                return response()->json([
                    'message'  => 'Ninguna línea pudo guardarse.',
                    'rejected' => $rejected,
                ], 422);
            }

            DB::table('supplier_quotes')->where('id', $quoteId)->update([
                'items_count' => $saved,
                'updated_at'  => now(),
            ]);

            $fresh = DB::table('supplier_quotes')->where('id', $quoteId)->first();
            return response()->json([
                'quote'    => $this->decorateQuote($fresh),
                'saved'    => $saved,
                'rejected' => $rejected,
            ], 201);
        });
    }
}
