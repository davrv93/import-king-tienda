<?php
namespace App\Services;

use Illuminate\Support\Facades\Storage;
use Exception;

class MinIOService
{
    /**
     * Prefijo de aislamiento por compañía dentro del bucket compartido
     * (AWS_BUCKET / MINIO_BUCKET, uno solo para todo el stack). No es un
     * bucket S3 real: usaba antes un disco 'minio' que nunca estuvo
     * configurado en config/filesystems.php, así que esto fallaba en
     * silencio. Ahora reutiliza el disco 's3' ya configurado contra MinIO
     * y trata este valor como carpeta/prefijo, no como bucket.
     * Formato: pjg-company-{company_id}
     */
    public static function getBucketName($companyId)
    {
        $bucket = 'pjg-company-' . $companyId;
        return strtolower(preg_replace('/[^a-z0-9-]/', '', $bucket));
    }

    /**
     * Crear bucket para una compañía
     */
    public static function createCompanyBucket($companyId, $companyName = null)
    {
        try {
            $bucket = self::getBucketName($companyId);
            $disk = Storage::disk('s3');

            // Verificar si bucket existe
            if (self::bucketExists($bucket)) {
                return [
                    'success' => true,
                    'bucket' => $bucket,
                    'message' => 'Bucket ya existe'
                ];
            }

            // Crear bucket
            $disk->makeDirectory($bucket);

            // Crear archivo de información del bucket
            $info = [
                'company_id' => $companyId,
                'company_name' => $companyName,
                'created_at' => now()->toIso8601String(),
                'bucket_name' => $bucket
            ];

            $disk->put("{$bucket}/.bucket-info.json", json_encode($info, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE));

            return [
                'success' => true,
                'bucket' => $bucket,
                'message' => 'Bucket creado exitosamente'
            ];
        } catch (Exception $e) {
            return [
                'success' => false,
                'error' => $e->getMessage(),
                'bucket' => null
            ];
        }
    }

    /**
     * Verificar si un bucket existe
     */
    public static function bucketExists($bucket)
    {
        try {
            $disk = Storage::disk('s3');
            return $disk->exists($bucket);
        } catch (Exception $e) {
            return false;
        }
    }

    /**
     * Obtener lista de archivos de una compañía
     */
    public static function listCompanyFiles($companyId, $path = '')
    {
        try {
            $bucket = self::getBucketName($companyId);
            $disk = Storage::disk('s3');

            if (!self::bucketExists($bucket)) {
                return ['files' => [], 'error' => 'Bucket no existe'];
            }

            $fullPath = $path ? "{$bucket}/{$path}" : $bucket;
            $files = $disk->files($fullPath);

            // Filtrar archivos de sistema
            $files = array_filter($files, function($f) {
                return !str_contains($f, '.bucket-info');
            });

            return ['files' => array_values($files), 'success' => true];
        } catch (Exception $e) {
            return ['files' => [], 'error' => $e->getMessage()];
        }
    }

    /**
     * Subir archivo a bucket de compañía
     */
    public static function uploadToCompanyBucket($companyId, $filePath, $fileContent, $fileName = null)
    {
        try {
            $bucket = self::getBucketName($companyId);
            $disk = Storage::disk('s3');

            // Crear bucket si no existe
            if (!self::bucketExists($bucket)) {
                self::createCompanyBucket($companyId);
            }

            $fullPath = "{$bucket}/{$filePath}";
            $disk->put($fullPath, $fileContent);

            return [
                'success' => true,
                'path' => $fullPath,
                'url' => self::getFileUrl($companyId, $filePath)
            ];
        } catch (Exception $e) {
            return [
                'success' => false,
                'error' => $e->getMessage()
            ];
        }
    }

    /**
     * Obtener URL de archivo de compañía
     */
    public static function getFileUrl($companyId, $filePath)
    {
        try {
            $bucket = self::getBucketName($companyId);
            $disk = Storage::disk('s3');
            $fullPath = "{$bucket}/{$filePath}";

            // Generar URL temporal (válida 1 hora)
            return $disk->temporaryUrl($fullPath, now()->addHour());
        } catch (Exception $e) {
            return null;
        }
    }

    /**
     * Descargar archivo de compañía
     */
    public static function getCompanyFile($companyId, $filePath)
    {
        try {
            $bucket = self::getBucketName($companyId);
            $disk = Storage::disk('s3');
            $fullPath = "{$bucket}/{$filePath}";

            if (!$disk->exists($fullPath)) {
                return null;
            }

            return $disk->get($fullPath);
        } catch (Exception $e) {
            return null;
        }
    }

    /**
     * Eliminar archivo de compañía
     */
    public static function deleteCompanyFile($companyId, $filePath)
    {
        try {
            $bucket = self::getBucketName($companyId);
            $disk = Storage::disk('s3');
            $fullPath = "{$bucket}/{$filePath}";

            $disk->delete($fullPath);

            return ['success' => true];
        } catch (Exception $e) {
            return ['success' => false, 'error' => $e->getMessage()];
        }
    }

    /**
     * Migrar archivos existentes a buckets de compañía
     * Útil para data existente
     */
    public static function migrateFilesToCompanyBuckets()
    {
        try {
            $disk = Storage::disk('s3');
            $companies = \DB::table('companies')->where('is_active', true)->get();

            $results = [
                'migrated' => 0,
                'errors' => 0,
                'details' => []
            ];

            foreach ($companies as $company) {
                // Crear bucket para la compañía
                $bucketResult = self::createCompanyBucket($company->id, $company->nombre_comercial);

                if (!$bucketResult['success']) {
                    $results['errors']++;
                    $results['details'][] = "Error creando bucket para {$company->nombre_comercial}: {$bucketResult['error']}";
                    continue;
                }

                // Buscar archivos de esta compañía en la raíz
                try {
                    // Buscar por patrón company_{id}
                    $files = $disk->files('/');
                    $companyFiles = array_filter($files, function($f) use ($company) {
                        return str_contains($f, "company_{$company->id}") ||
                               str_contains($f, "c{$company->id}_") ||
                               str_contains($f, "_c{$company->id}");
                    });

                    foreach ($companyFiles as $file) {
                        try {
                            $content = $disk->get($file);
                            $newPath = "{$bucketResult['bucket']}/" . basename($file);
                            $disk->put($newPath, $content);
                            $disk->delete($file); // Eliminar original

                            $results['migrated']++;
                        } catch (Exception $e) {
                            $results['errors']++;
                            $results['details'][] = "Error migrando {$file}: {$e->getMessage()}";
                        }
                    }
                } catch (Exception $e) {
                    // Continuar si hay error listando archivos
                }
            }

            return $results;
        } catch (Exception $e) {
            return [
                'success' => false,
                'error' => $e->getMessage()
            ];
        }
    }
}
