<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;

/**
 * Restringe una ruta a usuarios cuyo campo role (App\User) esté dentro de
 * la lista de roles permitidos. Uso: ->middleware('role:admin') o
 * ->middleware('role:admin,gerente'). Depende de que OAuthTokenMiddleware
 * ya haya corrido antes y dejado el usuario en Auth::setUser($user).
 */
class EnsureRole
{
    public function handle(Request $request, Closure $next, ...$roles)
    {
        $user = $request->user();

        if (! $user || ! in_array($user->role, $roles, true)) {
            return response()->json(['message' => 'No tiene permisos para realizar esta acción.'], 403);
        }

        return $next($request);
    }
}
