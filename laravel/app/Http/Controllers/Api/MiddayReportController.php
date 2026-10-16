<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Brand;
use App\Support\ProductoVigente;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Resumen del mediodía: cómo va HOY, a la hora en que todavía se puede hacer
 * algo al respecto.
 *
 * NO ES EL MATUTINO MOVIDO DE HORA. El de las 7:30 cuenta lo que ya pasó
 * —ventas de ayer, stock, vencimientos— y sirve para planificar el día. Este
 * mira el día EN CURSO y su única pregunta es si el ritmo de hoy se parece al
 * de un día normal. A las 12:30 esa respuesta todavía cambia algo: quedan seis
 * horas de mostrador. A las 19:00 ya solo sería un lamento.
 *
 * LA COMPARACIÓN ES EL DATO, no el total. «Llevas S/ 840» no le dice nada al
 * gerente, porque no sabe de memoria cuánto se vende un miércoles a mediodía.
 * «Llevas S/ 840, un 22 % por debajo de un miércoles normal a esta hora» sí.
 * Por eso se compara contra los MISMOS DÍAS DE LA SEMANA de las últimas cuatro
 * y cortando a la MISMA hora: un lunes no se parece a un sábado, y comparar
 * medio día contra días enteros daría siempre «vas fatal».
 *
 * DÍAS CERRADOS FUERA DEL PROMEDIO. Solo promedia los días en que hubo alguna
 * venta. Si la botica cerró un feriado, incluirlo como un cero hundiría la
 * referencia y el sistema diría «vas muy bien» en un día mediocre.
 *
 * Métricas company-scoped a mano: DB::table no aplica el scope de Eloquent.
 */
class MiddayReportController extends Controller
{
    // Scope por sucursal: misma regla única del módulo. Con sucursal activa el
    // resumen es de ese local; sin ella (el aviso programado de las 12:30 no
    // tiene petición, así que no la hay) es de la empresa entera, igual que
    // siempre. self::apply() no filtra nada cuando app('branch_id') es null.
    use \App\Support\BelongsToBranch;

    /** Semanas hacia atrás para la referencia de ritmo. */
    private const SEMANAS_REFERENCIA = 4;

    /** Con una sola jornada de referencia el «promedio» no es un promedio. */
    private const MINIMO_DIAS_REFERENCIA = 2;

    /**
     * Resumen del día en curso.
     *
     * $corte permite fijar la hora de referencia (formato HH:MM:SS). Por
     * defecto es «ahora», que es lo que quiere el envío programado.
     */
    public function buildBrief(int $tid, ?string $corte = null): array
    {
        $hoy   = \Carbon\Carbon::today()->toDateString();
        $corte = $corte ?: now()->format('H:i:s');

        $noAnulada = fn ($q) => Schema::hasColumn('sales', 'status')
            ? $q->whereNotIn('sales.status', ['anulada', 'anulado', 'devuelto'])
            : $q;

        // ── 1) Lo vendido hoy hasta el corte ─────────────────────────────
        $v = $noAnulada(
            self::apply(DB::table('sales')->where('company_id', $tid), 'sales')
                ->whereDate('created_at', $hoy)
                ->whereTime('created_at', '<=', $corte)
        )->selectRaw('COUNT(*) as n, COALESCE(SUM(total),0) as t')->first();

        $nro   = (int) ($v->n ?? 0);
        $total = round((float) ($v->t ?? 0), 2);
        $hoyBloque = [
            'nro'    => $nro,
            'total'  => $total,
            'ticket' => $nro > 0 ? round($total / $nro, 2) : 0.0,
            'corte'  => substr($corte, 0, 5),
        ];

        return [
            'generado'   => now()->toIso8601String(),
            'fecha'      => $hoy,
            'dia'        => $this->nombreDia(),
            'hoy'        => $hoyBloque,
            'ritmo'      => $this->ritmo($tid, $hoy, $corte, $total, $noAnulada),
            'caja'       => $this->caja($tid),
            'meta_mes'   => $this->metaMes($tid, $noAnulada),
            'top'        => $this->topDelDia($tid, $hoy, $corte, $noAnulada),
            'alertas'    => $this->alertas($tid),
        ];
    }

    // ═════════════════════════════════════════════════════════════════════
    // Bloques
    // ═════════════════════════════════════════════════════════════════════

    /**
     * Ritmo habitual: promedio de los mismos días de la semana, cortando a la
     * misma hora. Devuelve null cuando no hay historia suficiente — decir «vas
     * 40 % abajo» comparando contra una sola jornada sería inventar precisión.
     */
    private function ritmo(int $tid, string $hoy, string $corte, float $totalHoy, callable $noAnulada): ?array
    {
        try {
            $fechas = [];
            $d = \Carbon\Carbon::parse($hoy);
            for ($i = 1; $i <= self::SEMANAS_REFERENCIA; $i++) {
                $fechas[] = $d->copy()->subWeeks($i)->toDateString();
            }

            $enEsosDias = fn ($q) => $q->where(function ($w) use ($fechas) {
                foreach ($fechas as $f) $w->orWhereDate('created_at', $f);
            });

            // Días en que la botica realmente operó. Se mira el día ENTERO: una
            // jornada sin ventas hasta mediodía pero con ventas por la tarde
            // estuvo abierta, y su cero de la mañana es un dato legítimo.
            $abiertos = $enEsosDias(
                $noAnulada(self::apply(DB::table('sales')->where('company_id', $tid), 'sales'))
            )->selectRaw('CAST(created_at AS DATE) as d')
             ->groupBy(DB::raw('CAST(created_at AS DATE)'))
             ->pluck('d')
             ->map(fn ($x) => substr((string) $x, 0, 10))
             ->all();

            if (count($abiertos) < self::MINIMO_DIAS_REFERENCIA) return null;

            $porDia = $enEsosDias(
                $noAnulada(self::apply(DB::table('sales')->where('company_id', $tid), 'sales'))
                    ->whereTime('created_at', '<=', $corte)
            )->selectRaw('CAST(created_at AS DATE) as d, COALESCE(SUM(total),0) as t')
             ->groupBy(DB::raw('CAST(created_at AS DATE)'))
             ->pluck('t', 'd')
             ->mapWithKeys(fn ($t, $d) => [substr((string) $d, 0, 10) => (float) $t])
             ->all();

            // Se suma sobre los días ABIERTOS, no sobre las claves de $porDia:
            // un día abierto sin ventas antes del corte tiene que pesar como
            // cero, y si no aparece en la consulta desaparecería del promedio.
            $suma = 0.0;
            foreach ($abiertos as $f) $suma += (float) ($porDia[$f] ?? 0);
            $promedio = round($suma / count($abiertos), 2);

            return [
                'promedio'  => $promedio,
                'dias'      => count($abiertos),
                'variacion' => $promedio > 0 ? round((($totalHoy - $promedio) / $promedio) * 100, 1) : null,
                'diferencia' => round($totalHoy - $promedio, 2),
            ];
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** Caja abierta ahora mismo, si la hay. */
    private function caja(int $tid): ?array
    {
        try {
            if (! Schema::hasTable('cash_sessions')) return null;

            // La caja SÍ es por sucursal: decir «hay caja abierta» porque la
            // hay en otro local es peor que no decir nada.
            $s = self::apply(DB::table('cash_sessions')->where('company_id', $tid), 'cash_sessions')
                ->where('status', 'open')
                ->orderByDesc('opened_at')->first();

            if (! $s) return ['abierta' => false];

            return [
                'abierta'   => true,
                'desde'     => $s->opened_at ? substr((string) $s->opened_at, 11, 5) : null,
                'apertura'  => round((float) ($s->opening_amount ?? 0), 2),
                'quien'     => trim((string) ($s->opened_by_name ?? '')) ?: null,
            ];
        } catch (\Throwable $e) {
            return null;
        }
    }

    /**
     * Meta del mes: el MISMO bloque que usan el Dashboard, el matutino y BI
     * Comercial. Recalcularlo aquí acabaría con dos cifras que no cuadran y
     * ninguna creíble.
     */
    private function metaMes(int $tid, callable $noAnulada): ?array
    {
        try {
            $mtd = $noAnulada(
                self::apply(DB::table('sales')->where('company_id', $tid), 'sales')
                    ->where('created_at', '>=', \Carbon\Carbon::now()->startOfMonth())
            )->selectRaw('COALESCE(SUM(total),0) as t')->first();

            return \App\Services\MonthlyGoal::block($tid, (float) ($mtd->t ?? 0));
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** Lo más vendido en lo que va del día. */
    private function topDelDia(int $tid, string $hoy, string $corte, callable $noAnulada): array
    {
        try {
            if (! Schema::hasTable('sale_items')) return [];

            $qtyCol = Schema::hasColumn('sale_items', 'qty') ? 'si.qty' : 'si.quantity';

            return $noAnulada(
                self::apply(DB::table('sale_items as si')
                    ->join('sales', 'sales.id', '=', 'si.sale_id')
                    ->join('products as p', 'p.id', '=', 'si.product_id')
                    ->where('sales.company_id', $tid), 'sales')
                    ->whereDate('sales.created_at', $hoy)
                    ->whereTime('sales.created_at', '<=', $corte)
            )->selectRaw("p.name, SUM({$qtyCol}) as unidades")
             ->groupBy('p.name')->orderByDesc('unidades')->limit(5)->get()
             ->map(fn ($x) => ['producto' => $x->name, 'unidades' => (float) $x->unidades])
             ->all();
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * Lo que hay que atender esta tarde. Solo cosas accionables HOY: un
     * vencimiento a 80 días no cambia por mirarlo a mediodía, uno a 15 sí.
     */
    private function alertas(int $tid): array
    {
        $a = ['quiebres' => 0, 'vencen_pronto' => 0, 'sunat_rechazados' => 0, 'reclamos' => 0];

        // El quiebre se cuenta con el criterio de QuiebreStockAviso y no con
        // «stock <= 0»: eso último da 1.097 en Botica Lima —el catálogo
        // descatalogado entero— y un pendiente de 1.097 elementos enseña a
        // ignorar la lista. Lo que cuenta es lo que tiene mínimo declarado y
        // se vendió el último mes, que es lo único que se traduce en un pedido.
        $a['quiebres'] = \App\Support\Avisos\QuiebreStockAviso::contar($tid);

        try {
            if (Schema::hasTable('product_lots')) {
                $expr = Schema::hasColumn('product_lots', 'expiry_date') ? 'COALESCE(l.expiry_date, l.expiry)' : 'l.expiry';
                $qty  = Schema::hasColumn('product_lots', 'qty_available') ? 'l.qty_available'
                    : (Schema::hasColumn('product_lots', 'stock') ? 'l.stock' : 'l.qty');

                $a['vencen_pronto'] = DB::table('product_lots as l')
                    ->join('products as p', 'p.id', '=', 'l.product_id')
                    ->where('p.company_id', $tid)
                    ->whereRaw(ProductoVigente::sql('p')) // solo productos vigentes (excluye dados de baja)
                    ->whereRaw("{$expr} is not null")
                    ->whereRaw("{$expr} >= ? and {$expr} <= ?", [
                        \Carbon\Carbon::today()->toDateString(),
                        \Carbon\Carbon::today()->addDays(30)->toDateString(),
                    ])
                    ->whereRaw("COALESCE({$qty},0) > 0")
                    ->count();
            }
        } catch (\Throwable $e) {
        }

        try {
            if (Schema::hasColumn('sales', 'sunat_status')) {
                $a['sunat_rechazados'] = self::apply(DB::table('sales')->where('company_id', $tid), 'sales')
                    ->where('sunat_status', 'rechazado')->count();
            }
        } catch (\Throwable $e) {
        }

        try {
            if (Schema::hasTable('complaint_book')) {
                $a['reclamos'] = DB::table('complaint_book')->where('company_id', $tid)
                    ->where('status', 'pendiente')->count();
            }
        } catch (\Throwable $e) {
        }

        return $a;
    }

    // ═════════════════════════════════════════════════════════════════════
    // El mensaje de WhatsApp
    // ═════════════════════════════════════════════════════════════════════

    /**
     * Texto para el chat. Corto a propósito: el detalle vive en el enlace.
     *
     * Los iconos van al principio de línea y nunca solos: en WhatsApp Web
     * algunos no se pintan, y una línea que dependiera del emoji para
     * entenderse quedaría muda.
     */
    public static function toText(array $b, string $marca): string
    {
        $h = $b['hoy'];
        $l = [];

        $l[] = '🕐 *Resumen del mediodía* — ' . $marca;
        $l[] = '_' . ucfirst((string) $b['dia']) . ', corte ' . $h['corte'] . '_';
        $l[] = '';

        $l[] = '💰 Vendido hoy: *' . self::soles($h['total']) . '*'
            . ' en ' . self::plural($h['nro'], 'venta', 'ventas');
        if ($h['nro'] > 0) $l[] = '🎫 Ticket promedio: ' . self::soles($h['ticket']);

        // El veredicto del día, que es para lo que se lee este mensaje.
        if (! empty($b['ritmo']) && $b['ritmo']['variacion'] !== null) {
            $r = $b['ritmo'];
            $var = (float) $r['variacion'];
            if (abs($var) < 10) {
                $l[] = '📊 Vas en el ritmo de siempre (' . self::soles($r['promedio'])
                    . ' de media a esta hora).';
            } elseif ($var > 0) {
                $l[] = '📈 Vas *' . self::pct($var) . ' por encima* de un '
                    . $b['dia'] . ' normal a esta hora (' . self::soles($r['promedio']) . ').';
            } else {
                $l[] = '📉 Vas *' . self::pct(abs($var)) . ' por debajo* de un '
                    . $b['dia'] . ' normal a esta hora (' . self::soles($r['promedio']) . ').'
                    . ' Faltan ' . self::soles(abs((float) $r['diferencia'])) . ' para igualarlo.';
            }
        }

        // Caja: solo se menciona si está CERRADA, que es la anomalía. A
        // mediodía lo normal es que esté abierta y decirlo sería ruido.
        if (is_array($b['caja']) && array_key_exists('abierta', $b['caja']) && ! $b['caja']['abierta']) {
            $l[] = '🔒 No hay ninguna caja abierta en este momento.';
        }

        if (! empty($b['meta_mes'])) {
            $g = $b['meta_mes'];
            $l[] = ! empty($g['achieved'])
                ? '🎯 Meta del mes: *cumplida* (' . self::soles($g['month_to_date']) . ').'
                : '🎯 Meta del mes: ' . self::soles($g['month_to_date']) . ' de '
                    . self::soles($g['monthly']) . ' (' . self::pct($g['progress_pct'])
                    . ', esperado a hoy ' . self::pct($g['expected_pct']) . ').';
        }

        if (! empty($b['top'])) {
            $l[] = '';
            $l[] = '🏆 Lo más vendido hoy:';
            foreach (array_slice($b['top'], 0, 3) as $i => $t) {
                $l[] = '   ' . ($i + 1) . '. ' . $t['producto'] . ' — ' . self::unidades($t['unidades']) . ' u';
            }
        }

        $al = $b['alertas'];
        $pend = [];
        if ($al['reclamos'] > 0)         $pend[] = '📕 ' . self::plural($al['reclamos'], 'reclamo sin responder', 'reclamos sin responder');
        if ($al['sunat_rechazados'] > 0) $pend[] = '🧾 ' . self::plural($al['sunat_rechazados'], 'comprobante rechazado por SUNAT', 'comprobantes rechazados por SUNAT');
        if ($al['vencen_pronto'] > 0)    $pend[] = '⏳ ' . self::plural($al['vencen_pronto'], 'lote vence en 30 días', 'lotes vencen en 30 días');
        if ($al['quiebres'] > 0)         $pend[] = '📦 ' . self::plural($al['quiebres'], 'producto que repones se acabó', 'productos que repones se acabaron');

        if ($pend) {
            $l[] = '';
            $l[] = '⚠️ *Para esta tarde:*';
            foreach ($pend as $p) $l[] = '   ' . $p;
        }

        return implode("\n", $l);
    }

    // ═════════════════════════════════════════════════════════════════════
    // La página del enlace
    // ═════════════════════════════════════════════════════════════════════

    /**
     * Página del resumen, con el logo y el color de la empresa.
     *
     * Va con la marca de la botica y no con la del sistema porque el gerente
     * puede tener varias: abrir dos enlaces idénticos y no saber cuál es cuál
     * es el fallo que hace que se dejen de abrir.
     *
     * Layout con <table> e inline-styles, igual que el matutino: esta misma
     * plantilla tiene que poder mandarse por correo el día que se pida, y ahí
     * flex y <style> no existen.
     */
    public static function renderHtml(array $b, string $marca, ?string $accent = null, $logo = null): string
    {
        $t = Brand::theme($accent);
        $logoUri = Brand::logoDataUri($logo);

        $ink = '#0f172a'; $muted = '#64748b'; $mut2 = '#94a3b8';
        $line = '#e2e8f0'; $soft = '#f4f7fa';

        $esc = fn ($s) => htmlspecialchars((string) $s, ENT_QUOTES);
        $h = $b['hoy'];

        // ── Cabecera de marca ─────────────────────────────────────────────
        $sobre = $t['onAccent'];
        $titulo = '<div style="font:bold 11px Arial,sans-serif;letter-spacing:1px;color:' . $sobre . ';opacity:.78;">RESUMEN DEL MEDIODÍA</div>'
            . '<div style="font:bold 19px Arial,sans-serif;color:' . $sobre . ';margin-top:2px;">' . $esc($marca) . '</div>'
            . '<div style="font:normal 12.5px Arial,sans-serif;color:' . $sobre . ';opacity:.85;margin-top:3px;">'
            . $esc(ucfirst((string) $b['dia'])) . ' ' . $esc($b['fecha']) . ' · corte ' . $esc($h['corte']) . '</div>';

        $cabecera = $logoUri
            ? '<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;"><tr>'
                . '<td style="padding-right:14px;vertical-align:middle;">'
                . '<div style="width:52px;height:52px;background:#ffffff;border-radius:11px;border:1px solid rgba(0,0,0,.08);text-align:center;">'
                . '<img src="' . $logoUri . '" alt="" width="42" style="max-width:42px;max-height:42px;margin-top:5px;display:inline-block;">'
                . '</div></td><td style="vertical-align:middle;">' . $titulo . '</td></tr></table>'
            : $titulo;

        // ── El veredicto, arriba del todo ─────────────────────────────────
        $veredicto = '';
        if (! empty($b['ritmo']) && $b['ritmo']['variacion'] !== null) {
            $r = $b['ritmo'];
            $var = (float) $r['variacion'];
            if (abs($var) < 10) {
                $icono = '📊'; $frase = 'En el ritmo de siempre';
                $bg = '#f1f5f9'; $bd = $line; $col = $ink;
            } elseif ($var > 0) {
                $icono = '📈'; $frase = self::pct($var) . ' por encima de lo habitual';
                $bg = '#f0fdf6'; $bd = '#86efac'; $col = '#15803d';
            } else {
                $icono = '📉'; $frase = self::pct(abs($var)) . ' por debajo de lo habitual';
                $bg = '#fdf6ed'; $bd = '#fcd9a4'; $col = '#b45309';
            }
            $veredicto = '<div style="border:1px solid ' . $bd . ';background:' . $bg . ';border-radius:12px;padding:14px 16px;margin:0 0 12px;">'
                . '<div style="font:bold 15px Arial,sans-serif;color:' . $col . ';">' . $icono . ' ' . $frase . '</div>'
                . '<div style="font:normal 12px Arial,sans-serif;color:' . $muted . ';margin-top:4px;">'
                . 'Un ' . $esc($b['dia']) . ' normal a esta hora lleva ' . self::soles($r['promedio'])
                . ', promediando ' . (int) $r['dias'] . ' ' . ((int) $r['dias'] === 1 ? 'jornada' : 'jornadas') . ' comparables.'
                . '</div></div>';
        }

        // ── Tarjetas ──────────────────────────────────────────────────────
        $kpi = function ($label, $value, $sub, $col) use ($muted, $mut2, $line) {
            return '<td width="33.33%" valign="top" style="padding:5px;">'
                . '<div style="border:1px solid ' . $line . ';border-radius:12px;padding:12px 13px;">'
                . '<div style="font:bold 10px Arial,sans-serif;color:' . $muted . ';text-transform:uppercase;letter-spacing:.5px;">' . $label . '</div>'
                . '<div style="font:bold 20px Arial,sans-serif;color:' . $col . ';padding-top:3px;">' . $value . '</div>'
                . '<div style="font:normal 11px Arial,sans-serif;color:' . $mut2 . ';padding-top:1px;">' . $sub . '</div>'
                . '</div></td>';
        };

        $caja = $b['caja'];
        $cajaVal = ! is_array($caja) ? '—' : (empty($caja['abierta']) ? 'Cerrada' : 'Abierta');
        $cajaSub = is_array($caja) && ! empty($caja['abierta'])
            ? ('desde ' . ($caja['desde'] ?: '—') . (($caja['quien'] ?? null) ? ' · ' . $esc($caja['quien']) : ''))
            : 'ninguna sesión activa';

        $tarjetas = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 4px;"><tr>'
            . $kpi('Vendido hoy', self::soles($h['total']), self::plural($h['nro'], 'venta', 'ventas') . ' hasta ' . $h['corte'], $t['ink'])
            . $kpi('Ticket promedio', $h['nro'] > 0 ? self::soles($h['ticket']) : '—', 'por venta', $ink)
            . $kpi('Caja', $cajaVal, $cajaSub, is_array($caja) && ! empty($caja['abierta']) ? $t['ink'] : '#b45309')
            . '</tr></table>';

        // ── Meta del mes ──────────────────────────────────────────────────
        $meta = '';
        if (! empty($b['meta_mes'])) {
            $g = $b['meta_mes'];
            if (! empty($g['achieved'])) {
                $meta = '<div style="border:1px solid #86efac;background:#f0fdf6;border-radius:12px;padding:13px 15px;margin:12px 0 0;">'
                    . '<div style="font:bold 13px Arial;color:#15803d;">🎯 Meta del mes cumplida</div>'
                    . '<div style="font:normal 11px Arial;color:' . $muted . ';margin-top:4px;">Vendido '
                    . self::soles($g['month_to_date']) . ' sobre una meta de ' . self::soles($g['monthly']) . '.</div></div>';
            } else {
                $p = max(0, min(100, (float) $g['progress_pct']));
                $col = $g['progress_pct'] >= $g['expected_pct'] ? $t['ink'] : '#b45309';
                $meta = '<div style="border:1px solid ' . $line . ';border-radius:12px;padding:13px 15px;margin:12px 0 0;">'
                    . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>'
                    . '<td style="font:bold 10px Arial;color:' . $muted . ';text-transform:uppercase;letter-spacing:.5px;">🎯 Meta del mes</td>'
                    . '<td style="font:bold 12px Arial;color:' . $ink . ';text-align:right;">' . self::soles($g['month_to_date'])
                    . ' <span style="color:' . $mut2 . ';font-weight:normal;">de ' . self::soles($g['monthly']) . '</span></td>'
                    . '</tr></table>'
                    . '<div style="background:#eef2f7;border-radius:99px;height:9px;margin:9px 0 7px;"><div style="background:' . $col . ';border-radius:99px;height:9px;width:' . $p . '%;"></div></div>'
                    . '<div style="font:normal 11px Arial;color:' . $muted . ';">Avance ' . self::pct($g['progress_pct'])
                    . ' · esperado a hoy ' . self::pct($g['expected_pct'])
                    . ' · proyección ' . self::soles($g['projection']) . '</div></div>';
            }
        }

        // ── Top del día ───────────────────────────────────────────────────
        $top = '';
        if (! empty($b['top'])) {
            $filas = '';
            foreach ($b['top'] as $i => $x) {
                $bg = $i % 2 ? '#ffffff' : $soft;
                $filas .= '<tr style="background:' . $bg . ';">'
                    . '<td style="padding:8px 10px;font:bold 12px Arial;color:' . $t['ink'] . ';width:26px;">' . ($i + 1) . '</td>'
                    . '<td style="padding:8px 10px;font:normal 12px Arial;color:' . $ink . ';">' . $esc($x['producto']) . '</td>'
                    . '<td style="padding:8px 10px;font:bold 12px Arial;color:' . $ink . ';text-align:right;white-space:nowrap;">' . self::unidades($x['unidades']) . ' u</td>'
                    . '</tr>';
            }
            $top = '<div style="font:bold 13px Arial;color:' . $ink . ';margin:18px 0 6px;">🏆 Lo más vendido en lo que va del día</div>'
                . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ' . $line . ';border-radius:12px;border-collapse:collapse;overflow:hidden;">' . $filas . '</table>';
        }

        // ── Pendientes de la tarde ────────────────────────────────────────
        $al = $b['alertas'];
        $items = [];
        if ($al['reclamos'] > 0)         $items[] = ['📕', self::plural($al['reclamos'], 'reclamo sin responder', 'reclamos sin responder'), 'El plazo de INDECOPI corre desde que se registró.'];
        if ($al['sunat_rechazados'] > 0) $items[] = ['🧾', self::plural($al['sunat_rechazados'], 'comprobante rechazado por SUNAT', 'comprobantes rechazados por SUNAT'), 'Hay que corregirlos y reenviarlos.'];
        if ($al['vencen_pronto'] > 0)    $items[] = ['⏳', self::plural($al['vencen_pronto'], 'lote vence en 30 días', 'lotes vencen en 30 días'), 'Todavía se puede rotarlo o liquidarlo.'];
        if ($al['quiebres'] > 0)         $items[] = ['📦', self::plural($al['quiebres'], 'producto que repones se acabó', 'productos que repones se acabaron'), 'Con mínimo declarado y venta en los últimos 30 días: cada uno es una venta que se va a otra botica.'];

        $pendientes = '';
        if ($items) {
            $filas = '';
            foreach ($items as $i => [$ic, $tit, $sub]) {
                $bg = $i % 2 ? '#ffffff' : $soft;
                $filas .= '<tr style="background:' . $bg . ';">'
                    . '<td style="padding:9px 10px;font-size:15px;width:28px;vertical-align:top;">' . $ic . '</td>'
                    . '<td style="padding:9px 10px;">'
                    . '<div style="font:bold 12px Arial;color:' . $ink . ';">' . $esc($tit) . '</div>'
                    . '<div style="font:normal 11px Arial;color:' . $muted . ';margin-top:1px;">' . $esc($sub) . '</div>'
                    . '</td></tr>';
            }
            $pendientes = '<div style="font:bold 13px Arial;color:' . $ink . ';margin:18px 0 6px;">⚠️ Para esta tarde</div>'
                . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ' . $line . ';border-radius:12px;border-collapse:collapse;overflow:hidden;">' . $filas . '</table>';
        } else {
            $pendientes = '<div style="border:1px solid #86efac;background:#f0fdf6;border-radius:12px;padding:13px 15px;margin:18px 0 0;font:normal 12px Arial;color:#15803d;">'
                . '✅ Sin pendientes: no hay reclamos abiertos, comprobantes rechazados, lotes por vencer ni quiebres de stock.</div>';
        }

        $borde = $t['needsEdge'] ? 'border-bottom:1px solid ' . $line . ';' : '';

        return '<!doctype html><html lang="es"><head><meta charset="utf-8">'
            . '<meta name="viewport" content="width=device-width,initial-scale=1">'
            . '<meta name="robots" content="noindex,nofollow">'
            . '<title>Resumen del mediodía — ' . $esc($marca) . '</title></head>'
            . '<body style="margin:0;padding:0;background:#eef2f6;">'
            . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2f6;padding:20px 0;"><tr><td align="center">'
            . '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:94%;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 6px 24px rgba(15,23,42,.08);">'
            . '<tr><td style="background:linear-gradient(135deg,' . $t['accent'] . ',' . $t['accentDeep'] . ');background-color:' . $t['accent'] . ';padding:22px 24px;' . $borde . '">' . $cabecera . '</td></tr>'
            . '<tr><td style="padding:18px 20px 22px;">'
            . $veredicto . $tarjetas . $meta . $top . $pendientes
            . '<div style="font:normal 11px Arial,sans-serif;color:' . $mut2 . ';margin-top:18px;border-top:1px solid ' . $line . ';padding-top:12px;">'
            . 'Resumen automático de PjgFactSalud · se envía todos los días a las 12:30 (hora de Lima). '
            . 'Las cifras son las del momento en que se generó y no cambian al volver a abrir este enlace.</div>'
            . '</td></tr></table></td></tr></table></body></html>';
    }

    // ═════════════════════════════════════════════════════════════════════

    private function nombreDia(): string
    {
        try {
            return \Carbon\Carbon::today()->locale('es')->isoFormat('dddd');
        } catch (\Throwable $e) {
            return 'día';
        }
    }

    private static function soles($v): string
    {
        return 'S/ ' . number_format((float) $v, 2, '.', ',');
    }

    private static function pct($v): string
    {
        return number_format((float) $v, 1, '.', ',') . '%';
    }

    private static function unidades($v): string
    {
        return rtrim(rtrim(number_format((float) $v, 1, '.', ','), '0'), '.');
    }

    /**
     * «1 lote vence» y «3 lotes vencen», no «3 lote(s) vence(n)».
     *
     * Se pasan las dos formas enteras en vez de pegarle una «s» al final: en
     * castellano el número también arrastra al verbo, y ninguna regla mecánica
     * acierta con «vence/vencen» o «rechazado/rechazados».
     */
    private static function plural(int $n, string $singular, string $plural): string
    {
        return $n . ' ' . ($n === 1 ? $singular : $plural);
    }
}
