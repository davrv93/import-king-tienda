<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\BelongsToBranch;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class PurchaseController extends Controller
{
    use BelongsToBranch;
    private function nextCode($prefix)
    {
        $codes = DB::table('purchase_orders')
            ->where('code', 'like', $prefix . '%')
            ->pluck('code');
        $max = 0;
        foreach ($codes as $code) {
            $suffix = preg_replace('/\D+/', '', substr((string) $code, strlen($prefix)));
            $num = (int) $suffix;
            if ($num > $max) { $max = $num; }
        }
        return $prefix . str_pad((string) ($max + 1), 6, '0', STR_PAD_LEFT);
    }

    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    public function index()
    {
        $tid = $this->tenantId();
        $q = DB::table('purchase_orders')
            ->leftJoin('providers', 'providers.id', '=', 'purchase_orders.provider_id')
            ->select('purchase_orders.*', 'providers.name as supplier', 'providers.name as provider_name')
            ->orderByDesc('purchase_orders.id')->limit(200);
        if (Schema::hasColumn('purchase_orders', 'company_id')) {
            $tid === null ? $q->whereRaw('1 = 0') : $q->where('purchase_orders.company_id', $tid);
        }
        return response()->json($q->get());
    }

    /* ─── PUT /purchases/{id}/status — cambiar estado y/o guía de remisión ── */
    public function updateOrderState(Request $request, $id)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $q = DB::table('purchase_orders')->where('id', $id);
        if (Schema::hasColumn('purchase_orders', 'company_id')) $q->where('company_id', $tid);
        $order = $q->first();
        if (! $order) return response()->json(['message' => 'Orden no encontrada.'], 404);

        $data = ['updated_at' => now()];
        if ($request->filled('status')) {
            $allowed = ['pendiente', 'parcial', 'recibido', 'pagado', 'anulado', 'received', 'pending', 'partial', 'paid'];
            $status = strtolower(trim((string) $request->input('status')));
            if (! in_array($status, $allowed, true)) return response()->json(['message' => 'Estado no válido.'], 422);
            $data['status'] = $status;
        }
        if ($request->has('guia_remision') && Schema::hasColumn('purchase_orders', 'guia_remision')) {
            $g = trim((string) $request->input('guia_remision'));
            $data['guia_remision'] = $g !== '' ? $g : null;
        }
        DB::table('purchase_orders')->where('id', $id)->update($data);
        return response()->json([
            'ok' => true,
            'status' => $data['status'] ?? ($order->status ?? null),
            'guia_remision' => array_key_exists('guia_remision', $data) ? $data['guia_remision'] : ($order->guia_remision ?? null),
        ]);
    }

    /* ─── POST /purchases/{id}/anular — anulación con reversa real ───────── */
    // El «Anulado» del selector era solo cosmético: el stock sumado y la
    // cuenta por pagar quedaban vivos. Esto revierte del stock lo que se
    // pueda (lo ya vendido no se toca y se informa), cancela la cuenta por
    // pagar si no tiene abonos, y deja el rastro en el kardex.
    public function anular(Request $request, $id)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        return DB::transaction(function () use ($request, $tid, $id) {
            $q = DB::table('purchase_orders')->where('id', $id);
            if (Schema::hasColumn('purchase_orders', 'company_id')) $q->where('company_id', $tid);
            $order = $q->lockForUpdate()->first();
            if (! $order) return response()->json(['message' => 'Compra no encontrada.'], 404);
            if (in_array(strtolower((string) $order->status), ['anulado', 'cancelled'], true)) {
                return response()->json(['message' => 'Esta compra ya está anulada.'], 422);
            }

            // Con abonos hechos, anular descuadraría la caja: se deshacen
            // primero (botón ↩ en Cuentas por pagar) y recién se anula.
            $doc = $order->invoice ?: $order->code;
            $ap = null;
            if (Schema::hasTable('accounts_payable') && $doc) {
                $apQ = DB::table('accounts_payable')->where('document', $doc);
                if (Schema::hasColumn('accounts_payable', 'company_id')) $apQ->where('company_id', $tid);
                $ap = $apQ->lockForUpdate()->first();
                if ($ap && (float) $ap->paid_amount > 0) {
                    return response()->json(['message' => 'La cuenta por pagar tiene abonos por S/ '
                        . number_format((float) $ap->paid_amount, 2)
                        . '. Deshazlos primero (botón ↩ en Cuentas por pagar) y vuelve a anular.'], 422);
                }
            }

            $items = DB::table('purchase_order_items')->where('purchase_order_id', $id)->get();
            $revertidas = 0.0; $noRevertidas = 0.0;
            foreach ($items as $it) {
                $qty = (float) $it->qty;
                if ($qty <= 0 || ! $it->product_id) continue;
                $lq = DB::table('product_lots')->where('product_id', $it->product_id);
                if (Schema::hasColumn('product_lots', 'lot')) $lq->where('lot', $it->lot);
                elseif (Schema::hasColumn('product_lots', 'lot_number')) $lq->where('lot_number', $it->lot);
                $lote = $lq->lockForUpdate()->first();
                if (! $lote) { $noRevertidas += $qty; continue; }

                $disponible = (float) ($lote->qty_available ?? $lote->qty ?? $lote->stock ?? 0);
                $rev = min($qty, max(0, $disponible)); // lo ya vendido no se toca
                $noRevertidas += $qty - $rev;
                if ($rev > 0) {
                    $upd = ['updated_at' => now()];
                    foreach (['stock', 'qty', 'qty_available'] as $col) {
                        if (Schema::hasColumn('product_lots', $col)) $upd[$col] = max(0, (float) ($lote->$col ?? 0) - $rev);
                    }
                    DB::table('product_lots')->where('id', $lote->id)->update($upd);
                    $this->inventoryMovement($request, 'purchase_annulment', $it->product_id, $lote->id, $it->lot, -$rev, (float) $it->cost, 'purchase_order', $id, 'Anulación de compra ' . ($order->code ?: ('#' . $id)));
                    // FASE 5: la reversa también baja el pivot de la sucursal
                    // que recibió (guard: branch_id de la compra, explícito).
                    self::subBranchStock((int) $tid, (int) ($order->branch_id ?? 0), $it->product_id, $rev);
                    $revertidas += $rev;
                }
                $this->syncProductStock($it->product_id);
            }

            if ($ap) DB::table('accounts_payable')->where('id', $ap->id)->delete();

            $upd = ['status' => 'anulado', 'updated_at' => now()];
            if (Schema::hasColumn('purchase_orders', 'cancelled_at')) $upd['cancelled_at'] = now();
            if (Schema::hasColumn('purchase_orders', 'cancel_reason')) $upd['cancel_reason'] = trim((string) $request->input('motivo')) ?: 'Anulada desde compras';
            DB::table('purchase_orders')->where('id', $id)->update($upd);

            return response()->json([
                'ok' => true,
                'unidades_revertidas' => round($revertidas, 2),
                'unidades_no_revertidas' => round($noRevertidas, 2),
                'cuenta_por_pagar_cancelada' => (bool) $ap,
            ]);
        });
    }

    /* ─── POST /purchases/payables/{id}/unpay — deshacer abonos por error ── */
    public function unpayPayable(Request $request, $id)
    {
        // Blindaje: cuentas por pagar (financiero) SOLO gerencial (admin/contador).
        \App\Support\Roles::requiereGerencial();
        $tid = $this->tenantId();
        return DB::transaction(function () use ($request, $tid, $id) {
            $apQ = DB::table('accounts_payable')->where('id', $id);
            if (Schema::hasColumn('accounts_payable', 'company_id')) {
                $tid === null ? $apQ->whereRaw('1 = 0') : $apQ->where('company_id', $tid);
            }
            $ap = $apQ->lockForUpdate()->first();
            if (! $ap) return response()->json(['message' => 'Cuenta por pagar no encontrada.'], 404);
            $pagado = round((float) $ap->paid_amount, 2);
            if ($pagado <= 0) return response()->json(['message' => 'Esta cuenta no tiene abonos para deshacer.'], 422);
            $monto = round((float) $request->input('amount', $pagado), 2);
            if ($monto <= 0 || $monto > $pagado) return response()->json(['message' => "Monto inválido (abonado S/ {$pagado})."], 422);
            $nuevo = round($pagado - $monto, 2);
            DB::table('accounts_payable')->where('id', $id)->update([
                'paid_amount' => $nuevo,
                'status' => $nuevo <= 0 ? 'pendiente' : 'parcial',
                'updated_at' => now(),
            ]);
            if (Schema::hasTable('payable_payments')) {
                DB::table('payable_payments')->insert([
                    'company_id' => (int) ($ap->company_id ?? $tid ?? 0),
                    'payable_id' => (int) $id,
                    'amount' => -$monto,
                    'method' => null,
                    'user_id' => $this->userId($request),
                    'notes' => 'Reversa de abono',
                    'created_at' => now(), 'updated_at' => now(),
                ]);
            }
            return response()->json(['id' => (int) $id, 'paid_amount' => $nuevo, 'balance' => round((float) $ap->amount - $nuevo, 2)]);
        });
    }

    /* ─── GET /purchases/payables/{id}/payments — abonos con su fecha ─────── */
    public function payablePayments($id)
    {
        // Blindaje: cuentas por pagar (financiero) SOLO gerencial (admin/contador).
        \App\Support\Roles::requiereGerencial();
        $tid = $this->tenantId();
        if (! Schema::hasTable('payable_payments')) return response()->json(['rows' => []]);
        $q = DB::table('payable_payments as pp')
            ->leftJoin('users as u', 'u.id', '=', 'pp.user_id')
            ->where('pp.payable_id', (int) $id)
            ->select('pp.*', 'u.name as user_name')
            ->orderByDesc('pp.id');
        if ($tid !== null) $q->where('pp.company_id', $tid);
        return response()->json(['rows' => $q->get()]);
    }

    /* ─── GET /purchases/{id} — compra con sus ítems (para la OC/PDF) ─────── */
    public function show($id)
    {
        $tid = $this->tenantId();
        $q = DB::table('purchase_orders')
            ->leftJoin('providers', 'providers.id', '=', 'purchase_orders.provider_id')
            ->select('purchase_orders.*', 'providers.name as supplier', 'providers.name as provider_name')
            ->where('purchase_orders.id', $id);
        if (Schema::hasColumn('purchase_orders', 'company_id')) {
            $tid === null ? $q->whereRaw('1 = 0') : $q->where('purchase_orders.company_id', $tid);
        }
        $order = $q->first();
        if (! $order) return response()->json(['message' => 'Compra no encontrada.'], 404);
        $items = DB::table('purchase_order_items as i')
            ->leftJoin('products as p', 'p.id', '=', 'i.product_id')
            ->where('i.purchase_order_id', $id)
            ->selectRaw('i.*, COALESCE(p.name, CONCAT(\'Producto \', i.product_id)) as product_name')
            ->get();
        $order->items = $items;
        return response()->json($order);
    }

    /* ─── GET /purchases/payables — cuentas por pagar del tenant ──────────── */
    public function payables(Request $request)
    {
        // Blindaje: cuentas por pagar (financiero) SOLO gerencial (admin/contador).
        \App\Support\Roles::requiereGerencial();
        if (! Schema::hasTable('accounts_payable')) return response()->json(['rows' => [], 'totals' => ['pending' => 0, 'count' => 0]]);
        $tid = $this->tenantId();
        $q = DB::table('accounts_payable as ap')
            ->leftJoin('providers as p', 'p.id', '=', 'ap.provider_id')
            ->select('ap.*', 'p.name as provider_name');
        // La compra de origen, para abrir su detalle desde la fila: la cuenta
        // guarda el documento (factura o código de compra), no un FK.
        if (Schema::hasTable('purchase_orders')) {
            $tidPo = $tid !== null ? (int) $tid : null;
            $q->selectRaw(
                '(select po.id from purchase_orders po where (po.invoice = ap.document or po.code = ap.document)'
                . ($tidPo !== null ? ' and po.company_id = ' . $tidPo : '')
                . ' order by po.id desc limit 1) as purchase_order_id'
            );
        }
        if (Schema::hasColumn('accounts_payable', 'company_id')) {
            $tid === null ? $q->whereRaw('1 = 0') : $q->where('ap.company_id', $tid);
        }
        if ($request->filled('status')) $q->where('ap.status', $request->query('status'));
        $rows = $q->orderByDesc('ap.id')->limit(300)->get();
        $pend = collect($rows)->whereIn('status', ['pendiente', 'parcial'])->sum(fn ($r) => (float) $r->amount - (float) $r->paid_amount);
        return response()->json(['rows' => $rows, 'totals' => ['pending' => round($pend, 2), 'count' => collect($rows)->whereIn('status', ['pendiente', 'parcial'])->count()]]);
    }

    /* ─── POST /purchases/payables/{id}/pay — abono a proveedor ──────────── */
    public function payPayable(Request $request, $id)
    {
        // Blindaje: cuentas por pagar (financiero) SOLO gerencial (admin/contador).
        \App\Support\Roles::requiereGerencial();
        $tid = $this->tenantId();
        return DB::transaction(function () use ($request, $tid, $id) {
            $apQ = DB::table('accounts_payable')->where('id', $id);
            if (Schema::hasColumn('accounts_payable', 'company_id')) {
                $tid === null ? $apQ->whereRaw('1 = 0') : $apQ->where('company_id', $tid);
            }
            $ap = $apQ->lockForUpdate()->first();
            if (! $ap) return response()->json(['message' => 'Cuenta por pagar no encontrada.'], 404);
            $balance = round((float) $ap->amount - (float) $ap->paid_amount, 2);
            if ($balance <= 0) return response()->json(['message' => 'Esta cuenta ya está pagada.'], 422);
            $amount = round((float) $request->input('amount', 0), 2);
            if ($amount <= 0 || $amount > $balance) return response()->json(['message' => "Abono inválido (saldo S/ {$balance})."], 422);
            $newPaid = round((float) $ap->paid_amount + $amount, 2);
            DB::table('accounts_payable')->where('id', $id)->update([
                'paid_amount' => $newPaid,
                'status' => $newPaid >= (float) $ap->amount ? 'pagado' : 'parcial',
                'updated_at' => now(),
            ]);
            // Registro individual del abono: fecha, monto y quién (auditoría).
            if (Schema::hasTable('payable_payments')) {
                DB::table('payable_payments')->insert([
                    'company_id' => (int) ($ap->company_id ?? $tid ?? 0),
                    'payable_id' => (int) $id,
                    'amount' => $amount,
                    'method' => trim((string) $request->input('method')) ?: null,
                    'user_id' => $this->userId($request),
                    'created_at' => now(), 'updated_at' => now(),
                ]);
            }
            return response()->json(['id' => $id, 'paid_amount' => $newPaid, 'balance' => round((float) $ap->amount - $newPaid, 2)], 201);
        });
    }

    public function store(Request $request)
    {
        $items = $request->input('items', []);
        if (! is_array($items) || count($items) === 0) {
            return response()->json(['message' => 'La compra no tiene items.'], 422);
        }

        foreach ($items as $it) {
            if (empty($it['product_id']) || empty($it['qty'])) {
                return response()->json(['message' => 'Cada item requiere producto y cantidad.'], 422);
            }
        }

        return DB::transaction(function () use ($request, $items) {
            $autoUpdateStock = $request->boolean('auto_update_stock', true);
            $subtotal = 0;
            foreach ($items as $it) {
                $subtotal += ((float) $it['qty']) * ((float) ($it['cost'] ?? $it['price'] ?? 0));
            }

            $igv = $request->filled('igv') ? (float) $request->input('igv') : round($subtotal * 0.18, 2);
            $total = $request->filled('total') ? (float) $request->input('total') : $subtotal + $igv;
            $providerId = $request->input('provider_id');
            if (! $providerId && $request->filled('provider')) {
                $providerId = DB::table('providers')
                    ->whereRaw('LOWER(COALESCE(name,\'\')) = ?', [strtolower(trim((string) $request->input('provider')))])
                    ->value('id');
            }

            $tid = $this->tenantId();
            $data = [
                'provider_id' => $providerId ? (int) $providerId : null,
                'user_id' => $this->userId($request),
                'code' => $this->nextCode('C'),
                'invoice' => $request->input('invoice') ?: $request->input('invoice_number') ?: $request->input('document_number'),
                'date' => $request->input('date') ?: $request->input('purchase_date') ?: now()->toDateString(),
                'status' => $request->input('status') ?: 'received',
                'total' => $total,
                'notes' => $request->input('notes'),
                'created_at' => now(),
                'updated_at' => now(),
            ];
            if (Schema::hasColumn('purchase_orders', 'document_type')) {
                $data['document_type'] = $request->input('document_type', 'factura');
            }
            if (Schema::hasColumn('purchase_orders', 'payment_method')) {
                $data['payment_method'] = $request->input('payment_mode') ?: $request->input('payment_method') ?: 'Contado';
            }
            if (Schema::hasColumn('purchase_orders', 'due_date')) {
                $data['due_date'] = $request->input('due_date');
            }
            if (Schema::hasColumn('purchase_orders', 'payment_terms') && $request->filled('payment_terms')) {
                $data['payment_terms'] = $request->input('payment_terms');
            }
            if (Schema::hasColumn('purchase_orders', 'expected_delivery_date') && $request->filled('expected_delivery_date')) {
                $data['expected_delivery_date'] = $request->input('expected_delivery_date');
            }

            if (Schema::hasColumn('purchase_orders', 'company_id') && $tid) $data['company_id'] = $tid;
            // FASE 5: trazabilidad — la compra queda marcada con la sucursal
            // activa (null en empresas sin sucursales: igual que hoy).
            if (Schema::hasColumn('purchase_orders', 'branch_id') && ($bid = $this->branchIdForInsert())) $data['branch_id'] = $bid;
            $id = DB::table('purchase_orders')->insertGetId($data);

            foreach ($items as $it) {
                $productId = (int) $it['product_id'];
                $qty = (float) $it['qty'];
                $cost = (float) ($it['cost'] ?? $it['price'] ?? 0);
                $lot = $it['lot'] ?? ('COMPRA-'.$id.'-'.$productId);
                $expiry = $it['expiry'] ?? null;

                DB::table('purchase_order_items')->insert([
                    'purchase_order_id' => $id,
                    'product_id' => $productId,
                    'lot' => $lot,
                    'expiry' => $expiry,
                    'qty' => $qty,
                    'cost' => $cost,
                    'temperature_received' => $it['temperature_received'] ?? null,
                    'status' => 'received',
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);

                if ($autoUpdateStock) {
                    $lotId = $this->upsertProductLot($productId, $lot, $expiry, $qty, $cost);
                    $this->inventoryMovement($request, 'purchase_receipt', $productId, $lotId, $lot, $qty, $cost, 'purchase_order', $id, 'Ingreso por compra simple');
                    $this->syncProductStock($productId);
                    // FASE 5: el pivot de la sucursal que recibe también sube
                    // (mismos criterios: si la capa no está activa, no-op).
                    self::addBranchStock((int) $tid, (int) $this->branchIdForInsert(), $productId, $qty);
                }
            }

            // Cuenta por pagar: compra al CRÉDITO (o con vencimiento) genera
            // saldo pendiente por proveedor — el arqueo de la tienda no se
            // toca (la compra no sale de caja hasta que se abona).
            // Normaliza acentos: "Crédito" → "credito" (str_contains 'cred'
            // fallaba sobre 'créd'). Crédito también si viene due_date.
            $paymentMode = strtolower((string) ($request->input('payment_mode') ?: $request->input('payment_method') ?: 'contado'));
            $paymentNorm = strtr($paymentMode, ['á'=>'a','é'=>'e','í'=>'i','ó'=>'o','ú'=>'u']);
            $isCredit = str_contains($paymentNorm, 'cred') || $request->filled('due_date');
            if ($isCredit && Schema::hasTable('accounts_payable') && $total > 0) {
                $ap = [
                    'provider_id' => $providerId ? (int) $providerId : null,
                    'document' => $data['invoice'] ?? $data['code'],
                    'amount' => $total,
                    'paid_amount' => 0,
                    'currency' => 'PEN',
                    'due_date' => $request->input('due_date'),
                    'status' => 'pendiente',
                    'notes' => 'Compra ' . $data['code'],
                    'created_at' => now(),
                    'updated_at' => now(),
                ];
                if (Schema::hasColumn('accounts_payable', 'company_id') && $tid) $ap['company_id'] = $tid;
                foreach (array_keys($ap) as $k) { if (! Schema::hasColumn('accounts_payable', $k)) unset($ap[$k]); }
                DB::table('accounts_payable')->insert($ap);
            }

            return response()->json(DB::table('purchase_orders')->where('id', $id)->first(), 201);
        });
    }

    private function upsertProductLot($productId, $lot, $expiry, $qty, $cost)
    {
        if (! Schema::hasTable('product_lots')) { return null; }
        $product = DB::table('products')->where('id', $productId)->first();
        $query = DB::table('product_lots')->where('product_id', $productId);
        if (Schema::hasColumn('product_lots', 'lot')) { $query->where('lot', $lot); }
        elseif (Schema::hasColumn('product_lots', 'lot_number')) { $query->where('lot_number', $lot); }
        $existing = $query->lockForUpdate()->first();

        $data = ['updated_at' => now()];
        if (Schema::hasColumn('product_lots', 'expiry')) { $data['expiry'] = $expiry; }
        if (Schema::hasColumn('product_lots', 'expiry_date')) { $data['expiry_date'] = $expiry; }
        if (Schema::hasColumn('product_lots', 'stock')) { $data['stock'] = ($existing ? (float) $existing->stock : 0) + $qty; }
        if (Schema::hasColumn('product_lots', 'qty')) { $data['qty'] = ($existing ? (float) $existing->qty : 0) + $qty; }
        if (Schema::hasColumn('product_lots', 'qty_available')) { $data['qty_available'] = ($existing ? (float) $existing->qty_available : 0) + $qty; }
        if (Schema::hasColumn('product_lots', 'qty_reserved')) { $data['qty_reserved'] = $existing ? (float) ($existing->qty_reserved ?? 0) : 0; }
        if (Schema::hasColumn('product_lots', 'cost')) { $data['cost'] = $cost; }
        if (Schema::hasColumn('product_lots', 'price')) { $data['price'] = $product ? (float) $product->price : 0; }
        if (Schema::hasColumn('product_lots', 'quality_status')) { $data['quality_status'] = 'aprobado'; }

        if ($existing) {
            DB::table('product_lots')->where('id', $existing->id)->update($data);
            return $existing->id;
        }

        $defaultLocation = Schema::hasTable('warehouse_locations') ? DB::table('warehouse_locations')->orderBy('id')->first() : null;
        $data['product_id'] = $productId;
        if (Schema::hasColumn('product_lots', 'company_id') && $product) { $data['company_id'] = $product->company_id ?? null; }
        if (Schema::hasColumn('product_lots', 'lot')) { $data['lot'] = $lot; }
        if (Schema::hasColumn('product_lots', 'lot_number')) { $data['lot_number'] = $lot; }
        if (Schema::hasColumn('product_lots', 'batch_code')) { $data['batch_code'] = $lot; }
        if (Schema::hasColumn('product_lots', 'status')) { $data['status'] = 'ok'; }
        if ($defaultLocation && Schema::hasColumn('product_lots', 'warehouse_id')) { $data['warehouse_id'] = $defaultLocation->warehouse_id; }
        if ($defaultLocation && Schema::hasColumn('product_lots', 'location_id')) { $data['location_id'] = $defaultLocation->id; }
        $data['created_at'] = now();
        foreach (array_keys($data) as $key) { if (! Schema::hasColumn('product_lots', $key)) { unset($data[$key]); } }
        return DB::table('product_lots')->insertGetId($data);
    }

    private function syncProductStock($productId)
    {
        if (! Schema::hasTable('product_lots')) { return; }
        $col = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available' : (Schema::hasColumn('product_lots', 'stock') ? 'stock' : 'qty');
        $total = DB::table('product_lots')
            ->where('product_id', $productId)
            ->where(function ($q) { $q->whereNull('status')->orWhereNotIn('status', ['cuarentena','bloqueado','digemid','rechazado']); })
            ->sum($col);
        DB::table('products')->where('id', $productId)->update(['stock' => (int) $total, 'updated_at' => now()]);
        \App\Http\Controllers\Api\ProductController::forgetProductsIndex();
    }

    private function inventoryMovement(Request $request, $type, $productId, $lotId, $lot, $qty, $unitCost, $sourceType, $sourceId, $notes)
    {
        if (! Schema::hasTable('inventory_movements')) { return; }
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

    private function userId(Request $request)
    {
        return $request->attributes->get('oauth_user_id') ?: optional($request->user())->id ?: 1;
    }
}
