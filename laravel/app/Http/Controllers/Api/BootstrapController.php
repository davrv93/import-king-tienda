<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\EtagCondicional as Etag;
use App\Support\MarcaEmpresa;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Symfony\Component\HttpFoundation\Response;

/**
 * GET /api/bootstrap — todo lo que la SPA pide al arrancar, en UNA respuesta
 * (plan de rendimiento 2.3, 10-10-2026). Contrato: docs/perf/CONTRATO-BOOTSTRAP.md.
 *
 * Por qué: el borde de Farmaconfianza solo habla HTTP/1.1 (6 conexiones) y al
 * arrancar salían a la vez ~17 GET de estado —uno por clave de
 * `usePersistentState`, más /auth/me, /role-permissions, /apphub/installed,
 * /stock-riesgo/config, /test-data/status y /companies—. La cola retrasaba los
 * datos del tablero ~700 ms y ocupaba los workers de php-fpm.
 *
 * Reglas:
 *  · NO reimplementa nada: cada pieza llama al método del controlador que ya
 *    sirve su endpoint, con la misma petición (mismo usuario, empresa y
 *    sucursal resueltos por oauth+tenant+branch). Un cambio de reglas en esos
 *    controladores llega aquí solo.
 *  · Cada pieza falla por separado: si una revienta o responde ≠ 200, su clave
 *    va en null y su nombre en `errores`; el resto sale igual. Nunca un 500 por
 *    una pieza.
 *  · Sin sellos de tiempo en el cuerpo: el ETag es el hash del cuerpo y un
 *    `generated_at` impediría todo 304.
 *  · Sin base64 de logo (plan 2.4/O9): `logoUrl`. `?with_logo=1` lo devuelve.
 */
class BootstrapController extends Controller
{
    /** Versión del formato; sube si cambia la forma de alguna clave. */
    public const VERSION = 1;

    /**
     * Claves de `app-state` que la SPA lee al arrancar (usePersistentState).
     * Ver frontend/src: App.jsx (tema, onboarding, empresas), core/shared.jsx
     * (pjg_view, densidad) y views/POSView.jsx (diseño y destacados del POS,
     * que se monta de paso con la URL vacía). La de la caja seleccionada lleva
     * el RUC de la empresa y se añade abajo.
     */
    public const CLAVES_ARRANQUE = [
        // tema por vertical (verticals/*.js → theme.storageKey)
        'botica_theme', 'servicio_theme_v1', 'frigo_theme_v1', 'market_theme_v1',
        'eule_farma_total_onboarding_done_v63',   // FULL_ONBOARDING_KEY
        'eule_farma_onboarding_choice_v1',        // ONBOARDING_CHOICE_KEY
        'eule_companies_v1',                      // COMPANIES_KEY
        'eule_active_company_v1',                 // ACTIVE_COMPANY_KEY
        'pjg_view',                               // useHashRoute
        'pjg_ui_density_v1',                      // AppShell
        'botica_pos_layout_v1',                   // POS_LAYOUT_KEY
        'pjg_pos_bestsellers_config_v1',          // POS_BESTSELLERS_CONFIG_KEY
    ];

    /** Tope de claves que se aceptan en `?keys=`. */
    private const MAX_CLAVES = 60;

    public function show(Request $request): Response
    {
        $conLogo = MarcaEmpresa::conLogo($request);
        $errores = [];

        $pieza = function (string $nombre, callable $fn) use (&$errores) {
            try {
                $r = $fn();
                if ($r instanceof Response) {
                    if ($r->getStatusCode() !== 200) {
                        $errores[$nombre] = 'http_' . $r->getStatusCode();
                        return null;
                    }
                    $r = json_decode((string) $r->getContent(), false);
                    if (json_last_error() !== JSON_ERROR_NONE) {
                        $errores[$nombre] = 'json';
                        return null;
                    }
                }
                return $r;
            } catch (\Throwable $e) {
                $errores[$nombre] = 'excepcion';
                Log::warning('bootstrap: falló la pieza ' . $nombre . ': ' . $e->getMessage());
                return null;
            }
        };

        $tenant = app()->has('tenant') ? app('tenant') : null;

        $datos = [
            'version' => self::VERSION,
            // == GET /auth/me (sin logoData; con ?with_logo=1, con él)
            'me' => $pieza('me', fn () => app(AuthController::class)->datosMe($request, $conLogo)),
            // == GET /companies
            'companies' => $pieza('companies', fn () => app(CompanyController::class)->listaDelTenant($conLogo)),
            // == GET /role-permissions
            'role_permissions' => $pieza('role_permissions', fn () => app(RolePermissionController::class)->index($request)),
            // == GET /apphub/installed
            'apphub_installed' => $pieza('apphub_installed', fn () => app(MicroHubController::class)->installed($request)),
            // == GET /stock-riesgo/config
            'stock_riesgo_config' => $pieza('stock_riesgo_config', fn () => app(StockRiesgoController::class)->config()),
            // == GET /test-data/status
            'test_data_status' => $pieza('test_data_status', fn () => app(TestDataController::class)->status($request)),
            // == GET /app-state/<clave> por cada clave
            'app_state' => $pieza('app_state', fn () => (object) app(AppStateController::class)
                ->leerVarias($request, $this->claves($request, $tenant), $conLogo)),
        ];
        $datos['errores'] = (object) $errores;

        // ETag por hash del cuerpo (no hay sellos de tiempo que excluir) y
        // `Cache-Control: private, no-cache`. `If-None-Match` → 304.
        return Etag::jsonEstable($request, $datos, []);
    }

    /** `?keys=a,b` sustituye a la lista por omisión; si no, la de arranque + la caja del POS. */
    private function claves(Request $request, $tenant): array
    {
        $pedidas = $request->query('keys');
        if (is_string($pedidas) && trim($pedidas) !== '') {
            $lista = array_values(array_filter(array_map('trim', explode(',', $pedidas)), fn ($k) => $k !== ''));

            return array_slice(array_values(array_unique($lista)), 0, self::MAX_CLAVES);
        }

        $claves = self::CLAVES_ARRANQUE;
        // POSView: `pjg_pos_cash_session_selected_${activeCompany?.ruc || 'default'}`.
        $ruc = trim((string) ($tenant->ruc ?? ''));
        $claves[] = 'pjg_pos_cash_session_selected_' . ($ruc !== '' ? $ruc : 'default');

        return $claves;
    }
}
