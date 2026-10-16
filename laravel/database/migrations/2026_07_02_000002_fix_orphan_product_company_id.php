<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

class FixOrphanProductCompanyId extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('products') || !Schema::hasColumn('products', 'company_id')) {
            return;
        }

        $firstCompanyId = DB::table('companies')->min('id');
        if (!$firstCompanyId) {
            return;
        }

        $updated = DB::table('products')
            ->whereNull('company_id')
            ->update(['company_id' => $firstCompanyId]);

        if ($updated > 0) {
            Log::info("FixOrphanProductCompanyId: {$updated} productos asignados a company_id={$firstCompanyId}.");
            echo "  company_id fix: {$updated} productos reparados\n";
        }
    }

    public function down(): void {}
}
