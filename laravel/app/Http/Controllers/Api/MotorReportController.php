<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Estadistica de la migracion PHP -> Go, para decidir con datos si el motor
 * nuevo se puede dejar encendido.
 *
 * Dos preguntas, dos fuentes, y NO se parecen en nada:
 *
 *   GET /reports/motor/ventas      ¿Vendio bien?  -> columna `sales.motor`.
 *                                  Es GLOBAL por construccion: la escriben los
 *                                  dos motores en cada venta, venga del cajero
 *                                  que venga.
 *
 *   GET /reports/motor/peticiones  ¿Aguanta?      -> contadores del pod Go.
 *                                  Tambien global. Si el pod no los publica
 *                                  todavia, se dice; no se devuelven ceros.
 *
 * ── LA REGLA QUE GOBIERNA ESTE FICHERO ──────────────────────────────────────
 *
 * UN CERO NO ES UN DATO.
 *
 * Cuando una cifra no se puede calcular, este controlador devuelve `null` y un
 * motivo en castellano, nunca 0. «Go vendio 0» y «todavia no se sabe quien
 * vendio» llevan a decisiones opuestas, y solo una de las dos suele ser cierta.
 * El front esta escrito contra esa distincion (core/motorContrato.js).
 *
 * ── SOLO LECTURA ────────────────────────────────────────────────────────────
 *
 * Aqui no se escribe nada, no se toca nginx y no se reinicia nada. Dos SELECT
 * y, como mucho, una peticion HTTP al pod con un tiempo de espera corto.
 */
class MotorReportController extends Controller
{
    /** Valores del contrato. Ver la migracion 2026_09_11_000200_add_motor_to_sales. */
    private const MOTORES = ['go', 'php'];

    // ════════════════════════════════════════════════════════════════════════
    // 1 · VENTAS POR MOTOR
    // ════════════════════════════════════════════════════════════════════════

    /** GET /api/reports/motor/ventas?fecha=YYYY-MM-DD&desde=HH:MM&hasta=HH:MM */
    public function ventas(Request $request)
    {
        $companyId = $this->empresaId($request);
        [$fecha, $desde, $hasta] = $this->franja($request);

        // Instancia sin migrar: la pregunta no se puede responder. Se dice.
        if (! Schema::hasColumn('sales', 'motor')) {
            return response()->json([
                'fuente'           => 'sales.motor',
                'marca_disponible' => false,
                'motivo'           => 'La columna sales.motor no existe en esta instancia: la migracion '
                                    . '2026_09_11_000200_add_motor_to_sales todavia no ha pasado aqui.',
                'ventas_marcadas'  => null,
                'franja'           => compact('fecha', 'desde', 'hasta'),
            ]);
        }

        $reloj = $this->diagnosticoDeReloj($companyId);

        // `created_at` es `timestamp` SIN zona y los dos motores lo escriben con
        // relojes distintos (ver diagnosticoDeReloj). Esta expresion es la hora
        // de pared de Lima para las filas de cada motor, corrigiendo las de Go
        // solo si se ha DETECTADO el desfase — nunca por si acaso.
        $hora = $reloj['pod_escribe_en_utc']
            ? "CASE WHEN s.motor = 'go'
                    THEN (s.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Lima')
                    ELSE s.created_at END"
            : 's.created_at';

        $base = DB::table('sales as s')
            ->where('s.company_id', $companyId)
            ->whereRaw("($hora)::date = ?", [$fecha])
            ->whereRaw("extract(hour from ($hora)) BETWEEN ? AND ?", [$this->h($desde), $this->h($hasta)]);

        // Un GROUP BY con los tres valores, que es como manda el contrato. NULL
        // sale como 'sin_marcar' y NO se suma a PHP: es «no se sabe», y meterlo
        // en PHP arrastraria todo el historico al motor viejo.
        $filas = (clone $base)
            ->selectRaw("coalesce(s.motor, 'sin_marcar') as motor")
            ->selectRaw('count(*) as ventas')
            ->selectRaw("count(*) filter (where s.status = 'anulado') as anuladas")
            // «Anulada en la primera hora» resta DOS timestamps, y con el desfase
            // de relojes esa resta no significa nada: si la venta la creo el pod
            // (UTC) y la anulo un cajero desde PHP (Lima), la diferencia sale en
            // -5 h y la condicion se cumple SIEMPRE. Saldrian todas las ventas de
            // Go como anuladas al instante — un dato falso y alarmante.
            // Mientras los relojes no coincidan, esta cifra no se calcula.
            ->selectRaw($reloj['pod_escribe_en_utc']
                ? 'NULL::bigint as anuladas_1h'
                : "count(*) filter (where s.status = 'anulado'
                     and s.cancelled_at is not null
                     and s.cancelled_at >= s.created_at
                     and s.cancelled_at - s.created_at < interval '1 hour') as anuladas_1h")
            ->selectRaw('coalesce(sum(s.total), 0) as importe')
            ->selectRaw('coalesce(sum(s.discount_total), 0) as descuento')
            ->selectRaw('count(*) filter (where s.discount_total > 0) as con_descuento')
            ->groupBy('motor')
            ->get()
            ->keyBy('motor');

        $lineas = $this->lineasPorVenta($base);

        $por = [];
        foreach (self::MOTORES as $m) {
            $f = $filas->get($m);
            $n = (int) ($f->ventas ?? 0);
            $por[$m] = [
                // `exitos` = ventas que el servidor dio por creadas. Las anuladas
                // van APARTE: una venta anulada se creo bien y se deshizo despues.
                'exitos'          => $n,
                // El denominador NO esta aqui, y es importante que se vea: en
                // `sales` solo viven los exitos. Ver `denominador` mas abajo.
                'intentos'        => null,
                'anuladas'        => (int) ($f->anuladas ?? 0),
                // null, no 0: «no se puede calcular» y «no hubo ninguna» son
                // cosas distintas, y el panel las pinta distinto.
                'anuladas_1h'     => isset($f->anuladas_1h) ? (int) $f->anuladas_1h : null,
                'tasa_anulacion'  => ($n > 0 && isset($f->anuladas_1h))
                    ? round(((int) $f->anuladas_1h) / $n, 4) : null,
                'tasa_anulacion_total' => $n > 0 ? round(((int) ($f->anuladas ?? 0)) / $n, 4) : null,
                'importe'         => round((float) ($f->importe ?? 0), 2),
                'ticket_promedio' => $n > 0 ? round(((float) ($f->importe ?? 0)) / $n, 2) : null,
                'lineas_por_venta'=> $lineas[$m] ?? null,
                'pct_con_descuento' => $n > 0 ? round(((int) ($f->con_descuento ?? 0)) / $n, 4) : null,
            ];
        }

        $sinMarcar = (int) ($filas->get('sin_marcar')->ventas ?? 0);
        $marcadas  = $por['go']['exitos'] + $por['php']['exitos'];

        return response()->json([
            'fuente'           => 'sales.motor',
            'generado'         => Carbon::now()->toIso8601String(),
            'franja'           => compact('fecha', 'desde', 'hasta'),
            'marca_disponible' => true,
            // El front exige que esto sea > 0 para pintar cifras. Con 0 ensena
            // «aun no hay ventas marcadas por motor», que es lo cierto.
            'ventas_marcadas'  => $marcadas,
            'go'               => $por['go'],
            'php'              => $por['php'],
            'sin_marcar'       => $sinMarcar,
            'reloj'            => $reloj,
            'denominador'      => $this->avisoDeDenominador(),
            'forma'            => $this->formaDeLaVenta($por),
            'horas'            => $this->ventasPorHora($base, $hora),
        ]);
    }

    /**
     * Por que no hay ratio de exito de venta todavia.
     *
     * Un ratio es exitos / INTENTOS, y en `sales` solo hay exitos: cuando
     * SaleController@store rechaza una venta (caja cerrada, stock, credito,
     * validacion) devuelve 422 y no deja rastro en ninguna tabla. Sin
     * denominador no hay ratio, y un ratio inventado sobre el propio numerador
     * daria 100 % siempre — que es la mentira mas comoda de todas.
     */
    private function avisoDeDenominador(): array
    {
        return [
            'disponible' => false,
            'motivo'     => 'En `sales` solo viven las ventas que salieron bien. Los intentos fallidos '
                          . '(caja cerrada, stock insuficiente, credito excedido, validacion) se '
                          . 'contestan con 422 y no se guardan en ninguna tabla, asi que el ratio de '
                          . 'exito de venta no se puede calcular todavia.',
            'como_se_consigue' => 'Registrar el intento fallido en `sale_audit_events` con event="failed" '
                          . 'desde el catch de SaleController@store. Solo se escribe en el camino de '
                          . 'ERROR, que es raro, asi que no anade coste a la venta que sale bien.',
        ];
    }

    /**
     * LOS DOS MOTORES ESCRIBEN `created_at` CON RELOJES DISTINTOS.
     *
     * Laravel usa `config/app.php` => 'America/Lima', asi que guarda la hora de
     * pared de Lima. El pod pasa un `time.Time` por pgx, que codifica el
     * INSTANTE: en una columna `timestamp` SIN zona eso aterriza como hora UTC.
     * Cinco horas de diferencia en la misma columna, y nada las reconcilia.
     *
     * Para un panel que corta por horas eso es veneno: las ventas de Go
     * apareceran cinco horas mas tarde de lo que ocurrieron, y alguien leera
     * que el motor nuevo vende de madrugada.
     *
     * Aqui NO se da por supuesto: se MIDE. Si la venta mas nueva de Go cae en el
     * futuro respecto del reloj de Laravel, los relojes no coinciden. El arreglo
     * de verdad es en el pod (escribir la hora de Lima, o pasar la columna a
     * timestamptz); esto solo permite que la pantalla no mienta mientras tanto.
     */
    private function diagnosticoDeReloj($companyId): array
    {
        $maxGo = DB::table('sales')->where('company_id', $companyId)
            ->where('motor', 'go')->max('created_at');
        $maxPhp = DB::table('sales')->where('company_id', $companyId)
            ->where('motor', 'php')->max('created_at');
        $ahora = Carbon::now();

        // Una hora de margen: no hace falta afinar para distinguir 0 de 5.
        $enUtc = $maxGo !== null && Carbon::parse($maxGo)->gt($ahora->copy()->addHour());

        return [
            'pod_escribe_en_utc'   => $enUtc,
            'correccion_aplicada'  => $enUtc ? "created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Lima' (solo filas motor='go')" : null,
            'ultima_venta_go'      => $maxGo,
            'ultima_venta_php'     => $maxPhp,
            'ahora_lima'           => $ahora->toIso8601String(),
            // Lo que el desfase se lleva por delante, ademas del corte por horas.
            'anuladas_1h_no_calculable' => $enUtc,
            'explicacion'          => $enUtc
                ? 'La venta mas reciente del motor Go tiene una hora POSTERIOR al reloj de la aplicacion. '
                . 'El pod escribe `created_at` en UTC y Laravel en hora de Lima, sobre una columna '
                . '`timestamp` sin zona. Esta pantalla corrige el desfase para poder cortar por horas, '
                . 'pero el arreglo va en el pod: la base sigue guardando dos relojes distintos.'
                : null,
        ];
    }

    /** Lineas por venta: se saca de `sale_items`, no de `sales`. */
    private function lineasPorVenta($base): array
    {
        if (! Schema::hasTable('sale_items')) return [];
        $filas = (clone $base)
            ->join('sale_items as i', 'i.sale_id', '=', 's.id')
            ->selectRaw("coalesce(s.motor, 'sin_marcar') as motor")
            ->selectRaw('count(i.id)::float / greatest(count(distinct s.id), 1) as lineas')
            ->groupBy('motor')->get();
        $out = [];
        foreach ($filas as $f) $out[$f->motor] = round((float) $f->lineas, 2);
        return $out;
    }

    /**
     * «Lo que un ratio no ve»: dos ventas pueden completarse las dos y no ser la
     * misma venta. Si Go cobra menos por ticket o deja de aplicar promociones,
     * no falla ni una vez y aun asi esta rompiendo el negocio.
     */
    private function formaDeLaVenta(array $por): array
    {
        $campos = [
            ['ticket_promedio',   'Ticket promedio',        'moneda'],
            ['lineas_por_venta',  'Lineas por venta',       'numero'],
            ['pct_con_descuento', 'Con descuento aplicado', 'pct'],
        ];
        $out = [];
        foreach ($campos as [$clave, $etiqueta, $formato]) {
            $g = $por['go'][$clave] ?? null;
            $p = $por['php'][$clave] ?? null;
            $out[] = [
                'clave'         => $clave,
                'etiqueta'      => $etiqueta,
                'go'            => $g,
                'php'           => $p,
                'formato'       => $formato,
                // null y no 0 cuando falta un lado: sin las dos mitades no hay
                // comparacion, y un 0 % diria «iguales».
                'variacion_pct' => ($g !== null && $p !== null && $p > 0)
                    ? round((($g - $p) / $p) * 100, 1) : null,
            ];
        }
        return $out;
    }

    private function ventasPorHora($base, string $hora): array
    {
        $filas = (clone $base)
            ->selectRaw("extract(hour from ($hora))::int as h")
            ->selectRaw("coalesce(s.motor, 'sin_marcar') as motor")
            ->selectRaw('count(*) as n')
            ->groupByRaw("1, 2")->orderByRaw('1')->get();

        $porHora = [];
        foreach ($filas as $f) {
            $k = str_pad((string) $f->h, 2, '0', STR_PAD_LEFT);
            $porHora[$k] ??= ['hora' => $k, 'go' => 0, 'php' => 0, 'sin_marcar' => 0];
            $porHora[$k][$f->motor] = (int) $f->n;
        }
        ksort($porHora);
        return array_values($porHora);
    }

    // ════════════════════════════════════════════════════════════════════════
    // 2 · PETICIONES POR MOTOR
    // ════════════════════════════════════════════════════════════════════════

    /**
     * GET /api/reports/motor/peticiones?fecha=&desde=&hasta=
     *
     * ── DE DONDE SALEN, Y POR QUE NO DE OTRO SITIO ──────────────────────────
     *
     * Del registro de acceso del borde, con dos campos anadidos al `log_format`
     * (`$sent_http_x_pjg_motor` y `$upstream_status`) y un recolector de root
     * que lo agrega cada 5 minutos en `storage/app/motor/`.
     *
     * Es la UNICA fuente que ve los DOS motores. Se evaluo poner contadores en
     * el pod —mas barato y sin tocar el borde— y se descarto como fuente
     * principal: el pod solo ve lo que se le enruta, asi que habria ratio de Go
     * y nada con que compararlo, ni columna de control en la tabla de fallos.
     *
     * `$upstream_status` es lo que hace util al rebote: con el respaldo, nginx
     * escribe los dos saltos ("404, 200"), y el primero es lo que contesto Go
     * DE VERDAD antes de que PHP tapara el agujero.
     *
     * ── LA FRESCURA ES PARTE DEL DATO ───────────────────────────────────────
     *
     * Si el cron muere, los ficheros del dia siguen ahi y la pantalla pintaria
     * una grafica vieja como si fuera de ahora. Por eso el recolector deja un
     * latido en `estado.json` en CADA pasada, salga bien o mal, y aqui se
     * publica. «No pasa nada» y «no me estoy enterando» no se parecen, y solo
     * una de las dos justifica dejar el motor encendido.
     */
    public function peticiones(Request $request)
    {
        [$fecha, $desde, $hasta] = $this->franja($request);
        $marco = [
            'fuente'   => 'registro del borde (log_format pjgmotor)',
            'franja'   => compact('fecha', 'desde', 'hasta'),
            'frescura' => $this->frescura(),
        ];

        $dia = $this->leerAgregado($fecha);
        if ($dia === null) {
            return response()->json($marco + [
                'disponible' => false,
                'motivo'     => $this->porQueNoHayDatos($fecha),
            ]);
        }

        $gInt = $gOk = $reb = $rebOk = $pInt = $pOk = $desc = 0;
        $horas = [];
        for ($h = $this->h($desde); $h <= $this->h($hasta); $h++) {
            $k = str_pad((string) $h, 2, '0', STR_PAD_LEFT);
            $c = $dia['horas'][$k] ?? null;
            if (! $c) continue;

            $go  = (int) ($c['go']['n'] ?? 0);       $goOk  = (int) ($c['go']['ok'] ?? 0);
            $rb  = (int) ($c['respaldo']['n'] ?? 0); $rbOk  = (int) ($c['respaldo']['ok_usuario'] ?? 0);
            $php = (int) ($c['php']['n'] ?? 0);      $phpOk = (int) ($c['php']['ok'] ?? 0);

            // El denominador de Go INCLUYE los rebotes: una peticion que se le
            // enruto y acabo sirviendo PHP es un fallo suyo. Que el respaldo la
            // rescatara evita la queja del cajero; no arregla el motor.
            $gi = $go + $rb;
            $gInt += $gi; $gOk += $goOk; $reb += $rb; $rebOk += $rbOk;
            $pInt += $php; $pOk += $phpOk; $desc += (int) ($c['descartadas'] ?? 0);

            $horas[] = [
                'hora' => $k,
                'go'   => $gi  ? ['intentos' => $gi,  'exitos' => $goOk,  'ratio' => $goOk / $gi]   : null,
                'php'  => $php ? ['intentos' => $php, 'exitos' => $phpOk, 'ratio' => $phpOk / $php] : null,
            ];
        }

        $total = $gInt + $pInt;
        if ($total === 0) {
            return response()->json($marco + [
                'disponible' => false,
                'motivo'     => 'El recolector tiene datos del ' . $fecha . ', pero ninguna peticion cae '
                              . 'entre ' . $desde . ' y ' . $hasta . '. No es un cero: la franja esta vacia.',
            ]);
        }

        // Los fallos, ya cruzados Go contra PHP en la MISMA ruta y el MISMO
        // codigo. Sin esa columna de control la tabla acusaria al motor nuevo de
        // todo lo que ya estaba roto.
        $dePhp = [];
        foreach (($dia['fallos'] ?? []) as $f) {
            if (($f['motor'] ?? '') === 'php') {
                $dePhp[($f['codigo'] ?? 0) . '|' . ($f['ruta'] ?? '')] = (int) ($f['n'] ?? 0);
            }
        }
        $fallos = [];
        foreach (($dia['fallos'] ?? []) as $f) {
            if (($f['motor'] ?? '') === 'php') continue;
            $esRebote = ($f['motor'] ?? '') === 'respaldo';
            $fallos[] = [
                'ruta'      => (string) ($f['ruta'] ?? ''),
                'codigo'    => $esRebote ? 'rebote' : (int) ($f['codigo'] ?? 0),
                'codigo_go' => (int) ($f['codigo'] ?? 0),
                'en_go'     => (int) ($f['n'] ?? 0),
                'en_php'    => $dePhp[($f['codigo'] ?? 0) . '|' . ($f['ruta'] ?? '')] ?? 0,
                'horas'     => implode(', ', (array) ($f['horas'] ?? [])),
                'rebote'    => $esRebote,
            ];
        }
        usort($fallos, fn ($a, $b) => $b['en_go'] <=> $a['en_go']);

        return response()->json($marco + [
            'disponible' => true,
            'total' => [
                'peticiones'     => $total,
                'por_hora'       => count($horas) ? (int) round($total / count($horas)) : null,
                'cuota_go'       => $gInt / $total,
                'cuota_php'      => $pInt / $total,
                'respaldo'       => $reb,
                'cuota_respaldo' => $gInt ? $reb / $gInt : null,
                'descartadas'    => $desc,
                // Lo que de verdad vio el cajero: el respaldo tapa los rebotes.
                // Convive con el ratio de Go a proposito — confundir las dos es
                // el error que este panel existe para impedir.
                'visto_por_el_usuario' => ($gOk + $rebOk + $pOk) / $total,
                'go'             => ['intentos' => $gInt, 'exitos' => $gOk],
                'php'            => ['intentos' => $pInt, 'exitos' => $pOk],
            ],
            'horas'    => $horas,
            'fallos'   => $fallos,
            'lado_php' => ['disponible' => $pInt > 0, 'motivo' => null],
        ]);
    }

    /** Carpeta donde el recolector deja sus agregados. */
    private function carpeta(): string
    {
        return storage_path('app/motor');
    }

    private function leerAgregado(string $fecha)
    {
        $f = $this->carpeta() . '/' . $fecha . '.json';
        if (! is_readable($f)) return null;
        $d = json_decode((string) @file_get_contents($f), true);
        return (is_array($d) && isset($d['horas'])) ? $d : null;
    }

    /**
     * El latido del recolector.
     *
     * `vigente` se apaga a los 15 minutos: tres periodos del cron. Con uno solo
     * saltaria por cualquier retraso; con mas, media hora de caida pasaria por
     * normal.
     */
    private function frescura(): array
    {
        $f = $this->carpeta() . '/estado.json';
        if (! is_readable($f)) {
            return [
                'vigente' => false, 'ultima_ejecucion' => null, 'hace_minutos' => null, 'ok' => false,
                'motivo' => 'El recolector no ha corrido nunca: no existe storage/app/motor/estado.json.',
            ];
        }
        $e = json_decode((string) @file_get_contents($f), true) ?: [];
        $cuando = $e['ultima_ejecucion'] ?? null;
        $min = null;
        try {
            if ($cuando) $min = (int) floor((int) Carbon::parse($cuando)->diffInSeconds(Carbon::now(), true) / 60);
        } catch (\Throwable $x) { /* una fecha rara no puede tumbar la pantalla */ }

        return [
            'vigente'          => $min !== null && $min <= 15 && (bool) ($e['ok'] ?? false),
            'ultima_ejecucion' => $cuando,
            'hace_minutos'     => $min,
            'ok'               => (bool) ($e['ok'] ?? false),
            'error'            => $e['error'] ?? null,
            'lineas_ultima'    => $e['lineas_leidas'] ?? null,
            'reinicio'         => $e['reinicio'] ?? null,
            'motivo'           => ($min !== null && $min > 15)
                ? 'El recolector no da senales desde hace ' . $min . ' minutos: lo que se ensena puede '
                . 'estar viejo. Revisa el cron de root pjg-medicion-motor.py.'
                : ($e['error'] ?? null),
        ];
    }

    /** Por que no hay datos, distinguiendo tres casos que no se parecen. */
    private function porQueNoHayDatos(string $fecha): string
    {
        if (! is_dir($this->carpeta())) {
            return 'El recolector todavia no esta instalado: no existe storage/app/motor/. Hasta que '
                 . 'corra no hay medicion global de peticiones, y esta pantalla lo dice en vez de '
                 . 'ensenar ceros.';
        }
        if (! is_readable($this->carpeta() . '/estado.json')) {
            return 'La carpeta existe pero el recolector no ha dejado ningun latido: no ha llegado a '
                 . 'correr ni una vez.';
        }
        return 'No hay agregado del ' . $fecha . '. O el recolector empezo despues de ese dia, o ese '
             . 'dia no hubo trafico de API en este vhost.';
    }

    // ════════════════════════════════════════════════════════════════════════

    /** Franja horaria, con valores por omision sensatos y sin reventar. */
    private function franja(Request $request): array
    {
        $fecha = (string) $request->query('fecha', Carbon::now()->toDateString());
        if (! preg_match('/^\d{4}-\d{2}-\d{2}$/', $fecha)) $fecha = Carbon::now()->toDateString();
        $desde = $this->hhmm($request->query('desde'), '00:00');
        $hasta = $this->hhmm($request->query('hasta'), '23:59');
        if ($this->h($hasta) < $this->h($desde)) [$desde, $hasta] = [$hasta, $desde];
        return [$fecha, $desde, $hasta];
    }

    private function hhmm($v, string $x): string
    {
        return preg_match('/^\d{2}:\d{2}$/', (string) $v) ? (string) $v : $x;
    }

    private function h(string $hhmm): int
    {
        return (int) substr($hhmm, 0, 2);
    }

    /** Misma resolucion de empresa que MotorController, a proposito. */
    private function empresaId(Request $request)
    {
        $user = $request->user();
        if ($user && ! empty($user->company_id)) return (int) $user->company_id;
        $slug = $request->header('X-Tenant-Slug');
        if ($slug) {
            return DB::table('companies')->where('slug', strtolower(trim($slug)))
                ->where('is_active', true)->value('id');
        }
        return null;
    }
}
