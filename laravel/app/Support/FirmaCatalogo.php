<?php

namespace App\Support;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Firmas baratas de /api/products y /api/customers para el ETag (F2).
 *
 * La firma se calcula ANTES de armar el JSON y debe moverse con CUALQUIER cosa
 * que cambie el cuerpo. Lo que no la mueva deja al navegador con una copia vieja
 * sin avisar, que es el peor fallo posible (un 200 —aquí un 304— afirmando algo
 * falso). Piezas:
 *
 *  1. Quién pregunta: empresa (tenant), sucursal activa, y lo que el rol cambia
 *     del cuerpo (el costo en productos solo lo ve el rol gerencial).
 *  2. Qué pregunta: los parámetros de la query, ordenados, sin cache-busters.
 *  3. Cómo está la tabla: por cada tabla que lee el listado, `count(*)`,
 *     `sum(xmin)` y `sum(hashtext(ctid))` de las filas de la empresa.
 *  4. Con qué forma: huella de las columnas de esas tablas (una migración que
 *     añade una columna cambia `p.*` sin tocar filas) y VERSION, que se sube a
 *     mano cuando cambia el código que arma el cuerpo.
 *
 * POR QUÉ xmin Y NO updated_at: no todas las escrituras tocan updated_at. La
 * devolución de stock de una nota de crédito o una anulación
 * (SunatGreenletService: `->increment('stock', …)`) hace UPDATE sin updated_at;
 * con `max(updated_at)` la firma no se movía y el POS seguía mostrando el stock
 * de antes de la NC. `xmin` es el id de la transacción que escribió la versión
 * de la fila que se ve: TODO UPDATE crea una versión nueva con un xmin nuevo,
 * lo haga Laravel, el pod Go, una importación o un psql a mano, toque o no
 * updated_at. Un INSERT suma una fila, un DELETE la quita (count). `ctid` (la
 * posición física de esa versión) cubre dos escrituras de la misma fila dentro
 * de una sola transacción, que conservan el xmin pero siempre cambian de sitio.
 * Lo único que mueve la firma sin cambio de datos (VACUUM FULL, restaurar un
 * volcado) produce un 200 de más, nunca un 304 de menos.
 *
 * COSTE: un recorrido de products y product_lots de la empresa sin armar nada:
 * ~3 ms con 2.696 productos y 1.506 lotes (copia local de Botica Lima), frente
 * al catálogo entero con sus agregados, el FEFO y el json_encode.
 *
 * El pod Go debe calcular EXACTAMENTE lo mismo si algún día sirve el mismo
 * cuerpo: ver CONTRATO.md del pod, sección «ETag de /products y /customers».
 */
final class FirmaCatalogo
{
    /** Súbela cuando cambie el código que arma el cuerpo de /products o /customers. */
    public const VERSION = 1;

    /** Parámetros que no cambian la respuesta (cache-busters del front). */
    private const IGNORAR = ['_fresh', '_', 't', 'ts'];

    public static function productos(Request $request): string
    {
        $tenantId = self::tenantId();
        $piezas = [
            'v'     => self::VERSION,
            'emp'   => $tenantId,
            'suc'   => self::sucursalId(),
            'coste' => Roles::esGerencial($request->user()) ? 1 : 0,
            'q'     => self::query($request),
            // La URL de la foto va firmada con APP_KEY (ProductController::imageSignature).
            'k'     => hash('crc32b', (string) config('app.key')),
        ];

        if ($tenantId === null || ! Schema::hasTable('products')) {
            // Sin empresa el índice devuelve [] (applyTenant): nada más que firmar.
            return EtagCondicional::etiqueta('p' . self::VERSION, $piezas);
        }

        $filtroEmpresa = Schema::hasColumn('products', 'company_id') ? 'company_id = ?' : 'TRUE';
        $enlaces = $filtroEmpresa === 'TRUE' ? [] : [$tenantId];
        $sql = 'SELECT ' . self::agregado('products', $filtroEmpresa) . ' AS productos';
        if (Schema::hasTable('product_lots')) {
            // El índice agrega product_lots por product_id SIN mirar
            // product_lots.company_id (hay lotes heredados con NULL): se firma
            // por el mismo camino, los lotes de los productos de la empresa.
            $sql .= ', ' . self::agregado('product_lots',
                "product_id IN (SELECT id FROM products WHERE {$filtroEmpresa})") . ' AS lotes';
            $enlaces = array_merge($enlaces, $enlaces);
        }
        $sql .= ', ' . self::forma(['products', 'product_lots']) . ' AS forma';
        $piezas['estado'] = (array) DB::selectOne($sql, $enlaces);

        return EtagCondicional::etiqueta('p' . self::VERSION, $piezas);
    }

    public static function clientes(Request $request): string
    {
        $tenantId = self::tenantId();
        $piezas = [
            'v'   => self::VERSION,
            'emp' => $tenantId,
            'suc' => self::sucursalId(),
            'q'   => self::query($request),
            // `summary.new_this_month` del modo paginado depende del mes en curso.
            'mes' => now()->format('Y-m'),
        ];

        if (Schema::hasTable('customers')) {
            // Mismo filtro que CustomerController::buildCustomersQuery: los de
            // la empresa Y los compartidos (company_id NULL).
            $conEmpresa = $tenantId !== null && Schema::hasColumn('customers', 'company_id');
            $filtro = $conEmpresa ? '(company_id = ? OR company_id IS NULL)' : 'TRUE';
            $sql = 'SELECT ' . self::agregado('customers', $filtro) . ' AS clientes, '
                . self::forma(['customers']) . ' AS forma';
            $piezas['estado'] = (array) DB::selectOne($sql, $conEmpresa ? [$tenantId] : []);
        }

        return EtagCondicional::etiqueta('c' . self::VERSION, $piezas);
    }

    /** Subconsulta escalar «n:sum(xmin):sum(hash(ctid))» de una tabla. */
    private static function agregado(string $tabla, string $filtro): string
    {
        return "(SELECT count(*) || ':' || COALESCE(sum(xmin::text::bigint), 0)
                        || ':' || COALESCE(sum(hashtext(ctid::text)::bigint), 0)
                 FROM {$tabla} WHERE {$filtro})";
    }

    /** Huella de las columnas vivas de las tablas (nombre y tipo). */
    private static function forma(array $tablas): string
    {
        $lista = implode(',', array_map(fn ($t) => "'" . $t . "'", $tablas));

        return "(SELECT count(*) || ':' || COALESCE(sum(hashtext(c.relname || '.' || a.attname || ':' || a.atttypid)::bigint), 0)
                 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
                 WHERE c.relname IN ({$lista}) AND c.relkind = 'r'
                   AND c.relnamespace = to_regnamespace(current_schema())::oid
                   AND a.attnum > 0 AND NOT a.attisdropped)";
    }

    /** Query normalizada: claves ordenadas, sin cache-busters. */
    private static function query(Request $request): array
    {
        $q = $request->query();
        foreach (self::IGNORAR as $k) {
            unset($q[$k]);
        }
        ksort($q);

        return $q;
    }

    private static function tenantId(): ?int
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;

        return isset($tenant->id) ? (int) $tenant->id : null;
    }

    private static function sucursalId()
    {
        return app()->has('branch_id') ? app('branch_id') : null;
    }
}
