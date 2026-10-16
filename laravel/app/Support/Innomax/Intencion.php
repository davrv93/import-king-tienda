<?php

namespace App\Support\Innomax;

use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Traduce una frase suelta a una opción del menú.
 *
 * PARA QUÉ. El menú numérico funciona con quien lo lee; el resto escribe lo que
 * necesita en sus palabras. Medido sobre los mensajes reales de INNOMAX, la
 * detección por palabras clave —lo único que había— acertó en 0 de 46: quien
 * escribía «Quiero saber mi número de ticket» recibía «No entendí» tres veces
 * seguidas. Esta clase existe para que esa frase entre al flujo igual que si
 * hubiera pulsado el número.
 *
 * QUÉ NO HACE. No conversa ni redacta: devuelve el identificador de una opción
 * del menú, o nada. Todo lo que decide el bot lo sigue decidiendo el bot; el
 * modelo solo dice «esto se parece a la opción tal». Así, si el proveedor falla
 * o miente, el peor caso es volver al menú, nunca un ticket inventado.
 *
 * POR QUÉ HAY UN LÍMITE DE TIEMPO CORTO. La respuesta se calcula dentro del
 * webhook, y Evolution reintenta el envío si tarda: un reintento es el mismo
 * mensaje contestado dos veces. Medido en producción, la clasificación tarda
 * ~1 s de media con picos de 4,6 s; por eso el corte está en {@see TIMEOUT} y
 * un fallo NO se reintenta.
 *
 * SOBRE LA CUOTA. El plan actual admite 15 peticiones por minuto para todo el
 * proyecto, y esa cuota la comparten los demás módulos que usan el modelo. Por
 * eso quedarse sin respuesta es un caso NORMAL, no un error: se devuelve null y
 * quien llama sigue con lo que tenía.
 */
class Intencion
{
    /**
     * Segundos de espera.
     *
     * Eran 6 y se quedaban cortos: «en Supe el control de acceso no enciende»
     * agotó el tiempo en 6.039 ms y la persona recibió un «no entendí» por una
     * frase perfectamente clara. La mediana está por debajo del segundo, así
     * que subir el techo no ralentiza el caso normal — solo deja de castigar
     * al que cae en la cola larga.
     */
    private const TIMEOUT = 12;

    /** Nada que clasificar por debajo de esto: «ok», «si», un emoji. */
    private const MINIMO_CARACTERES = 6;

    /** Se pide una sola palabra; más tokens solo alargan la espera. */
    private const MAX_TOKENS = 12;

    /** Identificador que devuelve el modelo cuando la persona quiere un humano. */
    public const HUMANO = 'humano';

    // ═════════════════════════════════════════════════════════════════════

    /** ¿Hay proveedor configurado? Sin esto no se intenta nada. */
    public static function disponible(): bool
    {
        return self::clave() !== '';
    }

    /**
     * ¿A qué opción del menú se parece esta frase?
     *
     * @param  array $opciones  Las MISMAS que muestra el menú: la lista manda,
     *                          para que el modelo no pueda inventarse una acción
     *                          que el bot no sabe ejecutar.
     * @return string|null      id de la opción, self::HUMANO, o null si no se
     *                          pudo decidir (sin clave, sin cuota, o el modelo
     *                          respondió algo que no está en la lista).
     */
    public static function interpretar(string $texto, array $opciones): ?string
    {
        $texto = trim($texto);

        // Un número o una palabra suelta ya los resuelve el propio menú; gastar
        // una llamada aquí es tirar cuota que hace falta para las frases largas.
        if (mb_strlen($texto) < self::MINIMO_CARACTERES) return null;
        if (preg_match('/^\d{1,2}$/', $texto)) return null;
        if (! self::disponible()) return null;

        $ids = array_values(array_filter(array_map(
            fn ($o) => isset($o['id']) ? (string) $o['id'] : null,
            $opciones
        )));
        if (! $ids) return null;

        $respuesta = self::preguntar(self::prompt($texto, $opciones, $ids));
        if ($respuesta === null) return null;

        $respuesta = strtolower(trim($respuesta));
        $respuesta = preg_replace('/[^a-z_]/', '', $respuesta) ?? '';

        if ($respuesta === self::HUMANO) return self::HUMANO;
        if (in_array($respuesta, $ids, true)) return $respuesta;

        // Cualquier otra cosa —incluida «ninguna»— se trata como «no sé». Se
        // prefiere devolver el control al bot antes que forzar una opción a
        // medias: meter a alguien en el flujo equivocado cuesta más que
        // preguntarle de nuevo.
        return null;
    }

    /**
     * Saca de una frase TODO lo que ya dijo: qué quiere y con qué datos.
     *
     * Nace de un caso real. A la nota de voz «El UPS de Angamos está haciendo un
     * ruido raro» el bot contestaba «Vamos a registrar la incidencia. ¿En qué
     * sede es?» —y luego «¿qué sistema?»— cuando la persona ya había dicho las
     * dos cosas. Preguntar lo que acaban de contarte es la forma más rápida de
     * que alguien abandone un chatbot.
     *
     * VA EN UNA SOLA LLAMADA. Preguntar acción, sede, sistema y falla por
     * separado serían cuatro peticiones para un mismo mensaje: cuadruplica la
     * espera y se come la cuota de 15/min en cuatro mensajes.
     *
     * Se devuelven NOMBRES, no identificadores: quien llama los empareja contra
     * su catálogo con las mismas reglas que usa para lo tecleado, así el modelo
     * no puede colar una sede que no existe.
     *
     * @param  array $catalogos  ['sedes'=>[…], 'sistemas'=>[…], 'fallas'=>[…]]
     *                           con las etiquetas reales de la empresa.
     * @return array{accion:?string,sede:?string,sistema:?string,falla:?string}
     */
    public static function analizar(string $texto, array $opciones, array $catalogos): array
    {
        $vacio = ['accion' => null, 'sede' => null, 'sistema' => null, 'falla' => null];

        $texto = trim($texto);
        if (mb_strlen($texto) < self::MINIMO_CARACTERES) return $vacio;
        if (preg_match('/^\d{1,2}$/', $texto)) return $vacio;
        if (! self::disponible()) return $vacio;

        $acciones = '';
        $ids = [];
        foreach ($opciones as $o) {
            if (! isset($o['id'])) continue;
            $ids[] = (string) $o['id'];
            $acciones .= '- ' . $o['id'] . ': ' . ($o['etiqueta'] ?? '') . "\n";
        }
        if (! $ids) return $vacio;

        $lista = function (string $clave) use ($catalogos): string {
            $v = array_slice($catalogos[$clave] ?? [], 0, 30);
            return $v ? implode(' | ', $v) : '(sin catálogo)';
        };

        $prompt = "Analiza el mensaje de un cliente de una empresa de mantenimiento técnico.\n\n"
            . "ACCIONES posibles:\n" . $acciones
            . '- ' . self::HUMANO . ": quiere hablar con una persona o está molesto.\n"
            . "- ninguna: saludo o algo sin relación.\n\n"
            . "SEDES: "     . $lista('sedes') . "\n"
            . "SISTEMAS: "  . $lista('sistemas') . "\n"
            . "FALLAS: "    . $lista('fallas') . "\n\n"
            . "Responde SOLO un JSON con estas claves, usando null cuando el mensaje no lo diga:\n"
            . '{"accion":"...","sede":"...","sistema":"...","falla":"..."}' . "\n"
            . "Copia los valores TAL CUAL aparecen en las listas. No inventes ninguno.\n\n"
            . "Mensaje: " . mb_substr($texto, 0, 400);

        $r = self::preguntar($prompt, 160);
        if ($r === null) return $vacio;

        // El modelo suele envolver el JSON en ```json … ```
        if (preg_match('/\{.*\}/s', $r, $m)) $r = $m[0];
        $d = json_decode($r, true);
        if (! is_array($d)) return $vacio;

        $limpia = function ($v): ?string {
            $v = is_string($v) ? trim($v) : '';
            return ($v === '' || strtolower($v) === 'null' || strtolower($v) === 'ninguna') ? null : $v;
        };

        $accion = $limpia($d['accion'] ?? null);
        if ($accion !== null) {
            $accion = strtolower($accion);
            if ($accion !== self::HUMANO && ! in_array($accion, $ids, true)) $accion = null;
        }

        return [
            'accion'  => $accion,
            'sede'    => $limpia($d['sede'] ?? null),
            'sistema' => $limpia($d['sistema'] ?? null),
            'falla'   => $limpia($d['falla'] ?? null),
        ];
    }

    /**
     * ¿Cuál de estas opciones describe lo que escribió?
     *
     * Es el mismo problema que {@see interpretar()} pero DENTRO del flujo, donde
     * la pregunta ya está hecha y solo falta emparejar. Nace de un caso real:
     * a «no tiene imagen» el bot respondía «No me quedó claro el tipo de falla»
     * teniendo delante la opción «Sin señal o sin imagen». Comparar textos no
     * bastaba porque ninguna cadena contiene a la otra.
     *
     * Aquí NO se ofrece escalar: la persona está a mitad de un ticket y sacarla
     * del flujo por una palabra rara le haría perder lo que ya llevaba
     * respondido. Si no se acierta, el paso repite su pregunta como siempre.
     *
     * @param  array  $opciones  Cada una con 'id' y 'etiqueta'.
     * @param  string $que       Qué se está eligiendo («el tipo de falla»), para
     *                           que el modelo sepa de qué va la lista.
     * @return string|null       id de la opción elegida, o null.
     */
    public static function elegirDeLista(string $texto, array $opciones, string $que): ?string
    {
        $texto = trim($texto);
        if (mb_strlen($texto) < self::MINIMO_CARACTERES) return null;
        if (preg_match('/^\d{1,2}$/', $texto)) return null;
        if (! self::disponible() || ! $opciones) return null;

        $lista = '';
        $ids   = [];
        foreach ($opciones as $o) {
            if (! isset($o['id'])) continue;
            $ids[] = (string) $o['id'];
            $lista .= '- ' . $o['id'] . ': ' . ($o['etiqueta'] ?? '') . "\n";
        }
        if (! $ids) return null;

        $prompt = "El cliente respondió a la pregunta sobre {$que}.\n"
                . "Elige la opción de la lista que mejor describe su respuesta.\n"
                . "Responde SOLO con el identificador, o con «ninguna» si no encaja con claridad.\n\n"
                . $lista . "\nRespuesta del cliente: " . mb_substr($texto, 0, 300);

        $r = self::preguntar($prompt);
        if ($r === null) return null;

        $r = trim(strtolower($r));
        if (preg_match('/([a-z0-9_]+)/', $r, $m)) $r = $m[1];

        return in_array($r, $ids, true) ? $r : null;
    }

    // ═════════════════════════════════════════════════════════════════════

    private static function prompt(string $texto, array $opciones, array $ids): string
    {
        $lista = '';
        foreach ($opciones as $o) {
            if (! isset($o['id'])) continue;
            $lista .= '- ' . $o['id'] . ': ' . ($o['etiqueta'] ?? $o['id']) . "\n";
        }

        return "Clasifica el mensaje de un cliente de una empresa de mantenimiento técnico.\n"
             . "Responde SOLO con uno de estos identificadores, sin explicar nada:\n"
             . $lista
             . '- ' . self::HUMANO . ": quiere hablar con una persona, está molesto, o pide algo que ninguna opción anterior resuelve.\n"
             . "- ninguna: es un saludo, un agradecimiento o algo sin relación.\n\n"
             . "Mensaje: " . mb_substr($texto, 0, 400);
    }

    /**
     * Una llamada, sin reintentos.
     *
     * No se reintenta a propósito: quien escribió está mirando la pantalla, y
     * un segundo intento tras un tiempo agotado convierte una espera de 6 s en
     * una de 12 —con Evolution reenviando el webhook por el camino—.
     */
    private static function preguntar(string $prompt, ?int $maxTokens = null): ?string
    {
        $modelo = (string) env('GEMINI_MODEL', 'gemini-3.1-flash-lite');

        try {
            $r = Http::timeout(self::TIMEOUT)->post(
                'https://generativelanguage.googleapis.com/v1beta/models/'
                    . rawurlencode($modelo) . ':generateContent?key=' . self::clave(),
                [
                    'contents' => [['parts' => [['text' => $prompt]]]],
                    // temperatura 0: es una clasificación, no una redacción; se
                    // quiere la MISMA respuesta para el mismo mensaje.
                    'generationConfig' => ['maxOutputTokens' => $maxTokens ?: self::MAX_TOKENS, 'temperature' => 0],
                ]
            );
        } catch (\Throwable $e) {
            // Ni la clave ni la URL entran en el log.
            Log::info('Innomax Intencion: no se pudo consultar el modelo (' . get_class($e) . ').');
            return null;
        }

        if ($r->status() === 429) {
            Log::info('Innomax Intencion: cuota del modelo agotada; se sigue sin clasificar.');
            return null;
        }
        if (! $r->successful()) return null;

        $texto = $r->json('candidates.0.content.parts.0.text');
        return is_string($texto) && trim($texto) !== '' ? $texto : null;
    }

    private static function clave(): string
    {
        $k = trim((string) env('GEMINI_API_KEY'));
        return $k !== '' ? $k : trim((string) env('GEMINI_API_KEY_FALLBACK'));
    }
}
