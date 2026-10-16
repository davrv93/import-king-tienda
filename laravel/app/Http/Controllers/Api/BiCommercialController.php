<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Models\MicroAppInstallation;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * BiCommercialController — microapp "BI Comercial" (bi-commercial).
 *
 * Paneles DESCRIPTIVOS y COMPARATIVOS del negocio: ventas por periodo,
 * categoría y producto, ticket promedio, horarios pico y metas. A diferencia
 * de Analítica 360 (que diagnostica y recomienda), aquí solo se describe y
 * compara lo que pasó — es el tablero comercial del día a día.
 *
 * Todo se calcula en PostgreSQL, tenant-scoped por company_id (lo resuelve el
 * middleware) y gated por instalación: si la empresa no tiene la app activa en
 * el MicroHub, responde 403 (defensa en profundidad además del gate del front).
 * No consume IA ni servicios externos.
 */
class BiCommercialController extends Controller
{
    use GeminiNarrator;

    private const SLUG = 'bi-commercial';

    // Estados de venta que NO cuentan (anulaciones), igual que Analytics360.
    private const VOID_STATUSES = ['cancelado', 'cancelada', 'anulado', 'anulada', 'void', 'cancelled'];

    // ── Endpoints ─────────────────────────────────────────────────────────────

    /** KPIs del periodo + comparación con el periodo anterior + meta mensual. */
    public function overview(Request $request)
    {
        if ($guard = $this->guard()) return $guard;
        $cid = $this->companyId();

        [$from, $to, $months] = $this->range($request);
        $span = (int) $to->diffInSeconds($from, true);
        $prevTo = (clone $from);
        $prevFrom = (clone $from)->subSeconds($span);

        $cur = $this->periodTotals($cid, $from, $to);
        $prev = $this->periodTotals($cid, $prevFrom, $prevTo);

        $ventas = $cur['ventas'];
        $tickets = $cur['tickets'];
        $unidades = $cur['unidades'];
        $revenue = $cur['revenue'];
        $cogs = $cur['cogs'];
        $utilidad = $revenue - $cogs;

        $pct = fn ($a, $b) => $b > 0 ? round(($a - $b) / $b * 100, 1) : null;

        // Meta mensual: fuente única compartida (tablero Metas de ventas →
        // meta del Dashboard → settings legado de esta app, en ese orden).
        $goal = null;
        $monthlyGoal = \App\Services\MonthlyGoal::get($cid);
        if ($monthlyGoal > 0) {
            $monthStart = Carbon::now()->startOfMonth();
            $mtd = $this->periodTotals($cid, $monthStart, Carbon::now())['ventas'];
            $daysIn = (int) Carbon::now()->daysInMonth;
            $dayOfMonth = (int) Carbon::now()->day;
            $goal = [
                'monthly'        => round($monthlyGoal, 2),
                'month_to_date'  => round($mtd, 2),
                'progress_pct'   => round($mtd / $monthlyGoal * 100, 1),
                'expected_pct'   => round($dayOfMonth / $daysIn * 100, 1),
                'projection'     => $dayOfMonth > 0 ? round($mtd / $dayOfMonth * $daysIn, 2) : 0.0,
            ];
        }

        return response()->json([
            'period' => ['months' => $months, 'from' => $from->toDateString(), 'to' => $to->toDateString()],
            'kpis' => [
                'ventas_total'      => round($ventas, 2),
                'tickets'           => $tickets,
                'ticket_promedio'   => $tickets > 0 ? round($ventas / $tickets, 2) : 0,
                'unidades_vendidas' => round($unidades, 2),
                'items_por_ticket'  => $tickets > 0 ? round($unidades / $tickets, 2) : 0,
                'utilidad_bruta'    => round($utilidad, 2),
                'margen_bruto_pct'  => $revenue > 0 ? round($utilidad / $revenue * 100, 1) : 0,
            ],
            'compare' => [
                'ventas_pct'          => $pct($ventas, $prev['ventas']),
                'tickets_pct'         => $pct($tickets, $prev['tickets']),
                'ticket_promedio_pct' => $pct(
                    $tickets > 0 ? $ventas / $tickets : 0,
                    $prev['tickets'] > 0 ? $prev['ventas'] / $prev['tickets'] : 0
                ),
                'unidades_pct'        => $pct($unidades, $prev['unidades']),
                'prev_from'           => $prevFrom->toDateString(),
                'prev_to'             => $prevTo->toDateString(),
            ],
            'goal' => $goal,
        ]);
    }

    /** Serie mensual: ventas, tickets, unidades y ticket promedio. */
    public function byPeriod(Request $request)
    {
        if ($guard = $this->guard()) return $guard;
        $cid = $this->companyId();
        [$from, $to] = $this->range($request);

        $rows = DB::select(
            "SELECT to_char(s.created_at, 'YYYY-MM') AS ym,
                    COALESCE(SUM(s.total),0) AS total,
                    COUNT(*) AS tickets
             FROM sales s
             WHERE s.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
             GROUP BY ym ORDER BY ym",
            [$cid, $from, $to]
        );

        $units = [];
        foreach (DB::select(
            "SELECT to_char(s.created_at, 'YYYY-MM') AS ym, COALESCE(SUM(si.qty),0) AS u
             FROM sale_items si JOIN sales s ON s.id = si.sale_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
             GROUP BY ym",
            [$cid, $from, $to]
        ) as $r) {
            $units[$r->ym] = (float) $r->u;
        }

        $series = array_map(fn ($r) => [
            'month'           => $r->ym,
            'total'           => round((float) $r->total, 2),
            'tickets'         => (int) $r->tickets,
            'unidades'        => $units[$r->ym] ?? 0,
            'ticket_promedio' => $r->tickets > 0 ? round((float) $r->total / (int) $r->tickets, 2) : 0,
        ], $rows);

        return response()->json(['series' => $series]);
    }

    /** Ventas agrupadas por categoría (participación del total). */
    public function byCategory(Request $request)
    {
        if ($guard = $this->guard()) return $guard;
        $cid = $this->companyId();
        [$from, $to] = $this->range($request);

        $rows = DB::select(
            "SELECT COALESCE(c.name, 'Sin categoría') AS category,
                    COALESCE(SUM(si.total),0) AS revenue,
                    COALESCE(SUM(si.qty),0) AS unidades,
                    COUNT(DISTINCT s.id) AS tickets
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             LEFT JOIN products p ON p.id = si.product_id
             LEFT JOIN categories c ON c.id = p.category_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
             GROUP BY category ORDER BY revenue DESC",
            [$cid, $from, $to]
        );

        $total = array_sum(array_map(fn ($r) => (float) $r->revenue, $rows));
        $items = array_map(fn ($r) => [
            'category'  => $r->category,
            'revenue'   => round((float) $r->revenue, 2),
            'unidades'  => round((float) $r->unidades, 2),
            'tickets'   => (int) $r->tickets,
            'share_pct' => $total > 0 ? round((float) $r->revenue / $total * 100, 1) : 0,
        ], $rows);

        return response()->json(['total' => round($total, 2), 'categories' => $items]);
    }

    /** Top productos por ingreso, con unidades y margen. */
    public function topProducts(Request $request)
    {
        if ($guard = $this->guard()) return $guard;
        $cid = $this->companyId();
        [$from, $to] = $this->range($request);
        $limit = max(5, min(100, (int) $request->query('limit', 25)));

        $rows = DB::select(
            "SELECT p.id, p.name,
                    COALESCE(SUM(si.qty),0) AS unidades,
                    COALESCE(SUM(si.total),0) AS revenue,
                    COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0) AS cogs
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             JOIN products p ON p.id = si.product_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
             GROUP BY p.id, p.name
             ORDER BY revenue DESC
             LIMIT {$limit}",
            [$cid, $from, $to]
        );

        $items = array_map(function ($r) {
            $revenue = (float) $r->revenue;
            $cogs = (float) $r->cogs;
            return [
                'id'         => (int) $r->id,
                'name'       => $r->name,
                'unidades'   => round((float) $r->unidades, 2),
                'revenue'    => round($revenue, 2),
                'utilidad'   => round($revenue - $cogs, 2),
                'margen_pct' => $revenue > 0 ? round(($revenue - $cogs) / $revenue * 100, 1) : null,
            ];
        }, $rows);

        return response()->json(['products' => $items]);
    }

    /** Horarios pico: ventas por hora del día (0-23) y por día de semana (0-6). */
    public function peakHours(Request $request)
    {
        if ($guard = $this->guard()) return $guard;
        $cid = $this->companyId();
        [$from, $to] = $this->range($request);

        $byHour = array_fill(0, 24, ['total' => 0.0, 'tickets' => 0]);
        foreach (DB::select(
            "SELECT EXTRACT(hour FROM s.created_at)::int AS h,
                    COALESCE(SUM(s.total),0) AS total, COUNT(*) AS tickets
             FROM sales s
             WHERE s.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
             GROUP BY h",
            [$cid, $from, $to]
        ) as $r) {
            $byHour[(int) $r->h] = ['total' => round((float) $r->total, 2), 'tickets' => (int) $r->tickets];
        }

        $byWeekday = array_fill(0, 7, ['total' => 0.0, 'tickets' => 0]);
        foreach (DB::select(
            "SELECT EXTRACT(dow FROM s.created_at)::int AS d,
                    COALESCE(SUM(s.total),0) AS total, COUNT(*) AS tickets
             FROM sales s
             WHERE s.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
             GROUP BY d",
            [$cid, $from, $to]
        ) as $r) {
            $byWeekday[(int) $r->d] = ['total' => round((float) $r->total, 2), 'tickets' => (int) $r->tickets];
        }

        $hours = [];
        foreach ($byHour as $h => $v) $hours[] = ['hour' => $h, 'total' => $v['total'], 'tickets' => $v['tickets']];
        $weekdays = [];
        foreach ($byWeekday as $d => $v) $weekdays[] = ['dow' => $d, 'total' => $v['total'], 'tickets' => $v['tickets']];

        // Breakdown COHERENTE con el preset: la dimensión de la gráfica sigue al
        // filtro elegido — Hoy→horas, Semana→días de semana, Mes→días del mes,
        // Año→meses. Así la leyenda siempre corresponde a lo que se está evaluando.
        $preset = (string) $request->query('preset', '');
        $breakdown = ['dim' => 'dow', 'items' => $weekdays];
        if ($preset === 'day') {
            $breakdown = ['dim' => 'hour', 'items' => $hours];
        } elseif ($preset === 'month' || $preset === 'year') {
            $expr = $preset === 'month' ? 'day' : 'month';
            $n    = $preset === 'month' ? 31 : 12;
            $buckets = array_fill(1, $n, ['total' => 0.0, 'tickets' => 0]);
            foreach (DB::select(
                "SELECT EXTRACT($expr FROM s.created_at)::int AS k,
                        COALESCE(SUM(s.total),0) AS total, COUNT(*) AS tickets
                 FROM sales s
                 WHERE s.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
                 GROUP BY k",
                [$cid, $from, $to]
            ) as $r) {
                if (isset($buckets[(int) $r->k])) {
                    $buckets[(int) $r->k] = ['total' => round((float) $r->total, 2), 'tickets' => (int) $r->tickets];
                }
            }
            $items = [];
            foreach ($buckets as $k => $v) $items[] = ['key' => $k, 'total' => $v['total'], 'tickets' => $v['tickets']];
            $breakdown = ['dim' => $preset === 'month' ? 'dom' : 'month', 'items' => $items];
        }

        return response()->json(['hours' => $hours, 'weekdays' => $weekdays, 'breakdown' => $breakdown, 'preset' => $preset]);
    }

    /**
     * Informe del último mes completo, en texto listo para WhatsApp: el dueño
     * lo copia y lo comparte con su socio/contador sin armar nada.
     */
    public function monthlyReport(Request $request)
    {
        if ($guard = $this->guard()) return $guard;
        $cid = $this->companyId();

        $monthStart = Carbon::now()->subMonthNoOverflow()->startOfMonth();
        $monthEnd = (clone $monthStart)->endOfMonth();
        $prevStart = (clone $monthStart)->subMonthNoOverflow();
        $prevEnd = (clone $prevStart)->endOfMonth();

        $cur = $this->periodTotals($cid, $monthStart, $monthEnd);
        $prev = $this->periodTotals($cid, $prevStart, $prevEnd);
        $growth = $prev['ventas'] > 0 ? round(($cur['ventas'] - $prev['ventas']) / $prev['ventas'] * 100, 1) : null;

        $topProducts = DB::select(
            "SELECT p.name, COALESCE(SUM(si.total),0) AS revenue
             FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN products p ON p.id = si.product_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
             GROUP BY p.name ORDER BY revenue DESC LIMIT 5",
            [$cid, $monthStart, $monthEnd]
        );
        $topCat = DB::selectOne(
            "SELECT COALESCE(c.name,'Sin categoría') AS name, COALESCE(SUM(si.total),0) AS revenue
             FROM sale_items si JOIN sales s ON s.id = si.sale_id
             LEFT JOIN products p ON p.id = si.product_id LEFT JOIN categories c ON c.id = p.category_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}
             GROUP BY COALESCE(c.name,'Sin categoría') ORDER BY revenue DESC LIMIT 1",
            [$cid, $monthStart, $monthEnd]
        );
        $peak = DB::selectOne(
            "SELECT EXTRACT(dow FROM created_at)::int AS d, COALESCE(SUM(total),0) AS t
             FROM sales WHERE company_id = ? AND created_at BETWEEN ? AND ? AND {$this->notVoid()}
             GROUP BY d ORDER BY t DESC LIMIT 1",
            [$cid, $monthStart, $monthEnd]
        );

        $dias = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
        $mes = ucfirst($monthStart->locale('es')->translatedFormat('F Y'));
        $utilidad = $cur['revenue'] - $cur['cogs'];
        $margen = $cur['revenue'] > 0 ? round($utilidad / $cur['revenue'] * 100, 1) : 0;

        // Informe determinístico (siempre disponible), formato WhatsApp.
        $lines = [];
        $lines[] = "📊 *Informe {$mes}*";
        $lines[] = '';
        $lines[] = '💵 Ventas: S/ ' . number_format($cur['ventas'], 2) . ($growth !== null ? ' (' . ($growth >= 0 ? '▲ +' : '▼ ') . $growth . '% vs mes anterior)' : '');
        $lines[] = '🧾 Tickets: ' . number_format($cur['tickets']) . ' · Ticket promedio: S/ ' . number_format($cur['tickets'] > 0 ? $cur['ventas'] / $cur['tickets'] : 0, 2);
        $lines[] = '📈 Utilidad bruta: S/ ' . number_format($utilidad, 2) . " (margen {$margen}%)";
        if ($topProducts) {
            $lines[] = '';
            $lines[] = '🏆 *Top productos:*';
            foreach ($topProducts as $i => $tp) {
                $lines[] = ($i + 1) . '. ' . $tp->name . ' — S/ ' . number_format((float) $tp->revenue, 2);
            }
        }
        if ($topCat) $lines[] = '⭐ Categoría líder: ' . $topCat->name . ' (S/ ' . number_format((float) $topCat->revenue, 2) . ')';
        if ($peak) $lines[] = '📅 Día más fuerte: ' . ($dias[(int) $peak->d] ?? $peak->d) . ' (S/ ' . number_format((float) $peak->t, 2) . ')';
        $text = implode("\n", $lines);

        // Comentario del analista (IA con contexto controlado; opcional).
        $comment = $this->narrate(
            'el analista comercial de una botica peruana',
            [
                'mes' => $mes,
                'ventas' => round($cur['ventas'], 2), 'crecimiento_pct' => $growth,
                'tickets' => $cur['tickets'], 'margen_pct' => $margen,
                'top_producto' => $topProducts[0]->name ?? null,
                'categoria_lider' => $topCat->name ?? null,
            ],
            'escribe un comentario de 2 oraciones para cerrar el informe mensual: qué destacar y qué vigilar el próximo mes.'
        );
        if ($comment) {
            $text .= "\n\n💬 " . $comment;
        }

        return response()->json([
            'month' => $monthStart->format('Y-m'),
            'text'  => $text,
            'ai'    => (bool) $comment,
        ]);
    }

    // ── Infraestructura ───────────────────────────────────────────────────────

    /** Totales de un rango: ventas/tickets (sales) + unidades/revenue/cogs (items). */
    private function periodTotals(int $cid, Carbon $from, Carbon $to): array
    {
        $s = DB::selectOne(
            "SELECT COALESCE(SUM(total),0) AS ventas, COUNT(*) AS tickets
             FROM sales WHERE company_id = ? AND created_at BETWEEN ? AND ? AND {$this->notVoid()}",
            [$cid, $from, $to]
        );
        $i = DB::selectOne(
            "SELECT COALESCE(SUM(si.qty),0) AS unidades,
                    COALESCE(SUM(si.total),0) AS revenue,
                    COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0) AS cogs
             FROM sale_items si
             JOIN sales s ON s.id = si.sale_id
             LEFT JOIN products p ON p.id = si.product_id
             WHERE si.company_id = ? AND s.created_at BETWEEN ? AND ? AND {$this->notVoid('s')}",
            [$cid, $from, $to]
        );
        return [
            'ventas'   => (float) $s->ventas,
            'tickets'  => (int) $s->tickets,
            'unidades' => (float) $i->unidades,
            'revenue'  => (float) $i->revenue,
            'cogs'     => (float) $i->cogs,
        ];
    }

    /** Cláusula "no anulado" reutilizable (con alias opcional de la tabla sales). */
    private function notVoid(string $alias = ''): string
    {
        $col = ($alias ? $alias . '.' : '') . 'status';
        return "COALESCE(lower({$col}),'') NOT IN ('" . implode("','", self::VOID_STATUSES) . "')";
    }

    /** Rango [from, to, months] a partir del query param months (1..36). */
    private function range(Request $request): array
    {
        // Preset de periodo (día/semana/mes/año) para evaluar los horarios en la
        // ventana elegida; si no viene, se usa la ventana clásica de N meses.
        $preset = (string) $request->query('preset', '');
        $to = Carbon::now();
        if (in_array($preset, ['day', 'week', 'month', 'year'], true)) {
            $from = match ($preset) {
                'day'   => $to->copy()->startOfDay(),
                'week'  => $to->copy()->startOfWeek(Carbon::MONDAY),
                'month' => $to->copy()->startOfMonth(),
                'year'  => $to->copy()->startOfYear(),
            };
            $months = max(1, (int) ceil(max(1, (int) $from->diffInDays($to, true)) / 30));
            return [$from, $to, $months];
        }
        $months = max(1, min(36, (int) $request->query('months', 12)));
        $from = (clone $to)->subMonthsNoOverflow($months);
        return [$from, $to, $months];
    }

    /** Configuración de la instalación de esta app en la empresa (settings JSON). */
    private function settings(int $cid): array
    {
        $row = DB::table('core_app_installations')
            ->where('company_id', $cid)
            ->where('app_slug', self::SLUG)
            ->value('settings');
        if (! $row) return [];
        $decoded = is_array($row) ? $row : json_decode((string) $row, true);
        return is_array($decoded) ? $decoded : [];
    }

    private function companyId(): int
    {
        return (int) (app()->bound('tenant') ? (app('tenant')->id ?? 0) : 0);
    }

    /** 400 si no hay tenant; 403 si la app no está instalada+activa. */
    private function guard()
    {
        if (! $this->companyId()) {
            return response()->json(['message' => 'Empresa no resuelta.'], 400);
        }
        $installed = MicroAppInstallation::where('app_slug', self::SLUG)
            ->where('status', 'active')->exists();
        if (! $installed) {
            return response()->json([
                'message' => 'BI Comercial no está instalada o activa en tu empresa. Instálala desde Aplicaciones.',
                'code'    => 'app_not_installed',
            ], 403);
        }
        return null;
    }
}
