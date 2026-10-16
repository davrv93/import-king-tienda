<?php
namespace App\Support\Innomax;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * INNOMAX Service Bot — el motor conversacional del canal de servicio técnico.
 *
 * DECIDE, NO ENVÍA. `responder()` devuelve los textos y el paso en el que queda
 * la conversación; quien manda por WhatsApp es el llamador (el webhook, o la
 * cola). Separarlo es lo que permite probar el árbol completo desde tinker o un
 * test sin un teléfono vinculado: si el motor mandara por su cuenta, cada
 * prueba escribiría de verdad al cliente.
 *
 * MENÚ NUMERADO, NO BOTONES. WhatsApp reserva los mensajes interactivos
 * (botones y listas) a la Cloud API oficial; por el canal no oficial que usamos
 * —Evolution sobre Baileys— llegan mutilados o no llegan, y el cliente ve una
 * burbuja vacía y sin salida. Por eso todo el árbol se navega escribiendo un
 * número, y por eso `elegir()` es tan tolerante: si la única interfaz es el
 * teclado, tiene que aceptar «2», «dos», «cctv» y «2. CCTV» por igual.
 *
 * SIETE PASOS:
 *   menu → sede → sistema → falla → evidencia → ticket → seguimiento
 * Las opciones 2 (equipos) y 3/4/5 no añaden pasos: «Consultar equipos» reusa
 * el paso `sede` cambiando `contexto.accion`, y el resto responde y vuelve al
 * menú. Un paso por pantalla —y no por opción— es lo que mantiene el estado
 * legible cuando hay que depurar una conversación atascada.
 *
 * NUNCA LANZA. Un bot que revienta deja al cliente hablando solo y sin saberlo:
 * ante cualquier fallo se pide disculpa, se registra en el log y se vuelve al
 * menú, que es el único estado del que siempre se puede salir.
 */
class Bot
{
    /**
     * Vida de una sesión.
     *
     * Cuarenta y cinco minutos: lo bastante para que el técnico que dejó el
     * chat a medias para subir al tablero retome donde estaba, y lo bastante
     * poco para que quien vuelve mañana no aparezca contestando «3» a una
     * pregunta que ya no recuerda. Sin caducidad, una sesión abandonada en
     * «elige la sede» deja al usuario atrapado: escriba lo que escriba, el bot
     * le sigue pidiendo una sede.
     */
    private const TTL_MINUTOS = 45;

    /** Cuántas filas de un catálogo se listan antes de cortar. */
    private const MAX_LISTA = 12;

    /** Reintentos de numeración ante choque del UNIQUE. */
    private const INTENTOS_NUMERO = 6;

    private const SESIONES = 'innomax_bot_sesiones';

    public const P_MENU        = 'menu';
    public const P_SEDE        = 'sede';
    public const P_SISTEMA     = 'sistema';
    public const P_FALLA       = 'falla';
    public const P_EVIDENCIA   = 'evidencia';
    public const P_TICKET      = 'ticket';
    public const P_SEGUIMIENTO = 'seguimiento';

    /**
     * Taxonomía de fallas propia del bot.
     *
     * Es lo ÚNICO que no sale de la base: no es dato del cliente sino el
     * vocabulario con que se clasifica el ticket, y viene con el producto. Si
     * la instalación define `innomax_tipos_falla`, mandan sus filas.
     */
    private const FALLAS = [
        'No enciende / sin energía',
        'Sin señal o sin imagen',
        'Funciona intermitente',
        'Ruido, alarma o falsa activación',
        'Daño físico o vandalismo',
        'Otro (lo describo)',
    ];

    /**
     * Cuántos «no entendí» seguidos bastan para llamar a una persona.
     *
     * Dos, no tres. Medido sobre la conversación real más larga de INNOMAX, al
     * tercer intento la persona ya había reformulado la misma pregunta cuatro
     * veces y se puso a pulsar números al azar: para entonces el traspaso llega
     * tarde.
     */
    private const SIN_ENTENDER_TOPE = 2;

    /**
     * Cuánto calla el bot tras un traspaso.
     *
     * Es un plazo de seguridad, no el mecanismo principal: lo normal es que el
     * técnico devuelva el turno con {@see PALABRA_LIBERAR}. Existe porque nadie
     * se acuerda de devolverlo, y una pausa sin caducidad deja al cliente
     * escribiendo al vacío para siempre.
     *
     * Bajado de 3 h a 30 min el 24-09-2026: con 3 h, 23 conversaciones desde
     * el 28-08 quedaron mudas sin que ningún técnico las tomara (nadie
     * completó {@see PALABRA_LIBERAR}), y el cliente reescribía «hola» varias
     * veces sin respuesta. 30 min sigue evitando que el bot interrumpa a un
     * técnico que sí está atendiendo, pero no deja al cliente en silencio por
     * horas si nadie llegó a leer el traspaso.
     */
    private const PAUSA_MINUTOS = 30;

    /** Lo que escribe el técnico para devolverle el turno al bot. */
    private const PALABRA_LIBERAR = '#bot';

    // ═════════════════════════════════════════════════════════════════════════
    // ENTRADA ÚNICA
    // ═════════════════════════════════════════════════════════════════════════

    /**
     * Procesa un mensaje entrante y decide qué contestar.
     *
     * @param  string $numero  Celular en el formato que ya normalizó WhatsApp::normalizar().
     * @param  array  $extra   Lo que sepa el llamador del mensaje: 'nombre'
     *                         (perfil de WhatsApp), 'tipo' (texto|imagen|audio…),
     *                         'wa_id'. Todo opcional: el motor funciona sin nada.
     * @return array{respuestas:array<int,string>, paso:string, derivar:bool}
     *         `derivar` es una cortesía para el llamador: marca que la persona
     *         pidió un humano, para que avise al equipo. Quien no lo necesite lo
     *         ignora; sin él, la opción 5 no llegaría a nadie.
     */
    public static function responder(int $companyId, string $numero, string $texto, array $extra = []): array
    {
        try {
            $entrada = self::normalizar($texto);

            // El técnico devuelve el turno: «#bot 51999888777». Va lo PRIMERO
            // porque quien lo escribe no está en el flujo de nadie, y porque
            // debe funcionar aunque su propia conversación esté pausada.
            $liberado = self::intentarLiberar($companyId, $numero, $texto);
            if ($liberado !== null) return $liberado;

            // Conversación en manos de una persona: el bot calla. Se devuelve
            // sin respuestas —no un mensaje de «espera»— porque el cliente ya
            // está hablando con alguien y un aviso automático encima solo
            // estorba. El mensaje sí queda guardado en el buzón por el
            // llamador, que es quien avisa al técnico.
            if (self::estaPausada($companyId, $numero)) {
                return ['respuestas' => [], 'paso' => self::P_MENU, 'derivar' => false, 'pausado' => true];
            }

            // El modelo trabaja mejor con el texto tal cual lo escribió la
            // persona: normalizar quita tildes y mayúsculas, que son señal.
            $extra['texto_crudo'] = $texto;

            $sesion  = self::sesion($companyId, $numero);
            // El número viaja en el contexto: pasos como la sede recordada
            // (Innomax Pase) lo necesitan y la firma de los pasos no lo lleva.
            $sesion['contexto']['numero'] = $numero;
            $ctx     = $sesion['contexto'];
            $paso    = $sesion['paso'];

            // Palabra de escape ANTES que nada: es la salida de emergencia, y
            // una salida que solo funciona en algunos pasos no es una salida.
            if (self::esEscape($entrada)) {
                $r = self::alMenu($ctx, ['Listo, volvemos al inicio.']);
            } else {
                switch ($paso) {
                    case self::P_SEDE:        $r = self::pasoSede($companyId, $ctx, $entrada); break;
                    case self::P_SISTEMA:     $r = self::pasoSistema($companyId, $ctx, $entrada); break;
                    case self::P_FALLA:       $r = self::pasoFalla($companyId, $ctx, $entrada, $texto); break;
                    case self::P_EVIDENCIA:   $r = self::pasoEvidencia($companyId, $numero, $ctx, $entrada, $texto, $extra); break;
                    case self::P_TICKET:      $r = self::pasoTicket($companyId, $numero, $ctx, $entrada); break;
                    case self::P_SEGUIMIENTO: $r = self::pasoSeguimiento($companyId, $numero, $ctx, $entrada); break;
                    default:                  $r = self::pasoMenu($companyId, $numero, $ctx, $entrada, $extra); break;
                }
            }

            // Un solo punto de guardado: si cada rama persistiera por su cuenta,
            // la que se olvidara dejaría la conversación clavada en su paso.
            self::guardar($companyId, $numero, $r['paso'], $r['contexto']);

            // La pausa se anota DESPUÉS de guardar: `guardar()` reescribe la
            // fila de la sesión, así que pausar antes se perdería.
            if (! empty($r['derivar'])) {
                self::pausar($companyId, $numero, (string) ($r['motivo'] ?? 'palabras'));
            }

            return [
                'respuestas' => array_values(array_filter($r['respuestas'], fn ($t) => trim((string) $t) !== '')),
                'paso'       => $r['paso'],
                'derivar'    => (bool) ($r['derivar'] ?? false),
                'motivo'     => (string) ($r['motivo'] ?? ''),
            ];
        } catch (\Throwable $e) {
            Log::warning("Innomax Bot: fallo atendiendo a {$numero} (empresa {$companyId}): " . $e->getMessage());

            // Se intenta dejar la sesión en el menú, pero sin depender de ello:
            // si lo que falló fue la base, este guardado también fallará y el
            // cliente igual tiene que recibir su respuesta.
            try {
                self::guardar($companyId, $numero, self::P_MENU, []);
            } catch (\Throwable $e2) {
                // Nada que hacer: el mensaje de disculpa sale igual.
            }

            return [
                'respuestas' => [
                    "Disculpa, se nos cruzó un cable de este lado y no pude procesar tu mensaje.\n\n" . self::textoMenu(false),
                ],
                'paso'    => self::P_MENU,
                'derivar' => false,
            ];
        }
    }

    /**
     * Borra las sesiones ya vencidas de una empresa. Devuelve cuántas.
     *
     * No es imprescindible para la caducidad —`sesion()` ya ignora lo vencido—,
     * sino higiene de tabla para el cron: sin esto, cada número que escribió una
     * vez deja su fila para siempre.
     */
    public static function limpiarSesionesVencidas(int $companyId): int
    {
        try {
            if (! Schema::hasTable(self::SESIONES)) return 0;

            // DB::table() NO aplica el scope del tenant: el company_id va a mano
            // o esta limpieza barrería las sesiones de las demás empresas.
            return (int) DB::table(self::SESIONES)
                ->where('company_id', $companyId)
                ->where('expira_at', '<', now())
                ->delete();
        } catch (\Throwable $e) {
            Log::warning('Innomax Bot: no se pudieron limpiar sesiones vencidas: ' . $e->getMessage());
            return 0;
        }
    }

    // ═════════════════════════════════════════════════════════════════════════
    // PASOS
    // ═════════════════════════════════════════════════════════════════════════

    /** menu → decide a qué rama entra la conversación. */
    private static function pasoMenu(int $companyId, string $numero, array $ctx, string $entrada, array $extra): array
    {
        // Una nota de voz NO se trata como primer contacto aunque lo sea.
        //
        // La regla de abajo existe porque quien escribe «buenas tardes» no está
        // eligiendo el 2. Pero nadie graba veinte segundos para saludar: si se
        // le devuelve el menú y se descarta lo dicho, esa persona tiene que
        // repetirlo entero. Se saluda igual —el menú va detrás de la respuesta—
        // pero lo que dijo se atiende.
        $saludado = ! empty($ctx['saludado']) || ! empty($extra['de_audio']);
        $ctx['saludado'] = true;

        // Primer contacto (o sesión recién caducada): se saluda y se muestra el
        // menú. Interpretar el primer mensaje como una opción sería adivinar:
        // quien escribe «buenas tardes» no está eligiendo el 2.
        if (! $saludado || $entrada === '') {
            return self::estado(self::P_MENU, $ctx, [self::textoMenu(true, $extra['nombre'] ?? null)]);
        }

        $op = self::elegir(self::opcionesMenu(), $entrada);

        // Lo que el menú no reconoce se intenta INTERPRETAR antes de rendirse.
        // «Quiero saber mi número de ticket» es una petición perfectamente
        // clara para una persona y hasta ahora recibía «No entendí»; medido
        // sobre los mensajes reales, era el caso más frecuente.
        // Se analiza en DOS casos, no solo cuando el menú falla:
        //
        //  a) no se reconoció nada → hay que averiguar qué quiere;
        //  b) sí se reconoció, pero venía dentro de una frase → la palabra
        //     clave acertó la acción y se estaban tirando los datos. «Qué
        //     equipos tengo en Mollendo» casaba con «equipos» en 18 ms y
        //     preguntaba la sede que la persona acababa de decir.
        //
        // Una palabra suelta («equipos», «3») no gasta llamada: el menú ya la
        // resolvió y no hay nada más que sacar.
        $esFrase = str_word_count($entrada) >= 3;

        if (! $op || ($esFrase && in_array($op['id'] ?? '', ['reportar', 'equipos'], true))) {
            $frase   = (string) ($extra['texto_crudo'] ?? $entrada);
            $sedes   = self::sedes($companyId);
            $fallas  = self::fallas($companyId);
            $sistTod = self::sistemas($companyId, null);

            $an = Intencion::analizar($frase, self::opcionesMenu(), [
                'sedes'    => array_column($sedes, 'etiqueta'),
                'sistemas' => array_column($sistTod, 'etiqueta'),
                'fallas'   => array_column($fallas, 'etiqueta'),
            ]);

            if (($an['accion'] ?? null) === Intencion::HUMANO) {
                return self::escalar($ctx, 'modelo');
            }

            // La acción del menú manda si ya la había: el modelo solo rellena
            // lo que faltaba.
            if (! $op && ! empty($an['accion'])) {
                foreach (self::opcionesMenu() as $o) {
                    if ($o['id'] === $an['accion']) { $op = $o; break; }
                }
            }

            // Lo que ya dijo NO se vuelve a preguntar. Los nombres se emparejan
            // contra el catálogo real con las mismas reglas que lo tecleado, así
            // una sede inventada por el modelo simplemente no encaja y se
            // pregunta como siempre.
            if ($op && in_array($op['id'], ['reportar', 'equipos'], true)) {
                $ctx['accion'] = $op['id'];
                $ctx['sin_entender'] = 0;

                if (! empty($an['sede'])) {
                    if ($s = self::elegir($sedes, self::normalizar($an['sede']))) {
                        $ctx['sede_id'] = $s['id'];
                        $ctx['sede_nombre'] = $s['etiqueta'];
                    }
                }

                // Consultar equipos solo necesita la sede.
                if ($op['id'] === 'equipos' && isset($ctx['sede_id'])) {
                    return self::alMenu($ctx, [self::textoEquipos($companyId, (int) $ctx['sede_id'], $ctx['sede_nombre'])]);
                }

                if ($op['id'] === 'reportar' && isset($ctx['sede_id'])) {
                    // Los sistemas dependen de la sede: se rehace la lista ya
                    // acotada, que es la que verá quien tenga que elegir.
                    $sis = self::sistemas($companyId, (int) $ctx['sede_id']);
                    if (! empty($an['sistema']) && ($x = self::elegir($sis, self::normalizar($an['sistema'])))) {
                        $ctx['sistema_id'] = $x['id'];
                        $ctx['sistema_nombre'] = $x['etiqueta'];
                    }

                    if (isset($ctx['sistema_id'])) {
                        if (! empty($an['falla']) && ($f = self::elegir($fallas, self::normalizar($an['falla'])))
                            && ! self::esOtro($f['etiqueta'])) {
                            $ctx['falla'] = $f['etiqueta'];
                            // Todo dicho de una vez. Se DEVUELVE lo entendido
                            // entero —sede, sistema y falla— porque el bot se lo
                            // dedujo a la persona, no se lo preguntó: si algo
                            // salió mal, este es el único punto donde puede
                            // darse cuenta antes de que se cree el ticket.
                            return self::estado(self::P_EVIDENCIA, $ctx, [
                                "Entendí esto:\n"
                                . "• Sede: *{$ctx['sede_nombre']}*\n"
                                . "• Sistema: *{$ctx['sistema_nombre']}*\n"
                                . "• Falla: *{$ctx['falla']}*\n\n"
                                . "Si puedes, mándame una *foto o video*; ayuda mucho al técnico.\n"
                                . "Si no, responde *no* y registro el ticket.\n"
                                . "_Si me equivoqué en algo, escribe *0* y empezamos de nuevo._",
                            ]);
                        }
                        return self::estado(self::P_FALLA, $ctx, [
                            "Anotado: {$ctx['sede_nombre']} · {$ctx['sistema_nombre']}.\n\n"
                            . "*¿Qué le pasa?*\n" . self::listar($fallas) . self::pie(),
                        ]);
                    }
                    return self::pedirSistema($companyId, $ctx, "Anotado: sede {$ctx['sede_nombre']}.");
                }
            }
        }

        // Sigue sin entenderse: se lleva la cuenta. Dos seguidas significan que
        // la persona está intentando algo que el menú no cubre, y repetirle el
        // mismo menú una tercera vez es lo que hace que abandone.
        //
        // Los adjuntos NO cuentan: el propio flujo pide fotos, y escalar porque
        // alguien mandó la que le pediste sería absurdo.
        if (! $op) {
            $esTexto = (string) ($extra['tipo'] ?? 'texto') === 'texto';
            $fallos  = $esTexto ? ((int) ($ctx['sin_entender'] ?? 0)) + 1 : (int) ($ctx['sin_entender'] ?? 0);
            $ctx['sin_entender'] = $fallos;

            if ($fallos >= self::SIN_ENTENDER_TOPE) {
                return self::escalar($ctx, 'contexto');
            }

            return self::estado(self::P_MENU, $ctx, [
                "No entendí «" . self::recorte($entrada, 40) . "».\n\n" . self::textoMenu(false),
            ]);
        }

        // Se entendió: la cuenta vuelve a cero. Sin esto, dos malentendidos
        // sueltos separados por media conversación acabarían escalando.
        $ctx['sin_entender'] = 0;

        switch ($op['id']) {
            case 'pregunta':
                return self::estado(self::P_MENU, $ctx, [
                    "Claro, cuéntame con tus palabras qué necesitas y yo lo encamino.\n\n"
                    . "Por ejemplo: «la cámara del almacén no enciende» o «cuándo toca el próximo mantenimiento».",
                ]);

            case 'reportar':
                $ctx['accion'] = 'reportar';
                return self::pedirSede($companyId, $ctx, 'Vamos a registrar la incidencia.');

            case 'equipos':
                $ctx['accion'] = 'equipos';
                return self::pedirSede($companyId, $ctx, 'Te muestro los equipos instalados.');

            case 'mantenimiento':
                return self::alMenu($ctx, [self::textoMantenimiento($companyId)]);

            case 'informe':
                return self::alMenu($ctx, [self::textoInforme($companyId)]);

            case 'soporte':
            default:
                $r = self::alMenu($ctx, [self::textoSoporte($companyId)]);
                $r['derivar'] = true;   // que el llamador avise a una persona
                return $r;
        }
    }

    /** sede → según `accion`, sigue al reporte o lista los equipos. */
    private static function pasoSede(int $companyId, array $ctx, string $entrada): array
    {
        $sedes = self::sedes($companyId);
        if (! $sedes) return self::alMenu($ctx, [self::sinCatalogo('sedes')]);

        // Innomax Pase (contexto): «igual» / «la misma» reutiliza la sede del
        // último ticket de este número — el cliente de siempre no re-deletrea
        // su sede en cada falla.
        if (\App\Support\Innomax\Pase::activa($companyId)
            && preg_match('/^(igual|la misma|misma|same)$/iu', trim($entrada))) {
            $ultima = \Illuminate\Support\Facades\DB::table('innomax_tickets')
                ->where('company_id', $companyId)
                ->where('numero_origen', preg_replace('/\D/', '', (string) ($ctx['numero'] ?? '')))
                ->whereNotNull('sede_id')->orderByDesc('id')->value('sede_id');
            $match = $ultima ? collect($sedes)->first(fn ($x) => (int) $x['id'] === (int) $ultima) : null;
            if ($match) $entrada = $match['etiqueta'];
        }

        $op = self::elegirConAyuda($sedes, $entrada, 'la sede donde ocurre');
        if (! $op) {
            return self::estado(self::P_SEDE, $ctx, [
                "No ubiqué esa sede.\n\n*¿En qué sede es?*\n" . self::listar($sedes) . self::pie(),
            ]);
        }

        $ctx['sede_id']     = $op['id'];
        $ctx['sede_nombre'] = $op['etiqueta'];

        if (($ctx['accion'] ?? 'reportar') === 'equipos') {
            return self::alMenu($ctx, [self::textoEquipos($companyId, (int) $op['id'], $op['etiqueta'])]);
        }

        return self::pedirSistema($companyId, $ctx);
    }

    /** sistema → qué sistema de la sede está fallando. */
    private static function pasoSistema(int $companyId, array $ctx, string $entrada): array
    {
        $sistemas = self::sistemas($companyId, isset($ctx['sede_id']) ? (int) $ctx['sede_id'] : null);
        if (! $sistemas) return self::alMenu($ctx, [self::sinCatalogo('sistemas')]);

        $op = self::elegirConAyuda($sistemas, $entrada, 'qué sistema está fallando');
        if (! $op) {
            return self::estado(self::P_SISTEMA, $ctx, [
                "No reconocí ese sistema.\n\n*¿Qué sistema está fallando?*\n" . self::listar($sistemas) . self::pie(),
            ]);
        }

        $ctx['sistema_id']     = $op['id'];
        $ctx['sistema_nombre'] = $op['etiqueta'];

        $fallas = self::fallas($companyId);
        return self::estado(self::P_FALLA, $ctx, [
            "*¿Qué le pasa al sistema {$op['etiqueta']}?*\n" . self::listar($fallas) . self::pie(),
        ]);
    }

    /**
     * falla → tipo de falla, con una rama libre para «Otro».
     *
     * La descripción libre no es un paso aparte: vive en `contexto.falla_libre`.
     * Un paso más solo para escribir texto multiplicaría los estados en los que
     * una sesión puede quedarse atascada sin ganar nada.
     */
    private static function pasoFalla(int $companyId, array $ctx, string $entrada, string $crudo): array
    {
        if (! empty($ctx['falla_libre'])) {
            $desc = trim($crudo);
            if ($desc === '') {
                return self::estado(self::P_FALLA, $ctx, ['Cuéntame en una línea qué está pasando, por favor.']);
            }
            unset($ctx['falla_libre']);
            $ctx['falla'] = self::recorte($desc, 180);
            return self::pedirEvidencia($ctx);
        }

        $fallas = self::fallas($companyId);
        $op = self::elegirConAyuda($fallas, $crudo !== '' ? $crudo : $entrada, 'el tipo de falla');
        if (! $op) {
            return self::estado(self::P_FALLA, $ctx, [
                "No me quedó claro el tipo de falla.\n\n" . self::listar($fallas) . self::pie(),
            ]);
        }

        // «Otro» es la última de la lista propia; con catálogo en base puede no
        // existir, y entonces esta rama sencillamente no se activa.
        if (self::esOtro($op['etiqueta'])) {
            $ctx['falla_libre'] = true;
            return self::estado(self::P_FALLA, $ctx, ['Describe la falla en tus palabras y la registro tal cual.']);
        }

        $ctx['falla'] = $op['etiqueta'];
        return self::pedirEvidencia($ctx);
    }

    /**
     * evidencia → foto/video opcional y creación del ticket.
     *
     * La evidencia se pide pero NO se exige: si el técnico está en un tablero
     * sin luz no va a poder fotografiar nada, y bloquear el ticket por eso deja
     * la incidencia sin registrar, que es lo único que de verdad importa.
     */
    private static function pasoEvidencia(int $companyId, string $numero, array $ctx, string $entrada, string $crudo, array $extra): array
    {
        $tipo = strtolower(trim((string) ($extra['tipo'] ?? 'texto')));

        if (in_array($tipo, ['imagen', 'video', 'documento'], true)) {
            $ctx['evidencia'] = 'Adjuntó ' . $tipo . ' por WhatsApp' . (trim($crudo) !== '' ? ': ' . self::recorte(trim($crudo), 120) : '');

            // El archivo NO lo guarda el buzón: whatsapp_inbox solo anota que
            // llegó un medio. El binario vive en Evolution, que purga sus
            // medios, así que si no se baja ahora el técnico llega al tablero
            // con la frase de arriba y sin ver lo que vio el cliente. Se pasa
            // al cierre del reporte porque la evidencia cuelga del ticket y el
            // ticket todavía no existe en esta línea.
            $adjunto = [
                'tipo'      => $tipo,
                'instancia' => trim((string) ($extra['instancia'] ?? '')),
                'wa_id'     => trim((string) ($extra['wa_id'] ?? '')),
                'mime'      => trim((string) ($extra['mime'] ?? '')),
                'tamano'    => (int) ($extra['tamano'] ?? 0),
            ];

            return self::cerrarReporte($companyId, $numero, $ctx, $adjunto);
        }

        if ($tipo === 'audio') {
            return self::estado(self::P_EVIDENCIA, $ctx, [
                'Todavía no puedo escuchar audios. Mándame una foto, escríbelo, o responde *no* para registrar el ticket sin evidencia.',
            ]);
        }

        if ($entrada === '' || in_array($entrada, ['no', 'ninguna', 'listo', 'ya', 'omitir', 'sin evidencia', 'nada'], true)) {
            $ctx['evidencia'] = null;
            return self::cerrarReporte($companyId, $numero, $ctx);
        }

        $ctx['evidencia'] = self::recorte(trim($crudo), 180);
        return self::cerrarReporte($companyId, $numero, $ctx);
    }

    /** ticket → recién creado; se ofrece el seguimiento. */
    private static function pasoTicket(int $companyId, string $numero, array $ctx, string $entrada): array
    {
        if (in_array($entrada, ['1', 'uno', 'si', 'estado', 'seguimiento', 'ver'], true)) {
            return self::pasoSeguimiento($companyId, $numero, $ctx, '');
        }
        if (in_array($entrada, ['2', 'dos', 'no', 'gracias'], true)) {
            return self::alMenu($ctx, ['Gracias por avisar. Cualquier cosa, aquí estoy.']);
        }

        // Acaba de recibir su número de ticket, así que lo natural es que lo
        // escriba —es justo lo que hace el cliente en la propuesta— y no que
        // responda «1». Si lo que teclea es un ticket suyo, se le enseña; solo
        // si no lo es se le recuerda el menú. Sin esto, quien copia y pega su
        // propio ticket recibe «responde 1 o 0», que se lee como que el bot no
        // lo reconoce.
        if ($entrada !== '') {
            $detalle = self::detalleTicket($companyId, $numero, $entrada);
            if ($detalle) return self::estado(self::P_SEGUIMIENTO, $ctx, [$detalle . self::pie()]);
        }

        return self::estado(self::P_TICKET, $ctx, [
            "Responde *1* para ver el estado de tus tickets, escribe el número de un ticket, o *0* para volver al menú.",
        ]);
    }

    /** seguimiento → lista los tickets del número y detalla el que se pida. */
    private static function pasoSeguimiento(int $companyId, string $numero, array $ctx, string $entrada): array
    {
        if ($entrada !== '') {
            $detalle = self::detalleTicket($companyId, $numero, $entrada);
            if ($detalle) return self::estado(self::P_SEGUIMIENTO, $ctx, [$detalle . self::pie()]);
        }

        $lista = self::textoTicketsDe($companyId, $numero);
        return self::estado(self::P_SEGUIMIENTO, $ctx, [$lista . self::pie()]);
    }

    // ═════════════════════════════════════════════════════════════════════════
    // TRAMOS COMPARTIDOS
    // ═════════════════════════════════════════════════════════════════════════

    private static function pedirSede(int $companyId, array $ctx, string $intro): array
    {
        $sedes = self::sedes($companyId);
        if (! $sedes) return self::alMenu($ctx, [self::sinCatalogo('sedes')]);

        // Con una sola sede no se pregunta: hacer elegir entre una opción es
        // pedirle al usuario que confirme lo que ya sabemos.
        if (count($sedes) === 1) {
            $ctx['sede_id']     = $sedes[0]['id'];
            $ctx['sede_nombre'] = $sedes[0]['etiqueta'];

            if (($ctx['accion'] ?? 'reportar') === 'equipos') {
                return self::alMenu($ctx, [self::textoEquipos($companyId, (int) $sedes[0]['id'], $sedes[0]['etiqueta'])]);
            }
            return self::pedirSistema($companyId, $ctx, $intro . " Sede: *{$sedes[0]['etiqueta']}*.\n\n");
        }

        return self::estado(self::P_SEDE, $ctx, [
            $intro . "\n\n*¿En qué sede es?*\n" . self::listar($sedes) . self::pie(),
        ]);
    }

    private static function pedirSistema(int $companyId, array $ctx, string $intro = ''): array
    {
        $sistemas = self::sistemas($companyId, isset($ctx['sede_id']) ? (int) $ctx['sede_id'] : null);
        if (! $sistemas) return self::alMenu($ctx, [self::sinCatalogo('sistemas')]);

        if (count($sistemas) === 1) {
            $ctx['sistema_id']     = $sistemas[0]['id'];
            $ctx['sistema_nombre'] = $sistemas[0]['etiqueta'];
            $fallas = self::fallas($companyId);
            return self::estado(self::P_FALLA, $ctx, [
                $intro . "*¿Qué le pasa al sistema {$sistemas[0]['etiqueta']}?*\n" . self::listar($fallas) . self::pie(),
            ]);
        }

        return self::estado(self::P_SISTEMA, $ctx, [
            $intro . "*¿Qué sistema está fallando?*\n" . self::listar($sistemas) . self::pie(),
        ]);
    }

    private static function pedirEvidencia(array $ctx): array
    {
        return self::estado(self::P_EVIDENCIA, $ctx, [
            "Anotado: *" . ($ctx['falla'] ?? 'falla reportada') . "*.\n\n" .
            "Si puedes, mándame una *foto o video* de lo que ves; ayuda mucho al técnico.\n" .
            "Si no, responde *no* y registro el ticket igual.",
        ]);
    }

    /** Crea el ticket y arma el acuse. Si no se pudo, se dice, no se finge. */
    private static function cerrarReporte(int $companyId, string $numero, array $ctx, array $adjunto = []): array
    {
        $ticket = self::crearTicket($companyId, $numero, $ctx);

        if (! $ticket) {
            return self::alMenu($ctx, [
                "No pude registrar el ticket en el sistema y prefiero decírtelo antes que darte un número que no existe.\n" .
                "Ya quedó constancia de tu mensaje y el equipo lo va a ver. Escríbeme *5* si necesitas hablar con soporte.",
            ]);
        }

        $ctx['ticket_numero'] = $ticket['numero'];
        $ctx['ticket_id']     = $ticket['id'];

        // El ticket YA está creado: a partir de aquí nada puede lanzar. Bajar
        // la foto es lo único de este flujo que sale a la red (a Evolution) y
        // es lo que más tarda; una excepción suya con el ticket ya insertado
        // dejaría al cliente sin su número y a Evolution reintentando el
        // webhook, que crearía el ticket otra vez. class_exists porque el
        // módulo se despliega por partes y en siete instancias: donde
        // Evidencia no esté, el bot funciona igual que hasta ahora.
        if (! empty($adjunto['wa_id']) && ! empty($adjunto['instancia']) && class_exists(Evidencia::class)) {
            try {
                Evidencia::desdeWhatsApp(
                    (int) $ticket['id'],
                    (string) $adjunto['instancia'],
                    (string) $adjunto['wa_id'],
                    [
                        'tipo'        => $adjunto['tipo'] ?? 'imagen',
                        'mime'        => $adjunto['mime'] ?? null,
                        'tamano'      => $adjunto['tamano'] ?? null,
                        'descripcion' => $ctx['evidencia'] ?? null,
                        'company_id'  => $companyId,
                    ]
                );
            } catch (\Throwable $e) {
                // Evidencia ya promete no lanzar; este catch es el seguro de que
                // una versión futura suya no se lleve por delante el acuse.
                Log::warning("Innomax Bot: no se pudo archivar la evidencia del ticket {$ticket['numero']}: " . $e->getMessage());
            }
        }

        $resumen = "*Ticket {$ticket['numero']} registrado*\n"
            . "Sede: " . ($ctx['sede_nombre'] ?? '—') . "\n"
            . "Sistema: " . ($ctx['sistema_nombre'] ?? '—') . "\n"
            . "Falla: " . ($ctx['falla'] ?? '—') . "\n"
            . (! empty($ctx['evidencia']) ? "Evidencia: {$ctx['evidencia']}\n" : '')
            . "\nEl equipo de INNOMAX ya lo tiene en cola.\n\n"
            . "Responde *1* para ver el estado de tus tickets o *0* para volver al menú.";

        return self::estado(self::P_TICKET, $ctx, [$resumen]);
    }

    // ═════════════════════════════════════════════════════════════════════════
    // TEXTOS DE LAS OPCIONES SUELTAS
    // ═════════════════════════════════════════════════════════════════════════

    private static function textoEquipos(int $companyId, int $sedeId, string $sede): string
    {
        $equipos = self::equipos($companyId, $sedeId);
        if (! $equipos) {
            return "No tengo equipos registrados en *{$sede}*. Si crees que es un error, responde *5* y lo revisamos contigo.";
        }

        $lineas = [];
        foreach (array_slice($equipos, 0, self::MAX_LISTA) as $e) {
            $lineas[] = '• ' . $e;
        }
        $extra = count($equipos) > self::MAX_LISTA
            ? "\n…y " . (count($equipos) - self::MAX_LISTA) . " equipo(s) más."
            : '';

        return "*Equipos en {$sede}* (" . count($equipos) . ")\n" . implode("\n", $lineas) . $extra . self::pie();
    }

    private static function textoMantenimiento(int $companyId): string
    {
        try {
            if (! Schema::hasTable('innomax_mantenimientos')) {
                return 'Todavía no tengo el calendario de mantenimientos conectado. Responde *5* y coordinamos la fecha contigo.';
            }
            // 'programado_para' es el nombre que crea la migración del módulo;
            // el resto son alias de instalaciones anteriores.
            $colFecha = self::columna('innomax_mantenimientos', ['programado_para', 'fecha_programada', 'fecha', 'programado_at', 'scheduled_at']);
            if (! $colFecha) {
                return 'Todavía no tengo el calendario de mantenimientos conectado. Responde *5* y coordinamos la fecha contigo.';
            }

            // DB::table() no filtra por tenant: el company_id va a mano para no
            // enseñarle a un cliente el calendario de otro.
            $filas = DB::table('innomax_mantenimientos')
                ->where('company_id', $companyId)
                ->whereNotNull($colFecha)
                ->whereDate($colFecha, '>=', now()->toDateString())
                ->orderBy($colFecha)
                ->limit(3)
                ->get();

            if ($filas->isEmpty()) {
                return 'No tengo ningún mantenimiento programado a futuro en tu cuenta. Responde *5* si quieres agendar uno.';
            }

            $sedes  = self::mapaSedes($companyId);
            $colSede = self::columna('innomax_mantenimientos', ['sede_id']);
            // La descripción manda sobre el tipo: «Preventivo semestral» le
            // dice algo al cliente, «preventivo» a secas no.
            $colTipo = self::columna('innomax_mantenimientos', ['descripcion', 'tipo', 'detalle']);

            $lineas = [];
            foreach ($filas as $f) {
                $fecha = self::fechaCorta($f->{$colFecha} ?? null);
                $sede  = $colSede && isset($sedes[(int) ($f->{$colSede} ?? 0)]) ? ' — ' . $sedes[(int) $f->{$colSede}] : '';
                $tipo  = $colTipo && trim((string) ($f->{$colTipo} ?? '')) !== '' ? ' (' . self::recorte(trim((string) $f->{$colTipo}), 40) . ')' : '';
                $lineas[] = "• {$fecha}{$sede}{$tipo}";
            }

            return "*Próximos mantenimientos*\n" . implode("\n", $lineas) . self::pie();
        } catch (\Throwable $e) {
            Log::warning('Innomax Bot: mantenimientos no disponibles: ' . $e->getMessage());
            return 'No pude consultar el calendario en este momento. Inténtalo en unos minutos.';
        }
    }

    /** Texto cuando no hay ningún informe que ofrecer. */
    private const SIN_INFORME = 'Aún no tengo informes cargados en tu cuenta. En cuanto el equipo suba el primero, lo vas a poder pedir por aquí.';

    /**
     * Último informe técnico.
     *
     * Sale del mantenimiento realizado más reciente que tenga informe_ruta,
     * que es donde el módulo guarda de verdad el archivo; `innomax_informes`
     * solo existe en instalaciones que lo montaron aparte. Sin este camino la
     * opción 4 del menú contestaba siempre «no tengo informes» aunque el
     * técnico acabara de subir el suyo.
     */
    private static function textoInforme(int $companyId): string
    {
        try {
            if (! Schema::hasTable('innomax_informes')) {
                return self::informeDeMantenimiento($companyId);
            }

            $fila = DB::table('innomax_informes')
                ->where('company_id', $companyId)      // sin scope de tenant: a mano
                ->orderByDesc('created_at')
                ->orderByDesc('id')
                ->first();

            if (! $fila) {
                return self::informeDeMantenimiento($companyId);
            }

            $colTitulo = self::columna('innomax_informes', ['titulo', 'nombre', 'asunto']);
            $colPeriodo = self::columna('innomax_informes', ['periodo', 'mes', 'rango']);
            $colUrl    = self::columna('innomax_informes', ['url', 'enlace', 'archivo_url', 'ruta']);

            $titulo  = $colTitulo ? trim((string) ($fila->{$colTitulo} ?? '')) : '';
            $periodo = $colPeriodo ? trim((string) ($fila->{$colPeriodo} ?? '')) : '';
            $url     = $colUrl ? trim((string) ($fila->{$colUrl} ?? '')) : '';

            $texto = "*Último informe*\n"
                . ($titulo !== '' ? $titulo . "\n" : '')
                . ($periodo !== '' ? "Periodo: {$periodo}\n" : '')
                . 'Emitido: ' . self::fechaCorta($fila->created_at ?? null) . "\n";

            // Si no hay enlace no se inventa uno: se dice que lo envía el equipo.
            $texto .= $url !== '' ? "\n{$url}" : "\nPídelo con la opción *5* y el equipo te lo hace llegar.";

            return $texto . self::pie();
        } catch (\Throwable $e) {
            Log::warning('Innomax Bot: informes no disponibles: ' . $e->getMessage());
            return 'No pude consultar los informes en este momento. Inténtalo en unos minutos.';
        }
    }

    /** El informe del último mantenimiento realizado, si lo hay. */
    private static function informeDeMantenimiento(int $companyId): string
    {
        if (! Schema::hasTable('innomax_mantenimientos')
            || ! Schema::hasColumn('innomax_mantenimientos', 'informe_ruta')) {
            return self::SIN_INFORME;
        }

        // DB::table() no filtra por tenant: company_id a mano, o el bot
        // entregaría el informe de la planta de otro cliente.
        $fila = DB::table('innomax_mantenimientos')
            ->where('company_id', $companyId)
            ->whereNotNull('informe_ruta')
            ->where('informe_ruta', '<>', '')
            ->orderByDesc('realizado_at')
            ->orderByDesc('id')
            ->first();

        if (! $fila) return self::SIN_INFORME;

        $sedes = self::mapaSedes($companyId);
        $sede  = isset($sedes[(int) ($fila->sede_id ?? 0)]) ? $sedes[(int) $fila->sede_id] : '';

        // La ruta es interna (MinIO): no se manda al cliente, se le dice que el
        // equipo se lo hace llegar. Un enlace de almacenamiento pegado en un
        // chat es un archivo del cliente circulando sin control.
        return "*Último informe técnico*\n"
            . ($sede !== '' ? "Sede: {$sede}\n" : '')
            . 'Fecha: ' . self::fechaCorta($fila->realizado_at ?? null) . "\n"
            . "\nPídelo con la opción *5* y el equipo te lo hace llegar."
            . self::pie();
    }

    private static function textoSoporte(int $companyId): string
    {
        $contacto = '';
        try {
            if (Schema::hasTable('companies')) {
                $co = DB::table('companies')->where('id', $companyId)->first();
                $tel = trim((string) ($co->telefono ?? ''));
                if ($tel !== '') $contacto = "\nTeléfono: {$tel}";
            }
        } catch (\Throwable $e) {
            // Sin contacto a mano el aviso sale igual: lo importante es que la
            // persona sepa que alguien va a leerlo.
        }

        return "Listo, aviso al equipo de INNOMAX para que te escriba una persona." . $contacto .
            "\n\nSi es una emergencia (fuga, corto, alarma disparada), llama directamente en vez de esperar por aquí." .
            self::pie();
    }

    private static function textoTicketsDe(int $companyId, string $numero): string
    {
        try {
            $t = self::tablaTickets();
            if (! $t) return 'Todavía no tengo el registro de tickets conectado. Responde *5* para hablar con el equipo.';

            $colContacto = self::columna($t, ['numero_origen', 'numero_contacto', 'contacto', 'telefono', 'whatsapp']);
            if (! $colContacto) {
                return "No puedo cruzar tus tickets con tu número. Si tienes el código a la mano (INC-…), escríbelo y te digo cómo va.";
            }

            $filas = DB::table($t)
                ->where('company_id', $companyId)          // sin scope: a mano
                ->where($colContacto, $numero)
                ->orderByDesc('id')
                ->limit(5)
                ->get();

            if ($filas->isEmpty()) {
                return "No encuentro tickets abiertos a tu nombre.\nSi tienes el código de uno (INC-…), escríbelo y te lo busco.";
            }

            $colNum    = self::columna($t, ['numero', 'codigo', 'ticket', 'folio']);
            $colEstado = self::columna($t, ['estado', 'status']);
            $lineas = [];
            foreach ($filas as $f) {
                $ref = $colNum ? (string) $f->{$colNum} : '#' . $f->id;
                $est = $colEstado ? ucfirst((string) ($f->{$colEstado} ?? 'abierto')) : 'Abierto';
                $lineas[] = "• {$ref} — {$est} — " . self::fechaCorta($f->created_at ?? null);
            }

            return "*Tus últimos tickets*\n" . implode("\n", $lineas) . "\n\nEscribe un código para ver el detalle.";
        } catch (\Throwable $e) {
            Log::warning('Innomax Bot: no se pudieron listar tickets: ' . $e->getMessage());
            return 'No pude consultar tus tickets ahora mismo. Inténtalo en unos minutos.';
        }
    }

    /** Detalle de un ticket. Devuelve null si no lo encuentra (o no es suyo). */
    private static function detalleTicket(int $companyId, string $numero, string $entrada): ?string
    {
        try {
            $t = self::tablaTickets();
            if (! $t) return null;

            $colNum = self::columna($t, ['numero', 'codigo', 'ticket', 'folio']);
            if (! $colNum) return null;

            $busca = strtoupper(str_replace(' ', '', $entrada));
            if (strlen($busca) < 3) return null;

            $fila = DB::table($t)
                ->where('company_id', $companyId)          // sin scope: a mano
                ->where(function ($q) use ($colNum, $busca) {
                    $q->whereRaw("upper({$colNum}) = ?", [$busca])
                      ->orWhereRaw("upper({$colNum}) LIKE ?", ['%' . $busca . '%']);
                })
                ->orderByDesc('id')
                ->first();

            if (! $fila) return null;

            // Un ticket solo se muestra a quien lo abrió: el código es corto y
            // adivinable, y detrás hay la dirección de una sede.
            $colContacto = self::columna($t, ['numero_origen', 'numero_contacto', 'contacto', 'telefono', 'whatsapp']);
            if ($colContacto && trim((string) ($fila->{$colContacto} ?? '')) !== '' && (string) $fila->{$colContacto} !== $numero) {
                return null;
            }

            $sedes    = self::mapaSedes($companyId);
            $colSede  = self::columna($t, ['sede_id']);
            $colEstado = self::columna($t, ['estado', 'status']);
            $colFalla  = self::columna($t, ['tipo_falla', 'falla', 'descripcion', 'detalle']);
            $colTecnico = self::columna($t, ['tecnico', 'asignado_a', 'responsable']);

            $sede = $colSede && isset($sedes[(int) ($fila->{$colSede} ?? 0)]) ? $sedes[(int) $fila->{$colSede}] : '—';

            return "*Ticket " . $fila->{$colNum} . "*\n"
                . 'Estado: ' . ($colEstado ? ucfirst((string) ($fila->{$colEstado} ?? 'abierto')) : 'Abierto') . "\n"
                . "Sede: {$sede}\n"
                . ($colFalla && trim((string) ($fila->{$colFalla} ?? '')) !== '' ? 'Falla: ' . self::recorte(trim((string) $fila->{$colFalla}), 120) . "\n" : '')
                . ($colTecnico && trim((string) ($fila->{$colTecnico} ?? '')) !== '' ? 'Técnico: ' . $fila->{$colTecnico} . "\n" : '')
                . 'Abierto: ' . self::fechaCorta($fila->created_at ?? null);
        } catch (\Throwable $e) {
            Log::warning('Innomax Bot: detalle de ticket falló: ' . $e->getMessage());
            return null;
        }
    }

    // ═════════════════════════════════════════════════════════════════════════
    // TICKET
    // ═════════════════════════════════════════════════════════════════════════

    /**
     * Inserta el ticket y devuelve ['numero', 'id'], o null si no se pudo.
     *
     * EL NÚMERO ES CORRELATIVO PERO EL ÁRBITRO ES LA BASE. Un MAX()+1 a secas
     * duplica: dos reportes simultáneos leen el mismo máximo, arman el mismo
     * código y uno de los dos se pierde — justo la incidencia que el cliente
     * cree haber dejado. Aquí el MAX solo propone; quien decide es el UNIQUE
     * (company_id, numero), y ante el choque se prueba el siguiente. Se
     * mantiene el correlativo porque el cliente dicta ese número por teléfono
     * y un código aleatorio no se puede leer en voz alta sin errores.
     *
     * Ojo: el reintento exige estar FUERA de una transacción; en Postgres, un
     * error aborta la transacción entera y el segundo INSERT fallaría sin
     * intentarlo. Por eso este método no abre ninguna.
     */
    private static function crearTicket(int $companyId, string $numero, array $ctx): ?array
    {
        try {
            $t = self::tablaTickets();
            if (! $t) return null;

            $cols = Schema::getColumnListing($t);
            $fila = ['company_id' => $companyId];   // sin scope de tenant: explícito

            $poner = function (array $candidatas, $valor) use (&$fila, $cols) {
                if ($valor === null || $valor === '') return;
                foreach ($candidatas as $c) {
                    if (in_array($c, $cols, true)) { $fila[$c] = $valor; return; }
                }
            };

            $poner(['sede_id'], isset($ctx['sede_id']) ? (int) $ctx['sede_id'] : null);
            $poner(['sistema_id'], isset($ctx['sistema_id']) ? (int) $ctx['sistema_id'] : null);
            $poner(['tipo_falla', 'falla'], $ctx['falla'] ?? null);
            $poner(['descripcion', 'detalle', 'mensaje'], self::descripcion($ctx));
            $poner(['numero_origen', 'numero_contacto', 'contacto', 'telefono', 'whatsapp'], $numero);
            // 'pendiente', no 'abierto': es el primero de la lista blanca del
            // panel (InnomaxController::ESTADOS). Un estado fuera de esa lista
            // no lo cuenta ningún filtro y el ticket queda invisible para el
            // técnico, que es peor que no haberlo creado.
            $poner(['estado', 'status'], 'pendiente');
            $poner(['prioridad'], 'media');
            $poner(['origen', 'canal', 'fuente'], 'whatsapp');
            $poner(['evidencia', 'evidencia_nota'], $ctx['evidencia'] ?? null);

            if (in_array('abierto_at', $cols, true)) $fila['abierto_at'] = now();
            if (in_array('created_at', $cols, true)) $fila['created_at'] = now();
            if (in_array('updated_at', $cols, true)) $fila['updated_at'] = now();

            $colNum = self::columna($t, ['numero', 'codigo', 'ticket', 'folio']);

            // Sin columna de código no hay nada que numerar ni con qué chocar:
            // se inserta y se usa el id, que ya es único por definición.
            if (! $colNum) {
                $id = (int) DB::table($t)->insertGetId($fila);
                return ['numero' => '#' . $id, 'id' => $id];
            }

            // Serie del año en curso. El formato es el mismo que usan el panel
            // y la semilla —INC-AAAA-NNNN— porque es el código que el cliente
            // dicta por teléfono: dos formatos conviviendo obligan al técnico a
            // buscar el mismo ticket dos veces.
            $prefijo = 'INC-' . date('Y') . '-';
            $ultimo  = (string) DB::table($t)
                ->where('company_id', $companyId)     // sin scope de tenant: a mano
                ->where($colNum, 'like', $prefijo . '%')
                ->max($colNum);

            // El correlativo va con ancho fijo, así que el máximo alfabético
            // coincide con el numérico y basta un MAX en vez de traer la serie.
            $ultimoN = $ultimo !== '' ? (int) substr($ultimo, strlen($prefijo)) : 0;

            for ($i = 1; $i <= self::INTENTOS_NUMERO; $i++) {
                $candidato = $prefijo . str_pad((string) ($ultimoN + $i), 4, '0', STR_PAD_LEFT);
                $fila[$colNum] = $candidato;
                try {
                    $id = (int) DB::table($t)->insertGetId($fila);
                    return ['numero' => $candidato, 'id' => $id];
                } catch (\Throwable $e) {
                    // Solo se reintenta el choque del UNIQUE. Cualquier otro
                    // error (una columna que falta, la base caída) reintentado
                    // seis veces es seis veces el mismo fallo y seis segundos
                    // de espera para el cliente.
                    if (! self::esChoqueUnico($e)) throw $e;
                }
            }

            Log::warning("Innomax Bot: no se pudo numerar el ticket tras " . self::INTENTOS_NUMERO . " intentos (empresa {$companyId}).");
            return null;
        } catch (\Throwable $e) {
            Log::warning('Innomax Bot: no se pudo crear el ticket: ' . $e->getMessage());
            return null;
        }
    }

    /** ¿El error es una violación de clave única? En Postgres, SQLSTATE 23505. */
    private static function esChoqueUnico(\Throwable $e): bool
    {
        if ((string) $e->getCode() === '23505') return true;
        $m = strtolower($e->getMessage());
        return str_contains($m, '23505')
            || str_contains($m, 'duplicate key')
            || str_contains($m, 'unique constraint');
    }

    /** Descripción legible que ve el técnico al abrir el ticket. */
    private static function descripcion(array $ctx): string
    {
        $partes = [];
        if (! empty($ctx['sistema_nombre'])) $partes[] = 'Sistema: ' . $ctx['sistema_nombre'];
        if (! empty($ctx['falla']))          $partes[] = 'Falla: ' . $ctx['falla'];
        if (! empty($ctx['evidencia']))      $partes[] = 'Evidencia: ' . $ctx['evidencia'];
        $partes[] = 'Reportado por WhatsApp.';
        return implode(' | ', $partes);
    }

    // ═════════════════════════════════════════════════════════════════════════
    // CATÁLOGOS (todos filtrados por company_id A MANO)
    // ═════════════════════════════════════════════════════════════════════════

    /**
     * Sedes de la empresa.
     *
     * Si no hay filas se devuelve vacío y el mensaje lo dice: un catálogo de
     * ejemplo («Sede Central», «Sucursal Norte») se ve bien en una demo y hace
     * que el cliente reporte una avería en una sede que no existe.
     */
    private static function sedes(int $companyId): array
    {
        return self::catalogo($companyId, 'innomax_sedes', ['nombre', 'name', 'sede', 'descripcion']);
    }

    /**
     * Sistemas disponibles. Si la instalación registra equipos por sede, solo se
     * ofrecen los sistemas que esa sede TIENE: ofrecer CCTV donde no hay cámaras
     * genera un ticket que nadie puede atender.
     */
    private static function sistemas(int $companyId, ?int $sedeId): array
    {
        $todos = self::catalogo($companyId, 'innomax_sistemas', ['nombre', 'name', 'sistema', 'descripcion']);
        if (! $todos || ! $sedeId) return $todos;

        try {
            if (! Schema::hasTable('innomax_equipos')
                || ! Schema::hasColumn('innomax_equipos', 'sede_id')
                || ! Schema::hasColumn('innomax_equipos', 'sistema_id')) {
                return $todos;
            }

            $ids = DB::table('innomax_equipos')
                ->where('company_id', $companyId)      // sin scope: a mano
                ->where('sede_id', $sedeId)
                ->whereNotNull('sistema_id')
                ->distinct()->pluck('sistema_id')->map(fn ($v) => (int) $v)->all();

            if (! $ids) return $todos;   // sede sin equipos cargados: mejor todo que nada

            $filtrados = array_values(array_filter($todos, fn ($o) => in_array((int) $o['id'], $ids, true)));
            return $filtrados ?: $todos;
        } catch (\Throwable $e) {
            return $todos;
        }
    }

    /** Tipos de falla: los de la base si existen, si no la taxonomía propia. */
    private static function fallas(int $companyId): array
    {
        $enBase = self::catalogo($companyId, 'innomax_tipos_falla', ['nombre', 'name', 'tipo', 'descripcion']);
        if ($enBase) return $enBase;

        $ops = [];
        foreach (self::FALLAS as $i => $f) {
            $ops[] = ['id' => $i + 1, 'etiqueta' => $f, 'alias' => []];
        }
        return $ops;
    }

    /** Equipos de una sede, ya formateados para listar. */
    private static function equipos(int $companyId, int $sedeId): array
    {
        try {
            if (! Schema::hasTable('innomax_equipos')) return [];

            $q = DB::table('innomax_equipos')->where('company_id', $companyId);   // sin scope: a mano
            if (Schema::hasColumn('innomax_equipos', 'sede_id')) $q->where('sede_id', $sedeId);

            $colNombre = self::columna('innomax_equipos', ['nombre', 'name', 'equipo', 'descripcion', 'codigo']);
            $colMarca  = self::columna('innomax_equipos', ['marca']);
            $colModelo = self::columna('innomax_equipos', ['modelo']);
            $colEstado = self::columna('innomax_equipos', ['estado', 'status']);
            if ($colNombre) $q->orderBy($colNombre);

            $filas = $q->limit(60)->get();
            $out = [];
            foreach ($filas as $f) {
                $nombre = $colNombre ? trim((string) ($f->{$colNombre} ?? '')) : '';
                if ($nombre === '') $nombre = 'Equipo #' . ($f->id ?? '?');
                $marca = $colMarca ? trim((string) ($f->{$colMarca} ?? '')) : '';
                $mod   = $colModelo ? trim((string) ($f->{$colModelo} ?? '')) : '';
                $est   = $colEstado ? trim((string) ($f->{$colEstado} ?? '')) : '';
                $det = trim($marca . ' ' . $mod);
                $out[] = $nombre . ($det !== '' ? " ({$det})" : '') . ($est !== '' ? ' — ' . $est : '');
            }
            return $out;
        } catch (\Throwable $e) {
            Log::warning('Innomax Bot: equipos no disponibles: ' . $e->getMessage());
            return [];
        }
    }

    /** id → nombre de sede, para no repetir joins en cada texto. */
    private static function mapaSedes(int $companyId): array
    {
        $out = [];
        foreach (self::sedes($companyId) as $s) $out[(int) $s['id']] = $s['etiqueta'];
        return $out;
    }

    /** Lector genérico de catálogos innomax_*: id + etiqueta, activos primero. */
    private static function catalogo(int $companyId, string $tabla, array $candidatasNombre): array
    {
        try {
            if (! Schema::hasTable($tabla)) return [];

            $colNombre = self::columna($tabla, $candidatasNombre);
            if (! $colNombre) return [];

            // DB::table() se salta el scope del tenant: sin este where, una
            // botica vería las sedes de otra en el propio menú del bot.
            $q = DB::table($tabla)->where('company_id', $companyId);

            $colActivo = self::columna($tabla, ['activo', 'is_active', 'activa', 'habilitado']);
            if ($colActivo) $q->where($colActivo, true);

            // Si la tabla trae 'orden', manda ese y el nombre solo desempata:
            // el menú se navega escribiendo un número, así que el orden tiene
            // que ser el mismo en cada consulta y el mismo que ve el panel.
            if (self::columna($tabla, ['orden'])) $q->orderBy('orden');

            $filas = $q->orderBy($colNombre)->limit(self::MAX_LISTA * 3)->get();

            $out = [];
            foreach ($filas as $f) {
                $etq = trim((string) ($f->{$colNombre} ?? ''));
                if ($etq === '') continue;
                $out[] = ['id' => (int) ($f->id ?? 0), 'etiqueta' => $etq, 'alias' => []];
            }
            return $out;
        } catch (\Throwable $e) {
            Log::warning("Innomax Bot: catálogo {$tabla} no disponible: " . $e->getMessage());
            return [];
        }
    }

    /** Primera columna existente entre varias candidatas, o null. */
    private static function columna(string $tabla, array $candidatas): ?string
    {
        foreach ($candidatas as $c) {
            if (Schema::hasColumn($tabla, $c)) return $c;
        }
        return null;
    }

    private static function tablaTickets(): ?string
    {
        foreach (['innomax_tickets', 'innomax_incidencias'] as $t) {
            if (Schema::hasTable($t)) return $t;
        }
        return null;
    }

    // ═════════════════════════════════════════════════════════════════════════
    // SESIÓN
    // ═════════════════════════════════════════════════════════════════════════

    // ═════════════════════════════════════════════════════════════════════════
    // TRASPASO A UNA PERSONA
    // ═════════════════════════════════════════════════════════════════════════

    /**
     * Corta el flujo y avisa de que atenderá alguien.
     *
     * Se despide del flujo a medias A PROPÓSITO: si el técnico retoma una
     * conversación que seguía «en el paso 3», lo que escriba el cliente después
     * se interpretaría como respuesta a una pregunta que ya nadie está haciendo.
     *
     * @param string $motivo  'palabras' | 'contexto' | 'modelo'. Se guarda para
     *                        poder medir qué capa aporta antes de pagar por una.
     */
    private static function escalar(array $ctx, string $motivo): array
    {
        $limpio = ['saludado' => true, 'sin_entender' => 0];
        if (! empty($ctx['ticket_numero'])) $limpio['ticket_numero'] = $ctx['ticket_numero'];

        return [
            'respuestas' => [
                "Te paso con una persona del equipo: ya le avisé y va a escribirte por aquí mismo.\n\n"
                . "No hace falta que repitas nada, va a ver toda la conversación.",
            ],
            'paso'     => self::P_MENU,
            'contexto' => $limpio,
            'derivar'  => true,
            'motivo'   => $motivo,
        ];
    }

    /** ¿Está esta conversación en manos de una persona ahora mismo? */
    private static function estaPausada(int $companyId, string $numero): bool
    {
        try {
            if (! Schema::hasTable(self::SESIONES) || ! Schema::hasColumn(self::SESIONES, 'pausado_hasta')) {
                return false;   // instalación sin la migración: el bot sigue como siempre
            }
            $hasta = DB::table(self::SESIONES)
                ->where('company_id', $companyId)
                ->where('numero', $numero)
                ->value('pausado_hasta');

            return $hasta !== null && strtotime((string) $hasta) > time();
        } catch (\Throwable $e) {
            // Ante la duda, que el bot conteste: un bot mudo por un fallo de
            // base es peor que un bot que habla de más.
            return false;
        }
    }

    /** Marca la conversación como atendida por una persona. */
    private static function pausar(int $companyId, string $numero, string $motivo): void
    {
        try {
            if (! Schema::hasTable(self::SESIONES) || ! Schema::hasColumn(self::SESIONES, 'pausado_hasta')) return;

            DB::table(self::SESIONES)
                ->where('company_id', $companyId)
                ->where('numero', $numero)
                ->update([
                    'escalada_at'     => now(),
                    'escalada_motivo' => mb_substr($motivo, 0, 20),
                    'pausado_hasta'   => now()->addMinutes(self::PAUSA_MINUTOS),
                    'updated_at'      => now(),
                ]);
        } catch (\Throwable $e) {
            // Que falle la pausa no debe tumbar la respuesta: el cliente ya
            // recibió su «te paso con una persona» y el aviso sale igual.
            Log::warning("Innomax Bot: no se pudo pausar la conversación con {$numero}: " . $e->getMessage());
        }
    }

    /**
     * «#bot 51999888777» → el bot recupera esa conversación.
     *
     * Solo lo puede usar el número del titular. Sin esa comprobación, cualquiera
     * que averigüe la palabra podría devolverle al bot una conversación que un
     * técnico está atendiendo, y el cliente vería al bot interrumpir a la
     * persona con la que hablaba.
     *
     * @return array|null  null si el mensaje NO era un intento de liberar.
     */
    private static function intentarLiberar(int $companyId, string $numero, string $texto): ?array
    {
        $t = trim($texto);
        if (stripos($t, self::PALABRA_LIBERAR) !== 0) return null;

        $mudo = ['respuestas' => [], 'paso' => self::P_MENU, 'derivar' => false];

        try {
            $titular = \App\Support\WhatsApp::destino($companyId);
            // Se comparan solo los dígitos: el titular puede estar guardado con
            // prefijo y llegar sin él, o al revés.
            $soloDigitos = fn ($n) => preg_replace('/\D/', '', (string) $n);
            if (! $titular || $soloDigitos($titular) !== $soloDigitos($numero)) {
                return $mudo;   // no era quien dice ser: silencio, sin pistas
            }

            if (! preg_match('/(\d{6,15})/', $t, $m)) {
                return ['respuestas' => ['Escribe ' . self::PALABRA_LIBERAR . ' seguido del número del cliente. Ej: ' . self::PALABRA_LIBERAR . ' 51987654321'],
                        'paso' => self::P_MENU, 'derivar' => false];
            }
            $destino = $m[1];

            if (! Schema::hasTable(self::SESIONES) || ! Schema::hasColumn(self::SESIONES, 'pausado_hasta')) return $mudo;

            $filas = DB::table(self::SESIONES)
                ->where('company_id', $companyId)
                ->whereRaw("regexp_replace(numero, '\\D', '', 'g') LIKE ?", ['%' . $destino])
                ->update(['pausado_hasta' => null, 'atendido_por' => null, 'updated_at' => now()]);

            return [
                'respuestas' => [$filas > 0
                    ? "Listo: el bot vuelve a atender a {$destino}."
                    : "No encontré una conversación pausada con {$destino}."],
                'paso' => self::P_MENU, 'derivar' => false,
            ];
        } catch (\Throwable $e) {
            Log::warning('Innomax Bot: fallo liberando conversación: ' . $e->getMessage());
            return $mudo;
        }
    }

    // ═════════════════════════════════════════════════════════════════════════

    /**
     * Sesión vigente del número. Una vencida se devuelve como menú limpio.
     *
     * La caducidad se decide AQUÍ y no con un borrado programado: si dependiera
     * del cron, un cron parado dejaría a todo el mundo atrapado en el paso donde
     * abandonó la conversación hace tres días.
     */
    private static function sesion(int $companyId, string $numero): array
    {
        $vacia = ['paso' => self::P_MENU, 'contexto' => []];

        try {
            if (! Schema::hasTable(self::SESIONES)) return $vacia;

            // Sin scope de tenant: company_id explícito. La misma persona puede
            // ser cliente de dos empresas con el mismo celular.
            $f = DB::table(self::SESIONES)
                ->where('company_id', $companyId)
                ->where('numero', $numero)
                ->first();

            if (! $f) return $vacia;

            if (! empty($f->expira_at) && strtotime((string) $f->expira_at) < time()) {
                return $vacia;
            }

            $ctx = [];
            if (! empty($f->contexto)) {
                $d = is_array($f->contexto) ? $f->contexto : json_decode((string) $f->contexto, true);
                if (is_array($d)) $ctx = $d;
            }

            return ['paso' => (string) ($f->paso ?: self::P_MENU), 'contexto' => $ctx];
        } catch (\Throwable $e) {
            // Sin sesión legible se atiende igual, desde el menú: perder el hilo
            // es molesto; dejar de contestar es perder al cliente.
            Log::warning('Innomax Bot: sesión ilegible: ' . $e->getMessage());
            return $vacia;
        }
    }

    /**
     * Persiste el estado. UPDATE primero e INSERT solo si no había fila.
     *
     * Al revés (comprobar y luego insertar) dos mensajes seguidos del mismo
     * número —que llegan casi a la vez porque WhatsApp los entrega en ráfaga—
     * intentarían insertar los dos y uno chocaría contra el UNIQUE.
     */
    private static function guardar(int $companyId, string $numero, string $paso, array $contexto): void
    {
        if (! Schema::hasTable(self::SESIONES)) return;

        $datos = [
            'paso'       => $paso,
            'contexto'   => json_encode($contexto, JSON_UNESCAPED_UNICODE),
            'expira_at'  => now()->addMinutes(self::TTL_MINUTOS),
            'updated_at' => now(),
        ];

        $n = DB::table(self::SESIONES)
            ->where('company_id', $companyId)->where('numero', $numero)   // sin scope: a mano
            ->update($datos);

        if ($n > 0) return;

        try {
            DB::table(self::SESIONES)->insert($datos + [
                'company_id' => $companyId,
                'numero'     => $numero,
                'created_at' => now(),
            ]);
        } catch (\Throwable $e) {
            // Choque con el UNIQUE: otro mensaje de la ráfaga creó la fila entre
            // el UPDATE y el INSERT. No es un error, es una carrera: se escribe
            // encima y la conversación sigue.
            DB::table(self::SESIONES)
                ->where('company_id', $companyId)->where('numero', $numero)
                ->update($datos);
        }
    }

    // ═════════════════════════════════════════════════════════════════════════
    // INTERPRETACIÓN DE LA ENTRADA
    // ═════════════════════════════════════════════════════════════════════════

    /**
     * Minúsculas, sin tildes y sin adornos.
     *
     * La gente escribe desde el celular: manda «CCTV.», «cámaras», «2 )» o un
     * emoji de pulgar. Comparar el texto crudo obligaría a acertar la tilde y la
     * mayúscula, y el bot respondería «no entendí» a respuestas correctas —que
     * es la forma más rápida de que dejen de usarlo.
     */
    private static function normalizar(?string $texto): string
    {
        $t = trim(mb_strtolower((string) $texto, 'UTF-8'));
        if ($t === '') return '';

        $t = strtr($t, [
            'á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n',
            'à' => 'a', 'è' => 'e', 'ì' => 'i', 'ò' => 'o', 'ù' => 'u',
            'â' => 'a', 'ê' => 'e', 'î' => 'i', 'ô' => 'o', 'û' => 'u',
        ]);

        // Se conservan letras, dígitos, espacio y guion (el guion importa: los
        // códigos de ticket son INC-2026-0087).
        $t = preg_replace('/[^a-z0-9\s\-]+/u', ' ', $t);
        $t = preg_replace('/\s+/', ' ', (string) $t);

        return trim((string) $t);
    }

    /** ¿Pide volver al inicio? Funciona en CUALQUIER paso, por diseño. */
    private static function esEscape(string $entrada): bool
    {
        return in_array($entrada, ['menu', 'inicio', '0', 'volver', 'cancelar', 'salir', 'menu principal'], true);
    }

    /**
     * Empareja lo que escribió el usuario con una opción de la lista.
     *
     * Por orden: el número («2»), el número en letra («dos»), la etiqueta
     * exacta, y por último la coincidencia parcial. Si la parcial da MÁS de una
     * opción se devuelve null a propósito: preferimos repreguntar antes que
     * abrir un ticket en la sede equivocada porque «san» aparecía en dos.
     *
     * @param array<int,array{id:mixed,etiqueta:string,alias?:array}> $ops
     */
    private static function elegir(array $ops, string $entrada): ?array
    {
        if (! $ops || $entrada === '') return null;

        // 1) «2», «2 cctv», «2 - cctv»
        if (preg_match('/^(\d{1,2})\b/', $entrada, $m)) {
            $i = (int) $m[1];
            if ($i >= 1 && $i <= count($ops)) return $ops[$i - 1];
        }

        // 2) «dos», «la dos»
        $letras = ['uno' => 1, 'una' => 1, 'primero' => 1, 'primera' => 1, 'dos' => 2, 'segunda' => 2, 'segundo' => 2,
                   'tres' => 3, 'tercera' => 3, 'tercero' => 3, 'cuatro' => 4, 'cuarta' => 4, 'cinco' => 5, 'quinta' => 5,
                   'seis' => 6, 'siete' => 7, 'ocho' => 8, 'nueve' => 9, 'diez' => 10, 'once' => 11, 'doce' => 12];
        foreach ($letras as $palabra => $i) {
            if (preg_match('/\b' . $palabra . '\b/', $entrada) && $i >= 1 && $i <= count($ops)) return $ops[$i - 1];
        }

        // 3) etiqueta o alias exacto
        foreach ($ops as $o) {
            if (self::normalizar($o['etiqueta']) === $entrada) return $o;
            foreach (($o['alias'] ?? []) as $a) {
                if (self::normalizar($a) === $entrada) return $o;
            }
        }

        // 4) parcial, y solo si es inequívoca
        if (mb_strlen($entrada) >= 3) {
            $candidatas = [];
            foreach ($ops as $idx => $o) {
                $textos = array_merge([$o['etiqueta']], $o['alias'] ?? []);
                foreach ($textos as $txt) {
                    $n = self::normalizar($txt);
                    if ($n !== '' && (str_contains($n, $entrada) || str_contains($entrada, $n))) {
                        $candidatas[$idx] = $o;
                        break;
                    }
                }
            }
            if (count($candidatas) === 1) return array_values($candidatas)[0];
        }

        return null;
    }

    /**
     * elegir(), y si no acierta, que lo intente el clasificador.
     *
     * Los pasos del flujo comparan cadenas, y eso deja fuera la forma en que
     * habla la gente: a «no tiene imagen» ninguna opción lo contiene ni está
     * contenida en él, así que «Sin señal o sin imagen» —que es exactamente lo
     * que quería decir— no se encontraba nunca.
     *
     * El orden importa: primero lo gratis e instantáneo, y solo se consulta al
     * modelo cuando el texto es prosa. Un «2» no gasta cuota.
     */
    private static function elegirConAyuda(array $ops, string $entrada, string $que): ?array
    {
        $op = self::elegir($ops, $entrada);
        if ($op) return $op;

        $id = Intencion::elegirDeLista($entrada, $ops, $que);
        if ($id === null) return null;

        foreach ($ops as $o) {
            if ((string) ($o['id'] ?? '') === (string) $id) return $o;
        }
        return null;
    }

    private static function esOtro(string $etiqueta): bool
    {
        return str_starts_with(self::normalizar($etiqueta), 'otro');
    }

    // ═════════════════════════════════════════════════════════════════════════
    // ARMADO DE RESPUESTAS
    // ═════════════════════════════════════════════════════════════════════════

    /** @return array{respuestas:array,paso:string,contexto:array,derivar?:bool} */
    private static function estado(string $paso, array $ctx, array $respuestas): array
    {
        $ctx['saludado'] = true;
        return ['respuestas' => $respuestas, 'paso' => $paso, 'contexto' => $ctx];
    }

    /**
     * Vuelve al menú conservando lo mínimo.
     *
     * Se tira el contexto del reporte a medias a propósito: retomar «sede: Lima»
     * en una conversación nueva mezcla dos incidencias en un solo ticket.
     */
    private static function alMenu(array $ctx, array $respuestas): array
    {
        $limpio = ['saludado' => true];
        if (! empty($ctx['ticket_numero'])) $limpio['ticket_numero'] = $ctx['ticket_numero'];

        $respuestas[] = self::textoMenu(false);
        return ['respuestas' => $respuestas, 'paso' => self::P_MENU, 'contexto' => $limpio];
    }

    private static function opcionesMenu(): array
    {
        return [
            ['id' => 'reportar',      'etiqueta' => 'Reportar incidencia',   'alias' => ['reportar', 'incidencia', 'falla', 'averia', 'reporte', 'problema', 'no funciona']],
            ['id' => 'equipos',       'etiqueta' => 'Consultar equipos',     'alias' => ['equipos', 'consultar equipos', 'equipo', 'inventario']],
            ['id' => 'mantenimiento', 'etiqueta' => 'Próximo mantenimiento', 'alias' => ['mantenimiento', 'proximo mantenimiento', 'visita', 'agenda']],
            ['id' => 'informe',       'etiqueta' => 'Último informe',        'alias' => ['informe', 'ultimo informe', 'reporte tecnico']],
            ['id' => 'soporte',       'etiqueta' => 'Hablar con soporte',    'alias' => ['soporte', 'asesor', 'humano', 'persona', 'hablar', 'ayuda']],
            // Va la ÚLTIMA para no mover la numeración de las cinco anteriores:
            // hay clientes que ya se saben «el 1 es reportar», y renumerar el
            // menú les cambia el significado de lo que teclean de memoria.
            //
            // No habilita nada que no funcionara ya —el texto libre se
            // interpreta siempre—, pero sin decirlo nadie lo intenta: la gente
            // asume que un menú numérico solo entiende números.
            ['id' => 'pregunta',      'etiqueta' => 'Escribe tu pregunta',   'alias' => ['pregunta', 'preguntar', 'escribir', 'otra cosa', 'consulta']],
        ];
    }

    private static function textoMenu(bool $saludo, ?string $nombre = null): string
    {
        $cab = '';
        if ($saludo) {
            $quien = trim((string) $nombre);
            // El nombre solo si WhatsApp lo dio: inventar un «Hola, estimado
            // cliente» suena a robot, y un nombre equivocado suena peor.
            $cab = ($quien !== '' ? "Hola, {$quien}. " : 'Hola. ')
                . "Soy el asistente de servicio de *INNOMAX*.\n\n";
        }

        // La lista se DERIVA de opcionesMenu(): tenerla escrita a mano aquí
        // hacía que el menú mostrara cinco opciones mientras el motor aceptaba
        // seis, así que la última existía pero no la veía nadie. Con una sola
        // fuente, añadir una opción la publica automáticamente.
        $lineas = '';
        foreach (self::opcionesMenu() as $i => $o) {
            $lineas .= ($i + 1) . '. ' . $o['etiqueta'] . "\n";
        }

        return $cab . "*¿En qué te ayudo?*\n"
            . $lineas . "\n"
            . "_Responde con el número, o escríbeme lo que necesitas con tus palabras._";
    }

    /** Pie recordando la salida: sin él, quien se pierde no sabe cómo volver. */
    private static function pie(): string
    {
        return "\n\n_Escribe *0* para volver al menú._";
    }

    private static function listar(array $ops): string
    {
        $lineas = [];
        foreach (array_slice($ops, 0, self::MAX_LISTA) as $i => $o) {
            $lineas[] = ($i + 1) . '. ' . $o['etiqueta'];
        }
        if (count($ops) > self::MAX_LISTA) {
            $lineas[] = '…y ' . (count($ops) - self::MAX_LISTA) . ' más. Escribe el nombre si el tuyo no aparece.';
        }
        return implode("\n", $lineas);
    }

    /** Honestidad ante un catálogo vacío: se dice, no se rellena con ejemplos. */
    private static function sinCatalogo(string $que): string
    {
        return "Todavía no tengo tus {$que} cargadas en el sistema, así que no puedo ofrecerte una lista. "
            . "Responde *5* y una persona del equipo lo resuelve contigo.";
    }

    private static function fechaCorta($valor): string
    {
        if (! $valor) return 'sin fecha';
        try {
            return \Illuminate\Support\Carbon::parse($valor)->format('d/m/Y');
        } catch (\Throwable $e) {
            return (string) $valor;
        }
    }

    private static function recorte(string $t, int $max): string
    {
        return mb_strlen($t) > $max ? mb_substr($t, 0, $max - 1) . '…' : $t;
    }
    // ═══════════ Innomax Pase: filtro bot↔humano ═══════════

    /**
     * ¿Este número está marcado «lo atiende una persona»? Con la licencia
     * activa y la marca puesta, el bot se retira: el mensaje va al buzón y
     * suena el aviso al titular, como cuando no había bot.
     */
    public static function atencionHumana(int $companyId, string $numero): bool
    {
        try {
            if (! \App\Support\Innomax\Pase::activa($companyId)) return false;
            if (! \Illuminate\Support\Facades\Schema::hasTable('innomax_atencion_humana')) return false;
            $n = preg_replace('/\D/', '', $numero);
            return $n !== '' && \Illuminate\Support\Facades\DB::table('innomax_atencion_humana')
                ->where('company_id', $companyId)->where('numero', $n)->exists();
        } catch (\Throwable $e) {
            return false;
        }
    }

    // ═══════════ Innomax Pase: resumen de gerencia ═══════════

    /**
     * Las 5 respuestas del titular en un solo mensaje: críticos, abiertas,
     * sin técnico, la que más demora y técnicos libres. Todo de las tablas
     * reales; donde no hay dato, se dice.
     */
    public static function resumenGerencia(int $cid): string
    {
        $db = fn (string $t) => \Illuminate\Support\Facades\DB::table($t)->where('company_id', $cid);
        $hay = fn (string $t) => \Illuminate\Support\Facades\Schema::hasTable($t);
        if (! $hay('innomax_tickets')) return '🛡️ El módulo de servicio no está migrado en esta instancia.';

        // Estado terminal real del esquema: 'resuelta' (más variantes históricas).
        $cerrados = ['resuelta', 'resuelto', 'cerrado'];
        $abiertas    = (int) $db('innomax_tickets')->whereNotIn('estado', $cerrados)->count();
        $criticas    = (int) $db('innomax_tickets')->whereNotIn('estado', $cerrados)->where('prioridad', 'alta')->count();
        $sinTecnico  = (int) $db('innomax_tickets')->whereNotIn('estado', $cerrados)
            ->where(fn ($q) => $q->whereNull('tecnico')->orWhere('tecnico', ''))->count();

        $vieja = $db('innomax_tickets')->whereNotIn('estado', $cerrados)
            ->whereNotNull('abierto_at')->orderBy('abierto_at')->first(['numero', 'falla', 'abierto_at']);
        $demora = '—';
        if ($vieja) {
            $dias = (int) floor((time() - strtotime((string) $vieja->abierto_at)) / 86400);
            $demora = "*{$vieja->numero}* ({$dias} día" . ($dias === 1 ? '' : 's') . ')'
                    . ($vieja->falla ? ' — ' . mb_substr($vieja->falla, 0, 60) : '');
        }

        $libres = '—';
        if ($hay('innomax_tecnicos')) {
            $ocupados = $db('innomax_tickets')->whereNotIn('estado', $cerrados)
                ->whereNotNull('tecnico')->distinct()->pluck('tecnico')->all();
            $q = $db('innomax_tecnicos')->where('activo', true)->where('disponible', true);
            if ($ocupados) $q->whereNotIn('nombre', $ocupados);
            $nombres = $q->orderBy('nombre')->pluck('nombre')->all();
            $libres = $nombres ? (count($nombres) . ' (' . implode(', ', array_slice($nombres, 0, 5)) . (count($nombres) > 5 ? '…' : '') . ')') : 'ninguno ahora';
        }

        $mantCrit = '—';
        if ($hay('innomax_mantenimientos')) {
            // Columnas reales del esquema: programado_para / realizado_at
            // (no programado_at/cerrado_at — lo cazó el smoke test del 31/08).
            $mantCrit = (string) $db('innomax_mantenimientos')
                ->whereNull('realizado_at')->whereDate('programado_para', '<=', now()->addDays(7))->count();
        }

        return "🛡️ *Servicio técnico — ahora mismo*\n\n"
            . "🚨 Incidentes críticos (prioridad alta): *{$criticas}*\n"
            . "🎫 Incidencias abiertas: *{$abiertas}*\n"
            . "🙋 Sin técnico asignado: *{$sinTecnico}*\n"
            . "🔧 Mantenimientos próximos (7 días): *{$mantCrit}*\n"
            . "⏳ La que más demora: {$demora}\n"
            . "🧑‍🔧 Técnicos libres: {$libres}";
    }

}
