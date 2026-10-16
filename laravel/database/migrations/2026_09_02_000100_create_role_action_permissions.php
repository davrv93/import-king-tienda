<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Fase 1 del plan «Accesos por Rol»: overrides por empresa de ACCIONES,
 * ALCANCES y CONDICIONES (las vistas siguen en role_permissions, fila por
 * vista). Una fila por (empresa, rol); sin fila → defaults del contrato
 * (catalogo.json) = comportamiento actual, fail-safe.
 */
class CreateRoleActionPermissions extends Migration
{
    public function up()
    {
        if (Schema::hasTable('role_action_permissions')) return;
        Schema::create('role_action_permissions', function (Blueprint $t) {
            $t->id();
            $t->unsignedBigInteger('company_id');
            $t->string('role', 40);
            $t->jsonb('actions')->nullable();      // ["sales:anular", ...] — lista blanca completa del rol
            $t->jsonb('scopes')->nullable();       // {"sales": "own"|"all"|"camara", ...}
            $t->jsonb('conditions')->nullable();   // {"sales:anular": "solo_dia", ...}
            $t->timestamps();
            $t->unique(['company_id', 'role']);
            $t->index('company_id');
        });
    }

    public function down()
    {
        Schema::dropIfExists('role_action_permissions');
    }
}
