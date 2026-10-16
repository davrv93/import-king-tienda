<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class AddMascotToCompanies extends Migration
{
    public function up()
    {
        // Agregar columna mascot si no existe
        if (Schema::hasTable('companies') && !Schema::hasColumn('companies', 'mascot')) {
            Schema::table('companies', function (Blueprint $table) {
                $table->string('mascot')->default('saludsito')->after('accent_color');
            });
        }
    }

    public function down()
    {
        // Remover columna si existe
        if (Schema::hasTable('companies') && Schema::hasColumn('companies', 'mascot')) {
            Schema::table('companies', function (Blueprint $table) {
                $table->dropColumn('mascot');
            });
        }
    }
}
