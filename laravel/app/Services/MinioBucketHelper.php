<?php

namespace App\Services;

use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Throwable;

/**
 * MinioBucketHelper — FIX 2026-06-30 (hotfix NoSuchBucket)
 *
 * PROBLEMA:
 *   El servicio `minio-init` en docker-compose es el único responsable de
 *   crear el bucket (`mc mb -p local/{bucket}`). Si ese contenedor nunca
 *   corrió (por ejemplo, se levantó solo `backend` sin el resto del stack),
 *   corrió antes de que MinIO terminara de inicializar pese al healthcheck,
 *   o el volumen de MinIO se recreó sin bucket, cualquier subida desde el
 *   backend falla con "NoSuchBucket" — un error que el usuario no puede
 *   resolver sin acceso a la consola de MinIO.
 *
 * FIX:
 *   Antes de cualquier operación de escritura en el disco `s3`, el backend
 *   mismo verifica si el bucket existe y lo crea si falta, usando el SDK
 *   nativo de AWS que ya trae el adapter de Flysystem instalado
 *   (league/flysystem-aws-s3-v3). Esto hace que el sistema se autorepare
 *   sin depender del orden de arranque de `minio-init`.
 */
class MinioBucketHelper
{
    private static array $checked = [];

    /**
     * Garantiza que el bucket del disco `s3` exista. Devuelve true si el
     * bucket existe (ya estaba o se acaba de crear), false si no se pudo
     * verificar/crear (ej. MinIO no responde en absoluto).
     *
     * El resultado se cachea en memoria por request/proceso para no hacer
     * esta verificación en cada subida individual dentro del mismo ciclo
     * de vida del proceso PHP.
     */
    public static function ensureBucket(string $disk = 's3'): bool
    {
        if (isset(self::$checked[$disk])) {
            return self::$checked[$disk];
        }

        $bucket = (string) config("filesystems.disks.{$disk}.bucket");

        if ($bucket === '') {
            self::$checked[$disk] = false;
            return false;
        }

        try {
            $client = self::s3Client($disk);

            if ($client->doesBucketExistV2($bucket)) {
                self::$checked[$disk] = true;
                return true;
            }

            Log::warning("MinioBucketHelper: el bucket '{$bucket}' no existía, creándolo automáticamente.");

            $client->createBucket(['Bucket' => $bucket]);

            // Esperar a que el bucket esté disponible (consistencia eventual,
            // normalmente instantánea en MinIO pero por seguridad).
            try {
                $client->waitUntil('BucketExists', ['Bucket' => $bucket]);
            } catch (Throwable $e) {
                // No crítico: si el wait falla, igual seguimos — el caller
                // reintentará la operación real de todas formas.
            }

            self::$checked[$disk] = true;
            return true;
        } catch (Throwable $e) {
            Log::error('MinioBucketHelper: no se pudo verificar/crear el bucket: ' . $e->getMessage());
            self::$checked[$disk] = false;
            return false;
        }
    }

    /**
     * Limpia la caché en memoria (útil en tests o si se reconfigura el
     * disco a mitad de un proceso de larga duración como un worker).
     */
    public static function resetCache(): void
    {
        self::$checked = [];
    }

    /**
     * Obtiene el cliente S3 nativo (Aws\S3\S3Client) desde el adapter de
     * Flysystem que usa el disco de Laravel, sin reinstanciar credenciales
     * a mano — reutiliza exactamente la misma configuración de
     * config/filesystems.php que ya usa Storage::disk('s3').
     */
    private static function s3Client(string $disk): \Aws\S3\S3Client
    {
        $disco = Storage::disk($disk);

        // Desde Laravel 9 (Flysystem 3), el disco S3 es un
        // Illuminate\Filesystem\AwsS3V3Adapter y expone getClient() el
        // mismo. La cadena de Laravel 8 —getDriver()->getAdapter()— ya no
        // vale: League\Flysystem\Filesystem dejo de tener getAdapter() y
        // llamarla revienta.
        if (method_exists($disco, 'getClient')) {
            return $disco->getClient();
        }

        // Fallback: construir el cliente manualmente con la misma config
        // que usa el disco, por si el adapter cambia de implementación.
        $config = config("filesystems.disks.{$disk}");

        return new \Aws\S3\S3Client([
            'credentials' => [
                'key' => $config['key'] ?? '',
                'secret' => $config['secret'] ?? '',
            ],
            'region' => $config['region'] ?? 'us-east-1',
            'version' => 'latest',
            'endpoint' => $config['endpoint'] ?? null,
            'use_path_style_endpoint' => $config['use_path_style_endpoint'] ?? true,
        ]);
    }
}
