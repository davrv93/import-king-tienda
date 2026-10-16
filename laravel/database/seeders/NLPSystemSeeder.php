<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use App\Models\Disease;
use App\Models\Medicine;
use App\Models\Symptom;
use App\Models\Mascot;
use App\Models\NLPConfiguration;
use Illuminate\Support\Str;

class NLPSystemSeeder extends Seeder
{
    /**
     * Run the database seeds.
     * IDEMPOTENTE: Verifica si ya existe antes de insertar
     */
    public function run(): void
    {
        // Desactivar restricciones de FK temporalmente
        DB::statement('SET FOREIGN_KEY_CHECKS=0;');

        try {
            $this->seedMascots();
            $this->seedSymptomsAndDiseases();
            $this->seedMedicines();
            $this->seedNLPConfigurations();
            $this->seedDiseaseSymptomRelations();
            $this->seedDiseaseMedicineRelations();

            $this->command->info('✅ NLP System seeding completado exitosamente');
        } catch (\Exception $e) {
            $this->command->error('❌ Error en seeding: ' . $e->getMessage());
        } finally {
            // Reactivar restricciones de FK
            DB::statement('SET FOREIGN_KEY_CHECKS=1;');
        }
    }

    /**
     * Siembra Mascotas (Idempotente)
     */
    private function seedMascots(): void
    {
        $mascots = [
            ['external_id' => 'saludsito', 'name' => 'Saludsito', 'emoji' => '💚', 'color' => '#10b981'],
            ['external_id' => 'farmabot', 'name' => 'FarmaBot', 'emoji' => '🤖', 'color' => '#3b82f6'],
            ['external_id' => 'saludbot', 'name' => 'SaludBot', 'emoji' => '👨‍⚕️', 'color' => '#8b5cf6'],
            ['external_id' => 'botsalud', 'name' => 'BotSalud', 'emoji' => '😊', 'color' => '#f59e0b'],
            ['external_id' => 'pulso', 'name' => 'Pulso', 'emoji' => '💓', 'color' => '#ef4444'],
            ['external_id' => 'vitalis', 'name' => 'Vitalis', 'emoji' => '🛡️', 'color' => '#06b6d4'],
            ['external_id' => 'biox', 'name' => 'BioX', 'emoji' => '🧪', 'color' => '#10b981'],
            ['external_id' => 'zent', 'name' => 'Zent', 'emoji' => '🧘', 'color' => '#14b8a6'],
        ];

        foreach ($mascots as $mascot) {
            Mascot::firstOrCreate(
                ['external_id' => $mascot['external_id']],
                [
                    'name' => $mascot['name'],
                    'emoji' => $mascot['emoji'],
                    'color' => $mascot['color'],
                    'attributes' => ['type' => 'mascot']
                ]
            );
        }

        $this->command->info('✓ Mascotas sembradas');
    }

    /**
     * Siembra Síntomas y Enfermedades (Idempotente)
     */
    private function seedSymptomsAndDiseases(): void
    {
        // Cargar datos del JSON
        $dataPath = database_path('../../../frontend/src/data/comprehensiveMedicineSeed.json');

        if (!file_exists($dataPath)) {
            $this->command->warn('⚠️ Archivo seed no encontrado: ' . $dataPath);
            return;
        }

        $data = json_decode(file_get_contents($dataPath), true);

        // Siembra enfermedades
        foreach ($data['enfermedades'] as $enfermedad) {
            $diseaseData = [
                'name' => $enfermedad['nombre'],
                'description' => $enfermedad['nombre'],
                'emoji' => $enfermedad['emoji'],
                'category' => $enfermedad['categoria'],
                'icd10' => $enfermedad['icd10'] ?? null,
                'age_range' => $enfermedad['edad_rango'] ?? null,
                'duration_days' => $enfermedad['duracion_dias'] ?? null,
                'symptoms' => $enfermedad['sintomas'] ?? [],
                'linguistic_variations' => $enfermedad['variaciones_linguisticas'] ?? [],
                'symptom_weights' => $enfermedad['sintomas_peso'] ?? [],
                'parameters' => $enfermedad['parametros'] ?? [],
                'recommended_medicines' => $enfermedad['medicinas_recomendadas'] ?? [],
                'contraindicated_medicines' => $enfermedad['medicinas_contraindicadas'] ?? [],
                'warning' => $enfermedad['advertencia'] ?? null,
                'complications' => $enfermedad['complicaciones'] ?? [],
                'alarm_signs' => $enfermedad['signos_alarma'] ?? [],
                'is_emergency' => in_array($enfermedad['categoria'], ['emergencia']) ? true : false,
                'severity_score' => $this->calculateSeverity($enfermedad),
            ];

            Disease::firstOrCreate(
                ['external_id' => $enfermedad['id']],
                $diseaseData
            );

            // Siembra síntomas relacionados
            foreach ($enfermedad['sintomas'] as $symptom) {
                Symptom::firstOrCreate(
                    ['name' => $symptom],
                    [
                        'description' => $symptom,
                        'category' => $enfermedad['categoria'],
                        'aliases' => [$symptom]
                    ]
                );
            }
        }

        $this->command->info('✓ Enfermedades y síntomas sembrados');
    }

    /**
     * Siembra Medicinas (Idempotente)
     */
    private function seedMedicines(): void
    {
        $dataPath = database_path('../../../frontend/src/data/comprehensiveMedicineSeed.json');

        if (!file_exists($dataPath)) {
            return;
        }

        $data = json_decode(file_get_contents($dataPath), true);

        foreach ($data['medicinas_base'] as $medicina) {
            Medicine::firstOrCreate(
                ['external_id' => $medicina['id']],
                [
                    'name' => $medicina['nombre'],
                    'synonyms' => $medicina['sinonimos'] ?? [],
                    'presentations' => $medicina['presentaciones'] ?? [],
                    'adult_dose' => $medicina['dosis_adulto'] ?? null,
                    'pediatric_dose' => $medicina['dosis_pediatrico'] ?? null,
                    'maximum_daily_dose' => $medicina['dosis_maxima_diaria'] ?? null,
                    'administration_route' => $medicina['via_administracion'] ?? [],
                    'indications' => $medicina['indicaciones'] ?? [],
                    'contraindications' => $medicina['contraindicaciones'] ?? [],
                    'side_effects' => $medicina['efectos_secundarios'] ?? [],
                    'availability_status' => 'available',
                    'stock' => 100,
                ]
            );
        }

        $this->command->info('✓ Medicinas sembradas');
    }

    /**
     * Siembra Configuraciones NLP (Idempotente)
     */
    private function seedNLPConfigurations(): void
    {
        $configs = [
            [
                'key' => 'nlp_version',
                'value' => ['version' => '2.0'],
                'description' => 'Versión del motor NLP'
            ],
            [
                'key' => 'fever_multipliers',
                'value' => [
                    '37.5' => 0.5,
                    '38' => 1.0,
                    '39' => 1.3,
                    '40' => 1.5
                ],
                'description' => 'Multiplicadores de score por temperatura'
            ],
            [
                'key' => 'age_groups',
                'value' => [
                    '0-2' => ['label' => 'Recién nacido-2 años'],
                    '3-10' => ['label' => 'Niño'],
                    '11-18' => ['label' => 'Adolescente'],
                    '19-40' => ['label' => 'Adulto joven'],
                    '41-60' => ['label' => 'Adulto medio'],
                    '61+' => ['label' => 'Adulto mayor']
                ],
                'description' => 'Grupos etarios para scoring'
            ],
            [
                'key' => 'pattern_count',
                'value' => ['count' => 200],
                'description' => 'Cantidad de patrones lingüísticos'
            ],
            [
                'key' => 'symptom_count',
                'value' => ['count' => 500],
                'description' => 'Total de síntomas en base datos'
            ]
        ];

        foreach ($configs as $config) {
            NLPConfiguration::firstOrCreate(
                ['key' => $config['key']],
                [
                    'value' => json_encode($config['value']),
                    'description' => $config['description'],
                    'version' => '2.0'
                ]
            );
        }

        $this->command->info('✓ Configuraciones NLP sembradas');
    }

    /**
     * Siembra relaciones Enfermedad-Síntoma (Idempotente)
     */
    private function seedDiseaseSymptomRelations(): void
    {
        $dataPath = database_path('../../../frontend/src/data/comprehensiveMedicineSeed.json');

        if (!file_exists($dataPath)) {
            return;
        }

        $data = json_decode(file_get_contents($dataPath), true);

        foreach ($data['enfermedades'] as $enfermedad) {
            $disease = Disease::where('external_id', $enfermedad['id'])->first();

            if (!$disease) {
                continue;
            }

            foreach ($enfermedad['sintomas'] as $symptomName) {
                $symptom = Symptom::where('name', $symptomName)->first();

                if ($symptom) {
                    $weight = $enfermedad['sintomas_peso'][$symptomName] ?? 5;

                    // Usar updateOrCreate para idempotencia
                    $disease->symptoms()->syncWithoutDetaching([
                        $symptom->id => ['weight' => $weight]
                    ]);
                }
            }
        }

        $this->command->info('✓ Relaciones Enfermedad-Síntoma sembradas');
    }

    /**
     * Siembra relaciones Enfermedad-Medicina (Idempotente)
     */
    private function seedDiseaseMedicineRelations(): void
    {
        $dataPath = database_path('../../../frontend/src/data/comprehensiveMedicineSeed.json');

        if (!file_exists($dataPath)) {
            return;
        }

        $data = json_decode(file_get_contents($dataPath), true);

        foreach ($data['enfermedades'] as $enfermedad) {
            $disease = Disease::where('external_id', $enfermedad['id'])->first();

            if (!$disease) {
                continue;
            }

            foreach ($enfermedad['medicinas_recomendadas'] as $medicineName) {
                // Buscar medicina por nombre flexible
                $medicine = Medicine::where('name', 'like', '%' . $medicineName . '%')
                    ->orWhereJsonContains('synonyms', $medicineName)
                    ->first();

                if ($medicine) {
                    $disease->medicines()->syncWithoutDetaching([
                        $medicine->id => [
                            'recommendation_type' => 'recommended',
                            'efficacy_score' => 75
                        ]
                    ]);
                }
            }
        }

        $this->command->info('✓ Relaciones Enfermedad-Medicina sembradas');
    }

    /**
     * Calcula score de severidad basado en categoría y síntomas
     */
    private function calculateSeverity(array $enfermedad): int
    {
        $base = [
            'viral' => 40,
            'bacteriana' => 60,
            'parasitaria' => 50,
            'alérgica' => 30,
            'cardiovascular' => 80,
            'psiquiatrica' => 50,
            'neurologica' => 70,
            'endocrina' => 60,
            'pulmonar' => 75
        ];

        $score = $base[$enfermedad['categoria']] ?? 50;

        // Aumentar si es emergencia
        if (isset($enfermedad['signos_alarma']) && count($enfermedad['signos_alarma']) > 0) {
            $score += 20;
        }

        return min(100, $score);
    }
}
