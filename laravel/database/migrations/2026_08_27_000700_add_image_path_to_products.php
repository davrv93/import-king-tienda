<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Función 117 — Fotos de productos.
 *
 * Hoy el sistema NO guarda imágenes de producto: product_lots tiene
 * evidence_path (evidencia del bloqueo de lote) y products no tiene ninguna
 * columna equivalente. Se agrega UNA sola columna con la clave del objeto en
 * el almacenamiento (MinIO/disco s3, con respaldo en el disco local), igual
 * que evidence_path — nunca una URL: la URL se firma al vuelo.
 *
 * Formato de la clave: product-images/{company_id}/{product_id}/{Ymd-His}-{rand}.webp
 *
 * Guardada con hasTable/hasColumn porque la misma migración corre sobre
 * entornos con distinto historial.
 */
class AddImagePathToProducts extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('products')) return;
        if (Schema::hasColumn('products', 'image_path')) return;

        Schema::table('products', function (Blueprint $table) {
            $table->string('image_path', 255)->nullable();
        });
    }

    public function down()
    {
        if (! Schema::hasTable('products')) return;
        if (! Schema::hasColumn('products', 'image_path')) return;

        Schema::table('products', function (Blueprint $table) {
            $table->dropColumn('image_path');
        });
    }
}
