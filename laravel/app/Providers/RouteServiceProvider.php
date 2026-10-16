<?php
namespace App\Providers;

use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Foundation\Support\Providers\RouteServiceProvider as ServiceProvider;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\Facades\RateLimiter;

class RouteServiceProvider extends ServiceProvider
{
    public const HOME = '/';

    protected $namespace = 'App\\Http\\Controllers';

    public function boot()
    {
        // Límite del login por IP (barrera antifuerza-bruta), EXCEPTO para
        // INNOMAX: su SPA de servicio dispara varias llamadas a oauth/token en
        // ráfaga al cargar y agotaba el cupo durante la demo. El edge marca
        // esas peticiones con «X-Tenant-Slug: innomax», así que solo ahí se
        // levanta el tope — las demás boticas (incluida Botica Lima real, que
        // comparte la ruta) conservan la protección de 30/min.
        // ACTUALIZADO EL 13-09-2026 (auditoría · A-02/A-03). La exención por
        // cabecera se quitó: `X-Tenant-Slug` la elige el NAVEGADOR en los hosts
        // que no la fijan en el proxy, así que bastaba mandar «innomax» para
        // tener fuerza bruta ilimitada contra CUALQUIER instancia.
        //
        // Dos topes a la vez, porque protegen de cosas distintas:
        //   · por IP     — un atacante probando muchas contraseñas de un correo;
        //   · por correo — un atacante repartiendo el ataque entre muchas IP.
        // La demo de INNOMAX que motivó la exención abre varias pestañas a la
        // vez, no 30 logins por minuto: con 20/min por IP le sobra.
        RateLimiter::for('login', function (Request $request) {
            $correo = strtolower(trim((string) ($request->input('username') ?: $request->input('email'))));
            return [
                Limit::perMinute(20)->by('ip:' . $request->ip()),
                Limit::perMinute(8)->by('correo:' . ($correo !== '' ? $correo : $request->ip())),
            ];
        });

        $this->routes(function () {
            Route::prefix('api')
                ->middleware('api')
                ->namespace($this->namespace)
                ->group(base_path('routes/api.php'));

            Route::middleware('web')
                ->namespace($this->namespace)
                ->group(base_path('routes/web.php'));
        });
    }
}
