<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * ══════════════════════════════════════════════════════════════════════════
 * Planificador de Personal (slug: staff-planner)
 *
 * Cruza cuándo vendes de verdad (día × hora) con cuánta gente necesitas en
 * mostrador. El objetivo es CUBRIR MEJOR la demanda, no recortar personal.
 *
 * ⚠️ Esto toca el trabajo de gente real:
 *  - Las sugerencias de turnos son orientativas, nunca una decisión tomada.
 *  - La "carga por persona" mide trabajo para EQUILIBRARLO, no para rankear.
 *    Además depende de quién registró la venta en el sistema, que no siempre
 *    es quien la atendió; por eso la sección se oculta si no hay al menos dos
 *    usuarios distintos vendiendo (con uno solo, el dato no dice nada).
 * ══════════════════════════════════════════════════════════════════════════
 */
class StaffPlannerController extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG     = 'staff-planner';
    private const APP_NAME = 'Planificador de Personal';

    /** Nombres de día tal como los devuelve EXTRACT(dow) en Postgres (0=domingo). */
    private const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

    /** GET /overview?months=6&personas=2&refresh=0 */
    public function overview(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $meses    = max(1, min(24, (int) $request->query('months', 6)));
        $personas = max(1, min(20, (int) $request->query('personas', 2)));
        $refresh  = (bool) $request->query('refresh', 0);

        $key = "sp:overview:{$cid}:{$meses}:{$personas}";
        if ($refresh) Cache::forget($key);

        $data = Cache::remember($key, 45 * 60, fn () => $this->construir($cid, $meses, $personas));

        $data['resumen'] = $this->narrarResumen($data, $meses);
        $data['ai'] = ($data['_ai'] ?? false);
        unset($data['_ai']);

        return response()->json($data);
    }

    private function construir(int $cid, int $meses, int $personas): array
    {
        $desde = now()->subMonths($meses);

        // Las ventas importadas por lote entran con una hora fija (típicamente
        // 12:00:00) que NO es la hora en que vino el cliente. Si se cuelan, el
        // mapa de calor inventa un pico y alguien podría rearmar los turnos de
        // su gente sobre un artefacto. Se detectan y se excluyen.
        $sint = $this->horaSintetica($cid, $desde);
        $filtroSint = $sint ? "AND to_char(created_at,'HH24:MI:SS') <> ?" : '';
        $args = $sint ? [$cid, $desde, $sint['hora']] : [$cid, $desde];

        // Matriz día × hora en una sola consulta agregada.
        $filas = DB::select(
            "SELECT EXTRACT(dow  FROM created_at)::int AS dia,
                    EXTRACT(hour FROM created_at)::int AS hora,
                    COUNT(*) AS tickets,
                    COALESCE(SUM(total),0) AS total
               FROM sales
              WHERE company_id = ? AND {$this->notVoid()} AND created_at >= ? {$filtroSint}
              GROUP BY 1,2",
            $args
        );

        if (! $filas) {
            return $this->vacio($meses, $personas);
        }

        // Matriz 7×24 inicializada en cero: las celdas sin venta también informan.
        $matriz = [];
        for ($d = 0; $d < 7; $d++) {
            for ($h = 0; $h < 24; $h++) $matriz[$d][$h] = ['tickets' => 0, 'total' => 0.0];
        }
        $totalTickets = 0; $totalVenta = 0.0;
        $porHora = array_fill(0, 24, ['tickets' => 0, 'total' => 0.0]);
        $porDia  = array_fill(0, 7,  ['tickets' => 0, 'total' => 0.0]);

        foreach ($filas as $r) {
            $d = (int) $r->dia; $h = (int) $r->hora;
            $t = (int) $r->tickets; $v = (float) $r->total;
            $matriz[$d][$h] = ['tickets' => $t, 'total' => round($v, 2)];
            $porHora[$h]['tickets'] += $t; $porHora[$h]['total'] += $v;
            $porDia[$d]['tickets']  += $t; $porDia[$d]['total']  += $v;
            $totalTickets += $t; $totalVenta += $v;
        }

        // Horas con actividad real (para no proponer turnos a las 3 a.m.).
        $horasActivas = array_keys(array_filter($porHora, fn ($x) => $x['tickets'] > 0));
        sort($horasActivas);

        // Pico y muertas, solo dentro del horario en que realmente atiendes.
        $ranking = [];
        foreach ($horasActivas as $h) {
            $ranking[] = ['hora' => $h, 'tickets' => $porHora[$h]['tickets'], 'total' => round($porHora[$h]['total'], 2)];
        }
        usort($ranking, fn ($a, $b) => $b['tickets'] <=> $a['tickets']);
        $pico    = array_slice($ranking, 0, 5);
        $muertas = array_slice(array_reverse($ranking), 0, 5);

        // % de la venta que ocurre en las 5 horas pico.
        $ventaPico = array_sum(array_column($pico, 'total'));
        $pctPico   = $totalVenta > 0 ? round(($ventaPico / $totalVenta) * 100, 1) : 0;

        $diaTop = 0; $mejorDia = -1;
        foreach ($porDia as $d => $x) { if ($x['tickets'] > $mejorDia) { $mejorDia = $x['tickets']; $diaTop = $d; } }

        // Con muy pocas ventas de hora real, cualquier "hora pico" es ruido.
        $confiable = $totalTickets >= 200;

        return [
            'kpis' => [
                'tickets_periodo' => $totalTickets,
                'venta_periodo'   => round($totalVenta, 2),
                'hora_pico'       => $pico ? sprintf('%02d:00', $pico[0]['hora']) : '—',
                'dia_pico'        => self::DIAS[$diaTop],
                'pct_venta_horas_pico' => $pctPico,
                'horas_operacion' => count($horasActivas),
            ],
            'heatmap'   => $this->heatmapSalida($matriz, $horasActivas),
            'horas_pico'    => array_map(fn ($x) => ['hora' => sprintf('%02d:00', $x['hora']), 'tickets' => $x['tickets'], 'total' => $x['total']], $pico),
            'horas_muertas' => array_map(fn ($x) => ['hora' => sprintf('%02d:00', $x['hora']), 'tickets' => $x['tickets'], 'total' => $x['total']], $muertas),
            'sugerencia_turnos' => $confiable ? $this->sugerirTurnos($porHora, $horasActivas, $personas, $totalTickets) : [],
            'carga_personal'    => $this->cargaPersonal($cid, $desde),
            'datos'      => $this->avisoDatos($sint, $totalTickets, $confiable),
            'parametros' => ['meses' => $meses, 'personas' => $personas],
            'generado_en' => now()->toDateTimeString(),
            '_ai' => false,
        ];
    }

    /**
     * Detecta la hora de reloj exacta que se repite de forma imposible.
     * Una botica real reparte sus ventas por todo el minutero; que el 10% o más
     * caiga en el mismo segundo solo pasa con cargas masivas (migraciones,
     * importación de Excel), que graban una hora por defecto.
     *
     * @return array{hora:string,tickets:int,pct:float}|null
     */
    private function horaSintetica(int $cid, $desde): ?array
    {
        try {
            $total = (int) DB::selectOne(
                "SELECT COUNT(*) AS n FROM sales
                  WHERE company_id = ? AND {$this->notVoid()} AND created_at >= ?",
                [$cid, $desde]
            )->n;
            if ($total < 50) return null;

            $top = DB::selectOne(
                "SELECT to_char(created_at,'HH24:MI:SS') AS hora, COUNT(*) AS n
                   FROM sales
                  WHERE company_id = ? AND {$this->notVoid()} AND created_at >= ?
                  GROUP BY 1 ORDER BY n DESC LIMIT 1",
                [$cid, $desde]
            );
            if (! $top) return null;

            $pct = ((int) $top->n) / $total;
            if ($pct < 0.10) return null;   // reparto normal: nada que excluir

            return ['hora' => $top->hora, 'tickets' => (int) $top->n, 'pct' => round($pct * 100, 1)];
        } catch (\Throwable $e) {
            Log::warning('staff-planner horaSintetica: ' . $e->getMessage());
            return null;
        }
    }

    /** Qué se excluyó y si el resultado se puede usar para mover turnos. */
    private function avisoDatos(?array $sint, int $ticketsReales, bool $confiable): array
    {
        $out = ['confiable' => $confiable, 'tickets_analizados' => $ticketsReales, 'excluidas' => 0];

        if ($sint) {
            $out['excluidas'] = $sint['tickets'];
            $out['hora_excluida'] = substr($sint['hora'], 0, 5);
            $out['aviso'] = "Se dejaron fuera {$sint['tickets']} ventas ({$sint['pct']}% del total) que están grabadas "
                . "todas a las " . substr($sint['hora'], 0, 5) . " en punto: esa es la hora por defecto de una importación, "
                . "no la hora en que vino el cliente. El análisis usa solo las ventas con hora real de caja.";
        }

        if (! $confiable) {
            $out['motivo'] = "Quedan {$ticketsReales} ventas con hora real, muy pocas para deducir cuándo se llena tu local. "
                . 'Por eso no se propone ningún turno: mover el horario de tu gente con este dato sería adivinar. '
                . 'A medida que el punto de venta registre más ventas, esta sección se activa sola.';
        }

        return $out;
    }

    /** Matriz lista para pintar: solo las horas en que se opera. */
    private function heatmapSalida(array $matriz, array $horasActivas): array
    {
        $out = ['horas' => array_map(fn ($h) => sprintf('%02d:00', $h), $horasActivas), 'filas' => []];
        $max = 0;
        foreach ($matriz as $d => $horas) {
            foreach ($horasActivas as $h) $max = max($max, $horas[$h]['tickets']);
        }
        // Lunes primero: el domingo (dow=0) se manda al final, que es como se lee un horario.
        $orden = [1, 2, 3, 4, 5, 6, 0];
        foreach ($orden as $d) {
            $celdas = [];
            foreach ($horasActivas as $h) {
                $t = $matriz[$d][$h]['tickets'];
                $celdas[] = [
                    'tickets'    => $t,
                    'total'      => $matriz[$d][$h]['total'],
                    'intensidad' => $max > 0 ? round($t / $max, 3) : 0,   // 0..1 para el color
                ];
            }
            $out['filas'][] = ['dia' => self::DIAS[$d], 'celdas' => $celdas];
        }
        $out['max_tickets'] = $max;
        return $out;
    }

    /**
     * Reparte las personas disponibles según la demanda de cada franja.
     * Es una PROPUESTA: siempre deja al menos 1 persona en horario de atención.
     */
    private function sugerirTurnos(array $porHora, array $horasActivas, int $personas, int $totalTickets): array
    {
        if (! $horasActivas || $totalTickets <= 0) return [];
        $prom = $totalTickets / max(1, count($horasActivas));

        $out = [];
        foreach ($horasActivas as $h) {
            $t = $porHora[$h]['tickets'];
            $ratio = $prom > 0 ? $t / $prom : 0;
            // Franjas muy por encima del promedio piden refuerzo; el resto, mínimo 1.
            if ($ratio >= 1.5)      $sug = min($personas, max(2, (int) ceil($personas * 0.9)));
            elseif ($ratio >= 1.0)  $sug = min($personas, max(1, (int) round($personas * 0.7)));
            else                    $sug = 1;
            $out[] = [
                'hora'      => sprintf('%02d:00', $h),
                'tickets'   => $t,
                'carga'     => round($ratio, 2),   // 1.0 = demanda promedio
                'personas'  => $sug,
                'nivel'     => $ratio >= 1.5 ? 'alta' : ($ratio >= 1.0 ? 'media' : 'baja'),
            ];
        }
        return $out;
    }

    /**
     * Carga por persona. Se omite si hay un solo usuario registrando ventas:
     * con uno solo el dato no aporta y podría leerse como una evaluación.
     */
    private function cargaPersonal(int $cid, $desde): array
    {
        try {
            if (! Schema::hasColumn('sales', 'user_id')) {
                return ['disponible' => false, 'motivo' => 'Las ventas no registran quién las atendió.', 'items' => []];
            }
            $rows = DB::select(
                "SELECT s.user_id, COALESCE(u.name,'(sin nombre)') AS nombre,
                        COUNT(*) AS tickets, COALESCE(SUM(s.total),0) AS total
                   FROM sales s
                   LEFT JOIN users u ON u.id = s.user_id
                  WHERE s.company_id = ? AND {$this->notVoid('s')} AND s.created_at >= ? AND s.user_id IS NOT NULL
                  GROUP BY 1,2 ORDER BY tickets DESC",
                [$cid, $desde]
            );
            if (count($rows) < 2) {
                return [
                    'disponible' => false,
                    'motivo' => 'Todas las ventas del periodo figuran a nombre de un solo usuario, así que comparar carga no diría nada. '
                              . 'Esta sección se activa sola cuando más personas registren ventas.',
                    'items' => [],
                ];
            }
            return [
                'disponible' => true,
                'items' => array_map(fn ($r) => [
                    'persona' => $r->nombre,
                    'tickets' => (int) $r->tickets,
                    'total'   => round((float) $r->total, 2),
                ], $rows),
            ];
        } catch (\Throwable $e) {
            Log::warning('staff-planner cargaPersonal: ' . $e->getMessage());
            return ['disponible' => false, 'motivo' => 'No se pudo calcular.', 'items' => []];
        }
    }

    private function narrarResumen(array &$d, int $meses): ?string
    {
        $k = $d['kpis'];

        // Sin datos de hora fiables no se narra una recomendación: sonaría
        // segura y detrás de un cambio de turno hay personas.
        if (empty($d['datos']['confiable'])) {
            return $d['datos']['motivo']
                ?? 'Todavía no hay suficientes ventas con hora real de caja para recomendar turnos.';
        }
        $texto = $this->narrate(
            'jefe de operaciones de una botica peruana',
            [
                'meses'            => $meses,
                'hora_pico'        => $k['hora_pico'],
                'dia_pico'         => $k['dia_pico'],
                'pct_venta_pico'   => $k['pct_venta_horas_pico'],
                'horas_operacion'  => $k['horas_operacion'],
                'horas_muertas'    => array_slice(array_column($d['horas_muertas'], 'hora'), 0, 3),
            ],
            'En 2-3 frases: cuándo conviene reforzar el mostrador y qué franjas están flojas. '
            . 'Enfócate en cubrir mejor la demanda, NUNCA en recortar personal. Español peruano, sin inventar cifras.'
        );
        if ($texto) { $d['_ai'] = true; return $texto; }

        return "Tu hora más movida es {$k['hora_pico']} y tu mejor día es {$k['dia_pico']}. "
            . "Las 5 horas pico concentran el {$k['pct_venta_horas_pico']}% de la venta: ahí conviene tener el mostrador reforzado.";
    }

    private function vacio(int $meses, int $personas): array
    {
        return [
            'kpis' => ['tickets_periodo' => 0, 'venta_periodo' => 0, 'hora_pico' => '—', 'dia_pico' => '—',
                       'pct_venta_horas_pico' => 0, 'horas_operacion' => 0],
            'heatmap' => ['horas' => [], 'filas' => [], 'max_tickets' => 0],
            'horas_pico' => [], 'horas_muertas' => [], 'sugerencia_turnos' => [],
            'carga_personal' => ['disponible' => false, 'motivo' => 'Sin ventas en el periodo.', 'items' => []],
            'datos' => ['confiable' => false, 'tickets_analizados' => 0, 'excluidas' => 0,
                        'motivo' => 'No hay ventas con hora real en el periodo elegido.'],
            'parametros' => ['meses' => $meses, 'personas' => $personas],
            'generado_en' => now()->toDateTimeString(), '_ai' => false,
            'nota' => 'No hay ventas en el periodo elegido.',
        ];
    }
}
