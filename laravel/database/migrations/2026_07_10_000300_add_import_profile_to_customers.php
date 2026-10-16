<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up()
    {
        if (Schema::hasTable('customers') && ! Schema::hasColumn('customers', 'import_profile')) {
            Schema::table('customers', function (Blueprint $table) {
                $table->string('import_profile', 80)->nullable()->after('source');
                $table->index(['company_id', 'import_profile'], 'idx_customers_company_import_profile');
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('customers') && Schema::hasColumn('customers', 'import_profile')) {
            Schema::table('customers', function (Blueprint $table) {
                $table->dropIndex('idx_customers_company_import_profile');
                $table->dropColumn('import_profile');
            });
        }
    }
};
