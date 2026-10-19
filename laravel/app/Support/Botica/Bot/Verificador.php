<?php

namespace App\Support\Botica\Bot;

/**
 * Verificador de marca y de cifras. Pasa por TODO texto que sale, venga de una
 * plantilla o del modelo de lenguaje (modelo de venta §9 y §10).
 *
 * Reglas duras (violación → el texto no sale):
 *   - nunca «pago confirmado» ni equivalentes;
 *   - todo «S/ x», «US$ x», porcentaje, fecha, hora, cuenta, CCI o celular debe
 *     venir del catálogo, de la configuración o ser eco de lo que escribió el
 *     cliente;
 *   - sin voseo (tú, nunca vos);
 *   - nada de números de unidades inventados.
 * Regla blanda (se corrige sola): «mi king» al menos una vez por turno.
 */
final class Verificador
{
    /** Cifras de consejo del modelo (§8) que no son de ningún producto ni cuenta. */
    public const CONSTANTES = [1, 20, 25];

    private const MESES = 'enero|febrero|marzo|abril|mayo|junio|julio|agosto|setiembre|septiembre|octubre|noviembre|diciembre';

    /**
     * Prepara lo que está permitido decir en este turno.
     *
     * @param array $extra  textos o números adicionales permitidos (hechos del turno)
     */
    public static function permitido(int $cid, array $cfg, string $textoCliente, array $extra = []): array
    {
        $partes = [$textoCliente];
        array_walk_recursive($cfg, function ($v) use (&$partes) {
            if (is_scalar($v) && $v !== '' && $v !== false && $v !== true) $partes[] = (string) $v;
        });
        foreach ($extra as $e) $partes[] = (string) $e;
        $cifras = array_merge(Catalogo::cifras($cid), self::CONSTANTES);
        foreach ($partes as $p) {
            if (preg_match_all('/\d+(?:[.,]\d+)?/', $p, $m)) foreach ($m[0] as $x) $cifras[] = (float) str_replace(',', '.', $x);
        }
        $corpus = Texto::norm(implode(' ', $partes));
        return [
            'cifras' => array_values(array_unique(array_map(fn ($x) => round((float) $x, 2), $cifras))),
            'corpus' => $corpus,
            'digitos' => preg_replace('/\D/', '', implode(' ', $partes)),
            'digitos_raw' => $partes,
        ];
    }

    /** @return string[] violaciones; vacío = ok */
    public static function verificar(string $texto, array $perm, array $opc = []): array
    {
        $v = [];
        $n = Texto::norm($texto);

        // ── 1. «pago confirmado» y parientes ─────────────────────────────
        if (preg_match('/pago\s+(ya\s+)?(esta\s+|fue\s+|ha\s+sido\s+|queda\s+)?(confirmad|aprobad|validad|acreditad)|ya\s+(esta|queda)\s+confirmad|confirmamos\s+tu\s+pago|tu\s+pago\s+(esta|fue|ya)\s+(ok|listo|confirm|aprob|valid)|hemos\s+confirmado|pago\s+exitoso/u', $n)) {
            $v[] = 'pago_confirmado: el bot nunca confirma un pago';
        }

        // ── 2. voseo ─────────────────────────────────────────────────────
        if (preg_match('/\b(tenes|queres|podes|sos|decime|fijate|vos)\b/u', $n)) {
            $v[] = 'voseo: se habla de tú';
        }

        // ── 3. cifras ────────────────────────────────────────────────────
        $ok = fn (float $x) => in_array(round($x, 2), $perm['cifras'], true);
        $num = fn (string $s) => (float) str_replace(',', '.', preg_replace('/[^\d.,]/', '', $s));

        if (preg_match_all('/s\/\.?\s?(\d+(?:[.,]\d+)?)/u', $n, $m)) {
            foreach ($m[1] as $x) if (! $ok($num($x))) $v[] = "monto_no_verificado: S/ {$x}";
        }
        if (preg_match_all('/us\s?\$\s?(\d+(?:[.,]\d+)?)/u', $n, $m)) {
            foreach ($m[1] as $x) if (! $ok($num($x))) $v[] = "monto_no_verificado: US\$ {$x}";
        }
        if (preg_match_all('/(\d+(?:[.,]\d+)?)\s?%/u', $n, $m)) {
            foreach ($m[1] as $x) if (! $ok($num($x))) $v[] = "porcentaje_no_verificado: {$x}%";
        }
        // unidades: «12 unidades», «3 und»
        if (preg_match_all('/(?<![\d.,])(\d{1,4})\s?(?:unidades|unidad|und)\b/u', $n, $m)) {
            foreach ($m[1] as $x) if (! $ok((float) $x)) $v[] = "unidades_no_verificadas: {$x}";
        }
        // fechas y horas: deben estar tal cual en la configuración o en lo que escribió el cliente
        $patrones = ['/\b\d{1,2}\s+de\s+(?:' . self::MESES . ')\b/u', '/\b\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?\b(?!\d)/u', '/\b\d{1,2}:\d{2}\b/u'];
        foreach ($patrones as $re) {
            if (preg_match_all($re, $n, $m)) {
                foreach ($m[0] as $f) {
                    if (preg_match('/^\d{1,2}-\d{3,}$/', $f)) continue;           // pedazo de un código OV01-000045
                    if (! str_contains($perm['corpus'], $f)) $v[] = "fecha_no_verificada: {$f}";
                }
            }
        }
        // cuentas, CCI, celulares: secuencias largas de dígitos
        if (preg_match_all('/\d[\d\-\s]{6,}\d/u', $texto, $m)) {
            foreach ($m[0] as $seq) {
                $d = preg_replace('/\D/', '', $seq);
                if (strlen($d) >= 8 && ! str_contains($perm['digitos'], $d)) $v[] = 'numero_no_verificado: ' . substr($d, 0, 3) . '…';
            }
        }

        // ── 4. forma del chat (solo texto de modelo) ─────────────────────
        if (! empty($opc['chat'])) {
            $lineas = array_filter(array_map('trim', explode("\n", $texto)));
            if (count($lineas) > 4 || mb_strlen($texto) > 420) $v[] = 'largo: el chat va en 1 a 3 líneas';
            if (preg_match('/\p{Cyrillic}|\p{Han}|\p{Arabic}/u', $texto)) $v[] = 'idioma: solo español';
        }
        return array_values(array_unique($v));
    }

    public static function tieneMiKing(string $t): bool
    {
        return (bool) preg_match('/mi\s+king/iu', $t);
    }

    /** Un solo «mi king» por mensaje: quita los repetidos (conserva el primero). */
    public static function unSoloVocativo(string $t): string
    {
        $i = 0;
        return preg_replace_callback('/,?\s*\bmi\s+king\b[,!]?/iu', function ($m) use (&$i) {
            return ++$i === 1 ? $m[0] : '';
        }, $t);
    }
}
