<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateComplianceRecordsTable extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('compliance_records')) {
            Schema::create('compliance_records', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('template_id')->nullable();
                $table->string('template_code')->nullable();
                $table->string('template_title')->nullable();
                $table->date('date')->nullable();
                $table->string('area')->nullable();
                $table->string('responsible')->nullable();
                $table->string('supervisor')->nullable();
                $table->string('status')->default('draft');
                $table->integer('score')->default(0);
                $table->json('payload')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('compliance_records');
    }
}
