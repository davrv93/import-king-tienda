<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Run the migrations.
     * IDEMPOTENTE: Se puede ejecutar múltiples veces sin fallar
     */
    public function up(): void
    {
        // Tabla de Enfermedades (Idempotente)
        if (!Schema::hasTable('diseases')) {
            Schema::create('diseases', function (Blueprint $table) {
                $table->id();
                $table->string('external_id')->unique(); // dengue, influenza, etc
                $table->string('name');
                $table->text('description')->nullable();
                $table->string('emoji')->nullable();
                $table->string('category');
                $table->string('icd10')->nullable();
                $table->json('age_range')->nullable(); // [5, 100]
                $table->json('duration_days')->nullable(); // [3, 7]
                $table->json('symptoms')->nullable(); // Array de síntomas
                $table->json('linguistic_variations')->nullable(); // Variaciones
                $table->json('symptom_weights')->nullable(); // Pesos scoring
                $table->json('parameters')->nullable(); // Parámetros biométricos
                $table->json('recommended_medicines')->nullable();
                $table->json('contraindicated_medicines')->nullable();
                $table->text('warning')->nullable();
                $table->json('complications')->nullable();
                $table->json('alarm_signs')->nullable();
                $table->boolean('is_emergency')->default(false);
                $table->integer('severity_score')->default(0); // 0-100
                $table->string('data_source')->default('seed'); // seed, manual, ml
                $table->timestamps();
                $table->softDeletes();
            });
        }

        // Tabla de Medicinas (Idempotente)
        if (!Schema::hasTable('medicines')) {
            Schema::create('medicines', function (Blueprint $table) {
                $table->id();
                $table->string('external_id')->unique();
                $table->string('name');
                $table->json('synonyms')->nullable();
                $table->json('presentations')->nullable(); // 500mg, 1000mg, etc
                $table->string('adult_dose')->nullable();
                $table->string('pediatric_dose')->nullable();
                $table->string('maximum_daily_dose')->nullable();
                $table->json('administration_route')->nullable(); // oral, inyectable, etc
                $table->json('indications')->nullable();
                $table->json('contraindications')->nullable();
                $table->json('side_effects')->nullable();
                $table->json('drug_interactions')->nullable();
                $table->decimal('price', 10, 2)->nullable();
                $table->string('availability_status')->default('available'); // available, discontinued, restricted
                $table->integer('stock')->default(0);
                $table->string('barcode')->nullable();
                $table->timestamps();
                $table->softDeletes();
            });
        }

        // Tabla relacional: Enfermedades - Medicinas (Idempotente)
        if (!Schema::hasTable('disease_medicine')) {
            Schema::create('disease_medicine', function (Blueprint $table) {
                $table->id();
                $table->foreignId('disease_id')->constrained('diseases')->cascadeOnDelete();
                $table->foreignId('medicine_id')->constrained('medicines')->cascadeOnDelete();
                $table->string('recommendation_type')->default('recommended'); // recommended, alternative, preventive
                $table->text('notes')->nullable();
                $table->integer('efficacy_score')->default(0); // 0-100
                $table->timestamps();
                $table->unique(['disease_id', 'medicine_id']);
            });
        }

        // Tabla de Síntomas (Idempotente)
        if (!Schema::hasTable('symptoms')) {
            Schema::create('symptoms', function (Blueprint $table) {
                $table->id();
                $table->string('name')->unique();
                $table->text('description')->nullable();
                $table->string('category'); // respiratory, digestive, neurological, etc
                $table->json('aliases')->nullable(); // Variaciones del síntoma
                $table->json('related_symptoms')->nullable(); // Síntomas relacionados
                $table->timestamps();
                $table->softDeletes();
            });
        }

        // Tabla relacional: Enfermedad - Síntomas (Idempotente)
        if (!Schema::hasTable('disease_symptom')) {
            Schema::create('disease_symptom', function (Blueprint $table) {
                $table->id();
                $table->foreignId('disease_id')->constrained('diseases')->cascadeOnDelete();
                $table->foreignId('symptom_id')->constrained('symptoms')->cascadeOnDelete();
                $table->integer('weight')->default(5); // 0-10 importancia
                $table->boolean('is_cardinal')->default(false); // Síntoma cardinal
                $table->timestamps();
                $table->unique(['disease_id', 'symptom_id']);
            });
        }

        // Tabla de Consultas de Diagnóstico (Idempotente)
        if (!Schema::hasTable('diagnostic_queries')) {
            Schema::create('diagnostic_queries', function (Blueprint $table) {
                $table->id();
                $table->foreignId('user_id')->nullable()->constrained('users')->cascadeOnDelete();
                $table->text('query_text');
                $table->json('extracted_parameters')->nullable(); // age, temperature, weight, height
                $table->json('detected_symptoms')->nullable();
                $table->json('diagnosis_results')->nullable(); // Top 5 diagnósticos
                $table->foreignId('selected_diagnosis_id')->nullable()->constrained('diseases')->nullOnDelete();
                $table->json('recommended_medicines')->nullable();
                $table->string('status')->default('pending'); // pending, confirmed, dismissed
                $table->timestamps();
                $table->index(['user_id', 'created_at']);
            });
        }

        // Tabla de Historial NLP (Idempotente)
        if (!Schema::hasTable('nlp_logs')) {
            Schema::create('nlp_logs', function (Blueprint $table) {
                $table->id();
                $table->foreignId('diagnostic_query_id')->nullable()->constrained('diagnostic_queries')->cascadeOnDelete();
                $table->string('nlp_model_version')->default('v2.0');
                $table->integer('processing_time_ms');
                $table->decimal('confidence_score', 5, 2);
                $table->json('pattern_matches')->nullable();
                $table->json('scoring_breakdown')->nullable();
                $table->string('status')->default('success'); // success, error, timeout
                $table->text('error_message')->nullable();
                $table->string('ip_address')->nullable();
                $table->timestamps();
                $table->index(['created_at']);
            });
        }

        // Tabla de Configuración NLP (Idempotente)
        if (!Schema::hasTable('nlp_configurations')) {
            Schema::create('nlp_configurations', function (Blueprint $table) {
                $table->id();
                $table->string('key')->unique(); // temperature_multiplier, age_multiplier, etc
                $table->json('value');
                $table->string('data_type')->default('json'); // json, integer, float, string
                $table->text('description')->nullable();
                $table->boolean('is_active')->default(true);
                $table->string('version')->default('2.0');
                $table->timestamps();
            });
        }

        // Tabla de Mascots (Idempotente)
        if (!Schema::hasTable('mascots')) {
            Schema::create('mascots', function (Blueprint $table) {
                $table->id();
                $table->string('external_id')->unique(); // saludsito, farmabot, etc
                $table->string('name');
                $table->text('description')->nullable();
                $table->string('emoji');
                $table->string('color')->nullable(); // hex color
                $table->json('attributes')->nullable(); // personalidad, características
                $table->boolean('is_active')->default(true);
                $table->timestamps();
            });
        }

        // Tabla de User Preferences (Idempotente)
        if (!Schema::hasTable('user_preferences')) {
            Schema::create('user_preferences', function (Blueprint $table) {
                $table->id();
                $table->foreignId('user_id')->unique()->constrained('users')->cascadeOnDelete();
                $table->foreignId('selected_mascot_id')->nullable()->constrained('mascots')->nullOnDelete();
                $table->boolean('notifications_enabled')->default(true);
                $table->boolean('dark_mode')->default(false);
                $table->string('language')->default('es');
                $table->json('custom_settings')->nullable();
                $table->timestamps();
            });
        }
    }

    /**
     * Reverse the migrations.
     * IDEMPOTENTE: Usa dropIfExists para no fallar si tabla no existe
     */
    public function down(): void
    {
        Schema::dropIfExists('nlp_logs');
        Schema::dropIfExists('diagnostic_queries');
        Schema::dropIfExists('disease_symptom');
        Schema::dropIfExists('disease_medicine');
        Schema::dropIfExists('symptoms');
        Schema::dropIfExists('medicines');
        Schema::dropIfExists('diseases');
        Schema::dropIfExists('user_preferences');
        Schema::dropIfExists('mascots');
        Schema::dropIfExists('nlp_configurations');
    }
};
