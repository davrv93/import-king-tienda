<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Aviso de vencimiento de cuentas por pagar — versión COMPLETA.
 *
 * El calendario de pagos ya existía (GET /finanzas/calendario): dice qué se
 * paga y qué día. Lo que faltaba era que alguien AVISARA antes de la fecha.
 * Esta tabla es el marcador de qué se avisó y cuándo, y cumple tres papeles:
 *
 *  1. IDEMPOTENCIA. `source_key` es único por empresa e incluye el compromiso,
 *     SU FECHA y la etapa: «ap-412|2026-09-05|proximo». Que la fecha forme
 *     parte de la clave no es un detalle: si el dueño reprograma la factura al
 *     12, la clave cambia y el aviso vuelve a salir con la fecha nueva — que
 *     es exactamente lo que debe pasar. Si no la reprograma, no se repite el
 *     correo por más veces que corra el cron.
 *
 *  2. ANTI-HISTÓRICO. Al encender el módulo, la PRIMERA pasada siembra acá un
 *     marcador ya consumido (notified_at con el motivo «histórico al
 *     encender») por cada compromiso vencido o dentro de la ventana. Sin eso,
 *     activar la función un lunes significaría un correo con las 40 facturas
 *     atrasadas del semestre; el dueño lo apagaría el mismo día. Mismo criterio
 *     que el cursor de FraudWatch, solo que acá el marcador es por compromiso.
 *
 *  3. BITÁCORA. La fila se escribe SIEMPRE, aunque el correo falle o el tope
 *     diario ya se haya alcanzado (`notified = false` + `notify_error`). El
 *     registro manda sobre el envío, nunca al revés.
 *
 * No hay FK a `accounts_payable` ni a `expense_budgets` a propósito: el
 * compromiso puede ser una factura de proveedor o una línea fija del
 * presupuesto, y la constancia de que se avisó no debe desaparecer si la
 * cuenta de origen se borra. Convención del proyecto desde 2026_07_15.
 */
class CreatePayableAlertsTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('payable_alerts')) {
            return;
        }

        Schema::create('payable_alerts', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('company_id')->index();

            // Idempotencia: compromiso + fecha + etapa.
            $table->string('source_key', 160);

            // De dónde salió el compromiso.
            $table->string('tipo', 20);                       // proveedor | fijo
            $table->string('stage', 20);                      // proximo | vencido
            $table->unsignedBigInteger('ref_id')->nullable(); // accounts_payable.id o expense_budgets.id

            // Lo que se avisó, congelado: la cuenta puede abonarse o moverse
            // después y el registro debe reflejar lo que se dijo ese día.
            $table->string('etiqueta', 160);                  // proveedor o nombre de la línea
            $table->string('detalle', 200)->nullable();       // documento / «Gasto fijo del presupuesto»
            $table->decimal('monto', 12, 2)->default(0);
            $table->date('due_date')->nullable();
            $table->integer('dias_aviso')->nullable();        // días de anticipación al momento del aviso

            $table->boolean('notified')->default(false);
            $table->timestamp('notified_at')->nullable();
            $table->text('notify_error')->nullable();

            $table->timestamps();

            $table->unique(['company_id', 'source_key'], 'payable_alerts_company_source_unique');
            $table->index(['company_id', 'notified_at'], 'payable_alerts_company_pending_idx');
            $table->index(['company_id', 'due_date'], 'payable_alerts_company_due_idx');
        });
    }

    public function down()
    {
        Schema::dropIfExists('payable_alerts');
    }
}
