<?php
namespace App\Support;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * WhatsApp — envío a través del servidor propio de Evolution API.
 *
 * Configuración POR EMPRESA sobre GlobalSetting, mismo patrón que PanicButton,
 * LoyaltyCard y ComplaintBook:
 *
 *   whatsapp.c{id}.enabled   → interruptor de la empresa
 *   whatsapp.c{id}.instance  → su instancia en Evolution
 *   whatsapp.c{id}.destino   → a qué número escribir; si está vacío se usa el
 *                              teléfono de la empresa (companies.telefono)
 *
 * La instancia es POR EMPRESA a propósito: cada botica tiene su propio número
 * de WhatsApp, y una instancia compartida haría que los mensajes de Emanuel
 * Pharma salieran desde el número de Botica Lima. La clave de la API, en
 * cambio, es una sola del servidor y vive en el .env: no la elige el cliente.
 *
 * NUNCA se llama desde un controlador dentro de la petición del usuario. Un
 * envío tarda y puede fallar; si el cajero espera a WhatsApp para cerrar una
 * venta, la venta se cae con él. Se usa desde comandos programados, igual que
 * sunat:send-pending.
 */
class WhatsApp
{
    /** Corte de la petición al servidor de Evolution, en segundos. */
    private const TIMEOUT = 20;

    // ═════════════════════════════════════════════════════════════════════════
    // MODO PRUEBA — arma la petición, no la manda
    // ═════════════════════════════════════════════════════════════════════════
    //
    // Añadido 21-09-2026 para que el smoke (ApiServiceSmoke) pueda ejecutar
    // rutas que en producción mandan un WhatsApp real (crear/cobrar/despachar
    // un pedido, vincular/desvincular una sesión…) sin que salga nada de
    // verdad. Es la contraparte de Http::preventStrayRequests(): esas rutas
    // hablan por curl_init directo, no por el facade Http de Laravel, así que
    // ningún doble de Laravel las tapa — de ahí que estuvieran en
    // RUTAS_NO_SANDBOXEABLES en vez de probarse.
    //
    // $capturas es null = modo prueba APAGADO (comportamiento de siempre, sin
    // tocar). No-null = ENCENDIDO: cada método de esta clase arma la MISMA
    // petición que armaría para mandar (método, ruta, cuerpo — el JSON real),
    // la empuja aquí, y devuelve como si Evolution hubiera contestado 2xx —
    // sin llamar a curl_exec en ningún punto del código.
    //
    // Estático a propósito: en PHP-FPM (sin Octane) cada petición HTTP es un
    // proceso nuevo, así que esto no puede filtrarse de una petición real a
    // otra. DENTRO de una misma petición (el propio smoke, que corre varios
    // casos seguidos) es responsabilidad de quien activa el modo prueba
    // apagarlo en un finally apenas termina su caso — por eso
    // desactivarModoPrueba() no lanza nunca y es seguro llamarla más de una
    // vez.
    private static ?array $capturas = null;

    /** Enciende el modo prueba y vacía lo capturado de una corrida anterior. */
    public static function activarModoPrueba(): void
    {
        self::$capturas = [];
    }

    /** Apaga el modo prueba. Idempotente: llamarla sin estar encendido no hace nada. */
    public static function desactivarModoPrueba(): void
    {
        self::$capturas = null;
    }

    /** Lo que se habría mandado desde que se activó, sin mandarse. */
    public static function capturasDePrueba(): array
    {
        return self::$capturas ?? [];
    }

    private static function enModoPrueba(): bool
    {
        return self::$capturas !== null;
    }

    /** Registra una captura y la devuelve, para que el propio método la use como "lo que se mandó". */
    private static function capturar(string $metodo, string $ruta, ?array $cuerpo): array
    {
        $fila = ['metodo' => $metodo, 'ruta' => $ruta, 'cuerpo' => $cuerpo];
        self::$capturas[] = $fila;
        return $fila;
    }

    public static function settingKey(int $companyId, string $key): string
    {
        return "whatsapp.c{$companyId}.{$key}";
    }

    /**
     * Nombre de instancia derivado de la empresa, para cuando aún no se
     * configuró ninguna.
     *
     * Se deriva del slug —el identificador estable del negocio— y no del
     * nombre comercial, que el cliente cambia. Así dos boticas nunca comparten
     * sesión por accidente, que es lo que ocurre con un literal compartido.
     */
    public static function instanciaPorDefecto(?int $companyId): string
    {
        if (! $companyId) return 'sin-empresa';
        try {
            if (Schema::hasTable('companies')) {
                $slug = trim((string) DB::table('companies')->where('id', $companyId)->value('slug'));
                $slug = strtolower(preg_replace('/[^a-zA-Z0-9-]+/', '-', $slug));
                $slug = trim($slug, '-');
                if ($slug !== '') return 'botica-' . $slug;
            }
        } catch (\Throwable $e) {
            // Sin base a mano, el id ya distingue: lo importante es no
            // devolver un nombre compartido.
        }
        return 'botica-empresa-' . $companyId;
    }

    /**
     * De qué empresa es una instancia de Evolution. Es el camino INVERSO al de
     * config(), y lo necesita el webhook de entrada: Evolution avisa «llegó un
     * mensaje a venta2» y hay que saber a qué botica pertenece venta2.
     *
     * Se busca primero entre las instancias CONFIGURADAS a mano, porque son las
     * que el usuario creó desde la pantalla y mandan sobre el nombre derivado.
     * Recién después se prueba con el derivado del slug.
     *
     * Devuelve null si ninguna empresa reclama esa instancia — y entonces el
     * mensaje NO se atribuye a nadie, que es lo correcto: adivinar la empresa
     * en un sistema multiempresa es filtrar el mensaje de un cliente a otra
     * botica.
     */
    public static function empresaDeInstancia(string $instance): ?int
    {
        $instance = trim($instance);
        if ($instance === '') return null;

        try {
            if (! Schema::hasTable('companies')) return null;
            $ids = DB::table('companies')->where('is_active', true)->pluck('id');

            foreach ($ids as $id) {
                $propia = trim((string) GlobalSetting::get(self::settingKey((int) $id, 'instance')));
                if ($propia !== '' && strcasecmp($propia, $instance) === 0) return (int) $id;
            }
            foreach ($ids as $id) {
                if (strcasecmp(self::instanciaPorDefecto((int) $id), $instance) === 0) return (int) $id;
            }
        } catch (\Throwable $e) {
            return null;
        }
        return null;
    }

    /**
     * ¿Hay servidor de mensajería configurado? Sin esto no se intenta nada.
     *
     * Desde que hay dos motores, basta con UNO: una instalación que solo tenga
     * evolution-go configurado (sin Node) también está configurada.
     */
    public static function configurado(): bool
    {
        return (trim((string) env('EVOLUTION_URL')) !== ''
                && trim((string) env('EVOLUTION_API_KEY')) !== '')
            || self::configuradoGo();
    }

    // ═════════════════════════════════════════════════════════════════════════
    // DOS MOTORES — Evolution v2 (Node, el de siempre) y evolution-go (fork)
    // ═════════════════════════════════════════════════════════════════════════
    //
    // Añadido 25-09-2026 (F2 del plan de migración; contrato y mediciones en
    // INFORME_F1_CONTRATO_EVOLUTION_GO.md). No son dos versiones de la misma
    // API, son dos APIs distintas: en el Node la instancia va en la RUTA y la
    // clave es UNA global; en evolution-go la instancia sale del TOKEN del
    // header `apikey` y la clave global solo sirve para administración. Las
    // rutas tampoco coinciden (/message/sendText/{i} contra /send/text), y el
    // webhook se registra en sitios distintos.
    //
    // El reparto es POR INSTANCIA y sale del .env a propósito: durante la
    // migración conviven números reales en los dos motores y mover uno no
    // puede tocar a los demás (F4/F5 del plan). Sin EVOLUTION_GO_INSTANCIAS
    // —o con la lista vacía— TODO va al Node: desplegar la configuración no
    // cambia nada hasta que se nombra la primera instancia.

    /**
     * Motor que atiende una instancia: 'go' o 'node'.
     *
     * EVOLUTION_GO_INSTANCIAS es una lista de nombres separados por comas; el
     * valor «*» manda todo al Go (para una instalación que ya nació en Go, no
     * para producción de PjgFactSalud).
     */
    public static function motorDe(string $instancia): string
    {
        // Sin URL **y** clave de administración, el Go no está configurado: una
        // lista de instancias a medias NO puede llevarse tráfico a un servidor
        // al que después no se le puede crear nada.
        if (! self::configuradoGo()) return 'node';

        // Sin el Node configurado, Go es el único motor que existe: no hay a
        // qué «volver». Así una instancia sin EVOLUTION_URL (emanuelpharma, el
        // apex) o una a la que se le retire el Node no depende de que alguien
        // recuerde poner EVOLUTION_GO_INSTANCIAS=* ni de que la pantalla haya
        // elegido motor. Es lo que permite apagar el Node de verdad.
        if (! self::configuradoNode()) return 'go';

        // El INTERRUPTOR de la pantalla manda sobre la lista del .env: es el que
        // puede usar quien atiende la botica, sin entrar al servidor. La lista
        // del .env queda como valor por defecto de una instalación que todavía
        // no eligió nada (y como red de seguridad para automatismos).
        $elegido = self::motorGuardado($instancia);
        if ($elegido === 'go' || $elegido === 'node') return $elegido;

        $lista = trim((string) env('EVOLUTION_GO_INSTANCIAS', ''));
        if ($lista === '*') return 'go';

        foreach (explode(',', $lista) as $n) {
            if (strcasecmp(trim($n), trim($instancia)) === 0) return 'go';
        }
        return 'node';
    }

    /** Clave del interruptor de motor de una instancia (vive en system_settings). */
    public static function claveMotor(string $instancia): string
    {
        return 'whatsapp.motor.' . trim($instancia);
    }

    /**
     * Lo que eligió la pantalla: 'node', 'go' — o '' si todavía no eligió nada
     * y manda la lista del .env.
     */
    public static function motorGuardado(string $instancia): string
    {
        try {
            $v = strtolower(trim((string) GlobalSetting::get(self::claveMotor($instancia), '')));
            return ($v === 'go' || $v === 'node') ? $v : '';
        } catch (\Throwable $e) {
            // Sin base a mano se cae al valor del .env, nunca a un error: la
            // pantalla se abre igual y el interruptor simplemente no está.
            return '';
        }
    }

    /** Deja escrito el motor elegido desde la pantalla. Ignora valores raros. */
    public static function fijarMotor(string $instancia, string $motor): void
    {
        $motor = strtolower(trim($motor));
        if ($motor !== 'go' && $motor !== 'node') return;
        GlobalSetting::set(self::claveMotor($instancia), $motor);
    }

    /** ¿Esta instalación tiene un evolution-go al que poder cambiarse? */
    public static function goDisponible(): bool
    {
        return self::configuradoGo();
    }

    /**
     * Token de una instancia en evolution-go. Se DERIVA, no se guarda.
     *
     * evolution-go exige elegir un token al crear la instancia y lo usa como
     * credencial en todas las llamadas de esa instancia. Guardarlo obligaría a
     * una columna nueva y a mantenerla sincronizada si la instancia se recrea
     * (que es justo lo que hace «vincular»); derivarlo del nombre con un
     * secreto del servidor da lo mismo sin estado, y todos los llamadores ya
     * tienen el nombre de la instancia a mano. Sin el secreto no se puede
     * adivinar (HMAC-SHA256), pero sigue siendo el MISMO token tras un
     * reinicio o un redespliegue.
     *
     * El prefijo «pjg-» deja ver en la base de evolution-go qué tokens son
     * nuestros y cuáles se crearon a mano desde su Manager.
     */
    public static function tokenGo(string $instancia): string
    {
        $secreto = trim((string) env('EVOLUTION_GO_TOKEN_SECRET', ''));
        // Sin secreto propio se cuelga de la clave del servidor: nunca queda
        // vacío (eso daría tokens adivinables) aunque el .env esté incompleto.
        if ($secreto === '') $secreto = trim((string) env('EVOLUTION_API_KEY', '')) . '|evolution-go';

        return 'pjg-' . substr(hash_hmac('sha256', trim($instancia), $secreto), 0, 40);
    }

    /** ¿Está configurado el Evolution API de Node (el servidor clásico)? */
    public static function configuradoNode(): bool
    {
        return trim((string) env('EVOLUTION_URL', '')) !== ''
            && trim((string) env('EVOLUTION_API_KEY', '')) !== '';
    }

    /** ¿Hay servidor evolution-go configurado (URL + clave de administración)? */
    public static function configuradoGo(): bool
    {
        return trim((string) env('EVOLUTION_GO_URL', '')) !== ''
            && trim((string) env('EVOLUTION_GO_API_KEY', '')) !== '';
    }

    private static function baseGo(): string
    {
        return rtrim(trim((string) env('EVOLUTION_GO_URL', '')), '/');
    }

    /**
     * Petición a evolution-go autenticada como LA INSTANCIA (su token).
     *
     * Mismo contrato que llamar(): [status HTTP (0 si no conectó), datos, error
     * de red]. Y misma regla del modo prueba: se captura y se devuelve un 200
     * falso, sin tocar la red.
     *
     * @return array{0:int,1:mixed,2:?string}
     */
    private static function pedirGo(string $metodo, string $ruta, ?array $cuerpo, int $timeout, string $instancia): array
    {
        if (self::enModoPrueba()) {
            $capturado = self::capturar(strtoupper($metodo), $ruta, $cuerpo);
            return [200, ['modo_prueba' => true, 'se_habria_mandado' => $capturado], null];
        }
        return self::curlGo($metodo, $ruta, $cuerpo, $timeout, self::tokenGo($instancia));
    }

    /**
     * /flow/* de evolution-go como LA INSTANCIA (motor de flujos de la v2).
     * Mismo contrato que pedirGo(); lo usa {@see Avisos\V2Ciclo} para pausar
     * los flujos cuando la app v2 se pausa o se desinstala.
     *
     * @return array{0:int,1:mixed,2:?string}
     */
    public static function pedirFlujosGo(string $metodo, string $ruta, ?array $cuerpo, string $instancia): array
    {
        if (! self::configuradoGo()) return [0, null, 'Sin servidor Evolution Go configurado.'];
        return self::pedirGo($metodo, '/flow' . $ruta, $cuerpo, 15, $instancia);
    }

    /** Petición a evolution-go autenticada como ADMINISTRACIÓN (clave global). */
    private static function pedirGoAdmin(string $metodo, string $ruta, ?array $cuerpo, int $timeout): array
    {
        if (self::enModoPrueba()) {
            $capturado = self::capturar(strtoupper($metodo), $ruta, $cuerpo);
            return [200, ['modo_prueba' => true, 'se_habria_mandado' => $capturado], null];
        }
        return self::curlGo($metodo, $ruta, $cuerpo, $timeout, trim((string) env('EVOLUTION_GO_API_KEY', '')));
    }

    private static function curlGo(string $metodo, string $ruta, ?array $cuerpo, int $timeout, string $clave): array
    {
        $ch = curl_init(self::baseGo() . $ruta);
        $opciones = [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CUSTOMREQUEST  => strtoupper($metodo),
            CURLOPT_TIMEOUT        => $timeout,
            CURLOPT_HTTPHEADER     => [
                'Content-Type: application/json',
                'apikey: ' . $clave,
            ],
        ];
        if ($cuerpo !== null) $opciones[CURLOPT_POSTFIELDS] = json_encode($cuerpo);
        curl_setopt_array($ch, $opciones);

        $respuesta = curl_exec($ch);
        $status    = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $errCurl   = curl_error($ch);
        curl_close($ch);

        if ($respuesta === false || $status === 0) {
            return [0, null, 'No se pudo conectar con el servidor de WhatsApp: ' . ($errCurl ?: 'sin respuesta')];
        }
        return [$status, json_decode((string) $respuesta, true), null];
    }

    /**
     * URL a la que Evolution debe reenviar los mensajes entrantes.
     *
     * Se arma con la base PÚBLICA de esta instancia y el token de la ruta. La
     * base va en su propia variable y NO se deduce de APP_URL: en boticalima2,
     * APP_URL sigue diciendo `/boticalima2` mientras el borde ya sirve INNOMAX
     * en `/innomax`, así que deducirla habría dado una URL que responde 404 y
     * un bot mudo sin ningún error a la vista.
     *
     * @return string|null  null = falta configuración; no hay nada que registrar.
     */
    public static function webhookUrl(): ?string
    {
        $token = trim((string) env('WHATSAPP_WEBHOOK_TOKEN', ''));
        if ($token === '') return null;

        $base = rtrim(trim((string) env('WHATSAPP_WEBHOOK_BASE', '')), '/');
        if ($base === '') $base = rtrim(trim((string) config('app.url')), '/');
        if ($base === '') return null;

        return $base . '/api/public/whatsapp/entrante/' . $token;
    }

    /**
     * Suscribe una instancia a los mensajes entrantes.
     *
     * SE LLAMA SIEMPRE QUE SE CREA UNA INSTANCIA. Evolution guarda el webhook
     * junto a la instancia, así que al borrarla y recrearla —que es justo lo
     * que hace «vincular» para poder mostrar un QR nuevo— la suscripción se va
     * con ella. Registrarlo a mano una vez no basta: el siguiente re-vinculado
     * lo borra otra vez.
     *
     * El fallo era invisible: la pantalla decía «vinculado», el teléfono
     * contestaba en WhatsApp y no aparecía ningún error; simplemente nadie
     * respondía nunca. Por eso se registra en el mismo acto que la creación.
     *
     * No lanza: que falle la suscripción no debe deshacer una vinculación que
     * sí funcionó; quien llama decide si avisar.
     *
     * @return array{0:bool,1:?string}  [ok, motivo del fallo]
     */
    public static function registrarWebhook(string $instancia): array
    {
        $url = self::webhookUrl();
        if ($url === null) {
            return [false, 'Falta WHATSAPP_WEBHOOK_TOKEN o la base pública (WHATSAPP_WEBHOOK_BASE / APP_URL).'];
        }

        if (self::motorDe($instancia) === 'go') {
            // evolution-go NO tiene /webhook/set (404 medido, informe F1 §3.5):
            // la suscripción viaja CON la conexión y queda guardada en la fila
            // de la instancia. Conectar además arranca la sesión, así que sobre
            // una instancia ya vinculada esto es una reconexión inocua.
            [$status, $datos, $err] = self::pedirGo('POST', '/instance/connect', [
                'webhookUrl' => $url,
                // El evento se llama MESSAGE, no MESSAGES_UPSERT.
                'subscribe'  => ['MESSAGE'],
            ], 25, $instancia);

            if ($err !== null) {
                self::log("No se pudo suscribir la instancia {$instancia} a los mensajes entrantes: {$err}");
                return [false, $err];
            }
            if ($status < 200 || $status >= 300) {
                $err = self::errorDe($datos, $status);
                self::log("No se pudo suscribir la instancia {$instancia} a los mensajes entrantes: {$err}");
                return [false, $err];
            }
            return [true, null];
        }

        [$status, $datos] = self::llamar('POST', '/webhook/set/' . rawurlencode($instancia), [
            'webhook' => [
                'enabled'  => true,
                'url'      => $url,
                'byEvents' => false,
                'base64'   => true,
                // Solo mensajes entrantes: suscribirse a todo llena el log de
                // eventos de presencia y acuses que nadie atiende.
                'events'   => ['MESSAGES_UPSERT'],
            ],
        ], 20);

        if ($status < 200 || $status >= 300) {
            $err = self::errorDe($datos, $status);
            // La URL lleva el token dentro: jamás se registra en el log.
            self::log("No se pudo suscribir la instancia {$instancia} a los mensajes entrantes: {$err}");
            return [false, $err];
        }
        return [true, null];
    }

    /**
     * Configuración de una empresa.
     *
     * Viene APAGADO por defecto: encender WhatsApp para todas las boticas a la
     * vez porque una lo pidió sería mandar mensajes que nadie autorizó.
     */
    public static function config(?int $companyId): array
    {
        $enabled = false;
        $destino = '';
        // El nombre por defecto se DERIVA de la empresa, nunca es un literal
        // compartido. Antes caía en 'ventas' cuando faltaba la configuración,
        // así que una botica sin configurar mandaba —y desvinculaba— la sesión
        // de otra sin que nadie lo notara. Un valor por defecto compartido en
        // un sistema multiempresa es una fuga esperando ocurrir.
        $instance = self::instanciaPorDefecto($companyId);

        if ($companyId) {
            $flag = GlobalSetting::get(self::settingKey($companyId, 'enabled'));
            if ($flag !== null && $flag !== '') {
                $enabled = (bool) filter_var($flag, FILTER_VALIDATE_BOOLEAN);
            }
            $i = trim((string) GlobalSetting::get(self::settingKey($companyId, 'instance')));
            if ($i !== '') $instance = $i;
            $destino = trim((string) GlobalSetting::get(self::settingKey($companyId, 'destino')));
        }

        return [
            'enabled'    => $enabled,
            'instance'   => $instance,
            'destino'    => $destino,
            'configurado'=> self::configurado(),
        ];
    }

    /**
     * A qué número se le escribe: el configurado para la empresa o, si no hay,
     * el teléfono de la empresa en Configuración.
     */
    public static function destino(int $companyId): ?string
    {
        $cfg = self::config($companyId);
        if ($cfg['destino'] !== '') {
            return self::normalizar($cfg['destino']);
        }
        if (! Schema::hasTable('companies')) return null;
        $co = DB::table('companies')->where('id', $companyId)->first();
        return self::normalizar($co->telefono ?? null);
    }

    /**
     * Formato internacional sin «+», espacios ni guiones. Devuelve null si el
     * número no sirve — NO lanza, porque quien llama suele estar recorriendo
     * empresas y un teléfono mal escrito no puede detener el resto.
     *
     * Se valida de verdad y no solo se limpia: un número mal formado NO da
     * error en Evolution —responde 200 y el mensaje nunca llega—, así que el
     * fallo sería invisible. Un fijo no tiene WhatsApp y se descarta.
     *
     * Mismas reglas que los clientes de Node y Python del módulo
     * evolution-whatsapp: si divergieran, un número aceptado aquí sería
     * rechazado allá.
     */
    public static function normalizar($entrada): ?string
    {
        $n = preg_replace('/\D/', '', (string) ($entrada ?? ''));
        if ($n === '') return null;
        if (strpos($n, '00') === 0) $n = substr($n, 2);

        if (strlen($n) === 11 && strpos($n, '51') === 0) {
            return $n[2] === '9' ? $n : null;         // tras 51 debe ir un 9
        }
        if (strlen($n) === 9 && $n[0] === '9') return '51' . $n;
        if (strlen($n) === 10 && strpos($n, '09') === 0) return '51' . substr($n, 1);
        return null;
    }

    /**
     * Anota que el SISTEMA acaba de mandarle algo a este número. WhatsApp devuelve al webhook
     * todo lo que sale de la línea como «mensaje propio»; sin esta marca, el comprobante en PDF o
     * cualquier envío que no pasa por la cola se tomaría por «el vendedor escribió desde el
     * celular» y el bot callaría 2 horas con ese cliente.
     */
    public static function marcarSalida(int $companyId, string $numero): void
    {
        $n = self::destinoEnvio($numero);
        if ($n) \Illuminate\Support\Facades\Cache::put("wa:sistema:{$companyId}:{$n}", 1, now()->addSeconds(180));
    }

    public static function salioDelSistema(int $companyId, string $numero): bool
    {
        $n = self::destinoEnvio($numero);
        return $n && \Illuminate\Support\Facades\Cache::has("wa:sistema:{$companyId}:{$n}");
    }

    /**
     * Quien escribe con un «nombre de usuario» de WhatsApp (@Tonyxd147) no comparte su celular: WhatsApp manda un LID
     * («34093886603398@lid») que no se puede traducir. normalizar() lo rechaza (no es un celular), y por eso el bot
     * preparaba la respuesta y no salía nada (21-10). El webhook lo marca aquí y los envíos lo aceptan como destino.
     */
    public static function marcarLid(string $digitos): void
    {
        $l = preg_replace('/\D/', '', explode(':', explode('@', $digitos)[0])[0]);
        if ($l !== '') \Illuminate\Support\Facades\Cache::put("wa:esLid:{$l}", 1, now()->addDays(60));
    }

    /** ¿Este destino es un LID? Marcado por el webhook, o escrito ya con «@lid». */
    public static function esLid($entrada): bool
    {
        $e = (string) ($entrada ?? '');
        if ($e === '') return false;
        if (str_ends_with($e, '@lid')) return true;
        $l = preg_replace('/\D/', '', $e);
        return $l !== '' && \Illuminate\Support\Facades\Cache::has("wa:esLid:{$l}");
    }

    /**
     * Destino de un ENVÍO: el celular normalizado, o «<lid>@lid» si es un LID conocido (evolution-go acepta el JID
     * tal cual). Solo para enviar: las pantallas y los datos del cliente siguen usando normalizar() estricto.
     */
    public static function destinoEnvio($entrada): ?string
    {
        $n = self::normalizar($entrada);
        if ($n) return $n;
        if (! self::esLid($entrada)) return null;
        $l = preg_replace('/\D/', '', explode(':', explode('@', (string) $entrada)[0])[0]);
        return $l !== '' ? $l . '@lid' : null;
    }

    /**
     * Celular real de un LID de WhatsApp («31199179358364@lid»).
     *
     * WhatsApp ya no entrega siempre el número del cliente: para algunos manda
     * un identificador interno (LID). Guardarlo como si fuera el celular rompe
     * todo lo que va por número (unir el voucher a su orden sin código,
     * responderle, la ficha del cliente). evolution-go guarda cada par LID →
     * celular en whatsmeow_lid_map (base evogo_auth). Null si no se conoce.
     */
    public static function telefonoDeLid(string $lid): ?string
    {
        $l = preg_replace('/\D/', '', explode(':', explode('@', $lid)[0])[0]);
        if ($l === '') return null;
        $pn = \Illuminate\Support\Facades\Cache::get("wa:lid:{$l}");
        if ($pn) return $pn;
        try {
            $pn = preg_replace('/\D/', '', (string) DB::connection('evogo_auth')->table('whatsmeow_lid_map')->where('lid', $l)->value('pn'));
        } catch (\Throwable $e) {
            Log::debug('LID sin traducir: ' . $e->getMessage());
            return null;
        }
        if ($pn === '') return null;
        \Illuminate\Support\Facades\Cache::put("wa:lid:{$l}", $pn, now()->addDays(7));
        return $pn;
    }

    /**
     * Piloto: los números a los que SÍ salen los mensajes automáticos
     * (`whatsapp.c{id}.piloto`, separados por coma). Vacío = sin piloto.
     *
     * @return string[] números normalizados (51XXXXXXXXX)
     */
    public static function piloto(int $companyId): array
    {
        $crudo = (string) GlobalSetting::get(self::settingKey($companyId, 'piloto'));
        $lista = [];
        foreach (preg_split('/[\s,;]+/', $crudo) as $n) {
            $x = self::normalizar($n);
            if ($x) $lista[] = $x;
        }
        return array_values(array_unique($lista));
    }

    /**
     * ¿Este número queda FUERA del piloto? Con piloto activo, solo los números
     * de la lista reciben lo automático; el titular también, únicamente si está
     * en la lista (en Import King el «titular» quedó como el propio número del
     * negocio, y se mandaría avisos a sí mismo). Sin lista, nadie queda fuera.
     */
    public static function fueraDePiloto(int $companyId, string $numero): bool
    {
        $lista = self::piloto($companyId);
        if (! $lista) return false;
        $n = self::normalizar($numero);
        return ! $n || ! in_array($n, $lista, true);
    }

    /**
     * Envía un texto. Devuelve [ok, error].
     *
     * Nunca lanza: quien llama recorre empresas y necesita seguir con la
     * siguiente aunque una falle.
     */
    public static function enviar(int $companyId, string $numero, string $texto): array
    {
        if (! self::configurado()) {
            return [false, 'El servidor de WhatsApp no está configurado (EVOLUTION_URL / EVOLUTION_API_KEY).'];
        }
        $destino = self::destinoEnvio($numero);
        if (! $destino) return [false, "«{$numero}» no es un celular válido."];
        self::marcarSalida($companyId, $destino);
        if (trim($texto) === '') return [false, 'El mensaje está vacío.'];

        $cfg = self::config($companyId);
        $cuerpoEnviar = ['number' => $destino, 'text' => $texto];

        // evolution-go: MISMO cuerpo JSON, otra ruta, y la clave es el token de
        // la instancia en vez de la global (informe F1 §3.1).
        if (self::motorDe($cfg['instance']) === 'go') {
            if (self::enModoPrueba()) {
                self::capturar('POST', '/send/text', $cuerpoEnviar);
                return [true, null];
            }
            [$status, $datos, $errGo] = self::pedirGo('POST', '/send/text', $cuerpoEnviar, self::TIMEOUT, $cfg['instance']);
            if ($errGo !== null) return [false, 'No se pudo conectar con el servidor de WhatsApp: ' . $errGo];
            if ($status < 200 || $status >= 300) {
                return [false, 'HTTP ' . $status . ' — ' . self::errorDe($datos, $status)];
            }
            return [true, null];
        }

        $url = '/message/sendText/' . rawurlencode($cfg['instance']);

        // Toda la validación de arriba (configurado, número, texto) YA corrió
        // de verdad — es justo lo que un caso de prueba necesita confirmar.
        // Lo único que no ocurre es la salida real a la red.
        if (self::enModoPrueba()) {
            self::capturar('POST', $url, $cuerpoEnviar);
            return [true, null];
        }

        $base = rtrim(trim((string) env('EVOLUTION_URL')), '/');
        $ch = curl_init($base . $url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST           => true,
            CURLOPT_TIMEOUT        => self::TIMEOUT,
            CURLOPT_HTTPHEADER     => [
                'Content-Type: application/json',
                'apikey: ' . trim((string) env('EVOLUTION_API_KEY')),
            ],
            CURLOPT_POSTFIELDS => json_encode($cuerpoEnviar),
        ]);
        $cuerpo = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $errCurl = curl_error($ch);
        curl_close($ch);

        if ($cuerpo === false || $status === 0) {
            return [false, 'No se pudo conectar con el servidor de WhatsApp: ' . ($errCurl ?: 'sin respuesta')];
        }
        if ($status < 200 || $status >= 300) {
            $d = json_decode((string) $cuerpo, true);
            $msg = $d['response']['message'] ?? $d['message'] ?? substr((string) $cuerpo, 0, 160);
            if (is_array($msg)) $msg = implode('; ', $msg);
            return [false, "HTTP {$status} — {$msg}"];
        }
        return [true, null];
    }

    /**
     * Envía un mensaje INTERACTIVO: botones de respuesta (hasta 3 opciones) o
     * lista desplegable (4 a 10). Devuelve [ok, error], como enviar().
     *
     * $m = ['titulo', 'cuerpo', 'pie', 'boton' (texto que abre la lista),
     *       'opciones' => [['id', 'titulo', 'desc'?], …]]
     *
     * Los dos motores aceptan el MISMO cuerpo (Evolution Go copió el de la
     * API de Node); cambian la ruta y la clave. WhatsApp no garantiza que un
     * número no oficial muestre botones: quien llama debe tener un texto de
     * respaldo — {@see \App\Support\Avisos\Cola::drenar()} lo manda si esto
     * falla.
     */
    public static function enviarInteractivo(int $companyId, string $numero, array $m): array
    {
        if (! self::configurado()) return [false, 'El servidor de WhatsApp no está configurado.'];
        $destino = self::destinoEnvio($numero);
        if (! $destino) return [false, "«{$numero}» no es un celular válido."];
        self::marcarSalida($companyId, $destino);

        $opciones = array_values(array_filter((array) ($m['opciones'] ?? []), fn ($o) => trim((string) ($o['titulo'] ?? '')) !== ''));
        if (! $opciones) return [false, 'El mensaje interactivo no tiene opciones.'];
        if (count($opciones) > 10) return [false, 'WhatsApp admite 10 opciones como máximo en una lista.'];

        $titulo = mb_substr(trim((string) ($m['titulo'] ?? '')) ?: ' ', 0, 60);
        $cuerpo = mb_substr(trim((string) ($m['cuerpo'] ?? '')) ?: 'Elige una opción', 0, 1024);
        $pie    = mb_substr(trim((string) ($m['pie'] ?? '')) ?: ' ', 0, 60);

        if (count($opciones) <= 3) {
            $ruta = 'button';
            $datos = [
                'number' => $destino, 'title' => $titulo, 'description' => $cuerpo, 'footer' => $pie,
                'buttons' => array_map(fn ($o) => [
                    'type' => 'reply', 'id' => (string) $o['id'],
                    'displayText' => mb_substr((string) $o['titulo'], 0, 20),
                ], $opciones),
            ];
            // Foto como cabecera (solo botones «reply»; se ve también en WhatsApp Web, el carrusel no).
            if (! empty($m['imagen']) && preg_match('#^https://#i', (string) $m['imagen'])) $datos['imageUrl'] = (string) $m['imagen'];
        } else {
            $ruta = 'list';
            $datos = [
                'number' => $destino, 'title' => $titulo, 'description' => $cuerpo, 'footerText' => $pie,
                'buttonText' => mb_substr(trim((string) ($m['boton'] ?? '')) ?: 'Ver opciones', 0, 20),
                'sections' => [[
                    'title' => mb_substr($titulo, 0, 24),
                    'rows'  => array_map(fn ($o) => array_filter([
                        'rowId' => (string) $o['id'],
                        'title' => mb_substr((string) $o['titulo'], 0, 24),
                        'description' => isset($o['desc']) ? mb_substr((string) $o['desc'], 0, 72) : null,
                    ], fn ($v) => $v !== null && $v !== ''), $opciones),
                ]],
            ];
        }

        $cfg = self::config($companyId);

        if (self::motorDe($cfg['instance']) === 'go') {
            if (self::enModoPrueba()) { self::capturar('POST', "/send/{$ruta}", $datos); return [true, null]; }
            [$status, $resp, $errGo] = self::pedirGo('POST', "/send/{$ruta}", $datos, self::TIMEOUT, $cfg['instance']);
            if ($errGo !== null) return [false, 'No se pudo conectar con el servidor de WhatsApp: ' . $errGo];
            if ($status < 200 || $status >= 300) return [false, 'HTTP ' . $status . ' — ' . self::errorDe($resp, $status)];
            return [true, null];
        }

        $url = ($ruta === 'button' ? '/message/sendButtons/' : '/message/sendList/') . rawurlencode($cfg['instance']);
        if (self::enModoPrueba()) { self::capturar('POST', $url, $datos); return [true, null]; }

        [$status, $resp, $errRed] = self::llamar('POST', $url, $datos);
        if ($status === 0) return [false, $errRed ?: 'No se pudo conectar con el servidor de WhatsApp.'];
        if ($status < 200 || $status >= 300) return [false, 'HTTP ' . $status . ' — ' . self::errorDe($resp, $status)];
        return [true, null];
    }

    /**
     * Envía un ARCHIVO (PDF, imagen) con un texto de pie.
     *
     * Se usa para mandar el comprobante como adjunto de verdad y no como
     * enlace: el cliente lo guarda en su teléfono y no depende de que la
     * página siga en pie dentro de seis meses, que es justo cuando lo va a
     * necesitar para un reclamo o una garantía.
     *
     * El archivo viaja en base64 dentro del cuerpo, así que engorda la
     * petición un tercio. Para una boleta A4 es irrelevante; para algo grande
     * habría que revisarlo.
     *
     * @param string $binario Contenido crudo del archivo, SIN codificar.
     * @return array{0:bool,1:?string}
     */
    public static function enviarArchivo(
        int $companyId,
        string $numero,
        string $binario,
        string $nombreArchivo,
        string $pie = '',
        string $mime = 'application/pdf',
        string $tipo = 'document'   // document | image
    ): array {
        if (! self::configurado()) {
            return [false, 'El servidor de WhatsApp no está configurado.'];
        }
        $destino = self::destinoEnvio($numero);
        if (! $destino) return [false, "«{$numero}» no es un celular válido."];
        self::marcarSalida($companyId, $destino);
        if ($binario === '') return [false, 'El archivo está vacío.'];

        $cfg = self::config($companyId);

        // evolution-go: mismo archivo, pero los campos se llaman de otra forma
        // (`type`, `filename`) y el base64 va en `url` — sin prefijo data:
        // (informe F1 §3.2). El prefijo `data:` que Go devuelve al BAJAR un
        // medio no se usa al subirlo.
        if (self::motorDe($cfg['instance']) === 'go') {
            if (self::enModoPrueba()) {
                self::capturar('POST', '/send/media', [
                    'number' => $destino, 'type' => $tipo, 'filename' => $nombreArchivo,
                    'caption' => $pie, 'url' => '<omitido — ' . strlen($binario) . ' bytes>',
                ]);
                return [true, null];
            }
            [$status, $datos, $errGo] = self::pedirGo('POST', '/send/media', [
                'number'   => $destino,
                'type'     => $tipo,
                'filename' => $nombreArchivo,
                'caption'  => $pie,
                'url'      => base64_encode($binario),
            ], 60, $cfg['instance']);

            if ($errGo !== null) return [false, 'No se pudo conectar con el servidor de WhatsApp: ' . $errGo];
            if ($status < 200 || $status >= 300) {
                return [false, 'HTTP ' . $status . ' — ' . self::errorDe($datos, $status)];
            }
            return [true, null];
        }

        $url = '/message/sendMedia/' . rawurlencode($cfg['instance']);

        if (self::enModoPrueba()) {
            // El binario NO se captura tal cual: en base64 puede pesar varios
            // MB y no aporta nada a una aserción de prueba — un tamaño y un
            // resumen bastan para confirmar que el archivo llegó hasta aquí.
            self::capturar('POST', $url, [
                'number' => $destino, 'mediatype' => $tipo, 'mimetype' => $mime,
                'fileName' => $nombreArchivo, 'caption' => $pie,
                'media' => '<omitido — ' . strlen($binario) . ' bytes>',
            ]);
            return [true, null];
        }

        $base = rtrim(trim((string) env('EVOLUTION_URL')), '/');
        $ch = curl_init($base . $url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST           => true,
            // Más holgado que un texto: subir el adjunto tarda.
            CURLOPT_TIMEOUT        => 60,
            CURLOPT_HTTPHEADER     => [
                'Content-Type: application/json',
                'apikey: ' . trim((string) env('EVOLUTION_API_KEY')),
            ],
            CURLOPT_POSTFIELDS => json_encode([
                'number'    => $destino,
                'mediatype' => $tipo,
                'mimetype'  => $mime,
                'fileName'  => $nombreArchivo,
                'caption'   => $pie,
                'media'     => base64_encode($binario),
            ]),
        ]);
        $cuerpo  = curl_exec($ch);
        $status  = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $errCurl = curl_error($ch);
        curl_close($ch);

        if ($cuerpo === false || $status === 0) {
            return [false, 'No se pudo conectar con el servidor de WhatsApp: ' . ($errCurl ?: 'sin respuesta')];
        }
        if ($status < 200 || $status >= 300) {
            $d = json_decode((string) $cuerpo, true);
            $msg = $d['response']['message'] ?? $d['message'] ?? substr((string) $cuerpo, 0, 160);
            if (is_array($msg)) $msg = implode('; ', $msg);
            return [false, "HTTP {$status} — {$msg}"];
        }
        return [true, null];
    }

    /**
     * Estado de la sesión: 'open' cuando hay un teléfono vinculado.
     *
     * Sirve para avisar ANTES de que se acumulen envíos fallidos: una sesión
     * caída no da error hasta que se intenta mandar, y para entonces ya se
     * perdieron los avisos del día.
     */
    public static function estado(int $companyId): string
    {
        $cfg = self::config($companyId);
        $instancia = (string) $cfg['instance'];

        // evolution-go: /instance/status, sin instancia en la ruta (va en el token).
        if (self::motorDe($instancia) === 'go') {
            if (! self::configuradoGo()) return 'sin_configurar';
            if (self::enModoPrueba()) {
                self::capturar('GET', '/instance/status', null);
                return 'modo_prueba';
            }
            [$status, $datos, $err] = self::pedirGo('GET', '/instance/status', null, 10, $instancia);
            if ($err !== null) return 'sin_respuesta';
            // 401 = esa instancia NO está dada de alta: en evolution-go la
            // instancia se identifica por su token, así que una que no existe
            // no da 404, da 401. Confundirlos convertiría «primera vez que se
            // vincula» en una caída de sesión.
            if ($status === 401 || $status === 404) return 'inexistente';
            if ($status !== 200) return 'sin_respuesta';
            if (! empty($datos['data']['LoggedIn'])) return 'open';
            return ! empty($datos['data']['Connected']) ? 'connecting' : 'close';
        }

        if (! self::configurado()) return 'sin_configurar';
        $url = '/instance/connectionState/' . rawurlencode($instancia);

        if (self::enModoPrueba()) {
            self::capturar('GET', $url, null);
            return 'modo_prueba';
        }

        $base = rtrim(trim((string) env('EVOLUTION_URL')), '/');
        $ch = curl_init($base . $url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => 10,
            CURLOPT_HTTPHEADER     => ['apikey: ' . trim((string) env('EVOLUTION_API_KEY'))],
        ]);
        $cuerpo = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        if ($cuerpo === false || $status !== 200) return 'sin_respuesta';
        $d = json_decode((string) $cuerpo, true);
        return $d['instance']['state'] ?? $d['state'] ?? 'desconocido';
    }

    // ═════════════════════════════════════════════════════════════════════════
    // OPERACIONES DE INSTANCIA — una sola puerta para los dos motores
    // ═════════════════════════════════════════════════════════════════════════
    //
    // Los controladores hablaban de /instance/* a pelo. Con dos motores eso no
    // se sostiene —cambian las rutas, las respuestas y hasta la autenticación—,
    // así que todo pasa por aquí y lo que sale tiene SIEMPRE la misma forma,
    // venga del Node o de evolution-go. Lo que cada motor devuelve de verdad
    // está medido en INFORME_F1_CONTRATO_EVOLUTION_GO.md.

    /**
     * Una fila de /instance/all de evolution-go, o null si no está dada de alta.
     *
     * OJO: la fila TRAE el `token` de la instancia (lo usa su Manager para
     * pintarlo). No se registra ni se devuelve al cliente.
     */
    public static function filaGo(string $instancia): ?array
    {
        foreach (self::listadoGo() as $fila) {
            if (! is_array($fila)) continue;
            if (strcasecmp((string) ($fila['name'] ?? ''), trim($instancia)) === 0) return $fila;
        }
        return null;
    }

    /** Todas las instancias de evolution-go (clave global). [] si no hay servidor o falla. */
    public static function listadoGo(): array
    {
        if (! self::configuradoGo()) return [];
        [$status, $datos] = self::pedirGoAdmin('GET', '/instance/all', null, 12);
        if ($status !== 200 || ! is_array($datos)) return [];
        return is_array($datos['data'] ?? null) ? $datos['data'] : [];
    }

    /**
     * Da de alta una instancia en el motor que le toca.
     *
     * En el Node es lo de siempre: /instance/create con la clave global.
     * En evolution-go el nombre del campo cambia (`name`) y **exige un token**
     * —el nuestro, derivado del nombre—; además una instancia que ya existe con
     * OTRO token se borra y se rehace, porque con un token ajeno todas las
     * llamadas darían 401 y la pantalla diría «vinculado» sin enviar nada.
     *
     * @return array{0:bool,1:?string,2:?array}  [ok, motivo del fallo, respuesta cruda del alta]
     *         La respuesta cruda se devuelve porque en el Node el alta ya trae
     *         el QR (`qrcode.base64`) y así la pantalla no paga una llamada más.
     */
    public static function crearInstancia(string $instancia, ?string $numero = null): array
    {
        $instancia = trim($instancia);
        if ($instancia === '') return [false, 'Falta el nombre de la instancia.', null];

        if (self::motorDe($instancia) === 'go') {
            $token = self::tokenGo($instancia);
            $fila  = self::filaGo($instancia);

            if ($fila !== null) {
                if ((string) ($fila['token'] ?? '') === $token) return [true, null, null];
                // Instancia con token ajeno (creada a mano en su Manager, o por
                // otra instalación): no nos sirve, se rehace. Si el borrado
                // falla se CORTA aquí: seguir dejaría la instancia vieja (cuyo
                // token no conocemos) respondiendo 401 para siempre con la
                // pantalla diciendo «vinculado».
                [$borrada, $errBorrado] = self::eliminarInstancia($instancia);
                if (! $borrada) return [false, $errBorrado, null];
            }

            [$status, $datos, $err] = self::pedirGoAdmin('POST', '/instance/create', [
                'name'  => $instancia,
                'token' => $token,
            ], 20);

            if ($err !== null) return [false, $err, null];
            if ($status >= 200 && $status < 300) return [true, null, is_array($datos) ? $datos : null];

            // «instance already exists» llega como 500 (no como 409): si el
            // alta la ganó otra petición simultánea, el objetivo está cumplido.
            $mensaje = self::errorDe($datos, $status);
            if (stripos($mensaje, 'already exists') !== false) return [true, null, null];
            return [false, $mensaje, null];
        }

        [$status, $datos, $err] = self::llamar('POST', '/instance/create', array_filter([
            'instanceName' => $instancia,
            'integration'  => 'WHATSAPP-BAILEYS',
            'qrcode'       => true,
            'number'       => $numero,
        ], static fn ($v) => $v !== null), 30);

        if ($err !== null) return [false, $err, null];
        if ($status < 200 || $status >= 300) return [false, self::errorDe($datos, $status), null];
        return [true, null, is_array($datos) ? $datos : null];
    }

    /**
     * Borra una instancia. Idempotente: «no existía» también es éxito.
     *
     * En evolution-go hay que resolver primero nombre → uuid (`/instance/delete`
     * pide el UUID; mandarle el nombre da 500 «invalid UUID format»).
     *
     * @return array{0:bool,1:?string}
     */
    public static function eliminarInstancia(string $instancia): array
    {
        if (self::motorDe($instancia) === 'go') {
            $fila = self::filaGo($instancia);
            if ($fila === null) return [true, null];   // no estaba: nada que borrar

            $id = (string) ($fila['id'] ?? '');
            if ($id === '') return [false, 'evolution-go no devolvió el id de la instancia.'];

            [$status, $datos, $err] = self::pedirGoAdmin('DELETE', '/instance/delete/' . rawurlencode($id), null, 20);
            if ($err !== null) return [false, $err];
            if ($status >= 200 && $status < 300) return [true, null];

            $mensaje = self::errorDe($datos, $status);
            if (stripos($mensaje, 'not found') !== false) return [true, null];
            return [false, $mensaje];
        }

        [$status, $datos, $err] = self::llamar('DELETE', '/instance/delete/' . rawurlencode($instancia), null, 20);
        if ($err !== null) return [false, $err];
        if ($status >= 200 && $status < 300) return [true, null];
        if ($status === 404) return [true, null];
        return [false, self::errorDe($datos, $status)];
    }

    /**
     * QR y código de emparejamiento VIVOS de una instancia, normalizados.
     *
     * Node y Go no los piden igual: en el Node el QR viene en la respuesta de
     * /instance/connect; en Go se lee con /instance/qr. La conexión inicial y
     * el webhook se preparan antes, al registrarWebhook(): repetir /connect en
     * cada sondeo reescribe configuración aunque el cliente ya esté activo.
     *
     * `code` es la carga del QR, no un código de 8 dígitos: sirve para hashear
     * y detectar rotación. El código de emparejamiento, cuando la instancia se
     * creó con número, sale de /instance/pair (no está implementado aquí porque
     * PjgFactSalud vincula escaneando).
     *
     * @return array{ok:bool,error:?string,base64:?string,code:?string,count:?int,pairingCode:?string}
     */
    public static function qr(string $instancia): array
    {
        $vacio = ['ok' => false, 'error' => null, 'base64' => null, 'code' => null, 'count' => null, 'pairingCode' => null];

        if (self::motorDe($instancia) === 'go') {
            [$status, $datos, $err] = self::pedirGo('GET', '/instance/qr', null, 20, $instancia);
            if ($err !== null) return array_merge($vacio, ['error' => $err]);
            if ($status < 200 || $status >= 300) {
                // El QR tarda unos segundos en generarse. Ese estado transitorio
                // no es error; fallos de autorización o del servidor sí deben
                // llegar a quien llama, en vez de dejar un sondeo mudo.
                $mensaje = self::errorDe($datos, $status);
                if (stripos($mensaje, 'no QR code available') !== false) return $vacio;
                return array_merge($vacio, ['error' => $mensaje]);
            }

            return [
                'ok'          => true,
                'error'       => null,
                'base64'      => $datos['data']['qrcode'] ?? null,
                'code'        => $datos['data']['code'] ?? null,
                'count'       => isset($datos['data']['count']) ? (int) $datos['data']['count'] : null,
                'pairingCode' => null,
            ];
        }

        [$status, $datos] = self::llamar('GET', '/instance/connect/' . rawurlencode($instancia), null, 30);
        if ($status < 200 || $status >= 300 || ! is_array($datos)) return $vacio;

        return [
            'ok'          => true,
            'error'       => null,
            'base64'      => $datos['qrcode']['base64'] ?? $datos['base64'] ?? null,
            'code'        => $datos['code'] ?? null,
            'count'       => isset($datos['count']) ? (int) $datos['count'] : null,
            'pairingCode' => $datos['qrcode']['pairingCode'] ?? $datos['pairingCode'] ?? null,
        ];
    }

    /**
     * Estado real de una instancia: si existe, cómo está y qué número tiene.
     *
     * Vivía en AvisosController y lo usan también INNOMAX y la vitrina. El
     * número solo se pide cuando la sesión está abierta: en una cerrada el
     * servidor sigue devolviendo el último teléfono, y mostrarlo junto a «sin
     * vincular» haría creer que sigue conectado.
     *
     * @return array{existe:bool,estado:string,numero:?string}
     */
    public static function infoInstancia(string $instancia): array
    {
        $estado = self::estadoDeInstancia($instancia);

        if ($estado === 'inexistente') return ['existe' => false, 'estado' => 'inexistente', 'numero' => null];
        if ($estado === 'sin_respuesta' || $estado === 'sin_configurar') {
            return ['existe' => false, 'estado' => 'sin_respuesta', 'numero' => null];
        }

        return [
            'existe' => true,
            'estado' => $estado,
            'numero' => $estado === 'open' ? self::numeroDeInstancia($instancia) : null,
        ];
    }

    /**
     * Estado de una INSTANCIA (no de una empresa): 'open'｜'connecting'｜'close'
     * ｜'inexistente'｜'sin_respuesta'｜'sin_configurar'.
     */
    public static function estadoDeInstancia(string $instancia): string
    {
        if (self::motorDe($instancia) === 'go') {
            if (! self::configuradoGo()) return 'sin_configurar';
            [$status, $datos, $err] = self::pedirGo('GET', '/instance/status', null, 10, $instancia);
            if ($err !== null) return 'sin_respuesta';
            if ($status === 401 || $status === 404) return 'inexistente';
            if ($status !== 200) return 'sin_respuesta';
            if (! empty($datos['data']['LoggedIn'])) return 'open';
            return ! empty($datos['data']['Connected']) ? 'connecting' : 'close';
        }

        if (! self::configurado()) return 'sin_configurar';
        [$status, $datos] = self::llamar('GET', '/instance/connectionState/' . rawurlencode($instancia), null, 10);
        if ($status === 404) return 'inexistente';
        if ($status < 200 || $status >= 300) return 'sin_respuesta';
        return (string) ($datos['instance']['state'] ?? $datos['state'] ?? 'desconocido');
    }

    /**
     * Teléfono vinculado a una instancia, o null si el servidor no lo reporta.
     *
     * En el Node sale de /instance/fetchInstances (el filtro `instanceName` no
     * siempre se respeta, de ahí el recorrido y la comparación por nombre: con
     * el filtro ignorado, el primer elemento sería el teléfono de OTRA botica).
     * En evolution-go sale de /instance/all, filtrando por nombre igual.
     */
    public static function numeroDeInstancia(string $instancia): ?string
    {
        if (self::motorDe($instancia) === 'go') {
            $fila = self::filaGo($instancia);
            return $fila ? self::limpiarJid($fila['jid'] ?? null) : null;
        }

        [$status, $datos] = self::llamar('GET', '/instance/fetchInstances?instanceName=' . rawurlencode($instancia), null, 10);
        if ($status < 200 || $status >= 300 || ! is_array($datos)) return null;

        $filas = isset($datos[0]) ? $datos : [$datos];
        foreach ($filas as $fila) {
            if (! is_array($fila)) continue;
            $i = isset($fila['instance']) && is_array($fila['instance']) ? $fila['instance'] : $fila;
            $nombre = (string) ($i['name'] ?? $i['instanceName'] ?? '');
            if ($nombre !== '' && $nombre !== $instancia) continue;
            $limpio = self::limpiarJid($i['ownerJid'] ?? $i['owner'] ?? null);
            if ($limpio) return $limpio;
        }
        return null;
    }

    /**
     * Cierra la sesión (deja la instancia, solo suelta el teléfono).
     *
     * Es idempotente y se mira el MENSAJE además del código: los dos motores
     * devuelven códigos distintos para «ya estaba cerrada» —el Node 400 con «is
     * not connected» y 500 con «Connection Closed»; evolution-go, en inglés,
     * «no active session found» / «client disconnected» / «not authorized»—.
     * Tratar solo el código dejaría la pantalla en un rojo que ningún botón
     * puede resolver (el bug que ese bloque ya arregló una vez).
     *
     * @return array{ok:bool,mensaje:string,status:int}
     */
    public static function desconectar(string $instancia): array
    {
        if (self::motorDe($instancia) === 'go') {
            [$status, $datos, $err] = self::pedirGo('DELETE', '/instance/logout', null, 20, $instancia);
        } else {
            [$status, $datos, $err] = self::llamar('DELETE', '/instance/logout/' . rawurlencode($instancia), null, 15);
        }

        $mensaje = $err !== null ? $err : self::errorDe($datos, $status);
        $yaCerrada = (bool) preg_match(
            '/not connected|connection closed|does not exist|not found|no existe|no active session|client disconnected|not authorized/i',
            (string) $mensaje
        );

        if ($err !== null && ! $yaCerrada) return ['ok' => false, 'mensaje' => $err, 'status' => $status];
        if ($status >= 400 && $status !== 404 && $status !== 400 && ! $yaCerrada) {
            return ['ok' => false, 'mensaje' => (string) $mensaje, 'status' => $status];
        }
        return ['ok' => true, 'mensaje' => (string) $mensaje, 'status' => $status];
    }

    /**
     * Código de emparejamiento de ocho caracteres (la vía de quien no puede
     * escanear un QR).
     *
     * En el Node viene con la CONEXIÓN, y solo si la instancia se creó junto al
     * número (de ahí que `vincularCrear` exija el celular). En evolution-go se
     * pide aparte, con `POST /instance/pair {phone}`, y el número va en formato
     * internacional sin «+» — que es justo lo que devuelve `normalizar()`.
     *
     * @return array{0:bool,1:?string,2:?string}  [ok, código, motivo del fallo]
     */
    public static function codigoEmparejamiento(string $instancia, string $numero): array
    {
        $destino = self::normalizar($numero);
        if (! $destino) return [false, null, 'Ese celular no sirve para el código de ocho caracteres.'];

        if (self::motorDe($instancia) === 'go') {
            if (self::enModoPrueba()) {
                self::capturar('POST', '/instance/pair', ['phone' => $destino]);
                return [true, '00000000', null];
            }

            [$status, $datos, $err] = self::pedirGo('POST', '/instance/pair', ['phone' => $destino], 40, $instancia);
            if ($err !== null) return [false, null, $err];
            if ($status < 200 || $status >= 300) return [false, null, self::errorDe($datos, $status)];

            // La respuesta va con la clave en mayúscula (struct sin tags JSON).
            $codigo = (string) ($datos['data']['PairingCode'] ?? $datos['data']['pairingCode'] ?? '');
            return $codigo !== '' ? [true, $codigo, null] : [false, null, 'El servidor no devolvió el código de emparejamiento.'];
        }

        [$status, $datos] = self::llamar('GET', '/instance/connect/' . rawurlencode($instancia), null, 30);
        if ($status < 200 || $status >= 300 || ! is_array($datos)) {
            return [false, null, self::errorDe($datos, $status)];
        }
        $codigo = (string) ($datos['qrcode']['pairingCode'] ?? $datos['pairingCode'] ?? '');
        return $codigo !== '' ? [true, $codigo, null] : [false, null, 'El servidor no devolvió el código de emparejamiento.'];
    }

    /**
     * Baja un archivo que mandó un cliente y lo devuelve en base64 con su mime.
     *
     * Lo usan la evidencia de tickets (INNOMAX), la captura de Yape, la
     * transcripción de notas de voz, el asistente de gerencia y la factura por
     * foto: cinco sitios que antes copiaban la misma llamada a
     * /chat/getBase64FromMediaMessage.
     *
     * Ese endpoint NO existe en evolution-go. Su equivalente —
     * /message/downloadmedia— no acepta el id del mensaje: hay que mandarle el
     * CONTENIDO crudo (`{"imageMessage":{…}}`), y devuelve el base64 como
     * data-URI sin `mimetype` aparte. Por eso el mensaje crudo se guarda en
     * whatsapp_inbox al entrar: sin él, después del corte no habría forma de
     * volver a pedir un medio.
     *
     * @param  array|null $mensaje  El `data.Message` crudo, si quien llama lo tiene.
     * @return array{base64:string,mime:string}|null  null = no se pudo bajar.
     */
    public static function bajarMedia(string $instancia, string $waId, ?array $mensaje = null): ?array
    {
        if (self::motorDe($instancia) === 'go') {
            if ($mensaje === null) $mensaje = self::mensajeCrudo($waId, $instancia);
            if (empty($mensaje)) {
                self::log("no se puede bajar el medio {$waId}: no hay mensaje crudo guardado.");
                return null;
            }

            [$status, $datos, $err] = self::pedirGo('POST', '/message/downloadmedia', ['message' => $mensaje], 60, $instancia);
            if ($err !== null || $status < 200 || $status >= 300) {
                self::log("no se pudo bajar el medio {$waId} de evolution-go (HTTP {$status})" . ($err ? ": {$err}" : '.'));
                return null;
            }

            $crudo = (string) ($datos['data']['base64'] ?? '');
            if ($crudo === '') return null;

            // Viene como data-URI (data:image/jpeg;base64,…). Si no trae el
            // prefijo, se asume base64 pelado y el mime se busca en el propio
            // mensaje crudo.
            $mime = '';
            if (preg_match('#^data:([^;,]+)[;,]#', $crudo, $m)) {
                $mime = $m[1];
                $crudo = (string) substr($crudo, (int) strpos($crudo, ',') + 1);
            }
            if ($mime === '') $mime = self::mimeDelMensaje($mensaje);

            return ['base64' => $crudo, 'mime' => $mime !== '' ? $mime : 'application/octet-stream'];
        }

        if (! self::configurado()) return null;
        [$status, $datos] = self::llamar(
            'POST',
            '/chat/getBase64FromMediaMessage/' . rawurlencode($instancia),
            ['message' => ['key' => ['id' => $waId]], 'convertToMp4' => false],
            60
        );
        if ($status < 200 || $status >= 300 || ! is_array($datos)) return null;

        // La forma de la respuesta cambia entre versiones de Evolution: unas
        // devuelven el base64 suelto, otras envuelto en `data`.
        $b64 = $datos['base64'] ?? $datos['media'] ?? ($datos['data']['base64'] ?? null);
        if (! is_string($b64) || trim($b64) === '') return null;

        $mime = (string) ($datos['mimetype'] ?? $datos['mimeType'] ?? ($datos['data']['mimetype'] ?? ''));
        return ['base64' => $b64, 'mime' => $mime];
    }

    /**
     * El mensaje crudo que se guardó al entrar, por instancia y id de WhatsApp.
     *
     * Solo existe desde la migración de `whatsapp_inbox.mensaje_crudo`: para los
     * mensajes anteriores no hay nada que devolver, y eso no es un error. El
     * `wa_id` solo es único dentro de la empresa; la instancia acota esa lectura.
     */
    public static function mensajeCrudo(string $waId, string $instancia): ?array
    {
        $waId = trim($waId);
        if ($waId === '') return null;

        try {
            if (! Schema::hasTable('whatsapp_inbox') || ! Schema::hasColumn('whatsapp_inbox', 'mensaje_crudo')) return null;
            // wa_id es único POR EMPRESA, no global. Acotar por la instancia
            // evita recuperar adjunto de otra botica si un identificador choca.
            $companyId = self::empresaDeInstancia($instancia);
            if ($companyId === null) return null;
            $crudo = DB::table('whatsapp_inbox')->where('company_id', $companyId)->where('wa_id', $waId)
                ->orderByDesc('id')->value('mensaje_crudo');
            if (! is_string($crudo) || trim($crudo) === '') return null;
            $d = json_decode($crudo, true);
            return is_array($d) ? $d : null;
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** Mime del adjunto, leído del sobre webhook (misma forma que AvisosController::medio()). */
    private static function mimeDelMensaje(array $mensaje): string
    {
        foreach (['imageMessage', 'videoMessage', 'documentMessage', 'audioMessage'] as $k) {
            if (! isset($mensaje[$k]) || ! is_array($mensaje[$k])) continue;
            return trim((string) ($mensaje[$k]['mimetype'] ?? ''));
        }
        return '';
    }

    /** Deja constancia en el log con un prefijo común, para poder filtrarlo. */
    public static function log(string $mensaje): void
    {
        Log::info('WhatsApp: ' . $mensaje);
    }

    // ═════════════════════════════════════════════════════════════════════════
    // VINCULACIÓN — plomería de la API de administración de Evolution
    // ═════════════════════════════════════════════════════════════════════════

    /**
     * Llamada cruda al servidor de Evolution. Devuelve [status, datos, error].
     *
     * Existe para que la CLAVE de la API no salga nunca de esta clase: los
     * controladores que vinculan un teléfono necesitan hablar con /instance/*,
     * y si cada uno armara su propio cURL acabaría copiando el header `apikey`
     * —y tarde o temprano imprimiéndolo en un log de depuración.
     *
     * No lanza: un servidor de mensajería caído no puede tumbar la pantalla de
     * configuración; quien llama decide qué contar.
     *
     * @param  array|null $cuerpo  Se manda como JSON; null = sin cuerpo.
     * @return array{0:int,1:mixed,2:?string}  [status HTTP (0 si no conectó), datos, error de red]
     */
    public static function llamar(string $metodo, string $ruta, ?array $cuerpo = null, int $timeout = self::TIMEOUT): array
    {
        if (! self::configurado()) {
            return [0, null, 'El servidor de WhatsApp no está configurado (EVOLUTION_URL / EVOLUTION_API_KEY).'];
        }

        if (self::enModoPrueba()) {
            $capturado = self::capturar(strtoupper($metodo), $ruta, $cuerpo);
            // 200 falso a propósito: es lo que hace que registrarWebhook() y
            // los controladores de vinculación —que miran el status— lean
            // esto como éxito y sigan su flujo normal (guardar el estado
            // "vinculado", etc.) sin haber tocado la red.
            return [200, ['modo_prueba' => true, 'se_habria_mandado' => $capturado], null];
        }

        $base = rtrim(trim((string) env('EVOLUTION_URL')), '/');
        $ch = curl_init($base . $ruta);
        $opciones = [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CUSTOMREQUEST  => strtoupper($metodo),
            CURLOPT_TIMEOUT        => $timeout,
            CURLOPT_HTTPHEADER     => [
                'Content-Type: application/json',
                'apikey: ' . trim((string) env('EVOLUTION_API_KEY')),
            ],
        ];
        if ($cuerpo !== null) $opciones[CURLOPT_POSTFIELDS] = json_encode($cuerpo);
        curl_setopt_array($ch, $opciones);

        $respuesta = curl_exec($ch);
        $status    = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $errCurl   = curl_error($ch);
        curl_close($ch);

        if ($respuesta === false || $status === 0) {
            return [0, null, 'No se pudo conectar con el servidor de WhatsApp: ' . ($errCurl ?: 'sin respuesta')];
        }
        $datos = json_decode((string) $respuesta, true);
        return [$status, $datos, null];
    }

    /**
     * Saca el mensaje de error de una respuesta de Evolution.
     *
     * Sus errores llegan en tres formas distintas según la versión y el
     * endpoint (`response.message` como lista, `message` suelto, o nada), y sin
     * esto la pantalla mostraría «[object Object]» o un JSON crudo.
     */
    public static function errorDe($datos, int $status): string
    {
        $m = $datos['response']['message'] ?? $datos['message'] ?? $datos['error'] ?? null;
        if (is_array($m)) $m = implode('; ', array_map('strval', $m));
        $m = trim((string) $m);
        return $m !== '' ? $m : "El servidor de WhatsApp respondió {$status}.";
    }

    /**
     * Número legible a partir del JID que devuelve Evolution.
     *
     * Llega como «51986149476@s.whatsapp.net» y a veces con el número de
     * dispositivo pegado («51986149476:12@…»). Se muestra en pantalla al lado
     * de «vinculado», así que tiene que quedar solo el teléfono.
     */
    public static function limpiarJid($jid): ?string
    {
        $j = trim((string) ($jid ?? ''));
        if ($j === '') return null;
        $n = preg_replace('/\D/', '', explode(':', explode('@', $j)[0])[0]);
        return $n !== '' ? $n : null;
    }
}
