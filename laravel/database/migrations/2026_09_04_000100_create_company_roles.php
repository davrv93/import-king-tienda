<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Roles PROPIOS por empresa (app «personalizar-roles»): el admin crea un rol
 * («Cajera senior») clonando un rol base — vistas y acciones se copian a
 * role_permissions / role_action_permissions al crearlo y de ahí se editan
 * como cualquier rol. users.role guarda el slug (rol_cajera_senior).
 *
 * Migración manual por pod, como siempre.
 */
class CreateCompanyRoles extends Migration
{
    public function up()
    {
        if (Schema::hasTable('company_roles')) return;
        Schema::create('company_roles', function (Blueprint $t) {
            $t->bigIncrements('id');
            $t->unsignedBigInteger('company_id');
            $t->string('slug', 32);            // rol_cajera_senior
            $t->string('label', 40);           // Cajera senior
            $t->string('color', 9)->default('#0e9384');
            $t->string('base_role', 20);       // de quién clonó vistas/acciones
            $t->timestamps();
            $t->unique(['company_id', 'slug']);
        });
    }

    public function down()
    {
        Schema::dropIfExists('company_roles');
    }
}
