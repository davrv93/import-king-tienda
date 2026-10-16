<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Botón de pánico silencioso — plan MICRO.
 *
 * Cada disparo del atajo deja una fila aquí. La tabla es la EVIDENCIA: si hay
 * denuncia por asalto o extorsión, la botica puede acreditar día, hora, quién
 * estaba en caja y a quién se avisó. Por eso el registro se guarda SIEMPRE,
 * aunque el correo falle (notified_email = false) — nunca al revés.
 *
 * `kind`: real | test. La prueba se dispara desde la pantalla de configuración
 * y se marca distinto para que no ensucie el conteo de alertas reales.
 *
 * No hay columna con el texto del atajo usado por sí solo: `shortcut` guarda
 * el que estaba configurado al momento del disparo, porque el admin puede
 * cambiarlo después y el registro debe reflejar lo que pasó.
 */
class CreatePanicAlertsTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('panic_alerts')) {
            return;
        }
        Schema::create('panic_alerts', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('company_id')->index();
            $table->unsignedBigInteger('user_id')->nullable();
            $table->string('user_name', 120)->nullable();
            $table->unsignedBigInteger('cash_session_id')->nullable();
            $table->string('terminal', 80)->nullable();   // caja/terminal desde donde se disparó
            $table->string('location', 180)->nullable();  // sede (dirección de la empresa)
            $table->string('kind', 10)->default('real');  // real | test
            $table->string('trigger', 30)->nullable();    // shortcut | hold | manual
            $table->string('shortcut', 60)->nullable();   // atajo vigente al disparar
            $table->string('ip', 45)->nullable();
            $table->boolean('notified_email')->default(false);
            $table->unsignedSmallInteger('notified_count')->default(0); // contactos alcanzados
            $table->text('notify_error')->nullable();     // por qué falló el correo, si falló
            $table->text('contacts_json')->nullable();    // a quién se intentó avisar (evidencia)
            $table->timestamps();

            $table->index(['company_id', 'created_at']);
        });
    }

    public function down()
    {
        Schema::dropIfExists('panic_alerts');
    }
}
