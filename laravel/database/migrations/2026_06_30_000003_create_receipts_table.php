<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateReceiptsTable extends Migration
{
    public function up()
    {
        if (!Schema::hasTable('receipts')) {
            $hasCompanies = Schema::hasTable('companies');
            Schema::create('receipts', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('company_id')->default(1);
                $table->string('sale_number')->nullable(); // Número de comprobante (ej: B001-001234)
                $table->string('customer_name')->nullable();
                $table->string('patient_name')->nullable(); // Para recetas médicas
                $table->integer('medicines_count')->default(0);
                $table->string('file_path')->nullable(); // Ruta en MinIO (ej: receipts/2026-06-30/B001-001234.pdf)
                $table->timestamps();

                // Índices
                $table->index('company_id');
                $table->index('sale_number');
                $table->index('created_at');
            });
            if ($hasCompanies) {
                Schema::table('receipts', function (Blueprint $table) {
                    $table->foreign('company_id')->references('id')->on('companies')->onDelete('cascade');
                });
            }
        }
    }

    public function down()
    {
        Schema::dropIfExists('receipts');
    }
}
