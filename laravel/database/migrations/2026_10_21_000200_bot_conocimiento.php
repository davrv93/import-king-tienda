<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Conocimiento del bot de ventas (Imports King, 21-10): lo que el dueño carga para que el bot sepa qué responder, sin tocar código.
 *
 *   bot_documentos  PDF / Word / texto con su texto extraído (el archivo original vive en el almacén S3 o local bajo conocimiento/{company_id}/).
 *   bot_fragmentos  el texto troceado (~500 caracteres con solape) para buscarlo: `tsv` (texto completo en español, generado) y
 *                   `texto_norm` (minúsculas y sin tildes, para trigramas con pg_trgm).
 *   bot_preguntas   preguntas y respuestas (FAQ) con otras formas de preguntarlo, prioridad y adjunto.
 *   bot_flujos      flujos de preguntas con opciones numeradas; `nodos` es lo PUBLICADO y `borrador` lo que se edita.
 *   bot_menu        las opciones 6 a 9 del menú que arma el dueño.
 *
 * Todo con company_id del tenant. pg_trgm es una extensión «de confianza» desde PostgreSQL 13 (la trae la imagen postgres:15-alpine
 * que usan el entorno local y producción): se intenta crear y, si no se puede, la búsqueda sigue solo con texto completo.
 * Idempotente.
 */
return new class extends Migration
{
    public function up(): void
    {
        $pg = DB::getDriverName() === 'pgsql';
        if ($pg) {
            try {
                DB::statement('CREATE EXTENSION IF NOT EXISTS pg_trgm');
            } catch (\Throwable $e) {
                // Sin permiso para crearla: el bot busca solo con texto completo (Bot\Conocimiento::trigramas() lo detecta).
            }
        }

        if (! Schema::hasTable('bot_documentos')) {
            Schema::create('bot_documentos', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->string('titulo', 160);
                $t->string('nombre_original', 200)->nullable();
                $t->string('tipo', 8);                          // pdf | docx | txt (por la FIRMA del archivo, no por la extensión)
                $t->string('ruta', 255);                        // conocimiento/{company_id}/{id}-{hash}.{ext}
                $t->string('disco', 10)->default('s3');
                $t->unsignedInteger('bytes')->default(0);
                $t->string('estado', 12)->default('procesando'); // procesando | listo | error
                $t->text('error')->nullable();                  // por qué falló, o un aviso si quedó listo con límites
                $t->text('texto')->nullable();                  // texto extraído (hasta 400 KB)
                $t->unsignedInteger('fragmentos_n')->default(0);
                $t->boolean('activo')->default(true);
                $t->string('created_by', 80)->nullable();
                $t->timestamp('procesado_at')->nullable();
                $t->timestamp('sugeridas_at')->nullable();      // última vez que se pidieron preguntas sugeridas
                $t->timestamps();

                $t->index(['company_id', 'estado'], 'bot_documentos_estado_idx');
            });
        }

        if (! Schema::hasTable('bot_fragmentos')) {
            Schema::create('bot_fragmentos', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('documento_id');
                $t->unsignedBigInteger('company_id');
                $t->unsignedInteger('orden');
                $t->text('texto');                              // ≤ 600 caracteres
                $t->text('texto_norm');                         // sin tildes ni mayúsculas
                $t->timestamp('created_at')->nullable();

                $t->foreign('documento_id')->references('id')->on('bot_documentos')->cascadeOnDelete();
                $t->index(['company_id', 'documento_id', 'orden'], 'bot_fragmentos_doc_idx');
            });
            if ($pg) {
                // El texto completo se arma sobre el texto SIN tildes: la pregunta del cliente se normaliza igual y «envío» = «envio».
                DB::statement("ALTER TABLE bot_fragmentos ADD COLUMN tsv tsvector GENERATED ALWAYS AS (to_tsvector('spanish', texto_norm)) STORED");
                DB::statement('CREATE INDEX bot_fragmentos_tsv_idx ON bot_fragmentos USING GIN (tsv)');
                try {
                    DB::statement('CREATE INDEX bot_fragmentos_trgm_idx ON bot_fragmentos USING GIN (texto_norm gin_trgm_ops)');
                } catch (\Throwable $e) {
                    // sin pg_trgm: solo el índice de texto completo
                }
            }
        }

        if (! Schema::hasTable('bot_preguntas')) {
            Schema::create('bot_preguntas', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->string('pregunta', 300);
                $t->json('variantes')->nullable();             // otras formas de preguntarlo (hasta 10)
                $t->text('respuesta');                          // texto de WhatsApp (≤ 1000), *negrita* permitida
                $t->json('adjunto')->nullable();                // una foto o video del almacén, como los pasos del guion
                $t->string('categoria', 60)->nullable();
                $t->string('prioridad', 8)->default('normal');   // normal | alta
                $t->string('estado', 10)->default('borrador');   // borrador | activa | inactiva
                $t->string('origen', 40)->default('manual');     // manual | documento:{id} | aprendizaje:{id} | csv
                $t->unsignedInteger('veces_usada')->default(0);
                $t->timestamp('ultima_vez')->nullable();
                $t->json('candidatas')->nullable();            // pregunta y variantes normalizadas (para buscar)
                $t->json('lexemas')->nullable();               // lexemas del español de cada candidata (misma posición)
                $t->string('created_by', 80)->nullable();
                $t->timestamps();

                $t->index(['company_id', 'estado'], 'bot_preguntas_estado_idx');
            });
        }

        if (! Schema::hasTable('bot_flujos')) {
            Schema::create('bot_flujos', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->string('clave', 40);
                $t->string('titulo', 80);
                $t->boolean('activo')->default(false);
                $t->json('disparadores')->nullable();         // lo PUBLICADO: [{texto, modo: exacta|contiene}], hasta 20
                $t->json('nodos')->nullable();                // lo PUBLICADO: hasta 40 nodos
                $t->string('inicio', 40)->nullable();
                $t->json('borrador')->nullable();             // lo que se edita: {titulo, disparadores, inicio, nodos}
                $t->unsignedInteger('version')->default(0);   // sube con cada publicación
                $t->timestamp('publicado_at')->nullable();
                $t->timestamps();

                $t->unique(['company_id', 'clave'], 'bot_flujos_clave_unique');
            });
        }

        if (! Schema::hasTable('bot_menu')) {
            Schema::create('bot_menu', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->unsignedTinyInteger('posicion');           // 6 a 9 (las cinco primeras opciones del menú son fijas)
                $t->string('etiqueta', 24);
                $t->string('destino_tipo', 12);                // flujo | pregunta | documento | guion | texto | asesor
                $t->unsignedBigInteger('destino_id')->nullable();
                $t->string('destino_clave', 40)->nullable();
                $t->text('texto')->nullable();                 // para destino «texto»
                $t->boolean('activo')->default(true);
                $t->timestamps();

                $t->unique(['company_id', 'posicion'], 'bot_menu_posicion_unique');
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('bot_menu');
        Schema::dropIfExists('bot_flujos');
        Schema::dropIfExists('bot_preguntas');
        Schema::dropIfExists('bot_fragmentos');
        Schema::dropIfExists('bot_documentos');
    }
};
