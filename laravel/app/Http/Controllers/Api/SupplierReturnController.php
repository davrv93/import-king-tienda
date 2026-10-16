<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Devolución a proveedor — plan micro, funciones 123 y 124.
 *
 * 123 · «Devolución a proveedor»: producto, lote, cantidad y motivo → un
 *       documento (DEV-0007), no un mensaje de WhatsApp. Descuenta del lote,
 *       deja movimiento de inventario y queda enganchado a la orden y la factura.
 *
 * 124 · «Qué se puede devolver»: cruza los lotes por vencer con el plazo de
 *       devolución que el proveedor aceptó (función 125, en
 *       `providers.accepts_returns` / `providers.return_days_before_expiry`).
 *
 * ── La regla que manda en la 124 ──────────────────────────────────────────────
 * Si el lote no registra DE QUÉ COMPRA VINO, no se sugiere devolverlo. Se
 * muestra en gris, con el motivo escrito («proveedor no registrado»), para que
 * el hueco se note. NO se deduce el proveedor por `products.provider_id`: el
 * proveedor habitual de un producto no es necesariamente el que trajo ESE lote,
 * y mandar al dueño a reclamarle a quien no le vendió es peor que no sugerir
 * nada.
 *
 * La procedencia la escribe el sello de recepción
 * (`InventoryAdvancedController::stampLotProvenance`) y el backfill de la
 * migración 2026_08_27_000300.
 */
class SupplierReturnController extends Controller
{
    /** Motivos válidos de devolución (los cinco del artboard). */
    private const REASONS = ['damaged', 'expiring', 'not_ordered', 'wrong_product', 'exchange'];

    private const REASON_LABELS = [
        'damaged'       => 'Producto dañado',
        'expiring'      => 'Vence pronto',
        'not_ordered'   => 'No lo pedí',
        'wrong_product' => 'Producto equivocado',
        'exchange'      => 'Canje por otro',
    ];

    // ═══════════════════════════════════════════════════════════════════════
    //  124 · Qué se puede devolver
    // ═══════════════════════════════════════════════════════════════════════

    /**
     * GET /purchases/returnable-lots
     *
     * Query: ?horizon_days=180&provider_id=&include_unknown=1
     *
     * Devuelve TODOS los lotes por vencer con stock, cada uno con su estado:
     *   returnable      → el proveedor acepta canje y el lote está dentro del plazo
     *   window_expired  → acepta canje pero el plazo ya pasó («Tarde»)
     *   no_window       → dijo que acepta pero nadie anotó hasta cuántos días
     *   no_returns      → dijo expresamente que no acepta canje
     *   no_agreement    → hay proveedor pero nadie anotó el acuerdo todavía
     *   no_provider     → el lote no registra de qué compra vino → en gris
     *
     * El total de arriba («12 lotes · S/ 1,840») cuenta solo `returnable`.
     */
    public function returnableLots(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) { return response()->json($this->emptyReturnable()); }
        if (! Schema::hasTable('product_lots')) { return response()->json($this->emptyReturnable()); }

        $horizon = (int) $request->input('horizon_days', 180);
        $horizon = max(1, min($horizon, 730));
        $limit   = max(1, min((int) $request->input('limit', 120), 500));

        $hasProviderId = Schema::hasColumn('product_lots', 'provider_id');
        $hasOrderId    = Schema::hasColumn('product_lots', 'purchase_order_id');
        $hasAgreements = Schema::hasColumn('providers', 'accepts_returns')
            && Schema::hasColumn('providers', 'return_days_before_expiry');

        $qtyCol = $this->qtyColumn();
        $today  = now()->startOfDay();
        $limitDate = $today->copy()->addDays($horizon)->toDateString();

        $q = DB::table('product_lots as l')
            ->join('products as p', 'p.id', '=', 'l.product_id')
            ->select(
                'l.id', 'l.product_id', 'l.lot', 'l.lot_number', 'l.batch_code',
                'l.expiry', 'l.expiry_date', 'l.cost', 'l.status', 'l.supplier_ruc',
                DB::raw('l.' . $qtyCol . ' as qty_available'),
                'p.name as product_name', 'p.presentation'
            )
            ->where('p.company_id', $tid)
            ->where('l.' . $qtyCol, '>', 0)
            // Lotes bloqueados/en cuarentena no se ofrecen: primero hay que
            // resolver por qué están bloqueados.
            ->where(function ($w) {
                $w->whereNull('l.status')->orWhereNotIn('l.status', ['cuarentena', 'bloqueado', 'digemid', 'rechazado', 'agotado']);
            });

        // Fecha de vencimiento: el esquema arrastra dos columnas paralelas
        // (`expiry` y `expiry_date`), así que siempre se lee por COALESCE.
        $q->whereNotNull(DB::raw('COALESCE(l.expiry, l.expiry_date)'))
          ->whereRaw('COALESCE(l.expiry, l.expiry_date) <= ?', [$limitDate]);

        if ($hasProviderId) {
            $q->addSelect('l.provider_id')
              ->leftJoin('providers as pr', 'pr.id', '=', 'l.provider_id')
              ->addSelect('pr.name as provider_name');
            if ($hasAgreements) {
                $q->addSelect('pr.accepts_returns', 'pr.return_days_before_expiry');
            }
        }
        if ($hasOrderId) {
            $q->addSelect('l.purchase_order_id')
              ->leftJoin('purchase_orders as po', 'po.id', '=', 'l.purchase_order_id')
              ->addSelect('po.code as order_code', 'po.invoice as order_invoice');
        }
        if ($request->filled('provider_id') && $hasProviderId) {
            $q->where('l.provider_id', (int) $request->input('provider_id'));
        }

        $rows = $q->orderByRaw('COALESCE(l.expiry, l.expiry_date) asc')->limit($limit)->get();

        $out = [];
        $returnableCount = 0;
        $returnableValue = 0.0;
        $unknownProvider = 0;

        foreach ($rows as $r) {
            $expiry = $r->expiry ?? $r->expiry_date ?? null;
            $qty    = (float) $r->qty_available;
            $cost   = (float) ($r->cost ?? 0);
            $value  = round($qty * $cost, 2);

            $providerId   = $hasProviderId ? ($r->provider_id ?? null) : null;
            $providerName = $hasProviderId ? ($r->provider_name ?? null) : null;

            $status  = null;
            $daysLeft = null;
            $deadline = null;
            $note = null;

            if (empty($providerId)) {
                // EL HUECO. Se muestra, en gris, con el motivo escrito.
                $status = 'no_provider';
                $note   = 'proveedor no registrado — no se sugiere';
                $unknownProvider++;
            } elseif (! $hasAgreements) {
                $status = 'no_agreement';
                $note   = 'sin acuerdo anotado';
            } elseif ($r->accepts_returns === null) {
                $status = 'no_agreement';
                $note   = 'sin acuerdo anotado';
            } elseif (! $r->accepts_returns) {
                $status = 'no_returns';
                $note   = 'no acepta canje';
            } elseif ($r->return_days_before_expiry === null) {
                $status = 'no_window';
                $note   = 'acepta canje, falta anotar el plazo';
            } else {
                // El plazo se cuenta HACIA ATRÁS desde el vencimiento: «recibe
                // canje hasta N días antes de vencer».
                $days     = (int) $r->return_days_before_expiry;
                $deadline = \Carbon\Carbon::parse($expiry)->startOfDay()->subDays($days);
                $daysLeft = (int) $today->diffInDays($deadline, false);
                if ($daysLeft >= 0) {
                    $status = 'returnable';
                    $note   = 'quedan ' . $daysLeft . ' ' . ($daysLeft === 1 ? 'día' : 'días');
                    $returnableCount++;
                    $returnableValue += $value;
                } else {
                    $status = 'window_expired';
                    $note   = 'plazo vencido';
                }
            }

            $out[] = [
                'lot_id'            => $r->id,
                'product_id'        => $r->product_id,
                'product_name'      => $r->product_name,
                'presentation'      => $r->presentation ?? null,
                'lot'               => $r->lot ?? $r->lot_number ?? $r->batch_code,
                'expiry'            => $expiry,
                'qty_available'     => $qty,
                'unit_cost'         => $cost,
                'value'             => $value,
                'provider_id'       => $providerId,
                'provider_name'     => $providerName,
                'supplier_ruc'      => $r->supplier_ruc ?? null,
                'purchase_order_id' => $hasOrderId ? ($r->purchase_order_id ?? null) : null,
                'order_code'        => $hasOrderId ? ($r->order_code ?? null) : null,
                'order_invoice'     => $hasOrderId ? ($r->order_invoice ?? null) : null,
                'return_days_before_expiry' => ($hasAgreements && $providerId) ? $r->return_days_before_expiry : null,
                'deadline'          => $deadline ? $deadline->toDateString() : null,
                'days_left'         => $daysLeft,
                'status'            => $status,
                'note'              => $note,
                'suggested'         => $status === 'returnable',
            ];
        }

        return response()->json([
            'lots'              => $out,
            'returnable_count'  => $returnableCount,
            'returnable_value'  => round($returnableValue, 2),
            'unknown_provider'  => $unknownProvider,
            'horizon_days'      => $horizon,
            // Se dice en la respuesta si la instalación tiene o no el acuerdo
            // del proveedor (función 125), para que la UI no prometa un cruce
            // que no puede hacer.
            'agreements_available' => $hasAgreements,
            'provenance_available' => $hasProviderId,
        ]);
    }

    // ═══════════════════════════════════════════════════════════════════════
    //  123 · Devolución a proveedor
    // ═══════════════════════════════════════════════════════════════════════

    /** GET /purchases/supplier-returns */
    public function index(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null || ! Schema::hasTable('supplier_returns')) {
            return response()->json(['returns' => [], 'summary' => $this->emptySummary()]);
        }

        $rows = DB::table('supplier_returns as sr')
            ->leftJoin('providers as pr', 'pr.id', '=', 'sr.provider_id')
            ->select('sr.*', 'pr.name as provider_name')
            ->where('sr.company_id', $tid)
            ->when($request->filled('status'), fn($q) => $q->where('sr.status', $request->input('status')))
            ->when($request->filled('provider_id'), fn($q) => $q->where('sr.provider_id', (int) $request->input('provider_id')))
            ->orderByDesc('sr.id')
            ->limit(max(1, min((int) $request->input('limit', 60), 200)))
            ->get();

        $ids = $rows->pluck('id')->all();
        $itemsByReturn = empty($ids) ? collect() : DB::table('supplier_return_items')
            ->whereIn('supplier_return_id', $ids)->get()->groupBy('supplier_return_id');

        $returns = $rows->map(function ($r) use ($itemsByReturn) {
            $row = (array) $r;
            $items = $itemsByReturn->get($r->id, collect());
            $row['lines']       = $items->count();
            $row['reason_label'] = self::REASON_LABELS[$r->reason] ?? $r->reason;
            return $row;
        });

        // Resumen del mes — «DEVOLUCIONES DEL MES».
        $monthStart = now()->startOfMonth();
        $month = DB::table('supplier_returns')
            ->where('company_id', $tid)
            ->where('created_at', '>=', $monthStart)
            ->selectRaw('count(*) as total, coalesce(sum(total),0) as amount')
            ->first();
        $accepted = DB::table('supplier_returns')->where('company_id', $tid)
            ->where('created_at', '>=', $monthStart)->where('status', 'accepted')->count();
        $rejected = DB::table('supplier_returns')->where('company_id', $tid)
            ->where('created_at', '>=', $monthStart)->where('status', 'rejected')->count();

        return response()->json([
            'returns' => $returns,
            'summary' => [
                'month_count'    => (int) ($month->total ?? 0),
                'month_amount'   => round((float) ($month->amount ?? 0), 2),
                'month_accepted' => $accepted,
                'month_rejected' => $rejected,
            ],
        ]);
    }

    /** GET /purchases/supplier-returns/{id} */
    public function show(Request $request, $id)
    {
        $tid = $this->tenantId();
        if ($tid === null || ! Schema::hasTable('supplier_returns')) {
            return response()->json(['message' => 'Devolución no encontrada'], 404);
        }
        $row = $this->resource((int) $id, $tid);
        if (! $row) { return response()->json(['message' => 'Devolución no encontrada'], 404); }
        return response()->json($row);
    }

    /**
     * POST /purchases/supplier-returns
     *
     * Body:
     *   provider_id, purchase_order_id?, purchase_receipt_id?, invoice?, notes?,
     *   attachment_ids?: [ids de purchase_document_attachments a enganchar]
     *   items: [{ product_lot_id, qty, reason, notes? }]
     *
     * Guardas: el lote es del tenant, tiene stock suficiente y —si se declara un
     * proveedor— el lote tiene que ser de ESE proveedor cuando su procedencia se
     * conoce. Devolverle a un proveedor un lote que trajo otro es exactamente el
     * error que la función 124 existe para evitar.
     */
    public function store(Request $request)
    {
        if (! Schema::hasTable('supplier_returns')) {
            return response()->json(['message' => 'Falta la migración de devoluciones a proveedor.'], 501);
        }

        $tid = $this->tenantId();
        if ($tid === null) { return response()->json(['message' => 'Tenant no resuelto.'], 403); }

        $request->validate([
            'provider_id'           => 'required|integer',
            'purchase_order_id'     => 'nullable|integer',
            'purchase_receipt_id'   => 'nullable|integer',
            'invoice'               => 'nullable|string|max:60',
            'notes'                 => 'nullable|string|max:2000',
            'status'                => 'nullable|in:draft,sent',
            'attachment_ids'        => 'nullable|array',
            'attachment_ids.*'      => 'integer',
            'items'                 => 'required|array|min:1',
            'items.*.product_lot_id'=> 'required|integer',
            'items.*.qty'           => 'required|numeric|min:0.001',
            'items.*.reason'        => 'required|in:' . implode(',', self::REASONS),
            'items.*.notes'         => 'nullable|string|max:500',
        ]);

        $provider = DB::table('providers')->where('id', (int) $request->input('provider_id'))
            ->when(Schema::hasColumn('providers', 'company_id'), fn($q) => $q->where('company_id', $tid))
            ->first();
        if (! $provider) { return response()->json(['message' => 'Proveedor no encontrado'], 404); }

        return DB::transaction(function () use ($request, $tid, $provider) {
            $qtyCol   = $this->qtyColumn();
            $hasProv  = Schema::hasColumn('product_lots', 'provider_id');
            $prepared = [];
            $total    = 0.0;
            $totalQty = 0.0;

            foreach ($request->input('items') as $index => $item) {
                $lot = DB::table('product_lots')->where('id', (int) $item['product_lot_id'])
                    ->lockForUpdate()->first();
                if (! $lot) {
                    return response()->json(['message' => 'Lote no encontrado (línea ' . ($index + 1) . ').'], 404);
                }

                // Tenant: el lote se valida por su producto, que sí está scoped.
                $productCompany = DB::table('products')->where('id', $lot->product_id)->value('company_id');
                if ($productCompany !== null && (int) $productCompany !== (int) $tid) {
                    return response()->json(['message' => 'Lote no encontrado (línea ' . ($index + 1) . ').'], 404);
                }

                $available = (float) ($lot->{$qtyCol} ?? 0);
                $qty = (float) $item['qty'];
                if ($qty > $available + 0.0001) {
                    return response()->json([
                        'message' => 'Solo puedes devolver lo que existe: el lote ' .
                            ($lot->lot ?? $lot->lot_number ?? '') . ' tiene ' . rtrim(rtrim(number_format($available, 3, '.', ''), '0'), '.') .
                            ' u disponibles y pediste ' . rtrim(rtrim(number_format($qty, 3, '.', ''), '0'), '.') . '.',
                    ], 422);
                }

                // El lote tiene que ser del proveedor al que se devuelve, cuando
                // se sabe de quién vino.
                if ($hasProv && ! empty($lot->provider_id) && (int) $lot->provider_id !== (int) $provider->id) {
                    $realName = DB::table('providers')->where('id', $lot->provider_id)->value('name');
                    return response()->json([
                        'message' => 'Ese lote lo trajo ' . ($realName ?: 'otro proveedor') .
                            ', no ' . $provider->name . '. No se puede devolver a quien no lo vendió.',
                    ], 422);
                }

                $unitCost = (float) ($lot->cost ?? 0);
                $subtotal = round($qty * $unitCost, 2);
                $total    += $subtotal;
                $totalQty += $qty;

                $prepared[] = [
                    'lot'       => $lot,
                    'qty'       => $qty,
                    'available' => $available,
                    'unit_cost' => $unitCost,
                    'subtotal'  => $subtotal,
                    'reason'    => $item['reason'],
                    'notes'     => $item['notes'] ?? null,
                ];
            }

            $status = $request->input('status', 'draft');
            $returnId = DB::table('supplier_returns')->insertGetId([
                'company_id'          => $tid,
                'code'                => $this->nextCode($tid),
                'provider_id'         => $provider->id,
                'purchase_order_id'   => $request->input('purchase_order_id') ?: null,
                'purchase_receipt_id' => $request->input('purchase_receipt_id') ?: null,
                'invoice'             => $request->input('invoice'),
                'status'              => $status,
                // Motivo dominante = el de la primera línea; cada línea guarda el suyo.
                'reason'              => $prepared[0]['reason'],
                'total'               => round($total, 2),
                'total_qty'           => $totalQty,
                'notes'               => $request->input('notes'),
                'created_by'          => $this->userId($request),
                'sent_at'             => $status === 'sent' ? now() : null,
                'created_at'          => now(),
                'updated_at'          => now(),
            ]);

            foreach ($prepared as $line) {
                $lot = $line['lot'];
                DB::table('supplier_return_items')->insert([
                    'company_id'         => $tid,
                    'supplier_return_id' => $returnId,
                    'product_id'         => $lot->product_id,
                    'product_lot_id'     => $lot->id,
                    'lot'                => $lot->lot ?? $lot->lot_number ?? $lot->batch_code,
                    'expiry'             => $lot->expiry ?? $lot->expiry_date ?? null,
                    'qty'                => $line['qty'],
                    'unit_cost'          => $line['unit_cost'],
                    'subtotal'           => $line['subtotal'],
                    'reason'             => $line['reason'],
                    'notes'              => $line['notes'],
                    'created_at'         => now(),
                    'updated_at'         => now(),
                ]);

                // La mercadería sale del anaquel al generar el documento: física
                // y contablemente ya no está.
                $this->setAvailable($lot->id, $line['available'] - $line['qty']);
                $this->movement(
                    $request, 'supplier_return_out', $lot->product_id, $lot->id,
                    $lot->lot ?? $lot->lot_number ?? '', -1 * $line['qty'],
                    $line['unit_cost'], (float) ($lot->price ?? 0),
                    'supplier_return', $returnId,
                    'Devolución a proveedor: ' . (self::REASON_LABELS[$line['reason']] ?? $line['reason'])
                );
                $this->syncProductStock($lot->product_id);
            }

            $this->linkAttachments($request->input('attachment_ids', []), $returnId, $tid);

            return response()->json($this->resource($returnId, $tid), 201);
        });
    }

    /**
     * POST /purchases/supplier-returns/{id}/status
     *
     * sent → accepted | rejected. Cada resolución alimenta la nota del proveedor
     * en el ranking (funciones 95-97).
     */
    public function updateStatus(Request $request, $id)
    {
        $tid = $this->tenantId();
        if ($tid === null || ! Schema::hasTable('supplier_returns')) {
            return response()->json(['message' => 'Devolución no encontrada'], 404);
        }
        $request->validate([
            'status' => 'required|in:sent,accepted,rejected,cancelled',
            'note'   => 'nullable|string|max:500',
        ]);

        $row = DB::table('supplier_returns')->where('id', (int) $id)->where('company_id', $tid)->first();
        if (! $row) { return response()->json(['message' => 'Devolución no encontrada'], 404); }
        if (in_array($row->status, ['accepted', 'rejected', 'cancelled'], true)) {
            return response()->json(['message' => 'Esta devolución ya está cerrada como «' . $row->status . '».'], 422);
        }

        $status = $request->input('status');
        $data = ['status' => $status, 'updated_at' => now(), 'resolution_note' => $request->input('note')];
        if ($status === 'sent') { $data['sent_at'] = now(); }
        if (in_array($status, ['accepted', 'rejected', 'cancelled'], true)) { $data['resolved_at'] = now(); }

        // Anular devuelve la mercadería al anaquel: nunca salió.
        if ($status === 'cancelled') {
            $qtyCol = $this->qtyColumn();
            $items = DB::table('supplier_return_items')->where('supplier_return_id', $row->id)->get();
            foreach ($items as $item) {
                $lot = DB::table('product_lots')->where('id', $item->product_lot_id)->lockForUpdate()->first();
                if (! $lot) { continue; }
                $this->setAvailable($lot->id, (float) ($lot->{$qtyCol} ?? 0) + (float) $item->qty);
                $this->movement($request, 'supplier_return_cancel', $lot->product_id, $lot->id,
                    $item->lot, (float) $item->qty, (float) $item->unit_cost, (float) ($lot->price ?? 0),
                    'supplier_return', $row->id, 'Devolución anulada: la mercadería vuelve al stock');
                $this->syncProductStock($lot->product_id);
            }
        }

        DB::table('supplier_returns')->where('id', $row->id)->update($data);
        return response()->json($this->resource($row->id, $tid));
    }

    /** GET /purchases/supplier-returns/reasons — los motivos, para la UI. */
    public function reasons()
    {
        $out = [];
        foreach (self::REASON_LABELS as $key => $label) { $out[] = ['value' => $key, 'label' => $label]; }
        return response()->json(['reasons' => $out]);
    }

    // ── Internos ─────────────────────────────────────────────────────────────

    private function resource($id, $tid)
    {
        $r = DB::table('supplier_returns as sr')
            ->leftJoin('providers as pr', 'pr.id', '=', 'sr.provider_id')
            ->leftJoin('purchase_orders as po', 'po.id', '=', 'sr.purchase_order_id')
            ->select('sr.*', 'pr.name as provider_name', 'pr.ruc as provider_ruc', 'po.code as order_code')
            ->where('sr.id', $id)->where('sr.company_id', $tid)->first();
        if (! $r) { return null; }

        $row = (array) $r;
        $row['reason_label'] = self::REASON_LABELS[$r->reason] ?? $r->reason;
        $row['created_by_name'] = (! empty($r->created_by) && Schema::hasTable('users'))
            ? DB::table('users')->where('id', $r->created_by)->value('name') : null;

        $row['items'] = DB::table('supplier_return_items as i')
            ->leftJoin('products as p', 'p.id', '=', 'i.product_id')
            ->select('i.*', 'p.name as product_name', 'p.presentation')
            ->where('i.supplier_return_id', $id)->orderBy('i.id')->get()
            ->map(function ($i) {
                $line = (array) $i;
                $line['reason_label'] = self::REASON_LABELS[$i->reason] ?? $i->reason;
                return $line;
            });

        $row['attachments'] = Schema::hasTable('purchase_document_attachments')
            ? DB::table('purchase_document_attachments')
                ->where('entity_type', 'supplier_return')->where('entity_id', $id)
                ->orderByDesc('id')->get()
            : collect();

        return $row;
    }

    /**
     * Engancha fotos ya subidas (típicamente las de la recepción: «se adjunta
     * sola la foto Caja golpeada de esta recepción»). No se copia el archivo,
     * se crea otra fila apuntando al MISMO path: es la misma foto vista desde
     * la devolución.
     */
    private function linkAttachments($ids, $returnId, $tid)
    {
        if (empty($ids) || ! Schema::hasTable('purchase_document_attachments')) { return; }
        $rows = DB::table('purchase_document_attachments')->whereIn('id', $ids)->get();
        foreach ($rows as $a) {
            $exists = DB::table('purchase_document_attachments')
                ->where('entity_type', 'supplier_return')->where('entity_id', $returnId)
                ->where('path', $a->path)->exists();
            if ($exists) { continue; }
            DB::table('purchase_document_attachments')->insert([
                'entity_type'   => 'supplier_return',
                'entity_id'     => $returnId,
                'disk'          => $a->disk,
                'bucket'        => $a->bucket,
                'path'          => $a->path,
                'original_name' => $a->original_name,
                'mime_type'     => $a->mime_type,
                'size_bytes'    => $a->size_bytes,
                'uploaded_by'   => $a->uploaded_by,
                'notes'         => 'Adjunta desde la recepción',
                'created_at'    => now(),
                'updated_at'    => now(),
            ]);
        }
    }

    /** DEV-0001… correlativo por compañía. */
    private function nextCode($tid)
    {
        $last = DB::table('supplier_returns')->where('company_id', $tid)
            ->orderByDesc('id')->value('code');
        $n = 0;
        if ($last && preg_match('/(\d+)$/', $last, $m)) { $n = (int) $m[1]; }
        return 'DEV-' . str_pad((string) ($n + 1), 4, '0', STR_PAD_LEFT);
    }

    private function qtyColumn()
    {
        if (Schema::hasColumn('product_lots', 'qty_available')) { return 'qty_available'; }
        if (Schema::hasColumn('product_lots', 'stock')) { return 'stock'; }
        return 'qty';
    }

    /** Espejo de InventoryAdvancedController::setAvailable — las 3 columnas a la vez. */
    private function setAvailable($lotId, $qty)
    {
        $qty  = max(0.0, (float) $qty);
        $data = ['updated_at' => now()];
        if (Schema::hasColumn('product_lots', 'qty_available')) { $data['qty_available'] = $qty; }
        if (Schema::hasColumn('product_lots', 'stock'))         { $data['stock'] = $qty; }
        if (Schema::hasColumn('product_lots', 'qty'))           { $data['qty'] = $qty; }
        if ($qty <= 0.0001 && Schema::hasColumn('product_lots', 'status')) { $data['status'] = 'agotado'; }
        DB::table('product_lots')->where('id', $lotId)->update($data);
    }

    private function syncProductStock($productId)
    {
        if (! Schema::hasTable('product_lots')) { return; }
        $col = $this->qtyColumn();
        $total = DB::table('product_lots')->where('product_id', $productId)
            ->where(function ($q) {
                $q->whereNull('status')->orWhereNotIn('status', ['cuarentena', 'bloqueado', 'digemid', 'rechazado']);
            })->sum($col);
        DB::table('products')->where('id', $productId)->update(['stock' => (int) $total, 'updated_at' => now()]);
        ProductController::forgetProductsIndex();
    }

    private function movement(Request $r, $type, $productId, $lotId, $lot, $qty, $cost, $price, $sourceType, $sourceId, $notes)
    {
        if (! Schema::hasTable('inventory_movements')) { return; }
        DB::table('inventory_movements')->insert([
            'product_id' => $productId, 'product_lot_id' => $lotId, 'lot' => $lot,
            'type' => $type, 'qty' => $qty, 'unit_cost' => $cost, 'unit_price' => $price,
            'source_type' => $sourceType, 'source_id' => $sourceId,
            'user_id' => $this->userId($r), 'notes' => $notes,
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    private function emptyReturnable()
    {
        return [
            'lots' => [], 'returnable_count' => 0, 'returnable_value' => 0,
            'unknown_provider' => 0, 'horizon_days' => 180,
            'agreements_available' => false, 'provenance_available' => false,
        ];
    }

    private function emptySummary()
    {
        return ['month_count' => 0, 'month_amount' => 0, 'month_accepted' => 0, 'month_rejected' => 0];
    }

    private function tenantId(): ?int
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        return ($tenant && isset($tenant->id)) ? (int) $tenant->id : null;
    }

    /**
     * Quién genera la devolución. Se prefiere el usuario que resolvió el
     * middleware `oauth`; el atributo `oauth_user_id` en la práctica no siempre
     * viene. Si no hay ninguno se deja null: mejor vacío que atribuirle el
     * documento a un usuario equivocado.
     */
    private function userId(Request $request)
    {
        $user = $request->user();
        if ($user && ! empty($user->id)) { return (int) $user->id; }
        $attr = $request->attributes->get('oauth_user_id');
        return $attr ? (int) $attr : null;
    }
}
