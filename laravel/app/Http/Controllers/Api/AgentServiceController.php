<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Servicios de agente (recargas Yape/celular, retiros, cobros) — vertical market.
 *
 * Modelo contable: el PRINCIPAL es un pase de dinero (movimiento de caja,
 * jamás venta ni ingreso); la COMISIÓN es el único ingreso real y se emite
 * como comprobante REAL (Nota de Venta por defecto, Boleta si el servicio lo
 * configura o el cajero la eleva) reutilizando el flujo normal de ventas
 * (series, caja, ticket, SUNAT). Todo tenant-scoped por company_id.
 */
class AgentServiceController extends Controller
{
    private function tenantId(): int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return (int) ($t->id ?? 0) ?: abort(403, 'Tenant no resuelto.');
    }

    /* ─── GET /agent/services ───────────────────────────────────────────── */
    public function services()
    {
        return response()->json(
            DB::table('agent_services')->where('company_id', $this->tenantId())
                ->orderBy('name')->get()
        );
    }

    /* ─── POST /agent/services  (crear o actualizar por id) ────────────── */
    public function saveService(Request $request)
    {
        $tid = $this->tenantId();
        $data = [
            'name'             => trim((string) $request->input('name')),
            'operation'        => in_array($request->input('operation'), ['cash_in', 'cash_out']) ? $request->input('operation') : 'cash_in',
            'commission_type'  => in_array($request->input('commission_type'), ['fijo', 'porcentaje']) ? $request->input('commission_type') : 'fijo',
            'commission_value' => max(0, (float) $request->input('commission_value', 0)),
            'doc_type'         => in_array($request->input('doc_type'), ['nota_venta', 'boleta']) ? $request->input('doc_type') : 'nota_venta',
            'allow_doc_override' => $request->boolean('allow_doc_override', true),
            'active'           => $request->boolean('active', true),
            'updated_at'       => now(),
        ];
        if ($data['name'] === '') return response()->json(['message' => 'Nombre requerido.'], 422);

        $id = $request->input('id');
        if ($id) {
            $updated = DB::table('agent_services')->where('company_id', $tid)->where('id', $id)->update($data);
            if (! $updated) return response()->json(['message' => 'Servicio no encontrado.'], 404);
        } else {
            $id = DB::table('agent_services')->insertGetId($data + ['company_id' => $tid, 'created_at' => now()]);
        }
        return response()->json(DB::table('agent_services')->where('id', $id)->first());
    }

    /* ─── POST /agent/transactions ──────────────────────────────────────── */
    public function transact(Request $request)
    {
        $tid = $this->tenantId();
        $service = DB::table('agent_services')->where('company_id', $tid)
            ->where('id', (int) $request->input('service_id'))->where('active', true)->first();
        if (! $service) return response()->json(['message' => 'Servicio no encontrado o inactivo.'], 404);

        $amount = round((float) $request->input('amount', 0), 2);
        if ($amount <= 0) return response()->json(['message' => 'El monto debe ser mayor a cero.'], 422);

        // La comisión se pacta con el cliente en el momento, así que el cajero
        // puede editarla al registrar; el valor del servicio queda solo como
        // sugerencia inicial. Siempre en SOLES (monto fijo). Se mantiene el
        // cálculo por porcentaje como respaldo para servicios antiguos que
        // todavía estén configurados así (instancias market).
        if ($request->has('commission') && $request->input('commission') !== null && $request->input('commission') !== '') {
            $commission = round(max(0, (float) $request->input('commission')), 2);
        } else {
            $commission = $service->commission_type === 'porcentaje'
                ? round($amount * ((float) $service->commission_value) / 100, 2)
                : round((float) $service->commission_value, 2);
        }

        // Documento: el del servicio; el cajero puede elevarlo si está permitido.
        $docType = $service->doc_type;
        if ($request->filled('doc_type') && $service->allow_doc_override
            && in_array($request->input('doc_type'), ['nota_venta', 'boleta'])) {
            $docType = $request->input('doc_type');
        }

        $session = DB::table('cash_sessions')->where('company_id', $tid)
            ->where('status', 'open')->where('id', (int) $request->input('cash_session_id'))->first();
        if (! $session) return response()->json(['message' => 'Abre caja antes de registrar servicios.'], 422);

        // El pase de dinero pertenece a la CAJA CHICA: sus movimientos se
        // registran SIEMPRE (son su arqueo). El flag por empresa
        // (companies.config_json.agentServicesCaja) decide solo si además
        // mueve el efectivo/Yape ESPERADO de la caja principal — es decir,
        // si el negocio usa el mismo cajón físico para ambas cosas.
        // Ausente = true (comportamiento histórico de market, intacto).
        // La comisión no entra acá: va por el flujo normal de venta (paso 2),
        // así que cuenta en Caja y se ve también en Caja chica.
        $tenant = app()->bound('tenant') ? app('tenant') : null;
        $rawCfg = $tenant->config_json ?? null;
        $cfg = is_array($rawCfg) ? $rawCfg : (is_string($rawCfg) ? (json_decode($rawCfg, true) ?: []) : []);
        $cajaIntegra = array_key_exists('agentServicesCaja', $cfg) ? (bool) $cfg['agentServicesCaja'] : true;

        return DB::transaction(function () use ($request, $tid, $service, $session, $amount, $commission, $docType, $cajaIntegra) {
            // 1) PRINCIPAL — pase de dinero de la caja chica.
            //    Recarga Yape / Efectivo Yape SON el swap efectivo↔Yape por
            //    definición (es lo que el servicio hace), así que ahí el
            //    método de cada pata es fijo. Recarga Celular es distinto:
            //    el cliente paga por lo que prefiera (efectivo o Yape) y esa
            //    plata se va a la recarga — no hay una segunda cuenta propia
            //    que cuadrar del otro lado, así que ahí el método SÍ se
            //    elige (payment_method), en vez de asumir siempre efectivo.
            $methodCols = ['efectivo' => 'expected_cash', 'yape' => 'expected_yape'];
            $isYapeSwap = !preg_match('/celular/i', $service->name);
            $signed = $service->operation === 'cash_out' ? -$amount : $amount;
            if ($isYapeSwap) {
                $legs = [
                    ['method' => 'efectivo', 'col' => 'expected_cash', 'signed' => $signed],
                    ['method' => 'yape', 'col' => 'expected_yape', 'signed' => -$signed],
                ];
            } else {
                $payMethod = in_array($request->input('payment_method'), array_keys($methodCols))
                    ? $request->input('payment_method') : 'efectivo';
                $legs = [['method' => $payMethod, 'col' => $methodCols[$payMethod], 'signed' => $signed]];
            }
            $update = ['updated_at' => now()];
            foreach ($legs as $leg) {
                // Movimiento SIEMPRE: es lo que ve y arquea la Caja chica.
                if (Schema::hasTable('cash_movements')) {
                    DB::table('cash_movements')->insert([
                        'cash_session_id' => $session->id,
                        'code'            => 'AGT-' . date('Ymd-His') . '-' . rand(100, 999),
                        'type'            => $leg['signed'] < 0 ? 'servicio_egreso' : 'servicio_ingreso',
                        'method'          => $leg['method'],
                        'amount'          => $leg['signed'],
                        'reason'          => $service->name . ($request->input('reference') ? ' · ' . $request->input('reference') : ''),
                        'reference'       => $request->input('reference'),
                        'user_id'         => $request->user()->id ?? null,
                        'user_name'       => $request->user()->name ?? null,
                        'approval_status' => 'none',
                        'payload_json'    => json_encode(['agent_service_id' => $service->id, 'principal' => $amount]),
                        'created_at'      => now(),
                        'updated_at'      => now(),
                    ]);
                }
                // El esperado de la caja principal solo si comparten cajón.
                if ($cajaIntegra && Schema::hasColumn('cash_sessions', $leg['col'])) {
                    $update[$leg['col']] = (float) $session->{$leg['col']} + $leg['signed'];
                }
            }
            DB::table('cash_sessions')->where('id', $session->id)->update($update);

            // 2) COMISIÓN — comprobante real por el flujo normal de ventas
            //    (producto servicio: sin lotes ni stock).
            $saleId = null;
            if ($commission > 0) {
                $serviceProduct = DB::table('products')->where('company_id', $tid)
                    ->where('is_service', true)->where('name', 'like', 'Comisión%')
                    ->orderBy('id')->first();
                if (! $serviceProduct) {
                    throw new \RuntimeException('Falta el producto de servicio "Comisión de agente" (corre MarketAgentServicesSeeder).');
                }
                $saleRequest = Request::create('/api/sales', 'POST', [
                    // El flujo de ventas usa 'nota' (Nota de Venta) o 'boleta'.
                    'document_type'   => $docType === 'boleta' ? 'boleta' : 'nota',
                    'cash_session_id' => $session->id,
                    'customer_name'   => $request->input('customer_name', 'Cliente varios'),
                    'customer_document' => $request->input('customer_document'),
                    'items'           => [[
                        'product_id'   => $serviceProduct->id,
                        'qty'          => 1,
                        'unit_price'   => $commission,
                        // El ticket/reporte muestra el servicio, el principal
                        // como REFERENCIA y la referencia del cliente; el monto
                        // facturado sigue siendo solo la comisión.
                        'product_name' => sprintf(
                            'Comisión %s (principal S/ %s%s)',
                            $service->name,
                            number_format($amount, 2),
                            $request->filled('reference') ? ' · ref ' . $request->input('reference') : ''
                        ),
                    ]],
                    'payments'        => [['method' => 'efectivo', 'amount' => $commission]],
                ]);
                $saleRequest->setUserResolver(fn () => $request->user());
                // app()->call resuelve por el contenedor los parámetros extra
                // de store() (p.ej. PromotionEngine) además del request.
                $saleResponse = app()->call([app(SaleController::class), 'store'], ['request' => $saleRequest]);
                $salePayload = $saleResponse->getData(true);
                if (($saleResponse->getStatusCode() ?? 500) >= 300) {
                    throw new \RuntimeException('No se pudo emitir el comprobante de la comisión: ' . json_encode($salePayload));
                }
                $saleId = $salePayload['id'] ?? null;
            }

            // 3) Registro del servicio (reportería de agente).
            $txId = DB::table('agent_transactions')->insertGetId([
                'company_id'       => $tid,
                'agent_service_id' => $service->id,
                'cash_session_id'  => $session->id,
                'sale_id'          => $saleId,
                'user_id'          => $request->user()->id ?? null,
                'amount'           => $amount,
                'commission'       => $commission,
                'doc_type'         => $docType,
                'reference'        => $request->input('reference'),
                'created_at'       => now(),
                'updated_at'       => now(),
            ]);

            return response()->json([
                'id'            => $txId,
                'service'       => $service->name,
                'amount'        => $amount,
                'commission'    => $commission,
                'doc_type'      => $docType,
                'sale_id'       => $saleId,
                // Número del comprobante (serie NV) para imprimirlo al toque.
                'sale_number'   => $saleId ? DB::table('sales')->where('id', $saleId)->value('number') : null,
                'caja_integra'  => $cajaIntegra,
            ], 201);
        });
    }

    /* Filtra por módulo: 'yape' (Recarga/Efectivo Yape) o 'celular' (recargas
       por operador) — los dos accesos separados comparten el mismo backend. */
    private function applyServiceType($q, Request $request): void
    {
        if ($request->query('type') === 'celular') {
            $q->where('s.name', 'like', '%elular%');
        } elseif ($request->query('type') === 'yape') {
            $q->where('s.name', 'not like', '%elular%');
        }
    }

    /* ─── GET /agent/transactions?date_from=&date_to=&type=&cash_session_id= ── */
    public function transactions(Request $request)
    {
        $q = DB::table('agent_transactions as t')
            ->join('agent_services as s', 's.id', '=', 't.agent_service_id')
            ->leftJoin('sales as sa', 'sa.id', '=', 't.sale_id')
            ->where('t.company_id', $this->tenantId())
            ->select('t.*', 's.name as service_name', 's.operation', 'sa.number as sale_number');
        if ($request->filled('date_from')) $q->whereDate('t.created_at', '>=', $request->query('date_from'));
        if ($request->filled('date_to'))   $q->whereDate('t.created_at', '<=', $request->query('date_to'));
        if ($request->filled('cash_session_id')) $q->where('t.cash_session_id', (int) $request->query('cash_session_id'));
        $this->applyServiceType($q, $request);
        $rows = $q->orderByDesc('t.id')->limit(200)->get();
        return response()->json([
            'rows'   => $rows,
            'totals' => [
                'count'      => $rows->count(),
                'principal'  => (float) $rows->sum('amount'),
                'commission' => (float) $rows->sum('commission'),
            ],
        ]);
    }

    /* ─── GET /agent/transactions/export?date_from=&date_to= ────────────── */
    public function transactionsExport(Request $request)
    {
        $tid = $this->tenantId();
        $q = DB::table('agent_transactions as t')
            ->join('agent_services as s', 's.id', '=', 't.agent_service_id')
            ->where('t.company_id', $tid)
            ->select('t.*', 's.name as service_name', 's.operation');
        if ($request->filled('date_from')) $q->whereDate('t.created_at', '>=', $request->query('date_from'));
        if ($request->filled('date_to'))   $q->whereDate('t.created_at', '<=', $request->query('date_to'));
        $this->applyServiceType($q, $request);
        $rows = $q->orderByDesc('t.id')->limit(5000)->get();

        $from = $request->query('date_from', now()->toDateString());
        $to = $request->query('date_to', now()->toDateString());
        $filename = 'recargas_yape_' . $from . '_' . $to . '.xls';
        $headers = ['Fecha/Hora', 'Tipo', 'Referencia', 'Monto', 'Comisión'];

        $esc = fn ($v) => htmlspecialchars((string) $v, ENT_QUOTES, 'UTF-8');
        $html = '<html><head><meta charset="UTF-8"></head><body>';
        $html .= '<table border="1"><thead><tr>';
        foreach ($headers as $h) $html .= '<th>' . $esc($h) . '</th>';
        $html .= '</tr></thead><tbody>';
        foreach ($rows as $r) {
            $html .= '<tr>'
                . '<td>' . $esc($r->created_at) . '</td>'
                . '<td>' . $esc($r->service_name) . '</td>'
                . '<td>' . $esc($r->reference) . '</td>'
                . '<td>' . $esc($r->amount) . '</td>'
                . '<td>' . $esc($r->commission) . '</td>'
                . '</tr>';
        }
        $html .= '</tbody></table></body></html>';

        return response($html, 200, [
            'Content-Type' => 'application/vnd.ms-excel; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="' . $filename . '"',
            'Cache-Control' => 'max-age=0, no-cache, must-revalidate, proxy-revalidate',
        ]);
    }
}
