<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Sucursales (branches) + columnas de GRE para traspasos entre establecimientos.
 *
 * branches: tabla de sucursales dentro de una empresa (multi-sucursal).
 * sale_deliveries_advanced: se agregan company_branch_origin y company_branch_dest
 * para rastrear de qué sucursal sale y a cuál llega una guía de remisión.
 */
class CreateBranchesTable extends Migration
{
    public function up()
    {
        // ── Tabla branches ──────────────────────────────────────────────────
        if (! Schema::hasTable('branches')) {
            Schema::create('branches', function (Blueprint $t) {
                $t->id();
                $t->foreignId('company_id')->constrained('companies')->cascadeOnDelete();
                $t->string('code', 10);
                $t->string('name', 120);
                $t->text('address')->nullable();
                $t->string('ubigeo', 6)->nullable();
                $t->string('phone', 20)->nullable();
                $t->boolean('is_active')->default(true);
                $t->boolean('is_default')->default(false);
                $t->string('sunat_establecimiento', 3)->nullable();
                $t->json('config_json')->nullable();
                $t->timestamps();

                $t->unique(['company_id', 'code']);
                $t->index('company_id');
            });
        }

        // ── Columnas GRE en sale_deliveries_advanced ────────────────────────
        if (Schema::hasTable('sale_deliveries_advanced')) {
            if (! Schema::hasColumn('sale_deliveries_advanced', 'company_branch_origin')) {
                Schema::table('sale_deliveries_advanced', function (Blueprint $t) {
                    $t->string('company_branch_origin', 3)->nullable()->after('company_ruc');
                    $t->string('company_branch_dest', 3)->nullable()->after('company_branch_origin');
                });
            }
            try {
                Schema::table('sale_deliveries_advanced', function (Blueprint $t) {
                    $t->index('company_branch_origin', 'idx_deliveries_branch_origin');
                    $t->index('company_branch_dest', 'idx_deliveries_branch_dest');
                });
            } catch (\Throwable $e) {
                // Ya existían: nada que hacer.
            }
        }

        // ── Columna branch_id en sales (retrocompat) ────────────────────────
        if (Schema::hasTable('sales') && ! Schema::hasColumn('sales', 'branch_id')) {
            Schema::table('sales', function (Blueprint $t) {
                $t->foreignId('branch_id')->nullable()->after('company_id')->constrained('branches')->nullOnDelete();
            });
        }

        // ── Columna branch_id en cash_sessions ──────────────────────────────
        if (Schema::hasTable('cash_sessions') && ! Schema::hasColumn('cash_sessions', 'branch_id')) {
            Schema::table('cash_sessions', function (Blueprint $t) {
                $t->foreignId('branch_id')->nullable()->after('terminal_code')->constrained('branches')->nullOnDelete();
            });
        }

        // ── Columna branch_ids en users (JSONB de sucursales asignadas) ─────
        if (Schema::hasTable('users') && ! Schema::hasColumn('users', 'branch_ids')) {
            Schema::table('users', function (Blueprint $t) {
                $t->json('branch_ids')->nullable()->after('company_id');
            });
        }
    }

    public function down()
    {
        if (Schema::hasTable('users') && Schema::hasColumn('users', 'branch_ids')) {
            Schema::table('users', function (Blueprint $t) {
                $t->dropColumn('branch_ids');
            });
        }
        if (Schema::hasTable('cash_sessions') && Schema::hasColumn('cash_sessions', 'branch_id')) {
            Schema::table('cash_sessions', function (Blueprint $t) {
                $t->dropForeign(['branch_id']);
                $t->dropColumn('branch_id');
            });
        }
        if (Schema::hasTable('sales') && Schema::hasColumn('sales', 'branch_id')) {
            Schema::table('sales', function (Blueprint $t) {
                $t->dropForeign(['branch_id']);
                $t->dropColumn('branch_id');
            });
        }
        if (Schema::hasTable('sale_deliveries_advanced')) {
            if (Schema::hasColumn('sale_deliveries_advanced', 'company_branch_origin')) {
                Schema::table('sale_deliveries_advanced', function (Blueprint $t) {
                    $t->dropIndex('idx_deliveries_branch_origin');
                    $t->dropIndex('idx_deliveries_branch_dest');
                    $t->dropColumn(['company_branch_origin', 'company_branch_dest']);
                });
            }
        }
        Schema::dropIfExists('branches');
    }
}
