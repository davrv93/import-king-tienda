<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * App del hub «lavanderia»: lotes de prendas con código, etiqueta QR por
 * prenda, Kanban de estados con historial de escaneos y avisos por WhatsApp.
 * Tenant-scoped por company_id (pod compartido incluido).
 */
class CreateLavanderia extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('lav_servicios')) {
            Schema::create('lav_servicios', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->string('nombre', 60);
                $t->decimal('precio', 10, 2)->default(0);
                $t->string('color', 7)->default('#0369a1');
                $t->boolean('activo')->default(true);
                $t->timestamps();
                $t->index('company_id');
            });
        }

        if (! Schema::hasTable('lav_lotes')) {
            Schema::create('lav_lotes', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->string('codigo', 20);                  // LAV-000214 (por empresa)
                $t->string('cliente', 120);
                $t->string('telefono', 20)->nullable();    // WhatsApp del cliente
                $t->timestamp('promesa_at')->nullable();
                $t->string('estado', 16)->default('recibido'); // recibido|proceso|listo|entregado|cancelado
                $t->decimal('total', 10, 2)->default(0);
                $t->string('cobro_metodo', 20)->nullable();
                $t->string('nota', 200)->nullable();
                $t->timestamp('listo_avisado_at')->nullable();
                $t->timestamps();
                $t->unique(['company_id', 'codigo']);
                $t->index(['company_id', 'estado']);
            });
        }

        if (! Schema::hasTable('lav_prendas')) {
            Schema::create('lav_prendas', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->unsignedBigInteger('lote_id');
                $t->unsignedSmallInteger('num');           // 1..N dentro del lote
                $t->string('prenda', 80);                  // Saco, Corbata…
                $t->string('servicio', 60)->nullable();
                $t->decimal('precio', 10, 2)->default(0);
                $t->string('observacion', 200)->nullable();
                $t->string('estado', 16)->default('recibido');
                $t->timestamps();
                $t->index(['company_id', 'lote_id']);
            });
        }

        if (! Schema::hasTable('lav_eventos')) {
            Schema::create('lav_eventos', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->unsignedBigInteger('lote_id');
                $t->unsignedBigInteger('prenda_id')->nullable();
                $t->string('estado', 16);
                $t->string('usuario', 120)->nullable();
                $t->string('nota', 160)->nullable();
                $t->timestamp('created_at')->useCurrent();
                $t->index(['company_id', 'lote_id']);
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('lav_eventos');
        Schema::dropIfExists('lav_prendas');
        Schema::dropIfExists('lav_lotes');
        Schema::dropIfExists('lav_servicios');
    }
}
