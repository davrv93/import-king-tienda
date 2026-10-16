<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class CreateDocumentSeriesTable extends Migration {
    public function up(): void
    {
        if (!Schema::hasTable('document_series')) {
            Schema::create('document_series', function (Blueprint $table) {
                $table->id();
                $table->string('company_ruc', 11)->nullable()->index();
                $table->string('company_name')->nullable();
                $table->string('terminal_code', 50)->nullable()->index();
                $table->string('document_type', 30)->index();
                $table->string('sunat_code', 5)->nullable();
                $table->string('series', 4)->index();
                $table->unsignedInteger('next_number')->default(1);
                $table->unsignedSmallInteger('padding')->default(6);
                $table->boolean('is_default')->default(false)->index();
                $table->boolean('active')->default(true)->index();
                $table->string('description')->nullable();
                $table->text('notes')->nullable();
                $table->timestamp('last_issued_at')->nullable();
                $table->string('last_issued_number', 30)->nullable();
                $table->timestamps();
                $table->unique(['company_ruc', 'terminal_code', 'document_type', 'series'], 'document_series_unique_scope');
            });
        }

        if (Schema::hasTable('sales')) {
            Schema::table('sales', function (Blueprint $table) {
                if (!Schema::hasColumn('sales', 'document_series_id')) $table->unsignedBigInteger('document_series_id')->nullable()->index();
                if (!Schema::hasColumn('sales', 'series')) $table->string('series', 4)->nullable()->index();
                if (!Schema::hasColumn('sales', 'correlative')) $table->unsignedInteger('correlative')->nullable()->index();
                if (!Schema::hasColumn('sales', 'company_ruc')) $table->string('company_ruc', 11)->nullable()->index();
                if (!Schema::hasColumn('sales', 'terminal_code')) $table->string('terminal_code', 50)->nullable()->index();
            });
        }

        if (Schema::hasTable('sale_invoices_advanced')) {
            Schema::table('sale_invoices_advanced', function (Blueprint $table) {
                if (!Schema::hasColumn('sale_invoices_advanced', 'document_series_id')) $table->unsignedBigInteger('document_series_id')->nullable()->index();
                if (!Schema::hasColumn('sale_invoices_advanced', 'series')) $table->string('series', 4)->nullable()->index();
                if (!Schema::hasColumn('sale_invoices_advanced', 'correlative')) $table->unsignedInteger('correlative')->nullable()->index();
                if (!Schema::hasColumn('sale_invoices_advanced', 'company_ruc')) $table->string('company_ruc', 11)->nullable()->index();
                if (!Schema::hasColumn('sale_invoices_advanced', 'terminal_code')) $table->string('terminal_code', 50)->nullable()->index();
            });
        }

        $this->seedDefaults();
    }

    private function seedDefaults(): void
    {
        if (!Schema::hasTable('document_series') || DB::table('document_series')->count() > 0) return;
        $now = now();
        $rows = [
            ['document_type'=>'boleta',       'sunat_code'=>'03', 'series'=>'B001', 'description'=>'Boleta de venta electrónica POS', 'is_default'=>true],
            ['document_type'=>'factura',      'sunat_code'=>'01', 'series'=>'F001', 'description'=>'Factura electrónica',             'is_default'=>true],
            ['document_type'=>'nota_venta',   'sunat_code'=>'NV', 'series'=>'NV01', 'description'=>'Nota de venta interna',            'is_default'=>true],
            ['document_type'=>'nota_credito', 'sunat_code'=>'07', 'series'=>'BC01', 'description'=>'Nota de crédito de boleta',         'is_default'=>true],
            ['document_type'=>'nota_debito',  'sunat_code'=>'08', 'series'=>'BD01', 'description'=>'Nota de débito de boleta',          'is_default'=>true],
            ['document_type'=>'guia_remision','sunat_code'=>'09', 'series'=>'T001', 'description'=>'Guía de remisión electrónica',      'is_default'=>true],
        ];
        foreach ($rows as $row) {
            DB::table('document_series')->insert(array_merge($row, [
                'company_ruc' => null,
                'company_name' => null,
                'terminal_code' => null,
                'next_number' => 1,
                'padding' => 6,
                'active' => true,
                'created_at' => $now,
                'updated_at' => $now,
            ]));
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('document_series');
    }
}
