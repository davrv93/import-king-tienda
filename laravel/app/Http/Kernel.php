<?php
namespace App\Http;
use Illuminate\Foundation\Http\Kernel as HttpKernel;
class Kernel extends HttpKernel
{
    protected $middleware = [
        \Illuminate\Http\Middleware\HandleCors::class,
        \Illuminate\Foundation\Http\Middleware\PreventRequestsDuringMaintenance::class,
        \Illuminate\Foundation\Http\Middleware\ValidatePostSize::class,
        \App\Http\Middleware\TrimStrings::class,
        \Illuminate\Foundation\Http\Middleware\ConvertEmptyStringsToNull::class,
        \App\Http\Middleware\TrustProxies::class,
    ];
    protected $middlewareGroups = [
        'web' => [
            \App\Http\Middleware\EncryptCookies::class,
            \Illuminate\Cookie\Middleware\AddQueuedCookiesToResponse::class,
            \Illuminate\Session\Middleware\StartSession::class,
            \Illuminate\View\Middleware\ShareErrorsFromSession::class,
            \App\Http\Middleware\VerifyCsrfToken::class,
            \Illuminate\Routing\Middleware\SubstituteBindings::class,
        ],
        'api' => [
            'throttle:3600,1',
            \Illuminate\Routing\Middleware\SubstituteBindings::class,
            // ETag por hash del cuerpo + 304 en los GET JSON (plan F2). No
            // toca respuestas que ya traen ETag, errores, flujos ni no-store.
            \App\Http\Middleware\EtagCondicional::class,
        ],
    ];
    protected $routeMiddleware = [
        'auth' => \Illuminate\Auth\Middleware\Authenticate::class,
        'auth.basic' => \Illuminate\Auth\Middleware\AuthenticateWithBasicAuth::class,
        'bindings' => \Illuminate\Routing\Middleware\SubstituteBindings::class,
        'cache.headers' => \Illuminate\Http\Middleware\SetCacheHeaders::class,
        'can' => \Illuminate\Auth\Middleware\Authorize::class,
        'guest' => \App\Http\Middleware\RedirectIfAuthenticated::class,
        'password.confirm' => \Illuminate\Auth\Middleware\RequirePassword::class,
        'signed' => \Illuminate\Routing\Middleware\ValidateSignature::class,
        'throttle' => \Illuminate\Routing\Middleware\ThrottleRequests::class,
        'verified' => \Illuminate\Auth\Middleware\EnsureEmailIsVerified::class,
        'oauth' => \App\Http\Middleware\OAuthTokenMiddleware::class,
        'tenant' => \App\Http\Middleware\TenantMiddleware::class,
        // Sucursal activa (multi-sucursal): resuelve X-Branch-Id → app('branch').
        // Requiere 'oauth' + 'tenant' ANTES (necesita usuario y empresa).
        'branch' => \App\Http\Middleware\BranchMiddleware::class,
        'superadmin.key' => \App\Http\Middleware\SuperAdminKeyMiddleware::class,
        'role' => \App\Http\Middleware\EnsureRole::class,
        'puede' => \App\Http\Middleware\EnsureAccion::class,
    ];
}
