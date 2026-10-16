<?php

namespace App\Services;

use Illuminate\Support\Facades\File;
use Symfony\Component\Process\Process;

/**
 * Copias de seguridad (pg_dump) de la base de datos del backend actual
 * (farmacia o market — cada contenedor apunta a su propia BD, así que este
 * servicio siempre respalda la conexión activa). Formato custom de
 * PostgreSQL (-Fc): comprimido internamente, restaurable con pg_restore, y
 * el mismo formato que ya documenta scripts/backup_db_farmacia.sh.
 */
class BackupService
{
    public function dir(): string
    {
        return storage_path('app/backups');
    }

    private function connectionConfig(): array
    {
        return config('database.connections.' . config('database.default'));
    }

    /**
     * Prefijo de archivo para la BD de este backend. farmacia y market
     * comparten el mismo bind mount `./laravel` (y por tanto storage/app/),
     * así que TODO listado/borrado/descarga debe filtrar por este prefijo:
     * de lo contrario el panel de un tenant vería (y podría borrar) los
     * backups del otro.
     */
    private function filePrefix(): string
    {
        $db = (string) $this->connectionConfig()['database'];
        return 'backup_' . preg_replace('/[^A-Za-z0-9_\-]/', '_', $db) . '_';
    }

    public function list(): array
    {
        $dir = $this->dir();
        if (! is_dir($dir)) return [];

        $files = glob($dir . '/' . $this->filePrefix() . '*.dump') ?: [];
        usort($files, fn ($a, $b) => filemtime($b) <=> filemtime($a));

        return array_map(function ($f) {
            $size = filesize($f) ?: 0;
            return [
                'file' => basename($f),
                'size_bytes' => $size,
                'size_human' => $this->humanSize($size),
                'created_at' => date('c', filemtime($f)),
            ];
        }, $files);
    }

    public function run(): array
    {
        $conn = $this->connectionConfig();
        $db = (string) $conn['database'];

        File::ensureDirectoryExists($this->dir());

        $stamp = now()->format('Ymd_His');
        $filename = $this->filePrefix() . $stamp . '.dump';
        $path = $this->dir() . '/' . $filename;

        $process = new Process([
            'pg_dump',
            '-h', (string) $conn['host'],
            '-p', (string) $conn['port'],
            '-U', (string) $conn['username'],
            '-d', $db,
            '-Fc',
            '-f', $path,
        ]);
        $process->setTimeout(1800);
        $process->setEnv(['PGPASSWORD' => (string) $conn['password']]);
        $process->run();

        if (! $process->isSuccessful() || ! is_file($path) || filesize($path) < 200) {
            @unlink($path);
            throw new \RuntimeException(trim($process->getErrorOutput()) ?: 'pg_dump no generó un archivo válido.');
        }

        $this->applyRetention();

        return [
            'file' => $filename,
            'size_bytes' => filesize($path),
            'size_human' => $this->humanSize(filesize($path)),
            'created_at' => now()->toIso8601String(),
        ];
    }

    public function applyRetention(): void
    {
        $days = max(1, (int) env('BACKUP_RETENTION_DAYS', 14));
        $cutoff = now()->subDays($days)->timestamp;
        foreach (glob($this->dir() . '/' . $this->filePrefix() . '*.dump') ?: [] as $f) {
            if (filemtime($f) < $cutoff) @unlink($f);
        }
    }

    /**
     * Resuelve un nombre de archivo recibido por URL a una ruta real dentro
     * de dir(), o null si es inválido, está fuera de rango, o pertenece a
     * la BD de OTRO backend (farmacia/market comparten storage/app/backups).
     */
    public function safePath(string $filename): ?string
    {
        $prefix = $this->filePrefix();
        if (! preg_match('/^' . preg_quote($prefix, '/') . '\d{8}_\d{6}\.dump$/', $filename)) return null;
        $path = $this->dir() . '/' . $filename;
        $real = realpath($path);
        if (! $real || dirname($real) !== realpath($this->dir())) return null;
        return $real;
    }

    public function delete(string $filename): bool
    {
        $path = $this->safePath($filename);
        if (! $path) return false;
        return @unlink($path);
    }

    public function status(): array
    {
        $items = $this->list();
        $total = array_sum(array_column($items, 'size_bytes'));
        return [
            'count' => count($items),
            'total_size_bytes' => $total,
            'total_size_human' => $this->humanSize($total),
            'last_backup_at' => $items[0]['created_at'] ?? null,
            'retention_days' => max(1, (int) env('BACKUP_RETENTION_DAYS', 14)),
        ];
    }

    private function humanSize(int $bytes): string
    {
        if ($bytes < 1024) return "{$bytes} B";
        $units = ['KB', 'MB', 'GB'];
        $v = $bytes / 1024;
        foreach ($units as $u) {
            if ($v < 1024 || $u === 'GB') return round($v, 1) . " {$u}";
            $v /= 1024;
        }
        return round($v, 1) . ' GB';
    }
}
