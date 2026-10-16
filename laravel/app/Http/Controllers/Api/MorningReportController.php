<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\ProductoVigente;
use App\Support\StockRiesgo;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;

/**
 * Reporte matutino ("Dashboard Inteligente"): resumen diario del negocio.
 * Métricas company-scoped (DB::table no aplica el scope de Eloquent, así que se
 * filtra company_id a mano). Consumido por la vista in-app y por el comando
 * programado que lo envía por correo cada mañana.
 */
class MorningReportController extends Controller
{
    use \App\Support\BelongsToBranch;

    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    public function brief(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        return response()->json($this->buildBrief($tid));
    }

    /**
     * Destinatarios del reporte: REPORT_EMAIL (uno o varios correos separados por
     * coma/;/espacio) y, si no está configurado, los usuarios de la empresa con
     * correo. Reutilizado por el botón y por el comando programado.
     */
    public static function resolveRecipients(int $tid): array
    {
        $list = [];

        // 0º El correo escrito en la PANTALLA del reporte matutino (lo edita el
        // dueño ahí mismo, sin entrar a Configuración). Si lo puso, manda.
        if (class_exists(\App\Support\GlobalSetting::class)) {
            $propio = trim((string) \App\Support\GlobalSetting::get("report.c{$tid}.email"));
            foreach (preg_split('/[,;\s]+/', $propio) as $e) {
                $e = trim($e);
                if ($e !== '' && filter_var($e, FILTER_VALIDATE_EMAIL)) $list[] = $e;
            }
            if ($list) return array_values(array_unique($list));
        }

        // 1º El correo de la EMPRESA (Configuración → Datos de la empresa).
        //
        // Va primero a propósito: es el dato que el boticario ve y edita él
        // mismo. Antes mandaba el orden inverso —una variable de entorno del
        // servidor— y cambiar el destinatario obligaba a entrar por SSH, así
        // que en la práctica nadie lo cambiaba y el reporte iba a quien se
        // configuró el primer día.
        if (Schema::hasTable('companies') && Schema::hasColumn('companies', 'email')) {
            $correoEmpresa = trim((string) DB::table('companies')->where('id', $tid)->value('email'));
            foreach (preg_split('/[,;\s]+/', $correoEmpresa) as $e) {
                $e = trim($e);
                if ($e !== '' && filter_var($e, FILTER_VALIDATE_EMAIL)) $list[] = $e;
            }
        }

        // 2º Respaldo: la variable del servidor, para instancias donde la
        // empresa aún no cargó su correo.
        if (! $list) {
            $env = (string) env('REPORT_EMAIL', '');
            foreach (preg_split('/[,;\s]+/', $env) as $e) {
                $e = trim($e);
                if ($e !== '' && filter_var($e, FILTER_VALIDATE_EMAIL)) $list[] = $e;
            }
        }

        // 3º Último recurso: los usuarios de la empresa con correo.
        if (! $list) {
            $list = DB::table('users')->where('company_id', $tid)
                ->whereNotNull('email')->where('email', '<>', '')->pluck('email')->all();
        }

        return array_values(array_unique($list));
    }

    /** POST /reports/morning-brief/send — envía el reporte de la empresa activa por correo (botón UI). */
    public function sendEmail(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $recipients = self::resolveRecipients($tid);
        if (! $recipients) return response()->json(['ok' => false, 'message' => 'No hay destinatarios configurados.'], 422);
        try {
            $co = DB::table('companies')->where('id', $tid)->first();
            $marca = $co->nombre_comercial ?? $co->razon_social ?? 'Tu negocio';
            $brief = $this->buildBrief($tid);
            $html = self::renderHtml($brief, $marca);
            Mail::send('emails.morning', ['html' => $html, 'text' => self::toText($brief)], function ($m) use ($recipients, $marca) {
                $m->to($recipients)->subject(((now()->hour >= 18 || now()->hour < 5) ? '🌙 Reporte nocturno — ' : '☀️ Reporte matutino — ') . $marca);
            });
            self::registrarEnvio($tid, 'correo', $recipients, true);
            return response()->json(['ok' => true, 'sent_to' => $recipients, 'count' => count($recipients)]);
        } catch (\Throwable $e) {
            self::registrarEnvio($tid, 'correo', $recipients ?? [], false, $e->getMessage());
            return response()->json(['ok' => false, 'message' => 'No se pudo enviar el correo: ' . $e->getMessage()], 500);
        }
    }

    /** GET /reports/morning-brief/config — correo destino y si está programado. */
    public function config(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $propio = class_exists(\App\Support\GlobalSetting::class)
            ? trim((string) \App\Support\GlobalSetting::get("report.c{$tid}.email")) : '';

        $hora = class_exists(\App\Support\GlobalSetting::class)
            ? trim((string) \App\Support\GlobalSetting::get("report.c{$tid}.hora")) : '';
        return response()->json([
            'email'        => $propio,
            'programado'   => $this->programado($tid),
            'hora'         => $hora ?: '07:15',   // hora de Lima, HH:MM
            'destinatarios' => self::resolveRecipients($tid),
        ]);
    }

    /** PUT /reports/morning-brief/config {email, programado} */
    public function saveConfig(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! class_exists(\App\Support\GlobalSetting::class)) {
            return response()->json(['message' => 'No disponible en esta instalación.'], 422);
        }

        if ($request->has('email')) {
            $correo = trim((string) $request->input('email', ''));
            // Se aceptan varios separados por coma; se validan uno a uno.
            $limpios = [];
            foreach (preg_split('/[,;\s]+/', $correo) as $e) {
                $e = trim($e);
                if ($e === '') continue;
                if (! filter_var($e, FILTER_VALIDATE_EMAIL)) {
                    return response()->json(['message' => "«{$e}» no es un correo válido."], 422);
                }
                $limpios[] = $e;
            }
            \App\Support\GlobalSetting::set("report.c{$tid}.email", implode(', ', $limpios));
        }

        if ($request->has('programado')) {
            \App\Support\GlobalSetting::set("report.c{$tid}.auto", $request->boolean('programado') ? '1' : '0');
        }

        if ($request->has('hora')) {
            $hora = trim((string) $request->input('hora', ''));
            // Se acepta HH:MM (24h). Vacío = sin hora propia (usa la del sistema).
            if ($hora !== '' && ! preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $hora)) {
                return response()->json(['message' => 'La hora debe tener el formato HH:MM (24 horas), por ejemplo 22:30.'], 422);
            }
            \App\Support\GlobalSetting::set("report.c{$tid}.hora", $hora);
        }

        return response()->json([
            'ok'         => true,
            'email'      => trim((string) \App\Support\GlobalSetting::get("report.c{$tid}.email")),
            'programado' => $this->programado($tid),
            'hora'       => trim((string) \App\Support\GlobalSetting::get("report.c{$tid}.hora")) ?: '07:15',
        ]);
    }

    /** ¿El envío automático diario está encendido? Por defecto SÍ (histórico). */
    public static function programadoDe(int $tid): bool
    {
        if (! class_exists(\App\Support\GlobalSetting::class)) return true;
        $v = \App\Support\GlobalSetting::get("report.c{$tid}.auto");
        return $v === null || $v === '' || $v === '1';
    }

    private function programado(int $tid): bool
    {
        return self::programadoDe($tid);
    }

    /**
     * Deja constancia de un envío del reporte (correo o WhatsApp). Se guarda un
     * log ligero por empresa en GlobalSetting: los últimos 60 envíos, con fecha,
     * canal, destinatarios y si salió o falló. Nunca lanza.
     */
    public static function registrarEnvio(int $tid, string $canal, array $destinatarios, bool $ok, ?string $error = null): void
    {
        if (! class_exists(\App\Support\GlobalSetting::class)) return;
        try {
            $clave = "report.c{$tid}.log";
            $log = json_decode((string) \App\Support\GlobalSetting::get($clave), true);
            if (! is_array($log)) $log = [];
            array_unshift($log, [
                'ts'    => now()->toIso8601String(),
                'canal' => $canal,
                'dest'  => array_values($destinatarios),
                'ok'    => $ok,
                'error' => $error ? mb_substr($error, 0, 200) : null,
            ]);
            \App\Support\GlobalSetting::set($clave, json_encode(array_slice($log, 0, 60), JSON_UNESCAPED_UNICODE));
        } catch (\Throwable $e) {
            // el log es secundario: jamás rompe el envío
        }
    }

    /** GET /reports/morning-brief/history — los últimos envíos de la empresa. */
    public function historial(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! class_exists(\App\Support\GlobalSetting::class)) return response()->json(['envios' => []]);

        $log = json_decode((string) \App\Support\GlobalSetting::get("report.c{$tid}.log"), true);
        return response()->json(['envios' => is_array($log) ? $log : []]);
    }

    /** Devuelve el resumen como array (reutilizado por el comando de correo). */
    public function buildBrief(int $tid): array
    {
        $ayer   = \Carbon\Carbon::yesterday()->toDateString();
        $desde30 = \Carbon\Carbon::today()->subDays(30);
        $noAnulada = fn ($q) => Schema::hasColumn('sales', 'status') ? $q->where('sales.status', '<>', 'anulada')->where('sales.status', '<>', 'anulado') : $q;

        // ── Sucursal activa (FASE 2) ─────────────────────────────────────────
        // Una sola regla, la misma del resto del módulo: si hay sucursal
        // activa el reporte es de esa sucursal; si no la hay, es de la empresa
        // entera. Cuando esto lo llama la PANTALLA, el middleware ya resolvió
        // la sucursal del usuario y el resumen sale filtrado. Cuando lo llama
        // el comando programado de las 07:15 no hay petición ni sucursal, así
        // que app('branch_id') es null, el helper no filtra y el correo diario
        // sigue siendo exactamente el de siempre: consolidado.
        $sucursal = app()->has('branch') ? app('branch') : null;
        $porSucursal = fn ($q) => self::apply($q, 'sales');

        // 1) Ventas de ayer
        $v = $noAnulada($porSucursal(DB::table('sales')->where('company_id', $tid))->whereDate('created_at', $ayer))
            ->selectRaw('COUNT(*) as n, COALESCE(SUM(total),0) as t')->first();
        $ventasAyer = ['fecha' => $ayer, 'nro' => (int) ($v->n ?? 0), 'total' => round((float) ($v->t ?? 0), 2)];

        // 2) Productos agotados y 3) por agotarse — solo productos vigentes (excluye
        // dados de baja), con el criterio configurable de riesgo (umbral % + sin lote).
        $cfg = StockRiesgo::cfg($tid);
        $agotados = DB::table('products')->where('company_id', $tid)
            ->whereRaw(ProductoVigente::sql(''))
            ->whereRaw(StockRiesgo::sqlLotes('products', $cfg))
            ->whereRaw('COALESCE(stock,0) <= 0')->count();
        $porAgotarse = DB::table('products')->where('company_id', $tid)
            ->whereRaw(ProductoVigente::sql(''))
            ->whereRaw(StockRiesgo::sqlLotes('products', $cfg))
            ->whereRaw('COALESCE(stock,0) > 0')
            ->whereRaw(StockRiesgo::sqlBajo('products', $cfg))
            ->orderByRaw('COALESCE(stock,0) asc')->limit(10)->pluck('name');

        // 4) Productos por vencer (≤ 90 días) — lotes con stock, scoped por producto
        $porVencer = ['nro' => 0, 'detalle' => []];
        if (Schema::hasTable('product_lots')) {
            $expr = Schema::hasColumn('product_lots', 'expiry_date') ? 'COALESCE(l.expiry_date, l.expiry)' : 'l.expiry';
            $qtyCol = Schema::hasColumn('product_lots', 'qty_available') ? 'l.qty_available' : (Schema::hasColumn('product_lots', 'stock') ? 'l.stock' : 'l.qty');
            $lots = DB::table('product_lots as l')->join('products as p', 'p.id', '=', 'l.product_id')
                ->where('p.company_id', $tid)
                ->whereRaw(ProductoVigente::sql('p')) // solo productos vigentes (excluye dados de baja)
                ->whereRaw("{$expr} is not null")
                ->whereRaw("{$expr} >= ? and {$expr} <= ?", [\Carbon\Carbon::today()->toDateString(), \Carbon\Carbon::today()->addDays(90)->toDateString()])
                ->whereRaw("COALESCE({$qtyCol},0) > 0")
                ->selectRaw("p.name, {$expr} as vence, COALESCE({$qtyCol},0) as stock")
                ->orderByRaw("{$expr} asc")->limit(60)->get();
            $porVencer['nro'] = $lots->count();
            $porVencer['detalle'] = $lots->take(8)->map(fn ($x) => [
                'producto' => $x->name, 'vence' => (string) $x->vence, 'stock' => (float) $x->stock,
                'dias' => (int) \Carbon\Carbon::today()->diffInDays(\Carbon\Carbon::parse($x->vence), false),
            ])->all();
        }

        // 5) Margen promedio (últimos 30 días) desde sale_items × products.cost
        $margen = null;
        if (Schema::hasTable('sale_items')) {
            $priceCol = Schema::hasColumn('sale_items', 'unit_price') ? 'si.unit_price' : 'si.price';
            $qtyCol   = Schema::hasColumn('sale_items', 'qty') ? 'si.qty' : 'si.quantity';
            $m = $noAnulada($porSucursal(DB::table('sale_items as si')
                ->join('sales', 'sales.id', '=', 'si.sale_id')
                ->join('products as p', 'p.id', '=', 'si.product_id')
                ->where('sales.company_id', $tid))
                ->where('sales.created_at', '>=', $desde30))
                ->selectRaw("COALESCE(SUM({$qtyCol} * {$priceCol}),0) as ingreso, COALESCE(SUM({$qtyCol} * COALESCE(p.cost,0)),0) as costo")->first();
            $ing = (float) ($m->ingreso ?? 0);
            $margen = $ing > 0 ? round((($ing - (float) ($m->costo ?? 0)) / $ing) * 100, 1) : null;
        }

        // 6) Clientes nuevos (últimos 7 días) y 7) recurrentes (≥2 compras)
        $clientesNuevos = 0;
        if (Schema::hasTable('customers') && Schema::hasColumn('customers', 'created_at')) {
            $clientesNuevos = DB::table('customers')->where('company_id', $tid)
                ->where('created_at', '>=', \Carbon\Carbon::today()->subDays(7))->count();
        }
        $recurrentes = 0;
        if (Schema::hasColumn('sales', 'customer_id')) {
            // Subconsulta cruda: el helper de sucursal no puede entrar aquí,
            // así que la condición se arma a mano. $branchSql sale de un
            // entero casteado, nunca del texto de la petición.
            $branchId = app()->has('branch_id') ? app('branch_id') : null;
            $branchSql = $branchId ? ' and branch_id = ' . (int) $branchId : '';
            $recurrentes = DB::table(DB::raw("(select customer_id from sales where company_id = {$tid}{$branchSql} and customer_id is not null group by customer_id having count(*) >= 2) as r"))->count();
        }

        // 8) Top 10 productos vendidos (últimos 30 días)
        $top = [];
        if (Schema::hasTable('sale_items')) {
            $qtyCol = Schema::hasColumn('sale_items', 'qty') ? 'si.qty' : 'si.quantity';
            $top = $noAnulada($porSucursal(DB::table('sale_items as si')
                ->join('sales', 'sales.id', '=', 'si.sale_id')
                ->join('products as p', 'p.id', '=', 'si.product_id')
                ->where('sales.company_id', $tid))
                ->where('sales.created_at', '>=', $desde30))
                ->selectRaw("p.name, SUM({$qtyCol}) as unidades")
                ->groupBy('p.name')->orderByDesc('unidades')->limit(10)->get()
                ->map(fn ($x) => ['producto' => $x->name, 'unidades' => (float) $x->unidades])->all();
        }

        // 9) Meta del mes (misma meta que Dashboard y BI Comercial)
        $mtd = $noAnulada($porSucursal(DB::table('sales')->where('company_id', $tid))
            ->where('created_at', '>=', \Carbon\Carbon::now()->startOfMonth()))
            ->selectRaw('COALESCE(SUM(total),0) as t')->first();
        $metaMes = \App\Services\MonthlyGoal::block($tid, (float) ($mtd->t ?? 0));

        return [
            'generado' => now()->toIso8601String(),
            'meta_mes'           => $metaMes,   // null si la empresa no configuró meta
            'ventas_ayer'        => $ventasAyer,
            'agotados'           => $agotados,
            'por_agotarse'       => ['nro' => $porAgotarse->count(), 'detalle' => $porAgotarse->all()],
            'por_vencer'         => $porVencer,
            'margen_promedio'    => $margen,      // % o null si no hay ventas
            'clientes_nuevos'    => $clientesNuevos,
            'clientes_recurrentes' => $recurrentes,
            'top10'              => $top,
            // Qué ámbito cubren estas cifras. null = la empresa entera, que es
            // lo que manda el correo programado. Si no se dijera, un resumen
            // de un solo local y uno de toda la empresa se leen idénticos.
            'sucursal'           => $sucursal ? [
                'id'   => (int) ($sucursal->id ?? 0),
                'code' => (string) ($sucursal->code ?? ''),
                'name' => (string) ($sucursal->name ?? ''),
            ] : null,
        ];
    }

    /** Versión de texto plano para el correo. */
    public static function toText(array $b): string
    {
        $l = [];
        $l[] = ((now()->hour >= 18 || now()->hour < 5) ? 'Buenas noches.' : 'Buenos días.') . ' Resumen de tu botica:';
        // Sin esta línea, el resumen de UN local y el de la empresa entera se
        // leen exactamente igual, y el dueño cuadra caja contra el número que
        // no es.
        if (! empty($b['sucursal']['name'])) {
            $l[] = '• Sucursal: ' . $b['sucursal']['name']
                . (! empty($b['sucursal']['code']) ? " ({$b['sucursal']['code']})" : '')
                . ' — estas cifras son solo de este local.';
        }
        $l[] = "• Ventas de ayer ({$b['ventas_ayer']['fecha']}): {$b['ventas_ayer']['nro']} venta(s), S/ " . number_format($b['ventas_ayer']['total'], 2) . '.';
        if (! empty($b['meta_mes'])) {
            $g = $b['meta_mes'];
            $l[] = ! empty($g['achieved'])
                ? '• 🎉 Meta cumplida en el mes: vendido S/ ' . number_format($g['month_to_date'], 2)
                    . ' sobre una meta de S/ ' . number_format($g['monthly'], 2)
                    . '. Define la meta del próximo periodo desde el Dashboard.'
                : '• Meta del mes: S/ ' . number_format($g['monthly'], 2)
                    . ' — llevas S/ ' . number_format($g['month_to_date'], 2)
                    . " ({$g['progress_pct']}%, esperado a hoy {$g['expected_pct']}%). Proyección al cierre: S/ "
                    . number_format($g['projection'], 2) . '.';
        }
        $l[] = "• Productos agotados: {$b['agotados']}. Por agotarse: {$b['por_agotarse']['nro']}.";
        $l[] = "• Por vencer (≤90 días): {$b['por_vencer']['nro']} lote(s).";
        $l[] = '• Margen promedio (30 días): ' . ($b['margen_promedio'] !== null ? $b['margen_promedio'] . '%' : 's/d') . '.';
        $l[] = "• Clientes nuevos (7 días): {$b['clientes_nuevos']}. Recurrentes: {$b['clientes_recurrentes']}.";
        if (! empty($b['top10'])) {
            $top = array_slice($b['top10'], 0, 5);
            $l[] = '• Top vendidos: ' . implode(', ', array_map(fn ($x) => $x['producto'] . ' (' . rtrim(rtrim(number_format($x['unidades'], 1), '0'), '.') . ')', $top)) . '.';
        }
        return implode("\n", $l);
    }

    /**
     * Versión HTML del reporte con el estilo del sistema (teal, tarjetas y tablas,
     * responsivo). Email-safe: layout con <table> e inline-styles (los clientes de
     * correo ignoran <style> y flex/grid). Ancho 600px, se adapta en móvil.
     */
    public static function renderHtml(array $b, string $marca): string
    {
        $teal = '#067a6f'; $ink = '#0f172a'; $muted = '#64748b'; $mut2 = '#94a3b8';
        $line = '#e2e8f0'; $soft = '#f4f7fa';
        $money = fn ($n) => 'S/ ' . number_format((float) $n, 2);
        $num = fn ($n) => rtrim(rtrim(number_format((float) $n, 1), '0'), '.');
        $esc = fn ($s) => htmlspecialchars((string) $s, ENT_QUOTES);
        try { $fecha = ucfirst(\Carbon\Carbon::parse($b['generado'] ?? 'now')->locale('es')->isoFormat('dddd D [de] MMMM')); }
        catch (\Throwable $e) { $fecha = ''; }

        $va = $b['ventas_ayer'];
        $margen = $b['margen_promedio'] !== null ? $b['margen_promedio'] . '%' : '—';

        $kpi = function ($label, $value, $sub, $accent = '') use ($ink, $muted, $mut2, $line, $teal) {
            $vc = $accent === 'teal' ? $teal : ($accent === 'warn' ? '#c2780a' : $ink);
            return '<td width="33.33%" valign="top" style="padding:5px;">'
                . '<div style="border:1px solid ' . $line . ';border-radius:12px;padding:12px 13px;">'
                . '<div style="font:bold 10px Arial,sans-serif;color:' . $muted . ';text-transform:uppercase;letter-spacing:.5px;">' . $label . '</div>'
                . '<div style="font:bold 21px Arial,sans-serif;color:' . $vc . ';padding-top:3px;">' . $value . '</div>'
                . '<div style="font:normal 11px Arial,sans-serif;color:' . $mut2 . ';padding-top:1px;">' . $sub . '</div>'
                . '</div></td>';
        };

        // Banda de meta del mes (solo si la empresa configuró una meta).
        // Ya cumplida: se deja de mostrar la barra de avance (el % pierde
        // sentido y solo hace ruido) y queda un aviso simple para el resto
        // del mes, hasta que definan la meta del siguiente periodo.
        $metaBand = '';
        if (! empty($b['meta_mes'])) {
            $g = $b['meta_mes'];
            if (! empty($g['achieved'])) {
                $metaBand = '<div style="border:1px solid #86efac;background:#f0fdf6;border-radius:12px;padding:13px 15px;margin:12px 0 0;">'
                    . '<div style="font:bold 13px Arial;color:' . $teal . ';">🎉 Meta cumplida en el mes</div>'
                    . '<div style="font:normal 11px Arial;color:' . $muted . ';margin-top:4px;">'
                    . 'Vendido ' . $money($g['month_to_date']) . ' sobre una meta de ' . $money($g['monthly']) . '. '
                    . 'Define la meta del próximo periodo desde el Dashboard.'
                    . '</div></div>';
            } else {
                $p = max(0, min(100, (float) $g['progress_pct']));
                $col = $g['progress_pct'] >= $g['expected_pct'] ? $teal : '#c2780a';
                $estado = 'Avance ' . $g['progress_pct'] . '% · esperado a hoy ' . $g['expected_pct'] . '% · proyección ' . $money($g['projection']);
                $metaBand = '<div style="border:1px solid ' . $line . ';border-radius:12px;padding:13px 15px;margin:12px 0 0;">'
                    . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>'
                    . '<td style="font:bold 10px Arial;color:' . $muted . ';text-transform:uppercase;letter-spacing:.5px;">🎯 Meta de ventas del mes</td>'
                    . '<td style="font:bold 12px Arial;color:' . $ink . ';text-align:right;">' . $money($g['month_to_date']) . ' <span style="color:' . $mut2 . ';font-weight:normal;">de ' . $money($g['monthly']) . '</span></td>'
                    . '</tr></table>'
                    . '<div style="background:#eef2f7;border-radius:99px;height:9px;margin:9px 0 7px;"><div style="background:' . $col . ';border-radius:99px;height:9px;width:' . $p . '%;"></div></div>'
                    . '<div style="font:normal 11px Arial;color:' . $muted . ';">' . $estado . '</div>'
                    . '</div>';
            }
        }

        $kpis = $metaBand
            . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:12px 0;"><tr>'
            . $kpi('Ventas de ayer', $money($va['total']), $va['nro'] . ' venta(s) · ' . $va['fecha'], 'teal')
            . $kpi('Margen promedio', $margen, 'últimos 30 días')
            . $kpi('Por vencer', $b['por_vencer']['nro'] . ' lote(s)', '≤ 90 días', 'warn')
            . '</tr><tr>'
            . $kpi('Agotados', $b['agotados'], 'stock en 0', 'warn')
            . $kpi('Por agotarse', $b['por_agotarse']['nro'], 'bajo el mínimo')
            . $kpi('Clientes nuevos', $b['clientes_nuevos'], 'recurrentes: ' . $b['clientes_recurrentes'])
            . '</tr></table>';

        $topRows = '';
        foreach (array_slice($b['top10'], 0, 10) as $i => $t) {
            $bg = $i % 2 ? '#ffffff' : $soft;
            $topRows .= '<tr style="background:' . $bg . ';">'
                . '<td style="padding:8px 10px;font:bold 12px Arial;color:' . $teal . ';width:26px;">' . ($i + 1) . '</td>'
                . '<td style="padding:8px 10px;font:normal 12px Arial;color:' . $ink . ';">' . $esc($t['producto']) . '</td>'
                . '<td style="padding:8px 10px;font:bold 12px Arial;color:' . $ink . ';text-align:right;white-space:nowrap;">' . $num($t['unidades']) . ' u</td>'
                . '</tr>';
        }
        $top = $topRows ? '<div style="font:bold 13px Arial;color:' . $ink . ';margin:18px 0 6px;">🏆 Top 10 productos (30 días)</div>'
            . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ' . $line . ';border-radius:12px;border-collapse:collapse;overflow:hidden;">' . $topRows . '</table>' : '';

        $venc = '';
        if (! empty($b['por_vencer']['detalle'])) {
            $vr = '';
            foreach ($b['por_vencer']['detalle'] as $i => $r) {
                $bg = $i % 2 ? '#ffffff' : $soft;
                $chipbg = $r['dias'] <= 30 ? '#fde8e8' : '#fef3c7'; $chipc = $r['dias'] <= 30 ? '#dc2626' : '#c2780a';
                $dias = $r['dias'] <= 0 ? 'vencido' : $r['dias'] . ' d';
                $vr .= '<tr style="background:' . $bg . ';">'
                    . '<td style="padding:8px 10px;font:normal 12px Arial;color:' . $ink . ';">' . $esc($r['producto']) . '</td>'
                    . '<td style="padding:8px 10px;font:normal 11px Arial;color:' . $muted . ';white-space:nowrap;">' . $num($r['stock']) . ' u · ' . substr((string) $r['vence'], 0, 10) . '</td>'
                    . '<td style="padding:8px 10px;text-align:right;white-space:nowrap;"><span style="font:bold 10px Arial;color:' . $chipc . ';background:' . $chipbg . ';padding:2px 7px;border-radius:20px;">' . $dias . '</span></td>'
                    . '</tr>';
            }
            $venc = '<div style="font:bold 13px Arial;color:' . $ink . ';margin:18px 0 6px;">⏳ Próximos a vencer (≤ 90 días)</div>'
                . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ' . $line . ';border-radius:12px;border-collapse:collapse;overflow:hidden;">' . $vr . '</table>';
        }

        return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>'
            . '<body style="margin:0;padding:0;background:#eef2f6;">'
            . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2f6;padding:20px 0;"><tr><td align="center">'
            . '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:94%;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 6px 24px rgba(15,23,42,.08);">'
            . '<tr><td style="background:' . $teal . ';padding:22px 24px;">'
            . '<div style="font:bold 20px Arial,sans-serif;color:#ffffff;">' . ((now()->hour >= 18 || now()->hour < 5) ? '🌙 Reporte nocturno' : '☀️ Reporte matutino') . '</div>'
            . '<div style="font:normal 13px Arial,sans-serif;color:#d7f0ec;padding-top:2px;">' . $esc($marca)
                . (! empty($b['sucursal']['name']) ? ' · 🏬 ' . $esc($b['sucursal']['name']) : '')
                . ($fecha ? ' · ' . $fecha : '') . '</div>'
            . '</td></tr>'
            . '<tr><td style="padding:16px 20px 22px;">'
            . '<div style="font:normal 14px Arial,sans-serif;color:' . $ink . ';">' . ((now()->hour >= 18 || now()->hour < 5) ? 'Buenas noches' : 'Buenos días') . ' 👋 Tu botica en un vistazo:</div>'
            . $kpis . $top . $venc
            . '<div style="font:normal 11px Arial,sans-serif;color:' . $mut2 . ';margin-top:18px;border-top:1px solid ' . $line . ';padding-top:12px;">Reporte automático de PjgFactSalud · Se envía cada mañana a las 7:00 a.m.</div>'
            . '</td></tr>'
            . '</table></td></tr></table></body></html>';
    }

    // ═════════════════════════════════════════════════════════════════════════
    // Enlace público del resumen
    //
    // El mensaje de WhatsApp no puede llevar las tablas del reporte: en un chat
    // se leen mal y se cortan. Va el resumen en texto y un enlace a esta página,
    // que muestra lo mismo completo.
    //
    // La ruta cuelga de /api/public/, que el borde envía al backend, así que NO
    // choca con el SPA: para nginx todo lo que empieza por /api/ es del servidor
    // y nunca llega al frontend.
    //
    // La firma ES la autorización, igual que en la foto del producto y en el
    // cotizador: quien abre el enlace no tiene sesión. Se calcula sobre empresa
    // y fecha, así que un enlace no sirve para espiar otro día ni otra botica.
    // ═════════════════════════════════════════════════════════════════════════

    /**
     * El turno matutino NO entra en la carga firmada, y esa asimetría es
     * deliberada: los enlaces que ya se mandaron por WhatsApp se firmaron
     * cuando el turno no existía. Meterlo ahora invalidaría de golpe todos los
     * resúmenes que los boticarios tienen guardados en su chat.
     */
    public static function firma(int $companyId, string $fecha, string $turno = 'matutino'): string
    {
        $carga = $companyId . '|' . $fecha . ($turno === 'matutino' ? '' : '|' . $turno);
        return substr(hash_hmac('sha256', $carga, (string) config('app.key')), 0, 40);
    }

    /** URL absoluta del resumen de una empresa, día y turno. */
    public static function publicUrl(int $companyId, string $fecha, ?string $host = null, string $turno = 'matutino'): string
    {
        $base = $host ?: rtrim((string) config('app.url'), '/');
        $ruta = $base . '/api/public/resumen/' . $companyId . '/' . $fecha;
        if ($turno !== 'matutino') $ruta .= '/' . $turno;
        return $ruta . '/' . self::firma($companyId, $fecha, $turno);
    }

    /**
     * Dominio propio de la empresa para armar el enlace.
     *
     * Sin esto el enlace sale con el dominio de la instancia y lleva a otra
     * botica, que responde 404 porque la firma no le cuadra. Es estático
     * porque lo necesitan los dos resúmenes, el de la mañana y el del mediodía.
     */
    public static function hostDe(int $companyId): ?string
    {
        try {
            if (! Schema::hasColumn('companies', 'domain_alias')) return null;
            $alias = DB::table('companies')->where('id', $companyId)->value('domain_alias');
            return $alias ? 'https://' . trim((string) $alias, '/') : null;
        } catch (\Throwable $e) {
            return null;
        }
    }

    /**
     * Guarda la instantánea del día. Se reemplaza si el comando se reintenta:
     * un resumen por empresa, fecha y turno.
     */
    public static function guardarSnapshot(int $companyId, string $fecha, string $html, string $resumen, string $turno = 'matutino'): void
    {
        if (! Schema::hasTable('morning_reports')) return;

        // Sin la columna turno (instancia con el código nuevo y la migración
        // aún sin correr) se guarda como antes. Vale para el matutino; para el
        // mediodía significaría pisarlo, así que ese no se guarda.
        if (! Schema::hasColumn('morning_reports', 'turno')) {
            if ($turno !== 'matutino') return;
            DB::table('morning_reports')->updateOrInsert(
                ['company_id' => $companyId, 'fecha' => $fecha],
                ['html' => $html, 'resumen' => $resumen, 'updated_at' => now(), 'created_at' => now()]
            );
            return;
        }

        DB::table('morning_reports')->updateOrInsert(
            ['company_id' => $companyId, 'fecha' => $fecha, 'turno' => $turno],
            ['html' => $html, 'resumen' => $resumen, 'updated_at' => now(), 'created_at' => now()]
        );
    }

    /** Marca cómo terminó el envío por WhatsApp, para no ir a buscarlo al log. */
    public static function marcarEnvio(int $companyId, string $fecha, bool $ok, ?string $destino, ?string $error, string $turno = 'matutino'): void
    {
        if (! Schema::hasTable('morning_reports')) return;
        DB::table('morning_reports')
            ->where('company_id', $companyId)->where('fecha', $fecha)
            ->when(Schema::hasColumn('morning_reports', 'turno'), fn ($q) => $q->where('turno', $turno))
            ->update([
                'enviado_whatsapp' => $ok,
                'whatsapp_destino' => $destino,
                'whatsapp_error'   => $error ? substr($error, 0, 300) : null,
                'updated_at'       => now(),
            ]);
    }

    /**
     * Página pública del resumen. Sin sesión: la firma es la llave.
     *
     * Devuelve el HTML GUARDADO, no uno recalculado: un enlace de ayer debe
     * enseñar los números de ayer.
     */
    public function publicShow(Request $request, $company, $fecha, $sig, $turno = 'matutino')
    {
        $companyId = (int) $company;
        $fecha = (string) $fecha;
        $turno = (string) $turno;

        if (! preg_match('/^\d{4}-\d{2}-\d{2}$/', $fecha)) {
            return response('Enlace no válido.', 404)->header('Content-Type', 'text/plain; charset=UTF-8');
        }
        if (! in_array($turno, ['matutino', 'mediodia'], true)) {
            return response('Enlace no válido.', 404)->header('Content-Type', 'text/plain; charset=UTF-8');
        }
        // hash_equals y no ==: comparar firmas con == filtra información por el
        // tiempo que tarda en fallar.
        if (! is_string($sig) || ! hash_equals(self::firma($companyId, $fecha, $turno), $sig)) {
            return response('Enlace no válido.', 404)->header('Content-Type', 'text/plain; charset=UTF-8');
        }
        if (! Schema::hasTable('morning_reports')) {
            return response('Todavía no hay resúmenes guardados.', 404)->header('Content-Type', 'text/plain; charset=UTF-8');
        }

        $row = DB::table('morning_reports')
            ->where('company_id', $companyId)->where('fecha', $fecha)
            ->when(Schema::hasColumn('morning_reports', 'turno'), fn ($q) => $q->where('turno', $turno))
            ->first();
        if (! $row) {
            return response('No hay resumen para esa fecha.', 404)->header('Content-Type', 'text/plain; charset=UTF-8');
        }

        return response($row->html, 200, [
            'Content-Type'  => 'text/html; charset=UTF-8',
            // Que no lo indexen los buscadores: lleva cifras del negocio.
            'X-Robots-Tag'  => 'noindex, nofollow',
            'Cache-Control' => 'private, max-age=300',
        ]);
    }
}
