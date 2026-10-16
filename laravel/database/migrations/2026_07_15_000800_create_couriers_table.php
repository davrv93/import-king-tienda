<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Repartidores del minimarket (delivery). Multi-tenant. No destructiva.
class CreateCouriersTable extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('couriers')) {
            Schema::create('couriers', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->nullable()->index();
                $table->string('name');
                $table->string('phone')->nullable();
                $table->string('vehicle')->nullable();      // moto, bici, a pie…
                $table->decimal('default_fee', 10, 2)->default(0); // comisión sugerida
                $table->boolean('active')->default(true);
                $table->timestamps();
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('couriers');
    }
}
