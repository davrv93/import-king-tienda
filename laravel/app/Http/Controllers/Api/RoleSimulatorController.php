<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route as RouteFacade;
use Illuminate\Support\Facades\Schema;

/**
 * Simulador de Roles — app del MicroHub (slug: role-simulator).
 *
 * Responde tres preguntas que hoy no se pueden contestar sin leer código:
 *   1. ¿Quiénes son mis usuarios y con qué rol entran?
 *   2. ¿Qué VE cada rol en el menú?
 *   3. ¿Qué PUEDE HACER de verdad contra la API, que no es lo mismo?
 *
 * El punto 3 es el que importa: el menú se filtra en el navegador
 * (core/permissions.js) y la API se filtra con middleware `role:`. Son dos
 * listas distintas mantenidas a mano, y divergen. Este controlador lee el
 * middleware REAL de cada ruta en tiempo de ejecución con gatherMiddleware()
 * —no `route:list`, que instancia controladores y puede reventar— y lo cruza
 * con la matriz de vistas.
 *
 * No simula ejecutando nada con permisos ajenos: calcula. Nunca emite un token
 * de otro usuario ni suplanta sesiones.
 */
class RoleSimulatorController extends Controller
{
    /** Matriz por defecto — espejo de ROLE_PERMISSIONS en core/permissions.js. */
    private const DEFAULTS = [
        'admin' => ['*'],
        'farmaceutico' => ['dashboard','pos','cash','agent_services_farmacia','agent_services_celular','catalog','inventory','billing','digemid','digemid_retiros','compliance','reports','analytics_360','nl_analytics','management_copilot','pharma_search','cross_sell','customers_repurchase','pricing_lab','demand_forecast','store_optimization','market_prices','digemid_import','sales','sales_items','sales_goals','sales_daily','receipts_report','purchases_report','expiring_products','sales_credit_notes','sales_debit_notes','renipress_locales','diagnostics','customers','principios_activos','patologias','tutorials','manuales','settings','market_orders','market_credit','market_purchases','market_insights','market_guardian','market_ask'],
        'vendedor' => ['dashboard','pos','cash','agent_services_farmacia','agent_services_celular','catalog','customers','sales','sales_daily','reports','diagnostics','tutorials','manuales','market_orders','market_credit','market_purchases','market_insights','market_guardian','market_ask'],
        'compras' => ['dashboard','purchases','purchase_providers','purchase_orders','purchase_receipts','purchase_reorder','catalog','inventory','reports','purchases_report','expiring_products','tutorials','manuales','market_purchases'],
        'visualizador' => ['dashboard','reports','analytics_360','nl_analytics','management_copilot','pharma_search','cross_sell','customers_repurchase','pricing_lab','demand_forecast','store_optimization','market_prices','digemid_import','sales','sales_daily','purchases_report','expiring_products','receipts_report','renipress_locales','diagnostics','tutorials','manuales'],
    ];

    /** Prefijo de ruta → vista del menú que lo consume. */
    private const MODULOS = [
        'personal' => ['vista' => 'personal', 'nombre' => 'Personal y planilla'],
        'gastos' => ['vista' => 'expenses', 'nombre' => 'Gastos y presupuesto'],
        'company/users' => ['vista' => 'users_roles', 'nombre' => 'Usuarios y roles'],
        'role-permissions' => ['vista' => 'users_roles', 'nombre' => 'Usuarios y roles'],
        'companies' => ['vista' => 'settings', 'nombre' => 'Empresa y configuración'],
        'integrations' => ['vista' => 'settings', 'nombre' => 'Integraciones'],
        'sunat' => ['vista' => 'billing', 'nombre' => 'Facturación electrónica'],
        'document-series' => ['vista' => 'billing', 'nombre' => 'Series de comprobantes'],
        'purchases' => ['vista' => 'purchases', 'nombre' => 'Compras'],
        'providers' => ['vista' => 'purchase_providers', 'nombre' => 'Proveedores'],
        'products' => ['vista' => 'catalog', 'nombre' => 'Catálogo'],
        'categories' => ['vista' => 'catalog', 'nombre' => 'Catálogo'],
        'principios-activos' => ['vista' => 'principios_activos', 'nombre' => 'Principios activos'],
        'patologias' => ['vista' => 'patologias', 'nombre' => 'Patologías'],
        'inventory' => ['vista' => 'inventory', 'nombre' => 'Inventario'],
        'customers' => ['vista' => 'customers', 'nombre' => 'Clientes'],
        'sales' => ['vista' => 'pos', 'nombre' => 'Ventas y POS'],
        'cash' => ['vista' => 'cash', 'nombre' => 'Caja'],
        'receivables' => ['vista' => 'creditos_hub', 'nombre' => 'Créditos y cobranzas'],
        'reports' => ['vista' => 'reports', 'nombre' => 'Reportes'],
        'digemid-alerts' => ['vista' => 'digemid', 'nombre' => 'Alertas DIGEMID'],
        'digemid-retiros' => ['vista' => 'digemid_retiros', 'nombre' => 'Retiros del mercado'],
        'quotes' => ['vista' => 'cotizaciones', 'nombre' => 'Cotizaciones'],
        'apphub' => ['vista' => 'microhub', 'nombre' => 'Microapps del Hub'],
    ];

    private function companyId(): ?int
    {
        return app()->bound('tenant') ? (int) app('tenant')->id : null;
    }

    /** Matriz efectiva: defaults + lo que la empresa haya personalizado. */
    private function matriz(): array
    {
        $m = self::DEFAULTS;
        $cid = $this->companyId();
        if ($cid && Schema::hasTable('role_permissions')) {
            $filas = DB::table('role_permissions')->where('company_id', $cid)->where('allowed', true)->get();
            foreach ($filas->groupBy('role') as $rol => $g) {
                if ($rol === 'admin') continue;          // admin siempre es '*'
                $m[$rol] = $g->pluck('view_id')->values()->all();
            }
        }
        return $m;
    }

    private function ve(array $matriz, string $rol, ?string $vista): bool
    {
        if ($vista === null) return true;
        $l = $matriz[$rol] ?? [];
        return $l === ['*'] || in_array($vista, $l, true);
    }

    /** Rutas de la API con su middleware REAL, leído en runtime. */
    private function rutas(): array
    {
        $out = [];
        foreach (RouteFacade::getRoutes() as $r) {
            $uri = $r->uri();
            if (! str_starts_with($uri, 'api/')) continue;
            $mws = [];
            try { $mws = (array) $r->gatherMiddleware(); } catch (\Throwable $e) { $mws = []; }
            $rol = null;
            foreach ($mws as $mw) {
                if (is_string($mw) && str_starts_with($mw, 'role:')) { $rol = substr($mw, 5); break; }
            }
            foreach ($r->methods() as $metodo) {
                if (in_array($metodo, ['HEAD', 'OPTIONS'], true)) continue;
                $out[] = [
                    'metodo' => $metodo,
                    'ruta' => '/' . ltrim(substr($uri, 4), '/'),
                    'autenticada' => in_array('oauth', $mws, true),
                    'superadmin' => in_array('superadmin.key', $mws, true),
                    'rol_exigido' => $rol,
                ];
            }
        }
        return $out;
    }

    private function modulo(string $ruta): array
    {
        $p = ltrim($ruta, '/');
        foreach ([2, 1] as $n) {
            $cand = implode('/', array_slice(explode('/', $p), 0, $n));
            if (isset(self::MODULOS[$cand])) return self::MODULOS[$cand] + ['prefijo' => $cand];
        }
        return ['vista' => null, 'nombre' => 'Otros', 'prefijo' => explode('/', $p)[0] ?? ''];
    }

    // ── GET /apphub/apps/role-simulator/users ────────────────────────────────
    public function users()
    {
        $cid = $this->companyId();
        $matriz = $this->matriz();
        $rows = DB::table('users')
            ->when($cid, fn ($q) => $q->where('company_id', $cid))
            ->select('id', 'name', 'email', 'role', 'is_active', 'dni', 'phone', 'created_at')
            ->orderBy('role')->orderBy('name')->get();

        foreach ($rows as $u) {
            $l = $matriz[$u->role] ?? [];
            $u->vistas = $l === ['*'] ? null : count($l);   // null = todas
            $u->rol_conocido = isset($matriz[$u->role]);
        }
        return response()->json([
            'usuarios' => $rows,
            'roles' => array_keys($matriz),
            'por_rol' => $rows->groupBy('role')->map->count(),
        ]);
    }

    // ── GET /apphub/apps/role-simulator/simulate?role=vendedor ───────────────
    public function simulate(Request $request)
    {
        $rol = (string) $request->input('role', 'vendedor');
        $matriz = $this->matriz();
        if (! isset($matriz[$rol])) {
            return response()->json(['message' => "El rol «$rol» no existe."], 404);
        }

        $rutas = $this->rutas();
        $auth = array_values(array_filter($rutas, fn ($r) => $r['autenticada']));

        $mods = [];
        foreach ($auth as $r) {
            $m = $this->modulo($r['ruta']);
            $k = $m['nombre'];
            $mods[$k] ??= [
                'modulo' => $k, 'vista' => $m['vista'],
                'en_el_menu' => $this->ve($matriz, $rol, $m['vista']),
                'rutas' => 0, 'lectura' => 0, 'escritura' => 0,
                'bloqueadas' => 0, 'permitidas' => 0, 'ejemplos' => [],
            ];
            $mods[$k]['rutas']++;
            $escritura = in_array($r['metodo'], ['POST', 'PUT', 'PATCH', 'DELETE'], true);
            $mods[$k][$escritura ? 'escritura' : 'lectura']++;

            // ¿el backend le cerraría la puerta a este rol?
            $exigido = $r['rol_exigido'];
            $bloqueada = $exigido !== null && ! in_array($rol, explode(',', $exigido), true);
            $mods[$k][$bloqueada ? 'bloqueadas' : 'permitidas']++;

            if (! $mods[$k]['en_el_menu'] && ! $bloqueada && count($mods[$k]['ejemplos']) < 6) {
                $mods[$k]['ejemplos'][] = $r['metodo'] . ' ' . $r['ruta'];
            }
        }

        $mods = array_values($mods);
        usort($mods, function ($a, $b) {
            $fa = (! $a['en_el_menu'] && $a['permitidas'] > 0) ? 0 : 1;
            $fb = (! $b['en_el_menu'] && $b['permitidas'] > 0) ? 0 : 1;
            return $fa <=> $fb ?: $b['permitidas'] <=> $a['permitidas'];
        });

        $fugas = array_values(array_filter($mods, fn ($m) => ! $m['en_el_menu'] && $m['permitidas'] > 0));

        return response()->json([
            'rol' => $rol,
            'vistas' => $matriz[$rol] === ['*'] ? 'todas' : count($matriz[$rol]),
            'vistas_ids' => $matriz[$rol],
            'resumen' => [
                'rutas_autenticadas' => count($auth),
                'permitidas' => array_sum(array_column($mods, 'permitidas')),
                'bloqueadas' => array_sum(array_column($mods, 'bloqueadas')),
                'modulos_fuera_del_menu' => count($fugas),
                'rutas_fuera_del_menu' => array_sum(array_column($fugas, 'permitidas')),
                'escrituras_fuera_del_menu' => array_sum(array_column($fugas, 'escritura')),
            ],
            'modulos' => $mods,
        ]);
    }

    // ── GET /apphub/apps/role-simulator/coverage ─────────────────────────────
    public function coverage()
    {
        $rutas = $this->rutas();
        $auth = array_values(array_filter($rutas, fn ($r) => $r['autenticada']));
        $escr = array_values(array_filter($auth, fn ($r) => in_array($r['metodo'], ['POST','PUT','PATCH','DELETE'], true)));
        $conRol = array_values(array_filter($auth, fn ($r) => $r['rol_exigido'] !== null));

        $matriz = $this->matriz();
        $porRol = [];
        foreach (array_keys($matriz) as $rol) {
            $permitidas = 0;
            foreach ($auth as $r) {
                $e = $r['rol_exigido'];
                if ($e === null || in_array($rol, explode(',', $e), true)) $permitidas++;
            }
            $l = $matriz[$rol];
            $porRol[] = [
                'rol' => $rol,
                'vistas' => $l === ['*'] ? null : count($l),
                'rutas_permitidas' => $permitidas,
                'porcentaje' => count($auth) ? round($permitidas / count($auth) * 100, 1) : 0,
            ];
        }

        return response()->json([
            'total' => count($rutas),
            'autenticadas' => count($auth),
            'escrituras' => count($escr),
            'con_rol' => count($conRol),
            'sin_rol' => count($auth) - count($conRol),
            'escrituras_sin_rol' => count(array_filter($escr, fn ($r) => $r['rol_exigido'] === null)),
            'cobertura_pct' => count($auth) ? round(count($conRol) / count($auth) * 100, 1) : 0,
            'por_rol' => $porRol,
            'rutas_protegidas' => array_map(
                fn ($r) => $r['metodo'] . ' ' . $r['ruta'] . '  →  role:' . $r['rol_exigido'],
                $conRol
            ),
        ]);
    }
}
