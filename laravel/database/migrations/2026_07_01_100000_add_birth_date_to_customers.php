<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class AddBirthDateToCustomers extends Migration
{
    public function up()
    {
        if (Schema::hasTable('customers') && !Schema::hasColumn('customers', 'birth_date')) {
            Schema::table('customers', function (Blueprint $table) {
                $table->date('birth_date')->nullable()->after('address');
            });
        }
    }
    public function down()
    {
        if (Schema::hasTable('customers') && Schema::hasColumn('customers', 'birth_date')) {
            Schema::table('customers', function (Blueprint $table) {
                $table->dropColumn('birth_date');
            });
        }
    }
}
