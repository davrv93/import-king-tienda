<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Rubro del tenant: 'farmacia' (default — todas las empresas existentes
// conservan su comportamiento actual) o 'market' (minimarket/abarrotes,
// sin capa DIGEMID/receta). Idempotente y no destructiva: solo agrega la
// columna con default si no existe; el down() la quita sin tocar datos.
class AddBusinessTypeToCompanies extends Migration
{
    public function up()
    {
        if (Schema::hasTable('companies') && !Schema::hasColumn('companies', 'business_type')) {
            Schema::table('companies', function (Blueprint $table) {
                $table->string('business_type')->default('farmacia')->after('mascot');
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('companies') && Schema::hasColumn('companies', 'business_type')) {
            Schema::table('companies', function (Blueprint $table) {
                $table->dropColumn('business_type');
            });
        }
    }
}
