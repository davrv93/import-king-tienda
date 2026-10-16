<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class AddCashSessionIdToSaleCreditNotes extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('sale_credit_notes') && !Schema::hasColumn('sale_credit_notes', 'cash_session_id')) {
            Schema::table('sale_credit_notes', function (Blueprint $table) {
                $table->unsignedBigInteger('cash_session_id')->nullable()->index()->after('sale_order_id');
            });
        }

        if (Schema::hasTable('sale_credit_notes') && Schema::hasColumn('sale_credit_notes', 'cash_session_id') && Schema::hasTable('sales') && Schema::hasColumn('sales', 'cash_session_id')) {
            $salesCashMap = DB::table('sales')->select('id', 'cash_session_id')->pluck('cash_session_id', 'id');
            $notes = DB::table('sale_credit_notes')
                ->whereNull('cash_session_id')
                ->whereNotNull('sale_id')
                ->select('id', 'sale_id')
                ->get();

            foreach ($notes as $note) {
                $cashId = $salesCashMap[$note->sale_id] ?? null;
                if ($cashId) {
                    DB::table('sale_credit_notes')->where('id', $note->id)->update([
                        'cash_session_id' => $cashId,
                        'updated_at' => now(),
                    ]);
                }
            }
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('sale_credit_notes') && Schema::hasColumn('sale_credit_notes', 'cash_session_id')) {
            Schema::table('sale_credit_notes', function (Blueprint $table) {
                $table->dropIndex(['cash_session_id']);
                $table->dropColumn('cash_session_id');
            });
        }
    }
}
