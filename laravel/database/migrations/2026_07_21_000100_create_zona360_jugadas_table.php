<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Zona 360 — estado de las jugadas por empresa. De aquí sale el "recibo"
 * mensual (ROI atribuido): la suma de montos de jugadas ACEPTADAS que luego se
 * contrasta contra el POS. El controlador funciona sin la tabla (fallback a
 * cache), así que esta migración puede llegar después del código sin romper.
 */
class CreateZona360JugadasTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('zona360_jugadas')) return;
        Schema::create('zona360_jugadas', function (Blueprint $t) {
            $t->bigIncrements('id');
            $t->unsignedBigInteger('company_id')->index();
            $t->string('jkey', 80);                    // clave estable de la jugada
            $t->string('categoria', 24)->nullable();   // precio | demanda | riesgo | setup
            $t->string('titulo', 140)->nullable();
            $t->decimal('monto', 12, 2)->default(0);
            $t->string('estado', 16)->default('pendiente'); // aceptada | pospuesta | descartada
            $t->timestamp('decided_at')->nullable();
            $t->timestamps();
            $t->unique(['company_id', 'jkey']);
        });
    }

    public function down()
    {
        Schema::dropIfExists('zona360_jugadas');
    }
}
