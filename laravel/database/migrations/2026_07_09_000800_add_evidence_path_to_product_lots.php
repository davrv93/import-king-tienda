<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up()
    {
        Schema::table('product_lots', function (Blueprint $table) {
            if (! Schema::hasColumn('product_lots', 'evidence_path')) {
                // Key en MinIO del PDF de evidencia adjuntado al deshabilitar el
                // lote del punto de venta (opcional). El motivo se guarda en la
                // columna existente `quarantine_reason`.
                $table->text('evidence_path')->nullable();
            }
        });
    }

    public function down()
    {
        Schema::table('product_lots', function (Blueprint $table) {
            if (Schema::hasColumn('product_lots', 'evidence_path')) {
                $table->dropColumn('evidence_path');
            }
        });
    }
};
