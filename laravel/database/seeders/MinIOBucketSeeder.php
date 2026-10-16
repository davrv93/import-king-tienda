<?php
namespace Database\Seeders;

use Illuminate\Database\Seeder;
use App\Services\MinIOService;

class MinIOBucketSeeder extends Seeder
{
    /**
     * Ejecutar seeder de buckets MinIO
     * php artisan db:seed --class=MinIOBucketSeeder
     */
    public function run()
    {
        $this->command->info('Inicializando buckets de MinIO por compañía...');

        try {
            // Obtener todas las compañías activas
            $companies = \DB::table('companies')
                ->where('is_active', true)
                ->get();

            $successful = 0;
            $failed = 0;

            foreach ($companies as $company) {
                $this->command->line("Creando bucket para: {$company->nombre_comercial}");

                $result = MinIOService::createCompanyBucket(
                    $company->id,
                    $company->nombre_comercial
                );

                if ($result['success']) {
                    $this->command->info("✅ Bucket creado: {$result['bucket']}");
                    $successful++;
                } else {
                    $this->command->error("❌ Error: {$result['error']}");
                    $failed++;
                }
            }

            $this->command->newLine();
            $this->command->info("Migración de archivos existentes...");

            // Migrar archivos existentes
            $migrateResult = MinIOService::migrateFilesToCompanyBuckets();

            if (isset($migrateResult['success']) && !$migrateResult['success']) {
                $this->command->error("Error en migración: {$migrateResult['error']}");
            } else {
                $this->command->info("✅ Archivos migrados: {$migrateResult['migrated']}");
                if ($migrateResult['errors'] > 0) {
                    $this->command->warn("⚠️ Errores durante migración: {$migrateResult['errors']}");
                    foreach ($migrateResult['details'] as $detail) {
                        $this->command->line("  - {$detail}");
                    }
                }
            }

            $this->command->newLine();
            $this->command->info("═══════════════════════════════════════");
            $this->command->info("RESUMEN:");
            $this->command->info("✅ Buckets creados: {$successful}");
            $this->command->info("❌ Buckets fallidos: {$failed}");
            $this->command->info("📦 Archivos migrados: {$migrateResult['migrated']}");
            $this->command->info("═══════════════════════════════════════");

        } catch (\Exception $e) {
            $this->command->error("Error fatal: {$e->getMessage()}");
        }
    }
}
