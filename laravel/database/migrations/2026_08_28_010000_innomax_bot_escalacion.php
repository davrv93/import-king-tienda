<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Traspaso a una persona: pausar el bot y devolverle el turno.
 *
 * Sin estas columnas el bot sigue contestando mientras un técnico atiende la
 * misma conversación, que es justo lo que hace quedar mal al traspaso: el
 * cliente recibe la respuesta del humano y, un segundo después, el menú
 * automático encima.
 *
 * `pausado_hasta` NO es un adorno. Una pausa sin caducidad deja la conversación
 * muda para siempre si el técnico no la devuelve —y no la va a devolver, porque
 * nadie se acuerda—; el cliente escribe al vacío y nadie se entera.
 */
return new class extends Migration
{
    private const T = 'innomax_bot_sesiones';

    public function up(): void
    {
        if (! Schema::hasTable(self::T)) return;   // la tabla la crea su propia migración

        Schema::table(self::T, function (Blueprint $t) {
            if (! Schema::hasColumn(self::T, 'escalada_at')) {
                $t->timestamp('escalada_at')->nullable()->index();
            }
            if (! Schema::hasColumn(self::T, 'escalada_motivo')) {
                // Por qué se escaló: 'palabras', 'contexto' o 'modelo'. Sirve
                // para medir qué capa aporta de verdad antes de pagar por una.
                $t->string('escalada_motivo', 20)->nullable();
            }
            if (! Schema::hasColumn(self::T, 'atendido_por')) {
                $t->string('atendido_por', 120)->nullable();
            }
            if (! Schema::hasColumn(self::T, 'pausado_hasta')) {
                $t->timestamp('pausado_hasta')->nullable()->index();
            }
        });
    }

    public function down(): void
    {
        if (! Schema::hasTable(self::T)) return;

        Schema::table(self::T, function (Blueprint $t) {
            foreach (['escalada_at', 'escalada_motivo', 'atendido_por', 'pausado_hasta'] as $c) {
                if (Schema::hasColumn(self::T, $c)) $t->dropColumn($c);
            }
        });
    }
};
