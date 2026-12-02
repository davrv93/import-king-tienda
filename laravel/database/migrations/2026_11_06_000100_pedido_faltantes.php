<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Qué se hace con lo que le falta a un cliente (pantalla «Pedidos por cliente»).
 *
 * Henrry (06-11-2026): cuando no alcanza un perfume hay tres salidas — cambiarlo
 * por otro que sí hay, que el cliente espere a que llegue todo para enviarle
 * completo, o devolverle su dinero. Aquí se guarda cuál eligió para cada perfume
 * que le falta a cada cliente, y se ve también en Órdenes.
 *
 * Aditivo: una tabla nueva. NO se corre sola: se ejecuta a mano por pod (regla
 * de la casa). Sin la tabla, las pantallas funcionan igual y solo no ofrecen la
 * decisión (App\Support\Botica\Faltantes::disponible()).
 */
return new class extends Migration
{
    public function up(): void
    {
        // Lo que el dueño corrige de «tengo para repartir», por selección de campañas: así lo ve
        // todo el equipo y no solo el navegador donde se escribió.
        if (! Schema::hasTable('pedido_stock')) {
            Schema::create('pedido_stock', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->string('seleccion', 200);                // 'todas' | '7,8,sin' (campañas marcadas, ordenadas)
                $t->string('producto_clave', 160);
                $t->unsignedInteger('cantidad')->default(0);
                $t->unsignedBigInteger('user_id')->nullable();
                $t->timestamps();
                $t->unique(['company_id', 'seleccion', 'producto_clave'], 'pedido_stock_unico');
            });
        }

        if (Schema::hasTable('pedido_faltantes')) {
            if (! Schema::hasColumn('pedido_faltantes', 'contexto')) {
                Schema::table('pedido_faltantes', fn (Blueprint $t) => $t->string('contexto', 260)->nullable());
            }
            return;
        }

        Schema::create('pedido_faltantes', function (Blueprint $t) {
            $t->id();
            $t->unsignedBigInteger('company_id');
            $t->string('cliente_clave', 160);            // dni:… | cel:… | nom:… (la de PedidosCliente::consolidar)
            $t->string('producto_clave', 160);           // p:<id> | n:<nombre>
            $t->unsignedBigInteger('product_id')->nullable();
            $t->string('producto', 200);
            $t->unsignedInteger('cantidad')->default(0); // cuántas faltaban al decidir
            $t->string('decision', 12);                  // cambiar | esperar | devolver
            $t->unsignedBigInteger('reemplazo_product_id')->nullable();
            $t->string('reemplazo', 200)->nullable();    // nombre del perfume por el que se cambia
            $t->decimal('monto', 10, 2)->nullable();     // lo que se devuelve
            $t->string('nota', 300)->nullable();
            $t->json('pedido_ids')->nullable();          // órdenes del cliente al decidir: así se ve en Órdenes
            $t->string('contexto', 260)->nullable();     // alcance|prioridad|selección con que se decidió
            $t->unsignedBigInteger('user_id')->nullable();
            $t->timestamps();

            $t->unique(['company_id', 'cliente_clave', 'producto_clave'], 'pedido_faltantes_unico');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('pedido_faltantes');
        Schema::dropIfExists('pedido_stock');
    }
};
