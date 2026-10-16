<?php
namespace App\Http\Controllers\Api;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class CategoryController extends Controller
{
    public function index()
    {
        $companyId = app()->bound('tenant') ? app('tenant')->id : null;
        return response()->json(
            DB::table('categories')
                ->when($companyId, fn ($q) => $q->where('company_id', $companyId))
                ->orderBy('name')
                ->get()
        );
    }

    public function store(Request $request)
    {
        $request->validate(['name' => 'required|string|max:200']);
        $companyId = app()->bound('tenant') ? app('tenant')->id : null;
        $id = DB::table('categories')->insertGetId([
            'name'        => $request->input('name'),
            'description' => $request->input('description'),
            'atc_code'    => $request->input('atc_code'),
            'company_id'  => $companyId,
            'created_at'  => now(),
            'updated_at'  => now(),
        ]);
        return response()->json(DB::table('categories')->where('id', $id)->first(), 201);
    }

    public function update(Request $request, $id)
    {
        $companyId = app()->bound('tenant') ? app('tenant')->id : null;
        $exists = DB::table('categories')->where('id', $id)
            ->when($companyId, fn ($q) => $q->where('company_id', $companyId))
            ->exists();
        if (!$exists) {
            return response()->json(['message' => 'Categoría no encontrada.'], 404);
        }
        DB::table('categories')->where('id', $id)->update([
            'name'        => $request->input('name'),
            'description' => $request->input('description'),
            'atc_code'    => $request->input('atc_code'),
            'updated_at'  => now(),
        ]);
        return response()->json(DB::table('categories')->where('id', $id)->first());
    }

    public function destroy($id)
    {
        $companyId = app()->bound('tenant') ? app('tenant')->id : null;
        $exists = DB::table('categories')->where('id', $id)
            ->when($companyId, fn ($q) => $q->where('company_id', $companyId))
            ->exists();
        if (!$exists) {
            return response()->json(['message' => 'Categoría no encontrada.'], 404);
        }
        DB::table('categories')->where('id', $id)->delete();
        return response()->json(['deleted' => true]);
    }
}
