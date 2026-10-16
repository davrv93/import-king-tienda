<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateQuotesTable extends Migration
{
    public function up()
    {
        Schema::create('quotes', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('company_id')->index();
            $table->string('code', 30);                         // COT-0001 o PEN-0001
            $table->enum('tipo', ['cotizacion', 'pendiente']);
            $table->string('status', 20)->default('vigente');   // vigente | vencida | convertida | anulada
            $table->unsignedBigInteger('customer_id')->nullable();
            $table->string('customer_name')->default('');
            $table->string('customer_document', 20)->nullable();
            $table->string('customer_phone', 20)->nullable();
            $table->date('valid_until')->nullable();
            $table->jsonb('items')->default('[]');
            $table->decimal('subtotal', 12, 2)->default(0);
            $table->decimal('igv', 12, 2)->default(0);
            $table->decimal('total', 12, 2)->default(0);
            $table->text('notes')->nullable();
            $table->unsignedBigInteger('user_id')->nullable();
            $table->unsignedBigInteger('sale_id')->nullable();   // se llena al convertir
            $table->timestamps();

            $table->index(['company_id', 'tipo']);
            $table->index(['company_id', 'status']);
        });
    }

    public function down()
    {
        Schema::dropIfExists('quotes');
    }
}
