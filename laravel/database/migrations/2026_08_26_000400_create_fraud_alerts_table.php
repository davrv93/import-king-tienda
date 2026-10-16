<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Alertas antifraude — plan MICRO.
 *
 * Cada hecho vigilado que supera su umbral deja una fila acá. La tabla es la
 * BITÁCORA y manda sobre el correo: el registro se guarda SIEMPRE, aunque el
 * envío falle o el tope diario de correos ya se haya alcanzado
 * (notified = false). Nunca al revés. Así el dueño que entra a la app el lunes
 * ve todo lo que pasó el fin de semana aunque no le haya sonado el teléfono.
 *
 * `source_key` es la clave de la IDEMPOTENCIA y por eso es única por empresa:
 * identifica el hecho de origen (p. ej. «anulacion:sae:8412» = el evento 8412
 * de sale_audit_events). Si el escaneo se repite —porque corrió el cron y
 * además alguien abrió la bandeja— el índice único impide que el mismo hecho
 * genere dos alertas y, sobre todo, dos correos.
 *
 * Nótese que NO se guarda un FK duro a la venta/caja: `entity_type` +
 * `entity_id` son laxos a propósito, porque las alertas se derivan de varias
 * tablas distintas y una venta puede borrarse sin que la constancia del aviso
 * deba desaparecer con ella.
 */
class CreateFraudAlertsTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('fraud_alerts')) {
            return;
        }
        Schema::create('fraud_alerts', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('company_id')->index();
            $table->string('event', 40);                    // clave del catálogo de FraudWatch
            $table->string('severity', 10)->default('media'); // alta | media | baja
            $table->string('source_key', 120);              // hecho de origen: idempotencia

            // Quién lo hizo (el dato que el dueño lee primero).
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('user_name', 120)->nullable();

            // Cuánto y sobre qué.
            $table->decimal('amount', 12, 2)->default(0);
            $table->decimal('percent', 6, 2)->nullable();   // solo descuento
            $table->string('entity_type', 40)->nullable();  // sale | cash_session | cash_movement | credit_note | product
            $table->unsignedBigInteger('entity_id')->nullable();
            $table->string('reference', 80)->nullable();    // número de comprobante, código de caja…

            // El aviso ya redactado: se guarda tal cual se envió, porque los
            // umbrales pueden cambiar después y el registro debe reflejar lo
            // que se dijo en su momento.
            $table->string('message', 400);
            $table->string('detail', 400)->nullable();
            $table->text('meta_json')->nullable();

            // Ocurrido vs registrado: el escaneo corre después del hecho, así
            // que `occurred_at` es la hora real y created_at la del escaneo.
            $table->timestamp('occurred_at')->nullable();

            $table->boolean('notified')->default(false);
            $table->timestamp('notified_at')->nullable();
            $table->text('notify_error')->nullable();

            $table->boolean('reviewed')->default(false);
            $table->timestamp('reviewed_at')->nullable();
            $table->unsignedBigInteger('reviewed_by')->nullable();

            $table->timestamps();

            $table->unique(['company_id', 'source_key'], 'fraud_alerts_company_source_unique');
            $table->index(['company_id', 'reviewed', 'id'], 'fraud_alerts_company_reviewed_idx');
            $table->index(['company_id', 'event'], 'fraud_alerts_company_event_idx');
        });
    }

    public function down()
    {
        Schema::dropIfExists('fraud_alerts');
    }
}
