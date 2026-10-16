<?php

namespace App\Support;

use App\Http\Controllers\Api\PublicCompanyController;
use Illuminate\Http\Request;

/**
 * Logo y fondo del login FUERA del JSON con sesión (plan de rendimiento 2.4/O9,
 * 10-10-2026). Continúa lo que F1.0 hizo con /public/company.
 *
 * `companies.logo_data` y `login_bg_image` guardan la imagen como data-URI en
 * base64 (≈56 kB el logo de Farmaconfianza) y viajaban dentro de /oauth/token,
 * /auth/me, /companies y /app-state/eule_companies_v1: ≈390 kB por arranque y
 * 56,8 kB que `getStoredAuth()` vuelve a parsear en CADA `apiFetch`.
 *
 * Ahora esas respuestas llevan `logoUrl` / `loginBgUrl` —la misma ruta con
 * versión que ya sirve /public/company (`/public/company/logo?v=<sha256[0:16]>`,
 * relativa a la base de la API)— y omiten el base64. Quien todavía lo necesite
 * pide `?with_logo=1` y lo recibe como siempre, ADEMÁS de las URLs.
 *
 * La versión la calcula PublicCompanyController::version(): es la misma cuenta
 * que hace el pod Go, así que la URL es idéntica venga de donde venga.
 */
final class MarcaEmpresa
{
    /** Claves que llevan imágenes en base64, en los dos estilos de nombre. */
    public const CLAVES_IMAGEN = ['logoData', 'logo_data', 'loginBgImage', 'login_bg_image'];

    /**
     * ¿El cliente pide el base64 de vuelta? `?with_logo=1` (también en el cuerpo
     * de un POST, para /oauth/token). Por omisión: no.
     */
    public static function conLogo(Request $request): bool
    {
        $v = $request->query('with_logo', $request->input('with_logo', ''));
        if (is_bool($v)) {
            return $v;
        }

        return in_array(strtolower(trim((string) $v)), ['1', 'true', 'si', 'sí', 'yes'], true);
    }

    /** `/public/company/logo?v=…` o null si no hay logo. */
    public static function logoUrl($raw): ?string
    {
        return self::ruta('logo', $raw);
    }

    /** `/public/company/login-bg?v=…` o null si no hay fondo. */
    public static function loginBgUrl($raw): ?string
    {
        return self::ruta('login-bg', $raw);
    }

    /**
     * Quita el base64 de una empresa (array u objeto, camelCase o snake_case) y
     * deja en su lugar `logoUrl` / `loginBgUrl` si no los traía. No toca nada
     * más: el resto de campos sale byte a byte igual.
     *
     * @param  array|object  $empresa
     * @return array|object  del mismo tipo que entró
     */
    public static function sinImagenes($empresa)
    {
        $esObjeto = is_object($empresa);
        $datos = $esObjeto ? get_object_vars($empresa) : $empresa;
        if (! is_array($datos)) {
            return $empresa;
        }

        $logo = $datos['logoData'] ?? $datos['logo_data'] ?? null;
        $fondo = $datos['loginBgImage'] ?? $datos['login_bg_image'] ?? null;
        $habiaLogo = array_key_exists('logoData', $datos) || array_key_exists('logo_data', $datos);
        $habiaFondo = array_key_exists('loginBgImage', $datos) || array_key_exists('login_bg_image', $datos);

        foreach (self::CLAVES_IMAGEN as $k) {
            unset($datos[$k]);
        }
        if ($habiaLogo && ! array_key_exists('logoUrl', $datos)) {
            $datos['logoUrl'] = self::logoUrl(is_string($logo) ? $logo : null);
        }
        if ($habiaFondo && ! array_key_exists('loginBgUrl', $datos)) {
            $datos['loginBgUrl'] = self::loginBgUrl(is_string($fondo) ? $fondo : null);
        }

        return $esObjeto ? (object) $datos : $datos;
    }

    private static function ruta(string $ruta, $raw): ?string
    {
        $v = PublicCompanyController::version(is_string($raw) ? $raw : null);

        return $v === null ? null : '/public/company/' . $ruta . '?v=' . $v;
    }
}
