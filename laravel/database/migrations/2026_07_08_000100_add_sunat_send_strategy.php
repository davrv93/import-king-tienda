<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class AddSunatSendStrategy extends Migration
{
    public function up()
    {
        if (Schema::hasTable('companies') && !Schema::hasColumn('companies', 'sunat_send_strategy')) {
            Schema::table('companies', function (Blueprint $table) {
                $table->string('sunat_send_strategy')->default('greenter')->after('sunat_mode');
            });
        }

        if (Schema::hasTable('sunat_settings') && !Schema::hasColumn('sunat_settings', 'send_strategy')) {
            Schema::table('sunat_settings', function (Blueprint $table) {
                $table->string('send_strategy')->nullable()->after('mode');
            });
        }

        if (Schema::hasTable('companies') && Schema::hasColumn('companies', 'sunat_send_strategy')) {
            DB::table('companies')->whereNull('sunat_send_strategy')->update([
                'sunat_send_strategy' => 'greenter',
                'updated_at' => now(),
            ]);
        }

        if (Schema::hasTable('sunat_settings') && Schema::hasColumn('sunat_settings', 'send_strategy')) {
            $rows = DB::table('sunat_settings')->get();
            foreach ($rows as $row) {
                $strategy = 'greenter';
                if (Schema::hasTable('companies') && Schema::hasColumn('sunat_settings', 'company_id') && !empty($row->company_id)) {
                    $companyStrategy = DB::table('companies')->where('id', $row->company_id)->value('sunat_send_strategy');
                    if (!empty($companyStrategy)) {
                        $strategy = $companyStrategy;
                    }
                }
                DB::table('sunat_settings')->where('id', $row->id)->update(['send_strategy' => $strategy]);
            }
        }
    }

    public function down()
    {
        if (Schema::hasTable('sunat_settings') && Schema::hasColumn('sunat_settings', 'send_strategy')) {
            Schema::table('sunat_settings', function (Blueprint $table) {
                $table->dropColumn('send_strategy');
            });
        }

        if (Schema::hasTable('companies') && Schema::hasColumn('companies', 'sunat_send_strategy')) {
            Schema::table('companies', function (Blueprint $table) {
                $table->dropColumn('sunat_send_strategy');
            });
        }
    }
}
