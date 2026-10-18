<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Trazas del canal de WhatsApp: qué pasó con cada mensaje y por qué.
 *
 * Una fila por decisión, no por mensaje: «entró un texto», «nombró la
 * OV01-000045», «etapa cotizando → orden», «captura duplicada por número de
 * operación», «orden elegida por monto», «la tomó una persona». Sirve para
 * explicar una orden («¿por qué este voucher se unió aquí?») y, en la fase 4,
 * para auditar al bot (intención, regla del modelo de venta, plantilla, IA).
 * Se guardan 90 días.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('wa_trazas')) return;
        Schema::create('wa_trazas', function (Blueprint $t) {
            $t->id();
            $t->unsignedBigInteger('company_id');
            $t->string('numero', 20);
            $t->unsignedBigInteger('pedido_id')->nullable();
            $t->string('wa_id', 120)->nullable();
            // entrada · etapa · orden · pago · persona · bot · error
            $t->string('tipo', 16);
            $t->string('paso', 40);                 // p. ej. captura.duplicada, orden.elegida
            $t->string('resumen', 200);              // una frase que lee una persona
            $t->json('detalle')->nullable();         // por qué: regla, antes/después, lectura
            $t->unsignedInteger('duracion_ms')->nullable();
            $t->timestamp('created_at')->useCurrent();

            $t->index(['company_id', 'numero', 'id']);
            $t->index(['company_id', 'pedido_id']);
            $t->index(['company_id', 'created_at']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('wa_trazas');
    }
};
