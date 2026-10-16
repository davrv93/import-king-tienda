<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class CreateSunatGreenletTables extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('sunat_settings')) {
            Schema::create('sunat_settings', function (Blueprint $table) {
                $table->unsignedBigInteger('id')->primary();
                $table->string('mode', 30)->default('prueba_local');
                $table->string('ruc', 11)->nullable();
                $table->string('razon_social')->nullable();
                $table->string('nombre_comercial')->nullable();
                $table->string('ubigeo', 6)->nullable();
                $table->string('direccion')->nullable();
                $table->string('departamento')->nullable();
                $table->string('provincia')->nullable();
                $table->string('distrito')->nullable();
                $table->string('sol_user')->nullable();
                $table->text('sol_password')->nullable();
                $table->string('secondary_user')->nullable();
                $table->text('secondary_password')->nullable();
                $table->text('certificate_password')->nullable();
                $table->string('certificate_path')->nullable();
                $table->timestamps();
            });
            DB::table('sunat_settings')->insert([
                'id' => 1,
                'mode' => env('SUNAT_MODE', env('GREENTER_MODE', 'production')),
                'ruc' => env('SUNAT_RUC', '20612655392'),
                'razon_social' => env('SUNAT_RAZON_SOCIAL', 'CAPITAL INVERSIONES LIMA S.A.C.'),
                'ubigeo' => env('SUNAT_UBIGEO', '150114'),
                'direccion' => env('SUNAT_DIRECCION', 'LA MOLINA'),
                'nombre_comercial' => env('SUNAT_NOMBRE_COMERCIAL', 'CAPITAL INVERSIONES LIMA S.A.C.'),
                'departamento' => env('SUNAT_DEPARTAMENTO', 'LIMA'),
                'provincia' => env('SUNAT_PROVINCIA', 'LIMA'),
                'distrito' => env('SUNAT_DISTRITO', 'LA MOLINA'),
                'certificate_path' => env('SUNAT_CERT_PATH', '/var/www/html/storage/app/sunat/certs/capital_inversiones_20612655392.pfx'),
                'certificate_password' => env('SUNAT_CERT_PASSWORD', ''),
                'sol_user' => env('SUNAT_SOL_USER', 'CORPGRANDA'),
                'sol_password' => env('SUNAT_SOL_PASSWORD', ''),
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        }

        if (!Schema::hasTable('sunat_cron_settings')) {
            Schema::create('sunat_cron_settings', function (Blueprint $table) {
                $table->unsignedBigInteger('id')->primary();
                $table->boolean('enabled')->default(false);
                $table->json('statuses_json')->nullable();
                $table->string('mode', 30)->default('prueba_local');
                $table->unsignedInteger('frequency_minutes')->default(60);
                $table->unsignedInteger('max_per_run')->default(20);
                $table->timestamp('last_run_at')->nullable();
                $table->timestamps();
            });
            DB::table('sunat_cron_settings')->insert([
                'id' => 1,
                'enabled' => false,
                'statuses_json' => json_encode(['pendiente_envio']),
                'mode' => env('SUNAT_MODE', env('GREENTER_MODE', 'production')),
                'frequency_minutes' => 60,
                'max_per_run' => 20,
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        }

        if (!Schema::hasTable('sunat_send_logs')) {
            Schema::create('sunat_send_logs', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('source', 40)->index();
                $table->unsignedBigInteger('document_id')->nullable()->index();
                $table->string('document_number', 40)->nullable()->index();
                $table->string('document_type', 40)->nullable()->index();
                $table->string('mode', 30)->default('prueba_local');
                $table->string('status', 60)->index();
                $table->text('message')->nullable();
                $table->json('missing_json')->nullable();
                $table->json('payload_json')->nullable();
                $table->json('response_json')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('sunat_send_logs');
        Schema::dropIfExists('sunat_cron_settings');
        Schema::dropIfExists('sunat_settings');
    }
}
