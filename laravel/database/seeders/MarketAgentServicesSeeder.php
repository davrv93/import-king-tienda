<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Servicios de agente por defecto para empresas MARKET (recargas Yape,
 * retiro Yape, recargas de celular) + el producto de tipo SERVICIO que
 * respalda el comprobante de la comisión (NV/boleta). Idempotente y
 * tenant-scoped; jamás toca farmacias.
 *
 * Uso: php artisan db:seed --class=MarketAgentServicesSeeder --force
 */
class MarketAgentServicesSeeder extends Seeder
{
    public function run()
    {
        if (! Schema::hasTable('agent_services') || ! Schema::hasColumn('products', 'is_service')) {
            $this->command?->warn('Faltan migraciones de agente (agent_services / products.is_service).');
            return;
        }

        $services = [
            // [nombre, operación, tipo comisión, valor, doc por defecto]
            ['Recarga Yape',              'cash_in',  'fijo',       1.00, 'nota_venta'],
            ['Retiro Yape',               'cash_out', 'fijo',       1.00, 'nota_venta'],
            ['Recarga celular (Movistar)', 'cash_in', 'porcentaje', 5.00, 'nota_venta'],
            ['Recarga celular (Claro)',    'cash_in', 'porcentaje', 5.00, 'nota_venta'],
        ];

        foreach (DB::table('companies')->where('business_type', 'market')->get() as $company) {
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

            // Producto SERVICIO que respalda el comprobante de la comisión.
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
            // Producto SERVICIO para cobrar el delivery como línea del ticket.
            $hasDelivery = DB::table('products')->where('company_id', $company->id)
                ->where('code', 'SRV-DLV')->exists();
            if (! $hasDelivery) {
                DB::table('products')->insert([
                    'company_id'    => $company->id,
                    'code'          => 'SRV-DLV',
                    'name'          => 'Delivery a domicilio',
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
            $this->command?->info("Empresa {$company->slug}: {$created} servicios de agente listos.");
        }
    }
}
