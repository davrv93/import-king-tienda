<?php

namespace App\Support\Gerencia;

/**
 * Convierte el resultado del dispatcher analítico (titulo/columnas/filas) en
 * entregables de WhatsApp: un gráfico de barras PNG y un CSV que Excel abre
 * con doble clic.
 *
 * El gráfico se dibuja con GD (ya presente en el contenedor: es el mismo que
 * comprime las imágenes de marca) — sin servicios externos: los datos del
 * negocio no salen del servidor para pintarse.
 */
class Reportes
{
    /** Filas máximas del gráfico: más barras que esto no se leen en un teléfono. */
    private const MAX_BARRAS = 12;

    /**
     * Gráfico de barras horizontales del resultado, o null si el resultado no
     * es graficable (menos de 2 filas con valor numérico en la 2ª columna).
     *
     * @return string|null  PNG binario.
     */
    public static function grafico(array $r): ?string
    {
        $datos = self::serie($r);
        if (count($datos) < 2) return null;

        $titulo = (string) ($r['titulo'] ?? 'Reporte');
        $n      = count($datos);
        $max    = max(array_column($datos, 1)) ?: 1;

        $ancho = 900;
        $altoFila = 42;
        $margenSup = 70;
        $alto = $margenSup + $n * $altoFila + 30;

        $img = imagecreatetruecolor($ancho, $alto);

        $blanco  = imagecolorallocate($img, 255, 255, 255);
        $texto   = imagecolorallocate($img, 15, 23, 42);
        $gris    = imagecolorallocate($img, 100, 116, 139);
        $linea   = imagecolorallocate($img, 221, 228, 236);
        $teal    = imagecolorallocate($img, 6, 122, 111);
        $tealBg  = imagecolorallocate($img, 209, 233, 230);

        imagefill($img, 0, 0, $blanco);

        $fuente = self::fuente();
        $rotular = function (int $x, int $y, string $t, int $tam, $color) use ($img, $fuente) {
            if ($fuente) {
                imagettftext($img, $tam, 0, $x, $y, $color, $fuente, $t);
            } else {
                // Sin TTF: fuente de mapa de bits (sin tildes bonitas, pero legible).
                imagestring($img, $tam >= 12 ? 5 : 3, $x, $y - 12, mb_convert_encoding($t, 'ISO-8859-1', 'UTF-8'), $color);
            }
        };

        $rotular(30, 40, $titulo, 14, $texto);
        imageline($img, 30, 52, $ancho - 30, 52, $linea);

        $xBarra = 260;                       // donde arrancan las barras
        $anchoBarra = $ancho - $xBarra - 130;

        foreach ($datos as $i => [$etiqueta, $valor, $crudo]) {
            $y = $margenSup + $i * $altoFila;

            $rotular(30, $y + 22, mb_substr($etiqueta, 0, 26), 10, $texto);

            $w = (int) round($anchoBarra * $valor / $max);
            imagefilledrectangle($img, $xBarra, $y + 6, $xBarra + $anchoBarra, $y + 30, $tealBg);
            if ($w > 0) imagefilledrectangle($img, $xBarra, $y + 6, $xBarra + max($w, 3), $y + 30, $teal);

            $rotular($xBarra + $anchoBarra + 10, $y + 22, $crudo, 10, $gris);
        }

        ob_start();
        imagepng($img);
        imagedestroy($img);

        return ob_get_clean() ?: null;
    }

    /** CSV con BOM UTF-8 y punto y coma: Excel en español lo abre directo. */
    public static function csv(array $r): string
    {
        $sep = ';';
        $out = "\xEF\xBB\xBF";
        $fila = function (array $campos) use ($sep) {
            return implode($sep, array_map(function ($c) {
                $c = (string) $c;
                return (str_contains($c, ';') || str_contains($c, '"') || str_contains($c, "\n"))
                    ? '"' . str_replace('"', '""', $c) . '"'
                    : $c;
            }, $campos)) . "\r\n";
        };

        $out .= $fila([(string) ($r['titulo'] ?? 'Reporte')]);
        if (! empty($r['columnas'])) $out .= $fila((array) $r['columnas']);
        foreach ((array) ($r['filas'] ?? []) as $f) $out .= $fila(array_values((array) $f));

        return $out;
    }

    /** Nombre de archivo seguro a partir del título. */
    public static function nombre(array $r, string $ext): string
    {
        $base = mb_strtolower((string) ($r['titulo'] ?? 'reporte'));
        $base = preg_replace('/[^a-z0-9]+/u', '-', str_replace(
            ['á','é','í','ó','ú','ñ'], ['a','e','i','o','u','n'], $base
        ));
        return trim($base, '-') . '-' . date('Ymd') . '.' . $ext;
    }

    /**
     * PDF de una página: título, gráfico (si lo hay) y tabla. Escrito a mano
     * en PDF 1.4 —sin librerías— porque el stack no trae ninguna de PDF y
     * meter composer a seis producciones para esto no se justifica. El texto
     * va en WinAnsi (tildes y ñ incluidas); el gráfico entra como JPEG.
     */
    public static function pdf(array $r, ?string $png = null): string
    {
        $lat = fn (string $t) => mb_convert_encoding($t, 'Windows-1252', 'UTF-8');
        $esc = fn (string $t) => strtr($lat($t), ['\\' => '\\\\', '(' => '\\(', ')' => '\\)']);

        // Gráfico → JPEG (el PNG exigiría recomprimir flate; DCT es directo).
        $jpg = null; $jw = 0; $jh = 0;
        if ($png !== null && function_exists('imagecreatefromstring')) {
            $im = @imagecreatefromstring($png);
            if ($im) {
                $jw = imagesx($im); $jh = imagesy($im);
                ob_start(); imagejpeg($im, null, 88); $jpg = ob_get_clean(); imagedestroy($im);
            }
        }

        // ── contenido de la página (A4: 595×842 pt) ──
        $y = 800;
        $c = "BT /F2 16 Tf 40 {$y} Td (" . $esc((string) ($r['titulo'] ?? 'Reporte')) . ") Tj ET\n";
        $y -= 18;
        $c .= "BT /F1 9 Tf 40 {$y} Td (" . $esc('Generado el ' . date('d/m/Y H:i') . ' · PjgFactSalud') . ") Tj ET\n";
        $y -= 16;

        if ($jpg !== null && $jw > 0) {
            $w = 515.0; $h = $w * $jh / $jw;
            if ($h > 330) { $h = 330.0; $w = $h * $jw / $jh; }
            $yImg = $y - $h;
            $c .= sprintf("q %.1f 0 0 %.1f 40 %.1f cm /Im1 Do Q\n", $w, $h, $yImg);
            $y = (int) $yImg - 24;
        }

        $cols = (array) ($r['columnas'] ?? []);
        if ($cols) {
            $c .= "BT /F2 10 Tf 40 {$y} Td (" . $esc(mb_substr(implode('   ·   ', $cols), 0, 90)) . ") Tj ET\n";
            $y -= 15;
        }
        foreach (array_slice((array) ($r['filas'] ?? []), 0, 34) as $fRow) {
            if ($y < 46) { $c .= "BT /F1 9 Tf 40 {$y} Td (" . $esc('… continúa en el Excel adjunto') . ") Tj ET\n"; break; }
            $fRow = array_values((array) $fRow);
            $linea = mb_substr((string) ($fRow[0] ?? ''), 0, 46);
            if (count($fRow) > 1) $linea .= '    ' . implode('    ', array_map('strval', array_slice($fRow, 1)));
            $c .= "BT /F1 10 Tf 40 {$y} Td (" . $esc(mb_substr($linea, 0, 95)) . ") Tj ET\n";
            $y -= 14;
        }

        // ── ensamblado de objetos ──
        $objs = [];
        $objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
        $objs[2] = "<< /Type /Pages /Kids [3 0 R] /Count 1 >>";
        $rec = "<< /Font << /F1 5 0 R /F2 6 0 R >>" . ($jpg !== null ? " /XObject << /Im1 7 0 R >>" : '') . " >>";
        $objs[3] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources {$rec} /Contents 4 0 R >>";
        $objs[4] = "<< /Length " . strlen($c) . " >>\nstream\n{$c}endstream";
        $objs[5] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
        $objs[6] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
        if ($jpg !== null) {
            $objs[7] = "<< /Type /XObject /Subtype /Image /Width {$jw} /Height {$jh} /ColorSpace /DeviceRGB"
                . " /BitsPerComponent 8 /Filter /DCTDecode /Length " . strlen($jpg) . " >>\nstream\n{$jpg}\nendstream";
        }

        $pdf = "%PDF-1.4\n";
        $ofs = [];
        foreach ($objs as $num => $cuerpo) {
            $ofs[$num] = strlen($pdf);
            $pdf .= "{$num} 0 obj\n{$cuerpo}\nendobj\n";
        }
        $xref = strlen($pdf);
        $n = count($objs) + 1;
        $pdf .= "xref\n0 {$n}\n0000000000 65535 f \n";
        for ($i = 1; $i < $n; $i++) $pdf .= sprintf("%010d 00000 n \n", $ofs[$i]);
        $pdf .= "trailer\n<< /Size {$n} /Root 1 0 R >>\nstartxref\n{$xref}\n%%EOF";

        return $pdf;
    }

    // ═════════════════════════════════════════════════════════════════════

    /**
     * [etiqueta, valor numérico, valor crudo] por fila, cuando la 2ª columna
     * parsea como número (soporta «S/ 1,234.50» y «1.234,50»).
     *
     * @return array<int, array{0:string,1:float,2:string}>
     */
    private static function serie(array $r): array
    {
        $salida = [];
        foreach (array_slice((array) ($r['filas'] ?? []), 0, self::MAX_BARRAS) as $f) {
            $f = array_values((array) $f);
            if (count($f) < 2) continue;

            $crudo = (string) $f[1];
            $num = preg_replace('/[^\d,.\-]/', '', $crudo);
            if (substr_count($num, ',') === 1 && substr_count($num, '.') === 0) {
                $num = str_replace(',', '.', $num);      // 1234,50 → 1234.50
            } else {
                $num = str_replace(',', '', $num);       // 1,234.50 → 1234.50
            }
            if ($num === '' || ! is_numeric($num)) continue;

            $salida[] = [(string) $f[0], max(0.0, (float) $num), $crudo];
        }

        return $salida;
    }

    private static function fuente(): ?string
    {
        foreach ([
            '/var/www/html/vendor/dompdf/dompdf/lib/fonts/DejaVuSans.ttf',
            '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
        ] as $f) {
            if (is_file($f)) return $f;
        }
        return null;
    }
}
