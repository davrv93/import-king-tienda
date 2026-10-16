<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class AddCreditLimitToCustomers extends Migration
{
    public function up()
    {
        if (Schema::hasTable('customers') && !Schema::hasColumn('customers', 'credit_limit')) {
            Schema::table('customers', function (Blueprint $table) {
                $table->decimal('credit_limit', 12, 2)->default(0)->after('address');
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('customers') && Schema::hasColumn('customers', 'credit_limit')) {
            Schema::table('customers', function (Blueprint $table) {
                $table->dropColumn('credit_limit');
            });
        }
    }
}
