<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use App\Services\PromotionEngine;
use App\Support\AislamientoEmpresa;

class SaleAdvancedController extends Controller
{
    public function dashboard(Request $request)
    {
        $exportMode = $request->boolean('export', false);
        $limit = $exportMode
            ? max(1000, min(10000, (int) $request->query('limit', 10000)))
            : min(100, max(1, (int)$request->query('limit', 30)));
        $filters = $this->filters($request);
        $quotations = $this->attachQuoteItems($this->filtered('sale_quotations', $filters, $limit, 'code')->get());
        $orders = $this->attachOrderItems($this->filtered('sale_orders_advanced', $filters, $limit, 'so_number')->get());
        $invoices = $this->attachInvoiceItems($this->filtered('sale_invoices_advanced', $filters, $limit, 'code')->get());
        $deliveries = $this->filtered('sale_deliveries_advanced', $filters, $limit, 'code')->get();
        $sales = Schema::hasTable('sales') ? $this->scopeCompany(DB::table('sales'), 'sales')->orderByDesc('id')->limit($limit)->get() : collect();
        if (Schema::hasTable('sale_items') && $sales->count()) {
            $saleItems = DB::table('sale_items')->whereIn('sale_id', $sales->pluck('id')->all())->get()->groupBy('sale_id');
            $sales = $sales->map(function ($row) use ($saleItems) { $row->items = array_values(($saleItems[$row->id] ?? collect())->toArray()); return $row; });
        }
        $creditNotes = Schema::hasTable('sale_credit_notes') ? $this->scopeCompany(DB::table('sale_credit_notes'), 'sale_credit_notes')->orderByDesc('id')->limit($limit)->get() : collect();
        if (Schema::hasTable('sale_credit_note_items') && $creditNotes->count()) {
            $creditNoteItems = DB::table('sale_credit_note_items')->whereIn('credit_note_id', $creditNotes->pluck('id')->all())->get()->groupBy('credit_note_id');
            $creditNotes = $creditNotes->map(function ($row) use ($creditNoteItems) { $row->items = array_values(($creditNoteItems[$row->id] ?? collect())->toArray()); return $row; });
        }
        $debitNotes = Schema::hasTable('sale_debit_notes') ? $this->scopeCompany(DB::table('sale_debit_notes'), 'sale_debit_notes')->orderByDesc('id')->limit($limit)->get() : collect();
        if (Schema::hasTable('sale_debit_note_items') && $debitNotes->count()) {
            $debitNoteItems = DB::table('sale_debit_note_items')->whereIn('debit_note_id', $debitNotes->pluck('id')->all())->get()->groupBy('debit_note_id');
            $debitNotes = $debitNotes->map(function ($row) use ($debitNoteItems) { $row->items = array_values(($debitNoteItems[$row->id] ?? collect())->toArray()); return $row; });
        }
        return response()->json([
            'sales' => $sales,
            'quotations' => $quotations,
            'orders' => $orders,
            // Fuga entre empresas (auditoría 26-09-2026): estas cinco lecturas
            // iban sin filtro y servían tarifas, suscripciones, adjuntos, la
            // bitácora (usuario, IP, user-agent) y el kardex de OTRAS empresas.
            // Ninguna de esas tablas tiene company_id: se acotan por su padre.
            'pricelists' => Schema::hasTable('sale_pricelists') ? $this->scopePricelists(DB::table('sale_pricelists'))->orderByDesc('id')->limit($limit)->get() : [],
            'promotions' => Schema::hasTable('sale_promotions') ? $this->scopePromos(DB::table('sale_promotions'))->orderByDesc('id')->limit($limit)->get() : [],
            'subscriptions' => Schema::hasTable('sale_subscriptions') ? AislamientoEmpresa::sinDueno(DB::table('sale_subscriptions'))->orderByDesc('id')->limit($limit)->get() : [],
            'deliveries' => $deliveries,
            'invoices' => $invoices,
            'credit_notes' => $creditNotes,
            'debit_notes' => $debitNotes,
            'attachments' => Schema::hasTable('sale_document_attachments') ? AislamientoEmpresa::porPadre(DB::table('sale_document_attachments'), 'sale_document_attachments.uploaded_by', 'users')->orderByDesc('id')->limit(80)->get() : [],
            'audit' => Schema::hasTable('sale_audit_events') ? AislamientoEmpresa::porPadre(DB::table('sale_audit_events'), 'sale_audit_events.user_id', 'users')->orderByDesc('id')->limit(120)->get() : [],
            'inventory_movements' => Schema::hasTable('inventory_movements') ? AislamientoEmpresa::porPadre(DB::table('inventory_movements'), 'inventory_movements.product_id', 'products')->whereIn('type', ['salida_venta','reserva_venta','entrega_venta','devolucion_cliente','devolucion_anulacion_venta'])->orderByDesc('id')->limit(120)->get() : [],
            'kpis' => [
                'pos_total' => Schema::hasTable('sales') ? (float) $this->scopeCompany(DB::table('sales'),'sales')->where('status','<>','anulado')->sum('total') : 0,
                'quotation_total' => Schema::hasTable('sale_quotations') ? (float) $this->scopeCompany(DB::table('sale_quotations'),'sale_quotations')->whereNotIn('status',['cancelada'])->sum('total') : 0,
                'order_total' => Schema::hasTable('sale_orders_advanced') ? (float) $this->scopeCompany(DB::table('sale_orders_advanced'),'sale_orders_advanced')->whereNotIn('status',['cancelada'])->sum('total') : 0,
                'sunat_pending' => Schema::hasTable('sale_invoices_advanced') ? $this->scopeCompany(DB::table('sale_invoices_advanced'),'sale_invoices_advanced')->where('sunat_status','<>','aceptado')->count() : 0,
                'credit_note_total' => Schema::hasTable('sale_credit_notes') ? (float) $this->scopeCompany(DB::table('sale_credit_notes'),'sale_credit_notes')->where('status','<>','anulada')->sum('total') : 0,
                'credit_note_count' => Schema::hasTable('sale_credit_notes') ? $this->scopeCompany(DB::table('sale_credit_notes'),'sale_credit_notes')->where('status','<>','anulada')->count() : 0,
                'debit_note_total' => Schema::hasTable('sale_debit_notes') ? (float) $this->scopeCompany(DB::table('sale_debit_notes'),'sale_debit_notes')->where('status','<>','anulada')->sum('total') : 0,
                'debit_note_count' => Schema::hasTable('sale_debit_notes') ? $this->scopeCompany(DB::table('sale_debit_notes'),'sale_debit_notes')->where('status','<>','anulada')->count() : 0,
                'delivery_pending' => Schema::hasTable('sale_deliveries_advanced') ? $this->scopeCompany(DB::table('sale_deliveries_advanced'),'sale_deliveries_advanced')->where('status','<>','entregado')->count() : 0,
            ],
            'meta' => ['limit'=>$limit,'filters'=>$filters],
        ]);
    }

    public function storePricelist(Request $request) { $request->validate(['name'=>'required|string','discount_percent'=>'nullable|numeric|min:0|max:100']); if($ajena=$this->pricelistRefsAjenas($request)) return $ajena; $id=DB::table('sale_pricelists')->insertGetId(['name'=>$request->input('name'),'customer_type'=>$request->input('customer_type'),'currency'=>$request->input('currency','PEN'),'min_qty'=>(float)$request->input('min_qty',1),'discount_percent'=>(float)$request->input('discount_percent', $request->input('discount',0)),'season'=>$request->input('season'),'rule'=>$request->input('rule'),'active'=>$request->input('active',true)?true:false,'product_id'=>$request->input('product_id'),'category_id'=>$request->input('category_id'),'valid_from'=>$request->input('valid_from', date('Y-m-d')),'valid_until'=>$request->input('valid_until'),'price_override'=>$request->input('price_override'),'history_json'=>json_encode([['event'=>'created','at'=>now()->toIso8601String()]]),'created_at'=>now(),'updated_at'=>now()]); $this->audit($request,'sale_pricelist',$id,'created'); return response()->json(DB::table('sale_pricelists')->where('id',$id)->first(),201); }
    /**
     * IDOR (auditoría 26-09-2026): buscaba la tarifa por id a secas, así que
     * una empresa editaba la tarifa de otra con sólo adivinar el número. Ahora
     * se busca entre las visibles para la empresa (scopePricelists: por dueño
     * del producto o de la categoría) y lo ajeno responde el mismo 404.
     */
    public function updatePricelist(Request $request,$id) { $old=$this->scopePricelists(DB::table('sale_pricelists'))->where('sale_pricelists.id',$id)->first(); if(!$old) return response()->json(['message'=>'Tarifa no encontrada.'],404); if($ajena=$this->pricelistRefsAjenas($request)) return $ajena; $data=$request->only(['name','customer_type','currency','season','rule','product_id','category_id','valid_from','valid_until','price_override']); foreach(['min_qty','discount_percent'] as $n){ if($request->has($n)) $data[$n]=(float)$request->input($n); } if($request->has('active')) $data['active']=$request->input('active')?true:false; $data['updated_at']=now(); DB::table('sale_pricelists')->where('id',$id)->update($data); $this->audit($request,'sale_pricelist',$id,'updated',$data); return response()->json(DB::table('sale_pricelists')->where('id',$id)->first()); }

    public function activePromotions(Request $request, PromotionEngine $engine)
    {
        if ($request->filled('coupon') || $request->filled('promotion_ids')) {
            return response()->json($engine->eligiblePromotions([
                'coupon_code' => $request->query('coupon'),
                'auto_apply' => $request->query('auto_apply', true),
                'promotion_ids' => $request->query('promotion_ids') ? explode(',', $request->query('promotion_ids')) : [],
            ]));
        }
        $today = date('Y-m-d');
        $q = $this->scopePromos(DB::table('sale_promotions'))->where('status', 'activo');
        if (Schema::hasColumn('sale_promotions', 'valid_from')) $q->where(function($qq) use($today){ $qq->whereNull('valid_from')->orWhere('valid_from','<=',$today); });
        if (Schema::hasColumn('sale_promotions', 'valid_until')) $q->where(function($qq) use($today){ $qq->whereNull('valid_until')->orWhere('valid_until','>=',$today); });
        if (Schema::hasColumn('sale_promotions', 'priority')) $q->orderByDesc('priority');
        return response()->json($q->orderByDesc('id')->limit(100)->get());
    }

    public function applyCartPromotions(Request $request, PromotionEngine $engine)
    {
        $items = $request->input('items', []);
        if (! is_array($items) || ! count($items)) return response()->json(['message' => 'Carrito vacío.'], 422);
        $context = $request->input('context', []);
        if (! is_array($context)) $context = [];
        $context['coupon_code'] = $request->input('coupon_code', $context['coupon_code'] ?? null);
        $context['promotion_ids'] = $request->input('promotion_ids', $context['promotion_ids'] ?? []);
        $context['auto_apply'] = $request->input('auto_apply', $context['auto_apply'] ?? true);
        $quote = $engine->quote($items, $context);
        return response()->json($quote);
    }

    /**
     * Aísla promos por empresa (pod micro multi-tenant): las de la empresa
     * activa + las legadas sin company_id (instancias dedicadas antiguas).
     * Sin tenant resuelto: solo legadas (falla cerrado hacia lo global).
     */
    private function scopePromos($q)
    {
        if (! Schema::hasColumn('sale_promotions', 'company_id')) return $q;
        $tid = app()->bound('tenant') ? (app('tenant')->id ?? null) : null;
        return $q->where(function ($qq) use ($tid) {
            $qq->whereNull('sale_promotions.company_id');
            if ($tid !== null) $qq->orWhere('sale_promotions.company_id', $tid);
        });
    }

    /**
     * `sale_pricelists` no tiene company_id: la tarifa es de la empresa dueña
     * de su producto o de su categoría. Una tarifa sin ninguno de los dos no
     * es atribuible y sólo se sirve en una base de una sola empresa.
     */
    private function scopePricelists($q)
    {
        if (AislamientoEmpresa::unicaEmpresa()) return AislamientoEmpresa::sinDueno($q);
        if (AislamientoEmpresa::tenantId() === null) return $q->whereRaw('1 = 0');
        return $q->where(function ($w) {
            $w->where(function ($p) { AislamientoEmpresa::porPadre($p->whereNotNull('sale_pricelists.product_id'), 'sale_pricelists.product_id', 'products'); })
              ->orWhere(function ($c) { AislamientoEmpresa::porPadre($c->whereNotNull('sale_pricelists.category_id'), 'sale_pricelists.category_id', 'categories'); });
        });
    }

    /**
     * El dueño de una tarifa es el de su producto o su categoría: aceptar el
     * id de un producto AJENO sería regalarle la tarifa a otra empresa (o
     * colarse en la suya). 422 si alguno no es de la empresa activa.
     */
    private function pricelistRefsAjenas(Request $request)
    {
        foreach (['product_id' => 'products', 'category_id' => 'categories'] as $campo => $tabla) {
            $valor = $request->input($campo);
            if ($valor === null || $valor === '') continue;
            if (! Schema::hasTable($tabla)) continue;
            $propio = AislamientoEmpresa::propiasOLegado(DB::table($tabla)->where($tabla . '.id', (int) $valor), $tabla)->exists();
            if (! $propio) return response()->json(['message' => $campo === 'product_id' ? 'Producto no encontrado.' : 'Categoría no encontrada.'], 422);
        }
        return null;
    }

    public function storePromotion(Request $request)
    {
        $request->validate(['code'=>'required|string']);
        $data = $this->promotionPayload($request);
        $data['code'] = strtoupper(trim($request->input('code')));
        if (Schema::hasColumn('sale_promotions', 'company_id')) {
            $data['company_id'] = app()->bound('tenant') ? (app('tenant')->id ?? null) : null;
        }
        // `code` es UNIQUE global: en el pod compartido dos boticas pueden
        // chocar. Aviso claro en vez de un 500 de constraint.
        if (DB::table('sale_promotions')->whereRaw('upper(code) = ?', [$data['code']])->exists()) {
            return response()->json(['message' => 'Ese código de promoción ya está en uso. Elige otro (p. ej. agrega tus iniciales).'], 422);
        }
        $data['used_count'] = 0;
        $data['audit_json'] = json_encode([['event'=>'created','at'=>now()->toIso8601String()]]);
        $data['created_at'] = now();
        $data['updated_at'] = now();
        $id = DB::table('sale_promotions')->insertGetId($data);
        $this->audit($request,'sale_promotion',$id,'created',$data);
        return response()->json(DB::table('sale_promotions')->where('id',$id)->first(),201);
    }

    public function updatePromotion(Request $request, $id)
    {
        $promo = $this->scopePromos(DB::table('sale_promotions'))->where('id',$id)->first();
        if (! $promo) return response()->json(['message'=>'Promoción no encontrada.'],404);
        $data = $this->promotionPayload($request, true);
        if ($request->filled('code')) $data['code'] = strtoupper(trim($request->input('code')));
        $data['updated_at'] = now();
        DB::table('sale_promotions')->where('id',$id)->update($data);
        $this->audit($request,'sale_promotion',$id,'updated',$data);
        return response()->json(DB::table('sale_promotions')->where('id',$id)->first());
    }

    public function deletePromotion(Request $request, $id)
    {
        $promo = $this->scopePromos(DB::table('sale_promotions'))->where('id', $id)->first();
        if (! $promo) return response()->json(['message' => 'Promoción no encontrada.'], 404);
        DB::table('sale_promotions')->where('id', $id)->delete();
        $this->audit($request, 'sale_promotion', $id, 'deleted', ['code' => $promo->code ?? null]);
        return response()->json(['deleted' => true]);
    }

    public function validatePromotion(Request $request, PromotionEngine $engine)
    {
        $code = strtoupper(trim((string)$request->input('code')));
        // `code` es único en toda la base: sin acotar, una empresa leía (y
        // aplicaba) el cupón de otra. Mismo criterio que activePromotions.
        $promo = $this->scopePromos(DB::table('sale_promotions'))->whereRaw('upper(code) = ?', [$code])->first();
        if(!$promo) return response()->json(['valid'=>false,'message'=>'Cupón no encontrado.'],404);
        if($promo->status!=='activo') return response()->json(['valid'=>false,'message'=>'Cupón inactivo.'],422);
        if(isset($promo->valid_until) && $promo->valid_until && $promo->valid_until < date('Y-m-d')) return response()->json(['valid'=>false,'message'=>'Cupón vencido.'],422);
        if(isset($promo->max_uses) && $promo->max_uses && $promo->used_count >= $promo->max_uses) return response()->json(['valid'=>false,'message'=>'Cupón agotado.'],422);
        $quote = [];
        if (is_array($request->input('items'))) {
            $quote = $engine->quote($request->input('items'), ['coupon_code' => $code, 'auto_apply' => false, 'loyalty_enabled' => $request->input('loyalty_enabled', false)]);
        }
        return response()->json(['valid'=>true,'promotion'=>$promo,'discount_percent'=>(float)($promo->discount_percent ?? 0),'quote'=>$quote]);
    }



    private function promotionPayload(Request $request, $partial = false)
    {
        $fields = [
            'type','description','value','valid_from','valid_until','status','name','apply_mode','reward_type','scope_type','loyalty_level','notes'
        ];
        $data = [];
        foreach ($fields as $f) {
            if (! $partial || $request->has($f)) $data[$f] = $request->input($f, $this->promotionDefault($f));
        }
        foreach (['discount_percent','discount_amount','max_discount_amount','min_qty','min_amount','buy_qty','pay_qty','free_qty','bundle_price','points_multiplier'] as $f) {
            if (! $partial || $request->has($f)) $data[$f] = $request->input($f) === null || $request->input($f) === '' ? null : (float) $request->input($f);
        }
        foreach (['priority','max_uses','customer_limit'] as $f) {
            if (! $partial || $request->has($f)) $data[$f] = $request->input($f) === null || $request->input($f) === '' ? null : (int) $request->input($f);
        }
        foreach (['stackable','auto_apply','requires_loyalty'] as $f) {
            if (! $partial || $request->has($f)) $data[$f] = $request->input($f, $f === 'auto_apply') ? true : false;
        }
        if (! $partial || $request->has('product_ids')) $data['product_ids_json'] = json_encode(array_values(array_filter(array_map('intval', (array)$request->input('product_ids', [])))));
        if (! $partial || $request->has('category_ids')) $data['category_ids_json'] = json_encode(array_values(array_filter(array_map('intval', (array)$request->input('category_ids', [])))));
        if (! $partial) {
            $data['type'] = $data['type'] ?: 'promotion';
            $data['apply_mode'] = $data['apply_mode'] ?: 'auto';
            $data['reward_type'] = $data['reward_type'] ?: ($data['type'] === 'coupon' ? 'percent' : 'percent');
            $data['scope_type'] = $data['scope_type'] ?: 'all';
            $data['status'] = $data['status'] ?: 'activo';
            $data['valid_from'] = $data['valid_from'] ?: date('Y-m-d');
            $data['discount_percent'] = $data['discount_percent'] ?? 0;
            $data['discount_amount'] = $data['discount_amount'] ?? 0;
            $data['min_qty'] = $data['min_qty'] ?? 0;
            $data['min_amount'] = $data['min_amount'] ?? 0;
            $data['priority'] = $data['priority'] ?? 10;
            $data['points_multiplier'] = $data['points_multiplier'] ?? 1;
        }
        return $data;
    }

    private function promotionDefault($field)
    {
        $defaults = ['type'=>'promotion','apply_mode'=>'auto','reward_type'=>'percent','scope_type'=>'all','status'=>'activo','valid_from'=>date('Y-m-d')];
        return $defaults[$field] ?? null;
    }

    public function createQuotation(Request $request) { $items=$request->input('items',[]); if(!is_array($items)||!count($items)) return response()->json(['message'=>'Cotización sin items.'],422); return DB::transaction(function() use($request,$items){ $calc=$this->calculateItems($items); $id=DB::table('sale_quotations')->insertGetId($this->withCompanyId('sale_quotations',['code'=>$request->input('code','COT-'.date('Ymd-His')),'customer_name'=>$request->input('customer_name',$request->input('customer')),'customer_document'=>$request->input('customer_document'),'customer_email'=>$request->input('customer_email',$request->input('email')),'template'=>$request->input('template'),'status'=>'borrador','valid_until'=>$request->input('valid_until'),'subtotal'=>$calc['subtotal'],'discount'=>(float)$request->input('discount',0),'igv'=>$calc['igv'],'total'=>$calc['total'],'signed'=>false,'paid'=>false,'portal_token'=>Str::random(40),'notes'=>$request->input('notes'),'source_channel'=>$request->input('source_channel','mostrador'),'created_at'=>now(),'updated_at'=>now()])); foreach($calc['items'] as $it) $this->insertQuoteItem($id,$it); $this->audit($request,'quotation',$id,'created'); $this->chatter($request,$id,null,'nota','Cotización creada por API.'); return response()->json($this->quotation($id),201); }); }
    public function updateQuotation(Request $request,$id) { $q=$this->ownedQuotation($id); if(!$q) return response()->json(['message'=>'Cotización no encontrada.'],404); if(in_array($q->status,['convertida','cancelada'])) return response()->json(['message'=>'No se puede editar una cotización convertida/cancelada.'],422); return DB::transaction(function() use($request,$id){ $data=$request->only(['customer_name','customer_document','customer_email','template','valid_until','notes']); $data['updated_at']=now(); DB::table('sale_quotations')->where('id',$id)->update($data); if($request->has('items')){ DB::table('sale_quotation_items')->where('quotation_id',$id)->delete(); $calc=$this->calculateItems($request->input('items',[])); foreach($calc['items'] as $it) $this->insertQuoteItem($id,$it); DB::table('sale_quotations')->where('id',$id)->update(['subtotal'=>$calc['subtotal'],'igv'=>$calc['igv'],'total'=>$calc['total'],'updated_at'=>now()]); } $this->audit($request,'quotation',$id,'updated'); return response()->json($this->quotation($id)); }); }
    public function sendQuotation(Request $request,$id) { $q=$this->ownedQuotation($id); if(!$q) return response()->json(['message'=>'Cotización no encontrada.'],404); if($q->status==='cancelada') return response()->json(['message'=>'Cotización cancelada.'],422); DB::table('sale_quotations')->where('id',$id)->update(['status'=>'enviada','sent_at'=>now(),'updated_at'=>now()]); $this->audit($request,'quotation',$id,'sent'); $this->chatter($request,$id,null,'correo','Cotización enviada.'); return response()->json($this->quotation($id)); }
    public function signQuotation(Request $request,$id) { if(!$this->ownedQuotation($id)) return response()->json(['message'=>'Cotización no encontrada.'],404); DB::table('sale_quotations')->where('id',$id)->update(['signed'=>true,'signed_at'=>now(),'status'=>'firmada','updated_at'=>now()]); $this->audit($request,'quotation',$id,'signed'); $this->chatter($request,$id,null,'firma','Firma electrónica registrada.'); return response()->json($this->quotation($id)); }
    public function payQuotation(Request $request,$id) { if(!$this->ownedQuotation($id)) return response()->json(['message'=>'Cotización no encontrada.'],404); DB::table('sale_quotations')->where('id',$id)->update(['paid'=>true,'paid_at'=>now(),'status'=>'pagada','updated_at'=>now()]); $this->audit($request,'quotation',$id,'paid'); $this->chatter($request,$id,null,'pago','Pago registrado.'); return response()->json($this->quotation($id)); }
    public function cancelQuotation(Request $request,$id) { if(!$this->ownedQuotation($id)) return response()->json(['message'=>'Cotización no encontrada.'],404); DB::table('sale_quotations')->where('id',$id)->update(['status'=>'cancelada','cancelled_at'=>now(),'cancel_reason'=>$request->input('reason'),'updated_at'=>now()]); $this->audit($request,'quotation',$id,'cancelled',['reason'=>$request->input('reason')]); return response()->json($this->quotation($id)); }

    public function convertQuotation(Request $request,$id) { $q=$this->ownedQuotation($id); if(!$q) return response()->json(['message'=>'Cotización no encontrada.'],404); if($q->status==='convertida') return response()->json(['message'=>'Cotización ya convertida.'],422); if($q->valid_until && $q->valid_until < date('Y-m-d')) return response()->json(['message'=>'Cotización vencida.'],422); $items=DB::table('sale_quotation_items')->where('quotation_id',$id)->get(); return DB::transaction(function() use($request,$q,$items,$id){ $soId=DB::table('sale_orders_advanced')->insertGetId(['quotation_id'=>$q->id,'so_number'=>'SO-'.date('Ymd-His'),'customer_name'=>$q->customer_name,'customer_document'=>$q->customer_document,'customer_email'=>$q->customer_email,'status'=>'confirmada','invoice_policy'=>$request->input('invoice_policy','delivered_qty'),'stock_reserved'=>false,'delivery_status'=>'por_preparar','invoice_status'=>'por_facturar','payment_status'=>$q->paid?'pagado':'pendiente','total'=>$q->total,'margin'=>$q->total*0.28,'salesperson'=>$request->user()->name ?? null,'items_json'=>json_encode($items),'created_at'=>now(),'updated_at'=>now()]); foreach($items as $it){ DB::table('sale_order_items')->insert(['sale_order_id'=>$soId,'product_id'=>$it->product_id,'product_name'=>$it->product_name,'qty'=>$it->qty,'unit_price'=>$it->unit_price,'total'=>$it->total,'created_at'=>now(),'updated_at'=>now()]); } DB::table('sale_quotations')->where('id',$id)->update(['status'=>'convertida','updated_at'=>now()]); $this->audit($request,'sale_order',$soId,'created_from_quote',['quotation_id'=>$id]); $this->chatter($request,$id,$soId,'orden','Cotización convertida en orden de venta.'); return response()->json($this->order($soId),201); }); }

    public function listOrders(Request $request) { $limit=min(100,max(1,(int)$request->query('limit',30))); return response()->json($this->attachOrderItems($this->filtered('sale_orders_advanced',$this->filters($request),$limit,'so_number')->get())); }
    public function showOrder($id) { $o=$this->order($id); if(!$o) return response()->json(['message'=>'Orden no encontrada.'],404); return response()->json($o); }
    public function reserveStock(Request $request,$id) { $so=$this->ownedOrder($id); if(!$so) return response()->json(['message'=>'Orden no encontrada.'],404); if($so->stock_reserved) return response()->json($this->order($id)); return DB::transaction(function() use($request,$id){ $items=DB::table('sale_order_items')->where('sale_order_id',$id)->get(); foreach($items as $it){ $alloc=$this->allocateLots((int)$it->product_id,(float)$it->qty,'reserva_venta',$id,$request); DB::table('sale_order_items')->where('id',$it->id)->update(['reserved_qty'=>$it->qty,'lots_json'=>json_encode($alloc),'updated_at'=>now()]); } DB::table('sale_orders_advanced')->where('id',$id)->update(['stock_reserved'=>true,'reserved_at'=>now(),'status'=>'reservado','updated_at'=>now()]); $this->audit($request,'sale_order',$id,'reserved'); return response()->json($this->order($id)); }); }
    public function cancelOrder(Request $request,$id) { $so=$this->order($id); if(!$so) return response()->json(['message'=>'Orden no encontrada.'],404); return DB::transaction(function() use($request,$id){ $items=DB::table('sale_order_items')->where('sale_order_id',$id)->get(); foreach($items as $it){ foreach(json_decode($it->lots_json ?: '[]',true) as $lot){ $this->incrementLot($lot['lot_id'],(float)$lot['qty']); } } DB::table('sale_orders_advanced')->where('id',$id)->update(['status'=>'cancelada','cancelled_at'=>now(),'cancel_reason'=>$request->input('reason'),'updated_at'=>now()]); $this->audit($request,'sale_order',$id,'cancelled',['reason'=>$request->input('reason')]); return response()->json($this->order($id)); }); }
    public function createDelivery(Request $request,$id) { $so=$this->ownedOrder($id); if(!$so) return response()->json(['message'=>'Orden no encontrada.'],404); if(!$so->stock_reserved) return response()->json(['message'=>'Debe reservar stock antes de entregar.'],422); $trackingCode='TRACK-'.rand(10000,99999); $seriesInfo=$request->input('code') ? $this->parseManualNumber($request->input('code')) : $this->nextDocumentNumber($request,'guia_remision'); $data=['sale_order_id'=>$id,'code'=>$seriesInfo['number'],'carrier'=>$request->input('carrier','Motorizado propio'),'address'=>$request->input('address',$so->address),'tracking'=>$request->input('tracking',$trackingCode),'label_status'=>'generada','status'=>'por_preparar','created_at'=>now(),'updated_at'=>now()]; if(Schema::hasColumn('sale_deliveries_advanced','document_type')) $data['document_type']='guia_remision'; if(Schema::hasColumn('sale_deliveries_advanced','document_series_id')) $data['document_series_id']=$seriesInfo['series_id'] ?? null; if(Schema::hasColumn('sale_deliveries_advanced','series')) $data['series']=$seriesInfo['series'] ?? null; if(Schema::hasColumn('sale_deliveries_advanced','correlative')) $data['correlative']=$seriesInfo['correlative'] ?? null; if(Schema::hasColumn('sale_deliveries_advanced','company_ruc')) $data['company_ruc']=$seriesInfo['company_ruc'] ?? null; if(Schema::hasColumn('sale_deliveries_advanced','terminal_code')) $data['terminal_code']=$seriesInfo['terminal_code'] ?? null; if(Schema::hasColumn('sale_deliveries_advanced','sunat_status')) $data['sunat_status']='pendiente_envio'; if(Schema::hasColumn('sale_deliveries_advanced','cdr')) $data['cdr']=null; if(Schema::hasColumn('sale_deliveries_advanced','greenter_mode')) $data['greenter_mode']=env('GREENTER_MODE','dry_run'); if(Schema::hasColumn('sale_deliveries_advanced','dispatch_status')) $data['dispatch_status']='por_preparar'; if(Schema::hasColumn('sale_deliveries_advanced','current_step')) $data['current_step']='pending_prepare'; if(Schema::hasColumn('sale_deliveries_advanced','last_tracking_event_at')) $data['last_tracking_event_at']=now(); $idDel=DB::table('sale_deliveries_advanced')->insertGetId($this->withCompanyId('sale_deliveries_advanced',$data)); DB::table('sale_orders_advanced')->where('id',$id)->update(['delivery_status'=>'por_preparar','updated_at'=>now()]); $this->audit($request,'delivery',$idDel,'created',['sale_order_id'=>$id,'series'=>$seriesInfo]); $this->pushDeliveryTracking($request,['sale_order_id'=>$id,'sale_delivery_id'=>$idDel],'pending_prepare','Despacho creado / guía de remisión generada','por_preparar','Etiqueta generada para entrega.',['carrier'=>$data['carrier'],'tracking'=>$data['tracking'],'location'=>$data['address']]); return response()->json(DB::table('sale_deliveries_advanced')->where('id',$idDel)->first(),201); }
    public function deliverOrder(Request $request,$id) { $so=$this->ownedOrder($id); if(!$so) return response()->json(['message'=>'Orden no encontrada.'],404); if(!$so->stock_reserved) return response()->json(['message'=>'Debe reservar stock antes de entregar.'],422); return DB::transaction(function() use($request,$id){ $items=DB::table('sale_order_items')->where('sale_order_id',$id)->get(); foreach($items as $it){ foreach(json_decode($it->lots_json ?: '[]',true) as $lot){ $this->movement($request,'entrega_venta',$it->product_id,$lot['lot_id'],$lot['lot_code'] ?? null,0,0,(float)$it->unit_price,'sale_order',$id,'Entrega física de orden ya reservada'); } DB::table('sale_order_items')->where('id',$it->id)->update(['delivered_qty'=>$it->qty,'updated_at'=>now()]); } DB::table('sale_orders_advanced')->where('id',$id)->update(['delivery_status'=>'entregado','status'=>'entregado','delivered_at'=>now(),'updated_at'=>now()]); $delivery=DB::table('sale_deliveries_advanced')->where('sale_order_id',$id)->orderByDesc('id')->first(); $deliveryData=['status'=>'entregado','delivered_at'=>now(),'receiver_name'=>$request->input('receiver_name'),'receiver_document'=>$request->input('receiver_document'),'updated_at'=>now()]; if(Schema::hasColumn('sale_deliveries_advanced','dispatch_status')) $deliveryData['dispatch_status']='entregado'; if(Schema::hasColumn('sale_deliveries_advanced','current_step')) $deliveryData['current_step']='delivered'; if(Schema::hasColumn('sale_deliveries_advanced','last_tracking_event_at')) $deliveryData['last_tracking_event_at']=now(); DB::table('sale_deliveries_advanced')->where('sale_order_id',$id)->update($deliveryData); if($delivery) $this->pushDeliveryTracking($request,['sale_order_id'=>$id,'sale_delivery_id'=>$delivery->id],'delivered','Entrega confirmada','entregado','Despacho entregado al cliente.',['carrier'=>$delivery->carrier ?? null,'tracking'=>$delivery->tracking ?? null,'location'=>$delivery->address ?? null,'receiver_name'=>$request->input('receiver_name'),'receiver_document'=>$request->input('receiver_document')]); $this->audit($request,'sale_order',$id,'delivered'); return response()->json($this->order($id)); }); }
    public function returnOrder(Request $request,$id) { $so=$this->order($id); if(!$so) return response()->json(['message'=>'Orden no encontrada.'],404); return DB::transaction(function() use($request,$id,$so){ $ret=DB::table('sale_returns')->insertGetId(['sale_order_id'=>$id,'code'=>'DEV-SO-'.date('Ymd-His'),'status'=>'registrada','reason'=>$request->input('reason'),'total'=>$so->total,'created_at'=>now(),'updated_at'=>now()]); foreach($so->items as $it){ foreach(json_decode($it->lots_json ?: '[]',true) as $lot){ $this->incrementLot($lot['lot_id'],(float)$lot['qty']); $this->movement($request,'devolucion_cliente',$it->product_id,$lot['lot_id'],$lot['lot_code'] ?? null,(float)$lot['qty'],0,(float)$it->unit_price,'sale_order_return',$ret,'Devolución SO'); } $this->syncProductStock($it->product_id); } DB::table('sale_orders_advanced')->where('id',$id)->update(['status'=>'devuelto','updated_at'=>now()]); $this->audit($request,'sale_order',$id,'returned',['return_id'=>$ret]); return response()->json(DB::table('sale_returns')->where('id',$ret)->first(),201); }); }

    public function createInvoice(Request $request,$id)
    {
        $so=$this->order($id);
        if(!$so) return response()->json(['message'=>'Orden de venta no encontrada.'],404);
        if(($request->input('invoice_policy',$so->invoice_policy)==='delivered_qty') && $so->delivery_status!=='entregado') return response()->json(['message'=>'Política de facturación: solo se puede facturar lo entregado.'],422);
        $documentType=$request->input('document_type','factura');
        if($documentType==='nota_debito') return response()->json(['message'=>'La nota de débito se emite desde su módulo dedicado, vinculada a una boleta o factura ya emitida.'],422);
        if(!in_array($documentType,['factura','boleta'],true)) return response()->json(['message'=>'Tipo de documento no soportado para facturación.'],422);
        $seriesInfo=$request->input('code') ? $this->parseManualNumber($request->input('code')) : $this->nextDocumentNumber($request,$documentType);
        $data=[
            'sale_order_id'=>$id,
            'code'=>$seriesInfo['number'],
            'document_type'=>$documentType,
            'invoice_policy'=>$request->input('invoice_policy',$so->invoice_policy),
            'status'=>'emitida',
            'sunat_status'=>'pendiente_envio',
            'customer_name'=>$so->customer_name,
            'customer_document'=>$so->customer_document,
            'total'=>$so->total,
            'cdr'=>null,
            'greenter_mode'=>env('GREENTER_MODE','dry_run'),
            'created_at'=>now(),
            'updated_at'=>now()
        ];
        if(Schema::hasColumn('sale_invoices_advanced','document_series_id')) $data['document_series_id']=$seriesInfo['series_id'] ?? null;
        if(Schema::hasColumn('sale_invoices_advanced','series')) $data['series']=$seriesInfo['series'] ?? null;
        if(Schema::hasColumn('sale_invoices_advanced','correlative')) $data['correlative']=$seriesInfo['correlative'] ?? null;
        // El RUC decide de quién es la factura (scopeCompany filtra por él):
        // sale del tenant, no del cuerpo de la petición.
        if(Schema::hasColumn('sale_invoices_advanced','company_ruc')) $data['company_ruc']=$seriesInfo['company_ruc'] ?? ($this->tenantRuc() ?: null);
        if(Schema::hasColumn('sale_invoices_advanced','terminal_code')) $data['terminal_code']=$seriesInfo['terminal_code'] ?? $request->input('terminal_code');
        $invId=DB::table('sale_invoices_advanced')->insertGetId($data);
        DB::table('sale_orders_advanced')->where('id',$id)->update(['invoice_status'=>'facturado','updated_at'=>now()]);
        $this->audit($request,'sale_invoice',$invId,'created',['sale_order_id'=>$id,'series'=>$seriesInfo]);
        return response()->json(DB::table('sale_invoices_advanced')->where('id',$invId)->first(),201);
    }
    public function sendInvoiceSunat(Request $request,$id) { $inv=$this->ownedInvoice($id); if(!$inv) return response()->json(['message'=>'Documento electrónico no encontrado.'],404); $cdr='CDR-'.$inv->code.'-'.date('His'); DB::table('sale_invoices_advanced')->where('id',$id)->update(['sunat_status'=>'aceptado','cdr'=>$cdr,'sunat_sent_at'=>now(),'cdr_json'=>json_encode(['accepted'=>true,'mode'=>env('GREENTER_MODE','dry_run')]),'updated_at'=>now()]); $this->audit($request,'sale_invoice',$id,'sunat_sent',['cdr'=>$cdr]); return response()->json(DB::table('sale_invoices_advanced')->where('id',$id)->first()); }
    public function sendDeliverySunat(Request $request,$id) { $delivery=$this->ownedDelivery($id); if(!$delivery) return response()->json(['message'=>'Guía de remisión no encontrada.'],404); $cdr='CDR-'.$delivery->code.'-'.date('His'); $data=['updated_at'=>now()]; if(Schema::hasColumn('sale_deliveries_advanced','sunat_status')) $data['sunat_status']='aceptado'; if(Schema::hasColumn('sale_deliveries_advanced','cdr')) $data['cdr']=$cdr; if(Schema::hasColumn('sale_deliveries_advanced','sunat_sent_at')) $data['sunat_sent_at']=now(); if(Schema::hasColumn('sale_deliveries_advanced','cdr_json')) $data['cdr_json']=json_encode(['accepted'=>true,'mode'=>env('GREENTER_MODE','dry_run'),'document_type'=>'09']); if(Schema::hasColumn('sale_deliveries_advanced','greenter_mode')) $data['greenter_mode']=env('GREENTER_MODE','dry_run'); DB::table('sale_deliveries_advanced')->where('id',$id)->update($data); $this->audit($request,'delivery',$id,'sunat_sent',['cdr'=>$cdr]); return response()->json(DB::table('sale_deliveries_advanced')->where('id',$id)->first()); }
    public function voidInvoice(Request $request,$id) { if(!$this->ownedInvoice($id)) return response()->json(['message'=>'Documento electrónico no encontrado.'],404); DB::table('sale_invoices_advanced')->where('id',$id)->update(['status'=>'anulada','sunat_status'=>'anulado','voided_at'=>now(),'void_reason'=>$request->input('reason'),'updated_at'=>now()]); $this->audit($request,'sale_invoice',$id,'voided',['reason'=>$request->input('reason')]); return response()->json(DB::table('sale_invoices_advanced')->where('id',$id)->first()); }
    public function creditNote(Request $request,$id)
    {
        $inv=$this->ownedInvoice($id);
        if(!$inv) return response()->json(['message'=>'Factura no encontrada.'],404);
        $seriesInfo=$request->input('code') ? $this->parseManualNumber($request->input('code')) : $this->nextDocumentNumber($request,'nota_credito');
        DB::table('sale_invoices_advanced')->where('id',$id)->update(['credit_note_code'=>$seriesInfo['number'],'status'=>'nota_credito','updated_at'=>now()]);
        $this->audit($request,'sale_invoice',$id,'credit_note',['code'=>$seriesInfo['number'],'series'=>$seriesInfo]);
        return response()->json(DB::table('sale_invoices_advanced')->where('id',$id)->first());
    }



    public function deliveryTracking($id)
    {
        $deliveryQ = DB::table('sale_deliveries_advanced')
            ->leftJoin('sale_orders_advanced','sale_orders_advanced.id','=','sale_deliveries_advanced.sale_order_id')
            ->select('sale_deliveries_advanced.*','sale_orders_advanced.so_number','sale_orders_advanced.customer_name','sale_orders_advanced.total')
            ->where('sale_deliveries_advanced.id',$id);
        $this->scopeCompany($deliveryQ,'sale_deliveries_advanced');
        $delivery = $deliveryQ->first();
        if(!$delivery) return response()->json(['message'=>'Delivery no encontrado.'],404);
        $events = Schema::hasTable('sale_dispatch_tracking_events') ? DB::table('sale_dispatch_tracking_events')->where('sale_delivery_id',$id)->orderBy('event_at')->orderBy('id')->get() : collect();
        return response()->json(['delivery'=>$delivery,'events'=>$events,'steps'=>$this->deliverySteps($delivery,$events)]);
    }

    public function addDeliveryTracking(Request $request,$id)
    {
        $delivery = $this->ownedDelivery($id);
        if(!$delivery) return response()->json(['message'=>'Delivery no encontrado.'],404);
        $code=$request->input('code',$request->input('status','tracking'));
        $status=$request->input('status',$code);
        $title=$request->input('title',$this->deliveryTitle($code));
        $this->pushDeliveryTracking($request,['sale_order_id'=>$delivery->sale_order_id,'sale_delivery_id'=>$id],$code,$title,$status,$request->input('notes'),['carrier'=>$request->input('carrier',$delivery->carrier),'tracking'=>$request->input('tracking',$delivery->tracking),'location'=>$request->input('location',$delivery->address),'responsible'=>$request->input('responsible'),'receiver_name'=>$request->input('receiver_name'),'receiver_document'=>$request->input('receiver_document')]);
        $this->audit($request,'delivery',$id,'tracking_event',['code'=>$code,'status'=>$status]);
        return $this->deliveryTracking($id);
    }

    private function pushDeliveryTracking(Request $request,array $refs,$code,$title,$status=null,$notes=null,array $payload=[])
    {
        if(!Schema::hasTable('sale_dispatch_tracking_events')) return;
        $eventAt=now();
        DB::table('sale_dispatch_tracking_events')->insert(['sale_id'=>null,'sale_order_id'=>$refs['sale_order_id'] ?? null,'sale_delivery_id'=>$refs['sale_delivery_id'] ?? null,'code'=>$code,'title'=>$title,'status'=>$status,'carrier'=>$payload['carrier'] ?? null,'tracking'=>$payload['tracking'] ?? null,'location'=>$payload['location'] ?? null,'responsible'=>$payload['responsible'] ?? ($request->user()?($request->user()->name ?? null):'Sistema'),'receiver_name'=>$payload['receiver_name'] ?? null,'receiver_document'=>$payload['receiver_document'] ?? null,'notes'=>$notes,'event_at'=>$payload['event_at'] ?? $eventAt,'payload_json'=>json_encode($payload),'created_at'=>now(),'updated_at'=>now()]);
        if(!empty($refs['sale_delivery_id'])){
            $data=['updated_at'=>now()];
            if(Schema::hasColumn('sale_deliveries_advanced','status') && $status) $data['status']=$status;
            if(Schema::hasColumn('sale_deliveries_advanced','dispatch_status') && $status) $data['dispatch_status']=$status;
            if(Schema::hasColumn('sale_deliveries_advanced','current_step')) $data['current_step']=$code;
            if(Schema::hasColumn('sale_deliveries_advanced','carrier') && !empty($payload['carrier'])) $data['carrier']=$payload['carrier'];
            if(Schema::hasColumn('sale_deliveries_advanced','tracking') && !empty($payload['tracking'])) $data['tracking']=$payload['tracking'];
            if(Schema::hasColumn('sale_deliveries_advanced','address') && !empty($payload['location'])) $data['address']=$payload['location'];
            if(Schema::hasColumn('sale_deliveries_advanced','prepared_at') && in_array($status,['preparado','en_ruta','entregado'])) $data['prepared_at']=$eventAt;
            if(Schema::hasColumn('sale_deliveries_advanced','dispatched_at') && in_array($status,['en_ruta','entregado'])) $data['dispatched_at']=$eventAt;
            if(Schema::hasColumn('sale_deliveries_advanced','delivered_at') && $status==='entregado') $data['delivered_at']=$eventAt;
            if(Schema::hasColumn('sale_deliveries_advanced','receiver_name') && !empty($payload['receiver_name'])) $data['receiver_name']=$payload['receiver_name'];
            if(Schema::hasColumn('sale_deliveries_advanced','receiver_document') && !empty($payload['receiver_document'])) $data['receiver_document']=$payload['receiver_document'];
            if(Schema::hasColumn('sale_deliveries_advanced','last_tracking_event_at')) $data['last_tracking_event_at']=$eventAt;
            DB::table('sale_deliveries_advanced')->where('id',$refs['sale_delivery_id'])->update($data);
        }
        if(!empty($refs['sale_order_id'])){
            $soData=['updated_at'=>now()];
            if($status) $soData['delivery_status']=$status;
            if($status==='entregado') $soData['status']='entregado';
            DB::table('sale_orders_advanced')->where('id',$refs['sale_order_id'])->update($soData);
        }
    }

    private function deliverySteps($delivery,$events)
    {
        $events=collect($events ?: []); $status=$delivery ? (string)($delivery->status ?? '') : '';
        $has=function($codes) use($events){ return $events->whereIn('code',(array)$codes)->count()>0; };
        $date=function($codes) use($events){ $row=$events->whereIn('code',(array)$codes)->sortByDesc('event_at')->first(); return $row ? ($row->event_at ?: $row->created_at) : null; };
        return [
            ['code'=>'pending_prepare','title'=>'Guía/entrega creada','done'=>!!$delivery,'date'=>$delivery->created_at ?? null],
            ['code'=>'prepared','title'=>'Preparado y validado','done'=>$has('prepared') || in_array($status,['preparado','en_ruta','entregado']),'date'=>$delivery->prepared_at ?? $date('prepared')],
            ['code'=>'route','title'=>'En ruta / despachado','done'=>$has(['route','dispatched']) || in_array($status,['en_ruta','entregado']),'date'=>$delivery->dispatched_at ?? $date(['route','dispatched'])],
            ['code'=>'delivered','title'=>'Entregado','done'=>$has('delivered') || $status==='entregado','date'=>$delivery->delivered_at ?? $date('delivered')],
        ];
    }

    private function deliveryTitle($code)
    {
        $titles=['prepared'=>'Pedido preparado','route'=>'Pedido en ruta','dispatched'=>'Pedido despachado','delivered'=>'Entrega confirmada','failed'=>'Entrega fallida','rescheduled'=>'Entrega reprogramada'];
        return $titles[$code] ?? 'Evento de despacho';
    }

    private function nextDocumentNumber(Request $request,$type)
    {
        if(!Schema::hasTable('document_series')) return $this->parseManualNumber($this->legacyInvoiceNumber($type));
        if(Schema::hasColumn('document_series','company_id') && AislamientoEmpresa::tenantId()===null) abort(response()->json(['message'=>'No se pudo detectar la compañía activa.'],422));
        $docType=$this->normalizeDocType($type);
        $seriesId=$request->input('document_series_id',$request->input('series_id'));
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $companyRuc = ($tenant && !empty($tenant->ruc))
            ? preg_replace('/\D+/', '', (string) $tenant->ruc)
            : (preg_replace('/\D+/', '', (string)$request->input('company_ruc')) ?: null);
        $terminalCode=$request->input('terminal_code') ?: null;
        $q=DB::table('document_series')->where('active',true)->where('document_type',$docType);
        // Sólo series de la empresa (y las NULL heredadas en una base de una
        // empresa). Sin esto, una serie con company_ruc NULL de OTRA empresa
        // era candidata y los correlativos SUNAT se intercalaban entre ambas;
        // y un series_id ajeno enviado por el cliente se aceptaba tal cual.
        AislamientoEmpresa::propiasOLegado($q, 'document_series');
        if($seriesId) $q->where('id',$seriesId);
        else {
            if($companyRuc) $q->where(function($qq) use($companyRuc){ $qq->where('company_ruc',$companyRuc)->orWhereNull('company_ruc'); });
            if($terminalCode) $q->where(function($qq) use($terminalCode){ $qq->where('terminal_code',$terminalCode)->orWhereNull('terminal_code'); });
            $q->orderByDesc('is_default')->orderByRaw('case when company_ruc is null then 0 else 1 end desc')->orderBy('id');
        }
        $series=$q->lockForUpdate()->first();
        if(!$series) $series=$this->createDefaultSeries($docType,$companyRuc,$terminalCode);
        $series=DB::table('document_series')->where('id',$series->id)->lockForUpdate()->first();
        $corr=max(1,(int)$series->next_number); $padding=max(4,(int)($series->padding ?? 6));
        $number=strtoupper($series->series).'-'.str_pad((string)$corr,$padding,'0',STR_PAD_LEFT);
        DB::table('document_series')->where('id',$series->id)->update(['next_number'=>$corr+1,'last_issued_at'=>now(),'last_issued_number'=>$number,'updated_at'=>now()]);
        return ['number'=>$number,'series_id'=>$series->id,'series'=>strtoupper($series->series),'correlative'=>$corr,'company_ruc'=>$series->company_ruc ?: $companyRuc,'terminal_code'=>$series->terminal_code ?: $terminalCode];
    }
    private function createDefaultSeries($docType,$companyRuc=null,$terminalCode=null)
    {
        $series=['factura'=>'F001','boleta'=>'B001','nota_venta'=>'NV01','nota_credito'=>'BC01','nota_debito'=>'BD01','guia_remision'=>'T001'][$docType] ?? 'F001';
        $sunat=['factura'=>'01','boleta'=>'03','nota_venta'=>'NV','nota_credito'=>'07','nota_debito'=>'08','guia_remision'=>'09'][$docType] ?? null;
        $existing = AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series')
            ->where('document_type', $docType)
            ->where('series', $series)
            ->when($companyRuc, fn ($q) => $q->where('company_ruc', $companyRuc))
            ->when($terminalCode, function ($q) use ($terminalCode) {
                $q->where(function ($qq) use ($terminalCode) {
                    $qq->where('terminal_code', $terminalCode)->orWhereNull('terminal_code');
                });
            })
            ->orderByRaw($terminalCode ? 'case when terminal_code is null then 0 else 1 end desc' : 'id asc')
            ->first();
        if ($existing) {
            $update = [
                'company_ruc' => $companyRuc ?: $existing->company_ruc,
                'sunat_code' => $sunat,
                'is_default' => true,
                'active' => true,
                'description' => 'Serie autogenerada desde ventas avanzadas',
                'updated_at' => now(),
            ];
            if ($terminalCode && empty($existing->terminal_code)) {
                $update['terminal_code'] = $terminalCode;
            }
            DB::table('document_series')->where('id', $existing->id)->update($update);
            return DB::table('document_series')->where('id', $existing->id)->first();
        }
        // Nace con dueño: una serie con company_id NULL la ven y consumen
        // todas las empresas de una base compartida.
        $id=DB::table('document_series')->insertGetId($this->withCompanyId('document_series',['company_ruc'=>$companyRuc,'company_name'=>null,'terminal_code'=>$terminalCode,'document_type'=>$docType,'sunat_code'=>$sunat,'series'=>$series,'next_number'=>1,'padding'=>6,'is_default'=>true,'active'=>true,'description'=>'Serie autogenerada desde ventas avanzadas','created_at'=>now(),'updated_at'=>now()]));
        return DB::table('document_series')->where('id',$id)->first();
    }
    private function legacyInvoiceNumber($type){ $prefix=$type==='nota_credito'?'BC01':($type==='nota_debito'?'BD01':($type==='guia_remision'?'T001':($type==='boleta'?'B001':'F001'))); return $prefix.'-'.str_pad((string)(DB::table('sale_invoices_advanced')->count()+1),6,'0',STR_PAD_LEFT); }
    private function parseManualNumber($number){ $series=null; $corr=null; if(preg_match('/^([A-Z0-9]{4})-(\d+)$/', strtoupper((string)$number), $m)){ $series=$m[1]; $corr=(int)$m[2]; } return ['number'=>$number,'series_id'=>null,'series'=>$series,'correlative'=>$corr,'company_ruc'=>null,'terminal_code'=>null]; }
    private function normalizeDocType($type){ if($type==='nota') return 'nota_venta'; return $type ?: 'factura'; }

    private function filters(Request $r){ return ['status'=>$r->query('status'),'search'=>$r->query('search'),'date_from'=>$r->query('date_from'),'date_to'=>$r->query('date_to')]; }

    /**
     * Aísla la consulta a la compañía activa (tenant). SIN esto, el tablero de
     * ventas mostraba ventas de OTRAS empresas de la misma base — estas consultas
     * usan el query builder (DB::table), que se salta el global scope de Eloquent
     * que normalmente aísla por empresa. Filtra por company_id si la tabla lo
     * tiene; si no, por company_ruc. Falla CERRADO: si la tabla tiene columna de
     * empresa pero no hay tenant resuelto, no devuelve nada (nunca de más).
     * Las tablas sin columna de empresa se dejan igual (gap de esquema aparte).
     */
    private function scopeCompany($query, string $table)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (Schema::hasColumn($table, 'company_id')) {
            $query->where($table.'.company_id', $tenant->id ?? -1);
        } elseif (Schema::hasColumn($table, 'company_ruc')) {
            $ruc = isset($tenant->ruc) ? preg_replace('/\D+/', '', (string) $tenant->ruc) : null;
            $query->where($table.'.company_ruc', $ruc ?: '__no_tenant__');
        } elseif ($table === 'sale_orders_advanced' && Schema::hasColumn($table, 'quotation_id')) {
            // Sin columna de empresa en producción (medido el 26-09-2026). Toda
            // orden nace de convertQuotation con su quotation_id: es de la
            // empresa dueña de esa cotización. Una orden sin cotización no es
            // atribuible y sólo se sirve en una base de una sola empresa.
            if (AislamientoEmpresa::tenantId() === null) return $query->whereRaw('1 = 0');
            AislamientoEmpresa::porPadre($query, $table.'.quotation_id', 'sale_quotations');
        }
        return $query;
    }

    private function tenantRuc(): ?string
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $ruc = isset($tenant->ruc) ? preg_replace('/\D+/', '', (string) $tenant->ruc) : '';
        return $ruc !== '' ? $ruc : null;
    }

    /** Añade company_id del tenant a una fila nueva, si la tabla tiene la columna. */
    private function withCompanyId(string $table, array $data): array
    {
        if (Schema::hasColumn($table, 'company_id')) $data['company_id'] = AislamientoEmpresa::tenantId();
        return $data;
    }

    /** La orden de venta, SÓLO si es de la empresa activa (null si no). */
    private function ownedOrder($id)
    {
        return $this->scopeCompany(DB::table('sale_orders_advanced')->where('sale_orders_advanced.id',$id),'sale_orders_advanced')->first();
    }

    /** El documento electrónico, SÓLO si es de la empresa activa (por company_ruc). */
    private function ownedInvoice($id)
    {
        return $this->scopeCompany(DB::table('sale_invoices_advanced')->where('id',$id),'sale_invoices_advanced')->first();
    }

    /**
     * La cotización / la guía de remisión, SÓLO si son de la empresa activa.
     *
     * Estas consultas iban por id a secas. `sale_quotations` y
     * `sale_deliveries_advanced` tienen `company_id` poblado al 100 % en las
     * cuatro bases de producción (medido el 11/09/2026), así que acotar por su
     * propia columna no esconde ninguna fila heredada. Devuelven null cuando la
     * fila es ajena, y el llamador contesta el mismo 404 de siempre: para quien
     * no es el dueño, el documento no existe.
     */
    private function ownedQuotation($id)
    {
        return $this->scopeCompany(DB::table('sale_quotations')->where('id',$id),'sale_quotations')->first();
    }

    private function ownedDelivery($id)
    {
        return $this->scopeCompany(DB::table('sale_deliveries_advanced')->where('id',$id),'sale_deliveries_advanced')->first();
    }

    private function filtered($table,$f,$limit,$codeCol='code'){ $q=DB::table($table)->orderByDesc('id'); $this->scopeCompany($q,$table); if($f['status']&&Schema::hasColumn($table,'status')) $q->where('status',$f['status']); if($f['date_from']) $q->whereDate('created_at','>=',$f['date_from']); if($f['date_to']) $q->whereDate('created_at','<=',$f['date_to']); if($f['search']){ $s='%'.strtolower($f['search']).'%'; $q->where(function($qq) use($table,$codeCol,$s){ if(Schema::hasColumn($table,$codeCol)) $qq->orWhereRaw('lower('.$codeCol.') like ?',[$s]); if(Schema::hasColumn($table,'customer_name')) $qq->orWhereRaw('lower(coalesce(customer_name,\'\')) like ?',[$s]); }); } return $q->limit($limit); }
    private function calculateItems($items){ $subtotal=0; $out=[]; foreach($items as $it){ $product=null; if(isset($it['product_id'])) $product=DB::table('products')->where('id',$it['product_id'])->first(); $qty=max(1,(float)($it['qty']??1)); $unit=(float)($it['unit_price']??($product->price??0)); $total=$qty*$unit; $subtotal+=$total; $out[]=['product_id'=>$product->id??($it['product_id']??null),'product_name'=>$it['product_name']??($product->name??'Producto'),'qty'=>$qty,'unit_price'=>$unit,'total'=>$total,'discount_percent'=>(float)($it['discount_percent']??0),'optional_suggestion'=>$it['optional_suggestion']??null]; } $igv=round($subtotal*0.18,2); return ['subtotal'=>$subtotal,'igv'=>$igv,'total'=>$subtotal+$igv,'items'=>$out]; }
    private function insertQuoteItem($id,$it){ DB::table('sale_quotation_items')->insert(['quotation_id'=>$id,'product_id'=>$it['product_id'],'product_name'=>$it['product_name'],'qty'=>$it['qty'],'unit_price'=>$it['unit_price'],'discount_percent'=>$it['discount_percent'],'total'=>$it['total'],'optional_suggestion'=>$it['optional_suggestion'],'created_at'=>now(),'updated_at'=>now()]); }
    private function quotation($id){ $q=DB::table('sale_quotations')->where('id',$id)->first(); if($q){ $q->items=DB::table('sale_quotation_items')->where('quotation_id',$id)->get(); $q->chatter=Schema::hasTable('sale_chatter')?DB::table('sale_chatter')->where('quotation_id',$id)->orderBy('id')->get():[]; } return $q; }
    private function order($id){ $o=$this->ownedOrder($id); if($o){ $o->items=DB::table('sale_order_items')->where('sale_order_id',$id)->get(); $o->deliveries=DB::table('sale_deliveries_advanced')->where('sale_order_id',$id)->get(); $o->invoices=DB::table('sale_invoices_advanced')->where('sale_order_id',$id)->get(); } return $o; }
    private function attachQuoteItems($rows){ $ids=$rows->pluck('id')->all(); $items=Schema::hasTable('sale_quotation_items')?DB::table('sale_quotation_items')->whereIn('quotation_id',$ids)->get()->groupBy('quotation_id'):collect(); return $rows->map(function($r) use($items){ $r->items=array_values(($items[$r->id]??collect())->toArray()); return $r; }); }
    private function attachOrderItems($rows){ $ids=$rows->pluck('id')->all(); $items=Schema::hasTable('sale_order_items')?DB::table('sale_order_items')->whereIn('sale_order_id',$ids)->get()->groupBy('sale_order_id'):collect(); return $rows->map(function($r) use($items){ $r->items=array_values(($items[$r->id]??collect())->toArray()); return $r; }); }
    private function attachInvoiceItems($rows){ $ids=$rows->pluck('id')->all(); if(!count($ids) || !Schema::hasTable('sale_order_items')) return $rows; $orders=DB::table('sale_invoices_advanced')->whereIn('id',$ids)->get()->keyBy('id'); $items=DB::table('sale_order_items')->whereIn('sale_order_id', $orders->pluck('sale_order_id')->filter()->all())->get()->groupBy('sale_order_id'); return $rows->map(function($r) use($items){ $r->items=array_values(($items[$r->sale_order_id]??collect())->toArray()); return $r; }); }
    private function allocateLots($productId,$qty,$movementType,$sourceId,Request $request){ $remaining=$qty; $alloc=[]; $lots=DB::table('product_lots')->where('product_id',$productId)->where(function($q){ if(Schema::hasColumn('product_lots','status')) $q->whereNotIn('status', \App\Domain\BusinessProfiles\BusinessProfile::forTenant()->blockedLotStatuses()); })->where(function($q){ if(Schema::hasColumn('product_lots','quality_status')) $q->where('quality_status','aprobado'); })->orderBy(Schema::hasColumn('product_lots','expiry_date')?'expiry_date':(Schema::hasColumn('product_lots','expiry')?'expiry':'id'))->lockForUpdate()->get(); foreach($lots as $lot){ $available=Schema::hasColumn('product_lots','qty_available')?(float)$lot->qty_available:(float)($lot->stock??0); if($available<=0) continue; $take=min($remaining,$available); $data=['updated_at'=>now()]; if(Schema::hasColumn('product_lots','qty_available')) $data['qty_available']=max(0,$available-$take); if(Schema::hasColumn('product_lots','qty_reserved')) $data['qty_reserved']=((float)($lot->qty_reserved??0))+$take; if(Schema::hasColumn('product_lots','stock')) $data['stock']=max(0,((float)$lot->stock)-$take); DB::table('product_lots')->where('id',$lot->id)->update($data); $lotCode=$lot->lot??($lot->lot_number??('LOT-'.$lot->id)); $alloc[]=['lot_id'=>$lot->id,'lot_code'=>$lotCode,'qty'=>$take]; $product=DB::table('products')->where('id',$productId)->first(); $this->movement($request,$movementType,$productId,$lot->id,$lotCode,-1*$take,(float)($product->cost ?? 0),0,'sale_order',$sourceId,'Reserva FEFO de orden de venta'); $remaining-=$take; if($remaining<=0.0001) break; } if($remaining>0.0001) throw new \RuntimeException('Stock insuficiente por lotes FEFO para producto ID '.$productId); $this->syncProductStock($productId); return $alloc; }
    private function incrementLot($lotId,$qty){ $lot=DB::table('product_lots')->where('id',$lotId)->lockForUpdate()->first(); if(!$lot) return; $data=['updated_at'=>now()]; if(Schema::hasColumn('product_lots','qty_available')) $data['qty_available']=((float)$lot->qty_available)+$qty; if(Schema::hasColumn('product_lots','qty_reserved')) $data['qty_reserved']=max(0,((float)$lot->qty_reserved)-$qty); if(Schema::hasColumn('product_lots','stock')) $data['stock']=((float)$lot->stock)+$qty; DB::table('product_lots')->where('id',$lotId)->update($data); }
    private function syncProductStock($productId){ $col=Schema::hasColumn('product_lots','qty_available')?'qty_available':'stock'; DB::table('products')->where('id',$productId)->update(['stock'=>(int)DB::table('product_lots')->where('product_id',$productId)->sum($col),'updated_at'=>now()]); }
    private function movement(Request $r,$type,$productId,$lotId,$lot,$qty,$cost,$price,$sourceType,$sourceId,$notes){ if(!Schema::hasTable('inventory_movements')) return; DB::table('inventory_movements')->insert(['product_id'=>$productId,'product_lot_id'=>$lotId,'lot'=>$lot,'type'=>$type,'qty'=>$qty,'unit_cost'=>$cost,'unit_price'=>$price,'source_type'=>$sourceType,'source_id'=>$sourceId,'user_id'=>$this->userId($r),'notes'=>$notes,'created_at'=>now(),'updated_at'=>now()]); }
    private function chatter(Request $r,$qid,$soid,$type,$message){ if(!Schema::hasTable('sale_chatter')) return; DB::table('sale_chatter')->insert(['quotation_id'=>$qid,'sale_order_id'=>$soid,'type'=>$type,'message'=>$message,'user_id'=>$this->userId($r),'created_at'=>now(),'updated_at'=>now()]); }
    private function audit(Request $r,$entity,$id,$event,$payload=[]){ if(!Schema::hasTable('sale_audit_events')) return; DB::table('sale_audit_events')->insert(['entity_type'=>$entity,'entity_id'=>$id,'event'=>$event,'user_id'=>$this->userId($r),'user_name'=>$r->user()?($r->user()->name??null):null,'ip_address'=>$r->ip(),'user_agent'=>substr((string)$r->userAgent(),0,500),'payload_json'=>json_encode($payload),'created_at'=>now(),'updated_at'=>now()]); }
    private function userId(Request $r){ return $r->user()?($r->user()->id??null):null; }
}
