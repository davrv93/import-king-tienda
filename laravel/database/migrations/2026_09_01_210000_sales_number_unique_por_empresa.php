<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * En el pod micro varias empresas comparten la tabla sales, y cada una tiene
 * SUS series (NV01, B001…) — la numeración pertenece al RUC. El índice único
 * global sobre number hacía chocar a un tenant con los correlativos de otro
 * (duplicate key al aceptar el primer pedido de Keto). Único compuesto
 * (company_id, number): en pods de una sola empresa es equivalente al actual.
 */
class SalesNumberUniquePorEmpresa extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('sales') || ! Schema::hasColumn('sales', 'company_id')) return;
        // En Postgres el único vive como CONSTRAINT (no índice suelto): un
        // DROP INDEX no lo tumba — hay que soltar el constraint primero.
        $con = DB::select("SELECT 1 FROM pg_constraint WHERE conname = 'sales_number_unique'");
        if ($con) DB::statement('ALTER TABLE sales DROP CONSTRAINT sales_number_unique');
        DB::statement('DROP INDEX IF EXISTS sales_number_unique');
        DB::statement('CREATE UNIQUE INDEX IF NOT EXISTS sales_company_number_unique ON sales (company_id, number)');
    }

    public function down()
    {
        if (! Schema::hasTable('sales')) return;
        DB::statement('DROP INDEX IF EXISTS sales_company_number_unique');
        // No se recrea el único global: con varios tenants ya no puede existir.
    }
}
