<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * PJG Farma v63 — Configuración de ticketeras por empresa
 *
 * Guarda en PostgreSQL la configuración de cada ticketera para que
 * sea persistente entre sesiones y entre dispositivos del mismo turno.
 */
class CreatePrinterConfigsTable extends Migration {
    public function up(): void
    {
        if (!Schema::hasTable('printer_configs')) {
            Schema::create('printer_configs', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('user_id')->nullable()->index();
                $table->string('company_ruc', 11)->nullable()->index();
                $table->string('terminal_code', 50)->nullable();
                // Método: 'browser' | 'serial' | 'server'
                $table->string('printer_method', 20)->default('browser');
                // Web Serial
                $table->integer('baud_rate')->default(9600);
                // Servidor local
                $table->string('server_url', 255)->nullable();
                // Papel
                $table->smallInteger('ancho_mm')->default(80);
                $table->string('fuente_ticket', 30)->default('monospace');
                $table->smallInteger('copias')->default(1);
                $table->boolean('auto_print')->default(true);
                // Pie de ticket
                $table->string('pie_linea1', 100)->nullable();
                $table->string('pie_linea2', 100)->nullable();
                $table->string('pie_linea3', 100)->nullable();
                // Estado
                $table->boolean('activo')->default(true);
                $table->timestamps();
            });
        }

        // Tabla de log de impresiones (trazabilidad DIGEMID)
        if (!Schema::hasTable('print_jobs')) {
            Schema::create('print_jobs', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('sale_id')->nullable()->index();
                $table->string('document_number', 20)->nullable();
                $table->string('document_type', 20)->nullable();
                $table->string('printer_method', 20)->nullable();
                $table->string('status', 20)->default('pending'); // pending | sent | error
                $table->text('error_message')->nullable();
                $table->unsignedBigInteger('user_id')->nullable();
                $table->string('terminal_code', 50)->nullable();
                $table->timestamps();
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('print_jobs');
        Schema::dropIfExists('printer_configs');
    }
}

