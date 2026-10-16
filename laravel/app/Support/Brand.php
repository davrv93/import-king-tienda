<?php
namespace App\Support;

/**
 * Brand — paleta derivada del color de marca de la empresa.
 *
 * Gemelo en PHP de frontend/src/core/branding.js. Existen los dos porque la
 * misma marca se pinta en tres sitios que no comparten runtime: la pantalla
 * (React), el CORREO (HTML armado en el servidor, donde no hay CSS moderno ni
 * variables) y las exportaciones. Si el criterio viviera solo en el frontend,
 * el correo seguiría saliendo con el verde de fábrica.
 *
 * El problema real que resuelve: el color lo elige el cliente en Configuración
 * y puede ser CUALQUIERA —Botica Lima lo tiene en blanco puro—. Pintar la
 * cabecera con el color y el texto siempre en blanco deja un correo ilegible.
 * Así que el color no se usa crudo: se deriva un texto que sí contraste,
 * siguiendo el criterio WCAG.
 *
 * Cualquier cambio acá debe reflejarse en branding.js, y al revés.
 */
class Brand
{
    /** Color por defecto del sistema. */
    public const DEFAULT_ACCENT = '#067a6f';

    /** Contraste mínimo legible que exige la norma para texto normal. */
    private const MINIMO_LEGIBLE = 4.5;

    private const BLANCO = [255, 255, 255];
    private const TINTA  = [15, 23, 42];   // el --text del sistema, #0f172a
    private const NEGRO  = [0, 0, 0];

    /** '#abc', '#aabbcc' o 'aabbcc' → [r,g,b]; null si no es un hex válido. */
    public static function parseHex(?string $hex): ?array
    {
        if ($hex === null) return null;
        $s = ltrim(trim($hex), '#');
        if (! preg_match('/^[0-9a-fA-F]+$/', $s)) return null;
        if (strlen($s) === 3) {
            $s = $s[0] . $s[0] . $s[1] . $s[1] . $s[2] . $s[2];
        } elseif (strlen($s) !== 6) {
            return null;
        }
        return [hexdec(substr($s, 0, 2)), hexdec(substr($s, 2, 2)), hexdec(substr($s, 4, 2))];
    }

    /** Luminancia relativa WCAG, de 0 (negro) a 1 (blanco). */
    public static function luminance(array $rgb): float
    {
        $canal = function ($v) {
            $c = $v / 255;
            return $c <= 0.03928 ? $c / 12.92 : pow(($c + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * $canal($rgb[0]) + 0.7152 * $canal($rgb[1]) + 0.0722 * $canal($rgb[2]);
    }

    /** Contraste WCAG entre dos colores (1 a 21). */
    public static function contrast(array $a, array $b): float
    {
        $la = self::luminance($a);
        $lb = self::luminance($b);
        return (max($la, $lb) + 0.05) / (min($la, $lb) + 0.05);
    }

    private static function toHex(array $rgb): string
    {
        return sprintf('#%02x%02x%02x',
            (int) round(max(0, min(255, $rgb[0]))),
            (int) round(max(0, min(255, $rgb[1]))),
            (int) round(max(0, min(255, $rgb[2]))));
    }

    private static function mezclar(array $a, array $b, float $f): array
    {
        return [
            $a[0] + ($b[0] - $a[0]) * $f,
            $a[1] + ($b[1] - $a[1]) * $f,
            $a[2] + ($b[2] - $a[2]) * $f,
        ];
    }

    /**
     * Paleta lista para pintar.
     *
     * @return array{accent:string,accentDeep:string,onAccent:string,ink:string,needsEdge:bool,isDefault:bool}
     */
    public static function theme(?string $accent): array
    {
        $rgb = self::parseHex($accent);
        $usable = $rgb ?: self::parseHex(self::DEFAULT_ACCENT);
        $lum = self::luminance($usable);

        // Texto encima del color. Se prueban los dos colores de la casa y se
        // toma el que más contraste dé; con un gris medio ninguno llega al
        // mínimo (la tinta se queda en 4.46), y ahí se escala al extremo puro.
        $conBlanco = self::contrast($usable, self::BLANCO);
        $conTinta  = self::contrast($usable, self::TINTA);
        if (max($conBlanco, $conTinta) >= self::MINIMO_LEGIBLE) {
            $onAccent = $conBlanco >= $conTinta ? '#ffffff' : self::toHex(self::TINTA);
        } else {
            $onAccent = $conBlanco >= self::contrast($usable, self::NEGRO) ? '#ffffff' : '#000000';
        }

        // Segundo tono del degradado.
        $deep = $lum > 0.5
            ? self::mezclar($usable, self::TINTA, 0.14)
            : self::mezclar($usable, self::BLANCO, 0.16);

        // El color de marca escribiendo sobre papel blanco: se oscurece hasta
        // leerse, conservando el tono.
        $ink = $usable;
        for ($paso = 0; $paso < 20 && self::contrast($ink, self::BLANCO) < self::MINIMO_LEGIBLE; $paso++) {
            $ink = self::mezclar($ink, self::NEGRO, 0.12);
        }
        if (self::contrast($ink, self::BLANCO) < self::MINIMO_LEGIBLE) $ink = self::TINTA;

        return [
            'accent'     => self::toHex($usable),
            'accentDeep' => self::toHex($deep),
            'onAccent'   => $onAccent,
            'ink'        => self::toHex($ink),
            'soft'       => self::toHex(self::mezclar($usable, self::BLANCO, 0.92)),
            'needsEdge'  => $lum > 0.82,
            'isDefault'  => $rgb === null,
        ];
    }

    /**
     * Logo listo para incrustar en un correo o una exportación.
     *
     * Devuelve el data-URI tal cual si es utilizable, o null. En correo NO se
     * puede enlazar a una URL del sistema: el cliente de correo la bloquearía
     * o pediría sesión. Se descarta lo que no sea una imagen embebida y lo
     * demasiado pesado, porque un logo enorme hace rebotar el correo.
     */
    public static function logoDataUri($logo): ?string
    {
        $s = trim((string) ($logo ?? ''));
        if ($s === '') return null;
        if (! preg_match('#^data:image/(png|jpe?g|gif|webp);base64,#i', $s)) return null;
        if (strlen($s) > 600000) return null;   // ~450 KB de imagen
        return $s;
    }
}
