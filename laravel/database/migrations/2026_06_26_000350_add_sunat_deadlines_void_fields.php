<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class AddSunatDeadlinesVoidFields extends Migration
{
    public function up()
    {
        if (Schema::hasTable('sales')) {
            Schema::table('sales', function (Blueprint $table) {
                if (!Schema::hasColumn('sales', 'sunat_void_status')) $table->string('sunat_void_status', 40)->nullable()->index();
                if (!Schema::hasColumn('sales', 'sunat_void_reason')) $table->text('sunat_void_reason')->nullable();
                if (!Schema::hasColumn('sales', 'sunat_void_at')) $table->timestamp('sunat_void_at')->nullable();
                if (!Schema::hasColumn('sales', 'sunat_void_document_number')) $table->string('sunat_void_document_number', 40)->nullable();
                if (!Schema::hasColumn('sales', 'sunat_deadline_at')) $table->timestamp('sunat_deadline_at')->nullable();
            });
        }

        if (!Schema::hasTable('sunat_void_logs')) {
            Schema::create('sunat_void_logs', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('source', 50)->index();
                $table->unsignedBigInteger('document_id')->index();
                $table->string('document_number', 40)->nullable();
                $table->string('method', 40)->nullable();
                $table->string('status', 40)->nullable()->index();
                $table->string('void_document_number', 40)->nullable();
                $table->text('reason')->nullable();
                $table->json('payload_json')->nullable();
                $table->json('response_json')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('sunat_void_logs');
        if (Schema::hasTable('sales')) {
            Schema::table('sales', function (Blueprint $table) {
                foreach (['sunat_void_status','sunat_void_reason','sunat_void_at','sunat_void_document_number','sunat_deadline_at'] as $col) {
                    if (Schema::hasColumn('sales', $col)) $table->dropColumn($col);
                }
            });
        }
    }
}
