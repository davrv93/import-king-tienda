<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Columnas que le faltaban a la operación de INNOMAX para poder CERRAR una
 * visita de mantenimiento (2026_08_28_002000 solo dejó el esqueleto de lectura).
 *
 * POR QUÉ `notas` APARTE DE `descripcion`
 * ---------------------------------------
 * `descripcion` es lo que se PROMETIÓ al programar la visita ("revisión
 * semestral del CCTV"); `notas` es lo que el técnico ENCONTRÓ al ejecutarla
 * ("dos cámaras del sótano con el lente empañado, se reemplazó el domo 4").
 * Son cosas distintas y con una sola columna la segunda pisa a la primera: al
 * cerrar el mantenimiento se perdería el compromiso original y con él la única
 * forma de contrastar si se hizo lo que se había ofrecido. Va en `text` y no en
 * string(255) porque el informe de campo se escribe en párrafos.
 *
 * POR QUÉ TRES COLUMNAS MÁS PARA EL INFORME
 * -----------------------------------------
 * `informe_ruta` guarda la ruta dentro del almacenamiento, pero por sí sola no
 * basta para volver a servir el fichero:
 *   · `informe_disk`   — el disco real donde acabó. La subida intenta s3
 *                        (MinIO) y cae a `local` si no responde; sin registrar
 *                        cuál de los dos ganó, la descarga tiene que adivinar y
 *                        el 50% de los informes daría "no encontrado".
 *   · `informe_nombre` — el nombre con el que lo subió el técnico. La ruta
 *                        guardada es un hash generado por Laravel, así que sin
 *                        esto el cliente se descarga "9f3a…c1.pdf".
 *   · `informe_mime`   — para servirlo con su Content-Type; sin él el navegador
 *                        se descarga el PDF como binario opaco.
 *
 * Todas las guardas son hasTable/hasColumn: esta migración se reejecuta sobre
 * instancias que ya tienen las tablas creadas (prod, boticalima2) y sobre otras
 * donde el módulo INNOMAX no existe en absoluto, y en ninguna de las dos puede
 * reventar.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('innomax_mantenimientos')) return;

        Schema::table('innomax_mantenimientos', function (Blueprint $t) {
            if (! Schema::hasColumn('innomax_mantenimientos', 'notas')) {
                $t->text('notas')->nullable();
            }
            if (! Schema::hasColumn('innomax_mantenimientos', 'informe_disk')) {
                $t->string('informe_disk', 20)->nullable();
            }
            if (! Schema::hasColumn('innomax_mantenimientos', 'informe_nombre')) {
                $t->string('informe_nombre', 255)->nullable();
            }
            if (! Schema::hasColumn('innomax_mantenimientos', 'informe_mime')) {
                $t->string('informe_mime', 120)->nullable();
            }
        });
    }

    public function down(): void
    {
        if (! Schema::hasTable('innomax_mantenimientos')) return;

        // Se quitan de una sola pasada y solo las que existan: un dropColumn de
        // una columna ausente aborta la transacción entera y deja la migración a
        // medias.
        $columnas = array_values(array_filter(
            ['notas', 'informe_disk', 'informe_nombre', 'informe_mime'],
            fn ($c) => Schema::hasColumn('innomax_mantenimientos', $c)
        ));

        if ($columnas) {
            Schema::table('innomax_mantenimientos', function (Blueprint $t) use ($columnas) {
                $t->dropColumn($columnas);
            });
        }
    }
};
