<?php

namespace App\Support\Botica\Bot;

/**
 * Enmascarado de datos personales para el aprendizaje del bot (Bot\Aprendizaje). TODO texto que sale hacia Gemini y TODO texto
 * que se guarda en `bot_aprendizaje` pasa por aquí antes. Nunca sale una imagen: este módulo solo trabaja con texto.
 *
 * Qué reemplaza (en este orden):
 *   - celulares, LID y JID de WhatsApp (…@lid, …@s.whatsapp.net)  → CLIENTE_1, CLIENTE_2… (el mismo número = la misma etiqueta)
 *   - correos                                                        → [correo]
 *   - @usuarios                                                      → [usuario]
 *   - URLs que no son de la tienda                                   → [enlace] (las de la tienda → [enlace de la tienda])
 *   - nombre del perfil de WhatsApp y «me llamo X», «mi nombre es X» → [nombre]
 *   - RUC (11 dígitos), DNI (8 dígitos)                              → [RUC], [DNI]
 *   - cualquier otra secuencia de 6 dígitos o más (cuentas, CCI, operaciones, aunque lleven espacios o guiones) → [NUM]
 *
 * Límite honesto: un nombre propio escrito en medio de una frase sin presentarse («Juan Pérez quiere 3») no se puede detectar
 * con reglas. Por eso la pantalla muestra cada caso al dueño antes de aprobarlo y solo se exportan frases aprobadas.
 */
final class Enmascarar
{
    /** Palabras que pueden ser parte de un nombre de perfil pero no identifican a nadie. */
    private const NO_NOMBRE = ['rey', 'king', 'mi', 'de', 'del', 'la', 'el', 'los', 'las', 'por', 'con', 'sin', 'the', 'and', 'ing', 'lima', 'peru'];

    /**
     * @param array{nombre?:?string,tienda_url?:?string,numero?:?string} $ctx
     * @param array<string,int> $mapa  número normalizado → n de CLIENTE_n; se comparte entre los mensajes de un mismo caso
     */
    public static function texto(string $t, array $ctx = [], array &$mapa = []): string
    {
        $t = trim($t);
        if ($t === '') return '';
        $t = mb_substr($t, 0, 1500);

        $etiqueta = function (string $digitos) use (&$mapa): string {
            $d = self::cola($digitos);
            if (! isset($mapa[$d])) $mapa[$d] = count($mapa) + 1;
            return 'CLIENTE_' . $mapa[$d];
        };
        // Su propio número del cliente siempre es CLIENTE_1.
        if (! empty($ctx['numero'])) $etiqueta(preg_replace('/\D/', '', (string) $ctx['numero']));

        // 1. JID y LID de WhatsApp.
        $t = preg_replace_callback('/\+?\d{6,}@(?:lid|s\.whatsapp\.net|c\.us|g\.us)/i', fn ($m) => $etiqueta(preg_replace('/\D/', '', $m[0])), $t);
        // 2. Correos y @usuarios.
        $t = preg_replace('/[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}/', '[correo]', $t);
        $t = preg_replace('/(?<![\w.@])@[A-Za-z0-9_.]{3,}/', '[usuario]', $t);
        // 3. URLs.
        $host = self::hostDe((string) ($ctx['tienda_url'] ?? ''));
        $t = preg_replace_callback('~(?:https?://|www\.)[^\s<>"\']+~i', function ($m) use ($host) {
            $h = self::hostDe($m[0]);
            return ($host !== '' && $h !== '' && ($h === $host || str_ends_with($h, '.' . $host))) ? '[enlace de la tienda]' : '[enlace]';
        }, $t);
        // 4. Nombre del perfil y presentaciones.
        $t = self::nombres($t, (string) ($ctx['nombre'] ?? ''));
        // 5. Números largos, con o sin separadores (espacio o guion). Un '+' pegado también se va.
        $t = preg_replace_callback('/(?<![\d])\+?\d(?:[ \-.]?\d){6,}(?!\d)/', function ($m) use ($etiqueta) {
            $d = preg_replace('/\D/', '', $m[0]);
            $n = strlen($d);
            if ($n >= 16) return '[NUM]';                                          // CCI y cuentas largas
            if ($n >= 12) return $etiqueta($d);                                    // LID o número con país
            if ($n === 11 && str_starts_with($d, '51')) return $etiqueta($d);       // 51 + celular
            if ($n === 9 && $d[0] === '9') return $etiqueta($d);                   // celular peruano
            if ($n === 11 && preg_match('/^(10|15|16|17|20)/', $d)) return '[RUC]';
            if ($n === 8) return '[DNI]';
            return '[NUM]';
        }, $t);
        // Una cadena con puntos o comas solo se toma como número largo si trae 8 dígitos o más seguidos por esos signos
        // («986.128.509»); «1,500» o «780.50» son precios y se quedan.
        $t = preg_replace_callback('/(?<!\d)\d{2,3}(?:[.,]\d{3}){2,}(?!\d)/', function ($m) use ($etiqueta) {
            $d = preg_replace('/\D/', '', $m[0]);
            return strlen($d) === 9 && $d[0] === '9' ? $etiqueta($d) : (strlen($d) === 8 ? '[DNI]' : '[NUM]');
        }, $t);
        // 6. Lo que quede de 6 dígitos seguidos.
        $t = preg_replace('/(?<!\d)\d{6,}(?!\d)/', '[NUM]', $t);
        // Red de seguridad: ninguna secuencia de 6 o más dígitos, aunque venga partida por espacios o guiones.
        $t = preg_replace('/(?<![\d])\d(?:[ \-]?\d){5,}(?!\d)/', '[NUM]', $t);

        return trim(preg_replace('/[ \t]+/u', ' ', $t));
    }

    /** ¿El texto está limpio? (ninguna secuencia de 6+ dígitos, correo, URL, JID, @usuario ni etiqueta de cliente). */
    public static function limpio(string $t): bool
    {
        if (preg_match('/\d(?:[ \-.]?\d){5,}/', $t)) return false;
        if (preg_match('/@|https?:|www\.|CLIENTE_\d|\[(?:nombre|correo|usuario|enlace|DNI|RUC|NUM)\b/i', $t)) return false;
        return true;
    }

    /** Los 3 últimos dígitos: «…398». Nunca más. */
    public static function fin(string $numero): string
    {
        $d = preg_replace('/\D/', '', $numero);
        return $d === '' ? '' : '…' . substr($d, -3);
    }

    /** Huella con sal de un cliente, solo para contar clientes distintos sin guardar su número. */
    public static function huella(int $cid, string $numero): string
    {
        $d = self::cola(preg_replace('/\D/', '', $numero));
        return substr(hash_hmac('sha256', $cid . ':' . $d, (string) config('app.key')), 0, 12);
    }

    /** Los últimos 9 dígitos (un celular con y sin 51 es el mismo cliente); un LID entero. */
    private static function cola(string $d): string
    {
        return strlen($d) === 11 && str_starts_with($d, '51') ? substr($d, 2) : $d;
    }

    private static function hostDe(string $url): string
    {
        $h = parse_url(preg_match('~^[a-z]+://~i', $url) ? $url : 'https://' . $url, PHP_URL_HOST);
        return is_string($h) ? strtolower(preg_replace('/^www\./', '', $h)) : '';
    }

    private static function nombres(string $t, string $perfil): string
    {
        // «me llamo Juan Pérez», «mi nombre es Ana», «le habla Pedro» → [nombre]
        $t = preg_replace('/\b(me llamo|mi nombre es|mi nombre completo es|le habla|habla)\s+(?:de\s+)?\p{L}+(?:\s+\p{L}+){0,2}/iu', '$1 [nombre]', $t);
        // «soy Pedro» solo si va con mayúscula y no es un oficio o una condición.
        $t = preg_replace('/\bsoy\s+(?!De\b|Nuevo|Nueva|Cliente|Revend|Mayorist|Yo\b|El\b|La\b|Un\b|Una\b)[A-ZÁÉÍÓÚÑ][a-záéíóúñ]{2,}(?:\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]{2,}){0,2}/u', 'soy [nombre]', $t);
        // El nombre del perfil de WhatsApp, entero y por palabras.
        $perfil = trim($perfil);
        if ($perfil !== '') {
            $palabras = array_filter(preg_split('/[\s,.;:|\/]+/u', $perfil) ?: [], fn ($w) => mb_strlen($w) >= 3
                && ! in_array(mb_strtolower($w), self::NO_NOMBRE, true) && preg_match('/^\p{L}[\p{L}\'\-]*$/u', $w));
            usort($palabras, fn ($a, $b) => mb_strlen($b) <=> mb_strlen($a));
            foreach ($palabras as $w) {
                $t = preg_replace('/(?<![\p{L}\p{N}])' . preg_quote($w, '/') . '(?![\p{L}\p{N}])/iu', '[nombre]', $t);
            }
        }
        return preg_replace('/(\[nombre\]\s*){2,}/u', '[nombre] ', $t);
    }
}
