<?php

namespace App\Services;

use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Meta mensual de ventas de la empresa.
 *
 * Fuente canónica: companies.config_json->monthly_goal (core, siempre existe).
 * Fallback de lectura: settings de la microapp BI Comercial, donde este valor
 * vivía antes — así una meta ya configurada ahí sigue valiendo sin re-tipearla.
 * Usada por el Dashboard, el Reporte Matutino y BI Comercial.
 */
class MonthlyGoal
{
    public static function get(int $companyId): float
    {
        return self::goalFrom($companyId, self::companyConfig($companyId));
    }

    /** get() sobre una config ya leída (block() lee UNA vez y compara contra eso). */
    private static function goalFrom(int $companyId, array $cfg): float
    {
        // 1) Tablero "Metas de ventas" del sidebar (SalesGoalsView): meta de la
        //    sucursal para el MES ACTUAL — es la fuente más específica.
        $month = Carbon::now()->format('Y-m');
        $branchGoal = (float) ($cfg['salesGoalsByMonth'][$month]['branchGoal'] ?? 0);
        if ($branchGoal > 0) {
            return $branchGoal;
        }

        // 2) Meta rápida definida desde el Dashboard.
        $goal = (float) ($cfg['monthly_goal'] ?? 0);
        if ($goal > 0) {
            return $goal;
        }

        // 3) Meta configurada en la microapp BI Comercial (legado).
        if (Schema::hasTable('core_app_installations')) {
            $row = DB::table('core_app_installations')
                ->where('company_id', $companyId)
                ->where('app_slug', 'bi-commercial')
                ->value('settings');
            $s = is_array($row) ? $row : (json_decode((string) $row, true) ?: []);
            return (float) ($s['monthly_goal'] ?? 0);
        }
        return 0.0;
    }

    public static function set(int $companyId, float $amount): void
    {
        // Leer-modificar-escribir de TODO config_json: se bloquea la fila para
        // no pisar ni ser pisado por otra escritura que también bloquee (y
        // para que markAchieved, que es un UPDATE, espere y re-evalúe su
        // condición sobre lo que deje este).
        DB::transaction(function () use ($companyId, $amount) {
            DB::table('companies')->where('id', $companyId)->lockForUpdate()->value('id');
            self::setUnlocked($companyId, $amount);
        });
    }

    private static function setUnlocked(int $companyId, float $amount): void
    {
        $cfg = self::companyConfig($companyId);
        $amount = round(max(0, $amount), 2);
        $cfg['monthly_goal'] = $amount;

        // Definir una meta nueva reabre el seguimiento: si el mes ya estaba
        // marcado como cumplido, se limpia la marca para volver a medir
        // avance contra la meta recién puesta.
        $mesActual = Carbon::now()->format('Y-m');
        if ($amount > 0) {
            unset($cfg['salesGoalsByMonth'][$mesActual]['goalAchievedAt']);
            unset($cfg['salesGoalsByMonth'][$mesActual]['goalAchievedAmount']);
            unset($cfg['salesGoalsByMonth'][$mesActual]['goalAchievedSales']);
        }

        // Sincronizar con el tablero "Metas de ventas" (mes actual): editar la
        // meta desde el Dashboard debe verse igual en la vista del sidebar y
        // viceversa (esa vista escribe branchGoal directamente).
        $month = Carbon::now()->format('Y-m');
        if (! isset($cfg['salesGoalsByMonth']) || ! is_array($cfg['salesGoalsByMonth'])) {
            $cfg['salesGoalsByMonth'] = [];
        }
        if (! isset($cfg['salesGoalsByMonth'][$month]) || ! is_array($cfg['salesGoalsByMonth'][$month])) {
            $cfg['salesGoalsByMonth'][$month] = [];
        }
        if ($amount > 0) {
            $cfg['salesGoalsByMonth'][$month]['branchGoal'] = $amount;
        } else {
            unset($cfg['salesGoalsByMonth'][$month]['branchGoal']);
        }

        DB::table('companies')->where('id', $companyId)->update([
            'config_json' => json_encode($cfg),
            'updated_at'  => now(),
        ]);
    }

    /**
     * Bloque estándar meta-vs-avance (null si no hay meta configurada):
     * monto, avance del mes, % logrado vs % esperado a la fecha, proyección
     * al cierre y faltante.
     */
    /**
     * Registra que el mes en curso llegó a su meta. NO toca la meta activa:
     * el reinicio a cero lo decide el usuario cuando acepta la sugerencia de
     * poner una nueva (el front llama a set($cid, 0) y luego abre el editor).
     * Se guarda el monto cumplido para poder mostrar "meta cumplida" el resto
     * del mes aunque después la meta activa quede en 0.
     *
     * Lo llama block(), o sea un GET (panel financiero, reportes matutino y de
     * mediodía, Frigo). Antes leía config_json entero, lo modificaba en PHP y
     * lo reescribía entero SIN bloqueo: un cambio de configuración guardado
     * entre esa lectura y esa escritura (otra pestaña, Ajustes, la propia
     * meta) se perdía en silencio, y dos GET a la vez escribían dos veces.
     *
     * Ahora es UN solo UPDATE atómico que:
     *  - toca sólo salesGoalsByMonth.<mes>.goalAchieved* (jsonb_set / ||):
     *    el resto de config_json lo deja como esté EN ESE MOMENTO;
     *  - sólo escribe si goalAchievedAt sigue vacío: una vez por mes;
     *  - sólo escribe si la meta que se leyó (branchGoal del mes y
     *    monthly_goal) sigue igual: si alguien acaba de poner una meta nueva,
     *    no se sella la anterior como «cumplida» encima de la nueva.
     * Si no escribe, no pasa nada: el siguiente GET vuelve a evaluar.
     *
     * Devuelve true si selló la marca.
     */
    public static function markAchieved(int $companyId, float $goal, float $sales, ?array $leido = null): bool
    {
        $leido = $leido ?? self::companyConfig($companyId);
        $mes = Carbon::now()->format('Y-m');
        $marca = [
            'goalAchievedAt'     => Carbon::now()->toIso8601String(),
            'goalAchievedAmount' => round($goal, 2),
            'goalAchievedSales'  => round($sales, 2),
        ];
        $branchLeido  = $leido['salesGoalsByMonth'][$mes]['branchGoal'] ?? null;
        $monthlyLeido = $leido['monthly_goal'] ?? null;

        if (DB::connection()->getDriverName() !== 'pgsql') {
            // Sin jsonb (sólo pruebas con otro motor): mismo criterio, con la
            // fila bloqueada para que nadie escriba entre leer y escribir.
            return (bool) DB::transaction(function () use ($companyId, $mes, $marca, $branchLeido, $monthlyLeido) {
                DB::table('companies')->where('id', $companyId)->lockForUpdate()->value('id');
                $cfg = self::companyConfig($companyId);
                if (! empty($cfg['salesGoalsByMonth'][$mes]['goalAchievedAt'])) return false;
                if (($cfg['salesGoalsByMonth'][$mes]['branchGoal'] ?? null) != $branchLeido) return false;
                if (($cfg['monthly_goal'] ?? null) != $monthlyLeido) return false;
                if (! isset($cfg['salesGoalsByMonth']) || ! is_array($cfg['salesGoalsByMonth'])) $cfg['salesGoalsByMonth'] = [];
                if (! isset($cfg['salesGoalsByMonth'][$mes]) || ! is_array($cfg['salesGoalsByMonth'][$mes])) $cfg['salesGoalsByMonth'][$mes] = [];
                $cfg['salesGoalsByMonth'][$mes] = array_merge($cfg['salesGoalsByMonth'][$mes], $marca);
                DB::table('companies')->where('id', $companyId)->update(['config_json' => json_encode($cfg), 'updated_at' => now()]);
                return true;
            });
        }

        // config_json es jsonb en las tres bases vivas (information_schema,
        // 26-09-2026). Un valor que no sea objeto (NULL, [] de un json_encode
        // de array vacío) se trata como {} — igual que companyConfig().
        $sql = <<<'SQL'
UPDATE companies
   SET config_json = jsonb_set(
         (CASE WHEN jsonb_typeof(config_json) = 'object' THEN config_json ELSE '{}'::jsonb END)
           || jsonb_build_object('salesGoalsByMonth',
                CASE WHEN jsonb_typeof(config_json -> 'salesGoalsByMonth') = 'object'
                     THEN config_json -> 'salesGoalsByMonth' ELSE '{}'::jsonb END),
         ARRAY['salesGoalsByMonth', CAST(? AS text)],
         (CASE WHEN jsonb_typeof(config_json -> 'salesGoalsByMonth' -> CAST(? AS text)) = 'object'
               THEN config_json -> 'salesGoalsByMonth' -> CAST(? AS text) ELSE '{}'::jsonb END)
           || CAST(? AS jsonb),
         true),
       updated_at = ?
 WHERE id = ?
   AND COALESCE(config_json #>> ARRAY['salesGoalsByMonth', CAST(? AS text), 'goalAchievedAt'], '') = ''
   AND COALESCE(config_json #> ARRAY['salesGoalsByMonth', CAST(? AS text), 'branchGoal'], 'null'::jsonb) = CAST(? AS jsonb)
   AND COALESCE(config_json -> 'monthly_goal', 'null'::jsonb) = CAST(? AS jsonb)
SQL;

        $filas = DB::update($sql, [
            $mes, $mes, $mes, json_encode($marca),
            now(),
            $companyId,
            $mes,
            $mes, json_encode($branchLeido),
            json_encode($monthlyLeido),
        ]);
        return $filas > 0;
    }

    /** Datos de la meta cumplida este mes, o null si todavía no se cumplió. */
    public static function achievedThisMonth(int $companyId): ?array
    {
        return self::achievedFrom(self::companyConfig($companyId));
    }

    private static function achievedFrom(array $cfg): ?array
    {
        $mes = Carbon::now()->format('Y-m');
        $row = $cfg['salesGoalsByMonth'][$mes] ?? [];
        if (empty($row['goalAchievedAt'])) return null;

        return [
            'at'     => $row['goalAchievedAt'],
            'goal'   => (float) ($row['goalAchievedAmount'] ?? 0),
            'sales'  => (float) ($row['goalAchievedSales'] ?? 0),
        ];
    }

    public static function block(int $companyId, float $monthToDateSales): ?array
    {
        $now = Carbon::now();
        $daysIn = (int) $now->daysInMonth;
        $day = (int) $now->day;

        // Una sola lectura: la meta, la marca de cumplida y la condición del
        // UPDATE de markAchieved salen de la MISMA foto de config_json.
        $cfg = self::companyConfig($companyId);
        $goalActiva = self::goalFrom($companyId, $cfg);

        // 1) Mes ya cumplido: se muestra "cumplida" TODO el mes. La meta activa
        //    sigue en pie hasta que el usuario acepte la sugerencia de poner
        //    una nueva (ahí el front la manda a 0 y goal_reset pasa a true).
        if ($cumplida = self::achievedFrom($cfg)) {
            $meta = $cumplida['goal'] > 0 ? $cumplida['goal'] : max($monthToDateSales, 1);
            return [
                'monthly'       => round($meta, 2),
                'month_to_date' => round($monthToDateSales, 2),
                'progress_pct'  => round($monthToDateSales / $meta * 100, 1),
                'expected_pct'  => $daysIn > 0 ? round($day / $daysIn * 100, 1) : 0.0,
                'projection'    => $day > 0 ? round($monthToDateSales / $day * $daysIn, 2) : 0.0,
                'remaining'     => 0.0,
                'achieved'      => true,
                'achieved_at'   => $cumplida['at'],
                'suggest_new_goal' => true,               // mostrar la sugerencia
                'goal_reset'       => $goalActiva <= 0,   // ya aceptó y quedó en 0
            ];
        }

        if ($goalActiva <= 0) {
            return null;
        }
        $goal = $goalActiva;

        // 2) Se acaba de alcanzar: solo se registra. La meta NO se toca.
        if ($monthToDateSales >= $goal) {
            self::markAchieved($companyId, $goal, $monthToDateSales, $cfg);
            return [
                'monthly'       => round($goal, 2),
                'month_to_date' => round($monthToDateSales, 2),
                'progress_pct'  => round($monthToDateSales / $goal * 100, 1),
                'expected_pct'  => $daysIn > 0 ? round($day / $daysIn * 100, 1) : 0.0,
                'projection'    => $day > 0 ? round($monthToDateSales / $day * $daysIn, 2) : 0.0,
                'remaining'     => 0.0,
                'achieved'      => true,
                'achieved_at'   => Carbon::now()->toIso8601String(),
                'suggest_new_goal' => true,
                'goal_reset'       => false,
            ];
        }

        return [
            'monthly'       => round($goal, 2),
            'month_to_date' => round($monthToDateSales, 2),
            'progress_pct'  => round($monthToDateSales / $goal * 100, 1),
            'expected_pct'  => $daysIn > 0 ? round($day / $daysIn * 100, 1) : 0.0,
            'projection'    => $day > 0 ? round($monthToDateSales / $day * $daysIn, 2) : 0.0,
            'remaining'     => round(max(0, $goal - $monthToDateSales), 2),
            'achieved'      => $monthToDateSales >= $goal,
        ];
    }

    private static function companyConfig(int $companyId): array
    {
        $raw = DB::table('companies')->where('id', $companyId)->value('config_json');
        $cfg = is_array($raw) ? $raw : (json_decode((string) $raw, true) ?: []);

        return is_array($cfg) ? $cfg : [];
    }
}
