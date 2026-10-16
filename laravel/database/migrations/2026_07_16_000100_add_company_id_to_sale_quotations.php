<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// sale_quotations no tenía company_id: QuotationController mezclaba
// cotizaciones de todas las farmacias. Se agrega la columna y se repara
// (backfill) igual que docker/entrypoint.sh hace con productos huérfanos:
// se les asigna el menor id de companies existente.
class AddCompanyIdToSaleQuotations extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('sale_quotations')) {
            return;
        }

        if (! Schema::hasColumn('sale_quotations', 'company_id')) {
            Schema::table('sale_quotations', function (Blueprint $table) {
                $table->unsignedBigInteger('company_id')->nullable()->after('id');
                $table->index('company_id');
            });
        }

        if (! Schema::hasColumn('sale_quotations', 'company_id')) {
            return;
        }

        $fallback = DB::table('companies')->min('id');
        if ($fallback) {
            DB::table('sale_quotations')->whereNull('company_id')->update(['company_id' => $fallback]);
        }
    }

    public function down()
    {
        // Sin reversa: no hay forma de distinguir las filas backfilleadas.
    }
}
