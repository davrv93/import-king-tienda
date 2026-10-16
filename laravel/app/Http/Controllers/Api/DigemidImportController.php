<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Api\Concerns\MicroAppGate;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

/**
 * Importación de los archivos de `digemid_top_productos.py`.
 *
 * Cinco archivos con formas distintas (catálogo, selecciones, detalle, resumen,
 * errores). El módulo detecta cuál es por el sufijo del nombre y, si no alcanza,
 * por sus encabezados — importar un detalle creyendo que es un resumen sería
 * peor que no importar.
 *
 * Va en DOS PASOS a propósito:
 *   1. `analyze` lee el archivo, valida fila por fila y devuelve una muestra
 *      con lo que entendió. No escribe nada en la base.
 *   2. `import` confirma ese mismo archivo (identificado por su token) y lo
 *      escribe por bloques dentro de transacciones.
 *
 * Nadie debería cargar 20.000 precios sin ver antes qué se va a guardar.
 */
class DigemidImportController extends Controller
{
    use MicroAppGate;

    private const SLUG     = 'market-prices';
    private const APP_NAME = 'Precios de Mercado';

    /** Filas por transacción. Ni una gigante ni miles de chiquitas. */
    private const BLOQUE = 500;

    /**
     * Filas por bloque cuando se escribe con COPY (PostgreSQL).
     *
     * Con INSERT de 500 filas, un _detalle de 900 mil tardaba HORAS: cada
     * INSERT mantiene los ~12 índices de la tabla fila a fila y abre su propia
     * transacción (~1.800 en total). Con COPY a una staging SIN índices y un
     * solo INSERT…SELECT por bloque, el mantenimiento de índices se hace en
     * masa y el mismo archivo entra en minutos. 10.000 filas por bloque son
     * ~20-30 MB de buffer en PHP: grande para que rinda, chico para la RAM.
     */
    private const BLOQUE_COPY = 10000;

    /**
     * Filas por PETICIÓN. La importación se parte en tramos que el navegador va
     * pidiendo uno tras otro.
     *
     * Nace de un 504 real: un `_detalle` de 961.580 filas tardaba más que el
     * `proxy_read_timeout` de nginx y la petición moría sin decir en qué quedó.
     * Subir el timeout habría tapado el síntoma: seguiría siendo una petición
     * de varios minutos, sin avance visible y sin forma de reanudar. Con tramos
     * cada petición dura ~30 s, se ve el progreso y se puede continuar.
     */
    private const TRAMO = 100000;

    /** Cuántas filas mostrar en la previsualización. */
    private const MUESTRA = 20;

    /** Tope de valores distintos que se cuentan al previsualizar (memoria). */
    private const TOPE_DISTINTOS = 5000;

    /**
     * Dónde se guarda el archivo entre analizar y confirmar.
     *
     * SIEMPRE en el disco 'local', nunca en el por defecto: esta app tiene
     * FILESYSTEM_DRIVER=s3 (MinIO) y sobre S3 no existe una ruta de filesystem
     * que fopen/gzopen puedan leer en streaming. Además son archivos de un solo
     * uso que se borran al confirmar.
     */
    private const CARPETA = 'digemid_imports';

    /**
     * Encabezados que identifican a cada tipo, para cuando el nombre del
     * archivo no lo diga (lo pueden renombrar al descargarlo).
     */
    private const FIRMAS = [
        'detalle'   => ['_ranking', '_departamento_codigo'],
        'resumen'   => ['precio1_mediana', 'total_reportado_digemid'],
        'catalogo'  => ['categoria', 'consulta', 'producto', 'ranking'],
        'errores'   => ['error', 'ranking', 'consulta'],
    ];

    // ── Paso 1: analizar ─────────────────────────────────────────────────────

    /** POST /analyze — lee el archivo y devuelve la previsualización. */
    public function analyze(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $entrada = $request->input('entrada') ?: null;
        $tokenPrevio = $request->input('token') ?: null;

        // Al elegir qué archivo del ZIP importar, la pantalla vuelve a llamar
        // acá con el token de la subida anterior. Sin esto habría que resubir
        // los 450 MB por cada archivo del ZIP, lo cual sería absurdo.
        if ($tokenPrevio && Storage::disk('local')->exists(self::CARPETA . '/' . $tokenPrevio)) {
            $rutaTmp = Storage::disk('local')->path(self::CARPETA . '/' . $tokenPrevio);
            $nombre  = $request->input('nombre_archivo') ?: basename($rutaTmp);
            $token   = $tokenPrevio;
            $reusado = true;
        } else {
            // 600 MB: un _detalle.csv nacional ronda los 450 MB sin comprimir.
            // Comprimido (.gz o .zip) baja a ~50 MB, que es lo recomendable.
            $request->validate(['archivo' => 'required|file|max:614400']);
            $file    = $request->file('archivo');
            $nombre  = $file->getClientOriginalName();
            $rutaTmp = $file->getRealPath();
            $token   = null;
            $reusado = false;
        }

        $hash = hash_file('sha256', $rutaTmp);

        // Un ZIP con varios archivos (el caso normal: se comprimen los cinco de
        // una) no se puede importar a ciegas — cada uno va a una tabla distinta.
        // Se devuelve la lista para que la pantalla pregunte cuál.
        if ($this->formatoDe($rutaTmp) === 'zip') {
            $entradas = self::entradasZip($rutaTmp);
            if (! $entradas) {
                return response()->json([
                    'message' => 'El ZIP no trae ningún .csv ni .json que se pueda importar.',
                ], 422);
            }
            if (! $entrada && count($entradas) > 1) {
                if (! $token) {
                    $token = (string) Str::uuid();
                    Storage::disk('local')->putFileAs(self::CARPETA, $file, $token);
                }
                return response()->json([
                    'requiere_seleccion' => true,
                    'token'          => $token,
                    'nombre_archivo' => $nombre,
                    'entradas'       => array_map(fn ($e) => [
                        'nombre' => $e['nombre'],
                        'bytes'  => $e['bytes'],
                        'tipo'   => $this->detectarTipo($nombre, $rutaTmp, $e['nombre']),
                    ], $entradas),
                    'mensaje' => 'El ZIP trae ' . count($entradas) . ' archivos. Cada uno se importa por '
                        . 'separado porque va a una tabla distinta: elige cuál cargar ahora.',
                ]);
            }
            $entrada = $entrada ?: $entradas[0]['nombre'];
        }

        $tipo = $this->detectarTipo($nombre, $rutaTmp, $entrada);
        if (! $tipo) {
            return response()->json([
                'message' => 'No reconocí el tipo de archivo. Debe ser uno de los que genera '
                    . 'digemid_top_productos.py: _catalogo.csv, _resumen.csv, _detalle.csv, '
                    . '_errores.csv o _selecciones.json.',
            ], 422);
        }

        try {
            if ($tipo === 'selecciones') {
                $datos = $this->leerJson($rutaTmp, $entrada);
                $validacion = $this->validarFilas($tipo, $datos['filas'], $datos['columnas']);
                $total = count($datos['filas']);
            } else {
                // Streaming: una sola pasada, sin cargar el archivo en memoria.
                $columnas   = $this->leerCabecera($rutaTmp, $entrada);
                $validacion = $this->validarFilas($tipo, $this->filasCsv($rutaTmp, $entrada), $columnas);
                $total      = $validacion['total'];
            }
        } catch (\Throwable $e) {
            return response()->json(['message' => 'No se pudo leer el archivo: ' . $e->getMessage()], 422);
        }

        if ($total === 0) {
            return response()->json(['message' => 'El archivo no tiene filas de datos.'], 422);
        }

        // ¿Ya se importó exactamente este archivo?
        $previo = DB::table('digemid_import_batch')
            ->where('company_id', $cid)->where('hash_archivo', $hash)
            ->where('estado', 'ok')->orderByDesc('id')->first();

        // Se guarda para no obligar a subirlo dos veces. `putFileAs` copia en
        // streaming; file_get_contents traería los 450 MB a memoria.
        if (! $reusado) {
            $token = (string) Str::uuid();
            Storage::disk('local')->putFileAs(self::CARPETA, $file, $token);
        }

        return response()->json([
            'token'               => $token,
            'tipo_archivo'        => $tipo,
            'nombre_archivo'      => $nombre,
            'entrada'             => $entrada,
            'hash_archivo'        => $hash,
            'cantidad_filas'      => $total,
            'columnas_reconocidas' => $validacion['reconocidas'],
            'columnas_adicionales' => $validacion['adicionales'],
            'filas_validas'       => $validacion['validas'],
            'filas_invalidas'     => $validacion['invalidas'],
            'errores_muestra'     => array_slice($validacion['errores'], 0, 10),
            'fecha_captura'       => $validacion['fecha_captura'],
            'departamentos'       => $validacion['departamentos'],
            'productos'           => $validacion['productos'],
            'ya_importado'        => $previo ? [
                'batch_id' => $previo->id,
                'fecha'    => $previo->fecha_importacion,
                'aviso'    => 'Este archivo exacto ya se importó antes (mismo SHA-256). '
                    . 'Volver a importarlo crea un lote nuevo y duplica los precios en el histórico.',
            ] : null,
            'muestra'             => array_slice($validacion['muestra'], 0, self::MUESTRA),
        ]);
    }

    // ── Paso 2: importar ─────────────────────────────────────────────────────

    /**
     * POST /import — confirma la importación, POR TRAMOS.
     *
     * La primera llamada (sin `import_batch_id`) crea el lote y, si el archivo
     * viene comprimido, lo descomprime una sola vez a un temporal plano: sobre
     * ese plano se puede saltar por posición de byte, que es lo que permite
     * continuar donde quedó sin releer todo desde el principio.
     *
     * Cada llamada devuelve `siguiente_offset` y `terminado`; el navegador
     * repite hasta que termine, mostrando el avance.
     */
    public function import(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $request->validate([
            'token'          => 'required|string',
            'tipo_archivo'   => 'required|string',
            'nombre_archivo' => 'required|string',
        ]);

        $token   = $request->input('token');
        $tipo    = $request->input('tipo_archivo');
        $nombre  = $request->input('nombre_archivo');
        $entrada = $request->input('entrada') ?: null;
        $offset  = (int) $request->input('offset', 0);
        $batchId = (int) $request->input('import_batch_id', 0);

        $ruta = self::CARPETA . '/' . $token;
        if (! Storage::disk('local')->exists($ruta)) {
            return response()->json([
                'message' => 'El archivo analizado ya no está disponible. Vuelve a subirlo.',
            ], 410);
        }
        $rutaOriginal = Storage::disk('local')->path($ruta);

        // ── Continuación: validar que el lote es de esta empresa y no está
        //    corriendo ya. Dos importaciones en paralelo del mismo archivo se
        //    pisan, se ralentizan entre sí y duplican filas: pasó de verdad.
        if ($batchId) {
            $lote = DB::table('digemid_import_batch')->where('id', $batchId)->where('company_id', $cid)->first();
            if (! $lote)  return response()->json(['message' => 'Lote no encontrado.'], 404);
            if ($lote->estado === 'ok') {
                return response()->json(['message' => 'Ese lote ya terminó de importarse.'], 409);
            }
            if ($lote->estado === 'procesando') {
                return response()->json([
                    'message' => 'Ese lote ya se está importando en este momento. Espera a que termine '
                        . 'en vez de lanzarlo otra vez: dos importaciones en paralelo se duplican.',
                ], 409);
            }
        }

        // ── El plano: se descomprime UNA vez y se reutiliza en cada tramo.
        $rutaPlana = $rutaOriginal . '.plain';
        if ($tipo !== 'selecciones' && ! file_exists($rutaPlana)) {
            try {
                $this->aplanar($rutaOriginal, $entrada, $rutaPlana);
            } catch (\Throwable $e) {
                return response()->json(['message' => 'No se pudo preparar el archivo: ' . $e->getMessage()], 422);
            }
        }

        // ── Primera llamada: crear el lote.
        if (! $batchId) {
            $batchId = DB::table('digemid_import_batch')->insertGetId([
                'company_id'        => $cid,
                'nombre_archivo'    => $entrada ? ($nombre . ' → ' . basename($entrada)) : $nombre,
                'tipo_archivo'      => $tipo,
                'fecha_importacion' => now(),
                'cantidad_registros' => (int) $request->input('cantidad_filas', 0),
                'estado'            => 'procesando',
                'hash_archivo'      => hash_file('sha256', $rutaOriginal),
                'importado_por'     => optional($request->user())->id,
                'created_at'        => now(), 'updated_at' => now(),
            ]);
        } else {
            DB::table('digemid_import_batch')->where('id', $batchId)
                ->update(['estado' => 'procesando', 'updated_at' => now()]);
        }

        $fechas = [];
        $offsetFinal = $offset;

        try {
            if ($tipo === 'selecciones') {
                // El JSON de selecciones es chico: entra de una, sin tramos.
                $filas = $this->leerJson($rutaOriginal, $entrada)['filas'];
                $res = $this->{'importar' . ucfirst($tipo)}($cid, $batchId, $filas, $fechas);
                $terminado = true;
            } else {
                $filas = $this->filasDesde($rutaPlana, $offset, self::TRAMO, $offsetFinal, $terminado);
                $res = $this->{'importar' . ucfirst($tipo)}($cid, $batchId, $filas, $fechas);
            }
        } catch (\Throwable $e) {
            Log::error('digemid import: ' . $e->getMessage());
            DB::table('digemid_import_batch')->where('id', $batchId)->update([
                'estado' => 'error', 'mensaje' => $e->getMessage(), 'updated_at' => now(),
            ]);
            return response()->json([
                'message' => 'La importación falló: ' . $e->getMessage(),
                'import_batch_id' => $batchId,
            ], 500);
        }

        // Los acumulados se suman a lo que ya llevaba el lote.
        $lote = DB::table('digemid_import_batch')->where('id', $batchId)->first();
        $insertadosTotal = (int) $lote->cantidad_insertados + $res['insertados'];
        $erroresTotal    = (int) $lote->cantidad_rechazados + $res['errores'];

        DB::table('digemid_import_batch')->where('id', $batchId)->update([
            'cantidad_insertados' => $insertadosTotal,
            'cantidad_rechazados' => $erroresTotal,
            'fecha_captura_minima' => $fechas ? min($fechas) : $lote->fecha_captura_minima,
            'fecha_captura_maxima' => $fechas ? max($fechas) : $lote->fecha_captura_maxima,
            'estado'  => $terminado ? 'ok' : 'parcial',
            'updated_at' => now(),
        ]);

        if ($terminado) {
            Storage::disk('local')->delete($ruta);
            @unlink($rutaPlana);
        }

        return response()->json([
            'ok' => true,
            'import_batch_id'        => $batchId,
            'tipo_archivo'           => $tipo,
            'terminado'              => $terminado,
            'siguiente_offset'       => $terminado ? null : $offsetFinal,
            'procesadas_en_tramo'    => $res['insertados'] + $res['errores'],
            'registros_insertados'   => $insertadosTotal,
            'registros_actualizados' => 0,
            'registros_omitidos'     => $res['omitidos'],
            'registros_con_error'    => $erroresTotal,
            'mensaje' => $terminado
                ? 'Importación completada. El lote #' . $batchId . ' conserva estos datos con su fecha de '
                  . 'captura; reimportar el mismo archivo crea otro lote en vez de pisarlo.'
                : 'Tramo importado. Continúa con el siguiente.',
        ]);
    }

    /**
     * Descomprime (o copia) el archivo a un plano, en streaming.
     * Sobre un plano se puede usar fseek por bytes; sobre un .gz o un zip://
     * no, y sin eso cada tramo tendría que releer desde el inicio.
     */
    private function aplanar(string $origen, ?string $entrada, string $destino): void
    {
        $in = $this->abrir($origen, $entrada);
        $out = @fopen($destino, 'wb');
        if (! $out) { $this->cerrar($in); throw new \RuntimeException('No se pudo crear el temporal.'); }
        try {
            while (! feof($in)) {
                $buf = fread($in, 1 << 20);   // 1 MB por vuelta
                if ($buf === false || $buf === '') break;
                fwrite($out, $buf);
            }
        } finally {
            $this->cerrar($in);
            fclose($out);
        }
    }

    /**
     * Lee hasta $max filas desde la posición $offset del archivo PLANO.
     * Devuelve por referencia dónde quedó y si llegó al final.
     */
    private function filasDesde(string $ruta, int $offset, int $max, int &$offsetFinal, ?bool &$terminado = null): \Generator
    {
        $h = @fopen($ruta, 'rb');
        if (! $h) throw new \RuntimeException('No se pudo abrir el temporal.');

        try {
            // El encabezado se relee en cada tramo: es una línea y evita tener
            // que arrastrar las columnas entre peticiones.
            $columnas = $this->cabeceraDe($h);
            $nCols = count($columnas);

            if ($offset > 0) fseek($h, $offset);

            $n = 0;
            while ($n < $max && ($linea = fgets($h)) !== false) {
                $linea = rtrim($linea, "\r\n");
                if ($linea === '') continue;

                while (substr_count($linea, '"') % 2 !== 0) {
                    $sig = fgets($h);
                    if ($sig === false) break;
                    $linea .= "\n" . rtrim($sig, "\r\n");
                }

                $row = str_getcsv($linea, ',');
                if (count(array_filter($row, fn ($v) => trim((string) ($v ?? '')) !== '')) === 0) continue;

                $fila = [];
                for ($i = 0; $i < $nCols; $i++) {
                    $v = trim((string) ($row[$i] ?? ''));
                    $fila[$columnas[$i]] = $v === '' ? null : $v;
                }
                $n++;
                yield $fila;
            }

            $offsetFinal = ftell($h);
            $terminado = feof($h) || $n < $max;
        } finally {
            fclose($h);
        }
    }

    /**
     * Tablas donde un lote deja filas. El orden importa poco porque no hay FK
     * en cascada, pero se listan todas para que borrar un lote no deje huérfanas.
     */
    private const TABLAS_LOTE = [
        'digemid_precio_detalle',
        'digemid_precio_resumen',
        'digemid_catalogo',
        'digemid_seleccion_producto',
        'digemid_import_error',
    ];

    /**
     * DELETE /batches/{id} — borra un lote y TODO lo que trajo.
     *
     * Existe porque una importación equivocada (archivo repetido, departamento
     * que no era, prueba) no debería obligar a nadie a pedir que alguien entre
     * por SSH a correr un TRUNCATE. Es destructivo y no se puede deshacer, así
     * que el endpoint responde primero qué se va a borrar y solo ejecuta con
     * `confirmar=1`.
     */
    public function destroyBatch(Request $request, int $id)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $lote = DB::table('digemid_import_batch')->where('id', $id)->where('company_id', $cid)->first();
        if (! $lote) return response()->json(['message' => 'Lote no encontrado.'], 404);

        // Se cuenta SIEMPRE con el filtro de empresa: un id de lote ajeno no
        // debe poder arrastrarse filas de otra botica.
        $conteo = [];
        foreach (self::TABLAS_LOTE as $t) {
            $n = DB::table($t)->where('company_id', $cid)->where('import_batch_id', $id)->count();
            if ($n > 0) $conteo[$t] = $n;
        }
        $total = array_sum($conteo);

        if (! $request->boolean('confirmar')) {
            return response()->json([
                'requiere_confirmacion' => true,
                'lote'    => ['id' => $lote->id, 'nombre_archivo' => $lote->nombre_archivo,
                              'tipo_archivo' => $lote->tipo_archivo, 'fecha' => $lote->fecha_importacion],
                'a_borrar' => $conteo,
                'total'    => $total,
                'mensaje'  => "Se van a borrar {$total} registro(s) del lote #{$id}. No se puede deshacer.",
            ]);
        }

        DB::transaction(function () use ($cid, $id) {
            foreach (self::TABLAS_LOTE as $t) {
                DB::table($t)->where('company_id', $cid)->where('import_batch_id', $id)->delete();
            }
            DB::table('digemid_import_batch')->where('id', $id)->where('company_id', $cid)->delete();
        });

        Log::info("digemid: lote {$id} borrado por la empresa {$cid} ({$total} registros)");

        return response()->json([
            'ok' => true,
            'borrados' => $total,
            'detalle'  => $conteo,
            'mensaje'  => "Lote #{$id} eliminado: {$total} registro(s).",
        ]);
    }

    /** GET /batches — historial de lotes importados. */
    public function batches(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;

        $filas = DB::table('digemid_import_batch')
            ->where('company_id', $this->companyId())
            ->orderByDesc('id')->limit(50)->get();

        return response()->json(['items' => $filas]);
    }

    // ── Importadores por tipo ────────────────────────────────────────────────

    private function importarCatalogo(int $cid, int $batch, iterable $filas, array &$fechas): array
    {
        return $this->insertarPorBloques('digemid_catalogo', $cid, $batch, $filas,
            function (array $f) use ($cid, $batch) {
                $ranking = $this->entero($f['ranking'] ?? null);
                if (! $ranking || $ranking <= 0) throw new \RuntimeException('ranking inválido');
                return [
                    'company_id' => $cid, 'import_batch_id' => $batch,
                    'categoria' => $this->txt($f['categoria'] ?? null, 150) ?? '',
                    'consulta'  => $this->txt($f['consulta'] ?? null, 300) ?? '',
                    'producto'  => $this->txt($f['producto'] ?? null, 250) ?? '',
                    'ranking'   => $ranking,
                    'created_at' => now(), 'updated_at' => now(),
                ];
            });
    }

    private function importarSelecciones(int $cid, int $batch, iterable $filas, array &$fechas): array
    {
        return $this->insertarPorBloques('digemid_seleccion_producto', $cid, $batch, $filas,
            function (array $f) use ($cid, $batch) {
                $ranking = $this->entero($f['ranking'] ?? null);
                if (! $ranking || $ranking <= 0) throw new \RuntimeException('ranking inválido');
                return [
                    'company_id' => $cid, 'import_batch_id' => $batch,
                    'ranking'                    => $ranking,
                    'consulta_solicitada'        => $this->txt($f['consulta_solicitada'] ?? null, 300),
                    'consulta_utilizada'         => $this->txt($f['consulta_utilizada'] ?? null, 300),
                    'producto_referencial'       => $this->txt($f['producto_referencial'] ?? null, 250),
                    'categoria'                  => $this->txt($f['categoria'] ?? null, 150),
                    'codigo_grupo'               => $this->txt($f['codigo_grupo'] ?? null, 100),
                    'nombre_seleccionado'        => $this->txt($f['nombre_seleccionado'] ?? null, 300),
                    'concentracion_seleccionada' => $this->txt($f['concentracion_seleccionada'] ?? null, 150),
                    'forma_seleccionada'         => $this->txt($f['forma_seleccionada'] ?? null, 250),
                    'cod_grupo_ff'               => $this->txt($f['codGrupoFF'] ?? $f['cod_grupo_ff'] ?? null, 50),
                    'puntaje'                    => $this->decimal($f['puntaje'] ?? null, false),
                    'candidato'                  => isset($f['candidato']) ? json_encode($f['candidato']) : null,
                    'created_at' => now(), 'updated_at' => now(),
                ];
            });
    }

    private function importarDetalle(int $cid, int $batch, iterable $filas, array &$fechas): array
    {
        // Columnas conocidas: todo lo demás se guarda en datos_adicionales.
        $propias = [
            '_ranking', '_categoria', '_consulta_solicitada', '_producto_referencial',
            '_producto_seleccionado', '_concentracion_seleccionada', '_forma_seleccionada',
            '_codigo_grupo', '_cod_grupo_ff', '_departamento_codigo', '_departamento_nombre',
            '_pagina', '_fecha_captura',
            'nombreComercial', 'nombreProducto', 'nombreSustancia', 'concent',
            'nombreFormaFarmaceutica', 'nombreLaboratorio', 'departamento', 'provincia',
            'distrito', 'precio1', 'precio2', 'codProdE', 'codEstab',
        ];

        return $this->insertarPorBloques('digemid_precio_detalle', $cid, $batch, $filas,
            function (array $f) use ($cid, $batch, $propias, &$fechas) {
                $fecha = $this->fechaIso($f['_fecha_captura'] ?? null);
                if ($fecha) $fechas[] = $fecha;

                $extra = array_diff_key($f, array_flip($propias));
                $extra = array_filter($extra, fn ($v) => $v !== null && $v !== '');

                return [
                    'company_id' => $cid, 'import_batch_id' => $batch,
                    'ranking'                    => $this->entero($f['_ranking'] ?? null),
                    'categoria'                  => $this->txt($f['_categoria'] ?? null, 150),
                    'consulta_solicitada'        => $this->txt($f['_consulta_solicitada'] ?? null, 300),
                    'producto_referencial'       => $this->txt($f['_producto_referencial'] ?? null, 250),
                    'producto_seleccionado'      => $this->txt($f['_producto_seleccionado'] ?? null, 300),
                    'concentracion_seleccionada' => $this->txt($f['_concentracion_seleccionada'] ?? null, 150),
                    'forma_seleccionada'         => $this->txt($f['_forma_seleccionada'] ?? null, 250),
                    'codigo_grupo'               => $this->txt($f['_codigo_grupo'] ?? null, 100),
                    'cod_grupo_ff'               => $this->txt($f['_cod_grupo_ff'] ?? null, 50),
                    // Código de 2 caracteres COMO TEXTO: '01' no es 1.
                    'departamento_codigo'        => $this->codigoDepartamento($f['_departamento_codigo'] ?? null),
                    'departamento_nombre'        => $this->txt($f['_departamento_nombre'] ?? null, 100),
                    'pagina'                     => $this->entero($f['_pagina'] ?? null),
                    'fecha_captura'              => $fecha,
                    'nombre_comercial'           => $this->txt($f['nombreComercial'] ?? null, 400),
                    'nombre_producto'            => $this->txt($f['nombreProducto'] ?? null, 400),
                    'nombre_sustancia'           => $this->txt($f['nombreSustancia'] ?? null, 400),
                    'concent'                    => $this->txt($f['concent'] ?? null, 150),
                    'nombre_forma_farmaceutica'  => $this->txt($f['nombreFormaFarmaceutica'] ?? null, 250),
                    'nombre_laboratorio'         => $this->txt($f['nombreLaboratorio'] ?? null, 300),
                    'departamento'               => $this->txt($f['departamento'] ?? null, 100),
                    'provincia'                  => $this->txt($f['provincia'] ?? null, 100),
                    'distrito'                   => $this->txt($f['distrito'] ?? null, 100),
                    'precio1'                    => $this->decimal($f['precio1'] ?? null),
                    'precio2'                    => $this->decimal($f['precio2'] ?? null),
                    'cod_prod_e'                 => $this->txt($f['codProdE'] ?? null, 100),
                    'cod_estab'                  => $this->txt($f['codEstab'] ?? null, 100),
                    'datos_adicionales'          => $extra ? json_encode($extra) : null,
                    'created_at' => now(), 'updated_at' => now(),
                ];
            });
    }

    private function importarResumen(int $cid, int $batch, iterable $filas, array &$fechas): array
    {
        return $this->insertarPorBloques('digemid_precio_resumen', $cid, $batch, $filas,
            function (array $f) use ($cid, $batch, &$fechas) {
                $ranking = $this->entero($f['ranking'] ?? null);
                if (! $ranking || $ranking <= 0) throw new \RuntimeException('ranking inválido');

                $fecha = $this->fechaIso($f['fecha_captura'] ?? null);
                if ($fecha) $fechas[] = $fecha;

                $fila = [
                    'company_id' => $cid, 'import_batch_id' => $batch,
                    'ranking'                    => $ranking,
                    'categoria'                  => $this->txt($f['categoria'] ?? null, 150),
                    'cod_grupo_ff'               => $this->txt($f['cod_grupo_ff'] ?? null, 50),
                    'codigo_grupo'               => $this->txt($f['codigo_grupo'] ?? null, 100),
                    'concentracion_seleccionada' => $this->txt($f['concentracion_seleccionada'] ?? null, 150),
                    'consulta_solicitada'        => $this->txt($f['consulta_solicitada'] ?? null, 300),
                    'departamento_codigo'        => $this->codigoDepartamento($f['departamento_codigo'] ?? null),
                    'departamento_nombre'        => $this->txt($f['departamento_nombre'] ?? null, 100),
                    'establecimientos'           => $this->entero($f['establecimientos'] ?? null),
                    'estado'                     => $this->txt($f['estado'] ?? null, 20),
                    'extraccion_completa'        => $this->siNo($f['extraccion_completa'] ?? null),
                    'fecha_captura'              => $fecha,
                    'forma_seleccionada'         => $this->txt($f['forma_seleccionada'] ?? null, 250),
                    'ofertas_extraidas'          => $this->entero($f['ofertas_extraidas'] ?? null),
                    'paginas_extraidas'          => $this->entero($f['paginas_extraidas'] ?? null),
                    'producto_referencial'       => $this->txt($f['producto_referencial'] ?? null, 250),
                    'producto_seleccionado'      => $this->txt($f['producto_seleccionado'] ?? null, 300),
                    'total_reportado_digemid'    => $this->entero($f['total_reportado_digemid'] ?? null),
                    'created_at' => now(), 'updated_at' => now(),
                ];
                foreach (['precio1', 'precio2'] as $p) {
                    $fila[$p . '_cantidad'] = $this->entero($f[$p . '_cantidad'] ?? null);
                    foreach (['maximo', 'mediana', 'minimo', 'promedio'] as $m) {
                        $fila[$p . '_' . $m] = $this->decimal($f[$p . '_' . $m] ?? null);
                    }
                }
                return $fila;
            });
    }

    private function importarErrores(int $cid, int $batch, iterable $filas, array &$fechas): array
    {
        return $this->insertarPorBloques('digemid_import_error', $cid, $batch, $filas,
            function (array $f) use ($cid, $batch) {
                return [
                    'company_id' => $cid, 'import_batch_id' => $batch,
                    'ranking'   => $this->entero($f['ranking'] ?? null),
                    'producto'  => $this->txt($f['producto'] ?? null, 250),
                    'consulta'  => $this->txt($f['consulta'] ?? null, 300),
                    'categoria' => $this->txt($f['categoria'] ?? null, 150),
                    'error'     => $f['error'] ?? null,
                    'created_at' => now(), 'updated_at' => now(),
                ];
            });
    }

    /**
     * Inserta por bloques, cada bloque en su transacción.
     *
     * Una fila mala NO tumba el archivo: se registra en digemid_import_error
     * con su número de línea y el resto sigue. `insertOrIgnore` hace que
     * reintentar la misma importación no duplique (las claves únicas incluyen
     * el lote).
     */
    private function insertarPorBloques(string $tabla, int $cid, int $batch, iterable $filas, callable $mapear): array
    {
        $insertados = 0; $omitidos = 0; $errores = 0;
        $buffer = []; $problemas = [];
        $n = -1;
        // Con COPY conviene un bloque grande; con INSERT clásico, el de siempre.
        $bloque = $this->copyDisponible() ? self::BLOQUE_COPY : self::BLOQUE;

        foreach ($filas as $f) {
            $n++;
            try {
                $buffer[] = $mapear($f);
            } catch (\Throwable $e) {
                $errores++;
                $problemas[] = [
                    'company_id' => $cid, 'import_batch_id' => $batch,
                    'fila_archivo' => $n + 2,   // +2: encabezado y base 1
                    'error' => $e->getMessage(),
                    'detalle_fila' => mb_substr(json_encode($f, JSON_UNESCAPED_UNICODE), 0, 1000),
                    'created_at' => now(), 'updated_at' => now(),
                ];
                continue;
            }

            if (count($buffer) >= $bloque) {
                $insertados += $this->volcar($tabla, $buffer, $omitidos);
                $buffer = [];
            }
            // Los errores también se vuelcan: en un archivo malo podrían ser
            // cientos de miles y acumularlos reventaría la memoria igual.
            if (count($problemas) >= self::BLOQUE && $tabla !== 'digemid_import_error') {
                DB::table('digemid_import_error')->insert($problemas);
                $problemas = [];
            }
        }
        if ($buffer) $insertados += $this->volcar($tabla, $buffer, $omitidos);

        if ($problemas && $tabla !== 'digemid_import_error') {
            foreach (array_chunk($problemas, self::BLOQUE) as $chunk) {
                DB::table('digemid_import_error')->insert($chunk);
            }
        }

        return compact('insertados', 'omitidos', 'errores');
    }

    /** Staging temporales ya creadas en esta petición (una por tabla). */
    private array $stagingCreadas = [];

    /** ¿La conexión soporta COPY? (PostgreSQL vía pdo_pgsql). */
    private function copyDisponible(): bool
    {
        try {
            return DB::connection()->getDriverName() === 'pgsql'
                && method_exists(DB::connection()->getPdo(), 'pgsqlCopyFromArray');
        } catch (\Throwable $e) {
            return false;
        }
    }

    private function volcar(string $tabla, array $buffer, int &$omitidos): int
    {
        $antes = count($buffer);
        if (! $antes) return 0;

        if (! $this->copyDisponible()) {
            // Camino clásico (tests / otra BD): insertOrIgnore por bloque.
            return DB::transaction(function () use ($tabla, $buffer, $antes, &$omitidos) {
                $n = DB::table($tabla)->insertOrIgnore($buffer);
                $omitidos += max(0, $antes - $n);
                return $n;
            });
        }

        // ── COPY: staging temporal SIN índices → un solo INSERT…SELECT.
        //
        // El grueso del costo de insertar 900 mil filas no era leer el CSV sino
        // mantener los ~12 índices de la tabla real INSERT a INSERT. COPY mete
        // el bloque a una tabla temporal sin índices casi a velocidad de disco,
        // y el INSERT…SELECT final hace el mantenimiento de índices en masa.
        // ON CONFLICT DO NOTHING conserva la semántica de insertOrIgnore: un
        // reintento del mismo tramo no duplica (la clave única incluye el lote).
        $stg  = 'stg_' . $tabla;
        $cols = array_keys($buffer[0]);
        $listaCols = implode(', ', $cols);

        if (! in_array($tabla, $this->stagingCreadas, true)) {
            // TEMP: privada de esta conexión; muere sola al cerrar la petición.
            DB::statement("CREATE TEMP TABLE IF NOT EXISTS {$stg} (LIKE {$tabla} INCLUDING DEFAULTS)");
            // Sin id: el definitivo lo genera la tabla real, y así la staging
            // no consume números de la secuencia.
            DB::statement("ALTER TABLE {$stg} DROP COLUMN IF EXISTS id");
            $this->stagingCreadas[] = $tabla;
        }

        $lineas = [];
        foreach ($buffer as $fila) {
            $campos = [];
            foreach ($cols as $c) $campos[] = $this->campoCopy($fila[$c] ?? null);
            $lineas[] = implode("\t", $campos) . "\n";
        }

        return DB::transaction(function () use ($tabla, $stg, $lineas, $listaCols, $antes, &$omitidos) {
            // Menos fsync por transacción: si el proceso muere, el tramo se
            // relanza desde su offset, así que no se pierde nada irrecuperable.
            DB::statement('SET LOCAL synchronous_commit TO off');
            DB::statement("TRUNCATE {$stg}");

            $pdo = DB::connection()->getPdo();
            // "\\\\N" → E'\\N' en el COPY: el marcador estándar de NULL.
            if (! $pdo->pgsqlCopyFromArray($stg, $lineas, "\t", "\\\\N", $listaCols)) {
                throw new \RuntimeException("COPY hacia {$stg} falló.");
            }

            $n = DB::affectingStatement(
                "INSERT INTO {$tabla} ({$listaCols}) SELECT {$listaCols} FROM {$stg} ON CONFLICT DO NOTHING"
            );
            $omitidos += max(0, $antes - $n);
            return $n;
        });
    }

    /**
     * Un valor → campo del formato texto de COPY.
     * NULL es \N; y se escapan \, tab y saltos de línea, que son los únicos
     * caracteres con significado en ese formato.
     */
    private function campoCopy($v): string
    {
        if ($v === null) return '\N';
        if ($v instanceof \DateTimeInterface) $v = $v->format('Y-m-d H:i:sP');
        return str_replace(
            ["\\", "\r", "\n", "\t"],
            ['\\\\', '\\r', '\\n', '\\t'],
            (string) $v
        );
    }

    // ── Lectura de archivos ──────────────────────────────────────────────────

    /** Detecta el tipo por sufijo del nombre y, si no, por los encabezados. */
    private function detectarTipo(string $nombre, string $ruta, ?string $entrada = null): ?string
    {
        // Si viene de un ZIP, el nombre que importa es el del archivo interno:
        // el ZIP puede llamarse "archivos.zip" y no decir nada del contenido.
        $n = mb_strtolower($entrada ? basename($entrada) : $nombre);
        foreach (['catalogo', 'resumen', 'detalle', 'errores', 'selecciones'] as $t) {
            if (str_contains($n, '_' . $t)) return $t;
        }
        // .json y .json.gz son selecciones; el resto se decide por encabezados.
        if (str_ends_with($n, '.json') || str_ends_with($n, '.json.gz')) return 'selecciones';

        try {
            $cab = $this->leerCabecera($ruta, $entrada);
        } catch (\Throwable $e) { return null; }
        if (! $cab) return null;

        foreach (self::FIRMAS as $tipo => $obligatorias) {
            $faltan = array_diff($obligatorias, $cab);
            if (! $faltan) return $tipo;
        }
        return null;
    }

    /**
     * Abre el archivo, transparente a gzip.
     *
     * Un `_detalle.csv` nacional pesa cientos de MB y comprimido baja ~10 veces.
     * Aceptar .gz convierte una subida de 450 MB en una de 45, que es la
     * diferencia entre viable e inviable por una conexión normal.
     */
    private function abrir(string $ruta, ?string $entrada = null)
    {
        $formato = $this->formatoDe($ruta);

        if ($formato === 'zip') {
            $entrada = $entrada ?: (self::entradasZip($ruta)[0]['nombre'] ?? null);
            if (! $entrada) throw new \RuntimeException('El ZIP no contiene ningún archivo importable.');
            // El wrapper zip:// lee la entrada descomprimiéndola al vuelo, así
            // que un ZIP grande tampoco se materializa en memoria ni en disco.
            $h = @fopen('zip://' . $ruta . '#' . $entrada, 'rb');
            if (! $h) throw new \RuntimeException("No se pudo leer «{$entrada}» dentro del ZIP.");
            return $h;
        }

        $h = ($formato === 'gzip') ? @gzopen($ruta, 'rb') : @fopen($ruta, 'rb');
        if (! $h) throw new \RuntimeException('No se pudo abrir el archivo.');
        return $h;
    }

    /** Reconoce el envoltorio por sus bytes mágicos, no por la extensión. */
    private function formatoDe(string $ruta): string
    {
        $h = @fopen($ruta, 'rb');
        if (! $h) throw new \RuntimeException('No se pudo abrir el archivo.');
        $magia = fread($h, 4);
        fclose($h);

        if (str_starts_with($magia, "\x1f\x8b")) return 'gzip';
        // PK\x03\x04 es un ZIP con contenido; PK\x05\x06 es un ZIP vacío.
        if (str_starts_with($magia, "PK\x03\x04")) return 'zip';
        if (str_starts_with($magia, "PK\x05\x06")) throw new \RuntimeException('El ZIP está vacío.');
        return 'plano';
    }

    /**
     * Archivos importables dentro de un ZIP.
     *
     * Se ignora la basura que mete el compresor de macOS (__MACOSX/, ._algo) y
     * las carpetas: si no, el usuario comprime sus cinco CSV desde Finder y el
     * importador elige un archivo de metadatos en vez de sus datos.
     */
    private static function entradasZip(string $ruta): array
    {
        $zip = new \ZipArchive();
        if ($zip->open($ruta) !== true) throw new \RuntimeException('No se pudo abrir el ZIP.');

        $out = [];
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $st = $zip->statIndex($i);
            $nombre = $st['name'] ?? '';
            if ($nombre === '' || str_ends_with($nombre, '/')) continue;
            $base = basename($nombre);
            if (str_starts_with($nombre, '__MACOSX/') || str_starts_with($base, '._')) continue;
            if (! preg_match('/\.(csv|json)$/i', $base)) continue;
            $out[] = ['nombre' => $nombre, 'bytes' => (int) ($st['size'] ?? 0)];
        }
        $zip->close();
        return $out;
    }

    /** Solo los encabezados, sin recorrer el archivo entero. */
    private function leerCabecera(string $ruta, ?string $entrada = null): array
    {
        $h = $this->abrir($ruta, $entrada);
        $columnas = $this->cabeceraDe($h);
        $this->cerrar($h);
        return $columnas;
    }

    private function cabeceraDe($h): array
    {
        // utf-8-sig: el BOM se descarta o se pegaría al primer encabezado.
        $primera = fgets($h);
        if ($primera === false) throw new \RuntimeException('El archivo está vacío.');
        if (str_starts_with($primera, "\xEF\xBB\xBF")) $primera = substr($primera, 3);
        $columnas = str_getcsv(rtrim($primera, "\r\n"), ',');
        if (! $columnas) throw new \RuntimeException('El archivo no tiene encabezados.');
        return array_map(fn ($c) => trim((string) ($c ?? '')), $columnas);
    }

    private function cerrar($h): void
    {
        // gzopen y fopen devuelven recursos distintos según la versión de PHP;
        // gzclose sirve para ambos casos abiertos con gzopen.
        if (is_resource($h)) { @fclose($h); return; }
        @gzclose($h);
    }

    /**
     * Recorre el CSV fila por fila SIN materializarlo en memoria.
     *
     * Antes esto devolvía un array con todas las filas: con un archivo de 450 MB
     * eso son varios GB de arrays de PHP y el proceso muere contra memory_limit.
     * Como generador, la memoria usada no depende del tamaño del archivo.
     *
     * @return \Generator<int, array>
     */
    private function filasCsv(string $ruta, ?string $entrada = null): \Generator
    {
        $h = $this->abrir($ruta, $entrada);
        try {
            $columnas = $this->cabeceraDe($h);
            $nCols = count($columnas);

            while (($linea = fgets($h)) !== false) {
                $linea = rtrim($linea, "\r\n");
                if ($linea === '') continue;

                // Un campo entrecomillado puede contener saltos de línea: se
                // siguen leyendo líneas hasta cerrar las comillas.
                while (substr_count($linea, '"') % 2 !== 0) {
                    $sig = fgets($h);
                    if ($sig === false) break;
                    $linea .= "\n" . rtrim($sig, "\r\n");
                }

                $row = str_getcsv($linea, ',');
                if (count(array_filter($row, fn ($v) => trim((string) ($v ?? '')) !== '')) === 0) continue;

                $fila = [];
                for ($i = 0; $i < $nCols; $i++) {
                    $v = trim((string) ($row[$i] ?? ''));
                    $fila[$columnas[$i]] = $v === '' ? null : $v;   // vacío → NULL
                }
                yield $fila;
            }
        } finally {
            $this->cerrar($h);
        }
    }

    private function leerJson(string $ruta, ?string $entrada = null): array
    {
        // El JSON de selecciones es chico (una fila por producto del top),
        // así que aquí sí cabe entero en memoria. Igual se acepta .gz.
        $h = $this->abrir($ruta, $entrada);
        $raw = stream_get_contents($h);
        $this->cerrar($h);
        if (str_starts_with($raw, "\xEF\xBB\xBF")) $raw = substr($raw, 3);
        $data = json_decode($raw, true);
        if (! is_array($data)) throw new \RuntimeException('El JSON no es un arreglo válido.');
        $columnas = $data ? array_keys((array) $data[0]) : [];
        return ['columnas' => $columnas, 'filas' => $data];
    }

    // ── Validación para la previsualización ──────────────────────────────────

    /**
     * Recorre las filas UNA vez y arma la previsualización.
     *
     * `$filas` puede ser un array (JSON de selecciones) o un generador (CSV en
     * streaming): con `iterable` sirve para los dos y nunca se materializa.
     *
     * Ojo con los conteos de distintos: en un archivo nacional hay millones de
     * filas, y guardar cada producto distinto en un array sería recrear el
     * problema de memoria que este método existe para evitar. Por eso se topan.
     */
    private function validarFilas(string $tipo, iterable $filas, array $columnas): array
    {
        $conocidas = $this->columnasConocidas($tipo);
        $reconocidas = array_values(array_intersect($columnas, $conocidas));
        $adicionales = array_values(array_diff($columnas, $conocidas));

        $errores = []; $validas = 0; $invalidas = 0; $muestra = [];
        $deptos = []; $productos = []; $fMin = null; $fMax = null;

        $campoRanking = $tipo === 'detalle' ? '_ranking' : 'ranking';
        $campoFecha   = $tipo === 'detalle' ? '_fecha_captura' : 'fecha_captura';
        $campoDepto   = $tipo === 'detalle' ? '_departamento_codigo' : 'departamento_codigo';
        // Cada archivo llama distinto al producto; sin esto el conteo de la
        // previsualización salía 0 en resumen y selecciones.
        $campoProd = [
            'detalle'     => 'nombreProducto',
            'resumen'     => 'producto_referencial',
            'selecciones' => 'producto_referencial',
        ][$tipo] ?? 'producto';

        $n = -1;
        foreach ($filas as $f) {
            $n++;
            $f = (array) $f;
            $problemas = [];

            if (array_key_exists($campoRanking, $f)) {
                $r = $this->entero($f[$campoRanking] ?? null);
                if ($r === null || $r <= 0) $problemas[] = 'ranking debe ser un entero mayor que cero';
            }
            if ($tipo === 'resumen' && ! in_array($this->siNo($f['extraccion_completa'] ?? null), ['SI', 'NO', null], true)) {
                $problemas[] = 'extraccion_completa solo acepta SI o NO';
            }
            foreach (['precio1', 'precio2'] as $p) {
                if (isset($f[$p]) && $f[$p] !== null && $this->decimal($f[$p]) === null && (float) str_replace(',', '.', (string) $f[$p]) > 0) {
                    $problemas[] = "$p no es un número válido";
                }
            }

            if ($problemas) {
                $invalidas++;
                // Se guardan solo las primeras para mostrar; el conteo es total.
                if (count($errores) < 50) $errores[] = ['fila' => $n + 2, 'motivos' => $problemas];
            } else {
                $validas++;
            }

            // Los departamentos son 25; los productos, potencialmente millones.
            if (! empty($f[$campoDepto])) $deptos[$this->codigoDepartamento($f[$campoDepto])] = true;
            if (! empty($f[$campoProd]) && count($productos) < self::TOPE_DISTINTOS) {
                $productos[mb_substr((string) $f[$campoProd], 0, 120)] = true;
            }
            if (! empty($f[$campoFecha])) {
                $fc = $this->fechaIso($f[$campoFecha]);
                if ($fc) {
                    if ($fMin === null || $fc < $fMin) $fMin = $fc;
                    if ($fMax === null || $fc > $fMax) $fMax = $fc;
                }
            }

            if (count($muestra) < self::MUESTRA) $muestra[] = $f;
        }

        return [
            'reconocidas'   => $reconocidas,
            'adicionales'   => $adicionales,
            'total'         => $n + 1,
            'validas'       => $validas,
            'invalidas'     => $invalidas,
            'errores'       => $errores,
            'muestra'       => $muestra,
            'departamentos' => array_values(array_filter(array_keys($deptos))),
            'productos'     => count($productos),
            'productos_topado' => count($productos) >= self::TOPE_DISTINTOS,
            'fecha_captura' => $fMin ? ['desde' => $fMin, 'hasta' => $fMax] : null,
        ];
    }

    private function columnasConocidas(string $tipo): array
    {
        switch ($tipo) {
            case 'catalogo':   return ['categoria', 'consulta', 'producto', 'ranking'];
            case 'errores':    return ['categoria', 'consulta', 'error', 'producto', 'ranking'];
            case 'selecciones': return ['ranking', 'consulta_solicitada', 'consulta_utilizada', 'producto_referencial',
                'categoria', 'codigo_grupo', 'nombre_seleccionado', 'concentracion_seleccionada',
                'forma_seleccionada', 'codGrupoFF', 'puntaje', 'candidato'];
            case 'resumen':
                $c = ['categoria', 'cod_grupo_ff', 'codigo_grupo', 'concentracion_seleccionada', 'consulta_solicitada',
                    'departamento_codigo', 'departamento_nombre', 'establecimientos', 'estado', 'extraccion_completa',
                    'fecha_captura', 'forma_seleccionada', 'ofertas_extraidas', 'paginas_extraidas',
                    'producto_referencial', 'producto_seleccionado', 'ranking', 'total_reportado_digemid'];
                foreach (['precio1', 'precio2'] as $p) {
                    foreach (['cantidad', 'maximo', 'mediana', 'minimo', 'promedio'] as $m) $c[] = $p . '_' . $m;
                }
                return $c;
            case 'detalle':
                return ['_ranking', '_categoria', '_consulta_solicitada', '_producto_referencial',
                    '_producto_seleccionado', '_concentracion_seleccionada', '_forma_seleccionada',
                    '_codigo_grupo', '_cod_grupo_ff', '_departamento_codigo', '_departamento_nombre',
                    '_pagina', '_fecha_captura', 'nombreComercial', 'nombreProducto', 'nombreSustancia',
                    'concent', 'nombreFormaFarmaceutica', 'nombreLaboratorio', 'departamento', 'provincia',
                    'distrito', 'precio1', 'precio2', 'codProdE', 'codEstab'];
        }
        return [];
    }

    // ── Conversores ──────────────────────────────────────────────────────────

    private function txt($v, int $max): ?string
    {
        if ($v === null) return null;
        $s = trim((string) $v);
        return $s === '' ? null : mb_substr($s, 0, $max);
    }

    private function entero($v): ?int
    {
        if ($v === null || $v === '') return null;
        if (! is_numeric(str_replace([',', ' '], ['.', ''], (string) $v))) return null;
        return (int) round((float) str_replace(',', '.', (string) $v));
    }

    /** Acepta punto o coma decimal. Precio ≤ 0 → NULL (no es un precio). */
    private function decimal($v, bool $soloPositivo = true): ?float
    {
        if ($v === null || $v === '') return null;
        $s = str_replace([' ', 'S/', 'S/.'], '', (string) $v);
        // Si trae ambos, la coma es separador de miles: "1,234.56".
        $s = (substr_count($s, ',') && substr_count($s, '.'))
            ? str_replace(',', '', $s)
            : str_replace(',', '.', $s);
        if (! is_numeric($s)) return null;
        $n = (float) $s;
        if ($soloPositivo && $n <= 0) return null;
        return round($n, 4);
    }

    /** Código de departamento SIEMPRE como texto de 2: '01' ≠ 1. */
    private function codigoDepartamento($v): ?string
    {
        if ($v === null || $v === '') return null;
        return str_pad(substr(preg_replace('/\D/', '', (string) $v), 0, 2), 2, '0', STR_PAD_LEFT);
    }

    private function siNo($v): ?string
    {
        if ($v === null || $v === '') return null;
        $s = mb_strtoupper(trim((string) $v));
        return in_array($s, ['SI', 'SÍ', 'S', 'TRUE', '1'], true) ? 'SI'
            : (in_array($s, ['NO', 'N', 'FALSE', '0'], true) ? 'NO' : null);
    }

    private function fechaIso($v): ?string
    {
        if (! $v) return null;
        try { return \Carbon\Carbon::parse((string) $v)->toIso8601String(); }
        catch (\Throwable $e) { return null; }
    }
}
