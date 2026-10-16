<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Branch;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * BranchController — CRUD de sucursales (multi-sucursal).
 *
 * Cada empresa (tenant) tiene N sucursales. Las rutas están bajo
 * /api/branches y requieren middleware oauth + tenant.
 */
class BranchController extends Controller
{
    // El rasgo se «usa» en vez de llamarlo como \Clase::metodo(): PHP 8.1
    // marca obsoleta la llamada estática directa sobre un trait, y esta
    // instancia corre 8.1.34.
    use \App\Support\BelongsToBranch;

    private function companyId(): ?int
    {
        if (app()->has('tenant') && app('tenant')) return (int) (app('tenant')->id ?? 0) ?: null;
        return optional(auth()->user())->company_id;
    }

    /** GET /branches — listar sucursales de la empresa. */
    public function index(Request $request)
    {
        $tid = $this->companyId();
        if (! $tid) return response()->json(['branches' => []]);

        $branches = Branch::where('company_id', $tid)
            ->orderBy('is_default', 'desc')
            ->orderBy('name')
            ->get();

        return response()->json(['branches' => $branches]);
    }

    /** POST /branches — crear sucursal (solo admin). */
    public function store(Request $request)
    {
        $tid = $this->companyId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $request->validate([
            'code' => 'required|string|max:10',
            'name' => 'required|string|max:120',
            'address' => 'nullable|string',
            'ubigeo' => 'nullable|string|size:6',
            'phone' => 'nullable|string|max:20',
            'sunat_establecimiento' => 'nullable|string|max:3',
            'is_default' => 'nullable|boolean',
        ]);

        // Verificar que el código sea único dentro de la empresa
        $exists = Branch::where('company_id', $tid)
            ->where('code', $request->input('code'))
            ->exists();
        if ($exists) {
            return response()->json(['message' => "Ya existe una sucursal con el código '" . $request->input('code') . "'."], 422);
        }

        // Si se marca como default, desmarcar las demás
        if ($request->boolean('is_default')) {
            Branch::where('company_id', $tid)->where('is_default', true)->update(['is_default' => false]);
        }

        $branch = Branch::create([
            'company_id' => $tid,
            'code' => strtoupper(trim($request->input('code'))),
            'name' => trim($request->input('name')),
            'address' => $request->input('address'),
            'ubigeo' => $request->input('ubigeo'),
            'phone' => $request->input('phone'),
            'sunat_establecimiento' => $request->input('sunat_establecimiento'),
            'is_active' => true,
            'is_default' => $request->boolean('is_default', false),
            'config_json' => $request->input('config_json'),
        ]);

        // Sin esto, la sucursal nace con la pivote de stock vacía y la venta
        // lee «no hay fila» como stock cero: el cliente crea su local, entra a
        // vender y TODOS los productos dicen «stock insuficiente». Ver
        // BelongsToBranch::sembrarPivoteDeSucursal.
        $sembradas = self::sembrarPivoteDeSucursal((int) $tid, (int) $branch->id);

        return response()->json([
            'branch' => $branch,
            'stock_inicializado' => $sembradas,
            'message' => 'Sucursal creada.',
        ], 201);
    }

    /** PUT /branches/{id} — editar sucursal. */
    public function update(Request $request, $id)
    {
        $tid = $this->companyId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $branch = Branch::where('id', $id)->where('company_id', $tid)->first();
        if (! $branch) return response()->json(['message' => 'Sucursal no encontrada.'], 404);

        $request->validate([
            'code' => 'sometimes|string|max:10',
            'name' => 'sometimes|string|max:120',
            'address' => 'nullable|string',
            'ubigeo' => 'nullable|string|size:6',
            'phone' => 'nullable|string|max:20',
            'sunat_establecimiento' => 'nullable|string|max:3',
            'is_default' => 'nullable|boolean',
        ]);

        // Verificar código único (excluyendo esta sucursal)
        if ($request->has('code')) {
            $exists = Branch::where('company_id', $tid)
                ->where('code', $request->input('code'))
                ->where('id', '!=', $id)
                ->exists();
            if ($exists) {
                return response()->json(['message' => "Ya existe otra sucursal con el código '" . $request->input('code') . "'."], 422);
            }
        }

        // Si se marca como default, desmarcar las demás
        if ($request->boolean('is_default')) {
            Branch::where('company_id', $tid)->where('is_default', true)->where('id', '!=', $id)->update(['is_default' => false]);
        }

        $data = array_filter([
            'code' => $request->has('code') ? strtoupper(trim($request->input('code'))) : null,
            'name' => $request->has('name') ? trim($request->input('name')) : null,
            'address' => $request->input('address'),
            'ubigeo' => $request->input('ubigeo'),
            'phone' => $request->input('phone'),
            'sunat_establecimiento' => $request->input('sunat_establecimiento'),
            'is_active' => $request->has('is_active') ? $request->boolean('is_active') : null,
            'is_default' => $request->has('is_default') ? $request->boolean('is_default') : null,
            'config_json' => $request->has('config_json') ? $request->input('config_json') : null,
        ], fn ($v) => $v !== null);

        $branch->update($data);

        return response()->json(['branch' => $branch->fresh(), 'message' => 'Sucursal actualizada.']);
    }

    /** DELETE /branches/{id} — desactivar (soft disable). */
    public function destroy(Request $request, $id)
    {
        $tid = $this->companyId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $branch = Branch::where('id', $id)->where('company_id', $tid)->first();
        if (! $branch) return response()->json(['message' => 'Sucursal no encontrada.'], 404);

        if ($branch->is_default) {
            return response()->json(['message' => 'No se puede desactivar la sucursal principal. Marca otra como principal primero.'], 422);
        }

        $branch->update(['is_active' => false]);

        return response()->json(['message' => 'Sucursal desactivada.']);
    }

    /**
     * GET /branches/{id}/stock?q=&limit= — stock DISPONIBLE en esa sucursal.
     *
     * Alimenta el autocompletado del formulario de traspasos, que hasta ahora
     * pedía escribir a mano el «ID producto». Escribir un id de memoria es
     * exactamente cómo se traspasan 20 cajas del producto equivocado: el
     * número existe, la validación pasa y el error solo se descubre al contar
     * el anaquel.
     *
     * Lee la pivote `product_stock`, que es la fuente de verdad de
     * disponibilidad POR sucursal. Nunca suma `product_lots`, que es global:
     * hacerlo mostraría como disponible en este local lo que está en otro.
     */
    public function stock(Request $request, $id)
    {
        $tid = $this->companyId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $branch = Branch::where('id', $id)->where('company_id', $tid)->first();
        if (! $branch) return response()->json(['message' => 'Sucursal no encontrada.'], 404);

        if (! Schema::hasTable('product_stock')) {
            // Instancia sin la migración: se responde vacío y se dice por qué,
            // en vez de reventar con «relation does not exist».
            return response()->json(['items' => [], 'stock_por_sucursal' => false]);
        }

        $limit = min(50, max(1, (int) $request->query('limit', 20)));
        $q     = trim((string) $request->query('q', ''));

        $rows = DB::table('product_stock as ps')
            ->join('products as p', 'p.id', '=', 'ps.product_id')
            ->where('ps.company_id', $tid)
            ->where('ps.branch_id', $branch->id)
            ->when($q !== '', function ($w) use ($q) {
                $like = '%' . strtolower($q) . '%';
                $w->where(function ($ww) use ($like) {
                    $ww->whereRaw('lower(p.name) like ?', [$like])
                       ->orWhereRaw("lower(coalesce(p.code,'')) like ?", [$like])
                       ->orWhereRaw("lower(coalesce(p.barcode,'')) like ?", [$like]);
                });
            })
            ->orderBy('p.name')
            ->limit($limit)
            ->get([
                'p.id as product_id',
                'p.name',
                'p.code',
                'p.barcode',
                'p.presentation',
                'ps.stock',
                'ps.min_stock',
            ]);

        return response()->json([
            'stock_por_sucursal' => true,
            'branch' => ['id' => $branch->id, 'code' => $branch->code, 'name' => $branch->name],
            'items'  => $rows->map(fn ($r) => [
                'product_id'   => (int) $r->product_id,
                'name'         => (string) $r->name,
                'code'         => (string) ($r->code ?? ''),
                'barcode'      => (string) ($r->barcode ?? ''),
                'presentation' => (string) ($r->presentation ?? ''),
                'stock'        => (float) $r->stock,
                'min_stock'    => (float) $r->min_stock,
            ])->all(),
        ]);
    }

    /** GET /branches/{id}/dashboard — KPIs de la sucursal. */
    public function dashboard(Request $request, $id)
    {
        $tid = $this->companyId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $branch = Branch::where('id', $id)->where('company_id', $tid)->first();
        if (! $branch) return response()->json(['message' => 'Sucursal no encontrada.'], 404);

        $kpi = ['ventas_hoy' => 0, 'caja_abierta' => false, 'stock_bajo' => 0, 'ventas_mes' => 0];

        if (Schema::hasTable('sales')) {
            $hoy = now()->toDateString();
            $kpi['ventas_hoy'] = (float) DB::table('sales')
                ->where('company_id', $tid)->where('branch_id', $id)
                ->whereDate('created_at', $hoy)->sum('total');
            $kpi['ventas_mes'] = (float) DB::table('sales')
                ->where('company_id', $tid)->where('branch_id', $id)
                ->whereMonth('created_at', now()->month)
                ->whereYear('created_at', now()->year)
                ->sum('total');
        }

        if (Schema::hasTable('cash_sessions')) {
            $kpi['caja_abierta'] = DB::table('cash_sessions')
                ->where('company_id', $tid)->where('branch_id', $id)
                ->whereNull('closed_at')->exists();
        }

        // Stock bajo DE ESTA SUCURSAL, leído de la pivote. Antes se contaba
        // sobre product_lots, que es global: el número salía idéntico en las
        // tres sucursales y no respondía a la única pregunta que hace útil
        // esta tarjeta, que es «¿a MÍ qué me falta?».
        if (Schema::hasTable('product_stock')) {
            $kpi['stock_bajo'] = (int) DB::table('product_stock')
                ->where('company_id', $tid)
                ->where('branch_id', $id)
                ->where('min_stock', '>', 0)
                ->whereColumn('stock', '<=', 'min_stock')
                ->count();
        } elseif (Schema::hasTable('product_lots')) {
            // Respaldo para instancias sin la migración de la pivote. Se deja
            // tal y como estaba (es global, no por sucursal) para no cambiar
            // el comportamiento de un camino que aquí no se está arreglando.
            $kpi['stock_bajo'] = (int) DB::table('product_lots')
                ->where('company_id', $tid)
                ->where('quantity', '<=', DB::raw('COALESCE(min_stock, 0)'))
                ->where('quantity', '>', 0)
                ->count();
        }

        return response()->json(['branch' => $branch, 'kpi' => $kpi]);
    }
}
