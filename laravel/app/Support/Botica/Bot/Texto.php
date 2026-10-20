<?php

namespace App\Support\Botica\Bot;

/**
 * Utilidades de texto del bot: normalizar, comparar con tolerancia a errores
 * de escritura y sacar números. Sin estado ni acceso a base.
 */
final class Texto
{
    /** minúsculas, sin tildes, sin signos: «¿Tienes Khamrah?» → «tienes khamrah». */
    public static function norm(string $t): string
    {
        $t = mb_strtolower($t, 'UTF-8');
        $t = strtr($t, [
            'á' => 'a', 'à' => 'a', 'ä' => 'a', 'â' => 'a', 'é' => 'e', 'è' => 'e', 'ë' => 'e', 'ê' => 'e',
            'í' => 'i', 'ì' => 'i', 'ï' => 'i', 'î' => 'i', 'ó' => 'o', 'ò' => 'o', 'ö' => 'o', 'ô' => 'o',
            'ú' => 'u', 'ù' => 'u', 'ü' => 'u', 'û' => 'u', 'ñ' => 'n',
        ]);
        $t = preg_replace('/[^a-z0-9%\/$\s:\-\.,]/u', ' ', $t);
        $t = preg_replace('/(?<![a-z0-9])[\-\.,:](?![a-z0-9])/u', ' ', $t);
        return trim(preg_replace('/\s+/u', ' ', $t));
    }

    /** Como norm() pero solo letras y números (para comparar palabras). */
    public static function palabras(string $t): array
    {
        $n = preg_replace('/[^a-z0-9\s]/u', ' ', self::norm($t));
        return array_values(array_filter(preg_split('/\s+/u', trim($n)), fn ($x) => $x !== ''));
    }

    /**
     * Clave fonética gruesa para comparar nombres mal escritos:
     * «khamra» = «khamrah», «cobra» = «kobra», «mandaryn» = «mandarin».
     */
    public static function fon(string $palabra): string
    {
        $p = self::norm($palabra);
        $p = preg_replace('/[^a-z0-9]/', '', $p);
        $p = strtr($p, ['ph' => 'f', 'qu' => 'k', 'ck' => 'k', 'll' => 'i']);
        $p = strtr($p, ['c' => 'k', 'q' => 'k', 'z' => 's', 'v' => 'b', 'y' => 'i', 'w' => 'u', 'h' => '']);
        return preg_replace('/(.)\1+/', '$1', $p);
    }

    /** Parecido 0..1 entre dos claves (1 - distancia de Levenshtein / largo mayor). */
    public static function parecido(string $a, string $b): float
    {
        if ($a === '' || $b === '') return 0.0;
        if ($a === $b) return 1.0;
        $m = max(strlen($a), strlen($b));
        return 1 - levenshtein($a, $b) / $m;
    }

    /** Primer entero (1..9999) que no sea parte de un DNI/teléfono ni de un monto. */
    public static function cantidad(string $t): ?int
    {
        $n = self::norm($t);
        $n = preg_replace('/\b(s\/|us\$)\s?\d+([.,]\d+)?/', ' ', $n);
        if (preg_match_all('/(?<![\d\-])(\d{1,4})(?![\d\-])/', $n, $m)) {
            foreach ($m[1] as $x) if ((int) $x >= 1) return (int) $x;
        }
        return null;
    }

    /** Números escritos con letras que un cliente usa como cantidad («seis», «la docena», «un par»). */
    public const NUMEROS = [
        'un' => 1, 'uno' => 1, 'una' => 1, 'dos' => 2, 'tres' => 3, 'cuatro' => 4, 'cinco' => 5, 'seis' => 6, 'siete' => 7, 'ocho' => 8,
        'nueve' => 9, 'diez' => 10, 'once' => 11, 'doce' => 12, 'quince' => 15, 'veinte' => 20, 'treinta' => 30, 'cincuenta' => 50, 'cien' => 100,
        'docena' => 12, 'par' => 2,
    ];

    /**
     * Cantidad escrita como sea: «pnme 10», «llevo 3 porfa», «quiero seis», «media docena», «un par», «la docena».
     * Primero el entero (cantidad()), luego las palabras. Null si no hay nada que parezca una cantidad.
     */
    public static function cantidadTexto(string $t): ?int
    {
        $q = self::cantidad($t);
        if ($q !== null) return $q;
        $n = self::norm($t);
        if (preg_match('/\bmedia docena\b/', $n)) return 6;
        foreach (self::palabras($n) as $w) {
            if (isset(self::NUMEROS[$w]) && ! in_array($w, ['un', 'una'], true)) return self::NUMEROS[$w];
        }
        // «un perfume», «una unidad»: el artículo solo cuenta si va pegado a la unidad.
        if (preg_match('/\b(un|una)\s+(unidad|perfume|frasco|solo|solito|sola|nomas)\b/', $n)) return 1;
        return null;
    }

    /** ¿El texto contiene alguna de estas expresiones regulares (ya sobre texto normalizado)? */
    public static function tiene(string $normal, string $patron): bool
    {
        return (bool) preg_match('/' . $patron . '/u', $normal);
    }

    /** «S/ 88» o «S/ 88.50» (sin decimales si es entero). */
    public static function soles($monto): string
    {
        $f = (float) $monto;
        return 'S/ ' . (abs($f - round($f)) < 0.005 ? number_format($f, 0, '.', '') : number_format($f, 2, '.', ''));
    }
}
