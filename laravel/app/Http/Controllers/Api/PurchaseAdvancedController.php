<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\AislamientoEmpresa;
use App\Support\BelongsToBranch;
use App\Support\ProductoVigente;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

class PurchaseAdvancedController extends Controller
{
    use BelongsToBranch;
    private function tableExists($table) { return Schema::hasTable($table); }
    private function applyTenant($q, $table)
    {
        if (! Schema::hasColumn($table, 'company_id')) {
            return;
        }
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id)) {
            $q->where("$table.company_id", $tenant->id);
        } else {
            $q->whereRaw('1 = 0');
        }
    }
    /** `supplier_bills` no tiene company_id: es de la empresa de su orden de compra. */
    private function scopeBills($q)
    {
        return AislamientoEmpresa::porPadre($q, 'supplier_bills.purchase_order_id', 'purchase_orders');
    }
    /** `purchase_rfqs` no tiene company_id: es de la empresa de su proveedor. */
    private function scopeRfqs($q)
    {
        return AislamientoEmpresa::porPadre($q, 'purchase_rfqs.provider_id', 'providers');
    }
    private function nextCode($prefix, $table, $column = 'code') { return $prefix . '-' . date('Ymd-His') . '-' . substr((string) microtime(true), -4); }
    private function nextOrderCode($prefix = 'OC')
    {
        $codes = DB::table('purchase_orders')
            ->where('code', 'like', $prefix . '-%')
            ->pluck('code');
        $max = 0;
        foreach ($codes as $code) {
            $parts = explode('-', (string) $code);
            $suffix = preg_replace('/\D+/', '', end($parts) ?: '');
            $num = (int) $suffix;
            if ($num > $max) { $max = $num; }
        }
        return $prefix . '-' . str_pad((string) ($max + 1), 6, '0', STR_PAD_LEFT);
    }
    private function userName(Request $request) { return $request->user() ? $request->user()->name : 'Sistema'; }
    private function userId(Request $request) { return $request->user() ? $request->user()->id : null; }


    private function effectivePurchaseCost($price, $buyQty = 0, $freeQty = 0)
    {
        $price = (float) $price;
        $buyQty = (float) $buyQty;
        $freeQty = (float) $freeQty;
        if ($buyQty <= 0) { return $price; }
        $totalQty = $buyQty + max(0, $freeQty);
        if ($totalQty <= 0) { return $price; }
        return round(($price * $buyQty) / $totalQty, 4);
    }

    private function addIfColumn(array &$data, $table, $column, $value)
    {
        if (Schema::hasColumn($table, $column)) { $data[$column] = $value; }
    }

    /** Id de la compañía activa (null si el tenant no está resuelto). */
    private function tenantId()
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        return ($tenant && isset($tenant->id)) ? $tenant->id : null;
    }

    /** La orden de compra, SÓLO si es de la empresa activa. Null si es ajena. */
    private function ownedOrder($id)
    {
        $q = DB::table('purchase_orders')->where('id', $id);
        $this->applyTenant($q, 'purchase_orders');
        return $q->first();
    }

    /**
     * Fecha de la cotización: el proveedor la pasó el día `valid_from`; si no
     * se registró, cae a la última escritura de la fila. NUNCA se inventa.
     */
    private function quotedAt($row)
    {
        foreach (['valid_from', 'updated_at', 'created_at'] as $col) {
            $value = $row->{$col} ?? null;
            if ($value) { return (string) $value; }
        }
        return null;
    }

    private function bestSupplierOffers($productId = null, $limit = 80)
    {
        if (! $this->tableExists('supplier_price_lists')) { return collect(); }
        $q = DB::table('supplier_price_lists')
            ->leftJoin('providers','providers.id','=','supplier_price_lists.provider_id')
            ->leftJoin('products','products.id','=','supplier_price_lists.product_id')
            ->select(
                'supplier_price_lists.*',
                'providers.name as provider', 'providers.ruc as provider_ruc', 'providers.payment_terms as provider_payment_terms', 'providers.delivery_days as provider_delivery_days',
                'providers.quality_score', 'providers.on_time_rate', 'products.name as product', 'products.stock', 'products.min_stock', 'products.cost'
            )
            ->where(function ($w) { $w->whereNull('supplier_price_lists.status')->orWhereIn('supplier_price_lists.status', ['vigente','activo','active']); })
            ->orderByRaw('COALESCE(NULLIF(supplier_price_lists.effective_unit_cost,0), supplier_price_lists.price) asc')
            ->orderBy('supplier_price_lists.lead_time_days')
            ->limit($limit);
        // FIX multi-tenant: esta lectura no filtraba por compañía y una
        // instancia con varias empresas veía los precios de las otras.
        $this->applyTenant($q, 'supplier_price_lists');
        if ($productId) { $q->where('supplier_price_lists.product_id', (int) $productId); }
        return $q->get()->map(function ($row) {
            $buy = (float) ($row->bonus_buy_qty ?? 0);
            $free = (float) ($row->bonus_free_qty ?? 0);
            $eff = (float) ($row->effective_unit_cost ?? 0);
            if ($eff <= 0) { $eff = $this->effectivePurchaseCost($row->price ?? 0, $buy, $free); }
            $row->effective_unit_cost = $eff;
            $row->quoted_at = $this->quotedAt($row);
            $row->bonus_label = ($buy > 0 && $free > 0) ? (rtrim(rtrim(number_format($buy, 2, '.', ''), '0'), '.') . '+' . rtrim(rtrim(number_format($free, 2, '.', ''), '0'), '.')) : 'Sin bonificación';
            $row->decision_hint = 'Costo real S/ ' . number_format($eff, 2) . ' · entrega ' . (int)($row->lead_time_days ?? $row->provider_delivery_days ?? 0) . ' días';
            return $row;
        });
    }

    private function buildBuyerWorkbench()
    {
        $hasLots = Schema::hasTable('product_lots');
        $stockExpr = $hasLots ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(products.stock, 0)';
        $low = DB::table('products')
            ->leftJoin('providers','providers.id','=','products.provider_id')
            ->when($hasLots, function ($q) {
                $q->leftJoin(DB::raw("(
                    SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                    FROM product_lots
                    WHERE quality_status IS NULL OR quality_status = 'aprobado'
                    GROUP BY product_id
                ) AS ls"), 'ls.product_id', '=', 'products.id');
            })
            ->selectRaw("products.*, providers.name as preferred_provider, {$stockExpr} as lots_stock")
            ->whereRaw(ProductoVigente::sql('products'))   // dados de baja no se reponen
            ->whereRaw("{$stockExpr} <= COALESCE(products.min_stock, 0)")
            ->when(true, function ($q) { $this->applyTenant($q, 'products'); })   // sin esto sugería reponer productos de OTRA empresa
            ->orderByRaw("{$stockExpr}")
            ->limit(30)
            ->get()->map(function ($row) {
                if (property_exists($row, 'lots_stock')) {
                    $row->stock = (float) $row->lots_stock;
                }
                return $row;
            });

        $suggestions = $low->map(function ($product) {
            $offers = $this->bestSupplierOffers($product->id, 5)->values();
            $need = max(1, (int)($product->min_stock ?? 0) * 2 - (int)($product->stock ?? 0));
            return [
                'product_id' => $product->id,
                'product' => $product->name,
                'stock' => (float) ($product->stock ?? 0),
                'min_stock' => (float) ($product->min_stock ?? 0),
                'suggested_qty' => $need,
                'preferred_provider' => $product->preferred_provider,
                'best_offer' => $offers->first(),
                'offers' => $offers,
            ];
        })->values();

        $pendingOrdersQ = DB::table('purchase_orders');
        if ($this->tableExists('purchase_orders')) { $this->applyTenant($pendingOrdersQ, 'purchase_orders'); }
        $pendingOrders = $this->tableExists('purchase_orders') ? $pendingOrdersQ->whereIn('status', ['pending_approval','approved','partially_received','triple_observed'])->count() : 0;
        $pendingBills = $this->tableExists('supplier_bills') ? $this->scopeBills(DB::table('supplier_bills'))->whereIn('payment_status', ['pendiente','partial','parcial'])->count() : 0;
        $openRfqs = $this->tableExists('purchase_rfqs') ? $this->scopeRfqs(DB::table('purchase_rfqs'))->whereIn('status', ['draft','sent','answered','borrador','enviada','respondida'])->count() : 0;

        return [
            'title' => 'Compras guiadas para farmacia',
            'simple_flow' => [
                ['step' => 1, 'title' => 'Registrar proveedor', 'help' => 'Guarda RUC, contacto, forma de pago y días de entrega.'],
                ['step' => 2, 'title' => 'Comparar precios', 'help' => 'Registra tarifa por proveedor y bonificaciones como 10+2.'],
                ['step' => 3, 'title' => 'Solicitar cotización', 'help' => 'Crea RFQ para pedir precio a uno o varios proveedores.'],
                ['step' => 4, 'title' => 'Aprobar orden de compra', 'help' => 'La OC formaliza lo que vas a comprar.'],
                ['step' => 5, 'title' => 'Recibir mercadería', 'help' => 'Ingresa lote, vencimiento, calidad y ubicación de destino.'],
                ['step' => 6, 'title' => 'Validar factura', 'help' => 'Compara OC vs recepción vs factura antes de pagar.'],
            ],
            'pending' => [
                'low_stock_count' => $low->count(),
                'open_rfqs' => $openRfqs,
                'pending_orders' => $pendingOrders,
                'pending_supplier_bills' => $pendingBills,
            ],
            'suggestions' => $suggestions,
            'glossary' => [
                ['term' => 'RFQ / Solicitud de cotización', 'meaning' => 'Borrador para pedir precio al proveedor. Todavía no compromete compra.'],
                ['term' => 'OC / Orden de compra', 'meaning' => 'Documento aprobado que confirma la compra al proveedor.'],
                ['term' => 'Bonificación 10+2', 'meaning' => 'Pagas 10 unidades y recibes 12. El costo real se prorratea entre todas.'],
                ['term' => 'Recepción', 'meaning' => 'Ingreso físico al almacén. En farmacia siempre exige lote y vencimiento.'],
                ['term' => '3 vías', 'meaning' => 'Validar lo pedido, lo recibido y lo facturado antes de pagar.'],
            ],
        ];
    }

    private function audit(Request $request, $entityType, $entityId, $event, array $payload = [])
    {
        if (! $this->tableExists('purchase_audit_events')) { return; }
        DB::table('purchase_audit_events')->insert([
            'entity_type' => $entityType,
            'entity_id' => $entityId,
            'event' => $event,
            'user_id' => $this->userId($request),
            'user_name' => $this->userName($request),
            'ip_address' => $request->ip(),
            'user_agent' => substr((string) $request->userAgent(), 0, 2000),
            'payload_json' => json_encode($payload),
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }


    private function pushPurchaseTracking(Request $request, $poId, $code, $title, $status = null, $notes = null, array $payload = [])
    {
        if (! $this->tableExists('purchase_order_tracking_events') || ! $poId) { return; }
        $eventAt = now();
        DB::table('purchase_order_tracking_events')->insert([
            'purchase_order_id' => $poId,
            'code' => $code,
            'title' => $title,
            'status' => $status,
            'location' => $payload['location'] ?? null,
            'responsible' => $payload['responsible'] ?? $this->userName($request),
            'notes' => $notes,
            'event_at' => $payload['event_at'] ?? $eventAt,
            'payload_json' => json_encode($payload),
            'created_at' => now(),
            'updated_at' => now(),
        ]);
        $data = ['updated_at' => now()];
        if (Schema::hasColumn('purchase_orders', 'tracking_status')) { $data['tracking_status'] = $status ?: $code; }
        if (Schema::hasColumn('purchase_orders', 'last_tracking_event_at')) { $data['last_tracking_event_at'] = $eventAt; }
        if (Schema::hasColumn('purchase_orders', 'expected_delivery_date') && isset($payload['expected_delivery_date'])) { $data['expected_delivery_date'] = $payload['expected_delivery_date']; }
        $documentStatuses = ['pending_approval','approved','partially_received','received','invoiced','paid','cancelled','closed','triple_observed'];
        if ($status && in_array($status, $documentStatuses)) { $data['status'] = $status; }
        DB::table('purchase_orders')->where('id', $poId)->update($data);
    }

    private function purchaseTrackingSteps($po, $events)
    {
        $events = collect($events ?: []);
        $status = $po ? (string) ($po->status ?? '') : '';
        $tracking = $po ? (string) ($po->tracking_status ?? '') : '';
        $received = $po ? (float) ($po->received_total ?? 0) : 0;
        $pending = $po ? (float) ($po->pending_total ?? 0) : 0;
        $hasCode = function ($codes) use ($events) { return $events->whereIn('code', (array) $codes)->count() > 0; };
        $eventDate = function ($codes) use ($events) {
            $row = $events->whereIn('code', (array) $codes)->sortByDesc('event_at')->first();
            return $row ? ($row->event_at ?: $row->created_at) : null;
        };
        $isReceived = in_array($status, ['received','invoiced','paid','closed']) || $received > 0;
        return [
            ['code'=>'rfq', 'title'=>'RFQ / Solicitud de cotización', 'done'=>!!($po && ($po->rfq_id || $hasCode(['rfq_created','created_from_rfq']))), 'date'=>$eventDate(['rfq_created','created_from_rfq'])],
            ['code'=>'po_created', 'title'=>'Orden de compra creada', 'done'=>!!$po, 'date'=>$po->created_at ?? null],
            ['code'=>'approved', 'title'=>'OC aprobada', 'done'=>in_array($status, ['approved','partially_received','received','invoiced','paid','closed']) || $hasCode('approved'), 'date'=>$po->approved_at ?? $eventDate('approved')],
            ['code'=>'supplier_confirmed', 'title'=>'Confirmación del proveedor', 'done'=>$hasCode(['supplier_confirmed','in_transit']) || in_array($tracking, ['supplier_confirmed','in_transit','received','partially_received']), 'date'=>$eventDate(['supplier_confirmed','in_transit'])],
            ['code'=>'in_transit', 'title'=>'En tránsito a la tienda', 'done'=>$hasCode('in_transit') || in_array($tracking, ['in_transit','received','partially_received']), 'date'=>$eventDate('in_transit')],
            ['code'=>'received', 'title'=>$pending > 0 && $received > 0 ? 'Recepción parcial' : 'Recepción total', 'done'=>$isReceived, 'date'=>$eventDate(['received_partial','received_total','receipt_created'])],
            ['code'=>'quality', 'title'=>'Control de calidad / lote / vencimiento', 'done'=>$hasCode('quality_checked') || $isReceived, 'date'=>$eventDate('quality_checked')],
            ['code'=>'supplier_bill', 'title'=>'Factura proveedor / triple verificación', 'done'=>in_array($status, ['invoiced','paid','closed','triple_observed']) || $hasCode('supplier_bill'), 'date'=>$eventDate('supplier_bill')],
            ['code'=>'paid', 'title'=>'Pago proveedor', 'done'=>in_array($status, ['paid','closed']) || $hasCode('paid'), 'date'=>$eventDate('paid')],
        ];
    }

    private function productRows()
    {
        // FIX: esta era la única query de dashboard() sin applyTenant() —
        // devolvía productos de TODAS las compañías (o quedaba en un estado
        // inconsistente según el tenant resuelto), rompiendo en silencio el
        // buscador de productos del modal de Orden de Compra. También le
        // faltaban columnas que purchaseSearchText() (frontend) sí busca
        // (digemid_code, sanitary_registry) — sin ellas, buscar por código
        // DIGEMID o registro sanitario nunca encontraba nada aunque el
        // producto existiera.
        $q = DB::table('products');
        $this->applyTenant($q, 'products');
        ProductoVigente::aplicar($q, 'products');   // dados de baja fuera del modal de OC

        $select = ['id','name','barcode','chemical_compound','active','stock','min_stock','cost','price','provider_id','cold_chain','prescription_required'];
        foreach (['digemid_code','sanitary_registry','generic_name','manufacturer','therapeutic_group'] as $col) {
            if (Schema::hasColumn('products', $col)) {
                $select[] = $col;
            }
        }

        return $q->select($select)->orderBy('name')->get();
    }

    private function orderStatusFromTotals($poId)
    {
        $ordered = (float) DB::table('purchase_order_items')->where('purchase_order_id', $poId)->sum('qty');
        $received = (float) DB::table('purchase_receipt_items')
            ->join('purchase_receipts', 'purchase_receipts.id', '=', 'purchase_receipt_items.receipt_id')
            ->where('purchase_receipts.purchase_order_id', $poId)
            ->sum('purchase_receipt_items.accepted_qty');
        if ($ordered <= 0) { return ['status' => 'approved', 'received_total' => 0, 'pending_total' => 0]; }
        if ($received <= 0) { return ['status' => 'approved', 'received_total' => $received, 'pending_total' => $ordered]; }
        if ($received + 0.0001 >= $ordered) { return ['status' => 'received', 'received_total' => $received, 'pending_total' => 0]; }
        return ['status' => 'partially_received', 'received_total' => $received, 'pending_total' => max(0, $ordered - $received)];
    }

    private function applyPurchaseFilters($query, Request $request, $dateColumn = 'created_at')
    {
        if ($request->filled('provider_id')) { $query->where('providers.id', (int) $request->input('provider_id')); }
        if ($request->filled('status')) { $query->where('purchase_orders.status', $request->input('status')); }
        if ($request->filled('date_from')) { $query->whereDate($dateColumn, '>=', $request->input('date_from')); }
        if ($request->filled('date_to')) { $query->whereDate($dateColumn, '<=', $request->input('date_to')); }
        if ($request->filled('search')) {
            $term = '%' . strtolower($request->input('search')) . '%';
            $query->where(function ($q) use ($term) {
                $q->whereRaw('LOWER(COALESCE(providers.name, \'\')) like ?', [$term])
                  ->orWhereRaw('LOWER(COALESCE(purchase_orders.code, \'\')) like ?', [$term]);
            });
        }
        return $query;
    }

    private function purchaseOrdersQuery(Request $request = null)
    {
        $query = DB::table('purchase_orders')
            ->leftJoin('providers', 'providers.id', '=', 'purchase_orders.provider_id')
            ->select('purchase_orders.*', 'providers.name as supplier', 'providers.name as provider_name', 'providers.ruc as provider_ruc')
            ->orderByDesc('purchase_orders.id');
        if ($request) { $this->applyPurchaseFilters($query, $request, 'purchase_orders.date'); }
        // Aislamiento por empresa EN EL ORIGEN. Sin esto el listado de compras,
        // showOrder(), showReceipt() y orderPdf() servían las órdenes de TODAS
        // las empresas de la base: en `pjg_micro_postgres` conviven 20 boticas.
        // `purchase_orders.company_id` está poblado al 100 % en las cuatro bases
        // de producción (medido el 11/09/2026), así que no se pierde ni una fila.
        $this->applyTenant($query, 'purchase_orders');
        return $query;
    }

    private function hydratePurchaseOrders(Request $request = null, $limit = 200)
    {
        $orders = $this->purchaseOrdersQuery($request)->limit($limit)->get();
        $ids = $orders->pluck('id')->all() ?: [0];
        $items = DB::table('purchase_order_items')
            ->leftJoin('products', 'products.id', '=', 'purchase_order_items.product_id')
            ->select('purchase_order_items.*', 'products.name as product')
            ->whereIn('purchase_order_id', $ids)
            ->get()->groupBy('purchase_order_id');
        $events = $this->tableExists('purchase_audit_events') ? DB::table('purchase_audit_events')->where('entity_type','purchase_order')->whereIn('entity_id',$ids)->orderBy('id')->get()->groupBy('entity_id') : collect();
        $attachments = $this->tableExists('purchase_document_attachments') ? DB::table('purchase_document_attachments')->where('entity_type','purchase_order')->whereIn('entity_id',$ids)->orderByDesc('id')->get()->groupBy('entity_id') : collect();
        $tracking = $this->tableExists('purchase_order_tracking_events') ? DB::table('purchase_order_tracking_events')->whereIn('purchase_order_id',$ids)->orderBy('event_at')->orderBy('id')->get()->groupBy('purchase_order_id') : collect();
        return $orders->map(function ($po) use ($items, $events, $attachments, $tracking) {
            $po->items = array_values(($items[$po->id] ?? collect())->toArray());
            $po->events = array_values(($events[$po->id] ?? collect())->toArray());
            $po->tracking_events = array_values(($tracking[$po->id] ?? collect())->toArray());
            $po->tracking_steps = $this->purchaseTrackingSteps($po, $po->tracking_events);
            $po->attachments = array_values(($attachments[$po->id] ?? collect())->toArray());
            $po->poNumber = $po->code ?: ('PO-' . str_pad($po->id, 6, '0', STR_PAD_LEFT));
            return $po;
        })->values();
    }

    private function hydrateRfqs(Request $request = null, $limit = 200)
    {
        if (! $this->tableExists('purchase_rfqs')) { return collect(); }
        $query = DB::table('purchase_rfqs')
            ->leftJoin('providers', 'providers.id', '=', 'purchase_rfqs.provider_id')
            ->select('purchase_rfqs.*', 'providers.name as provider', 'providers.ruc as provider_ruc')
            ->orderByDesc('purchase_rfqs.id');
        if ($request) {
            if ($request->filled('provider_id')) { $query->where('providers.id', (int) $request->input('provider_id')); }
            if ($request->filled('status')) { $query->where('purchase_rfqs.status', $request->input('status')); }
            if ($request->filled('date_from')) { $query->whereDate('purchase_rfqs.created_at', '>=', $request->input('date_from')); }
            if ($request->filled('date_to')) { $query->whereDate('purchase_rfqs.created_at', '<=', $request->input('date_to')); }
            if ($request->filled('search')) { $term = '%' . strtolower($request->input('search')) . '%'; $query->whereRaw('LOWER(COALESCE(purchase_rfqs.code,\'\') || \' \' || COALESCE(purchase_rfqs.title,\'\') || \' \' || COALESCE(providers.name,\'\')) like ?', [$term]); }
        }
        // `purchase_rfqs` no tiene company_id: es de la empresa de su proveedor.
        $this->scopeRfqs($query);
        $rfqs = $query->limit($limit)->get();
        $ids = $rfqs->pluck('id')->all() ?: [0];
        $items = DB::table('purchase_rfq_items')
            ->leftJoin('products', 'products.id', '=', 'purchase_rfq_items.product_id')
            ->select('purchase_rfq_items.*', 'products.name as product')
            ->whereIn('rfq_id', $ids)
            ->get()->groupBy('rfq_id');
        $events = $this->tableExists('purchase_audit_events') ? DB::table('purchase_audit_events')->where('entity_type','rfq')->whereIn('entity_id',$ids)->orderBy('id')->get()->groupBy('entity_id') : collect();
        return $rfqs->map(function ($rfq) use ($items, $events) { $rfq->items = array_values(($items[$rfq->id] ?? collect())->toArray()); $rfq->events = array_values(($events[$rfq->id] ?? collect())->toArray()); return $rfq; })->values();
    }

    private function hydrateReceipts(Request $request = null, $limit = 200)
    {
        if (! $this->tableExists('purchase_receipts')) { return collect(); }
        $query = DB::table('purchase_receipts')
            ->leftJoin('purchase_orders', 'purchase_orders.id', '=', 'purchase_receipts.purchase_order_id')
            ->leftJoin('providers', 'providers.id', '=', 'purchase_orders.provider_id')
            ->select('purchase_receipts.*', 'purchase_orders.code as po_code', 'providers.name as supplier')
            ->orderByDesc('purchase_receipts.id');
        if ($request) {
            if ($request->filled('provider_id')) { $query->where('providers.id', (int) $request->input('provider_id')); }
            if ($request->filled('status')) { $query->where('purchase_receipts.status', $request->input('status')); }
            if ($request->filled('date_from')) { $query->whereDate('purchase_receipts.received_at', '>=', $request->input('date_from')); }
            if ($request->filled('date_to')) { $query->whereDate('purchase_receipts.received_at', '<=', $request->input('date_to')); }
        }
        // Aislamiento por empresa. `purchase_receipts.company_id` tiene filas
        // heredadas en NULL (5 de 13 en micro, medido el 11/09/2026), y todas
        // ellas sí tienen `purchase_order_id`: filtrar sólo por la columna
        // propia las haría desaparecer en silencio. Se acepta la recepción si
        // es de esta empresa por su columna O por la de su orden — permisivo
        // con el dato viejo, cerrado con el ajeno.
        $tid = $this->tenantId();
        if (Schema::hasColumn('purchase_receipts', 'company_id')) {
            if ($tid === null) {
                $query->whereRaw('1 = 0');
            } else {
                $query->where(function ($w) use ($tid) {
                    $w->where('purchase_receipts.company_id', $tid)
                      ->orWhere(function ($w2) use ($tid) {
                          $w2->whereNull('purchase_receipts.company_id')
                             ->where('purchase_orders.company_id', $tid);
                      });
                });
            }
        }
        $receipts = $query->limit($limit)->get();
        $ids = $receipts->pluck('id')->all() ?: [0];
        $items = DB::table('purchase_receipt_items')
            ->leftJoin('products', 'products.id', '=', 'purchase_receipt_items.product_id')
            ->select('purchase_receipt_items.*', 'products.name as product')
            ->whereIn('receipt_id', $ids)
            ->get()->groupBy('receipt_id');
        $attachments = $this->tableExists('purchase_document_attachments') ? DB::table('purchase_document_attachments')->where('entity_type','receipt')->whereIn('entity_id',$ids)->orderByDesc('id')->get()->groupBy('entity_id') : collect();
        return $receipts->map(function ($receipt) use ($items, $attachments) { $receipt->items = array_values(($items[$receipt->id] ?? collect())->toArray()); $receipt->attachments = array_values(($attachments[$receipt->id] ?? collect())->toArray()); return $receipt; })->values();
    }

    public function dashboard(Request $request)
    {
        $exportMode = $request->boolean('export', false);
        $perPage = $exportMode
            ? max(1000, min(10000, (int) $request->input('per_page', 10000)))
            : max(10, min(200, (int) $request->input('per_page', 100)));
        $providersQuery = DB::table('providers')->when($request->filled('provider_id'), function ($q) use ($request) { return $q->where('id', (int) $request->input('provider_id')); })->orderBy('name');
        $this->applyTenant($providersQuery, 'providers');
        $providers = $providersQuery->get();
        $pricesQuery = $this->tableExists('supplier_price_lists')
            ? DB::table('supplier_price_lists')->leftJoin('providers','providers.id','=','supplier_price_lists.provider_id')->leftJoin('products','products.id','=','supplier_price_lists.product_id')->select('supplier_price_lists.*','providers.name as provider','products.name as product')->orderByDesc('supplier_price_lists.id')->limit($perPage)
            : null;
        if ($pricesQuery) { $this->applyTenant($pricesQuery, 'supplier_price_lists'); }
        $prices = $pricesQuery ? $pricesQuery->get() : collect();
        $rfqs = $this->hydrateRfqs($request, $perPage);
        $orders = $this->hydratePurchaseOrders($request, $perPage);
        $receipts = $this->hydrateReceipts($request, $perPage);
        // Fuga entre empresas (auditoría 26-09-2026): reglas, facturas de
        // proveedor, licitaciones, calidad, productos bajo mínimo, bitácora,
        // adjuntos, cuentas por pagar y los KPIs iban SIN filtro de empresa.
        // Las tablas con company_id se acotan por su columna; las que no la
        // tienen, por su padre (orden, producto, proveedor, usuario).
        $rules = collect();
        if ($this->tableExists('reordering_rules')) {
            $rulesQ = DB::table('reordering_rules')->leftJoin('products','products.id','=','reordering_rules.product_id')->leftJoin('providers','providers.id','=','reordering_rules.preferred_provider_id')->select('reordering_rules.*','products.name as product','products.stock','products.min_stock','products.cost','providers.name as preferred_provider')->orderBy('products.name')->limit($perPage);
            $this->applyTenant($rulesQ, 'reordering_rules');
            $rules = $rulesQ->get();
        }
        $bills = $this->tableExists('supplier_bills') ? $this->scopeBills(DB::table('supplier_bills')->leftJoin('purchase_orders','purchase_orders.id','=','supplier_bills.purchase_order_id')->leftJoin('providers','providers.id','=','purchase_orders.provider_id')->select('supplier_bills.*','purchase_orders.code as po_code','providers.name as supplier')->orderByDesc('supplier_bills.id')->limit($perPage))->get() : collect();
        $tenders = collect();
        if ($this->tableExists('purchase_tenders')) {
            $tendersQ = DB::table('purchase_tenders')->orderByDesc('id')->limit($perPage);
            $this->applyTenant($tendersQ, 'purchase_tenders');
            $tenders = $tendersQ->get();
        }
        $quality = $this->tableExists('purchase_quality_checks') ? AislamientoEmpresa::porPadre(DB::table('purchase_quality_checks')->leftJoin('products','products.id','=','purchase_quality_checks.product_id')->select('purchase_quality_checks.*','products.name as product'), 'purchase_quality_checks.product_id', 'products')->orderByDesc('purchase_quality_checks.id')->limit($perPage)->get() : collect();
        $hasLots = Schema::hasTable('product_lots');
        $stockExpr = $hasLots ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(products.stock, 0)';
        $lowStockProducts = DB::table('products')
            ->leftJoin('providers','providers.id','=','products.provider_id')
            ->when($hasLots, function ($q) {
                $q->leftJoin(DB::raw("(
                    SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                    FROM product_lots
                    WHERE quality_status IS NULL OR quality_status = 'aprobado'
                    GROUP BY product_id
                ) AS ls"), 'ls.product_id', '=', 'products.id');
            })
            ->selectRaw("products.*, providers.name as preferred_provider, {$stockExpr} as lots_stock")
            ->whereRaw(ProductoVigente::sql('products'))
            ->whereRaw("{$stockExpr} <= COALESCE(products.min_stock, 0)")
            ->when(true, function ($q) { $this->applyTenant($q, 'products'); })
            ->orderByRaw("{$stockExpr}")
            ->limit($perPage)
            ->get()->map(function ($row) {
                if (property_exists($row, 'lots_stock')) {
                    $row->stock = (float) $row->lots_stock;
                }
                return $row;
            });
        $audit = $this->tableExists('purchase_audit_events') ? AislamientoEmpresa::porPadre(DB::table('purchase_audit_events'), 'purchase_audit_events.user_id', 'users')->orderByDesc('id')->limit(60)->get() : collect();
        $attachments = $this->tableExists('purchase_document_attachments') ? AislamientoEmpresa::porPadre(DB::table('purchase_document_attachments'), 'purchase_document_attachments.uploaded_by', 'users')->orderByDesc('id')->limit(60)->get() : collect();
        $ap = collect();
        if ($this->tableExists('accounts_payable')) {
            $apQ = DB::table('accounts_payable')->orderByDesc('id')->limit($perPage);
            $this->applyTenant($apQ, 'accounts_payable');
            $ap = $apQ->get();
        }
        $purchaseTotalQ = DB::table('purchase_orders');
        $this->applyTenant($purchaseTotalQ, 'purchase_orders');
        $purchaseTotal = $purchaseTotalQ->sum('total');
        $avgLeadQ = DB::table('providers');
        $this->applyTenant($avgLeadQ, 'providers');
        $avgLead = (float) $avgLeadQ->avg('delivery_days');
        return response()->json([
            'source' => 'api_postgres_v53',
            'filters' => $request->only(['date_from','date_to','provider_id','status','search','page','per_page']),
            'pagination' => ['per_page' => $perPage, 'strategy' => 'server_limit_v53'],
            'providers' => $providers,
            'products' => $this->productRows(),
            'supplier_prices' => $prices,
            'rfqs' => $rfqs,
            'purchase_orders' => $orders,
            'receipts' => $receipts,
            'quality_checks' => $quality,
            'reordering_rules' => $rules,
            'supplier_bills' => $bills,
            'purchase_tenders' => $tenders,
            'low_stock_products' => $lowStockProducts,
            'audit_events' => $audit,
            'attachments' => $attachments,
            'accounts_payable' => $ap,
            'buyer_workbench' => $this->buildBuyerWorkbench(),
            'supplier_suggestions' => $this->bestSupplierOffers(null, 80),
            'kpis' => ['purchase_total'=>(float)$purchaseTotal,'low_stock_count'=>(int)$lowStockProducts->count(),'rfq_open_count'=>(int)($this->tableExists('purchase_rfqs') ? $this->scopeRfqs(DB::table('purchase_rfqs'))->whereIn('status',['draft','sent','answered','borrador','enviada','respondida'])->count() : 0),'rfq_count'=>(int)$rfqs->count(),'purchase_order_count'=>(int)$orders->count(),'receipt_count'=>(int)$receipts->count(),'supplier_bill_count'=>(int)$bills->count(),'bill_observed_count'=>$this->tableExists('supplier_bills') ? (int)$this->scopeBills(DB::table('supplier_bills'))->whereIn('status',['observed','observada'])->count() : 0,'avg_lead_days'=>round($avgLead ?: 0,1)],
        ]);
    }


    public function buyerWorkbench(Request $request)
    {
        return response()->json($this->buildBuyerWorkbench());
    }

    public function providerRecommendations(Request $request, $productId = null)
    {
        return response()->json([
            'product_id' => $productId ? (int) $productId : null,
            'offers' => $this->bestSupplierOffers($productId, (int) $request->input('limit', 80)),
        ]);
    }

    public function showOrder($id) { $order = $this->hydratePurchaseOrders(null, 500)->firstWhere('id', (int) $id); if (!$order) return response()->json(['message'=>'Orden no encontrada'],404); return response()->json($order); }
    public function showRfq($id) { $rfq = $this->hydrateRfqs(null, 500)->firstWhere('id', (int) $id); if (!$rfq) return response()->json(['message'=>'RFQ no encontrada'],404); return response()->json($rfq); }
    public function showReceipt($id) { $receipt = $this->hydrateReceipts(null, 500)->firstWhere('id', (int) $id); if (!$receipt) return response()->json(['message'=>'Recepción no encontrada'],404); return response()->json($receipt); }

    public function showOrderTracking($id)
    {
        $order = $this->hydratePurchaseOrders(null, 500)->firstWhere('id', (int) $id);
        if (! $order) { return response()->json(['message' => 'Orden no encontrada'], 404); }
        $events = $this->tableExists('purchase_order_tracking_events')
            ? DB::table('purchase_order_tracking_events')->where('purchase_order_id', $id)->orderBy('event_at')->orderBy('id')->get()
            : collect();
        return response()->json([
            'order' => $order,
            'events' => $events,
            'steps' => $this->purchaseTrackingSteps($order, $events),
            'summary' => [
                'status' => $order->status ?? null,
                'tracking_status' => $order->tracking_status ?? null,
                'ordered_qty' => (float) DB::table('purchase_order_items')->where('purchase_order_id', $id)->sum('qty'),
                'received_qty' => (float) ($order->received_total ?? 0),
                'pending_qty' => (float) ($order->pending_total ?? 0),
            ],
        ]);
    }

    public function addOrderTracking(Request $request, $id)
    {
        $po = $this->ownedOrder($id);
        if (! $po) { return response()->json(['message' => 'Orden no encontrada'], 404); }
        $code = $request->input('code', $request->input('status', 'seguimiento'));
        $title = $request->input('title', $this->purchaseTrackingTitle($code));
        $status = $request->input('status', $code);
        $this->pushPurchaseTracking($request, (int) $id, $code, $title, $status, $request->input('notes'), [
            'location' => $request->input('location'),
            'responsible' => $request->input('responsible'),
            'expected_delivery_date' => $request->input('expected_delivery_date'),
            'event_at' => $request->input('event_at') ?: now(),
        ]);
        $this->audit($request, 'purchase_order', $id, 'tracking_event', ['code' => $code, 'status' => $status]);
        return $this->showOrderTracking($id);
    }

    private function purchaseTrackingTitle($code)
    {
        $titles = [
            'supplier_confirmed' => 'Proveedor confirmó la orden',
            'in_transit' => 'Pedido en tránsito a la tienda',
            'customs_hold' => 'Pedido observado / retenido',
            'received_partial' => 'Recepción parcial registrada',
            'received_total' => 'Recepción total registrada',
            'quality_checked' => 'Control de calidad conforme',
            'supplier_bill' => 'Factura proveedor registrada',
            'paid' => 'Pago proveedor registrado',
        ];
        return $titles[$code] ?? 'Evento de seguimiento';
    }

    /* ══════════════════════════════════════════════════════════════════════
     * COMPARADOR DE PRECIOS DE PROVEEDORES
     *
     * Lee las MISMAS cotizaciones de `supplier_price_lists` que usa Compras →
     * «Precios/bonos»; no crea tabla ni catálogo paralelo. El backend entrega
     * las filas crudas + la fecha de cotización; el ORDEN por precio real y el
     * ahorro los calcula el módulo puro del frontend
     * (frontend/src/core/proveedorPrecios.js), que espeja
     * effectivePurchaseCost() de este mismo controlador.
     * ══════════════════════════════════════════════════════════════════════ */

    /** Cotizaciones vigentes de un producto, con datos del proveedor. */
    private function comparisonOffers($productId)
    {
        if (! $this->tableExists('supplier_price_lists') || ! $productId) { return collect(); }
        $q = DB::table('supplier_price_lists')
            ->leftJoin('providers', 'providers.id', '=', 'supplier_price_lists.provider_id')
            ->select(
                'supplier_price_lists.*',
                'providers.name as provider',
                'providers.ruc as provider_ruc',
                'providers.payment_terms as provider_payment_terms',
                'providers.delivery_days as provider_delivery_days',
                'providers.contact_email as provider_email',
                'providers.phone as provider_phone'
            )
            ->where('supplier_price_lists.product_id', (int) $productId)
            ->where(function ($w) { $w->whereNull('supplier_price_lists.status')->orWhereIn('supplier_price_lists.status', ['vigente','activo','active']); })
            ->orderBy('supplier_price_lists.id');
        $this->applyTenant($q, 'supplier_price_lists');

        return $q->get()->map(function ($row) {
            $buy = (float) ($row->bonus_buy_qty ?? 0);
            $free = (float) ($row->bonus_free_qty ?? 0);
            $eff = (float) ($row->effective_unit_cost ?? 0);
            if ($eff <= 0) { $eff = $this->effectivePurchaseCost($row->price ?? 0, $buy, $free); }
            $row->effective_unit_cost = $eff;
            $row->quoted_at = $this->quotedAt($row);
            if (! $row->payment_terms) { $row->payment_terms = $row->provider_payment_terms; }
            if ($row->lead_time_days === null) { $row->lead_time_days = $row->provider_delivery_days; }
            return $row;
        })->values();
    }

    /**
     * GET /purchases/price-comparison?search=&product_id=
     *
     * - `products`: productos del tenant que matchean la búsqueda, con cuántas
     *   cotizaciones tiene cada uno (para el buscador). Se listan TODOS los que
     *   matchean —también los que aún no tienen precio— para poder anotar el
     *   primero.
     * - `offers`: cotizaciones del `product_id` pedido (vacío si no se pide).
     * - `providers`: proveedores activos del tenant, para el alta rápida.
     */
    public function priceComparison(Request $request)
    {
        $search = trim((string) $request->input('search', ''));
        $productId = (int) $request->input('product_id', 0);
        $limit = max(1, min(50, (int) $request->input('limit', 25)));
        $hasPrices = $this->tableExists('supplier_price_lists');

        // Cotizaciones por producto (solo del tenant) → contadores del buscador.
        $counts = collect();
        if ($hasPrices) {
            $cq = DB::table('supplier_price_lists')
                ->selectRaw('product_id, COUNT(*) as quotes_count, COUNT(DISTINCT provider_id) as providers_count')
                ->whereNotNull('product_id')
                ->where(function ($w) { $w->whereNull('status')->orWhereIn('status', ['vigente','activo','active']); })
                ->groupBy('product_id');
            $this->applyTenant($cq, 'supplier_price_lists');
            $counts = $cq->get()->keyBy('product_id');
        }

        $productsQuery = DB::table('products')->select('id', 'name', 'barcode', 'stock', 'min_stock', 'cost');
        $this->applyTenant($productsQuery, 'products');
        ProductoVigente::aplicar($productsQuery, 'products');
        if ($search !== '') {
            $like = '%' . str_replace('%', '\\%', mb_strtolower($search)) . '%';
            $productsQuery->where(function ($w) use ($like) {
                $w->whereRaw('LOWER(products.name) LIKE ?', [$like])
                  ->orWhereRaw('LOWER(COALESCE(products.barcode, \'\')) LIKE ?', [$like]);
                foreach (['chemical_compound', 'generic_name', 'digemid_code', 'sanitary_registry'] as $col) {
                    if (Schema::hasColumn('products', $col)) {
                        $w->orWhereRaw("LOWER(COALESCE(products.$col, '')) LIKE ?", [$like]);
                    }
                }
            });
        } elseif ($counts->count()) {
            // Sin búsqueda: los productos que YA tienen cotizaciones.
            $productsQuery->whereIn('id', $counts->keys()->all());
        }
        $products = $productsQuery->orderBy('name')->limit($limit)->get()->map(function ($p) use ($counts) {
            $c = $counts->get($p->id);
            $p->quotes_count = (int) ($c->quotes_count ?? 0);
            $p->providers_count = (int) ($c->providers_count ?? 0);
            return $p;
        })->values();

        $product = null;
        if ($productId) {
            $pq = DB::table('products')->select('id', 'name', 'barcode', 'stock', 'min_stock', 'cost')->where('id', $productId);
            $this->applyTenant($pq, 'products');
            $product = $pq->first();
            if ($product) {
                $c = $counts->get($product->id);
                $product->quotes_count = (int) ($c->quotes_count ?? 0);
                $product->providers_count = (int) ($c->providers_count ?? 0);
            }
        }

        $providersQuery = DB::table('providers')
            ->select('id', 'name', 'ruc', 'payment_terms', 'delivery_days')
            ->where(function ($w) { $w->whereNull('status')->orWhere('status', '<>', 'inactivo'); })
            ->orderBy('name');
        $this->applyTenant($providersQuery, 'providers');

        return response()->json([
            'source'      => 'supplier_price_lists',
            'stale_days'  => 90,
            'product'     => $product,
            'offers'      => $product ? $this->comparisonOffers($product->id) : collect(),
            'products'    => $products,
            'providers'   => $providersQuery->get(),
            'stats'       => [
                'products_with_quotes' => $counts->count(),
                'quotes_total'         => (int) $counts->sum('quotes_count'),
            ],
        ]);
    }

    /**
     * POST /purchases/price-comparison/quote
     *
     * Alta rápida: producto + proveedor + precio + bonificación (N+M) + fecha.
     * Es un UPSERT por (compañía, proveedor, producto): si ese proveedor ya
     * tenía precio vigente para el producto se ACTUALIZA — así la comparación
     * nunca muestra dos filas del mismo proveedor. Reusa la misma fórmula de
     * costo efectivo que storeSupplierPrice().
     */
    public function storeComparisonQuote(Request $request)
    {
        if (! $this->tableExists('supplier_price_lists')) {
            return response()->json(['message' => 'El módulo de precios de proveedores no está instalado.'], 422);
        }
        $request->validate([
            'provider_id'    => 'required|integer|exists:providers,id',
            'product_id'     => 'required|integer|exists:products,id',
            'price'          => 'required|numeric|min:0.0001',
            'bonus_buy_qty'  => 'nullable|numeric|min:0',
            'bonus_free_qty' => 'nullable|numeric|min:0',
            'min_qty'        => 'nullable|numeric|min:0',
            'lead_time_days' => 'nullable|integer|min:0',
            'quoted_at'      => 'nullable|date',
        ]);

        $price = (float) $request->input('price');
        $buyQty = (float) $request->input('bonus_buy_qty', 0);
        $freeQty = (float) $request->input('bonus_free_qty', 0);
        // Una bonificación solo aplica si se paga algo Y se regala algo.
        if ($buyQty <= 0 || $freeQty <= 0) { $buyQty = 0; $freeQty = 0; }

        $providerId = (int) $request->input('provider_id');
        $productId = (int) $request->input('product_id');
        $companyId = $this->tenantId();

        // El proveedor y el producto tienen que ser del tenant.
        foreach ([['providers', $providerId, 'Proveedor'], ['products', $productId, 'Producto']] as [$table, $id, $label]) {
            $check = DB::table($table)->where('id', $id);
            $this->applyTenant($check, $table);
            if (! $check->exists()) {
                return response()->json(['message' => $label . ' no encontrado en esta empresa.'], 404);
            }
        }

        $data = [
            'provider_id'    => $providerId,
            'product_id'     => $productId,
            'price'          => $price,
            'min_qty'        => (float) $request->input('min_qty', 1),
            'lead_time_days' => (int) $request->input('lead_time_days', 3),
            'payment_terms'  => $request->input('payment_terms'),
            'valid_from'     => $request->input('quoted_at') ?: now()->toDateString(),
            'status'         => 'vigente',
            'updated_at'     => now(),
        ];
        $this->addIfColumn($data, 'supplier_price_lists', 'company_id', $companyId);
        $this->addIfColumn($data, 'supplier_price_lists', 'bonus_buy_qty', $buyQty);
        $this->addIfColumn($data, 'supplier_price_lists', 'bonus_free_qty', $freeQty);
        $this->addIfColumn($data, 'supplier_price_lists', 'effective_unit_cost', $this->effectivePurchaseCost($price, $buyQty, $freeQty));
        $this->addIfColumn($data, 'supplier_price_lists', 'supplier_sku', $request->input('supplier_sku'));
        $this->addIfColumn($data, 'supplier_price_lists', 'notes', $request->input('notes'));

        $existingQuery = DB::table('supplier_price_lists')
            ->where('provider_id', $providerId)
            ->where('product_id', $productId)
            ->where(function ($w) { $w->whereNull('status')->orWhereIn('status', ['vigente','activo','active']); })
            ->orderByDesc('id');
        $this->applyTenant($existingQuery, 'supplier_price_lists');
        $existing = $existingQuery->first();

        if ($existing) {
            $previousPrice = (float) ($existing->price ?? 0);
            DB::table('supplier_price_lists')->where('id', $existing->id)->update($data);
            $id = $existing->id;
            $this->audit($request, 'supplier_price', $id, 'requoted', ['previous_price' => $previousPrice] + $data);
        } else {
            $data['created_at'] = now();
            $id = DB::table('supplier_price_lists')->insertGetId($data);
            $this->audit($request, 'supplier_price', $id, 'created', $data);
        }

        return response()->json([
            'quote'   => DB::table('supplier_price_lists')->where('id', $id)->first(),
            'updated' => (bool) $existing,
            'offers'  => $this->comparisonOffers($productId),
        ], $existing ? 200 : 201);
    }

    public function storeSupplierPrice(Request $request)
    {
        $request->validate([
            'provider_id'=>'required|integer|exists:providers,id',
            'product_id'=>'required|integer|exists:products,id',
            'price'=>'required|numeric|min:0.01',
            'min_qty'=>'nullable|numeric|min:0',
            'bonus_buy_qty'=>'nullable|numeric|min:0',
            'bonus_free_qty'=>'nullable|numeric|min:0',
        ]);
        $buyQty = (float) $request->input('bonus_buy_qty', 0);
        $freeQty = (float) $request->input('bonus_free_qty', 0);
        $price = (float) $request->input('price', 0);
        $data = [
            'provider_id'=>$request->input('provider_id'),
            'product_id'=>$request->input('product_id'),
            'supplier_sku'=>$request->input('supplier_sku'),
            'supplier_barcode'=>$request->input('supplier_barcode'),
            'variant'=>$request->input('variant'),
            'min_qty'=>(float)$request->input('min_qty',1),
            'price'=>$price,
            'volume_discount'=>$request->input('volume_discount'),
            'lead_time_days'=>(int)$request->input('lead_time_days',3),
            'payment_terms'=>$request->input('payment_terms'),
            'valid_from'=>$request->input('valid_from'),
            'valid_until'=>$request->input('valid_until'),
            'status'=>$request->input('status','vigente'),
            'created_at'=>now(),
            'updated_at'=>now(),
        ];
        // FIX: la fila se insertaba sin company_id y quedaba huérfana (ver
        // 2026_08_26_000400_backfill_supplier_price_lists_company_id).
        $this->addIfColumn($data, 'supplier_price_lists', 'company_id', $this->tenantId());
        $this->addIfColumn($data, 'supplier_price_lists', 'bonus_buy_qty', $buyQty);
        $this->addIfColumn($data, 'supplier_price_lists', 'bonus_free_qty', $freeQty);
        $this->addIfColumn($data, 'supplier_price_lists', 'effective_unit_cost', $this->effectivePurchaseCost($price, $buyQty, $freeQty));
        $this->addIfColumn($data, 'supplier_price_lists', 'tax_included', $request->boolean('tax_included'));
        $this->addIfColumn($data, 'supplier_price_lists', 'notes', $request->input('notes'));
        $id = DB::table('supplier_price_lists')->insertGetId($data);
        $this->audit($request,'supplier_price',$id,'created',$request->all());
        return response()->json(DB::table('supplier_price_lists')->where('id',$id)->first(),201);
    }

    public function updateSupplierPrice(Request $request, $id)
    {
        $request->validate([
            'price'=>'nullable|numeric|min:0.01',
            'min_qty'=>'nullable|numeric|min:0',
            'bonus_buy_qty'=>'nullable|numeric|min:0',
            'bonus_free_qty'=>'nullable|numeric|min:0',
        ]);
        $currentQuery = DB::table('supplier_price_lists')->where('id', $id);
        $this->applyTenant($currentQuery, 'supplier_price_lists');
        $current = $currentQuery->first();
        if (! $current) { return response()->json(['message' => 'Precio proveedor no encontrado'], 404); }
        $data = $request->only(['supplier_sku','supplier_barcode','variant','volume_discount','payment_terms','valid_from','valid_until','status']);
        foreach(['provider_id','product_id','lead_time_days'] as $f) { if($request->filled($f)) { $data[$f]=(int)$request->input($f); } }
        foreach(['price','min_qty'] as $f) { if($request->filled($f)) { $data[$f]=(float)$request->input($f); } }
        if (Schema::hasColumn('supplier_price_lists', 'bonus_buy_qty') && $request->has('bonus_buy_qty')) { $data['bonus_buy_qty'] = (float) $request->input('bonus_buy_qty', 0); }
        if (Schema::hasColumn('supplier_price_lists', 'bonus_free_qty') && $request->has('bonus_free_qty')) { $data['bonus_free_qty'] = (float) $request->input('bonus_free_qty', 0); }
        if (Schema::hasColumn('supplier_price_lists', 'tax_included') && $request->has('tax_included')) { $data['tax_included'] = $request->boolean('tax_included'); }
        if (Schema::hasColumn('supplier_price_lists', 'notes') && $request->has('notes')) { $data['notes'] = $request->input('notes'); }
        $price = array_key_exists('price', $data) ? (float) $data['price'] : (float) ($current->price ?? 0);
        $buy = array_key_exists('bonus_buy_qty', $data) ? (float) $data['bonus_buy_qty'] : (float) ($current->bonus_buy_qty ?? 0);
        $free = array_key_exists('bonus_free_qty', $data) ? (float) $data['bonus_free_qty'] : (float) ($current->bonus_free_qty ?? 0);
        if (Schema::hasColumn('supplier_price_lists', 'effective_unit_cost')) { $data['effective_unit_cost'] = $this->effectivePurchaseCost($price, $buy, $free); }
        $data['updated_at']=now();
        DB::table('supplier_price_lists')->where('id',$id)->update($data);
        $this->audit($request,'supplier_price',$id,'updated',$data);
        return response()->json(DB::table('supplier_price_lists')->where('id',$id)->first());
    }
    public function deleteSupplierPrice(Request $request, $id)
    {
        // Baja lógica y SOLO dentro de la compañía activa (antes se daba de
        // baja por id, sin filtro de tenant).
        $q = DB::table('supplier_price_lists')->where('id', $id);
        $this->applyTenant($q, 'supplier_price_lists');
        if (! $q->exists()) { return response()->json(['message' => 'Precio proveedor no encontrado'], 404); }
        (clone $q)->update(['status' => 'inactive', 'updated_at' => now()]);
        $this->audit($request, 'supplier_price', $id, 'deactivated');
        return response()->json(['deleted' => true]);
    }

    public function createRfq(Request $request)
    {
        $request->validate(['items'=>'required|array|min:1','items.*.product_id'=>'required|integer|exists:products,id','items.*.qty'=>'required|numeric|min:1']);
        $providerIds = $request->input('provider_ids', []); if (!is_array($providerIds) || count($providerIds)===0) $providerIds=[(int)$request->input('provider_id',0)];
        $providerIds = array_values(array_filter(array_unique(array_map('intval',$providerIds)))); if (!count($providerIds)) return response()->json(['message'=>'Selecciona al menos un proveedor.'],422);
        $items = $request->input('items', []); $rows=[];
        foreach ($providerIds as $providerId) {
            $provider=DB::table('providers')->where('id',$providerId)->where(function($q){$q->where('status','<>','inactivo')->orWhereNull('status');})->first(); if(!$provider) continue;
            $total=0; foreach($items as $it){$product=DB::table('products')->where('id',$it['product_id'])->first(); $price=isset($it['quoted_price']) && (float)$it['quoted_price']>0 ? (float)$it['quoted_price'] : (float)(isset($it['target_price'])?$it['target_price']:($product?$product->cost:0)); $total += ((float)$it['qty'])*$price;}
            $rfqId=DB::table('purchase_rfqs')->insertGetId(['provider_id'=>$providerId,'code'=>$this->nextCode('RFQ','purchase_rfqs'),'title'=>$request->input('title','Solicitud de cotización'),'status'=>$request->boolean('send_email')?'sent':'draft','sent_at'=>$request->boolean('send_email')?now():null,'valid_until'=>$request->input('valid_until'),'total'=>$total,'lead_time_days'=>(int)$provider->delivery_days,'payment_terms'=>$provider->payment_terms,'email_to'=>isset($provider->contact_email)?$provider->contact_email:null,'notes'=>$request->input('notes'),'created_at'=>now(),'updated_at'=>now()]);
            foreach($items as $it){
                $product=DB::table('products')->where('id',$it['product_id'])->first();
                $target=isset($it['target_price'])?(float)$it['target_price']:($product?(float)$product->cost:0);
                $priceRow = $this->tableExists('supplier_price_lists') ? DB::table('supplier_price_lists')->where('provider_id',$providerId)->where('product_id',$it['product_id'])->where(function($q){$q->whereNull('status')->orWhereIn('status',['vigente','activo','active']);})->orderByRaw('COALESCE(NULLIF(effective_unit_cost,0), price) asc')->first() : null;
                $quoted = isset($it['quoted_price']) && (float)$it['quoted_price']>0 ? (float)$it['quoted_price'] : ($priceRow ? (float)$priceRow->price : $target);
                $buyQty = isset($it['bonus_buy_qty']) ? (float)$it['bonus_buy_qty'] : (float)($priceRow->bonus_buy_qty ?? 0);
                $freeQty = isset($it['bonus_free_qty']) ? (float)$it['bonus_free_qty'] : (float)($priceRow->bonus_free_qty ?? 0);
                $rfqItem = ['rfq_id'=>$rfqId,'product_id'=>$it['product_id'],'qty'=>(float)$it['qty'],'target_price'=>$target,'quoted_price'=>$quoted,'supplier_sku'=>isset($it['supplier_sku'])?$it['supplier_sku']:($priceRow->supplier_sku ?? null),'delivery_days'=>(int)($priceRow->lead_time_days ?? $provider->delivery_days),'created_at'=>now(),'updated_at'=>now()];
                $this->addIfColumn($rfqItem,'purchase_rfq_items','bonus_buy_qty',$buyQty);
                $this->addIfColumn($rfqItem,'purchase_rfq_items','bonus_free_qty',$freeQty);
                $this->addIfColumn($rfqItem,'purchase_rfq_items','effective_unit_cost',$this->effectivePurchaseCost($quoted,$buyQty,$freeQty));
                DB::table('purchase_rfq_items')->insert($rfqItem);
            }
            $this->audit($request,'rfq',$rfqId,'created',['provider_id'=>$providerId,'items'=>$items]); $rows[]=DB::table('purchase_rfqs')->where('id',$rfqId)->first();
        }
        return response()->json($rows,201);
    }
    public function updateRfq(Request $request, $id) { $rfq=DB::table('purchase_rfqs')->where('id',$id)->first(); if(!$rfq) return response()->json(['message'=>'RFQ no encontrada'],404); if(in_array($rfq->status,['converted','cancelled','convertida','cancelada'])) return response()->json(['message'=>'RFQ cerrada no editable'],422); $data=$request->only(['title','valid_until','notes']); if($request->filled('status')) $data['status']=$request->input('status'); $data['updated_at']=now(); DB::table('purchase_rfqs')->where('id',$id)->update($data); $this->audit($request,'rfq',$id,'updated',$data); return $this->showRfq($id); }
    public function respondRfq(Request $request, $id) { $request->validate(['items'=>'nullable|array']); $rfq=DB::table('purchase_rfqs')->where('id',$id)->first(); if(!$rfq) return response()->json(['message'=>'RFQ no encontrada'],404); foreach($request->input('items',[]) as $it){ if(isset($it['id'])) DB::table('purchase_rfq_items')->where('id',$it['id'])->update(['quoted_price'=>(float)($it['quoted_price']??0),'delivery_days'=>(int)($it['delivery_days']??3),'supplier_sku'=>$it['supplier_sku']??null,'updated_at'=>now()]); } $total=(float)DB::table('purchase_rfq_items')->where('rfq_id',$id)->sum(DB::raw('qty * quoted_price')); DB::table('purchase_rfqs')->where('id',$id)->update(['status'=>'answered','responded_at'=>now(),'response_notes'=>$request->input('response_notes'),'total'=>$total,'updated_at'=>now()]); $this->audit($request,'rfq',$id,'answered',$request->all()); return $this->showRfq($id); }
    public function cancelRfq(Request $request, $id) { DB::table('purchase_rfqs')->where('id',$id)->update(['status'=>'cancelled','cancelled_at'=>now(),'cancel_reason'=>$request->input('reason'),'updated_at'=>now()]); $this->audit($request,'rfq',$id,'cancelled',['reason'=>$request->input('reason')]); return $this->showRfq($id); }

    public function createQuickOrder(Request $request)
    {
        $items = $request->input('items', []);
        if (! is_array($items) || count($items) === 0) {
            return response()->json(['message' => 'La orden no tiene items.'], 422);
        }
        foreach ($items as $it) {
            if (empty($it['product_id']) || empty($it['qty'])) {
                return response()->json(['message' => 'Cada item requiere producto y cantidad.'], 422);
            }
        }

        return DB::transaction(function () use ($request, $items) {
            $providerId = $request->input('provider_id');
            $provider = $providerId ? DB::table('providers')->where('id', (int) $providerId)->first() : null;
            $total = (float) ($request->input('total') ?? collect($items)->sum(fn ($it) => (float) ($it['qty'] ?? 0) * (float) ($it['cost'] ?? $it['price'] ?? 0)));

            // La orden nace SIEMPRE con su empresa: sin esto quedaba huérfana
            // (company_id NULL) y se caía de los reportes, del ranking de
            // proveedores y del aislamiento entre boticas del pod compartido.
            $tenantId = app()->bound('tenant') ? (app('tenant')->id ?? null) : null;
            $poId = DB::table('purchase_orders')->insertGetId([
                'provider_id' => $providerId ? (int) $providerId : null,
                'user_id' => $this->userId($request),
                'code' => $this->nextOrderCode('OC'),
                'date' => $request->input('date') ?: now()->toDateString(),
                'status' => $request->input('status', 'draft'),
                'total' => $total,
                'notes' => $request->input('notes') ?: null,
                'created_at' => now(),
                'updated_at' => now(),
            ] + (Schema::hasColumn('purchase_orders', 'company_id') && $tenantId ? ['company_id' => $tenantId] : []));

            if (Schema::hasColumn('purchase_orders', 'billing_policy')) {
                DB::table('purchase_orders')->where('id', $poId)->update(['billing_policy' => $request->input('billing_policy', 'received_qty')]);
            }
            if (Schema::hasColumn('purchase_orders', 'lead_time_days') && $request->filled('lead_time_days')) {
                DB::table('purchase_orders')->where('id', $poId)->update(['lead_time_days' => (int) $request->input('lead_time_days')]);
            }
            if (Schema::hasColumn('purchase_orders', 'payment_terms')) {
                DB::table('purchase_orders')->where('id', $poId)->update(['payment_terms' => $request->input('payment_terms') ?: ($provider->payment_terms ?? null)]);
            }
            if (Schema::hasColumn('purchase_orders', 'expected_delivery_date') && $request->filled('expected_delivery_date')) {
                DB::table('purchase_orders')->where('id', $poId)->update(['expected_delivery_date' => $request->input('expected_delivery_date')]);
            }
            if (Schema::hasColumn('purchase_orders', 'tracking_status')) {
                DB::table('purchase_orders')->where('id', $poId)->update(['tracking_status' => 'draft']);
            }

            $pendingTotal = 0;
            foreach ($items as $it) {
                $qty = (float) ($it['qty'] ?? 0);
                $cost = (float) ($it['cost'] ?? $it['price'] ?? 0);
                $pendingTotal += $qty;
                DB::table('purchase_order_items')->insert([
                    'purchase_order_id' => $poId,
                    'product_id' => (int) $it['product_id'],
                    'lot' => $it['lot'] ?? null,
                    'expiry' => $it['expiry'] ?? null,
                    'qty' => $qty,
                    'cost' => $cost,
                    'status' => 'pending',
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);
            }

            if (Schema::hasColumn('purchase_orders', 'pending_total')) {
                DB::table('purchase_orders')->where('id', $poId)->update(['pending_total' => $pendingTotal]);
            }

            $this->audit($request, 'purchase_order', $poId, 'created', ['source' => 'quick_order', 'provider_id' => $providerId, 'items' => count($items)]);
            $this->pushPurchaseTracking($request, (int) $poId, 'po_created', 'Orden de compra creada', 'draft', 'Orden creada rápidamente desde el panel de compras.', ['provider_id' => $providerId]);
            return response()->json($this->hydratePurchaseOrders(null, 500)->firstWhere('id', $poId), 201);
        });
    }

    public function convertRfqToPo(Request $request, $id)
    {
        $rfq=DB::table('purchase_rfqs')->where('id',$id)->first(); if(!$rfq) return response()->json(['message'=>'RFQ no encontrada.'],404);
        if(in_array($rfq->status,['converted','convertida']) || DB::table('purchase_orders')->where('rfq_id',$id)->exists()) return response()->json(['message'=>'RFQ ya convertida a orden de compra.'],422);
        if(in_array($rfq->status,['cancelled','cancelada']) || ($rfq->valid_until && $rfq->valid_until < date('Y-m-d'))) return response()->json(['message'=>'RFQ cancelada o vencida no convertible.'],422);
        $provider=DB::table('providers')->where('id',$rfq->provider_id)->where(function($q){$q->where('status','<>','inactivo')->orWhereNull('status');})->first(); if(!$provider) return response()->json(['message'=>'Proveedor no activo.'],422);
        $items=DB::table('purchase_rfq_items')->where('rfq_id',$id)->get(); if(!$items->count()) return response()->json(['message'=>'RFQ sin items.'],422);
        return DB::transaction(function() use($request,$rfq,$items){
            $poId=DB::table('purchase_orders')->insertGetId(['provider_id'=>$rfq->provider_id,'user_id'=>$this->userId($request),'code'=>$this->nextOrderCode('OC'),'rfq_id'=>$rfq->id,'date'=>date('Y-m-d'),'status'=>'pending_approval','total'=>$rfq->total,'billing_policy'=>$request->input('billing_policy','received_qty'),'lead_time_days'=>$rfq->lead_time_days,'payment_terms'=>$rfq->payment_terms,'notes'=>'Convertida desde '.$rfq->code,'pending_total'=>array_sum($items->pluck('qty')->all()),'created_at'=>now(),'updated_at'=>now()]);
            foreach($items as $it){
                $buyQty = (float)($it->bonus_buy_qty ?? 0);
                $freeQty = (float)($it->bonus_free_qty ?? 0);
                $paidQty = (float)$it->qty;
                $ratioFree = ($buyQty > 0 && $freeQty > 0) ? floor($paidQty / $buyQty) * $freeQty : 0;
                $poItem = ['purchase_order_id'=>$poId,'product_id'=>$it->product_id,'qty'=>$paidQty + $ratioFree,'cost'=>$it->quoted_price,'status'=>'pending','created_at'=>now(),'updated_at'=>now()];
                $this->addIfColumn($poItem,'purchase_order_items','paid_qty',$paidQty);
                $this->addIfColumn($poItem,'purchase_order_items','bonus_qty',$ratioFree);
                $this->addIfColumn($poItem,'purchase_order_items','effective_unit_cost',$this->effectivePurchaseCost($it->quoted_price,$buyQty,$freeQty));
                $this->addIfColumn($poItem,'purchase_order_items','line_type',$ratioFree > 0 ? 'bonificacion' : 'normal');
                DB::table('purchase_order_items')->insert($poItem);
            }
            DB::table('purchase_rfqs')->where('id',$rfq->id)->update(['status'=>'converted','awarded_at'=>now(),'updated_at'=>now()]); $this->audit($request,'purchase_order',$poId,'created_from_rfq',['rfq_id'=>$rfq->id]); $this->pushPurchaseTracking($request,$poId,'po_created','Orden de compra creada desde RFQ','pending_approval','Convertida desde '.$rfq->code,['rfq_id'=>$rfq->id]); return response()->json($this->hydratePurchaseOrders(null,500)->firstWhere('id',$poId),201);
        });
    }
    public function updateOrder(Request $request, $id) { $po=$this->ownedOrder($id); if(!$po) return response()->json(['message'=>'Orden no encontrada'],404); if(in_array($po->status,['received','closed','cancelled','facturado'])) return response()->json(['message'=>'Orden cerrada no editable'],422); $data=$request->only(['billing_policy','payment_terms','lead_time_days','notes']); if($request->filled('status')) $data['status']=$request->input('status'); $data['updated_at']=now(); DB::table('purchase_orders')->where('id',$id)->update($data); $this->audit($request,'purchase_order',$id,'updated',$data); return $this->showOrder($id); }
    public function approveOrder(Request $request, $id) { $po=$this->ownedOrder($id); if(!$po) return response()->json(['message'=>'Orden no encontrada'],404); if(in_array($po->status,['cancelled','closed','received'])) return response()->json(['message'=>'Orden cerrada no aprobable'],422); DB::table('purchase_orders')->where('id',$id)->update(['status'=>'approved','approved_at'=>now(),'approved_by'=>$this->userId($request),'updated_at'=>now()]); $this->audit($request,'purchase_order',$id,'approved'); $this->pushPurchaseTracking($request,(int)$id,'approved','Orden de compra aprobada','approved','Lista para confirmación del proveedor'); return $this->showOrder($id); }
    public function cancelOrder(Request $request, $id) { if(!$this->ownedOrder($id)) return response()->json(['message'=>'Orden no encontrada'],404); DB::table('purchase_orders')->where('id',$id)->update(['status'=>'cancelled','cancelled_at'=>now(),'cancel_reason'=>$request->input('reason'),'updated_at'=>now()]); $this->audit($request,'purchase_order',$id,'cancelled',['reason'=>$request->input('reason')]); return $this->showOrder($id); }
    public function orderPdf($id) { $po=$this->hydratePurchaseOrders(null,500)->firstWhere('id',(int)$id); if(!$po) return response()->json(['message'=>'Orden no encontrada'],404); return response()->json(['document'=>'purchase_order','format'=>'html-ready','title'=>'Orden de Compra '.$po->code,'html'=>'<h1>PJG Farma - Orden de Compra '.$po->code.'</h1><p>Proveedor: '.$po->supplier.'</p><p>Total: S/ '.$po->total.'</p>']); }

    public function receive(Request $request)
    {
        $request->validate([
            'purchase_order_id' => 'required|integer|exists:purchase_orders,id',
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'required|integer|exists:products,id',
            'items.*.lot' => 'required|string',
            'items.*.expiry' => 'required|date',
            'items.*.received_qty' => 'required|numeric|min:0',
            'items.*.accepted_qty' => 'required|numeric|min:0',
        ]);

        $poId = (int) $request->input('purchase_order_id');
        $po = $this->ownedOrder($poId);
        if (! $po) { return response()->json(['message' => 'OC no encontrada'], 404); }
        if (! in_array($po->status, ['approved','partially_received','orden_compra','recibido_parcial','sent'])) {
            return response()->json(['message' => 'La OC debe estar aprobada para recibir.'], 422);
        }

        $items = $request->input('items', []);
        $poItems = DB::table('purchase_order_items')->where('purchase_order_id', $poId)->get()->keyBy('product_id');
        foreach ($items as $it) {
            $productId = (int) $it['product_id'];
            if (! isset($poItems[$productId])) { return response()->json(['message' => 'Producto recibido no pertenece a la orden de compra.'], 422); }
            if ((float) $it['accepted_qty'] > (float) $it['received_qty']) { return response()->json(['message' => 'Cantidad aceptada no puede superar cantidad recibida.'], 422); }
            $already = (float) DB::table('purchase_receipt_items')
                ->join('purchase_receipts', 'purchase_receipts.id', '=', 'purchase_receipt_items.receipt_id')
                ->where('purchase_receipts.purchase_order_id', $poId)
                ->where('purchase_receipt_items.product_id', $productId)
                ->sum('purchase_receipt_items.accepted_qty');
            $ordered = (float) $poItems[$productId]->qty;
            if ($already + (float) $it['accepted_qty'] > $ordered + 0.0001) { return response()->json(['message' => 'No se puede recibir más de lo pedido para '.$productId], 422); }
            $product = DB::table('products')->where('id', $productId)->first();
            if ($product && $product->cold_chain && ! isset($it['temperature_received']) && ! $request->filled('temperature')) {
                return response()->json(['message' => 'Producto de cadena de frío requiere temperatura recibida.'], 422);
            }
        }

        return DB::transaction(function () use ($request, $items, $poId, $poItems) {
            $receiptId = DB::table('purchase_receipts')->insertGetId([
                'purchase_order_id' => $poId,
                'code' => $this->nextCode('REC', 'purchase_receipts'),
                'status' => 'received',
                'received_at' => now(),
                'quality_status' => $request->input('quality_status', 'accepted'),
                'notes' => $request->input('notes'),
                'created_at' => now(),
                'updated_at' => now(),
            ]);

            foreach ($items as $it) {
                $productId = (int) $it['product_id'];
                $orderedQty = (float) $poItems[$productId]->qty;
                $unitCost = (float) $poItems[$productId]->cost;
                $acceptedQty = (float) $it['accepted_qty'];

                DB::table('purchase_receipt_items')->insert([
                    'receipt_id' => $receiptId,
                    'product_id' => $productId,
                    'lot' => $it['lot'],
                    'expiry' => $it['expiry'],
                    'ordered_qty' => $orderedQty,
                    'received_qty' => (float) $it['received_qty'],
                    'accepted_qty' => $acceptedQty,
                    'rejected_qty' => (float) ($it['rejected_qty'] ?? 0),
                    'temperature_received' => $it['temperature_received'] ?? $request->input('temperature'),
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);

                DB::table('purchase_quality_checks')->insert([
                    'receipt_id' => $receiptId,
                    'product_id' => $productId,
                    'lot' => $it['lot'],
                    'checklist_json' => json_encode(['lote' => true, 'vencimiento' => true, 'temperatura' => isset($it['temperature_received']) || $request->filled('temperature')]),
                    'status' => $request->input('quality_status', 'accepted'),
                    'inspector' => $this->userName($request),
                    'notes' => $request->input('notes'),
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);

                if ($acceptedQty > 0 && $request->input('quality_status') !== 'rejected') {
                    $lotId = $this->upsertProductLot($it, $unitCost);
                    if ($this->tableExists('stock_movements')) {
                        DB::table('stock_movements')->insert([
                            'product_id' => $productId,
                            'lot' => $it['lot'],
                            'movement_type' => 'purchase_receipt',
                            'qty' => $acceptedQty,
                            'unit_cost' => $unitCost,
                            'reference_type' => 'purchase_receipt',
                            'reference_id' => $receiptId,
                            'notes' => 'Ingreso por recepción de compra',
                            'created_at' => now(),
                            'updated_at' => now(),
                        ]);
                    }
                    $this->inventoryMovement($request, 'purchase_receipt', $productId, $lotId, $it['lot'], $acceptedQty, $unitCost, 'purchase_receipt', $receiptId, 'Ingreso por recepción de compra');
                    $this->syncProductStock($productId);
                    // FASE 5: el pivot de la sucursal receptora sube en la MISMA
                    // transacción de la recepción (no-op si la capa no está activa).
                    self::addBranchStock(
                        (int) $this->tenantId(),
                        (int) $this->branchIdForInsert(),
                        $productId,
                        $acceptedQty
                    );
                }
            }

            $tot = $this->orderStatusFromTotals($poId);
            DB::table('purchase_orders')->where('id', $poId)->update([
                'status' => $tot['status'],
                'received_total' => $tot['received_total'],
                'pending_total' => $tot['pending_total'],
                'updated_at' => now(),
            ]);
            $this->audit($request, 'receipt', $receiptId, 'created', ['purchase_order_id' => $poId]);
            $trackCode = $tot['pending_total'] > 0 ? 'received_partial' : 'received_total';
            $trackTitle = $tot['pending_total'] > 0 ? 'Recepción parcial registrada' : 'Recepción total registrada';
            $this->pushPurchaseTracking($request, $poId, $trackCode, $trackTitle, $tot['status'], 'Recepción '.$receiptId.' con control de lotes, vencimiento y calidad.', ['receipt_id' => $receiptId]);
            return response()->json($this->hydrateReceipts(null, 500)->firstWhere('id', $receiptId), 201);
        });
    }

    private function upsertProductLot(array $it, $unitCost = null)
    {
        if (! $this->tableExists('product_lots')) { return null; }
        $product = DB::table('products')->where('id', $it['product_id'])->first();
        $query = DB::table('product_lots')->where('product_id', $it['product_id']);
        if (Schema::hasColumn('product_lots', 'lot')) { $query->where('lot', $it['lot']); }
        elseif (Schema::hasColumn('product_lots', 'lot_number')) { $query->where('lot_number', $it['lot']); }
        $existing = $query->lockForUpdate()->first();
        $qty = (float) $it['accepted_qty'];
        $data = ['updated_at' => now()];
        if (Schema::hasColumn('product_lots', 'expiry')) { $data['expiry'] = $it['expiry']; }
        if (Schema::hasColumn('product_lots', 'expiry_date')) { $data['expiry_date'] = $it['expiry']; }
        if (Schema::hasColumn('product_lots', 'stock')) { $data['stock'] = ($existing ? (float) $existing->stock : 0) + $qty; }
        if (Schema::hasColumn('product_lots', 'qty')) { $data['qty'] = ($existing ? (float) $existing->qty : 0) + $qty; }
        if (Schema::hasColumn('product_lots', 'qty_available')) { $data['qty_available'] = ($existing ? (float) $existing->qty_available : 0) + $qty; }
        if (Schema::hasColumn('product_lots', 'cost')) { $data['cost'] = $unitCost !== null ? (float) $unitCost : ($product ? (float) $product->cost : 0); }
        if (Schema::hasColumn('product_lots', 'price')) { $data['price'] = $product ? (float) $product->price : 0; }
        if (Schema::hasColumn('product_lots', 'quality_status')) { $data['quality_status'] = 'aprobado'; }

        if ($existing) {
            DB::table('product_lots')->where('id', $existing->id)->update($data);
            return $existing->id;
        }

        $defaultLocation = Schema::hasTable('warehouse_locations') ? DB::table('warehouse_locations')->orderBy('id')->first() : null;
        $data['product_id'] = $it['product_id'];
        if (Schema::hasColumn('product_lots', 'lot')) { $data['lot'] = $it['lot']; }
        if (Schema::hasColumn('product_lots', 'lot_number')) { $data['lot_number'] = $it['lot']; }
        if (Schema::hasColumn('product_lots', 'batch_code')) { $data['batch_code'] = $it['lot']; }
        if (Schema::hasColumn('product_lots', 'status')) { $data['status'] = 'ok'; }
        if ($defaultLocation && Schema::hasColumn('product_lots', 'location_id')) { $data['location_id'] = $defaultLocation->id; }
        if ($defaultLocation && Schema::hasColumn('product_lots', 'warehouse_id')) { $data['warehouse_id'] = $defaultLocation->warehouse_id; }
        if (Schema::hasColumn('product_lots', 'qty_reserved')) { $data['qty_reserved'] = 0; }
        $data['created_at'] = now();
        foreach (array_keys($data) as $key) { if (! Schema::hasColumn('product_lots', $key)) { unset($data[$key]); } }
        return DB::table('product_lots')->insertGetId($data);
    }

    private function syncProductStock($productId)
    {
        if (! $this->tableExists('product_lots')) { return; }
        $col = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available' : (Schema::hasColumn('product_lots', 'stock') ? 'stock' : 'qty');
        $total = DB::table('product_lots')
            ->where('product_id', $productId)
            ->where(function ($q) { $q->whereNull('status')->orWhereNotIn('status', ['cuarentena','bloqueado','digemid','rechazado']); })
            ->sum($col);
        DB::table('products')->where('id', $productId)->update(['stock' => (int) $total, 'updated_at' => now()]);
    }

    private function inventoryMovement(Request $request, $type, $productId, $lotId, $lot, $qty, $unitCost, $sourceType, $sourceId, $notes)
    {
        if (! $this->tableExists('inventory_movements')) { return; }
        DB::table('inventory_movements')->insert([
            'product_id' => $productId,
            'product_lot_id' => $lotId,
            'lot' => $lot,
            'type' => $type,
            'qty' => $qty,
            'unit_cost' => $unitCost,
            'unit_price' => 0,
            'source_type' => $sourceType,
            'source_id' => $sourceId,
            'user_id' => $this->userId($request),
            'notes' => $notes,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    public function cancelReceipt(Request $request, $id) { if(! $this->hydrateReceipts(null, 500)->firstWhere('id', (int) $id)) return response()->json(['message'=>'Recepción no encontrada'],404); DB::table('purchase_receipts')->where('id',$id)->update(['status'=>'cancelled','notes'=>trim((string)DB::table('purchase_receipts')->where('id',$id)->value('notes').' '.$request->input('reason')),'updated_at'=>now()]); $this->audit($request,'receipt',$id,'cancelled',['reason'=>$request->input('reason')]); return $this->showReceipt($id); }

    public function runReorderingRules(Request $request)
    {
        $hasLots = Schema::hasTable('product_lots');
        $stockExpr = $hasLots ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(products.stock, 0)';
        $rows = DB::table('products')
            ->join('reordering_rules','products.id','=','reordering_rules.product_id')
            ->when($hasLots, function ($q) {
                $q->leftJoin(DB::raw("(
                    SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                    FROM product_lots
                    WHERE quality_status IS NULL OR quality_status = 'aprobado'
                    GROUP BY product_id
                ) AS ls"), 'ls.product_id', '=', 'products.id');
            })
            ->where('reordering_rules.active', true)
            ->whereRaw(ProductoVigente::sql('products'))
            ->whereRaw("{$stockExpr} <= reordering_rules.min_qty")
            ->selectRaw("products.*, reordering_rules.max_qty, reordering_rules.multiple_qty, reordering_rules.preferred_provider_id, {$stockExpr} as lots_stock")
            ->get()->map(function ($row) {
                if (property_exists($row, 'lots_stock')) {
                    $row->stock = (float) $row->lots_stock;
                }
                return $row;
            });
        $itemsByProvider=[];
        foreach($rows as $row){
            $offer = $this->bestSupplierOffers($row->id, 1)->first();
            $providerId = $offer ? $offer->provider_id : ($row->preferred_provider_id ?: $row->provider_id ?: DB::table('providers')->value('id'));
            if(!$providerId) { continue; }
            if(!isset($itemsByProvider[$providerId])) { $itemsByProvider[$providerId]=[]; }
            $need=max((float)$row->multiple_qty,(float)$row->max_qty-(float)$row->stock);
            $itemsByProvider[$providerId][]=[
                'product_id'=>$row->id,
                'qty'=>$need,
                'target_price'=>$row->cost,
                'quoted_price'=>$offer ? (float)$offer->price : (float)$row->cost,
                'bonus_buy_qty'=>$offer ? (float)($offer->bonus_buy_qty ?? 0) : 0,
                'bonus_free_qty'=>$offer ? (float)($offer->bonus_free_qty ?? 0) : 0,
                'supplier_sku'=>$offer ? ($offer->supplier_sku ?? null) : null,
            ];
        }
        $created=[];
        foreach($itemsByProvider as $providerId=>$items){
            $payload=new Request(['provider_ids'=>[(int)$providerId],'items'=>$items,'send_email'=>true,'title'=>'RFQ automática por stock mínimo','notes'=>'Generada por motor de reabastecimiento. Se eligió el proveedor sugerido por costo real, bonificación y entrega.']);
            $payload->setUserResolver(function() use($request){ return $request->user(); });
            $response=$this->createRfq($payload);
            $created[]=$response->getData();
        }
        if ($this->tableExists('reordering_rules') && Schema::hasColumn('reordering_rules','last_run_at')) { DB::table('reordering_rules')->where('active', true)->update(['last_run_at'=>now(),'updated_at'=>now()]); }
        $this->audit($request,'reordering_rule',null,'run',['count'=>count($created)]);
        return response()->json(['created'=>$created,'count'=>count($created)]);
    }
    public function updateReorderingRule(Request $request, $id) { $data=$request->only(['route']); foreach(['product_id','preferred_provider_id'] as $f) if($request->filled($f)) $data[$f]=(int)$request->input($f); foreach(['min_qty','max_qty','multiple_qty'] as $f) if($request->filled($f)) $data[$f]=(float)$request->input($f); if($request->has('active')) $data['active']=$request->boolean('active'); $data['updated_at']=now(); DB::table('reordering_rules')->where('id',$id)->update($data); $this->audit($request,'reordering_rule',$id,'updated',$data); return response()->json(DB::table('reordering_rules')->where('id',$id)->first()); }

    public function storeBill(Request $request)
    {
        $request->validate(['purchase_order_id'=>'required|integer|exists:purchase_orders,id','invoice'=>'required|string','total'=>'required|numeric|min:0']);
        $poId=(int)$request->input('purchase_order_id');
        if(DB::table('supplier_bills')->where('purchase_order_id',$poId)->where('invoice',$request->input('invoice'))->exists()) {
            return response()->json(['message'=>'Factura proveedor duplicada para esta orden.'],422);
        }
        $po=$this->ownedOrder($poId);
        if(!$po) { return response()->json(['message'=>'OC no encontrada'],404); }
        if(!in_array($po->status,['received','partially_received','recibido_parcial','facturado'])) {
            return response()->json(['message'=>'No se puede facturar una OC sin recepción registrada.'],422);
        }
        $poTotal=(float)$po->total;
        $receiptTotal=(float)DB::table('purchase_receipt_items')
            ->join('purchase_receipts','purchase_receipts.id','=','purchase_receipt_items.receipt_id')
            ->join('purchase_order_items',function($join) use($poId){
                $join->on('purchase_order_items.product_id','=','purchase_receipt_items.product_id')->where('purchase_order_items.purchase_order_id','=',$poId);
            })
            ->where('purchase_receipts.purchase_order_id',$poId)
            ->sum(DB::raw('purchase_receipt_items.accepted_qty * COALESCE(NULLIF(purchase_order_items.effective_unit_cost,0), purchase_order_items.cost)'));
        $total=(float)$request->input('total',0);
        $perception=(float)$request->input('perception',0);
        $retention=(float)$request->input('retention',0);
        $payable=max(0, $total + $perception - $retention);
        $match=abs($total-$receiptTotal)<=0.05 && $receiptTotal<=($poTotal+0.05);
        $data = [
            'purchase_order_id'=>$poId,
            'invoice'=>$request->input('invoice'),
            'supplier_ruc'=>$request->input('supplier_ruc'),
            'serie'=>$request->input('serie'),
            'correlativo'=>$request->input('correlativo'),
            'issue_date'=>$request->input('issue_date'),
            'due_date'=>$request->input('due_date'),
            'currency'=>$request->input('currency','PEN'),
            'subtotal'=>(float)$request->input('subtotal',0),
            'igv'=>(float)$request->input('igv',0),
            'total'=>$total,
            'billing_policy'=>$request->input('billing_policy','received_qty'),
            'match_status'=>$match?'3-way OK':'Diferencia OC/Recepción/Factura',
            'status'=>$match?'approved':'observed',
            'payment_status'=>'pendiente',
            'notes'=>$request->input('notes'),
            'created_at'=>now(),
            'updated_at'=>now(),
        ];
        $this->addIfColumn($data,'supplier_bills','perception',$perception);
        $this->addIfColumn($data,'supplier_bills','retention',$retention);
        $this->addIfColumn($data,'supplier_bills','tax_details_json',json_encode(['igv'=>(float)$request->input('igv',0),'perception'=>$perception,'retention'=>$retention,'payable_total'=>$payable]));
        $this->addIfColumn($data,'supplier_bills','matching_json',json_encode(['po_total'=>$poTotal,'receipt_total'=>$receiptTotal,'invoice_total'=>$total,'difference'=>round($total-$receiptTotal,2),'match'=>$match]));
        $id=DB::table('supplier_bills')->insertGetId($data);
        if($this->tableExists('accounts_payable')) {
            DB::table('accounts_payable')->insert(['supplier_bill_id'=>$id,'provider_id'=>$po->provider_id,'document'=>$request->input('invoice'),'amount'=>$payable,'currency'=>$request->input('currency','PEN'),'due_date'=>$request->input('due_date'),'status'=>'pendiente','notes'=>$perception || $retention ? 'Incluye percepción/retención.' : null,'created_at'=>now(),'updated_at'=>now()]);
        }
        DB::table('purchase_orders')->where('id',$poId)->update(['match_status'=>$match?'3-way OK':'observed','status'=>$match?'invoiced':'triple_observed','updated_at'=>now()]);
        $this->audit($request,'supplier_bill',$id,'created',['match'=>$match,'receipt_total'=>$receiptTotal,'invoice_total'=>$total,'payable_total'=>$payable]);
        $this->pushPurchaseTracking($request,$poId,'supplier_bill','Factura proveedor registrada',$match?'invoiced':'triple_observed',$match?'Triple verificación OK':'Diferencia en OC/Recepción/Factura',['supplier_bill_id'=>$id,'match'=>$match]);
        return response()->json(DB::table('supplier_bills')->where('id',$id)->first(),201);
    }
    public function markBillPaid(Request $request, $id) { $bill=DB::table('supplier_bills')->where('id',$id)->first(); DB::table('supplier_bills')->where('id',$id)->update(['payment_status'=>'paid','paid_at'=>now(),'updated_at'=>now()]); if($this->tableExists('accounts_payable')) DB::table('accounts_payable')->where('supplier_bill_id',$id)->update(['status'=>'paid','paid_amount'=>DB::raw('amount'),'updated_at'=>now()]); $this->audit($request,'supplier_bill',$id,'paid'); if($bill && $bill->purchase_order_id) $this->pushPurchaseTracking($request,(int)$bill->purchase_order_id,'paid','Pago proveedor registrado','paid','Cuenta por pagar marcada como pagada',['supplier_bill_id'=>$id]); return response()->json(DB::table('supplier_bills')->where('id',$id)->first()); }

    public function uploadAttachment(Request $request) { $request->validate(['entity_type'=>'required|string','entity_id'=>'required|integer','file'=>'required|file|max:20480']); $file=$request->file('file'); $entity=$request->input('entity_type'); $entityId=(int)$request->input('entity_id'); $path='purchases/'.$entity.'/'.$entityId.'/'.date('YmdHis').'-'.preg_replace('/[^A-Za-z0-9._-]/','_', $file->getClientOriginalName()); $disk='s3'; try { Storage::disk('s3')->put($path, file_get_contents($file->getRealPath()), 'public'); } catch (\Throwable $e) { $disk='local'; Storage::disk('local')->put($path, file_get_contents($file->getRealPath())); } $id=DB::table('purchase_document_attachments')->insertGetId(['entity_type'=>$entity,'entity_id'=>$entityId,'disk'=>$disk,'bucket'=>config('filesystems.disks.s3.bucket'),'path'=>$path,'original_name'=>$file->getClientOriginalName(),'mime_type'=>$file->getMimeType(),'size_bytes'=>$file->getSize(),'uploaded_by'=>$this->userId($request),'notes'=>$request->input('notes'),'created_at'=>now(),'updated_at'=>now()]); $this->audit($request,$entity,$entityId,'attachment_uploaded',['attachment_id'=>$id]); return response()->json(DB::table('purchase_document_attachments')->where('id',$id)->first(),201); }

    /* ══════════════════════════════════════════════════════════════════════
     * Funciones 95 · 96 · 97 · 125 — Ranking, entregas y acuerdos
     *
     * 95  Nota 0-100 por proveedor, con los SEIS componentes a la vista y su
     *     número crudo al lado. Nada de puntajes mágicos: cada punto sale de
     *     una compra o de una cotización registrada.
     * 96  Entregas incompletas: purchase_receipt_items.ordered_qty vs
     *     accepted_qty, agrupado por proveedor.
     * 97  Tiempo de entrega: purchase_receipts.received_at − purchase_orders.date.
     * 125 Acuerdos del proveedor (columnas nuevas en `providers`).
     *
     * REGLA DURA — NOTA PARCIAL. Si un componente no tiene dato, NO se
     * promedia ni se rellena con cero: se declara `has_data:false` con su
     * motivo, y la nota se normaliza sobre el peso de los componentes que SÍ
     * tienen dato. Una nota calculada sobre menos de 100 puntos de peso viaja
     * con `partial:true` para que la vista la rotule «parcial».
     *
     * NO se leen `providers.quality_score` ni `providers.on_time_rate`:
     * existen en el esquema pero ningún código las escribe (están congeladas
     * en 0). La nota se calcula, no se lee de ahí.
     * ══════════════════════════════════════════════════════════════════════ */

    /** Órdenes RECIBIDAS mínimas para que un componente de recepción tenga nota. */
    const SCORE_MIN_ORDERS = 5;
    /** Cotizaciones mínimas para juzgar la política de bonificación. */
    const SCORE_MIN_QUOTES = 3;
    /** Banda del componente Precio: ±10 % contra el promedio de los demás. */
    const SCORE_PRICE_BAND = 0.10;
    /** Días de entrega a partir de los cuales el componente Rapidez vale 0. */
    const SCORE_SLOW_DAYS = 7.0;
    /** Share de cotizaciones bonificadas que ya da puntaje lleno. */
    const SCORE_BONUS_FULL_SHARE = 0.25;

    /** Peso de cada componente. Suman 100. */
    private function scorecardWeights()
    {
        return [
            'precio'         => 30,
            'puntualidad'    => 20,
            'completas'      => 20,
            'rapidez'        => 15,
            'devoluciones'   => 10,
            'bonificaciones' => 5,
        ];
    }

    /** «1 orden» / «7 órdenes» — el motivo se lee en voz alta, no puede decir «1 órdenes». */
    private function plural($n, $singular, $plural)
    {
        return $n . ' ' . ((int) $n === 1 ? $singular : $plural);
    }

    private function scoreClamp($n)
    {
        $n = (float) $n;
        if ($n < 0) { return 0.0; }
        if ($n > 1) { return 1.0; }
        return $n;
    }

    /**
     * Crédito en días a partir de `providers.payment_terms`, que es texto
     * libre: «30 días», «Crédito 15», «Contado». Sin número reconocible
     * devuelve null (no se asume 0: «no anotado» ≠ «al contado»).
     */
    private function parseCreditDays($paymentTerms)
    {
        $raw = trim((string) $paymentTerms);
        if ($raw === '') { return null; }
        if (preg_match('/(\d+)/', $raw, $m)) { return (int) $m[1]; }
        if (preg_match('/contado|efectivo|cash/i', $raw)) { return 0; }
        return null;
    }

    /** El inverso: 0 → «Contado», 30 → «30 días». */
    private function formatCreditDays($days)
    {
        if ($days === null) { return null; }
        $days = (int) $days;
        return $days <= 0 ? 'Contado' : ($days . ' días');
    }

    /** Días de reparto: CSV «1,3,5» → [1,3,5] (1 = lunes … 7 = domingo). */
    private function parseWeekdays($csv)
    {
        $out = [];
        foreach (explode(',', (string) $csv) as $part) {
            $n = (int) trim($part);
            if ($n >= 1 && $n <= 7 && ! in_array($n, $out, true)) { $out[] = $n; }
        }
        sort($out);
        return $out;
    }

    /** Ficha de acuerdos (125) tal como la consume la vista. */
    private function providerAgreement($row)
    {
        $has = function ($col) { return Schema::hasColumn('providers', $col); };
        $val = function ($col) use ($row) { return isset($row->{$col}) ? $row->{$col} : null; };

        $creditDays = $this->parseCreditDays($val('payment_terms'));
        $accepts = $has('accepts_returns') ? $val('accepts_returns') : null;
        $recordedAt = $has('agreements_updated_at') ? $val('agreements_updated_at') : null;

        return [
            'credit_days'               => $creditDays,
            'payment_terms_raw'         => $val('payment_terms') ?: null,
            'delivery_days'             => $val('delivery_days') === null ? null : (int) $val('delivery_days'),
            'credit_limit'              => $val('credit_limit') === null ? null : (float) $val('credit_limit'),
            'delivery_weekdays'         => $has('delivery_weekdays') ? $this->parseWeekdays($val('delivery_weekdays')) : [],
            'accepts_returns'           => $accepts === null ? null : (bool) $accepts,
            'return_days_before_expiry' => ($has('return_days_before_expiry') && $val('return_days_before_expiry') !== null)
                ? (int) $val('return_days_before_expiry') : null,
            'bonus_buy_qty'             => ($has('bonus_buy_qty') && $val('bonus_buy_qty') !== null) ? (float) $val('bonus_buy_qty') : null,
            'bonus_free_qty'            => ($has('bonus_free_qty') && $val('bonus_free_qty') !== null) ? (float) $val('bonus_free_qty') : null,
            'min_order_amount'          => ($has('min_order_amount') && $val('min_order_amount') !== null) ? (float) $val('min_order_amount') : null,
            'sales_rep'                 => $has('commercial_contact') ? ($val('commercial_contact') ?: null) : null,
            'notes'                     => $has('notes') ? ($val('notes') ?: null) : null,
            'recorded'                  => (bool) $recordedAt,
            'recorded_at'               => $recordedAt,
            'supported'                 => $has('accepts_returns') && $has('delivery_weekdays') && $has('min_order_amount'),
        ];
    }

    /**
     * GET /purchases/provider-scorecard?months=6
     *
     * Devuelve TODO lo que pinta la pestaña «Ranking y acuerdos»: la nota con
     * su desglose (95), las entregas incompletas con lo que faltó (96), el
     * tiempo de entrega (97) y la ficha de acuerdos de cada proveedor (125).
     */
    public function providerScorecard(Request $request)
    {
        $months = (int) $request->input('months', 6);
        if ($months < 1 || $months > 36) { $months = 6; }
        $from = now()->subMonthsNoOverflow($months)->startOfDay();
        $weights = $this->scorecardWeights();

        // ── Proveedores del tenant ────────────────────────────────────────
        $provCols = ['id', 'name'];
        foreach ([
            'ruc', 'status', 'payment_terms', 'delivery_days', 'credit_limit', 'commercial_contact', 'notes',
            'accepts_returns', 'return_days_before_expiry', 'delivery_weekdays',
            'bonus_buy_qty', 'bonus_free_qty', 'min_order_amount', 'agreements_updated_at',
        ] as $col) {
            if (Schema::hasColumn('providers', $col)) { $provCols[] = $col; }
        }
        $provQ = DB::table('providers')->select($provCols)->orderBy('name');
        if (Schema::hasColumn('providers', 'status')) {
            $provQ->where(function ($w) { $w->whereNull('status')->orWhere('status', '<>', 'inactivo'); });
        }
        $this->applyTenant($provQ, 'providers');
        $providers = $provQ->get();

        // ── Órdenes del periodo (sin canceladas ni borradores) ────────────
        $ordCols = ['id', 'provider_id', 'date', 'created_at', 'status'];
        $hasExpected = Schema::hasColumn('purchase_orders', 'expected_delivery_date');
        if ($hasExpected) { $ordCols[] = 'expected_delivery_date'; }
        $ordQ = DB::table('purchase_orders')->select($ordCols)
            ->whereNotNull('provider_id')
            ->whereRaw('COALESCE(purchase_orders.date, purchase_orders.created_at) >= ?', [$from])
            ->where(function ($w) {
                $w->whereNull('status')
                  ->orWhereNotIn('status', ['cancelled', 'cancelada', 'anulada', 'anulado', 'draft', 'borrador']);
            })
            ->orderByDesc('id')
            ->limit(5000);
        $this->applyTenant($ordQ, 'purchase_orders');
        $orders = $ordQ->get();

        // ── Recepciones de esas órdenes ───────────────────────────────────
        // purchase_receipts NO tiene company_id: el aislamiento por empresa
        // viene de que solo se piden las recepciones de órdenes ya filtradas
        // por tenant (nunca por id suelto).
        $orderIds = $orders->pluck('id')->all();
        $receipts = collect();
        if (count($orderIds) && $this->tableExists('purchase_receipts')) {
            $receipts = DB::table('purchase_receipts')
                ->select('id', 'purchase_order_id', 'received_at', 'created_at', 'status')
                ->whereIn('purchase_order_id', $orderIds)
                ->where(function ($w) {
                    $w->whereNull('status')->orWhereNotIn('status', ['cancelled', 'cancelada', 'anulado', 'anulada']);
                })
                ->get();
        }
        $receiptIds = $receipts->pluck('id')->all();
        $items = collect();
        if (count($receiptIds) && $this->tableExists('purchase_receipt_items')) {
            $items = DB::table('purchase_receipt_items')
                ->select('receipt_id', 'product_id', 'ordered_qty', 'received_qty', 'accepted_qty')
                ->whereIn('receipt_id', $receiptIds)
                ->get();
        }

        // ── Cotizaciones vigentes (precio y bonificaciones) ───────────────
        $quotes = collect();
        if ($this->tableExists('supplier_price_lists')) {
            $qq = DB::table('supplier_price_lists')
                ->select('provider_id', 'product_id', 'price', 'bonus_buy_qty', 'bonus_free_qty', 'effective_unit_cost')
                ->whereNotNull('provider_id')->whereNotNull('product_id')
                ->where(function ($w) { $w->whereNull('status')->orWhereIn('status', ['vigente', 'activo', 'active']); });
            $this->applyTenant($qq, 'supplier_price_lists');
            $quotes = $qq->get();
        }

        // ══ 96 y 97: se recorre orden por orden ═══════════════════════════
        $receiptsByOrder = $receipts->groupBy('purchase_order_id');
        $itemsByReceipt  = $items->groupBy('receipt_id');
        $acc = [];   // provider_id => acumuladores
        $blank = [
            'orders' => 0, 'received_orders' => 0, 'incomplete_orders' => 0, 'missing_units' => 0.0,
            'days_sum' => 0.0, 'days_orders' => 0,
            'promised_orders' => 0, 'on_time_orders' => 0, 'orders_with_promise' => 0,
            'shortfalls' => [],
        ];

        foreach ($orders as $o) {
            $pid = (int) $o->provider_id;
            if (! isset($acc[$pid])) { $acc[$pid] = $blank; }
            $acc[$pid]['orders']++;

            if ($hasExpected && ! empty($o->expected_delivery_date)) { $acc[$pid]['orders_with_promise']++; }

            $rcs = $receiptsByOrder->get($o->id);
            if (! $rcs || ! count($rcs)) { continue; }
            $acc[$pid]['received_orders']++;

            // Fecha de la primera recepción de esta orden.
            $firstAt = null;
            foreach ($rcs as $r) {
                $when = $r->received_at ?: $r->created_at;
                if (! $when) { continue; }
                if ($firstAt === null || strtotime((string) $when) < strtotime((string) $firstAt)) { $firstAt = $when; }
            }

            // 97 · días = recepción − fecha de la orden (a nivel de día).
            $ordDate = $o->date ?: $o->created_at;
            if ($firstAt && $ordDate) {
                $a = \Illuminate\Support\Carbon::parse($ordDate)->startOfDay();
                $b = \Illuminate\Support\Carbon::parse($firstAt)->startOfDay();
                $days = (int) $a->diffInDays($b, false);
                if ($days < 0) { $days = 0; }   // recepción anterior a la orden: dato imposible, no negativo
                $acc[$pid]['days_sum'] += $days;
                $acc[$pid]['days_orders']++;
            }

            // Puntualidad: solo si ALGUIEN anotó la fecha prometida.
            if ($hasExpected && ! empty($o->expected_delivery_date) && $firstAt) {
                $acc[$pid]['promised_orders']++;
                $prom = \Illuminate\Support\Carbon::parse($o->expected_delivery_date)->endOfDay();
                if (\Illuminate\Support\Carbon::parse($firstAt) <= $prom) { $acc[$pid]['on_time_orders']++; }
            }

            // 96 · pedido vs recibido, por producto de ESTA orden.
            $ordered = [];
            $accepted = [];
            foreach ($rcs as $r) {
                foreach (($itemsByReceipt->get($r->id) ?: []) as $it) {
                    $prod = (int) $it->product_id;
                    if (! $prod) { continue; }
                    $oq = (float) $it->ordered_qty;
                    $aq = (float) $it->accepted_qty;
                    // ordered_qty repite la cantidad de la OC en cada recepción parcial:
                    // se toma el máximo, NUNCA la suma.
                    $ordered[$prod] = isset($ordered[$prod]) ? max($ordered[$prod], $oq) : $oq;
                    $accepted[$prod] = (isset($accepted[$prod]) ? $accepted[$prod] : 0.0) + $aq;
                }
            }
            $orderIncomplete = false;
            foreach ($ordered as $prod => $oq) {
                if ($oq <= 0) { continue; }
                $aq = isset($accepted[$prod]) ? $accepted[$prod] : 0.0;
                $missing = round($oq - $aq, 4);
                if ($missing <= 0.0001) { continue; }
                $orderIncomplete = true;
                $acc[$pid]['missing_units'] += $missing;
                if (! isset($acc[$pid]['shortfalls'][$prod])) {
                    $acc[$pid]['shortfalls'][$prod] = ['product_id' => $prod, 'ordered' => 0.0, 'accepted' => 0.0, 'missing' => 0.0, 'times' => 0];
                }
                $acc[$pid]['shortfalls'][$prod]['ordered'] += $oq;
                $acc[$pid]['shortfalls'][$prod]['accepted'] += $aq;
                $acc[$pid]['shortfalls'][$prod]['missing'] += $missing;
                $acc[$pid]['shortfalls'][$prod]['times']++;
            }
            if ($orderIncomplete) { $acc[$pid]['incomplete_orders']++; }
        }

        // ══ Precio: costo real de cada proveedor vs el promedio de los demás ══
        $byProduct = [];      // product_id => [provider_id => costo efectivo]
        $quoteCount = [];     // provider_id => cotizaciones vigentes
        $bonusCount = [];     // provider_id => cotizaciones con bonificación real
        foreach ($quotes as $q) {
            $pid = (int) $q->provider_id;
            $prod = (int) $q->product_id;
            $buy = (float) ($q->bonus_buy_qty ?? 0);
            $free = (float) ($q->bonus_free_qty ?? 0);
            $eff = (float) ($q->effective_unit_cost ?? 0);
            if ($eff <= 0) { $eff = $this->effectivePurchaseCost($q->price ?? 0, $buy, $free); }
            $quoteCount[$pid] = (isset($quoteCount[$pid]) ? $quoteCount[$pid] : 0) + 1;
            if ($buy > 0 && $free > 0) { $bonusCount[$pid] = (isset($bonusCount[$pid]) ? $bonusCount[$pid] : 0) + 1; }
            if ($eff <= 0) { continue; }
            // Si el proveedor repite producto, se queda la cotización más barata.
            if (! isset($byProduct[$prod][$pid]) || $eff < $byProduct[$prod][$pid]) { $byProduct[$prod][$pid] = $eff; }
        }
        $priceDelta = [];     // provider_id => ['sum'=>, 'n'=>]
        foreach ($byProduct as $prod => $costs) {
            if (count($costs) < 2) { continue; }   // sin con quién comparar, no hay dato
            $total = array_sum($costs);
            foreach ($costs as $pid => $mine) {
                $others = ($total - $mine) / (count($costs) - 1);
                if ($others <= 0) { continue; }
                if (! isset($priceDelta[$pid])) { $priceDelta[$pid] = ['sum' => 0.0, 'n' => 0]; }
                $priceDelta[$pid]['sum'] += ($others - $mine) / $others;
                $priceDelta[$pid]['n']++;
            }
        }

        // Nombres de producto para el detalle de faltantes (96).
        $shortProductIds = [];
        foreach ($acc as $a) { foreach (array_keys($a['shortfalls']) as $prod) { $shortProductIds[$prod] = true; } }
        $productNames = [];
        if (count($shortProductIds)) {
            $pn = DB::table('products')->select('id', 'name')->whereIn('id', array_keys($shortProductIds));
            $this->applyTenant($pn, 'products');
            foreach ($pn->get() as $p) { $productNames[(int) $p->id] = $p->name; }
        }

        // ══ Armado por proveedor ══════════════════════════════════════════
        $returnsTable = $this->tableExists('supplier_returns') || $this->tableExists('purchase_returns');
        $rows = [];
        foreach ($providers as $prov) {
            $pid = (int) $prov->id;
            $a = isset($acc[$pid]) ? $acc[$pid] : $blank;
            $quotesN = isset($quoteCount[$pid]) ? $quoteCount[$pid] : 0;
            $bonusN = isset($bonusCount[$pid]) ? $bonusCount[$pid] : 0;
            $components = [];

            // 1 · PRECIO (30)
            $pd = isset($priceDelta[$pid]) ? $priceDelta[$pid] : null;
            if ($pd && $pd['n'] > 0) {
                $delta = $pd['sum'] / $pd['n'];
                $score = $this->scoreClamp(0.5 + ($delta / (2 * self::SCORE_PRICE_BAND)));
                $components[] = [
                    'key' => 'precio', 'label' => 'Precio', 'weight' => $weights['precio'],
                    'has_data' => true, 'score' => round($score, 4),
                    'points' => round($weights['precio'] * $score, 1),
                    'raw' => ['delta_pct' => round($delta * 100, 1), 'products' => $pd['n'], 'quotes' => $quotesN],
                    'detail' => 'Costo real ' . number_format(abs($delta * 100), 1) . ' % ' . ($delta >= 0 ? 'bajo' : 'sobre')
                        . ' el promedio de los demás en ' . $pd['n'] . ' producto' . ($pd['n'] === 1 ? '' : 's') . ' con más de una cotización',
                    'reason' => null,
                ];
            } else {
                $components[] = [
                    'key' => 'precio', 'label' => 'Precio', 'weight' => $weights['precio'],
                    'has_data' => false, 'score' => null, 'points' => null,
                    'raw' => ['delta_pct' => null, 'products' => 0, 'quotes' => $quotesN],
                    'detail' => null,
                    'reason' => $quotesN === 0
                        ? 'No tiene cotizaciones vigentes: anota su precio en el comparador'
                        : 'Ningún producto suyo tiene una segunda cotización con la que compararlo',
                ];
            }

            // 2 · PUNTUALIDAD (20) — necesita la fecha prometida en la orden.
            if ($a['promised_orders'] >= self::SCORE_MIN_ORDERS) {
                $score = $a['on_time_orders'] / $a['promised_orders'];
                $pct = round($score * 100);
                $components[] = [
                    'key' => 'puntualidad', 'label' => 'Puntualidad', 'weight' => $weights['puntualidad'],
                    'has_data' => true, 'score' => round($score, 4),
                    'points' => round($weights['puntualidad'] * $score, 1),
                    'raw' => ['on_time' => $a['on_time_orders'], 'promised' => $a['promised_orders'], 'pct' => $pct],
                    'detail' => $a['on_time_orders'] . ' de ' . $a['promised_orders'] . ' entregas llegaron el día prometido (' . $pct . ' %)',
                    'reason' => null,
                ];
            } else {
                $components[] = [
                    'key' => 'puntualidad', 'label' => 'Puntualidad', 'weight' => $weights['puntualidad'],
                    'has_data' => false, 'score' => null, 'points' => null,
                    'raw' => ['on_time' => 0, 'promised' => $a['promised_orders'], 'orders_with_promise' => $a['orders_with_promise']],
                    'detail' => null,
                    'reason' => $a['orders_with_promise'] === 0
                        ? ($a['orders'] === 1
                            ? 'Nadie anota la fecha prometida: su única orden no dice «¿para cuándo?»'
                            : 'Nadie anota la fecha prometida: ninguna de sus ' . $a['orders'] . ' órdenes dice «¿para cuándo?»')
                        : 'Solo ' . $this->plural($a['promised_orders'], 'entrega', 'entregas') . ' con fecha prometida; hacen falta ' . self::SCORE_MIN_ORDERS,
                ];
            }

            // 3 · COMPLETAS (20) — 96.
            if ($a['received_orders'] >= self::SCORE_MIN_ORDERS) {
                $incPct = $a['incomplete_orders'] / $a['received_orders'];
                $score = $this->scoreClamp(1 - $incPct);
                $components[] = [
                    'key' => 'completas', 'label' => 'Completas', 'weight' => $weights['completas'],
                    'has_data' => true, 'score' => round($score, 4),
                    'points' => round($weights['completas'] * $score, 1),
                    'raw' => ['incomplete' => $a['incomplete_orders'], 'received' => $a['received_orders'],
                              'pct' => round($incPct * 100), 'missing_units' => round($a['missing_units'], 2)],
                    'detail' => $a['incomplete_orders'] === 0
                        ? ('Los ' . $a['received_orders'] . ' pedidos recibidos llegaron completos')
                        : ($a['incomplete_orders'] === 1
                            ? ('1 pedido llegó incompleto de ' . $a['received_orders'] . ' (' . round($incPct * 100) . ' %) · '
                               . rtrim(rtrim(number_format($a['missing_units'], 2, '.', ''), '0'), '.') . ' unidades faltantes')
                            : ($a['incomplete_orders'] . ' pedidos llegaron incompletos de ' . $a['received_orders']
                               . ' (' . round($incPct * 100) . ' %) · '
                               . rtrim(rtrim(number_format($a['missing_units'], 2, '.', ''), '0'), '.') . ' unidades faltantes en total')),
                    'reason' => null,
                ];
            } else {
                $components[] = [
                    'key' => 'completas', 'label' => 'Completas', 'weight' => $weights['completas'],
                    'has_data' => false, 'score' => null, 'points' => null,
                    'raw' => ['incomplete' => $a['incomplete_orders'], 'received' => $a['received_orders'],
                              'pct' => null, 'missing_units' => round($a['missing_units'], 2)],
                    'detail' => null,
                    'reason' => $a['received_orders'] === 0
                        ? ($a['orders'] === 1
                            ? 'Su única orden no pasó por recepción'
                            : 'Ninguna de sus ' . $a['orders'] . ' órdenes pasó por recepción')
                        : 'Solo ' . $this->plural($a['received_orders'], 'recepción', 'recepciones') . '; hacen falta ' . self::SCORE_MIN_ORDERS,
                ];
            }

            // 4 · RAPIDEZ (15) — 97.
            $avgDays = $a['days_orders'] > 0 ? round($a['days_sum'] / $a['days_orders'], 1) : null;
            if ($a['days_orders'] >= self::SCORE_MIN_ORDERS && $avgDays !== null) {
                $score = $this->scoreClamp((self::SCORE_SLOW_DAYS - $avgDays) / self::SCORE_SLOW_DAYS);
                $components[] = [
                    'key' => 'rapidez', 'label' => 'Rapidez', 'weight' => $weights['rapidez'],
                    'has_data' => true, 'score' => round($score, 4),
                    'points' => round($weights['rapidez'] * $score, 1),
                    'raw' => ['avg_days' => $avgDays, 'orders' => $a['days_orders']],
                    'detail' => number_format($avgDays, 1) . ' días promedio entre la orden y la recepción ('
                        . $a['days_orders'] . ' entregas)',
                    'reason' => null,
                ];
            } else {
                $components[] = [
                    'key' => 'rapidez', 'label' => 'Rapidez', 'weight' => $weights['rapidez'],
                    'has_data' => false, 'score' => null, 'points' => null,
                    'raw' => ['avg_days' => $avgDays, 'orders' => $a['days_orders']],
                    'detail' => null,
                    'reason' => $a['days_orders'] === 0
                        ? 'Sin recepciones fechadas: no hay de dónde sacar los días'
                        : $this->plural($a['days_orders'], 'entrega', 'entregas') . ': aún no es un promedio (hacen falta ' . self::SCORE_MIN_ORDERS . ')',
                ];
            }

            // 5 · DEVOLUCIONES (10) — hoy no hay de dónde sacarlo: no existe
            // tabla de devolución a proveedor (solo `sale_returns` de cliente
            // e `inventory_scraps` de merma). Sin dato para TODOS: no castiga
            // a nadie y no se rellena con un cero.
            $components[] = [
                'key' => 'devoluciones', 'label' => 'Devoluciones', 'weight' => $weights['devoluciones'],
                'has_data' => false, 'score' => null, 'points' => null,
                'raw' => ['requested' => null, 'accepted' => null],
                'detail' => null,
                'reason' => $returnsTable
                    ? 'El registro de devoluciones a proveedor ya existe, pero el ranking todavía no lo puntúa'
                    : 'No existe registro de devoluciones a proveedor (función 123): vale 0 para todos y no castiga a nadie',
            ];

            // 6 · BONIFICACIONES (5).
            if ($quotesN >= self::SCORE_MIN_QUOTES) {
                $share = $bonusN / $quotesN;
                $score = $this->scoreClamp($share / self::SCORE_BONUS_FULL_SHARE);
                $components[] = [
                    'key' => 'bonificaciones', 'label' => 'Bonificaciones', 'weight' => $weights['bonificaciones'],
                    'has_data' => true, 'score' => round($score, 4),
                    'points' => round($weights['bonificaciones'] * $score, 1),
                    'raw' => ['with_bonus' => $bonusN, 'quotes' => $quotesN, 'share_pct' => round($share * 100)],
                    'detail' => 'Bonifica en ' . $bonusN . ' de las ' . $quotesN . ' cotizaciones vigentes ('
                        . round($share * 100) . ' %)',
                    'reason' => null,
                ];
            } else {
                $components[] = [
                    'key' => 'bonificaciones', 'label' => 'Bonificaciones', 'weight' => $weights['bonificaciones'],
                    'has_data' => false, 'score' => null, 'points' => null,
                    'raw' => ['with_bonus' => $bonusN, 'quotes' => $quotesN, 'share_pct' => null],
                    'detail' => null,
                    'reason' => $quotesN === 0
                        ? 'Sin cotizaciones vigentes'
                        : 'Solo ' . $this->plural($quotesN, 'cotización', 'cotizaciones') . '; hacen falta ' . self::SCORE_MIN_QUOTES,
                ];
            }

            // ── La nota: SOLO sobre el peso de lo que sí tiene dato ───────
            $earned = 0.0; $scoredWeight = 0;
            foreach ($components as $c) {
                if (! $c['has_data']) { continue; }
                $earned += $c['weight'] * $c['score'];
                $scoredWeight += $c['weight'];
            }
            $score = $scoredWeight > 0 ? (int) round(100 * $earned / $scoredWeight) : null;

            $shortfalls = array_values($a['shortfalls']);
            usort($shortfalls, function ($x, $y) { return $y['missing'] <=> $x['missing']; });
            $shortfalls = array_slice($shortfalls, 0, 6);
            foreach ($shortfalls as $i => $s) {
                $shortfalls[$i]['product'] = isset($productNames[$s['product_id']]) ? $productNames[$s['product_id']] : ('Producto #' . $s['product_id']);
                $shortfalls[$i]['ordered'] = round($s['ordered'], 2);
                $shortfalls[$i]['accepted'] = round($s['accepted'], 2);
                $shortfalls[$i]['missing'] = round($s['missing'], 2);
            }

            $rows[] = [
                'id'             => $pid,
                'name'           => $prov->name,
                'ruc'            => isset($prov->ruc) ? $prov->ruc : null,
                'score'          => $score,
                'partial'        => $score !== null && $scoredWeight < 100,
                'scored_weight'  => $scoredWeight,
                'earned_points'  => round($earned, 1),
                'components'     => $components,
                'orders'         => $a['orders'],
                'received_orders'=> $a['received_orders'],
                'deliveries'     => [
                    'orders'            => $a['orders'],
                    'received_orders'   => $a['received_orders'],
                    'incomplete_orders' => $a['incomplete_orders'],
                    'incomplete_pct'    => $a['received_orders'] > 0 ? round(100 * $a['incomplete_orders'] / $a['received_orders']) : null,
                    'missing_units'     => round($a['missing_units'], 2),
                    'avg_days'          => $avgDays,
                    'days_orders'       => $a['days_orders'],
                    'enough'            => $a['received_orders'] >= self::SCORE_MIN_ORDERS,
                    'shortfalls'        => $shortfalls,
                ],
                'agreement'      => $this->providerAgreement($prov),
            ];
        }

        // Orden del ranking: primero los que tienen nota (mayor a menor),
        // después los que no la tienen (por nombre). Nunca al revés.
        usort($rows, function ($x, $y) {
            if (($x['score'] === null) !== ($y['score'] === null)) { return $x['score'] === null ? 1 : -1; }
            if ($x['score'] !== null && $x['score'] !== $y['score']) { return $y['score'] - $x['score']; }
            if ($x['orders'] !== $y['orders']) { return $y['orders'] - $x['orders']; }
            return strcasecmp((string) $x['name'], (string) $y['name']);
        });
        foreach ($rows as $i => $r) { $rows[$i]['rank'] = $r['score'] === null ? null : ($i + 1); }

        // ── KPIs de cabecera ──────────────────────────────────────────────
        $scored = array_values(array_filter($rows, function ($r) { return $r['score'] !== null; }));
        $withIncomplete = array_values(array_filter($rows, function ($r) { return $r['deliveries']['incomplete_pct'] !== null && $r['deliveries']['enough']; }));
        usort($withIncomplete, function ($x, $y) { return $y['deliveries']['incomplete_pct'] <=> $x['deliveries']['incomplete_pct']; });
        $withDays = array_values(array_filter($rows, function ($r) { return $r['deliveries']['avg_days'] !== null && $r['deliveries']['days_orders'] >= self::SCORE_MIN_ORDERS; }));
        usort($withDays, function ($x, $y) { return $x['deliveries']['avg_days'] <=> $y['deliveries']['avg_days']; });
        $recorded = count(array_filter($rows, function ($r) { return $r['agreement']['recorded']; }));

        $receivedOrders = 0;
        foreach ($rows as $r) { $receivedOrders += $r['received_orders']; }
        $totalOrders = 0;
        foreach ($rows as $r) { $totalOrders += $r['orders']; }

        return response()->json([
            'period' => [
                'months' => $months,
                'from'   => $from->toDateString(),
                'to'     => now()->toDateString(),
            ],
            'weights'    => $weights,
            'min_orders' => self::SCORE_MIN_ORDERS,
            'min_quotes' => self::SCORE_MIN_QUOTES,
            'orders'     => [
                // La carga directa de compra (PurchaseController@store) NO crea
                // recepción: esas órdenes no aportan días ni faltantes. Por eso
                // la cabecera muestra las dos cifras.
                'total'    => $totalOrders,
                'received' => $receivedOrders,
            ],
            'providers'  => $rows,
            'kpis'       => [
                'best'             => count($scored) ? ['id' => $scored[0]['id'], 'name' => $scored[0]['name'], 'score' => $scored[0]['score'], 'orders' => $scored[0]['orders'], 'partial' => $scored[0]['partial']] : null,
                'worst_incomplete' => count($withIncomplete) ? [
                    'id' => $withIncomplete[0]['id'], 'name' => $withIncomplete[0]['name'],
                    'pct' => $withIncomplete[0]['deliveries']['incomplete_pct'],
                    'incomplete' => $withIncomplete[0]['deliveries']['incomplete_orders'],
                    'received' => $withIncomplete[0]['deliveries']['received_orders'],
                ] : null,
                'fastest'          => count($withDays) ? [
                    'id' => $withDays[0]['id'], 'name' => $withDays[0]['name'],
                    'avg_days' => $withDays[0]['deliveries']['avg_days'],
                    'orders' => $withDays[0]['deliveries']['days_orders'],
                ] : null,
                'agreements'       => ['recorded' => $recorded, 'total' => count($rows)],
            ],
            'unavailable' => [
                ['key' => 'devoluciones', 'label' => 'Devoluciones',
                 'reason' => $returnsTable
                     ? 'El registro de devoluciones a proveedor ya existe, pero el ranking todavía no lo puntúa.'
                     : 'No existe tabla de devolución a proveedor. Llega con la función 123.'],
                ['key' => 'puntualidad', 'label' => 'Puntualidad',
                 'reason' => 'purchase_orders.expected_delivery_date existe, pero ninguna pantalla pregunta «¿para cuándo lo prometió?».'],
            ],
        ]);
    }

    /**
     * PUT /purchases/providers/{id}/agreement   (función 125)
     *
     * Lo escribe el dueño; no se deduce de nada. Todo es opcional y `null`
     * borra el dato en vez de guardar un cero mentiroso.
     */
    public function updateProviderAgreement(Request $request, $id)
    {
        $request->validate([
            'credit_days'               => 'nullable|integer|min:0|max:365',
            'delivery_days'             => 'nullable|integer|min:0|max:365',
            'delivery_weekdays'         => 'nullable|array',
            'delivery_weekdays.*'       => 'integer|min:1|max:7',
            'accepts_returns'           => 'nullable|boolean',
            'return_days_before_expiry' => 'nullable|integer|min:0|max:1095',
            'bonus_buy_qty'             => 'nullable|numeric|min:0',
            'bonus_free_qty'            => 'nullable|numeric|min:0',
            'min_order_amount'          => 'nullable|numeric|min:0',
            'sales_rep'                 => 'nullable|string|max:255',
            'notes'                     => 'nullable|string|max:2000',
        ]);

        $q = DB::table('providers')->where('id', (int) $id);
        $this->applyTenant($q, 'providers');
        $provider = $q->first();
        if (! $provider) { return response()->json(['message' => 'Proveedor no encontrado en esta empresa.'], 404); }

        $data = ['updated_at' => now()];

        if ($request->has('credit_days')) {
            $days = $request->input('credit_days');
            // El crédito vive en `payment_terms` (texto libre que ya lee el
            // resto del sistema): se escribe normalizado, no se duplica.
            $this->addIfColumn($data, 'providers', 'payment_terms',
                $days === null || $days === '' ? null : $this->formatCreditDays((int) $days));
        }
        if ($request->has('delivery_days')) {
            $d = $request->input('delivery_days');
            $this->addIfColumn($data, 'providers', 'delivery_days', ($d === null || $d === '') ? null : (int) $d);
        }
        if ($request->has('delivery_weekdays')) {
            $days = $this->parseWeekdays(implode(',', (array) $request->input('delivery_weekdays', [])));
            $this->addIfColumn($data, 'providers', 'delivery_weekdays', count($days) ? implode(',', $days) : null);
        }
        if ($request->has('accepts_returns')) {
            $v = $request->input('accepts_returns');
            $this->addIfColumn($data, 'providers', 'accepts_returns', $v === null || $v === '' ? null : (bool) $request->boolean('accepts_returns'));
        }
        foreach ([
            'return_days_before_expiry' => 'int',
            'bonus_buy_qty'             => 'float',
            'bonus_free_qty'            => 'float',
            'min_order_amount'          => 'float',
        ] as $field => $cast) {
            if (! $request->has($field)) { continue; }
            $v = $request->input($field);
            $val = ($v === null || $v === '') ? null : ($cast === 'int' ? (int) $v : (float) $v);
            $this->addIfColumn($data, 'providers', $field, $val);
        }
        if ($request->has('sales_rep')) {
            $this->addIfColumn($data, 'providers', 'commercial_contact', $request->input('sales_rep') ?: null);
        }
        if ($request->has('notes')) {
            $this->addIfColumn($data, 'providers', 'notes', $request->input('notes') ?: null);
        }
        // Una bonificación solo es real si se paga algo Y se regala algo.
        if (array_key_exists('bonus_buy_qty', $data) || array_key_exists('bonus_free_qty', $data)) {
            $buy = array_key_exists('bonus_buy_qty', $data) ? $data['bonus_buy_qty'] : (isset($provider->bonus_buy_qty) ? (float) $provider->bonus_buy_qty : null);
            $free = array_key_exists('bonus_free_qty', $data) ? $data['bonus_free_qty'] : (isset($provider->bonus_free_qty) ? (float) $provider->bonus_free_qty : null);
            if (! ($buy > 0 && $free > 0)) {
                $this->addIfColumn($data, 'providers', 'bonus_buy_qty', null);
                $this->addIfColumn($data, 'providers', 'bonus_free_qty', null);
            }
        }
        $this->addIfColumn($data, 'providers', 'agreements_updated_at', now());

        DB::table('providers')->where('id', (int) $id)->update($data);
        $this->audit($request, 'provider', (int) $id, 'agreement_updated', $data);

        $fresh = DB::table('providers')->where('id', (int) $id)->first();
        return response()->json([
            'provider'  => ['id' => (int) $id, 'name' => $fresh->name],
            'agreement' => $this->providerAgreement($fresh),
        ]);
    }
}
