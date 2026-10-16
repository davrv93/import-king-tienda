<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;

abstract class SpreadsheetImportController extends Controller
{
    protected function parseSpreadsheet(string $path, string $ext): array
    {
        return $ext === 'csv'
            ? $this->parseCsv($path)
            : $this->parseXlsx($path);
    }

    protected function parseCsv(string $path): array
    {
        $rows = [];
        $handle = fopen($path, 'r');
        if (!$handle) {
            throw new \Exception('No se pudo abrir el archivo CSV.');
        }

        $bom = fread($handle, 3);
        if ($bom !== "\xEF\xBB\xBF") {
            rewind($handle);
        }

        $firstLine = fgets($handle);
        rewind($handle);
        if ($bom !== "\xEF\xBB\xBF") {
            rewind($handle);
        } else {
            fread($handle, 3);
        }

        $delimiter = substr_count((string) $firstLine, ';') > substr_count((string) $firstLine, ',') ? ';' : ',';

        while (($row = fgetcsv($handle, 0, $delimiter)) !== false) {
            $rows[] = array_map('trim', $row);
        }

        fclose($handle);
        return $rows;
    }

    protected function parseXlsx(string $path): array
    {
        if (!class_exists('ZipArchive')) {
            throw new \Exception('El servidor no tiene ZipArchive. Usa formato CSV.');
        }

        $zip = new \ZipArchive();
        if ($zip->open($path) !== true) {
            throw new \Exception('No se pudo abrir el archivo XLSX.');
        }

        $sharedStrings = [];
        $ssXml = $zip->getFromName('xl/sharedStrings.xml');
        if ($ssXml) {
            $ss = @simplexml_load_string($ssXml);
            if ($ss) {
                foreach ($ss->si as $si) {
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
        foreach (($sheet->sheetData->row ?? []) as $xmlRow) {
            foreach (($xmlRow->c ?? []) as $cell) {
                $col = $this->colLetterToIndex((string) $cell['r']);
                if ($col > $maxCol) {
                    $maxCol = $col;
                }
            }
        }

        foreach (($sheet->sheetData->row ?? []) as $xmlRow) {
            $row = array_fill(0, $maxCol + 1, '');
            foreach (($xmlRow->c ?? []) as $cell) {
                $colIdx = $this->colLetterToIndex((string) $cell['r']);
                $type = (string) ($cell['t'] ?? '');
                $val = (string) ($cell->v ?? '');

                if ($type === 's') {
                    $val = $sharedStrings[(int) $val] ?? '';
                } elseif ($type === 'inlineStr') {
                    $val = (string) ($cell->is->t ?? '');
                } elseif ($type === 'b') {
                    $val = $val === '1' ? 'SI' : 'NO';
                }

                $row[$colIdx] = trim($val);
            }
            $rows[] = $row;
        }

        return $rows;
    }

    protected function colLetterToIndex(string $ref): int
    {
        preg_match('/^([A-Z]+)/i', $ref, $m);
        $letters = strtoupper($m[1] ?? 'A');
        $index = 0;
        foreach (str_split($letters) as $char) {
            $index = $index * 26 + (ord($char) - ord('A') + 1);
        }
        return $index - 1;
    }

    protected function mapHeaders(array $headers, array $aliases): array
    {
        $map = [];
        foreach ($headers as $i => $header) {
            $normalized = $this->normalize((string) $header);
            foreach ($aliases as $field => $variants) {
                foreach ($variants as $alias) {
                    if ($this->normalize((string) $alias) === $normalized) {
                        $map[$field] = $i;
                        break 2;
                    }
                }
            }
        }
        return $map;
    }

    protected function normalize(string $s): string
    {
        $s = mb_strtolower(trim($s));
        if (class_exists('Normalizer')) {
            $s = preg_replace('/[\x{0300}-\x{036f}]/u', '', \Normalizer::normalize($s, \Normalizer::FORM_D) ?: $s);
        } else {
            $s = str_replace(
                ['á','é','í','ó','ú','ü','ñ','à','è','ì','ò','ù'],
                ['a','e','i','o','u','u','n','a','e','i','o','u'],
                $s
            );
        }
        return preg_replace('/\s+/', ' ', $s);
    }

    protected function isEmptyRow(array $row): bool
    {
        return empty(array_filter($row, fn($v) => trim((string) $v) !== ''));
    }

    protected function parseDate(?string $val): ?string
    {
        $val = trim((string) $val);
        if ($val === '') {
            return null;
        }

        if (preg_match('/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/', $val, $m)) {
            return sprintf('%04d-%02d-%02d', $m[3], $m[2], $m[1]);
        }

        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $val)) {
            return $val;
        }

        if (is_numeric($val) && (int) $val > 30000 && (int) $val < 100000) {
            $ts = mktime(0, 0, 0, 1, 1, 1900) + ((int) $val - 2) * 86400;
            return date('Y-m-d', $ts);
        }

        try {
            return \Carbon\Carbon::parse($val)->toDateString();
        } catch (\Throwable $e) {
            return null;
        }
    }

    protected function parseNumber($value): float
    {
        $value = trim((string) $value);
        if ($value === '') {
            return 0.0;
        }
        return (float) str_replace([' ', ','], ['', '.'], $value);
    }
}
