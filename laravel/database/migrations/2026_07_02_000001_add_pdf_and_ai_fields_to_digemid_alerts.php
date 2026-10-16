<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('digemid_alerts', function (Blueprint $table) {
            if (! Schema::hasColumn('digemid_alerts', 'pdf_url')) {
                $table->text('pdf_url')->nullable()->after('url');
            }
            if (! Schema::hasColumn('digemid_alerts', 'pdf_text')) {
                $table->longText('pdf_text')->nullable()->after('pdf_url');
            }
            if (! Schema::hasColumn('digemid_alerts', 'pdf_base64')) {
                $table->longText('pdf_base64')->nullable()->after('pdf_text');
            }
            if (! Schema::hasColumn('digemid_alerts', 'pdf_analysis_json')) {
                $table->longText('pdf_analysis_json')->nullable()->after('pdf_base64');
            }
            if (! Schema::hasColumn('digemid_alerts', 'affected_lot')) {
                $table->string('affected_lot')->nullable()->after('lot');
            }
            if (! Schema::hasColumn('digemid_alerts', 'affected_product_code')) {
                $table->string('affected_product_code')->nullable()->after('affected_lot');
            }
            if (! Schema::hasColumn('digemid_alerts', 'alert_hash')) {
                $table->string('alert_hash', 80)->nullable()->after('action');
            }
        });
    }

    public function down(): void
    {
        Schema::table('digemid_alerts', function (Blueprint $table) {
            foreach (['alert_hash', 'affected_product_code', 'affected_lot', 'pdf_analysis_json', 'pdf_base64', 'pdf_text', 'pdf_url'] as $column) {
                if (Schema::hasColumn('digemid_alerts', $column)) {
                    $table->dropColumn($column);
                }
            }
        });
    }
};
