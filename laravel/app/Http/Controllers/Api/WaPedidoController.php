<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Avisos\Cola;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

/**
 * Pedidos de venta por WhatsApp: el módulo donde la caja VALIDA el pago.
 *
 * Aceptar un pedido crea la venta por el MISMO flujo del POS (serie,
 * correlativo, caja, SUNAT) fabricando el request internamente — cero lógica
 * de venta duplicada — y luego envía el comprobante en PDF al WhatsApp del
 * cliente con el canal que ya usa el cajero.
 */
class WaPedidoController extends Controller
{
    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    private function hay(): bool
    {
        return Schema::hasTable('wa_pedidos');
    }

    public function index(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! $this->hay()) return response()->json(['items' => [], 'total' => 0, 'sin_tabla' => true]);

        $q = DB::table('wa_pedidos')->where('company_id', $tid);
        $estado = trim((string) $request->query('estado', ''));
        // Grupos del semáforo (tienda web): amarillo / verde / azul (entregado) / rojo.
        $grupos = [
            'g_pagado' => ['pagado', 'en_camino', 'por_recoger'],
            'g_entregado' => ['entregado'],
            'g_pendiente' => ['web', 'por_validar'],
            'g_rechazado' => ['rechazado', 'cancelado', 'vencido'],
        ];
        if (isset($grupos[$estado])) {
            $q->whereIn('estado', $grupos[$estado]);
        } elseif ($estado === 'g_archivado') {
            // Solo las archivadas (abajo); cualquier estado.
        } elseif ($estado === 'en_curso') {
            $q->whereIn('estado', ['web', 'armando', 'modalidad', 'ubicacion', 'comprobante', 'doc', 'pago_opcion', 'pago']);
        } elseif ($estado !== '') {
            $q->where('estado', $estado);
        }

        // Campañas (app del Hub): filtrar por una campaña o por «sin campaña», y
        // ordenar por campaña para que la lista se pueda agrupar con cabeceras.
        $conCampana = \App\Support\Botica\Campanas::disponible();
        // Buscador: lo que se está escribiendo (`q`) y los chips ya fijados (`terminos[]`).
        // Basta con que la orden coincida con uno.
        $terminos = array_values(array_filter(array_map(
            fn ($t) => mb_substr(trim((string) $t), 0, 80),
            array_merge([$request->query('q', '')], array_slice((array) $request->query('terminos', []), 0, 20))
        ), fn ($t) => $t !== ''));

        $agruparCampana = false;
        $deCampanas = fn ($w) => $w;
        if ($conCampana) {
            // Buscar un DNI o RUC ignora las campañas elegidas: un cliente puede tener
            // pedidos en varias y se despachan juntos.
            $porDocumento = $terminos && ! array_filter($terminos, fn ($t) => ! preg_match('/^\d{8}(\d{3})?$/', $t));
            $ids = array_filter(array_map('intval', explode(',', (string) $request->query('campana_ids', $request->query('campana_id', '')))));
            $sinCampana = $request->query('sin_campana') === '1';
            if (! $porDocumento && ($ids || $sinCampana)) {
                $deCampanas = fn ($w) => $w->where(function ($x) use ($ids, $sinCampana) {
                    if ($ids) $x->whereIn('campana_id', $ids);
                    if ($sinCampana) $x->orWhereNull('campana_id');
                });
            }
            $deCampanas($q);
            $agruparCampana = $request->query('agrupar') === 'campana';
        }

        // Archivadas: fuera de la lista salvo en su filtro; el buscador sin filtro las incluye
        // para poder encontrar cualquier orden. (Mismo criterio en backend-go/…/wapedidos.go.)
        $conArchivo = Schema::hasColumn('wa_pedidos', 'archivado_at');
        if ($conArchivo) {
            if ($estado === 'g_archivado') $q->whereNotNull('archivado_at');
            elseif (! ($terminos && $estado === '')) $q->whereNull('archivado_at');
        }
        if ($terminos) {
            $prefijo = strtoupper((string) (DB::table('pedido_secuencias')->where('company_id', $tid)->value('prefijo') ?: 'OV01'));
            $q->where(function ($w) use ($terminos, $prefijo) {
                foreach ($terminos as $t) $w->orWhere(fn ($x) => $this->coincide($x, $t, $prefijo));
            });
        }

        // Mismo cliente (02-11, Henry): quien compra en la mañana y otra vez en la tarde
        // deja dos órdenes. Mientras ninguna salió, se marcan como grupo (mismo DNI)
        // para despacharlas juntas. Solo se agrupan a la vista: cada orden conserva su
        // pago, su comprobante y su envío.
        // Se cuentan dentro de las campañas elegidas: «Mismo cliente · N» dice lo que abrirá.
        $juntos = $this->juntos($tid, $conArchivo, $deCampanas);
        if ($request->query('juntos') === '1') {
            $cliente = (string) $request->query('cliente', '');
            $ordenes = $cliente === '' ? $juntos : array_filter($juntos, fn ($j) => $j['clave'] === $cliente);
            $q->whereIn('estado', self::SIN_DESPACHAR)->whereIn('id', array_keys($ordenes))
                ->orderByRaw("COALESCE(NULLIF(doc_cliente, ''), numero)");
            if ($conArchivo) $q->whereNull('archivado_at');
        }

        // Agrupar: las de una misma campaña van juntas (las sin campaña al final), y dentro las más nuevas primero.
        if ($agruparCampana) $q->orderByRaw('campana_id DESC NULLS LAST');
        // Hasta 2000 por página: la pantalla ofrece «Mostrar: Todas» sobre una tabla de alto fijo (20-10).
        $pagina = $q->orderByDesc('id')->paginate(min(2000, max(1, (int) $request->query('per_page', 25))));

        // Lo que se decidió en «Pedidos por cliente» para lo que le falta al cliente de cada orden
        // (cambiar por otro, esperar o devolver). Sin la tabla, lista vacía y nada cambia.
        $faltantes = \App\Support\Botica\Faltantes::porOrden($tid);

        return response()->json([
            'items' => collect($pagina->items())->map(fn ($p) => $this->fila($p) + [
                'junto' => in_array($p->estado, self::SIN_DESPACHAR, true) && empty($p->archivado_at ?? null) ? ($juntos[(int) $p->id] ?? null) : null,
                'faltantes' => $faltantes[(int) $p->id] ?? [],
            ])->all(),
            'juntos' => count(array_unique(array_column($juntos, 'clave'))),
            'total' => $pagina->total(), 'page' => $pagina->currentPage(), 'last_page' => $pagina->lastPage(),
            'por_validar' => (int) DB::table('wa_pedidos')->where('company_id', $tid)->where('estado', 'por_validar')->count(),
            // Cuántas hay en cada estado: los filtros muestran el número.
            'conteos' => DB::table('wa_pedidos')->where('company_id', $tid)
                ->when($conArchivo, fn ($w) => $w->whereNull('archivado_at'))->groupBy('estado')
                ->selectRaw('estado, count(*) as n')->pluck('n', 'estado'),
            'archivados' => $conArchivo ? (int) DB::table('wa_pedidos')->where('company_id', $tid)->whereNotNull('archivado_at')->count() : 0,
        ]);
    }

    /** Un término del buscador: número de orden (OV01-38, 38, 000038), cliente, teléfono, DNI/RUC o comprobante. */
    private function coincide($q, string $busca, string $prefijo): void
    {
        $dig = preg_replace('/\D/', '', $busca);
        if (preg_match('/^([A-Za-z]{2}\d{2})-0*(\d{1,9})$/', $busca, $m) && strtoupper($m[1]) === $prefijo) {
            // «OV01-36» → OV01-000036
            $q->where('codigo', \App\Support\Botica\PedidoCodigo::formato($m[1], (int) $m[2]));
        } elseif ($dig !== '' && $dig === $busca && strlen($dig) <= 6) {
            // Número corto: el n.º de orden, no un pedazo de teléfono.
            $q->where('codigo', 'like', '%-' . str_pad(ltrim($dig, '0') ?: '0', 6, '0', STR_PAD_LEFT));
        } else {
            $like = '%' . mb_strtolower($busca) . '%';
            $q->where(function ($w) use ($like, $dig) {
                $w->whereRaw('LOWER(COALESCE(nombre, \'\')) LIKE ?', [$like])
                  ->orWhereRaw('LOWER(COALESCE(codigo, \'\')) LIKE ?', [$like])
                  ->orWhereRaw('LOWER(COALESCE(nota, \'\')) LIKE ?', [$like])
                  ->orWhereRaw('LOWER(COALESCE(items::text, \'\')) LIKE ?', [$like])
                  ->orWhereIn('sale_id', DB::table('sales')->whereRaw('LOWER(number) LIKE ?', [$like])->select('id'));
                if (strlen($dig) >= 6) $w->orWhere('numero', 'like', "%{$dig}%")->orWhere('doc_cliente', 'like', "%{$dig}%");
            });
        }
    }

    /** Órdenes que aún no salieron (ni en camino ni entregadas): las que se pueden despachar juntas. */
    private const SIN_DESPACHAR = ['web', 'por_validar', 'pagado', 'preparando', 'por_recoger'];

    /**
     * Clientes con más de una orden sin despachar: id de orden → {clave, dni, n, total, primero}.
     *
     * Manda el DNI: un cliente compra desde varios celulares y con varios nombres.
     * Una orden sin DNI (las de WhatsApp) se une por celular, siempre que ese
     * celular tenga un solo DNI: un teléfono compartido no junta a dos personas.
     */
    private function juntos(int $tid, bool $conArchivo, callable $deCampanas): array
    {
        $filas = $deCampanas(DB::table('wa_pedidos')->where('company_id', $tid))
            ->whereIn('estado', self::SIN_DESPACHAR)
            ->when($conArchivo, fn ($w) => $w->whereNull('archivado_at'))
            ->get(['id', 'numero', 'doc_cliente', 'total']);

        $docDe = fn ($f) => preg_replace('/\D/', '', (string) $f->doc_cliente);
        $docsDelCelular = [];
        foreach ($filas as $f) {
            if ($docDe($f) !== '' && $f->numero) $docsDelCelular[$f->numero][$docDe($f)] = true;
        }

        $grupos = [];
        foreach ($filas as $f) {
            $doc = $docDe($f);
            if ($doc === '' && count($docsDelCelular[$f->numero] ?? []) === 1) $doc = (string) array_key_first($docsDelCelular[$f->numero]);
            $clave = $doc !== '' ? "dni:{$doc}" : "cel:{$f->numero}";
            if ($doc !== '' || $f->numero) $grupos[$clave][] = $f;
        }

        $out = [];
        foreach ($grupos as $clave => $ordenes) {
            if (count($ordenes) < 2) continue;
            $grupo = [
                'clave' => $clave,
                'dni' => str_starts_with($clave, 'dni:') ? substr($clave, 4) : null,
                'n' => count($ordenes),
                'total' => round(array_sum(array_map(fn ($o) => (float) $o->total, $ordenes)), 2),
                'primero' => min(array_map(fn ($o) => (int) $o->id, $ordenes)),
            ];
            foreach ($ordenes as $o) $out[(int) $o->id] = $grupo;
        }
        return $out;
    }

    public function show(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $p) return response()->json(['message' => 'Pedido no encontrado.'], 404);

        $fila = $this->fila($p);

        // La captura viaja embebida: son ~200 KB y ahorra un endpoint con
        // firma; si el archivo ya no está, se dice en vez de romper el detalle.
        if ($p->yape_ruta && $p->yape_disco) {
            try {
                $bin = Storage::disk($p->yape_disco)->get($p->yape_ruta);
                $fila['captura'] = 'data:' . ($p->yape_mime ?: 'image/jpeg') . ';base64,' . base64_encode($bin);
            } catch (\Throwable $e) {
                $fila['captura_error'] = 'La captura no se pudo leer del almacenamiento.';
            }
        }

        // Pagos que llegaron por WhatsApp (además del voucher principal):
        // cada uno con su lectura y, si era otra captura del mismo pago, marcado.
        $fila['pagos'] = [];
        if (Schema::hasTable('wa_pedido_pagos')) {
            $pagos = DB::table('wa_pedido_pagos')->where('company_id', $tid)->where('pedido_id', $p->id)->orderBy('id')->limit(12)->get();
            foreach ($pagos as $g) {
                $img = null;
                // Se embeben solo los que no son ya el voucher principal: ese viaja en `captura`.
                if ($g->ruta && $g->disco && $g->ruta !== $p->yape_ruta) {
                    try {
                        $img = 'data:' . ($g->mime ?: 'image/jpeg') . ';base64,' . base64_encode(Storage::disk($g->disco)->get($g->ruta));
                    } catch (\Throwable $e) {
                        $img = null;
                    }
                }
                $fila['pagos'][] = [
                    'id' => (int) $g->id, 'numero' => $g->numero, 'es_pago' => $g->es_pago === null ? null : (bool) $g->es_pago,
                    'medio' => $g->medio, 'monto' => $g->monto !== null ? (float) $g->monto : null,
                    'operacion' => $g->operacion, 'nombre' => $g->nombre, 'fecha' => $g->fecha, 'nota' => $g->nota,
                    'duplicado' => (bool) $g->duplicado_de, 'principal' => $g->ruta === $p->yape_ruta,
                    'archivo' => $img, 'recibido_at' => (string) $g->created_at,
                ];
            }
        }

        // La conversación de WhatsApp que tiene esta orden como parámetro.
        $fila['conversacion'] = null;
        if (Schema::hasColumn('whatsapp_conversaciones', 'pedido_id')) {
            $c = DB::table('whatsapp_conversaciones')->where('company_id', $tid)
                ->where(fn ($q) => $q->where('pedido_id', $p->id)->orWhere('numero', preg_replace('/\D/', '', (string) $p->numero)))
                ->orderByRaw('CASE WHEN pedido_id = ? THEN 0 ELSE 1 END', [$p->id])->first();
            if ($c) {
                $fila['conversacion'] = [
                    'numero' => $c->numero, 'nombre' => $c->nombre, 'etapa' => $c->etapa, 'estado' => $c->estado,
                    'ultimo_texto' => $c->ultimo_texto, 'ultimo_mensaje_at' => $c->ultimo_mensaje_at ? (string) $c->ultimo_mensaje_at : null,
                    'es_de_esta_orden' => (int) $c->pedido_id === (int) $p->id,
                ];
            }
        }

        return response()->json($fila);
    }

    /**
     * POST /botica/wa-pedidos/{id}/items {items: [{product_id, qty, precio?}]}
     *
     * Carga o corrige los productos de una orden que aún espera su pago. Lo
     * necesita sobre todo la orden que llegó por WhatsApp solo con la captura:
     * sin productos no se puede emitir la venta. El precio por defecto es el
     * de la ficha; se puede cambiar (precio por mayor pactado en el chat).
     */
    public function items(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $p) return response()->json(['message' => 'Orden no encontrada.'], 404);
        if (! in_array($p->estado, ['web', 'por_validar'], true) || $p->sale_id) {
            return response()->json(['message' => 'Solo se cambian los productos de una orden que aún espera la confirmación del pago.'], 422);
        }

        $items = [];
        foreach (collect((array) $request->input('items', []))->take(50) as $i) {
            $pid = (int) ($i['product_id'] ?? 0);
            $q = (int) ($i['qty'] ?? 0);
            if (! $pid || $q < 1 || $q > 9999) continue;
            $prod = DB::table('products')->where('company_id', $tid)->where('id', $pid)->first(['id', 'name', 'price', 'stock']);
            if (! $prod) continue;
            $precio = isset($i['precio']) && is_numeric($i['precio']) && (float) $i['precio'] > 0
                ? round((float) $i['precio'], 2) : round((float) $prod->price, 2);
            $items[] = [
                'product_id' => (int) $prod->id, 'nombre' => (string) $prod->name, 'qty' => $q,
                'precio' => $precio, 'subtotal' => round($q * $precio, 2), 'sin_stock' => (float) $prod->stock < $q,
            ];
        }
        if (! $items) return response()->json(['message' => 'Agrega al menos un producto con su cantidad.'], 422);

        $total = round(array_sum(array_column($items, 'subtotal')), 2);
        $nota = (string) $p->nota;
        // La orden de WhatsApp ya no está «sin productos»: se quita ese aviso.
        $nota = trim(str_replace(\App\Support\Botica\PagoWhatsApp::NOTA_SIN_PRODUCTOS, 'WhatsApp · llegó el pago por el chat', $nota));
        DB::table('wa_pedidos')->where('id', $p->id)->update([
            'items' => json_encode($items, JSON_UNESCAPED_UNICODE), 'total' => $total, 'nota' => $nota ?: null, 'updated_at' => now(),
        ]);
        if ($p->numero) {
            \App\Support\Botica\Traza::anotar($tid, (string) $p->numero, 'orden', 'productos.cargados',
                'Productos de ' . ($p->codigo ?? 'la orden') . ' cargados por ' . (optional($request->user())->name ?? 'una persona') . ': S/ ' . number_format($total, 2),
                ['items' => count($items)], (int) $p->id);
        }
        Log::info('wa_pedidos: productos de la orden cambiados', ['company_id' => $tid, 'id' => $p->id, 'codigo' => $p->codigo ?? null, 'total' => $total, 'user_id' => optional($request->user())->id]);
        return response()->json($this->fila(DB::table('wa_pedidos')->where('id', $p->id)->first()));
    }

    /** Acepta (crea la venta + comprobante + aviso) o rechaza el pedido. */
    public function validar(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $p) return response()->json(['message' => 'Pedido no encontrado.'], 404);
        // `web`: pedido de la tienda web que el cliente pagó por fuera del bot
        // (Yape, transferencia o en tienda). La caja confirma que el dinero
        // llegó y se emite el comprobante igual que con la captura.
        if (! in_array($p->estado, ['por_validar', 'web'], true)) {
            return response()->json(['message' => "Este pedido está «{$p->estado}», no pendiente de validación."], 422);
        }

        $accion = (string) $request->input('accion');

        // La lógica vive en ValidacionPedido: es la MISMA que usa el «ok N»
        // del titular por WhatsApp — una sola verdad para aceptar un pago.
        if ($accion === 'rechazar') {
            $r = \App\Support\Botica\ValidacionPedido::rechazar($tid, $p, $request->user(), (string) $request->input('motivo', ''));
            return $r['ok']
                ? response()->json(['ok' => true, 'estado' => 'rechazado'])
                : response()->json(['message' => $r['message']], 422);
        }
        if ($accion !== 'aceptar') return response()->json(['message' => 'Acción no soportada.'], 422);

        // Comprobante elegido al confirmar (tienda web): solo uno de los que la
        // empresa habilitó, con su documento obligatorio. Se graba en el pedido
        // antes de crear la venta.
        if ($p->estado === 'web' && $request->filled('comprobante_tipo')) {
            $cfgT = json_decode((string) \App\Support\GlobalSetting::get("vitrina.c{$tid}.json"), true) ?: [];
            $permitidos = $cfgT['comprobantes'] ?? ['nota'];
            $tipo = (string) $request->input('comprobante_tipo');
            if (! in_array($tipo, $permitidos, true)) {
                return response()->json(['message' => 'Ese comprobante no está habilitado para la tienda web.'], 422);
            }
            $doc = preg_replace('/\D/', '', (string) $request->input('doc_cliente', $p->doc_cliente ?? ''));
            if ($tipo === 'factura' && strlen($doc) !== 11) {
                return response()->json(['message' => 'La factura necesita el RUC del cliente (11 dígitos).'], 422);
            }
            if ($tipo === 'boleta' && (float) $p->total >= 700 && strlen($doc) !== 8 && strlen($doc) !== 11) {
                return response()->json(['message' => 'Boleta desde S/ 700: SUNAT pide el DNI del cliente.'], 422);
            }
            $cambios = ['comprobante_tipo' => $tipo, 'doc_cliente' => $doc ?: null, 'updated_at' => now()];
            if ($request->filled('cliente_nombre')) $cambios['nombre'] = mb_substr(trim((string) $request->input('cliente_nombre')), 0, 120);
            DB::table('wa_pedidos')->where('id', $p->id)->update($cambios);
            $p = DB::table('wa_pedidos')->where('id', $p->id)->first();
        }

        $opts = $p->estado === 'web'
            ? ['desde_estado' => 'web', 'metodo' => self::metodoVenta($p->pago_metodo ?? null)]
            : [];
        $r = \App\Support\Botica\ValidacionPedido::aceptar($tid, $p, $request->user(), $opts);
        if (! $r['ok']) return response()->json(['message' => $r['message']], 422);
        return response()->json([
            'ok' => true, 'estado' => 'pagado', 'sale_id' => $r['sale_id'],
            'comprobante' => $r['comprobante'], 'despacho' => $r['despacho'],
        ]);
    }

    /**
     * POST /botica/wa-pedidos/{id}/archivar {archivar: bool} — saca una orden CERRADA de la
     * lista (o la restaura). No cambia su estado, su venta ni lo que ve el cliente.
     */
    public function archivar(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay() || ! Schema::hasColumn('wa_pedidos', 'archivado_at')) return response()->json(['message' => 'No disponible.'], 400);
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('id', (int) $id)->first(['id', 'estado', 'codigo', 'sale_id']);
        if (! $p) return response()->json(['message' => 'Pedido no encontrado.'], 404);
        $archivar = $request->boolean('archivar', true);
        // Regla del negocio: una orden archivada NUNCA cuenta en ventas. Por eso solo se archiva
        // lo que ya no es venta: rechazadas, anuladas o vencidas, y sin nota de venta vigente.
        if ($archivar && ! in_array($p->estado, ['rechazado', 'cancelado', 'vencido'], true)) {
            return response()->json(['message' => "Solo se archivan órdenes rechazadas, anuladas o vencidas. Esta está «{$p->estado}»: si no debe contar como venta, anúlala primero."], 422);
        }
        if ($archivar && $p->sale_id) {
            $venta = DB::table('sales')->where('company_id', $tid)->where('id', $p->sale_id)->first(['number', 'status']);
            if ($venta && ! in_array($venta->status, ['anulado', 'anulada'], true)) {
                return response()->json(['message' => "La {$venta->number} de esta orden sigue vigente y cuenta en ventas. Anula la orden primero."], 422);
            }
        }
        DB::table('wa_pedidos')->where('id', $p->id)->update(['archivado_at' => $archivar ? now() : null]);
        return response()->json(['ok' => true, 'archivado' => $archivar]);
    }

    /**
     * POST /botica/wa-pedidos/{id}/anular — anula la orden desde la lista.
     * - Por confirmar: es el mismo «rechazar» del detalle.
     * - Pagada (con venta): anula también la nota de venta por SaleController@cancel
     *   (mismo permiso sales:anular, devuelve el stock y deja auditoría) y cierra la orden.
     *   Las ventas migradas de Tumisoft nunca descontaron stock aquí: se anulan sin devolverlo.
     */
    public function anular(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $p) return response()->json(['message' => 'Pedido no encontrado.'], 404);
        $motivo = mb_substr(trim((string) $request->input('motivo', '')), 0, 200);

        if (in_array($p->estado, ['por_validar', 'web'], true)) {
            $r = \App\Support\Botica\ValidacionPedido::rechazar($tid, $p, $request->user(), $motivo);
            return $r['ok'] ? response()->json(['ok' => true, 'estado' => 'rechazado']) : response()->json(['message' => $r['message']], 422);
        }
        if (! in_array($p->estado, ['pagado', 'por_recoger', 'en_camino', 'entregado'], true)) {
            return response()->json(['message' => "Esta orden ya está «{$p->estado}»."], 422);
        }

        $numero = null;
        if ($p->sale_id) {
            $venta = DB::table('sales')->where('company_id', $tid)->where('id', $p->sale_id)->first(['id', 'number', 'status', 'client_uuid']);
            if ($venta && $venta->status !== 'anulado') {
                $numero = $venta->number;
                if (str_starts_with((string) $venta->client_uuid, 'tumisoft-')) {
                    if (! \App\Support\Permisos\Permisos::puede($request->user(), 'sales:anular')) {
                        return response()->json(['message' => 'No tienes el permiso de anular ventas (sales:anular).'], 403);
                    }
                    DB::table('sales')->where('id', $venta->id)->update(['status' => 'anulado', 'cancelled_at' => now(), 'cancel_reason' => $motivo ?: 'Orden anulada', 'updated_at' => now()]);
                } else {
                    $req = Request::create('/api/sales/' . $venta->id . '/cancel', 'POST', ['reason' => $motivo ?: 'Orden ' . ($p->codigo ?? '') . ' anulada']);
                    $req->setUserResolver(fn () => $request->user());
                    $res = app(\App\Http\Controllers\Api\SaleController::class)->cancel($req, $venta->id);
                    if ($res->getStatusCode() >= 400) {
                        return response()->json(['message' => json_decode($res->getContent(), true)['message'] ?? 'No se pudo anular la venta.'], $res->getStatusCode());
                    }
                }
            }
        }
        DB::table('wa_pedidos')->where('id', $p->id)->update([
            'estado' => 'cancelado', 'rechazo_motivo' => $motivo ?: null, 'updated_at' => now(),
        ]);
        Log::info('wa_pedidos: orden anulada', ['company_id' => $tid, 'id' => $p->id, 'venta' => $numero, 'user_id' => optional($request->user())->id]);
        return response()->json(['ok' => true, 'estado' => 'cancelado', 'venta_anulada' => $numero]);
    }

    /**
     * Elimina una orden que no llegó a venta (pendiente, rechazada, vencida o
     * de prueba). Si ya tiene comprobante emitido no se borra: la venta es
     * contable y se anula desde Ventas; borrar solo la orden dejaría una venta
     * sin su pedido y al cliente con un enlace muerto.
     * El número de orden no se reutiliza (la secuencia no retrocede).
     */
    public function eliminar(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $p) return response()->json(['message' => 'Pedido no encontrado.'], 404);

        if ($p->sale_id) {
            $venta = DB::table('sales')->where('company_id', $tid)->where('id', $p->sale_id)->first(['number', 'status']);
            if ($venta && ! in_array($venta->status, ['anulado', 'anulada'], true)) {
                return response()->json(['message' => "Esta orden ya tiene emitida la {$venta->number}. Anula primero esa venta en Ventas y luego elimina la orden."], 422);
            }
        }

        DB::table('wa_pedidos')->where('id', $p->id)->delete();
        // Los pagos de WhatsApp y la conversación se quedan, pero sueltos: sin
        // eso apuntarían a una orden que ya no existe.
        if (Schema::hasTable('wa_pedido_pagos')) {
            DB::table('wa_pedido_pagos')->where('company_id', $tid)->where('pedido_id', $p->id)->update(['pedido_id' => null, 'updated_at' => now()]);
        }
        if (Schema::hasColumn('whatsapp_conversaciones', 'pedido_id')) {
            DB::table('whatsapp_conversaciones')->where('company_id', $tid)->where('pedido_id', $p->id)->update(['pedido_id' => null, 'pedido_codigo' => null, 'updated_at' => now()]);
        }
        if ($p->yape_ruta && $p->yape_disco) {
            try { Storage::disk($p->yape_disco)->delete($p->yape_ruta); } catch (\Throwable $e) { /* el archivo huérfano no impide borrar */ }
        }
        Log::info('wa_pedidos: orden eliminada', ['company_id' => $tid, 'id' => $p->id, 'codigo' => $p->codigo ?? null, 'user_id' => optional($request->user())->id]);
        return response()->json(['ok' => true]);
    }

    // ═════════════════ Repartidores (CRUD del menú) ═════════════════

    public function repartidores(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Schema::hasTable('wa_repartidores')) return response()->json(['items' => [], 'sin_tabla' => true]);

        // «Libre» se calcula, no se guarda: un pedido en_camino con su número
        // lo ocupa, y entregarlo lo libera solo.
        $ocupados = DB::table('wa_pedidos')->where('company_id', $tid)->where('estado', 'en_camino')
            ->whereNotNull('delivery_numero')->pluck('delivery_numero')->all();

        $items = DB::table('wa_repartidores')->where('company_id', $tid)->where('activo', true)
            ->orderBy('nombre')->get()
            ->map(fn ($r) => [
                'id' => (int) $r->id, 'nombre' => $r->nombre, 'numero' => $r->numero,
                'disponible' => (bool) $r->disponible,
                'estado' => ! $r->disponible ? 'no_disponible' : (in_array($r->numero, $ocupados, true) ? 'en_reparto' : 'libre'),
                'ultima_asignacion_at' => $r->ultima_asignacion_at,
            ])->all();

        return response()->json(['items' => $items]);
    }

    public function repartidorGuardar(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid || ! Schema::hasTable('wa_repartidores')) return response()->json(['message' => 'No disponible.'], 400);

        $id = (int) $request->input('id', 0);
        $datos = [];
        if ($request->has('nombre')) {
            $nombre = mb_substr(trim((string) $request->input('nombre')), 0, 120);
            if ($nombre === '') return response()->json(['message' => 'Escribe el nombre del repartidor.'], 422);
            $datos['nombre'] = $nombre;
        }
        if ($request->has('numero')) {
            $numero = WhatsApp::normalizar((string) $request->input('numero'));
            if (! $numero) return response()->json(['message' => 'El número de WhatsApp no es válido.'], 422);
            $repite = DB::table('wa_repartidores')->where('company_id', $tid)->where('numero', $numero)
                ->when($id, fn ($q) => $q->where('id', '<>', $id))->exists();
            if ($repite) return response()->json(['message' => 'Ese número ya está registrado en otro repartidor.'], 422);
            $datos['numero'] = $numero;
        }
        if ($request->has('disponible')) $datos['disponible'] = $request->boolean('disponible');

        if ($id) {
            $ok = DB::table('wa_repartidores')->where('company_id', $tid)->where('id', $id)
                ->update($datos + ['updated_at' => now()]);
            if (! $ok && ! $datos) return response()->json(['message' => 'Nada que actualizar.'], 422);
        } else {
            if (empty($datos['nombre']) || empty($datos['numero'])) {
                return response()->json(['message' => 'El alta necesita nombre y número de WhatsApp.'], 422);
            }
            $id = DB::table('wa_repartidores')->insertGetId($datos + [
                'company_id' => $tid, 'activo' => true,
                'disponible' => $datos['disponible'] ?? true,
                'created_at' => now(), 'updated_at' => now(),
            ]);
        }

        return response()->json(['ok' => true, 'id' => $id]);
    }

    /** Baja lógica: no borra el historial de repartos que llevan su número. */
    public function repartidorBaja(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! Schema::hasTable('wa_repartidores')) return response()->json(['message' => 'No disponible.'], 400);
        DB::table('wa_repartidores')->where('company_id', $tid)->where('id', (int) $id)
            ->update(['activo' => false, 'disponible' => false, 'updated_at' => now()]);
        return response()->json(['ok' => true]);
    }

    /** Configuración del canal: encendido y datos del Yape. */
    public function config(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        if ($request->isMethod('post')) {
            if ($request->has('enabled')) {
                GlobalSetting::set("venta_wa.c{$tid}.enabled", $request->boolean('enabled') ? '1' : '0');
            }
            if ($request->has('yape')) {
                GlobalSetting::set("venta_wa.c{$tid}.yape", preg_replace('/[^\d]/', '', (string) $request->input('yape')));
            }
            if ($request->has('yape_nombre')) {
                GlobalSetting::set("venta_wa.c{$tid}.yape_nombre", mb_substr(trim((string) $request->input('yape_nombre')), 0, 80));
            }
        }

        return response()->json([
            'enabled'     => (string) GlobalSetting::get("venta_wa.c{$tid}.enabled") === '1',
            'yape'        => (string) GlobalSetting::get("venta_wa.c{$tid}.yape"),
            'yape_nombre' => (string) GlobalSetting::get("venta_wa.c{$tid}.yape_nombre"),
            'whatsapp_ok' => WhatsApp::estado($tid) === 'open',
            'maps_ok'     => (string) env('GOOGLE_MAPS_API_KEY', '') !== '',
            'tabla_ok'    => $this->hay(),
        ]);
    }

    /** POST /botica/wa-pedidos/{id}/cobrar — el mostrador cobra un «por recoger» y entrega. */
    public function cobrar(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $p) return response()->json(['message' => 'Pedido no encontrado.'], 404);

        $metodo = strtolower(trim((string) $request->input('metodo', 'efectivo')));
        if (! in_array($metodo, ['efectivo', 'yape', 'plin', 'tarjeta', 'transferencia'], true)) {
            return response()->json(['message' => 'Método de pago no soportado.'], 422);
        }

        $r = \App\Support\Botica\ValidacionPedido::aceptar($tid, $p, $request->user(), [
            'desde_estado' => 'por_recoger',
            'metodo' => $metodo,
            'estado_final' => 'entregado',
            'sin_despacho' => true,
            'msg_cliente' => "✅ Pago recibido y pedido *" . \App\Support\Botica\PedidoCodigo::de($p) . "* entregado. ¡Gracias por tu compra! 💚\nTu comprobante llega enseguida.",
        ]);
        if (! $r['ok']) return response()->json(['message' => $r['message']], 422);
        return response()->json(['ok' => true, 'estado' => 'entregado', 'sale_id' => $r['sale_id'], 'comprobante' => $r['comprobante']]);
    }

    // ═════════════════ Fase 2 · tracking del delivery ═════════════════

    /** Asigna repartidor: le escribe pidiendo su ubicación y avisa al cliente. */
    public function despachar(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $p) return response()->json(['message' => 'Pedido no encontrado.'], 404);
        if ($p->estado !== 'pagado') return response()->json(['message' => 'Solo se despacha un pedido ya pagado.'], 422);
        if ($p->modalidad !== 'delivery') return response()->json(['message' => 'Este pedido es de recojo en tienda.'], 422);

        $numero = WhatsApp::normalizar((string) $request->input('numero'));
        if (! $numero) return response()->json(['message' => 'El número del repartidor no es válido.'], 422);

        \App\Support\Botica\ValidacionPedido::despachar($tid, $p, $numero);

        return response()->json(['ok' => true, 'estado' => 'en_camino']);
    }

    /** Posiciones + ETA + mapa estático firmado (la key NUNCA sale al navegador). */
    public function tracking(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $p) return response()->json(['message' => 'Pedido no encontrado.'], 404);

        $out = [
            'estado' => $p->estado,
            'cliente' => ['lat' => $p->lat !== null ? (float) $p->lat : null, 'lng' => $p->lng !== null ? (float) $p->lng : null, 'direccion' => $p->direccion_texto],
            'delivery' => [
                'numero' => $p->delivery_numero,
                'lat' => $p->delivery_lat !== null ? (float) $p->delivery_lat : null,
                'lng' => $p->delivery_lng !== null ? (float) $p->delivery_lng : null,
                'hace_seg' => $p->delivery_actualizado_at ? max(0, now()->getTimestamp() - strtotime((string) $p->delivery_actualizado_at)) : null,
            ],
            'eta' => null, 'mapa_b64' => null,
            'link_publico' => $this->linkPublico($p),
        ];

        $poly = null;
        if ($p->delivery_lat !== null && $p->lat !== null) {
            $eta = $this->rutaEta((float) $p->delivery_lat, (float) $p->delivery_lng, (float) $p->lat, (float) $p->lng);
            if ($eta) { $out['eta'] = ['min' => $eta['min'], 'km' => $eta['km']]; $poly = $eta['poly']; }
        }
        if ($p->delivery_lat !== null || $p->lat !== null) {
            $out['mapa_b64'] = $this->mapaTracking($p, $poly);
        }

        return response()->json($out);
    }

    /** Marca entregado y se lo dice al cliente. */
    public function entregado(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $p) return response()->json(['message' => 'Pedido no encontrado.'], 404);
        if (! in_array($p->estado, ['en_camino', 'pagado'], true)) {
            return response()->json(['message' => "Este pedido está «{$p->estado}»."], 422);
        }
        DB::table('wa_pedidos')->where('id', $p->id)->update(['estado' => 'entregado', 'updated_at' => now()]);
        // `avisar: false` (Envíos Shalom, al cerrar varias órdenes viejas de una vez): sin WhatsApp.
        // Sin el campo, como siempre: se avisa.
        if ($request->boolean('avisar', true)) $this->avisarCliente($tid, $p->numero, $p->modalidad === 'recojo'
            ? "✅ Tu pedido *" . \App\Support\Botica\PedidoCodigo::de($p) . "* fue entregado en tienda. ¡Gracias por tu compra! 💚"
            : "✅ Tu pedido *" . \App\Support\Botica\PedidoCodigo::de($p) . "* fue entregado. ¡Gracias por tu compra! 💚");
        return response()->json(['ok' => true, 'estado' => 'entregado']);
    }

    /**
     * POST /botica/wa-pedidos/{id}/no-entregado — deshace «entregado» (se marcó por error o el
     * paquete no salió): la orden vuelve a «pagado», a la lista de despacho y a «Envíos Shalom».
     * No se le escribe al cliente: el aviso de entrega, si salió, ya no se puede retirar.
     */
    public function noEntregado(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $p) return response()->json(['message' => 'Pedido no encontrado.'], 404);
        if ($p->estado !== 'entregado') {
            return response()->json(['message' => "Este pedido está «{$p->estado}», no entregado."], 422);
        }
        DB::table('wa_pedidos')->where('id', $p->id)->update(['estado' => 'pagado', 'updated_at' => now()]);
        Log::info('WaPedido no-entregado: pedido ' . $p->id . ' (' . \App\Support\Botica\PedidoCodigo::de($p) . ') vuelve a pagado por el usuario ' . (int) optional($request->user())->id);
        return response()->json(['ok' => true, 'estado' => 'pagado']);
    }

    /** Manda al cliente el tiempo estimado actual. */
    public function avisarEta(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $p = DB::table('wa_pedidos')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $p) return response()->json(['message' => 'Pedido no encontrado.'], 404);
        if ($p->delivery_lat === null || $p->lat === null) {
            return response()->json(['message' => 'Aún no hay ubicación del repartidor o del cliente.'], 422);
        }
        $eta = $this->rutaEta((float) $p->delivery_lat, (float) $p->delivery_lng, (float) $p->lat, (float) $p->lng);
        if (! $eta) return response()->json(['message' => 'No se pudo calcular la ruta ahora.'], 422);

        $link = $this->linkPublico($p);
        $this->avisarCliente($tid, $p->numero,
            "🛵 Tu pedido *" . \App\Support\Botica\PedidoCodigo::de($p) . "* está a unos *{$eta['min']} min* (" . number_format($eta['km'], 1) . ' km).'
            . ($link ? "\nMíralo en vivo: {$link}" : ''));
        return response()->json(['ok' => true, 'eta' => ['min' => $eta['min'], 'km' => $eta['km']]]);
    }

    // ═══════════ Página pública de seguimiento (el cliente la abre) ═══════════

    /** Firma del enlace: sin sesión, pero imposible de adivinar. */
    public static function firma(int $id): string
    {
        return hash_hmac('sha256', 'wa-pedido:' . $id, (string) config('app.key'));
    }

    /** Base pública por empresa (mismo criterio que /public/coti). */
    private function basePublica(?object $co): string
    {
        $alias = trim((string) ($co->domain_alias ?? ''));
        if ($alias !== '') return 'https://' . rtrim($alias, '/') . '/api';
        $base = trim((string) env('PUBLIC_APP_URL', ''));
        if ($base === '') $base = trim((string) env('APP_URL', ''));
        return $base === '' ? '' : rtrim($base, '/') . '/api';
    }

    private function linkPublico(object $p): ?string
    {
        $co = DB::table('companies')->where('id', $p->company_id)->first();
        $base = $this->basePublica($co);
        if ($base === '') return null;
        return $base . '/public/pedido/' . $p->id . '/' . self::firma((int) $p->id);
    }

    /** GET /public/pedido/{id}/{sig}/datos — JSON con caché corta (costos Google acotados). */
    public function publicoDatos($id, $sig)
    {
        $p = $this->pedidoPublico((int) $id, (string) $sig);
        if (! $p) return response()->json(['message' => 'Enlace no válido.'], 404);

        $out = \Illuminate\Support\Facades\Cache::remember('wa_pub:' . $p->id, 15, function () use ($p) {
            $d = [
                'codigo' => \App\Support\Botica\PedidoCodigo::de($p),
                'estado' => $p->estado,
                'eta' => null, 'mapa_b64' => null,
                'hace_seg' => $p->delivery_actualizado_at ? max(0, now()->getTimestamp() - strtotime((string) $p->delivery_actualizado_at)) : null,
            ];
            if ($p->estado === 'en_camino' && $p->delivery_lat !== null && $p->lat !== null) {
                $eta = $this->rutaEta((float) $p->delivery_lat, (float) $p->delivery_lng, (float) $p->lat, (float) $p->lng);
                $d['eta'] = $eta ? ['min' => $eta['min'], 'km' => $eta['km']] : null;
                $d['mapa_b64'] = $this->mapaTracking($p, $eta['poly'] ?? null);
            } elseif ($p->estado === 'en_camino' && ($p->delivery_lat !== null || $p->lat !== null)) {
                $d['mapa_b64'] = $this->mapaTracking($p, null);
            }
            return $d;
        });

        return response()->json($out);
    }

    /** GET /public/pedido/{id}/{sig} — la página que abre el cliente desde WhatsApp. */
    public function publicoPagina($id, $sig)
    {
        $p = $this->pedidoPublico((int) $id, (string) $sig);
        if (! $p) return response('Enlace no válido.', 404);

        $co = DB::table('companies')->where('id', $p->company_id)->first();
        $marca = htmlspecialchars((string) ($co->nombre_comercial ?? $co->razon_social ?? 'Tu tienda'), ENT_QUOTES, 'UTF-8');
        $codigo = \App\Support\Botica\PedidoCodigo::de($p);
        $datosUrl = '/api/public/pedido/' . (int) $p->id . '/' . htmlspecialchars((string) $sig, ENT_QUOTES, 'UTF-8') . '/datos';

        $html = <<<HTML
<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Seguimiento {$codigo} · {$marca}</title>
<style>
  body { margin: 0; background: #f2f6f9; color: #0f172a; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  .w { max-width: 480px; margin: 0 auto; padding: 18px 14px 40px; }
  .marca { font-size: 12px; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; color: #067a6f; }
  h1 { font-size: 19px; font-weight: 800; margin: 2px 0 14px; border-left: 4px solid #0d2340; padding-left: 10px; }
  .card { background: #fff; border: 1px solid #dde4ec; border-radius: 14px; padding: 16px; margin-bottom: 12px; }
  .eta { font-size: 34px; font-weight: 800; font-variant-numeric: tabular-nums; line-height: 1.1; }
  .eta small { font-size: 13px; font-weight: 600; color: #64748b; }
  .estado { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 700; }
  .punto { width: 8px; height: 8px; border-radius: 999px; display: inline-block; }
  img { width: 100%; border-radius: 10px; border: 1px solid #dde4ec; display: block; }
  .pie { color: #94a3b8; font-size: 11px; text-align: center; margin-top: 14px; }
  .aviso { color: #475569; font-size: 13px; line-height: 1.6; margin: 0; }
</style>
</head>
<body>
<div class="w">
  <span class="marca">{$marca}</span>
  <h1>Tu pedido {$codigo}</h1>
  <div class="card" id="panel"><p class="aviso">Cargando el seguimiento…</p></div>
  <p class="pie">Se actualiza solo cada 15 segundos · azul = tu ubicación, rojo = el repartidor.</p>
</div>
<script>
(function () {
  var panel = document.getElementById('panel');
  var fin = false;
  function pinta(d) {
    if (!d) return;
    var h = '';
    if (d.estado === 'entregado') {
      fin = true;
      h = '<span class="estado" style="color:#00a651"><span class="punto" style="background:#00a651"></span>Entregado</span>'
        + '<p class="aviso" style="margin-top:8px">Tu pedido fue entregado. ¡Gracias por tu compra! 💚</p>';
    } else if (d.estado !== 'en_camino') {
      h = '<span class="estado" style="color:#2b7fd4"><span class="punto" style="background:#2b7fd4"></span>En preparación</span>'
        + '<p class="aviso" style="margin-top:8px">Tu pedido está en la tienda. Cuando salga el repartidor, aquí verás su trayecto y el tiempo de llegada.</p>';
    } else {
      h = '<span class="estado" style="color:#c2780a"><span class="punto" style="background:#c2780a"></span>En camino 🛵</span>';
      if (d.eta) {
        h += '<div class="eta" style="margin-top:6px">~' + d.eta.min + ' min <small>· ' + d.eta.km + ' km</small></div>';
      } else {
        h += '<p class="aviso" style="margin-top:8px">El repartidor ya salió; el tiempo estimado aparecerá en cuanto comparta su ubicación.</p>';
      }
      if (d.mapa_b64) h += '<div style="margin-top:12px"><img alt="Mapa del recorrido" src="data:image/png;base64,' + d.mapa_b64 + '"></div>';
      if (d.hace_seg != null) {
        var t = d.hace_seg < 60 ? d.hace_seg + ' s' : Math.round(d.hace_seg / 60) + ' min';
        h += '<p class="pie" style="text-align:left;margin:8px 0 0">Posición del repartidor de hace ' + t + '.</p>';
      }
    }
    panel.innerHTML = h;
  }
  function tirar() {
    if (fin) return;
    fetch('{$datosUrl}').then(function (r) { return r.json(); }).then(pinta).catch(function () {});
  }
  tirar();
  setInterval(tirar, 15000);
})();
</script>
</body>
</html>
HTML;

        return response($html, 200)->header('Content-Type', 'text/html; charset=utf-8');
    }

    private function pedidoPublico(int $id, string $sig): ?object
    {
        if (! $this->hay() || ! preg_match('/^[a-f0-9]{64}$/', $sig)) return null;
        if (! hash_equals(self::firma($id), $sig)) return null;
        return DB::table('wa_pedidos')->where('id', $id)->first();
    }

    /** Directions con caché corta: min, km y polyline de la ruta. */
    private function rutaEta(float $olat, float $olng, float $dlat, float $dlng): ?array
    {
        $key = (string) env('GOOGLE_MAPS_API_KEY', '');
        if ($key === '') return null;
        $cacheKey = 'wa_eta:' . round($olat, 4) . ',' . round($olng, 4) . ':' . round($dlat, 4) . ',' . round($dlng, 4);
        try {
            return \Illuminate\Support\Facades\Cache::remember($cacheKey, 20, function () use ($key, $olat, $olng, $dlat, $dlng) {
                $r = \Illuminate\Support\Facades\Http::timeout(15)->get('https://maps.googleapis.com/maps/api/directions/json', [
                    'origin' => "{$olat},{$olng}", 'destination' => "{$dlat},{$dlng}",
                    'mode' => 'driving', 'language' => 'es', 'key' => $key,
                ]);
                $leg = data_get($r->json(), 'routes.0.legs.0');
                if (! $leg) return null;
                return [
                    'min' => max(1, (int) round(((int) data_get($leg, 'duration.value', 0)) / 60)),
                    'km' => round(((int) data_get($leg, 'distance.value', 0)) / 1000, 2),
                    'poly' => (string) data_get($r->json(), 'routes.0.overview_polyline.points', ''),
                ];
            });
        } catch (\Throwable $e) {
            Log::warning('WaPedido rutaEta: ' . $e->getMessage());
            return null;
        }
    }

    /** Static Map firmado, patrón Impulso360: la key solo vive en el servidor. */
    private function mapaTracking(object $p, ?string $poly): ?string
    {
        try {
            $key = (string) env('GOOGLE_MAPS_API_KEY', '');
            if ($key === '') return null;
            $qs = http_build_query(['size' => '640x360', 'scale' => 2, 'maptype' => 'roadmap', 'language' => 'es', 'key' => $key]);
            if ($p->lat !== null) $qs .= '&markers=' . rawurlencode("color:blue|label:C|{$p->lat},{$p->lng}");
            if ($p->delivery_lat !== null) $qs .= '&markers=' . rawurlencode("color:red|label:D|{$p->delivery_lat},{$p->delivery_lng}");
            if ($poly) $qs .= '&path=' . rawurlencode('weight:4|color:0x0d2340cc|enc:' . $poly);
            $path = '/maps/api/staticmap?' . $qs;
            $secret = (string) env('GOOGLE_MAPS_URL_SECRET', '');
            if ($secret !== '' && ($dec = base64_decode(strtr($secret, '-_', '+/'))) !== false) {
                $sig = strtr(base64_encode(hash_hmac('sha1', $path, $dec, true)), '+/', '-_');
                $path .= '&signature=' . $sig;
            }
            $resp = \Illuminate\Support\Facades\Http::timeout(20)->get('https://maps.googleapis.com' . $path);
            return $resp->successful() ? base64_encode($resp->body()) : null;
        } catch (\Throwable $e) {
            Log::warning('WaPedido mapa: ' . $e->getMessage());
            return null;
        }
    }

    /** Medio de pago del checkout web → método de la venta del POS. */
    private static function metodoVenta(?string $m): string
    {
        return match ($m) {
            'plin' => 'plin', 'transferencia' => 'transferencia', 'efectivo' => 'efectivo',
            default => 'yape',
        };
    }

    /** Campañas de la empresa (id → {id, nombre, color}), cargadas una vez por petición. */
    private ?array $campanas = null;

    private function campanaDe(object $p): ?array
    {
        if (empty($p->campana_id)) return null;
        $this->campanas ??= \App\Support\Botica\Campanas::mapa((int) $p->company_id);
        return $this->campanas[(int) $p->campana_id] ?? null;
    }

    private function fila(object $p): array
    {
        return [
            // Campaña de marca a la que pertenece la orden (app «campanas»); null si no tiene.
            'campana' => $this->campanaDe($p),
            'origen' => $p->origen ?? null,
            'pago_metodo' => $p->pago_metodo ?? null,
            'email' => $p->email ?? null,
            'id' => (int) $p->id,
            'codigo' => \App\Support\Botica\PedidoCodigo::de($p),
            'numero' => $p->numero, 'nombre' => $p->nombre,
            'estado' => $p->estado,
            'items' => json_decode((string) $p->items, true) ?: [],
            'no_encontrados' => json_decode((string) $p->no_encontrados, true) ?: [],
            'total' => $p->total !== null ? (float) $p->total : null,
            'modalidad' => $p->modalidad,
            'direccion_texto' => $p->direccion_texto,
            'lat' => $p->lat !== null ? (float) $p->lat : null,
            'lng' => $p->lng !== null ? (float) $p->lng : null,
            'comprobante_tipo' => $p->comprobante_tipo, 'doc_cliente' => $p->doc_cliente,
            'yape_monto' => $p->yape_monto !== null ? (float) $p->yape_monto : null,
            'yape_nombre' => $p->yape_nombre, 'yape_operacion' => $p->yape_operacion, 'yape_fecha' => $p->yape_fecha,
            'tiene_captura' => (bool) $p->yape_ruta,
            'sale_id' => $p->sale_id ? (int) $p->sale_id : null,
            // Número del comprobante emitido (NV01-000003, B001-…): la lista lo muestra.
            'comprobante_numero' => $p->sale_id ? (string) (DB::table('sales')->where('id', $p->sale_id)->value('number') ?? '') : null,
            'delivery_numero' => $p->delivery_numero,
            'delivery_hace_seg' => $p->delivery_actualizado_at ? max(0, now()->getTimestamp() - strtotime((string) $p->delivery_actualizado_at)) : null,
            'rechazo_motivo' => $p->rechazo_motivo,
            'nota' => $p->nota ?? null,
            'voucher_valido' => isset($p->voucher_valido) ? (bool) $p->voucher_valido : null,
            'voucher_nota' => $p->voucher_nota ?? null,
            'migrado' => str_contains((string) ($p->nota ?? ''), 'migrado de Tumisoft'),
            // Página pública de la orden (la del cliente): va en el QR del ticket.
            'url_orden' => ($p->codigo ?? null) && ($base = rtrim((string) env('PUBLIC_APP_URL', ''), '/')) !== ''
                ? $base . '/orden/' . $p->codigo . '?k=' . \App\Http\Controllers\Api\TiendaController::firmaOrden((int) $p->company_id, (string) $p->codigo)
                : null,
            'creado_at' => (string) $p->created_at, 'actualizado_at' => (string) $p->updated_at,
            'archivado' => ! empty($p->archivado_at ?? null),
        ];
    }

    private function avisarCliente(int $companyId, string $numero, string $texto): void
    {
        try {
            Cola::encolar($companyId, 'venta_wa', $numero, $texto, 'venta_wa_cli:' . $numero . ':' . md5($texto), 1);
            Cola::drenar(5, 0, 0, $companyId, 'venta_wa');
        } catch (\Throwable $e) {
            Log::warning('WaPedido avisarCliente: ' . $e->getMessage());
        }
    }
}
