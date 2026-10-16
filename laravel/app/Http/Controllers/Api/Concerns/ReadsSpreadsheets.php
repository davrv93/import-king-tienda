<?php

namespace App\Http\Controllers\Api\Concerns;

/**
 * Lectura de hojas de cálculo SIN dependencias externas (el proyecto no
 * tiene PhpSpreadsheet): CSV con fgetcsv y XLSX con ZipArchive + SimpleXML.
 *
 * Se extrajo tal cual de ProductImportController, que ya lo tenía probado
 * contra archivos reales, para no escribir un segundo parser que se
 * comporte distinto ante el mismo archivo.
 */
trait ReadsSpreadsheets
{
    protected function parseCsv(string $path): array
    {
        $rows = [];
        $handle = fopen($path, 'r');
        if (!$handle) throw new \Exception('No se pudo abrir el archivo CSV.');

        // Detectar y saltar BOM UTF-8 si existe
        $bom = fread($handle, 3);
        if ($bom !== "\xEF\xBB\xBF") rewind($handle);

        // Detectar delimitador (coma o punto y coma)
        $firstLine = fgets($handle);
        rewind($handle);
        if ($bom !== "\xEF\xBB\xBF") rewind($handle);
        else fread($handle, 3); // saltar BOM de nuevo
        $delimiter = substr_count($firstLine, ';') > substr_count($firstLine, ',') ? ';' : ',';

        while (($row = fgetcsv($handle, 0, $delimiter)) !== false) {
            // Una celda vacía llega como null y trim(null) está deprecado en PHP 8.
            $rows[] = array_map(fn ($c) => trim((string) ($c ?? '')), $row);
        }
        fclose($handle);
        return $rows;
    }

    // ── Parser XLSX (ZipArchive + SimpleXML, sin dependencias externas) ───────
    protected function parseXlsx(string $path): array
    {
        if (!class_exists('ZipArchive')) {
            throw new \Exception('El servidor no tiene ZipArchive. Por favor usa formato .csv.');
        }

        $zip = new \ZipArchive();
        if ($zip->open($path) !== true) {
            throw new \Exception('No se pudo abrir el archivo XLSX.');
        }

        // Leer strings compartidos
        $sharedStrings = [];
        $ssXml = $zip->getFromName('xl/sharedStrings.xml');
        if ($ssXml) {
            $ss = @simplexml_load_string($ssXml);
            if ($ss) {
                foreach ($ss->si as $si) {
                    // Un <si> puede tener <t> directa o varios <r><t>
                    $text = '';
                    if (isset($si->t)) {
                        $text = (string) $si->t;
                    } elseif (isset($si->r)) {
                        foreach ($si->r as $r) {
                            $text .= (string) $r->t;
                        }
                    }
                    $sharedStrings[] = $text;
                }
            }
        }

        // Encontrar la primera hoja
        $sheetPath = 'xl/worksheets/sheet1.xml';
        $wbXml = $zip->getFromName('xl/workbook.xml');
        if ($wbXml) {
            $wb = @simplexml_load_string($wbXml);
            if ($wb) {
                $wb->registerXPathNamespace('ns', 'http://schemas.openxmlformats.org/spreadsheetml/2006/main');
                $relsXml = $zip->getFromName('xl/_rels/workbook.xml.rels');
                $rels = [];
                if ($relsXml) {
                    $relsDoc = @simplexml_load_string($relsXml);
                    if ($relsDoc) {
                        foreach ($relsDoc->Relationship as $rel) {
                            $rels[(string) $rel['Id']] = 'xl/' . ltrim((string) $rel['Target'], '/');
                        }
                    }
                }
                $sheets = $wb->xpath('//ns:sheet') ?: $wb->xpath('//*[local-name()="sheet"]') ?: [];
                if (!empty($sheets)) {
                    $rId = (string) ($sheets[0]['r:id'] ?? $sheets[0]->attributes('http://schemas.openxmlformats.org/officeDocument/2006/relationships')['id'] ?? '');
                    if ($rId && isset($rels[$rId])) {
                        $sheetPath = $rels[$rId];
                    }
                }
            }
        }

        $sheetXml = $zip->getFromName($sheetPath);
        $zip->close();

        if (!$sheetXml) {
            throw new \Exception('No se encontró la hoja de cálculo en el archivo XLSX.');
        }

        $sheet = @simplexml_load_string($sheetXml);
        if (!$sheet) {
            throw new \Exception('Error al parsear el archivo XLSX.');
        }

        $rows = [];
        $maxCol = 0;

        // Primera pasada: determinar número de columnas
        foreach (($sheet->sheetData->row ?? []) as $xmlRow) {
            foreach (($xmlRow->c ?? []) as $cell) {
                $col = $this->colLetterToIndex((string) $cell['r']);
                if ($col > $maxCol) $maxCol = $col;
            }
        }

        foreach (($sheet->sheetData->row ?? []) as $xmlRow) {
            $row = array_fill(0, $maxCol + 1, '');
            foreach (($xmlRow->c ?? []) as $cell) {
                $colIdx = $this->colLetterToIndex((string) $cell['r']);
                $type   = (string) ($cell['t'] ?? '');
                $val    = (string) ($cell->v ?? '');

                if ($type === 's') {
                    // Shared string
                    $val = $sharedStrings[(int) $val] ?? '';
                } elseif ($type === 'inlineStr') {
                    $val = (string) ($cell->is->t ?? '');
                } elseif ($type === 'b') {
                    $val = $val === '1' ? 'SI' : 'NO';
                }
                // Para fechas (type='n' con estilo de fecha) dejamos el número serial — el usuario debe poner YYYY-MM-DD en el CSV de cualquier forma
                $row[$colIdx] = trim($val);
            }
            $rows[] = $row;
        }

        return $rows;
    }
}
