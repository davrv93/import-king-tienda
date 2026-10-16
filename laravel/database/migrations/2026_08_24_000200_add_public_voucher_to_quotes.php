<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Enlace público de pago del cotizador:
 *  - quotes.public_token: token de la URL pública (global, sin login) donde el
 *    cliente adjunta su voucher de pago (Yape/Plin/transferencia).
 *  - quotes.voucher_at: cuándo llegó el último voucher — la bandeja lo usa
 *    para alertar y priorizar la conversión a venta.
 *  - quote_vouchers: los vouchers adjuntados (imagen o PDF en base64, igual
 *    que companies.logo_data — evita depender de MinIO para archivos chicos).
 */
class AddPublicVoucherToQuotes extends Migration
{
    public function up()
    {
        Schema::table('quotes', function (Blueprint $table) {
            $table->string('public_token', 60)->nullable()->unique();
            $table->timestamp('voucher_at')->nullable();
        });

        Schema::create('quote_vouchers', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('company_id')->index();
            $table->unsignedBigInteger('quote_id')->index();
            $table->string('method', 30)->default('yape');       // yape | plin | transferencia | deposito | otro
            $table->string('operation_number', 60)->nullable();  // nº de operación del voucher
            $table->string('payer_name', 160)->nullable();
            $table->text('note')->nullable();
            $table->string('file_mime', 60);
            $table->text('file_data');                            // data-URI base64
            $table->timestamps();
        });
    }

    public function down()
    {
        Schema::dropIfExists('quote_vouchers');
        Schema::table('quotes', function (Blueprint $table) {
            $table->dropColumn(['public_token', 'voucher_at']);
        });
    }
}
