<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class PurchaseProductionExtensions extends Migration
{
    public function up()
    {
        Schema::table('purchase_rfqs', function (Blueprint $table) {
            if (!Schema::hasColumn('purchase_rfqs', 'responded_at')) $table->timestamp('responded_at')->nullable();
            if (!Schema::hasColumn('purchase_rfqs', 'awarded_at')) $table->timestamp('awarded_at')->nullable();
            if (!Schema::hasColumn('purchase_rfqs', 'cancelled_at')) $table->timestamp('cancelled_at')->nullable();
            if (!Schema::hasColumn('purchase_rfqs', 'cancel_reason')) $table->text('cancel_reason')->nullable();
            if (!Schema::hasColumn('purchase_rfqs', 'response_notes')) $table->text('response_notes')->nullable();
        });

        Schema::table('purchase_orders', function (Blueprint $table) {
            if (!Schema::hasColumn('purchase_orders', 'approved_at')) $table->timestamp('approved_at')->nullable();
            if (!Schema::hasColumn('purchase_orders', 'approved_by')) $table->unsignedBigInteger('approved_by')->nullable();
            if (!Schema::hasColumn('purchase_orders', 'cancelled_at')) $table->timestamp('cancelled_at')->nullable();
            if (!Schema::hasColumn('purchase_orders', 'cancel_reason')) $table->text('cancel_reason')->nullable();
            if (!Schema::hasColumn('purchase_orders', 'closed_at')) $table->timestamp('closed_at')->nullable();
            if (!Schema::hasColumn('purchase_orders', 'received_total')) $table->decimal('received_total', 12, 2)->default(0);
            if (!Schema::hasColumn('purchase_orders', 'pending_total')) $table->decimal('pending_total', 12, 2)->default(0);
        });

        Schema::table('supplier_bills', function (Blueprint $table) {
            if (!Schema::hasColumn('supplier_bills', 'supplier_ruc')) $table->string('supplier_ruc')->nullable();
            if (!Schema::hasColumn('supplier_bills', 'serie')) $table->string('serie')->nullable();
            if (!Schema::hasColumn('supplier_bills', 'correlativo')) $table->string('correlativo')->nullable();
            if (!Schema::hasColumn('supplier_bills', 'issue_date')) $table->date('issue_date')->nullable();
            if (!Schema::hasColumn('supplier_bills', 'due_date')) $table->date('due_date')->nullable();
            if (!Schema::hasColumn('supplier_bills', 'currency')) $table->string('currency')->default('PEN');
            if (!Schema::hasColumn('supplier_bills', 'payment_status')) $table->string('payment_status')->default('pendiente');
            if (!Schema::hasColumn('supplier_bills', 'paid_at')) $table->timestamp('paid_at')->nullable();
        });

        if (!Schema::hasTable('purchase_audit_events')) {
            Schema::create('purchase_audit_events', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('entity_type');
                $table->unsignedBigInteger('entity_id')->nullable();
                $table->string('event');
                $table->unsignedBigInteger('user_id')->nullable();
                $table->string('user_name')->nullable();
                $table->string('ip_address')->nullable();
                $table->text('user_agent')->nullable();
                $table->json('payload_json')->nullable();
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('purchase_document_attachments')) {
            Schema::create('purchase_document_attachments', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('entity_type');
                $table->unsignedBigInteger('entity_id');
                $table->string('disk')->default('s3');
                $table->string('bucket')->nullable();
                $table->string('path');
                $table->string('original_name');
                $table->string('mime_type')->nullable();
                $table->unsignedBigInteger('size_bytes')->default(0);
                $table->unsignedBigInteger('uploaded_by')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('accounts_payable')) {
            Schema::create('accounts_payable', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('supplier_bill_id')->nullable();
                $table->unsignedBigInteger('provider_id')->nullable();
                $table->string('document')->nullable();
                $table->decimal('amount', 12, 2)->default(0);
                $table->decimal('paid_amount', 12, 2)->default(0);
                $table->string('currency')->default('PEN');
                $table->date('due_date')->nullable();
                $table->string('status')->default('pendiente');
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('accounts_payable');
        Schema::dropIfExists('purchase_document_attachments');
        Schema::dropIfExists('purchase_audit_events');
    }
}
