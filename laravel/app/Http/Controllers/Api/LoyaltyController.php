<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\GlobalSetting;
use App\Support\LoyaltyCard;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Validator;

/**
 * LoyaltyController — Programa de Puntos con tarjeta digital (plan MICRO).
 *
 * Contrato:
 *   GET  /loyalty/balance/{customerId} → saldo real del cliente
 *        { customer, points, earned, redeemed, total_spent, sales_count,
 *          reward_available, rewards_available, next_reward:{points_needed,discount},
 *          config, recent_redemptions }
 *   POST /loyalty/redeem               → registra un canje (valida saldo)
 *        body { customer_id, points?, discount_amount?, sale_id?, notes? }
 *   GET  /loyalty/wa-link/{customerId} → { url, phone, message, points }
 *        enlace wa.me con la tarjeta precargada (requiere celular del cliente)
 *   GET  /loyalty/config               → regla vigente + defaults de fábrica
 *   PUT  /loyalty/config               → la botica define SU regla (solo admin)
 *        body { sol_per_point, reward_points, reward_discount, enabled }
 *   GET  /loyalty/customers?search=&limit=50 → tablero de clientes con puntos
 *        { items:[…], summary:{…}, config:{…} } — 3 consultas agregadas, nunca
 *        una por cliente.
 *
 * Los puntos se CALCULAN de las ventas no anuladas (no hay tabla de
 * acumulación ni hooks en SaleController); solo el canje se persiste en
 * loyalty_redemptions. Regla y builder del mensaje: App\Support\LoyaltyCard.
 */
class LoyaltyController extends Controller
{
    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    private function userId(Request $r)   { return $r->user() ? ($r->user()->id ?? null) : null; }
    private function userName(Request $r) { return $r->user() ? ($r->user()->name ?? 'Usuario') : 'Usuario'; }

    /** Cliente del tenant (o null). */
    private function customer($tid, $customerId)
    {
        if (! Schema::hasTable('customers')) return null;
        return DB::table('customers')
            ->where('company_id', $tid)
            ->where('id', (int) $customerId)
            ->first();
    }

    private function recentRedemptions($tid, $customerId, $limit = 5)
    {
        if (! Schema::hasTable('loyalty_redemptions')) return [];
        return DB::table('loyalty_redemptions')
            ->where('company_id', $tid)
            ->where('customer_id', (int) $customerId)
            ->orderByDesc('id')
            ->limit($limit)
            ->get(['id', 'points', 'discount_amount', 'sale_id', 'user_name', 'notes', 'created_at']);
    }

    /** GET /loyalty/balance/{customerId} — estado de la tarjeta del cliente. */
    public function balance(Request $request, $customerId)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        $customer = $this->customer($tid, $customerId);
        if (! $customer) return response()->json(['message' => 'Cliente no encontrado.'], 404);

        $cfg = LoyaltyCard::config($tid);
        $bal = LoyaltyCard::balance($tid, (int) $customerId, $cfg);

        return response()->json(array_merge($bal, [
            'customer' => [
                'id'    => (int) $customer->id,
                'name'  => $customer->customer_name ?? null,
                'phone' => $customer->phone ?? null,
            ],
            'config'             => $cfg,
            'recent_redemptions' => $this->recentRedemptions($tid, $customerId),
        ]));
    }

    /**
     * POST /loyalty/redeem — el cliente usa su descuento.
     * body: customer_id (req), points (opc, default = umbral configurado),
     *       discount_amount (opc, default proporcional), sale_id (opc), notes (opc).
     * Valida saldo real y que el descuento no exceda lo que valen los puntos.
     */
    public function redeem(Request $request)
    {
        if (! Schema::hasTable('loyalty_redemptions')) {
            return response()->json(['message' => 'El programa de puntos no está habilitado en esta instancia (falta la migración).'], 503);
        }
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        $customerId = (int) $request->input('customer_id', 0);
        if ($customerId <= 0) return response()->json(['message' => 'Falta customer_id.'], 422);

        $cfg = LoyaltyCard::config($tid);
        // Programa apagado por la botica: se conserva el histórico de puntos,
        // pero no se admiten canjes nuevos. Sin esto, apagarlo desde Ofertas
        // era solo decorativo y el POS seguía descontando.
        if (array_key_exists('enabled', $cfg) && ! $cfg['enabled']) {
            return response()->json([
                'message' => 'El programa de puntos está desactivado. Actívalo en Ofertas → Programa de puntos para volver a canjear.',
                'code'    => 'loyalty_disabled',
            ], 422);
        }
        $rewardPoints = max(1, (int) $cfg['reward_points']);

        $points = $request->filled('points') ? (int) $request->input('points') : $rewardPoints;
        if ($points <= 0) return response()->json(['message' => 'Los puntos a canjear deben ser mayores a cero.'], 422);
        if ($points < $rewardPoints) {
            return response()->json(['message' => "El canje mínimo es de {$rewardPoints} puntos."], 422);
        }

        // Tope honesto: el descuento no puede valer más que los puntos canjeados.
        $maxDiscount = round(intdiv($points, $rewardPoints) * (float) $cfg['reward_discount'], 2);
        $discount = $request->filled('discount_amount')
            ? round((float) $request->input('discount_amount'), 2)
            : $maxDiscount;
        if ($discount <= 0) return response()->json(['message' => 'El descuento debe ser mayor a cero.'], 422);
        if ($discount > $maxDiscount) {
            return response()->json(['message' => "Con {$points} puntos el descuento máximo es " . LoyaltyCard::soles($maxDiscount) . '.'], 422);
        }

        $saleId = $request->filled('sale_id') ? (int) $request->input('sale_id') : null;
        if ($saleId && Schema::hasTable('sales')) {
            $sale = DB::table('sales')->where('company_id', $tid)->where('id', $saleId)->first();
            if (! $sale) return response()->json(['message' => 'La venta enlazada no existe en esta empresa.'], 422);
        }

        return DB::transaction(function () use ($request, $tid, $customerId, $cfg, $points, $discount, $saleId) {
            // Lock del cliente: serializa canjes concurrentes del mismo cliente.
            $customer = DB::table('customers')
                ->where('company_id', $tid)->where('id', $customerId)
                ->lockForUpdate()->first();
            if (! $customer) return response()->json(['message' => 'Cliente no encontrado.'], 404);

            $bal = LoyaltyCard::balance($tid, $customerId, $cfg);
            if ($points > $bal['points']) {
                return response()->json([
                    'message' => "Saldo insuficiente: el cliente tiene {$bal['points']} puntos y el canje pide {$points}.",
                    'points'  => $bal['points'],
                ], 422);
            }

            $id = DB::table('loyalty_redemptions')->insertGetId([
                'company_id'      => $tid,
                'customer_id'     => $customerId,
                'points'          => $points,
                'discount_amount' => $discount,
                'sale_id'         => $saleId,
                'user_id'         => $this->userId($request),
                'user_name'       => $this->userName($request),
                'notes'           => trim((string) $request->input('notes', '')) ?: null,
                'created_at'      => now(),
                'updated_at'      => now(),
            ]);

            $after = LoyaltyCard::balance($tid, $customerId, $cfg);
            return response()->json([
                'redemption' => DB::table('loyalty_redemptions')->where('id', $id)->first(),
                'points'     => $after['points'],
                'earned'     => $after['earned'],
                'redeemed'   => $after['redeemed'],
            ], 201);
        });
    }

    /**
     * GET /loyalty/wa-link/{customerId} — tarjeta digital por WhatsApp.
     * No hay API de WhatsApp Business en el sistema: se devuelve un enlace
     * wa.me con el mensaje precargado (patrón ReceivablesController) para que
     * el cajero lo envíe en un tap desde el teléfono/WhatsApp Web de la botica.
     */
    public function waLink(Request $request, $customerId)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        $customer = $this->customer($tid, $customerId);
        if (! $customer) return response()->json(['message' => 'Cliente no encontrado.'], 404);

        $phone = LoyaltyCard::waPhone($customer->phone ?? null);
        if (! $phone) {
            return response()->json([
                'message' => 'El cliente no tiene un celular válido registrado. Agrégalo en su ficha para enviarle su tarjeta por WhatsApp.',
                'code'    => 'customer_without_phone',
            ], 422);
        }

        $tenant = app()->bound('tenant') ? app('tenant') : null;
        $store  = trim((string) ($tenant->nombre_comercial ?? '')) ?: trim((string) ($tenant->razon_social ?? '')) ?: 'tu botica';

        $cfg = LoyaltyCard::config($tid);
        $bal = LoyaltyCard::balance($tid, (int) $customerId, $cfg);
        $message = LoyaltyCard::waMessage((string) ($customer->customer_name ?? ''), $store, $bal, $cfg);

        return response()->json([
            'url'     => LoyaltyCard::waLink($phone, $message),
            'phone'   => $phone,
            'message' => $message,
            'points'  => $bal['points'],
        ]);
    }

    // ── Configuración del programa (cada botica define SU regla) ────────────

    /** Respuesta común de config: regla vigente + defaults de fábrica. */
    private function configResponse($tid)
    {
        return response()->json(array_merge(
            LoyaltyCard::configPayload($tid),
            ['defaults' => LoyaltyCard::defaults()]
        ));
    }

    /** GET /loyalty/config — regla vigente de la empresa activa. */
    public function showConfig(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        return $this->configResponse($tid);
    }

    /**
     * PUT /loyalty/config — la botica guarda SU regla (solo admin).
     *
     * Persiste POR EMPRESA en system_settings con las claves que ya lee
     * LoyaltyCard (loyalty.c{companyId}.*); las claves globales (loyalty.*)
     * NO se tocan, son el fallback de plataforma. GlobalSetting es a propósito
     * sin caché (lee la fila indexada), así que no hay nada que invalidar: el
     * siguiente request ya ve el valor nuevo — incluido redeem, que valida
     * contra la config vigente en cada canje.
     */
    public function updateConfig(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        // Validator manual (no $request->validate): así el 422 sale SIEMPRE en
        // JSON y con el mensaje en español al frente, aunque el cliente no
        // mande Accept: application/json (si no, Laravel redirige con 302).
        $v = Validator::make($request->all(), [
            'sol_per_point'   => 'required|numeric|min:0.01|max:' . (int) LoyaltyCard::MAX_SOL_PER_POINT,
            'reward_points'   => 'required|integer|min:1|max:' . LoyaltyCard::MAX_REWARD_POINTS,
            'reward_discount' => 'required|numeric|min:0.01|max:' . (int) LoyaltyCard::MAX_REWARD_DISCOUNT,
            'enabled'         => 'nullable|boolean',
        ], [
            'sol_per_point.required'   => 'Indica cuántos soles de compra valen 1 punto.',
            'sol_per_point.numeric'    => 'Los soles por punto deben ser un número.',
            'sol_per_point.min'        => 'Los soles por punto deben ser mayores a 0.',
            'sol_per_point.max'        => 'Los soles por punto no pueden superar S/ ' . (int) LoyaltyCard::MAX_SOL_PER_POINT . '.',
            'reward_points.required'   => 'Indica cuántos puntos se necesitan para el premio.',
            'reward_points.integer'    => 'Los puntos del premio deben ser un número entero.',
            'reward_points.min'        => 'Los puntos del premio deben ser al menos 1.',
            'reward_points.max'        => 'Los puntos del premio no pueden superar ' . LoyaltyCard::MAX_REWARD_POINTS . '.',
            'reward_discount.required' => 'Indica el descuento del premio en soles.',
            'reward_discount.numeric'  => 'El descuento debe ser un número.',
            'reward_discount.min'      => 'El descuento debe ser mayor a 0.',
            'reward_discount.max'      => 'El descuento no puede superar S/ ' . (int) LoyaltyCard::MAX_REWARD_DISCOUNT . '.',
            'enabled.boolean'          => 'El estado del programa debe ser verdadero o falso.',
        ]);

        if ($v->fails()) {
            return response()->json([
                'message' => $v->errors()->first(),
                'errors'  => $v->errors()->toArray(),
            ], 422);
        }
        $data = $v->validated();

        $solPerPoint   = round((float) $data['sol_per_point'], 2);
        $rewardPoints  = (int) $data['reward_points'];
        $rewardDiscount = round((float) $data['reward_discount'], 2);

        // Regla de negocio: el premio no puede costar más que la compra que lo
        // genera. Con 25 puntos a S/ 10 el cliente gastó S/ 250: regalar más
        // que eso es perder dinero en cada canje.
        $compraNecesaria = round($rewardPoints * $solPerPoint, 2);
        if ($rewardDiscount > $compraNecesaria) {
            return response()->json([
                'message' => $rewardPoints . ' puntos equivalen a ' . LoyaltyCard::soles($compraNecesaria)
                    . ' de compra; un descuento de ' . LoyaltyCard::soles($rewardDiscount)
                    . ' haría perder dinero en cada canje. Baja el descuento o sube los puntos requeridos.',
                'errors'  => ['reward_discount' => [
                    'El descuento no puede superar ' . LoyaltyCard::soles($compraNecesaria)
                    . ', que es lo que el cliente gastó para ganar el premio.',
                ]],
            ], 422);
        }

        $current = LoyaltyCard::config($tid);
        $enabled = $request->exists('enabled')
            ? filter_var($request->input('enabled'), FILTER_VALIDATE_BOOLEAN)
            : (bool) $current['enabled'];

        GlobalSetting::set(LoyaltyCard::settingKey($tid, 'sol_per_point'), $this->numStr($solPerPoint));
        GlobalSetting::set(LoyaltyCard::settingKey($tid, 'reward_points'), (string) $rewardPoints);
        GlobalSetting::set(LoyaltyCard::settingKey($tid, 'reward_discount'), $this->numStr($rewardDiscount));
        GlobalSetting::set(LoyaltyCard::settingKey($tid, 'enabled'), $enabled ? '1' : '0');

        return $this->configResponse($tid);
    }

    /** «5», «7.5» — sin ceros de relleno, para que vuelva a leerse numérico. */
    private function numStr(float $v): string
    {
        return rtrim(rtrim(number_format($v, 2, '.', ''), '0'), '.') ?: '0';
    }

    // ── Tablero de clientes con puntos ──────────────────────────────────────

    /**
     * GET /loyalty/customers?search=&limit=50
     *
     * Clientes de la empresa con al menos 1 punto o algún canje, ordenados por
     * puntos desc. EFICIENCIA: 3 consultas fijas (ventas agregadas por cliente,
     * canjes agregados por cliente, y las fichas de los clientes que califican)
     * — nunca una consulta por cliente. Los puntos se calculan en PHP con
     * LoyaltyCard::card(), la MISMA fórmula que usa balance().
     */
    public function customers(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) return response()->json(['message' => 'Tenant no resuelto.'], 422);

        $cfg     = LoyaltyCard::config($tid);
        $cfgOut  = LoyaltyCard::configPayload($tid, $cfg);
        $empty   = [
            'items'   => [],
            'summary' => ['customers_with_points' => 0, 'with_reward' => 0, 'points_outstanding' => 0],
            'config'  => $cfgOut,
        ];

        if (! Schema::hasTable('customers')) {
            return response()->json($empty);
        }

        $limit  = (int) $request->input('limit', 50);
        if ($limit <= 0) $limit = 50;
        $limit  = min(200, $limit);
        $search = trim((string) $request->input('search', ''));

        // (1) Ventas no anuladas agregadas por cliente.
        $sales = [];
        if (Schema::hasTable('sales') && Schema::hasColumn('sales', 'customer_id')) {
            $q = DB::table('sales')
                ->selectRaw('customer_id, COALESCE(SUM(total),0) AS spent, COUNT(*) AS n, MAX(created_at) AS last_sale_at')
                ->where('company_id', $tid)
                ->whereNotNull('customer_id')
                ->groupBy('customer_id');
            if (Schema::hasColumn('sales', 'status')) {
                $q->whereRaw(LoyaltyCard::notVoidSql());
            }
            foreach ($q->get() as $row) {
                $sales[(int) $row->customer_id] = $row;
            }
        }

        // (2) Canjes agregados por cliente.
        $redemptions = [];
        if (Schema::hasTable('loyalty_redemptions')) {
            $rows = DB::table('loyalty_redemptions')
                ->selectRaw('customer_id, COALESCE(SUM(points),0) AS points, COUNT(*) AS n')
                ->where('company_id', $tid)
                ->groupBy('customer_id')
                ->get();
            foreach ($rows as $row) {
                $redemptions[(int) $row->customer_id] = $row;
            }
        }

        // Tarjeta de cada candidato + resumen de TODA la empresa (el resumen no
        // depende de search ni de limit: es el estado del programa).
        $cards = [];
        $summary = ['customers_with_points' => 0, 'with_reward' => 0, 'points_outstanding' => 0];
        foreach (array_unique(array_merge(array_keys($sales), array_keys($redemptions))) as $cid) {
            $spent     = (float) ($sales[$cid]->spent ?? 0);
            $salesCnt  = (int) ($sales[$cid]->n ?? 0);
            $redeemed  = (int) ($redemptions[$cid]->points ?? 0);
            $card      = LoyaltyCard::card($spent, $redeemed, $salesCnt, $cfg);

            if ($card['points'] < 1 && $redeemed < 1) {
                continue; // sin puntos ni historial de canje: no entra al tablero
            }
            $card['last_sale_at'] = $sales[$cid]->last_sale_at ?? null;
            $cards[$cid] = $card;

            if ($card['points'] > 0) $summary['customers_with_points']++;
            if ($card['reward_available']) $summary['with_reward']++;
            $summary['points_outstanding'] += $card['points'];
        }

        if (! $cards) {
            return response()->json(array_merge($empty, ['config' => $cfgOut]));
        }

        // (3) Fichas de los clientes que califican (+ filtro de búsqueda).
        $cols = ['id', 'customer_name', 'customer_document', 'phone'];
        if (Schema::hasColumn('customers', 'last_sale_at')) {
            $cols[] = 'last_sale_at';
        }
        $q = DB::table('customers')
            ->where('company_id', $tid)
            ->whereIn('id', array_keys($cards));
        if ($search !== '') {
            $like = '%' . mb_strtolower($search) . '%';
            $q->where(function ($w) use ($like) {
                $w->whereRaw('lower(customer_name) LIKE ?', [$like])
                  ->orWhereRaw('lower(COALESCE(customer_document, \'\')) LIKE ?', [$like]);
            });
        }
        $rows = $q->get($cols);

        $items = [];
        foreach ($rows as $row) {
            $card = $cards[(int) $row->id] ?? null;
            if (! $card) continue;

            $last = $card['last_sale_at'] ?? ($row->last_sale_at ?? null);
            $items[] = [
                'id'                => (int) $row->id,
                'name'              => $row->customer_name ?? null,
                'document'          => $row->customer_document ?? null,
                'phone'             => $row->phone ?? null,
                'points'            => $card['points'],
                'earned'            => $card['earned'],
                'redeemed'          => $card['redeemed'],
                'total_spent'       => $card['total_spent'],
                'sales_count'       => $card['sales_count'],
                'reward_available'  => $card['reward_available'],
                'rewards_available' => $card['rewards_available'],
                'next_reward'       => $card['next_reward'],
                'last_sale_at'      => $last ? substr((string) $last, 0, 10) : null,
            ];
        }

        usort($items, function ($a, $b) {
            if ($a['points'] === $b['points']) {
                return $b['total_spent'] <=> $a['total_spent'];
            }
            return $b['points'] <=> $a['points'];
        });

        return response()->json([
            'items'   => array_slice($items, 0, $limit),
            'summary' => $summary,
            'config'  => $cfgOut,
        ]);
    }
}
