<?php

namespace App\Services;

use Illuminate\Support\Facades\Log;

/**
 * Empuja (push, no polling) cambios de una compañía de producción hacia su
 * compañía vinculada en el ambiente de staging (companies.staging_company_id).
 *
 * Producción y staging corren en el mismo host EC2 y comparten la red Docker
 * "edge_net", así que el backend de producción puede llamar directamente al
 * backend de staging por nombre de contenedor — no hace falta polling ni
 * exponer nada públicamente.
 *
 * Los fallos de sincronización se registran mas NO deben romper la acción
 * principal del superadmin en producción (crear usuario, guardar SUNAT, etc.).
 */
class StagingSyncService
{
    private static function baseUrl(): string
    {
        return rtrim((string) env('STAGING_BACKEND_URL', 'http://pjg_staging_backend:8000'), '/');
    }

    private static function key(): string
    {
        return (string) env('SUPERADMIN_KEY', '');
    }

    private static function post(string $path, array $payload): bool
    {
        $url = self::baseUrl() . $path;
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => json_encode($payload),
            CURLOPT_HTTPHEADER => [
                'Content-Type: application/json',
                'X-SuperAdmin-Key: ' . self::key(),
            ],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_TIMEOUT => 15,
        ]);
        $res = curl_exec($ch);
        $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $err = curl_error($ch);
        curl_close($ch);

        if ($code < 200 || $code >= 300) {
            Log::warning('StagingSync: fallo al sincronizar', [
                'path' => $path,
                'http_code' => $code,
                'curl_error' => $err ?: null,
                'response' => $res ? substr((string) $res, 0, 500) : null,
            ]);
            return false;
        }
        return true;
    }

    /**
     * Copia name/email/rol/estado y el HASH de contraseña tal cual (bcrypt es
     * portable entre apps — no hace falta conocer el password en texto plano)
     * hacia el usuario equivalente en staging (upsert por email).
     */
    public static function pushUser(int $stagingCompanyId, array $user): bool
    {
        return self::post('/api/superadmin/sync/user', [
            'company_id' => $stagingCompanyId,
            'name' => $user['name'] ?? null,
            'email' => $user['email'] ?? null,
            'password_hash' => $user['password_hash'] ?? null,
            'role' => $user['role'] ?? 'user',
            'is_active' => $user['is_active'] ?? true,
        ]);
    }

    /**
     * Empuja la config SUNAT en TEXTO PLANO (sol_password/certificate_password
     * ya desencriptados en producción) porque cada ambiente tiene su propio
     * APP_KEY — el endpoint receptor en staging re-encripta con su propia
     * clave antes de guardar. El viaje es interno (edge_net), no público.
     */
    public static function pushSunatConfig(int $stagingCompanyId, array $fields): bool
    {
        return self::post('/api/superadmin/sync/sunat', array_merge($fields, [
            'company_id' => $stagingCompanyId,
        ]));
    }

    /**
     * Copia el certificado digital (bytes en base64) hacia el bucket MinIO
     * propio de staging.
     */
    public static function pushCertificate(int $stagingCompanyId, string $filename, string $binaryContent): bool
    {
        return self::post('/api/superadmin/sync/certificate', [
            'company_id' => $stagingCompanyId,
            'filename' => $filename,
            'content_base64' => base64_encode($binaryContent),
        ]);
    }
}
