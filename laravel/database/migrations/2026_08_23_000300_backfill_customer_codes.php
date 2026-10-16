<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Código único de cliente para los que ya existían.
 *
 * El PDF de observaciones pide que "todo lo referente a sus ventas, pagos o
 * créditos esté asociado en base a un reporte único por cliente", y ese vínculo
 * es el código. CustomerController lo asigna al CREAR, así que los clientes
 * cargados antes se quedaron sin él — sin este relleno, el reporte por cliente
 * no tiene su identificador.
 *
 * Correlativo POR EMPRESA, continuando el máximo existente para no pisar
 * códigos ya asignados. Idempotente: solo toca filas sin código.
 */
class BackfillCustomerCodes extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('customers') || ! Schema::hasColumn('customers', 'code')) return;

        $empresas = DB::table('customers')->select('company_id')->distinct()->pluck('company_id');

        foreach ($empresas as $companyId) {
            $siguiente = 1 + (int) DB::table('customers')
                ->when($companyId, fn ($q) => $q->where('company_id', $companyId))
                ->when(! $companyId, fn ($q) => $q->whereNull('company_id'))
                ->where('code', 'like', 'CLI-%')
                ->selectRaw("max(cast(nullif(regexp_replace(code, '\\D', '', 'g'), '') as integer)) as n")
                ->value('n');

            $sinCodigo = DB::table('customers')
                ->when($companyId, fn ($q) => $q->where('company_id', $companyId))
                ->when(! $companyId, fn ($q) => $q->whereNull('company_id'))
                ->where(fn ($q) => $q->whereNull('code')->orWhere('code', ''))
                ->orderBy('id')
                ->pluck('id');

            foreach ($sinCodigo as $id) {
                DB::table('customers')->where('id', $id)->update([
                    'code'       => 'CLI-' . str_pad((string) $siguiente, 4, '0', STR_PAD_LEFT),
                    'updated_at' => now(),
                ]);
                $siguiente++;
            }
        }
    }

    public function down()
    {
        // No se revierte: quitar los códigos rompería el vínculo de los reportes
        // por cliente, y no hay forma de distinguir los rellenados de los que se
        // asignaron al crear.
    }
}
