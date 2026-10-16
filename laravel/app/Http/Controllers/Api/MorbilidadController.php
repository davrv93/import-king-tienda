<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\ReadsSpreadsheets;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class MorbilidadController extends Controller
{
    use ReadsSpreadsheets;
    use \App\Http\Controllers\Api\Concerns\MicroAppGate;

    /** Memos por request: sin esto, un CSV de millones de filas = millones de SELECTs. */
    private array $cieMemo = [];
    private array $ubigeoMemo = [];

    public function health()
    {
        return response()->json(['ok' => true, 'service' => 'morbilidad']);
    }

    public function upload(Request $request)
    {
        $request->validate([
            'file' => ['required', 'file', 'mimes:xlsx,xls,csv'],
            'anio' => ['nullable', 'integer', 'between:2000,2100'],
            'ubigeo' => ['nullable', 'string', 'size:6'],
            'departamento' => ['nullable', 'string'],
            'provincia' => ['nullable', 'string'],
            'distrito' => ['nullable', 'string'],
            'tipo_diagnostico' => ['nullable', 'string', 'max:20'],
            'tipo_atencion' => ['nullable', 'string', 'max:50'],
        ]);

        // Archivos grandes (el dataset nacional pesa cientos de MB): tiempo y
        // memoria acotados pero suficientes; el CSV se procesa en STREAMING.
        @set_time_limit(900);
        @ini_set('memory_limit', '1024M');

        $file = $request->file('file');
        $path = $file->getRealPath();
        // El tmp de PHP no tiene extensión: el formato sale del nombre ORIGINAL.
        $ext = strtolower($file->getClientOriginalExtension());
        if (in_array($ext, ['xlsx', 'xls'], true) && $file->getSize() > 40 * 1024 * 1024) {
            return response()->json([
                'ok' => false,
                'message' => 'Excel de ' . round($file->getSize() / 1048576) . ' MB: para archivos grandes expórtalo como CSV (el Excel completo no cabe en memoria; el CSV se procesa en streaming sin límite práctico).',
            ], 422);
        }
        $hash = hash_file('sha256', $path);

        $lote = DB::table('salud_importacion_lote')->where('hash_archivo', $hash)->first();
        if ($lote) {
            return response()->json([
                'ok' => false,
                'message' => 'El archivo ya fue importado previamente.',
                'lote_id' => $lote->id,
            ], 409);
        }

        $loteId = DB::table('salud_importacion_lote')->insertGetId([
            'nombre_archivo' => $file->getClientOriginalName(),
            'hash_archivo' => $hash,
            'anio' => $request->input('anio'),
            'estado' => 'PENDIENTE',
            'iniciado_at' => now(),
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $rows = $this->readRows($path, $ext);
        $this->ingestChunked($loteId, $rows, $request->all());

        // Los conteos (filas_leidas/validas/rechazadas) ya los dejó
        // ingestChunked; recontar aquí desde staging daba 0 porque
        // applyToFinal purga staging al terminar. Solo se sella la hora.
        DB::table('salud_importacion_lote')->where('id', $loteId)->update([
            'finalizado_at' => now(),
            'updated_at' => now(),
        ]);

        return response()->json([
            'ok' => true,
            'lote_id' => $loteId,
            'message' => 'Importación completada.',
        ]);
    }

    public function status(Request $request)
    {
        $id = (int) $request->route('id');
        $row = DB::table('salud_importacion_lote')->where('id', $id)->first();
        if (! $row) {
            return response()->json(['message' => 'Lote no encontrado.'], 404);
        }

        return response()->json([
            'id' => $row->id,
            'estado' => $row->estado,
            'nombre_archivo' => $row->nombre_archivo,
            'filas_leidas' => $row->filas_leidas,
            'filas_validas' => $row->filas_validas,
            'filas_rechazadas' => $row->filas_rechazadas,
            'total_atenciones' => $row->total_atenciones,
            'mensaje_error' => $row->mensaje_error,
        ]);
    }

    public function distrito(Request $request)
    {
        $ubigeo = (string) $request->query('ubigeo', '');
        $anio = (int) $request->query('anio', date('Y'));
        $mes = $request->query('mes');
        $cie = trim((string) $request->query('cie', ''));
        $limit = max(1, min(200, (int) $request->query('limit', 80)));

        $query = DB::table('salud_morbilidad_distrito as m')
            ->join('salud_ubigeo as u', 'u.id', '=', 'm.ubigeo_residencia_id')
            ->join('salud_cie as c', 'c.id', '=', 'm.cie_id')
            ->select('m.anio', 'm.mes', 'u.codigo_ubigeo', 'u.distrito', 'c.codigo', 'c.descripcion', 'm.atenciones');

        if ($ubigeo !== '') {
            $query->where('u.codigo_ubigeo', $ubigeo);
        }
        if ($anio > 0) {
            $query->where('m.anio', $anio);
        }
        if ($mes !== null && $mes !== '') {
            $query->where('m.mes', (int) $mes);
        }
        if ($cie !== '') {
            $query->where('c.codigo', 'ilike', '%' . $cie . '%');
        }

        return response()->json([
            'ok' => true,
            'rows' => $query->orderByDesc('m.atenciones')->limit($limit)->get(),
        ]);
    }

    /**
     * Distritos con data de morbilidad por edad (REUNIS) del año más reciente,
     * con su total — alimenta el selector de "Datos Oficiales".
     */
    public function edadDistritos()
    {
        $anio = (int) DB::table('salud_morbilidad_edad')->max('anio');
        if ($anio <= 0) {
            return response()->json(['ok' => true, 'anio' => null, 'distritos' => []]);
        }
        $rows = DB::table('salud_morbilidad_edad')
            ->where('anio', $anio)
            ->groupBy('departamento', 'provincia', 'distrito')
            ->orderByDesc(DB::raw('SUM(casos)'))
            ->get(['departamento', 'provincia', 'distrito', DB::raw('SUM(casos) AS casos')]);

        return response()->json([
            'ok' => true,
            'anio' => $anio,
            'fuente' => 'REUNIS-HISMINSA',
            'distritos' => $rows->map(fn($r) => [
                'departamento' => $r->departamento,
                'provincia' => $r->provincia,
                'distrito' => $r->distrito,
                'casos' => (int) $r->casos,
            ])->all(),
        ]);
    }

    /**
     * Morbilidad por etapa de vida de UN distrito (REUNIS): resumen por edad y
     * tabla de categorías CIE-10 con su desglose etario. Sin ?distrito usa el
     * del pin guardado en GeoMarket (misma fuente de verdad que Zona 360).
     */
    public function edad(Request $request)
    {
        $distrito = mb_strtoupper(trim((string) $request->query('distrito', '')));
        $provincia = mb_strtoupper(trim((string) $request->query('provincia', '')));
        $q = trim((string) $request->query('q', ''));
        $limit = max(1, min(200, (int) $request->query('limit', 40)));

        if ($distrito === '') {
            $settings = DB::table('core_app_installations')
                ->where('company_id', $this->companyId())
                ->where('app_slug', 'geomarket-google')
                ->value('settings');
            $s = json_decode((string) ($settings ?: '{}'), true) ?: [];
            $distrito = mb_strtoupper(trim((string) ($s['distrito'] ?? '')));
            if ($provincia === '') {
                $provincia = mb_strtoupper(trim((string) ($s['provincia'] ?? '')));
            }
        }
        if ($distrito === '') {
            return response()->json([
                'ok' => false,
                'needs_distrito' => true,
                'message' => 'Sin distrito: define tu dirección en GeoMarket o elige uno.',
            ]);
        }

        $anio = (int) DB::table('salud_morbilidad_edad')
            ->where('distrito', 'ilike', $distrito)->max('anio');
        if ($anio <= 0) {
            return response()->json([
                'ok' => false,
                'message' => "Sin data de morbilidad para {$distrito}.",
                'distrito' => $distrito,
            ]);
        }

        $base = DB::table('salud_morbilidad_edad')
            ->where('anio', $anio)
            ->where('distrito', 'ilike', $distrito);
        // Nombres de distrito repetidos entre provincias: si llega la provincia
        // (del pin o del selector) se usa; si no, se toma la de más casos.
        if ($provincia !== '') {
            $conProv = (clone $base)->where('provincia', 'ilike', $provincia);
            if ((clone $conProv)->exists()) {
                $base = $conProv;
            }
        } else {
            $prov = (clone $base)->groupBy('provincia')
                ->orderByDesc(DB::raw('SUM(casos)'))->value('provincia');
            if ($prov !== null) {
                $base->where('provincia', $prov);
                $provincia = $prov;
            }
        }

        $total = (int) (clone $base)->sum('casos');
        $etapas = (clone $base)->groupBy('etapa_vida')->orderBy('etapa_vida')
            ->get(['etapa_vida', DB::raw('SUM(casos) AS casos')])
            ->map(fn($e) => [
                'etapa' => (string) $e->etapa_vida,
                'casos' => (int) $e->casos,
                'pct' => $total > 0 ? round($e->casos * 100 / $total, 1) : 0,
            ])->all();

        $catQ = (clone $base);
        if ($q !== '') {
            $catQ->where(function ($w) use ($q) {
                $w->where('codigo_cie', 'ilike', '%' . $q . '%')
                  ->orWhere('descripcion_cie', 'ilike', '%' . $q . '%')
                  ->orWhere('grupo_morbilidad', 'ilike', '%' . $q . '%');
            });
        }
        // 610 filas max por distrito: se agrupa el desglose etario en PHP.
        $rows = $catQ->get(['codigo_cie', 'descripcion_cie', 'grupo_morbilidad', 'etapa_vida', 'casos']);
        $porCat = [];
        foreach ($rows as $r) {
            $k = $r->codigo_cie;
            $porCat[$k] ??= [
                'codigo' => $r->codigo_cie,
                'descripcion' => $r->descripcion_cie,
                'grupo' => $r->grupo_morbilidad,
                'casos' => 0,
                'etapas' => [],
            ];
            $porCat[$k]['casos'] += (int) $r->casos;
            $porCat[$k]['etapas'][$r->etapa_vida] = ($porCat[$k]['etapas'][$r->etapa_vida] ?? 0) + (int) $r->casos;
        }
        $categorias = array_values($porCat);
        usort($categorias, fn($a, $b) => $b['casos'] <=> $a['casos']);

        return response()->json([
            'ok' => true,
            'anio' => $anio,
            'fuente' => 'REUNIS-HISMINSA (scraping tablero oficial)',
            'distrito' => $distrito,
            'provincia' => $provincia !== '' ? $provincia : null,
            'total' => $total,
            'n_categorias' => count($categorias),
            'etapas' => $etapas,
            'categorias' => array_slice($categorias, 0, $limit),
        ]);
    }

    /** La extensión viene del nombre ORIGINAL (el tmp de PHP no tiene). */
    private function readRows(string $path, string $ext): iterable
    {
        if ($ext === 'csv') {
            // Streaming: un CSV de 500 MB como array revienta memory_limit;
            // como Generator se procesa fila a fila con memoria constante.
            return $this->streamCsv($path);
        }
        if (in_array($ext, ['xlsx', 'xls'], true)) {
            return $this->parseXlsx($path);
        }
        throw new \Exception('Formato no soportado (usa CSV o Excel).');
    }

    /** Mismo BOM/delimitador que ReadsSpreadsheets::parseCsv, pero en streaming. */
    private function streamCsv(string $path): \Generator
    {
        $handle = fopen($path, 'r');
        if (! $handle) throw new \Exception('No se pudo abrir el archivo CSV.');
        $bom = fread($handle, 3);
        if ($bom !== "\xEF\xBB\xBF") rewind($handle);
        $pos = ftell($handle);
        $firstLine = (string) fgets($handle);
        fseek($handle, $pos);
        $delimiter = substr_count($firstLine, ';') > substr_count($firstLine, ',') ? ';' : ',';
        while (($row = fgetcsv($handle, 0, $delimiter)) !== false) {
            yield array_map(fn ($c) => trim((string) ($c ?? '')), $row);
        }
        fclose($handle);
    }

    private function ingestChunked(int $loteId, iterable $rows, array $meta): void
    {
        $anio = (int) ($meta['anio'] ?? date('Y'));
        $ubigeo = (string) ($meta['ubigeo'] ?? '');
        $departamento = trim((string) ($meta['departamento'] ?? ''));
        $provincia = trim((string) ($meta['provincia'] ?? ''));
        $distrito = trim((string) ($meta['distrito'] ?? ''));
        $tipoDiagnostico = trim((string) ($meta['tipo_diagnostico'] ?? ''));
        $tipoAtencion = trim((string) ($meta['tipo_atencion'] ?? ''));

        if ($ubigeo !== '') {
            $ubigeoRow = DB::table('salud_ubigeo')->where('codigo_ubigeo', $ubigeo)->first();
            if (! $ubigeoRow) {
                DB::table('salud_ubigeo')->insert([
                    'codigo_ubigeo' => $ubigeo,
                    'departamento' => $departamento !== '' ? $departamento : 'SIN_DATO',
                    'provincia' => $provincia !== '' ? $provincia : 'SIN_DATO',
                    'distrito' => $distrito !== '' ? $distrito : 'SIN_DATO',
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);
            }
        }

        $buffer = [];
        $errors = [];
        $totalAtenciones = 0;
        $rowsRead = 0;
        $validRows = 0;
        $chunkSize = 1000;

        foreach ($rows as $index => $row) {
            $rowsRead++;
            $normalized = $this->normalizeRow($row, $index + 1, $anio, $ubigeo, $tipoDiagnostico, $tipoAtencion);
            if ($normalized === null) {
                continue;
            }
            if (isset($normalized['error'])) {
                $errors[] = $normalized;
                continue;
            }

            $validRows += count($normalized);
            foreach ($normalized as $record) {
                $buffer[] = array_merge($record, ['lote_importacion_id' => $loteId]);
                if (count($buffer) >= $chunkSize) {
                    DB::table('salud_morbilidad_staging')->insert($buffer);
                    $buffer = [];
                }
            }
            $totalAtenciones += array_sum(array_column($normalized, 'atenciones'));
        }

        if ($buffer !== []) {
            DB::table('salud_morbilidad_staging')->insert($buffer);
        }

        if ($errors !== []) {
            DB::table('salud_importacion_error')->insert(array_map(function ($e) use ($loteId) {
                return [
                    'lote_importacion_id' => $loteId,
                    'numero_fila' => $e['numero_fila'],
                    'contenido' => json_encode($e['contenido']),
                    'campo' => $e['campo'] ?? null,
                    'error' => $e['error'],
                    'created_at' => now(),
                    'updated_at' => now(),
                ];
            }, $errors));
        }

        $this->applyToFinal($loteId);

        DB::table('salud_importacion_lote')->where('id', $loteId)->update([
            'filas_leidas' => $rowsRead,
            'filas_validas' => $validRows,
            'filas_rechazadas' => count($errors),
            'total_atenciones' => $totalAtenciones,
            'estado' => 'COMPLETADO',
            'updated_at' => now(),
        ]);
    }

    private function normalizeRow(array $row, int $numeroFila, int $anio, string $ubigeo, string $tipoDiagnostico, string $tipoAtencion): ?array
    {
        if ($row === []) {
            return null;
        }

        $label = trim((string) ($row[0] ?? ''));
        if ($label === '' || str_contains(strtoupper($label), 'TOTAL GENERAL')) {
            return null;
        }

        $match = preg_match('/^([A-Z][0-9]{2}(?:\.[0-9A-Z]{1,2})?)\s*-\s*(.+)$/', $label, $m);
        if (! $match) {
            return ['numero_fila' => $numeroFila, 'contenido' => ['label' => $label], 'campo' => 'codigo_cie', 'error' => 'No se pudo parsear el código CIE.'];
        }

        $codigo = $m[1];
        $descripcion = trim($m[2]);
        if (! isset($this->cieMemo[$codigo])) {
            $cie = DB::table('salud_cie')->where('codigo', $codigo)->where('nivel', 'categoria')->first();
            $this->cieMemo[$codigo] = $cie->id ?? DB::table('salud_cie')->insertGetId([
                'codigo' => $codigo,
                'descripcion' => $descripcion,
                'nivel' => 'categoria',
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        }

        if (! array_key_exists($ubigeo, $this->ubigeoMemo)) {
            $this->ubigeoMemo[$ubigeo] = $ubigeo === ''
                ? null
                : optional(DB::table('salud_ubigeo')->where('codigo_ubigeo', $ubigeo)->first())->id;
        }
        if (! $this->ubigeoMemo[$ubigeo]) {
            return ['numero_fila' => $numeroFila, 'contenido' => ['ubigeo' => $ubigeo], 'campo' => 'ubigeo', 'error' => 'UBIGEO inválido o no existente.'];
        }

        $records = [];
        foreach (range(1, 12) as $mes) {
            $colIdx = 1 + ($mes - 1);
            $value = trim((string) ($row[$colIdx] ?? ''));
            if ($value === '') {
                continue;
            }
            $amount = (int) filter_var($value, FILTER_SANITIZE_NUMBER_INT);
            if ($amount < 0) {
                return ['numero_fila' => $numeroFila, 'contenido' => ['mes' => $mes, 'valor' => $value], 'campo' => 'atenciones', 'error' => 'Valor negativo.'];
            }
            if ($amount === 0) {
                continue;
            }
            $records[] = [
                'anio' => $anio,
                'mes' => $mes,
                'codigo_ubigeo' => $ubigeo,
                'codigo_cie' => $codigo,
                'descripcion_cie' => $descripcion,
                'tipo_diagnostico' => $tipoDiagnostico !== '' ? $tipoDiagnostico : null,
                'tipo_atencion' => $tipoAtencion !== '' ? $tipoAtencion : null,
                'atenciones' => $amount,
                'created_at' => now(),
                'updated_at' => now(),
            ];
        }

        return $records === [] ? null : $records;
    }

    private function applyToFinal(int $loteId): void
    {
        $rows = DB::table('salud_morbilidad_staging')->where('lote_importacion_id', $loteId)->get();
        if ($rows->isEmpty()) {
            return;
        }

        DB::statement('DELETE FROM salud_morbilidad_distrito WHERE lote_importacion_id = ?', [$loteId]);

        DB::statement(<<<SQL
            INSERT INTO salud_morbilidad_distrito (
                anio, mes, ubigeo_residencia_id, cie_id, tipo_diagnostico, tipo_atencion, atenciones, lote_importacion_id, created_at, updated_at
            )
            SELECT
                s.anio,
                s.mes,
                u.id,
                c.id,
                s.tipo_diagnostico,
                s.tipo_atencion,
                SUM(s.atenciones) AS atenciones,
                ? AS lote_importacion_id,
                NOW(),
                NOW()
            FROM salud_morbilidad_staging s
            JOIN salud_ubigeo u ON u.codigo_ubigeo = s.codigo_ubigeo
            JOIN salud_cie c ON c.codigo = s.codigo_cie AND c.nivel = 'categoria'
            WHERE s.lote_importacion_id = ?
            GROUP BY s.anio, s.mes, u.id, c.id, s.tipo_diagnostico, s.tipo_atencion
        SQL, [$loteId, $loteId]);

        DB::table('salud_morbilidad_staging')->where('lote_importacion_id', $loteId)->delete();
    }
}
