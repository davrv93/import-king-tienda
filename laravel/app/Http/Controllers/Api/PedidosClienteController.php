<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Botica\Campanas;
use App\Support\Botica\Faltantes;
use App\Support\Botica\PedidosCliente;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * «Pedidos por cliente»: las órdenes del mismo cliente unidas en un solo pedido,
 * del más grande al más pequeño, con el stock de cada perfume para repartirlo.
 *
 * Solo lectura. Toda consulta lleva company_id del tenant. La unión la hace
 * App\Support\Botica\PedidosCliente (pura); el reparto lo calcula la pantalla.
 */
class PedidosClienteController extends Controller
{
    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    /**
     * GET /botica/pedidos-por-cliente
     *   alcance      por_entregar (defecto) | pagadas | todas
     *   campana_ids  1,2,3   · sin_campana=1   (mismo contrato que /botica/wa-pedidos)
     */
    public function index(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Schema::hasTable('wa_pedidos')) {
            return response()->json(['clientes' => [], 'productos' => [], 'resumen' => null, 'sin_tabla' => true]);
        }

        $alcance = (string) $request->query('alcance', 'por_entregar');
        if (! in_array($alcance, PedidosCliente::ALCANCES, true)) $alcance = 'por_entregar';

        $q = DB::table('wa_pedidos')->where('company_id', $tid);
        if (Schema::hasColumn('wa_pedidos', 'archivado_at')) $q->whereNull('archivado_at');

        $conCampanas = Campanas::disponible();
        $ids = []; $sin = false;
        if ($conCampanas) {
            $ids = array_filter(array_map('intval', explode(',', (string) $request->query('campana_ids', ''))));
            $sin = $request->query('sin_campana') === '1';
            if ($ids || $sin) {
                $q->where(function ($x) use ($ids, $sin) {
                    if ($ids) $x->whereIn('campana_id', $ids);
                    if ($sin) $x->orWhereNull('campana_id');
                });
            }
        }

        $cols = ['id', 'numero', 'nombre', 'doc_cliente', 'estado', 'items', 'sale_id', 'created_at'];
        if (Schema::hasColumn('wa_pedidos', 'codigo')) $cols[] = 'codigo';
        $filas = $q->orderBy('id')->get($cols);

        // Cuántas órdenes hay en cada grupo dentro de las campañas elegidas: es lo
        // que la pantalla enseña en los botones de alcance, para saber qué se abre.
        $conteo = ['por_entregar' => 0, 'entregada' => 0, 'por_pagar' => 0];
        $dentro = [];
        $pids = [];
        foreach ($filas as $f) {
            $g = PedidosCliente::grupo($f->estado, $f->sale_id);
            if ($g === null) continue;
            $conteo[$g]++;
            if (! PedidosCliente::entra($g, $alcance)) continue;
            $dentro[] = $f;
            foreach ((array) (json_decode((string) $f->items, true) ?: []) as $it) {
                if (! empty($it['product_id'])) $pids[(int) $it['product_id']] = true;
            }
        }

        $productos = [];
        if ($pids) {
            $pc = ['id', 'name', 'stock'];
            if (Schema::hasColumn('products', 'manufacturer')) $pc[] = 'manufacturer';
            foreach (DB::table('products')->where('company_id', $tid)->whereIn('id', array_keys($pids))->get($pc) as $p) {
                $productos[(int) $p->id] = ['nombre' => $p->name, 'marca' => $p->manufacturer ?? null, 'stock' => $p->stock];
            }
        }

        return response()->json(PedidosCliente::consolidar($dentro, $productos) + [
            'alcance' => $alcance,
            'conteo' => $conteo,
            'con_campanas' => $conCampanas && Campanas::activa($tid),
            // Qué se decidió para cada perfume que le falta a cada cliente (cambiar, esperar o devolver).
            'con_faltantes' => Faltantes::disponible(),
            'faltantes' => Faltantes::deEmpresa($tid),
            // Lo que se corrigió de «tengo para repartir» en esta selección de campañas.
            'seleccion' => $seleccion = self::seleccion($ids, $sin),
            'con_stock' => Faltantes::conStock(),
            'stock_editado' => (object) Faltantes::stockDe($tid, $seleccion),
            // Perfumes con stock que nadie pidió en esta selección: sirven para ofrecer un cambio.
            'otros' => $this->otros($tid, array_keys($pids)),
        ]);
    }

    /** Clave de la selección de campañas, igual que la arma la pantalla: 'todas' | '7,8,sin'. */
    private static function seleccion(array $ids, bool $sin): string
    {
        $partes = array_map('strval', array_values(array_unique($ids)));
        if ($sin) $partes[] = 'sin';
        sort($partes, SORT_STRING);
        return $partes ? implode(',', $partes) : 'todas';
    }

    private function otros(int $tid, array $pedidos): array
    {
        $pc = ['id', 'name', 'stock'];
        if (Schema::hasColumn('products', 'manufacturer')) $pc[] = 'manufacturer';
        $q = DB::table('products')->where('company_id', $tid)->where('stock', '>=', 1);
        if ($pedidos) $q->whereNotIn('id', $pedidos);
        $q->whereRaw(\App\Support\ProductoVigente::sql('products'));   // sin los dados de baja
        return $q->orderBy('name')->limit(800)->get($pc)->map(fn ($p) => [
            'clave' => "p:{$p->id}", 'product_id' => (int) $p->id, 'nombre' => $p->name,
            'marca' => $p->manufacturer ?? null, 'stock' => (int) floor((float) $p->stock),
        ])->all();
    }

    /**
     * POST /botica/pedidos-por-cliente/stock — guarda cuánto hay para repartir de un perfume en una selección.
     *   seleccion*, producto_clave, cantidad ('' = volver al stock del sistema) · todo=1 borra toda la selección
     */
    public function stock(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Faltantes::conStock()) return response()->json(['message' => 'Esta instancia aún no guarda el stock corregido (falta la migración).', 'sin_tabla' => true], 400);

        $seleccion = trim((string) $request->input('seleccion', ''));
        if (! preg_match('/^[0-9a-z,]{1,200}$/', $seleccion)) return response()->json(['message' => 'Selección no válida.'], 422);
        $base = ['company_id' => $tid, 'seleccion' => $seleccion];

        if ($request->boolean('todo')) {
            DB::table('pedido_stock')->where($base)->delete();
            return response()->json(['ok' => true, 'stock_editado' => (object) []]);
        }
        $producto = mb_substr(trim((string) $request->input('producto_clave', '')), 0, 160);
        if ($producto === '') return response()->json(['message' => 'Falta el perfume.'], 422);
        $donde = $base + ['producto_clave' => $producto];
        $cantidad = $request->input('cantidad');
        if ($cantidad === null || $cantidad === '') {
            DB::table('pedido_stock')->where($donde)->delete();
        } elseif (! is_numeric($cantidad) || (float) $cantidad < 0 || (float) $cantidad > 1000000) {
            return response()->json(['message' => 'Cantidad no válida.'], 422);
        } else {
            $datos = ['cantidad' => (int) floor((float) $cantidad), 'user_id' => optional($request->user())->id, 'updated_at' => now()];
            if (DB::table('pedido_stock')->where($donde)->exists()) DB::table('pedido_stock')->where($donde)->update($datos);
            else DB::table('pedido_stock')->insert($donde + $datos + ['created_at' => now()]);
        }
        return response()->json(['ok' => true, 'stock_editado' => (object) Faltantes::stockDe($tid, $seleccion)]);
    }

    /**
     * POST /botica/pedidos-por-cliente/faltante — guarda (o quita) qué se hace con un perfume que le falta a un cliente.
     *   cliente_clave*, producto_clave*, decision: cambiar | esperar | devolver | '' (quitar)
     *   producto, product_id, cantidad, reemplazo, reemplazo_product_id, monto, nota, pedido_ids[]
     */
    public function faltante(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Faltantes::disponible()) {
            return response()->json(['message' => 'Esta instancia aún no guarda decisiones de faltantes (falta la migración).', 'sin_tabla' => true], 400);
        }

        $cliente = mb_substr(trim((string) $request->input('cliente_clave', '')), 0, 160);
        $producto = mb_substr(trim((string) $request->input('producto_clave', '')), 0, 160);
        if ($cliente === '' || $producto === '') return response()->json(['message' => 'Falta el cliente o el perfume.'], 422);

        $donde = ['company_id' => $tid, 'cliente_clave' => $cliente, 'producto_clave' => $producto];
        $decision = trim((string) $request->input('decision', ''));
        if ($decision === '') {
            DB::table('pedido_faltantes')->where($donde)->delete();
            return response()->json(['ok' => true, 'borrado' => true]);
        }
        if (! in_array($decision, Faltantes::DECISIONES, true)) return response()->json(['message' => 'Opción no válida.'], 422);

        $reemplazo = mb_substr(trim((string) $request->input('reemplazo', '')), 0, 200);
        $reemplazoId = (int) $request->input('reemplazo_product_id', 0);
        if ($decision === 'cambiar' && $reemplazo === '' && $reemplazoId <= 0) {
            return response()->json(['message' => 'Elige por cuál perfume se cambia.'], 422);
        }
        if ($reemplazoId > 0) {
            $ficha = DB::table('products')->where('company_id', $tid)->where('id', $reemplazoId)->first(['id', 'name']);
            if (! $ficha) return response()->json(['message' => 'El perfume de reemplazo no existe.'], 422);
            if ($reemplazo === '') $reemplazo = (string) $ficha->name;
        }

        // Solo órdenes de esta empresa: lo que venga de fuera se descarta.
        $ids = array_values(array_unique(array_filter(array_map('intval', (array) $request->input('pedido_ids', [])))));
        if ($ids) $ids = DB::table('wa_pedidos')->where('company_id', $tid)->whereIn('id', array_slice($ids, 0, 200))->pluck('id')->map(fn ($v) => (int) $v)->all();

        $pid = (int) $request->input('product_id', 0);
        $monto = $request->input('monto');
        $datos = [
            'product_id' => $pid > 0 ? $pid : null,
            'producto' => mb_substr(trim((string) $request->input('producto', '')), 0, 200) ?: $producto,
            'cantidad' => max(0, (int) $request->input('cantidad', 0)),
            'decision' => $decision,
            'reemplazo_product_id' => $decision === 'cambiar' && $reemplazoId > 0 ? $reemplazoId : null,
            'reemplazo' => $decision === 'cambiar' ? $reemplazo : null,
            'monto' => $decision === 'devolver' && is_numeric($monto) ? round(max(0, (float) $monto), 2) : null,
            'nota' => mb_substr(trim((string) $request->input('nota', '')), 0, 300) ?: null,
            'contexto' => mb_substr(trim((string) $request->input('contexto', '')), 0, 260) ?: null,
            'pedido_ids' => json_encode($ids),
            'user_id' => optional($request->user())->id,
            'updated_at' => now(),
        ];
        if (DB::table('pedido_faltantes')->where($donde)->exists()) {
            DB::table('pedido_faltantes')->where($donde)->update($datos);
        } else {
            DB::table('pedido_faltantes')->insert($donde + $datos + ['created_at' => now()]);
        }

        return response()->json(['ok' => true, 'faltante' => Faltantes::fila(DB::table('pedido_faltantes')->where($donde)->first())]);
    }
}
