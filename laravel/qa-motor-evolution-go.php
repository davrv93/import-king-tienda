<?php
/**
 * VERIFICACIÓN DEL ADAPTADOR DE MOTORES (F2 del plan de migración).
 *
 * Ejercita App\Support\WhatsApp contra un evolution-go de verdad, sin arrancar
 * Laravel (stubs mínimos de sus facades). Comprueba el reparto node/go, el
 * token derivado, el alta, la suscripción del webhook, el QR, los envíos, el
 * modo prueba del smoke y la desvinculación, y para terminar lee el LOG DE
 * ACCESOS del servidor Go: es la única prueba de que la petición llegó al
 * endpoint correcto con la credencial correcta.
 *
 *   # 1. base desechable y binario del fork
 *   docker run -d --name evogo-test-pg -e POSTGRES_PASSWORD=root -p 127.0.0.1:5439:5432 postgres:15-alpine
 *   (cd ../../evolution-go && go build -o /tmp/evogo-darwin ./cmd/evolution-go)
 *
 *   # 2. servidor local en 8099 (sin licencia, sin tocar nada de producción)
 *   SERVER_PORT=8099 \
 *   POSTGRES_AUTH_DB='postgresql://postgres:root@127.0.0.1:5439/evogo_auth?sslmode=disable' \
 *   POSTGRES_USERS_DB='postgresql://postgres:root@127.0.0.1:5439/evogo_users?sslmode=disable' \
 *   DATABASE_SAVE_MESSAGES=false CLIENT_NAME=evolution GLOBAL_API_KEY=test-global-key \
 *   WEBHOOK_FILES=false CONNECT_ON_STARTUP=false OS_NAME='Evolution GO' /tmp/evogo-darwin
 *
 *   # 3. el harness (lee /tmp/evogo-server.log: redirigir el servidor ahí)
 *   EVOLUTION_GO_URL=http://127.0.0.1:8099 php qa-motor-evolution-go.php
 *
 * El script sale con código 0 solo si TODO pasa: es el criterio de hecho de F2
 * (ver INFORME_F1_CONTRATO_EVOLUTION_GO.md §7).
 */

namespace Illuminate\Support\Facades {
    class Log
    {
        public static function info($m): void { echo "   [log] {$m}\n"; }
        public static function warning($m): void { echo "   [warn] {$m}\n"; }
    }
    class Schema
    {
        public static function hasTable(string $t): bool { return false; }
        public static function hasColumn(string $t, string $c): bool { return false; }
    }
    class DB
    {
        public static function table($t) { return new \StubQuery(); }
    }
}

namespace App\Support {
    /** GlobalSetting de mentira: el real es un modelo Eloquent y aquí no hay base. */
    class GlobalSetting
    {
        public static function get(string $k, $d = null) { return $GLOBALS['gs'][$k] ?? $d; }
        public static function set(string $k, $v): void { $GLOBALS['gs'][$k] = $v; }
    }
}

namespace {
    use App\Support\WhatsApp;

    class StubQuery
    {
        public function where(...$a) { return $this; }
        public function orderByDesc($c) { return $this; }
        public function value($c) { return null; }
        public function pluck($c) { return []; }
        public function first() { return null; }
        public function exists(): bool { return false; }
    }

    function env($k, $d = null) { $v = getenv($k); return $v === false ? $d : $v; }
    function config($k, $d = null) { return $d; }

    $GLOBALS['gs'] = [
        'whatsapp.c1.enabled'  => '1',
        'whatsapp.c1.instance' => 'botica-adapter-check',
        'whatsapp.c1.destino'  => '986149476',
    ];

    require __DIR__ . '/app/Support/WhatsApp.php';

    $inst = 'botica-adapter-check';

    // Cortafuegos: este script CREA Y BORRA instancias. Si alguien apuntara a
    // producción, se llevaría por delante una instancia real (y con ella la
    // sesión de WhatsApp de una botica). Solo local.
    $goBase = rtrim((string) (env('EVOLUTION_GO_URL') ?: 'http://127.0.0.1:8099'), '/');
    if (! preg_match('#^http://(127\.0\.0\.1|localhost)(:\d+)?$#', $goBase)) {
        fwrite(STDERR, "Solo se ejecuta contra un evolution-go LOCAL.\nEVOLUTION_GO_URL={$goBase}\n");
        exit(2);
    }
    putenv('EVOLUTION_GO_URL=' . $goBase);
    putenv('EVOLUTION_GO_API_KEY=test-global-key');
    putenv('EVOLUTION_GO_TOKEN_SECRET=secreto-de-prueba');
    putenv('EVOLUTION_GO_INSTANCIAS=' . $inst);
    // El "Node" apunta a un puerto cerrado a propósito: si algo se fuera por la
    // rama equivocada, no habría respuesta en vez de una respuesta cómoda.
    putenv('EVOLUTION_URL=http://127.0.0.1:5999');
    putenv('EVOLUTION_API_KEY=clave-node');
    putenv('WHATSAPP_WEBHOOK_TOKEN=tok-hook');
    putenv('WHATSAPP_WEBHOOK_BASE=https://pjgfactsalud.com.pe/innomax');

    /** Sondea el log del servidor hasta ver la línea (gin la escribe al terminar). */
    function esperaLog(string $aguja, int $segundos = 60): bool
    {
        for ($i = 0; $i < $segundos; $i++) {
            if (str_contains(@file_get_contents('/tmp/evogo-server.log') ?: '', $aguja)) return true;
            sleep(1);
        }
        return false;
    }

    function vecesEnLog(string $aguja): int
    {
        return substr_count(@file_get_contents('/tmp/evogo-server.log') ?: '', $aguja);
    }

    $ok = 0; $fail = 0;
    function check(string $titulo, bool $cond, $dato = null): void
    {
        global $ok, $fail;
        $cond ? $ok++ : $fail++;
        echo ($cond ? '  OK   ' : '  FALLA') . "  {$titulo}" . ($dato !== null ? '  → ' . json_encode($dato) : '') . "\n";
    }

    echo "── Reparto de motores ─────────────────────────────────────────\n";
    check("motor de la instancia listada = go", WhatsApp::motorDe($inst) === 'go', WhatsApp::motorDe($inst));
    check("motor de otra instancia = node", WhatsApp::motorDe('venta2') === 'node', WhatsApp::motorDe('venta2'));
    check("token derivado, estable y con prefijo", WhatsApp::tokenGo($inst) === WhatsApp::tokenGo($inst) && str_starts_with(WhatsApp::tokenGo($inst), 'pjg-'), substr(WhatsApp::tokenGo($inst), 0, 12) . '…');

    // Cortafuegos: una configuración a medias (lista de instancias puesta pero
    // sin clave de administración) NO puede llevarse tráfico a un servidor al
    // que luego no se le puede crear ni borrar nada.
    putenv('EVOLUTION_GO_API_KEY=');
    check('sin clave de administración, la instancia se queda en el Node', WhatsApp::motorDe($inst) === 'node', WhatsApp::motorDe($inst));
    putenv('EVOLUTION_GO_API_KEY=test-global-key');
    check('con la clave puesta, vuelve a Go', WhatsApp::motorDe($inst) === 'go');

    // El INTERRUPTOR de la pantalla manda sobre la lista del .env: es el que
    // puede usar quien atiende la botica sin entrar al servidor. La lista queda
    // como red de seguridad para las instalaciones que todavía no eligieron.
    WhatsApp::fijarMotor($inst, 'node');
    check('el interruptor manda sobre la lista del .env', WhatsApp::motorDe($inst) === 'node', WhatsApp::motorDe($inst));
    check('motorGuardado() devuelve lo que se eligió', WhatsApp::motorGuardado($inst) === 'node', WhatsApp::motorGuardado($inst));

    WhatsApp::fijarMotor($inst, 'lo-que-sea');
    check('fijarMotor() ignora un valor que no sea go/node', WhatsApp::motorGuardado($inst) === 'node', WhatsApp::motorGuardado($inst));

    WhatsApp::fijarMotor($inst, 'go');
    check('y vuelve a Go cuando la pantalla lo elige', WhatsApp::motorDe($inst) === 'go', WhatsApp::motorDe($inst));
    check('goDisponible() con URL y clave puestas', WhatsApp::goDisponible() === true);

    echo "── Alta / estado / webhook (contra evolution-go real) ─────────\n";
    [$okAlta, $errAlta] = WhatsApp::crearInstancia($inst, '986149476');
    check('crearInstancia() da de alta', $okAlta === true, $errAlta);

    [$okAlta2, $errAlta2] = WhatsApp::crearInstancia($inst, '986149476');
    check('crearInstancia() repetida es idempotente', $okAlta2 === true, $errAlta2);

    [$okHook, $errHook] = WhatsApp::registrarWebhook($inst);
    check('registrarWebhook() = connect con webhookUrl', $okHook === true, $errHook);

    $info = WhatsApp::infoInstancia($inst);
    check('infoInstancia(): existe y enlaza (conectando)', $info['existe'] === true && in_array($info['estado'], ['close', 'connecting'], true), $info);
    check('infoInstancia(): sin teléfono aún', $info['numero'] === null, $info['numero']);

    check('estadoDeInstancia() coherente', in_array(WhatsApp::estadoDeInstancia($inst), ['close', 'connecting'], true), WhatsApp::estadoDeInstancia($inst));

    $conexionesAntesQr = vecesEnLog('POST     "/instance/connect"');
    $q = WhatsApp::qr($inst);
    check('qr(): devuelve el PNG como data-URI', $q['ok'] === true && str_starts_with((string) $q['base64'], 'data:image/png;base64,'), $q['ok'] ? substr((string) $q['base64'], 0, 30) . '…' : $q['error']);
    check('qr(): la huella se calcula sobre la carga del QR', $q['code'] !== null && $q['code'] !== '');
    check('sondear qr() no vuelve a llamar connect', vecesEnLog('POST     "/instance/connect"') === $conexionesAntesQr);

    echo "── Código de emparejamiento (la vía sin cámara) ───────────────\n";
    [$codOk, $cod, $codErr] = WhatsApp::codigoEmparejamiento($inst, '986149476');
    // Decisivo: la petición salió con la ruta y la credencial correctas — el
    // servidor Go la dejó escrita en su log de accesos.
    check('codigoEmparejamiento() llama a POST /instance/pair', esperaLog('POST     "/instance/pair"'), null);
    check('codigoEmparejamiento() no falla por credencial ni por formato',
        $codOk || (! str_contains((string) $codErr, 'not authorized') && ! str_contains((string) $codErr, 'UUID')),
        $codOk ? $cod : $codErr);
    // El código que entrega WhatsApp son 8 caracteres en dos grupos de cuatro,
    // separados por un guion (medido: «NEMY-P3KM»). La pantalla lo llama «de
    // ocho caracteres» y lo enseña espaciado, así que aquí se protege esa
    // forma: colarse un mensaje de error como «código» dejaría al boticario
    // tecleando una frase.
    check('cuando da código, son 8 caracteres en dos grupos',
        ! $codOk || preg_match('/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/i', (string) $cod) === 1, $cod);
    check('codigoEmparejamiento() rechaza un celular inválido sin llamar al servidor', WhatsApp::codigoEmparejamiento($inst, '12')[0] === false);

    echo "── Envío ──────────────────────────────────────────────────────\n";
    [$eOk, $eErr] = WhatsApp::enviar(1, '986149476', 'prueba de contrato');
    check('enviar() no falla por forma ni por credencial (ni 400 de validación ni 401)',
        $eOk === false && ! str_contains((string) $eErr, 'not authorized') && ! str_contains((string) $eErr, 'phone number is required'),
        $eErr);

    [$aOk, $aErr] = WhatsApp::enviarArchivo(1, '986149476', 'contenido', 'boleta.pdf', 'pie');
    check('enviarArchivo() no falla por validación del cuerpo',
        $aOk === false && ! str_contains((string) $aErr, 'URL is required') && ! str_contains((string) $aErr, 'not authorized'),
        $aErr);

    // Prueba decisiva de enrutado: el servidor Go lo dejó en su log de accesos.
    //
    // Se sondea y no se lee una vez porque, cuando el cliente corta por timeout
    // (20 s / 60 s) el manejador del servidor SIGUE trabajando: su línea de
    // acceso puede tardar más de un minuto en aparecer.
    check('evolution-go registró POST /send/text', esperaLog('POST     "/send/text"'), null);
    check('evolution-go registró POST /send/media', esperaLog('POST     "/send/media"', 120), null);
    check('ninguna petición acabó en 401', ! str_contains(@file_get_contents('/tmp/evogo-server.log') ?: '', '| 401 |'), null);

    echo "── Modo prueba (lo que usa el smoke) ──────────────────────────\n";
    WhatsApp::activarModoPrueba();
    WhatsApp::enviar(1, '986149476', 'x');
    WhatsApp::enviarArchivo(1, '986149476', 'x', 'y.pdf');
    WhatsApp::estado(1);
    $caps = WhatsApp::capturasDePrueba();
    WhatsApp::desactivarModoPrueba();
    $rutas = array_column($caps, 'ruta');
    check('el modo prueba captura las rutas del motor Go', $rutas === ['/send/text', '/send/media', '/instance/status'], $rutas);

    echo "── Medios y desvinculación ────────────────────────────────────\n";
    check('bajarMedia() sin mensaje crudo = null (y no revienta)', WhatsApp::bajarMedia($inst, '3EB0NO-EXISTE') === null);

    $d = WhatsApp::desconectar($inst);
    check('desconectar() sobre instancia sin sesión = ok (idempotente)', $d['ok'] === true, $d);

    [$delOk, $delErr] = WhatsApp::eliminarInstancia($inst);
    check('eliminarInstancia() resuelve nombre → uuid y borra', $delOk === true, $delErr);
    check('tras borrar, infoInstancia() dice «inexiste»', WhatsApp::infoInstancia($inst)['existe'] === false, WhatsApp::infoInstancia($inst));
    check('eliminarInstancia() repetida = ok', WhatsApp::eliminarInstancia($inst)[0] === true);

    echo "── Rama Node intacta (sin servidor Node, debe fallar al conectar) ──\n";
    $n = WhatsApp::infoInstancia('venta2');
    check('una instancia NO listada sigue yéndose por el Node', $n['existe'] === false && $n['estado'] === 'sin_respuesta', $n);

    echo "\n{$ok} OK / {$fail} fallas\n";
    exit($fail === 0 ? 0 : 1);
}
