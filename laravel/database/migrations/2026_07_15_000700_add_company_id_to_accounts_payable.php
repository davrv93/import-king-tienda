<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

// accounts_payable no tenía company_id: las cuentas por pagar se mezclaban
// entre empresas. Se agrega la columna y se rellenan las filas existentes
// desde la company del proveedor. Idempotente y no destructiva.
class AddCompanyIdToAccountsPayable extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('accounts_payable')) return;
        if (! Schema::hasColumn('accounts_payable', 'company_id')) {
            Schema::table('accounts_payable', function (Blueprint $table) {
                $table->unsignedBigInteger('company_id')->nullable()->index();
            });
        }
        // Backfill por proveedor; último recurso: company mínima.
        if (Schema::hasColumn('providers', 'company_id')) {
            DB::statement("
                UPDATE accounts_payable ap SET company_id = p.company_id
                FROM providers p
                WHERE ap.provider_id = p.id AND ap.company_id IS NULL AND p.company_id IS NOT NULL
            ");
        }
        $min = DB::table('companies')->min('id');
        if ($min) DB::table('accounts_payable')->whereNull('company_id')->update(['company_id' => $min]);
    }

    public function down()
    {
        if (Schema::hasTable('accounts_payable') && Schema::hasColumn('accounts_payable', 'company_id')) {
            Schema::table('accounts_payable', function (Blueprint $table) {
                $table->dropColumn('company_id');
            });
        }
    }
}
