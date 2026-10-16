<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Lista de compras del bot de gerencia (WhatsApp).
 *
 * El titular le dicta al bot «registra Miodel 10 unidades» o «Miodel 1 caja
 * para comprar» y el bot va ANOTANDO cada renglón en esta hoja acumulativa de
 * reposición. Después consulta «lista de compras» y ve todo lo pendiente; marca
 * lo que ya compró y limpia la lista.
 *
 * NO se confunde con:
 *   · reordering_rules  → umbrales automáticos min/max por producto (no es una
 *     lista que el dueño arma a mano).
 *   · purchase_orders / purchase basket → el pedido formal ya cotizado.
 * Esto es un cuaderno de «acuérdate de comprar esto», previo y sin proveedor.
 *
 * NADA INVENTADO: si el producto no aparece en el catálogo se guarda el nombre
 * libre tal cual (product_id NULL); nunca se fabrica un producto ni un precio.
 *
 * Multi-tenant: company_id explícito e indexado. El bot corre en pods con
 * varias empresas y escribe con DB::table (que se salta el TenantScope), así
 * que el filtro por company_id va SIEMPRE a mano.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('purchase_wishlist')) {
            return;
        }

        Schema::create('purchase_wishlist', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('company_id');

            // Si se resolvió contra el catálogo queda el id; si no, solo el
            // nombre libre. `nombre_libre` guarda SIEMPRE lo que se muestra
            // (nombre del catálogo resuelto o el texto dictado tal cual).
            $table->unsignedBigInteger('product_id')->nullable();
            $table->string('nombre_libre', 180);

            $table->decimal('cantidad', 12, 3)->default(1);
            $table->string('unidad', 20)->default('unidades');   // unidades | cajas | blísteres | …

            // pendiente | comprado
            $table->string('estado', 12)->default('pendiente');

            // Quién lo dictó (número de WhatsApp del titular) y nota opcional.
            $table->string('creado_por', 40)->nullable();
            $table->text('nota')->nullable();

            $table->timestamp('comprado_at')->nullable();
            $table->timestamps();

            $table->index(['company_id', 'estado']);
            $table->index(['company_id', 'product_id']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('purchase_wishlist');
    }
};
