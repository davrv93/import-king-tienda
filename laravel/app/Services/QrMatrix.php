<?php

namespace App\Services;

/**
 * Encoder QR minimalista (byte mode, ECC nivel M, versiones 1-10) para
 * dibujar un QR real en el PDF de comprobante (app/Services/SunatGreenletService.php).
 *
 * Puerto directo del encoder JS de app/frontend/src/core/shared.jsx (usado
 * para el QR del ticket impreso) — MISMO algoritmo en ambos lenguajes para
 * que el QR del PDF y el del ticket sean, byte a byte, el mismo dibujo.
 * El original JS está validado celda a celda contra la librería `qrcode` de
 * Python (80/80 combinaciones v1-10 × las 8 máscaras).
 */
class QrMatrix
{
    private const RS_M = [
        1 => [[26, 16]], 2 => [[44, 28]], 3 => [[70, 44]], 4 => [[50, 32], [50, 32]],
        5 => [[67, 43], [67, 43]], 6 => [[43, 27], [43, 27], [43, 27], [43, 27]],
        7 => [[49, 31], [49, 31], [49, 31], [49, 31]],
        8 => [[60, 38], [60, 38], [61, 39], [61, 39]],
        9 => [[58, 36], [58, 36], [58, 36], [59, 37], [59, 37]],
        10 => [[69, 43], [69, 43], [69, 43], [69, 43], [70, 44]],
    ];
    private const ALIGN = [
        1 => [], 2 => [6, 18], 3 => [6, 22], 4 => [6, 26], 5 => [6, 30], 6 => [6, 34],
        7 => [6, 22, 38], 8 => [6, 24, 42], 9 => [6, 26, 46], 10 => [6, 28, 50],
    ];

    private static array $gfExp = [];
    private static array $gfLog = [];

    private static function initGf(): void
    {
        if (self::$gfExp) return;
        $x = 1;
        for ($i = 0; $i < 255; $i++) {
            self::$gfExp[$i] = $x;
            self::$gfLog[$x] = $i;
            $x <<= 1;
            if ($x & 0x100) $x ^= 0x11d;
        }
        for ($i = 255; $i < 512; $i++) self::$gfExp[$i] = self::$gfExp[$i - 255];
    }

    private static function gmul(int $a, int $b): int
    {
        if (!$a || !$b) return 0;
        return self::$gfExp[self::$gfLog[$a] + self::$gfLog[$b]];
    }

    private static function rsGenPoly(int $degree): array
    {
        $poly = [1];
        for ($i = 0; $i < $degree; $i++) {
            $c = self::$gfExp[$i];
            $next = [];
            $len = count($poly);
            for ($j = 0; $j <= $len; $j++) {
                $next[$j] = ($poly[$j] ?? 0) ^ self::gmul($c, $poly[$j - 1] ?? 0);
            }
            $poly = $next;
        }
        return $poly;
    }

    private static function rsRemainder(array $data, int $degree): array
    {
        $gen = self::rsGenPoly($degree);
        $res = array_merge($data, array_fill(0, $degree, 0));
        $n = count($data);
        for ($i = 0; $i < $n; $i++) {
            $f = $res[$i];
            if (!$f) continue;
            $genLen = count($gen);
            for ($j = 1; $j < $genLen; $j++) $res[$i + $j] ^= self::gmul($gen[$j], $f);
        }
        return array_slice($res, $n);
    }

    /**
     * @return array{matrix: array<int,array<int,int>>, size: int}|null
     */
    public static function build(string $text): ?array
    {
        self::initGf();
        $bytes = array_values(unpack('C*', $text));

        $version = 0;
        foreach (self::RS_M as $v => $blocks) {
            $cap = array_sum(array_column($blocks, 1));
            $headerBits = 4 + ($v <= 9 ? 8 : 16);
            if ($headerBits + count($bytes) * 8 <= $cap * 8) { $version = $v; break; }
        }
        if (!$version) return null;

        $dataCap = array_sum(array_column(self::RS_M[$version], 1));
        $bits = [];
        $push = function (int $val, int $len) use (&$bits) {
            for ($i = $len - 1; $i >= 0; $i--) $bits[] = ($val >> $i) & 1;
        };
        $push(0b0100, 4);
        $push(count($bytes), $version <= 9 ? 8 : 16);
        foreach ($bytes as $b) $push($b, 8);
        for ($i = 0; $i < 4 && count($bits) < $dataCap * 8; $i++) $bits[] = 0;
        while (count($bits) % 8) $bits[] = 0;

        $dataCw = [];
        for ($i = 0; $i < count($bits); $i += 8) {
            $byte = 0;
            for ($j = 0; $j < 8; $j++) $byte = $byte * 2 + ($bits[$i + $j] ?? 0);
            $dataCw[] = $byte;
        }
        $pad = [0xEC, 0x11];
        for ($i = 0; count($dataCw) < $dataCap; $i++) $dataCw[] = $pad[$i % 2];

        $blocks = []; $eccs = []; $off = 0;
        foreach (self::RS_M[$version] as [$total, $dc]) {
            $d = array_slice($dataCw, $off, $dc); $off += $dc;
            $blocks[] = $d;
            $eccs[] = self::rsRemainder($d, $total - $dc);
        }
        $codewords = [];
        $maxD = max(array_map('count', $blocks));
        for ($i = 0; $i < $maxD; $i++) foreach ($blocks as $b) if ($i < count($b)) $codewords[] = $b[$i];
        $maxE = max(array_map('count', $eccs));
        for ($i = 0; $i < $maxE; $i++) foreach ($eccs as $e) if ($i < count($e)) $codewords[] = $e[$i];

        $size = 17 + 4 * $version;
        $M = array_fill(0, $size, array_fill(0, $size, null));
        $setF = function (int $r, int $c, $v) use (&$M, $size) {
            if ($r >= 0 && $r < $size && $c >= 0 && $c < $size) $M[$r][$c] = $v ? 1 : 0;
        };
        $finder = function (int $r0, int $c0) use (&$setF) {
            for ($r = -1; $r <= 7; $r++) for ($c = -1; $c <= 7; $c++) {
                $inR = $r >= 0 && $r <= 6; $inC = $c >= 0 && $c <= 6;
                if (!$inR || !$inC) { $setF($r0 + $r, $c0 + $c, 0); continue; }
                $on = ($r === 0 || $r === 6 || $c === 0 || $c === 6 || ($r >= 2 && $r <= 4 && $c >= 2 && $c <= 4));
                $setF($r0 + $r, $c0 + $c, $on);
            }
        };
        $finder(0, 0); $finder(0, $size - 7); $finder($size - 7, 0);

        for ($i = 8; $i < $size - 8; $i++) {
            if ($M[6][$i] === null) $M[6][$i] = $i % 2 === 0 ? 1 : 0;
            if ($M[$i][6] === null) $M[$i][6] = $i % 2 === 0 ? 1 : 0;
        }
        $ap = self::ALIGN[$version];
        foreach ($ap as $r) foreach ($ap as $c) {
            if (($r <= 8 && $c <= 8) || ($r <= 8 && $c >= $size - 9) || ($r >= $size - 9 && $c <= 8)) continue;
            for ($dr = -2; $dr <= 2; $dr++) for ($dc = -2; $dc <= 2; $dc++) {
                $setF($r + $dr, $c + $dc, max(abs($dr), abs($dc)) !== 1);
            }
        }
        for ($i = 0; $i < 8; $i++) {
            if ($M[8][$i] === null) $M[8][$i] = 0;
            if ($M[$i][8] === null) $M[$i][8] = 0;
            if ($M[8][$size - 1 - $i] === null) $M[8][$size - 1 - $i] = 0;
            if ($M[$size - 1 - $i][8] === null) $M[$size - 1 - $i][8] = 0;
        }
        if ($M[8][8] === null) $M[8][8] = 0;
        $M[$size - 8][8] = 1;

        if ($version >= 7) {
            $rem = $version;
            for ($i = 0; $i < 12; $i++) $rem = ($rem << 1) ^ ((($rem >> 11) & 1) * 0x1f25);
            $vbits = ($version << 12) | ($rem & 0xfff);
            for ($i = 0; $i < 18; $i++) {
                $bit = ($vbits >> $i) & 1;
                $M[intdiv($i, 3)][$size - 11 + ($i % 3)] = $bit;
                $M[$size - 11 + ($i % 3)][intdiv($i, 3)] = $bit;
            }
        }
        $isFunc = [];
        foreach ($M as $r => $row) foreach ($row as $c => $v) $isFunc[$r][$c] = $v !== null;

        $bitIdx = 0;
        $totalBits = count($codewords) * 8;
        $getBit = function () use (&$bitIdx, $codewords, $totalBits) {
            $b = $bitIdx < $totalBits ? ($codewords[$bitIdx >> 3] >> (7 - ($bitIdx & 7))) & 1 : 0;
            $bitIdx++;
            return $b;
        };
        $col = $size - 1; $up = true;
        while ($col > 0) {
            if ($col === 6) $col--;
            for ($i = 0; $i < $size; $i++) {
                $r = $up ? $size - 1 - $i : $i;
                foreach ([$col, $col - 1] as $c) if (!$isFunc[$r][$c]) $M[$r][$c] = $getBit();
            }
            $col -= 2; $up = !$up;
        }

        $maskFn = [
            fn($r, $c) => ($r + $c) % 2 === 0,
            fn($r, $c) => $r % 2 === 0,
            fn($r, $c) => $c % 3 === 0,
            fn($r, $c) => ($r + $c) % 3 === 0,
            fn($r, $c) => (intdiv($r, 2) + intdiv($c, 3)) % 2 === 0,
            fn($r, $c) => (($r * $c) % 2 + ($r * $c) % 3) === 0,
            fn($r, $c) => ((($r * $c) % 2 + ($r * $c) % 3) % 2) === 0,
            fn($r, $c) => ((($r + $c) % 2 + ($r * $c) % 3) % 2) === 0,
        ];
        $applyMask = function (int $k) use ($M, $isFunc, $size, $maskFn) {
            $G = $M;
            for ($r = 0; $r < $size; $r++) for ($c = 0; $c < $size; $c++) {
                if (!$isFunc[$r][$c] && $maskFn[$k]($r, $c)) $G[$r][$c] ^= 1;
            }
            return $G;
        };
        $writeFormat = function (array $G, int $k) use ($size) {
            $f = $k;
            $rem = $f;
            for ($i = 0; $i < 10; $i++) $rem = ($rem << 1) ^ ((($rem >> 9) & 1) * 0x537);
            $fmt = (($f << 10) | ($rem & 0x3ff)) ^ 0x5412;
            $bit = fn($i) => ($fmt >> $i) & 1;
            for ($i = 0; $i <= 5; $i++) $G[8][$i] = $bit(14 - $i);
            $G[8][7] = $bit(8); $G[8][8] = $bit(7); $G[7][8] = $bit(6);
            for ($i = 0; $i <= 5; $i++) $G[$i][8] = $bit($i);
            for ($i = 0; $i < 7; $i++) $G[$size - 7 + $i][8] = $bit(8 + $i);
            for ($i = 0; $i < 8; $i++) $G[8][$size - 1 - $i] = $bit($i);
            return $G;
        };
        $penalty = function (array $G) use ($size) {
            $p = 0;
            for ($pass = 0; $pass < 2; $pass++) {
                for ($r = 0; $r < $size; $r++) {
                    $run = 1;
                    for ($c = 1; $c <= $size; $c++) {
                        $cur = $c < $size ? ($pass ? $G[$c][$r] : $G[$r][$c]) : -1;
                        $prev = $pass ? $G[$c - 1][$r] : $G[$r][$c - 1];
                        if ($cur === $prev) $run++;
                        else { if ($run >= 5) $p += 3 + ($run - 5); $run = 1; }
                    }
                }
            }
            for ($r = 0; $r < $size - 1; $r++) for ($c = 0; $c < $size - 1; $c++) {
                if ($G[$r][$c] === $G[$r][$c + 1] && $G[$r][$c] === $G[$r + 1][$c] && $G[$r][$c] === $G[$r + 1][$c + 1]) $p += 3;
            }
            $p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0]; $p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
            for ($r = 0; $r < $size; $r++) for ($c = 0; $c <= $size - 11; $c++) {
                $m1 = $m2 = $m3 = $m4 = 1;
                for ($i = 0; $i < 11; $i++) {
                    if ($G[$r][$c + $i] !== $p1[$i]) $m1 = 0;
                    if ($G[$r][$c + $i] !== $p2[$i]) $m2 = 0;
                    if ($G[$c + $i][$r] !== $p1[$i]) $m3 = 0;
                    if ($G[$c + $i][$r] !== $p2[$i]) $m4 = 0;
                }
                $p += 40 * ($m1 + $m2 + $m3 + $m4);
            }
            $dark = 0;
            foreach ($G as $row) $dark += array_sum($row);
            $p += 10 * intdiv((int) abs(($dark * 100) / ($size * $size) - 50), 5);
            return $p;
        };

        $best = null; $bestPen = PHP_INT_MAX;
        for ($k = 0; $k <= 7; $k++) {
            $G = $writeFormat($applyMask($k), $k);
            $pen = $penalty($G);
            if ($pen < $bestPen) { $bestPen = $pen; $best = $G; }
        }
        return ['matrix' => $best, 'size' => $size];
    }
}
