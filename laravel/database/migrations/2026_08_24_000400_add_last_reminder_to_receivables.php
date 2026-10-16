<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Cuándo se recordó por última vez cada documento por cobrar: alimenta la
 * notificación de cobranza («N clientes con deuda vencida y sin recordatorio
 * en 7 días») y la columna «último recordatorio» de la lista. Se estampa al
 * enviar el recordatorio (correo enviado o WhatsApp abierto).
 */
class AddLastReminderToReceivables extends Migration
{
    public function up()
    {
        Schema::table('accounts_receivable', function (Blueprint $table) {
            $table->timestamp('last_reminder_at')->nullable();
        });
    }

    public function down()
    {
        Schema::table('accounts_receivable', function (Blueprint $table) {
            $table->dropColumn('last_reminder_at');
        });
    }
}
