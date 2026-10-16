<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Clasificación IA de productos de «Perfiles de compra» (customers-repurchase).
 *
 * Antes vivía solo en la caché (pp:clasif:{cid}:{md5}, 30 días): si Redis se
 * vaciaba, la siguiente reconstrucción volvía a llamar a Gemini DENTRO de la
 * petición del POS. Ahora la escribe el comando nocturno
 * `perfiles:clasificar-productos` y la leen el build() de PHP (y, cuando se
 * porte, el pod Go: es el único sitio que leen los dos runtimes).
 *
 * Una fila por empresa y NOMBRE de producto (md5, igual que la caché de
 * antes): la clasificación depende del nombre que ve la IA, no del id.
 * Idempotente: si la tabla ya existe no hace nada.
 */
class CreatePerfilesCompraClasificacionTable extends Migration
{
    public function up()
    {
        if (Schema::hasTable('perfiles_compra_clasificacion')) return;
        Schema::create('perfiles_compra_clasificacion', function (Blueprint $t) {
            $t->id();
            $t->unsignedBigInteger('company_id');
            $t->char('clave', 32);                      // md5 del nombre del producto
            $t->string('nombre', 255);                  // para leerla a mano
            $t->string('tipo', 20);                     // cronico | recurrente | agudo | ocasional | desconocido
            $t->string('condicion', 60)->nullable();
            $t->integer('ciclo_dias')->nullable();
            $t->string('mensaje', 200)->nullable();
            $t->string('fuente', 20)->default('ia');
            $t->timestamps();
            $t->unique(['company_id', 'clave']);
        });
    }

    public function down()
    {
        Schema::dropIfExists('perfiles_compra_clasificacion');
    }
}
