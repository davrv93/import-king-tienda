<?php
/**
 * Migración: Tablas de conocimiento clínico para el asistente de botica
 * PJG Farma v89 — IDEMPOTENTE (usa Schema::hasTable + hasColumn guards)
 */
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateDiagnosticKnowledgeTables extends Migration
{
    public function up(): void
    {
        /* ── 1. Condiciones / patologías ── */
        if (!Schema::hasTable('diagnostic_conditions')) {
            Schema::create('diagnostic_conditions', function (Blueprint $t) {
                $t->increments('id');
                $t->string('code', 20)->unique();                   // GAST-001, URO-001…
                $t->string('name', 200);
                $t->string('icd10', 10)->nullable();
                $t->string('category', 60)->nullable();             // digestivo, respiratorio…
                $t->boolean('prescription')->default(false);        // ¿exige receta?
                $t->text('alarm_signs')->nullable();                // signos de derivación urgente
                $t->text('referral_note')->nullable();
                $t->text('notes')->nullable();
                $t->timestamps();
            });
        }

        /* ── 2. Preguntas de tamizaje ── */
        if (!Schema::hasTable('diagnostic_screenings')) {
            Schema::create('diagnostic_screenings', function (Blueprint $t) {
                $t->increments('id');
                $t->string('condition_code', 20)->index();          // '*' = universal
                $t->string('scope', 40)->default('general');        // general|pediatrico|adulto|adulto_mayor|femenino|masculino|embarazada
                $t->unsignedSmallInteger('age_min')->default(0);
                $t->unsignedSmallInteger('age_max')->default(999);
                $t->char('sex', 3)->default('any');                 // M | F | any
                $t->text('question');
                $t->unsignedTinyInteger('display_order')->default(10);
                $t->timestamps();
                $t->unique(['condition_code', 'sex', 'question'], 'uniq_screening');
            });
        }

        /* ── 3. Medicamentos sugeridos ── */
        if (!Schema::hasTable('diagnostic_medications')) {
            Schema::create('diagnostic_medications', function (Blueprint $t) {
                $t->increments('id');
                $t->string('condition_code', 20)->index();
                $t->string('drug_name', 200);
                $t->string('product_barcode', 50)->nullable();       // join con products
                $t->boolean('is_otc')->default(true);
                $t->string('adult_dose', 300)->nullable();
                $t->string('pediatric_note', 300)->nullable();
                $t->string('pregnancy_cat', 5)->nullable();          // A,B,C,D,X
                $t->text('notes')->nullable();
                $t->timestamps();
                $t->unique(['condition_code', 'drug_name'], 'uniq_diag_med');
            });
        }

        /* ── 4. Patrones regex de reconocimiento ── */
        if (!Schema::hasTable('diagnostic_patterns')) {
            Schema::create('diagnostic_patterns', function (Blueprint $t) {
                $t->increments('id');
                $t->string('condition_code', 20)->index();
                $t->text('pattern');                                 // regex PCRE
                $t->float('confidence')->default(0.8);
                $t->string('label', 100)->nullable();
                $t->timestamps();
                $t->unique(['condition_code', 'pattern'], 'uniq_diag_rx');
            });
        }

        /* ── 5. Corpus de consultas ejemplo ── */
        if (!Schema::hasTable('diagnostic_queries')) {
            Schema::create('diagnostic_queries', function (Blueprint $t) {
                $t->increments('id');
                $t->string('condition_code', 20)->index();
                $t->text('query_text');
                $t->float('similarity')->default(0.8);
                $t->timestamps();
                $t->unique(['condition_code', 'query_text'], 'uniq_diag_qry');
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('diagnostic_queries');
        Schema::dropIfExists('diagnostic_patterns');
        Schema::dropIfExists('diagnostic_medications');
        Schema::dropIfExists('diagnostic_screenings');
        Schema::dropIfExists('diagnostic_conditions');
    }
}
