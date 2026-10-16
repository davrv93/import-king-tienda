<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\QaSnapshot;
use App\Services\ApiServiceSmoke;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Artisan;

/**
 * QA Hub: expone la última corrida de la matriz de pruebas, su histórico y el
 * manifest. Solo lectura para administradores, salvo dos disparos: el consumo
 * de servicios (`runServices`, sin Chrome) y la matriz (`run`, apagado salvo
 * que la instancia lo habilite con QA_RUNNER_ENABLED porque lanza Chrome).
 */
class QaController extends Controller
{
    public function results()
    {
        $snapshot = QaSnapshot::query()
            ->orderByDesc('generado')
            ->orderByDesc('id')
            ->first();

        return response()->json([
            'ok' => true,
            'snapshot' => $snapshot,
            'ejecutable' => (bool) (config('qa.runner_enabled') || config('qa.watcher_enabled')),
        ]);
    }

    /**
     * GET /qa/services — último consumo de servicios (solo lectura).
     *
     * Lo dispara la clave maestra (`POST /superadmin/qa/services/run`); aquí
     * solo se lee para el panel de pruebas. Devuelve `servicio: null` si nunca
     * se ha corrido, y eso la pantalla lo dice, no lo pinta verde.
     */
    public function services(ApiServiceSmoke $smoke)
    {
        return response()->json(['ok' => true, 'servicio' => $smoke->leer()]);
    }

    /**
     * GET /qa/services/progress — avance de la corrida en curso.
     *
     * El modal del panel lo consulta mientras el POST de `runServices` sigue
     * corriendo, para pintar el porcentaje. No sirve el reporte: eso ya lo hace
     * `services` cuando el POST termina.
     */
    public function servicesProgress(ApiServiceSmoke $smoke)
    {
        return response()->json(['ok' => true, 'progreso' => $smoke->progreso()]);
    }

    /**
     * GET /qa/services/config — intervalo de consumo automático (minutos).
     * PUT /qa/services/config — lo fija el usuario. 0 = apagado.
     */
    public function servicesConfig(ApiServiceSmoke $smoke)
    {
        return response()->json(['ok' => true, 'config' => $smoke->config()]);
    }

    public function saveServicesConfig(Request $request, ApiServiceSmoke $smoke)
    {
        $auto = filter_var($request->input('auto', false), FILTER_VALIDATE_BOOLEAN);
        $min = (int) $request->input('intervalo_minutos', 0);
        $min = max(0, min(1440, $min));

        return response()->json([
            'ok' => true,
            'config' => $smoke->guardarConfig(['auto' => $auto, 'intervalo_minutos' => $min]),
        ]);
    }

    public function history()
    {
        $items = QaSnapshot::query()
            ->orderByDesc('id')
            ->limit(20)
            ->get(['id', 'generado', 'motor', 'base', 'host', 'resumen']);

        return response()->json(['ok' => true, 'items' => $items]);
    }

    public function manifest()
    {
        $path = config('qa.manifest');
        if (! is_file($path)) {
            return response()->json(['ok' => false, 'message' => 'Manifest no encontrado en el servidor.'], 404);
        }
        $json = json_decode(file_get_contents($path), true);
        if (! is_array($json)) {
            return response()->json(['ok' => false, 'message' => 'Manifest inválido.'], 500);
        }
        return response()->json(['ok' => true, 'manifest' => $json]);
    }

    /**
     * POST /qa/seed — reinicia los datos de prueba (empresa `botica-qa`).
     *
     * POR QUÉ EXISTE: la matriz tiene casos que CONSUMEN estado —una venta
     * descuenta lotes y stock de sucursal, un cierre deja la caja cerrada, un
     * pedido entregado libera al repartidor—. Sin poder volver al punto de
     * partida, la segunda corrida mide el desgaste de la primera y el verde
     * deja de significar algo. Los specs lo llaman al empezar y así cada
     * corrida parte del mismo escenario.
     *
     * Apagado por defecto (QA_SEED_ENABLED): en producción esto no se enciende.
     */
    public function seed(Request $request)
    {
        if (! config('qa.seed_enabled')) {
            return response()->json([
                'ok' => false,
                'message' => 'El reinicio de datos de prueba está apagado en esta instancia. Enciende QA_SEED_ENABLED o corre los seeders a mano.',
            ], 403);
        }

        $salida = [];
        foreach (['Database\\Seeders\\QaDemoSeeder', 'Database\\Seeders\\QaCasosSeeder'] as $clase) {
            try {
                Artisan::call('db:seed', ['--class' => $clase, '--force' => true]);
                $salida[] = trim(Artisan::output());
            } catch (\Throwable $e) {
                return response()->json([
                    'ok' => false,
                    'message' => "No se pudo sembrar {$clase}: " . $e->getMessage(),
                    'output' => $salida,
                ], 500);
            }
        }

        return response()->json(['ok' => true, 'output' => $salida]);
    }

    /**
     * POST /qa/services/run — el administrador dispara el consumo desde el panel.
     *
     * POR QUÉ: el panel es la cara del sistema para el dueño, y «ejecutar las
     * pruebas» no puede exigir un curl con una llave que —a propósito— nunca
     * entra al navegador. La autorización la da el middleware (oauth + tenant +
     * role:admin); la empresa la fija el tenant del usuario autenticado, NUNCA
     * el payload, así que un admin no puede barrer los servicios de otra
     * empresa.
     *
     * Es el mismo consumo solo-GET e in-process de ApiServiceSmoke: no escribe
     * nada que un GET no escriba ya. El candado del servicio impide dos corridas
     * a la vez y el techo del contenedor (300 s) cubre el ~1 min real.
     */
    public function runServices(Request $request, ApiServiceSmoke $smoke)
    {
        $tenant = $request->attributes->get('tenant') ?: (app()->bound('tenant') ? app('tenant') : null);
        $opciones = [];
        if ($tenant && ! empty($tenant->slug)) {
            $opciones['slug'] = $tenant->slug;
        } elseif ($request->user() && ! empty($request->user()->company_id)) {
            $opciones['company_id'] = (int) $request->user()->company_id;
        }
        // El botón del panel avisa siempre al gerente (WhatsApp + correo).
        $opciones['avisar'] = 'manual';

        $reporte = $smoke->correr($opciones);
        $estado = ($reporte['ocupado'] ?? false) ? 409 : (($reporte['ok'] ?? false) ? 200 : 422);

        return response()->json($reporte, $estado);
    }

    public function run(Request $request)
    {
        if (config('qa.watcher_enabled')) {
            return $this->encolarMatriz($request);
        }

        if (! config('qa.runner_enabled')) {
            return response()->json([
                'ok' => false,
                'message' => 'La ejecución está apagada en esta instancia. Enciende QA_RUNNER_ENABLED o corre el runner fuera y usa qa:import.',
            ], 403);
        }

        $args = [];
        if ($m = $request->input('module')) $args['--module'] = $m;
        if ($e = $request->input('engine')) $args['--engine'] = $e;
        if ($b = $request->input('base'))   $args['--base'] = $b;

        $code = Artisan::call('qa:run', $args);
        $output = Artisan::output();

        return response()->json([
            'ok'     => $code === 0,
            'exit'   => $code,
            'output' => mb_substr($output, -6000),
        ], $code === 0 ? 200 : 500);
    }

    /**
     * Deja el trabajo para el vigilante del host y devuelve enseguida.
     *
     * POR QUÉ NO SE CORRE AQUÍ: el backend es un contenedor sin Chrome ni node.
     * El host los tiene (Chrome real + node) y un cron cada minuto procesa este
     * fichero: siembra `botica-qa` (QaDemoSeeder + QaCasosSeeder), corre la
     * matriz y hace `qa:import` del reporte. El panel consulta `runProgress`
     * mientras tanto. Un `flock` en el vigilante impide dos corridas a la vez;
     * aquí se rechaza si ya hay una en curso.
     */
    private function encolarMatriz(Request $request)
    {
        $job = config('qa.job');
        $est = $this->leerEstado();
        if (($est['fase'] ?? null) && ! in_array($est['fase'], ['done', 'error'], true)) {
            return response()->json(['ok' => false, 'message' => 'Ya hay una corrida de la matriz en curso.'], 409);
        }

        $trabajo = array_filter([
            'engine' => $request->input('engine'),
            'module' => $request->input('module'),
            'base'   => $request->input('base'),
        ], fn ($v) => $v !== null && $v !== '');
        $trabajo['solicitado'] = now()->toIso8601String();
        $trabajo['por'] = optional($request->user())->email;

        @mkdir(dirname($job), 0775, true);
        if (! @file_put_contents($job, json_encode($trabajo, JSON_PRETTY_PRINT))) {
            return response()->json(['ok' => false, 'message' => 'No se pudo encolar la matriz en el servidor.'], 500);
        }
        @chmod($job, 0664);

        return response()->json(['ok' => true, 'encolado' => true, 'message' => 'La matriz se ejecutará en el servidor.'], 202);
    }

    /** GET /qa/run/progress — avance que deja el vigilante del host. */
    public function runProgress()
    {
        return response()->json(['ok' => true, 'progreso' => $this->leerEstado()]);
    }

    /**
     * GET /qa/run/stream — el avance de la matriz, en vivo, por SSE.
     *
     * POR QUÉ NO SEGUIR CON EL SONDEO: el panel preguntaba cada 2,5 s. Entre
     * pregunta y pregunta el usuario ve una barra congelada, y en una corrida de
     * cinco minutos son 120 peticiones para enterarse de 48 cambios. Aquí el
     * servidor habla cuando hay algo que decir.
     *
     * EL TRABAJO LO SIGUE HACIENDO EL VIGILANTE DEL HOST. Esto solo mira el
     * fichero de estado que él deja y lo reenvía cuando cambia: si este proceso
     * muere, la matriz sigue corriendo igual y el panel puede volver a
     * conectarse o caer al sondeo de siempre.
     *
     * TOPE DE DIEZ MINUTOS, y no por capricho: cada conexión ocupa un worker de
     * PHP-FPM mientras dure, y esta máquina tiene 2 GiB y pocos. Al agotarse se
     * cierra con un evento `timeout` y el panel reconecta — que es más barato
     * que un worker retenido para siempre por una pestaña que alguien dejó
     * abierta.
     *
     * `X-Accel-Buffering: no` es obligatorio: sin esa cabecera nginx guarda los
     * trozos hasta llenar su búfer y el «tiempo real» llega en un bloque al
     * final, que es justo lo contrario de lo que se quiere.
     */
    public function runStream(Request $request)
    {
        // TOPE CORTO A PROPÓSITO: 45 segundos, no diez minutos.
        //
        // Cada conexión abierta RETIENE UN WORKER DE PHP-FPM mientras dure, y
        // aquí `pm.max_children = 5`. Con el tope largo que tenía esto al
        // principio, dos pestañas con el panel abierto se comían dos de los
        // cinco workers durante diez minutos y el backend dejaba de responder a
        // todo lo demás — se vio el 20-09-2026 probando este mismo endpoint:
        // `/api/health` contestaba en 0,9 s y el stream se quedaba colgado sin
        // emitir, porque no quedaban workers libres.
        //
        // Con 45 s el panel reconecta solo (el front lo hace en bucle mientras
        // la corrida siga) y entre reconexión y reconexión el worker vuelve al
        // grupo. Se pierde un parpadeo de nada y se gana que la instancia no se
        // quede sin sitio para atender ventas.
        $tope = (int) $request->input('tope', 45);
        $tope = max(10, min($tope, 60));

        return response()->stream(function () use ($tope) {
            $emitir = function (string $evento, array $datos) {
                echo 'event: ' . $evento . "\n";
                echo 'data: ' . json_encode($datos, JSON_UNESCAPED_UNICODE) . "\n\n";
                // Dos vaciados: el búfer de PHP y el de la petición. Sin ambos,
                // el trozo se queda esperando a que se llene algo.
                if (ob_get_level() > 0) @ob_flush();
                @flush();
            };

            $inicio = time();
            $ultimaFirma = null;
            $ultimoLatido = time();

            $emitir('abierto', ['ts' => now()->toIso8601String()]);

            while (true) {
                if (connection_aborted()) break;

                $estado = $this->leerEstado();
                $firma = md5(json_encode($estado));

                if ($firma !== $ultimaFirma) {
                    $ultimaFirma = $firma;
                    $ultimoLatido = time();
                    $emitir('progreso', ['progreso' => $estado]);

                    // Fase final: se dice y se cierra. Dejar la conexión abierta
                    // después de «done» solo retiene un worker sin nada que decir.
                    $fase = (string) ($estado['fase'] ?? '');
                    if (in_array($fase, ['done', 'error'], true)) {
                        $emitir('fin', ['fase' => $fase, 'progreso' => $estado]);
                        break;
                    }
                }

                // Latido cada 15 s: mantiene viva la conexión y deja que el
                // navegador note la caída si el servidor se fue.
                if (time() - $ultimoLatido >= 15) {
                    $ultimoLatido = time();
                    $emitir('latido', ['ts' => now()->toIso8601String()]);
                }

                if (time() - $inicio >= $tope) {
                    $emitir('timeout', ['segundos' => $tope]);
                    break;
                }

                usleep(700000);
            }
        }, 200, [
            'Content-Type' => 'text/event-stream; charset=utf-8',
            'Cache-Control' => 'no-cache, no-store, must-revalidate',
            'Connection' => 'keep-alive',
            'X-Accel-Buffering' => 'no',
        ]);
    }

    private function leerEstado(): array
    {
        $path = config('qa.job_status');
        if (! is_file($path)) {
            return [];
        }
        $json = json_decode((string) @file_get_contents($path), true);
        return is_array($json) ? $json : [];
    }
}
