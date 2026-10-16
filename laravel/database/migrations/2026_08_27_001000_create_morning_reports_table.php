<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Instantánea del reporte matutino.
 *
 * El enlace que va por WhatsApp tiene que enseñar el resumen DEL DÍA EN QUE SE
 * MANDÓ. Si la página lo recalculara al abrirse, un enlace de ayer mostraría
 * los números de hoy bajo la fecha de ayer: el boticario compararía contra un
 * dato que ya cambió y nadie entendería por qué no cuadra.
 *
 * Por eso se guarda el HTML ya renderizado. De paso queda el histórico, que es
 * lo que permite mirar atrás sin recalcular nada.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('morning_reports')) return;

        Schema::create('morning_reports', function (Blueprint $t) {
            $t->id();
            $t->unsignedBigInteger('company_id')->index();
            // El día al que corresponde el resumen (el de su envío).
            $t->date('fecha');
            // HTML ya renderizado: la página pública solo lo vuelca.
            $t->longText('html');
            // La misma información en texto, que es lo que viaja por WhatsApp.
            $t->text('resumen')->nullable();
            // Cómo se entregó y si hubo problema, para no tener que ir al log.
            $t->boolean('enviado_whatsapp')->default(false);
            $t->string('whatsapp_destino', 20)->nullable();
            $t->string('whatsapp_error', 300)->nullable();
            $t->timestamps();

            // Un resumen por empresa y día: el comando puede reintentarse sin
            // duplicar filas.
            $t->unique(['company_id', 'fecha']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('morning_reports');
    }
};
