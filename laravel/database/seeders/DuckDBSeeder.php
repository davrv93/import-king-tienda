<?php
namespace Database\Seeders;

use Illuminate\Database\Seeder;

class DuckDBSeeder extends Seeder
{
    public function run()
    {
        // Crear/Inicializar DuckDB con datos farmacéuticos
        $duckDbPath = storage_path('duckdb.db');

        // Este seeder nunca se ha podido ejecutar, por dos motivos distintos:
        //
        //  1. Hasta el 17-09-2026 ni siquiera se podía CARGAR: las filas de
        //     abajo estaban escritas como `(1, 'Fiebre', …)`, que es sintaxis
        //     de tupla de SQL y no de PHP. El fichero daba error de sintaxis
        //     desde el primer commit. Ahora son arrays, que es como las lee el
        //     `foreach` de más abajo (`$s[0]`, `$s[1]`…).
        //
        //  2. `duckdb_connect()` y `duckdb_query()` no existen en este PHP. En
        //     este proyecto DuckDB se usa desde Python (`/opt/duckdb-venv` en
        //     la imagen del backend), no por una extensión de PHP.
        //
        // Llamar a una función que no existe lanza un Error, y el `catch` de
        // abajo sólo recoge Exception: el seeder habría tumbado el `db:seed`
        // entero. Se comprueba antes y se sale avisando.
        if (! function_exists('duckdb_connect')) {
            $this->command->warn('DuckDBSeeder: se omite — este PHP no tiene las funciones duckdb_*. '
                . 'DuckDB se usa desde Python en este proyecto.');
            return;
        }

        try {
            $conn = duckdb_connect($duckDbPath);

            // Tabla de síntomas
            duckdb_query($conn, "
                CREATE TABLE IF NOT EXISTS symptoms (
                    symptom_id INTEGER PRIMARY KEY,
                    symptom_name VARCHAR,
                    related_conditions VARCHAR,
                    severity VARCHAR
                )
            ");

            // Tabla de medicamentos
            duckdb_query($conn, "
                CREATE TABLE IF NOT EXISTS medicines (
                    medicine_id INTEGER PRIMARY KEY,
                    medicine_name VARCHAR,
                    active_ingredient VARCHAR,
                    presentation VARCHAR,
                    indications VARCHAR,
                    contraindications VARCHAR,
                    dosage VARCHAR
                )
            ");

            // Tabla de protocolos clínicos
            duckdb_query($conn, "
                CREATE TABLE IF NOT EXISTS clinical_protocols (
                    protocol_id INTEGER PRIMARY KEY,
                    condition_name VARCHAR,
                    first_line_treatment VARCHAR,
                    second_line_treatment VARCHAR,
                    duration VARCHAR,
                    warnings VARCHAR
                )
            ");

            // Tabla de interacciones
            duckdb_query($conn, "
                CREATE TABLE IF NOT EXISTS medicine_interactions (
                    interaction_id INTEGER PRIMARY KEY,
                    medicine_1 VARCHAR,
                    medicine_2 VARCHAR,
                    severity VARCHAR,
                    interaction_description VARCHAR
                )
            ");

            // Insertar síntomas comunes
            $symptoms = [
                [1, 'Fiebre', 'Infección, resfriado, gripe, COVID', 'Leve'],
                [2, 'Tos seca', 'Resfriado, gripe, alergia', 'Leve'],
                [3, 'Tos con flema', 'Bronquitis, neumonía', 'Moderada'],
                [4, 'Dolor de garganta', 'Faringitis, amigdalitis', 'Moderada'],
                [5, 'Dolor de cabeza', 'Cefalea tensional, migraña', 'Leve'],
                [6, 'Migraña', 'Cefalea migrañosa', 'Severa'],
                [7, 'Ardor estomacal', 'Gastritis, reflujo', 'Leve'],
                [8, 'Diarrea', 'Gastroenteritis, infección', 'Moderada'],
                [9, 'Resfriado', 'Infección viral', 'Leve'],
                [10, 'Gripe', 'Infección viral', 'Moderada'],
            ];

            foreach ($symptoms as $s) {
                duckdb_query($conn, "
                    INSERT OR IGNORE INTO symptoms VALUES (?, ?, ?, ?)
                ", [$s[0], $s[1], $s[2], $s[3]]);
            }

            // Insertar medicamentos comunes
            $medicines = [
                [1, 'Paracetamol', 'Paracetamol', '500mg', 'Fiebre, dolor', 'Alergia a paracetamol', '500mg c/6 horas'],
                [2, 'Ibuprofeno', 'Ibuprofeno', '400mg', 'Dolor, inflamación', 'Úlcera, problemas renales', '400mg c/6 horas'],
                [3, 'Amoxicilina', 'Amoxicilina', '500mg', 'Infección bacteriana', 'Alergia a penicilina', '500mg c/8 horas'],
                [4, 'Cetirizina', 'Cetirizina', '10mg', 'Alergia', 'Hipersensibilidad', '10mg 1x día'],
                [5, 'Omeprazol', 'Omeprazol', '20mg', 'Reflujo, gastritis', 'Interacción con voriconazol', '20mg 1x día'],
                [6, 'Loratadina', 'Loratadina', '10mg', 'Alergia', 'Hipersensibilidad', '10mg 1x día'],
                [7, 'Dipirona', 'Dipirona', '500mg', 'Fiebre, dolor', 'Discrasias sanguíneas', '500mg c/4-6 horas'],
                [8, 'Dextrometorfano', 'Dextrometorfano', 'Jarabe', 'Tos seca', 'Embarazo', 'Según indicación'],
                [9, 'Ambroxol', 'Ambroxol', 'Jarabe', 'Tos con flema', 'Úlcera gastroduodenal', '30mg c/8 horas'],
                [10, 'Azitromicina', 'Azitromicina', '500mg', 'Infección bacteriana', 'Alergia a macrólidos', '500mg 1x día x 3 días'],
            ];

            foreach ($medicines as $m) {
                duckdb_query($conn, "
                    INSERT OR IGNORE INTO medicines VALUES (?, ?, ?, ?, ?, ?, ?)
                ", [$m[0], $m[1], $m[2], $m[3], $m[4], $m[5], $m[6]]);
            }

            // Insertar protocolos clínicos
            $protocols = [
                [1, 'Resfriado común', 'Paracetamol 500mg c/6h + Reposo', 'Amoxicilina 500mg', '7 días', 'Si persiste >7 días, consultar'],
                [2, 'Gripe', 'Paracetamol 500mg c/6h + Hidratación', 'Oseltamivir si en primeras 48h', '5-7 días', 'Vigilar síntomas severos'],
                [3, 'Gastritis', 'Omeprazol 20mg 1x día + dieta', 'Sucralfato 1g c/6h', '14 días', 'Evitar irritantes'],
                [4, 'Infección urinaria', 'Ciprofloxacino 500mg c/12h', 'Nitrofurantoína 100mg c/6h', '7 días', 'Aumentar hidratación'],
                [5, 'Alergia estacional', 'Cetirizina 10mg 1x día', 'Loratadina 10mg', '30 días', 'Evitar alérgeno'],
            ];

            foreach ($protocols as $p) {
                duckdb_query($conn, "
                    INSERT OR IGNORE INTO clinical_protocols VALUES (?, ?, ?, ?, ?, ?)
                ", [$p[0], $p[1], $p[2], $p[3], $p[4], $p[5]]);
            }

            // Insertar interacciones medicamentosas
            $interactions = [
                [1, 'Paracetamol', 'Alcohol', 'Severa', 'Riesgo de hepatotoxicidad'],
                [2, 'Ibuprofeno', 'Paracetamol', 'Moderada', 'Aumenta riesgo de toxicidad renal'],
                [3, 'Amoxicilina', 'Anticonceptivos', 'Moderada', 'Reduce efectividad de anticonceptivos'],
                [4, 'Cetirizina', 'Alcohol', 'Moderada', 'Aumenta sedación'],
                [5, 'Omeprazol', 'Clopidogrel', 'Severa', 'Reduce efectividad del clopidogrel'],
            ];

            foreach ($interactions as $i) {
                duckdb_query($conn, "
                    INSERT OR IGNORE INTO medicine_interactions VALUES (?, ?, ?, ?, ?)
                ", [$i[0], $i[1], $i[2], $i[3], $i[4]]);
            }

            duckdb_close($conn);

            $this->command->info('✅ DuckDB seeded successfully');
        } catch (\Exception $e) {
            $this->command->error('❌ DuckDB seed error: ' . $e->getMessage());
        }
    }
}
