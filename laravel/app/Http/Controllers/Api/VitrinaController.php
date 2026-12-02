<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Botica\HubApp;
use App\Support\GlobalSetting;
use App\Support\ProductoVigente;
use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Vitrina Web Express: la mini página pública de la botica (horario, WhatsApp,
 * servicios y productos destacados) con QR para la puerta.
 *
 * La configuración vive en system_settings (vitrina.c{id}.json) — sin
 * migraciones. La página pública solo existe con la app del hub instalada
 * (slug vitrina-web): desinstalarla la apaga sin borrar la configuración.
 */
class VitrinaController extends Controller
{
    private const SLUG = 'vitrina-web';

    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    public static function firma(int $id): string
    {
        // Corta a 16: el enlace va impreso en un cartel; 64 hex asusta.
        return substr(hash_hmac('sha256', 'vitrina:' . $id, (string) config('app.key')), 0, 16);
    }

    private function cfg(int $tid): array
    {
        $j = json_decode((string) GlobalSetting::get("vitrina.c{$tid}.json"), true);
        return is_array($j) ? $j : [];
    }

    /**
     * Frente público del tenant. El alias manda, SALVO en instancias por RUTA
     * (p.ej. https://dominio/emanuelpharma): ahí el alias es el dominio raíz
     * compartido y armaría URLs del pod equivocado — si APP_URL apunta al
     * mismo host pero con path, ese es el frente real.
     */
    private function baseHttp(int $tid): string
    {
        $co = DB::table('companies')->where('id', $tid)->first();
        $alias = trim((string) ($co->domain_alias ?? ''));
        $env = trim((string) (env('PUBLIC_APP_URL') ?: env('APP_URL', '')));
        if ($env !== '' && $alias !== '') {
            $host = (string) parse_url($env, PHP_URL_HOST);
            $path = trim((string) parse_url($env, PHP_URL_PATH), '/');
            if ($host === $alias && $path !== '') return rtrim($env, '/');
        }
        if ($alias !== '') return 'https://' . rtrim($alias, '/');
        return $env !== '' ? rtrim($env, '/') : '';
    }

    public function link(int $tid): ?string
    {
        $base = $this->baseHttp($tid);
        return $base === '' ? null : $base . '/api/public/vitrina/' . $tid . '/' . self::firma($tid);
    }

    /** QR del enlace vía proxy (sin llaves; cacheado un día). Null si el servicio no responde. */
    public function qrB64(string $url): ?string
    {
        return Cache::remember('vitrina_qr:' . md5($url), 86400, function () use ($url) {
            try {
                $r = Http::timeout(15)->get('https://api.qrserver.com/v1/create-qr-code/', [
                    'size' => '480x480', 'margin' => '2', 'data' => $url,
                ]);
                return $r->successful() ? base64_encode($r->body()) : null;
            } catch (\Throwable $e) {
                Log::warning('Vitrina QR: ' . $e->getMessage());
                return null;
            }
        });
    }

    /** GET|POST /botica/vitrina/config */
    public function config(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        if ($request->isMethod('post')) {
            $c = $this->cfg($tid);
            if ($request->has('diseno')) {
                $c['diseno'] = \App\Support\TiendaDiseno::guardar($request, (array) ($c['diseno'] ?? []));
            }
            foreach (['titulo', 'bajada', 'horario', 'whatsapp', 'delivery_texto'] as $k) {
                if ($request->has($k)) $c[$k] = mb_substr(trim((string) $request->input($k)), 0, 200);
            }
            if ($request->has('mostrar_servicios')) $c['mostrar_servicios'] = $request->boolean('mostrar_servicios');
            // Rubro del negocio: tematiza los textos de la tienda («la botica» /
            // «la tienda»). No toca business_type: eso es del sistema interno.
            if ($request->has('rubro')) {
                $c['rubro'] = $request->input('rubro') === 'tienda' ? 'tienda' : 'botica';
            }
            // Período de las ofertas (calendario): fuera del rango, los precios
            // de oferta de los destacados NO se aplican en la tienda.
            foreach (['ofertas_desde', 'ofertas_hasta'] as $k) {
                if ($request->has($k)) {
                    $v = (string) $request->input($k);
                    $c[$k] = preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) ? $v : '';
                    if ($c[$k] === '') unset($c[$k]);
                }
            }
            // Colores de marca de la tienda (hex #rrggbb; vacío = volver al default)
            foreach (['color', 'color2'] as $k) {
                if ($request->has($k)) {
                    $v = strtolower(trim((string) $request->input($k)));
                    $c[$k] = preg_match('/^#[0-9a-f]{6}$/', $v) ? $v : null;
                    if ($c[$k] === null) unset($c[$k]);
                }
            }
            if ($request->has('destacados')) {
                $c['destacados'] = collect((array) $request->input('destacados'))->take(12)->map(fn ($d) => [
                    'id' => (int) ($d['id'] ?? 0),
                    'oferta' => isset($d['oferta']) && $d['oferta'] !== '' && $d['oferta'] !== null ? round((float) $d['oferta'], 2) : null,
                ])->filter(fn ($d) => $d['id'] > 0)->values()->all();
            }
            // Comprobantes que ofrece la tienda web (perfumería): al menos uno.
            // Por defecto solo nota de venta, hasta que la empresa emita boletas
            // y facturas electrónicas.
            if ($request->has('comprobantes')) {
                $cs = array_values(array_intersect(['nota', 'boleta', 'factura'], (array) $request->input('comprobantes')));
                $c['comprobantes'] = $cs ?: ['nota'];
            }
            // Envío a provincia por Shalom en el checkout: interruptor y agencias que se ofrecen
            // (una por línea; el cliente igual puede escribir otra).
            if ($request->has('shalom')) $c['shalom'] = $request->boolean('shalom');
            if ($request->has('shalom_agencias')) {
                $c['shalom_agencias'] = collect((array) $request->input('shalom_agencias'))
                    ->map(fn ($a) => mb_substr(trim((string) $a), 0, 160))->filter()->unique()->take(400)->values()->all();
            }
            // Datos para pagar que muestra el checkout de la tienda web.
            if ($request->has('pagos')) {
                $pg = (array) $request->input('pagos');
                $txt = fn ($v, $max = 60) => mb_substr(trim((string) ($v ?? '')), 0, $max);
                $c['pagos'] = [
                    'yape' => ['numero' => preg_replace('/\D/', '', (string) ($pg['yape']['numero'] ?? '')), 'titular' => $txt($pg['yape']['titular'] ?? '')],
                    'transferencia' => [
                        'banco' => $txt($pg['transferencia']['banco'] ?? '', 40),
                        'cuenta' => preg_replace('/[^0-9-]/', '', (string) ($pg['transferencia']['cuenta'] ?? '')),
                        'cci' => preg_replace('/\D/', '', (string) ($pg['transferencia']['cci'] ?? '')),
                        'titular' => $txt($pg['transferencia']['titular'] ?? ''),
                    ],
                ];
            }
            GlobalSetting::set("vitrina.c{$tid}.json", json_encode($c, JSON_UNESCAPED_UNICODE));
        }

        $c = $this->cfg($tid);
        $link = $this->link($tid);

        // Los destacados vuelven con nombre y precio ACTUALES del catálogo.
        $dest = [];
        foreach (($c['destacados'] ?? []) as $d) {
            $p = DB::table('products')->where('company_id', $tid)->where('id', (int) $d['id'])->first(['id', 'name', 'price']);
            if ($p) $dest[] = ['id' => (int) $p->id, 'nombre' => $p->name, 'precio' => (float) $p->price, 'oferta' => $d['oferta'] ?? null];
        }

        return response()->json([
            'config' => [
                'titulo' => $c['titulo'] ?? '', 'bajada' => $c['bajada'] ?? '',
                'diseno' => \App\Support\TiendaDiseno::normalizar((array) ($c['diseno'] ?? [])),
                'horario' => $c['horario'] ?? '', 'whatsapp' => $c['whatsapp'] ?? '',
                'delivery_texto' => $c['delivery_texto'] ?? '',
                'color' => $c['color'] ?? '',
                'color2' => $c['color2'] ?? '',
                'rubro' => $c['rubro'] ?? 'botica',
                'ofertas_desde' => $c['ofertas_desde'] ?? '',
                'ofertas_hasta' => $c['ofertas_hasta'] ?? '',
                'ofertas_vigentes' => $this->ofertasVigentes($c),
                'mostrar_servicios' => $c['mostrar_servicios'] ?? true,
                'destacados' => $dest,
                'comprobantes' => $c['comprobantes'] ?? ['nota'],
                'shalom' => ! empty($c['shalom']),
                'shalom_agencias' => array_values((array) ($c['shalom_agencias'] ?? [])),
                'pagos' => [
                    'yape' => ['numero' => $c['pagos']['yape']['numero'] ?? '', 'titular' => $c['pagos']['yape']['titular'] ?? ''],
                    'transferencia' => array_merge(['banco' => '', 'cuenta' => '', 'cci' => '', 'titular' => ''], (array) ($c['pagos']['transferencia'] ?? [])),
                ],
            ],
            // Tienda web propia (rubro con tienda estática): su dirección pública.
            'tienda_url' => ($b = $this->baseHttp($tid)) !== '' ? $b . '/' : null,
            'link' => $link,
            'qr_b64' => $link ? $this->qrB64($link) : null,
            'app_activa' => HubApp::activa($tid, self::SLUG),
        ]);
    }

    /** GET /botica/vitrina/buscar-productos?f=… — compartido con el encarte. */
    public function buscarProductos(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $f = trim((string) $request->query('f', ''));
        if (mb_strlen($f) < 2) return response()->json(['items' => []]);

        $items = DB::table('products')->where('company_id', $tid)
            ->whereRaw(ProductoVigente::sql('products'))
            ->where(fn ($q) => $q->where('name', 'ilike', "%{$f}%")->orWhere('generic_name', 'ilike', "%{$f}%"))
            ->orderBy('name')->limit(10)
            ->get(['id', 'name', 'price'])
            ->map(fn ($p) => ['id' => (int) $p->id, 'nombre' => $p->name, 'precio' => (float) $p->price])->all();

        return response()->json(['items' => $items]);
    }

    // ═══════════ La tienda pública ═══════════

    public function baseApi(int $tid): string
    {
        $base = $this->baseHttp($tid);
        return $base === '' ? '' : $base . '/api';
    }

    /** El WhatsApp que recibe pedidos: el configurado → el de la LÍNEA del bot → el de la empresa. */
    private function numeroPedidos(int $tid, array $c, object $co): string
    {
        $n = preg_replace('/\D/', '', (string) ($c['whatsapp'] ?? ''));
        if ($n !== '') return strlen($n) === 9 ? '51' . $n : $n;

        // La línea vinculada es donde vive el bot de ventas: si el cliente
        // escribe ahí, el flujo Yape→captura→comprobante sigue solo.
        $deLinea = Cache::remember("vitrina_linea:{$tid}", 3600, function () use ($tid) {
            try {
                $instancia = \App\Support\WhatsApp::config($tid)['instance'] ?? '';
                if ($instancia === '') return '';
                // El listado se llama distinto en cada motor (fetchInstances
                // contra /instance/all) y el filtro por nombre no siempre se
                // respeta; el recorrido defensivo vive en WhatsApp.
                $deInstancia = WhatsApp::numeroDeInstancia($instancia);
                if ($deInstancia !== null && $deInstancia !== '') return $deInstancia;
            } catch (\Throwable $e) {
                Log::warning('Vitrina linea: ' . $e->getMessage());
            }
            return '';
        });
        if ($deLinea !== '') return $deLinea;

        return WhatsApp::normalizar((string) ($co->telefono ?? $co->phone ?? '')) ?? '';
    }

    /** Productos para la grilla: id, n(ombre), p(recio), o(ferta), s(tock), img, cat. */
    /** Las ofertas rigen solo dentro del período elegido (sin fechas = siempre). */
    private function ofertasVigentes(array $c): bool
    {
        $hoy = now()->toDateString();
        $desde = (string) ($c['ofertas_desde'] ?? '');
        $hasta = (string) ($c['ofertas_hasta'] ?? '');
        if ($desde !== '' && $hoy < $desde) return false;
        if ($hasta !== '' && $hoy > $hasta) return false;
        return true;
    }

    private function productosPublicos(int $tid, string $f, string $cat, int $page, array $c): array
    {
        $ofertas = [];
        if ($this->ofertasVigentes($c)) {
            foreach (($c['destacados'] ?? []) as $d) {
                if (($d['oferta'] ?? null) !== null) $ofertas[(int) $d['id']] = (float) $d['oferta'];
            }
        }

        $q = DB::table('products')->where('company_id', $tid)
            ->whereRaw(ProductoVigente::sql('products'));
        if ($f !== '') {
            $q->where(fn ($w) => $w->where('name', 'ilike', "%{$f}%")->orWhere('generic_name', 'ilike', "%{$f}%"));
        }
        if ($cat !== '') $q->where('category_id', (int) $cat);

        $base = $this->baseApi($tid);
        return $q->orderByRaw('(stock > 0) DESC')->orderBy('name')
            ->offset(max(0, $page - 1) * 24)->limit(24)
            ->get(['id', 'name', 'price', 'stock', 'image_path', 'category_id', 'presentation', 'generic_name'])
            ->map(function ($p) use ($ofertas, $base) {
                $img = ProductController::imageUrlFor($p);
                return [
                    'id' => (int) $p->id, 'n' => $p->name,
                    'p' => (float) $p->price, 'o' => $ofertas[(int) $p->id] ?? null,
                    's' => (int) $p->stock,
                    'img' => $img ? $base . $img : null,
                    'cat' => $p->category_id ? (int) $p->category_id : null,
                    'pr' => $p->presentation ?: null,
                    'g' => $p->generic_name ?: null,
                ];
            })->all();
    }

    /** GET /public/vitrina/{id}/{sig}/buscar — el JSON de la grilla. */
    public function publicaBuscar(Request $request, $id, $sig)
    {
        $tid = (int) $id;
        if (! preg_match('/^[a-f0-9]{16}$/', (string) $sig) || ! hash_equals(self::firma($tid), (string) $sig)
            || ! HubApp::activa($tid, self::SLUG)) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }
        $items = $this->productosPublicos(
            $tid,
            mb_substr(trim((string) $request->query('f', '')), 0, 60),
            preg_replace('/\D/', '', (string) $request->query('cat', '')),
            max(1, (int) $request->query('page', 1)),
            $this->cfg($tid)
        );
        return response()->json(['items' => $items]);
    }

    /** POST /public/vitrina/{id}/{sig}/pedido — pre-pedido de la tienda (vive 2 días). */
    public function publicaPedido(Request $request, $id, $sig)
    {
        $tid = (int) $id;
        if (! preg_match('/^[a-f0-9]{16}$/', (string) $sig) || ! hash_equals(self::firma($tid), (string) $sig)
            || ! HubApp::activa($tid, self::SLUG)) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }
        // El código se genera SIEMPRE que exista la tabla: queda el histórico
        // en el módulo aunque el bot esté apagado, y cuando se active podrá
        // reclamarse (dentro de sus 2 días). Sin tabla, cae a la lista simple.
        if (! \Illuminate\Support\Facades\Schema::hasTable('wa_pedidos')) {
            return response()->json(['message' => 'El pedido con código no está disponible; se enviará la lista.'], 422);
        }

        $c = $this->cfg($tid);
        $ofertas = [];
        foreach (($c['destacados'] ?? []) as $d) {
            if (($d['oferta'] ?? null) !== null) $ofertas[(int) $d['id']] = (float) $d['oferta'];
        }

        $items = [];
        $total = 0.0;
        foreach (collect((array) $request->input('items', []))->take(15) as $i) {
            $pid = (int) ($i['id'] ?? 0);
            $q = max(1, min(99, (int) ($i['q'] ?? 0)));
            if (! $pid) continue;
            // El precio SIEMPRE del servidor: el navegador solo dice qué y cuánto.
            $p = DB::table('products')->where('company_id', $tid)->where('id', $pid)
                ->whereRaw(ProductoVigente::sql('products'))->first(['id', 'name', 'price', 'stock']);
            if (! $p) continue;
            $precio = round($ofertas[$pid] ?? (float) $p->price, 2);
            $items[] = [
                'product_id' => (int) $p->id, 'nombre' => (string) $p->name,
                'qty' => $q, 'precio' => $precio, 'subtotal' => round($q * $precio, 2),
                'sin_stock' => (float) $p->stock < $q,
            ];
            $total += $q * $precio;
        }
        if (! $items) return response()->json(['message' => 'El pedido llegó vacío.'], 422);

        // Autolimpieza: los pre-pedidos web nunca reclamados mueren a los 2 días.
        DB::table('wa_pedidos')->where('company_id', $tid)->where('estado', 'web')
            ->where('created_at', '<', now()->subDays(2))->delete();

        $pid = DB::table('wa_pedidos')->insertGetId([
            'company_id' => $tid, 'numero' => '', 'estado' => 'web',
            'items' => json_encode($items, JSON_UNESCAPED_UNICODE), 'total' => round($total, 2),
            'created_at' => now(), 'updated_at' => now(),
        ] + \App\Support\Botica\Campanas::alCrear($tid));   // campaña de marca vigente, si la app está instalada

        // El mensaje viaja COMPLETO: código reclamable + detalle + total + pago.
        // Así el chat guarda el pedido legible aunque el bot esté apagado.
        $lineas = implode("\n", array_map(fn ($it) => "{$it['qty']} {$it['nombre']}", $items));
        return response()->json([
            'codigo' => 'WA-' . $pid,
            'mensaje' => "Hola 👋 Mi pedido *WA-{$pid}* es:\n{$lineas}\nTotal: S/ " . number_format(round($total, 2), 2) . "\nYa hice el pago. ✅",
        ]);
    }

    /** GET /public/vitrina/{id}/{sig}[?cartel=1] — la tienda que ve el vecindario. */
    public function publica(Request $request, $id, $sig)
    {
        $tid = (int) $id;
        if (! preg_match('/^[a-f0-9]{16}$/', (string) $sig) || ! hash_equals(self::firma($tid), (string) $sig)) {
            return response('No encontrado.', 404);
        }
        if (! HubApp::activa($tid, self::SLUG)) {
            return response('Esta vitrina no está activa.', 404);
        }
        $co = DB::table('companies')->where('id', $tid)->first();
        if (! $co) return response('No encontrado.', 404);
        $c = $this->cfg($tid);
        $marca = ($c['titulo'] ?? '') ?: ($co->nombre_comercial ?? $co->razon_social ?? 'Tienda');

        // El cartel imprimible para la puerta se mantiene: QR grande y listo.
        if ($request->boolean('cartel')) {
            $url = $this->link($tid) ?? '';
            $qr = $url ? $this->qrB64($url) : null;
            $m = htmlspecialchars($marca, ENT_QUOTES, 'UTF-8');
            $colorCartel = preg_match('/^#[0-9a-f]{6}$/', (string) ($c['color'] ?? '')) ? $c['color'] : '#0d2340';
            $html = '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
                . '<title>' . $m . '</title><style>body{margin:0;background:#fff;color:#0f172a;font-family:system-ui,sans-serif;text-align:center}'
                . 'header{background:' . $colorCartel . ';color:#fff;padding:26px 16px}h1{margin:0;font-size:26px}img{width:320px;max-width:82%;margin-top:26px;border:1px solid #dde4ec;border-radius:14px;padding:12px}'
                . 'h2{font-size:28px;margin:18px 0 4px}p{color:#64748b}</style></head><body>'
                . '<header><h1>' . $m . '</h1></header>'
                . ($qr ? '<img alt="QR" src="data:image/png;base64,' . $qr . '">' : '<p>' . htmlspecialchars($url, ENT_QUOTES, 'UTF-8') . '</p>')
                . '<h2>Escanéame 📱</h2><p>Precios, stock y pedidos por WhatsApp</p></body></html>';
            return response($html, 200)->header('Content-Type', 'text/html; charset=utf-8');
        }

        $inicial = Cache::remember("vitrina_ini:{$tid}", 60, fn () => $this->productosPublicos($tid, '', '', 1, $c));
        $cats = Cache::remember("vitrina_cats:{$tid}", 300, function () use ($tid) {
            return DB::table('categories as c')
                ->join('products as p', 'p.category_id', '=', 'c.id')
                ->where('p.company_id', $tid)->where('p.stock', '>', 0)
                ->whereRaw(ProductoVigente::sql('p'))
                ->groupBy('c.id', 'c.name')->orderBy('c.name')
                ->selectRaw('c.id, c.name, COUNT(*) as n')->limit(40)->get()
                ->map(fn ($x) => ['id' => (int) $x->id, 'n' => $x->name])->all();
        });

        $numero = $this->numeroPedidos($tid, $c, $co);
        $yape = trim((string) GlobalSetting::get("venta_wa.c{$tid}.yape"));

        $rubro = ($c['rubro'] ?? 'botica') === 'tienda' ? 'tienda' : 'botica';
        return response()->view('vitrina', [
            'marca' => $marca,
            'rubro' => $rubro,
            'colorMarca' => preg_match('/^#[0-9a-f]{6}$/', (string) ($c['color'] ?? '')) ? $c['color'] : '#0d2340',
            'colorAccion' => preg_match('/^#[0-9a-f]{6}$/', (string) ($c['color2'] ?? '')) ? $c['color2'] : '#00a651',
            'lema' => ($c['bajada'] ?? '') ?: ($rubro === 'botica' ? 'Siempre pensando en tu salud' : 'Pide por WhatsApp, te atendemos al toque'),
            'logo' => (string) ($co->logo_data ?? ''),
            'direccion' => (string) ($co->direccion ?? $co->address ?? ''),
            'horario' => (string) ($c['horario'] ?? ''),
            'delivery' => (string) ($c['delivery_texto'] ?? ''),
            'numeroPedidos' => $numero,
            'yape' => $yape !== '' ? $yape : null,
            'yapeNombre' => trim((string) GlobalSetting::get("venta_wa.c{$tid}.yape_nombre")) ?: null,
            'botActivo' => class_exists(\App\Support\Botica\VentaWaApp::class) && \App\Support\Botica\VentaWaApp::activa($tid),
            'datosJson' => json_encode([
                'cats' => $cats, 'inicial' => $inicial,
                'base' => $this->baseApi($tid) . '/public/vitrina/' . $tid . '/' . self::firma($tid),
                'numero' => $numero,
                'bot' => class_exists(\App\Support\Botica\VentaWaApp::class) && \App\Support\Botica\VentaWaApp::activa($tid),
            ], JSON_HEX_TAG | JSON_HEX_APOS | JSON_HEX_AMP | JSON_UNESCAPED_UNICODE),
        ])->header('Cache-Control', 'public, max-age=60');
    }
}
