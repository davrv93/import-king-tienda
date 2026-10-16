<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Precios de Mercado (market-prices)
 *
 * Compara TU precio de venta contra lo que reportan las demás boticas de tu
 * distrito al Observatorio Peruano de Productos Farmacéuticos del MINSA.
 *
 * De dónde sale el dato: de los archivos que produce `digemid_top_productos.py`
 * y que se cargan en «Importar precios DIGEMID» (DigemidImportController). Este
 * controlador NO importa nada: empareja lo importado con el catálogo propio
 * (`match`) y arma el reporte (`report`). Antes tenía además un importador de
 * Excel manual; se quitó al quedar dos caminos para lo mismo en dos pantallas,
 * que es peor que uno solo aunque sea menos flexible.
 *
 * Dos honestidades que el código sostiene a propósito:
 *  1. El emparejamiento producto↔producto es una INFERENCIA. Viaja con su
 *     confianza y la vista la muestra; por defecto los agregados solo usan
 *     coincidencias de confianza alta o media.
 *  2. La cobertura del observatorio depende de que cada botica reporte. Si en
 *     tu distrito reportan cuatro, la "mediana de mercado" es ruido — y se
 *     dice, en vez de dibujar una comparación que no aguanta.
 */
class MarketPricesController extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG     = 'market-prices';
    private const APP_NAME = 'Precios de Mercado';

    /** Mínimo de boticas distintas para que un agregado signifique algo. */
    private const MIN_ESTABLECIMIENTOS = 5;

    /** Precio más viejo que esto ya no compara de igual a igual. */
    private const DIAS_FRESCURA = 180;

    // ── 1. Qué consultar ─────────────────────────────────────────────────────

    /**
     * GET /config — ubigeo y distrito de la empresa, más los productos que
     * conviene buscar en el observatorio (los más vendidos: son los que mueven
     * la aguja y los que hay que tener bien preciados). La vista lo usa para
     * redactar las instrucciones de descarga.
     */
    public function config(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $empresa = DB::table('companies')->where('id', $cid)->first();
        $limite  = max(1, min(60, (int) $request->query('limit', 25)));

        $productos = DB::select(
            "SELECT p.id, p.name, COALESCE(p.price,0) AS precio,
                    COALESCE(SUM(si.qty),0) AS unidades
               FROM products p
               LEFT JOIN sale_items si ON si.product_id = p.id
               LEFT JOIN sales s ON s.id = si.sale_id AND {$this->notVoid('s')}
                     AND s.created_at >= NOW() - INTERVAL '6 months'
              WHERE p.company_id = ? AND {$this->notService('p')}
                AND COALESCE(p.price,0) > 0
              GROUP BY p.id, p.name, p.price
              ORDER BY unidades DESC, p.name ASC
              LIMIT ?",
            [$cid, $limite]
        );

        return response()->json([
            'ubigeo'    => $empresa->ubigeo ?? null,
            'distrito'  => $empresa->distrito ?? null,
            'provincia' => $empresa->provincia ?? null,
            'productos' => array_map(fn ($p) => [
                'id'       => (int) $p->id,
                'nombre'   => $p->name,
                'precio'   => round((float) $p->precio, 2),
                // Lo que se manda al buscador del observatorio: sin marca ni
                // presentación, que es lo que confunde al autocomplete.
                'busqueda' => $this->terminoBusqueda($p->name),
            ], $productos),
        ]);
    }

    /**
     * POST /match — asocia los precios importados de DIGEMID con TUS productos.
     *
     * La importación deja `product_id` en null a propósito: cargar el archivo y
     * decidir a qué producto tuyo corresponde cada fila son dos cosas distintas,
     * y la segunda es una INFERENCIA por nombre y concentración. Separarlas
     * permite reimportar sin re-emparejar y, sobre todo, volver a emparejar
     * cuando cambie tu catálogo, sin volver a subir 450 MB.
     */
    public function match(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        // Un archivo nacional deja ~1M de filas y miles de nombres distintos:
        // sin tope de tiempo el worker moría a media faena (502 real).
        @set_time_limit(300);

        $propios = DB::select(
            "SELECT id, name FROM products
              WHERE company_id = ? AND {$this->notService('products')} AND COALESCE(price,0) > 0",
            [$cid]
        );
        if (! $propios) {
            return response()->json(['message' => 'No hay productos con precio en tu catálogo.'], 422);
        }

        // Índices por raíz y por palabra. Antes cada nombre del observatorio
        // recorría TODO el catálogo con regex (~14 millones de preg_match para
        // 5.000 nombres × 2.800 productos) y la petición moría por memoria y
        // tiempo. Con el índice invertido, cada nombre solo mira sus candidatos.
        $indice = []; $porRaiz = []; $porPalabra = [];
        foreach ($propios as $i => $p) {
            $norm = $this->normalizar($p->name);
            $indice[$i] = ['id' => (int) $p->id, 'norm' => $norm, 'name' => $p->name];
            $palabras = preg_split('/[^A-Z0-9]+/', $norm, -1, PREG_SPLIT_NO_EMPTY) ?: [];
            if (($palabras[0] ?? '') !== '') $porRaiz[$palabras[0]][] = $i;
            foreach (array_unique($palabras) as $w) {
                if (mb_strlen($w) >= 4) $porPalabra[$w][] = $i;
            }
        }

        // Se empareja por nombre DISTINTO, no fila por fila: un archivo trae el
        // mismo producto repetido en cientos de boticas y resolverlo una vez por
        // nombre convierte un millón de inferencias en unos pocos miles.
        $nombres = DB::select(
            "SELECT nombre_producto, concent, COUNT(*) AS filas
               FROM digemid_precio_detalle
              WHERE company_id = ? AND nombre_producto IS NOT NULL
              GROUP BY nombre_producto, concent",
            [$cid]
        );

        $mapa = []; $emparejados = 0; $sinMatch = 0; $filasTocadas = 0;
        foreach ($nombres as $n) {
            [$pid, $conf] = $this->emparejar($n->nombre_producto, $n->concent, $indice, $porRaiz, $porPalabra);
            $mapa[] = [$n->nombre_producto, $n->concent, $pid, $conf];
            if ($pid) { $emparejados++; $filasTocadas += (int) $n->filas; } else { $sinMatch++; }
        }

        // La escritura va en UN solo UPDATE con join contra una tabla temporal.
        // Antes era un UPDATE por nombre — miles de barridos de una tabla de
        // ~1M de filas sin índice por nombre — y ahí se iba la hora entera.
        DB::transaction(function () use ($cid, $mapa) {
            DB::statement('CREATE TEMP TABLE tmp_mp_match (nombre text, concent text, pid bigint, conf text) ON COMMIT DROP');
            foreach (array_chunk($mapa, 1000) as $chunk) {
                $values = []; $binds = [];
                foreach ($chunk as $m) { $values[] = '(?,?,?,?)'; array_push($binds, ...$m); }
                DB::insert('INSERT INTO tmp_mp_match VALUES ' . implode(',', $values), $binds);
            }
            DB::statement(
                'UPDATE digemid_precio_detalle d
                    SET product_id = m.pid, match_confianza = m.conf, updated_at = NOW()
                   FROM tmp_mp_match m
                  WHERE d.company_id = ? AND d.nombre_producto = m.nombre
                    AND d.concent IS NOT DISTINCT FROM m.concent',
                [$cid]
            );
        });

        return response()->json([
            'ok' => true,
            'nombres_analizados'   => count($nombres),
            'nombres_emparejados'  => $emparejados,
            'nombres_sin_match'    => $sinMatch,
            'filas_emparejadas'    => $filasTocadas,
            'mensaje' => "{$emparejados} de " . count($nombres) . ' productos del observatorio se asociaron a tu catálogo '
                . "({$filasTocadas} precios). Los que no coinciden quedan guardados pero fuera del reporte: "
                . 'comparar contra un producto que no es el mismo sería peor que no comparar.',
        ]);
    }

    /**
     * GET /by-district — precios por distrito, para el mapa de GeoMarket.
     *
     * Por qué por distrito y no por botica: el `_detalle` del observatorio trae
     * departamento, provincia y distrito, pero NO dirección ni coordenadas. Sin
     * eso no hay forma de poner cada botica en un punto del mapa, y geocodificar
     * lo que no tiene dirección es imposible. El distrito sí es un dato real que
     * viene en el archivo, así que la comparación se hace a esa granularidad y
     * se dice que es esa: es preferible un mapa honesto de zonas que pines
     * inventados.
     *
     * Parámetros: producto (texto), meses, min_boticas.
     */
    public function byDistrict(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $q          = trim((string) $request->query('producto', ''));
        $minBoticas = max(1, (int) $request->query('min_boticas', 3));
        // Por defecto, TU PROVINCIA. Un archivo nacional trae distritos a 200 km
        // y ordenarlos por precio pone arriba boticas de Supe o Barranca, que no
        // compiten con una botica de La Molina. Comparar con quien no te disputa
        // el cliente no es información, es ruido con formato de tabla.
        $ambito     = (string) $request->query('ambito', 'provincia');
        $orden      = (string) $request->query('orden', 'precio');

        $empresa    = DB::table('companies')->where('id', $cid)->first();
        $miDistrito = $empresa->distrito ?? null;
        $miProvincia = $empresa->provincia ?? null;
        $miDepartamento = $empresa->departamento ?? null;

        // Qué productos hay para elegir: los que más boticas reportan primero,
        // que son los que dan una comparación con sentido entre distritos.
        $productos = DB::select(
            "SELECT nombre_producto, concent,
                    COUNT(DISTINCT cod_estab) AS boticas,
                    COUNT(DISTINCT distrito)  AS distritos
               FROM digemid_precio_detalle
              WHERE company_id = ? AND nombre_producto IS NOT NULL AND distrito IS NOT NULL
              GROUP BY nombre_producto, concent
             HAVING COUNT(DISTINCT distrito) > 1
              ORDER BY COUNT(DISTINCT distrito) DESC, COUNT(DISTINCT cod_estab) DESC
              LIMIT 300",
            [$cid]
        );

        if (! $productos) {
            return response()->json([
                'productos' => [], 'distritos' => [], 'producto_elegido' => null,
                'nota' => 'Todavía no hay precios importados con distrito, o los que hay están todos en '
                    . 'un solo distrito (y entonces no hay nada que comparar entre zonas).',
            ]);
        }

        $elegido = $q !== ''
            ? (collect($productos)->first(fn ($p) => str_contains(mb_strtolower($p->nombre_producto), mb_strtolower($q))) ?: $productos[0])
            : $productos[0];

        // El ámbito acota QUÉ zonas entran. 'provincia' es el defecto porque es
        // la competencia real; 'todo' queda disponible para curiosidad, pero
        // avisando de que mezcla distritos que no te disputan un solo cliente.
        $filtroAmbito = ''; $argsAmbito = [];
        if ($ambito === 'distrito' && $miDistrito) {
            $filtroAmbito = 'AND upper(trim(distrito)) = ?';
            $argsAmbito[] = $this->normalizar($miDistrito);
        } elseif ($ambito === 'provincia' && $miProvincia) {
            $filtroAmbito = 'AND upper(trim(provincia)) = ?';
            $argsAmbito[] = $this->normalizar($miProvincia);
        } elseif ($ambito === 'departamento' && $miDepartamento) {
            $filtroAmbito = 'AND upper(trim(departamento)) = ?';
            $argsAmbito[] = $this->normalizar($miDepartamento);
        }

        // Precio por unidad (precio2 o envase/fracciones): comparar distritos
        // mezclando cajas y unidades era ruido puro.
        $u0 = $this->exprPrecioUnidad('');

        $filas = DB::select(
            "SELECT distrito, provincia, departamento,
                    COUNT(DISTINCT cod_estab) AS boticas,
                    COUNT(*)                  AS ofertas,
                    MIN({$u0})  AS minimo,
                    MAX({$u0})  AS maximo,
                    PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY {$u0}) AS mediana
               FROM digemid_precio_detalle
              WHERE company_id = ? AND nombre_producto = ? AND distrito IS NOT NULL
                AND COALESCE(precio2, precio1) IS NOT NULL {$filtroAmbito}
              GROUP BY distrito, provincia, departamento
              ORDER BY mediana ASC",
            array_merge([$cid, $elegido->nombre_producto], $argsAmbito)
        );

        // Si el ámbito dejó la lista vacía (p. ej. nadie reporta en tu distrito),
        // se cae al siguiente nivel en vez de mostrar una pantalla en blanco.
        $ambitoUsado = $ambito;
        if (! $filas && $ambito === 'distrito' && $miProvincia) {
            $ambitoUsado = 'provincia';
            $filas = DB::select(
                "SELECT distrito, provincia, departamento,
                        COUNT(DISTINCT cod_estab) AS boticas, COUNT(*) AS ofertas,
                        MIN({$u0}) AS minimo,
                        MAX({$u0}) AS maximo,
                        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY {$u0}) AS mediana
                   FROM digemid_precio_detalle
                  WHERE company_id = ? AND nombre_producto = ? AND distrito IS NOT NULL
                    AND COALESCE(precio2, precio1) IS NOT NULL
                    AND upper(trim(provincia)) = ?
                  GROUP BY distrito, provincia, departamento
                  ORDER BY mediana ASC",
                [$cid, $elegido->nombre_producto, $this->normalizar($miProvincia)]
            );
        }

        $norm = fn ($v) => $this->normalizar((string) ($v ?? ''));
        $nMiDistrito  = $norm($miDistrito);
        $nMiProvincia = $norm($miProvincia);

        $distritos = array_map(fn ($r) => [
            'distrito'     => $r->distrito,
            'provincia'    => $r->provincia,
            'departamento' => $r->departamento,
            'boticas'      => (int) $r->boticas,
            'ofertas'      => (int) $r->ofertas,
            'minimo'       => round((float) $r->minimo, 2),
            'mediana'      => round((float) $r->mediana, 2),
            'maximo'       => round((float) $r->maximo, 2),
            // Igual que en el resto de la app: pocas boticas = la mediana dice
            // más del azar que del mercado, y la fila va marcada.
            'representativo' => (int) $r->boticas >= $minBoticas,
            // Cercanía por división política: es lo único que permite el dato
            // (el observatorio no publica coordenadas). 0 = tu propio distrito,
            // 1 = tu provincia, 2 = fuera. No es distancia en km, y por eso la
            // vista lo rotula como "tu zona" y no como "a X km".
            'cercania' => $norm($r->distrito) === $nMiDistrito ? 0
                : ($norm($r->provincia) === $nMiProvincia ? 1 : 2),
            'es_mi_distrito' => $norm($r->distrito) === $nMiDistrito,
        ], $filas);

        // Orden: primero lo que te compite. Ordenar solo por precio ponía arriba
        // distritos a 200 km — información inútil con formato de tabla.
        usort($distritos, function ($a, $b) use ($orden) {
            if ($a['cercania'] !== $b['cercania']) return $a['cercania'] <=> $b['cercania'];
            switch ($orden) {
                case 'caro':    return $b['mediana'] <=> $a['mediana'];
                case 'boticas': return $b['boticas'] <=> $a['boticas'];
                default:        return $a['mediana'] <=> $b['mediana'];
            }
        });

        // Para el resumen solo cuentan las zonas representativas Y del ámbito
        // consultado: decir "525% de brecha" comparando Supe con Aucallama es
        // cierto y a la vez inútil para quien vende en La Molina.
        $fiables = array_values(array_filter($distritos, fn ($d) => $d['representativo'] && $d['cercania'] < 2));
        if (! $fiables) $fiables = array_values(array_filter($distritos, fn ($d) => $d['representativo']));
        usort($fiables, fn ($a, $b) => $a['mediana'] <=> $b['mediana']);
        $medianas = array_column($fiables, 'mediana');

        $mio = collect($distritos)->first(fn ($d) => $d['es_mi_distrito']) ?: null;

        return response()->json([
            'producto_elegido' => [
                'nombre' => $elegido->nombre_producto,
                'concent' => $elegido->concent,
                'boticas' => (int) $elegido->boticas,
                'distritos' => (int) $elegido->distritos,
            ],
            'productos' => array_map(fn ($p) => [
                'nombre' => $p->nombre_producto, 'concent' => $p->concent,
                'boticas' => (int) $p->boticas, 'distritos' => (int) $p->distritos,
            ], $productos),
            'distritos'   => $distritos,
            'mi_distrito' => $mio,
            'mi_ubicacion' => [
                'distrito' => $miDistrito, 'provincia' => $miProvincia, 'departamento' => $miDepartamento,
            ],
            'ambito' => [
                'pedido'   => $ambito,
                'usado'    => $ambitoUsado ?? $ambito,
                'cambiado' => ($ambitoUsado ?? $ambito) !== $ambito,
                'zonas'    => count($distritos),
            ],
            'orden' => $orden,
            'resumen' => $medianas ? [
                'mas_barato' => $fiables ? reset($fiables)['distrito'] : null,
                'mas_caro'   => $fiables ? end($fiables)['distrito'] : null,
                'mediana_general' => $this->mediana($medianas, 2),
                'brecha_pct' => (min($medianas) > 0)
                    ? round(((max($medianas) - min($medianas)) / min($medianas)) * 100, 1) : 0,
            ] : null,
            'aviso' => 'El observatorio no publica la dirección de cada botica, solo su distrito. Por eso la '
                . 'comparación es por zona y no punto por punto: no se puede saber en qué esquina está cada precio. '
                . 'La "cercanía" es por división política (tu distrito, tu provincia), no por kilómetros.',
        ]);
    }

    /**
     * GET /nearby — LAS BOTICAS, una por una, con su precio y a qué distancia.
     *
     * Es lo que la vista por distrito no puede dar: nombre, dirección, precio y
     * cuántos metros. Solo entran las que tienen coordenada de calidad — las que
     * Google resolvió como APPROXIMATE caen en el centro del barrio y decir
     * "a 300 m" sobre ellas sería inventarse una cercanía.
     *
     * La distancia es en línea recta (haversine), no de manejo: para saber quién
     * te compite en la cuadra alcanza, y no cuesta una llamada extra por botica.
     */
    public function nearby(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $producto = trim((string) $request->query('producto', ''));
        $radioKm  = min(50, max(0.2, (float) $request->query('radio_km', 5)));
        $limite   = min(200, max(5, (int) $request->query('limite', 60)));

        // Mi ubicación: la que ya quedó geocodificada en GeoMarket. No se vuelve
        // a llamar a Google por algo que ya está resuelto.
        $inst = DB::table('core_app_installations')
            ->where('company_id', $cid)->where('app_slug', 'geomarket-google')->first();
        $cfg = $inst && $inst->settings ? json_decode($inst->settings, true) : [];
        $miLat = $cfg['lat'] ?? null;
        $miLng = $cfg['lng'] ?? null;

        if ($miLat === null || $miLng === null) {
            return response()->json([
                'items' => [], 'mi_ubicacion' => null,
                'nota' => 'Tu botica todavía no tiene ubicación en el mapa. Ponla en GeoMarket Google '
                    . '(sección de ubicación) y vuelve: sin tu punto no hay distancia que calcular.',
            ]);
        }

        // Productos que DE VERDAD tienen boticas geolocalizadas: el selector
        // solo debe ofrecer lo que va a producir un resultado en el mapa, no los
        // 1.088 del catálogo (la mayoría sin una sola dirección resuelta).
        $productosGeo = DB::select(
            "SELECT d.nombre_producto AS nombre,
                    COUNT(DISTINCT d.cod_estab) AS boticas
               FROM digemid_precio_detalle d
               JOIN digemid_establecimiento_geo g
                 ON g.company_id = d.company_id AND g.cod_estab = d.cod_estab
              WHERE d.company_id = ? AND g.estado = 'ok' AND g.precision <> 'APPROXIMATE'
              GROUP BY d.nombre_producto
              ORDER BY COUNT(DISTINCT d.cod_estab) DESC, d.nombre_producto ASC
              LIMIT 200",
            [$cid]
        );

        if ($producto === '') {
            $producto = $productosGeo[0]->nombre ?? '';
        }

        // DISTINCT ON toma, por botica, su oferta MÁS BARATA y con qué
        // presentación (concentración + forma). Sin esto, comparar el "precio
        // más bajo" de cada botica mezclaba peras con manzanas: una vende la
        // suspensión de 250 mg y otra la caja de 500 mg, y el mismo nombre
        // parece variar 5x cuando en realidad son productos distintos.
        $hav = "(6371 * acos(LEAST(1, GREATEST(-1, cos(radians(?))*cos(radians(g.lat))*cos(radians(g.lng)-radians(?))+sin(radians(?))*sin(radians(g.lat))))))";
        $filas = DB::select(
            "SELECT * FROM (
                SELECT DISTINCT ON (g.cod_estab)
                       g.cod_estab, g.nombre, g.direccion, g.direccion_formateada, g.distrito,
                       g.lat, g.lng, g.precision, g.es_competencia,
                       {$this->exprPrecioUnidad('d')} AS precio,
                       d.concent, d.nombre_forma_farmaceutica AS forma,
                       d.fecha_captura AS fecha,
                       {$hav} AS km
                  FROM digemid_establecimiento_geo g
                  JOIN digemid_precio_detalle d
                    ON d.company_id = g.company_id AND d.cod_estab = g.cod_estab
                 WHERE g.company_id = ? AND g.estado = 'ok' AND g.precision <> 'APPROXIMATE'
                   AND g.lat IS NOT NULL AND d.nombre_producto = ?
                   AND COALESCE(d.precio2, d.precio1) IS NOT NULL
                 ORDER BY g.cod_estab, {$this->exprPrecioUnidad('d')} ASC
             ) sub
             WHERE km <= ?
             ORDER BY km ASC
             LIMIT ?",
            [$miLat, $miLng, $miLat, $cid, $producto, $radioKm, $limite]
        );

        $items = array_map(fn ($r) => [
            'cod_estab' => $r->cod_estab,
            'nombre'    => $r->nombre,
            'direccion' => $r->direccion_formateada ?: $r->direccion,
            'distrito'  => $r->distrito,
            'lat'       => (float) $r->lat,
            'lng'       => (float) $r->lng,
            'precio'    => round((float) $r->precio, 2),
            'presentacion' => trim(implode(' · ', array_filter([$r->concent, $r->forma]))) ?: null,
            'km'        => round((float) $r->km, 2),
            'metros'    => (int) round(((float) $r->km) * 1000),
            'fecha'     => $r->fecha,
            'precision' => $r->precision,
            'es_competencia' => (bool) $r->es_competencia,
        ], $filas);

        // Lo que el boticario marcó como competencia va PRIMERO; dentro de cada
        // grupo, por cercanía. Manda su criterio, no la distancia sola.
        usort($items, function ($a, $b) {
            if ($a['es_competencia'] !== $b['es_competencia']) return $b['es_competencia'] <=> $a['es_competencia'];
            return $a['km'] <=> $b['km'];
        });

        $precios = array_column($items, 'precio');
        sort($precios);

        // ── Tu precio, con dos fuentes y un orden claro de preferencia ────────
        // 1) El de tu CATÁLOGO, si el emparejamiento asoció este producto. Es el
        //    precio con el que vendes de verdad.
        // 2) Si aún no emparejaste, tu propia botica figura en el observatorio:
        //    la fila a 0 m es la tuya, y su precio es el que TÚ reportaste al
        //    MINSA. No es tu precio de caja de hoy, pero es tuyo y sirve mientras
        //    tanto — se etiqueta como tal para no confundirlo con el de catálogo.
        $mio = DB::selectOne(
            "SELECT p.name, p.price, p.presentation, p.presentation_modes
               FROM digemid_precio_detalle d
               JOIN products p ON p.id = d.product_id
              WHERE d.company_id = ? AND d.nombre_producto = ? AND d.product_id IS NOT NULL
              LIMIT 1",
            [$cid, $producto]
        );

        $miPrecio = null;
        if ($mio) {
            // La lista de la zona está POR UNIDAD; mi precio va igual, o la
            // comparación visual queda desfasada (mi caja contra sus unidades).
            [$miU, $fuenteU, $etiqueta] = $this->precioUnidadDe($mio->presentation_modes, $mio->presentation, (float) $mio->price);
            $miPrecio = [
                'producto'     => $mio->name,
                'precio'       => $miU !== null ? round($miU, 2) : round((float) $mio->price, 2),
                'precio_lista' => round((float) $mio->price, 2),
                'base'         => $fuenteU,   // unidad|modo|texto|asumido
                'presentacion' => $etiqueta,
                'fuente'       => 'catalogo',
            ];
        } else {
            // La botica propia: la más cercana a 0 m (misma coordenada exacta).
            $propia = collect($items)->first(fn ($i) => $i['metros'] === 0);
            if ($propia) {
                $miPrecio = ['producto' => $producto, 'precio' => $propia['precio'], 'fuente' => 'digemid'];
            }
        }

        return response()->json([
            'producto'     => $producto,
            'productos'    => array_map(fn ($p) => ['nombre' => $p->nombre, 'boticas' => (int) $p->boticas], $productosGeo),
            'radio_km'     => $radioKm,
            'mi_ubicacion' => ['lat' => $miLat, 'lng' => $miLng, 'direccion' => $cfg['address'] ?? null],
            'mi_precio'    => $miPrecio,
            'items'        => $items,
            'resumen' => $precios ? [
                'boticas'  => count($precios),
                'minimo'   => $precios[0],
                'mediana'  => $this->mediana($precios),
                'maximo'   => end($precios),
                'mas_cerca_km' => $items[0]['km'] ?? null,
            ] : null,
            'aviso' => 'Distancia en línea recta desde tu botica, no de manejo. Solo aparecen las boticas '
                . 'con dirección resuelta con precisión de calle: las que Google ubicó solo a nivel de barrio '
                . 'quedan fuera para no afirmar una cercanía que no se puede sostener.',
        ]);
    }

    /**
     * POST /competitor — marca o desmarca una botica como competencia.
     *
     * Es una decisión del boticario: la distancia no basta para saber quién le
     * disputa el cliente. Lo marcado se ordena primero en la lista y alimenta
     * el modo versus.
     */
    /**
     * GET /boticas — LISTA de boticas geolocalizadas, para el tab de boticas.
     *
     * A diferencia de `nearby` (un producto en muchas boticas), esto es "todas
     * las boticas y con cuántos de mis productos se pueden comparar". Al hacer
     * clic en una, la vista pide el versus. La competencia marcada va primero.
     */
    public function boticasList(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $radioKm = min(50, max(0.2, (float) $request->query('radio_km', 5)));

        $inst = DB::table('core_app_installations')
            ->where('company_id', $cid)->where('app_slug', 'geomarket-google')->first();
        $cfg = $inst && $inst->settings ? json_decode($inst->settings, true) : [];
        $miLat = $cfg['lat'] ?? null;
        $miLng = $cfg['lng'] ?? null;
        if ($miLat === null || $miLng === null) {
            return response()->json(['items' => [], 'nota' => 'Falta tu ubicación en GeoMarket para calcular distancias.']);
        }

        $hav = "(6371 * acos(LEAST(1, GREATEST(-1, cos(radians(?))*cos(radians(g.lat))*cos(radians(g.lng)-radians(?))+sin(radians(?))*sin(radians(g.lat))))))";

        // Boticas con su distancia y cuántos productos MÍOS (emparejados) tienen.
        $filas = DB::select(
            "SELECT g.cod_estab, g.nombre, g.direccion_formateada, g.direccion, g.distrito,
                    g.lat, g.lng, g.es_competencia,
                    {$hav} AS km,
                    COUNT(DISTINCT d.product_id) FILTER (WHERE d.product_id IS NOT NULL) AS comunes,
                    COUNT(DISTINCT d.nombre_producto) AS productos
               FROM digemid_establecimiento_geo g
               JOIN digemid_precio_detalle d
                 ON d.company_id = g.company_id AND d.cod_estab = g.cod_estab
              WHERE g.company_id = ? AND g.estado = 'ok' AND g.precision <> 'APPROXIMATE' AND g.lat IS NOT NULL
              GROUP BY g.cod_estab, g.nombre, g.direccion_formateada, g.direccion, g.distrito, g.lat, g.lng, g.es_competencia
             HAVING {$hav} <= ?
              ORDER BY {$hav} ASC",
            [$miLat, $miLng, $miLat, $cid, $miLat, $miLng, $miLat, $radioKm, $miLat, $miLng, $miLat]
        );

        $items = array_map(function ($r) {
            $direccion = $r->direccion_formateada ?: $r->direccion;
            return [
                'cod_estab' => $r->cod_estab,
                'nombre'    => $r->nombre,
                'direccion' => $direccion,
                'distrito'  => $r->distrito,
                'lat'       => (float) $r->lat,
                'lng'       => (float) $r->lng,
                // Búsqueda por nombre+dirección: Google resuelve el LOCAL (con
                // su ficha, rating y reseñas), no un pin mudo en la coordenada.
                'maps_url'  => 'https://www.google.com/maps/search/?api=1&query='
                    . rawurlencode(trim($r->nombre . ' ' . ($direccion ?: $r->distrito ?: ''))),
                'km'        => round((float) $r->km, 2),
                'metros'    => (int) round(((float) $r->km) * 1000),
                'comunes'   => (int) $r->comunes,
                'productos' => (int) $r->productos,
                'es_competencia' => (bool) $r->es_competencia,
            ];
        }, $filas);

        // Mi propia botica (0 m) no se compara contra sí misma.
        $items = array_values(array_filter($items, fn ($i) => $i['metros'] > 0));
        // Competencia marcada primero; luego por cercanía.
        usort($items, fn ($a, $b) => (int) $b['es_competencia'] <=> (int) $a['es_competencia'] ?: ($a['km'] <=> $b['km']));

        return response()->json([
            'items'    => $items,
            'radio_km' => $radioKm,
            'total'    => count($items),
        ]);
    }

    public function toggleCompetitor(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $codEstab = trim((string) $request->input('cod_estab', ''));
        $marcado  = (bool) $request->input('marcado', true);
        if ($codEstab === '') {
            return response()->json(['message' => 'Falta cod_estab.'], 422);
        }

        $n = DB::table('digemid_establecimiento_geo')
            ->where('company_id', $cid)->where('cod_estab', $codEstab)
            ->update(['es_competencia' => $marcado, 'updated_at' => now()]);

        if ($n === 0) {
            return response()->json(['message' => 'Esa botica no está en el mapa (sin geocodificar).'], 404);
        }

        return response()->json(['ok' => true, 'cod_estab' => $codEstab, 'es_competencia' => $marcado]);
    }

    /**
     * GET /versus — TÚ contra UNA botica, producto por producto.
     *
     * El filtro al revés: en vez de "un producto en muchas boticas", es "una
     * botica y todos sus productos frente a los míos". Solo compara los productos
     * que ambos tenemos, porque comparar contra lo que el otro no vende no dice
     * nada. Mi precio sale del emparejamiento (catálogo) o, si falta, de lo que
     * yo mismo reporté al observatorio.
     */
    public function versus(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $codEstab = trim((string) $request->query('cod_estab', ''));
        if ($codEstab === '') {
            return response()->json(['message' => 'Elige una botica.'], 422);
        }

        $rival = DB::table('digemid_establecimiento_geo')
            ->where('company_id', $cid)->where('cod_estab', $codEstab)->first();
        if (! $rival) {
            return response()->json(['message' => 'Botica no encontrada.'], 404);
        }

        // Mi propia botica en el observatorio: la que quedó a 0 m del punto de la
        // empresa. Sirve para tener MI precio reportado cuando aún no emparejé.
        $inst = DB::table('core_app_installations')
            ->where('company_id', $cid)->where('app_slug', 'geomarket-google')->first();
        $cfg = $inst && $inst->settings ? json_decode($inst->settings, true) : [];
        $miCod = null;
        if (! empty($cfg['lat']) && ! empty($cfg['lng'])) {
            $propia = DB::selectOne(
                "SELECT cod_estab,
                        (6371 * acos(LEAST(1, GREATEST(-1,
                            cos(radians(?)) * cos(radians(lat)) * cos(radians(lng) - radians(?)) +
                            sin(radians(?)) * sin(radians(lat)))))) AS km
                   FROM digemid_establecimiento_geo
                  WHERE company_id = ? AND estado = 'ok' AND lat IS NOT NULL
                  ORDER BY km ASC LIMIT 1",
                [$cfg['lat'], $cfg['lng'], $cfg['lat'], $cid]
            );
            if ($propia && (int) round((float) $propia->km * 1000) === 0) $miCod = $propia->cod_estab;
        }

        // Productos del rival con precio de CAJA y de UNIDAD por separado, más su
        // presentación. precio1 es el envase completo, precio2 la fracción: los
        // datos ya traen ambos, así que comparar caja-contra-caja no exige
        // inventar nada. Se elige la fila más barata por precio de caja.
        $suyos = DB::select(
            "SELECT DISTINCT ON (nombre_producto, concent, product_id)
                    nombre_producto, concent, product_id,
                    precio1 AS precio_caja, precio2 AS precio_unidad,
                    nombre_forma_farmaceutica AS forma,
                    datos_adicionales->>'fracciones' AS fracciones
               FROM digemid_precio_detalle
              WHERE company_id = ? AND cod_estab = ? AND COALESCE(precio1, precio2) IS NOT NULL
              ORDER BY nombre_producto, concent, product_id, COALESCE(precio1, precio2) ASC",
            [$cid, $codEstab]
        );

        // Mis precios: primero catálogo (por product_id emparejado), y como
        // respaldo lo que yo reporté al observatorio para el mismo nombre. En
        // ambos casos MI precio es por CAJA, así que el respaldo también toma el
        // precio de caja (precio1) para no comparar caja contra unidad.
        $miReportado = [];
        if ($miCod) {
            foreach (DB::select(
                "SELECT nombre_producto, MIN(COALESCE(precio1, precio2)) AS precio
                   FROM digemid_precio_detalle
                  WHERE company_id = ? AND cod_estab = ? AND COALESCE(precio1, precio2) IS NOT NULL
                  GROUP BY nombre_producto",
                [$cid, $miCod]
            ) as $r) { $miReportado[$r->nombre_producto] = (float) $r->precio; }
        }

        $catalogo = [];
        foreach (DB::select(
            "SELECT id, name, price, presentation, presentation_modes FROM products WHERE company_id = ? AND COALESCE(price,0) > 0",
            [$cid]
        ) as $p) {
            $catalogo[(int) $p->id] = [
                'name' => $p->name, 'price' => (float) $p->price,
                'presentation' => $p->presentation,
                'presentation_modes' => $p->presentation_modes,
            ];
        }

        $items = []; $ganoYo = 0; $ganaEl = 0; $iguales = 0;
        foreach ($suyos as $s) {
            // El rival reporta DOS precios: precio1 (caja/envase) y precio2
            // (unidad/fracción), más las fracciones del empaque. De MI lado, las
            // presentaciones del catálogo (caja/blíster/unidad) dan mi precio
            // por unidad — y ahí la comparación es limpia: unidad contra
            // unidad. Solo cuando mi catálogo no dice la base ('asumido') se
            // usa el viejo respaldo del orden de magnitud (escala logarítmica).
            $suUnidad = $s->precio_unidad !== null ? round((float) $s->precio_unidad, 2) : null;
            $suCaja   = $s->precio_caja   !== null ? round((float) $s->precio_caja, 2) : null;
            if ($suUnidad === null && $suCaja === null) continue;
            $frac = (int) $s->fracciones;
            // Unitario derivado del envase cuando el rival no lo reporta.
            if ($suUnidad === null && $suCaja !== null && $frac > 1) $suUnidad = round($suCaja / $frac, 2);

            $miPrecio = null; $fuente = null; $miPresentacion = null; $miUnidad = null; $miFuenteU = 'asumido';
            if ($s->product_id && isset($catalogo[(int) $s->product_id])) {
                $c = $catalogo[(int) $s->product_id];
                $miPrecio = round($c['price'], 2);
                [$miUnidad, $miFuenteU, $etiqueta] = $this->precioUnidadDe($c['presentation_modes'], $c['presentation'], $c['price']);
                $miPresentacion = $etiqueta ?: ($c['presentation'] ?: null);
                $fuente = 'catalogo';
            } elseif (isset($miReportado[$s->nombre_producto])) {
                $miPrecio = round($miReportado[$s->nombre_producto], 2);
                $fuente = 'digemid';
            }
            if ($miPrecio === null) continue;   // sin mi precio no hay versus

            // Elegir la base de comparación.
            if ($fuente === 'catalogo' && $miUnidad !== null && $miFuenteU !== 'asumido' && $suUnidad !== null && $suUnidad > 0) {
                // Base firme: mi unidad (de mis presentaciones) vs su unidad.
                $base = 'unidad';
                $miPrecio = round($miUnidad, 2);
            } elseif ($suUnidad !== null && $suCaja !== null && $suUnidad > 0 && $suCaja > 0 && $miPrecio > 0
                && abs($suUnidad - $suCaja) > 0.001) {
                $base = abs(log($miPrecio / $suUnidad)) <= abs(log($miPrecio / $suCaja)) ? 'unidad' : 'caja';
            } elseif ($suCaja !== null && $suCaja > 0) {
                $base = 'caja';
            } else {
                $base = 'unidad';
            }
            $suPrecio = $base === 'unidad' ? ($suUnidad ?? $suCaja) : ($suCaja ?? $suUnidad);

            $dif = round($miPrecio - $suPrecio, 2);
            if ($dif < -0.001) $ganoYo++; elseif ($dif > 0.001) $ganaEl++; else $iguales++;

            $items[] = [
                'producto'         => $s->nombre_producto,
                'concent'          => $s->concent,
                'presentacion'     => trim(implode(' · ', array_filter([$s->concent, $s->forma]))) ?: null,
                'mi_presentacion'  => $miPresentacion,
                'mi_precio'        => $miPrecio,           // en la base elegida (unidad o caja)
                'mi_precio_fuente' => $miFuenteU,          // unidad|modo|texto|asumido
                'su_precio'        => $suPrecio,           // el que quedó en la misma base que el mío
                'su_precio_unidad' => $suUnidad,
                'su_precio_caja'   => $suCaja,
                'fracciones'       => $frac > 1 ? $frac : null,
                'base'             => $base,               // 'unidad' | 'caja'
                'dif'              => $dif,
                'dif_pct'          => $suPrecio > 0 ? round(($dif / $suPrecio) * 100, 1) : 0,
                'fuente'           => $fuente,
            ];
        }
        // Donde estoy más caro primero: es lo que hay que revisar.
        usort($items, fn ($a, $b) => $b['dif'] <=> $a['dif']);

        return response()->json([
            'rival' => [
                'cod_estab' => $rival->cod_estab, 'nombre' => $rival->nombre,
                'direccion' => $rival->direccion_formateada ?: $rival->direccion,
                'distrito'  => $rival->distrito, 'es_competencia' => (bool) $rival->es_competencia,
            ],
            'items'   => $items,
            'resumen' => count($items) ? [
                'productos_comparados' => count($items),
                'gano_yo'  => $ganoYo,   // yo más barato
                'gana_el'  => $ganaEl,   // él más barato
                'iguales'  => $iguales,
            ] : null,
            'nota' => count($items) ? null
                : 'No hay productos en común con precio en ambos, o todavía no tienes tu precio '
                  . '(empareja tu catálogo en Precios de Mercado).',
        ]);
    }

    /**
     * GET /nearby-insight — la lectura con IA de la zona.
     *
     * Va en un endpoint aparte a propósito: la lista de boticas debe pintarse al
     * instante, y una llamada a Gemini toma su tiempo. Así el frontend muestra
     * los datos ya y pide esta lectura después, sin bloquear. Se cachea por
     * producto y radio para no re-consultar la IA en cada clic.
     */
    public function nearbyInsight(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $producto = trim((string) $request->query('producto', ''));
        $radioKm  = min(50, max(0.2, (float) $request->query('radio_km', 3)));
        if ($producto === '') {
            return response()->json(['ia' => null, 'ai' => false]);
        }

        $inst = DB::table('core_app_installations')
            ->where('company_id', $cid)->where('app_slug', 'geomarket-google')->first();
        $cfg = $inst && $inst->settings ? json_decode($inst->settings, true) : [];
        $miLat = $cfg['lat'] ?? null;
        $miLng = $cfg['lng'] ?? null;
        if ($miLat === null || $miLng === null) {
            return response()->json(['ia' => null, 'ai' => false]);
        }

        // Recalcular las cifras: es SQL barato y evita arrastrar estado.
        $filas = DB::select(
            "SELECT g.nombre, g.precision,
                    MIN({$this->exprPrecioUnidad('d')}) AS precio,
                    (6371 * acos(LEAST(1, GREATEST(-1,
                        cos(radians(?)) * cos(radians(g.lat)) *
                        cos(radians(g.lng) - radians(?)) +
                        sin(radians(?)) * sin(radians(g.lat)))))) AS km
               FROM digemid_establecimiento_geo g
               JOIN digemid_precio_detalle d
                 ON d.company_id = g.company_id AND d.cod_estab = g.cod_estab
              WHERE g.company_id = ? AND g.estado = 'ok' AND g.precision <> 'APPROXIMATE'
                AND g.lat IS NOT NULL AND d.nombre_producto = ?
                AND COALESCE(d.precio2, d.precio1) IS NOT NULL
              GROUP BY g.nombre, g.precision, g.lat, g.lng
             HAVING (6371 * acos(LEAST(1, GREATEST(-1,
                        cos(radians(?)) * cos(radians(g.lat)) *
                        cos(radians(g.lng) - radians(?)) +
                        sin(radians(?)) * sin(radians(g.lat)))))) <= ?",
            [$miLat, $miLng, $miLat, $cid, $producto, $miLat, $miLng, $miLat, $radioKm]
        );

        if (count($filas) < 2) {
            return response()->json(['ia' => null, 'ai' => false,
                'nota' => 'Muy pocas boticas cerca para sacar una conclusión.']);
        }

        $precios = array_map(fn ($r) => (float) $r->precio, $filas);
        sort($precios);
        $mediana = $this->mediana($precios);
        $propia = collect($filas)->first(fn ($r) => (int) round((float) $r->km * 1000) === 0);
        $miPrecio = $propia ? (float) $propia->precio : null;
        $masBaratas = $miPrecio !== null ? count(array_filter($precios, fn ($p) => $p < $miPrecio - 0.001)) : null;

        // Clave de caché: si las cifras no cambiaron, no se vuelve a llamar a la IA.
        $key = 'mp:nearby_ia:' . $cid . ':' . md5($producto . '|' . $radioKm . '|' . $mediana . '|' . $miPrecio . '|' . count($filas));

        $texto = \Illuminate\Support\Facades\Cache::remember($key, 6 * 3600, function () use ($producto, $radioKm, $filas, $precios, $mediana, $miPrecio, $masBaratas) {
            $t = $this->narrate(
                'asesor comercial de una botica peruana',
                [
                    'producto'       => $producto,
                    'radio_km'       => $radioKm,
                    'boticas_cerca'  => count($filas),
                    'mi_precio'      => $miPrecio,
                    'mediana_zona'   => $mediana,
                    'precio_minimo'  => $precios[0],
                    'precio_maximo'  => end($precios),
                    'cuantas_mas_baratas_que_yo' => $masBaratas,
                ],
                'En 2-3 frases cortas, en español peruano: cómo está parada esta botica frente a las de su cuadra '
                . 'para ese producto y qué conviene revisar. Si hay varias más baratas muy cerca, dilo sin alarmismo. '
                . 'NO recomiendes bajar el precio en automático: puede haber servicio o ubicación que lo justifiquen. '
                . 'No inventes cifras que no estén en los datos.',
                220
            );
            return $t;
        });

        return response()->json([
            'ia' => $texto,
            'ai' => $texto !== null,
            'fallback' => $texto === null
                ? ($miPrecio !== null && $masBaratas !== null
                    ? "Vendes {$producto} a S/ " . number_format($miPrecio, 2) . '; hay ' . $masBaratas
                      . ' botica(s) más barata(s) dentro de ' . $radioKm . ' km. La mediana de la zona es S/ '
                      . number_format($mediana, 2) . '.'
                    : 'La mediana de la zona para ' . $producto . ' es S/ ' . number_format($mediana, 2) . '.')
                : null,
        ]);
    }

    // ── 4. El reporte ────────────────────────────────────────────────────────

    /**
     * GET /report — tu precio vs. el del distrito, con filtros.
     * Filtros: q (texto), posicion (caro|competitivo|barato|sin_datos),
     *          confianza (alta|media|baja), solo_fresco (0|1), orden, per_page.
     */
    public function report(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $q          = trim((string) $request->query('q', ''));
        $posicion   = (string) $request->query('posicion', '');
        $confianza  = (string) $request->query('confianza', '');
        $soloFresco = (bool) $request->query('solo_fresco', 0);
        $orden      = (string) $request->query('orden', 'brecha');

        // Solo coincidencias creíbles alimentan los agregados. Las de confianza
        // baja se pueden ver con el filtro, pero no ensucian el resumen.
        $filtroConf = $confianza !== ''
            ? "AND mp.match_confianza = " . DB::getPdo()->quote($confianza)
            : "AND mp.match_confianza IN ('alta','media')";

        $filtroFresco = $soloFresco
            ? "AND mp.fecha_captura >= (CURRENT_DATE - INTERVAL '" . self::DIAS_FRESCURA . " days')"
            : '';

        // TODO por UNIDAD: el precio del mercado se normaliza con las
        // fracciones del envase que reporta DIGEMID, y el propio con las
        // presentaciones del catálogo. Sin esto se comparaba caja contra
        // unidad y salían brechas fantasma de +1900%.
        $u = $this->exprPrecioUnidad('mp');

        try {
            $filas = DB::select(
                "WITH mercado AS (
                    SELECT mp.product_id,
                           COUNT(DISTINCT mp.cod_estab)               AS boticas,
                           MIN({$u})                                  AS minimo,
                           MAX({$u})                                  AS maximo,
                           AVG({$u})                                  AS promedio,
                           PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY {$u}) AS mediana,
                           MAX(mp.fecha_captura)                      AS ultimo_reporte,
                           MAX(mp.match_confianza)                    AS confianza,
                           MAX(mp.nombre_producto)                    AS opm_nombre
                      FROM digemid_precio_detalle mp
                     WHERE mp.company_id = ? AND mp.product_id IS NOT NULL {$filtroConf} {$filtroFresco}
                     GROUP BY mp.product_id
                 )
                 SELECT p.id, p.name AS producto, COALESCE(p.price,0) AS mi_precio,
                        COALESCE(p.stock,0) AS stock,
                        p.presentation, p.presentation_modes,
                        m.boticas, m.minimo, m.maximo, m.promedio, m.mediana,
                        m.ultimo_reporte, m.confianza, m.opm_nombre
                   FROM products p
                   JOIN mercado m ON m.product_id = p.id
                  WHERE p.company_id = ?",
                [$cid, $cid]
            );

            // Mediana del precio de ENVASE por tamaño de empaque (fracciones):
            // sirve para comparar tu caja contra la caja del mercado que más se
            // asimile, además de la comparación unitaria.
            $envasesMercado = [];
            foreach (DB::select(
                "SELECT mp.product_id,
                        (mp.datos_adicionales->>'fracciones')::int AS unidades,
                        COUNT(DISTINCT mp.cod_estab)               AS boticas,
                        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY mp.precio1) AS mediana
                   FROM digemid_precio_detalle mp
                  WHERE mp.company_id = ? AND mp.product_id IS NOT NULL AND mp.precio1 IS NOT NULL
                    AND COALESCE(mp.datos_adicionales->>'fracciones','') ~ '^[0-9]+$'
                    {$filtroConf} {$filtroFresco}
                  GROUP BY mp.product_id, (mp.datos_adicionales->>'fracciones')::int",
                [$cid]
            ) as $e) {
                $envasesMercado[(int) $e->product_id][] = [
                    'unidades' => (int) $e->unidades,
                    'mediana'  => round((float) $e->mediana, 2),
                    'boticas'  => (int) $e->boticas,
                ];
            }
        } catch (\Throwable $e) {
            Log::warning('market-prices report: ' . $e->getMessage());
            return response()->json($this->vacio('No se pudo calcular el reporte.'));
        }

        if (! $filas) {
            return response()->json($this->vacio(
                'Todavía no hay precios de mercado emparejados con tu catálogo. Importa los archivos de '
                . 'DIGEMID en «Importar precios DIGEMID» y después pulsa «Emparejar con mi catálogo».'
            ));
        }

        $items = [];
        foreach ($filas as $r) {
            $mi      = (float) $r->mi_precio;
            $mediana = (float) $r->mediana;
            $boticas = (int) $r->boticas;
            $packs   = $envasesMercado[(int) $r->id] ?? [];

            // Mi precio POR UNIDAD, con su origen (modo unidad, derivado del
            // modo/texto, o asumido cuando el catálogo no dice la base).
            [$miU, $fuente, $miPres, $misEnvases] = $this->precioUnidadDe(
                $r->presentation_modes ?? null, $r->presentation ?? null, $mi
            );

            // Base 'asumida' con brecha absurda (≥6×): lo más probable es que el
            // precio del catálogo sea de un ENVASE. Si algún envase del mercado
            // le queda a escala (0.4×–2.5×), se asume ese tamaño y se divide —
            // marcándolo, porque es una inferencia y la fila lo dice.
            $inferido = null;
            if ($fuente === 'asumido' && $miU !== null && $mediana > 0 && $miU / $mediana >= 6 && $packs) {
                $mejor = null;
                foreach ($packs as $pk) {
                    if ($pk['mediana'] <= 0 || $pk['unidades'] <= 1) continue;
                    $dist = abs(log($miU / $pk['mediana']));
                    if ($mejor === null || $dist < $mejor['dist']) $mejor = $pk + ['dist' => $dist];
                }
                if ($mejor && $mejor['dist'] <= log(2.5)) {
                    $inferido = $mejor['unidades'];
                    $misEnvases = [['modo' => 'envase (inferido)', 'unidades' => $inferido, 'precio' => round($miU, 2)]];
                    $miU = round($miU / $inferido, 2);
                    $fuente = 'inferido';
                }
            }

            // La comparación principal es unidad contra unidad.
            $brecha = ($miU !== null && $mediana > 0) ? (($miU - $mediana) / $mediana) * 100 : null;

            // Umbral de ±5%: por debajo de eso la diferencia es redondeo, no
            // una decisión de precio.
            $pos = $brecha === null ? 'sin_precio'
                : (abs($brecha) <= 5 ? 'competitivo' : ($brecha > 0 ? 'caro' : 'barato'));
            $representativo = $boticas >= self::MIN_ESTABLECIMIENTOS;

            // Envase contra envase: tu caja vs la caja del mercado que más se
            // asimile (mismo tamaño primero; si no, la más cercana ±50%). La
            // brecha se calcula por unidad de cada envase para que un x20 y un
            // x24 sigan siendo comparables sin trampa.
            $empaque = null;
            foreach ($misEnvases as $me) {
                $candidato = null;
                foreach ($packs as $pk) {
                    if ($pk['unidades'] === $me['unidades']) { $candidato = $pk; break; }
                }
                if (! $candidato) {
                    foreach ($packs as $pk) {
                        if ($pk['unidades'] <= 1) continue;
                        $rel = abs($pk['unidades'] - $me['unidades']) / max(1, $me['unidades']);
                        if ($rel <= 0.5 && ($candidato === null || $rel < $candidato['rel'])) $candidato = $pk + ['rel' => $rel];
                    }
                }
                if ($candidato && $candidato['mediana'] > 0) {
                    $miXU = $me['precio'] / max(1, $me['unidades']);
                    $suXU = $candidato['mediana'] / max(1, $candidato['unidades']);
                    $empaque = [
                        'mi_modo'          => $me['modo'],
                        'mis_unidades'     => $me['unidades'],
                        'mi_precio'        => $me['precio'],
                        'unidades_mercado' => $candidato['unidades'],
                        'mediana'          => $candidato['mediana'],
                        'boticas'          => $candidato['boticas'],
                        'mismo_tamano'     => $candidato['unidades'] === $me['unidades'],
                        'brecha_pct'       => $suXU > 0 ? round((($miXU - $suXU) / $suXU) * 100, 1) : null,
                    ];
                    break;
                }
            }

            $items[] = [
                'id'               => (int) $r->id,
                'producto'         => $r->producto,
                'opm_nombre'       => $r->opm_nombre,
                'mi_precio'        => round($mi, 2),
                'mi_precio_unidad' => $miU !== null ? round($miU, 2) : null,
                'mi_precio_fuente' => $fuente,   // unidad|modo|texto|inferido|asumido
                'mi_presentacion'  => $miPres,
                'envase_inferido'  => $inferido,
                'empaque'          => $empaque,
                'minimo'           => round((float) $r->minimo, 2),
                'mediana'          => round($mediana, 2),
                'maximo'           => round((float) $r->maximo, 2),
                'promedio'         => round((float) $r->promedio, 2),
                'brecha_pct'       => $brecha !== null ? round($brecha, 1) : 0,
                'brecha_soles'     => $miU !== null ? round($miU - $mediana, 2) : 0,
                'posicion'         => $pos,
                'boticas'          => $boticas,
                'representativo'   => $representativo,
                'confianza'        => $r->confianza,
                'ultimo_reporte'   => $r->ultimo_reporte,
                'stock'            => (float) $r->stock,
            ];
        }

        if ($q !== '') {
            $needle = mb_strtolower($q);
            $items = array_values(array_filter($items, fn ($i) => str_contains(mb_strtolower($i['producto']), $needle)));
        }
        if (in_array($posicion, ['caro', 'competitivo', 'barato'], true)) {
            $items = array_values(array_filter($items, fn ($i) => $i['posicion'] === $posicion));
        }

        usort($items, function ($a, $b) use ($orden) {
            switch ($orden) {
                case 'precio':   return $b['mi_precio'] <=> $a['mi_precio'];
                case 'producto': return strcmp($a['producto'], $b['producto']);
                case 'boticas':  return $b['boticas'] <=> $a['boticas'];
                default:         return abs($b['brecha_pct']) <=> abs($a['brecha_pct']);
            }
        });

        $caros   = array_values(array_filter($items, fn ($i) => $i['posicion'] === 'caro' && $i['representativo']));
        $baratos = array_values(array_filter($items, fn ($i) => $i['posicion'] === 'barato' && $i['representativo']));
        $pocaBase = count(array_filter($items, fn ($i) => ! $i['representativo']));

        $data = [
            'kpis' => [
                'productos_comparados' => count($items),
                'mas_caros'            => count($caros),
                'competitivos'         => count(array_filter($items, fn ($i) => $i['posicion'] === 'competitivo')),
                'mas_baratos'          => count($baratos),
                'poca_base'            => $pocaBase,
                // MEDIANA y no promedio: un solo producto con brecha extrema
                // arrastra la media y el titular termina diciendo "283%", que
                // no describe a ninguno de tus productos. La mediana sí dice
                // cómo está el grueso.
                'brecha_mediana_pct'   => $this->mediana(array_column($items, 'brecha_pct'), 1),
                // De digemid_precio_detalle, NO de la difunta tabla market_prices:
                // esa no existe en prod y tumbaba TODO el reporte con un 500 en
                // cuanto había filas emparejadas.
                'boticas_distintas'    => (int) DB::table('digemid_precio_detalle')
                    ->where('company_id', $cid)->whereNotNull('product_id')
                    ->distinct()->count('cod_estab'),
            ],
            'items'   => $items,
            'filtros' => ['q' => $q, 'posicion' => $posicion, 'confianza' => $confianza, 'solo_fresco' => $soloFresco, 'orden' => $orden],
            'avisos'  => array_values(array_filter([
                'La comparación es POR UNIDAD: tu precio se normaliza con tus presentaciones (caja/blíster/unidad) y el del mercado con las fracciones del envase reportadas a DIGEMID. Configura las presentaciones de tus productos en el catálogo para afinarla.',
                'Los precios son los que cada botica REPORTA al MINSA: pueden estar desactualizados respecto a lo que cobran hoy en mostrador.',
                $pocaBase > 0
                    ? "{$pocaBase} producto(s) se comparan contra menos de " . self::MIN_ESTABLECIMIENTOS . ' boticas: ahí la mediana dice poco y la fila va marcada.'
                    : null,
                'El emparejamiento con el catálogo del observatorio es una inferencia por nombre, concentración y forma. Revisa la columna de confianza antes de mover un precio.',
                'Estar más caro no siempre está mal: servicio, ubicación y horario también se pagan. Esto te dice dónde estás parado, no qué precio poner.',
            ])),
            '_ai' => false,
        ];

        $data['resumen'] = $this->narrar($data);
        $data['ai'] = $data['_ai'];
        unset($data['_ai']);

        return response()->json($data);
    }

    // ── Apoyo ────────────────────────────────────────────────────────────────

    /**
     * Expresión SQL del precio POR UNIDAD de una fila del observatorio.
     *
     * precio2 es el unitario reportado; si falta, se deriva del precio de
     * envase (precio1) dividido entre las fracciones del empaque, que el
     * scraper guarda en datos_adicionales->fracciones (viene en el 100% de
     * las filas). Solo si no hay ni eso se usa precio1 tal cual — que es lo
     * que antes producía brechas fantasma de +1900% (caja contra unidad).
     */
    private function exprPrecioUnidad(string $a = 'mp'): string
    {
        $p = $a !== '' ? $a . '.' : '';
        return "COALESCE({$p}precio2,
                         {$p}precio1 / NULLIF(NULLIF(regexp_replace(COALESCE({$p}datos_adicionales->>'fracciones',''), '[^0-9]', '', 'g'), '')::numeric, 0),
                         {$p}precio1)";
    }

    /**
     * Precio POR UNIDAD de un producto propio, con su origen.
     *
     * El catálogo guarda un solo `price` que unas veces es por unidad y otras
     * por caja (CLINDA C S/2,70 es por unidad; omeprazol S/10 por caja).
     * Compararlo a ciegas contra el unitario del observatorio crea desfases.
     * Orden de resolución:
     *   1. modo 'unidad' (units=1) en presentation_modes → exacto.
     *   2. el modo más chico con units>0 → price/units (derivado del modo).
     *   3. «x N» en el texto de presentación (si N no es ml/mg/…) → price/N.
     *   4. price tal cual: base desconocida ('asumido' — report() intenta
     *      inferirla contra los envases del mercado antes de comparar).
     *
     * @return array [precioUnidad|null, fuente, presentacionLegible|null, envases[]]
     *               fuente: unidad|modo|texto|asumido
     *               envases: [['modo','unidades','precio'], …] con units>1
     */
    private function precioUnidadDe($modesJson, ?string $presentation, float $price): array
    {
        $modos = [];
        if ($modesJson) {
            $raw = is_string($modesJson) ? json_decode($modesJson, true) : (array) $modesJson;
            foreach ((array) $raw as $m) {
                if (! is_array($m)) continue;
                $units   = (float) ($m['units'] ?? 0);
                $precio  = (float) ($m['price'] ?? 0);
                $enabled = ! (($m['enabled'] ?? true) === false);
                if ($enabled && $units > 0 && $precio > 0) {
                    $modos[] = ['modo' => (string) ($m['mode'] ?? ''), 'unidades' => (int) $units, 'precio' => round($precio, 2)];
                }
            }
        }
        usort($modos, fn ($a, $b) => $a['unidades'] <=> $b['unidades']);
        $envases = array_values(array_filter($modos, fn ($m) => $m['unidades'] > 1));
        $etiqueta = $modos
            ? implode(' · ', array_map(fn ($m) => trim(($m['modo'] ?: 'pres.') . ' x' . $m['unidades'] . ' S/ ' . number_format($m['precio'], 2)), $modos))
            : null;

        foreach ($modos as $m) {
            if ($m['unidades'] === 1) return [$m['precio'], 'unidad', $etiqueta, $envases];
        }
        if ($modos) {
            $m = $modos[0];
            return [round($m['precio'] / $m['unidades'], 2), 'modo', $etiqueta, $envases];
        }

        // «Caja x 100» en el texto libre. Se descarta cuando el número es una
        // medida (x 120 ml): dividir el precio de un jarabe entre sus ml no es
        // un precio por unidad de venta.
        if ($price > 0 && $presentation
            && preg_match('/x\s*(\d{1,4})\s*([a-záéíóúü]*)/iu', $presentation, $mm)) {
            $n   = (int) $mm[1];
            $suf = mb_strtolower($mm[2] ?? '');
            $medidas = ['ml', 'mg', 'g', 'gr', 'l', 'lt', 'mcg', 'ui', 'kg', 'oz', 'cc'];
            if ($n > 1 && ! in_array($suf, $medidas, true)) {
                $envases = [['modo' => 'envase', 'unidades' => $n, 'precio' => round($price, 2)]];
                return [round($price / $n, 2), 'texto', trim($presentation) . ' · S/ ' . number_format($price, 2), $envases];
            }
        }

        return [$price > 0 ? round($price, 2) : null, 'asumido', $presentation ?: null, []];
    }

    /**
     * Empareja un nombre del observatorio con un producto propio.
     * Devuelve [product_id|null, confianza]. La inferencia viaja con su
     * confianza: comparar precios contra un producto que no es el mismo sería
     * peor que no compararlos.
     *
     * Recibe los índices precalculados de match(): $porRaiz (primera palabra →
     * productos) y $porPalabra (cualquier palabra ≥4 → productos). El puntaje
     * es el mismo de siempre — raíz igual (2) o raíz presente como palabra
     * completa (1), más la concentración —, solo que ahora se evalúa sobre los
     * candidatos del índice y no contra todo el catálogo con regex.
     */
    private function emparejar(string $nombreOpm, ?string $concentracion, array $indice, array $porRaiz, array $porPalabra): array
    {
        $suyo = $this->normalizar($nombreOpm);
        if ($suyo === '' || ! $indice) return [null, 'baja'];

        $raizSuya = preg_split('/[^A-Z0-9]+/', $suyo, -1, PREG_SPLIT_NO_EMPTY)[0] ?? '';
        // Raíces muy cortas ("SAL", "B12") casan por casualidad.
        if (mb_strlen($raizSuya) < 4) return [null, 'baja'];

        $conc = $concentracion ? $this->normalizar($concentracion) : '';

        // Señal de NOMBRE obligatoria: una concentración suelta no identifica
        // un medicamento — hay cientos de "20 mg".
        $candidatos = [];
        foreach ($porRaiz[$raizSuya] ?? [] as $i)    $candidatos[$i] = 2;
        foreach ($porPalabra[$raizSuya] ?? [] as $i) $candidatos[$i] = $candidatos[$i] ?? 1;
        if (! $candidatos) return [null, 'baja'];

        $mejor = null; $mejorNombre = 0; $mejorConc = false;
        foreach ($candidatos as $i => $nombre) {
            $p = $indice[$i];
            $mismaConc = $conc !== '' && $this->contienePalabra($p['norm'], $conc);
            $mejorQue = $nombre > $mejorNombre || ($nombre === $mejorNombre && $mismaConc && ! $mejorConc);
            if ($mejorQue) { $mejorNombre = $nombre; $mejorConc = $mismaConc; $mejor = $p; }
        }

        if (! $mejor) return [null, 'baja'];
        if ($mejorNombre === 2 && $mejorConc) return [$mejor['id'], 'alta'];
        if ($mejorNombre === 2)               return [$mejor['id'], 'media'];
        return [$mejor['id'], 'baja'];
    }

    /**
     * ¿Aparece $aguja en $pajar como término COMPLETO?
     * Nace de un falso positivo real: "20 MG" casaba dentro de "120 MG" por
     * str_contains, y un producto ajeno terminaba comparándose. El límite de
     * palabra no es un detalle.
     */
    private function contienePalabra(string $pajar, string $aguja): bool
    {
        if ($aguja === '') return false;
        return (bool) preg_match('/(?<![A-Z0-9])' . preg_quote($aguja, '/') . '(?![A-Z0-9])/u', $pajar);
    }

    /** Deja el nombre en algo comparable: sin tildes, sin dobles espacios. */
    private function normalizar(string $s): string
    {
        $s = mb_strtoupper(trim($s));
        $s = strtr($s, ['Á' => 'A', 'É' => 'E', 'Í' => 'I', 'Ó' => 'O', 'Ú' => 'U', 'Ñ' => 'N']);
        return preg_replace('/\s+/', ' ', $s) ?? $s;
    }

    /** Lo que se le manda al autocomplete: las 2 primeras palabras bastan. */
    private function terminoBusqueda(string $nombre): string
    {
        $partes = preg_split('/\s+/', $this->normalizar($nombre)) ?: [];
        return trim(implode(' ', array_slice($partes, 0, 2)));
    }

    private function narrar(array $d): ?string
    {
        $k = $d['kpis'];
        $texto = $this->narrate(
            'asesor comercial de una botica peruana',
            [
                'productos_comparados' => $k['productos_comparados'],
                'mas_caros'            => $k['mas_caros'],
                'mas_baratos'          => $k['mas_baratos'],
                'competitivos'         => $k['competitivos'],
                'brecha_mediana_pct'   => $k['brecha_mediana_pct'],
                'boticas'              => $k['boticas_distintas'],
            ],
            'En 2-3 frases: cómo está parada la botica frente a las de su distrito y qué conviene revisar. '
            . 'NO recomiendes bajar precios en bloque: estar más caro puede justificarse por servicio o ubicación. '
            . 'Español peruano, sin inventar cifras.'
        );
        if ($texto) { $d['_ai'] = true; return $texto; }

        return "De {$k['productos_comparados']} productos comparados contra {$k['boticas_distintas']} boticas de tu zona, "
            . "{$k['mas_caros']} están por encima de la mediana y {$k['mas_baratos']} por debajo. "
            . 'Revisa primero los de mayor brecha, no todos a la vez.';
    }

    private function vacio(string $nota): array
    {
        return [
            'kpis' => ['productos_comparados' => 0, 'mas_caros' => 0, 'competitivos' => 0,
                       'mas_baratos' => 0, 'poca_base' => 0, 'brecha_mediana_pct' => 0, 'boticas_distintas' => 0],
            'items' => [], 'filtros' => [], 'avisos' => [],
            'resumen' => $nota, 'ai' => false, 'nota' => $nota,
        ];
    }

    /** Mediana de una lista de números (0 si va vacía). */
    /**
     * Mediana. Los decimales van por parámetro y no fijos en 1: este helper
     * nació para porcentajes de brecha y al reutilizarlo para SOLES devolvía
     * "mediana S/ 0.20" cuando el mínimo era S/ 0.23 — una mediana por debajo
     * del mínimo, que es imposible y delata el redondeo.
     */
    private function mediana(array $vals, int $decimales = 2): float
    {
        $vals = array_values(array_filter($vals, fn ($v) => $v !== null));
        if (! $vals) return 0.0;
        sort($vals);
        $n = count($vals); $m = intdiv($n, 2);
        return round($n % 2 ? $vals[$m] : ($vals[$m - 1] + $vals[$m]) / 2, $decimales);
    }

    private function fecha($v): ?string
    {
        if (! $v) return null;
        try { return \Carbon\Carbon::parse($v)->toDateString(); }
        catch (\Throwable $e) { return null; }
    }
}
