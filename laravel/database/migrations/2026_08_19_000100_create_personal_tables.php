<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Gestión de personal: trabajadores, adelantos y pagos de planilla.
//
// Los trabajadores NO son `users`: esa tabla es de credenciales (email único +
// password) y un repartidor puede no tener acceso al sistema. Se enlazan por
// `user_id` nullable solo cuando la persona además es usuario.
//
// El pase de dinero (pago o adelanto en efectivo) puede mover la caja según
// `companies.config_json.personalAfectaCaja`; por eso ambas tablas guardan
// `cash_movement_id` — ese es también el enganche para cruzar planilla como
// GASTO del negocio más adelante.
//
// Multi-tenant por company_id, sin FK (convención del proyecto desde 2026_07_15).
class CreatePersonalTables extends Migration
{
    public function up()
    {
        // Catálogos: se crean al vuelo cuando el usuario tipea un valor nuevo.
        foreach (['worker_cargos', 'worker_areas'] as $tabla) {
            if (! Schema::hasTable($tabla)) {
                Schema::create($tabla, function (Blueprint $table) {
                    $table->id();
                    $table->unsignedBigInteger('company_id')->index();
                    $table->string('name');
                    $table->timestamps();
                    $table->unique(['company_id', 'name']);
                });
            }
        }

        if (! Schema::hasTable('workers')) {
            Schema::create('workers', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->index();
                $table->string('dni', 15)->index();
                $table->string('nombres');
                $table->string('apellidos');
                $table->string('telefono', 30)->nullable();
                $table->string('email')->nullable();
                $table->unsignedBigInteger('cargo_id')->nullable()->index();
                $table->unsignedBigInteger('area_id')->nullable()->index();
                $table->string('tipo_contrato', 40)->default('Indefinido');
                $table->date('fecha_ingreso');
                $table->decimal('salario_base', 12, 2)->default(0);
                $table->string('banco', 60)->nullable();
                $table->string('numero_cuenta', 40)->nullable();
                $table->string('direccion')->nullable();
                $table->string('estado', 20)->default('ACTIVO');   // ACTIVO | INACTIVO
                $table->unsignedBigInteger('user_id')->nullable(); // login, si lo tiene
                $table->timestamps();
                $table->unique(['company_id', 'dni']);             // no duplicar DNI por empresa
            });
        }

        // Correlativo de boleta interna. NO se usa `document_series`: esa tabla
        // tiene lista blanca SUNAT, valida prefijos por tipo y exige token HMAC;
        // una boleta de pago interna colisionaría con la boleta electrónica.
        if (! Schema::hasTable('worker_payment_series')) {
            Schema::create('worker_payment_series', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->unique();
                $table->unsignedInteger('next_number')->default(1);
                $table->unsignedSmallInteger('padding')->default(6);
                $table->timestamps();
            });
        }

        if (! Schema::hasTable('worker_payments')) {
            Schema::create('worker_payments', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->index();
                $table->unsignedBigInteger('worker_id')->index();
                $table->string('periodo', 7);                       // YYYY-MM
                $table->string('tipo_pago', 30)->default('Mensual');
                $table->decimal('monto_bruto', 12, 2)->default(0);
                $table->decimal('horas_extra', 12, 2)->default(0);
                $table->decimal('tarifa_hora', 12, 2)->default(0);
                $table->decimal('bonificacion', 12, 2)->default(0);
                $table->decimal('descuentos', 12, 2)->default(0);
                $table->decimal('adelantos_aplicados', 12, 2)->default(0);
                $table->decimal('neto', 12, 2)->default(0);
                $table->string('forma_pago', 40)->default('efectivo');
                $table->string('observacion')->nullable();
                $table->string('numero_boleta', 30)->nullable()->index();
                $table->unsignedBigInteger('cash_movement_id')->nullable();
                $table->unsignedBigInteger('user_id')->nullable();
                $table->timestamps();
                // Un solo pago por trabajador y periodo: evita el doble pago.
                $table->unique(['company_id', 'worker_id', 'periodo']);
            });
        }

        if (! Schema::hasTable('worker_advances')) {
            Schema::create('worker_advances', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->index();
                $table->unsignedBigInteger('worker_id')->index();
                $table->date('fecha');
                $table->string('motivo');
                $table->decimal('monto', 12, 2)->default(0);
                $table->string('forma_entrega', 40)->default('efectivo');
                $table->string('observacion')->nullable();
                // PENDIENTE | DESCONTADO | ANULADO. Nunca se borra un adelanto
                // que ya participó de un pago: pasa a ANULADO con auditoría.
                $table->string('estado', 20)->default('PENDIENTE')->index();
                $table->unsignedBigInteger('payment_id')->nullable()->index();
                $table->timestamp('aplicado_at')->nullable();
                $table->unsignedBigInteger('cash_movement_id')->nullable();
                $table->unsignedBigInteger('user_id')->nullable();
                $table->timestamps();
            });
        }

        // Auditoría del dominio (mismo shape que sale_audit_events).
        if (! Schema::hasTable('worker_audit_events')) {
            Schema::create('worker_audit_events', function (Blueprint $table) {
                $table->id();
                $table->string('entity_type');
                $table->unsignedBigInteger('entity_id')->nullable();
                $table->string('event');
                $table->unsignedBigInteger('user_id')->nullable();
                $table->string('user_name')->nullable();
                $table->string('ip_address')->nullable();
                $table->string('user_agent', 500)->nullable();
                $table->text('payload_json')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('worker_audit_events');
        Schema::dropIfExists('worker_advances');
        Schema::dropIfExists('worker_payments');
        Schema::dropIfExists('worker_payment_series');
        Schema::dropIfExists('workers');
        Schema::dropIfExists('worker_areas');
        Schema::dropIfExists('worker_cargos');
    }
}
