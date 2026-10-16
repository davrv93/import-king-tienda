<?php
namespace App\Http\Controllers\Api;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * CRUD de Principios Activos — catálogo tenant-scoped. Mismo patrón que
 * CategoryController. Al eliminar, si hay productos ligados se desvincula
 * (set null) en vez de bloquear, y se informa cuántos quedaron sin principio.
 */
class PrincipioActivoController extends Controller
{
    private string $table = 'principios_activos';

    /**
     * Listado acotado. Antes devolvía el catálogo entero más una agregación
     * sobre products completa en cada carga: con 250 filas no se nota, con el
     * catálogo DIGEMID sí. Ahora:
     *   · `limit` (1000 por defecto, 5000 máximo) topa la respuesta;
     *   · `q` busca en el servidor, para que un catálogo grande siga siendo
     *     usable aunque la tabla del navegador solo tenga la primera tanda;
     *   · el conteo de productos se calcula SOLO de las filas devueltas
     *     (whereIn), que con el índice de products.principio_activo_id es un barrido acotado
     *     y no de la tabla entera.
     *
     * Devuelve envoltorio {data,total,limit,truncated} — `truncated` es lo que
     * deja avisar en pantalla de que no se está viendo todo.
     */
    public function index(Request $request)
    {
        $companyId = app()->bound('tenant') ? app('tenant')->id : null;
        $limit = min(max((int) $request->input('limit', 1000), 1), 5000);
        $q = trim((string) $request->input('q', ''));

        $base = DB::table($this->table)
            ->when($companyId, fn ($x) => $x->where('company_id', $companyId))
            ->when($q !== '', fn ($x) => $x->whereRaw('lower(name) like ?', ['%' . mb_strtolower($q) . '%']));

        $total = (clone $base)->count();
        $rows  = $base->orderBy('name')->limit($limit)->get();

        if ($rows->isNotEmpty() && Schema::hasColumn('products', 'principio_activo_id')) {
            $counts = DB::table('products')
                ->when($companyId, fn ($x) => $x->where('company_id', $companyId))
                ->whereIn('principio_activo_id', $rows->pluck('id'))
                ->select('principio_activo_id', DB::raw('count(*) as n'))
                ->groupBy('principio_activo_id')->pluck('n', 'principio_activo_id');
            foreach ($rows as $r) { $r->productos = (int) ($counts[$r->id] ?? 0); }
        }

        return response()->json([
            'data'      => $rows,
            'total'     => $total,
            'limit'     => $limit,
            'truncated' => $total > $rows->count(),
        ]);
    }

    public function store(Request $request)
    {
        $request->validate(['name' => 'required|string|max:200']);
        $companyId = app()->bound('tenant') ? app('tenant')->id : null;
        $id = DB::table($this->table)->insertGetId([
            'name'        => trim($request->input('name')),
            'code'        => $request->input('code'),
            'description' => $request->input('description'),
            'company_id'  => $companyId,
            'created_at'  => now(),
            'updated_at'  => now(),
        ]);
        return response()->json(DB::table($this->table)->where('id', $id)->first(), 201);
    }

    public function update(Request $request, $id)
    {
        $request->validate(['name' => 'required|string|max:200']);
        $companyId = app()->bound('tenant') ? app('tenant')->id : null;
        $exists = DB::table($this->table)->where('id', $id)
            ->when($companyId, fn ($q) => $q->where('company_id', $companyId))->exists();
        if (!$exists) return response()->json(['message' => 'Principio activo no encontrado.'], 404);
        DB::table($this->table)->where('id', $id)->update([
            'name'        => trim($request->input('name')),
            'code'        => $request->input('code'),
            'description' => $request->input('description'),
            'updated_at'  => now(),
        ]);
        return response()->json(DB::table($this->table)->where('id', $id)->first());
    }

    public function destroy($id)
    {
        $companyId = app()->bound('tenant') ? app('tenant')->id : null;
        $exists = DB::table($this->table)->where('id', $id)
            ->when($companyId, fn ($q) => $q->where('company_id', $companyId))->exists();
        if (!$exists) return response()->json(['message' => 'Principio activo no encontrado.'], 404);
        $desvinculados = 0;
        if (Schema::hasColumn('products', 'principio_activo_id')) {
            // El scope por empresa va explícito: DB::table() se salta el
            // TenantScope de Eloquent, así que sin esto el update recorre
            // products entera. Con `when` y no un where a secas porque un
            // $companyId nulo (sin tenant resuelto) generaría company_id = NULL,
            // que no casa con nada y dejaría los productos sin desvincular.
            $desvinculados = DB::table('products')->where('principio_activo_id', $id)
                ->when($companyId, fn ($q) => $q->where('company_id', $companyId))
                ->update(['principio_activo_id' => null, 'updated_at' => now()]);
        }
        DB::table($this->table)->where('id', $id)
            ->when($companyId, fn ($q) => $q->where('company_id', $companyId))->delete();
        return response()->json(['deleted' => true, 'productos_desvinculados' => $desvinculados]);
    }
}
