<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Libro de Reclamaciones digital (Indecopi) — plan MICRO.
 *
 * El cliente llena el formulario en SU celular desde un enlace público (QR en
 * el mostrador), sin cuenta ni contraseña: por eso no hay user_id de quien
 * registra, solo los datos del consumidor.
 *
 * Campos según el formato del Libro de Reclamaciones:
 *   · consumidor: nombre, tipo y número de documento, domicilio, teléfono,
 *     correo; si es menor de edad, los datos del apoderado.
 *   · bien contratado: producto o servicio, descripción, monto reclamado.
 *   · tipo: RECLAMO (disconformidad con el producto/servicio) o QUEJA
 *     (malestar por la atención). Son cosas distintas y la norma las separa.
 *   · detalle y pedido del consumidor, fecha y número correlativo.
 *
 * `number` es el correlativo POR EMPRESA con formato AAAA-NNNNNN. El índice
 * único (company_id, number) es lo que impide dos hojas con el mismo número
 * si dos clientes envían a la vez.
 */
class CreateComplaintBookTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('complaint_book')) {
            return;
        }
        Schema::create('complaint_book', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('company_id')->index();
            $table->string('number', 20);                    // AAAA-NNNNNN, correlativo por empresa
            $table->unsignedSmallInteger('year');
            $table->unsignedInteger('seq');

            // Tipo de registro
            $table->string('kind', 10)->default('reclamo');  // reclamo | queja

            // Consumidor
            $table->string('consumer_name', 160);
            $table->string('consumer_doc_type', 20)->nullable();  // DNI | CE | PAS | RUC
            $table->string('consumer_doc', 20)->nullable();
            $table->string('consumer_address', 220)->nullable();
            $table->string('consumer_phone', 30)->nullable();
            $table->string('consumer_email', 160)->nullable();

            // Apoderado (solo si el consumidor es menor de edad)
            $table->boolean('is_minor')->default(false);
            $table->string('guardian_name', 160)->nullable();
            $table->string('guardian_doc', 20)->nullable();
            $table->string('guardian_phone', 30)->nullable();
            $table->string('guardian_email', 160)->nullable();

            // Bien contratado
            $table->string('item_type', 12)->default('producto'); // producto | servicio
            $table->string('item_description', 250)->nullable();
            $table->decimal('claimed_amount', 12, 2)->nullable();
            $table->string('document_ref', 40)->nullable();   // boleta/factura relacionada

            // Detalle
            $table->text('detail');
            $table->text('request')->nullable();              // pedido del consumidor

            // Respuesta del proveedor
            $table->string('status', 12)->default('pendiente'); // pendiente | respondido
            $table->text('response')->nullable();
            $table->timestamp('responded_at')->nullable();
            $table->unsignedBigInteger('responded_by')->nullable();
            $table->string('responded_by_name', 120)->nullable();

            // Trazabilidad del envío de copias
            $table->boolean('notified_consumer')->default(false);
            $table->boolean('notified_company')->default(false);
            $table->text('notify_error')->nullable();

            $table->string('ip', 45)->nullable();
            $table->timestamps();

            $table->unique(['company_id', 'number']);
            $table->index(['company_id', 'status']);
        });
    }

    public function down()
    {
        Schema::dropIfExists('complaint_book');
    }
}
