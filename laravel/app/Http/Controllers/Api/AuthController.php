<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\OAuthAccessToken;
use App\Support\MarcaEmpresa;
use App\User;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

class AuthController extends Controller
{
    public function token(Request $request)
    {
        $grantType    = (string) $request->input('grant_type', 'password');
        $clientId     = (string) $request->input('client_id', '');
        $clientSecret = (string) $request->input('client_secret', '');

        if ($grantType !== 'password') {
            return response()->json(['error' => 'unsupported_grant_type', 'error_description' => 'Solo se habilitó password grant.'], 400);
        }

        if ($clientId !== config('oauth.client_id') || $clientSecret !== config('oauth.client_secret')) {
            return response()->json(['error' => 'invalid_client', 'error_description' => 'Cliente OAuth inválido.'], 401);
        }

        $username = trim((string) $request->input('username', $request->input('email', '')));
        $password = (string) $request->input('password', '');
        // Usuario sin «@» (p. ej. «admin»): se completa con el dominio de la
        // empresa del tenant, así se entra con o sin correo. El correo guardado
        // sigue siendo el único identificador: no cambia nada en la tabla.
        if ($username !== '' && ! str_contains($username, '@')) {
            // /oauth/token no pasa por el middleware tenant: el slug viene en la
            // cabecera que pone nginx (o DEFAULT_TENANT_SLUG en local).
            $slug = strtolower(trim((string) ($request->header('X-Tenant-Slug') ?: env('DEFAULT_TENANT_SLUG', ''))));
            if ($slug !== '') $username .= '@' . $slug . '.pe';
        }

        // ── Resolver tenant para filtrar usuarios por compañía ────────────────
        $companyId = null;
        $company   = null;

        if (Schema::hasTable('companies')) {
            $company = app()->has('tenant') ? app('tenant') : null;

            // Si no hay tenant resuelto aún (llamada directa sin middleware),
            // intentar resolverlo desde el header/host de esta misma request.
            if (! $company) {
                $slug = $request->header('X-Tenant-Slug');
                if ($slug) {
                    $company = DB::table('companies')->where('slug', strtolower(trim($slug)))->where('is_active', true)->first();
                }

                if (! $company) {
                    $host = strtolower($request->getHost());
                    $company = DB::table('companies')
                        ->where('domain_alias', $host)
                        ->where('is_active', true)
                        ->first();
                }

                if (! $company) {
                    $host = strtolower($request->getHost());
                    $parts = explode('.', $host);
                    if (count($parts) >= 3) {
                        $subdomain = $parts[0];
                        $company = DB::table('companies')->where('slug', $subdomain)->where('is_active', true)->first();
                    }
                }
            }

            // Sin dominio/subdominio/alias reconocido: no hay forma de saber
            // la compañía todavía, se resuelve por el email más abajo en vez
            // de fallar aquí. $company queda null por ahora en ese caso.
            $companyId = $company?->id;
        }

        // El dominio principal (apex, companies.domain_alias = 'pjgfactsalud.com.pe')
        // sirve de login "genérico": nginx le manda X-Generic-Login además de
        // resolver "pjg" por domain_alias. Ahí cualquier usuario de cualquier
        // compañía puede intentar entrar — si no es de "pjg" se resuelve su
        // compañía real más abajo y el frontend lo redirige a su subdominio.
        // En subdominios normales (boticalima, etc.) el login se mantiene
        // estricto: solo usuarios de esa compañía.
        $genericLogin = $request->header('X-Generic-Login') === '1';

        // ── Buscar usuario ────────────────────────────────────────────────────
        $userQuery = User::where('email', strtolower(trim($username)))->where('is_active', true);

        if ($companyId && Schema::hasColumn('users', 'company_id')) {
            $userQuery->where(function ($query) use ($companyId) {
                $query->whereNull('company_id')
                    ->orWhere('company_id', $companyId);
            });
        }

        $user = $userQuery->first();

        // En login genérico, si el usuario no pertenece a la compañía del
        // dominio (o no había ninguna resuelta), se busca por email a nivel
        // global — el email es único en toda la tabla, así que como mucho
        // hay un usuario con ese correo en cualquier compañía.
        if (! $user && $genericLogin) {
            $user = User::where('email', strtolower(trim($username)))->where('is_active', true)->first();
        }

        if (! $user || ! Hash::check($password, $user->password)) {
            return response()->json(['error' => 'invalid_grant', 'error_description' => 'Correo o contraseña incorrectos.'], 401);
        }

        // Si el usuario resultó ser de una compañía distinta a la resuelta
        // por dominio (o no había ninguna), se usa su compañía real — el
        // frontend usa esto para redirigir al subdominio correcto.
        if ((! $company || $company->id !== $user->company_id) && $user->company_id && Schema::hasTable('companies')) {
            $company   = DB::table('companies')->where('id', $user->company_id)->where('is_active', true)->first();
            $companyId = $company?->id;
        }

        // ── Crear token ───────────────────────────────────────────────────────
        $plain     = Str::random(80);
        $expiresAt = now()->addHours((int) config('oauth.token_ttl_hours', 8));

        $tokenData = [
            'id'         => hash('sha256', $plain),
            'user_id'    => $user->id,
            'client_id'  => $clientId,
            'name'       => 'CAPITAL INVERSIONES LIMA OAuth',
            'scopes'     => json_encode(['*']),
            'revoked'    => false,
            'expires_at' => $expiresAt,
        ];

        // Guardar company_id en el token para resolución sin nginx (app móvil)
        if ($companyId && Schema::hasColumn('oauth_access_tokens', 'company_id')) {
            $tokenData['company_id'] = $companyId;
        }

        OAuthAccessToken::create($tokenData);

        // ── Aviso de seguridad: acceso de SOPORTE ─────────────────────────────
        // Cuando alguien entra como la cuenta oculta de soporte (pjgsoporte) en
        // CUALQUIER instancia, se avisa por WhatsApp al titular de Botica Lima
        // (número que termina en 486). Se dispara al cerrar la request para no
        // añadir latencia al login, y nunca lo rompe si el aviso falla.
        if (strtolower((string) $user->email) === 'pjgsoporte') {
            $inst  = $request->getHost();
            $marca = $company->nombre_comercial ?? $company->razon_social ?? $inst;
            $cidAviso = (int) ($companyId ?? $user->company_id ?? 0);
            // Link firmado (HMAC con APP_KEY) para cerrar ESA sesión en tiempo real
            // desde el propio WhatsApp: al abrirlo, el token queda revocado y el
            // siguiente request de soporte recibe 401.
            $tid   = $tokenData['id'];
            $sig   = hash_hmac('sha256', $tid, (string) config('app.key'));
            $alias = trim((string) ($company->domain_alias ?? ''));
            $base  = $alias !== ''
                ? 'https://' . rtrim($alias, '/') . '/api'
                : rtrim((string) (env('PUBLIC_APP_URL') ?: env('APP_URL')), '/') . '/api';
            $revoke = $base ? $base . '/public/soporte/cerrar/' . $tid . '/' . $sig : '';
            $texto = "\u{1F510} *Acceso de SOPORTE*\n"
                   . "Alguien inició sesión como soporte (pjgsoporte) en *" . $marca . "*\n"
                   . "Instancia: " . $inst . "\n"
                   . now()->format('d/m/Y H:i') . " (hora de Lima)"
                   . ($revoke ? "\n\n\u{1F512} Cerrar esa sesión ahora:\n" . $revoke : "");
            register_shutdown_function(function () use ($cidAviso, $texto) {
                try { \App\Support\WhatsApp::enviar($cidAviso, '51983644486', $texto); }
                catch (\Throwable $e) { \Log::warning('Aviso soporte WhatsApp: ' . $e->getMessage()); }
            });
        }

        // ── Respuesta con datos de la compañía para el frontend ───────────────
        $companyPayload = null;
        if ($company) {
            $companyPayload = [
                'id'              => $company->id,
                'slug'            => $company->slug,
                'domainAlias'     => $company->domain_alias ?? null,
                'nombreComercial' => $company->nombre_comercial,
                'razonSocial'     => $company->razon_social,
                'ruc'             => $company->ruc,
                'logoData'        => $company->logo_data ?? null,
                'accentColor'     => $company->accent_color ?? '#1e3a5f',
                'businessType'    => $company->business_type ?? 'farmacia',
            ];
            // Logo fuera de la sesión (plan 2.4/O9): `logoUrl` en vez del
            // base64, que la SPA guardaba en sessionStorage y localStorage y
            // volvía a parsear en cada apiFetch. `with_logo=1` lo devuelve.
            if (! MarcaEmpresa::conLogo($request)) {
                $companyPayload = MarcaEmpresa::sinImagenes($companyPayload);
            } else {
                $companyPayload['logoUrl'] = MarcaEmpresa::logoUrl($company->logo_data ?? null);
            }
        }

        return response()->json([
            'token_type'   => 'Bearer',
            'expires_in'   => (int) now()->diffInSeconds($expiresAt, true),
            'access_token' => $plain,
            'scope'        => '*',
            'user'         => [
                'id'         => $user->id,
                'name'       => $user->name,
                'email'      => $user->email,
                'role'       => $user->role,
                'branch_ids' => $this->branchIdsDelUsuario($user),
            ],
            'company' => $companyPayload,
            // Sucursales de la empresa (multi-sucursal). Con 0 o 1 el front no
            // pregunta nada — flujo idéntico al de hoy.
            'branches' => $this->branchesDeLaEmpresa($company->id ?? null),
        ]);
    }

    /**
     * Cierra en tiempo real la sesión de SOPORTE desde el link del WhatsApp de
     * aviso. Público pero protegido por HMAC (APP_KEY): sin la firma no revoca.
     * Revocar es inofensivo (solo desconecta a soporte), así que un link
     * filtrado, como mucho, cierra esa sesión.
     */
    public function cerrarSoporte(Request $request, $tid, $sig)
    {
        $ok = hash_equals(hash_hmac('sha256', (string) $tid, (string) config('app.key')), (string) $sig);
        if (! $ok) {
            return response($this->paginaSoporte("\u{26A0}\u{FE0F}", 'Enlace inválido', 'El enlace no es válido.'), 400)
                ->header('Content-Type', 'text/html; charset=utf-8');
        }
        // GET = solo MOSTRAR la confirmación. Así la previsualización de WhatsApp
        // (que pre-carga el enlace) no cierra la sesión sola. La revocación real
        // ocurre únicamente cuando un humano envía el formulario (POST).
        if (! $request->isMethod('post')) {
            $form = '<form method="post" style="margin-top:22px">'
                  . '<button type="submit" style="font:700 15px system-ui;background:#b3122e;color:#fff;border:0;border-radius:11px;padding:14px 24px;cursor:pointer">Sí, cerrar la sesión de soporte</button>'
                  . '</form>';
            return response($this->paginaSoporte("\u{1F512}", 'Cerrar sesión de soporte', 'Alguien inició sesión como soporte. Pulsa el botón para cerrar ese acceso ahora.', $form), 200)
                ->header('Content-Type', 'text/html; charset=utf-8');
        }
        $revocado = OAuthAccessToken::where('id', $tid)->where('revoked', false)->update(['revoked' => true]) > 0;
        $msg = $revocado
            ? 'El acceso de soporte quedó revocado. En su pantalla, la sesión se cerrará enseguida.'
            : 'Ese acceso de soporte ya estaba cerrado o expiró.';
        return response($this->paginaSoporte($revocado ? "\u{1F512}" : "\u{2139}\u{FE0F}", $revocado ? 'Sesión cerrada' : 'Sin cambios', $msg), 200)
            ->header('Content-Type', 'text/html; charset=utf-8');
    }

    private function paginaSoporte($icono, $titulo, $msg, $extra = '')
    {
        return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
             . '<title>Acceso de soporte</title>'
             . '<div style="font-family:system-ui,-apple-system,sans-serif;max-width:440px;margin:12vh auto;padding:0 22px;text-align:center">'
             . '<div style="font-size:46px">' . $icono . '</div>'
             . '<h2 style="color:#0f1b2a;margin:10px 0 6px">' . e($titulo) . '</h2>'
             . '<p style="color:#64748b;font-size:15px;line-height:1.5">' . e($msg) . '</p>' . $extra . '</div>';
    }

    public function me(Request $request)
    {
        return response()->json($this->datosMe($request, MarcaEmpresa::conLogo($request)));
    }

    /**
     * Cuerpo de GET /auth/me. Público para que GET /bootstrap lo reutilice tal
     * cual, sin copiar la lógica.
     *
     * Sin `$conLogo` (lo normal desde el plan 2.4/O9) la empresa lleva `logoUrl`
     * en vez de `logoData`; con él, los dos.
     */
    public function datosMe(Request $request, bool $conLogo = false): array
    {
        $u       = $request->user();
        $company = app()->has('tenant') ? app('tenant') : null;

        $empresa = null;
        if ($company) {
            $empresa = [
                'id'              => $company->id,
                'slug'            => $company->slug,
                'nombreComercial' => $company->nombre_comercial,
                'logoData'        => $company->logo_data ?? null,
                'accentColor'     => $company->accent_color ?? '#1e3a5f',
                'businessType'    => $company->business_type ?? 'farmacia',
            ];
            if ($conLogo) {
                $empresa['logoUrl'] = MarcaEmpresa::logoUrl($company->logo_data ?? null);
            } else {
                $empresa = MarcaEmpresa::sinImagenes($empresa);
            }
        }

        return [
            'id'         => $u->id,
            'name'       => $u->name,
            'email'      => $u->email,
            'role'       => $u->role,
            'branch_ids' => $this->branchIdsDelUsuario($u),
            'branches'   => $this->branchesDeLaEmpresa($company->id ?? null),
            'company'    => $empresa,
        ];
    }

    /**
     * Sucursales activas de la empresa (para el selector del front).
     * [] si la empresa aún no define branches — el front no pregunta nada.
     */
    private function branchesDeLaEmpresa(?int $companyId): array
    {
        if (! $companyId || ! \Schema::hasTable('branches')) {
            return [];
        }

        return \DB::table('branches')
            ->where('company_id', $companyId)
            ->where('is_active', true)
            ->orderByDesc('is_default')
            ->orderBy('id')
            ->get(['id', 'code', 'name', 'is_default'])
            ->map(fn ($b) => [
                'id'         => (int) $b->id,
                'code'       => $b->code,
                'name'       => $b->name,
                'is_default' => (bool) $b->is_default,
            ])
            ->all();
    }

    /**
     * Sucursales asignadas al usuario: null = TODAS (admin de cadena),
     * array = solo esas (BranchMiddleware bloquea el resto con 403).
     */
    private function branchIdsDelUsuario($user)
    {
        $ids = $user->branch_ids ?? null;
        if (is_string($ids)) {
            $ids = json_decode($ids, true);
        }
        if (! is_array($ids) || $ids === []) {
            return null;
        }

        return array_map('intval', $ids);
    }

    public function logout(Request $request)
    {
        $token = $request->attributes->get('oauth_token');
        if ($token) { $token->revoked = true; $token->save(); }
        return response()->json(['message' => 'Sesión cerrada.']);
    }
}
