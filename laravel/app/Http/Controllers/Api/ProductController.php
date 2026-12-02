<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

/**
 * ProductController — PJG Farma v89d TRANSFORMER
 * ─────────────────────────────────────────────────────────────────────
 * El stock visible del producto se toma desde lotes aprobados.
 *
 * products.stock se mantiene como espejo de compatibilidad, pero la API
 * devuelve stock y lots_stock calculados desde product_lots para que la UI
 * y los reportes no dependan de un valor manual.
 */
class ProductController extends Controller
{
    public function index(Request $request)
    {
        // ETag por FIRMA (plan de rendimiento F2, 26-09-2026). Antes el ETag
        // era el md5 del cuerpo: el catálogo se armaba entero en cada petición
        // solo para descubrir que no había cambiado, y además nunca daba 304
        // en producción (nginx lo vuelve débil al comprimir y la comparación
        // era estricta). Ahora la firma —empresa, sucursal, rol, query y el
        // estado de products/product_lots, ver FirmaCatalogo— se calcula
        // ANTES: si el navegador ya tiene esta versión, 304 sin consultar el
        // catálogo.
        $etag = \App\Support\FirmaCatalogo::productos($request);

        return \App\Support\EtagCondicional::responder($request, $etag,
            fn () => $this->indexCuerpo($request, $etag));
    }

    private function indexCuerpo(Request $request, string $etag)
    {
        // Cache del cuerpo POR FIRMA. Antes era un TTL de 15 s por empresa: el
        // POS podía recibir un catálogo de hasta 15 s atrás, y con ETag eso ya
        // no vale, porque la etiqueta de ahora ratificaría el cuerpo viejo
        // hasta el siguiente cambio. Con la firma en la clave, una entrada
        // solo se reutiliza si la tabla no se movió: cualquier venta, compra o
        // ajuste cambia la firma y la clave. Lo que se guarda es el catálogo
        // COMPLETO (con costo); el blindaje de abajo va después, igual que
        // antes. La firma lleva el rol, así que hay a lo sumo dos entradas
        // vivas por estado (gerencial y no), cada una de 60 s.
        $tenantId = app()->has('tenant') ? app('tenant')->id ?? null : null;
        $cacheKey = 'products:index:v4:' . ($tenantId ?? 'none') . ':' . md5($etag);

        $rows = Cache::remember($cacheKey, 60, function () use ($request) {
            return $this->buildProductsIndex($request);
        });

        // Blindaje de costo: el catálogo se cachea con TODO (incluido p.cost),
        // pero el costo (y por tanto el margen) SOLO lo ve el rol gerencial
        // (admin/contador). Para el resto se anula DESPUÉS del cache. La firma
        // lleva la marca gerencial, así que cuerpos distintos ⇒ ETags distintos
        // y un cajero nunca recibe un 304 que ratifique la copia de un admin.
        if (! \App\Support\Roles::esGerencial($request->user())) {
            foreach ($rows as $row) {
                if (is_object($row) && property_exists($row, 'cost')) {
                    $row->cost = null;
                } elseif (is_array($row) && array_key_exists('cost', $row)) {
                    $row['cost'] = null;
                }
            }
            unset($row);
        }

        // El ETag y el 304 los pone EtagCondicional::responder (index).
        return response(json_encode($rows), 200)
            ->header('Content-Type', 'application/json');
    }

    /**
     * Query del índice de productos con stock/lotes. Fusionada: el SUM de
     * stock disponible y el COUNT de lotes bloqueados se calculan en UNA sola
     * pasada sobre product_lots (antes eran dos subqueries = dos scans
     * completos de la tabla — ~2× el costo de CPU en el EC2). El precio FEFO
     * del lote más próximo a vencer sigue siendo un join aparte.
     */
    private function buildProductsIndex(Request $request): array
    {
        $query = DB::table('products as p');
        $this->applyTenant($query, 'p', 'products');

        if (Schema::hasTable('product_lots')) {
            $lotsCol = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available'
                     : (Schema::hasColumn('product_lots', 'stock') ? 'stock'
                        : (Schema::hasColumn('product_lots', 'qty') ? 'qty' : null));

            if ($lotsCol) {
                // Conteo de lotes bloqueados por DIGEMID (status observado/bloqueado)
                // para que el POS advierta aunque quede stock aprobado, y muestre
                // "Bloqueado por DIGEMID" cuando NO queda stock vendible.
                $blkConds = [];
                if (Schema::hasColumn('product_lots', 'status')) $blkConds[] = "status IN ('digemid','bloqueado','rechazado')";
                if (Schema::hasColumn('product_lots', 'quality_status')) $blkConds[] = "quality_status = 'observado'";
                $blkExpr = $blkConds
                    ? 'COUNT(*) FILTER (WHERE ' . implode(' OR ', $blkConds) . ')'
                    : '0';

                // Ubicaciones de los lotes CON stock (trazabilidad): el
                // catálogo las pinta junto a la ubicación del producto.
                $locSel = Schema::hasColumn('product_lots', 'location')
                    ? ", string_agg(DISTINCT location, '|') FILTER (WHERE {$lotsCol} > 0 AND location IS NOT NULL AND location <> '') AS lot_locations"
                    : '';

                // Fusionada: stock disponible (SUM condicional) + bloqueados
                // (COUNT FILTER) en una sola subquery y un solo scan.
                $query->leftJoin(DB::raw("(
                    SELECT product_id,
                           COALESCE(SUM(CASE WHEN quality_status IS NULL OR quality_status = 'aprobado'
                                             THEN {$lotsCol} ELSE 0 END), 0) AS lots_stock,
                           {$blkExpr} AS blocked_lots,
                           COUNT(*) AS lots_count{$locSel}
                    FROM product_lots
                    GROUP BY product_id
                ) AS agg"), 'agg.product_id', '=', 'p.id')
                ->select('p.*', DB::raw('COALESCE(agg.lots_stock, 0) AS lots_stock'))
                ->addSelect(DB::raw('COALESCE(agg.blocked_lots, 0) AS blocked_lots'))
                ->addSelect(DB::raw('COALESCE(agg.lots_count, 0) AS lots_count'));
                if ($locSel) $query->addSelect(DB::raw('agg.lot_locations AS lot_locations'));
            }

            // Precio efectivo de venta: si el lote FEFO (el próximo a vencer con
            // stock disponible) trae su propio precio, ese manda sobre el precio
            // del producto — así se puede vender un lote puntual a otro precio
            // (oferta, próximo a vencer, etc.) sin tocar el precio general.
            if ($lotsCol && Schema::hasColumn('product_lots', 'price')) {
                $expiryCol = Schema::hasColumn('product_lots', 'expiry_date') ? 'expiry_date'
                           : (Schema::hasColumn('product_lots', 'expiry') ? 'expiry' : null);
                $orderExpr = $expiryCol ? "{$expiryCol} ASC NULLS LAST" : 'id ASC';
                $fefoSel = $expiryCol ? ", {$expiryCol} AS fefo_expiry" : '';
                // Código de lote físico del lote FEFO — el catálogo (búsqueda de
                // productos) lo necesita para mostrar Laboratorio/Lote/RS en la
                // fila, igual que el ticket (PDF observaciones §3b, 17/08/2026).
                $lotCodeCol = Schema::hasColumn('product_lots', 'lot') ? 'lot'
                            : (Schema::hasColumn('product_lots', 'lot_number') ? 'lot_number' : null);
                $lotSel = $lotCodeCol ? ", {$lotCodeCol} AS fefo_lot" : '';
                // Ubicación del lote FEFO: de ahí se despacha primero; el
                // catálogo la pinta como chip 🕐 cuando difiere de la del producto.
                $fefoLocSel = Schema::hasColumn('product_lots', 'location') ? ', location AS fefo_location' : '';
                $query->leftJoin(DB::raw("(
                    SELECT DISTINCT ON (product_id) product_id, price AS lot_price{$fefoSel}{$lotSel}{$fefoLocSel}
                    FROM product_lots
                    WHERE (quality_status IS NULL OR quality_status = 'aprobado')
                      AND {$lotsCol} > 0
                    ORDER BY product_id, {$orderExpr}
                ) AS lp"), 'lp.product_id', '=', 'p.id')
                ->addSelect(DB::raw('lp.lot_price AS lot_price'));
                if ($expiryCol) {
                    $query->addSelect(DB::raw('lp.fefo_expiry AS fefo_expiry'));
                }
                if ($lotCodeCol) {
                    $query->addSelect(DB::raw('lp.fefo_lot AS fefo_lot'));
                }
                if ($fefoLocSel) {
                    $query->addSelect(DB::raw('lp.fefo_location AS fefo_location'));
                }
            }
        }

        return $query->orderBy('p.name')->get()->map(function ($row) {
            if (property_exists($row, 'lots_stock')) {
                $row->stock = round((float) $row->lots_stock, 3);
            }
            if (property_exists($row, 'lot_price') && (float) $row->lot_price > 0) {
                $row->price = (float) $row->lot_price;
            }
            // Vencimiento efectivo: el del lote FEFO con stock aprobado manda
            // sobre la columna desnormalizada products.expiry. Sin esto, una
            // fecha vieja en esa columna bloqueaba el POS con "Lote vencido"
            // aunque el lote real venciera años después (17/08/2026:
            // AEROCAMARA ADULTO en emanuelpharma — columna 2026-06-01, lote
            // vigente hasta 2027-12-17).
            if (property_exists($row, 'fefo_expiry') && $row->fefo_expiry) {
                $row->expiry = $row->fefo_expiry;
            }
            // Lote real del lote FEFO; si el producto no tiene lotes propios
            // (modo simple), se queda con products.lot tal cual ya venía.
            if (property_exists($row, 'fefo_lot') && $row->fefo_lot) {
                $row->lot = $row->fefo_lot;
            }
            // Función 117: la miniatura viaja EN ESTA MISMA respuesta. El
            // buscador del POS y el catálogo pintan <img> con image_url sin
            // una llamada extra por producto (que era justo lo que anulaba
            // el beneficio de la foto en el mostrador).
            $row->image_url = self::imageUrlFor($row);
            return $row;
        })->all();
    }

    /**
     * YA NO HACE FALTA (F2, 26-09-2026): la clave del cache del índice lleva la
     * firma de products/product_lots, así que cualquier escritura —catálogo,
     * compra, ajuste y también ventas y notas de crédito— la cambia sola. Se
     * conserva porque la llaman una docena de sitios; borra la clave v3 de
     * antes por si quedó alguna del despliegue anterior (vive 15 s).
     */
    public static function forgetProductsIndex(): void
    {
        $tenantId = app()->has('tenant') ? app('tenant')->id ?? null : null;
        $base     = 'products:index:v3:' . ($tenantId ?? 'none');
        Cache::forget($base);
        if ($tenantId !== null) {
            Cache::forget($base . ':' . $tenantId);
        }
    }

    /* ═══════════════════════════════════════════════════════════════════════
     * FOTO DEL PRODUCTO (función 117)
     * ───────────────────────────────────────────────────────────────────────
     * Mismo camino ya probado con la evidencia del lote (ProductLotController):
     * el binario va a MinIO (disco `s3`) namespaced por compañía y, si el
     * bucket no responde, cae al disco local para no perder el archivo.
     *
     * Diferencia con la evidencia: una foto se pinta en un <img> dentro de una
     * lista de resultados, y un <img> NO puede mandar el header Authorization.
     * Por eso la URL de lectura va FIRMADA (HMAC con APP_KEY sobre id+clave del
     * objeto), igual que la cotización pública `/public/coti/{token}`: es
     * inadivinable, no se puede pasar de un producto a otro y cambia sola cada
     * vez que se reemplaza la foto (cache-busting gratis). Subir y borrar sí
     * exigen sesión (oauth + tenant).
     * ═══════════════════════════════════════════════════════════════════════ */

    /** Extensiones aceptadas → Content-Type con el que se sirve el binario. */
    private const IMAGE_MIMES = [
        'webp' => 'image/webp',
        'jpg'  => 'image/jpeg',
        'jpeg' => 'image/jpeg',
        'png'  => 'image/png',
    ];

    /** Peso máximo aceptado. El navegador ya reduce a decenas de KB; este
     *  tope solo frena un envío mal formado o hecho a mano. */
    private const IMAGE_MAX_BYTES = 2097152; // 2 MB

    /**
     * Firma de lectura de la foto. Depende de la clave del objeto, que lleva
     * fecha y sufijo aleatorio: al reemplazar la foto la firma cambia y la
     * copia vieja del navegador queda invalidada sola.
     */
    public static function imageSignature($productId, string $path): string
    {
        return substr(hash_hmac('sha256', $productId . '|' . $path, (string) config('app.key')), 0, 40);
    }

    /**
     * URL de la miniatura RELATIVA A LA BASE DE LA API (`/api` o el prefijo de
     * la instancia): el frontend la usa como `${API_BASE}${image_url}`, mismo
     * criterio que el resto de rutas del cliente. Devuelve null si el producto
     * no tiene foto — el consumidor pinta su marcador de posición.
     */
    public static function imageUrlFor($row): ?string
    {
        $path = is_array($row) ? ($row['image_path'] ?? null) : ($row->image_path ?? null);
        $id   = is_array($row) ? ($row['id'] ?? null) : ($row->id ?? null);
        if (! $id || ! $path) return null;

        return '/public/product-image/' . $id . '/' . self::imageSignature($id, (string) $path);
    }

    /** Clave del objeto → binario servido desde s3 con respaldo local. */
    private function serveImage($product)
    {
        $path = (string) ($product->image_path ?? '');
        if ($path === '') {
            return response()->json(['message' => 'Este producto no tiene foto.'], 404);
        }
        $ext  = strtolower((string) pathinfo($path, PATHINFO_EXTENSION));
        $mime = self::IMAGE_MIMES[$ext] ?? 'application/octet-stream';

        foreach (['s3', 'local'] as $disk) {
            try {
                if (Storage::disk($disk)->exists($path)) {
                    return response(Storage::disk($disk)->get($path), 200, [
                        'Content-Type'        => $mime,
                        'Content-Disposition' => 'inline',
                        // `private`: solo el navegador del cajero la guarda,
                        // nunca un proxy compartido. `immutable` + firma por
                        // clave del objeto ⇒ el mismo producto no se vuelve a
                        // descargar en toda la semana.
                        'Cache-Control'       => 'private, max-age=604800, immutable',
                    ]);
                }
            } catch (\Throwable $e) {
                Log::warning('productImage() disco ' . $disk . ': ' . $e->getMessage());
            }
        }

        return response()->json(['message' => 'La foto ya no está disponible en el almacenamiento.'], 404);
    }

    /** Borra el objeto de ambos discos. Nunca lanza: perder el binario viejo
     *  no puede tumbar la operación que lo reemplaza. */
    private function forgetImageFile(?string $path): void
    {
        if (! $path) return;
        foreach (['s3', 'local'] as $disk) {
            try {
                if (Storage::disk($disk)->exists($path)) Storage::disk($disk)->delete($path);
            } catch (\Throwable $e) {
                Log::warning('forgetImageFile() disco ' . $disk . ': ' . $e->getMessage());
            }
        }
    }

    /** Producto del tenant activo, o null. */
    private function ownedProduct($id)
    {
        $query = DB::table('products')->where('id', $id);
        $this->applyTenant($query, '', 'products');
        return $query->first();
    }

    /**
     * GET /public/product-image/{id}/{sig} — lectura firmada.
     * Pensada para `<img src>`: sin header de sesión, con la firma como
     * credencial. La firma se valida contra la clave del objeto guardada en
     * ESTE producto, así que no sirve para ningún otro ni para adivinar
     * fotos de otra botica.
     */
    public function publicImage($id, $sig)
    {
        if (! Schema::hasColumn('products', 'image_path')) {
            return response()->json(['message' => 'Este entorno todavía no guarda fotos de producto.'], 404);
        }
        $product = DB::table('products')->where('id', $id)->first();
        if (! $product || empty($product->image_path)) {
            return response()->json(['message' => 'Este producto no tiene foto.'], 404);
        }
        if (! hash_equals(self::imageSignature($product->id, (string) $product->image_path), (string) $sig)) {
            return response()->json(['message' => 'Enlace de foto inválido.'], 403);
        }

        return $this->serveImage($product);
    }

    /**
     * GET /products/{id}/image — la misma foto, pero por sesión (oauth+tenant),
     * como la evidencia del lote. Útil para descargarla desde la ficha sin
     * depender de la firma.
     */
    public function image($id)
    {
        if (! Schema::hasColumn('products', 'image_path')) {
            return response()->json(['message' => 'Este entorno todavía no guarda fotos de producto.'], 404);
        }
        $product = $this->ownedProduct($id);
        if (! $product) {
            return response()->json(['message' => 'Producto no encontrado o no pertenece a la compañía activa.'], 404);
        }

        return $this->serveImage($product);
    }

    /**
     * POST /products/{id}/image — sube (o reemplaza) la foto. Campo `image`.
     * El navegador ya manda el WebP recortado a 320 px; aquí solo se valida
     * que sea una imagen de un formato que sepamos servir y se guarda.
     */
    public function uploadImage(Request $request, $id)
    {
        if (! Schema::hasColumn('products', 'image_path')) {
            return response()->json(['message' => 'Falta la migración de fotos de producto en este entorno.'], 422);
        }
        $product = $this->ownedProduct($id);
        if (! $product) {
            return response()->json(['message' => 'Producto no encontrado o no pertenece a la compañía activa.'], 404);
        }
        if (! $request->hasFile('image')) {
            return response()->json(['message' => 'No llegó ninguna imagen.'], 422);
        }

        $file = $request->file('image');
        if (! $file->isValid()) {
            return response()->json(['message' => 'La imagen llegó incompleta. Inténtalo otra vez.'], 422);
        }
        $bytes = (int) $file->getSize();
        if ($bytes > self::IMAGE_MAX_BYTES) {
            return response()->json(['message' => 'La imagen pesa demasiado (máx. 2 MB ya reducida).'], 422);
        }
        // El tipo se resuelve por el CONTENIDO (getimagesize), no por el
        // nombre ni por el Content-Type que manda el cliente: así un .webp
        // renombrado o un archivo que no es imagen se rechaza aquí.
        $probe = @getimagesize($file->getRealPath());
        $byType = [
            IMAGETYPE_WEBP => 'webp',
            IMAGETYPE_JPEG => 'jpg',
            IMAGETYPE_PNG  => 'png',
        ];
        $ext = $probe && isset($byType[$probe[2]]) ? $byType[$probe[2]] : null;
        if (! $ext) {
            return response()->json(['message' => 'El archivo no es una imagen JPG, PNG o WebP.'], 422);
        }

        $tenant    = app()->has('tenant') ? app('tenant') : null;
        $companyId = $product->company_id ?? $tenant->id ?? 'sin-compania';
        $key = 'product-images/' . $companyId . '/' . $id . '/' . date('Ymd-His') . '-' . bin2hex(random_bytes(4)) . '.' . $ext;

        $binary = file_get_contents($file->getRealPath());
        try {
            Storage::disk('s3')->put($key, $binary);
        } catch (\Throwable $e) {
            Log::warning('uploadImage s3 falló, usando local: ' . $e->getMessage());
            try {
                Storage::disk('local')->put($key, $binary);
            } catch (\Throwable $e2) {
                Log::error('uploadImage local también falló: ' . $e2->getMessage());
                return response()->json(['message' => 'No se pudo guardar la foto.'], 500);
            }
        }

        $anterior = $product->image_path ?? null;
        DB::table('products')->where('id', $id)->update(['image_path' => $key, 'updated_at' => now()]);
        // La copia vieja se borra DESPUÉS de que la nueva ya está referenciada:
        // si esto fallara, sobra un objeto huérfano, nunca falta la foto viva.
        if ($anterior && $anterior !== $key) $this->forgetImageFile($anterior);

        self::forgetProductsIndex();

        return response()->json([
            'product_id' => (int) $id,
            'image_path' => $key,
            'image_url'  => self::imageUrlFor((object) ['id' => $id, 'image_path' => $key]),
            'bytes'      => $bytes,
            'width'      => $probe[0] ?? null,
            'height'     => $probe[1] ?? null,
        ]);
    }

    /** DELETE /products/{id}/image — quita la foto (el producto no se toca). */
    public function deleteImage($id)
    {
        if (! Schema::hasColumn('products', 'image_path')) {
            return response()->json(['message' => 'Falta la migración de fotos de producto en este entorno.'], 422);
        }
        $product = $this->ownedProduct($id);
        if (! $product) {
            return response()->json(['message' => 'Producto no encontrado o no pertenece a la compañía activa.'], 404);
        }

        $this->forgetImageFile($product->image_path ?? null);
        DB::table('products')->where('id', $id)->update(['image_path' => null, 'updated_at' => now()]);
        self::forgetProductsIndex();

        return response()->json(['product_id' => (int) $id, 'image_path' => null, 'image_url' => null]);
    }

    /** Agrega image_url a una fila suelta (respuestas de store/update). */
    private function withImageUrl($product)
    {
        if ($product && is_object($product)) {
            $product->image_url = self::imageUrlFor($product);
        }
        return $product;
    }

    /**
     * Filtra una query por la compañía (tenant) resuelta en la request actual.
     * Si no hay tenant resuelto (ej. tabla companies no existe aún) o la tabla
     * no tiene la columna company_id, no aplica ningún filtro.
     */
    /**
     * Genera un código de barras EAN-13 válido (con dígito verificador real,
     * calculable con cualquier lector/verificador estándar). Usa el prefijo
     * "20", reservado por el estándar GS1 para uso interno de comercios
     * (nunca colisiona con un EAN-13 real de fábrica), + el id del producto
     * rellenado a 10 dígitos. Reintenta si por algún motivo ya existe.
     */
    private function generateBarcode(int $productId): string
    {
        for ($attempt = 0; $attempt < 5; $attempt++) {
            $base12 = '20' . str_pad((string) ($productId + $attempt), 10, '0', STR_PAD_LEFT);
            $barcode = $base12 . $this->ean13CheckDigit($base12);
            $exists = DB::table('products')->where('barcode', $barcode)->exists();
            if (!$exists) return $barcode;
        }
        // Fallback extremadamente improbable: usa microtime para desempatar.
        $base12 = '20' . str_pad((string) (($productId * 97 + (int) (microtime(true) * 1000)) % 10000000000), 10, '0', STR_PAD_LEFT);
        return $base12 . $this->ean13CheckDigit($base12);
    }

    private function ean13CheckDigit(string $twelveDigits): int
    {
        $sum = 0;
        foreach (str_split($twelveDigits) as $i => $digit) {
            $sum += (int) $digit * ($i % 2 === 0 ? 1 : 3);
        }
        return (10 - ($sum % 10)) % 10;
    }

    private function applyTenant($q, string $alias, string $table): void
    {
        // Si la tabla no tiene company_id (legado pre-multitenancy), no filtramos.
        if (! Schema::hasColumn($table, 'company_id')) {
            return;
        }
        $column = $alias !== '' ? "$alias.company_id" : 'company_id';
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id)) {
            $q->where($column, $tenant->id);
        } else {
            // Sin tenant resuelto NUNCA devolvemos todas las compañías: eso
            // filtraba datos de otras boticas. Ante la duda, no devolvemos nada.
            $q->whereRaw('1 = 0');
        }
    }

    /* ─── GET /inventory/locations — ubicaciones ya registradas ──────────── */
    // Punto 9 (Mejora boticalima): el listado sale de lo que la botica ya usó
    // (lotes y fichas de producto). Escribir una nueva la agrega sola al
    // guardarse el lote o el producto.
    public function locations()
    {
        $tid = app()->has('tenant') ? (app('tenant')->id ?? null) : null;
        $deLotes = collect();
        if (Schema::hasTable('product_lots') && Schema::hasColumn('product_lots', 'location')) {
            $q = DB::table('product_lots as l')->join('products as p', 'p.id', '=', 'l.product_id')
                ->whereNotNull('l.location')->where('l.location', '<>', '');
            if ($tid && Schema::hasColumn('products', 'company_id')) $q->where('p.company_id', $tid);
            $deLotes = $q->distinct()->pluck('l.location');
        }
        $deProductos = collect();
        if (Schema::hasColumn('products', 'location')) {
            $q = DB::table('products')->whereNotNull('location')->where('location', '<>', '');
            if ($tid && Schema::hasColumn('products', 'company_id')) $q->where('company_id', $tid);
            $deProductos = $q->distinct()->pluck('location');
        }
        $todas = $deLotes->merge($deProductos)->map(fn ($v) => trim((string) $v))
            ->filter()->unique(fn ($v) => mb_strtolower($v))->sort()->values();
        return response()->json($todas);
    }

    /**
     * Crea los lotes que vienen con el alta del producto.
     *
     * POR QUÉ AQUÍ Y NO EN OTRA LLAMADA: el boticario que da de alta una caja
     * de paracetamol ya tiene delante el lote, el vencimiento y lo que le
     * costó. Obligarle a guardar el producto, buscarlo y abrir otra pantalla
     * para escribir eso es pedirle que haga dos veces el mismo viaje —y dejaba
     * productos sin lote a medio registrar cuando el segundo viaje no se hacía.
     *
     * VA DENTRO DE LA TRANSACCIÓN DEL ALTA: si un lote no se puede grabar, no
     * queda un producto suelto sin la mercadería que lo justificaba.
     *
     * Las columnas se comprueban una a una porque este esquema convive con
     * instalaciones viejas: `lot`/`lot_number`, `expiry`/`expiry_date` y
     * `qty`/`qty_available`/`stock` coexisten según la antigüedad de la base.
     */
    /**
     * @return array<int, array{lot: string, id: int}> uno por lote creado, en
     *         el mismo orden en que llegaron — el frontend lo usa para saber
     *         a qué id adjuntar el comprobante que el usuario ya seleccionó
     *         en el alta (el archivo no viaja en este POST: es JSON, no
     *         multipart; se adjunta después, contra el id real, igual que ya
     *         hace ProductLotsEditor con un lote existente).
     */
    private function crearLotesIniciales(int $productId, array $lotes, $companyId = null): array
    {
        if (! Schema::hasTable('product_lots') || ! $lotes) return [];

        $tiene = fn (string $col) => Schema::hasColumn('product_lots', $col);
        $creados = [];

        foreach ($lotes as $l) {
            if (! is_array($l)) continue;
            $codigo = trim((string) ($l['lot'] ?? $l['lot_number'] ?? ''));
            $cantidad = (float) ($l['qty'] ?? $l['cantidad'] ?? 0);
            $vence = trim((string) ($l['expiry'] ?? $l['expiry_date'] ?? ''));

            // Una fila sin cantidad ni código no es un lote: es una fila que el
            // usuario dejó vacía. Se ignora en silencio, que es lo que espera
            // quien pulsó «añadir» y luego cambió de idea.
            if ($cantidad <= 0 && $codigo === '') continue;

            $fila = ['product_id' => $productId, 'created_at' => now(), 'updated_at' => now()];
            if ($codigo === '') $codigo = 'LOTE-' . date('Ymd-His') . '-' . (count($creados) + 1);
            foreach (['lot_number', 'lot'] as $col) if ($tiene($col)) $fila[$col] = $codigo;
            if ($vence !== '') foreach (['expiry_date', 'expiry'] as $col) if ($tiene($col)) $fila[$col] = $vence;
            foreach (['qty', 'qty_available', 'stock'] as $col) if ($tiene($col)) $fila[$col] = $cantidad;
            if (isset($l['cost']) && $l['cost'] !== '' && $tiene('cost'))   $fila['cost']  = (float) $l['cost'];
            if (isset($l['price']) && $l['price'] !== '' && $tiene('price')) $fila['price'] = (float) $l['price'];
            if ($tiene('status')) $fila['status'] = 'activo';
            if ($tiene('quality_status')) $fila['quality_status'] = 'aprobado';
            if ($companyId && $tiene('company_id')) $fila['company_id'] = $companyId;
            // SIN SUCURSAL LA FILA NACE INVISIBLE para todo lo que filtra por
            // sede, que es casi todo. Es el mismo agujero por el que el cambio
            // de turno dejaba cajas fantasma.
            if ($tiene('branch_id')) {
                $sede = null;
                // `branchIdForInsert()` vive en el trait BelongsToBranch, y esta
                // clase NO lo usa: la llamada caía en Controller::__call, la
                // atrapaba el propio catch y el lote nacía SIN sucursal — el
                // agujero que este bloque venía a tapar, abierto por la forma de
                // taparlo. No se añade el trait porque su `apply()` estático
                // chocaría con los dos `apply` de esta clase; es la misma línea
                // que el trait ejecuta.
                $sede = app()->has('branch_id') ? ((int) app('branch_id') ?: null) : null;
                if ($sede) $fila['branch_id'] = $sede;
            }

            $loteId = DB::table('product_lots')->insertGetId($fila);
            $this->registrarLoteInicial($productId, $loteId, $codigo, $cantidad, (float) ($l['cost'] ?? 0));
            $creados[] = ['lot' => $codigo, 'id' => $loteId];
        }

        return $creados;
    }

    public function store(Request $request)
    {
        return DB::transaction(function () use ($request) {
            $data = $this->payload($request);
            $tenant = app()->has('tenant') ? app('tenant') : null;
            if ($tenant && isset($tenant->id) && Schema::hasColumn('products', 'company_id')) {
                $data['company_id'] = $tenant->id;
            }

            // Coincidencia exacta (nombre normalizado o código de barras) con un
            // producto existente de la MISMA compañía: no crear un duplicado a
            // ciegas. Si el existente está de baja, la UI ofrece reactivarlo.
            // force=1 salta el chequeo ("crear igual").
            if (! $request->boolean('force')) {
                $clave = $this->nameKey($data['name'] ?? '');
                $barcode = trim((string) ($data['barcode'] ?? ''));
                if ($clave !== '' || $barcode !== '') {
                    $dupQ = DB::table('products');
                    $this->applyTenant($dupQ, '', 'products');
                    $dupQ->where(function ($w) use ($clave, $barcode) {
                        if ($clave !== '') {
                            $w->whereRaw("regexp_replace(upper(trim(coalesce(name,''))), '\\s+', ' ', 'g') = ?", [$clave]);
                        }
                        if ($barcode !== '') $w->orWhere('barcode', $barcode);
                    });
                    $dup = $dupQ->first(['id', 'name', 'barcode', 'status', 'stock', 'price']);
                    if ($dup) {
                        $deBaja = strtolower((string) ($dup->status ?? '')) === 'baja';

                        return response()->json([
                            'message' => $deBaja
                                ? "Ya existe \"{$dup->name}\" pero está dado de baja. Puedes reactivarlo en lugar de crear un duplicado."
                                : "Ya existe un producto igual: \"{$dup->name}\" (código {$dup->id}).",
                            'existing' => [
                                'id' => (int) $dup->id,
                                'name' => $dup->name,
                                'barcode' => $dup->barcode,
                                'status' => $dup->status,
                                'stock' => (float) ($dup->stock ?? 0),
                                'price' => (float) ($dup->price ?? 0),
                            ],
                            'puede_reactivar' => $deBaja,
                        ], 409);
                    }
                }
            }

            $data['created_at'] = now();
            $data['updated_at'] = now();
            $id = DB::table('products')->insertGetId($data);

            // Código interno autogenerado (id relleno con ceros) si no se
            // especificó uno manualmente al crear.
            if (Schema::hasColumn('products', 'code') && empty($data['code'])) {
                DB::table('products')->where('id', $id)->update([
                    'code' => str_pad((string) $id, 12, '0', STR_PAD_LEFT),
                ]);
            }

            // Código de barras autogenerado (EAN-13 válido, rango 20-29
            // reservado para uso interno de comercios) si no se especificó
            // uno manualmente al crear.
            if (Schema::hasColumn('products', 'barcode') && empty($data['barcode'])) {
                DB::table('products')->where('id', $id)->update([
                    'barcode' => $this->generateBarcode($id),
                ]);
            }

            // PATH A: si vino con lote, crear/actualizar lote y sincronizar stock
            $this->upsertPrimaryLot($id, $request, $data);
            // LOTES DEL ALTA. Van ANTES de cuadrar el stock: `syncProductStock()`
            // suma lo que hay en `product_lots`, así que si los lotes se
            // crearan después el producto nacería con stock 0 y habría que
            // volver a cuadrarlo.
            $lotesEntrada = $request->input('lots');
            $lotesCreados = [];
            if (is_array($lotesEntrada) && $lotesEntrada) {
                $lotesCreados = $this->crearLotesIniciales((int) $id, $lotesEntrada, $data['company_id'] ?? null);
            }

            $this->syncProductStock($id);

            $product = DB::table('products')->where('id', $id)->first();
            self::forgetProductsIndex();
            $respuesta = (array) $this->withImageUrl($product);
            // El comprobante de un lote NUNCA viaja en este POST (es JSON, no
            // multipart): el cliente lo adjunta después, en su propia
            // petición, contra el id real de cada lote — de ahí que haga
            // falta devolverlos aquí.
            if ($lotesCreados) $respuesta['lots_creados'] = $lotesCreados;
            return response()->json($respuesta, 201);
        });
    }

    public function update(Request $request, $id)
    {
        return DB::transaction(function () use ($request, $id) {
            $query = DB::table('products')->where('id', $id);
            $this->applyTenant($query, '', 'products');
            if (! $query->exists()) {
                return response()->json(['message' => 'Producto no encontrado o no pertenece a la compañía activa.'], 404);
            }

            $data = $this->payload($request);
            $data['updated_at'] = now();
            // Grupo «Costos y margen»: sin la acción costs:write el costo NO
            // se guarda aunque el request lo traiga (la UI ya lo bloquea;
            // esto cierra la puerta de verdad). Queda rastro en la bitácora.
            $user = $request->user();
            if ($user && array_key_exists('cost', $data)
                && ! \App\Support\Permisos\Permisos::puede($user, 'costs:write')) {
                $costoActual = (clone $query)->value('cost');
                if (abs((float) $data['cost'] - (float) $costoActual) >= 0.005) {
                    \App\Support\Permisos\Permisos::registrar($user, 'costs:write', 'rechazada',
                        'intento de cambiar costo del producto ' . $id, 'pantalla');
                }
                unset($data['cost']);
            }
            // ⚠ Umbral de cambio de precio/costo (Accesos y roles → Umbrales):
            // el cambio se guarda, pero una variación mayor al % configurado
            // queda como ALERTA en la bitácora, con el antes → después.
            $umbralPrecio = \App\Support\Permisos\Permisos::umbral('cambio_precio_pct');
            if ($umbralPrecio !== null) {
                $antes = (clone $query)->first(['name', 'price', 'cost']);
                foreach ([['price', 'precio', 'catalog:price'], ['cost', 'costo', 'costs:write']] as [$col, $rotulo, $accion]) {
                    if (! array_key_exists($col, $data) || ! isset($antes->{$col})) continue;
                    $viejo = (float) $antes->{$col};
                    $nuevo = (float) $data[$col];
                    if ($viejo <= 0 || abs($nuevo - $viejo) < 0.005) continue;
                    $pctCambio = round(abs($nuevo - $viejo) * 100 / $viejo, 1);
                    if ($pctCambio > $umbralPrecio) {
                        \App\Support\Permisos\Permisos::registrar($request->user(), $accion, 'alerta',
                            mb_substr((string) $antes->name, 0, 60) . ": {$rotulo} S/ " . number_format($viejo, 2)
                            . ' → S/ ' . number_format($nuevo, 2) . " ({$pctCambio}% > umbral {$umbralPrecio}%)", 'pantalla');
                    }
                }
            }
            $precioAntes = (float) (clone $query)->value('price');
            $costoAntes = (float) (clone $query)->value('cost');
            DB::table('products')->where('id', $id)->update($data);

            // El precio de la ficha manda: los lotes que lo seguían (en 0, como el lote
            // por defecto INICIAL-IK de la importación, o con el precio anterior) toman el
            // nuevo. Un lote con precio propio distinto no se toca.
            if (array_key_exists('price', $data) && Schema::hasColumn('product_lots', 'price')
                && abs((float) $data['price'] - $precioAntes) >= 0.005 && (float) $data['price'] > 0) {
                DB::table('product_lots')->where('product_id', $id)
                    ->where(fn ($q) => $q->where('price', 0)->orWhereBetween('price', [$precioAntes - 0.005, $precioAntes + 0.005]))
                    ->update(['price' => (float) $data['price'], 'updated_at' => now()]);
            }

            // Igual con el costo: el lote por defecto lo sigue (valorización de stock y utilidad).
            if (array_key_exists('cost', $data) && Schema::hasColumn('product_lots', 'cost')
                && abs((float) $data['cost'] - $costoAntes) >= 0.005 && (float) $data['cost'] > 0) {
                DB::table('product_lots')->where('product_id', $id)
                    ->where(fn ($q) => $q->where('cost', 0)->orWhereBetween('cost', [$costoAntes - 0.005, $costoAntes + 0.005]))
                    ->update(['cost' => (float) $data['cost'], 'updated_at' => now()]);
            }

            // Punto 9: la ubicación de la ficha es la ubicación física — al
            // cambiarla, los lotes con stock disponible se mueven con ella.
            if ($request->filled('location') && Schema::hasColumn('product_lots', 'location')) {
                $mov = DB::table('product_lots')->where('product_id', $id)
                    ->where(function ($q2) {
                        if (Schema::hasColumn('product_lots', 'qty_available')) $q2->orWhere('qty_available', '>', 0);
                        if (Schema::hasColumn('product_lots', 'qty')) $q2->orWhere('qty', '>', 0);
                    });
                $mov->update(['location' => trim((string) $request->input('location')), 'updated_at' => now()]);
            }

            $this->upsertPrimaryLot($id, $request, $data);
            $this->syncProductStock($id);
            self::forgetProductsIndex();

            return response()->json($this->withImageUrl(DB::table('products')->where('id', $id)->first()));
        });
    }

    /** Cuenta las ventas que referencian un producto (protege el cuadre). */
    private function ventasDe(int $id): int
    {
        if (! Schema::hasTable('sale_items')) return 0;

        return (int) DB::table('sale_items')->where('product_id', $id)->count();
    }

    /** Clave de nombre normalizada para detectar coincidencias exactas. */
    private function nameKey(?string $name): string
    {
        if (! $name) return '';

        return preg_replace('/\s+/', ' ', trim(Str::upper(Str::ascii($name))));
    }

    /**
     * DELETE /products/{id} — elimina SOLO si no tiene ventas. Si las tiene,
     * responde 422 con puede_desactivar=true para que la UI ofrezca "dar de
     * baja" (status='baja'): el histórico y el cuadre quedan intactos.
     */
    public function destroy($id)
    {
        return DB::transaction(function () use ($id) {
            $query = DB::table('products')->where('id', $id);
            $this->applyTenant($query, '', 'products');
            $product = $query->first();
            if (! $product) {
                return response()->json(['message' => 'Producto no encontrado o no pertenece a la compañía activa.'], 404);
            }

            $ventas = $this->ventasDe((int) $id);
            if ($ventas > 0) {
                return response()->json([
                    'message' => "No se puede eliminar: tiene {$ventas} venta(s) registradas y borrarlo descuadraría los reportes. Puedes darlo de baja: desaparece del POS y de los reportes, y el histórico se conserva.",
                    'ventas' => $ventas,
                    'puede_desactivar' => true,
                ], 422);
            }

            $deletedLots = 0;
            if (Schema::hasTable('product_lots')) {
                $lotsQuery = DB::table('product_lots')->where('product_id', $id);
                if (Schema::hasColumn('product_lots', 'company_id') && isset($product->company_id)) {
                    $lotsQuery->where('company_id', $product->company_id);
                }
                $deletedLots = (int) $lotsQuery->count();
                $lotsQuery->delete();
            }
            DB::table('products')->where('id', $id)->delete();
            self::forgetProductsIndex();

            return response()->json([
                'deleted' => true,
                'product_id' => (int) $id,
                'deleted_lots' => $deletedLots,
                'message' => 'Producto y lotes eliminados.',
            ]);
        });
    }

    /**
     * PATCH /products/{id}/status — dar de baja / reactivar SIN el PUT de
     * reemplazo total (que reescribiría toda la fila).
     */
    public function setStatus(Request $request, $id)
    {
        $status = strtolower(trim((string) $request->input('status')));
        if (! in_array($status, ['ok', 'baja'], true)) {
            return response()->json(['message' => "Estado inválido: usa 'ok' (activo) o 'baja'."], 422);
        }

        $query = DB::table('products')->where('id', $id);
        $this->applyTenant($query, '', 'products');
        if (! $query->exists()) {
            return response()->json(['message' => 'Producto no encontrado o no pertenece a la compañía activa.'], 404);
        }

        DB::table('products')->where('id', $id)->update(['status' => $status, 'updated_at' => now()]);
        self::forgetProductsIndex();

        return response()->json([
            'ok' => true,
            'product_id' => (int) $id,
            'status' => $status,
            'message' => $status === 'baja' ? 'Producto dado de baja.' : 'Producto reactivado.',
        ]);
    }

    /**
     * PATCH /products/{id}/publicado — muestra u oculta el producto en la tienda
     * web sin tocar el resto de su ficha: solo cambia `atributos.publicado`.
     * Sigue vendiéndose en el POS; la tienda filtra por esa marca.
     */
    public function setPublicado(Request $request, $id)
    {
        if (! Schema::hasColumn('products', 'atributos')) {
            return response()->json(['message' => 'Este catálogo no tiene tienda web.'], 422);
        }
        $publicado = $request->boolean('publicado');
        $query = DB::table('products')->where('id', $id);
        $this->applyTenant($query, '', 'products');
        $fila = $query->first(['id', 'atributos']);
        if (! $fila) {
            return response()->json(['message' => 'Producto no encontrado o no pertenece a la compañía activa.'], 404);
        }
        $at = json_decode((string) ($fila->atributos ?? ''), true) ?: [];
        $at['publicado'] = $publicado;
        DB::table('products')->where('id', $fila->id)->update([
            'atributos' => self::sanearAtributos($at), 'updated_at' => now(),
        ]);
        self::forgetProductsIndex();

        return response()->json([
            'ok' => true, 'product_id' => (int) $fila->id, 'publicado' => $publicado,
            'message' => $publicado ? 'Visible en la tienda web.' : 'Oculto en la tienda web.',
        ]);
    }

    /**
     * POST /products/bulk-baja — acción masiva sobre ids[]: elimina los que
     * no tienen ventas y da de baja los que sí (o solo baja/reactiva según
     * 'accion'). Pensado para limpiar la base pre-cargada sin ir uno por uno.
     */
    public function bulkBaja(Request $request)
    {
        $ids = array_values(array_filter(array_map('intval', (array) $request->input('ids', []))));
        if (! $ids) return response()->json(['message' => 'Sin productos seleccionados.'], 422);
        if (count($ids) > 500) return response()->json(['message' => 'Máximo 500 productos por tanda.'], 422);
        $accion = strtolower((string) $request->input('accion', 'eliminar')); // eliminar | baja | reactivar

        $eliminados = 0; $bajas = 0; $reactivados = 0; $omitidos = 0;
        DB::transaction(function () use ($ids, $accion, &$eliminados, &$bajas, &$reactivados, &$omitidos) {
            foreach ($ids as $id) {
                $query = DB::table('products')->where('id', $id);
                $this->applyTenant($query, '', 'products');
                $product = $query->first();
                if (! $product) { $omitidos++; continue; }

                if ($accion === 'reactivar') {
                    DB::table('products')->where('id', $id)->update(['status' => 'ok', 'updated_at' => now()]);
                    $reactivados++;
                    continue;
                }
                if ($accion === 'baja' || $this->ventasDe($id) > 0) {
                    DB::table('products')->where('id', $id)->update(['status' => 'baja', 'updated_at' => now()]);
                    $bajas++;
                    continue;
                }
                // Sin ventas: se elimina de frente (con sus lotes).
                if (Schema::hasTable('product_lots')) {
                    DB::table('product_lots')->where('product_id', $id)->delete();
                }
                DB::table('products')->where('id', $id)->delete();
                $eliminados++;
            }
        });
        self::forgetProductsIndex();

        $partes = [];
        if ($eliminados) $partes[] = "{$eliminados} eliminado(s)";
        if ($bajas) $partes[] = "{$bajas} dado(s) de baja (tenían ventas)";
        if ($reactivados) $partes[] = "{$reactivados} reactivado(s)";
        if ($omitidos) $partes[] = "{$omitidos} omitido(s)";

        return response()->json([
            'ok' => true,
            'eliminados' => $eliminados,
            'bajas' => $bajas,
            'reactivados' => $reactivados,
            'omitidos' => $omitidos,
            'message' => $partes ? implode(' · ', $partes) . '.' : 'Sin cambios.',
        ]);
    }

    /**
     * Campos sanitarios del rubro frigorífico (cadena de frío / trazabilidad
     * SENASA-SANIPES-DIGESA). Solo se escriben si la columna existe (schema-aware),
     * así el mismo endpoint sirve a farmacia y a frigorífico sin romper.
     */
    private function applyFrigoLotFields(array &$data, Request $request): void
    {
        foreach (['sanitary_cert', 'remision_guide', 'camara', 'vehicle_plate'] as $col) {
            if ($request->filled($col) && Schema::hasColumn('product_lots', $col)) {
                $data[$col] = (string) $request->input($col);
            }
        }
        if ($request->filled('peso_kg') && Schema::hasColumn('product_lots', 'peso_kg')) {
            $data['peso_kg'] = (float) $request->input('peso_kg');
        }
        // Temperatura de ingreso: columna numérica propia (preferida) y también en
        // notes con formato, para que los PDFs la muestren igual que los lotes sembrados.
        if ($request->filled('temp_ingreso')) {
            $temp = $request->input('temp_ingreso');
            if (Schema::hasColumn('product_lots', 'temperature_received')) {
                $data['temperature_received'] = (float) $temp;
            }
            if (Schema::hasColumn('product_lots', 'notes')) {
                $data['notes'] = 'Temp. ingreso: ' . $temp . ' °C';
            }
        }
    }

    /**
     * Endpoint: POST /products/{id}/receive-stock
     * PATH B: incremento directo de stock desde OC/Compra Rápida.
     * Crea o actualiza el lote, luego sincroniza.
     */
    public function receiveStock(Request $request, $id)
    {
        return DB::transaction(function () use ($request, $id) {
            $productQuery = DB::table('products')->where('id', $id);
            $this->applyTenant($productQuery, '', 'products');
            $product = $productQuery->first();
            if (!$product) return response()->json(['message' => 'Producto no encontrado o no pertenece a la compañía activa.'], 404);

            $qty     = (float) $request->input('qty', 0);
            $lotId   = $request->input('lot_id') ?: $request->input('existing_lot_id');
            $lot     = $request->input('lot') ?: $request->input('lot_number');
            $expiry  = $request->input('expiry_date') ?: $request->input('expiry');
            $cost    = (float) $request->input('cost', $product->cost ?? 0);
            $source  = $request->input('source', 'compra_rapida'); // 'compra_rapida' | 'oc' | 'ajuste'

            if ($qty <= 0) return response()->json(['message' => 'Cantidad debe ser mayor a cero'], 422);

            // Upsert the lot
            if (Schema::hasTable('product_lots')) {
                $lotCol  = Schema::hasColumn('product_lots', 'lot_number') ? 'lot_number' : 'lot';
                $existing = null;

                if ($lotId) {
                    $existing = DB::table('product_lots')
                        ->where('id', $lotId)
                        ->where('product_id', $id)
                        ->lockForUpdate()
                        ->first();
                    if (!$existing) {
                        return response()->json(['message' => 'Lote existente no encontrado para este producto'], 422);
                    }
                } else {
                    $existing = DB::table('product_lots')
                        ->where('product_id', $id)
                        ->where($lotCol, $lot)
                        ->lockForUpdate()
                        ->first();
                }

                $lotData = [
                    'product_id'     => $id,
                    $lotCol          => $lot,
                    'quality_status' => 'aprobado',
                    'updated_at'     => now(),
                ];
                foreach (['qty', 'qty_available', 'stock'] as $qtyColumn) {
                    if (Schema::hasColumn('product_lots', $qtyColumn)) {
                        $lotData[$qtyColumn] = $qty;
                    }
                }
                if ($request->filled('cost')) {
                    $lotData['cost'] = $cost;
                }
                if ($expiry) {
                    if (Schema::hasColumn('product_lots', 'expiry'))      $lotData['expiry']      = $expiry;
                    if (Schema::hasColumn('product_lots', 'expiry_date')) $lotData['expiry_date'] = $expiry;
                }
                if ($request->filled('price') && Schema::hasColumn('product_lots', 'price')) {
                    $lotData['price'] = (float) $request->input('price', 0);
                }
                if ($request->filled('supplier_ruc') && Schema::hasColumn('product_lots', 'supplier_ruc')) {
                    $lotData['supplier_ruc'] = preg_replace('/\D+/', '', (string) $request->input('supplier_ruc'));
                }
                $this->applyFrigoLotFields($lotData, $request);
                if ($existing) {
                    // PATH B incrementa el lote existente sin duplicar el batch.
                    // qty / qty_available / stock son columnas separadas que
                    // representan la misma cantidad en distintas vistas de la
                    // UI (tabla de lotes muestra ambas) — deben incrementarse
                    // juntas o quedan desincronizadas (una en 0, otra correcta).
                    $update = ['updated_at' => now()];
                    if ($request->filled('cost')) {
                        $update['cost'] = $cost;
                    }
                    if ($expiry) {
                        if (Schema::hasColumn('product_lots', 'expiry'))      $update['expiry']      = $expiry;
                        if (Schema::hasColumn('product_lots', 'expiry_date')) $update['expiry_date'] = $expiry;
                    }
                    if ($request->filled('price') && Schema::hasColumn('product_lots', 'price')) {
                        $update['price'] = (float) $request->input('price', 0);
                    }
                    if ($request->filled('supplier_ruc') && Schema::hasColumn('product_lots', 'supplier_ruc')) {
                        $update['supplier_ruc'] = preg_replace('/\D+/', '', (string) $request->input('supplier_ruc'));
                    }
                    $this->applyFrigoLotFields($update, $request);
                    foreach (['qty', 'qty_available', 'stock'] as $qtyColumn) {
                        if (Schema::hasColumn('product_lots', $qtyColumn)) {
                            $update[$qtyColumn] = DB::raw("$qtyColumn + " . (float) $qty);
                        }
                    }
                    DB::table('product_lots')->where('id', $existing->id)->update($update);
                    $lot = $lot ?: ($existing->{$lotCol} ?? ($existing->lot_number ?? $existing->lot ?? $existing->batch_code ?? null));
                    $lotId = $existing->id;
                } else {
                    $lotData['created_at'] = now();
                    if (!$lotData[$lotCol]) {
                        $lotData[$lotCol] = 'REC-' . date('Ymd-His');
                        $lot = $lotData[$lotCol];
                    }
                    // Algunos esquemas tienen 'lot' (NOT NULL) además de 'lot_number';
                    // como $lotCol prefiere 'lot_number', hay que espejar el batch a
                    // 'lot' o el insert viola la constraint NOT NULL. Inocuo si 'lot'
                    // ya es $lotCol (queda seteado) o si la columna no existe.
                    if ($lotCol !== 'lot' && Schema::hasColumn('product_lots', 'lot') && empty($lotData['lot'])) {
                        $lotData['lot'] = $lotData[$lotCol];
                    }
                    $lotId = DB::table('product_lots')->insertGetId($lotData);
                }
            } else {
                // PATH B fallback: no lots table, increment products.stock directly
                DB::table('products')->where('id', $id)->increment('stock', $qty, ['updated_at' => now()]);
            }

            if (!$lot) {
                $lot = 'REC-' . date('Ymd-His');
            }

            // Convergence point: sync products.stock from lots
            $this->syncProductStock($id);

            // Record kardex movement
            if (Schema::hasTable('inventory_movements')) {
                DB::table('inventory_movements')->insert([
                    'product_id'  => $id,
                    'product_lot_id' => $lotId ?: null,
                    'type'        => 'purchase_in',
                    'qty'         => $qty,
                    'unit_cost'   => $cost,
                    'lot'         => $lot,
                    'source_type' => $source,
                    'user_id'     => $request->attributes->get('oauth_user_id') ?: optional($request->user())->id,
                    'notes'       => trim((string) $request->input('notes', '')) ?: "Ingreso por {$source}",
                    'created_at'  => now(),
                    'updated_at'  => now(),
                ]);
            }

            self::forgetProductsIndex();

            return response()->json([
                'product_id'  => $id,
                'lot_id'      => $lotId ?: null,
                'lot'         => $lot,
                'qty_added'   => $qty,
                'stock_total' => DB::table('products')->where('id', $id)->value('stock'),
                'source'      => $source,
            ]);
        });
    }

    private function payload(Request $request): array
    {
        $presentationModes = $this->normalizePresentationModes($request->input('presentation_modes', $request->input('presentationModes', [])));
        $presentationSummary = trim((string) $request->input('presentation', ''));
        if ($presentationSummary === '') {
            $presentationSummary = $this->presentationSummary($presentationModes);
        }
        $primaryMode = $this->primaryPresentationMode($presentationModes);
        $rawPrice = (float) $request->input('price', 0);
        $rawCost = (float) $request->input('cost', 0);
        $data = [
            'name'                => $request->input('name'),
            'presentation'        => $presentationSummary ?: null,
            'active'              => $request->input('chemical_compound', $request->input('active')),
            'generic_name'        => $request->input('generic_name'),
            'chemical_compound'   => $request->input('chemical_compound'),
            'concentration'       => $request->input('concentration'),
            'pharmaceutical_form' => $request->input('pharmaceutical_form'),
            'barcode'             => $request->input('barcode'),
            'lot'                 => $request->input('lot'),
            'batch_code'          => $request->input('batch_code', $request->input('lot')),
            'rs'                  => $request->input('rs', $request->input('sanitary_registry')),
            'sanitary_registry'   => $request->input('sanitary_registry', $request->input('rs')),
            'registry_status'     => $request->input('registry_status', 'vigente'),
            'condition_sale'      => $request->input('condition_sale'),
            'atc_code'            => $request->input('atc_code'),
            'digemid_code'        => $request->input('digemid_code', $request->input('digemidCode')),
            'sanitary_group'      => $request->input('sanitary_group'),
            'therapeutic_group'   => $request->input('therapeutic_group'),
            'manufacturer'        => $request->input('manufacturer'),
            'registry_holder'     => $request->input('registry_holder'),
            'country_origin'      => $request->input('country_origin'),
            'manufacturing_date'  => $request->input('manufacturing_date') ?: null,
            'expiry'              => $request->input('expiry') ?: null,
            'stock'               => (float) $request->input('stock', 0),
            'min_stock'           => (int) $request->input('min_stock', 0),
            'price'               => $rawPrice > 0 ? $rawPrice : (float) ($primaryMode['price'] ?? 0),
            'cost'                => $rawCost > 0 ? $rawCost : (float) ($primaryMode['cost'] ?? 0),
            'status'              => $request->input('status', 'ok'),
            'sale'                => $request->input('sale', $request->boolean('prescription_required') ? 'receta' : 'venta_libre'),
            'location'            => $request->input('location'),
            'fefo'                => $request->input('fefo', true),
            'provider_id'         => $request->input('provider_id'),
            'category_id'         => $request->input('category_id'),
            'storage_condition'   => $request->input('storage_condition'),
            'temperature_min'     => $request->input('temperature_min'),
            'temperature_max'     => $request->input('temperature_max'),
            'igv_condition'       => $request->input('igv_condition', $request->input('igvCondition', 'gravado')),
            'controlled'          => $request->boolean('controlled'),
            'cold_chain'          => $request->boolean('cold_chain'),
            'prescription_required' => $request->boolean('prescription_required'),
            'digemid_alert'       => $request->boolean('digemid_alert'),
            'alert_code'          => $request->input('alert_code'),
            'health_notes'        => $request->input('health_notes'),
        ];

        if (Schema::hasColumn('products', 'presentation_modes')) {
            $data['presentation_modes'] = json_encode($presentationModes, JSON_UNESCAPED_UNICODE);
        }

        // Sensible a la luz («No exponer al sol»): solo se toca si el request
        // lo trae, para que un formulario que aún no conoce el campo no le
        // borre la marca a un producto ya marcado.
        if (Schema::hasColumn('products', 'light_sensitive') && $request->has('light_sensitive')) {
            $data['light_sensitive'] = $request->boolean('light_sensitive');
        }

        // Servicios (consultas, inyectables, impresiones…): productos sin
        // control de stock. Solo se toca si el request lo trae, para que el
        // formulario normal de productos no le pise la marca a un servicio.
        if (Schema::hasColumn('products', 'is_service') && $request->has('is_service')) {
            $data['is_service'] = $request->boolean('is_service');
        }

        // Atributos del rubro (perfumería: género, ml, familia, notas…). Solo
        // se toca si el request los trae: la ficha de farmacia no los conoce y
        // no debe borrarlos.
        if (Schema::hasColumn('products', 'atributos') && $request->has('atributos')) {
            $data['atributos'] = self::sanearAtributos($request->input('atributos'));
        }

        if (Schema::hasColumn('products', 'code')) {
            $code = trim((string) $request->input('code', ''));
            if ($code !== '') $data['code'] = $code;
        }

        return $data;
    }

    /**
     * Lista blanca de atributos: lo que no está aquí no se guarda. Textos
     * recortados para que un pegado accidental no infle la fila.
     */
    public static function sanearAtributos($raw): ?string
    {
        if (is_string($raw)) $raw = json_decode($raw, true);
        if (! is_array($raw)) return null;
        $txt = fn ($v, $max = 120) => mb_substr(trim((string) ($v ?? '')), 0, $max);
        $genero = strtolower($txt($raw['genero'] ?? '', 10));
        $notas = is_array($raw['notas'] ?? null) ? $raw['notas'] : [];
        $fotos = array_values(array_filter(array_map(
            fn ($f) => $txt($f, 300),
            array_slice(is_array($raw['fotos'] ?? null) ? $raw['fotos'] : [], 0, 4)
        )));
        $out = [
            'genero'      => in_array($genero, ['mujer', 'hombre', 'unisex'], true) ? $genero : '',
            'ml'          => max(0, min(1000, (int) ($raw['ml'] ?? 0))),
            'familia'     => $txt($raw['familia'] ?? ''),
            'notas'       => [
                'salida'  => $txt($notas['salida'] ?? '', 200),
                'corazon' => $txt($notas['corazon'] ?? '', 200),
                'fondo'   => $txt($notas['fondo'] ?? '', 200),
            ],
            'descripcion' => $txt($raw['descripcion'] ?? '', 600),
            'publicado'   => array_key_exists('publicado', $raw) ? (bool) $raw['publicado'] : true,
            'destacado'   => (bool) ($raw['destacado'] ?? false),
            'fotos'       => $fotos,
        ];
        return json_encode($out, JSON_UNESCAPED_UNICODE);
    }

    private function normalizePresentationModes($value): array
    {
        $rows = [];
        if (is_string($value) && trim($value) !== '') {
            $decoded = json_decode($value, true);
            if (is_array($decoded)) {
                $rows = $decoded;
            }
        } elseif (is_array($value)) {
            $rows = $value;
        }

        // Modos válidos de TODOS los verticales, no solo farmacia (bug real:
        // antes solo reconocía caja/blister y todo lo demás —kg, jaba, granel,
        // docena, sixpack, pack, bolsa— se guardaba como 'unidad' en silencio,
        // pisando el modo real que mandaba el frontend). Agregar aquí cuando
        // un vertical declare un modo nuevo en su config (verticals/*.js).
        $validModes = ['caja', 'blister', 'unidad', 'docena', 'sixpack', 'pack', 'bolsa', 'granel', 'kg', 'jaba', 'set', 'tester'];
        $defaultUnitsByMode = ['caja' => 30, 'blister' => 12, 'docena' => 12, 'sixpack' => 6];

        $modes = [];
        foreach ($rows as $row) {
            if (!is_array($row)) continue;
            $rawMode = strtolower(trim((string) ($row['mode'] ?? $row['key'] ?? $row['type'] ?? 'unidad')));
            if (in_array($rawMode, $validModes, true)) {
                $canonical = $rawMode;
            } elseif (str_contains($rawMode, 'caja')) {
                $canonical = 'caja';
            } elseif (str_contains($rawMode, 'blis')) {
                $canonical = 'blister';
            } else {
                $canonical = 'unidad';
            }
            $mode = [
                'mode'  => $canonical,
                'units' => (int) ($row['units'] ?? $row['presentation_units'] ?? $row['presentationUnits'] ?? $row['qty'] ?? $row['quantity'] ?? $row['pack_size'] ?? ($defaultUnitsByMode[$canonical] ?? 1)),
                'cost'  => (float) ($row['cost'] ?? $row['unit_cost'] ?? $row['unitCost'] ?? 0),
                'price' => (float) ($row['price'] ?? $row['sale_price'] ?? $row['salePrice'] ?? 0),
                'enabled' => array_key_exists('enabled', $row)
                    ? filter_var($row['enabled'], FILTER_VALIDATE_BOOLEAN)
                    : true,
            ];
            if ($mode['units'] <= 0 && $mode['cost'] <= 0 && $mode['price'] <= 0) {
                continue;
            }
            $modes[] = $mode;
        }

        return $modes;
    }

    private function primaryPresentationMode(array $modes): array
    {
        $enabledModes = array_values(array_filter($modes, function ($mode) {
            return ($mode['enabled'] ?? true) !== false;
        }));

        foreach ($enabledModes as $mode) {
            if (($mode['mode'] ?? null) === 'unidad' && ((float) ($mode['price'] ?? 0) > 0 || (float) ($mode['cost'] ?? 0) > 0)) {
                return $mode;
            }
        }

        foreach ($enabledModes as $mode) {
            if ((float) ($mode['price'] ?? 0) > 0 || (float) ($mode['cost'] ?? 0) > 0) {
                return $mode;
            }
        }

        foreach ($enabledModes as $mode) {
            if (($mode['mode'] ?? null) === 'unidad') {
                return $mode;
            }
        }

        return $enabledModes[0] ?? $modes[0] ?? [];
    }

    private function presentationSummary(array $modes): string
    {
        $labels = [
            'caja' => 'Caja', 'blister' => 'Blíster', 'unidad' => 'Unidad',
            'docena' => 'Docena', 'sixpack' => 'Six-pack', 'pack' => 'Pack',
            'bolsa' => 'Bolsa', 'granel' => 'Granel', 'kg' => 'Por kilo', 'jaba' => 'Jaba',
        ];
        $parts = [];

        foreach ($modes as $mode) {
            if (!is_array($mode)) continue;
            if (($mode['enabled'] ?? true) === false) continue;
            $units = (int) ($mode['units'] ?? 0);
            $cost = (float) ($mode['cost'] ?? 0);
            $price = (float) ($mode['price'] ?? 0);
            if ($units <= 0 && $cost <= 0 && $price <= 0) continue;
            $parts[] = ($labels[$mode['mode'] ?? 'unidad'] ?? ($mode['mode'] ?? 'unidad')) . ' x ' . max(1, $units);
        }

        return implode(' · ', $parts);
    }

    /**
     * PATH A convergence: cuando se registra un lote desde el catálogo,
     * sync actualiza el campo products.stock como suma de lotes aprobados.
     */
    private function upsertPrimaryLot($productId, Request $request, array $productData): void
    {
        if (!Schema::hasTable('product_lots')) return;
        $lot = $request->input('lot');
        if (!$lot) return;

        $now = now();
        $existing = DB::table('product_lots')
            ->where('product_id', $productId)
            ->where(function ($q) use ($lot) {
                if (Schema::hasColumn('product_lots', 'lot'))        $q->orWhere('lot', $lot);
                if (Schema::hasColumn('product_lots', 'lot_number')) $q->orWhere('lot_number', $lot);
            })->first();

        $data = ['updated_at' => $now];
        if (!$existing) $data['created_at'] = $now;
        if (Schema::hasColumn('product_lots', 'product_id'))       $data['product_id']     = $productId;
        // El lote hereda la empresa del producto: sin esto quedaba en NULL y
        // las alertas de vencimiento del dashboard (que filtran por company_id)
        // no veían nunca los lotes dados de alta junto con el producto.
        if (Schema::hasColumn('product_lots', 'company_id'))       $data['company_id']     = $productData['company_id'] ?? DB::table('products')->where('id', $productId)->value('company_id');
        if (Schema::hasColumn('product_lots', 'lot'))              $data['lot']            = $lot;
        if (Schema::hasColumn('product_lots', 'lot_number'))       $data['lot_number']     = $lot;
        if (Schema::hasColumn('product_lots', 'batch_code'))       $data['batch_code']     = $request->input('batch_code', $lot);
        if (Schema::hasColumn('product_lots', 'manufacturing_date'))$data['manufacturing_date']= $request->input('manufacturing_date') ?: null;
        if (Schema::hasColumn('product_lots', 'expiry'))           $data['expiry']         = $request->input('expiry') ?: null;
        if (Schema::hasColumn('product_lots', 'expiry_date'))      $data['expiry_date']    = $request->input('expiry') ?: null;
        if (Schema::hasColumn('product_lots', 'stock'))            $data['stock']          = (float) $request->input('stock', 0);
        if (Schema::hasColumn('product_lots', 'qty'))              $data['qty']            = (float) $request->input('stock', 0);
        if (Schema::hasColumn('product_lots', 'qty_available'))    $data['qty_available']  = (float) $request->input('stock', 0);
        if (Schema::hasColumn('product_lots', 'qty_reserved'))     $data['qty_reserved']   = 0;
        if (Schema::hasColumn('product_lots', 'min_stock'))        $data['min_stock']      = (int) $request->input('min_stock', 0);
        if (Schema::hasColumn('product_lots', 'cost'))             $data['cost']           = (float) $request->input('cost', 0);
        if (Schema::hasColumn('product_lots', 'price'))            $data['price']          = (float) $request->input('price', 0);
        if (Schema::hasColumn('product_lots', 'location'))         $data['location']       = $request->input('location');
        if (Schema::hasColumn('product_lots', 'status'))           $data['status']         = $request->input('status', 'ok');
        if (Schema::hasColumn('product_lots', 'quality_status'))   $data['quality_status'] = $request->input('status') === 'digemid' ? 'observado' : 'aprobado';
        if (Schema::hasColumn('product_lots', 'digemid_alert'))    $data['digemid_alert']  = $request->boolean('digemid_alert');
        if (Schema::hasColumn('product_lots', 'alert_code'))       $data['alert_code']     = $request->input('alert_code');
        if (Schema::hasColumn('product_lots', 'storage_condition'))$data['storage_condition']= $request->input('storage_condition');
        if (Schema::hasColumn('product_lots', 'temperature_min'))  $data['temperature_min']= $request->input('temperature_min');
        if (Schema::hasColumn('product_lots', 'temperature_max'))  $data['temperature_max']= $request->input('temperature_max');
        if (Schema::hasColumn('product_lots', 'notes'))            $data['notes']          = $request->input('health_notes');

        if ($existing) {
            // Un lote YA EXISTENTE es propiedad del editor de lotes
            // (ProductLotController / receive-stock), no del form del producto.
            // Antes, guardar el producto reescribía su cantidad a input('stock',0)=0
            // —borrando el stock recién creado desde el modal— y colapsaba a un
            // solo lote los productos con varios lotes. Aquí NO tocamos las
            // cantidades ni las reservas de un lote existente, y no anulamos con
            // valores vacíos del form los campos que el form no trae.
            unset($data['stock'], $data['qty'], $data['qty_available'], $data['qty_reserved']);
            foreach (['expiry', 'expiry_date', 'manufacturing_date', 'batch_code', 'location', 'notes'] as $k) {
                if (array_key_exists($k, $data) && ($data[$k] === null || $data[$k] === '')) unset($data[$k]);
            }
            DB::table('product_lots')->where('id', $existing->id)->update($data);
        } else {
            // Lote nuevo (creación del producto o "lote inicial"): sí siembra cantidad.
            $loteId = DB::table('product_lots')->insertGetId($data);
            $this->registrarLoteInicial((int) $productId, $loteId, (string) $lot, (float) $request->input('stock', 0), (float) $request->input('cost', 0));
        }
    }

    /**
     * Entrada de kardex del lote que nace con el producto. Faltaba: el stock
     * inicial no aparecía como ingreso y el kardex nunca cuadraba con el lote.
     */
    private function registrarLoteInicial(int $productId, int $loteId, string $codigo, float $qty, float $costo): void
    {
        if ($qty <= 0 || ! Schema::hasTable('inventory_movements')) return;
        DB::table('inventory_movements')->insert([
            'product_id'     => $productId,
            'product_lot_id' => $loteId,
            'lot'            => $codigo,
            'type'           => 'inventory_initial',
            'qty'            => $qty,
            'unit_cost'      => $costo,
            'unit_price'     => 0,
            'source_type'    => 'product_lot',
            'source_id'      => $loteId,
            'user_id'        => request()->attributes->get('oauth_user_id') ?: optional(request()->user())->id,
            'notes'          => 'Lote inicial del producto',
            'created_at'     => now(),
            'updated_at'     => now(),
        ]);
    }

    /**
     * CONVERGENCE POINT — ambos caminos terminan aquí.
     * products.stock = SUM(product_lots.qty_available WHERE quality_status='aprobado')
     * Si no hay tabla de lotes, el stock ya está en products.stock directamente.
     */
    public function syncProductStock(int $productId): void
    {
        if (!Schema::hasTable('product_lots')) return;

        $col = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available'
             : (Schema::hasColumn('product_lots', 'stock') ? 'stock' : null);
        if (!$col) return;

        $q = DB::table('product_lots')->where('product_id', $productId);
        if (Schema::hasColumn('product_lots', 'quality_status')) {
            $q->where(function($qq) { $qq->whereNull('quality_status')->orWhere('quality_status', 'aprobado'); });
        }
        $total = (int) $q->sum($col);
        DB::table('products')->where('id', $productId)->update(['stock' => $total, 'updated_at' => now()]);
    }

    public function kardex(Request $request, $id)
    {
        $productQuery = DB::table('products')->where('id', $id);
        $this->applyTenant($productQuery, '', 'products');
        $product = $productQuery->first();
        if (!$product) {
            return response()->json(['message' => 'Producto no encontrado.'], 404);
        }

        if (!Schema::hasTable('inventory_movements')) {
            return response()->json(['message' => 'Tabla de movimientos no existe.'], 404);
        }

        $movements = DB::table('inventory_movements as m')
            ->where('m.product_id', $id)
            ->leftJoin('users as u', 'u.id', '=', 'm.user_id')
            ->select('m.*', DB::raw("COALESCE(u.name, 'Sistema') as responsible"))
            ->orderBy('m.created_at')
            ->get();

        // Blindaje de costo: el kardex expone product.cost y m.unit_cost. Para
        // roles no gerenciales (cajero incluido) se anulan.
        if (! \App\Support\Roles::esGerencial($request->user())) {
            if (is_object($product) && property_exists($product, 'cost')) {
                $product->cost = null;
            }
            foreach ($movements as $mv) {
                if (is_object($mv) && property_exists($mv, 'unit_cost')) {
                    $mv->unit_cost = null;
                }
            }
            unset($mv);
        }

        $format = $request->input('format', 'pdf');
        if ($format === 'json') {
            return response()->json(['product' => $product, 'movements' => $movements]);
        }

        $company = app()->has('tenant') ? app('tenant') : null;

        return $this->buildKardexPdf($product, $movements, $company);
    }

    /**
     * FPDF usa fuentes core en CP1252; el texto de la app es UTF-8. Sin
     * convertir, acentos (ó, º, ñ) salen como "Ã³"/"Â°" y además ensanchan
     * el texto, desbordando las celdas y "deformando" la tabla.
     */
    private function kardexText($s): string
    {
        $s = (string) $s;
        $conv = @iconv('UTF-8', 'windows-1252//TRANSLIT//IGNORE', $s);
        return $conv !== false ? $conv : $s;
    }

    private function buildKardexPdf($product, $movements, $company = null)
    {
        require_once app_path('Libraries/FPDF/fpdf.php');

        $pdf = new \FPDF('L', 'mm', 'A4');
        $pdf->SetAutoPageBreak(true, 12);
        $pdf->AddPage();

        // ── Cabecera: datos de la compañía ──
        $razon     = $company->razon_social ?? $company->nombre_comercial ?? '';
        $comercial = $company->nombre_comercial ?? '';
        $ruc       = $company->ruc ?? '';
        $direccion = $company->direccion ?? '';

        $pdf->SetFont('Helvetica', 'B', 12);
        $pdf->Cell(0, 7, $this->kardexText($razon ?: 'KARDEX'), 0, 1, 'L');
        $pdf->SetFont('Helvetica', '', 9);
        if ($comercial && $comercial !== $razon) {
            $pdf->Cell(0, 5, $this->kardexText($comercial), 0, 1, 'L');
        }
        if ($ruc) {
            $pdf->Cell(0, 5, $this->kardexText('RUC: ' . $ruc), 0, 1, 'L');
        }
        if ($direccion) {
            $pdf->Cell(0, 5, $this->kardexText($direccion), 0, 1, 'L');
        }

        $pdf->Ln(1);
        $pdf->SetFont('Helvetica', 'B', 13);
        $pdf->Cell(0, 8, 'KARDEX DE PRODUCTO', 0, 1, 'C');

        $pdf->SetFont('Helvetica', '', 9);
        $pdf->Cell(0, 5, $this->kardexText('Fecha de emisión: ' . date('d/m/Y H:i')), 0, 1, 'R');
        $pdf->Cell(0, 5, $this->kardexText('CÓDIGO: ' . str_pad($product->id, 12, '0', STR_PAD_LEFT)), 0, 1);
        $pdf->Cell(0, 5, $this->kardexText('PRODUCTO: ' . $product->name), 0, 1);
        $pdf->Ln(2);

        // ── Cabecera de tabla en dos niveles (grupos + columnas) ──
        // widths: Fecha, Doc, Usuario | Ent(Cant,Prec,Monto) | Sal(Cant,Prec,Monto) | Stock(U,Caja) | Concepto, Lote
        $widths = [34, 14, 28, 17, 16, 18, 17, 16, 18, 17, 17, 30, 24];

        $pdf->SetFont('Helvetica', 'B', 7);
        $pdf->SetFillColor(210, 210, 210);
        // Fila superior: grupos
        $pdf->Cell($widths[0] + $widths[1] + $widths[2], 6, '', 1, 0, 'C', true);
        $pdf->Cell($widths[3] + $widths[4] + $widths[5], 6, $this->kardexText('ENTRADAS'), 1, 0, 'C', true);
        $pdf->Cell($widths[6] + $widths[7] + $widths[8], 6, $this->kardexText('SALIDAS'), 1, 0, 'C', true);
        $pdf->Cell($widths[9] + $widths[10], 6, $this->kardexText('SALDO'), 1, 0, 'C', true);
        $pdf->Cell($widths[11] + $widths[12], 6, '', 1, 1, 'C', true);

        // Fila inferior: columnas
        $headers = ['Fecha y hora', 'Nº Doc', 'Usuario', 'Cantidad', 'Precio', 'Monto', 'Cantidad', 'Precio', 'Monto', 'Stock Unit', 'Stock Caja', 'Concepto', 'Lote'];
        foreach ($headers as $i => $h) {
            $pdf->Cell($widths[$i], 6, $this->kardexText($h), 1, 0, 'C', true);
        }
        $pdf->Ln();

        $totalInQty = 0;
        $totalInMonto = 0;
        $totalOutQty = 0;
        $totalOutMonto = 0;
        $runningStock = 0;

        $pdf->SetFont('Helvetica', '', 7);
        $pdf->SetFillColor(255, 255, 255);

        foreach ($movements as $m) {
            $isOut = ($m->type && strpos($m->type, 'out') !== false) || (isset($m->qty) && $m->qty < 0);
            $absQty = abs($m->qty ?? 0);
            $unitPrice = $m->unit_price ?? 0;
            $monto = $absQty * $unitPrice;

            if ($isOut) {
                $totalOutQty += $absQty;
                $totalOutMonto += $monto;
                $runningStock -= $absQty;
            } else {
                $totalInQty += $absQty;
                $totalInMonto += $monto;
                $runningStock += $absQty;
            }

            // Fecha + hora del movimiento (YYYY-MM-DD HH:MM).
            $fecha = isset($m->created_at) ? substr(str_replace('T', ' ', (string) $m->created_at), 0, 16) : '';
            $nroDoc = $m->source_id ?? '';
            $usuario = $m->responsible ?? 'Sistema';
            $concepto = $m->notes ?? $m->type ?? 'Movimiento';
            $lote = $m->lot ?? '';

            $pdf->Cell($widths[0], 6, $this->kardexText($fecha), 1, 0, 'L');
            $pdf->Cell($widths[1], 6, $this->kardexText((string) $nroDoc), 1, 0, 'C');
            $pdf->Cell($widths[2], 6, $this->kardexText(mb_substr($usuario, 0, 20)), 1, 0, 'L');

            if ($isOut) {
                $pdf->Cell($widths[3], 6, '', 1, 0, 'R');
                $pdf->Cell($widths[4], 6, '', 1, 0, 'R');
                $pdf->Cell($widths[5], 6, '', 1, 0, 'R');
                $pdf->Cell($widths[6], 6, number_format($absQty, 0), 1, 0, 'R');
                $pdf->Cell($widths[7], 6, number_format($unitPrice, 2), 1, 0, 'R');
                $pdf->Cell($widths[8], 6, number_format($monto, 2), 1, 0, 'R');
            } else {
                $pdf->Cell($widths[3], 6, number_format($absQty, 0), 1, 0, 'R');
                $pdf->Cell($widths[4], 6, number_format($unitPrice, 2), 1, 0, 'R');
                $pdf->Cell($widths[5], 6, number_format($monto, 2), 1, 0, 'R');
                $pdf->Cell($widths[6], 6, '', 1, 0, 'R');
                $pdf->Cell($widths[7], 6, '', 1, 0, 'R');
                $pdf->Cell($widths[8], 6, '', 1, 0, 'R');
            }

            $pdf->Cell($widths[9], 6, number_format($runningStock, 0), 1, 0, 'R');
            $pdf->Cell($widths[10], 6, '1.00', 1, 0, 'R');
            $pdf->Cell($widths[11], 6, $this->kardexText(mb_substr($concepto, 0, 22)), 1, 0, 'L');
            $pdf->Cell($widths[12], 6, $this->kardexText(mb_substr((string) $lote, 0, 16)), 1, 1, 'L');
        }

        $pdf->SetFont('Helvetica', 'B', 7);
        $pdf->Cell($widths[0], 6, 'TOTALES', 1, 0, 'L');
        $pdf->Cell($widths[1], 6, '', 1, 0, 'C');
        $pdf->Cell($widths[2], 6, '', 1, 0, 'L');
        $pdf->Cell($widths[3], 6, number_format($totalInQty, 0), 1, 0, 'R');
        $pdf->Cell($widths[4], 6, '', 1, 0, 'R');
        $pdf->Cell($widths[5], 6, number_format($totalInMonto, 2), 1, 0, 'R');
        $pdf->Cell($widths[6], 6, number_format($totalOutQty, 0), 1, 0, 'R');
        $pdf->Cell($widths[7], 6, '', 1, 0, 'R');
        $pdf->Cell($widths[8], 6, number_format($totalOutMonto, 2), 1, 0, 'R');
        $pdf->Cell($widths[9], 6, number_format($runningStock, 0), 1, 0, 'R');
        $pdf->Cell($widths[10], 6, '', 1, 0, 'R');
        $pdf->Cell($widths[11], 6, '', 1, 0, 'L');
        $pdf->Cell($widths[12], 6, '', 1, 1, 'L');

        $filename = 'Kardex_' . str_replace(' ', '_', $product->name) . '_' . date('Y-m-d_Hi') . '.pdf';
        return response($pdf->Output('S'), 200)
            ->header('Content-Type', 'application/pdf')
            ->header('Content-Disposition', 'attachment; filename="' . $filename . '"');
    }
}
