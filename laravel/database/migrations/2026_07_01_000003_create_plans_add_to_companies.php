<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    public function up(): void
    {
        // ── Tabla plans ────────────────────────────────────────────────────────
        if (! Schema::hasTable('plans')) {
            Schema::create('plans', function (Blueprint $table) {
                $table->string('id')->primary();          // 'emprendedor', 'ejecutivo', 'corporativo'
                $table->string('name');
                $table->decimal('price', 8, 2);
                $table->integer('max_users');
                $table->integer('max_invoices_month')->nullable(); // null = ilimitado
                $table->jsonb('features');                // array de strings
                $table->string('color', 7)->default('#0f6e56');
                $table->string('badge', 4)->default('🌱');
                $table->boolean('is_active')->default(true);
                $table->integer('sort_order')->default(0);
                $table->timestamps();
            });

            // Insertar los 3 planes del Excel
            $now = now();
            DB::table('plans')->insert([
                [
                    'id'                  => 'emprendedor',
                    'name'                => 'Plan Emprendedor',
                    'price'               => 99.00,
                    'max_users'           => 3,
                    'max_invoices_month'  => 300,
                    'features'            => json_encode([
                        'sunat','notas_credito_debito','cotizacion','presentacion_unidades',
                        'alertas_caducidad','alerta_receta','reportes_gestion',
                        'fidelizacion_descuentos','digemid_registro','multi_lotes',
                        'asistente_ia','alertas_digemid','registro_clientes',
                        'capacitacion_presencial',
                    ]),
                    'color'       => '#0f6e56',
                    'badge'       => '🌱',
                    'is_active'   => true,
                    'sort_order'  => 1,
                    'created_at'  => $now,
                    'updated_at'  => $now,
                ],
                [
                    'id'                  => 'ejecutivo',
                    'name'                => 'Plan Ejecutivo',
                    'price'               => 149.00,
                    'max_users'           => 6,
                    'max_invoices_month'  => null,
                    'features'            => json_encode([
                        'sunat','notas_credito_debito','cotizacion','presentacion_unidades',
                        'observatorio_precios','alertas_caducidad','alerta_receta',
                        'reportes_gestion','fidelizacion_descuentos','digemid_registro',
                        'multi_lotes','asistente_ia','alertas_digemid','registro_clientes',
                        'capacitacion_presencial','recargas_yape','transferencias_locales',
                        'guia_remision','cuentas_pagar','invoices_unlimited','users_6',
                    ]),
                    'color'       => '#185fa5',
                    'badge'       => '⚡',
                    'is_active'   => true,
                    'sort_order'  => 2,
                    'created_at'  => $now,
                    'updated_at'  => $now,
                ],
                [
                    'id'                  => 'corporativo',
                    'name'                => 'Plan Corporativo',
                    'price'               => 199.00,
                    'max_users'           => 12,
                    'max_invoices_month'  => null,
                    'features'            => json_encode([
                        'sunat','notas_credito_debito','cotizacion','presentacion_unidades',
                        'observatorio_precios','alertas_caducidad','alerta_receta',
                        'reportes_gestion','fidelizacion_descuentos','digemid_registro',
                        'multi_lotes','asistente_ia','alertas_digemid','registro_clientes',
                        'capacitacion_presencial','recargas_yape','transferencias_locales',
                        'guia_remision','cuentas_pagar','cuentas_cobrar',
                        'invoices_unlimited','users_6','users_12',
                    ]),
                    'color'       => '#7c3aed',
                    'badge'       => '🏆',
                    'is_active'   => true,
                    'sort_order'  => 3,
                    'created_at'  => $now,
                    'updated_at'  => $now,
                ],
            ]);
        }

        // ── Agregar plan_id a companies ─────────────────────────────────────────
        if (Schema::hasTable('companies') && ! Schema::hasColumn('companies', 'plan_id')) {
            Schema::table('companies', function (Blueprint $table) {
                $table->string('plan_id')->default('emprendedor')->after('is_active');
                $table->foreign('plan_id')->references('id')->on('plans');
                $table->date('plan_starts_at')->nullable()->after('plan_id');
                $table->date('plan_expires_at')->nullable()->after('plan_starts_at');
            });

            // La empresa PJG principal tiene plan corporativo
            DB::table('companies')->where('slug', 'pjg')->update([
                'plan_id'       => 'corporativo',
                'plan_starts_at' => now()->toDateString(),
            ]);
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('companies') && Schema::hasColumn('companies', 'plan_id')) {
            $fkExists = (bool) DB::selectOne(
                "SELECT 1 FROM information_schema.table_constraints
                 WHERE table_name = 'companies' AND constraint_name = 'companies_plan_id_foreign' LIMIT 1"
            );
            if ($fkExists) {
                Schema::table('companies', function (Blueprint $table) {
                    $table->dropForeign(['plan_id']);
                });
            }
            Schema::table('companies', function (Blueprint $table) {
                $table->dropColumn(['plan_id', 'plan_starts_at', 'plan_expires_at']);
            });
        }
        Schema::dropIfExists('plans');
    }
};
