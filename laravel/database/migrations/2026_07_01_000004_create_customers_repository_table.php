<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class CreateCustomersRepositoryTable extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('customers')) {
            Schema::create('customers', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('company_id')->nullable();
                $table->string('document_type', 12)->nullable();
                $table->string('customer_document')->nullable();
                $table->string('customer_name');
                $table->string('email')->nullable();
                $table->string('phone')->nullable();
                $table->string('address')->nullable();
                $table->text('notes')->nullable();
                $table->string('source')->default('pos');
                $table->string('status')->default('activo');
                $table->unsignedBigInteger('last_sale_id')->nullable();
                $table->timestamp('last_sale_at')->nullable();
                $table->integer('sales_count')->default(0);
                $table->decimal('total_spent', 12, 2)->default(0);
                $table->timestamps();

                $table->index(['company_id', 'customer_name'], 'idx_customers_company_name');
                $table->index(['company_id', 'customer_document'], 'idx_customers_company_document');
                $table->index(['company_id', 'status'], 'idx_customers_company_status');

                if (Schema::hasTable('companies')) {
                    $table->foreign('company_id')->references('id')->on('companies')->onDelete('cascade');
                }
            });
        }

        if (Schema::hasTable('sales') && ! Schema::hasColumn('sales', 'customer_id')) {
            Schema::table('sales', function (Blueprint $table) {
                $table->unsignedBigInteger('customer_id')->nullable()->after('user_id');
            });
        }

        // NOTA: en Postgres, dentro de una migración transaccional, una
        // excepción capturada con try/catch deja la transacción "abortada":
        // cualquier consulta posterior en la misma migración también falla,
        // aunque el catch la haya "silenciado". Por eso aquí se verifica la
        // existencia real del constraint antes de intentar crearlo, en vez
        // de confiar en try/catch.
        if (Schema::hasTable('sales') && Schema::hasTable('customers') && ! $this->foreignKeyExists('sales', 'sales_customer_id_foreign')) {
            Schema::table('sales', function (Blueprint $table) {
                $table->foreign('customer_id')->references('id')->on('customers')->nullOnDelete();
            });
        }

        if (Schema::hasTable('customers') && Schema::hasTable('sales')) {
            Schema::table('customers', function (Blueprint $table) {
                if (! Schema::hasColumn('customers', 'last_sale_id')) {
                    $table->unsignedBigInteger('last_sale_id')->nullable();
                }
            });

            if (! $this->foreignKeyExists('customers', 'customers_last_sale_id_foreign')) {
                Schema::table('customers', function (Blueprint $table) {
                    $table->foreign('last_sale_id')->references('id')->on('sales')->nullOnDelete();
                });
            }
        }

        $this->backfillCustomersFromSales();
    }

    public function down()
    {
        if (Schema::hasTable('customers') && $this->foreignKeyExists('customers', 'customers_last_sale_id_foreign')) {
            Schema::table('customers', function (Blueprint $table) {
                $table->dropForeign(['last_sale_id']);
            });
        }

        if (Schema::hasTable('sales') && Schema::hasColumn('sales', 'customer_id')) {
            if ($this->foreignKeyExists('sales', 'sales_customer_id_foreign')) {
                Schema::table('sales', function (Blueprint $table) {
                    $table->dropForeign(['customer_id']);
                });
            }
            Schema::table('sales', function (Blueprint $table) {
                $table->dropColumn('customer_id');
            });
        }

        Schema::dropIfExists('customers');
    }

    /**
     * Verifica si un constraint (FK, unique, etc.) ya existe, en vez de
     * confiar en try/catch: en Postgres una excepción capturada deja la
     * transacción de la migración "abortada" y revienta la siguiente
     * consulta aunque el catch la haya silenciado.
     */
    private function foreignKeyExists(string $table, string $constraintName): bool
    {
        $row = DB::selectOne(
            "SELECT 1 FROM information_schema.table_constraints
             WHERE table_name = ? AND constraint_name = ? LIMIT 1",
            [$table, $constraintName]
        );
        return (bool) $row;
    }

    private function backfillCustomersFromSales(): void
    {
        if (! Schema::hasTable('sales') || ! Schema::hasTable('customers')) {
            return;
        }

        $hasCompany = Schema::hasColumn('sales', 'company_id');
        $rowsQuery = DB::table('sales')
            ->select([
                'customer_name',
                'customer_document',
                'total',
                'created_at',
                DB::raw($hasCompany ? 'company_id' : 'NULL as company_id'),
                DB::raw('id as sale_id'),
            ])
            ->whereNotNull('customer_name');

        if ($hasCompany) {
            $rowsQuery->orderBy('company_id')->orderBy('customer_name');
        } else {
            $rowsQuery->orderBy('customer_name');
        }

        $rows = $rowsQuery->get();
        $genericNames = [
            'cliente',
            'cliente varios',
            'cliente mostrador',
            'consumidor final',
            'mostrador',
        ];
        $grouped = [];

        foreach ($rows as $row) {
            $name = trim((string) ($row->customer_name ?? ''));
            $document = preg_replace('/\D+/', '', (string) ($row->customer_document ?? ''));
            $companyId = $hasCompany ? (int) ($row->company_id ?? 0) : null;
            $normalizedName = mb_strtolower($name);

            if ($name === '' || in_array($normalizedName, $genericNames, true)) {
                continue;
            }

            $key = implode('|', [
                $companyId ?: 'global',
                $document !== '' ? $document : 'name:' . mb_strtolower($name),
            ]);

            if (! isset($grouped[$key])) {
                $grouped[$key] = [
                    'company_id' => $companyId ?: null,
                    'document_type' => $this->inferDocumentType($document),
                    'customer_document' => $document !== '' ? $document : null,
                    'customer_name' => $name,
                    'source' => 'legacy_sales',
                    'status' => 'activo',
                    'sales_count' => 0,
                    'total_spent' => 0,
                    'last_sale_id' => null,
                    'last_sale_at' => null,
                    'created_at' => now(),
                    'updated_at' => now(),
                ];
            }

            $grouped[$key]['sales_count'] += 1;
            $grouped[$key]['total_spent'] += (float) ($row->total ?? 0);

            if (
                ! $grouped[$key]['last_sale_at']
                || strtotime((string) $row->created_at) > strtotime((string) $grouped[$key]['last_sale_at'])
            ) {
                $grouped[$key]['last_sale_at'] = $row->created_at;
                $grouped[$key]['last_sale_id'] = $row->sale_id;
            }
        }

        foreach ($grouped as $group) {
            $match = [
                'customer_name' => $group['customer_name'],
            ];
            if (! empty($group['company_id'])) {
                $match['company_id'] = $group['company_id'];
            }
            if (! empty($group['customer_document'])) {
                $match['customer_document'] = $group['customer_document'];
            }

            DB::table('customers')->updateOrInsert($match, $group);

            $customer = DB::table('customers')->where($match)->first();
            if (! $customer) {
                continue;
            }

            DB::table('sales')
                ->where(function ($q) use ($group) {
                    $q->where('customer_name', $group['customer_name']);
                    if (! empty($group['customer_document'])) {
                        $q->where('customer_document', $group['customer_document']);
                    }
                    if (! empty($group['company_id'])) {
                        $q->where('company_id', $group['company_id']);
                    }
                })
                ->update(['customer_id' => $customer->id]);
        }
    }

    private function inferDocumentType(?string $document): ?string
    {
        $digits = preg_replace('/\D+/', '', (string) $document);
        if (strlen($digits) === 11) {
            return 'ruc';
        }
        if (strlen($digits) >= 8) {
            return 'dni';
        }
        if ($digits !== '') {
            return 'doc';
        }
        return null;
    }
}
