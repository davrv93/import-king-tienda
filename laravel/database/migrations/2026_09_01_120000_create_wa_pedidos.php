<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Pedidos de venta por WhatsApp (boticas).
 *
 * La fila ES la sesión conversacional: un pedido «en curso» (estado no final)
 * por número guarda dónde va la conversación, y al terminar queda como el
 * registro del pedido. NO se corre automáticamente: se ejecuta a mano por pod
 * (regla de la casa).
 */
class CreateWaPedidos extends Migration
{
    public function up()
    {
        if (Schema::hasTable('wa_pedidos')) return;

        Schema::create('wa_pedidos', function (Blueprint $t) {
            $t->bigIncrements('id');
            $t->unsignedBigInteger('company_id');
            $t->string('numero', 20);                 // WhatsApp del cliente (51XXXXXXXXX)
            $t->string('nombre', 120)->nullable();    // pushName del perfil, si vino

            // armando → modalidad → ubicacion → comprobante → doc → pago →
            // por_validar → pagado | rechazado; cancelado en cualquier punto.
            $t->string('estado', 20)->default('armando');

            $t->json('items')->nullable();            // [{product_id, nombre, qty, precio, subtotal}]
            $t->json('no_encontrados')->nullable();   // líneas que no matchearon: el cajero las ve
            $t->decimal('total', 10, 2)->nullable();

            $t->string('modalidad', 10)->nullable();  // delivery | recojo
            $t->text('direccion_texto')->nullable();
            $t->decimal('lat', 10, 7)->nullable();    // ubicación FIJA del cliente
            $t->decimal('lng', 10, 7)->nullable();

            $t->string('comprobante_tipo', 10)->nullable(); // nota | boleta | factura
            $t->string('doc_cliente', 15)->nullable();      // DNI o RUC según el tipo

            // Captura del Yape + lo que extrajo la lectura automática.
            $t->string('yape_ruta')->nullable();
            $t->string('yape_disco', 10)->nullable();
            $t->string('yape_mime', 60)->nullable();
            $t->decimal('yape_monto', 10, 2)->nullable();
            $t->string('yape_nombre', 120)->nullable();
            $t->string('yape_operacion', 40)->nullable();
            $t->string('yape_fecha', 40)->nullable();

            $t->unsignedBigInteger('sale_id')->nullable();      // venta creada al aceptar
            $t->unsignedBigInteger('validado_por')->nullable(); // user que aceptó/rechazó
            $t->timestamp('validado_at')->nullable();
            $t->string('rechazo_motivo', 200)->nullable();

            // Fase 2 (tracking): repartidor y su última posición conocida.
            $t->string('delivery_numero', 20)->nullable();
            $t->decimal('delivery_lat', 10, 7)->nullable();
            $t->decimal('delivery_lng', 10, 7)->nullable();
            $t->timestamp('delivery_actualizado_at')->nullable();

            $t->timestamps();

            $t->index(['company_id', 'numero', 'estado']);
            $t->index(['company_id', 'estado']);
        });
    }

    public function down()
    {
        Schema::dropIfExists('wa_pedidos');
    }
}
