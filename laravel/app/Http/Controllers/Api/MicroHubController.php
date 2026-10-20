<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\MicroApp;
use App\Models\MicroAppInstallation;
use App\Support\GlobalSetting;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * MicroHubController — orquestador de la plataforma de microaplicaciones.
 *
 * Catálogo global (core_apps) + instalaciones por empresa (core_app_installations,
 * tenant-scoped vía BaseModel). El propietario de cada empresa instala,
 * activa, pausa, configura (por sucursal) y desinstala las apps que necesite,
 * sin tocar el núcleo. Instalar/gestionar es solo para admin; ver el catálogo
 * lo puede hacer cualquier usuario autenticado de la empresa.
 */
class MicroHubController extends Controller
{
    private const CORE_VERSION = '1.0.0';

    private const MANAGE_STATES = ['install', 'activate', 'pause', 'uninstall', 'configure'];

    // ── Lectura ────────────────────────────────────────────────────────────────

    /**
     * Catálogo completo anotado con el estado de instalación de ESTA empresa.
     * Es lo que consume la "tienda" del MicroHub.
     */
    /**
     * Vertical de apps de la EMPRESA activa, según su giro (config_json
     * loginGiro con caída a business_type). Devuelve la lista de verticales
     * que su tienda de apps puede mostrar: 'global' + el propio (si tiene).
     */
    private function verticalesVisibles(): array
    {
        $out = ['global'];
        try {
            $t = app()->bound('tenant') ? app('tenant') : null;
            if (! $t || empty($t->id)) return $out;
            $co = \Illuminate\Support\Facades\DB::table('companies')->where('id', $t->id)->first();
            $cfg = json_decode((string) ($co->config_json ?? ''), true) ?: [];
            $giro = strtolower(trim((string) ($cfg['loginGiro'] ?? '')));
            // loginGiro solo tematiza el ingreso, y Configuración ofrecía
            // «Farmacia» hasta el 18-10: una perfumería es perfumería aunque
            // haya guardado otro giro, y no ve las apps de botica.
            if (strtolower((string) ($co->business_type ?? '')) === 'perfumeria') $giro = 'perfumeria';
            if ($giro === '') {
                $giro = ['frigorifico' => 'frigorifico', 'market' => 'minimarket', 'servicio' => 'servicio', 'perfumeria' => 'perfumeria']
                    [strtolower((string) ($co->business_type ?? ''))] ?? 'farmacia';
            }
            // giros con familia de apps propia; los demás solo ven global
            if (in_array($giro, ['farmacia', 'frigorifico', 'lavanderia', 'servicio'], true)) $out[] = $giro;
        } catch (\Throwable $e) { /* fail-open a global */ }
        return $out;
    }

    public function catalog(Request $request)
    {
        $apps = MicroApp::where('status', '!=', 'deprecated')
            // Apps tipadas: la tienda muestra solo global + las del giro de la
            // empresa. En pods sin la migración, la columna no existe y se ve
            // todo como siempre (fail-open honesto).
            ->when(\Illuminate\Support\Facades\Schema::hasColumn('core_apps', 'vertical'),
                fn ($q) => $q->whereIn('vertical', $this->verticalesVisibles()))
            ->orderByDesc('is_featured')
            ->orderBy('sort_order')
            ->orderBy('name')
            ->get();

        $installs = MicroAppInstallation::query()
            ->get()
            ->keyBy('app_id');

        $items = $apps->map(function (MicroApp $app) use ($installs) {
            $install = $installs->get($app->id);
            return $this->presentApp($app, $install);
        })->values();

        return response()->json([
            'core_version' => self::CORE_VERSION,
            // Manda esta bandera: la tienda esconde los botones con ella.
            'can_manage'   => $this->puedeGestionarApps($request),
            'counts'       => [
                'total'     => $items->count(),
                'installed' => $items->where('state', '!=', 'available')->count(),
                'active'    => $items->where('state', 'active')->count(),
            ],
            'apps'         => $items,
        ]);
    }

    /**
     * Apps instaladas (activas o pausadas) de la empresa. Ligero: alimenta el
     * menú "Aplicaciones" y la pestaña "Instaladas".
     */
    public function installed(Request $request)
    {
        $installs = MicroAppInstallation::whereIn('status', ['active', 'paused'])->get();

        if ($installs->isEmpty()) {
            return response()->json(['apps' => []]);
        }

        $apps = MicroApp::whereIn('id', $installs->pluck('app_id'))->get()->keyBy('id');

        $out = $installs->map(function (MicroAppInstallation $i) use ($apps) {
            $app = $apps->get($i->app_id);
            if (! $app) return null;
            return $this->presentApp($app, $i);
        })->filter()->sortBy('sort_order')->values();

        return response()->json(['apps' => $out]);
    }

    /** Health check genérico de una app instalada. */
    public function health(Request $request, string $slug)
    {
        $app = MicroApp::where('slug', $slug)->first();
        if (! $app) {
            return response()->json(['message' => 'Aplicación no encontrada.'], 404);
        }

        $install = MicroAppInstallation::where('app_id', $app->id)->first();

        return response()->json([
            'app'        => $slug,
            'installed'  => (bool) $install,
            'active'     => $install ? $install->status === 'active' : false,
            'status'     => $install ? ($install->status === 'active' ? 'ok' : $install->status) : 'not_installed',
            'version'    => $install->version ?? $app->version,
            'checked_at' => now()->toIso8601String(),
        ]);
    }

    // ── Gestión (solo admin) ────────────────────────────────────────────────────

    /** Instala una app en la empresa (idempotente: reactiva si ya existía). */
    public function install(Request $request, string $slug)
    {
        if (! $this->puedeGestionarApps($request)) {
            return $this->forbidden();
        }

        $app = MicroApp::where('slug', $slug)->where('status', '!=', 'deprecated')->first();
        if (! $app) {
            return response()->json(['message' => 'Aplicación no encontrada en el catálogo.'], 404);
        }

        // Guarda de dependencias: todas deben estar instaladas y activas.
        $missing = $this->missingDependencies($app);
        if (! empty($missing)) {
            return response()->json([
                'message'      => 'Faltan aplicaciones requeridas antes de instalar «' . $app->name . '».',
                'missing'      => $missing,
            ], 422);
        }

        $branches = $this->normalizeBranches($request->input('branches'));
        $settings = is_array($request->input('settings')) ? $request->input('settings') : [];
        $now = now();

        $install = MicroAppInstallation::where('app_id', $app->id)->first();

        // Candado de activación: instalar también deja la app activa.
        if ($gate = $this->activationGate($request, $app, $install)) {
            return $gate;
        }

        if ($install) {
            $install->fill([
                'status'       => 'active',
                'version'      => $app->version,
                'branches'     => $branches,
                'settings'     => $settings ?: ($install->settings ?? []),
                'activated_at' => $now,
                'paused_at'    => null,
            ])->save();
        } else {
            $install = MicroAppInstallation::create([
                'app_id'       => $app->id,
                'app_slug'     => $app->slug,
                'version'      => $app->version,
                'status'       => 'active',
                'settings'     => $settings,
                'branches'     => $branches,
                'installed_by' => optional($request->user())->id,
                'installed_at' => $now,
                'activated_at' => $now,
            ]);
        }

        $this->audit($request, $app, 'install', ['branches' => $branches]);
        $this->alCambiarApp($app->slug, (int) $install->company_id, 'active');

        return response()->json([
            'message'      => '«' . $app->name . '» instalada.',
            'installation' => $this->presentApp($app, $install->fresh()),
        ]);
    }

    public function activate(Request $request, string $slug)
    {
        return $this->toggle($request, $slug, 'active');
    }

    public function pause(Request $request, string $slug)
    {
        return $this->toggle($request, $slug, 'paused');
    }

    /** Desinstala: elimina la instalación de la empresa (protege dependencias). */
    public function uninstall(Request $request, string $slug)
    {
        if (! $this->puedeGestionarApps($request)) {
            return $this->forbidden();
        }

        [$app, $install] = $this->resolve($slug);
        if (! $app) {
            return response()->json(['message' => 'Aplicación no encontrada.'], 404);
        }
        if (! $install) {
            return response()->json(['message' => 'La aplicación no está instalada.'], 404);
        }

        // No permitir desinstalar si otra app instalada depende de esta.
        $dependents = $this->activeDependents($app);
        if (! empty($dependents)) {
            return response()->json([
                'message'    => 'No se puede desinstalar: otras aplicaciones dependen de «' . $app->name . '».',
                'dependents' => $dependents,
            ], 422);
        }

        $this->audit($request, $app, 'uninstall');
        $companyId = (int) $install->company_id;
        $install->delete();
        $this->alCambiarApp($app->slug, $companyId, 'uninstalled');

        return response()->json(['message' => '«' . $app->name . '» desinstalada.']);
    }

    /** Actualiza configuración y sucursales habilitadas. */
    public function config(Request $request, string $slug)
    {
        if (! $this->isAdmin($request)) {
            return $this->forbidden();
        }

        [$app, $install] = $this->resolve($slug);
        if (! $app || ! $install) {
            return response()->json(['message' => 'La aplicación no está instalada.'], 404);
        }

        if ($request->has('settings') && is_array($request->input('settings'))) {
            $install->settings = $request->input('settings');
        }
        if ($request->has('branches')) {
            $install->branches = $this->normalizeBranches($request->input('branches'));
        }
        $install->save();

        $this->audit($request, $app, 'configure', [
            'branches' => $install->branches,
        ]);

        return response()->json([
            'message'      => 'Configuración guardada.',
            'installation' => $this->presentApp($app, $install->fresh()),
        ]);
    }

    // ── Helpers ─────────────────────────────────────────────────────────────────

    /**
     * Efectos de cambiar el estado de una app FUERA de su propia licencia.
     * Hoy solo la v2 de avisos los tiene (pausar sus flujos en evolution-go,
     * que no preguntan por la licencia). Nunca bloquea la acción del Hub.
     */
    private function alCambiarApp(string $slug, int $companyId, string $estado): void
    {
        // Campañas: el gate se cachea 30 s; al instalar o apagar la app, la
        // próxima orden ya debe (o ya no debe) recibir campaña.
        if ($slug === \App\Support\Botica\Campanas::SLUG) \App\Support\Botica\Campanas::olvidar($companyId);
        if ($slug !== \App\Support\Avisos\V2::SLUG) return;
        try {
            \App\Support\Avisos\V2Ciclo::alCambiarEstado($companyId, $estado);
        } catch (\Throwable $e) {
            \Log::warning("Hub: efectos de «{$slug}» → {$estado} fallaron: " . $e->getMessage());
        }
    }

    private function toggle(Request $request, string $slug, string $status)
    {
        if (! $this->puedeGestionarApps($request)) {
            return $this->forbidden();
        }

        [$app, $install] = $this->resolve($slug);
        if (! $app || ! $install) {
            return response()->json(['message' => 'La aplicación no está instalada.'], 404);
        }

        // Candado de activación: pasar de pausada a activa exige la clave.
        if ($status === 'active' && ($gate = $this->activationGate($request, $app, $install))) {
            return $gate;
        }

        $install->status = $status;
        if ($status === 'active') {
            $install->activated_at = now();
            $install->paused_at = null;
        } else {
            $install->paused_at = now();
        }
        $install->save();

        $this->audit($request, $app, $status === 'active' ? 'activate' : 'pause');
        $this->alCambiarApp($app->slug, (int) $install->company_id, $status);

        return response()->json([
            'message'      => $status === 'active' ? '«' . $app->name . '» activada.' : '«' . $app->name . '» pausada.',
            'installation' => $this->presentApp($app, $install->fresh()),
        ]);
    }

    /** @return array{0: ?MicroApp, 1: ?MicroAppInstallation} */
    private function resolve(string $slug): array
    {
        $app = MicroApp::where('slug', $slug)->first();
        if (! $app) {
            return [null, null];
        }
        $install = MicroAppInstallation::where('app_id', $app->id)->first();
        return [$app, $install];
    }

    /** Slugs de dependencias que aún NO están instaladas+activas en la empresa. */
    private function missingDependencies(MicroApp $app): array
    {
        $deps = $app->dependencies ?? [];
        if (empty($deps)) {
            return [];
        }

        $activeSlugs = MicroAppInstallation::where('status', 'active')->pluck('app_slug')->all();
        $names = MicroApp::whereIn('slug', $deps)->pluck('name', 'slug');

        $missing = [];
        foreach ($deps as $depSlug) {
            if (! in_array($depSlug, $activeSlugs, true)) {
                $missing[] = ['slug' => $depSlug, 'name' => $names[$depSlug] ?? $depSlug];
            }
        }
        return $missing;
    }

    /** Apps instaladas de la empresa que dependen de $app (bloquean su desinstalación). */
    private function activeDependents(MicroApp $app): array
    {
        $installedSlugs = MicroAppInstallation::pluck('app_slug')->all();
        if (empty($installedSlugs)) {
            return [];
        }

        $dependents = [];
        $candidates = MicroApp::whereIn('slug', $installedSlugs)->get();
        foreach ($candidates as $candidate) {
            if (in_array($app->slug, $candidate->dependencies ?? [], true)) {
                $dependents[] = ['slug' => $candidate->slug, 'name' => $candidate->name];
            }
        }
        return $dependents;
    }

    /** Forma unificada app + estado de instalación para el frontend. */
    // ── Candado de activación (funciones premium) ────────────────────────────
    // Estas apps solo pasan a «activa» con la clave del titular. Sirve para que,
    // en un demo frente a un cliente, nadie active las funciones de pago sin la
    // clave. Es OPT-IN: sin hash configurado en `system_settings` para ESTE
    // backend, el candado no existe y la activación funciona como siempre (por
    // eso las boticas donde el dueño no lo configuró no se ven afectadas). La
    // clave se guarda SOLO como hash (password_hash) — nunca en claro ni en b64.
    // 'whatsapp' entra aquí porque tiene costo real detrás —servidor propio,
    // un número por botica y el riesgo de que Meta lo suspenda—, y porque
    // enciende mensajes hacia terceros. No es una función que deba activarse
    // en una demo sin que el titular lo sepa.
    private const GATED_APPS = ['frigorifico-v2', 'split-payment', 'whatsapp'];
    private const ACTIVATION_HASH_KEY = 'apphub.activation_hash';

    /** Hash de la clave configurado para este backend, o null si no hay candado. */
    private function activationHash(): ?string
    {
        $h = trim((string) GlobalSetting::get(self::ACTIVATION_HASH_KEY, ''));
        return $h !== '' ? $h : null;
    }

    /** ¿Esta app exige clave para activarse EN ESTE backend? (app premium + hash puesto) */
    private function activationRequired(string $slug): bool
    {
        return in_array($slug, self::GATED_APPS, true) && $this->activationHash() !== null;
    }

    /**
     * Verifica el candado antes de pasar una app a «activa». Devuelve una
     * respuesta 403 si debe bloquear, o null si puede continuar. No re-pide la
     * clave a una app que YA está activa (una reinstalación/refresh no re-bloquea).
     */
    private function activationGate(Request $request, MicroApp $app, ?MicroAppInstallation $install)
    {
        if (! $this->activationRequired($app->slug)) {
            return null;
        }
        if ($install && $install->status === 'active') {
            return null; // ya activa → no volver a pedir la clave
        }
        $code = (string) $request->input('activation_code', '');
        $missing = $code === '';
        if ($missing || ! password_verify($code, (string) $this->activationHash())) {
            return response()->json([
                'message'          => $missing
                    ? 'Esta función requiere la clave de activación del titular.'
                    : 'La clave de activación es incorrecta.',
                'activation_error' => $missing ? 'missing' : 'invalid',
            ], 403);
        }
        return null;
    }

    private function presentApp(MicroApp $app, ?MicroAppInstallation $install): array
    {
        // Campos opcionales de la tienda (screenshots, tags, changelog, tamaño…).
        // Viven dentro del JSON `manifest` para no exigir columnas nuevas: si no
        // existen, el frontend los ignora gracefulmente (defaults vacíos).
        $manifest = $app->manifest ?? [];
        if (! is_array($manifest)) {
            $manifest = [];
        }
        $optional = function (string $key) use ($manifest) {
            return $manifest[$key] ?? null;
        };

        return [
            'slug'            => $app->slug,
            'name'            => $app->name,
            'version'         => $app->version,
            'category'        => $app->category,
            'icon'            => $app->icon,
            'color'           => $app->color,
            'short'           => $app->short_description,
            'description'     => $app->description,
            'full_description'=> $app->description,
            'publisher'       => $app->publisher,
            'author'          => $app->publisher,
            'dependencies'    => $app->dependencies ?? [],
            'permissions'     => $app->permissions ?? [],
            'is_featured'     => (bool) $app->is_featured,
            'is_implemented'  => (bool) $app->is_implemented,
            'sort_order'      => (int) $app->sort_order,
            // Estado respecto a ESTA empresa.
            'state'           => $install ? $install->status : 'available',
            'installed'       => (bool) $install,
            'branches'        => $install->branches ?? null,
            'settings'        => $install->settings ?? [],
            'installed_at'    => optional($install?->installed_at)->toIso8601String(),
            // ¿Activarla en este backend exige la clave del titular? (candado premium)
            'requires_activation_code' => $this->activationRequired($app->slug),
            // Extras de vitrina (opcionales, desde manifest; null si no hay).
            'screenshots'     => $optional('screenshots'),
            'changelog'       => $optional('changelog'),
            'size_estimate'   => $optional('size_estimate'),
            'tags'            => $optional('tags'),
        ];
    }

    private function normalizeBranches($branches): ?array
    {
        if ($branches === null || $branches === '' || $branches === 'all') {
            return null; // null = todas las sucursales
        }
        if (! is_array($branches)) {
            return null;
        }
        $clean = array_values(array_unique(array_filter(array_map(
            fn ($b) => is_numeric($b) ? (int) $b : (string) $b,
            $branches
        ), fn ($b) => $b !== '' && $b !== 0)));

        return empty($clean) ? null : $clean;
    }

    private function audit(Request $request, MicroApp $app, string $action, array $meta = []): void
    {
        try {
            $companyId = $this->tenantId();
            if (! $companyId) {
                return;
            }
            DB::table('core_app_audit_logs')->insert([
                'company_id' => $companyId,
                'app_id'     => $app->id,
                'app_slug'   => $app->slug,
                'action'     => $action,
                'actor_id'   => optional($request->user())->id,
                'meta'       => json_encode($meta),
                'created_at' => now(),
            ]);
        } catch (\Throwable $e) {
            // La auditoría nunca debe romper la operación.
        }
    }

    private function tenantId(): ?int
    {
        if (app()->bound('tenant') && app('tenant')) {
            return (int) (app('tenant')->id ?? 0) ?: null;
        }
        return null;
    }

    /**
     * ¿Quién puede instalar, quitar, activar o pausar una app?
     *
     * SOLO las cuentas de soporte, no el administrador de la empresa. El
     * motivo no es técnico: una app instalada a destiempo cambia menús,
     * permisos y datos, y el dueño de la botica no tiene por qué cargar con
     * las consecuencias de una decisión que parece un botón. Además las apps
     * se venden: si el cliente quiere una, la pide y se la instalamos.
     *
     * `isAdmin` se queda para `config`, que NO es gestionar la tienda sino
     * usar una app ya instalada: quitarle eso al administrador le rompería el
     * día a día sin ninguna ganancia.
     */
    private function puedeGestionarApps(Request $request): bool
    {
        return \App\Support\Soporte::esCuenta($request->user());
    }

    private function isAdmin(Request $request): bool
    {
        return ($request->user()->role ?? '') === 'admin';
    }

    private function forbidden()
    {
        return response()->json([
            'message' => 'Las aplicaciones las instala y retira el equipo de soporte. '
                . 'Escríbenos y la activamos en tu cuenta.',
        ], 403);
    }
}
