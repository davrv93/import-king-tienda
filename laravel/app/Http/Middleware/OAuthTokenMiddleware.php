<?php
namespace App\Http\Middleware;
use App\Http\Controllers\Api\ImpersonationController;
use App\Models\OAuthAccessToken;
use Closure;
use Illuminate\Support\Facades\Auth;
class OAuthTokenMiddleware
{
    /**
     * Escrituras que SÍ se permiten con una sesión suplantada: solo estado de
     * interfaz (pestaña abierta, filtros, preferencias). Si no, «ver como» se
     * rompe en cuanto la app guarda dónde estabas.
     */
    private const ESCRITURAS_PERMITIDAS = [
        'api/app-state',
        'api/apphub/apps/role-simulator/impersonate/stop',
    ];

    public function handle($request, Closure $next)
    {
        $header = (string) $request->header('Authorization', '');
        if (stripos($header, 'Bearer ') !== 0) {
            return response()->json(['message' => 'Token Bearer requerido.'], 401);
        }
        $plain = trim(substr($header, 7));
        $hash = hash('sha256', $plain);
        $token = OAuthAccessToken::where('id', $hash)->where('revoked', false)->first();
        if (! $token || ($token->expires_at && $token->expires_at->isPast())) {
            return response()->json(['message' => 'Token inválido o expirado.'], 401);
        }
        $user = \App\User::where('id', $token->user_id)->where('is_active', true)->first();
        if (! $user) {
            return response()->json(['message' => 'Usuario inactivo o no encontrado.'], 401);
        }

        // ── Sesión suplantada: mirar sí, tocar no ────────────────────────────
        // «Ver el sistema como lo ve este usuario» es para mirar. Dejar escribir
        // convertiría cada acción del admin en un acto a nombre de otro que el
        // otro no puede desmentir. Solo pasa el estado de interfaz y el cierre
        // de la propia suplantación.
        $actorId = ImpersonationController::actorDe($token);
        if ($actorId !== null) {
            $request->attributes->set('impersonated_by', $actorId);
            $esEscritura = in_array($request->method(), ['POST', 'PUT', 'PATCH', 'DELETE'], true);
            $permitida = false;
            foreach (self::ESCRITURAS_PERMITIDAS as $ruta) {
                if ($request->is($ruta) || $request->is($ruta . '/*')) { $permitida = true; break; }
            }
            if ($esEscritura && ! $permitida) {
                return response()->json([
                    'message' => 'Estás viendo el sistema como ' . $user->name . '. La sesión suplantada es de solo lectura: '
                               . 'vuelve a tu sesión para hacer cambios.',
                    'impersonation_read_only' => true,
                ], 403);
            }
        }

        $token->last_used_at = now();
        $token->save();
        Auth::setUser($user);
        $request->attributes->set('oauth_token', $token);
        return $next($request);
    }
}
