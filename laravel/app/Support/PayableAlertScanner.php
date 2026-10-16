<?php

namespace App\Support;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;

/**
 * PayableAlertScanner — mira el calendario de pagos y avisa ANTES del vencimiento.
 *
 * No instrumenta nada. Lee las dos tablas de las que el calendario ya se
 * alimenta (`accounts_payable` con `due_date` y saldo vivo, y las líneas fijas
 * del presupuesto con `dia_pago`), exactamente los mismos criterios que
 * FinanceController@calendario. Este archivo se puede borrar entero y el
 * calendario, las compras y los abonos siguen funcionando igual.
 *
 * Nada corre dentro de una compra ni de un abono: el escaneo va por el cron
 * (`payables:alert`). Si revienta, revienta el aviso — nunca el registro.
 *
 * TENANT: `accounts_payable` y `expense_budgets` sí tienen company_id, y acá
 * se filtra a mano porque se consulta con DB::table(), que se salta el scope
 * de Eloquent.
 */
class PayableAlertScanner
{
    /** Tope de compromisos que mira una pasada. Un mes normal tiene decenas. */
    private const BATCH = 300;

    /**
     * Escanea una empresa y devuelve el parte de lo hecho.
     *
     * @param bool $notify si false, detecta y registra pero no manda correo
     *                     (lo usa la pantalla del calendario al abrirse)
     */
    public static function scan(int $companyId, bool $notify = true): array
    {
        $out = ['detected' => 0, 'notified' => 0, 'seeded' => 0, 'skipped' => null];

        if (! $companyId || ! Schema::hasTable('payable_alerts')) {
            $out['skipped'] = 'sin_tabla';
            return $out;
        }

        $cfg = PayableWatch::config($companyId);

        // Apagado: no se detecta ni se registra nada. Es lo que promete la UI.
        if (! $cfg['enabled_flag']) {
            $out['skipped'] = 'apagado';
            return $out;
        }

        $dias = (int) $cfg['days'];
        $hoy = now()->toDateString();

        try {
            $compromisos = self::compromisos($companyId, $dias);
        } catch (\Throwable $e) {
            Log::warning("Pagos: no se pudieron leer los compromisos c{$companyId}: " . $e->getMessage());
            $out['skipped'] = 'error_lectura';
            return $out;
        }

        $cursor = PayableWatch::cursor($companyId);

        // PRIMERA PASADA: se siembran los marcadores del estado ACTUAL y no
        // sale ningún correo. Encender el módulo un lunes no puede significar
        // un correo con las 40 facturas atrasadas del semestre: sería ruido
        // puro y el dueño lo apagaría el mismo día. Mismo criterio que el
        // cursor de FraudWatch, solo que acá el marcador es por compromiso.
        if ($cursor['seeded_on'] === null) {
            $sembrados = 0;
            foreach ($compromisos as $c) {
                foreach (self::stagesDe($c) as $stage) {
                    $sembrados += self::registrar($companyId, $c, $stage, $dias, [
                        'notified'     => false,
                        'notified_at'  => now(),
                        'notify_error' => 'Marcador sembrado al encender el aviso: histórico, no se envió.',
                    ]);
                }
            }
            PayableWatch::saveCursor($companyId, $hoy);
            $out['seeded'] = $sembrados;
            return $out;
        }

        // Pasada normal: cada compromiso deja marcador la primera vez que
        // entra a la ventana y, a lo sumo, una segunda cuando vence sin
        // haberse pagado. El índice único hace el resto.
        $nuevos = 0;
        foreach ($compromisos as $c) {
            foreach (self::stagesDe($c) as $stage) {
                $nuevos += self::registrar($companyId, $c, $stage, $dias);
            }
        }
        $out['detected'] = $nuevos;

        if ($notify) {
            $out['notified'] = self::enviarResumen($companyId, $cfg);
        }

        return $out;
    }

    /**
     * Compromisos con fecha dentro de la ventana de aviso, o ya vencidos y con
     * saldo. MISMOS criterios que FinanceController@calendario: cuentas por
     * pagar con due_date y saldo > 0, y líneas fijas del presupuesto que ya
     * tienen día de pago. Lo que no tiene fecha NO entra: no se le inventa una.
     *
     * → [['tipo','ref_id','etiqueta','detalle','monto','fecha','dias','vencido'], …]
     */
    public static function compromisos(int $companyId, int $dias): array
    {
        $hoy = now()->toDateString();
        $limite = now()->addDays(max(1, $dias))->toDateString();
        $out = [];

        // (a) Facturas de proveedor con vencimiento y saldo vivo.
        if (Schema::hasTable('accounts_payable')) {
            $q = DB::table('accounts_payable as ap')
                ->whereNotNull('ap.due_date')
                ->where('ap.due_date', '<=', $limite)
                ->whereRaw('(ap.amount - coalesce(ap.paid_amount, 0)) > 0.005')
                ->select('ap.id', 'ap.document', 'ap.amount', 'ap.paid_amount', 'ap.due_date', 'ap.status');
            if (Schema::hasTable('providers')) {
                $q->leftJoin('providers as p', 'p.id', '=', 'ap.provider_id')
                  ->addSelect('p.name as provider_name');
            }
            // DB::table() se salta el scope de Eloquent: el company_id va a mano.
            if (Schema::hasColumn('accounts_payable', 'company_id')) {
                $q->where('ap.company_id', $companyId);
            }
            foreach ($q->orderBy('ap.due_date')->limit(self::BATCH)->get() as $ap) {
                $fecha = substr((string) $ap->due_date, 0, 10);
                $out[] = [
                    'tipo'     => 'proveedor',
                    'ref_id'   => (int) $ap->id,
                    'etiqueta' => trim((string) ($ap->provider_name ?? '')) ?: 'Proveedor',
                    'detalle'  => $ap->document ?: null,
                    'monto'    => round((float) $ap->amount - (float) $ap->paid_amount, 2),
                    'fecha'    => $fecha,
                    'dias'     => self::diffDias($hoy, $fecha),
                    'vencido'  => $fecha < $hoy,
                ];
            }
        }

        // (b) Líneas FIJAS del presupuesto del mes con día de pago asignado.
        //     Las que no lo tienen quedan fuera a propósito: sin día no hay
        //     fecha, y colgarlas del 1 o del 15 sería inventar el dato.
        if (Schema::hasTable('expense_budgets') && Schema::hasColumn('expense_budgets', 'dia_pago')) {
            // La ventana puede cruzar de mes (el 29 avisando del 2), así que se
            // miran el periodo de hoy y el del último día de la ventana.
            $periodos = array_unique([substr($hoy, 0, 7), substr($limite, 0, 7)]);
            $lineas = DB::table('expense_budgets')
                ->where('company_id', $companyId)
                ->whereIn('periodo', $periodos)
                ->where('tipo', 'fijo')
                ->where('monto_presupuestado', '>', 0)
                ->whereNotNull('dia_pago')
                ->orderBy('linea')
                ->limit(self::BATCH)
                ->get();

            foreach ($lineas as $l) {
                $periodo = (string) $l->periodo;
                $diasMes = (int) date('t', strtotime($periodo . '-01'));
                // Día 31 en un mes de 30: se paga el último día. Nunca una
                // fecha que no existe (misma regla que el calendario).
                $diaReal = max(1, min((int) $l->dia_pago, $diasMes));
                $fecha = $periodo . '-' . str_pad((string) $diaReal, 2, '0', STR_PAD_LEFT);
                // Solo hacia adelante. Una línea fija NO tiene estado de pago:
                // nada dice si el alquiler del 10 se pagó o no. Avisar de una
                // fecha ya pasada sería afirmar una deuda que no consta —
                // justo lo contrario de lo que hace la factura de proveedor,
                // donde el saldo > 0 SÍ prueba que sigue debiéndose.
                if ($fecha > $limite || $fecha < $hoy) {
                    continue;
                }
                $out[] = [
                    'tipo'     => 'fijo',
                    'ref_id'   => (int) $l->id,
                    'etiqueta' => (string) $l->linea,
                    'detalle'  => 'Gasto fijo del presupuesto',
                    'monto'    => round((float) $l->monto_presupuestado, 2),
                    'fecha'    => $fecha,
                    'dias'     => self::diffDias($hoy, $fecha),
                    'vencido'  => $fecha < $hoy,
                ];
            }
        }

        usort($out, fn ($a, $b) => [$a['fecha'], $a['etiqueta']] <=> [$b['fecha'], $b['etiqueta']]);
        return $out;
    }

    /**
     * Qué etapas corresponden a este compromiso HOY.
     *   · dentro de la ventana y aún no vencido → 'proximo'
     *   · factura de proveedor vencida con saldo → 'proximo' + 'vencido'
     *
     * La etapa 'proximo' se registra igual en un vencido porque puede haberse
     * cargado tarde (una factura que entra al sistema el día después de
     * vencer); el índice único evita el duplicado si ya se avisó.
     *
     * La etapa 'vencido' es SOLO de las facturas de proveedor: ahí el saldo
     * pendiente prueba que la deuda sigue viva. Una línea fija del presupuesto
     * no tiene estado de pago —nadie marca «alquiler pagado»— y decir que está
     * vencida sería afirmar algo que el sistema no sabe.
     */
    private static function stagesDe(array $c): array
    {
        return (! empty($c['vencido']) && ($c['tipo'] ?? '') === 'proveedor')
            ? ['proximo', 'vencido']
            : ['proximo'];
    }

    /** Inserta el marcador si no existía. Devuelve 1 si es nuevo, 0 si ya estaba. */
    private static function registrar(int $companyId, array $c, string $stage, int $dias, array $extra = []): int
    {
        try {
            $ok = DB::table('payable_alerts')->insertOrIgnore(array_merge([
                'company_id'   => $companyId,
                'source_key'   => PayableWatch::sourceKey($c['tipo'], $c['ref_id'], $c['fecha'], $stage),
                'tipo'         => $c['tipo'],
                'stage'        => $stage,
                'ref_id'       => (int) $c['ref_id'],
                'etiqueta'     => mb_substr((string) $c['etiqueta'], 0, 160),
                'detalle'      => isset($c['detalle']) && $c['detalle'] !== null
                    ? mb_substr((string) $c['detalle'], 0, 200) : null,
                'monto'        => round((float) $c['monto'], 2),
                'due_date'     => $c['fecha'],
                'dias_aviso'   => $dias,
                'notified'     => false,
                'notified_at'  => null,
                'notify_error' => null,
                'created_at'   => now(),
                'updated_at'   => now(),
            ], $extra));
            return (int) $ok;
        } catch (\Throwable $e) {
            Log::warning("Pagos: no se pudo registrar el aviso c{$companyId}: " . $e->getMessage());
            return 0;
        }
    }

    /**
     * Manda UN correo con todo lo pendiente, si toca. Devuelve cuántos avisos
     * salieron.
     *
     * Los frenos, en orden (ver PayableWatch):
     *   1. Un solo correo por empresa, nunca uno por compromiso.
     *   2. Espaciado mínimo de MIN_HOURS entre correos.
     *   3. Tope diario DAILY_CAP: lo que queda fuera se marca como registrado
     *      sin enviar y se sigue viendo en el calendario. No se pierde nada.
     */
    private static function enviarResumen(int $companyId, array $cfg): int
    {
        if (! $cfg['enabled']) {
            return 0; // apagado, o encendido pero sin destinatarios
        }

        $pendientes = DB::table('payable_alerts')
            ->where('company_id', $companyId)
            ->whereNull('notified_at')
            ->orderBy('due_date')
            ->orderBy('id')
            ->limit(100)
            ->get();

        if ($pendientes->isEmpty()) {
            return 0;
        }

        $state = PayableWatch::digestState($companyId);
        $today = now()->toDateString();
        if (($state['sent_date'] ?? null) !== $today) {
            $state['sent_date'] = $today;
            $state['sent_today'] = 0;
        }

        // Freno 2 — espaciado mínimo.
        if (! empty($state['last_sent_at'])) {
            $last = strtotime((string) $state['last_sent_at']);
            if ($last && (time() - $last) < PayableWatch::MIN_HOURS * 3600) {
                return 0; // esperan al siguiente escaneo y se van juntos
            }
        }

        $ids = $pendientes->pluck('id')->all();

        // Freno 3 — tope diario.
        if ((int) $state['sent_today'] >= PayableWatch::DAILY_CAP) {
            DB::table('payable_alerts')->whereIn('id', $ids)->update([
                'notified'     => false,
                'notified_at'  => now(),
                'notify_error' => 'Tope diario de ' . PayableWatch::DAILY_CAP
                    . ' correos alcanzado. El compromiso sigue visible en el calendario.',
                'updated_at'   => now(),
            ]);
            PayableWatch::saveDigestState($companyId, $state);
            return 0;
        }

        $destinos = array_values(array_filter(array_map(
            fn ($c) => $c['email'] ?? null,
            $cfg['contacts']
        )));
        if (! $destinos) {
            return 0;
        }

        $hoy = now()->toDateString();
        $items = [];
        $total = 0.0;
        $vencidos = 0;
        foreach ($pendientes as $p) {
            // Se agrupa por compromiso: si el mismo pago dejó marcador
            // «proximo» y «vencido» en la misma tanda, se detalla una sola vez.
            $fecha = $p->due_date ? substr((string) $p->due_date, 0, 10) : null;
            $clave = $p->tipo . '-' . $p->ref_id . '|' . $fecha;
            if (isset($items[$clave])) {
                continue;
            }
            $venc = $fecha !== null && $fecha < $hoy;
            $items[$clave] = [
                'etiqueta' => $p->etiqueta,
                'detalle'  => $p->detalle,
                'monto'    => (float) $p->monto,
                'fecha'    => $fecha,
                'dias'     => $fecha ? self::diffDias($hoy, $fecha) : 0,
                'vencido'  => $venc,
            ];
            $total += (float) $p->monto;
            if ($venc) {
                $vencidos++;
            }
        }
        $items = array_values($items);
        $total = round($total, 2);

        $store = self::storeName($companyId);
        $dias = (int) $cfg['days'];
        $headline = PayableWatch::headline($total, count($items), $vencidos, $dias);
        $sinFecha = self::sinFecha($companyId);

        $html = PayableWatch::mailHtml([
            'store'           => $store,
            'headline'        => $headline,
            'dias'            => $dias,
            'sin_fecha_n'     => $sinFecha['n'],
            'sin_fecha_monto' => $sinFecha['monto'],
        ], $items);

        $subject = PayableWatch::mailSubject($store, $total, count($items), $vencidos);

        $error = null;
        try {
            Mail::send('emails.pagos', ['html' => $html], function ($m) use ($destinos, $subject) {
                $m->to($destinos)->subject($subject);
            });
        } catch (\Throwable $e) {
            $error = $e->getMessage();
            Log::warning("Pagos: no se pudo enviar el aviso c{$companyId}: " . $error);
        }

        // El registro se actualiza SIEMPRE, haya salido el correo o no: la
        // bitácora es lo que manda.
        DB::table('payable_alerts')->whereIn('id', $ids)->update([
            'notified'     => $error === null,
            'notified_at'  => now(),
            'notify_error' => $error ? mb_substr($error, 0, 500) : null,
            'updated_at'   => now(),
        ]);

        if ($error === null) {
            $state['last_sent_at'] = now()->toDateTimeString();
            $state['sent_today'] = (int) $state['sent_today'] + 1;
            PayableWatch::saveDigestState($companyId, $state);
            return count($ids);
        }

        return 0;
    }

    /**
     * Envío de PRUEBA: arma el correo con los compromisos reales de la ventana
     * y lo manda YA, sin tocar marcadores ni contadores. Si no hay ninguno, se
     * dice — no se fabrica un compromiso de ejemplo para que el correo se vea
     * bonito.
     *
     * → ['ok' => bool, 'message' => string, 'n' => int, 'total' => float]
     */
    public static function enviarPrueba(int $companyId, array $cfg): array
    {
        $destinos = array_values(array_filter(array_map(
            fn ($c) => $c['email'] ?? null,
            $cfg['contacts']
        )));
        if (! $destinos) {
            return ['ok' => false, 'message' => 'No hay destinatarios cargados: agrega al menos un correo.', 'n' => 0, 'total' => 0];
        }

        $dias = (int) $cfg['days'];
        $items = self::compromisos($companyId, $dias);
        $total = round(array_sum(array_column($items, 'monto')), 2);
        $vencidos = count(array_filter($items, fn ($c) => ! empty($c['vencido'])));
        $store = self::storeName($companyId);
        $sinFecha = self::sinFecha($companyId);

        $headline = $items
            ? PayableWatch::headline($total, count($items), $vencidos, $dias)
            : 'Prueba del aviso: no tienes ningún pago en los próximos ' . $dias . ' días.';

        $html = PayableWatch::mailHtml([
            'store'           => $store,
            'headline'        => $headline,
            'dias'            => $dias,
            'sin_fecha_n'     => $sinFecha['n'],
            'sin_fecha_monto' => $sinFecha['monto'],
        ], $items);

        $subject = $items
            ? '[PRUEBA] ' . PayableWatch::mailSubject($store, $total, count($items), $vencidos)
            : '[PRUEBA] ' . $store . ' · aviso de cuentas por pagar';

        try {
            Mail::send('emails.pagos', ['html' => $html], function ($m) use ($destinos, $subject) {
                $m->to($destinos)->subject($subject);
            });
        } catch (\Throwable $e) {
            Log::warning("Pagos: prueba fallida c{$companyId}: " . $e->getMessage());
            return ['ok' => false, 'message' => 'No se pudo enviar: ' . $e->getMessage(), 'n' => count($items), 'total' => $total];
        }

        return [
            'ok' => true,
            'n' => count($items),
            'total' => $total,
            'message' => $items
                ? 'Correo de prueba enviado a ' . implode(', ', $destinos) . ' con ' . count($items) . ' compromiso(s) reales.'
                : 'Correo de prueba enviado a ' . implode(', ', $destinos) . '. No hay pagos en la ventana, así que va vacío a propósito: no se inventan compromisos.',
        ];
    }

    /** Cuentas por pagar con saldo y SIN fecha: el sistema no puede avisarlas. */
    public static function sinFecha(int $companyId): array
    {
        if (! Schema::hasTable('accounts_payable')) {
            return ['n' => 0, 'monto' => 0.0];
        }
        try {
            $q = DB::table('accounts_payable')
                ->whereNull('due_date')
                ->whereRaw('(amount - coalesce(paid_amount, 0)) > 0.005');
            if (Schema::hasColumn('accounts_payable', 'company_id')) {
                $q->where('company_id', $companyId);
            }
            $row = $q->selectRaw('count(*) as n, coalesce(sum(amount - coalesce(paid_amount, 0)), 0) as monto')->first();
            return ['n' => (int) ($row->n ?? 0), 'monto' => round((float) ($row->monto ?? 0), 2)];
        } catch (\Throwable $e) {
            return ['n' => 0, 'monto' => 0.0];
        }
    }

    /** Días entre dos fechas 'YYYY-MM-DD'. Negativo si la segunda ya pasó. */
    private static function diffDias(string $desde, string $hasta): int
    {
        $a = strtotime($desde . ' 00:00:00');
        $b = strtotime($hasta . ' 00:00:00');
        if (! $a || ! $b) {
            return 0;
        }
        return (int) round(($b - $a) / 86400);
    }

    private static function storeName(int $companyId): string
    {
        if (! Schema::hasTable('companies')) {
            return 'tu negocio';
        }
        $co = DB::table('companies')->where('id', $companyId)->first();
        if (! $co) {
            return 'tu negocio';
        }
        return trim((string) ($co->nombre_comercial ?? $co->razon_social ?? 'tu negocio')) ?: 'tu negocio';
    }
}
