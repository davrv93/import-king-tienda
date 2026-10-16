<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Módulo de servicios de agente (recargas Yape/celular, retiros, cobros):
// el PRINCIPAL es un pase de dinero (no es venta ni ingreso); solo la
// COMISIÓN es ingreso real y se emite como Nota de Venta o Boleta según
// configuración por servicio (doc_type). Multi-tenant por company_id.
class CreateAgentServicesTables extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('agent_services')) {
            Schema::create('agent_services', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->index();
                $table->string('name');                                  // "Recarga Yape"
                $table->string('operation')->default('cash_in');         // cash_in | cash_out
                $table->string('commission_type')->default('fijo');      // fijo | porcentaje
                $table->decimal('commission_value', 10, 2)->default(0);  // S/ o %
                $table->string('doc_type')->default('nota_venta');       // nota_venta | boleta (configurable)
                $table->boolean('allow_doc_override')->default(true);    // el cajero puede elevar NV→boleta
                $table->boolean('active')->default(true);
                $table->timestamps();
            });
        }

        if (! Schema::hasTable('agent_transactions')) {
            Schema::create('agent_transactions', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->index();
                $table->unsignedBigInteger('agent_service_id')->index();
                $table->unsignedBigInteger('cash_session_id')->nullable()->index();
                $table->unsignedBigInteger('sale_id')->nullable()->index(); // NV/boleta de la comisión
                $table->unsignedBigInteger('user_id')->nullable();
                $table->decimal('amount', 12, 2);          // principal (pase de dinero)
                $table->decimal('commission', 10, 2);      // único ingreso real
                $table->string('doc_type')->default('nota_venta');
                $table->string('reference')->nullable();   // celular / nro operación
                $table->timestamps();
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('agent_transactions');
        Schema::dropIfExists('agent_services');
    }
}
