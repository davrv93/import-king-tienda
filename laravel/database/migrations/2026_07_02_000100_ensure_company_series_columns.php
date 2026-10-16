<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class EnsureCompanySeriesColumns extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('companies')) {
            return;
        }

        Schema::table('companies', function (Blueprint $table) {
            if (!Schema::hasColumn('companies', 'serie_boleta')) {
                $table->string('serie_boleta')->default('B001');
            }
            if (!Schema::hasColumn('companies', 'serie_factura')) {
                $table->string('serie_factura')->default('F001');
            }
            if (!Schema::hasColumn('companies', 'serie_nota_venta')) {
                $table->string('serie_nota_venta')->default('NV01');
            }
            if (!Schema::hasColumn('companies', 'serie_nc')) {
                $table->string('serie_nc')->default('BC01');
            }
            if (!Schema::hasColumn('companies', 'serie_nd')) {
                $table->string('serie_nd')->default('BD01');
            }
            if (!Schema::hasColumn('companies', 'serie_guia_remision')) {
                $table->string('serie_guia_remision')->default('T001');
            }
        });
    }

    public function down(): void
    {
        if (!Schema::hasTable('companies')) {
            return;
        }

        Schema::table('companies', function (Blueprint $table) {
            $drops = [];
            foreach ([
                'serie_boleta',
                'serie_factura',
                'serie_nota_venta',
                'serie_nc',
                'serie_nd',
                'serie_guia_remision',
            ] as $column) {
                if (Schema::hasColumn('companies', $column)) {
                    $drops[] = $column;
                }
            }

            if ($drops) {
                $table->dropColumn($drops);
            }
        });
    }
}
