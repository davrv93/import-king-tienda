<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Función 125 — «Acuerdos del proveedor».
 *
 * Lo que el dueño de la botica negocia con el visitador hoy vive SOLO en su
 * memoria: «este acepta canje hasta 90 días antes de vencer», «no factura
 * menos de S/ 800», «entrega lunes, miércoles y viernes».
 *
 * `providers` ya tiene lo administrativo:
 *   - payment_terms        → el crédito (se guarda como «30 días» / «Contado»)
 *   - delivery_days        → días de demora (lead time), NO los días de reparto
 *   - credit_limit         → tope de crédito
 *   - commercial_contact   → el visitador
 *   - notes                → notas libres
 *
 * Faltan las condiciones comerciales de verdad. Estas columnas son
 * DECLARATIVAS: las escribe el dueño, no se deducen de ninguna otra tabla.
 * Todas nullable → NULL significa «todavía no lo anotó», que es distinto de
 * «dijo que no». Nada se rellena con un valor por defecto inventado.
 */
class AddSupplierAgreementsToProviders extends Migration
{
    /** columna => callback que la crea. */
    private function columns()
    {
        return [
            // ¿Acepta canje/devolución? null = sin anotar, true/false = respondido.
            'accepts_returns'           => function (Blueprint $t) { $t->boolean('accepts_returns')->nullable(); },
            // Plazo de devolución: hasta cuántos días ANTES del vencimiento recibe el canje.
            'return_days_before_expiry' => function (Blueprint $t) { $t->integer('return_days_before_expiry')->nullable(); },
            // Días de reparto como CSV de día ISO (1=Lun … 7=Dom): «1,3,5» = L/X/V.
            'delivery_weekdays'         => function (Blueprint $t) { $t->string('delivery_weekdays', 32)->nullable(); },
            // Bonificación habitual N+M del proveedor (la de catálogo va por producto).
            'bonus_buy_qty'             => function (Blueprint $t) { $t->decimal('bonus_buy_qty', 10, 2)->nullable(); },
            'bonus_free_qty'            => function (Blueprint $t) { $t->decimal('bonus_free_qty', 10, 2)->nullable(); },
            // Pedido mínimo en soles (por debajo no despacha / no factura).
            'min_order_amount'          => function (Blueprint $t) { $t->decimal('min_order_amount', 12, 2)->nullable(); },
            // Marca de «esto ya lo anotó alguien»: sin ella no se puede distinguir
            // un acuerdo vacío de un proveedor que nadie tocó nunca.
            'agreements_updated_at'     => function (Blueprint $t) { $t->timestamp('agreements_updated_at')->nullable(); },
        ];
    }

    public function up()
    {
        if (! Schema::hasTable('providers')) { return; }

        Schema::table('providers', function (Blueprint $table) {
            foreach ($this->columns() as $name => $make) {
                if (! Schema::hasColumn('providers', $name)) { $make($table); }
            }
        });
    }

    public function down()
    {
        if (! Schema::hasTable('providers')) { return; }

        foreach (array_keys($this->columns()) as $name) {
            if (Schema::hasColumn('providers', $name)) {
                Schema::table('providers', function (Blueprint $table) use ($name) {
                    $table->dropColumn($name);
                });
            }
        }
    }
}
