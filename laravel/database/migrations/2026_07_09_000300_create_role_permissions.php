<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateRolePermissions extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('role_permissions')) {
            Schema::create('role_permissions', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id');
                $table->string('role');
                $table->string('view_id');
                $table->boolean('allowed')->default(true);
                $table->timestamps();
                $table->unique(['company_id', 'role', 'view_id'], 'role_permissions_unique');
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('role_permissions');
    }
}
