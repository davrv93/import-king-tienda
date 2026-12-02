<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\KardexRegularizacion;
use App\Support\ProductoVigente;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

class InventoryAdvancedController extends Controller
{
    /** GET /inventory/kardex-regularizacion — lo que escribió kardex:regularizar. */
    public function regularizacion()
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $q = KardexRegularizacion::movimientos($tid);

        return response()->json(['n' => (clone $q)->count(), 'unidades' => (float) $q->sum('qty')]);
    }

    /** DELETE /inventory/kardex-regularizacion — lo borra. El stock no cambia: solo es historial. */
    public function borrarRegularizacion()
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        return response()->json(['borrados' => KardexRegularizacion::movimientos($tid)->delete()]);
    }

    public function dashboard(Request $request)
    {
        $tid   = $this->tenantId();
        $limit = min(100, max(5, (int)$request->input('limit', 25)));
        // La lista de stock se arma con los lotes: con el tope de 100 los productos
        // del lote 101 en adelante desaparecían sin aviso. Tope propio, holgado.
        $lotsLimit = min(5000, max($limit, (int)$request->input('lots_limit', 5000)));

        $lotsQuery = DB::table('product_lots as l')
            ->leftJoin('products as p','p.id','=','l.product_id')
            ->leftJoin('warehouses as w','w.id','=','l.warehouse_id')
            ->leftJoin('warehouse_locations as loc','loc.id','=','l.location_id')
            ->select('l.*','p.name as product','p.category_id','p.active','p.presentation','p.price','p.cost','p.min_stock','p.cold_chain','p.prescription_required','p.status as product_status','w.name as warehouse','w.code as warehouse_code','loc.name as location','loc.code as location_code');
        if ($tid) $lotsQuery->where('p.company_id', $tid);
        if ($request->filled('search')) {
            $q = strtolower($request->input('search'));
            $lotsQuery->where(function($w) use ($q) {
                $w->whereRaw('LOWER(p.name) like ?', ['%'.$q.'%'])
                  ->orWhereRaw('LOWER(COALESCE(l.lot, l.lot_number, l.batch_code, \'\')) like ?', ['%'.$q.'%'])
                  ->orWhereRaw('LOWER(COALESCE(loc.code, \'\')) like ?', ['%'.$q.'%']);
            });
        }
        if ($request->filled('warehouse_id')) $lotsQuery->where('l.warehouse_id', $request->input('warehouse_id'));
        if ($request->filled('location_id')) $lotsQuery->where('l.location_id', $request->input('location_id'));
        if ($request->filled('status')) $lotsQuery->where(function($q) use ($request) { $q->where('l.status',$request->input('status'))->orWhere('l.quality_status',$request->input('status')); });
        if ($request->filled('expiry_to')) $lotsQuery->where(function($q) use ($request) { $q->where('l.expiry_date','<=',$request->input('expiry_to'))->orWhere('l.expiry','<=',$request->input('expiry_to')); });
        $lots = $lotsQuery->orderByRaw('COALESCE(l.expiry_date, l.expiry) asc nulls last')->limit($lotsLimit)->get()->map(function($r) { return $this->lotResource($r); });

        $movements = Schema::hasTable('inventory_movements') ? DB::table('inventory_movements as m')
            ->leftJoin('products as p','p.id','=','m.product_id')
            ->select('m.*','p.name as product')
            ->when($tid, fn($q) => $q->where('p.company_id', $tid))
            ->orderByDesc('m.id')->limit($limit)->get() : collect();
        $transfers = Schema::hasTable('inventory_transfers') ? DB::table('inventory_transfers')
            ->when($tid && Schema::hasColumn('inventory_transfers','company_id'), fn($q) => $q->where('company_id', $tid))
            ->orderByDesc('id')->limit(20)->get() : collect();
        // `inventory_stock_counts` no tiene company_id: el conteo es de la
        // empresa de quien lo creó (auditoría de fugas 26-09-2026).
        $counts = Schema::hasTable('inventory_stock_counts') ? \App\Support\AislamientoEmpresa::porPadre(DB::table('inventory_stock_counts'), 'inventory_stock_counts.created_by', 'users')->orderByDesc('id')->limit(20)->get() : collect();
        $scraps = Schema::hasTable('inventory_scraps') ? DB::table('inventory_scraps as sc')
            ->leftJoin('products as p','p.id','=','sc.product_id')
            ->leftJoin('warehouse_locations as loc','loc.id','=','sc.location_id')
            ->select('sc.*','p.name as product','loc.code as location_code','loc.name as location')
            ->when($tid, fn($q) => $q->where('p.company_id', $tid))
            ->orderByDesc('sc.id')->limit(30)->get() : collect();
        $warehouses = Schema::hasTable('warehouses') ? DB::table('warehouses')->orderBy('name')->get() : collect();
        $locations  = Schema::hasTable('warehouse_locations') ? DB::table('warehouse_locations')->orderBy('warehouse_id')->orderBy('code')->get() : collect();
        $hasLots = Schema::hasTable('product_lots');
        $stockExpr = $hasLots ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(p.stock, 0)';

        $productsQ = DB::table('products as p');
        if ($tid) $productsQ->where('p.company_id', $tid);
        if ($hasLots) {
            $productsQ->leftJoin(DB::raw("(
                SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                FROM product_lots
                WHERE quality_status IS NULL OR quality_status = 'aprobado'
                GROUP BY product_id
            ) AS ls"), 'ls.product_id', '=', 'p.id');
        }
        $products = $productsQ->selectRaw('p.*, ' . ($hasLots ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(p.stock, 0)') . ' as lots_stock')
            ->orderBy('p.name')
            ->limit(300)
            ->get()
            ->map(function ($row) {
                if (property_exists($row, 'lots_stock')) {
                    $row->stock = (float) $row->lots_stock;
                }
                return $row;
            });

        $lowStockQ = DB::table('products as p')
            ->leftJoin('providers','providers.id','=','p.provider_id')
            ->when($hasLots, function ($q) {
                $q->leftJoin(DB::raw("(
                    SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                    FROM product_lots
                    WHERE quality_status IS NULL OR quality_status = 'aprobado'
                    GROUP BY product_id
                ) AS ls"), 'ls.product_id', '=', 'p.id');
            })
            ->selectRaw("p.*, providers.name as preferred_provider, p.name as product, {$stockExpr} as current_stock, COALESCE(p.min_stock,0) as min_qty")
            ->whereRaw('COALESCE(p.min_stock, 0) > 0')
            ->whereRaw("{$stockExpr} < COALESCE(p.min_stock, 0)")
            ->orderByRaw("{$stockExpr}")
            ->limit(50);
        if ($tid) $lowStockQ->where('p.company_id', $tid);
        $lowStock = $lowStockQ->get()->map(function($row) {
            $row->max_qty = max((int)($row->min_stock ?? 0) * 4, (int)($row->current_stock ?? 0));
            $row->multiple_qty = 10;
            $row->status = 'needs_reorder';
            return $row;
        });

        $rules = Schema::hasTable('reordering_rules')
            ? DB::table('reordering_rules as rr')
                ->leftJoin('products as p','p.id','=','rr.product_id')
                ->leftJoin('providers as pr','pr.id','=','rr.preferred_provider_id')
                ->selectRaw('rr.*, p.name as product, ' . ($hasLots ? 'COALESCE(ls.lots_stock, 0)' : 'COALESCE(p.stock, 0)') . ' as current_stock, p.min_stock, p.cost, pr.name as preferred_provider')
                ->when($hasLots, function ($q) {
                    $q->leftJoin(DB::raw("(
                        SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                        FROM product_lots
                        WHERE quality_status IS NULL OR quality_status = 'aprobado'
                        GROUP BY product_id
                    ) AS ls"), 'ls.product_id', '=', 'p.id');
                })
                ->when($tid, fn($q) => $q->where('p.company_id', $tid))
                ->orderBy('p.name')
                ->limit($limit)
                ->get()
                ->map(function($row) {
                    $row->status = ((float)($row->current_stock ?? 0) <= (float)($row->min_qty ?? 0)) ? 'needs_reorder' : 'ok';
                    return $row;
                })
            : collect();

        $expiringQ = DB::table('product_lots as l')
            ->leftJoin('products as p','p.id','=','l.product_id')
            ->select('l.*','p.name as product')
            ->where(function($q) { $q->whereBetween('l.expiry_date',[now()->toDateString(), now()->addDays(90)->toDateString()])->orWhereBetween('l.expiry',[now()->toDateString(), now()->addDays(90)->toDateString()]); });
        if ($tid) $expiringQ->where('p.company_id', $tid);
        $expiring = $expiringQ->limit(50)->get();

        $quarantineQ = DB::table('product_lots as l')
            ->leftJoin('products as p','p.id','=','l.product_id')
            ->select('l.*','p.name as product')
            ->where(function($q) { $q->whereIn('l.status',['cuarentena','bloqueado','digemid','rechazado'])->orWhereIn('l.quality_status',['cuarentena','rechazado','observado']); });
        if ($tid) $quarantineQ->where('p.company_id', $tid);
        $quarantine = $quarantineQ->limit(50)->get();

        $kpisBase = DB::table('products as p');
        if ($tid) $kpisBase->where('p.company_id', $tid);
        ProductoVigente::aplicar($kpisBase, 'p'); // solo productos vigentes (excluye dados de baja)
        if ($hasLots) {
            $kpisBase->leftJoin(DB::raw("(
                SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                FROM product_lots
                WHERE quality_status IS NULL OR quality_status = 'aprobado'
                GROUP BY product_id
            ) AS ls"), 'ls.product_id', '=', 'p.id');
        }

        $stockUnits = 0;
        if ($hasLots) {
            $stockUnits = (int) DB::table('products as p')
                ->leftJoin(DB::raw("(
                    SELECT product_id, COALESCE(SUM(COALESCE(qty_available, stock, qty, 0)), 0) AS lots_stock
                    FROM product_lots
                    WHERE quality_status IS NULL OR quality_status = 'aprobado'
                    GROUP BY product_id
                ) AS ls"), 'ls.product_id', '=', 'p.id')
                ->when($tid, fn($q) => $q->where('p.company_id', $tid))
                ->whereRaw(ProductoVigente::sql('p')) // solo productos vigentes (excluye dados de baja)
                ->selectRaw('COALESCE(SUM(COALESCE(ls.lots_stock, 0)), 0) as total')
                ->value('total');
        } elseif (Schema::hasTable('products')) {
            $stockUnits = (int) DB::table('products')->when($tid, fn($q) => $q->where('company_id', $tid))->whereRaw(ProductoVigente::sql(''))->sum('stock');
        }

        return response()->json([
            'source' => 'api_postgres_inventory_v64',
            'kpis' => [
                'sku_count'       => (clone $kpisBase)->count(),
                // Contaba los lotes de TODAS las empresas de la base.
                'lot_count'       => $this->scopeLotToTenant(DB::table('product_lots'))->count(),
                'stock_units'     => $stockUnits,
                'low_stock_count' => $lowStock->count(),
                'expiring_count'  => $expiring->count(),
                'quarantine_count'=> $quarantine->count(),
            ],
            'warehouses'=>$warehouses, 'locations'=>$locations, 'products'=>$products, 'lots'=>$lots,
            'movements'=>$movements, 'transfers'=>$transfers, 'stock_counts'=>$counts, 'scraps'=>$scraps,
            'reordering_rules'=>$rules, 'low_stock'=>$lowStock, 'expiring'=>$expiring, 'quarantine'=>$quarantine,
        ]);
    }

    private function tenantId(): ?int
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        return ($tenant && isset($tenant->id) && Schema::hasColumn('products', 'company_id'))
            ? (int) $tenant->id
            : null;
    }

    /**
     * Acota un lote a la empresa activa ENTRANDO POR EL PRODUCTO.
     *
     * Estas consultas usan el query builder (DB::table), que se salta el global
     * scope de Eloquent: sin esto, un usuario de la botica A que mandaba el id
     * de un lote de la botica B movía, mermaba, transfería o recontaba stock
     * ajeno. En `pjg_micro_postgres` conviven 20 boticas con ids correlativos,
     * así que acertar un id ajeno es trivial.
     *
     * NO se filtra por `product_lots.company_id`: esa columna existe pero tiene
     * filas heredadas en NULL (medido en producción el 11/09/2026: 13 de 74 en
     * micro, 21 de 1647 en demo, 11 de 28 en frio), y filtrar por ella haría
     * desaparecer lotes legítimos en silencio — cambiar una fuga por una avería
     * invisible. El dueño de verdad es el producto: `products.company_id` está
     * poblado al 100 % en las cuatro bases, no hay un solo lote huérfano y no
     * hay ni un lote cuyo company_id contradiga al de su producto. Entrar por
     * el padre aísla sin perder una sola fila.
     *
     * Falla CERRADO: sin tenant resuelto no devuelve nada.
     */
    private function scopeLotToTenant($q)
    {
        if (! Schema::hasColumn('products', 'company_id')) return $q; // esquema legado sin multitenancy
        $tid = $this->tenantId();
        if ($tid === null) return $q->whereRaw('1 = 0');
        return $q->whereExists(function ($sub) use ($tid) {
            $sub->selectRaw('1')->from('products')
                ->whereColumn('products.id', 'product_lots.product_id')
                ->where('products.company_id', $tid);
        });
    }

    public function storeWarehouse(Request $request)
    {
        $request->validate(['code'=>'required|string|max:40','name'=>'required|string|max:160']);
        return DB::transaction(function() use ($request) {
            $data = [
                'code'=>strtoupper(trim($request->input('code'))),
                'name'=>trim($request->input('name')),
                'type'=>$request->input('type','almacen'),
                'status'=>$request->input('status','activo'),
                'notes'=>$request->input('notes'),
                'created_at'=>now(),
                'updated_at'=>now(),
            ];
            foreach (['address','phone','responsible','is_default'] as $key) {
                if (Schema::hasColumn('warehouses', $key)) {
                    $data[$key] = $key === 'is_default' ? $request->boolean('is_default') : $request->input($key);
                }
            }
            $id = DB::table('warehouses')->insertGetId($data);
            if ($request->boolean('create_default_locations', true)) {
                $this->createDefaultLocations($id);
            }
            return response()->json([
                'warehouse'=>DB::table('warehouses')->where('id',$id)->first(),
                'locations'=>DB::table('warehouse_locations')->where('warehouse_id',$id)->orderBy('code')->get(),
            ], 201);
        });
    }

    public function updateWarehouse(Request $request, $id)
    {
        $warehouse = DB::table('warehouses')->where('id',$id)->first();
        if (!$warehouse) return response()->json(['message'=>'Almacén no encontrado'], 404);
        $data = $request->only(['code','name','type','status','notes','address','phone','responsible','is_default']);
        if (isset($data['code'])) $data['code'] = strtoupper(trim($data['code']));
        if (array_key_exists('is_default',$data)) $data['is_default'] = $request->boolean('is_default');
        $data['updated_at'] = now();
        foreach (array_keys($data) as $key) if (!Schema::hasColumn('warehouses',$key)) unset($data[$key]);
        DB::table('warehouses')->where('id',$id)->update($data);
        return response()->json(DB::table('warehouses')->where('id',$id)->first());
    }

    public function storeLocation(Request $request)
    {
        $request->validate(['warehouse_id'=>'required','code'=>'required','name'=>'required']);
        $data = $request->only(['warehouse_id','code','name','zone','type','cold_chain','temperature_min','temperature_max','status','notes']);
        $data['cold_chain'] = $request->boolean('cold_chain'); $data['created_at']=now(); $data['updated_at']=now();
        $id = DB::table('warehouse_locations')->insertGetId($data);
        return response()->json(DB::table('warehouse_locations')->where('id',$id)->first(), 201);
    }

    public function storeLot(Request $request)
    {
        $request->validate(['product_id'=>'required|integer','lot_number'=>'required|string','expiry_date'=>'required|date','qty'=>'required|numeric|min:0','location_id'=>'required|integer','purchase_order_id'=>'nullable|integer','provider_id'=>'nullable|integer']);
        $loc = DB::table('warehouse_locations')->where('id',$request->input('location_id'))->first();
        if (!$loc) return response()->json(['message'=>'Ubicación inválida'], 422);
        return DB::transaction(function() use ($request, $loc) {
            $qty = (float)$request->input('qty');
            $data = [
                'product_id'=>(int)$request->input('product_id'), 'lot'=>$request->input('lot_number'), 'lot_number'=>$request->input('lot_number'),
                'batch_code'=>$request->input('batch_code',$request->input('lot_number')), 'expiry'=>$request->input('expiry_date'), 'expiry_date'=>$request->input('expiry_date'),
                'qty'=>$qty, 'qty_available'=>$qty, 'qty_reserved'=>0, 'stock'=>$qty, 'cost'=>(float)$request->input('cost',0), 'price'=>(float)$request->input('price',0),
                'warehouse_id'=>$loc->warehouse_id, 'location_id'=>$loc->id, 'quality_status'=>$request->input('quality_status','aprobado'), 'status'=>$request->input('status','ok'),
                'notes'=>$request->input('notes'), 'created_at'=>now(), 'updated_at'=>now(),
            ];
            // company_id: `storeLot` era el único camino de alta de lotes que no
            // lo escribía (upsertProductLot sí), dejando lotes huérfanos que
            // ningún filtro por tenant volvía a encontrar.
            $tid = $this->tenantId();
            if ($tid) { $data['company_id'] = $tid; }
            // Procedencia del lote (ver `stampLotProvenance`).
            $data = array_merge($data, $this->lotProvenanceData(
                $request->input('purchase_order_id'),
                $request->input('provider_id'),
                $request->input('supplier_ruc')
            ));
            foreach (array_keys($data) as $key) if (!Schema::hasColumn('product_lots',$key)) unset($data[$key]);
            $id = DB::table('product_lots')->insertGetId($data);
            $this->syncProductStock($request->input('product_id'));
            $this->movement($request,'inventory_initial',$request->input('product_id'),$id,$request->input('lot_number'),$qty,$request->input('cost',0),$request->input('price',0),'product_lot',$id,'Ingreso por recepción de mercadería');
            return response()->json($this->findLot($id), 201);
        });
    }

    public function updateLot(Request $request, $id)
    {
        $lot = $this->scopeLotToTenant(DB::table('product_lots')->where('id',$id))->first();
        if (!$lot) return response()->json(['message'=>'Lote no encontrado'], 404);
        $data = $request->only(['expiry_date','expiry','cost','price','location_id','warehouse_id','quality_status','status','notes','quarantine_reason']);
        if ($request->filled('location_id')) { $loc=DB::table('warehouse_locations')->where('id',$request->input('location_id'))->first(); if($loc) $data['warehouse_id']=$loc->warehouse_id; }
        if ($request->filled('qty_available')) {
            // Disponible nunca negativo; `stock` es su espejo (las ventas bajan
            // ambos). Y si el nuevo disponible supera el total físico `qty`, se
            // sube `qty` al mismo valor: encontraron más unidades de las
            // registradas — dejarlo como estaba creaba lotes con
            // qty_available > qty (inconsistentes para la validación de ventas).
            $data['qty_available'] = max(0.0, (float) $request->input('qty_available'));
            if (Schema::hasColumn('product_lots','stock')) $data['stock']=$data['qty_available'];
            if (Schema::hasColumn('product_lots','qty') && $data['qty_available'] > (float)($lot->qty ?? 0)) $data['qty'] = $data['qty_available'];
        }
        $data['updated_at']=now(); foreach (array_keys($data) as $key) if (!Schema::hasColumn('product_lots',$key)) unset($data[$key]);
        DB::table('product_lots')->where('id',$id)->update($data); $this->syncProductStock($lot->product_id);
        return response()->json($this->findLot($id));
    }

    public function adjustment(Request $request)
    {
        $request->validate(['product_lot_id'=>'required|integer','qty_delta'=>'required|numeric','reason'=>'required|string']);
        return DB::transaction(function() use ($request) {
            $lot = $this->scopeLotToTenant(DB::table('product_lots')->where('id',$request->input('product_lot_id')))->lockForUpdate()->first();
            if (!$lot) return response()->json(['message'=>'Lote no encontrado'], 404);
            $current = $this->available($lot); $delta = (float)$request->input('qty_delta'); $new = $current + $delta;
            if ($new < 0) return response()->json(['message'=>'El ajuste deja stock negativo. Operación bloqueada.'], 422);
            $this->setAvailable($lot->id, $new); $this->syncProductStock($lot->product_id);
            $this->movement($request, $delta >= 0 ? 'adjustment_in' : 'adjustment_out', $lot->product_id, $lot->id, $this->lotNumber($lot), abs($delta), $lot->cost ?? 0, $lot->price ?? 0, 'inventory_adjustment', $lot->id, $request->input('reason'));
            return response()->json(['ok'=>true, 'lot'=>$this->findLot($lot->id)]);
        });
    }

    public function transfer(Request $request)
    {
        $request->validate(['product_lot_id'=>'required|integer','to_location_id'=>'required|integer','qty'=>'required|numeric|min:0.01']);
        return DB::transaction(function() use ($request) {
            $source = $this->scopeLotToTenant(DB::table('product_lots')->where('id',$request->input('product_lot_id')))->lockForUpdate()->first();
            if (!$source) return response()->json(['message'=>'Lote origen no encontrado'], 404);
            $destLoc = DB::table('warehouse_locations')->where('id',$request->input('to_location_id'))->first();
            if (!$destLoc) return response()->json(['message'=>'Ubicación destino inválida'], 422);
            $qty = (float)$request->input('qty'); $avail = $this->available($source);
            if ($qty > $avail) return response()->json(['message'=>'No se puede transferir más stock del disponible'], 422);
            $code = 'TRF-'.date('Ymd-His').'-'.str_pad((string)rand(1,999),3,'0',STR_PAD_LEFT);
            $transferId = DB::table('inventory_transfers')->insertGetId(['code'=>$code,'from_warehouse_id'=>$source->warehouse_id ?? null,'to_warehouse_id'=>$destLoc->warehouse_id,'from_location_id'=>$source->location_id ?? null,'to_location_id'=>$destLoc->id,'status'=>'posted','created_by'=>$this->userId($request),'posted_at'=>now(),'notes'=>$request->input('notes'),'created_at'=>now(),'updated_at'=>now()]);
            $destLotId = $source->id;
            if ($qty == $avail) {
                $data=['location_id'=>$destLoc->id,'warehouse_id'=>$destLoc->warehouse_id,'updated_at'=>now()]; foreach(array_keys($data) as $k) if(!Schema::hasColumn('product_lots',$k)) unset($data[$k]); DB::table('product_lots')->where('id',$source->id)->update($data);
            } else {
                $this->setAvailable($source->id, $avail - $qty);
                $destLotId = $this->createSiblingLot($source, $destLoc, $qty);
            }
            DB::table('inventory_transfer_items')->insert(['transfer_id'=>$transferId,'product_id'=>$source->product_id,'source_lot_id'=>$source->id,'dest_lot_id'=>$destLotId,'lot'=>$this->lotNumber($source),'qty'=>$qty,'created_at'=>now(),'updated_at'=>now()]);
            $this->movement($request,'transfer_out',$source->product_id,$source->id,$this->lotNumber($source),$qty,$source->cost ?? 0,$source->price ?? 0,'inventory_transfer',$transferId,'Salida por transferencia');
            $this->movement($request,'transfer_in',$source->product_id,$destLotId,$this->lotNumber($source),$qty,$source->cost ?? 0,$source->price ?? 0,'inventory_transfer',$transferId,'Ingreso por transferencia');
            $this->syncProductStock($source->product_id);
            return response()->json(['ok'=>true,'transfer'=>DB::table('inventory_transfers')->where('id',$transferId)->first()]);
        });
    }

    public function stockCount(Request $request)
    {
        $request->validate(['product_lot_id'=>'required|integer','counted_qty'=>'required|numeric|min:0']);
        return DB::transaction(function() use ($request) {
            $lot = $this->scopeLotToTenant(DB::table('product_lots')->where('id',$request->input('product_lot_id')))->lockForUpdate()->first();
            if (!$lot) return response()->json(['message'=>'Lote no encontrado'], 404);
            $system = $this->available($lot); $counted=(float)$request->input('counted_qty'); $diff=$counted-$system;
            $code='CNT-'.date('Ymd-His').'-'.str_pad((string)rand(1,999),3,'0',STR_PAD_LEFT);
            $countId=DB::table('inventory_stock_counts')->insertGetId(['code'=>$code,'warehouse_id'=>$lot->warehouse_id ?? null,'location_id'=>$lot->location_id ?? null,'status'=>'posted','created_by'=>$this->userId($request),'posted_at'=>now(),'notes'=>$request->input('notes'),'created_at'=>now(),'updated_at'=>now()]);
            DB::table('inventory_stock_count_items')->insert(['stock_count_id'=>$countId,'product_id'=>$lot->product_id,'product_lot_id'=>$lot->id,'lot'=>$this->lotNumber($lot),'system_qty'=>$system,'counted_qty'=>$counted,'difference_qty'=>$diff,'action'=>$request->boolean('apply',true)?'adjusted':'observed','notes'=>$request->input('notes'),'created_at'=>now(),'updated_at'=>now()]);
            if ($request->boolean('apply', true) && abs($diff) > 0) { $this->setAvailable($lot->id, $counted); $this->movement($request,$diff>=0?'count_in':'count_out',$lot->product_id,$lot->id,$this->lotNumber($lot),abs($diff),$lot->cost ?? 0,$lot->price ?? 0,'stock_count',$countId,'Ajuste por conteo físico'); }
            if (Schema::hasColumn('product_lots','last_counted_at')) DB::table('product_lots')->where('id',$lot->id)->update(['last_counted_at'=>now(),'updated_at'=>now()]);
            $this->syncProductStock($lot->product_id);
            return response()->json(['ok'=>true,'stock_count'=>DB::table('inventory_stock_counts')->where('id',$countId)->first()]);
        });
    }

    public function changeStatus(Request $request, $id)
    {
        $lot = $this->scopeLotToTenant(DB::table('product_lots')->where('id',$id))->first(); if(!$lot) return response()->json(['message'=>'Lote no encontrado'],404);
        $status = $request->input('status','cuarentena'); $data=['updated_at'=>now()];
        if (Schema::hasColumn('product_lots','status')) $data['status']=$status;
        if (Schema::hasColumn('product_lots','quality_status')) $data['quality_status']=$request->input('quality_status', $status === 'ok' ? 'aprobado' : $status);
        if (Schema::hasColumn('product_lots','quarantine_reason')) $data['quarantine_reason']=$request->input('reason');
        DB::table('product_lots')->where('id',$id)->update($data);
        $this->movement($request,'quality_status',$lot->product_id,$lot->id,$this->lotNumber($lot),0,$lot->cost ?? 0,$lot->price ?? 0,'product_lot',$id,'Cambio estado: '.$status.' '.$request->input('reason'));
        return response()->json($this->findLot($id));
    }

    public function scrap(Request $request)
    {
        $request->validate(['product_lot_id'=>'required|integer','qty'=>'required|numeric|min:0.01','reason'=>'required|string']);
        return DB::transaction(function() use ($request) {
            $lot = $this->scopeLotToTenant(DB::table('product_lots')->where('id',$request->input('product_lot_id')))->lockForUpdate()->first();
            if (!$lot) return response()->json(['message'=>'Lote no encontrado'], 404);
            $qty = (float)$request->input('qty');
            $available = $this->available($lot);
            if ($qty > $available) return response()->json(['message'=>'No puedes retirar más unidades que las disponibles.'], 422);
            $scrapLoc = $this->findOrCreateScrapLocation($lot->warehouse_id ?? null);
            $code = 'SCR-'.date('Ymd-His').'-'.str_pad((string)rand(1,999),3,'0',STR_PAD_LEFT);
            $scrapId = null;
            if (Schema::hasTable('inventory_scraps')) {
                $scrapId = DB::table('inventory_scraps')->insertGetId([
                    'code'=>$code,
                    'product_id'=>$lot->product_id,
                    'product_lot_id'=>$lot->id,
                    'lot'=>$this->lotNumber($lot),
                    'warehouse_id'=>$lot->warehouse_id ?? null,
                    'location_id'=>$lot->location_id ?? null,
                    'scrap_location_id'=>$scrapLoc ? $scrapLoc->id : null,
                    'qty'=>$qty,
                    'reason'=>$request->input('reason'),
                    'responsible'=>$request->input('responsible'),
                    'status'=>'posted',
                    'posted_by'=>$this->userId($request),
                    'posted_at'=>now(),
                    'notes'=>$request->input('notes'),
                    'created_at'=>now(),
                    'updated_at'=>now(),
                ]);
            }
            $this->setAvailable($lot->id, $available - $qty);
            $qualityData = ['updated_at'=>now()];
            if (($available - $qty) <= 0.0001 && Schema::hasColumn('product_lots','status')) $qualityData['status'] = 'agotado';
            if (Schema::hasColumn('product_lots','quarantine_reason')) $qualityData['quarantine_reason'] = $request->input('reason');
            foreach (array_keys($qualityData) as $key) if (!Schema::hasColumn('product_lots',$key)) unset($qualityData[$key]);
            if (count($qualityData) > 1) DB::table('product_lots')->where('id',$lot->id)->update($qualityData);
            $this->movement($request,'scrap_out',$lot->product_id,$lot->id,$this->lotNumber($lot),-1*$qty,$lot->cost ?? 0,$lot->price ?? 0,'inventory_scrap',$scrapId ?: $lot->id,'Merma/caducado: '.$request->input('reason'));
            $this->syncProductStock($lot->product_id);
            return response()->json(['ok'=>true,'scrap_id'=>$scrapId,'lot'=>$this->findLot($lot->id)]);
        });
    }

    public function uploadAttachment(Request $request)
    {
        // Ver M-05 de la auditoría: tipo validado.
        $request->validate(['file'=>'required|file|max:10240|mimes:pdf,jpg,jpeg,png,webp,heic']);
        $disk = 's3';
        try {
            $path = $request->file('file')->store('inventory/'.date('Y/m'), 's3');
            $url = Storage::disk('s3')->url($path);
        } catch (\Throwable $e) {
            $disk = 'local';
            $path = $request->file('file')->store('inventory/'.date('Y/m'), 'local');
            $url = $path;
        }
        $id = DB::table('inventory_attachments')->insertGetId(['entity_type'=>$request->input('entity_type','inventory'),'entity_id'=>$request->input('entity_id'),'filename'=>$request->file('file')->getClientOriginalName(),'path'=>$path,'mime'=>$request->file('file')->getMimeType(),'size'=>$request->file('file')->getSize(),'uploaded_by'=>$this->userId($request),'notes'=>$request->input('notes'),'created_at'=>now(),'updated_at'=>now()]);
        return response()->json(['id'=>$id,'disk'=>$disk,'path'=>$path,'url'=>$url], 201);
    }

    /**
     * GET /inventory/attachments?entity_type=product_lot&entity_id=123
     * Adjuntos de una entidad (lote, producto…) con URL de descarga. Sin esto
     * la pantalla subía el archivo y no volvía a verlo ni podía borrarlo.
     */
    public function listAttachments(Request $request)
    {
        if (! Schema::hasTable('inventory_attachments')) return response()->json([]);
        $type = (string) $request->query('entity_type', 'product_lot');
        $entityId = (int) $request->query('entity_id', 0);
        if (! $entityId || ! $this->attachmentEntityVisible($type, $entityId)) return response()->json([]);
        $rows = DB::table('inventory_attachments')
            ->where('entity_type', $type)->where('entity_id', $entityId)
            ->orderByDesc('id')->get()
            ->map(function ($r) {
                $r->url = $this->attachmentUrl($r->path);
                return $r;
            });
        return response()->json($rows);
    }

    /**
     * DELETE /inventory/attachments/{id}
     * Borra el registro y el archivo. Solo si la entidad pertenece a la empresa
     * del usuario (los adjuntos no llevan company_id; se resuelve por el lote).
     */
    public function deleteAttachment(Request $request, $id)
    {
        if (! Schema::hasTable('inventory_attachments')) return response()->json(['message' => 'No disponible.'], 404);
        $row = DB::table('inventory_attachments')->where('id', (int) $id)->first();
        if (! $row) return response()->json(['message' => 'Adjunto no encontrado.'], 404);
        if (! $this->attachmentEntityVisible((string) $row->entity_type, (int) $row->entity_id)) {
            return response()->json(['message' => 'Adjunto no encontrado.'], 404);
        }
        foreach (['s3', 'local'] as $disk) {
            try { if (Storage::disk($disk)->exists($row->path)) Storage::disk($disk)->delete($row->path); } catch (\Throwable $e) { /* el registro se borra igual */ }
        }
        DB::table('inventory_attachments')->where('id', (int) $id)->delete();
        return response()->json(['ok' => true, 'id' => (int) $id]);
    }

    private function attachmentUrl(string $path): string
    {
        try { return Storage::disk('s3')->url($path); } catch (\Throwable $e) { return $path; }
    }

    /** ¿La entidad del adjunto es de la empresa del request? (product_lot → products.company_id). */
    private function attachmentEntityVisible(string $type, int $entityId): bool
    {
        $tid = app()->has('tenant') ? (app('tenant')->id ?? null) : null;
        if (! $tid || ! Schema::hasColumn('products', 'company_id')) return true;
        if ($type === 'product_lot' && Schema::hasTable('product_lots')) {
            return DB::table('product_lots as l')->join('products as p', 'p.id', '=', 'l.product_id')
                ->where('l.id', $entityId)->where('p.company_id', $tid)->exists();
        }
        if ($type === 'product') {
            return DB::table('products')->where('id', $entityId)->where('company_id', $tid)->exists();
        }
        return true;
    }

    // ═══════════════════════════════════════════════════════════════════════
    //  Recepción de mercadería — plan micro (funciones 118 y 127)
    //
    //  El alta de la recepción sigue siendo `POST /purchases/receipts`
    //  (PurchaseAdvancedController@receive). Lo que falta ahí y se resuelve
    //  aquí es lo que hace utilizable la foto y el aviso de costo:
    //
    //   · la FACTURA con la que llegó y QUIÉN recibió — `purchase_receipts` no
    //     tenía columnas para eso, así que la foto no podía quedar unida a los
    //     cuatro datos que la vuelven prueba de un reclamo;
    //   · la PROCEDENCIA del lote — de qué orden y de qué proveedor vino.
    // ═══════════════════════════════════════════════════════════════════════

    /**
     * PUT /purchases/receipts/{id}/reception — función 118.
     *
     * Cierra la recepción con los datos que la foto necesita para servir de
     * prueba: factura/guía, responsable y hora. Y de paso sella la procedencia
     * de los lotes que entraron con esa recepción.
     */
    public function receptionMeta(Request $request, $id)
    {
        if (! Schema::hasTable('purchase_receipts')) {
            return response()->json(['message' => 'Recepciones no disponibles en esta instalación.'], 501);
        }

        $request->validate([
            'invoice'     => 'nullable|string|max:60',
            'received_by' => 'nullable|integer',
            'notes'       => 'nullable|string|max:2000',
        ]);

        $receipt = DB::table('purchase_receipts')->where('id', (int) $id)->first();
        if (! $receipt) { return response()->json(['message' => 'Recepción no encontrada'], 404); }

        $tid = $this->tenantId();
        if ($tid !== null && ! $this->receiptBelongsToTenant($receipt, $tid)) {
            return response()->json(['message' => 'Recepción no encontrada'], 404);
        }

        $data = ['updated_at' => now()];
        if ($request->filled('invoice')) { $data['invoice'] = trim((string) $request->input('invoice')); }
        // Por defecto, el responsable es quien está haciendo la recepción: es el
        // caso real (recibe quien está en el mostrador) y evita que quede en null.
        $data['received_by'] = $request->filled('received_by')
            ? (int) $request->input('received_by')
            : $this->actorId($request);
        if ($request->filled('notes')) { $data['notes'] = $request->input('notes'); }
        if ($tid !== null && empty($receipt->company_id)) { $data['company_id'] = $tid; }

        foreach (array_keys($data) as $key) {
            if (! Schema::hasColumn('purchase_receipts', $key)) { unset($data[$key]); }
        }
        if (count($data) > 1) {
            DB::table('purchase_receipts')->where('id', $receipt->id)->update($data);
        }

        $stamped = $this->stampLotProvenance($receipt->id);

        return response()->json([
            'receipt'       => $this->receptionResource($receipt->id),
            'lots_stamped'  => $stamped,
        ]);
    }

    /** GET /purchases/receipts/{id}/reception — la recepción con sus fotos. */
    public function receptionShow(Request $request, $id)
    {
        if (! Schema::hasTable('purchase_receipts')) {
            return response()->json(['message' => 'Recepciones no disponibles en esta instalación.'], 501);
        }
        $receipt = DB::table('purchase_receipts')->where('id', (int) $id)->first();
        if (! $receipt) { return response()->json(['message' => 'Recepción no encontrada'], 404); }

        $tid = $this->tenantId();
        if ($tid !== null && ! $this->receiptBelongsToTenant($receipt, $tid)) {
            return response()->json(['message' => 'Recepción no encontrada'], 404);
        }
        return response()->json($this->receptionResource($receipt->id));
    }

    /**
     * La recepción con orden, proveedor, factura, responsable, líneas y fotos.
     * Es la vista que el artboard llama «CADA FOTO QUEDA UNIDA A».
     */
    private function receptionResource($receiptId)
    {
        $r = DB::table('purchase_receipts as rec')
            ->leftJoin('purchase_orders as po', 'po.id', '=', 'rec.purchase_order_id')
            ->leftJoin('providers as pr', 'pr.id', '=', 'po.provider_id')
            ->select('rec.*', 'po.code as order_code', 'po.date as order_date', 'po.invoice as order_invoice',
                     'po.provider_id', 'pr.name as provider_name', 'pr.ruc as provider_ruc')
            ->where('rec.id', $receiptId)
            ->first();
        if (! $r) { return null; }

        $row = (array) $r;

        // La factura de la recepción manda; si no la anotaron todavía, se cae a
        // la de la orden — pero se dice cuál se está mostrando, para no hacer
        // pasar el dato de la orden por el de la entrega.
        $row['invoice_source'] = ! empty($r->invoice ?? null) ? 'receipt' : (! empty($r->order_invoice) ? 'order' : null);
        $row['invoice_label']  = ($r->invoice ?? null) ?: ($r->order_invoice ?: null);

        $row['received_by_name'] = null;
        if (! empty($r->received_by ?? null) && Schema::hasTable('users')) {
            $row['received_by_name'] = DB::table('users')->where('id', $r->received_by)->value('name');
        }

        // Días entre la orden y la llegada — «Orden del 22 ago · llegó hoy · 4 días».
        $row['lead_time_days'] = null;
        if (! empty($r->order_date) && ! empty($r->received_at)) {
            try {
                $row['lead_time_days'] = (int) \Carbon\Carbon::parse($r->order_date)
                    ->startOfDay()->diffInDays(\Carbon\Carbon::parse($r->received_at)->startOfDay(), true);
            } catch (\Throwable $e) { $row['lead_time_days'] = null; }
        }

        $row['items'] = Schema::hasTable('purchase_receipt_items')
            ? DB::table('purchase_receipt_items as ri')
                ->leftJoin('products as p', 'p.id', '=', 'ri.product_id')
                ->select('ri.*', 'p.name as product_name', 'p.price as sale_price')
                ->where('ri.receipt_id', $receiptId)->orderBy('ri.id')->get()
            : collect();

        // Fotos: se reutiliza `purchase_document_attachments` con
        // entity_type='receipt', que es lo que ya guardaba el módulo.
        $row['attachments'] = Schema::hasTable('purchase_document_attachments')
            ? DB::table('purchase_document_attachments')
                ->where('entity_type', 'receipt')->where('entity_id', $receiptId)
                ->orderByDesc('id')->get()
            : collect();

        return $row;
    }

    /**
     * POST /purchases/cost-alerts — función 127, evaluación (no persiste nada).
     *
     * Entra lo que se está por recibir; sale el aviso rojo ANTES de guardar.
     *
     * El costo anterior sale SIEMPRE del último lote (`product_lots.cost`),
     * jamás de `products.cost`: en buena parte del catálogo `products.cost` está
     * por caja mientras el lote está por unidad de venta, y compararlos
     * dispararía rojos falsos en masa. Si el producto no tiene ningún lote
     * previo con costo, no hay con qué comparar y NO se inventa un anterior:
     * la línea sale con `previous_cost: null` y sin alerta de subida.
     */
    public function costAlerts(Request $request)
    {
        $request->validate([
            'items'                 => 'required|array|min:1',
            'items.*.product_id'    => 'required|integer',
            'items.*.unit_cost'     => 'required|numeric|min:0',
            'items.*.qty'           => 'nullable|numeric|min:0',
            'min_margin_pct'        => 'nullable|numeric|min:0|max:99',
            'exclude_lot_id'        => 'nullable|integer',
        ]);

        $minMargin = $request->filled('min_margin_pct')
            ? (float) $request->input('min_margin_pct')
            : $this->minMarginPct();

        $tid  = $this->tenantId();
        $rows = [];

        foreach ($request->input('items') as $item) {
            $productId = (int) $item['product_id'];
            $newCost   = (float) $item['unit_cost'];
            $qty       = isset($item['qty']) ? (float) $item['qty'] : 0.0;

            $product = DB::table('products')->where('id', $productId)
                ->when($tid && Schema::hasColumn('products', 'company_id'), fn($q) => $q->where('company_id', $tid))
                ->first();
            if (! $product) { continue; }

            $previous  = $this->lastLotCost($productId, $request->input('exclude_lot_id'));
            $salePrice = (float) ($product->price ?? 0);

            $newMargin = $salePrice > 0 ? (($salePrice - $newCost) / $salePrice) * 100 : null;
            $prevMargin = ($previous && $salePrice > 0 && $previous->cost > 0)
                ? (($salePrice - (float) $previous->cost) / $salePrice) * 100
                : null;

            // Precio que mantiene el margen que se ganaba antes. Sin margen
            // anterior conocido no se sugiere nada — el mínimo configurado no es
            // «lo que ganabas», y presentarlo como tal sería mentir.
            $suggested = null;
            if ($prevMargin !== null && $prevMargin < 100 && $prevMargin > 0) {
                $suggested = round($newCost / (1 - ($prevMargin / 100)), 2);
            }

            $costWentUp = $previous && (float) $previous->cost > 0 && $newCost > (float) $previous->cost;
            $marginBelowFloor = $newMargin !== null && $newMargin < $minMargin;

            // La regla del artboard: no salta por cualquier subida, salta cuando
            // la subida deja el margen por debajo del mínimo. Un +2 % que el
            // margen aguanta no molesta a nadie.
            $alert = $costWentUp && $marginBelowFloor;

            $severity = 'ok';
            if ($alert) { $severity = ($newMargin !== null && $newMargin < 0) ? 'critical' : 'warning'; }

            $rows[] = [
                'product_id'          => $productId,
                'product_name'        => $product->name ?? null,
                'previous_cost'       => $previous ? round((float) $previous->cost, 4) : null,
                'previous_lot_id'     => $previous->id ?? null,
                'previous_lot'        => $previous->lot_label ?? null,
                'previous_lot_date'   => $previous->created_at ?? null,
                'new_cost'            => round($newCost, 4),
                'sale_price'          => round($salePrice, 4),
                'previous_margin_pct' => $prevMargin === null ? null : round($prevMargin, 2),
                'new_margin_pct'      => $newMargin === null ? null : round($newMargin, 2),
                'cost_delta_pct'      => $costWentUp ? round(((($newCost - (float) $previous->cost) / (float) $previous->cost) * 100), 2) : null,
                'min_margin_pct'      => round($minMargin, 2),
                'suggested_price'     => $suggested,
                'qty'                 => $qty,
                // Plata en juego si entran todas las unidades y se venden al
                // precio de hoy. Negativo = pérdida.
                'exposure'            => ($salePrice > 0 && $qty > 0) ? round(($salePrice - $newCost) * $qty, 2) : 0,
                'alert'               => $alert,
                'severity'            => $severity,
                // Por qué no hay comparación, cuando no la hay.
                'reason_no_baseline'  => $previous ? null : 'sin_lote_anterior',
            ];
        }

        return response()->json([
            'min_margin_pct' => round($minMargin, 2),
            'alerts'         => array_values(array_filter($rows, fn($r) => $r['alert'])),
            'lines'          => $rows,
            // Se dice de dónde salió el costo anterior para que nadie asuma que
            // se comparó contra products.cost.
            'baseline'       => 'product_lots.cost (último lote con costo)',
        ]);
    }

    /**
     * POST /purchases/cost-alerts/decision — función 127, la decisión.
     *
     * Guarda qué hizo el usuario con el aviso. «Aceptar y seguir igual» deja el
     * producto marcado como «vendes por debajo del costo» hasta que el precio
     * cambie; «subir el precio» actualiza `products.price` y cierra el aviso.
     */
    public function costAlertDecision(Request $request)
    {
        if (! Schema::hasTable('purchase_cost_alerts')) {
            return response()->json(['message' => 'Falta la migración de avisos de costo.'], 501);
        }

        $request->validate([
            'product_id'         => 'required|integer',
            'new_cost'           => 'required|numeric|min:0',
            'decision'           => 'required|in:price_raised,accepted,review',
            'new_price'          => 'nullable|numeric|min:0',
            'note'               => 'nullable|string|max:500',
            'purchase_order_id'  => 'nullable|integer',
            'purchase_receipt_id'=> 'nullable|integer',
            'previous_cost'      => 'nullable|numeric|min:0',
            'previous_lot_id'    => 'nullable|integer',
        ]);

        $tid       = $this->tenantId();
        $productId = (int) $request->input('product_id');
        $decision  = (string) $request->input('decision');

        $product = DB::table('products')->where('id', $productId)
            ->when($tid && Schema::hasColumn('products', 'company_id'), fn($q) => $q->where('company_id', $tid))
            ->first();
        if (! $product) { return response()->json(['message' => 'Producto no encontrado'], 404); }

        if ($decision === 'price_raised' && ! $request->filled('new_price')) {
            return response()->json(['message' => 'Para subir el precio hace falta el precio nuevo.'], 422);
        }

        return DB::transaction(function () use ($request, $product, $productId, $decision, $tid) {
            $newCost  = (float) $request->input('new_cost');
            $previous = $this->lastLotCost($productId, null);
            $prevCost = $request->filled('previous_cost')
                ? (float) $request->input('previous_cost')
                : ($previous ? (float) $previous->cost : null);

            $salePrice = (float) ($product->price ?? 0);
            if ($decision === 'price_raised') {
                $salePrice = (float) $request->input('new_price');
                DB::table('products')->where('id', $productId)
                    ->update(['price' => $salePrice, 'updated_at' => now()]);
                \App\Http\Controllers\Api\ProductController::forgetProductsIndex();
            }

            $newMargin  = $salePrice > 0 ? (($salePrice - $newCost) / $salePrice) * 100 : null;
            $prevMargin = ($prevCost && $prevCost > 0 && ($product->price ?? 0) > 0)
                ? ((((float) $product->price) - $prevCost) / ((float) $product->price)) * 100
                : null;
            $minMargin  = $this->minMarginPct();

            $data = [
                'company_id'          => $tid,
                'product_id'          => $productId,
                'purchase_order_id'   => $request->input('purchase_order_id') ?: null,
                'purchase_receipt_id' => $request->input('purchase_receipt_id') ?: null,
                'previous_lot_id'     => $request->input('previous_lot_id') ?: ($previous->id ?? null),
                'previous_lot'        => $previous->lot_label ?? null,
                'previous_cost'       => $prevCost,
                'new_cost'            => $newCost,
                'sale_price'          => $salePrice,
                'new_margin_pct'      => $newMargin === null ? null : round($newMargin, 2),
                'previous_margin_pct' => $prevMargin === null ? null : round($prevMargin, 2),
                'min_margin_pct'      => round($minMargin, 2),
                'suggested_price'     => $request->input('suggested_price'),
                'qty'                 => (float) $request->input('qty', 0),
                'exposure'            => round(($salePrice - $newCost) * (float) $request->input('qty', 0), 2),
                'decision'            => $decision,
                'decided_price'       => $decision === 'price_raised' ? $salePrice : null,
                'decision_note'       => $request->input('note'),
                'decided_by'          => $this->actorId($request),
                'decided_at'          => now(),
                // Solo se cierra si el margen quedó sano. «Aceptar y seguir igual»
                // deja el aviso vivo a propósito: es el que alimenta «vendes por
                // debajo del costo» del Inicio.
                'resolved'            => $newMargin !== null && $newMargin >= $minMargin,
                'created_at'          => now(),
                'updated_at'          => now(),
            ];
            foreach (array_keys($data) as $key) {
                if (! Schema::hasColumn('purchase_cost_alerts', $key)) { unset($data[$key]); }
            }
            $id = DB::table('purchase_cost_alerts')->insertGetId($data);

            return response()->json(DB::table('purchase_cost_alerts')->where('id', $id)->first(), 201);
        });
    }

    /** GET /purchases/cost-alerts — avisos abiertos («vendes por debajo del costo»). */
    public function costAlertsOpen(Request $request)
    {
        if (! Schema::hasTable('purchase_cost_alerts')) { return response()->json(['alerts' => []]); }
        $tid = $this->tenantId();

        $rows = DB::table('purchase_cost_alerts as a')
            ->leftJoin('products as p', 'p.id', '=', 'a.product_id')
            ->select('a.*', 'p.name as product_name', 'p.price as current_price')
            ->where('a.resolved', false)
            ->when($tid, fn($q) => $q->where('a.company_id', $tid))
            ->when(! $tid, fn($q) => $q->whereRaw('1 = 0'))
            ->orderByDesc('a.id')->limit(100)->get();

        return response()->json(['alerts' => $rows]);
    }

    // ── Procedencia del lote ─────────────────────────────────────────────────

    /**
     * EL ARREGLO. Sella en los lotes de una recepción de qué orden y de qué
     * proveedor vinieron.
     *
     * `product_lots.purchase_order_id` estaba declarado pero ningún código lo
     * escribía, así que «de qué compra vino este lote» se perdía en el momento
     * mismo de recibir. Sin ese dato la función 124 no puede saber a quién
     * devolver — y adivinarlo por `products.provider_id` sería inventarlo.
     *
     * Idempotente: solo rellena lo que está vacío, nunca pisa una procedencia
     * ya registrada.
     *
     * @return int lotes sellados
     */
    private function stampLotProvenance($receiptId)
    {
        if (! Schema::hasTable('product_lots') || ! Schema::hasTable('purchase_receipt_items')) { return 0; }
        if (! Schema::hasColumn('product_lots', 'purchase_order_id')) { return 0; }

        $receipt = DB::table('purchase_receipts')->where('id', $receiptId)->first();
        if (! $receipt || empty($receipt->purchase_order_id)) { return 0; }

        $order = DB::table('purchase_orders')->where('id', $receipt->purchase_order_id)->first();
        if (! $order) { return 0; }

        $ruc = ! empty($order->provider_id)
            ? DB::table('providers')->where('id', $order->provider_id)->value('ruc')
            : null;

        $lotCol = Schema::hasColumn('product_lots', 'lot') ? 'lot'
            : (Schema::hasColumn('product_lots', 'lot_number') ? 'lot_number' : null);
        if (! $lotCol) { return 0; }

        $items = DB::table('purchase_receipt_items')->where('receipt_id', $receiptId)->get();
        $stamped = 0;

        foreach ($items as $item) {
            if (empty($item->product_id) || empty($item->lot)) { continue; }

            $lots = DB::table('product_lots')
                ->where('product_id', $item->product_id)
                ->where($lotCol, $item->lot)
                ->get();

            foreach ($lots as $lot) {
                $update = [];
                if (empty($lot->purchase_order_id)) { $update['purchase_order_id'] = $order->id; }
                if (Schema::hasColumn('product_lots', 'provider_id') && empty($lot->provider_id) && ! empty($order->provider_id)) {
                    $update['provider_id'] = $order->provider_id;
                }
                if (Schema::hasColumn('product_lots', 'supplier_ruc') && empty($lot->supplier_ruc) && $ruc) {
                    $update['supplier_ruc'] = $ruc;
                }
                if (Schema::hasColumn('product_lots', 'company_id') && empty($lot->company_id) && ! empty($order->company_id)) {
                    $update['company_id'] = $order->company_id;
                }
                if (empty($update)) { continue; }
                $update['updated_at'] = now();
                DB::table('product_lots')->where('id', $lot->id)->update($update);
                $stamped++;
            }
        }

        return $stamped;
    }

    /** POST /purchases/lots/stamp-provenance — sella una recepción a mano. */
    public function stampProvenance(Request $request)
    {
        $request->validate(['receipt_id' => 'required|integer']);
        $receipt = DB::table('purchase_receipts')->where('id', (int) $request->input('receipt_id'))->first();
        if (! $receipt) { return response()->json(['message' => 'Recepción no encontrada'], 404); }

        $tid = $this->tenantId();
        if ($tid !== null && ! $this->receiptBelongsToTenant($receipt, $tid)) {
            return response()->json(['message' => 'Recepción no encontrada'], 404);
        }
        return response()->json(['lots_stamped' => $this->stampLotProvenance($receipt->id)]);
    }

    /** Columnas de procedencia para un alta de lote, resolviendo el proveedor. */
    private function lotProvenanceData($orderId, $providerId, $supplierRuc)
    {
        $data = [];
        $order = $orderId ? DB::table('purchase_orders')->where('id', (int) $orderId)->first() : null;
        if ($order) {
            $data['purchase_order_id'] = $order->id;
            if (empty($providerId) && ! empty($order->provider_id)) { $providerId = $order->provider_id; }
        }
        if ($providerId) {
            $data['provider_id'] = (int) $providerId;
            if (empty($supplierRuc)) {
                $supplierRuc = DB::table('providers')->where('id', (int) $providerId)->value('ruc');
            }
        }
        if ($supplierRuc) { $data['supplier_ruc'] = $supplierRuc; }
        return $data;
    }

    /**
     * Último lote CON COSTO de un producto. Es la única referencia válida para
     * el aviso de costo: `products.cost` está por caja en buena parte del
     * catálogo mientras el lote está por unidad de venta.
     */
    private function lastLotCost($productId, $excludeLotId = null)
    {
        if (! Schema::hasTable('product_lots')) { return null; }
        $lot = DB::table('product_lots')
            ->where('product_id', $productId)
            ->where('cost', '>', 0)
            ->when($excludeLotId, fn($q) => $q->where('id', '!=', (int) $excludeLotId))
            ->orderByDesc('id')
            ->first();
        if (! $lot) { return null; }
        $lot->lot_label = $lot->lot ?? $lot->lot_number ?? $lot->batch_code ?? null;
        return $lot;
    }

    /**
     * Margen mínimo bajo el cual el aviso salta. Configurable en
     * `system_settings` con clave `purchases.min_margin_pct`; por defecto 10 %.
     */
    private function minMarginPct()
    {
        $default = 10.0;
        if (! Schema::hasTable('system_settings')) { return $default; }
        try {
            $value = DB::table('system_settings')->where('key', 'purchases.min_margin_pct')->value('value');
            if ($value === null || $value === '') { return $default; }
            $parsed = (float) $value;
            return ($parsed >= 0 && $parsed < 100) ? $parsed : $default;
        } catch (\Throwable $e) {
            return $default;
        }
    }

    /**
     * Quién está haciendo la acción, para `received_by` / `decided_by`.
     *
     * NO se usa el `userId()` de este controlador: ese cae a 1 cuando el
     * atributo `oauth_user_id` no viene, y en la práctica no viene — grabaría
     * al usuario 1 de OTRA compañía como responsable de la recepción, que es
     * justo el dato que la función 118 necesita que sea cierto. Aquí se prefiere
     * el usuario resuelto por el middleware `oauth` y, si no hay, se deja null:
     * mejor vacío que un responsable equivocado.
     */
    private function actorId(Request $request)
    {
        $user = $request->user();
        if ($user && ! empty($user->id)) { return (int) $user->id; }
        $attr = $request->attributes->get('oauth_user_id');
        return $attr ? (int) $attr : null;
    }

    /**
     * `purchase_receipts` no tuvo `company_id` hasta la migración 2026_08_27_000300,
     * así que en las filas viejas el tenant solo se puede comprobar por la orden.
     */
    private function receiptBelongsToTenant($receipt, $tid)
    {
        if (Schema::hasColumn('purchase_receipts', 'company_id') && ! empty($receipt->company_id)) {
            return (int) $receipt->company_id === (int) $tid;
        }
        if (! empty($receipt->purchase_order_id) && Schema::hasColumn('purchase_orders', 'company_id')) {
            $companyId = DB::table('purchase_orders')->where('id', $receipt->purchase_order_id)->value('company_id');
            // Orden sin compañía = dato viejo sin scope: se deja pasar, es lo
            // que ya hacía el resto del módulo.
            return $companyId === null || (int) $companyId === (int) $tid;
        }
        return true;
    }

    private function createDefaultLocations($warehouseId)
    {
        $defaults = [
            ['code'=>'TRASTIENDA','name'=>'Trastienda / recepción','zone'=>'Reserva','type'=>'rack','cold_chain'=>false,'notes'=>'Aquí entra la mercadería recibida de proveedores.'],
            ['code'=>'MOSTRADOR','name'=>'Mostrador / vitrina','zone'=>'Venta','type'=>'vitrina','cold_chain'=>false,'notes'=>'Aquí se ubica lo disponible para dispensación.'],
            ['code'=>'FRIO-01','name'=>'Refrigerador 1','zone'=>'Cadena de frío','type'=>'refrigerado','cold_chain'=>true,'temperature_min'=>2,'temperature_max'=>8,'notes'=>'Medicamentos con temperatura controlada.'],
            ['code'=>'CUARENTENA','name'=>'Cuarentena / observados','zone'=>'Calidad','type'=>'cuarentena','cold_chain'=>false,'notes'=>'No vender. Lotes bloqueados, observados o DIGEMID.'],
            ['code'=>'MERMA','name'=>'Merma / vencidos','zone'=>'Virtual','type'=>'merma','cold_chain'=>false,'notes'=>'Ubicación virtual para auditoría de vencidos, rotos o pérdidas.'],
        ];
        foreach ($defaults as $loc) {
            $loc['warehouse_id'] = $warehouseId;
            $loc['status'] = 'activo';
            $loc['created_at'] = now();
            $loc['updated_at'] = now();
            foreach (array_keys($loc) as $key) if (!Schema::hasColumn('warehouse_locations',$key)) unset($loc[$key]);
            DB::table('warehouse_locations')->updateOrInsert(['warehouse_id'=>$warehouseId,'code'=>$loc['code']], $loc);
        }
    }

    private function findOrCreateScrapLocation($warehouseId)
    {
        if (!$warehouseId) {
            $warehouseId = DB::table('warehouses')->orderBy('id')->value('id');
        }
        if (!$warehouseId) return null;
        $loc = DB::table('warehouse_locations')->where('warehouse_id',$warehouseId)->where(function($q){
            $q->where('code','MERMA')->orWhere('type','merma')->orWhere('type','scrap');
        })->first();
        if ($loc) return $loc;
        $data = [
            'warehouse_id'=>$warehouseId,
            'code'=>'MERMA',
            'name'=>'Merma / vencidos',
            'zone'=>'Virtual',
            'type'=>'merma',
            'cold_chain'=>false,
            'status'=>'activo',
            'notes'=>'Ubicación virtual creada automáticamente para auditoría de mermas y vencidos.',
            'created_at'=>now(),
            'updated_at'=>now(),
        ];
        foreach (array_keys($data) as $key) if (!Schema::hasColumn('warehouse_locations',$key)) unset($data[$key]);
        $id = DB::table('warehouse_locations')->insertGetId($data);
        return DB::table('warehouse_locations')->where('id',$id)->first();
    }

    private function findLot($id) { $r=DB::table('product_lots as l')->leftJoin('products as p','p.id','=','l.product_id')->leftJoin('warehouses as w','w.id','=','l.warehouse_id')->leftJoin('warehouse_locations as loc','loc.id','=','l.location_id')->select('l.*','p.name as product','p.active','p.presentation','p.price','p.cost','p.min_stock','w.name as warehouse','loc.name as location','loc.code as location_code')->where('l.id',$id)->first(); return $r ? $this->lotResource($r) : null; }
    private function lotResource($r) { $qty = isset($r->qty_available) ? $r->qty_available : (isset($r->stock) ? $r->stock : (isset($r->qty) ? $r->qty : 0)); return array_merge((array)$r, ['lot_label'=>$r->lot_number ?? $r->lot ?? $r->batch_code ?? null, 'expiry_label'=>$r->expiry_date ?? $r->expiry ?? null, 'qty_available'=>(float)$qty, 'stock'=>(float)$qty, 'warehouse'=>$r->warehouse ?? null, 'location'=>$r->location ?? null]); }
    private function available($lot) { return isset($lot->qty_available) ? (float)$lot->qty_available : (isset($lot->stock) ? (float)$lot->stock : (float)($lot->qty ?? 0)); }
    private function setAvailable($lotId, $qty) { $data=['updated_at'=>now()]; if(Schema::hasColumn('product_lots','qty_available')) $data['qty_available']=$qty; if(Schema::hasColumn('product_lots','stock')) $data['stock']=$qty; if(Schema::hasColumn('product_lots','qty')) $data['qty']=$qty; DB::table('product_lots')->where('id',$lotId)->update($data); }
    private function lotNumber($lot) { return $lot->lot_number ?? $lot->lot ?? $lot->batch_code ?? ''; }
    private function createSiblingLot($source, $loc, $qty) { $data=(array)$source; unset($data['id']); $data['qty']=$qty; $data['qty_available']=$qty; if(isset($data['stock'])) $data['stock']=$qty; $data['qty_reserved']=0; $data['warehouse_id']=$loc->warehouse_id; $data['location_id']=$loc->id; $data['created_at']=now(); $data['updated_at']=now(); foreach(array_keys($data) as $k) if(!Schema::hasColumn('product_lots',$k)) unset($data[$k]); return DB::table('product_lots')->insertGetId($data); }
    private function syncProductStock($productId) { $col=Schema::hasColumn('product_lots','qty_available')?'qty_available':(Schema::hasColumn('product_lots','stock')?'stock':'qty'); $total=DB::table('product_lots')->where('product_id',$productId)->where(function($q){ $q->whereNull('status')->orWhereNotIn('status',['cuarentena','bloqueado','digemid','rechazado']); })->sum($col); DB::table('products')->where('id',$productId)->update(['stock'=>(int)$total,'updated_at'=>now()]); \App\Http\Controllers\Api\ProductController::forgetProductsIndex(); }
    private function movement(Request $r,$type,$productId,$lotId,$lot,$qty,$cost,$price,$sourceType,$sourceId,$notes) { if(!Schema::hasTable('inventory_movements')) return; DB::table('inventory_movements')->insert(['product_id'=>$productId,'product_lot_id'=>$lotId,'lot'=>$lot,'type'=>$type,'qty'=>$qty,'unit_cost'=>$cost,'unit_price'=>$price,'source_type'=>$sourceType,'source_id'=>$sourceId,'user_id'=>$this->userId($r),'notes'=>$notes,'created_at'=>now(),'updated_at'=>now()]); }
    /**
     * Actor de la operación. El `?: 1` que había aquí atribuía en silencio los
     * movimientos al usuario 1 —que en un pod compartido es de OTRA empresa—
     * cuando el atributo no venía poblado. Un registro de inventario con el
     * responsable equivocado es peor que uno sin responsable.
     */
    private function userId(Request $request)
    {
        $id = $request->attributes->get('oauth_user_id');
        if ($id) return (int) $id;
        return $request->user() ? ($request->user()->id ?? null) : null;
    }
}
