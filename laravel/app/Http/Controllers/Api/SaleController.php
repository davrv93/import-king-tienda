<?php
namespace App\Http\Controllers\Api;

use App\Domain\BusinessProfiles\BusinessProfile;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use App\Services\PromotionEngine;

class SaleController extends Controller
{
    public function index(Request $request)
    {
        $q = DB::table('sales')->orderByDesc('id');
        $this->applySalesTenantScope($q);
        // Blindaje: alcance de datos del módulo ventas (juez Permisos, Fase 2).
        if (\App\Support\Permisos\Permisos::alcance($request->user(), 'sales') === 'own' && Schema::hasColumn('sales', 'user_id')) {
            $q->where('user_id', (int) ($request->user()->id ?? 0));
        }
        if ($request->filled('status')) $q->where('status', $request->query('status'));
        if ($request->filled('document_type')) $q->where('document_type', $request->query('document_type'));
        if ($request->filled('date_from')) $q->whereDate('created_at', '>=', $request->query('date_from'));
        if ($request->filled('date_to')) $q->whereDate('created_at', '<=', $request->query('date_to'));
        if ($request->filled('search')) {
            $s = '%' . strtolower($request->query('search')) . '%';
            $q->where(function ($qq) use ($s) {
                $qq->whereRaw('lower(number) like ?', [$s])
                   ->orWhereRaw('lower(coalesce(customer_name,\'\')) like ?', [$s])
                   ->orWhereRaw('lower(coalesce(customer_document,\'\')) like ?', [$s]);
            });
        }
        $limit = min(100, max(1, (int) $request->query('limit', 30)));
        $rows = $q->limit($limit)->get();
        $ids = $rows->pluck('id')->all();
        $items = DB::table('sale_items')->whereIn('sale_id', $ids)->get()->groupBy('sale_id');
        return response()->json($rows->map(function ($row) use ($items) {
            $row->items = array_values(($items[$row->id] ?? collect())->toArray());
            return $row;
        }));
    }

    public function store(Request $request, PromotionEngine $engine)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $cashId = (int) $request->input('cash_session_id', 0);
        $cash = null;
        if ($cashId > 0) {
            $cash = DB::table('cash_sessions')->where('id', $cashId)->where('status', 'open')->first();
            if (! $cash) {
                return response()->json(['message' => 'La caja seleccionada no está abierta. Elige otra sesión activa.'], 422);
            }
        } else {
            $terminalCode = trim((string) $request->input('terminal_code', ''));
            if ($terminalCode !== '') {
                $cash = DB::table('cash_sessions')->where('status', 'open')->where('terminal_code', $terminalCode)->orderByDesc('id')->first();
            }
            if (! $cash) {
                $cash = DB::table('cash_sessions')->where('status', 'open')->orderByDesc('id')->first();
            }
        }
        // Excepción acotada: una NOTA DE VENTA que nace de confirmar una orden de la
        // tienda web (ValidacionPedido manda sin_caja=1) no exige caja abierta. El
        // pago ya entró por Yape/transferencia; la venta queda sin caja asignada.
        $notaSinCaja = ! $cash && $request->boolean('sin_caja')
            && in_array((string) $request->input('document_type'), ['nota', 'nota_venta'], true);
        if (! $cash && ! $notaSinCaja) return response()->json(['message' => 'No se puede vender: caja cerrada.'], 422);

        // Candado de caja: una caja abierta pertenece al usuario que la abrió.
        // Dos usuarios distintos NO pueden operar la misma caja a la vez.
        $currentUserId = $this->userId($request);
        // Nota de venta de una orden web: si la única caja abierta es de otro
        // usuario, la venta va sin caja en vez de bloquearse.
        $esNotaWeb = $request->boolean('sin_caja') && in_array((string) $request->input('document_type'), ['nota', 'nota_venta'], true);
        if ($esNotaWeb && $cash && $cash->user_id && $currentUserId && (int) $cash->user_id !== (int) $currentUserId) $cash = null;
        if ($cash && $cash->user_id && $currentUserId && (int) $cash->user_id !== (int) $currentUserId) {
            return response()->json([
                'message' => 'Esta caja está siendo operada por ' . ($cash->opened_by_name ?: 'otro usuario') . '. Abre tu propia caja para vender.',
            ], 403);
        }

        $items = $request->input('items', []);
        if (! is_array($items) || count($items) === 0) return response()->json(['message' => 'La venta no tiene items.'], 422);
        $payments = $this->normalizePayments($request);
        $companyRuc = preg_replace('/\D+/', '', (string) $request->input('company_ruc')) ?: null;
        if ((! $tenant || !isset($tenant->id)) && $companyRuc) {
            $tenant = $this->resolveTenantFromContext($request, $companyRuc);
            if ($tenant) {
                app()->instance('tenant', $tenant);
                $request->attributes->set('tenant', $tenant);
                Log::warning('SaleController: tenant recuperado durante venta POS.', [
                    'company_id' => $tenant->id ?? null,
                    'company_ruc' => $companyRuc,
                    'number_hint' => $request->input('number'),
                    'user_id' => $this->userId($request),
                ]);
            }
        }
        if ($tenant && isset($tenant->ruc)) {
            $tenantRuc = preg_replace('/\D+/', '', (string) $tenant->ruc);
            if ($tenantRuc && $companyRuc && $companyRuc !== $tenantRuc) {
                return response()->json(['message' => 'La compañía activa no coincide con la serie solicitada.'], 422);
            }
            $companyRuc = $tenantRuc ?: $companyRuc;
        }
        if (! $tenant || ! isset($tenant->id)) {
            Log::error('SaleController: venta POS rechazada por tenant no resuelto.', [
                'company_ruc' => $companyRuc,
                'number_hint' => $request->input('number'),
                'user_id' => $this->userId($request),
                'terminal_code' => $request->input('terminal_code'),
            ]);
            return response()->json(['message' => 'No se pudo detectar la compañía activa. Revisa el subdominio o la empresa seleccionada antes de emitir.'], 422);
        }
        if (! $companyRuc) {
            return response()->json(['message' => 'No se puede emitir la venta sin una compañía activa.'], 422);
        }

        // Idempotencia para el POS offline (PWA): la cola del navegador reenvía
        // la misma venta con el mismo client_uuid al reconectar; si ya se
        // registró (drain duplicado, timeout con respuesta perdida), se
        // devuelve la venta original en vez de emitir un segundo comprobante.
        $clientUuid = substr(trim((string) $request->input('client_uuid', '')), 0, 64);
        if ($clientUuid !== '' && Schema::hasColumn('sales', 'client_uuid')) {
            $existing = $this->findSaleByClientUuid($clientUuid, $tenant);
            if ($existing) {
                $sale = $this->saleWithItems($existing->id);
                $sale->deduplicated = true;
                return response()->json($sale, 200);
            }
        }

        try {
            $documentType = $request->input('document_type', 'boleta');
            $manualNumber = $request->filled('number');
            $maxAttempts = $manualNumber ? 1 : 3;

            for ($attempt = 1; $attempt <= $maxAttempts; $attempt++) {
                $seriesInfo = $manualNumber
                    ? $this->parseManualNumber($request->input('number'), $documentType)
                    : $this->nextDocumentNumber($request, $documentType, $companyRuc);

                if (! $seriesInfo || empty($seriesInfo['series_id'])) {
                    return response()->json(['message' => 'No existe una serie válida asociada a la compañía activa para este documento.'], 422);
                }

                try {
                    $respuesta = DB::transaction(function () use ($request, $cash, $items, $payments, $engine, $seriesInfo, $documentType, $tenant) {
            $lines = [];
            $total = 0;
            foreach ($items as $it) {
                $qty = (float)($it['qty'] ?? 0);
                if ($qty <= 0) throw new \RuntimeException('Cada item debe tener cantidad mayor a cero.');
                $productQuery = DB::table('products')->where('id', $it['product_id'] ?? 0);
                if ($tenant && isset($tenant->id) && Schema::hasColumn('products', 'company_id')) {
                    $productQuery->where('company_id', $tenant->id);
                }
                $product = $productQuery->lockForUpdate()->first();
                if (! $product) throw new \RuntimeException('Producto no encontrado o no pertenece a la compañía activa.');
                // El bloqueo por alerta DIGEMID es una regla del rubro farmacia;
                // el perfil del tenant (BusinessProfile) decide si aplica.
                if (BusinessProfile::forTenant()->blocksDigemidSales() && (!empty($product->digemid_alert) || $product->status === 'digemid')) throw new \RuntimeException('Producto bloqueado por alerta DIGEMID: ' . $product->name);
                // La receta se registra como trazabilidad opcional en el POS.
                // Si el operador confirma la venta, el backend no bloquea la emisión.
                $unit = (float)($it['unit_price'] ?? $product->price ?? 0);
                // Nombre de línea personalizado (p.ej. detalle de una comisión
                // de agente con el principal como referencia); default: producto.
                $lineName = trim((string)($it['product_name'] ?? '')) ?: $product->name;
                // Productos SERVICIO (comisiones de agente, delivery): no llevan
                // inventario — allocation sintética sin lote ni descuento de stock.
                $allocations = ($product->is_service ?? false)
                    ? [['lot_id' => null, 'lot_code' => null, 'qty' => $qty]]
                    : (function () use ($product, $qty) {
                        // SUCURSAL: primero valida la pivote de la sucursal
                        // activa (mensaje claro si el local se quedó sin stock
                        // aunque la empresa tenga en otro), luego FEFO.
                        $this->validarStockDeSucursal((int) $product->id, $qty, $product->name);
                        return $this->allocateFefoLots((int) $product->id, $qty);
                    })();
                $total += $qty * $unit;
                $lines[] = ['product'=>$product, 'name'=>$lineName, 'qty'=>$qty, 'unit_price'=>$unit, 'allocations'=>$allocations];
            }
            $promotionContext = $request->input('promotion_context', []);
            if (! is_array($promotionContext)) $promotionContext = [];
            $promotionContext['coupon_code'] = $request->input('coupon_code', $promotionContext['coupon_code'] ?? null);
            $promotionContext['promotion_ids'] = $request->input('promotion_ids', $promotionContext['promotion_ids'] ?? []);
            $promotionContext['auto_apply'] = array_key_exists('auto_apply', $promotionContext) ? $promotionContext['auto_apply'] : $request->input('auto_apply', true);
            $promotionQuote = $engine->quote($items, $promotionContext);
            $grossTotal = (float)($promotionQuote['totals']['gross'] ?? $total);
            $discountTotal = (float)($promotionQuote['totals']['discount'] ?? 0);
            $total = (float)($promotionQuote['totals']['total'] ?? max(0, $total - $discountTotal));
            $paymentTotal = array_reduce($payments, function ($carry, $p) { return $carry + (float)$p['amount']; }, 0);
            if (abs($paymentTotal - $total) > 0.05) throw new \RuntimeException('El total de pagos no cuadra con la venta después de promociones. Total esperado: S/ '.number_format($total, 2));
            // Base/IGV ponderados por la condición de IGV de cada producto:
            // solo la porción GRAVADA divide entre 1.18; exonerado/inafecto van
            // a base completa. Con todo gravado el resultado es idéntico al
            // cálculo histórico (total/1.18).
            $grossAll = 0.0; $grossTaxable = 0.0;
            foreach ($lines as $l) {
                $lineGross = $l['qty'] * $l['unit_price'];
                $grossAll += $lineGross;
                $cond = strtolower((string)($l['product']->igv_condition ?? 'gravado'));
                if (! in_array($cond, ['exonerado', 'inafecto'])) $grossTaxable += $lineGross;
            }
            $taxableShare = $grossAll > 0 ? $grossTaxable / $grossAll : 1.0;
            $taxableTotal = round($total * $taxableShare, 2);
            $base = round($taxableTotal / 1.18 + ($total - $taxableTotal), 2);
            $igv = round($total - $base, 2);
            $number = $seriesInfo['number'];
            $dispatchAddress = $request->input('dispatch_address');
            $dispatchMethod = $request->input('dispatch_method', $dispatchAddress ? 'delivery' : 'mostrador');
            // Delivery y RECOJO (pedido para recoger) entran al tablero de
            // pedidos como pendientes; mostrador se entrega en el acto.
            $dispatchStatus = in_array($dispatchMethod, ['delivery', 'recojo']) || $dispatchAddress
                ? 'por_preparar' : 'entregado_mostrador';
            $saleData = [
                'cash_session_id' => $cash->id ?? null,
                'user_id' => $this->userId($request),
                'number' => $number,
                'document_type' => $documentType,
                'customer_name' => $request->input('customer_name'),
                'customer_document' => $request->input('customer_document'),
                'payment_method' => count($payments) > 1 ? 'mixto' : ($payments[0]['method'] ?? 'efectivo'),
                'mixed_payments_json' => json_encode($payments),
                'base' => $base,
                'igv' => $igv,
                'total' => $total,
                'status' => 'emitido',
                // Nota de venta = documento interno; NO va a SUNAT. Se crea
                // fuera de 'pendiente_envio' para que el cron nunca la tome y
                // la mande mal como boleta. Boletas/facturas siguen igual.
                'sunat_status' => in_array($documentType, ['nota', 'nota_venta'], true) ? 'validado_local' : 'pendiente_envio',
                'rx_data' => json_encode($request->input('rx_data')),
                'created_at' => now(),
                'updated_at' => now(),
            ];
            if (Schema::hasColumn('sales', 'gross_total')) { $saleData['gross_total'] = $grossTotal; }
            if (Schema::hasColumn('sales', 'discount_total')) { $saleData['discount_total'] = $discountTotal; }
            if (Schema::hasColumn('sales', 'promotion_summary_json')) { $saleData['promotion_summary_json'] = json_encode($promotionQuote['applications'] ?? []); }
            if (Schema::hasColumn('sales', 'loyalty_customer_code')) { $saleData['loyalty_customer_code'] = $promotionContext['loyalty_customer_code'] ?? $request->input('customer_document'); }
            if (Schema::hasColumn('sales', 'loyalty_points_earned')) { $saleData['loyalty_points_earned'] = (int)($promotionQuote['totals']['points_earned'] ?? 0); }
            if (Schema::hasColumn('sales', 'loyalty_points_used')) { $saleData['loyalty_points_used'] = (int)($promotionContext['points_used'] ?? 0); }
            if (Schema::hasColumn('sales', 'document_series_id')) { $saleData['document_series_id'] = $seriesInfo['series_id'] ?? null; }
            if (Schema::hasColumn('sales', 'company_id') && $tenant && isset($tenant->id)) { $saleData['company_id'] = $tenant->id; }
            // greenter_mode tiene default 'dry_run' en la tabla; sin esto toda
            // venta nueva queda con ese valor hasta que se envíe a SUNAT, y el
            // reporte SUNAT filtra por el modo configurado de la compañía
            // (normalmente 'production'), así que las ventas recién emitidas
            // quedaban invisibles ahí hasta el primer envío real.
            if (Schema::hasColumn('sales', 'greenter_mode') && $tenant && !empty($tenant->sunat_mode)) { $saleData['greenter_mode'] = $tenant->sunat_mode; }
            if (Schema::hasColumn('sales', 'client_uuid') && $request->filled('client_uuid')) { $saleData['client_uuid'] = substr(trim((string) $request->input('client_uuid')), 0, 64); }
            if (Schema::hasColumn('sales', 'offline_created_at') && $request->filled('offline_created_at')) {
                try { $saleData['offline_created_at'] = \Carbon\Carbon::parse($request->input('offline_created_at')); } catch (\Throwable $e) { /* timestamp inválido: se ignora */ }
            }
            if (Schema::hasColumn('sales', 'series')) { $saleData['series'] = $seriesInfo['series'] ?? null; }
            // SUCURSAL (multi-sucursal, FASE 2): la venta se estampa con la
            // sucursal activa que resolvió BranchMiddleware (header X-Branch-Id
            // → default de la empresa). NULL = instancia sin sucursales: el
            // backfill histórico la asignará luego a la sucursal default.
            if (Schema::hasColumn('sales', 'branch_id') && app()->has('branch_id')) {
                $saleData['branch_id'] = app('branch_id');
            }
            if (Schema::hasColumn('sales', 'correlative')) { $saleData['correlative'] = $seriesInfo['correlative'] ?? null; }
            if (Schema::hasColumn('sales', 'company_ruc')) { $saleData['company_ruc'] = $seriesInfo['company_ruc'] ?? preg_replace('/\D+/', '', (string) $request->input('company_ruc')); }
            if (Schema::hasColumn('sales', 'terminal_code')) { $saleData['terminal_code'] = $seriesInfo['terminal_code'] ?? $request->input('terminal_code'); }
            // MARCA DE MOTOR: quien escribio esta venta.
            //
            //   Columna : sales.motor      Valores: 'php' | 'go' | NULL
            //   Contrato completo (los tres valores y que significa cada uno):
            //     database/migrations/2026_09_11_000200_add_motor_to_sales.php
            //     pjgfarma/esqueleto-demo/pod/interno/api/motor.go
            //
            // La escriben LOS DOS motores a proposito. Si solo marcara el pod
            // Go, un `WHERE motor IS NULL` mezclaria "lo hizo el PHP hoy" con
            // "venta de junio" y el recuento del panel saldria sesgado en
            // cuanto alguien filtrara mal. Marcando los dos, la pregunta
            // "cuantas ventas hizo cada motor desde que se encendio el
            // interruptor" se contesta con un GROUP BY y sin asteriscos.
            //
            // Va dentro del mismo `Schema::hasColumn` que el resto de columnas
            // opcionales: una instancia sin la migracion sigue vendiendo igual,
            // solo que sin marca.
            //
            // OJO: aqui se marca la EMISION DESDE EL POS. Los importadores
            // (SaleImportController, SelectechImport, SyncProdSalesGap,
            // SalesProductSyncController) NO marcan, y eso es deliberado: no son
            // una peticion de un cajero y contarlas como "motor PHP" inflaria el
            // recuento con una carga masiva. Quedan en NULL, que el contrato
            // define como "no se sabe".
            if (Schema::hasColumn('sales', 'motor')) { $saleData['motor'] = 'php'; }
            if (Schema::hasColumn('sales', 'dispatch_status')) { $saleData['dispatch_status'] = $dispatchStatus; }
            if (Schema::hasColumn('sales', 'dispatch_method')) { $saleData['dispatch_method'] = $dispatchMethod; }
            if (Schema::hasColumn('sales', 'dispatch_address')) { $saleData['dispatch_address'] = $dispatchAddress; }
            if (Schema::hasColumn('sales', 'dispatch_tracking_code')) { $saleData['dispatch_tracking_code'] = $request->input('dispatch_tracking_code') ?: ('DSP-' . date('Ymd-His')); }
            if (Schema::hasColumn('sales', 'prepared_at') && $dispatchStatus === 'entregado_mostrador') { $saleData['prepared_at'] = now(); }
            if (Schema::hasColumn('sales', 'delivered_at') && $dispatchStatus === 'entregado_mostrador') { $saleData['delivered_at'] = now(); }
            if (Schema::hasColumn('sales', 'last_dispatch_event_at')) { $saleData['last_dispatch_event_at'] = now(); }
            // Receta de consultorio (app historia-clinica): la venta que la
            // cobra guarda el vínculo y, tras el insert, la receta pasa a
            // «dispensada» con el sale_id de vuelta.
            if (Schema::hasColumn('sales', 'hc_receta_id') && $request->filled('hc_receta_id')) { $saleData['hc_receta_id'] = (int) $request->input('hc_receta_id') ?: null; }
            // DEUDOR (dueño de la deuda). El comprobante puede emitirse a otro
            // (customer_*), pero la deuda queda con este cliente. Por defecto es
            // el mismo del comprobante.
            if (Schema::hasColumn('sales', 'debtor_customer_id')) { $saleData['debtor_customer_id'] = (int) $request->input('debtor_customer_id', (int) $request->input('customer_id', 0)) ?: null; }
            if (Schema::hasColumn('sales', 'debtor_name')) { $saleData['debtor_name'] = $request->input('debtor_name') ?: $request->input('customer_name'); }
            if (Schema::hasColumn('sales', 'debtor_document')) { $saleData['debtor_document'] = $request->input('debtor_document') ?: $request->input('customer_document'); }
            // Fiado (crédito): exige cliente registrado con límite y crea la
            // cuenta por cobrar en la misma transacción de la venta.
            $fiadoAmount = 0.0;
            foreach ($payments as $p) {
                if (strtolower((string)($p['method'] ?? '')) === 'fiado') $fiadoAmount += (float)($p['amount'] ?? 0);
            }
            if ($fiadoAmount > 0) {
                if (! Schema::hasTable('accounts_receivable')) throw new \RuntimeException('El módulo de crédito no está migrado.');
                // Modo de venta al crédito, configurable por empresa en
                // companies.config_json.credito_modo:
                //   'nota'        (DEFECTO) — el crédito solo emite Nota de Venta;
                //                  la boleta/factura se emite recién al cobrar.
                //   'comprobante' — modelo estándar: se emite boleta/factura
                //                  desde la entrega, con condición de pago al
                //                  crédito. La obligación tributaria nace con la
                //                  entrega, así que este modo evita emitir tarde.
                // Se deja 'nota' por defecto para NO alterar farmacia ni market.
                $creditoModo = 'nota';
                if ($tenant) {
                    $cfgRaw = $tenant->config_json ?? null;
                    $cfg = is_array($cfgRaw) ? $cfgRaw : (is_string($cfgRaw) ? (json_decode($cfgRaw, true) ?: []) : []);
                    if (($cfg['credito_modo'] ?? '') === 'comprobante') $creditoModo = 'comprobante';
                }
                if ($creditoModo === 'nota' && $documentType !== 'nota') {
                    throw new \RuntimeException('La venta al crédito se registra solo con Nota de Venta (ticket). Emite la boleta/factura cuando el cliente cancele.');
                }
                if ($creditoModo === 'comprobante' && ! in_array($documentType, ['nota', 'boleta', 'factura'], true)) {
                    throw new \RuntimeException('La venta al crédito debe emitirse como Boleta, Factura o Nota de Venta.');
                }
                // La deuda es del DEUDOR (debtor_customer_id); si no se envía,
                // cae al cliente del comprobante (comportamiento previo).
                $customerId = (int) $request->input('debtor_customer_id', 0) ?: (int) $request->input('customer_id', 0);
                $fiadoCustomer = $customerId
                    ? DB::table('customers')->where('id', $customerId)
                        ->when($tenant && Schema::hasColumn('customers', 'company_id'), fn ($q) => $q->where('company_id', $tenant->id))
                        ->lockForUpdate()
                        ->first()
                    : null;
                if (! $fiadoCustomer) throw new \RuntimeException('La venta al crédito requiere seleccionar un cliente registrado.');
                $creditLimit = (float) ($fiadoCustomer->credit_limit ?? 0);
                // La deuda viva se cuenta SOLO dentro de la empresa activa:
                // DB::table() se salta el scope de Eloquent, y en un pod
                // multi-tenant sumar deudas de otra empresa bloquearía (o
                // dejaría pasar) ventas al crédito por el motivo equivocado.
                $currentDebt = (float) DB::table('accounts_receivable')
                    ->where('customer_id', $fiadoCustomer->id)
                    ->when(Schema::hasColumn('accounts_receivable', 'company_id') && ($tenant->id ?? null),
                        fn ($q) => $q->where('company_id', $tenant->id))
                    ->whereIn('status', ['pendiente', 'parcial'])
                    ->selectRaw('coalesce(sum(amount - paid_amount), 0) as d')->value('d');
                if ($creditLimit <= 0) throw new \RuntimeException('Este cliente no tiene línea de crédito habilitada (límite S/ 0).');
                if ($currentDebt + $fiadoAmount > $creditLimit) {
                    throw new \RuntimeException(sprintf('Excede la línea de crédito del cliente: debe S/ %.2f de S/ %.2f y esta venta agrega S/ %.2f.', $currentDebt, $creditLimit, $fiadoAmount));
                }
            }
            $saleId = DB::table('sales')->insertGetId($saleData);
            // ⚠ Umbral de descuento (Accesos y roles → Umbrales): la venta se
            // acepta, pero si el descuento supera el % configurado queda
            // marcada como ALERTA en la bitácora de accesos.
            $umbralDesc = \App\Support\Permisos\Permisos::umbral('descuento_pct');
            if ($umbralDesc !== null && $grossTotal > 0 && $discountTotal > 0) {
                $pctDesc = round($discountTotal * 100 / $grossTotal, 1);
                if ($pctDesc > $umbralDesc) {
                    \App\Support\Permisos\Permisos::registrar($request->user(), 'sales:descuento', 'alerta',
                        ($saleData['number'] ?? ('venta ' . $saleId)) . ": descuento {$pctDesc}% supera el umbral {$umbralDesc}%", 'pantalla');
                }
            }
            // La receta cobrada queda dispensada (solo si sigue emitida:
            // dos cobros de la misma receta no deben pisarse).
            if (! empty($saleData['hc_receta_id']) && Schema::hasTable('hc_recetas')) {
                DB::table('hc_recetas')->where('id', $saleData['hc_receta_id'])
                    ->when(isset($saleData['company_id']), fn ($q) => $q->where('company_id', $saleData['company_id']))
                    ->where('estado', 'emitida')
                    ->update(['estado' => 'dispensada', 'sale_id' => $saleId, 'updated_at' => now()]);
            }
            if ($fiadoAmount > 0 && isset($fiadoCustomer)) {
                DB::table('accounts_receivable')->insert([
                    'company_id'  => $tenant->id ?? null,
                    'customer_id' => $fiadoCustomer->id,
                    'sale_id'     => $saleId,
                    'amount'      => $fiadoAmount,
                    'paid_amount' => 0,
                    'due_date'    => $request->input('fiado_due_date', now()->addDays(30)->toDateString()),
                    'status'      => 'pendiente',
                    'notes'       => $request->input('fiado_notes'),
                    'created_at'  => now(),
                    'updated_at'  => now(),
                ]);
            }
            $this->syncCustomerRepository($request, $saleId, $total);
            $this->storeRxReceipt($request, $tenant, $number, $lines);
            foreach ($lines as $lineIdx => $line) {
                $promoLine = $promotionQuote['lines'][$lineIdx] ?? null;
                $lineDiscountTotal = $promoLine ? (float)($promoLine['discount_total'] ?? 0) : 0;
                $lineDiscountUnit = $line['qty'] > 0 ? $lineDiscountTotal / $line['qty'] : 0;
                $linePromoDetails = $promoLine['promotion_details'] ?? [];
                foreach ($line['allocations'] as $a) {
                    $grossItemTotal = round($a['qty'] * $line['unit_price'], 2);
                    $itemDiscount = round(min($grossItemTotal, $a['qty'] * $lineDiscountUnit), 2);
                    $itemNetTotal = round(max(0, $grossItemTotal - $itemDiscount), 2);
                    $saleItemData = [
                        'sale_id' => $saleId,
                        'product_id' => $line['product']->id,
                        'product_lot_id' => $a['lot_id'],
                        'product_name' => $line['name'] ?? $line['product']->name,
                        'lot' => $a['lot_code'],
                        'sanitary_registry' => $line['product']->sanitary_registry ?: ($line['product']->rs ?? null),
                        'qty' => $a['qty'],
                        'unit_price' => $line['unit_price'],
                        'total' => $itemNetTotal,
                        'created_at' => now(),
                        'updated_at' => now(),
                    ];
                    if (Schema::hasColumn('sale_items', 'gross_total')) { $saleItemData['gross_total'] = $grossItemTotal; }
                    if (Schema::hasColumn('sale_items', 'discount_amount')) { $saleItemData['discount_amount'] = $itemDiscount; }
                    if (Schema::hasColumn('sale_items', 'net_unit_price')) { $saleItemData['net_unit_price'] = $a['qty'] > 0 ? round($itemNetTotal / $a['qty'], 6) : 0; }
                    if (Schema::hasColumn('sale_items', 'promotion_details_json')) { $saleItemData['promotion_details_json'] = json_encode($linePromoDetails); }
                    if (Schema::hasColumn('sale_items', 'company_id') && $tenant) { $saleItemData['company_id'] = $tenant->id; }
                    if (array_key_exists('unit_cost', $a) && $a['unit_cost'] !== null && Schema::hasColumn('sale_items', 'unit_cost')) { $saleItemData['unit_cost'] = $a['unit_cost']; }
                    DB::table('sale_items')->insert($saleItemData);
                    if (! ($line['product']->is_service ?? false)) {
                        $costoSalida = (isset($a['unit_cost']) && $a['unit_cost'] > 0) ? $a['unit_cost'] : ($line['product']->cost ?? 0);
                        $this->movement($request, 'salida_venta', $line['product']->id, $a['lot_id'], $a['lot_code'], -1 * $a['qty'], $costoSalida, $line['unit_price'], 'sale', $saleId, 'Salida ' . strtoupper(BusinessProfile::forTenant()->ordenSalidaLotes()) . ' por venta POS');
                    }
                }
                if (! ($line['product']->is_service ?? false)) {
                    // SUCURSAL: baja la pivote de la sucursal activa en la
                    // misma transacción (lote y pivote quedan siempre de acuerdo).
                    $this->descontarStockDeSucursal((int) $line['product']->id, (float) $line['qty']);
                    $this->syncProductStock($line['product']->id);
                }
            }
            if (Schema::hasTable('sale_promotion_applications')) {
                foreach (($promotionQuote['applications'] ?? []) as $app) {
                    DB::table('sale_promotion_applications')->insert([
                        'sale_id' => $saleId,
                        'promotion_id' => $app['promotion_id'] ?? null,
                        'promotion_code' => $app['code'] ?? null,
                        'reward_type' => $app['reward_type'] ?? null,
                        'discount_amount' => (float)($app['discount'] ?? 0),
                        'details_json' => json_encode($app),
                        'created_at' => now(),
                        'updated_at' => now(),
                    ]);
                    if (!empty($app['promotion_id']) && Schema::hasColumn('sale_promotions','used_count')) {
                        DB::table('sale_promotions')->where('id', $app['promotion_id'])->increment('used_count');
                    }
                }
            }
            $this->syncLoyaltyAccount($request, $promotionContext, $promotionQuote, $total);
            if ($cash) $this->updateCashSession($cash->id, $payments, $total);
            $this->audit($request, 'sale', $saleId, 'created', ['number'=>$number, 'total'=>$total, 'payments'=>$payments]);
            $this->pushDispatchTracking($request, ['sale_id' => $saleId], 'sale_created', 'Venta POS registrada', 'emitido', 'Comprobante '.$number.' generado y stock descontado por FEFO.', ['tracking' => $saleData['dispatch_tracking_code'] ?? null]);
            if ($dispatchStatus === 'entregado_mostrador') {
                $this->pushDispatchTracking($request, ['sale_id' => $saleId], 'delivered_counter', 'Entrega en mostrador confirmada', 'entregado_mostrador', 'Venta POS entregada al cliente en caja.', ['tracking' => $saleData['dispatch_tracking_code'] ?? null]);
            } else {
                $this->pushDispatchTracking($request, ['sale_id' => $saleId], 'pending_prepare', 'Pendiente de preparación para despacho', 'por_preparar', 'Venta requiere preparación/despacho.', ['tracking' => $saleData['dispatch_tracking_code'] ?? null, 'location' => $dispatchAddress]);
            }
            return response()->json($this->saleWithItems($saleId), 201);
                    });

                    // La venta ya está confirmada en BD: recién ahí se encola
                    // el enlace del comprobante para el cliente. Va después del
                    // commit y no dentro, porque en Postgres un INSERT fallido
                    // aborta la transacción entera y un aviso repetido no puede
                    // costar una venta.
                    $this->encolarAvisoComprobante($tenant);

                    return $respuesta;
                } catch (QueryException $e) {
                    // Carrera de idempotencia: dos drains simultáneos de la cola
                    // offline con el mismo client_uuid — el índice único gana y
                    // aquí se devuelve la venta que sí entró.
                    if ($clientUuid !== '' && $this->isDuplicateClientUuidError($e)) {
                        $existing = $this->findSaleByClientUuid($clientUuid, $tenant);
                        if ($existing) {
                            $sale = $this->saleWithItems($existing->id);
                            $sale->deduplicated = true;
                            return response()->json($sale, 200);
                        }
                    }
                    if ($this->isDuplicateSaleNumberError($e) && ! $manualNumber && $attempt < $maxAttempts) {
                        Log::warning('SaleController: número duplicado detectado, reintentando con el siguiente correlativo.', [
                            'attempt' => $attempt,
                            'max_attempts' => $maxAttempts,
                            'number' => $seriesInfo['number'] ?? null,
                            'series_id' => $seriesInfo['series_id'] ?? null,
                            'company_ruc' => $companyRuc,
                            'user_id' => $this->userId($request),
                        ]);
                        continue;
                    }
                    throw $e;
                }
            }
        } catch (\RuntimeException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
    }

    /**
     * Encola el aviso con el enlace del comprobante para el cliente.
     *
     * Es un aviso de frecuencia 'evento': el comando programado lo salta a
     * propósito —no puede adivinar cuándo se cierra una venta—, así que si no
     * se encola acá el dueño ve el interruptor encendido y no sale nada nunca.
     *
     * ENCOLADO, NUNCA ENVIADO: el cajero está esperando el comprobante para
     * entregárselo al cliente; no puede quedarse esperando a WhatsApp. Y todo
     * envuelto: la venta es lo único con consecuencia real y un fallo avisando
     * no puede tumbarla ni ensuciar la respuesta del POS.
     *
     * A quién se le escribe (cliente identificado, teléfono válido, sin baja,
     * sin envío previo desde el mostrador) lo decide ComprobanteAviso: acá no
     * se duplica ese criterio.
     */
    private function encolarAvisoComprobante($tenant): void
    {
        try {
            $companyId = (int) ($tenant->id ?? 0);
            if ($companyId <= 0) return;
            if (! class_exists(\App\Support\Avisos\Catalogo::class)) return;
            if (! \App\Support\Avisos\Catalogo::activo($companyId, 'comprobante')) return;

            $cfg = \App\Support\WhatsApp::config($companyId);
            if (! $cfg['configurado'] || ! $cfg['enabled']) return;

            foreach (\App\Support\Avisos\ComprobanteAviso::mensajes($companyId, false) as $m) {
                if (empty($m['numero']) || empty($m['texto'])) continue;
                \App\Support\Avisos\Cola::encolar(
                    $companyId,
                    'comprobante',
                    $m['numero'],
                    $m['texto'],
                    $m['dedupe'] ?? null,
                    (int) ($m['dedupe_horas'] ?? (24 * 60))
                );
            }
        } catch (\Throwable $e) {
            Log::warning('Venta: no se pudo encolar el aviso del comprobante por WhatsApp: ' . $e->getMessage());
        }
    }

    private function findSaleByClientUuid(string $clientUuid, ?object $tenant): ?object
    {
        // DB::table se salta el TenantScope de Eloquent: el filtro por
        // company_id va a mano (misma regla que el resto del controlador).
        $q = DB::table('sales')->where('client_uuid', $clientUuid);
        if ($tenant && isset($tenant->id) && Schema::hasColumn('sales', 'company_id')) {
            $q->where('company_id', $tenant->id);
        }
        return $q->first();
    }

    private function isDuplicateClientUuidError(QueryException $e): bool
    {
        $sqlState = (string) ($e->errorInfo[0] ?? $e->getCode() ?? '');
        return $sqlState === '23505' && str_contains(strtolower($e->getMessage()), 'sales_company_client_uuid_unique');
    }

    private function isDuplicateSaleNumberError(QueryException $e): bool
    {
        $sqlState = (string) ($e->errorInfo[0] ?? $e->getCode() ?? '');
        $message = strtolower($e->getMessage());

        if ($sqlState !== '23505') {
            return false;
        }

        return str_contains($message, 'sales_number_unique')
            || str_contains($message, 'key (number)=')
            || str_contains($message, 'duplicate key value');
    }

    private function resolveTenantFromContext(Request $request, ?string $companyRuc): ?object
    {
        if (! Schema::hasTable('companies')) {
            return null;
        }

        if ($request->user() && !empty($request->user()->company_id)) {
            $company = DB::table('companies')
                ->where('id', (int) $request->user()->company_id)
                ->where('is_active', true)
                ->first();
            if ($company) {
                if (! $companyRuc || preg_replace('/\D+/', '', (string) $company->ruc) === $companyRuc) {
                    return $company;
                }
            }
        }

        if ($companyRuc) {
            return DB::table('companies')
                ->where('ruc', $companyRuc)
                ->where('is_active', true)
                ->first();
        }

        return null;
    }

    private function applySalesTenantScope($query, string $alias = ''): void
    {
        $prefix = $alias !== '' ? $alias . '.' : '';
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (! $tenant) {
            // Sin tenant resuelto NO se expone nada (antes: sin filtro = todo).
            $query->whereRaw('1 = 0');
            return;
        }

        $tenantId = isset($tenant->id) ? (int) $tenant->id : 0;
        $tenantRuc = preg_replace('/\D+/', '', (string) ($tenant->ruc ?? ''));

        if (Schema::hasColumn('sales', 'company_id') && $tenantId > 0) {
            $query->where(function ($w) use ($prefix, $tenantId, $tenantRuc) {
                $w->where($prefix . 'company_id', $tenantId);
                if ($tenantRuc !== '' && Schema::hasColumn('sales', 'company_ruc')) {
                    $w->orWhere(function ($ww) use ($prefix, $tenantRuc) {
                        $ww->whereNull($prefix . 'company_id')
                           ->where($prefix . 'company_ruc', $tenantRuc);
                    });
                }
            });
            return;
        }

        if (Schema::hasColumn('sales', 'company_ruc') && $tenantRuc !== '') {
            $query->where($prefix . 'company_ruc', $tenantRuc);
        }
    }

    /** Query de sales limitada al tenant activo (whereRaw 1=0 si no resuelve). */
    private function tenantSalesQuery()
    {
        $q = DB::table('sales');
        if (! Schema::hasColumn('sales', 'company_id')) return $q;
        $tenant = app()->bound('tenant') ? app('tenant') : null;
        return $tenant ? $q->where('company_id', $tenant->id) : $q->whereRaw('1 = 0');
    }

    public function cancel(Request $request, $id)
    {
        $sale = $this->tenantSalesQuery()->where('id', $id)->first();
        if (! $sale) return response()->json(['message'=>'Venta no encontrada.'],404);
        if ($sale->status === 'anulado') return response()->json(['message'=>'Venta ya anulada.'],422);
        // Fase 2 (Accesos por Rol): la guarda deja de mirar el ROL y mira la
        // ACCIÓN + su alcance + su condición. Con los defaults del contrato el
        // comportamiento es idéntico al de siempre (vendedor: solo sus tickets
        // del día); con «personalizar-roles» instalada, es configurable.
        // Sin usuario resuelto se DENIEGA (fail-closed): por HTTP el middleware
        // siempre deja uno, así que un null aquí es una llamada interna mal
        // armada y no debe colarse con poderes de admin.
        $user = $request->user();
        if (! $user) {
            return response()->json(['message' => 'No tiene permisos para realizar esta acción.'], 403);
        }
        $reg = trim(($sale->number ?? ('#' . $id)) . ' · S/ ' . number_format((float) ($sale->total ?? 0), 2));
        if (! \App\Support\Permisos\Permisos::puede($user, 'sales:anular')) {
            \App\Support\Permisos\Permisos::registrar($user, 'sales:anular', 'rechazada', $reg);
            return response()->json(['message' => 'No tienes el permiso de anular ventas (sales:anular). Pídelo a tu administrador.'], 403);
        }
        if (\App\Support\Permisos\Permisos::alcance($user, 'sales') === 'own'
            && Schema::hasColumn('sales', 'user_id') && (int) $sale->user_id !== (int) $user->id) {
            \App\Support\Permisos\Permisos::registrar($user, 'sales:anular', 'rechazada', $reg . ' · ajena');
            return response()->json(['message' => 'Solo puedes anular tus propias ventas.'], 403);
        }
        if (\App\Support\Permisos\Permisos::condicion($user, 'sales:anular') === 'solo_dia') {
            if (! in_array(strtolower((string) $sale->document_type), ['nota', 'nota_venta', 'ticket'], true)) {
                return response()->json(['message' => 'Solo puedes anular tickets de venta. Las boletas y facturas se corrigen con nota de crédito (pide apoyo a un administrador).'], 422);
            }
            if (! \Carbon\Carbon::parse($sale->created_at)->isSameDay(now())) {
                return response()->json(['message' => 'Solo puedes anular tickets del día. Para ventas de fechas anteriores pide apoyo a un administrador.'], 422);
            }
        }
        \App\Support\Permisos\Permisos::registrar($user, 'sales:anular', 'permitida', $reg);
        return DB::transaction(function () use ($request, $id, $sale) {
            $items = DB::table('sale_items')->where('sale_id', $id)->get();
            foreach ($items as $it) {
                if ($it->product_lot_id) $this->incrementLot($it->product_lot_id, (float)$it->qty);
                $this->movement($request, 'devolucion_anulacion_venta', $it->product_id, $it->product_lot_id, $it->lot, (float)$it->qty, (float)($it->unit_cost ?? 0), (float)$it->unit_price, 'sale_cancel', $id, $request->input('reason', 'Anulación de venta'));
                $this->syncProductStock($it->product_id);
            }
            if (Schema::hasTable('accounts_receivable')) {
                $receivable = DB::table('accounts_receivable')->where('sale_id', $id)->lockForUpdate()->first();
                if ($receivable && $receivable->status !== 'anulado') {
                    if ((float) $receivable->paid_amount <= 0) {
                        DB::table('accounts_receivable')->where('id', $receivable->id)->update([
                            'amount' => $receivable->paid_amount,
                            'status' => 'anulado',
                            'notes' => substr(trim(($receivable->notes ? $receivable->notes . ' | ' : '') . 'Venta #' . $id . ' anulada: ' . $request->input('reason', 'Anulación de venta')), 0, 255),
                            'updated_at' => now(),
                        ]);
                    } else {
                        // Hay abonos parciales reales (paid_amount > 0) que no se
                        // devuelven automáticamente (decisión de negocio aparte).
                        // Pero el saldo NO pagado no debe seguir contando como
                        // deuda viva: se cierra el receivable dejando amount =
                        // paid_amount (saldo pendiente = 0) y status 'anulado'
                        // (terminal, distinto de 'pagado' para no confundir un
                        // pago real con una anulación), igual que arriba.
                        DB::table('accounts_receivable')->where('id', $receivable->id)->update([
                            'amount' => $receivable->paid_amount,
                            'status' => 'anulado',
                            'notes' => substr(trim(($receivable->notes ? $receivable->notes . ' | ' : '') . 'Venta origen #' . $id . ' anulada; se mantienen los abonos ya registrados (S/ ' . number_format((float) $receivable->paid_amount, 2) . ') y se cierra el saldo pendiente.'), 0, 255),
                            'updated_at' => now(),
                        ]);
                    }
                }
            }
            DB::table('sales')->where('id',$id)->update(['status'=>'anulado','cancelled_at'=>now(),'cancel_reason'=>$request->input('reason'),'updated_at'=>now()]);
            $this->audit($request, 'sale', $id, 'cancelled', ['reason'=>$request->input('reason')]);
            $this->pushDispatchTracking($request, ['sale_id' => $id], 'cancelled', 'Venta anulada', 'anulado', $request->input('reason', 'Anulación de venta'));
            return response()->json($this->saleWithItems($id));
        });
    }

    public function returnSale(Request $request, $id)
    {
        $sale = $this->tenantSalesQuery()->where('id',$id)->first();
        if (!$sale) return response()->json(['message'=>'Venta no encontrada.'],404);
        return DB::transaction(function () use ($request, $id) {
            $retId = DB::table('sale_returns')->insertGetId(['sale_id'=>$id,'code'=>'DEV-'.date('Ymd-His'),'status'=>'registrada','reason'=>$request->input('reason'),'total'=>0,'created_at'=>now(),'updated_at'=>now()]);
            $items = DB::table('sale_items')->where('sale_id',$id)->get();
            $total = 0;
            foreach ($items as $it) {
                if ($it->product_lot_id) $this->incrementLot($it->product_lot_id, (float)$it->qty);
                $total += (float)$it->total;
                $this->movement($request, 'devolucion_cliente', $it->product_id, $it->product_lot_id, $it->lot, (float)$it->qty, (float)($it->unit_cost ?? 0), (float)$it->unit_price, 'sale_return', $retId, $request->input('reason','Devolución cliente'));
                $this->syncProductStock($it->product_id);
            }
            DB::table('sale_returns')->where('id',$retId)->update(['total'=>$total,'updated_at'=>now()]);
            DB::table('sales')->where('id',$id)->update(['status'=>'devuelto','updated_at'=>now()]);
            $this->audit($request, 'sale', $id, 'returned', ['return_id'=>$retId]);
            $this->pushDispatchTracking($request, ['sale_id' => $id], 'returned', 'Devolución registrada', 'devuelto', $request->input('reason', 'Devolución cliente'), ['return_id' => $retId]);
            return response()->json(DB::table('sale_returns')->where('id',$retId)->first(),201);
        });
    }

    public function sendSunat(Request $request, $id)
    {
        // La venta debe pertenecer al tenant antes de mutar su estado SUNAT.
        if (! $this->tenantSalesQuery()->where('id', $id)->exists()) {
            return response()->json(['message'=>'Venta no encontrada.'],404);
        }
        $sale = $this->saleWithItems($id);
        if (!$sale) return response()->json(['message'=>'Venta no encontrada.'],404);
        $mode = config('greenter.mode', env('GREENTER_MODE','dry_run'));
        $cdr = 'CDR-' . $sale->number . '-' . date('His');
        DB::table('sales')->where('id',$id)->update(['sunat_status'=>'aceptado','cdr'=>$cdr,'greenter_mode'=>$mode,'updated_at'=>now()]);
        $this->audit($request,'sale',$id,'sunat_sent',['mode'=>$mode,'cdr'=>$cdr]);
        return response()->json($this->saleWithItems($id));
    }


    public function dispatchTrackingList(Request $request)
    {
        $limit = min(200, max(1, (int) $request->query('limit', 80)));
        $salesQuery = DB::table('sales')->orderByDesc('id');
        $this->applySalesTenantScope($salesQuery);
        if ($request->filled('status')) {
            if (Schema::hasColumn('sales', 'dispatch_status')) { $salesQuery->where('dispatch_status', $request->query('status')); }
            else { $salesQuery->where('status', $request->query('status')); }
        }
        if ($request->filled('date_from')) { $salesQuery->whereDate('created_at', '>=', $request->query('date_from')); }
        if ($request->filled('date_to')) { $salesQuery->whereDate('created_at', '<=', $request->query('date_to')); }
        if ($request->filled('search')) {
            $term = '%' . strtolower($request->query('search')) . '%';
            $salesQuery->where(function ($q) use ($term) {
                $q->whereRaw('lower(number) like ?', [$term])
                  ->orWhereRaw('lower(coalesce(customer_name,\'\')) like ?', [$term])
                  ->orWhereRaw(Schema::hasColumn('sales','dispatch_tracking_code') ? 'lower(coalesce(dispatch_tracking_code,\'\')) like ?' : 'lower(coalesce(number,\'\')) like ?', [$term]);
            });
        }
        $sales = $salesQuery->limit($limit)->get();
        $ids = $sales->pluck('id')->all() ?: [0];
        $events = Schema::hasTable('sale_dispatch_tracking_events')
            ? DB::table('sale_dispatch_tracking_events')->whereIn('sale_id', $ids)->orderBy('event_at')->orderBy('id')->get()->groupBy('sale_id')
            : collect();
        $items = DB::table('sale_items')->whereIn('sale_id', $ids)->get()->groupBy('sale_id');
        $sales = $sales->map(function ($sale) use ($events, $items) {
            $sale->items = array_values(($items[$sale->id] ?? collect())->toArray());
            $sale->tracking_events = array_values(($events[$sale->id] ?? collect())->toArray());
            $sale->tracking_steps = $this->dispatchSteps($sale, $sale->tracking_events);
            return $sale;
        })->values();
        $deliveryRows = Schema::hasTable('sale_deliveries_advanced')
            ? DB::table('sale_deliveries_advanced')
                ->leftJoin('sale_orders_advanced', 'sale_orders_advanced.id', '=', 'sale_deliveries_advanced.sale_order_id')
                ->select('sale_deliveries_advanced.*', 'sale_orders_advanced.so_number', 'sale_orders_advanced.customer_name', 'sale_orders_advanced.total')
                ->orderByDesc('sale_deliveries_advanced.id')->limit($limit)->get()
            : collect();
        return response()->json([
            'pos_sales' => $sales,
            'deliveries' => $deliveryRows,
            'kpis' => [
                'pos_pending' => Schema::hasColumn('sales','dispatch_status') ? (int) $this->tenantSalesQuery()->whereIn('dispatch_status', ['por_preparar','preparado','en_ruta','listo_recojo'])->count() : 0,
                'pos_delivered' => Schema::hasColumn('sales','dispatch_status') ? (int) $this->tenantSalesQuery()->whereIn('dispatch_status', ['entregado','entregado_mostrador'])->count() : 0,
                'delivery_pending' => Schema::hasTable('sale_deliveries_advanced') ? (int) DB::table('sale_deliveries_advanced')->where('status','<>','entregado')->count() : 0,
                'delivery_done' => Schema::hasTable('sale_deliveries_advanced') ? (int) DB::table('sale_deliveries_advanced')->where('status','entregado')->count() : 0,
            ],
        ]);
    }

    public function saleDispatchTracking($id)
    {
        // La venta debe ser de la empresa activa ANTES de hidratarla.
        // `saleWithItems()` es `DB::table('sales')->where('id',$id)` a secas: con
        // el id de una venta ajena devolvía la venta entera (cliente, documento,
        // total, medio de pago) y todas sus líneas. El resto de este controlador
        // ya entra por `tenantSalesQuery()`; esta ruta era la que se quedó fuera.
        if (! $this->tenantSalesQuery()->where('id', $id)->exists()) {
            return response()->json(['message' => 'Venta no encontrada.'], 404);
        }
        $sale = $this->saleWithItems($id);
        if (! $sale) { return response()->json(['message' => 'Venta no encontrada.'], 404); }
        $events = Schema::hasTable('sale_dispatch_tracking_events')
            ? DB::table('sale_dispatch_tracking_events')->where('sale_id', $id)->orderBy('event_at')->orderBy('id')->get()
            : collect();
        return response()->json(['sale' => $sale, 'events' => $events, 'steps' => $this->dispatchSteps($sale, $events)]);
    }

    public function addSaleDispatchTracking(Request $request, $id)
    {
        $sale = $this->tenantSalesQuery()->where('id', $id)->first();
        if (! $sale) { return response()->json(['message' => 'Venta no encontrada.'], 404); }
        $code = $request->input('code', $request->input('status', 'tracking'));
        $status = $request->input('status', $code);
        $title = $request->input('title', $this->dispatchTitle($code));
        $this->pushDispatchTracking($request, ['sale_id' => (int) $id], $code, $title, $status, $request->input('notes'), [
            'carrier' => $request->input('carrier'),
            'tracking' => $request->input('tracking'),
            'location' => $request->input('location'),
            'responsible' => $request->input('responsible'),
            'receiver_name' => $request->input('receiver_name'),
            'receiver_document' => $request->input('receiver_document'),
        ]);
        $this->audit($request, 'sale', $id, 'dispatch_tracking_event', ['code' => $code, 'status' => $status]);
        return $this->saleDispatchTracking($id);
    }

    /**
     * La tabla `receipts` alimenta el Reporte de Recetas (/receipts/list).
     * Sin esta inserción la receta queda solo en sales.rx_data (JSON) y el
     * reporte no la muestra nunca. Solo se registra cuando la receta trae
     * datos reales (no el mero "vendido sin receta" acknowledged).
     */
    private function storeRxReceipt(Request $request, $tenant, $number, array $lines)
    {
        if (! Schema::hasTable('receipts')) return;
        // receipts.company_id tiene default 1: sin tenant resuelto es preferible
        // no registrar que mezclar recetas de otra company (regla multi-tenant).
        if (! $tenant || ! isset($tenant->id)) return;
        $rx = $request->input('rx_data');
        if (! is_array($rx)) return;
        $hasDetails = false;
        foreach (['num','doctor','cmp','validity','patientName','patient_name','patientDoc','rxFile','notes','file'] as $k) {
            if (! empty($rx[$k])) { $hasDetails = true; break; }
        }
        if (! $hasDetails) return;
        DB::table('receipts')->insert([
            'company_id'      => $tenant->id,
            'sale_number'     => $number,
            'customer_name'   => $request->input('customer_name'),
            'patient_name'    => $rx['patientName'] ?? $rx['patient_name'] ?? null,
            'medicines_count' => count($lines),
            'file_path'       => null, // se enlaza en uploadAttachment (sale_rx)
            'created_at'      => now(),
            'updated_at'      => now(),
        ]);
    }

    public function uploadAttachment(Request $request)
    {
        // Ver M-05 de la auditoría: tipo validado y sin visibilidad pública.
        $request->validate(['entity_type'=>'required|string','entity_id'=>'required|integer','file'=>'required|file|max:20480|mimes:pdf,jpg,jpeg,png,webp,heic']);
        $file = $request->file('file');
        $entity = $request->input('entity_type');
        $entityId = (int)$request->input('entity_id');
        $path = 'sales/'.$entity.'/'.$entityId.'/'.date('YmdHis').'-'.preg_replace('/[^A-Za-z0-9._-]/','_', $file->getClientOriginalName());
        $disk = 's3';
        try { Storage::disk('s3')->put($path, file_get_contents($file->getRealPath()), 'private'); }
        catch (\Throwable $e) { $disk = 'local'; Storage::disk('local')->put($path, file_get_contents($file->getRealPath())); }
        $id = DB::table('sale_document_attachments')->insertGetId([
            'entity_type'=>$entity,'entity_id'=>$entityId,'disk'=>$disk,'bucket'=>config('filesystems.disks.s3.bucket'),'path'=>$path,'original_name'=>$file->getClientOriginalName(),'mime_type'=>$file->getMimeType(),'size_bytes'=>$file->getSize(),'uploaded_by'=>$this->userId($request),'notes'=>$request->input('notes'),'created_at'=>now(),'updated_at'=>now()
        ]);
        $this->audit($request,$entity,$entityId,'attachment_uploaded',['attachment_id'=>$id]);
        // Receta adjunta: enlazar el archivo a la fila del Reporte de Recetas
        // (receipts) de esa venta, que se creó sin file_path en storeRxReceipt.
        if ($entity === 'sale_rx' && Schema::hasTable('receipts')) {
            $sale = DB::table('sales')->where('id', $entityId)->first();
            if ($sale && ! empty($sale->number)) {
                $receiptQ = DB::table('receipts')->where('sale_number', $sale->number);
                if (isset($sale->company_id)) { $receiptQ->where('company_id', $sale->company_id); }
                $receiptId = $receiptQ->orderByDesc('id')->value('id');
                if ($receiptId) {
                    DB::table('receipts')->where('id', $receiptId)->update(['file_path' => $path, 'updated_at' => now()]);
                }
            }
        }
        return response()->json(DB::table('sale_document_attachments')->where('id',$id)->first(),201);
    }


    private function pushDispatchTracking(Request $request, array $refs, $code, $title, $status = null, $notes = null, array $payload = [])
    {
        if (! Schema::hasTable('sale_dispatch_tracking_events')) { return; }
        $eventAt = now();
        DB::table('sale_dispatch_tracking_events')->insert([
            'sale_id' => $refs['sale_id'] ?? null,
            'sale_order_id' => $refs['sale_order_id'] ?? null,
            'sale_delivery_id' => $refs['sale_delivery_id'] ?? null,
            'code' => $code,
            'title' => $title,
            'status' => $status,
            'carrier' => $payload['carrier'] ?? null,
            'tracking' => $payload['tracking'] ?? null,
            'location' => $payload['location'] ?? null,
            'responsible' => $payload['responsible'] ?? ($request->user() ? $request->user()->name : 'Sistema'),
            'receiver_name' => $payload['receiver_name'] ?? null,
            'receiver_document' => $payload['receiver_document'] ?? null,
            'notes' => $notes,
            'event_at' => $payload['event_at'] ?? $eventAt,
            'payload_json' => json_encode($payload),
            'created_at' => now(),
            'updated_at' => now(),
        ]);
        if (! empty($refs['sale_id'])) {
            $data = ['updated_at' => now()];
            if (Schema::hasColumn('sales', 'dispatch_status') && $status) { $data['dispatch_status'] = $status; }
            if (Schema::hasColumn('sales', 'dispatch_tracking_code') && ! empty($payload['tracking'])) { $data['dispatch_tracking_code'] = $payload['tracking']; }
            if (Schema::hasColumn('sales', 'dispatch_address') && ! empty($payload['location'])) { $data['dispatch_address'] = $payload['location']; }
            if (Schema::hasColumn('sales', 'prepared_at') && in_array($status, ['preparado','en_ruta','entregado','entregado_mostrador'])) { $data['prepared_at'] = $eventAt; }
            if (Schema::hasColumn('sales', 'dispatched_at') && in_array($status, ['en_ruta','entregado'])) { $data['dispatched_at'] = $eventAt; }
            if (Schema::hasColumn('sales', 'delivered_at') && in_array($status, ['entregado','entregado_mostrador'])) { $data['delivered_at'] = $eventAt; }
            if (Schema::hasColumn('sales', 'last_dispatch_event_at')) { $data['last_dispatch_event_at'] = $eventAt; }
            DB::table('sales')->where('id', $refs['sale_id'])->update($data);
        }
    }

    private function dispatchSteps($sale, $events)
    {
        $events = collect($events ?: []);
        $status = $sale ? (string) ($sale->dispatch_status ?? $sale->status ?? '') : '';
        $hasCode = function ($codes) use ($events) { return $events->whereIn('code', (array) $codes)->count() > 0; };
        $eventDate = function ($codes) use ($events) {
            $row = $events->whereIn('code', (array) $codes)->sortByDesc('event_at')->first();
            return $row ? ($row->event_at ?: $row->created_at) : null;
        };
        return [
            ['code'=>'sale_created', 'title'=>'Venta / comprobante emitido', 'done'=>!!$sale, 'date'=>$sale->created_at ?? null],
            ['code'=>'pending_prepare', 'title'=>'Pendiente de preparación', 'done'=>$hasCode('pending_prepare') || in_array($status, ['por_preparar','preparado','en_ruta','entregado','entregado_mostrador']), 'date'=>$eventDate('pending_prepare')],
            ['code'=>'prepared', 'title'=>'Preparado / validado por lote', 'done'=>$hasCode('prepared') || in_array($status, ['preparado','en_ruta','entregado','entregado_mostrador']), 'date'=>$sale->prepared_at ?? $eventDate('prepared')],
            ['code'=>'route', 'title'=>'Despachado / en ruta', 'done'=>$hasCode(['route','dispatched']) || in_array($status, ['en_ruta','entregado']), 'date'=>$sale->dispatched_at ?? $eventDate(['route','dispatched'])],
            ['code'=>'delivered', 'title'=>'Entregado al cliente', 'done'=>$hasCode(['delivered','delivered_counter']) || in_array($status, ['entregado','entregado_mostrador']), 'date'=>$sale->delivered_at ?? $eventDate(['delivered','delivered_counter'])],
        ];
    }

    private function dispatchTitle($code)
    {
        $titles = [
            'listo_recojo' => 'Listo para recoger',
            'recogido' => 'Pedido recogido por el cliente',
            'pending_prepare' => 'Pendiente de preparación',
            'prepared' => 'Pedido preparado por lote',
            'route' => 'Pedido despachado / en ruta',
            'dispatched' => 'Pedido despachado / en ruta',
            'delivered' => 'Pedido entregado al cliente',
            'delivered_counter' => 'Entrega en mostrador confirmada',
            'failed' => 'Despacho no entregado',
            'returned' => 'Devolución registrada',
            'cancelled' => 'Venta anulada',
        ];
        return $titles[$code] ?? 'Evento de despacho';
    }

    private function allocateFefoLots($productId, $qty)
    {
        $remaining = (float)$qty;
        $alloc = [];
        // Perfumería: PEPS por fecha de ingreso de la capa (docs/PLAN_TRABAJO_LOTES_PEPS.md).
        // El resto de rubros sigue en FEFO por vencimiento, sin cambios.
        $perfil = BusinessProfile::forTenant();
        $lots = $perfil->ordenSalidaLotes() === 'peps' && Schema::hasColumn('product_lots', 'lote_ingreso_id')
            ? \App\Domain\Inventario\MotorPeps::capasVendibles((int) $productId, $perfil->blockedLotStatuses())
            : DB::table('product_lots')->where('product_id',$productId)
            ->where(function($q){
                if (Schema::hasColumn('product_lots','quality_status')) $q->where('quality_status','aprobado');
            })
            ->where(function($q){
                if (Schema::hasColumn('product_lots','status')) $q->whereNotIn('status', BusinessProfile::forTenant()->blockedLotStatuses());
            })
            ->orderBy(Schema::hasColumn('product_lots','expiry_date') ? 'expiry_date' : (Schema::hasColumn('product_lots','expiry') ? 'expiry' : 'id'))
            ->lockForUpdate()->get();
        foreach ($lots as $lot) {
            $available = $this->lotAvailable($lot);
            if ($available <= 0) continue;
            $take = min($remaining, $available);
            $this->decrementLot($lot, $take);
            // unit_cost = costo de ESTA capa: el costo de lo vendido no se promedia.
            $alloc[] = ['lot_id'=>$lot->id,'lot_code'=>$this->lotCode($lot),'qty'=>$take,'unit_cost'=>isset($lot->cost) ? (float) $lot->cost : null];
            $remaining -= $take;
            if ($remaining <= 0.0001) break;
        }
        if ($remaining > 0.0001) {
            // Si el faltante se debe a lote(s) bloqueado(s) por DIGEMID (que
            // FEFO excluyó), se rechaza con un mensaje CLARO en vez del genérico
            // "stock insuficiente", para que el boticario sepa el motivo real.
            // (Solo en rubros con bloqueo DIGEMID; un minimarket usa el genérico.)
            if (! BusinessProfile::forTenant()->blocksDigemidSales()) {
                throw new \RuntimeException('Stock insuficiente por lotes '.strtoupper(BusinessProfile::forTenant()->ordenSalidaLotes()).' para producto ID '.$productId.'. Faltan '.$remaining.' unidades.');
            }
            $blockedQ = DB::table('product_lots')->where('product_id', $productId);
            $blockedQ->where(function ($q) {
                if (Schema::hasColumn('product_lots', 'status')) {
                    $q->whereIn('status', ['digemid', 'bloqueado', 'rechazado']);
                }
                if (Schema::hasColumn('product_lots', 'quality_status')) {
                    $q->orWhere('quality_status', 'observado');
                }
            });
            $blocked = $blockedQ->get()->filter(fn ($l) => $this->lotAvailable($l) > 0);
            if ($blocked->isNotEmpty()) {
                $lotsList = $blocked->map(fn ($l) => $this->lotCode($l))->implode(', ');
                $pName = optional(DB::table('products')->where('id', $productId)->first())->name;
                throw new \RuntimeException(
                    'Venta bloqueada por DIGEMID: ' . ($pName ? $pName . ' — ' : '')
                    . 'el/los lote(s) ' . $lotsList . ' está(n) observado(s) por una alerta sanitaria. '
                    . 'No se puede dispensar; inmoviliza el producto físicamente.'
                );
            }
            throw new \RuntimeException('Stock insuficiente por lotes '.strtoupper(BusinessProfile::forTenant()->ordenSalidaLotes()).' para producto ID '.$productId.'. Faltan '.$remaining.' unidades.');
        }
        return $alloc;
    }

    /**
     * STOCK POR SUCURSAL (FASE 2): valida y descuenta la pivote product_stock
     * de la sucursal activa, EN LA MISMA TRANSACCIÓN que el descuento FEFO de
     * lotes. Dos fuentes, una sola verdad por capa:
     *   · pivote  → ¿hay stock EN ESTA SUCURSAL? (bloquea la venta si no)
     *   · lotes   → trazabilidad de lote/caducidad (global por empresa)
     * Con app('branch_id') null (empresa sin sucursales) NO hace nada: la venta
     * fluye igual que siempre — retrocompat total.
     */
    private function branchStockId(): ?int
    {
        $id = app()->has('branch_id') ? app('branch_id') : null;
        return $id ? (int) $id : null;
    }

    private function validarStockDeSucursal(int $productId, float $qty, string $productName): void
    {
        $branchId = $this->branchStockId();
        if (! $branchId || ! Schema::hasTable('product_stock')) return;
        $row = DB::table('product_stock')
            ->where('branch_id', $branchId)->where('product_id', $productId)
            ->lockForUpdate()->first();
        $disp = $row ? (float) $row->stock : 0.0;
        if ($disp < $qty) {
            throw new \RuntimeException(
                "Stock insuficiente en esta sucursal para {$productName}: disponible {$disp}, solicitado {$qty}."
            );
        }
    }

    private function descontarStockDeSucursal(int $productId, float $qty): void
    {
        $branchId = $this->branchStockId();
        if (! $branchId || ! Schema::hasTable('product_stock')) return;
        $updated = DB::table('product_stock')
            ->where('branch_id', $branchId)->where('product_id', $productId)
            ->where('stock', '>=', $qty)   // nunca dejar la pivote en negativo
            ->decrement('stock', $qty);
        if ($updated === 0) {
            // Carró de otro cajero entre la validación y el descuento: la
            // transacción entera se revierte con un mensaje claro.
            throw new \RuntimeException('Stock de la sucursal cambió durante la venta; reintenta.');
        }
    }

    private function lotAvailable($lot) { return Schema::hasColumn('product_lots','qty_available') ? (float)$lot->qty_available : (float)($lot->stock ?? 0); }
    private function lotCode($lot) { return $lot->lot ?? ($lot->lot_number ?? ('LOT-'.$lot->id)); }
    private function decrementLot($lot, $qty) { $data=['updated_at'=>now()]; if(Schema::hasColumn('product_lots','qty_available')) $data['qty_available']=max(0, ((float)$lot->qty_available)-$qty); if(Schema::hasColumn('product_lots','stock')) $data['stock']=max(0, ((float)$lot->stock)-$qty); DB::table('product_lots')->where('id',$lot->id)->update($data); }
    private function incrementLot($lotId, $qty) { $lot=DB::table('product_lots')->where('id',$lotId)->lockForUpdate()->first(); if(!$lot) return; $data=['updated_at'=>now()]; if(Schema::hasColumn('product_lots','qty_available')) $data['qty_available']=((float)$lot->qty_available)+$qty; if(Schema::hasColumn('product_lots','stock')) $data['stock']=((float)$lot->stock)+$qty; DB::table('product_lots')->where('id',$lotId)->update($data); }
    private function syncProductStock($productId) { if(!$productId) return; $col=Schema::hasColumn('product_lots','qty_available')?'qty_available':'stock'; $total=DB::table('product_lots')->where('product_id',$productId)->sum($col); DB::table('products')->where('id',$productId)->update(['stock'=>round((float)$total,3),'updated_at'=>now()]); }
    private function normalizePayments(Request $r) { $payments=$r->input('payments'); if (!is_array($payments) || !count($payments)) $payments=[['method'=>$r->input('payment_method','efectivo'),'amount'=>(float)$r->input('payment_amount',0)]]; return array_values(array_filter(array_map(function($p){ return ['method'=>$p['method'] ?? 'efectivo','amount'=>(float)($p['amount'] ?? 0),'reference'=>$p['reference'] ?? null]; }, $payments), function($p){ return $p['amount'] > 0; })); }
    private function nextNumber($type) { $prefix=$type==='factura'?'F001':($type==='nota_credito'?'BC01':($type==='nota_debito'?'BD01':($type==='guia_remision'?'T001':($type==='nota'?'NV01':'B001')))); return $prefix.'-'.str_pad((string)(DB::table('sales')->count()+1),6,'0',STR_PAD_LEFT); }

    private function nextDocumentNumber(Request $request, $type, ?string $companyRuc = null)
    {
        if (!Schema::hasTable('document_series')) {
            return ['number' => $this->nextNumber($type), 'series_id' => null, 'series' => null, 'correlative' => null, 'company_ruc' => $companyRuc, 'terminal_code' => $request->input('terminal_code') ?: null];
        }
        $docType = $this->normalizeDocType($type);
        $seriesId = $request->input('document_series_id', $request->input('series_id'));
        $companyRuc = $companyRuc ?: (preg_replace('/\D+/', '', (string) $request->input('company_ruc')) ?: null);
        $terminalCode = $request->input('terminal_code') ?: null;

        // Sólo series de la empresa (las NULL heredadas, sólo en una base de
        // una empresa). La selección iba por «company_ruc = RUC o NULL» sin
        // mirar company_id: la serie con RUC NULL de OTRA empresa de la misma
        // base era candidata (en boticalima2 hay cuatro de la empresa 1) y un
        // series_id ajeno se aceptaba tal cual. Auditoría 26-09-2026.
        $query = \App\Support\AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series')->where('active', true)->where('document_type', $docType);
        if ($seriesId) {
            $query->where('id', $seriesId);
        } else {
            if ($companyRuc) {
                $query->where(function ($q) use ($companyRuc) { $q->where('company_ruc', $companyRuc)->orWhereNull('company_ruc'); });
            }
            if ($terminalCode) {
                $query->where(function ($q) use ($terminalCode) { $q->where('terminal_code', $terminalCode)->orWhereNull('terminal_code'); });
            }
            $query->orderByDesc('is_default')->orderByRaw('case when company_ruc is null then 0 else 1 end desc')->orderBy('id');
        }
        $series = $query->lockForUpdate()->first();
        if (!$series) {
            return ['number' => null, 'series_id' => null, 'series' => null, 'correlative' => null, 'company_ruc' => $companyRuc, 'terminal_code' => $terminalCode, 'error' => 'No existe una serie configurada para la compañía activa.'];
        }
        // El correlativo NO sale sólo de `next_number`: es el mayor entre ese
        // contador y el siguiente al último realmente emitido en esa serie. Así
        // un contador atrasado se pone al día EN EL MOMENTO DE USARLO, sin
        // depender de ningún proceso que lo mantenga.
        //
        // Botica Lima tenía cuatro series con su fila GLOBAL —la que se usa
        // cuando un terminal no tiene fila propia— parada meses atrás: B001 iba
        // 93 números por detrás de lo emitido. Al abrir una caja con un terminal
        // nuevo, esa fila entró en juego y las ventas empezaron a chocar contra
        // `sales_company_number_unique`. Reportado el 11/09/2026.
        //
        // Coste medido sobre 23.515 ventas: 0,093 ms (recorrido hacia atrás de
        // sales_correlative_index). No es un peaje real en el camino del cobro.
        $empresaSerie = $series->company_id
            ?: (app()->has('tenant') ? (int) app('tenant')->id : null);
        $ultimoEmitido = (int) DB::table('sales')
            ->when($empresaSerie, fn ($q) => $q->where('company_id', $empresaSerie))
            ->where('series', $series->series)
            ->max('correlative');
        $correlative = max(1, (int) $series->next_number, $ultimoEmitido + 1);
        $padding = max(4, (int) ($series->padding ?? 6));
        $number = strtoupper($series->series) . '-' . str_pad((string) $correlative, $padding, '0', STR_PAD_LEFT);
        DB::table('document_series')->where('id', $series->id)->update([
            'next_number' => $correlative + 1,
            'last_issued_at' => now(),
            'last_issued_number' => $number,
            'updated_at' => now(),
        ]);
        return [
            'number' => $number,
            'series_id' => $series->id,
            'series' => strtoupper($series->series),
            'correlative' => $correlative,
            'company_ruc' => $series->company_ruc ?: $companyRuc,
            'terminal_code' => $series->terminal_code ?: $terminalCode,
        ];
    }

    private function createDefaultSeries($docType, $companyRuc = null, $terminalCode = null)
    {
        $series = ['factura'=>'F001','boleta'=>'B001','nota_venta'=>'NV01','nota_credito'=>'BC01','nota_debito'=>'BD01','guia_remision'=>'T001'][$docType] ?? 'B001';
        $sunat = ['factura'=>'01','boleta'=>'03','nota_venta'=>'NV','nota_credito'=>'07','nota_debito'=>'08','guia_remision'=>'09'][$docType] ?? null;
        $existing = DB::table('document_series')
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
                'description' => 'Serie autogenerada desde POS',
                'updated_at' => now(),
            ];
            if ($terminalCode && empty($existing->terminal_code)) {
                $update['terminal_code'] = $terminalCode;
            }
            DB::table('document_series')->where('id', $existing->id)->update($update);
            return DB::table('document_series')->where('id', $existing->id)->first();
        }

        $id = DB::table('document_series')->insertGetId([
            'company_ruc' => $companyRuc,
            'company_name' => null,
            'terminal_code' => $terminalCode,
            'document_type' => $docType,
            'sunat_code' => $sunat,
            'series' => $series,
            'next_number' => 1,
            'padding' => 6,
            'is_default' => true,
            'active' => true,
            'description' => 'Serie autogenerada desde POS',
            'created_at' => now(),
            'updated_at' => now(),
        ]);
        return DB::table('document_series')->where('id', $id)->first();
    }

    private function parseManualNumber($number, $type)
    {
        $series = null; $correlative = null;
        if (preg_match('/^([A-Z0-9]{4})-(\d+)$/', strtoupper((string) $number), $m)) {
            $series = $m[1]; $correlative = (int) $m[2];
        }
        return ['number' => $number, 'series_id' => null, 'series' => $series, 'correlative' => $correlative, 'company_ruc' => null, 'terminal_code' => null];
    }

    private function normalizeDocType($type)
    {
        if ($type === 'nota') return 'nota_venta';
        return $type ?: 'boleta';
    }
    private function syncLoyaltyAccount(Request $request, array $context, array $promotionQuote, $total)
    {
        if (! Schema::hasTable('customer_loyalty_accounts')) return;
        $enabled = in_array($context['loyalty_enabled'] ?? false, [true, 1, '1', 'true', 'yes', 'si', 'sí'], true);
        if (! $enabled) return;
        $doc = preg_replace('/\D+/', '', (string)($context['loyalty_customer_code'] ?? $request->input('customer_document')));
        if (! $doc) return;
        $pointsEarned = (int)($promotionQuote['totals']['points_earned'] ?? floor((float)$total));
        $current = DB::table('customer_loyalty_accounts')->where('customer_document', $doc)->lockForUpdate()->first();
        if ($current) {
            DB::table('customer_loyalty_accounts')->where('id', $current->id)->update([
                'customer_name' => $request->input('customer_name') ?: $current->customer_name,
                'points_balance' => ((int)$current->points_balance) + $pointsEarned - (int)($context['points_used'] ?? 0),
                'points_lifetime' => ((int)$current->points_lifetime) + $pointsEarned,
                'updated_at' => now(),
            ]);
        } else {
            DB::table('customer_loyalty_accounts')->insert([
                'customer_document' => $doc,
                'customer_name' => $request->input('customer_name'),
                'level' => $context['loyalty_level'] ?? 'base',
                'points_balance' => $pointsEarned,
                'points_lifetime' => $pointsEarned,
                'status' => 'activo',
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        }
    }

    private function syncCustomerRepository(Request $request, $saleId, $total)
    {
        if (! Schema::hasTable('customers')) {
            return null;
        }

        $name = trim((string) $request->input('customer_name'));
        $document = preg_replace('/\D+/', '', (string) $request->input('customer_document'));
        $normalizedName = mb_strtolower($name);
        $genericNames = ['cliente', 'cliente varios', 'cliente mostrador', 'consumidor final', 'mostrador'];

        if ($name === '' || in_array($normalizedName, $genericNames, true)) {
            return null;
        }

        $companyId = app()->has('tenant') ? (int) app('tenant')->id : null;
        $documentType = $this->inferCustomerDocumentType($document);
        $customerId = (int) $request->input('customer_id', 0);
        $existing = null;

        if ($customerId > 0) {
            $existing = DB::table('customers')->where('id', $customerId)->first();
        }

        if (! $existing) {
            $query = DB::table('customers')->where('customer_name', $name);
            if ($companyId) {
                $query->where(function ($q) use ($companyId) {
                    $q->where('company_id', $companyId)->orWhereNull('company_id');
                });
            }
            if ($document !== '') {
                $query->where('customer_document', $document);
            }
            $existing = $query->first();
        }

        $baseData = [
            'company_id' => $companyId,
            'document_type' => $documentType,
            'customer_document' => $document !== '' ? $document : null,
            'customer_name' => $name,
            'email' => $request->input('customer_email'),
            'phone' => $request->input('customer_phone'),
            'address' => $request->input('customer_address'),
            'notes' => $request->input('customer_notes'),
            'source' => 'pos',
            'status' => 'activo',
            'last_sale_id' => $saleId,
            'last_sale_at' => now(),
            'updated_at' => now(),
        ];

        if ($existing) {
            $baseData['sales_count'] = ((int) ($existing->sales_count ?? 0)) + 1;
            $baseData['total_spent'] = ((float) ($existing->total_spent ?? 0)) + (float) $total;
            // Vender NO debe vaciar la ficha del cliente: el POS casi nunca
            // reenvía celular, correo, dirección ni notas, así que escribirlos
            // tal cual llegaban (null) borraba datos ya registrados — y con el
            // celular perdido se caía el envío de la tarjeta de puntos por
            // WhatsApp. Solo se actualiza el dato que viene CON contenido.
            foreach (['email', 'phone', 'address', 'notes'] as $opcional) {
                $valor = $baseData[$opcional] ?? null;
                if ($valor === null || trim((string) $valor) === '') {
                    unset($baseData[$opcional]);
                }
            }
            DB::table('customers')->where('id', $existing->id)->update($baseData);
            $customerId = (int) $existing->id;
        } else {
            $baseData['sales_count'] = 1;
            $baseData['total_spent'] = (float) $total;
            $baseData['created_at'] = now();
            $customerId = DB::table('customers')->insertGetId($baseData);
        }

        if (Schema::hasColumn('sales', 'customer_id')) {
            DB::table('sales')->where('id', $saleId)->update([
                'customer_id' => $customerId,
                'updated_at' => now(),
            ]);
        }

        return DB::table('customers')->where('id', $customerId)->first();
    }

    private function inferCustomerDocumentType(?string $document)
    {
        $digits = preg_replace('/\D+/', '', (string) $document);
        if (strlen($digits) === 11) {
            return 'ruc';
        }
        if (strlen($digits) >= 8) {
            return 'dni';
        }
        if ($digits !== '') {
            return 'doc';
        }
        return null;
    }

    private function updateCashSession($cashId, $payments, $total) { $cash=DB::table('cash_sessions')->where('id',$cashId)->first(); if(!$cash) return; $data=['total_sales'=>((float)$cash->total_sales)+$total,'updated_at'=>now()]; foreach($payments as $p){ $method=strtolower($p['method'] ?? 'efectivo'); $amount=(float)($p['amount'] ?? 0); if(in_array($method,['card','tarjeta','visa','mastercard','niubiz','izipay'])) $method='tarjeta'; if(in_array($method,['transfer','transferencia','deposito'])) $method='transferencia'; $col=['efectivo'=>'expected_cash','yape'=>'expected_yape','plin'=>'expected_plin','tarjeta'=>'expected_card','transferencia'=>'expected_transfer'][$method] ?? null; if($col && Schema::hasColumn('cash_sessions',$col)) $data[$col]=((float)($data[$col] ?? $cash->{$col} ?? 0))+$amount; } DB::table('cash_sessions')->where('id',$cashId)->update($data); }
    private function movement(Request $r,$type,$productId,$lotId,$lot,$qty,$cost,$price,$sourceType,$sourceId,$notes) { if(!Schema::hasTable('inventory_movements')) return; DB::table('inventory_movements')->insert(['product_id'=>$productId,'product_lot_id'=>$lotId,'lot'=>$lot,'type'=>$type,'qty'=>$qty,'unit_cost'=>$cost,'unit_price'=>$price,'source_type'=>$sourceType,'source_id'=>$sourceId,'user_id'=>$this->userId($r),'notes'=>$notes,'created_at'=>now(),'updated_at'=>now()]); }
    private function saleWithItems($id) {
        $s = DB::table('sales')->where('id', $id)->first();
        if ($s) {
            $s->items = DB::table('sale_items')->where('sale_id', $id)->get();
            // URL pública tokenizada del comprobante: el ticket impreso la usa
            // para el QR directo (sin pasar por la búsqueda pública). Se
            // calcula aquí porque solo el backend tiene la llave para firmar
            // el token — el navegador nunca puede generarlo por su cuenta
            // (17/08/2026, pedido del cliente: el QR debe llevar directo al
            // documento, no a la búsqueda).
            try {
                $doc = app(\App\Services\SunatGreenletService::class)->getDocument('pos_sale', $id);
                if ($doc) $s->public_url = $doc['public_url'] ?? null;
            } catch (\Throwable $e) {
                // Decorativo: si falla, la venta se sigue creando igual y el
                // ticket cae al QR de búsqueda (fallback ya existente en el
                // frontend).
            }
        }
        return $s;
    }
    private function audit(Request $r,$entity,$id,$event,$payload=[]) { if(!Schema::hasTable('sale_audit_events')) return; DB::table('sale_audit_events')->insert(['entity_type'=>$entity,'entity_id'=>$id,'event'=>$event,'user_id'=>$this->userId($r),'user_name'=>$r->user()?($r->user()->name ?? null):null,'ip_address'=>$r->ip(),'user_agent'=>substr((string)$r->userAgent(),0,500),'payload_json'=>json_encode($payload),'created_at'=>now(),'updated_at'=>now()]); }
    private function userId(Request $r) { return $r->user()?($r->user()->id ?? null):null; }
}
