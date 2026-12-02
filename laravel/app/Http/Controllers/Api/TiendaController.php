<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\AgenciasShalom;
use App\Support\Botica\HubApp;
use App\Support\Botica\PedidoCodigo;
use App\Support\GlobalSetting;
use App\Support\ProductoVigente;
use App\Support\TiendaDiseno;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Schema;

/**
 * La tienda web pública (rubro perfumería, Import King): la API que consume la
 * app estática de `/<slug>/`. La empresa sale del TenantMiddleware (cabecera
 * X-Tenant-Slug que pone nginx); no hay sesión.
 *
 * Respeta el mecanismo de siempre: el pedido se guarda en wa_pedidos con
 * estado `web` y desde ahí lo valida, cobra (nota de venta, boleta o factura)
 * y despacha el equipo en «Pedidos web». Lo nuevo es el número de orden por
 * empresa (PedidoCodigo) y la página de la orden, que el cliente abre como un
 * reporte de su compra.
 *
 * Se enciende con la misma app del hub que la vitrina (vitrina-web) y lee su
 * configuración (vitrina.c{id}.json): una sola llave para apagar la tienda.
 */
class TiendaController extends Controller
{
    private const SLUG = 'vitrina-web';
    private const POR_PAGINA = 24;
    /** Días que espera un pedido sin pagar antes de pasar a «vencido». */
    private const DIAS_VIGENCIA = 3;

    private function tenant(): ?object
    {
        return app()->bound('tenant') ? app('tenant') : null;
    }

    private function abierta(?object $t): bool
    {
        return $t && ! empty($t->id) && HubApp::activa((int) $t->id, self::SLUG);
    }

    private function cfg(int $tid): array
    {
        $j = json_decode((string) GlobalSetting::get("vitrina.c{$tid}.json"), true);
        return is_array($j) ? $j : [];
    }

    private static function attrs($raw): array
    {
        $a = is_string($raw) ? json_decode($raw, true) : (is_array($raw) ? $raw : null);
        return is_array($a) ? $a : [];
    }

    private function hayAtributos(): bool
    {
        static $hay = null;
        return $hay ??= Schema::hasColumn('products', 'atributos');
    }

    /** Fila pública de un producto: nada de costo, proveedor ni lote. */
    private function fila($p, array $ofertas): array
    {
        $a = self::attrs($p->atributos ?? null);
        return [
            'id'      => (int) $p->id,
            'nombre'  => (string) $p->name,
            'marca'   => (string) ($p->manufacturer ?? ''),
            'conc'    => (string) ($p->concentration ?? ''),
            'ml'      => (int) ($a['ml'] ?? 0) ?: null,
            'genero'  => (string) ($a['genero'] ?? ''),
            'familia' => (string) ($a['familia'] ?? ''),
            'precio'  => (float) $p->price,
            'oferta'  => $ofertas[(int) $p->id] ?? null,
            'stock'   => max(0, (int) $p->stock),
            'img'     => ProductController::imageUrlFor($p),
            'cat'     => $p->category_id ? (int) $p->category_id : null,
            'destacado' => (bool) ($a['destacado'] ?? false),
        ];
    }

    private function ofertas(array $c): array
    {
        $hoy = now()->toDateString();
        if (($c['ofertas_desde'] ?? '') !== '' && $hoy < $c['ofertas_desde']) return [];
        if (($c['ofertas_hasta'] ?? '') !== '' && $hoy > $c['ofertas_hasta']) return [];
        $o = [];
        foreach (($c['destacados'] ?? []) as $d) {
            if (($d['oferta'] ?? null) !== null) $o[(int) $d['id']] = (float) $d['oferta'];
        }
        return $o;
    }

    /** Productos que la tienda puede mostrar: vigentes, con precio y publicados. */
    private function base(int $tid)
    {
        $q = DB::table('products')->where('company_id', $tid)
            ->whereRaw(ProductoVigente::sql('products'))
            ->where('price', '>', 0);
        if ($this->hayAtributos()) {
            $q->whereRaw("COALESCE((atributos->>'publicado')::boolean, true)");
        }
        return $q;
    }

    private function columnas(): array
    {
        $c = ['id', 'name', 'price', 'stock', 'image_path', 'category_id', 'manufacturer', 'concentration'];
        if ($this->hayAtributos()) $c[] = 'atributos';
        return $c;
    }

    /** GET /public/tienda — marca, textos, filtros disponibles. */
    public function inicio()
    {
        $t = $this->tenant();
        if (! $this->abierta($t)) return response()->json(['message' => 'Tienda no disponible.'], 404);
        $tid = (int) $t->id;
        $c = $this->cfg($tid);
        $co = DB::table('companies')->where('id', $tid)->first();

        $todos = $this->base($tid)->get($this->columnas());
        $marcas = $todos->pluck('manufacturer')->filter()->map(fn ($m) => trim($m))->unique()->sort()->values();
        $familias = $todos->map(fn ($p) => self::attrs($p->atributos ?? null)['familia'] ?? '')->filter()->unique()->sort()->values();
        $cats = DB::table('categories')->where('company_id', $tid)
            ->whereIn('id', $todos->pluck('category_id')->filter()->unique())
            ->orderBy('name')->get(['id', 'name'])
            ->map(fn ($r) => ['id' => (int) $r->id, 'nombre' => $r->name])->values();

        $wa = preg_replace('/\D/', '', (string) ($c['whatsapp'] ?? $co->telefono ?? ''));
        if (strlen($wa) === 9) $wa = '51' . $wa;

        return response()->json([
            'nombre'    => (string) ($co->nombre_comercial ?? ''),
            'razon'     => (string) ($co->razon_social ?? ''),
            // El RUC solo se publica cuando la empresa ya emite en producción:
            // en beta la empresa puede llevar un RUC de prueba.
            'ruc'       => ($co->sunat_mode ?? '') === 'produccion' ? (string) ($co->ruc ?? '') : '',
            'direccion' => (string) ($co->direccion ?? ''),
            'distrito'  => (string) ($co->distrito ?? ''),
            'titulo'    => (string) ($c['titulo'] ?? ''),
            'bajada'    => (string) ($c['bajada'] ?? ''),
            'diseno'    => TiendaDiseno::normalizar((array) ($c['diseno'] ?? [])),
            'destacados' => array_values(array_map(fn ($d) => ['id' => (int) ($d['id'] ?? 0)], (array) ($c['destacados'] ?? []))),
            'horario'   => (string) ($c['horario'] ?? ''),
            'delivery'  => (string) ($c['delivery_texto'] ?? ''),
            'whatsapp'  => $wa,
            'logo'      => ! empty($co->logo_data) ? '/public/company/logo' : null,
            'total'     => $todos->count(),
            'marcas'    => $marcas,
            'familias'  => $familias,
            'categorias' => $cats,
            'pagos'     => ['yape', 'transferencia'],
            'comprobantes' => $c['comprobantes'] ?? ['nota'],
            // El cliente escribe la oficina: una lista habría que actualizarla cada vez
            // que Shalom cambia de sedes.
            'shalom'    => ! empty($c['shalom']),
            // Datos para pagar: se muestran en el checkout. Viven en la config
            // de la tienda (vitrina.c{id}.json → pagos); vacío = no se ofrece.
            'pago'      => [
                'yape' => array_intersect_key((array) ($c['pagos']['yape'] ?? []), array_flip(['numero', 'titular'])),
                'transferencia' => array_intersect_key((array) ($c['pagos']['transferencia'] ?? []), array_flip(['banco', 'cuenta', 'cci', 'titular'])),
            ],
        ]);
    }

    /** GET /public/tienda/productos?f=&genero=&familia=&marca=&cat=&orden=&page= */
    public function productos(Request $request)
    {
        $t = $this->tenant();
        if (! $this->abierta($t)) return response()->json(['message' => 'Tienda no disponible.'], 404);
        $tid = (int) $t->id;
        $q = $this->base($tid);

        $f = mb_substr(trim((string) $request->query('f', '')), 0, 60);
        if ($f !== '') {
            $q->where(fn ($w) => $w->where('name', 'ilike', "%{$f}%")->orWhere('manufacturer', 'ilike', "%{$f}%"));
        }
        $marca = mb_substr(trim((string) $request->query('marca', '')), 0, 60);
        if ($marca !== '') $q->where('manufacturer', 'ilike', $marca);
        $cat = (int) $request->query('cat', 0);
        if ($cat > 0) $q->where('category_id', $cat);
        if ($this->hayAtributos()) {
            $g = strtolower((string) $request->query('genero', ''));
            // «Ella» y «Él» incluyen los unisex y los que aún no tienen género: el
            // cliente que filtra por Ella espera ver todo lo que puede usar.
            if ($g === 'unisex') $q->whereRaw("atributos->>'genero' = 'unisex'");
            elseif (in_array($g, ['mujer', 'hombre'], true)) {
                $q->whereRaw("COALESCE(NULLIF(atributos->>'genero', ''), 'unisex') IN (?, 'unisex')", [$g]);
            }
            $fam = mb_substr(trim((string) $request->query('familia', '')), 0, 60);
            if ($fam !== '') $q->whereRaw("atributos->>'familia' ILIKE ?", [$fam]);
            if ($request->boolean('destacados')) $q->whereRaw("COALESCE((atributos->>'destacado')::boolean, false)");
        }

        $orden = (string) $request->query('orden', '');
        $q->orderByRaw('(stock > 0) DESC');
        match ($orden) {
            'precio_asc'  => $q->orderBy('price'),
            'precio_desc' => $q->orderByDesc('price'),
            'nuevos'      => $q->orderByDesc('id'),
            default       => $q->orderBy('name'),
        };

        $page = max(1, (int) $request->query('page', 1));
        $total = (clone $q)->count();
        $ofertas = $this->ofertas($this->cfg($tid));
        $items = $q->offset(($page - 1) * self::POR_PAGINA)->limit(self::POR_PAGINA)
            ->get($this->columnas())->map(fn ($p) => $this->fila($p, $ofertas))->all();

        return response()->json(['items' => $items, 'total' => $total, 'page' => $page, 'por_pagina' => self::POR_PAGINA]);
    }

    /** GET /public/tienda/productos/{id} — ficha con descripción y notas. */
    public function producto($id)
    {
        $t = $this->tenant();
        if (! $this->abierta($t)) return response()->json(['message' => 'Tienda no disponible.'], 404);
        $tid = (int) $t->id;
        $p = $this->base($tid)->where('id', (int) $id)->first($this->columnas());
        if (! $p) return response()->json(['message' => 'Ese perfume ya no está en la tienda.'], 404);

        $a = self::attrs($p->atributos ?? null);
        $fila = $this->fila($p, $this->ofertas($this->cfg($tid)));
        $fila['descripcion'] = (string) ($a['descripcion'] ?? '');
        $fila['notas'] = [
            'salida'  => (string) ($a['notas']['salida'] ?? ''),
            'corazon' => (string) ($a['notas']['corazon'] ?? ''),
            'fondo'   => (string) ($a['notas']['fondo'] ?? ''),
        ];
        // Tres del mismo género o familia para «también te puede gustar».
        $rel = $this->base($tid)->where('id', '!=', (int) $p->id)->where('stock', '>', 0);
        if ($this->hayAtributos() && in_array($fila['genero'], ['mujer', 'hombre'], true)) {
            $rel->whereRaw("COALESCE(NULLIF(atributos->>'genero', ''), 'unisex') IN (?, 'unisex')", [$fila['genero']]);
        }
        $fila['relacionados'] = $rel->inRandomOrder()->limit(4)->get($this->columnas())
            ->map(fn ($r) => $this->fila($r, []))->all();

        return response()->json($fila);
    }

    // ═══════════ Categorías de la tienda (sistema, con sesión) ═══════════

    /** GET /botica/tienda/categorias — categorías con su conteo y la lista de perfumes para asignar. */
    public function categorias()
    {
        $t = $this->tenant();
        if (! $t || empty($t->id)) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $tid = (int) $t->id;
        $cats = DB::table('categories')->where('company_id', $tid)->orderBy('name')->get(['id', 'name']);
        $prods = DB::table('products')->where('company_id', $tid)->whereRaw(ProductoVigente::sql('products'))
            ->orderBy('name')->get(['id', 'name', 'manufacturer', 'category_id']);
        $cuenta = $prods->groupBy('category_id')->map->count();
        return response()->json([
            'categorias' => $cats->map(fn ($c) => ['id' => (int) $c->id, 'nombre' => $c->name, 'n' => (int) ($cuenta[$c->id] ?? 0)])->values(),
            'productos' => $prods->map(fn ($p) => ['id' => (int) $p->id, 'nombre' => $p->name, 'marca' => $p->manufacturer, 'cat' => $p->category_id ? (int) $p->category_id : null])->values(),
            'sin_categoria' => (int) ($cuenta[''] ?? 0),
        ]);
    }

    /** POST /botica/tienda/categorias/{id}/productos {ids:[...]} — estos perfumes pasan a esa categoría (los que salen quedan sin categoría). */
    public function categoriaProductos(Request $request, $id)
    {
        $t = $this->tenant();
        if (! $t || empty($t->id)) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $tid = (int) $t->id;
        $cid = (int) $id;
        if (! DB::table('categories')->where('company_id', $tid)->where('id', $cid)->exists()) {
            return response()->json(['message' => 'Categoría no encontrada.'], 404);
        }
        $ids = array_values(array_unique(array_map('intval', (array) $request->input('ids', []))));
        DB::transaction(function () use ($tid, $cid, $ids) {
            DB::table('products')->where('company_id', $tid)->where('category_id', $cid)
                ->when($ids, fn ($q) => $q->whereNotIn('id', $ids))
                ->update(['category_id' => null, 'updated_at' => now()]);
            if ($ids) DB::table('products')->where('company_id', $tid)->whereIn('id', $ids)
                ->update(['category_id' => $cid, 'updated_at' => now()]);
        });
        if (method_exists(ProductController::class, 'forgetProductsIndex')) {
            try { ProductController::forgetProductsIndex(); } catch (\Throwable $e) { /* caché: no bloquea */ }
        }
        return $this->categorias();
    }

    // ═══════════ Pedido y orden ═══════════

    public static function firmaOrden(int $tid, string $codigo): string
    {
        return substr(hash_hmac('sha256', "tienda-orden:{$tid}:{$codigo}", (string) config('app.key')), 0, 24);
    }

    /**
     * GET /public/tienda/agencias?q=Tarapoto · ?lat=&lng=
     * Sedes de Shalom cerca de la ciudad que escribe el cliente o de su ubicación
     * (checkout, envío a provincia). Fuente y costos: App\Support\AgenciasShalom.
     */
    public function agencias(Request $request)
    {
        $t = $this->tenant();
        if (! $this->abierta($t)) return response()->json(['message' => 'Tienda no disponible.'], 404);
        $tid = (int) $t->id;
        if (empty($this->cfg($tid)['shalom'])) return response()->json(['message' => 'La tienda no hace envíos por Shalom.'], 404);
        if (! AgenciasShalom::disponible()) {
            return response()->json(['message' => 'El buscador de agencias no está disponible. Escribe tu agencia.', 'sin_buscador' => true], 503);
        }
        // Freno propio por IP (cada búsqueda nueva se paga en Google).
        $ip = (string) $request->ip();
        foreach ([["tienda-agencias-m:{$tid}:{$ip}", 20, 60], ["tienda-agencias-h:{$tid}:{$ip}", 150, 3600]] as [$k, $max, $seg]) {
            if (RateLimiter::tooManyAttempts($k, $max)) {
                return response()->json(['message' => 'Hiciste muchas búsquedas seguidas. Espera un momento.'], 429);
            }
            RateLimiter::hit($k, $seg);
        }
        $lat = $request->query('lat');
        $lng = $request->query('lng');
        try {
            $r = is_numeric($lat) && is_numeric($lng)
                ? AgenciasShalom::cerca($tid, (float) $lat, (float) $lng)
                : AgenciasShalom::enCiudad($tid, mb_substr((string) $request->query('q', ''), 0, 80));
        } catch (\RuntimeException $e) {
            $st = in_array($e->getCode(), [422, 503], true) ? $e->getCode() : 422;
            return response()->json(['message' => $e->getMessage(), 'sin_buscador' => $st === 503], $st);
        }
        $r['mapa'] = '/public/tienda/agencias/mapa?' . http_build_query(['c' => $r['clave']] + ($r['yo'] ? ['yo' => 1] : []));
        return response()->json($r);
    }

    /** GET /public/tienda/agencias/mapa?c=&sel=&yo= — el mapa (PNG) de una búsqueda ya hecha. La clave de Google no sale del servidor. */
    public function agenciasMapa(Request $request)
    {
        $t = $this->tenant();
        if (! $this->abierta($t)) return response('', 404);
        $tid = (int) $t->id;
        if (empty($this->cfg($tid)['shalom'])) return response('', 404);
        $sel = $request->query('sel');
        $png = AgenciasShalom::mapa($tid, (string) $request->query('c', ''), is_numeric($sel) ? max(0, min(30, (int) $sel)) : null, $request->boolean('yo'));
        if ($png === null) return response('', 404);
        return response($png, 200, ['Content-Type' => 'image/png', 'Cache-Control' => 'public, max-age=86400']);
    }

    /** POST /public/tienda/pedido — crea el pedido y devuelve su número de orden. */
    public function pedido(Request $request)
    {
        $t = $this->tenant();
        if (! $this->abierta($t)) return response()->json(['message' => 'Tienda no disponible.'], 404);
        $tid = (int) $t->id;
        if (! PedidoCodigo::disponible()) {
            return response()->json(['message' => 'Los pedidos en línea no están disponibles por ahora.'], 503);
        }

        // Freno propio: 8 pedidos por minuto y 40 por hora por IP.
        $ip = (string) $request->ip();
        foreach ([["tienda-pedido-m:{$tid}:{$ip}", 8, 60], ["tienda-pedido-h:{$tid}:{$ip}", 40, 3600]] as [$k, $max, $seg]) {
            if (RateLimiter::tooManyAttempts($k, $max)) {
                return response()->json(['message' => 'Hiciste muchos pedidos seguidos. Espera un momento y vuelve a intentarlo.'], 429);
            }
            RateLimiter::hit($k, $seg);
        }

        // El pedido llega como multipart: `datos` (JSON) + `voucher` (la foto o
        // PDF del Yape o de la transferencia). Se acepta también JSON puro.
        $d = json_decode((string) $request->input('datos', ''), true);
        if (! is_array($d)) $d = $request->all();
        $in = fn (string $k, $def = null) => data_get($d, $k, $def);

        // Trampa para robots: un campo que una persona no ve ni llena.
        if (trim((string) $in('web', '')) !== '') return response()->json(['message' => 'No se pudo registrar.'], 422);

        $cli = (array) $in('cliente', []);
        $nombre = mb_substr(trim((string) ($cli['nombre'] ?? '')), 0, 120);
        $tel = preg_replace('/\D/', '', (string) ($cli['telefono'] ?? ''));
        if (strlen($tel) === 11 && str_starts_with($tel, '51')) $tel = substr($tel, 2);
        $email = mb_substr(trim((string) ($cli['email'] ?? '')), 0, 120);
        $doc = preg_replace('/\D/', '', (string) ($cli['doc'] ?? ''));
        // Solo los comprobantes que la empresa habilitó para la tienda (por defecto, nota de venta).
        $permitidos = $this->cfg($tid)['comprobantes'] ?? ['nota'];
        $tipo = in_array($in('comprobante'), $permitidos, true) ? $in('comprobante') : $permitidos[0];
        $modalidad = in_array($in('modalidad'), ['delivery', 'shalom'], true) ? $in('modalidad') : 'recojo';
        if ($modalidad === 'shalom' && empty($this->cfg($tid)['shalom'])) $modalidad = 'recojo';
        $direccion = mb_substr(trim((string) $in('direccion', '')), 0, 300);
        // Envío a provincia por Shalom: la oficina que escribe el cliente. Va en direccion_texto: lo muestran ya la orden, el ticket y la venta.
        $agencia = mb_substr(trim((string) $in('agencia', '')), 0, 160);
        // La sede que el cliente escogió del buscador (nombre, dirección y punto en el mapa). Si no la
        // encontró, escribe la oficina a mano y llega solo `agencia`, como antes.
        $sede = (array) $in('sede', []);
        $sLat = $sede['lat'] ?? null;
        $sLng = $sede['lng'] ?? null;
        $sNom = mb_substr(trim(preg_replace('/\s+/u', ' ', (string) ($sede['nombre'] ?? ''))), 0, 120);
        $sDir = mb_substr(trim(preg_replace('/\s+/u', ' ', (string) ($sede['direccion'] ?? ''))), 0, 200);
        // Referencia del catálogo de Shalom («junto al terminal…»): ayuda a quien despacha y al cliente.
        $sRef = mb_substr(trim(preg_replace('/\s+/u', ' ', (string) ($sede['referencia'] ?? ''))), 0, 90);
        if ($sRef !== '' && $sDir !== '') $sDir .= " (Ref.: {$sRef})";
        $conSede = $modalidad === 'shalom' && $sNom !== '' && is_numeric($sLat) && is_numeric($sLng)
            && (float) $sLat > -18.5 && (float) $sLat < 0.1 && (float) $sLng > -81.5 && (float) $sLng < -68.5;
        if ($conSede) $agencia = mb_substr($sNom . ($sDir !== '' ? " — {$sDir}" : ''), 0, 300);
        if ($modalidad === 'shalom') $direccion = $agencia !== '' ? "Agencia Shalom: {$agencia}" : '';
        $pago = in_array($in('pago'), ['yape', 'plin', 'transferencia', 'efectivo'], true) ? $in('pago') : 'yape';
        $nota = mb_substr(trim((string) $in('nota', '')), 0, 300);

        $errores = [];
        if (mb_strlen($nombre) < 2) $errores['nombre'] = 'Escribe tu nombre.';
        if (! preg_match('/^9\d{8}$/', $tel)) $errores['telefono'] = 'Escribe un celular de 9 dígitos.';
        if ($email !== '' && ! filter_var($email, FILTER_VALIDATE_EMAIL)) $errores['email'] = 'Ese correo no parece válido.';
        if ($tipo === 'factura' && strlen($doc) !== 11) $errores['doc'] = 'La factura necesita un RUC de 11 dígitos.';
        // Obligatorio: es lo único que une los pedidos de un cliente con varios celulares.
        if ($tipo !== 'factura' && $doc === '') $errores['doc'] = 'Escribe tu DNI.';
        if ($tipo === 'boleta' && $doc !== '' && ! in_array(strlen($doc), [8, 11], true)) $errores['doc'] = 'El DNI tiene 8 dígitos.';
        if ($modalidad === 'delivery' && mb_strlen($direccion) < 6) $errores['direccion'] = 'Necesitamos la dirección de entrega.';
        if ($modalidad === 'shalom' && mb_strlen($agencia) < 3) $errores['agencia'] = 'Escoge tu agencia Shalom o escríbela.';
        if ($tipo === 'nota' && $doc !== '' && strlen($doc) !== 8) $errores['doc'] = 'El DNI tiene 8 dígitos.';

        // Voucher obligatorio: el tipo se decide por el CONTENIDO, no por el
        // nombre ni por lo que dice el navegador.
        $voucher = $request->file('voucher');
        $vExt = null;
        if (! $voucher || ! $voucher->isValid()) {
            $errores['voucher'] = 'Adjunta la captura de tu Yape o de tu transferencia.';
        } elseif ($voucher->getSize() > 6 * 1024 * 1024) {
            $errores['voucher'] = 'El archivo pesa más de 6 MB.';
        } else {
            $mime = (new \finfo(FILEINFO_MIME_TYPE))->file($voucher->getRealPath());
            $vExt = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp', 'application/pdf' => 'pdf'][$mime] ?? null;
            if (! $vExt) $errores['voucher'] = 'El voucher debe ser una foto (JPG, PNG, WebP) o un PDF.';
        }
        if ($errores) return response()->json(['message' => 'Revisa los datos marcados.', 'errores' => $errores], 422);

        $ofertas = $this->ofertas($this->cfg($tid));
        $items = [];
        $ajustes = [];
        $faltas = [];
        $total = 0.0;
        // Venta al por mayor: hasta 9 999 unidades por perfume (mismo tope que la tienda).
        foreach (collect((array) $in('items', []))->take(50) as $i) {
            $pid = (int) ($i['id'] ?? 0);
            $q = max(1, min(9999, (int) ($i['q'] ?? 0)));
            if (! $pid) continue;
            // El precio SIEMPRE del servidor: el navegador solo dice qué y cuánto.
            $p = $this->base($tid)->where('id', $pid)->first(['id', 'name', 'price', 'stock']);
            if (! $p) continue;
            // Stock: de 1000 para arriba es «sin límite» (se carga 10000 para vender por mayor). Por debajo, no se vende más
            // de lo que hay (21-10: «me quedan 3 y en la página puedes agregar más»): el navegador ya lo limita, pero
            // el servidor no se fía de él.
            $stock = (float) $p->stock;
            if ($stock < 1000 && $q > max(0, (int) floor($stock))) {
                $max = max(0, (int) floor($stock));
                $ajustes[] = ['id' => (int) $p->id, 'max' => $max];
                $faltas[] = $max > 0 ? "De {$p->name} solo quedan {$max}." : "{$p->name} se agotó.";
                continue;
            }
            $precio = round($ofertas[$pid] ?? (float) $p->price, 2);
            $items[] = [
                'product_id' => (int) $p->id, 'nombre' => (string) $p->name,
                'qty' => $q, 'precio' => $precio, 'subtotal' => round($q * $precio, 2),
                'sin_stock' => (float) $p->stock < $q,
            ];
            $total += $q * $precio;
        }
        if ($faltas) {
            return response()->json(['message' => implode(' ', $faltas) . ' Revisamos tu bolsa: confirma de nuevo.', 'ajustes' => $ajustes], 422);
        }
        if (! $items) return response()->json(['message' => 'Tu bolsa está vacía.'], 422);

        // Los pedidos web sin pagar no se borran: pasan a «vencido» y quedan
        // en el reporte (cuántos se cayeron también es un dato del negocio).
        DB::table('wa_pedidos')->where('company_id', $tid)->where('estado', 'web')
            ->where('created_at', '<', now()->subDays(self::DIAS_VIGENCIA))
            ->update(['estado' => 'vencido', 'updated_at' => now()]);

        $id = DB::table('wa_pedidos')->insertGetId([
            'company_id' => $tid, 'numero' => '51' . $tel, 'nombre' => $nombre,
            'estado' => 'web', 'origen' => 'web',
            'items' => json_encode($items, JSON_UNESCAPED_UNICODE), 'total' => round($total, 2),
            'modalidad' => $modalidad, 'direccion_texto' => $modalidad !== 'recojo' ? $direccion : null,
            // Punto de la sede Shalom escogida: el sistema la abre en el mapa.
            'lat' => $conSede ? round((float) $sLat, 7) : null, 'lng' => $conSede ? round((float) $sLng, 7) : null,
            'comprobante_tipo' => $tipo, 'doc_cliente' => $doc ?: null,
            'email' => $email ?: null, 'pago_metodo' => $pago,
            'nota' => $nota !== '' ? 'Tienda web · ' . $nota : 'Tienda web',
            'created_at' => now(), 'updated_at' => now(),
        ] + \App\Support\Botica\Campanas::alCrear($tid));   // campaña de marca vigente, si la app está instalada
        $codigo = PedidoCodigo::asignar($tid, $id);

        // El voucher va al almacén (Garage) con respaldo en disco local. Se
        // guarda en las columnas de la captura de Yape: «Pedidos web» ya sabe
        // mostrarla al confirmar el pago.
        $clave = "vouchers/{$tid}/{$codigo}-" . bin2hex(random_bytes(4)) . ".{$vExt}";
        $bin = file_get_contents($voucher->getRealPath());
        $disco = null;
        foreach (['s3', 'local'] as $dk) {
            try {
                if (\Illuminate\Support\Facades\Storage::disk($dk)->put($clave, $bin)) { $disco = $dk; break; }
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning("voucher {$codigo} en {$dk}: " . $e->getMessage());
            }
        }
        if ($disco) {
            DB::table('wa_pedidos')->where('id', $id)->update([
                'yape_ruta' => $clave, 'yape_disco' => $disco,
                'yape_mime' => $vExt === 'pdf' ? 'application/pdf' : 'image/' . ($vExt === 'jpg' ? 'jpeg' : $vExt),
            ]);
        }
        // La IA lee el voucher DESPUÉS de responder al cliente (no le hace esperar).
        if ($disco && \App\Support\Botica\LectorVoucher::disponible()) {
            app()->terminating(fn () => \App\Support\Botica\LectorVoucher::revisarPedido($id));
        }

        $lineas = implode("\n", array_map(fn ($it) => "• {$it['qty']} × {$it['nombre']}", $items));
        return response()->json([
            'codigo' => $codigo,
            'firma'  => self::firmaOrden($tid, $codigo),
            'total'  => round($total, 2),
            'mensaje' => "Hola, hice el pedido *{$codigo}* en la tienda web:\n{$lineas}\nTotal: S/ "
                . number_format(round($total, 2), 2) . "\nPago: " . ucfirst($pago) . '.',
        ], 201);
    }

    private const ETAPAS = [
        // estado interno        → etapa visible (0 recibido · 1 pago · 2 pagado · 3 envío · 4 entregado)
        'web' => 0, 'armando' => 0, 'modalidad' => 0, 'ubicacion' => 0, 'comprobante' => 0, 'doc' => 0,
        'pago' => 1, 'pago_opcion' => 1, 'por_validar' => 1,
        'pagado' => 2, 'preparando' => 2,
        'en_camino' => 3, 'por_recoger' => 3,
        'entregado' => 4,
    ];

    /** GET /public/tienda/orden/{codigo}/{firma} — la orden como reporte para el cliente. */
    /** POST /public/tienda/orden/{codigo}/{firma}/voucher — el cliente adjunta su comprobante de pago. */
    public function ordenVoucher(Request $request, $codigo, $firma)
    {
        $t = $this->tenant();
        if (! $t || empty($t->id)) return response()->json(['message' => 'No encontrado.'], 404);
        $tid = (int) $t->id;
        $codigo = strtoupper((string) $codigo);
        if (! hash_equals(self::firmaOrden($tid, $codigo), (string) $firma)) {
            return response()->json(['message' => 'Enlace no válido.'], 404);
        }
        $ip = (string) $request->ip();
        $k = "tienda-voucher:{$tid}:{$ip}";
        if (RateLimiter::tooManyAttempts($k, 10)) {
            return response()->json(['message' => 'Subiste varios archivos seguidos. Espera un momento.'], 429);
        }
        RateLimiter::hit($k, 600);

        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('codigo', $codigo)->first();
        if (! $p) return response()->json(['message' => 'No encontramos esa orden.'], 404);
        if ($p->estado !== 'web') {
            return response()->json(['message' => 'Esta orden ya no espera el pago: no hace falta adjuntar nada.'], 422);
        }
        $f = $request->file('voucher');
        if (! $f || ! $f->isValid()) return response()->json(['message' => 'Adjunta la foto o el PDF de tu comprobante.'], 422);
        if ($f->getSize() > 6 * 1024 * 1024) return response()->json(['message' => 'El archivo pesa más de 6 MB.'], 422);
        $mime = (new \finfo(FILEINFO_MIME_TYPE))->file($f->getRealPath());
        $ext = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp', 'application/pdf' => 'pdf'][$mime] ?? null;
        if (! $ext) return response()->json(['message' => 'El comprobante debe ser una foto (JPG, PNG, WebP) o un PDF.'], 422);

        $clave = "vouchers/{$tid}/{$codigo}-" . bin2hex(random_bytes(4)) . ".{$ext}";
        $bin = file_get_contents($f->getRealPath());
        $disco = null;
        foreach (['s3', 'local'] as $dk) {
            try { if (\Illuminate\Support\Facades\Storage::disk($dk)->put($clave, $bin)) { $disco = $dk; break; } }
            catch (\Throwable $e) { \Illuminate\Support\Facades\Log::warning("voucher {$codigo} {$dk}: " . $e->getMessage()); }
        }
        if (! $disco) return response()->json(['message' => 'No se pudo guardar el archivo. Inténtalo otra vez.'], 500);

        $cambios = [
            'yape_ruta' => $clave, 'yape_disco' => $disco,
            'yape_mime' => $ext === 'pdf' ? 'application/pdf' : 'image/' . ($ext === 'jpg' ? 'jpeg' : $ext),
            'yape_monto' => null, 'yape_nombre' => null, 'yape_operacion' => null, 'yape_fecha' => null,
            'updated_at' => now(),
        ];
        if (\Illuminate\Support\Facades\Schema::hasColumn('wa_pedidos', 'voucher_valido')) {
            $cambios['voucher_valido'] = null; $cambios['voucher_nota'] = null;
        }
        DB::table('wa_pedidos')->where('id', $p->id)->update($cambios);
        if (\App\Support\Botica\LectorVoucher::disponible()) {
            $id = (int) $p->id;
            app()->terminating(fn () => \App\Support\Botica\LectorVoucher::revisarPedido($id));
        }
        return response()->json(['ok' => true]);
    }

    public function orden($codigo, $firma)
    {
        $t = $this->tenant();
        if (! $t || empty($t->id)) return response()->json(['message' => 'No encontrado.'], 404);
        $tid = (int) $t->id;
        $codigo = strtoupper((string) $codigo);
        if (! hash_equals(self::firmaOrden($tid, $codigo), (string) $firma)) {
            return response()->json(['message' => 'Enlace no válido.'], 404);
        }
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('codigo', $codigo)->first();
        if (! $p) return response()->json(['message' => 'No encontramos esa orden.'], 404);

        $items = json_decode((string) $p->items, true) ?: [];
        $ids = array_column($items, 'product_id');
        $fotos = DB::table('products')->where('company_id', $tid)->whereIn('id', $ids)
            ->get(['id', 'image_path', 'manufacturer'])->keyBy('id');
        $items = array_map(function ($it) use ($fotos) {
            $f = $fotos[$it['product_id'] ?? 0] ?? null;
            return [
                'nombre' => $it['nombre'], 'marca' => $f->manufacturer ?? '', 'qty' => (int) $it['qty'],
                'precio' => (float) $it['precio'], 'subtotal' => (float) $it['subtotal'],
                'img' => $f ? ProductController::imageUrlFor($f) : null,
            ];
        }, $items);

        $comprobante = null;
        if ($p->sale_id) {
            $v = DB::table('sales')->where('company_id', $tid)->where('id', $p->sale_id)->first();
            if ($v) {
                $tok = null;
                if (Schema::hasColumn('sales', 'public_token')) {
                    $tok = trim((string) ($v->public_token ?? ''));
                    if ($tok === '') {
                        $tok = bin2hex(random_bytes(20));
                        DB::table('sales')->where('id', $v->id)->update(['public_token' => $tok]);
                    }
                }
                $comprobante = [
                    'tipo'   => (string) ($v->document_type ?? $p->comprobante_tipo ?? ''),
                    'numero' => (string) ($v->number ?? ''),
                    'url'    => $tok ? '/public/comprobante/' . $tok : null,
                ];
            }
        }

        // Órdenes migradas de Tumisoft: el comprobante se emitió allá.
        if (! $comprobante && preg_match('/convertido allí en ([A-Z0-9]+-\d+)/u', (string) ($p->nota ?? ''), $m)) {
            $comprobante = ['tipo' => 'nota', 'numero' => $m[1], 'url' => null];
        }

        $estado = (string) $p->estado;
        return response()->json([
            'codigo'     => $codigo,
            'fecha'      => (string) $p->created_at,
            'estado'     => $estado,
            // Pedido web con voucher: ya está en «pago por confirmar».
            'etapa'      => $estado === 'web' && ! empty($p->yape_ruta) ? 1 : (self::ETAPAS[$estado] ?? null),
            'voucher'    => ! empty($p->yape_ruta),
            'voucher_valido' => isset($p->voucher_valido) ? (is_null($p->voucher_valido) ? null : (bool) $p->voucher_valido) : null,
            'voucher_nota' => $p->voucher_nota ?? null,
            // El cliente puede adjuntar (o volver a subir) el comprobante mientras la orden espera el pago.
            'puede_adjuntar' => $estado === 'web',
            'cerrado'    => in_array($estado, ['rechazado', 'cancelado', 'vencido'], true) ? $estado : null,
            'motivo'     => $estado === 'rechazado' ? (string) ($p->rechazo_motivo ?? '') : null,
            'cliente'    => (string) ($p->nombre ?? ''),
            'modalidad'  => (string) ($p->modalidad ?? ''),
            'direccion'  => (string) ($p->direccion_texto ?? ''),
            'pago'       => (string) ($p->pago_metodo ?? ''),
            'comprobante_tipo' => (string) ($p->comprobante_tipo ?? ''),
            'items'      => $items,
            'total'      => (float) $p->total,
            'comprobante' => $comprobante,
            'vence'      => $estado === 'web' ? (string) \Carbon\Carbon::parse($p->created_at)->addDays(self::DIAS_VIGENCIA) : null,
        ]);
    }
}
