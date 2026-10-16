<?php

namespace App\Http\Middleware;

use App\Support\SuperAdminAuth;
use Closure;
use Illuminate\Http\Request;

/**
 * Protege todo el grupo de rutas /api/superadmin/*.
 * Antes solo SuperAdminController validaba X-SuperAdmin-Key método por
 * método; las rutas de UserController (gestión de usuarios) no tenían
 * ninguna verificación y quedaban abiertas sin autenticación.
 */
class SuperAdminKeyMiddleware
{
    public function handle(Request $request, Closure $next)
    {
        // Solo por cabecera. Antes se aceptaba `?key=` y la clave terminaba
        // escrita en los registros de nginx de cada petición (auditoría · C-01).
        $key = $request->header('X-SuperAdmin-Key');

        if (! SuperAdminAuth::check($key)) {
            return response()->json(['message' => 'No autorizado.'], 401);
        }

        return $next($request);
    }
}
