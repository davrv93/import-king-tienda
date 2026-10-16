<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateAppStateTable extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('app_state')) {
            Schema::create('app_state', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('user_id')->index();
                $table->string('state_key', 120);
                $table->json('state_value')->nullable();
                $table->timestamps();
                $table->unique(['user_id', 'state_key']);
                $table->foreign('user_id')->references('id')->on('users')->onDelete('cascade');
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('app_state');
    }
}
