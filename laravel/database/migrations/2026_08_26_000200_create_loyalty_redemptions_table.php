<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Canjes del Programa de Puntos (tarjeta digital) — plan MICRO.
 *
 * Los puntos GANADOS no se guardan en ninguna tabla: se calculan siempre de
 * las ventas vivas del cliente (floor(Σ total de ventas no anuladas / S/ por
 * punto)), así la acumulación es consistente sin hooks en SaleController y una
 * venta anulada descuenta sola. Lo único que sí necesita registro propio es el
 * CANJE (cuando el cliente usa su descuento): esta tabla es ese libro.
 *
 *   saldo = puntos ganados (calculados) − SUM(points) de esta tabla
 *
 * `sale_id` queda nullable: el POS puede enlazar el canje a la venta en la que
 * se aplicó el descuento, o quedar suelto si se canjeó a mano desde la ficha.
 * La regla (S/ por punto, umbral, descuento) vive en system_settings con
 * fallback a constantes — ver App\Support\LoyaltyCard.
 */
class CreateLoyaltyRedemptionsTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('loyalty_redemptions')) {
            return;
        }
        Schema::create('loyalty_redemptions', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('company_id')->index();
            $table->unsignedBigInteger('customer_id');
            $table->unsignedInteger('points');                 // puntos descontados del saldo
            $table->decimal('discount_amount', 12, 2);          // S/ de descuento entregados a cambio
            $table->unsignedBigInteger('sale_id')->nullable();  // venta donde se aplicó (si el POS la enlaza)
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('user_name', 120)->nullable();
            $table->string('notes', 255)->nullable();
            $table->timestamps();

            $table->index(['company_id', 'customer_id'], 'idx_loyalty_redemptions_company_customer');
        });
    }

    public function down()
    {
        Schema::dropIfExists('loyalty_redemptions');
    }
}
