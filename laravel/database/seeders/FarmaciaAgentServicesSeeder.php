<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Servicios de agente para empresas FARMACIA (Recarga Yape, Efectivo Yape,
 * recargas de celular por operador) + el producto de tipo SERVICIO que
 * respalda el comprobante de la comisión (Nota de Venta). Deja
 * config_json.agentServicesCaja = false (independiente de caja por
 * defecto), a diferencia de market, que nunca configura este flag y
 * conserva el comportamiento histórico (caja obligatoria). Idempotente y
 * tenant-scoped; jamás toca empresas market/frigorífico.
 *
 * Uso: php artisan db:seed --class=FarmaciaAgentServicesSeeder --force
 */
class FarmaciaAgentServicesSeeder extends Seeder
{
    public function run()
    {
        if (! Schema::hasTable('agent_services') || ! Schema::hasColumn('products', 'is_service')) {
            $this->command?->warn('Faltan migraciones de agente (agent_services / products.is_service).');
            return;
        }

        // Comisiones SIEMPRE en soles (monto fijo), nunca porcentaje: el
        // cajero las pacta con el cliente y puede editarlas al registrar la
        // operación, así que este valor es solo la sugerencia inicial.
        $services = [
            // [nombre, operación, tipo comisión, valor S/, doc por defecto]
            ['Recarga Yape',                'cash_in',  'fijo', 1.00, 'nota_venta'],
            ['Efectivo Yape',                'cash_out', 'fijo', 1.00, 'nota_venta'],
            ['Recarga Celular (Claro)',      'cash_in',  'fijo', 1.00, 'nota_venta'],
            ['Recarga Celular (Movistar)',   'cash_in',  'fijo', 1.00, 'nota_venta'],
            ['Recarga Celular (Entel)',      'cash_in',  'fijo', 1.00, 'nota_venta'],
            ['Recarga Celular (Bitel)',      'cash_in',  'fijo', 1.00, 'nota_venta'],
        ];

        foreach (DB::table('companies')->where('business_type', 'farmacia')->get() as $company) {
            $created = 0;
            foreach ($services as [$name, $operation, $ctype, $cvalue, $docType]) {
                $exists = DB::table('agent_services')->where('company_id', $company->id)->where('name', $name)->exists();
                if ($exists) continue;
                DB::table('agent_services')->insert([
                    'company_id'         => $company->id,
                    'name'               => $name,
                    'operation'          => $operation,
                    'commission_type'    => $ctype,
                    'commission_value'   => $cvalue,
                    'doc_type'           => $docType,
                    'allow_doc_override' => true,
                    'active'             => true,
                    'created_at'         => now(),
                    'updated_at'         => now(),
                ]);
                $created++;
            }

            // Producto SERVICIO que respalda el comprobante de la comisión
            // (mismo nombre/patrón que MarketAgentServicesSeeder: se
            // comparte si ya existiera por esa vía).
            $hasServiceProduct = DB::table('products')->where('company_id', $company->id)
                ->where('is_service', true)->where('name', 'like', 'Comisión%')->exists();
            if (! $hasServiceProduct) {
                DB::table('products')->insert([
                    'company_id'    => $company->id,
                    'code'          => 'SRV-AGT',
                    'name'          => 'Comisión de agente (servicios)',
                    'presentation'  => 'Servicio',
                    'is_service'    => true,
                    'price'         => 0,
                    'cost'          => 0,
                    'stock'         => 0,
                    'min_stock'     => 0,
                    'status'        => 'activo',
                    'sale'          => 'venta_libre',
                    'igv_condition' => 'gravado',
                    'controlled'    => false,
                    'prescription_required' => false,
                    'created_at'    => now(),
                    'updated_at'    => now(),
                ]);
            }

            // Recargas independientes de caja por defecto (solo si el
            // tenant nunca configuró el flag): mezcla el resto de
            // config_json existente en vez de pisarlo.
            $existingRaw = DB::table('companies')->where('id', $company->id)->value('config_json');
            $existingCfg = is_string($existingRaw) ? (json_decode($existingRaw, true) ?: []) : (is_array($existingRaw) ? $existingRaw : []);
            if (! array_key_exists('agentServicesCaja', $existingCfg)) {
                $existingCfg['agentServicesCaja'] = false;
                DB::table('companies')->where('id', $company->id)->update([
                    'config_json' => json_encode($existingCfg, JSON_UNESCAPED_UNICODE),
                    'updated_at'  => now(),
                ]);
            }

            $this->command?->info("Empresa {$company->slug}: {$created} servicios de agente listos.");
        }
    }
}
