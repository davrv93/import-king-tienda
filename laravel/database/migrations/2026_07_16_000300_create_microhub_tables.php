<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * MicroHub — plataforma de microaplicaciones instalables por empresa.
 *
 * Tres tablas, fieles al modelo del documento maestro pero sin sobre-diseñar:
 *  - core_apps ................ catálogo GLOBAL (compartido por todos los
 *                              tenants). No lleva company_id: es la tienda.
 *  - core_app_installations ... instalación POR empresa (multi-tenant vía
 *                              company_id + TenantScope). Guarda estado,
 *                              configuración, sucursales habilitadas y salud.
 *  - core_app_audit_logs ...... bitácora de install/activate/pause/uninstall.
 *
 * Idempotente y no destructiva: solo crea lo que falta. El catálogo se
 * siembra con MicroHubCatalogSeeder al final de up() para que un simple
 * `php artisan migrate` deje el MicroHub listo para usar.
 */
class CreateMicrohubTables extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('core_apps')) {
            Schema::create('core_apps', function (Blueprint $table) {
                $table->id();
                $table->string('slug')->unique();
                $table->string('name');
                $table->string('version')->default('1.0.0');
                $table->string('category')->default('general');
                $table->string('icon', 16)->nullable();          // emoji
                $table->string('color', 32)->nullable();
                $table->text('short_description')->nullable();
                $table->text('description')->nullable();
                $table->string('publisher')->default('MicroHub');
                $table->json('dependencies')->nullable();          // array de slugs
                $table->json('permissions')->nullable();           // array de permisos
                $table->json('manifest')->nullable();              // manifiesto completo
                $table->string('min_core_version')->default('1.0.0');
                $table->boolean('is_core')->default(false);        // parte del núcleo
                $table->boolean('is_featured')->default(false);    // destacada en la tienda
                $table->boolean('is_implemented')->default(false); // ya tiene UI real
                $table->string('status')->default('available');    // available | deprecated
                $table->integer('sort_order')->default(100);
                $table->timestamps();

                $table->index('category');
                $table->index('status');
            });
        }

        if (! Schema::hasTable('core_app_installations')) {
            Schema::create('core_app_installations', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->index();
                $table->unsignedBigInteger('app_id')->index();
                $table->string('app_slug')->index();
                $table->string('version')->default('1.0.0');
                // installed | active | paused | update_required | error | uninstalled
                $table->string('status')->default('active');
                $table->json('settings')->nullable();              // configuración global
                $table->json('branches')->nullable();              // sucursales habilitadas (null = todas)
                $table->unsignedBigInteger('installed_by')->nullable();
                $table->timestamp('installed_at')->nullable();
                $table->timestamp('activated_at')->nullable();
                $table->timestamp('paused_at')->nullable();
                $table->json('health')->nullable();                // último health check
                $table->timestamps();

                $table->unique(['company_id', 'app_id']);
            });
        }

        if (! Schema::hasTable('core_app_audit_logs')) {
            Schema::create('core_app_audit_logs', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->index();
                $table->unsignedBigInteger('app_id')->nullable();
                $table->string('app_slug')->nullable();
                $table->string('action');                          // install | activate | pause | uninstall | configure
                $table->unsignedBigInteger('actor_id')->nullable();
                $table->json('meta')->nullable();
                $table->timestamp('created_at')->nullable();

                $table->index(['company_id', 'app_slug']);
            });
        }

        // Poblar (o actualizar) el catálogo global de forma idempotente.
        if (class_exists(\Database\Seeders\MicroHubCatalogSeeder::class)) {
            (new \Database\Seeders\MicroHubCatalogSeeder())->run();
        }
    }

    public function down()
    {
        Schema::dropIfExists('core_app_audit_logs');
        Schema::dropIfExists('core_app_installations');
        Schema::dropIfExists('core_apps');
    }
}
