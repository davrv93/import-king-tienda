<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Catálogo propio de técnicos de INNOMAX.
 *
 * Hasta ahora el técnico vivía como un string suelto en cada ticket
 * (innomax_tickets.tecnico). Con esta tabla pasa a ser una entidad: se da de
 * alta con su especialidad y contacto, se marca disponible u ocupado (de ahí
 * salen los «técnicos libres» que pregunta la gerencia) y se asigna a los
 * tickets por su nombre, sin romper lo que ya existe.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('innomax_tecnicos')) return;

        Schema::create('innomax_tecnicos', function (Blueprint $t) {
            $t->id();
            $t->unsignedBigInteger('company_id')->index();
            $t->string('nombre', 120);
            $t->string('especialidad', 120)->nullable();  // CCTV, alarmas, control de acceso…
            $t->string('telefono', 30)->nullable();
            $t->string('email', 160)->nullable();
            $t->boolean('disponible')->default(true);      // libre para tomar tickets
            $t->boolean('activo')->default(true);          // dado de baja = no aparece
            $t->timestamps();
            $t->index(['company_id', 'activo']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('innomax_tecnicos');
    }
};
