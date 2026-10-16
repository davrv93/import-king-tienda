<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * `compliance_records` nació sin dueño y ComplianceFormatController@records
 * listaba los registros de TODA la base (auditoría de fugas 26-09-2026).
 *
 * Sólo añade la columna: NO rellena las filas existentes. Una fila NULL es
 * heredada y se sirve únicamente en una base de una empresa
 * (AislamientoEmpresa::propiasOLegado); en una base compartida nadie la ve,
 * porque no hay forma de saber de quién es. Medido el 26-09-2026: 0 filas en
 * las tres bases vivas, así que no se esconde nada.
 *
 * El código funciona con y sin esta migración (Schema::hasColumn).
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('compliance_records')) return;
        if (Schema::hasColumn('compliance_records', 'company_id')) return;

        Schema::table('compliance_records', function (Blueprint $table) {
            $table->unsignedBigInteger('company_id')->nullable()->after('id');
            $table->index('company_id', 'idx_compliance_records_company_id');
        });
    }

    public function down(): void
    {
        if (! Schema::hasTable('compliance_records')) return;
        if (! Schema::hasColumn('compliance_records', 'company_id')) return;

        Schema::table('compliance_records', function (Blueprint $table) {
            $table->dropIndex('idx_compliance_records_company_id');
            $table->dropColumn('company_id');
        });
    }
};
