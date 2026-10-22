<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Avisos\Catalogo;
use App\Support\Avisos\Cola;
use App\Support\Avisos\V2;
use App\Support\Innomax\Transcripcion;
use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Avisos por WhatsApp: catálogo, interruptores y prueba con datos reales.
 *
 * También recibe los mensajes ENTRANTES desde Evolution (ruta pública). Hacen
 * dos cosas: atender la baja —sin eso no se puede escribir a ningún cliente,
 * porque quien pide la baja y sigue recibiendo reporta, y un reporte cuesta el
 * número— y avisarle al titular de que alguien le escribió.
 */
class AvisosController extends Controller
{
    /** Cliente de la cartera que escribió el entrante en curso (lo fija guardarEntrante). */
    private ?int $clienteEntrante = null;

    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    /** Catálogo + estado del canal, para la pantalla de configuración. */
    public function index(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        return response()->json([
            'canal'  => Catalogo::estadoCanal($tid),
            'avisos' => Catalogo::listar($tid),
            'nota_cliente' => 'Los avisos dirigidos a clientes exigen que hayan aceptado recibirlos '
                . 'y respetan la baja: quien responde BAJA deja de recibir. Vienen apagados.',
        ]);
    }

    /** Enciende o apaga un aviso. */
    public function toggle(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $clave = (string) $request->input('clave');
        if (! Catalogo::porClave($clave)) {
            return response()->json(['message' => 'Aviso desconocido.'], 422);
        }
        Catalogo::activar($tid, $clave, (bool) $request->input('activo'));

        return response()->json(['ok' => true, 'clave' => $clave, 'activo' => Catalogo::activo($tid, $clave)]);
    }

    /** Interruptor general del canal para la empresa. */
    public function canal(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        if ($request->has('habilitado')) {
            \App\Support\GlobalSetting::set(WhatsApp::settingKey($tid, 'enabled'), $request->boolean('habilitado') ? '1' : '0');
        }
        if ($request->filled('instancia')) {
            \App\Support\GlobalSetting::set(WhatsApp::settingKey($tid, 'instance'), trim((string) $request->input('instancia')));
        }
        if ($request->has('destino')) {
            \App\Support\GlobalSetting::set(WhatsApp::settingKey($tid, 'destino'), trim((string) $request->input('destino')));
        }
        return response()->json(['ok' => true, 'canal' => Catalogo::estadoCanal($tid)]);
    }

    /**
     * Envía un EJEMPLO con datos reales al teléfono del dueño.
     *
     * Va directo y no por la cola: quien pulsa «Probar» está mirando la
     * pantalla y espera respuesta ahora, no dentro de un minuto. Es la única
     * ruta que envía dentro de la petición, y se justifica porque es un solo
     * mensaje disparado a mano.
     */
    public function probar(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $clase = Catalogo::porClave((string) $request->input('clave'));
        if (! $clase) return response()->json(['message' => 'Aviso desconocido.'], 422);

        $cfg = WhatsApp::config($tid);
        if (! $cfg['configurado']) return response()->json(['message' => 'El servidor de WhatsApp no está configurado.'], 422);
        if (! $cfg['enabled'])     return response()->json(['message' => 'WhatsApp está apagado para esta empresa.'], 422);

        $estado = WhatsApp::estado($tid);
        if ($estado !== 'open') {
            return response()->json(['message' => "La sesión de WhatsApp no está conectada (estado: {$estado})."], 422);
        }

        $destino = WhatsApp::destino($tid);
        if (! $destino) return response()->json(['message' => 'La empresa no tiene un teléfono válido en Configuración.'], 422);

        try {
            $mensajes = $clase::mensajes($tid, true);
        } catch (\Throwable $e) {
            Log::warning('Avisos: ejemplo falló para ' . $clase::clave() . ': ' . $e->getMessage());
            return response()->json(['message' => 'No se pudo armar el ejemplo: ' . $e->getMessage()], 500);
        }

        if (! $mensajes) {
            return response()->json([
                'message' => 'Ahora mismo no hay datos reales para este aviso, así que no habría nada que enviar. '
                    . 'No se manda un ejemplo inventado a propósito: no probaría nada.',
            ], 200);
        }

        // Solo el primero: probar no es hacer una tanda.
        $texto = $mensajes[0]['texto'] ?? '';
        [$ok, $error] = WhatsApp::enviar($tid, $destino, $texto);

        return response()->json([
            'ok'      => $ok,
            'destino' => $destino,
            'texto'   => $texto,
            'message' => $ok ? "Ejemplo enviado a {$destino}." : "No se pudo enviar: {$error}",
        ], $ok ? 200 : 500);
    }

    /** Lo último despachado, para ver qué está saliendo de verdad. */
    public function bitacora(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Schema::hasTable('whatsapp_queue')) return response()->json(['items' => []]);

        $items = DB::table('whatsapp_queue')->where('company_id', $tid)
            ->orderByDesc('id')->limit(40)
            ->get(['id', 'aviso', 'numero', 'estado', 'intentos', 'error', 'enviado_at', 'created_at']);

        return response()->json(['items' => $items]);
    }

    // ═════════════════════════════════════════════════════════════════════════
    // VINCULACIÓN DEL TELÉFONO — desde la propia pantalla
    // ═════════════════════════════════════════════════════════════════════════
    //
    // UN NÚMERO POR BOTICA. Cada empresa tiene su instancia y su teléfono: con
    // una instancia compartida, los avisos de Emanuel Pharma saldrían desde el
    // número de Botica Lima y la baja de un cliente afectaría a las dos.
    //
    // Antes esto se hacía en una consola HTML aparte, que pedía la clave de la
    // API al boticario. Eso obligaba a repartir el secreto del servidor entre
    // todos los clientes; aquí la clave no sale nunca del backend.

    /**
     * Nombre de la instancia de esta empresa en Evolution.
     *
     * Se DERIVA del slug —que es el subdominio y por tanto único— y no de un
     * texto escrito a mano: dos boticas que se llamen «Botica Lima» elegirían
     * el mismo nombre, compartirían sesión y se pisarían el número.
     *
     * Si la empresa ya tiene una guardada se respeta tal cual: cambiarle el
     * nombre a una instancia viva no la renombra en Evolution, solo deja
     * huérfana la sesión conectada y silencia los avisos sin avisar.
     */
    private function instanciaEmpresa(int $tid): string
    {
        $guardada = trim((string) \App\Support\GlobalSetting::get(WhatsApp::settingKey($tid, 'instance')));
        if ($guardada !== '') return $guardada;

        $slug = '';
        if (Schema::hasTable('companies')) {
            $slug = (string) (DB::table('companies')->where('id', $tid)->value('slug') ?? '');
        }
        $slug = trim((string) preg_replace('/[^a-z0-9]+/', '-', strtolower($slug)), '-');

        // El identificador de empresa como red de seguridad: sin slug seguiría
        // haciendo falta un nombre único, y «botica-» a secas los colisionaría
        // todos en una sola sesión.
        return 'botica-' . ($slug !== '' ? $slug : 'empresa-' . $tid);
    }

    /** Deja el nombre por escrito para que el envío y la pantalla miren la misma instancia. */
    private function recordarInstancia(int $tid, string $instancia): void
    {
        $guardada = trim((string) \App\Support\GlobalSetting::get(WhatsApp::settingKey($tid, 'instance')));
        if ($guardada === $instancia) return;
        \App\Support\GlobalSetting::set(WhatsApp::settingKey($tid, 'instance'), $instancia);
    }

    /**
     * Estado real de una instancia: si existe, cómo está y qué número tiene.
     *
     * El número solo se pide cuando la sesión está abierta: en una cerrada
     * Evolution sigue devolviendo el `ownerJid` del último teléfono, y mostrar
     * ese número junto a «sin vincular» haría creer que sigue conectado.
     *
     * @return array{existe:bool,estado:string,numero:?string}
     */
    private function infoInstancia(string $instancia): array
    {
        // La lógica vive en WhatsApp, porque node y evolution-go no coinciden:
        // en el Node una instancia que no existe da 404 y en evolution-go 401
        // (su identidad es el token). Ver INFORME_F1_CONTRATO_EVOLUTION_GO.md §3.3.
        return WhatsApp::infoInstancia($instancia);
    }

    /** Teléfono vinculado (ownerJid), o null si Evolution no lo reporta. */
    private function numeroDe(string $instancia): ?string
    {
        // Misma razón que infoInstancia(): el listado se llama distinto en cada
        // motor (fetchInstances contra /instance/all) y el filtro por nombre no
        // siempre se respeta, así que el recorrido defensivo vive en WhatsApp.
        return WhatsApp::numeroDeInstancia($instancia);
    }

    /** Respuesta común de las rutas de vinculación: siempre el mismo objeto de estado. */
    private function estadoVinculacion(string $instancia, array $info, array $extra = [])
    {
        return response()->json(array_merge([
            'configurado' => true,
            'instancia'   => $instancia,
            'estado'      => $info['estado'],
            'vinculada'   => $info['estado'] === 'open',
            'numero'      => $info['numero'],
            // Con qué motor habla esta empresa con WhatsApp. `motor` es el que
            // está en uso; `motor_elegido` es lo que marcó la pantalla ('' =
            // todavía no eligió y manda la lista del .env); `motor_go` dice si
            // esta instalación tiene un evolution-go al que poder cambiarse.
            'motor'         => WhatsApp::motorDe($instancia),
            'motor_elegido' => WhatsApp::motorGuardado($instancia),
            'motor_go'      => WhatsApp::goDisponible(),
        ], $extra));
    }

    /**
     * POST /avisos/vinculacion/motor — con qué motor habla esta botica.
     *
     * Es el interruptor de la pantalla: quien atiende la botica puede pasar su
     * número al servidor nuevo (o devolverlo al de siempre) sin entrar al
     * servidor ni esperar a nadie. Existe porque los dos motores NO comparten
     * sesión: cambiar de motor obliga a vincular el teléfono otra vez, así que
     * la pantalla lo dice y confirma antes de tocar nada.
     */
    public function vincularMotor(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $motor = strtolower(trim((string) $request->input('motor', '')));
        if ($motor !== 'go' && $motor !== 'node') {
            return response()->json(['message' => 'Motor desconocido: solo se puede elegir «go» o «node».'], 422);
        }
        if ($motor === 'go' && ! WhatsApp::goDisponible()) {
            return response()->json([
                'message' => 'Esta instalación todavía no tiene el servidor Evolution Go configurado. '
                    . 'Escríbele a soporte: no es algo que se pueda resolver desde esta pantalla.',
            ], 422);
        }

        $instancia = $this->instanciaEmpresa($tid);
        if ($motor === WhatsApp::motorDe($instancia)) {
            return $this->estadoVinculacion($instancia, $this->infoInstancia($instancia), [
                'message' => 'Esta tienda ya usa ese motor.',
            ]);
        }

        // Con una sesión VIVA hay algo que perder (el teléfono queda sin
        // enviar hasta re-escanear), así que se confirma. Sin sesión, cambiar
        // es lo que desbloquea el otro motor y se hace directo.
        $info = $this->infoInstancia($instancia);
        if ($info['estado'] === 'open' && ! $request->boolean('confirmar')) {
            return response()->json([
                'requiere_confirmacion' => true,
                'message' => 'La sesión de WhatsApp no se puede pasar de un motor a otro: al cambiarlo, esta '
                    . 'tienda dejará de enviar avisos hasta que vuelvas a escanear el QR con el celular. '
                    . 'Confirma para cambiar de motor y volver a vincular.',
            ], 409);
        }

        WhatsApp::fijarMotor($instancia, $motor);
        Log::info("Avisos: empresa {$tid} cambió el motor de WhatsApp a «{$motor}» (instancia {$instancia}).");

        return $this->estadoVinculacion($instancia, $this->infoInstancia($instancia), [
            'requiere_vinculacion' => true,
            'message' => $motor === 'go'
                ? 'Esta tienda ahora usa Evolution Go. Vincula el teléfono otra vez para volver a enviar avisos.'
                : 'Esta tienda volvió al servidor de siempre. Vincula el teléfono otra vez para seguir enviando avisos.',
        ]);
    }

    /**
     * Estado de vinculación de ESTA empresa.
     *
     * La pantalla lo sondea cada pocos segundos mientras espera al teléfono,
     * así que es deliberadamente barato: una llamada, y la segunda (el número)
     * solo cuando ya conectó.
     */
    public function vinculacion(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        if (! WhatsApp::configurado()) {
            return response()->json([
                'configurado' => false,
                'instancia'   => null,
                'estado'      => 'sin_configurar',
                'vinculada'   => false,
                'numero'      => null,
                'message'     => 'Esta instalación no tiene servidor de WhatsApp. Escríbele a soporte: '
                    . 'no es algo que se pueda resolver desde esta pantalla.',
            ]);
        }

        $instancia = $this->instanciaEmpresa($tid);
        $info = $this->infoInstancia($instancia);

        // Rescate de la instancia HEREDADA. Antes de que existiera este
        // registro, toda empresa sin nombre guardado caía en la instancia
        // compartida por defecto de WhatsApp::config(). Si esa sigue viva y no
        // hay nada escrito, se adopta en vez de mandar a crear una nueva:
        // crearla dejaría la sesión que hoy envía de verdad sin dueño en la
        // pantalla, y el boticario vería «sin vincular» mientras sus mensajes
        // salen sin problema.
        $guardada = trim((string) \App\Support\GlobalSetting::get(WhatsApp::settingKey($tid, 'instance')));
        if ($guardada === '' && $info['estado'] !== 'open') {
            $heredada = WhatsApp::config($tid)['instance'];
            if ($heredada !== '' && $heredada !== $instancia && ! $this->instanciaAjena($tid, $heredada)) {
                $infoHeredada = $this->infoInstancia($heredada);
                if ($infoHeredada['estado'] === 'open') {
                    $this->recordarInstancia($tid, $heredada);
                    return $this->estadoVinculacion($heredada, $infoHeredada, ['heredada' => true]);
                }
            }
        }

        if ($info['estado'] === 'open') $this->recordarInstancia($tid, $instancia);
        return $this->estadoVinculacion($instancia, $info);
    }

    /**
     * ¿Otra empresa ya reclamó ese nombre de instancia?
     *
     * Sin esta comprobación, la primera botica que abriera la pantalla se
     * quedaría con la instancia compartida y la segunda se la robaría al
     * abrirla después, dejando a la primera enviando desde un número ajeno.
     */
    private function instanciaAjena(int $tid, string $instancia): bool
    {
        if (! Schema::hasTable('system_settings')) return false;
        $mia = WhatsApp::settingKey($tid, 'instance');
        return DB::table('system_settings')
            ->where('key', 'like', 'whatsapp.c%.instance')
            ->where('key', '!=', $mia)
            ->where('value', $instancia)
            ->exists();
    }

    /**
     * Crea (o reconecta) la instancia de esta empresa y devuelve el QR.
     *
     * Con `numero` devuelve además el código de emparejamiento de ocho
     * caracteres, la vía para quien no puede escanear un QR. Ese código solo
     * lo entrega Evolution cuando la instancia se CREÓ con el número, así que
     * pedirlo obliga a rehacerla — y rehacerla borra la sesión. Por eso exige
     * `confirmar: true` y se comprueba antes que no haya un teléfono ya
     * conectado.
     */
    /**
     * Número con el que se creó/vinculó una instancia, o null.
     *
     * Se consulta para no rehacer una instancia cuando el número no cambia:
     * rehacerla corta la sesión, y hacerlo «por si acaso» es justo lo que deja
     * a una botica muda sin motivo.
     */
    private function numeroDeInstancia(string $instancia): ?string
    {
        // evolution-go no guarda «el número con el que se creó»: su /instance/all
        // solo trae el jid cuando la sesión ya está vinculada. Si no lo trae, se
        // devuelve null y quien llama se comporta como «número distinto», que es
        // lo conservador: pregunta antes de rehacer la instancia.
        if (WhatsApp::motorDe($instancia) === 'go') return WhatsApp::numeroDeInstancia($instancia);

        [$status, $datos] = WhatsApp::llamar('GET', '/instance/fetchInstances', null, 12);
        if ($status !== 200 || ! is_array($datos)) return null;

        foreach ($datos as $fila) {
            $d = $fila['instance'] ?? $fila;
            $nombre = $d['name'] ?? $d['instanceName'] ?? null;
            if ($nombre !== $instancia) continue;
            $jid = (string) ($d['ownerJid'] ?? $d['number'] ?? '');
            $n = preg_replace('/\D/', '', explode('@', $jid)[0] ?? '');
            return $n !== '' ? $n : null;
        }
        return null;
    }

    public function vincularCrear(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! WhatsApp::configurado()) {
            return response()->json(['message' => 'Esta instalación no tiene servidor de WhatsApp configurado.'], 422);
        }

        $crudo = trim((string) $request->input('numero', ''));
        $numero = $crudo !== '' ? WhatsApp::normalizar($crudo) : null;

        $instanciaPrevia = $this->instanciaEmpresa($tid);
        $infoPrevia = $this->infoInstancia($instanciaPrevia);

        // El número es OBLIGATORIO para crear una instancia nueva.
        //
        // Crear sin número deja una instancia a la que solo se puede entrar
        // por QR: el código de ocho caracteres —la única vía para quien no
        // puede escanear— Evolution únicamente lo entrega si la instancia se
        // creó asociada a un número. Permitir crearla «sin número» condena a
        // esa botica a rehacerla más adelante, y rehacerla corta la sesión.
        // Ya pasó: quedó una instancia suelta sin teléfono.
        if (! $infoPrevia['existe'] && ! $numero) {
            return response()->json([
                'requiere_numero' => true,
                'message' => 'Escribe el celular con el que se va a vincular esta tienda. '
                    . 'Hace falta desde el inicio para poder darte también el código de ocho caracteres.',
            ], 422);
        }

        $quiereCodigo = $numero !== null;
        if ($crudo !== '' && ! $numero) {
            // Se valida aquí y no en Evolution a propósito: con un número mal
            // escrito el servidor crea la instancia igual y entrega un código
            // que jamás va a funcionar, y el boticario lo teclea tres veces
            // antes de sospechar.
            return response()->json([
                'message' => "«{$crudo}» no es un celular válido. Escríbelo con código de país (51) o los 9 dígitos que empiezan en 9.",
            ], 422);
        }

        $instancia = $instanciaPrevia;
        $info = $infoPrevia;

        // Si no se pudo leer el estado, no se toca NADA. «No sé» no es «no hay
        // sesión»: con el servidor a medio responder, crear o rehacer la
        // instancia cortaría un WhatsApp que podría estar enviando ahora mismo.
        if ($info['estado'] === 'sin_respuesta') {
            return response()->json([
                'message' => 'El servidor de WhatsApp no respondió al consultar el estado. No se cambió nada; '
                    . 'vuelve a intentarlo en un momento.',
            ], 502);
        }

        // Sesión viva: no se toca. Reconectar o recrear cortaría el WhatsApp
        // que ahora mismo está enviando, y quien pulsa el botón cree estar
        // haciendo algo inocuo.
        if ($info['estado'] === 'open') {
            $this->recordarInstancia($tid, $instancia);
            WhatsApp::registrarWebhook($instancia);   // idempotente: repara suscripciones perdidas
            return $this->estadoVinculacion($instancia, $info, [
                'ya_vinculada' => true,
                'message' => 'Este WhatsApp ya está vinculado. Para cambiar de número hay que desvincular primero.',
            ]);
        }

        // Rehacer solo si de verdad hace falta. Si la instancia ya existe y se
        // creó con ESTE mismo número, pedir el código no exige recrearla:
        // basta con reconectar, y así no se pierde nada.
        $mismoNumero = $numero !== null && $numero === $this->numeroDeInstancia($instancia);
        if ($quiereCodigo && $info['existe'] && $mismoNumero) {
            $quiereCodigo = false;   // se pedirá por connect, sin rehacer
        }

        if ($quiereCodigo && $info['existe']) {
            if (! $request->boolean('confirmar')) {
                return response()->json([
                    'requiere_confirmacion' => true,
                    'message' => 'Para dar el código de ocho caracteres hay que rehacer la conexión de esta tienda. '
                        . 'Confirma para continuar.',
                ], 409);
            }
            // Puede no existir todavía: el borrado se intenta y se ignora su
            // resultado porque «no existe» es exactamente lo que se buscaba.
            WhatsApp::eliminarInstancia($instancia);
        }

        $datosCreacion = null;
        if ($quiereCodigo || ! $info['existe']) {
            [$okAlta, $errAlta, $datosCreacion] = WhatsApp::crearInstancia($instancia, $numero);
            if (! $okAlta) {
                Log::warning("Avisos: no se pudo crear la instancia {$instancia}: {$errAlta}");
                return response()->json(['message' => $errAlta], 502);
            }
        }

        // La suscripción a los entrantes viaja CON la instancia: recrearla la
        // borra, así que se registra en el mismo acto (gotcha aprendido en
        // INNOMAX: pantalla «vinculado», bot mudo para siempre).
        //
        // Va ANTES de pedir el QR a propósito: en evolution-go el QR y la
        // suscripción se piden en el mismo acto (conectar), así que pedir el QR
        // primero dejaría la instancia sin webhook. En el Node es igual de
        // inocuo.
        [$whOk, $whErr] = WhatsApp::registrarWebhook($instancia);
        if (! $whOk) {
            Log::warning("Avisos: instancia {$instancia} vinculada pero sin webhook: {$whErr}");
        }

        $this->recordarInstancia($tid, $instancia);

        // El QR puede venir ya en la respuesta del alta (así lo hace el Node, y
        // es el QR que el boticario va a escanear ahora mismo); si no, se pide.
        $qr     = $datosCreacion['qrcode']['base64'] ?? $datosCreacion['base64'] ?? null;
        $codigo = $datosCreacion['qrcode']['pairingCode'] ?? $datosCreacion['pairingCode'] ?? null;

        // El código de ocho caracteres es la vía de quien no puede escanear. En
        // el Node viene con el alta (por eso se exige el número al crear); en
        // evolution-go se pide aparte, con /instance/pair. Si el número está y
        // el motor es Go, se pide ahora y no cuando alguien lo pida desde la
        // pantalla: el código caduca con la conexión.
        if (! $codigo && $numero) {
            [$okCod, $cod, $errCod] = WhatsApp::codigoEmparejamiento($instancia, $numero);
            if ($okCod) $codigo = $cod;
            elseif ($errCod) Log::info("Avisos: sin código de emparejamiento para {$instancia}: {$errCod}");
        }

        if (! $qr && ! $codigo) {
            $q = WhatsApp::qr($instancia);
            if (! $q['ok']) {
                Log::warning("Avisos: no se pudo obtener el QR de {$instancia}: " . ($q['error'] ?: 'sin QR'));
                if ($q['error']) return response()->json(['message' => $q['error']], 502);
                $qr = null;
            } else {
                $qr     = $q['base64'];
                $codigo = $q['pairingCode'];
            }
        }

        // El QR llega unas veces como data URI y otras como base64 pelado; se
        // normaliza aquí para que la pantalla lo ponga en un <img> sin pensar.
        if (is_string($qr) && $qr !== '' && strpos($qr, 'data:') !== 0) {
            $qr = 'data:image/png;base64,' . $qr;
        }

        if (! $qr && ! $codigo) {
            // En evolution-go el QR NO viene con el alta: se genera unos segundos
            // después de arrancar el cliente. Devolver un error aquí dejaría al
            // boticario con un «no devolvió ningún código» delante de una
            // conexión que sí se creó, y sin arrancar el sondeo que es quien
            // trae el QR. Se devuelve la semilla y la pantalla sigue sola.
            if (WhatsApp::motorDe($instancia) === 'go') {
                return $this->estadoVinculacion($instancia, ['estado' => 'connecting', 'numero' => null], [
                    'qr'        => null,
                    'codigo'    => null,
                    'caduca_en' => 50,
                ]);
            }

            return response()->json([
                'message' => 'El servidor de WhatsApp no devolvió ningún código. Vuelve a intentarlo en unos segundos.',
            ], 502);
        }

        return response()->json([
            'configurado' => true,
            'instancia'   => $instancia,
            'estado'      => 'connecting',
            'vinculada'   => false,
            'numero'      => null,
            'qr'          => $qr,
            'codigo'      => $codigo ? (string) $codigo : null,
            // La caducidad la marca WhatsApp, no nosotros: el QR muere solo en
            // torno al minuto y la pantalla tiene que pedir otro antes.
            'caduca_en'   => 50,
        ]);
    }

    /**
     * GET /avisos/vinculacion/codigo — el QR y el código VIVOS de la instancia.
     *
     * Existe para que la pantalla no adivine cuándo caduca el QR. WhatsApp lo
     * rota cada 40–60 segundos y no avisa; una cuenta atrás fija se desfasa y
     * acaba enseñando un código muerto que, al escanearlo, simplemente falla
     * sin decir por qué. Fue el motivo real de que no se pudiera vincular.
     *
     * La pantalla consulta esto cada pocos segundos y cambia la imagen SOLO
     * cuando cambia la huella, así que el QR en pantalla es siempre el válido.
     *
     * A diferencia de `crear`, este endpoint NO crea ni rehace nada: si no hay
     * conexión en curso devuelve vacío y ya.
     */
    public function vincularCodigo(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! WhatsApp::configurado()) return response()->json(['message' => 'Sin servidor de WhatsApp.'], 422);

        $instancia = $this->instanciaEmpresa($tid);
        $info = $this->infoInstancia($instancia);

        if ($info['estado'] === 'open') {
            return response()->json([
                'vinculada' => true,
                'numero'    => $this->numeroDeInstancia($instancia),
                'instancia' => $instancia,
            ]);
        }

        $q = WhatsApp::qr($instancia);
        if (! $q['ok']) {
            return response()->json(['vinculada' => false, 'qr' => null, 'codigo' => null, 'instancia' => $instancia]);
        }

        $b64 = (string) ($q['base64'] ?? '');
        $qr  = $b64 === '' ? null : (strpos($b64, ',') !== false ? $b64 : 'data:image/png;base64,' . $b64);

        return response()->json([
            'vinculada' => false,
            'instancia' => $instancia,
            'qr'        => $qr,
            // El código de emparejamiento solo viene si la instancia se creó
            // con un número; por eso ahora se exige al crearla.
            'codigo'    => $q['pairingCode'],
            // Huella del contenido del QR: es lo que la pantalla compara para
            // saber si WhatsApp ya rotó. Se manda la huella y no el contenido
            // porque el contenido es la credencial de vinculación.
            'huella'    => $q['code'] !== null && $q['code'] !== '' ? substr(hash('sha256', (string) $q['code']), 0, 16) : null,
            'rotacion'  => $q['count'],
        ]);
    }

    /**
     * Cierra la sesión para poder vincular otro teléfono.
     *
     * Se usa `logout` y no `delete`: conserva la instancia (y con ella el
     * nombre que ya conocen los avisos) y solo suelta el teléfono. Exige
     * `confirmar` porque desde fuera parece un botón más y deja a la botica
     * sin avisos hasta que alguien escanee de nuevo.
     */
    public function vincularDesvincular(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! WhatsApp::configurado()) {
            return response()->json(['message' => 'Esta instalación no tiene servidor de WhatsApp configurado.'], 422);
        }
        if (! $request->boolean('confirmar')) {
            return response()->json([
                'requiere_confirmacion' => true,
                'message' => 'Al desvincular, esta tienda deja de enviar avisos hasta que se vincule otro teléfono. Confirma para continuar.',
            ], 409);
        }

        $instancia = $this->instanciaEmpresa($tid);

        // Desvincular es idempotente: lo que se pide es «que no quede sesión»,
        // y si ya no la hay el objetivo está cumplido. Por eso WhatsApp mira el
        // MENSAJE y no solo el código: Evolution devuelve 400 con «is not
        // connected» cuando la instancia está cerrada, pero 500 con
        // «Connection Closed» cuando estaba a medio conectar — el mismo hecho
        // con dos formas distintas —, y evolution-go (otro equipo, en inglés)
        // añade «no active session found» y «client disconnected». Tratar solo
        // el código dejaba la pantalla en un rojo que ningún botón podía
        // resolver. La lista de mensajes vive en WhatsApp::desconectar().
        $res = WhatsApp::desconectar($instancia);
        if (! $res['ok']) {
            Log::warning("Avisos: no se pudo desvincular {$instancia} (HTTP {$res['status']}): {$res['mensaje']}");
            return response()->json([
                'message' => $res['mensaje'] !== '' ? $res['mensaje'] : 'No se pudo desvincular el teléfono.',
            ], 502);
        }

        WhatsApp::log("empresa {$tid}: teléfono desvinculado de la instancia {$instancia}.");
        $info = $this->infoInstancia($instancia);
        return $this->estadoVinculacion($instancia, $info, [
            'message' => 'Teléfono desvinculado. Vincula otro para volver a enviar avisos.',
        ]);
    }

    // ═════════════════════════════════════════════════════════════════════════
    // ENTRANTE — el enganche de baja
    // ═════════════════════════════════════════════════════════════════════════

    /**
     * Recibe los mensajes entrantes que reenvía Evolution.
     *
     * Público por necesidad: lo llama el servidor de WhatsApp, que no tiene
     * sesión. Se protege con un token propio en la ruta, y responde 200 SIEMPRE
     * —incluso ante algo que no entiende— porque un webhook que devuelve error
     * hace que Evolution reintente en bucle.
     */
    public function entrante(Request $request, $token)
    {
        $esperado = (string) env('WHATSAPP_WEBHOOK_TOKEN', '');
        if ($esperado === '' || ! hash_equals($esperado, (string) $token)) {
            return response()->json(['ok' => true], 200);   // sin pistas para quien tantea
        }

        // Si esta instancia la procesa el pod Go (lo eligió la pantalla, el pod
        // late y el servidor es evolution-go), el mensaje es suyo: se le pasa
        // tal cual y aquí no se toca. Si el pod no contesta, sigue PHP.
        if (\App\Support\Avisos\Procesador::reenviarEntrante($request, (string) $token)) {
            return response()->json(['ok' => true], 200);
        }

        try {
            $d = $request->all();
            $data = $d['data'] ?? $d;

            // ── Envoltura: Node y evolution-go la escriben distinto ─────────
            //
            // Node (Evolution v2): `data.key.{remoteJid,fromMe,id}`,
            // `data.message` y `data.pushName`.
            // evolution-go: `data.Info.{Chat,IsFromMe,ID,PushName}` y
            // `data.Message` (medido, ver INFORME_F1_CONTRATO_EVOLUTION_GO.md §6).
            //
            // Se traduce la segunda a la primera AQUÍ, en un solo bloque, y no
            // en las 300 líneas de bot de abajo: el día que se retire el Node,
            // este bloque es lo único que hay que borrar.
            if (isset($data['Info']) && is_array($data['Info'])) {
                $info = $data['Info'];
                $data['key'] = [
                    'fromMe'    => (bool) ($info['IsFromMe'] ?? false),
                    'remoteJid' => (string) ($info['Chat'] ?? ''),
                    'id'        => (string) ($info['ID'] ?? ''),
                ];
                if (! isset($data['message']) && isset($data['Message']) && is_array($data['Message'])) {
                    $data['message'] = $data['Message'];
                }
                if (! isset($data['pushName']) && isset($info['PushName'])) {
                    $data['pushName'] = (string) $info['PushName'];
                }
            }

            // Solo interesan los mensajes de OTROS: los propios rebotarían. Uno
            // propio que no salió del sistema lo escribió el vendedor desde el
            // celular: esa conversación pasa a una persona y el bot se calla.
            if (! empty($data['key']['fromMe'])) {
                $this->vendedorEscribio($d, $data);
                return response()->json(['ok' => true]);
            }

            $jid = (string) ($data['key']['remoteJid'] ?? '');
            $numero = preg_replace('/\D/', '', explode('@', $jid)[0] ?? '');
            // WhatsApp a veces manda un LID en vez del celular: se traduce al
            // número real (el que trae el propio mensaje, o el que guardó evolution-go).
            if (str_contains($jid, '@lid')) {
                $alt = (string) ($data['Info']['SenderAlt'] ?? '');
                $pn = str_contains($alt, '@s.whatsapp.net') ? preg_replace('/\D/', '', explode(':', explode('@', $alt)[0])[0]) : WhatsApp::telefonoDeLid($jid);
                if ($pn) $numero = $pn;
                else WhatsApp::marcarLid($numero);      // sin celular: se le responde al LID (@lid)
            }
            if ($numero === '') return response()->json(['ok' => true]);

            // Los mensajes de grupo no son una consulta a la botica: son ruido
            // de un grupo en el que alguien metió el número. Se descartan.
            if (str_contains($jid, '@g.us')) return response()->json(['ok' => true]);

            [$texto, $tipo] = self::contenido($data['message'] ?? []);

            // ── 1) BAJA ──────────────────────────────────────────────────
            // Solo el mensaje que ES la baja: «BAJA», «baja.», «Baja por favor»,
            // «stop», «salir», «no más», «quiero darme de baja». Antes bastaba
            // la palabra en cualquier frase, y en un chat de ventas «¿me bajas
            // el precio?» o «baja el precio un poco» daba de baja al cliente y
            // su mensaje no llegaba al buzón.
            if ($texto !== '' && preg_match('/^\s*(?:quiero\s+)?(?:darme\s+de\s+|dar\s+de\s+)?(?:baja|stop|no\s+m[aá]s|nomas|unsubscribe|salir)(?:\s+por\s+favor)?\s*[.!¡]*\s*$/iu', $texto)) {
                // La empresa que recibió el mensaje; si la instancia no la
                // dice, todas (la baja es lo que la persona pidió).
                $instBaja = trim((string) ($d['instance'] ?? $d['instanceName'] ?? ''));
                $cidBaja = $instBaja !== '' ? WhatsApp::empresaDeInstancia($instBaja) : null;
                $empresas = $cidBaja ? [$cidBaja] : DB::table('companies')->where('is_active', true)->pluck('id')->all();
                $marcados = 0;
                foreach ($empresas as $cid) {
                    $marcados += Cola::darDeBaja((int) $cid, $numero);
                    \App\Support\Botica\Traza::anotar((int) $cid, $numero, 'entrada', 'baja', 'Pidió no recibir más mensajes: «' . mb_substr($texto, 0, 40) . '»');
                }
                Log::info("WhatsApp: baja solicitada por {$numero} — {$marcados} cliente(s) marcados.");
                // Una baja NO se reenvía al titular: la persona pidió dejar de
                // recibir, no iniciar una conversación.
                return response()->json(['ok' => true], 200);
            }

            // ── 2) Mensaje normal: al buzón y aviso inmediato ────────────
            //
            // La empresa sale de la INSTANCIA que recibió, nunca de un recorrido
            // por todas: atribuir el mensaje a la empresa equivocada sería
            // enseñarle a una botica lo que un cliente le escribió a otra.
            $instancia = trim((string) ($d['instance'] ?? $d['instanceName'] ?? ''));
            $companyId = WhatsApp::empresaDeInstancia($instancia);
            if (! $companyId) {
                Log::warning("WhatsApp entrante: instancia «{$instancia}» sin empresa asociada; mensaje descartado.");
                return response()->json(['ok' => true], 200);
            }

            if ($texto === '' && $tipo === 'texto') return response()->json(['ok' => true]);

            $guardado = $this->guardarEntrante($companyId, $numero, $texto, $tipo, $instancia, $d, $data);

            // ── Avisos v2 (app del Hub) ───────────────────────────────────
            //
            // Con la app pausada o sin instalar, $v2 es false y nada de este
            // bloque ni de los que dependen de él corre: el webhook se queda
            // exactamente como en la v1.
            $v2 = $guardado && class_exists(V2::class) && V2::activa($companyId);
            $v2Equipo = $v2 && V2::esEquipo($companyId, $numero);
            $v2Tomada = $v2 && V2::conversacionTomada($companyId, $numero);
            if ($v2) {
                $motivo = V2::motivoDescarte($companyId, $numero, $this->clienteEntrante);
                // Adjunto de un tipo que la botica no acepta: si no trae pie de
                // foto no hay nada que atender; si lo trae, se atiende el texto.
                if ($motivo === null && ! $v2Equipo && ! V2::adjuntoPermitido($companyId, $tipo)) {
                    if ($texto === '') $motivo = 'adjunto_no_aceptado';
                    else $tipo = 'texto';
                }
                if ($motivo !== null) {
                    $this->marcarDescartado($companyId, (string) ($data['key']['id'] ?? ''), $motivo);
                    return response()->json(['ok' => true], 200);
                }
            }

            // ── Pago por WhatsApp unido a su orden (OV01-…) ───────────────
            //
            // Corre con bot o sin él. La conversación guarda la orden que el
            // cliente nombra, y la captura del pago se une a esa orden (o crea
            // UNA si no tiene ninguna). Aquí solo se anota; bajar y leer la
            // captura va al final, después de las respuestas del bot. El equipo
            // y el titular quedan fuera: su foto es una factura, no un pago.
            $pagoWa = null;
            if ($guardado && ! $v2Equipo
                && class_exists(\App\Support\Botica\PagoWhatsApp::class)
                && \App\Support\Botica\PagoWhatsApp::activo($companyId)
                && ! $this->esTitular($companyId, $numero)) {
                try {
                    $nombrePerfil = trim((string) ($data['pushName'] ?? $d['pushName'] ?? ''));
                    \App\Support\Botica\Traza::anotar($companyId, $numero, 'entrada', 'mensaje.' . $tipo,
                        $texto !== '' ? $texto : '[' . $tipo . ']', ['tipo' => $tipo, 'nombre' => $nombrePerfil ?: null], null, (string) ($data['key']['id'] ?? ''));
                    \App\Support\Botica\PagoWhatsApp::anotarMensaje($companyId, $numero, $texto, $tipo, $nombrePerfil);
                    $medioPago = self::medio($data['message'] ?? []);
                    $idPago = trim((string) ($data['key']['id'] ?? ''));
                    if ($idPago !== '' && ($tipo === 'imagen' || ($tipo === 'documento' && str_contains($medioPago['mime'], 'pdf')))) {
                        $pagoWa = [
                            'instancia' => $instancia, 'wa_id' => $idPago, 'nombre' => $nombrePerfil,
                            'mime' => $medioPago['mime'], 'tamano' => $medioPago['tamano'],
                        ];
                    }
                } catch (\Throwable $e) {
                    Log::warning('PagoWhatsApp anotar: ' . $e->getMessage());
                }
            }

            // ── 3) ¿Contesta el bot? ─────────────────────────────────────
            //
            // Si la empresa tiene bot, ÉL lleva la conversación y el aviso al
            // titular se calla: un bot que atiende y además hace sonar el
            // teléfono del dueño en cada mensaje es lo peor de los dos mundos.
            // El dueño se entera cuando hay algo que atender —el cliente pide
            // una persona, o se abrió un ticket—, y eso lo señala el propio bot.
            // Se le pasa el sobre del mensaje, no solo el texto: sin el tipo, la
            // instancia y el id de WhatsApp, el bot no puede distinguir una foto
            // de un texto ni pedirle el archivo a Evolution, y la evidencia del
            // ticket se quedaría en la frase «adjuntó imagen».
            $waId = trim((string) ($data['key']['id'] ?? ''));

            // ── Nota de voz ───────────────────────────────────────────────
            //
            // El bot no puede leer un audio, y pasárselo con el texto vacío
            // solo produce un «no entendí». Se acusa recibo AHORA y se
            // transcribe después de haberle contestado a Evolution: la
            // transcripción tarda ~1,5 s de mediana, pero se midió un pico de
            // 34 s, y esperar eso aquí haría que Evolution reintentara el
            // webhook y el cliente recibiera todo por duplicado.
            //
            // El acuse no es cortesía: es lo que convierte ese pico raro en una
            // espera explicada en lugar de un bot que parece colgado.
            $transcribir = null;
            $bot = null;

            // ── Factura por foto del TITULAR ──────────────────────────────
            //
            // Va ANTES que el bot: el titular no está chateando con el menú,
            // está mandando su factura de proveedor. La puerta es el número
            // destino de los avisos — el único que la empresa declaró suyo;
            // sin ella, cualquier cliente crearía compras mandando una foto.
            $factura = null;
            if ($guardado && $waId !== ''
                && class_exists(\App\Support\Avisos\FacturaWhatsApp::class)
                && \App\Support\Avisos\FacturaWhatsApp::candidata($companyId, $numero, $tipo)) {
                $factura = ['instancia' => $instancia, 'wa_id' => $waId];
                $bot = [
                    'respuestas' => ['📄 Recibí tu documento, dame un momento mientras lo leo…'],
                    'sello'      => substr(md5($numero . '|factura|' . $waId), 0, 10),
                    'escalar'    => false,
                    'paso'       => '',
                ];
            }

            // ── Asistente de GERENCIA (titular de boticas sin bot de clientes) ──
            //
            // Mismo candado que la factura: solo el número destino. Va después
            // de la factura (una foto del titular es una factura, no un menú) y
            // solo cuando la empresa NO tiene bot de clientes: donde hay bot
            // (INNOMAX), el titular ya tiene sus propios comandos (#bot).
            // Avisos v2 — horario del bot: fuera de hora se contesta UNA vez al
            // día por número y la consulta queda en el buzón con aviso al
            // titular. El equipo y las conversaciones que lleva una persona no
            // pasan por aquí: el horario es del bot, no de la botica.
            if ($v2 && $bot === null && ! $v2Equipo && ! $v2Tomada && ($fuera = V2::fueraDeHorario($companyId)) !== null) {
                $primera = \Illuminate\Support\Facades\Cache::add(
                    "wa2:fuera:{$companyId}:{$numero}:" . now('America/Lima')->toDateString(), 1, now()->addHours(20)
                );
                $bot = [
                    'respuestas' => $primera ? [$fuera] : [],
                    'sello'      => substr(md5($numero . '|fuera|' . ($waId ?: microtime(true))), 0, 10),
                    'escalar'    => true,
                    'paso'       => 'fuera_de_horario',
                ];
            }

            // Validación del pago por WhatsApp: el TITULAR responde «ok 4» o
            // «no 4 motivo» al aviso del pedido. Va antes del asistente de
            // gerencia (mismo número); el trabajo pesado —venta, comprobante,
            // auto-despacho— se difiere al terminating, como la factura.
            // Acepta el número de orden («ok OV01-000045», «ok ov1-45») y el id
            // histórico («ok 4»). La orden se busca SOLO en esta empresa.
            $validarWa = null;
            $conPagoWa = class_exists(\App\Support\Botica\PagoWhatsApp::class)
                && \App\Support\Botica\PagoWhatsApp::activo($companyId)
                && \App\Support\Botica\PagoWhatsApp::avisoActivo($companyId);
            $idValidar = null;
            if (preg_match('/^(ok|si|sí|no)\s+([a-z]{2}\s?\d{1,2}\s?[-–_.]?\s?\d{1,9})\b\s*(.*)$/iu', trim($texto), $mVal)) {
                $ordenVal = class_exists(\App\Support\Botica\PagoWhatsApp::class)
                    ? \App\Support\Botica\PagoWhatsApp::ordenEnTexto($companyId, $mVal[2]) : null;
                $idValidar = $ordenVal ? (int) $ordenVal->id : null;
            } elseif (preg_match('/^(ok|si|sí|no)\s+(?:wa-?)?(\d{1,10})\s*(.*)$/iu', trim($texto), $mVal)) {
                $idValidar = (int) $mVal[2];
            }
            if ($bot === null && $factura === null && $guardado && $idValidar
                && (($conPagoWa) || (class_exists(\App\Support\Botica\VentaBot::class) && \App\Support\Botica\VentaBot::activo($companyId)))) {
                $dest = \App\Support\WhatsApp::destino($companyId);
                if ($dest && preg_replace('/\D/', '', $numero) === preg_replace('/\D/', '', $dest)) {
                    $validarWa = [
                        'id'      => $idValidar,
                        'aceptar' => mb_strtolower($mVal[1])[0] !== 'n',
                        'motivo'  => trim($mVal[3]),
                    ];
                    $codigoVal = \App\Support\Botica\PedidoCodigo::de(\Illuminate\Support\Facades\DB::table('wa_pedidos')
                        ->where('company_id', $companyId)->where('id', $idValidar)->first()) ?: ('WA-' . $idValidar);
                    $bot = [
                        'respuestas' => ['Validando la orden *' . $codigoVal . '*… te confirmo en unos segundos. ⏳'],
                        'sello'      => substr(md5($numero . '|val|' . ($waId ?: microtime(true))), 0, 10),
                        'escalar'    => false,
                        'paso'       => 'validacion',
                    ];
                }
            }

            $gaudio = null;
            if ($bot === null && $factura === null && $guardado && ! $this->botActivo($companyId)
                && class_exists(\App\Support\Gerencia\Bot::class)
                && \App\Support\Gerencia\Bot::atiende($companyId, $numero, $tipo)) {
                if ($tipo === 'audio' && $texto === '' && $waId !== ''
                    && class_exists(\App\Support\Gerencia\Voz::class)
                    && \App\Support\Gerencia\Voz::disponible()) {
                    $gaudio = ['instancia' => $instancia, 'wa_id' => $waId];
                    $bot = [
                        'respuestas' => ['🎧 Escuchando tu nota de voz, dame un segundo…'],
                        'sello'      => substr(md5($numero . '|gaudio|' . $waId), 0, 10),
                        'escalar'    => false,
                        'paso'       => '',
                    ];
                } elseif ($texto !== '') {
                    $g = \App\Support\Gerencia\Bot::atender($companyId, $numero, $texto);
                    $bot = ['respuestas' => $g['respuestas'], 'sello' => $g['sello'], 'escalar' => false, 'paso' => ''];
                }
            }

            // class_exists porque Support\Innomax es opcional: hay instancias
            // sin él, y allí un audio debe seguir el camino de siempre en vez
            // de reventar el webhook.
            // Innomax Pase (filtro bot↔humano): un número marcado «atención
            // humana» no recibe bot ni acuse de audio — su mensaje queda en el
            // buzón y el aviso al titular suena, como cuando no había bot.
            $modoHumano = $guardado
                && class_exists(\App\Support\Innomax\Bot::class)
                && \App\Support\Innomax\Bot::atencionHumana($companyId, $numero);
            // Avisos v2: la conversación la tomó una persona desde la bandeja.
            if (! $modoHumano && $v2Tomada) $modoHumano = true;
            // Tienda → WhatsApp (Import King): la tomó una persona, o el
            // vendedor le escribió desde el celular.
            if (! $modoHumano && $guardado && class_exists(\App\Support\Botica\Prospectos::class)
                && \App\Support\Botica\Prospectos::tomada($companyId, $numero)) $modoHumano = true;

            // ── Bot de ventas de Imports King (fase 4) ────────────────────
            //
            // Exclusivo: con `bot_ik.c{id}.enabled` encendido, ni VentaBot, ni el
            // menú v2, ni el bot genérico contestan (todos exigen `$bot === null`).
            // El motor corre DESPUÉS de responder a Evolution (terminating): la IA
            // puede tardar y Evolution reintenta el webhook si espera. Con bot
            // apagado este bloque no hace nada y el flujo es el de siempre.
            //  · persona/equipo/titular: silencio (el marcador solo bloquea al resto);
            //  · fuera del piloto: silencio, pero el titular sí recibe el aviso genérico.
            $ik = null;
            if ($bot === null && $factura === null && $guardado && ! $modoHumano
                && class_exists(\App\Support\Botica\Bot\Motor::class)
                && \App\Support\Botica\Bot\Config::activo($companyId)) {
                try {
                    $fuera = WhatsApp::fueraDePiloto($companyId, $numero);
                    $silencio = $fuera || $v2Equipo || $this->esTitular($companyId, $numero);
                    $idTocado = self::idInteractivo(is_array($data['message'] ?? null) ? $data['message'] : []);
                    $ik = [
                        'silencio'  => $silencio,
                        'texto'     => $idTocado ?? $texto,
                        'tipo'      => $tipo,
                        'instancia' => $instancia,
                        'wa_id'     => $waId,
                        'nombre'    => trim((string) ($data['pushName'] ?? $d['pushName'] ?? '')),
                        'audio'     => $tipo === 'audio' && $texto === '' && $waId !== '',
                    ];
                    $bot = [
                        'respuestas' => [],
                        'sello'      => substr(md5($numero . '|ik|' . ($waId ?: microtime(true))), 0, 10),
                        // Fuera de piloto nadie le contesta: el titular se entera por el aviso de siempre.
                        'escalar'    => $fuera,
                        'paso'       => 'bot_ik',
                    ];
                } catch (\Throwable $e) {
                    Log::warning('Bot IK (marcador): ' . $e->getMessage());
                    $ik = null;
                }
            }

            // Repartidor en ruta: sus ubicaciones (fijas o en vivo) alimentan
            // el tracking del pedido y «entregado» lo cierra. Va antes del bot
            // de ventas porque el repartidor puede ser también cliente.
            if ($bot === null && $factura === null && $guardado
                && class_exists(\App\Support\Botica\VentaBot::class)
                && \Illuminate\Support\Facades\Schema::hasTable('wa_pedidos')) {
                try {
                    $nRep = preg_replace('/\D/', '', $numero);
                    $enRuta = $nRep === '' ? null : \Illuminate\Support\Facades\DB::table('wa_pedidos')
                        ->where('company_id', $companyId)->where('delivery_numero', $nRep)
                        ->where('estado', 'en_camino')->orderByDesc('id')->first();
                    if ($enRuta) {
                        $msgLoc = ($data['message'] ?? $d['message'] ?? []);
                        $loc = $msgLoc['locationMessage'] ?? $msgLoc['liveLocationMessage'] ?? [];
                        if (in_array($tipo, ['ubicacion', 'ubicacion_viva'], true) && isset($loc['degreesLatitude'])) {
                            $primera = $enRuta->delivery_actualizado_at === null;
                            \Illuminate\Support\Facades\DB::table('wa_pedidos')->where('id', $enRuta->id)->update([
                                'delivery_lat' => (float) $loc['degreesLatitude'],
                                'delivery_lng' => (float) $loc['degreesLongitude'],
                                'delivery_actualizado_at' => now(), 'updated_at' => now(),
                            ]);
                            if ($primera) {
                                $bot = ['respuestas' => ["📍 Recibido: el seguimiento del pedido *" . \App\Support\Botica\PedidoCodigo::de($enRuta) . "* quedó activo. Escribe *entregado* al terminar."],
                                        'sello' => substr(md5($numero . '|rep|' . ($waId ?: microtime(true))), 0, 10),
                                        'escalar' => false, 'paso' => 'reparto'];
                            } else {
                                // Las actualizaciones siguientes son silenciosas:
                                // responder a cada latido sería spam al repartidor.
                                $bot = ['respuestas' => [], 'sello' => 'rep', 'escalar' => false, 'paso' => 'reparto'];
                            }
                        } elseif (preg_match('/^(entregado|entregue|entregué|listo|ya entregue)$/iu', trim($texto))) {
                            \Illuminate\Support\Facades\DB::table('wa_pedidos')->where('id', $enRuta->id)
                                ->update(['estado' => 'entregado', 'updated_at' => now()]);
                            \App\Support\Avisos\Cola::encolar($companyId, 'venta_wa', $enRuta->numero,
                                "✅ Tu pedido *" . \App\Support\Botica\PedidoCodigo::de($enRuta) . "* fue entregado. ¡Gracias por tu compra! 💚",
                                "venta_wa_ent:{$enRuta->id}", 24);
                            $bot = ['respuestas' => ["Anotado: pedido *" . \App\Support\Botica\PedidoCodigo::de($enRuta) . "* entregado. 💪"],
                                    'sello' => substr(md5($numero . '|repok|' . ($waId ?: microtime(true))), 0, 10),
                                    'escalar' => false, 'paso' => 'reparto'];
                        }
                    }
                } catch (\Throwable $e) {
                    Log::warning('Tracking reparto: ' . $e->getMessage());
                }
            }

            // Cita de la agenda: el cliente responde «1» (confirmo) o «2»
            // (cambiar hora) a su recordatorio. Gana sobre el bot de ventas:
            // si hay una cita recordada esperando respuesta, el 1 es ESO.
            if (! $modoHumano && $bot === null && $factura === null && $guardado
                && in_array(trim($texto), ['1', '2'], true)
                && class_exists(\App\Support\Botica\AgendaApp::class)
                && \Illuminate\Support\Facades\Schema::hasTable('agenda_citas')
                && \App\Support\Botica\AgendaApp::activa($companyId)) {
                try {
                    $nCita = preg_replace('/\D/', '', $numero);
                    $cita = $nCita === '' ? null : \Illuminate\Support\Facades\DB::table('agenda_citas')
                        ->where('company_id', $companyId)->where('numero', $nCita)
                        ->whereIn('estado', ['recordada', 'confirmada'])
                        ->where('fecha', '>=', now()->toDateString())
                        ->orderBy('fecha')->orderBy('hora')->first();
                    if ($cita) {
                        if (trim($texto) === '1') {
                            \Illuminate\Support\Facades\DB::table('agenda_citas')->where('id', $cita->id)
                                ->update(['estado' => 'confirmada', 'updated_at' => now()]);
                            $bot = ['respuestas' => ["¡Confirmado! Te esperamos el *" . \App\Http\Controllers\Api\AgendaCitaController::fechaHumanaEstatica($cita->fecha) . " a las {$cita->hora}*. 💚"],
                                    'sello' => substr(md5($numero . '|cita1|' . $cita->id), 0, 10), 'escalar' => false, 'paso' => 'agenda'];
                        } else {
                            $bot = ['respuestas' => ['Listo, la tienda te escribe en un momento para coordinar otra hora. 🙏'],
                                    'sello' => substr(md5($numero . '|cita2|' . $cita->id), 0, 10), 'escalar' => true, 'paso' => 'agenda'];
                        }
                    }
                } catch (\Throwable $e) {
                    Log::warning('Agenda cita respuesta: ' . $e->getMessage());
                }
            }

            // Avisos v2 — menú de nodos. Va después de la agenda (su «1» gana) y
            // antes del bot de ventas: el nodo «Hacer un pedido» le cede la
            // conversación, y lo que el menú no reconoce sigue hacia él.
            if ($v2 && ! $modoHumano && $bot === null && $factura === null) {
                $otroBot = $this->botActivo($companyId)
                    || (class_exists(\App\Support\Botica\VentaBot::class) && \App\Support\Botica\VentaBot::activo($companyId));
                // Si tocó un botón del menú, manda su id: «wa2n:12» lleva al
                // nodo aunque la etiqueta visible se haya recortado.
                $textoMenu = self::idInteractivo(is_array($data['message'] ?? null) ? $data['message'] : []) ?? $texto;
                $m = V2::menuResponder($companyId, $numero, $textoMenu, [
                    'equipo'   => $v2Equipo,
                    'cliente'  => (bool) $this->clienteEntrante,
                    'nombre'   => trim((string) ($data['pushName'] ?? $d['pushName'] ?? '')),
                    'otro_bot' => $otroBot,
                ]);
                if ($m !== null) {
                    $bot = [
                        'respuestas' => $m['respuestas'],
                        'sello'      => substr(md5($numero . '|menu|' . ($waId ?: microtime(true))), 0, 10),
                        'escalar'    => (bool) $m['escalar'],
                        'paso'       => 'menu',
                    ];
                }
            }

            // Bot de VENTAS de boticas (venta_wa.c{id}.enabled): atiende a los
            // clientes cuando el bot de servicio (INNOMAX) no aplica. El titular
            // ya fue atendido antes por el asistente de gerencia.
            if (! $modoHumano && $bot === null && $factura === null && $guardado
                && ! $this->botActivo($companyId)
                && class_exists(\App\Support\Botica\VentaBot::class)
                && \App\Support\Botica\VentaBot::activo($companyId)) {
                try {
                    $loc = ($data['message'] ?? $d['message'] ?? [])['locationMessage'] ?? [];
                    $rv = \App\Support\Botica\VentaBot::responder($companyId, $numero, $texto, [
                        'tipo' => $tipo, 'instancia' => $instancia, 'wa_id' => $waId,
                        'nombre' => trim((string) ($data['pushName'] ?? $d['pushName'] ?? '')),
                        'lat' => $loc['degreesLatitude'] ?? null,
                        'lng' => $loc['degreesLongitude'] ?? null,
                    ] + self::medio($data['message'] ?? []));
                    if ($rv !== null && ! empty($rv['respuestas'])) {
                        $bot = [
                            'respuestas' => $rv['respuestas'],
                            'sello'      => substr(md5($numero . '|venta|' . ($waId ?: microtime(true))), 0, 10),
                            'escalar'    => ! empty($rv['derivar']),
                            'paso'       => 'venta',
                        ];
                    }
                } catch (\Throwable $e) {
                    Log::warning('VentaBot: ' . $e->getMessage());
                }
            }

            if (! $modoHumano && $bot === null && $factura === null && $guardado && $tipo === 'audio' && $texto === '' && $waId !== ''
                && $this->botActivo($companyId)
                && class_exists(Transcripcion::class) && Transcripcion::disponible()) {
                $transcribir = ['instancia' => $instancia, 'wa_id' => $waId];
                $bot = [
                    'respuestas' => ['🎧 Escuchando tu nota de voz, dame un segundo…'],
                    'sello'      => substr(md5($numero . '|audio|' . $waId), 0, 10),
                    'escalar'    => false,
                    'paso'       => '',
                ];
            } elseif (! $modoHumano && $bot === null && $factura === null && $guardado) {
                $bot = $this->responderConBot($companyId, $numero, $texto, [
                    'tipo'      => $tipo,
                    'instancia' => $instancia,
                    'wa_id'     => $waId,
                    // El nombre del perfil: el saludo del menú lo usa si está.
                    'nombre'    => trim((string) ($data['pushName'] ?? $d['pushName'] ?? '')),
                ] + self::medio($data['message'] ?? []));
            }

            // Despacho inmediato, después de responderle a Evolution. Si se
            // hiciera antes, Evolution esperaría a que salga el WhatsApp y
            // reintentaría el webhook por timeout — duplicando el mensaje.
            $avisarTitular = $guardado
                && ($bot === null || ! empty($bot['escalar']))
                && Catalogo::activo($companyId, 'mensaje_entrante');

            if ($bot !== null || $avisarTitular) {
                app()->terminating(function () use ($companyId, $numero, $bot, $avisarTitular, $transcribir, $factura, $gaudio, $validarWa, $ik) {
                    try {
                        // Bot de ventas de Imports King: va primero, antes de cualquier otro despacho.
                        if ($ik !== null && empty($ik['silencio'])) {
                            $this->atenderBotIk($companyId, $numero, $ik);
                        }

                        // Las respuestas del bot van SIN pausa entre mensajes:
                        // quien escribe está mirando la pantalla, y los 15-30 s
                        // que la cola usa para los avisos aquí serían un bot
                        // que parece colgado.
                        if ($bot !== null) {
                            foreach ($bot['respuestas'] as $i => $texto) {
                                // Menú v2: una respuesta puede ser botones o
                                // lista, con su texto plano de respaldo.
                                $inter = null;
                                if (is_array($texto)) { $inter = $texto['interactivo'] ?? null; $texto = (string) ($texto['texto'] ?? ''); }
                                Cola::encolar($companyId, 'bot', $numero, $texto,
                                    'bot:' . $numero . ':' . $bot['sello'] . ':' . $i, 1, $inter);
                            }
                            // 20: un guion de evidencia puede traer hasta 15 pasos más apertura y cierre en un solo turno.
                            Cola::drenarBot(20, $companyId);
                        }

                        // Con el acuse ya entregado, se valida el pedido: venta,
                        // comprobante y auto-despacho, y la respuesta por la cola.
                        if ($validarWa !== null) {
                            $rv = \App\Support\Botica\ValidacionPedido::porWhatsApp(
                                $companyId, $validarWa['id'], $validarWa['aceptar'], $validarWa['motivo']
                            );
                            Cola::encolar($companyId, 'venta_wa', $numero, $rv, 'val:' . $validarWa['id'] . ':' . md5($rv), 1);
                            Cola::drenar(5, 0, 0, $companyId, 'venta_wa');
                        }

                        // Ya salió el acuse de recibo; ahora sí se transcribe.
                        if ($transcribir !== null) {
                            $this->atenderAudio($companyId, $numero, $transcribir);
                        }

                        // La nota de voz del TITULAR la atiende el asistente de
                        // gerencia: transcribe y responde él mismo por la cola.
                        if ($gaudio !== null) {
                            \App\Support\Gerencia\Bot::atenderAudio($companyId, $numero, $gaudio['instancia'], $gaudio['wa_id']);
                        }

                        // Y la factura del titular, con el acuse ya entregado.
                        if ($factura !== null) {
                            \App\Support\Avisos\FacturaWhatsApp::procesar(
                                $companyId, $numero, $factura['instancia'], $factura['wa_id']
                            );
                        }

                        if ($avisarTitular) {
                            // Un TRASPASO no puede quedar silenciado por el
                            // aviso ordinario. La huella normal es el número y
                            // dura 6 h: si el cliente ya escribió esta mañana,
                            // el «te paso con una persona» de ahora se
                            // descartaría por duplicado y el técnico no se
                            // enteraría de que le toca atender. Se le da huella
                            // propia y ventana corta: ni lo tapa el aviso de
                            // antes, ni se convierte en un timbre continuo.
                            $escalado = $bot !== null && ! empty($bot['escalar']);

                            foreach (\App\Support\Avisos\MensajeEntranteAviso::mensajes($companyId, false) as $m) {
                                $huella = $escalado ? 'escalacion:' . $numero : ($m['dedupe'] ?? null);
                                $horas  = $escalado ? 1 : (int) ($m['dedupe_horas'] ?? 6);
                                Cola::encolar($companyId, 'mensaje_entrante', $m['numero'], $m['texto'], $huella, $horas);
                            }
                            Cola::drenar(5, 0, 0, $companyId, 'mensaje_entrante');
                        }
                    } catch (\Throwable $e) {
                        Log::warning('Entrante: despacho inmediato falló: ' . $e->getMessage());
                    }
                });
            }

            // La captura del pago se baja y se lee AL FINAL: la IA tarda segundos
            // y no debe retrasar las respuestas del bot registradas arriba.
            if ($pagoWa !== null) {
                app()->terminating(function () use ($companyId, $numero, $pagoWa) {
                    \App\Support\Botica\PagoWhatsApp::procesarCaptura(
                        $companyId, $numero, $pagoWa['instancia'], $pagoWa['wa_id'],
                        $pagoWa['mime'], (int) $pagoWa['tamano'], $pagoWa['nombre']
                    );
                });
            }
        } catch (\Throwable $e) {
            Log::warning('WhatsApp entrante: ' . $e->getMessage());
        }

        return response()->json(['ok' => true], 200);
    }

    /**
     * ¿Contesta el bot a este mensaje? Devuelve sus respuestas, o null.
     *
     * El bot es OPCIONAL y va por empresa (`bot.c{id}.enabled`): una botica que
     * solo quiere avisos no puede encontrarse de golpe con un menú automático
     * contestándole a sus clientes.
     *
     * Degrada solo: si el motor no está desplegado en esta instancia,
     * devuelve null y todo sigue como antes. Así el webhook nunca depende de
     * que un módulo opcional exista — que es la forma en que este sistema se
     * despliega, por partes y en siete sitios.
     *
     * NUNCA propaga una excepción: si el bot revienta, el mensaje ya está
     * guardado en el buzón y el titular recibe su aviso. Peor que un bot que
     * no contesta es un webhook que devuelve 500 y hace que Evolution
     * reintente el mismo mensaje en bucle.
     */
    /**
     * El vendedor escribió desde el celular del negocio. Lo que manda el propio
     * sistema (bot, avisos, respuestas) también llega como «propio»: se
     * reconoce porque está en la cola de los últimos minutos con el mismo
     * texto. Solo cuenta para clientes que ya escribieron (con conversación).
     */
    private function vendedorEscribio(array $d, array $data): void
    {
        try {
            if (! class_exists(\App\Support\Botica\Prospectos::class) || ! \App\Support\Botica\Prospectos::disponible()) return;
            $jid = (string) ($data['key']['remoteJid'] ?? '');
            if ($jid === '' || str_contains($jid, '@g.us') || str_contains($jid, 'status@')) return;
            $numero = preg_replace('/\D/', '', explode('@', $jid)[0] ?? '');
            if (str_contains($jid, '@lid')) { if ($pn = WhatsApp::telefonoDeLid($jid)) $numero = $pn; else WhatsApp::marcarLid($numero); }
            $cid = WhatsApp::empresaDeInstancia(trim((string) ($d['instance'] ?? $d['instanceName'] ?? '')));
            if ($numero === '' || ! $cid) return;
            if (! DB::table('whatsapp_conversaciones')->where('company_id', $cid)->where('numero', $numero)->exists()) return;

            [$texto] = self::contenido(is_array($data['message'] ?? null) ? $data['message'] : []);
            $delSistema = Schema::hasTable('whatsapp_queue') && DB::table('whatsapp_queue')->where('company_id', $cid)
                ->whereIn('numero', [$numero, substr($numero, -9)])
                ->where('created_at', '>=', now()->subMinutes(15))
                ->when($texto !== '', fn ($q) => $q->where('texto', $texto))
                ->exists();
            if ($delSistema || WhatsApp::salioDelSistema($cid, $numero)) return;
            \App\Support\Botica\Traza::anotar($cid, $numero, 'entrada', 'mensaje.del_vendedor', $texto !== '' ? $texto : '[adjunto del vendedor]', [], null, (string) ($data['key']['id'] ?? ''));
            \App\Support\Botica\Prospectos::tomar($cid, $numero, null);
        } catch (\Throwable $e) {
            Log::warning('Entrante propio: ' . $e->getMessage());
        }
    }

    /**
     * Bot de ventas de Imports King: transcribe el audio si hace falta, corre el
     * motor y encola las respuestas SIN pausa entre mensajes (quien escribe
     * mira la pantalla). Corre en `terminating`, ya contestado el webhook.
     * Nunca lanza: lo que falle queda en el log y el mensaje sigue en el buzón.
     */
    private function atenderBotIk(int $companyId, string $numero, array $ik): void
    {
        try {
            // Evolution reintenta: el mismo mensaje no se procesa dos veces.
            if ($ik['wa_id'] !== '' && ! \Illuminate\Support\Facades\Cache::add("bot_ik:visto:{$companyId}:{$ik['wa_id']}", 1, now()->addMinutes(15))) return;

            $texto = (string) $ik['texto'];
            $sello = substr(md5($numero . '|ik|' . ($ik['wa_id'] !== '' ? $ik['wa_id'] : microtime(true))), 0, 10);

            // Nota de voz: en pausa semanal no se transcribe (el motor solo avisa del horario).
            if ($ik['audio'] && ! \App\Support\Botica\Bot\Motor::enPausa($companyId)) {
                if (class_exists(Transcripcion::class) && Transcripcion::disponible()) {
                    Cola::encolar($companyId, 'bot', $numero, \App\Support\Botica\Bot\Variantes::paraCliente($companyId, $numero, 'audio.acuse'), 'bot:audio-acuse:' . $numero . ':' . $ik['wa_id'], 1);
                    Cola::drenarBot(5, $companyId);
                    $texto = (string) Transcripcion::deWhatsApp((string) $ik['instancia'], (string) $ik['wa_id']);
                    if (trim($texto) !== '') {
                        try {
                            if (Schema::hasTable('whatsapp_inbox')) {
                                DB::table('whatsapp_inbox')->where('company_id', $companyId)->where('wa_id', (string) $ik['wa_id'])
                                    ->update(['texto' => mb_substr($texto, 0, 2000), 'updated_at' => now()]);
                            }
                        } catch (\Throwable $e) { /* el buzón es de consulta */ }
                    } else {
                        Cola::encolar($companyId, 'bot', $numero, \App\Support\Botica\Bot\Variantes::paraCliente($companyId, $numero, 'audio.fallo'), 'bot:audio-fallo:' . $numero . ':' . $ik['wa_id'], 1);
                        Cola::drenarBot(5, $companyId);
                        return;
                    }
                } else {
                    Cola::encolar($companyId, 'bot', $numero, \App\Support\Botica\Bot\Variantes::paraCliente($companyId, $numero, 'audio.no_disponible'), 'bot:audio-nodisp:' . $numero . ':' . $ik['wa_id'], 1);
                    Cola::drenarBot(5, $companyId);
                    return;
                }
                $ik['tipo'] = 'texto';
            }

            $r = \App\Support\Botica\Bot\Motor::responder($companyId, $numero, $texto, [
                'tipo' => $ik['tipo'], 'nombre' => $ik['nombre'], 'wa_id' => $ik['wa_id'],
            ]);

            foreach ($r['respuestas'] as $i => $m) {
                $inter = null;
                if (is_array($m)) { $inter = $m['interactivo'] ?? null; $m = (string) ($m['texto'] ?? ''); }
                Cola::encolar($companyId, 'bot', $numero, $m, 'bot:' . $numero . ':' . $sello . ':' . $i, 1, $inter);
            }
            if ($r['respuestas']) Cola::drenarBot(20, $companyId);   // 20: un guion con fotos y videos puede pasar de 10 mensajes
            // Aviso al asesor cuando el bot deriva (lo encola el motor si la derivación avisa).
            Cola::drenar(5, 0, 0, $companyId, 'bot_deriva');
        } catch (\Throwable $e) {
            Log::warning("Bot IK [{$companyId}] falló con {$numero}: " . $e->getMessage());
        }
    }

    /** ¿Escribe el número destino de los avisos (el titular que valida)? */
    private function esTitular(int $companyId, string $numero): bool
    {
        $dest = preg_replace('/\D/', '', (string) WhatsApp::destino($companyId));
        $n = preg_replace('/\D/', '', $numero);
        return $dest !== '' && ($dest === $n || substr($dest, -9) === substr($n, -9));
    }

    /** ¿Esta empresa tiene el bot encendido? */
    private function botActivo(int $companyId): bool
    {
        if (! class_exists(\App\Support\Innomax\Bot::class)) return false;
        $on = \App\Support\GlobalSetting::get("bot.c{$companyId}.enabled");
        return $on !== null && $on !== '' && filter_var($on, FILTER_VALIDATE_BOOLEAN);
    }

    /**
     * Transcribe la nota de voz y la mete en el flujo como si se hubiera escrito.
     *
     * Corre YA FUERA del webhook, así que puede tardar sin provocar reintentos.
     *
     * La transcripción se guarda también en el buzón: sin eso, el titular abre
     * la bandeja y ve una fila vacía que solo dice «audio», y el técnico no
     * sabe qué le dijeron sin ponerse a escuchar.
     *
     * Si no se pudo entender, se dice y se pide por escrito. Callar dejaría al
     * cliente esperando una respuesta que no va a llegar, después de haberle
     * prometido que estábamos escuchando.
     */
    private function atenderAudio(int $companyId, string $numero, array $audio): void
    {
        try {
            $texto = \App\Support\Innomax\Transcripcion::deWhatsApp(
                (string) $audio['instancia'],
                (string) $audio['wa_id']
            );

            if ($texto === null || trim($texto) === '') {
                Cola::encolar($companyId, 'bot', $numero,
                    'No logré entender la nota de voz. ¿Me lo escribes en un mensaje, por favor?',
                    'bot:audio-fallo:' . $numero . ':' . $audio['wa_id'], 1);
                Cola::drenarBot(5, $companyId);
                return;
            }

            // Se anota en el buzón por wa_id, que ya es único por empresa.
            try {
                if (Schema::hasTable('whatsapp_inbox')) {
                    DB::table('whatsapp_inbox')
                        ->where('company_id', $companyId)
                        ->where('wa_id', (string) $audio['wa_id'])
                        ->update(['texto' => mb_substr($texto, 0, 2000), 'updated_at' => now()]);
                }
            } catch (\Throwable $e) {
                // El buzón es para consulta; que falle no debe cortar la respuesta.
            }

            // Y ahora sí: al bot como texto normal. Lo que ya sabe interpretar
            // frases sueltas se aplica igual a una dictada.
            // `de_audio` avisa al bot de que esto se dictó: no debe tratarlo
            // como un saludo de primer contacto y descartarlo.
            $r = $this->responderConBot($companyId, $numero, $texto, ['tipo' => 'texto', 'de_audio' => true]);
            if ($r === null) return;

            foreach ($r['respuestas'] as $i => $t) {
                Cola::encolar($companyId, 'bot', $numero, $t,
                    'bot:' . $numero . ':' . $r['sello'] . ':' . $i, 1);
            }
            Cola::drenarBot(10, $companyId);
        } catch (\Throwable $e) {
            Log::warning("Innomax: fallo atendiendo la nota de voz de {$numero}: " . $e->getMessage());
        }
    }

    private function responderConBot(int $companyId, string $numero, string $texto, array $extra = []): ?array
    {
        try {
            if (! class_exists(\App\Support\Innomax\Bot::class)) return null;

            $on = \App\Support\GlobalSetting::get("bot.c{$companyId}.enabled");
            if ($on === null || $on === '' || ! filter_var($on, FILTER_VALIDATE_BOOLEAN)) return null;

            $r = \App\Support\Innomax\Bot::responder($companyId, $numero, $texto, $extra);
            $respuestas = array_values(array_filter(
                (array) ($r['respuestas'] ?? []),
                fn ($t) => is_string($t) && trim($t) !== ''
            ));
            if (! $respuestas) return null;

            return [
                'respuestas' => $respuestas,
                // El sello hace única la huella de cada tanda: sin él, dos
                // respuestas iguales en la misma conversación —«no entendí»,
                // que se repite— se descartarían por duplicadas y el usuario
                // vería silencio justo cuando más perdido está.
                'sello'      => substr(md5($numero . '|' . $texto . '|' . microtime(true)), 0, 10),
                'escalar'    => (bool) ($r['derivar'] ?? $r['escalar'] ?? false),
                'paso'       => (string) ($r['paso'] ?? ''),
            ];
        } catch (\Throwable $e) {
            Log::warning("Bot [{$companyId}] falló con «" . mb_substr($texto, 0, 40) . '»: ' . $e->getMessage());
            return null;
        }
    }

    /**
     * Qué mandó: el texto y de qué tipo.
     *
     * WhatsApp mete el texto en un sitio distinto según el tipo de mensaje, y
     * las imágenes y videos lo traen como pie de foto. Sin esto, un cliente que
     * manda la foto de una receta con «¿tienen esto?» aparecería como un
     * mensaje vacío y no se avisaría.
     *
     * @return array{0:string,1:string} [texto, tipo]
     */
    private static function contenido(array $msg): array
    {
        $t = fn ($v) => trim((string) $v);

        if (isset($msg['conversation']))                  return [$t($msg['conversation']), 'texto'];
        if (isset($msg['extendedTextMessage']['text']))   return [$t($msg['extendedTextMessage']['text']), 'texto'];
        if (isset($msg['imageMessage']))     return [$t($msg['imageMessage']['caption'] ?? ''), 'imagen'];
        if (isset($msg['videoMessage']))     return [$t($msg['videoMessage']['caption'] ?? ''), 'video'];
        if (isset($msg['documentMessage']))  return [$t($msg['documentMessage']['fileName'] ?? ''), 'documento'];
        if (isset($msg['audioMessage']))     return ['', 'audio'];
        if (isset($msg['liveLocationMessage'])) return ['', 'ubicacion_viva'];
        if (isset($msg['locationMessage']))  return ['', 'ubicacion'];
        if (isset($msg['contactMessage']))   return [$t($msg['contactMessage']['displayName'] ?? ''), 'contacto'];

        // Respuesta a botones o lista (menú v2): se guarda lo que el cliente
        // VIO al tocar; el id del botón lo lee aparte idInteractivo().
        $r = self::respuestaInteractiva($msg);
        // Sin texto visible se guarda el id: un mensaje vacío se descartaría
        // antes de llegar al menú.
        if ($r !== null) return [$t($r['texto'] ?? '') ?: $t($r['id'] ?? ''), 'texto'];

        return ['', 'otro'];
    }

    /**
     * Botón o fila de lista tocados: ['id' => ?string, 'texto' => ?string].
     *
     * Llegan de cuatro formas —botón clásico, lista, plantilla y «native flow»
     * (el que usan los botones nuevos)— y con las claves escritas distinto
     * según el motor: Node las da en camelCase (`selectedButtonId`) y Go con
     * las etiquetas del proto (`selectedButtonID`). Se leen sin distinguir
     * mayúsculas para no depender de ninguna de las dos.
     */
    private static function respuestaInteractiva(array $msg): ?array
    {
        $get = function ($arr, string ...$ruta) {
            foreach ($ruta as $clave) {
                if (! is_array($arr)) return null;
                $hallado = null;
                foreach ($arr as $k => $v) {
                    if (is_string($k) && strcasecmp($k, $clave) === 0) { $hallado = $v; break; }
                }
                if ($hallado === null) return null;
                $arr = $hallado;
            }
            return is_scalar($arr) ? (string) $arr : $arr;
        };

        if (($b = $get($msg, 'buttonsResponseMessage')) !== null) {
            return [
                'id'    => $get($b, 'selectedButtonId'),
                'texto' => $get($b, 'selectedDisplayText') ?? $get($b, 'Response', 'SelectedDisplayText'),
            ];
        }
        if (($l = $get($msg, 'listResponseMessage')) !== null) {
            return ['id' => $get($l, 'singleSelectReply', 'selectedRowId'), 'texto' => $get($l, 'title')];
        }
        if (($tb = $get($msg, 'templateButtonReplyMessage')) !== null) {
            return ['id' => $get($tb, 'selectedId'), 'texto' => $get($tb, 'selectedDisplayText')];
        }
        if (($ir = $get($msg, 'interactiveResponseMessage')) !== null) {
            $params = $get($ir, 'nativeFlowResponseMessage', 'paramsJson');
            $p = is_string($params) ? json_decode($params, true) : null;
            return [
                'id'    => is_array($p) ? (isset($p['id']) ? (string) $p['id'] : null) : null,
                'texto' => $get($ir, 'body', 'text'),
            ];
        }
        return null;
    }

    /** Id del botón o fila tocados, si es uno del menú v2 («wa2…»). */
    private static function idInteractivo(array $msg): ?string
    {
        $r = self::respuestaInteractiva($msg);
        $id = is_array($r) ? trim((string) ($r['id'] ?? '')) : '';
        return $id !== '' && (str_starts_with($id, 'wa2') || str_starts_with($id, 'ik:')) ? $id : null;
    }

    /**
     * Mime y peso del adjunto, tal como los anuncia WhatsApp.
     *
     * Se leen del aviso del webhook y no se piden aparte porque el peso es lo
     * que decide si merece la pena bajar el archivo: el endpoint de medios de
     * Evolution lo devuelve en base64 dentro de un JSON, y un video de 60 MB
     * son ~80 MB de cadena que json_decode materializa en memoria de un webhook
     * compartido. Vienen de fuera, así que Evidencia vuelve a comprobar el tope
     * sobre lo que de verdad recibe; esto solo evita la llamada inútil.
     *
     * @return array{mime:string, tamano:int}  Vacío/0 cuando no vienen: no se estima.
     */
    private static function medio(array $msg): array
    {
        foreach (['imageMessage', 'videoMessage', 'documentMessage', 'audioMessage'] as $k) {
            if (! isset($msg[$k]) || ! is_array($msg[$k])) continue;
            return [
                'mime'   => trim((string) ($msg[$k]['mimetype'] ?? '')),
                'tamano' => (int) ($msg[$k]['fileLength'] ?? 0),
            ];
        }

        return ['mime' => '', 'tamano' => 0];
    }

    /**
     * Guarda el mensaje en el buzón. Devuelve false si ya estaba.
     *
     * La llave natural es el id del mensaje en WhatsApp: Evolution reintenta el
     * webhook cuando el backend tarda, y sin este candado el mismo mensaje
     * entraría dos veces y avisaría dos veces.
     */
    private function guardarEntrante(int $companyId, string $numero, string $texto, string $tipo, string $instancia, array $sobre, array $data): bool
    {
        if (! Schema::hasTable('whatsapp_inbox')) return false;

        $waId = trim((string) ($data['key']['id'] ?? ''));

        if ($waId !== '' && DB::table('whatsapp_inbox')
                ->where('company_id', $companyId)->where('wa_id', $waId)->exists()) {
            return false;   // reintento de Evolution: ya lo tenemos
        }

        // El nombre de perfil que expone WhatsApp. Puede venir vacío; no se
        // inventa nada, y entonces el aviso muestra solo el número.
        $nombre = trim((string) ($data['pushName'] ?? $sobre['pushName'] ?? ''));

        // ¿Es alguien de la cartera? Sirve para decir «te escribió Rosa Pérez»
        // en vez de un número suelto, que es lo que hace útil el aviso.
        $customerId = null;
        try {
            if (Schema::hasTable('customers') && Schema::hasColumn('customers', 'phone')) {
                $cortos = [$numero];
                if (strlen($numero) === 11 && str_starts_with($numero, '51')) $cortos[] = substr($numero, 2);
                $customerId = DB::table('customers')->where('company_id', $companyId)
                    ->where(function ($q) use ($cortos) {
                        foreach ($cortos as $c) {
                            // Se compara sin separadores: en la ficha el teléfono
                            // viene escrito de mil formas («999 888 777», «+51…»).
                            $q->orWhereRaw("regexp_replace(coalesce(phone,''), '\\D', '', 'g') LIKE ?", ['%' . $c]);
                        }
                    })
                    ->value('id');
            }
        } catch (\Throwable $e) {
            // Sin cartera cruzable el aviso sale igual, solo que con el número.
        }

        // El mensaje CRUDO del adjunto se guarda porque evolution-go no sabe
        // bajar un medio por su id: hay que devolverle el contenido (ver
        // WhatsApp::bajarMedia()). Solo para adjuntos —un texto no aporta
        // nada— y solo si la columna existe: en una instancia sin la migración
        // corrida el buzón sigue funcionando exactamente igual que antes.
        $crudo = null;
        $mensaje = is_array($data['message'] ?? null) ? $data['message'] : [];
        $adjunto = isset($mensaje['imageMessage']) || isset($mensaje['videoMessage'])
            || isset($mensaje['documentMessage']) || isset($mensaje['audioMessage'])
            || isset($mensaje['stickerMessage']);
        // Avisos v2: un tipo de adjunto que la botica no acepta no se guarda
        // crudo — sin él no se puede bajar, y eso es lo que «descartar sin
        // bajarlo» promete. El equipo queda fuera: su foto es una factura.
        if ($adjunto && class_exists(V2::class) && V2::activa($companyId) && ! V2::esEquipo($companyId, $numero)
            && ! V2::adjuntoPermitido($companyId, $tipo)) {
            $adjunto = false;
        }
        if ($adjunto) {
            $json = json_encode($mensaje);
            // Tope de 256 KB por fila: un JSON de proto con vistas previas
            // puede engordar, y el buzón no es un almacén de archivos.
            if (is_string($json) && strlen($json) <= 262144) $crudo = $json;
        }

        try {
            $fila = [
                'company_id'  => $companyId,
                'numero'      => $numero,
                'nombre'      => $nombre !== '' ? mb_substr($nombre, 0, 120) : null,
                'customer_id' => $customerId,
                // v2: tapar datos sensibles / no guardar el texto. Sin la app,
                // textoParaGuardar() devuelve el texto tal cual.
                'texto'       => class_exists(V2::class) ? V2::textoParaGuardar($companyId, $texto) : $texto,
                'tipo'        => $tipo,
                'instancia'   => $instancia !== '' ? mb_substr($instancia, 0, 60) : null,
                'wa_id'       => $waId !== '' ? mb_substr($waId, 0, 120) : null,
                'avisado'     => false,
                'recibido_at' => now(),
                'created_at'  => now(),
                'updated_at'  => now(),
            ];
            if ($crudo !== null && Schema::hasColumn('whatsapp_inbox', 'mensaje_crudo')) {
                $fila['mensaje_crudo'] = $crudo;
            }
            DB::table('whatsapp_inbox')->insert($fila);
            $this->clienteEntrante = $customerId ? (int) $customerId : null;
            return true;
        } catch (\Throwable $e) {
            // Choque con la clave única = reintento de Evolution. No es error.
            return false;
        }
    }

    /** Avisos v2: anota en el buzón por qué no se atendió un entrante. */
    private function marcarDescartado(int $companyId, string $waId, string $motivo): void
    {
        try {
            if ($waId === '' || ! Schema::hasColumn('whatsapp_inbox', 'descartado')) return;
            DB::table('whatsapp_inbox')->where('company_id', $companyId)->where('wa_id', $waId)
                ->update(['descartado' => $motivo, 'avisado' => true, 'updated_at' => now()]);
        } catch (\Throwable $e) {
            // el buzón es de consulta: que falle no cambia que no se atiende
        }
    }

    // ═════════ Destinatarios y flujos del bot (app «Avisos por WhatsApp») ═════════
    //
    // La app del MicroHub administra QUIÉN puede hablar con el bot, quién
    // recibe copia de cada aviso y qué flujos ofrece el webhook. El motor es
    // la tabla whatsapp_contactos + los settings whatsapp.c{id}.flujo.*; el
    // titular (destino) conserva todos los poderes implícitamente.

    public function contactos(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        return response()->json([
            'contactos' => $this->contactosDe($tid),
            'flujos'    => $this->flujosDe($tid),
        ]);
    }

    public function contactoGuardar(Request $request, $id = null)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! \Illuminate\Support\Facades\Schema::hasTable('whatsapp_contactos')) {
            return response()->json(['message' => 'Esta instalación aún no tiene la tabla de destinatarios (falta migrar).'], 422);
        }

        $nombre = mb_substr(trim((string) $request->input('nombre', '')), 0, 80);
        $avisos = $request->input('avisos', null);       // null = todos los tipos
        if (is_array($avisos)) {
            $claves = array_map(fn ($c) => $c::clave(), Catalogo::clases());
            $avisos = array_values(array_intersect(array_map('strval', $avisos), $claves));
        } else {
            $avisos = null;
        }

        $campos = [
            'nombre'         => $nombre,
            'puede_gerencia' => (bool) $request->input('puede_gerencia', false),
            'recibe_avisos'  => (bool) $request->input('recibe_avisos', false),
            'puede_facturas' => (bool) $request->input('puede_facturas', false),
            'avisos'         => $avisos === null ? null : json_encode($avisos),
            'updated_at'     => now(),
        ];

        if ($id !== null) {
            $fila = DB::table('whatsapp_contactos')->where('id', (int) $id)->where('company_id', $tid)->first();
            if (! $fila) return response()->json(['message' => 'Destinatario no encontrado.'], 404);
            if ($nombre === '') unset($campos['nombre']);
            DB::table('whatsapp_contactos')->where('id', $fila->id)->update($campos + ['activo' => true]);
        } else {
            $numero = \App\Support\Avisos\Contactos::agregar($tid, (string) $request->input('numero', ''), $nombre);
            if ($numero === null) {
                return response()->json(['message' => 'Ese número no parece un celular válido. Escríbelo con los 9 dígitos (empieza en 9) o con el 51 delante.'], 422);
            }
            $titular = WhatsApp::destino($tid);
            if ($titular && $numero === $titular) {
                DB::table('whatsapp_contactos')->where('company_id', $tid)->where('numero', $numero)->delete();
                return response()->json(['message' => 'Ese es el teléfono del dueño: ya tiene todos los permisos, no hace falta agregarlo.'], 422);
            }
            DB::table('whatsapp_contactos')->where('company_id', $tid)->where('numero', $numero)->update($campos);
        }

        return response()->json(['ok' => true, 'contactos' => $this->contactosDe($tid)]);
    }

    public function contactoQuitar(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $fila = DB::table('whatsapp_contactos')->where('id', (int) $id)->where('company_id', $tid)->first();
        if (! $fila) return response()->json(['message' => 'Destinatario no encontrado.'], 404);

        // Baja lógica: conserva el historial pero pierde todo poder al instante.
        DB::table('whatsapp_contactos')->where('id', $fila->id)->update(['activo' => false, 'updated_at' => now()]);

        return response()->json(['ok' => true, 'contactos' => $this->contactosDe($tid)]);
    }

    /** PUT /avisos/flujos — interruptores de lo que el bot ofrece por chat. */
    public function flujos(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        foreach (['gerencia', 'facturas'] as $flujo) {
            if ($request->has($flujo)) {
                \App\Support\GlobalSetting::set(
                    "whatsapp.c{$tid}.flujo.{$flujo}",
                    $request->boolean($flujo) ? '1' : '0'
                );
            }
        }

        return response()->json(['ok' => true, 'flujos' => $this->flujosDe($tid)]);
    }

    private function contactosDe(int $tid): array
    {
        if (! \Illuminate\Support\Facades\Schema::hasTable('whatsapp_contactos')) return [];

        return DB::table('whatsapp_contactos')
            ->where('company_id', $tid)->where('activo', true)->orderBy('id')
            ->get()->map(function ($c) {
                $c->avisos = $c->avisos !== null ? json_decode((string) $c->avisos, true) : null;
                return $c;
            })->all();
    }

    private function flujosDe(int $tid): array
    {
        return [
            'gerencia' => \App\Support\GlobalSetting::get("whatsapp.c{$tid}.flujo.gerencia") !== '0',
            'facturas' => \App\Support\GlobalSetting::get("whatsapp.c{$tid}.flujo.facturas") !== '0',
        ];
    }

    // ═════════ Opciones dinámicas del menú del bot (con validación) ═════════
    //
    // El gestor escribe una frase; ANTES de dejarla entrar al menú se prueba
    // contra el dispatcher analítico: si algún intent la responde, se acepta
    // (mostrando la vista previa con datos reales); si no, se rechaza — una
    // opción de menú que responde «no entendí» es peor que no existir.

    /** POST /avisos/menu/probar {frase} — ¿podemos responder esto? */
    public function menuProbar(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $frase = trim((string) $request->input('frase', ''));
        if (mb_strlen($frase) < 3) return response()->json(['message' => 'Escribe la frase de la opción.'], 422);

        $r = null;
        if (class_exists(\App\Http\Controllers\Api\NlAnalyticsController::class)) {
            try {
                $r = app(\App\Http\Controllers\Api\NlAnalyticsController::class)->responder($tid, $frase);
            } catch (\Throwable $e) {
                Log::warning('menuProbar: ' . $e->getMessage());
            }
        }

        if (! is_array($r)) {
            return response()->json([
                'ok'      => false,
                'message' => 'No tengo datos para responder eso todavía. Reformúlala (p. ej. «top productos», «ventas por día») o pide la consulta nueva a soporte.',
            ]);
        }

        return response()->json([
            'ok'            => true,
            'intent'        => $r['intent'],
            'consulta_desc' => $r['consulta_desc'] ?? '',
            'titulo'        => $r['titulo'] ?? '',
            'vista_previa'  => class_exists(\App\Support\Gerencia\Bot::class)
                ? \App\Support\Gerencia\Bot::formatearAnalitica($r) : '',
        ]);
    }

    /** GET /avisos/menu — opciones dinámicas guardadas. */
    public function menuVer(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        return response()->json([
            'extras'  => class_exists(\App\Support\Gerencia\Bot::class) ? \App\Support\Gerencia\Bot::extras($tid) : [],
            'maximo'  => 3,
        ]);
    }

    /** PUT /avisos/menu {extras: [{frase, intent}]} — guarda las validadas. */
    public function menuGuardar(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $crudas = (array) $request->input('extras', []);
        if (count($crudas) > 3) return response()->json(['message' => 'Máximo 3 opciones dinámicas: un menú más largo no se lee en el teléfono.'], 422);

        $validos = class_exists(\App\Http\Controllers\Api\NlAnalyticsController::class)
            ? array_keys(\App\Http\Controllers\Api\NlAnalyticsController::INTENTS)
            : [];

        $limpias = [];
        foreach ($crudas as $e) {
            $frase  = mb_substr(trim((string) ($e['frase'] ?? '')), 0, 60);
            $intent = (string) ($e['intent'] ?? '');
            if ($frase === '' || ! in_array($intent, $validos, true)) {
                return response()->json(['message' => "La opción «{$frase}» no está validada: pruébala primero."], 422);
            }
            $limpias[] = ['frase' => $frase, 'intent' => $intent];
        }

        \App\Support\GlobalSetting::set("whatsapp.c{$tid}.menu_extra", json_encode($limpias, JSON_UNESCAPED_UNICODE));

        return response()->json(['ok' => true, 'extras' => $limpias]);
    }
}
