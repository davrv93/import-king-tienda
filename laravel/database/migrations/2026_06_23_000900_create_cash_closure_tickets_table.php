<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateCashClosureTicketsTable extends Migration
{
    public function up()
    {
        if (!Schema::hasTable('cash_closure_tickets')) {
            Schema::create('cash_closure_tickets', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('cash_session_id');
                $table->string('ticket_number')->unique();
                $table->string('payload_hash', 64)->index();
                $table->string('status')->default('generated');
                $table->text('payload_json');
                $table->longText('ticket_html');
                $table->unsignedBigInteger('generated_by')->nullable();
                $table->string('generated_by_name')->nullable();
                $table->timestamp('generated_at')->nullable();
                $table->timestamps();
                $table->unique('cash_session_id');
                $table->foreign('cash_session_id')->references('id')->on('cash_sessions')->onDelete('cascade');
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('cash_closure_tickets');
    }
}
