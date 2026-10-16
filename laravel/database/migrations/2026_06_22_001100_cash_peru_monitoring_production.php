<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CashPeruMonitoringProduction extends Migration
{
    public function up()
    {
        Schema::table('cash_sessions', function (Blueprint $table) {
            if (!Schema::hasColumn('cash_sessions', 'terminal_code')) $table->string('terminal_code')->nullable()->after('code');
            if (!Schema::hasColumn('cash_sessions', 'store_code')) $table->string('store_code')->nullable()->after('terminal_code');
            if (!Schema::hasColumn('cash_sessions', 'currency')) $table->string('currency', 3)->default('PEN')->after('shift');
            if (!Schema::hasColumn('cash_sessions', 'expected_yape')) $table->decimal('expected_yape', 12, 2)->default(0)->after('expected_cash');
            if (!Schema::hasColumn('cash_sessions', 'expected_plin')) $table->decimal('expected_plin', 12, 2)->default(0)->after('expected_yape');
            if (!Schema::hasColumn('cash_sessions', 'expected_card')) $table->decimal('expected_card', 12, 2)->default(0)->after('expected_plin');
            if (!Schema::hasColumn('cash_sessions', 'expected_transfer')) $table->decimal('expected_transfer', 12, 2)->default(0)->after('expected_card');
            if (!Schema::hasColumn('cash_sessions', 'counted_transfer')) $table->decimal('counted_transfer', 12, 2)->nullable()->after('counted_card');
            if (!Schema::hasColumn('cash_sessions', 'denominations_json')) $table->text('denominations_json')->nullable()->after('counted_transfer');
            if (!Schema::hasColumn('cash_sessions', 'closure_json')) $table->text('closure_json')->nullable()->after('denominations_json');
            if (!Schema::hasColumn('cash_sessions', 'opened_by_name')) $table->string('opened_by_name')->nullable()->after('user_id');
            if (!Schema::hasColumn('cash_sessions', 'closed_by')) $table->unsignedBigInteger('closed_by')->nullable()->after('closed_at');
            if (!Schema::hasColumn('cash_sessions', 'closed_by_name')) $table->string('closed_by_name')->nullable()->after('closed_by');
            if (!Schema::hasColumn('cash_sessions', 'approval_status')) $table->string('approval_status')->default('none')->after('status');
            if (!Schema::hasColumn('cash_sessions', 'approved_by')) $table->unsignedBigInteger('approved_by')->nullable()->after('approval_status');
            if (!Schema::hasColumn('cash_sessions', 'approved_at')) $table->timestamp('approved_at')->nullable()->after('approved_by');
            if (!Schema::hasColumn('cash_sessions', 'ip_address')) $table->string('ip_address')->nullable()->after('notes');
            if (!Schema::hasColumn('cash_sessions', 'user_agent')) $table->string('user_agent', 500)->nullable()->after('ip_address');
        });

        if (!Schema::hasTable('cash_movements')) {
            Schema::create('cash_movements', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('cash_session_id');
                $table->string('code')->unique();
                $table->string('type'); // ingreso, retiro, gasto, deposito_banco, ajuste
                $table->string('method')->default('efectivo');
                $table->decimal('amount', 12, 2);
                $table->string('reason')->nullable();
                $table->string('reference')->nullable();
                $table->unsignedBigInteger('user_id')->nullable();
                $table->string('user_name')->nullable();
                $table->string('approval_status')->default('none');
                $table->unsignedBigInteger('approved_by')->nullable();
                $table->timestamp('approved_at')->nullable();
                $table->text('payload_json')->nullable();
                $table->timestamps();
                $table->foreign('cash_session_id')->references('id')->on('cash_sessions')->onDelete('cascade');
            });
        }

        if (!Schema::hasTable('cash_reconciliations')) {
            Schema::create('cash_reconciliations', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('cash_session_id');
                $table->string('method');
                $table->decimal('expected_amount', 12, 2)->default(0);
                $table->decimal('counted_amount', 12, 2)->default(0);
                $table->decimal('difference', 12, 2)->default(0);
                $table->integer('transaction_count')->default(0);
                $table->text('references_json')->nullable();
                $table->timestamps();
                $table->foreign('cash_session_id')->references('id')->on('cash_sessions')->onDelete('cascade');
            });
        }

        if (!Schema::hasTable('cash_audit_events')) {
            Schema::create('cash_audit_events', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('entity_type')->default('cash_session');
                $table->unsignedBigInteger('entity_id')->nullable();
                $table->string('event');
                $table->unsignedBigInteger('user_id')->nullable();
                $table->string('user_name')->nullable();
                $table->string('ip_address')->nullable();
                $table->string('user_agent', 500)->nullable();
                $table->text('payload_json')->nullable();
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('cash_attachments')) {
            Schema::create('cash_attachments', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('cash_session_id')->nullable();
                $table->unsignedBigInteger('cash_movement_id')->nullable();
                $table->string('disk')->default('s3');
                $table->string('bucket')->nullable();
                $table->string('path');
                $table->string('original_name');
                $table->string('mime_type')->nullable();
                $table->unsignedBigInteger('size_bytes')->nullable();
                $table->unsignedBigInteger('uploaded_by')->nullable();
                $table->string('notes')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('cash_attachments');
        Schema::dropIfExists('cash_audit_events');
        Schema::dropIfExists('cash_reconciliations');
        Schema::dropIfExists('cash_movements');
    }
}
