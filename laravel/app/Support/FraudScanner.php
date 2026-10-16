<?php

namespace App\Support;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;

/**
 * FraudScanner — deriva las alertas antifraude de lo que el sistema YA anota.
 *
 * No instrumenta ningún controlador. Lee las tablas de auditoría que llevan
 * meses escribiéndose (sale_audit_events, cash_audit_events) y las filas de
 * venta (sales, sale_items, product_lots), y de ahí saca los hechos que el
 * dueño pidió vigilar. Consecuencia práctica: este archivo se puede borrar
 * entero y el POS, la caja y la facturación siguen exactamente igual.
 *
 * Nada de esto corre dentro de una venta. El escaneo va por el cron
 * (`fraud:scan`) y, de rebote, cuando el admin abre la bandeja. Si revienta,
 * revienta el aviso — nunca el cobro.
 *
 * TENANT: ojo, ni sale_audit_events ni cash_audit_events tienen company_id
 * (es el hueco de esquema conocido de las tablas sale_*). Por eso CADA
 * consulta de acá hace join contra una tabla que sí lo tiene —sales,
 * cash_sessions, sale_credit_notes— y filtra por ahí. Nunca se lee una tabla
 * de auditoría sin ese join: sería una fuga de datos entre boticas.
 */
class FraudScanner
{
    /** Cuántas filas mira como máximo cada fuente en una pasada. */
    private const BATCH = 300;

    /**
     * Escanea una empresa y devuelve el parte de lo hecho.
     *
     * @param bool $notify si false, detecta y registra pero no manda correo
     *                     (lo usa la bandeja al abrirse: refresca sin avisar)
     */
    public static function scan(int $companyId, bool $notify = true): array
    {
        $out = ['detected' => 0, 'notified' => 0, 'seeded' => false, 'skipped' => null];

        if (! $companyId || ! Schema::hasTable('fraud_alerts')) {
            $out['skipped'] = 'sin_tabla';
            return $out;
        }

        $cfg = FraudWatch::config($companyId);

        // Apagado: no se detecta ni se registra nada. Es lo que promete la UI.
        if (! $cfg['enabled_flag']) {
            $out['skipped'] = 'apagado';
            return $out;
        }

        $cursor = FraudWatch::cursor($companyId);
        $heads  = self::heads($companyId);

        // PRIMERA PASADA: se siembra el marcador con el estado actual y NO se
        // alerta de nada histórico. Encender el módulo un lunes no puede
        // significar un correo con las 300 anulaciones del último semestre:
        // sería ruido puro y el dueño apagaría la función el mismo día.
        if ($cursor['sale_audit_id'] === 0 && $cursor['cash_audit_id'] === 0 && $cursor['sale_id'] === 0) {
            FraudWatch::saveCursor($companyId, $heads);
            $out['seeded'] = true;
            return $out;
        }

        $events = $cfg['events'];
        $th     = $cfg['thresholds'];
        $rows   = [];

        // Cada fuente va en su propio try: que una consulta falle (una tabla
        // que no existe en esta instancia, un esquema viejo) no puede tumbar
        // el resto de la vigilancia.
        foreach (['saleAuditRows', 'cashAuditRows', 'saleDerivedRows'] as $source) {
            try {
                $rows = array_merge($rows, self::$source($companyId, $cursor, $events, $th));
            } catch (\Throwable $e) {
                Log::warning("Antifraude [{$source}] c{$companyId}: " . $e->getMessage());
            }
        }

        // Registro. insertOrIgnore + índice único (company_id, source_key) es
        // lo que garantiza que un mismo hecho no alerte dos veces aunque el
        // cron y la bandeja escaneen a la vez.
        $inserted = 0;
        foreach ($rows as $r) {
            try {
                $ok = DB::table('fraud_alerts')->insertOrIgnore([
                    'company_id'  => $companyId,
                    'event'       => $r['event'],
                    'severity'    => FraudWatch::eventSeverity($r['event']),
                    'source_key'  => $r['source_key'],
                    'user_id'     => $r['user_id'] ?? null,
                    'user_name'   => isset($r['user_name']) ? mb_substr((string) $r['user_name'], 0, 120) : null,
                    'amount'      => round((float) ($r['amount'] ?? 0), 2),
                    'percent'     => isset($r['percent']) ? round((float) $r['percent'], 2) : null,
                    'entity_type' => $r['entity_type'] ?? null,
                    'entity_id'   => $r['entity_id'] ?? null,
                    'reference'   => isset($r['reference']) ? mb_substr((string) $r['reference'], 0, 80) : null,
                    'message'     => mb_substr((string) $r['message'], 0, 400),
                    'detail'      => isset($r['detail']) ? mb_substr((string) $r['detail'], 0, 400) : null,
                    'meta_json'   => isset($r['meta']) ? json_encode($r['meta']) : null,
                    'occurred_at' => $r['occurred_at'] ?? now(),
                    'notified'    => false,
                    'reviewed'    => false,
                    'created_at'  => now(),
                    'updated_at'  => now(),
                ]);
                $inserted += (int) $ok;
            } catch (\Throwable $e) {
                Log::warning("Antifraude: no se pudo registrar la alerta c{$companyId}: " . $e->getMessage());
            }
        }
        $out['detected'] = $inserted;

        // El marcador avanza aunque no se haya alertado de nada: lo ya mirado
        // no se vuelve a mirar.
        FraudWatch::saveCursor($companyId, $heads);

        if ($notify) {
            $out['notified'] = self::sendDigest($companyId, $cfg);
        }

        return $out;
    }

    /** Últimos ids de cada fuente: hasta acá se escaneó. */
    private static function heads(int $companyId): array
    {
        $max = function (string $table) {
            try {
                return Schema::hasTable($table) ? (int) DB::table($table)->max('id') : 0;
            } catch (\Throwable $e) {
                return 0;
            }
        };
        $saleMax = 0;
        try {
            if (Schema::hasTable('sales')) {
                $saleMax = (int) DB::table('sales')->where('company_id', $companyId)->max('id');
            }
        } catch (\Throwable $e) {
            $saleMax = 0;
        }

        return [
            'sale_audit_id' => $max('sale_audit_events'),
            'cash_audit_id' => $max('cash_audit_events'),
            'sale_id'       => $saleMax,
        ];
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Fuente 1 — auditoría de ventas (anulación, devolución, nota de crédito)
    // ─────────────────────────────────────────────────────────────────────────

    private static function saleAuditRows(int $companyId, array $cursor, array $events, array $th): array
    {
        if (! Schema::hasTable('sale_audit_events')) {
            return [];
        }
        $rows = [];
        $since = (int) $cursor['sale_audit_id'];

        // — Anulación y devolución: el join a sales da el tenant Y el importe.
        $wanted = [];
        if (! empty($events['anulacion'])) $wanted[] = 'cancelled';
        if (! empty($events['devolucion'])) $wanted[] = 'returned';

        if ($wanted && Schema::hasTable('sales')) {
            $q = DB::table('sale_audit_events as ae')
                ->join('sales as s', 's.id', '=', 'ae.entity_id')
                ->where('ae.entity_type', 'sale')
                ->whereIn('ae.event', $wanted)
                ->where('s.company_id', $companyId)   // ← el scope vive acá
                ->where('ae.id', '>', $since)
                ->orderBy('ae.id')
                ->limit(self::BATCH)
                ->get(['ae.id', 'ae.event', 'ae.user_id', 'ae.user_name', 'ae.created_at',
                       'ae.payload_json', 's.id as sale_id', 's.number', 's.total']);

            foreach ($q as $r) {
                $event = $r->event === 'cancelled' ? 'anulacion' : 'devolucion';
                $amount = (float) $r->total;
                $reason = self::payloadValue($r->payload_json, 'reason');
                $ctx = ['user' => $r->user_name, 'amount' => $amount, 'reference' => $r->number];

                $rows[] = [
                    'event'       => $event,
                    'source_key'  => $event . ':sae:' . $r->id,
                    'user_id'     => $r->user_id,
                    'user_name'   => $r->user_name,
                    'amount'      => $amount,
                    'entity_type' => 'sale',
                    'entity_id'   => $r->sale_id,
                    'reference'   => $r->number,
                    'message'     => FraudWatch::message($event, $ctx),
                    'detail'      => trim(self::when($r->created_at)
                        . ($reason ? ' · Motivo: «' . mb_substr($reason, 0, 120) . '»' : '')),
                    'occurred_at' => $r->created_at,
                ];
            }
        }

        // — Nota de crédito: el tenant sale de sale_credit_notes.
        if (! empty($events['nota_credito']) && Schema::hasTable('sale_credit_notes')) {
            $q = DB::table('sale_audit_events as ae')
                ->join('sale_credit_notes as cn', 'cn.id', '=', 'ae.entity_id')
                ->where('ae.entity_type', 'credit_note')
                ->whereIn('ae.event', ['created_from_pos_sale', 'created_from_invoice'])
                ->where('cn.company_id', $companyId)
                ->where('ae.id', '>', $since)
                ->orderBy('ae.id')
                ->limit(self::BATCH)
                ->get(['ae.id', 'ae.user_id', 'ae.user_name', 'ae.created_at',
                       'cn.id as note_id', 'cn.code', 'cn.total', 'cn.reason', 'cn.sale_id']);

            foreach ($q as $r) {
                $amount = (float) $r->total;
                $ctx = ['user' => $r->user_name, 'amount' => $amount, 'reference' => $r->code];
                $rows[] = [
                    'event'       => 'nota_credito',
                    'source_key'  => 'nota_credito:sae:' . $r->id,
                    'user_id'     => $r->user_id,
                    'user_name'   => $r->user_name,
                    'amount'      => $amount,
                    'entity_type' => 'credit_note',
                    'entity_id'   => $r->note_id,
                    'reference'   => $r->code,
                    'message'     => FraudWatch::message('nota_credito', $ctx),
                    'detail'      => trim(self::when($r->created_at)
                        . ($r->reason ? ' · Motivo: «' . mb_substr((string) $r->reason, 0, 120) . '»' : '')),
                    'occurred_at' => $r->created_at,
                ];
            }
        }

        return $rows;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Fuente 2 — auditoría de caja (apertura, retiro de efectivo)
    // ─────────────────────────────────────────────────────────────────────────

    private static function cashAuditRows(int $companyId, array $cursor, array $events, array $th): array
    {
        if (! Schema::hasTable('cash_audit_events') || ! Schema::hasTable('cash_sessions')) {
            return [];
        }
        $rows = [];
        $since = (int) $cursor['cash_audit_id'];

        // — Apertura de caja. Viene apagada de fábrica (es rutina diaria).
        if (! empty($events['apertura_caja'])) {
            $q = DB::table('cash_audit_events as ce')
                ->join('cash_sessions as cs', 'cs.id', '=', 'ce.entity_id')
                ->where('ce.entity_type', 'cash_session')
                ->where('ce.event', 'opened')
                ->where('cs.company_id', $companyId)
                ->where('ce.id', '>', $since)
                ->orderBy('ce.id')
                ->limit(self::BATCH)
                ->get(['ce.id', 'ce.user_id', 'ce.user_name', 'ce.created_at', 'ce.payload_json',
                       'cs.id as session_id', 'cs.code']);

            foreach ($q as $r) {
                $opening = (float) (self::payloadValue($r->payload_json, 'opening_amount') ?? 0);
                $terminal = self::payloadValue($r->payload_json, 'terminal_code');
                $rows[] = [
                    'event'       => 'apertura_caja',
                    'source_key'  => 'apertura_caja:cae:' . $r->id,
                    'user_id'     => $r->user_id,
                    'user_name'   => $r->user_name,
                    'amount'      => $opening,
                    'entity_type' => 'cash_session',
                    'entity_id'   => $r->session_id,
                    'reference'   => $r->code,
                    'message'     => FraudWatch::message('apertura_caja', ['user' => $r->user_name, 'amount' => $opening]),
                    'detail'      => trim(self::when($r->created_at) . ($terminal ? ' · ' . $terminal : '')),
                    'occurred_at' => $r->created_at,
                ];
            }
        }

        // — Retiro de efectivo. El importe viene FIRMADO en negativo desde
        //   CashSessionController (retiro/gasto/deposito_banco), así que se
        //   compara en valor absoluto contra el umbral.
        if (! empty($events['retiro_efectivo']) && Schema::hasTable('cash_movements')) {
            $min = (float) ($th['withdrawal_amount'] ?? 0);

            $q = DB::table('cash_audit_events as ce')
                ->join('cash_movements as cm', 'cm.id', '=', 'ce.entity_id')
                ->join('cash_sessions as cs', 'cs.id', '=', 'cm.cash_session_id')
                ->where('ce.entity_type', 'cash_movement')
                ->where('ce.event', 'created')
                ->where('cs.company_id', $companyId)
                ->whereIn('cm.type', ['retiro', 'gasto', 'deposito_banco'])
                ->whereRaw('ABS(cm.amount) >= ?', [$min])
                ->where('ce.id', '>', $since)
                ->orderBy('ce.id')
                ->limit(self::BATCH)
                ->get(['ce.id', 'ce.user_id', 'ce.user_name', 'ce.created_at',
                       'cm.id as mov_id', 'cm.amount', 'cm.type', 'cm.reason', 'cm.code',
                       'cm.approval_status', 'cs.code as session_code']);

            foreach ($q as $r) {
                $amount = abs((float) $r->amount);
                $ctx = ['user' => $r->user_name, 'amount' => $amount, 'movement_type' => $r->type];

                // Si el movimiento ya quedó esperando aprobación (regla que ya
                // existía en cash_movements), se dice: es la misma plata, no
                // un control nuevo, y al dueño le sirve saber que puede
                // frenarla desde la caja.
                $pend = ($r->approval_status ?? '') === 'pending'
                    ? ' · Espera tu aprobación' : '';

                $rows[] = [
                    'event'       => 'retiro_efectivo',
                    'source_key'  => 'retiro_efectivo:cae:' . $r->id,
                    'user_id'     => $r->user_id,
                    'user_name'   => $r->user_name,
                    'amount'      => $amount,
                    'entity_type' => 'cash_movement',
                    'entity_id'   => $r->mov_id,
                    'reference'   => $r->code,
                    'message'     => FraudWatch::message('retiro_efectivo', $ctx),
                    'detail'      => trim(self::when($r->created_at)
                        . ($r->session_code ? ' · ' . $r->session_code : '')
                        . ($r->reason ? ' · Motivo: «' . mb_substr((string) $r->reason, 0, 100) . '»' : '')
                        . $pend),
                    'occurred_at' => $r->created_at,
                    'meta'        => ['approval_status' => $r->approval_status],
                ];
            }
        }

        return $rows;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Fuente 3 — derivadas de la venta (descuento, bajo costo, fuera de horario)
    // ─────────────────────────────────────────────────────────────────────────

    private static function saleDerivedRows(int $companyId, array $cursor, array $events, array $th): array
    {
        $wants = ! empty($events['descuento']) || ! empty($events['venta_bajo_costo']) || ! empty($events['fuera_horario']);
        if (! $wants || ! Schema::hasTable('sales') || ! Schema::hasTable('sale_items')) {
            return [];
        }

        $sales = DB::table('sales')
            ->where('company_id', $companyId)
            ->where('id', '>', (int) $cursor['sale_id'])
            ->orderBy('id')
            ->limit(self::BATCH)
            ->get(['id', 'number', 'total', 'user_id', 'created_at', 'status']);

        if ($sales->isEmpty()) {
            return [];
        }

        $ids = $sales->pluck('id')->all();
        $names = self::userNames($sales->pluck('user_id')->filter()->unique()->all());
        $rows = [];

        // ── Descuento y cambio manual de precio ──────────────────────────────
        // El POS manda `unit_price` libre y SaleController lo acepta tal cual
        // (`$unit = $it['unit_price'] ?? $product->price`). Por eso el descuento
        // NO se lee de sales.discount_total —esa columna solo la llena el motor
        // de promociones y en la práctica está en 0—, sino comparando lo
        // cobrado contra el precio de lista del catálogo. La misma resta
        // detecta el «cambio manual de precio»: es el mismo hecho visto desde
        // el otro lado.
        //
        // Ambos lados de la división están en la MISMA escala (products.price y
        // sale_items.unit_price son precio final con IGV incluido), así que no
        // interviene ningún cálculo de impuesto y no hay dónde equivocarse.
        if (! empty($events['descuento']) && Schema::hasTable('products')) {
            $minPct = (float) ($th['discount_percent'] ?? 20);
            $minAmt = (float) ($th['min_sale_amount'] ?? 0);

            $agg = DB::table('sale_items as si')
                ->join('products as p', 'p.id', '=', 'si.product_id')
                ->whereIn('si.sale_id', $ids)
                ->groupBy('si.sale_id')
                ->get([
                    'si.sale_id',
                    DB::raw('SUM(si.qty * p.price) as list_total'),
                    DB::raw('SUM(si.total) as charged'),
                    DB::raw('MIN(p.price) as min_price'),
                    DB::raw('COUNT(*) as n_items'),
                ])->keyBy('sale_id');

            $counts = DB::table('sale_items')->whereIn('sale_id', $ids)
                ->groupBy('sale_id')->get(['sale_id', DB::raw('COUNT(*) as n')])->keyBy('sale_id');

            foreach ($sales as $s) {
                $a = $agg[$s->id] ?? null;
                if (! $a) continue;

                // FRENO A FALSOS POSITIVOS: si algún ítem no tiene precio de
                // catálogo (o el join no lo alcanzó) NO se evalúa la venta.
                // Un producto con price = 0 daría «100 % de descuento» en cada
                // venta que lo incluya, que es la forma más rápida de inundar
                // al dueño de alertas falsas.
                $expected = (int) ($counts[$s->id]->n ?? 0);
                if ((float) $a->min_price <= 0 || (int) $a->n_items !== $expected) {
                    continue;
                }

                $list = (float) $a->list_total;
                $charged = (float) $a->charged;
                if ($list <= 0 || $charged > $list) continue;
                if ($list < $minAmt) continue;   // venta chica: no vale un correo

                $pct = ($list - $charged) / $list * 100;
                if ($pct < $minPct) continue;

                $user = $names[$s->user_id] ?? 'Alguien';
                $rows[] = [
                    'event'       => 'descuento',
                    'source_key'  => 'descuento:sale:' . $s->id,
                    'user_id'     => $s->user_id,
                    'user_name'   => $user,
                    'amount'      => $charged,
                    'percent'     => $pct,
                    'entity_type' => 'sale',
                    'entity_id'   => $s->id,
                    'reference'   => $s->number,
                    'message'     => FraudWatch::message('descuento', [
                        'user' => $user, 'amount' => $charged, 'percent' => $pct,
                    ]),
                    'detail'      => self::when($s->created_at) . ' · ' . $s->number
                        . ' · Precio de lista ' . FraudWatch::soles($list)
                        . ' → cobrado ' . FraudWatch::soles($charged),
                    'occurred_at' => $s->created_at,
                    'meta'        => ['list_total' => round($list, 2), 'charged' => round($charged, 2)],
                ];
            }
        }

        // ── Venta por debajo del costo ───────────────────────────────────────
        // SOLO con el costo del LOTE (product_lots.cost), nunca products.cost.
        // Motivo documentado del proyecto: products.cost suele venir POR CAJA
        // mientras se vende por unidad —se han visto diferencias de hasta 34×—,
        // así que usarlo marcaría como «bajo costo» casi toda venta legítima.
        // Si el ítem no tiene lote o el lote no tiene costo cargado, NO se
        // alerta: mejor callar que inventar una pérdida que no existe.
        if (! empty($events['venta_bajo_costo']) && Schema::hasTable('product_lots')) {
            $minLoss = (float) ($th['below_cost_min'] ?? 1);

            $bad = DB::table('sale_items as si')
                ->join('product_lots as pl', 'pl.id', '=', 'si.product_lot_id')
                ->whereIn('si.sale_id', $ids)
                ->whereNotNull('si.product_lot_id')
                ->where('pl.cost', '>', 0)
                // El 0.98 es margen de redondeo: vender a S/ 2.99 algo que
                // costó S/ 3.00 no es fraude, es un céntimo.
                ->whereRaw('si.unit_price < pl.cost * 0.98')
                ->whereRaw('(pl.cost - si.unit_price) * si.qty >= ?', [$minLoss])
                ->orderBy('si.id')
                ->limit(self::BATCH)
                ->get(['si.id as item_id', 'si.sale_id', 'si.product_name', 'si.unit_price',
                       'si.qty', 'pl.cost', 'pl.lot']);

            $byId = $sales->keyBy('id');
            foreach ($bad as $b) {
                $s = $byId[$b->sale_id] ?? null;
                if (! $s) continue;
                $user = $names[$s->user_id] ?? 'Alguien';
                $loss = ((float) $b->cost - (float) $b->unit_price) * (float) $b->qty;

                $rows[] = [
                    'event'       => 'venta_bajo_costo',
                    'source_key'  => 'venta_bajo_costo:item:' . $b->item_id,
                    'user_id'     => $s->user_id,
                    'user_name'   => $user,
                    'amount'      => round($loss, 2),
                    'entity_type' => 'sale',
                    'entity_id'   => $b->sale_id,
                    'reference'   => $s->number,
                    'message'     => FraudWatch::message('venta_bajo_costo', [
                        'user' => $user, 'product' => $b->product_name,
                        'unit_price' => (float) $b->unit_price, 'unit_cost' => (float) $b->cost,
                    ]),
                    'detail'      => self::when($s->created_at) . ' · ' . $s->number
                        . ' · Lote ' . ($b->lot ?: 's/n')
                        . ' · Pérdida ' . FraudWatch::soles($loss),
                    'occurred_at' => $s->created_at,
                    'meta'        => ['cost_source' => 'product_lot'],
                ];
            }
        }

        // ── Movimiento fuera de horario ──────────────────────────────────────
        // Se agrupa por usuario y hora: si alguien estuvo vendiendo de 23:00 a
        // 23:59 sale UNA alerta, no una por venta. La clave de origen lleva el
        // bucket horario, así que el índice único hace la agrupación solo.
        if (! empty($events['fuera_horario'])) {
            $rango = ($th['hours_from'] ?? '08:00') . '–' . ($th['hours_to'] ?? '22:00');
            $seen = [];
            foreach ($sales as $s) {
                if (! $s->created_at) continue;
                $ts = strtotime((string) $s->created_at);
                if (! $ts) continue;
                if (! FraudWatch::isOutsideHours(date('H:i', $ts), $th)) continue;

                $bucket = date('Y-m-d-H', $ts);
                $key = ($s->user_id ?? 0) . ':' . $bucket;
                if (isset($seen[$key])) continue;
                $seen[$key] = true;

                $user = $names[$s->user_id] ?? 'Alguien';
                $rows[] = [
                    'event'       => 'fuera_horario',
                    'source_key'  => 'fuera_horario:u' . ($s->user_id ?? 0) . ':' . $bucket,
                    'user_id'     => $s->user_id,
                    'user_name'   => $user,
                    'amount'      => (float) $s->total,
                    'entity_type' => 'sale',
                    'entity_id'   => $s->id,
                    'reference'   => $s->number,
                    'message'     => FraudWatch::message('fuera_horario', [
                        'user' => $user, 'time' => date('H:i', $ts), 'range' => 'horario ' . $rango,
                    ]),
                    'detail'      => self::when($s->created_at) . ' · Primera venta ' . $s->number
                        . ' · Horario configurado ' . $rango,
                    'occurred_at' => $s->created_at,
                ];
            }
        }

        return $rows;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Correo agrupado — el freno anti-ruido
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Manda UN correo con todo lo pendiente, si toca. Devuelve cuántas alertas
     * salieron avisadas.
     *
     * Los tres frenos, en orden:
     *   1. VENTANA: si el último correo salió hace menos de DIGEST_MINUTES, no
     *      se manda nada todavía; las alertas esperan y se van juntas en el
     *      siguiente. Así una ráfaga de 20 anulaciones seguidas = 1 correo.
     *   2. TOPE DIARIO: pasado DAILY_CAP, las alertas se marcan como «no
     *      avisadas» con el motivo y se quedan visibles en la bandeja. Se
     *      sacan de la cola (notified_at) para que no reaparezcan mañana.
     *   3. Un correo por empresa, nunca por alerta.
     */
    private static function sendDigest(int $companyId, array $cfg): int
    {
        if (! $cfg['enabled']) {
            return 0; // apagado, o encendido pero sin destinatarios
        }

        $pending = DB::table('fraud_alerts')
            ->where('company_id', $companyId)
            ->whereNull('notified_at')
            ->orderBy('occurred_at')
            ->limit(100)
            ->get();

        if ($pending->isEmpty()) {
            return 0;
        }

        $state = FraudWatch::digestState($companyId);
        $today = now()->toDateString();
        if (($state['sent_date'] ?? null) !== $today) {
            $state['sent_date'] = $today;
            $state['sent_today'] = 0;
        }

        // Freno 1 — ventana de agrupación.
        if (! empty($state['last_sent_at'])) {
            $last = strtotime((string) $state['last_sent_at']);
            if ($last && (time() - $last) < FraudWatch::DIGEST_MINUTES * 60) {
                return 0; // esperan al siguiente escaneo y se van juntas
            }
        }

        $ids = $pending->pluck('id')->all();

        // Freno 2 — tope diario.
        if ((int) $state['sent_today'] >= FraudWatch::DAILY_CAP) {
            DB::table('fraud_alerts')->whereIn('id', $ids)->update([
                'notified'     => false,
                'notified_at'  => now(),
                'notify_error' => 'Tope diario de ' . FraudWatch::DAILY_CAP
                    . ' correos alcanzado. La alerta queda registrada en la bandeja.',
                'updated_at'   => now(),
            ]);
            FraudWatch::saveDigestState($companyId, $state);
            return 0;
        }

        $co = Schema::hasTable('companies')
            ? DB::table('companies')->where('id', $companyId)->first()
            : null;
        $store = $co ? trim((string) ($co->nombre_comercial ?? $co->razon_social ?? 'tu negocio')) : 'tu negocio';

        $alerts = [];
        foreach ($pending as $p) {
            $alerts[] = [
                'message'  => $p->message,
                'detail'   => $p->detail,
                'severity' => $p->severity,
            ];
        }

        $first = $pending->first();
        $lastA = $pending->last();
        $range = self::when($first->occurred_at);
        if ($pending->count() > 1 && $lastA->occurred_at) {
            $range .= '–' . date('H:i', strtotime((string) $lastA->occurred_at));
        }

        $html = FraudWatch::mailHtml([
            'store'        => $store,
            'range'        => $range,
            'user_summary' => self::userSummary($companyId, $pending),
        ], $alerts);

        $subject = FraudWatch::mailSubject($store, $pending->count(), (string) $first->message);
        $destinos = array_values(array_filter(array_map(function ($c) {
            return $c['email'] ?? null;
        }, $cfg['contacts'])));

        if (! $destinos) {
            return 0;
        }

        $error = null;
        try {
            Mail::send('emails.fraude', ['html' => $html], function ($m) use ($destinos, $subject) {
                $m->to($destinos)->subject($subject);
            });
        } catch (\Throwable $e) {
            $error = $e->getMessage();
            Log::warning("Antifraude: no se pudo enviar el resumen c{$companyId}: " . $error);
        }

        // El registro se actualiza SIEMPRE, haya salido el correo o no: la
        // bitácora es lo que manda.
        DB::table('fraud_alerts')->whereIn('id', $ids)->update([
            'notified'     => $error === null,
            'notified_at'  => now(),
            'notify_error' => $error ? mb_substr($error, 0, 500) : null,
            'updated_at'   => now(),
        ]);

        if ($error === null) {
            $state['last_sent_at'] = now()->toDateTimeString();
            $state['sent_today'] = (int) $state['sent_today'] + 1;
            FraudWatch::saveDigestState($companyId, $state);
            return count($ids);
        }

        return 0;
    }

    /**
     * Contexto para que el dueño no saque conclusiones de una sola fila: si
     * una persona concentra los avisos de la semana, se dice — y se dice que
     * pregunte, no que acuse.
     */
    private static function userSummary(int $companyId, $pending): string
    {
        $name = trim((string) ($pending->first()->user_name ?? ''));
        if ($name === '') {
            return '';
        }
        try {
            $n = (int) DB::table('fraud_alerts')
                ->where('company_id', $companyId)
                ->where('user_name', $name)
                ->where('occurred_at', '>=', now()->subDays(7))
                ->count();
        } catch (\Throwable $e) {
            return '';
        }
        if ($n < 3) {
            return '';
        }
        return "{$name} acumula {$n} avisos en los últimos 7 días.";
    }

    // ─────────────────────────────────────────────────────────────────────────

    /** Nombres de usuario por id, para no repetir consultas por fila. */
    private static function userNames(array $ids): array
    {
        if (! $ids || ! Schema::hasTable('users')) {
            return [];
        }
        try {
            return DB::table('users')->whereIn('id', $ids)->pluck('name', 'id')->all();
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** Lee una clave del payload_json de la auditoría sin reventar si viene mal. */
    private static function payloadValue($json, string $key)
    {
        if (! $json) {
            return null;
        }
        $dec = json_decode((string) $json, true);
        return is_array($dec) ? ($dec[$key] ?? null) : null;
    }

    /** «26 ago 18:42» — formato corto para el detalle. */
    private static function when($ts): string
    {
        if (! $ts) {
            return '';
        }
        $t = strtotime((string) $ts);
        if (! $t) {
            return '';
        }
        $meses = ['', 'ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
        return date('j', $t) . ' ' . $meses[(int) date('n', $t)] . ' ' . date('H:i', $t);
    }
}
