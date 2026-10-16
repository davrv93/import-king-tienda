<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// Código único de cliente (CLI-0001). El pedido del cliente es tener UN
// identificador propio del negocio bajo el cual queda colgado todo lo suyo:
// ventas, cobros y créditos.
//
// No reemplaza al DNI/RUC: ese es el documento de identidad tributaria y puede
// faltar (venta a "cliente varios") o repetirse entre empresas. El código es
// interno, correlativo y único POR EMPRESA.
class AddCodeToCustomers extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('customers')) return;

        if (! Schema::hasColumn('customers', 'code')) {
            Schema::table('customers', function (Blueprint $table) {
                $table->string('code', 20)->nullable()->after('company_id');
            });
        }

        // Backfill: numera los clientes existentes por antigüedad, empresa por
        // empresa, para que el correlativo tenga sentido cronológico.
        foreach (DB::table('customers')->select('company_id')->distinct()->pluck('company_id') as $cid) {
            $n = 0;
            foreach (DB::table('customers')->where('company_id', $cid)->orderBy('id')->pluck('id') as $id) {
                $n++;
                DB::table('customers')->where('id', $id)
                    ->whereNull('code')
                    ->update(['code' => 'CLI-' . str_pad((string) $n, 4, '0', STR_PAD_LEFT)]);
            }
        }

        // Índice único por empresa. Se crea después del backfill para no chocar
        // con los nulos previos.
        try {
            Schema::table('customers', function (Blueprint $table) {
                $table->unique(['company_id', 'code'], 'customers_company_code_unique');
            });
        } catch (\Throwable $e) {
            // Si ya existía (re-corrida), seguir sin romper la migración.
        }
    }

    public function down()
    {
        if (! Schema::hasTable('customers') || ! Schema::hasColumn('customers', 'code')) return;
        try {
            Schema::table('customers', function (Blueprint $table) {
                $table->dropUnique('customers_company_code_unique');
            });
        } catch (\Throwable $e) {}
        Schema::table('customers', function (Blueprint $table) {
            $table->dropColumn('code');
        });
    }
}
