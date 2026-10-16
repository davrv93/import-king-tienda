<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Recargas de celular y Yape (mostrador) — plan MICRO.
 *
 * La botica vende recargas de celular y opera como punto Yape (el cliente
 * deposita o retira efectivo). Cada operación queda aquí y, si el cajero tiene
 * caja abierta, genera su movimiento en cash_movements: el cuadre del turno la
 * incluye sin trabajo extra. `amount` es el monto de la operación y
 * `commission` lo que cobra la botica; el efecto neto en efectivo se calcula
 * (depósito/celular: entra amount+commission; retiro Yape: sale
 * amount−commission).
 */
class CreateRechargesTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('recharges')) {
            return;
        }
        Schema::create('recharges', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('company_id')->index();
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('user_name', 120)->nullable();
            $table->unsignedBigInteger('cash_session_id')->nullable()->index();
            $table->unsignedBigInteger('cash_movement_id')->nullable();
            $table->string('kind', 20);                          // celular | yape
            $table->string('direction', 10)->default('in');      // in = entra efectivo, out = sale (retiro Yape)
            $table->string('operator', 30)->nullable();          // Movistar/Claro/Entel/Bitel (celular)
            $table->string('phone', 20)->nullable();
            $table->decimal('amount', 12, 2);
            $table->decimal('commission', 12, 2)->default(0);
            $table->string('status', 20)->default('registrada'); // registrada | anulada
            $table->string('reason', 255)->nullable();           // motivo de anulación
            $table->string('notes', 255)->nullable();
            $table->timestamp('cancelled_at')->nullable();
            $table->timestamps();
        });
    }

    public function down()
    {
        Schema::dropIfExists('recharges');
    }
}
