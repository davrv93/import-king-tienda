<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class AddSunatFieldsToSaleDeliveriesAdvanced extends Migration
{
    public function up()
    {
        if (!Schema::hasTable('sale_deliveries_advanced')) {
            return;
        }

        Schema::table('sale_deliveries_advanced', function (Blueprint $table) {
            if (!Schema::hasColumn('sale_deliveries_advanced', 'document_type')) $table->string('document_type', 30)->nullable()->index();
            if (!Schema::hasColumn('sale_deliveries_advanced', 'document_series_id')) $table->unsignedBigInteger('document_series_id')->nullable()->index();
            if (!Schema::hasColumn('sale_deliveries_advanced', 'series')) $table->string('series', 4)->nullable()->index();
            if (!Schema::hasColumn('sale_deliveries_advanced', 'correlative')) $table->unsignedInteger('correlative')->nullable()->index();
            if (!Schema::hasColumn('sale_deliveries_advanced', 'company_ruc')) $table->string('company_ruc', 11)->nullable()->index();
            if (!Schema::hasColumn('sale_deliveries_advanced', 'terminal_code')) $table->string('terminal_code', 50)->nullable()->index();
            if (!Schema::hasColumn('sale_deliveries_advanced', 'sunat_status')) $table->string('sunat_status', 30)->default('pendiente_envio');
            if (!Schema::hasColumn('sale_deliveries_advanced', 'cdr')) $table->string('cdr')->nullable();
            if (!Schema::hasColumn('sale_deliveries_advanced', 'greenter_mode')) $table->string('greenter_mode', 30)->nullable();
            if (!Schema::hasColumn('sale_deliveries_advanced', 'last_tracking_event_at')) $table->timestamp('last_tracking_event_at')->nullable();
        });
    }

    public function down()
    {
        if (!Schema::hasTable('sale_deliveries_advanced')) {
            return;
        }

        Schema::table('sale_deliveries_advanced', function (Blueprint $table) {
            foreach ([
                'document_type',
                'document_series_id',
                'series',
                'correlative',
                'company_ruc',
                'terminal_code',
                'sunat_status',
                'cdr',
                'greenter_mode',
                'last_tracking_event_at',
            ] as $column) {
                if (Schema::hasColumn('sale_deliveries_advanced', $column)) {
                    $table->dropColumn($column);
                }
            }
        });
    }
}
