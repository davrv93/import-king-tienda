<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class CreateSaleCreditNotesTables extends Migration {
    public function up(): void
    {
        if (!Schema::hasTable('sale_credit_notes')) {
            Schema::create('sale_credit_notes', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('origin_type', 30)->index(); // pos_sale | advanced_invoice
                $table->unsignedBigInteger('sale_id')->nullable()->index();
                $table->unsignedBigInteger('sale_invoice_id')->nullable()->index();
                $table->unsignedBigInteger('sale_order_id')->nullable()->index();
                $table->unsignedBigInteger('document_series_id')->nullable()->index();
                $table->string('code', 30)->unique();
                $table->string('document_type', 30)->default('nota_credito');
                $table->string('series', 4)->nullable()->index();
                $table->unsignedInteger('correlative')->nullable()->index();
                $table->string('company_ruc', 11)->nullable()->index();
                $table->string('terminal_code', 50)->nullable()->index();
                $table->string('reason_code', 5)->default('07')->index();
                $table->text('reason')->nullable();
                $table->string('operation_type', 20)->default('total'); // total | parcial
                $table->boolean('affects_stock')->default(true);
                $table->string('customer_name')->nullable();
                $table->string('customer_document')->nullable();
                $table->string('reference_document_number', 30)->nullable()->index();
                $table->string('reference_document_type', 30)->nullable();
                $table->date('reference_document_date')->nullable();
                $table->decimal('base', 12, 2)->default(0);
                $table->decimal('igv', 12, 2)->default(0);
                $table->decimal('total', 12, 2)->default(0);
                $table->string('refund_method', 30)->nullable();
                $table->decimal('refund_amount', 12, 2)->default(0);
                $table->string('refund_status', 30)->default('pendiente');
                $table->string('status', 30)->default('emitida')->index();
                $table->string('sunat_status', 30)->default('pendiente_envio')->index();
                $table->string('cdr')->nullable();
                $table->json('cdr_json')->nullable();
                $table->string('greenter_mode')->default('dry_run');
                $table->timestamp('sunat_sent_at')->nullable();
                $table->timestamp('voided_at')->nullable();
                $table->text('void_reason')->nullable();
                $table->unsignedBigInteger('issued_by')->nullable();
                $table->text('notes')->nullable();
                $table->timestamps();
            });
        }

        if (!Schema::hasTable('sale_credit_note_items')) {
            Schema::create('sale_credit_note_items', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('credit_note_id')->index();
                $table->unsignedBigInteger('sale_item_id')->nullable()->index();
                $table->unsignedBigInteger('sale_order_item_id')->nullable()->index();
                $table->unsignedBigInteger('product_id')->nullable()->index();
                $table->unsignedBigInteger('product_lot_id')->nullable()->index();
                $table->string('product_name')->nullable();
                $table->string('lot')->nullable();
                $table->string('sanitary_registry')->nullable();
                $table->decimal('qty', 12, 2)->default(0);
                $table->decimal('unit_price', 12, 2)->default(0);
                $table->decimal('base', 12, 2)->default(0);
                $table->decimal('igv', 12, 2)->default(0);
                $table->decimal('total', 12, 2)->default(0);
                $table->timestamps();
                $table->foreign('credit_note_id')->references('id')->on('sale_credit_notes')->onDelete('cascade');
            });
        }

        if (Schema::hasTable('sales')) {
            Schema::table('sales', function (Blueprint $table) {
                if (!Schema::hasColumn('sales', 'credit_note_total')) $table->decimal('credit_note_total', 12, 2)->default(0);
                if (!Schema::hasColumn('sales', 'last_credit_note_code')) $table->string('last_credit_note_code', 30)->nullable();
            });
        }

        if (Schema::hasTable('sale_invoices_advanced')) {
            Schema::table('sale_invoices_advanced', function (Blueprint $table) {
                if (!Schema::hasColumn('sale_invoices_advanced', 'credit_note_total')) $table->decimal('credit_note_total', 12, 2)->default(0);
            });
        }

        $this->seedCreditNoteSeries();
    }

    private function seedCreditNoteSeries(): void
    {
        if (!Schema::hasTable('document_series')) return;
        $now = now();
        foreach ([
            ['series' => 'BC01', 'description' => 'Nota de crédito para boleta electrónica'],
            ['series' => 'FC01', 'description' => 'Nota de crédito para factura electrónica'],
        ] as $row) {
            $exists = DB::table('document_series')
                ->whereNull('company_ruc')
                ->whereNull('terminal_code')
                ->where('document_type', 'nota_credito')
                ->where('series', $row['series'])
                ->exists();
            if (!$exists) {
                DB::table('document_series')->insert([
                    'company_ruc' => null,
                    'company_name' => null,
                    'terminal_code' => null,
                    'document_type' => 'nota_credito',
                    'sunat_code' => '07',
                    'series' => $row['series'],
                    'next_number' => 1,
                    'padding' => 6,
                    'is_default' => $row['series'] === 'BC01',
                    'active' => true,
                    'description' => $row['description'],
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);
            }
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('sale_credit_note_items');
        Schema::dropIfExists('sale_credit_notes');
    }
}

