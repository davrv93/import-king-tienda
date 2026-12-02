<?php

namespace App\Domain\Inventario;

/**
 * Dinero en céntimos enteros. Las cifras de los lotes se suman y multiplican
 * aquí, nunca en float: un float acumula error al sumar cientos de ventas y el
 * cuadre de un lote tiene que dar exacto. Postgres entrega los `numeric` como
 * cadena ("88.00", "12.5000"), así que se parsean como texto.
 */
final class Dinero
{
    /** Céntimos a partir de un numeric de Postgres, int, float o null (redondeo half-up a 2 decimales). */
    public static function c($valor): int
    {
        if ($valor === null || $valor === '') {
            return 0;
        }
        $s = is_string($valor) ? trim($valor) : number_format((float) $valor, 4, '.', '');
        $neg = str_starts_with($s, '-');
        if ($neg) {
            $s = substr($s, 1);
        }
        [$ent, $dec] = array_pad(explode('.', $s, 2), 2, '');
        $dec = substr(str_pad(preg_replace('/\D/', '', $dec), 4, '0'), 0, 4);
        $diezMil = ((int) preg_replace('/\D/', '', $ent ?: '0')) * 10000 + (int) $dec;
        $centimos = intdiv($diezMil + 50, 100);

        return $neg ? -$centimos : $centimos;
    }

    /** Cantidad entera a partir de un numeric ("10.000" → 10). */
    public static function q($valor): int
    {
        return (int) round((float) ($valor ?? 0));
    }

    /** Soles para JSON (2 decimales). Solo para presentar: los cálculos ya se hicieron en céntimos. */
    public static function s(int $centimos): float
    {
        return round($centimos / 100, 2);
    }

    /** Texto con 2 decimales exactos, para escribir en columnas numeric. */
    public static function txt(int $centimos): string
    {
        $neg = $centimos < 0;
        $a = abs($centimos);

        return ($neg ? '-' : '') . intdiv($a, 100) . '.' . str_pad((string) ($a % 100), 2, '0', STR_PAD_LEFT);
    }

    /** Porcentaje con 2 decimales; null si el denominador es cero (no hay base para comparar). */
    public static function pct(int $num, int $den): ?float
    {
        if ($den === 0) {
            return null;
        }

        return round($num * 100 / $den, 2);
    }
}
