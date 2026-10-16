<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Store key-value GLOBAL de plataforma (sin company_id).
 * Ya se creaba de forma perezosa desde routes/api.php (/sunat/settings) y desde
 * App\Support\GlobalSetting; esta migración lo formaliza. Idempotente.
 */
class CreateSystemSettingsTable extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('system_settings')) {
            Schema::create('system_settings', function (Blueprint $table) {
                $table->id();
                $table->string('key')->unique();
                $table->text('value')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down()
    {
        // No se elimina: la comparten otros settings globales (sunat.*, decolecta.*).
    }
}
