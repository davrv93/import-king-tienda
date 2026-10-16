<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * RolePermissionController — permisos granulares por rol, configurables
 * desde el superadmin/admin de cada compañía (tenant).
 *
 * Si una compañía nunca configuró permisos custom para un rol, se usan
 * los valores por defecto de ROLE_PERMISSIONS (espejo del mapa hardcodeado
 * histórico en frontend/src/core/permissions.js) para no romper el acceso
 * de compañías existentes.
 */
class RolePermissionController extends Controller
{
    /**
     * Defaults de VISTAS por rol: ya no un espejo copiado a mano, sino el
     * contrato (catalogo.json) — el golden test del frontend garantiza que
     * calca permissions.js. Un solo lugar que editar, cero drift.
     */
    private static function defaults(): array
    {
        $base = \App\Support\Permisos\Catalogo::defaults()['vistas'] ?? [];
        // Vertical de la empresa (frigorífico, lavandería…): sus defaults de
        // vistas SUSTITUYEN a los del catálogo general. Así una sola versión
        // del controlador sirve a todos los giros y no hace falta preservar
        // copias por instancia (el drift que dejaba a frigorífico sin
        // «personalizacion_activa», bitácora, umbrales ni roles propios).
        $vertical = self::verticalDefaults();
        return $vertical['vistas'] ?? $base;
    }

    /** Bloque `verticales.<giro>` del contrato para la empresa activa, o []. */
    private static function verticalDefaults(): array
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $giro = strtolower((string) ($tenant->business_type ?? $tenant->businessType ?? ''));
        if ($giro === '' || $giro === 'farmacia') return [];
        return \App\Support\Permisos\Catalogo::todo()['verticales'][$giro] ?? [];
    }

    public function index(Request $request)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $companyId = $tenant->id ?? null;

        $result = self::defaults();

        if ($companyId && Schema::hasTable('role_permissions')) {
            $rows = DB::table('role_permissions')->where('company_id', $companyId)->get();
            $customRoles = $rows->pluck('role')->unique();
            foreach ($customRoles as $role) {
                $result[$role] = $rows->where('role', $role)->where('allowed', true)->pluck('view_id')->values()->all();
            }
        }

        // Lista de roles ACTIVOS del tenant (default: admin/vendedor/farmaceutico/dr).
        // Va en una clave aparte del mapa por rol; el frontend la consume con
        // rolesService.fetchActiveRoles(). usePermission solo indexa por nombre de
        // rol real, así que esta clave extra es inerte para el resto del sistema.
        $result['roles_activos'] = \App\Support\ActiveRoles::get($companyId);
        // Sin lista guardada, el vertical puede traer su propio default (frigorífico: admin/vendedor).
        $vDef = self::verticalDefaults();
        if (! empty($vDef['roles_activos']) && ! \App\Support\ActiveRoles::guardada($companyId)) $result['roles_activos'] = $vDef['roles_activos'];
        // Roles PROPIOS de la empresa (app personalizar-roles): slug/label/color.
        $result['roles_custom'] = ($companyId && Schema::hasTable('company_roles'))
            ? DB::table('company_roles')->where('company_id', $companyId)
                ->orderBy('id')->get(['slug', 'label', 'color', 'base_role'])
            : [];

        // ── Fase 1 (Accesos por Rol): acciones, alcances y condiciones ──
        // Defaults del contrato + overrides por empresa. Claves NUEVAS en la
        // respuesta (accesos/catalogo): los consumidores actuales indexan por
        // nombre de rol y las ignoran — cero cambio de comportamiento.
        $contrato = \App\Support\Permisos\Catalogo::defaults();
        $accesos = [];
        foreach (array_keys(self::defaults()) as $role) {
            $accesos[$role] = [
                'acciones' => $contrato['acciones'][$role] ?? [],
                'alcances' => $contrato['alcances'][$role] ?? [],
                'condiciones' => $contrato['condiciones'][$role] ?? [],
            ];
        }
        // La personalización aplica SOLO con la app del hub instalada: sin
        // «personalizar-roles», los overrides guardados se ignoran y todos
        // se comportan con los defaults del contrato.
        $personalizacionActiva = \App\Support\Permisos\Permisos::activa($companyId);
        if ($companyId && $personalizacionActiva && Schema::hasTable('role_action_permissions')) {
            foreach (DB::table('role_action_permissions')->where('company_id', $companyId)->get() as $r) {
                $accesos[$r->role] = [
                    'acciones' => json_decode((string) $r->actions, true) ?? ($accesos[$r->role]['acciones'] ?? []),
                    'alcances' => json_decode((string) $r->scopes, true) ?? ($accesos[$r->role]['alcances'] ?? []),
                    'condiciones' => json_decode((string) $r->conditions, true) ?? ($accesos[$r->role]['condiciones'] ?? []),
                ];
            }
        }
        $result['accesos'] = $accesos;
        $result['personalizacion_activa'] = $personalizacionActiva;

        return response()->json($result);
    }

    /**
     * PUT /role-permissions/active  (admin-only)
     * Guarda por tenant la lista de roles activos. El admin siempre queda activo;
     * los roles desconocidos se descartan. No borra ROLE_PERMISSIONS de los roles
     * inactivos: siguen existiendo y son reactivables.
     */
    public function updateActiveRoles(Request $request)
    {
        // Dos formas de llamar:
        //   {alternar: 'rol', confirmar?: bool}  → cambio RELATIVO sobre la lista
        //     real del servidor (es lo que manda la pantalla desde el 13-09-2026);
        //   {roles: [...]}                       → lista completa (compatibilidad).
        //
        // El relativo existe por un incidente: cada interruptor de «Accesos por
        // rol» enviaba la lista ENTERA que la pantalla tenía en memoria —y con el
        // motor Go esa lista era una de demo: admin y caja—, así que un solo clic
        // apagó vendedor, farmacéutico, dr y el rol propio. Con el relativo, una
        // pantalla vieja o mal alimentada solo puede cambiar el rol que se pulsó.
        $request->validate([
            'roles' => 'sometimes|array',
            'roles.*' => 'string',
            'alternar' => 'sometimes|string',
            'confirmar' => 'sometimes|boolean']);

        $tenant = app()->has('tenant') ? app('tenant') : null;
        $companyId = $tenant->id ?? null;
        if (! $companyId) {
            return response()->json(['message' => 'No se pudo resolver la compañía activa.'], 422);
        }

        $antes = \App\Support\ActiveRoles::get((int) $companyId);
        $slug = strtolower(trim((string) $request->input('alternar', '')));
        if ($slug !== '') {
            if ($slug === 'admin') {
                return response()->json(['message' => 'El rol admin siempre está activo.'], 422);
            }
            if (in_array($slug, $antes, true)) {
                // Desactivar un rol que tiene usuarios los deja sin acceso a lo
                // que ese rol les daba: se pide confirmación explícita.
                $enUso = DB::table('users')->where('company_id', $companyId)->where('role', $slug)
                    ->where('is_active', true)->count();
                if ($enUso > 0 && ! $request->boolean('confirmar')) {
                    return response()->json([
                        'message' => "{$enUso} usuario(s) tienen el rol «{$slug}». Confirma para desactivarlo.",
                        'requiere_confirmacion' => true, 'usuarios' => $enUso, 'rol' => $slug,
                    ], 409);
                }
                $lista = array_values(array_diff($antes, [$slug]));
            } else {
                $lista = array_merge($antes, [$slug]);
            }
        } elseif ($request->has('roles')) {
            $lista = (array) $request->input('roles');
        } else {
            return response()->json(['message' => 'Indica «alternar» (un rol) o «roles» (la lista).'], 422);
        }
        $activos = \App\Support\ActiveRoles::set((int) $companyId, $lista);
        // Quién, cuándo y qué: antes → después. Cada clic en un interruptor de
        // «Accesos por rol» pasa por aquí, así que cada clic deja su rastro.
        $quitados = array_values(array_diff($antes, $activos));
        $puestos  = array_values(array_diff($activos, $antes));
        if ($quitados || $puestos) {
            $detalle = ($quitados ? 'desactivó ' . implode(',', $quitados) : '')
                . ($quitados && $puestos ? ' · ' : '')
                . ($puestos ? 'activó ' . implode(',', $puestos) : '')
                . ' → ' . implode(',', $activos);
            \App\Support\Permisos\Permisos::registrar($request->user(), 'roles:activos', 'permitida', $detalle, 'roles', true);
        }

        return response()->json(['roles_activos' => $activos]);
    }

    /** GET /permisos/bitacora (admin) — la bitácora de la empresa, filtrable. */
    public function bitacora(Request $request)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $companyId = $tenant->id ?? null;
        if (! $companyId) return response()->json(['message' => 'Empresa no resuelta.'], 422);
        if (! \App\Support\Permisos\Permisos::activa((int) $companyId)) {
            return response()->json(['message' => 'La bitácora es parte de la app «Personalizar Roles». Instálala en Aplicaciones.'], 422);
        }
        if (! Schema::hasTable('action_log')) return response()->json(['items' => []]);

        $q = DB::table('action_log')->where('company_id', $companyId)->orderByDesc('id');
        if ($request->query('resultado') === 'rechazada') $q->where('resultado', 'rechazada');
        if ($request->filled('usuario')) $q->where('user_id', (int) $request->query('usuario'));
        if ($request->filled('dia')) $q->whereDate('created_at', $request->query('dia'));
        return response()->json(['items' => $q->limit(300)->get()]);
    }

    public function update(Request $request)
    {
        $request->validate([
            'role' => 'required|string',
            'view_ids' => 'present|array',
            'acciones' => 'sometimes|array',
            'acciones.*' => 'string',
            'alcances' => 'sometimes|array',
            'condiciones' => 'sometimes|array']);

        $tenant = app()->has('tenant') ? app('tenant') : null;
        $companyId = $tenant->id ?? null;
        if (! $companyId) {
            return response()->json(['message' => 'No se pudo resolver la compañía activa.'], 422);
        }
        if ($request->input('role') === 'admin') {
            return response()->json(['message' => 'El rol admin siempre tiene acceso completo y no es editable.'], 422);
        }

        DB::table('role_permissions')->where('company_id', $companyId)->where('role', $request->input('role'))->delete();

        $now = now();
        $rows = collect($request->input('view_ids'))->unique()->map(fn ($viewId) => [
            'company_id' => $companyId,
            'role' => $request->input('role'),
            'view_id' => $viewId,
            'allowed' => true,
            'created_at' => $now,
            'updated_at' => $now])->values()->all();

        if (! empty($rows)) {
            DB::table('role_permissions')->insert($rows);
        }

        // ── Fase 1: overrides de acciones/alcances/condiciones (opcionales) ──
        // Se validan contra el CONTRATO: acción inexistente o no delegable → 422.
        if ($request->hasAny(['acciones', 'alcances', 'condiciones'])) {
            if (! \App\Support\Permisos\Permisos::activa((int) $companyId)) {
                return response()->json(['message' => 'Personalizar acciones y alcances requiere la app «Personalizar Roles» del hub. Instálala en Aplicaciones.'], 422);
            }
        }
        if ($request->hasAny(['acciones', 'alcances', 'condiciones']) && Schema::hasTable('role_action_permissions')) {
            $acciones = collect((array) $request->input('acciones', []))->unique()->values();
            foreach ($acciones as $id) {
                if (! \App\Support\Permisos\Catalogo::accionExiste($id)) {
                    return response()->json(['message' => "La acción '{$id}' no existe en el catálogo."], 422);
                }
                if (! \App\Support\Permisos\Catalogo::esDelegable($id)) {
                    return response()->json(['message' => "La acción '{$id}' es del titular y no se delega."], 422);
                }
            }
            $alcances = collect((array) $request->input('alcances', []))
                ->filter(fn ($v) => in_array($v, ['own', 'all', 'camara'], true))->all();
            $condiciones = collect((array) $request->input('condiciones', []))
                ->map(fn ($v) => mb_substr(trim((string) $v), 0, 40))->filter()->all();
            DB::table('role_action_permissions')->updateOrInsert(
                ['company_id' => $companyId, 'role' => $request->input('role')],
                ['actions' => json_encode($acciones->all()), 'scopes' => json_encode((object) $alcances),
                 'conditions' => json_encode((object) $condiciones), 'updated_at' => now(),
                 'created_at' => now()]
            );
            \App\Support\Permisos\Permisos::olvidar((int) $companyId, (string) $request->input('role'));
            \App\Support\Permisos\Permisos::registrar($request->user(), 'permisos:cambio', 'permitida',
                $request->input('role') . ' · ' . count((array) $request->input('acciones', [])) . ' acciones', 'pantalla');
        }

        // Las vistas de un rol también se anotan siempre (antes solo se anotaba
        // el cambio de acciones, y solo con la app de roles instalada).
        \App\Support\Permisos\Permisos::registrar($request->user(), 'roles:vistas', 'permitida',
            $request->input('role') . ' · ' . count((array) $request->input('view_ids')) . ' vistas', 'roles', true);
        return response()->json(['role' => $request->input('role'), 'view_ids' => $request->input('view_ids')]);
    }

    /* ─── Umbrales de alerta del negocio (companies.config_json) ─────────
       Descuentos o cambios de precio/costo por encima del % configurado se
       registran como ⚠ ALERTA en la bitácora. Solo el admin los edita; no
       requieren la app «personalizar-roles» (son config del negocio). */

    public function umbrales(Request $request)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (! $tenant) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $cfg = is_array($tenant->config_json ?? null) ? $tenant->config_json
             : (json_decode((string) ($tenant->config_json ?? ''), true) ?: []);
        return response()->json(['umbrales' => $cfg['alertas_umbral'] ?? new \stdClass()]);
    }

    public function guardarUmbrales(Request $request)
    {
        $user = $request->user();
        if (strtolower((string) ($user->role ?? '')) !== 'admin') {
            return response()->json(['message' => 'Solo el administrador configura los umbrales.'], 403);
        }
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (! $tenant) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $cfg = is_array($tenant->config_json ?? null) ? $tenant->config_json
             : (json_decode((string) ($tenant->config_json ?? ''), true) ?: []);
        $umbrales = [];
        foreach (['descuento_pct', 'cambio_precio_pct'] as $clave) {
            $v = $request->input($clave);
            if ($v !== null && $v !== '') $umbrales[$clave] = min(100, max(0, round((float) $v, 1)));
        }
        $cfg['alertas_umbral'] = $umbrales;   // vacío = umbrales apagados
        DB::table('companies')->where('id', $tenant->id)
            ->update(['config_json' => json_encode($cfg), 'updated_at' => now()]);
        \App\Support\Permisos\Permisos::registrar($user, 'permisos:cambio', 'permitida',
            'umbrales: ' . json_encode($umbrales), 'pantalla');
        return response()->json(['ok' => true, 'umbrales' => $umbrales]);
    }

    /* ─── Roles PROPIOS de la empresa (app «personalizar-roles») ─────────
       Crear un rol lo CLONA de un rol base: vistas → role_permissions,
       acciones/alcances/condiciones → role_action_permissions. Desde ahí se
       edita como cualquier rol. users.role guarda el slug (rol_...). */

    public function crearRol(Request $request)
    {
        $request->validate(['label' => 'required|string|min:3|max:30', 'base_role' => 'required|string']);
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $companyId = $tenant->id ?? null;
        if (! $companyId) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! \App\Support\Permisos\Permisos::activa($companyId)) {
            return response()->json(['message' => 'Crear roles requiere la app «Personalizar Roles» instalada.'], 422);
        }
        if (! Schema::hasTable('company_roles')) {
            return response()->json(['message' => 'Falta la migración company_roles en esta empresa.'], 422);
        }
        $base = strtolower(trim((string) $request->input('base_role')));
        if (! in_array($base, \App\Support\ActiveRoles::ALL, true) || $base === 'admin') {
            return response()->json(['message' => 'Elige un rol base válido (no admin).'], 422);
        }
        $label = trim((string) $request->input('label'));
        $slug = 'rol_' . \Illuminate\Support\Str::slug($label, '_');
        $slug = mb_substr($slug, 0, 32);
        if (in_array($slug, \App\Support\ActiveRoles::ALL, true)
            || DB::table('company_roles')->where('company_id', $companyId)->where('slug', $slug)->exists()) {
            return response()->json(['message' => 'Ya existe un rol con ese nombre.'], 422);
        }

        $defaults = \App\Support\Permisos\Catalogo::defaults();
        // Vistas efectivas del base: lo guardado por la empresa o el default.
        $vistas = DB::table('role_permissions')->where('company_id', $companyId)
            ->where('role', $base)->where('allowed', true)->pluck('view_id')->all();
        if (! $vistas) $vistas = $defaults['vistas'][$base] ?? [];
        // Acciones efectivas del base.
        $fila = Schema::hasTable('role_action_permissions')
            ? DB::table('role_action_permissions')->where('company_id', $companyId)->where('role', $base)->first()
            : null;
        $acciones = $fila ? (json_decode((string) $fila->actions, true) ?? []) : ($defaults['acciones'][$base] ?? []);
        $alcances = $fila ? (json_decode((string) $fila->scopes, true) ?? []) : ($defaults['alcances'][$base] ?? []);
        $condiciones = $fila ? (json_decode((string) $fila->conditions, true) ?? []) : ($defaults['condiciones'][$base] ?? []);

        DB::transaction(function () use ($request, $companyId, $slug, $label, $base, $vistas, $acciones, $alcances, $condiciones) {
            DB::table('company_roles')->insert([
                'company_id' => $companyId, 'slug' => $slug, 'label' => mb_substr($label, 0, 40),
                'color' => preg_match('/^#[0-9a-fA-F]{3,8}$/', (string) $request->input('color', '')) ? $request->input('color') : '#0e9384',
                'base_role' => $base, 'created_at' => now(), 'updated_at' => now(),
            ]);
            foreach (array_unique($vistas) as $v) {
                DB::table('role_permissions')->insert([
                    'company_id' => $companyId, 'role' => $slug, 'view_id' => $v, 'allowed' => true,
                    'created_at' => now(), 'updated_at' => now(),
                ]);
            }
            if (Schema::hasTable('role_action_permissions')) {
                DB::table('role_action_permissions')->insert([
                    'company_id' => $companyId, 'role' => $slug,
                    'actions' => json_encode(array_values($acciones)),
                    'scopes' => json_encode($alcances), 'conditions' => json_encode($condiciones),
                    'created_at' => now(), 'updated_at' => now(),
                ]);
            }
            $activos = \App\Support\ActiveRoles::get($companyId);
            $activos[] = $slug;
            \App\Support\ActiveRoles::set($companyId, $activos);
        });
        \App\Support\Permisos\Permisos::olvidar((int) $companyId, $slug);
        \App\Support\Permisos\Permisos::registrar($request->user(), 'roles:crear', 'permitida', "rol nuevo {$slug} (base {$base})", 'roles', true);
        return response()->json(['ok' => true, 'slug' => $slug, 'label' => $label, 'base_role' => $base]);
    }

    public function eliminarRol(Request $request, $slug)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        $companyId = $tenant->id ?? null;
        if (! $companyId || ! Schema::hasTable('company_roles')) return response()->json(['message' => 'No disponible.'], 400);
        $rol = DB::table('company_roles')->where('company_id', $companyId)->where('slug', $slug)->first();
        if (! $rol) return response()->json(['message' => 'Rol no encontrado.'], 404);
        $enUso = DB::table('users')->where('company_id', $companyId)->where('role', $slug)->count();
        if ($enUso > 0) {
            return response()->json(['message' => "No se puede eliminar: {$enUso} usuario(s) tienen este rol. Cámbialos de rol primero."], 422);
        }
        DB::table('company_roles')->where('id', $rol->id)->delete();
        DB::table('role_permissions')->where('company_id', $companyId)->where('role', $slug)->delete();
        if (Schema::hasTable('role_action_permissions')) {
            DB::table('role_action_permissions')->where('company_id', $companyId)->where('role', $slug)->delete();
        }
        $activos = array_values(array_diff(\App\Support\ActiveRoles::get($companyId), [$slug]));
        \App\Support\ActiveRoles::set($companyId, $activos);
        \App\Support\Permisos\Permisos::olvidar((int) $companyId, (string) $slug);
        \App\Support\Permisos\Permisos::registrar($request->user(), 'roles:eliminar', 'permitida', "rol eliminado {$slug}", 'roles', true);
        return response()->json(['ok' => true]);
    }
}
