<?php

namespace App\Services;

use Exception;

class DiagnosticService
{
    private static $dbPath = null;

    /**
     * Obtiene la ruta correcta de la base de datos DuckDB
     * Crea el directorio si no existe con permisos adecuados
     */
    public static function getDatabasePath()
    {
        if (self::$dbPath) {
            return self::$dbPath;
        }

        // Opciones de rutas en orden de preferencia
        $paths = [
            storage_path('diagnostics/farmacia_diagnostics.duckdb'),
            database_path('data/farmacia_diagnostics.duckdb'),
            '/tmp/farmacia_diagnostics.duckdb',
            base_path('database/data/farmacia_diagnostics.duckdb'),
        ];

        foreach ($paths as $path) {
            try {
                $dir = dirname($path);

                // Crear directorio si no existe
                if (!is_dir($dir)) {
                    mkdir($dir, 0777, true);
                }

                // Verificar permisos de escritura
                if (is_writable($dir) || mkdir($dir, 0777, true)) {
                    self::$dbPath = $path;

                    // Crear archivo vacío si no existe
                    if (!file_exists($path)) {
                        touch($path);
                        chmod($path, 0666);
                    }

                    return $path;
                }
            } catch (Exception $e) {
                // Intentar siguiente ruta
                continue;
            }
        }

        // Fallback: usar /tmp
        self::$dbPath = '/tmp/farmacia_diagnostics.duckdb';
        touch(self::$dbPath);
        chmod(self::$dbPath, 0666);

        return self::$dbPath;
    }

    /**
     * Inicializa la conexión DuckDB de forma segura
     */
    public static function initializeDuckDB()
    {
        try {
            $dbPath = self::getDatabasePath();

            if (extension_loaded('duckdb')) {
                $db = new \DuckDB\Database($dbPath);
                return $db;
            }

            // Si DuckDB no está disponible, retornar null gracefully
            return null;
        } catch (Exception $e) {
            // Log del error pero no falla
            \Log::warning('DuckDB initialization error: ' . $e->getMessage());
            return null;
        }
    }

    /**
     * Realiza una consulta diagnóstica
     */
    public static function queryDiagnostics($params = [])
    {
        try {
            $db = self::initializeDuckDB();

            if (!$db) {
                // Fallback: usar datos en memoria o base datos MySQL
                return self::queryDiagnosticsSQL($params);
            }

            // Usar DuckDB si está disponible
            // ... código DuckDB aquí
            return self::queryDiagnosticsSQL($params);
        } catch (Exception $e) {
            \Log::error('Diagnostic query error: ' . $e->getMessage());
            return [];
        }
    }

    /**
     * Fallback: consultar desde MySQL/PostgreSQL
     */
    public static function queryDiagnosticsSQL($params = [])
    {
        try {
            $query = \DB::table('diseases')
                ->select('id', 'name', 'category', 'emoji', 'icd10')
                ->where('is_active', true);

            if (isset($params['category'])) {
                $query->where('category', $params['category']);
            }

            if (isset($params['search'])) {
                $search = '%' . $params['search'] . '%';
                $query->where(function($q) use ($search) {
                    $q->where('name', 'LIKE', $search)
                      ->orWhere('description', 'LIKE', $search);
                });
            }

            return $query->limit(10)->get()->toArray();
        } catch (Exception $e) {
            \Log::error('SQL diagnostic query error: ' . $e->getMessage());
            return [];
        }
    }
}
