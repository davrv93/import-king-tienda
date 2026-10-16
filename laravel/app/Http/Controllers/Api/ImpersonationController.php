<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\OAuthAccessToken;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

/**
 * Suplantación de sesión — «ver el sistema como lo ve este usuario».
 *
 * Emite un token normal a nombre del usuario destino, marcado como
 * suplantación en `scopes` (impersonate:<id del admin>). El token del
 * administrador NO se toca: sigue vivo, y volver a la propia sesión es
 * recuperarlo en el navegador y revocar el prestado.
 *
 * Candados, todos comprobados en start():
 *   · solo un admin puede iniciarla (role:admin en la ruta);
 *   · el destino tiene que ser de SU misma empresa;
 *   · no se puede suplantar a otro admin — si no, un admin actúa a nombre de
 *     otro y la traza deja de significar nada;
 *   · el token dura 30 minutos y no se renueva;
 *   · queda fila en impersonation_sessions al abrir y al cerrar.
 *
 * La sesión suplantada es de SOLO LECTURA: OAuthTokenMiddleware rechaza las
 * escrituras. El objetivo es ver lo que ve el otro, no obrar en su nombre —
 * una venta registrada por el admin a nombre del vendedor no la puede
 * desmentir nadie después.
 */
class ImpersonationController extends Controller
{
    private const TTL_MINUTOS = 30;

    /**
     * Id del administrador detrás de un token de suplantación, o null si el
     * token es una sesión normal. `scopes` viaja como array por el cast del
     * modelo: ['impersonate', '<id>'].
     */
    public static function actorDe($token): ?int
    {
        $s = $token->scopes ?? null;
        if (is_array($s) && count($s) === 2 && $s[0] === 'impersonate') return (int) $s[1];
        return null;
    }

    private function companyId(): ?int
    {
        return app()->bound('tenant') ? (int) app('tenant')->id : null;
    }

    // ── POST /apphub/apps/role-simulator/impersonate/{id} ────────────────────
    public function start(Request $request, $id)
    {
        $actor = $request->user();
        $companyId = $this->companyId() ?: ($actor->company_id ?? null);

        $destino = \App\User::where('id', (int) $id)
            ->when($companyId, fn ($q) => $q->where('company_id', $companyId))
            ->first();

        if (! $destino) {
            return response()->json(['message' => 'Ese usuario no existe en esta empresa.'], 404);
        }
        if ((int) $destino->id === (int) $actor->id) {
            return response()->json(['message' => 'Ya estás en tu propia sesión.'], 422);
        }
        if ($destino->role === 'admin') {
            return response()->json([
                'message' => 'No se puede suplantar a otro administrador: la traza dejaría de distinguir quién hizo qué.',
            ], 422);
        }
        if (! $destino->is_active) {
            return response()->json(['message' => 'Esa cuenta está inactiva.'], 422);
        }

        $plano = Str::random(64);
        $hash = hash('sha256', $plano);
        $expira = now()->addMinutes(self::TTL_MINUTOS);

        OAuthAccessToken::create([
            'id' => $hash,
            'user_id' => $destino->id,
            'client_id' => (string) config('oauth.client_id'),
            'name' => 'impersonation',
            'scopes' => ['impersonate', (string) $actor->id],   // el modelo castea scopes a array
            'revoked' => false,
            'expires_at' => $expira,
            'company_id' => $destino->company_id,
        ]);

        if (Schema::hasTable('impersonation_sessions')) {
            DB::table('impersonation_sessions')->insert([
                'company_id' => $companyId,
                'actor_user_id' => $actor->id,
                'target_user_id' => $destino->id,
                'actor_email' => $actor->email,
                'target_email' => $destino->email,
                'target_role' => $destino->role,
                'token_id' => $hash,
                'started_at' => now(),
                'ip' => $request->ip(),
                'user_agent' => Str::limit((string) $request->userAgent(), 250, ''),
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        }

        return response()->json([
            'access_token' => $plano,
            'token_type' => 'Bearer',
            'expires_at' => $expira->toIso8601String(),
            'expires_in' => self::TTL_MINUTOS * 60,
            'solo_lectura' => true,
            'usuario' => [
                'id' => $destino->id, 'name' => $destino->name,
                'email' => $destino->email, 'role' => $destino->role,
            ],
            'actor' => ['id' => $actor->id, 'name' => $actor->name, 'email' => $actor->email],
        ], 201);
    }

    // ── POST /apphub/apps/role-simulator/impersonate/stop ────────────────────
    // La llama la sesión SUPLANTADA con su propio token: revoca ese token y
    // cierra la fila. El del administrador nunca se tocó, así que el navegador
    // solo tiene que volver a usarlo.
    public function stop(Request $request)
    {
        $token = $request->attributes->get('oauth_token');
        if (! $token || self::actorDe($token) === null) {
            return response()->json(['message' => 'Esta sesión no es una suplantación.'], 422);
        }

        $token->revoked = true;
        $token->save();

        if (Schema::hasTable('impersonation_sessions')) {
            DB::table('impersonation_sessions')
                ->where('token_id', $token->id)->whereNull('ended_at')
                ->update(['ended_at' => now(), 'ended_reason' => 'manual', 'updated_at' => now()]);
        }

        return response()->json(['ok' => true]);
    }

    // ── GET /apphub/apps/role-simulator/impersonate/status ───────────────────
    public function status(Request $request)
    {
        $token = $request->attributes->get('oauth_token');
        $actorId = $token ? self::actorDe($token) : null;
        if ($actorId === null) {
            return response()->json(['suplantando' => false]);
        }
        $actor = \App\User::find($actorId);
        $u = $request->user();

        return response()->json([
            'suplantando' => true,
            'solo_lectura' => true,
            'expira' => optional($token->expires_at)->toIso8601String(),
            'usuario' => ['id' => $u->id, 'name' => $u->name, 'email' => $u->email, 'role' => $u->role],
            'actor' => $actor ? ['id' => $actor->id, 'name' => $actor->name, 'email' => $actor->email] : null,
        ]);
    }

    // ── GET /apphub/apps/role-simulator/impersonate/history ──────────────────
    public function history()
    {
        if (! Schema::hasTable('impersonation_sessions')) return response()->json([]);
        $companyId = $this->companyId();
        return response()->json(
            DB::table('impersonation_sessions')
                ->when($companyId, fn ($q) => $q->where('company_id', $companyId))
                ->orderByDesc('started_at')->limit(50)->get()
        );
    }
}
