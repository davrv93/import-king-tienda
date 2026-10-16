<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/** Repartidores (delivery) — vertical market. Tenant-scoped por company_id. */
class CourierController extends Controller
{
    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    public function index()
    {
        if (! Schema::hasTable('couriers')) return response()->json([]);
        $tid = $this->tenantId();
        $q = DB::table('couriers')->orderBy('name');
        if (Schema::hasColumn('couriers', 'company_id')) {
            $tid === null ? $q->whereRaw('1 = 0') : $q->where('company_id', $tid);
        }
        return response()->json($q->get());
    }

    public function store(Request $request)
    {
        $tid = $this->tenantId() ?: abort(403, 'Tenant no resuelto.');
        $name = trim((string) $request->input('name'));
        if ($name === '') return response()->json(['message' => 'El nombre del repartidor es obligatorio.'], 422);
        $data = [
            'company_id'  => $tid,
            'name'        => $name,
            'phone'       => trim((string) $request->input('phone')) ?: null,
            'vehicle'     => trim((string) $request->input('vehicle')) ?: null,
            'default_fee' => max(0, (float) $request->input('default_fee', 0)),
            'active'      => $request->boolean('active', true),
            'updated_at'  => now(),
        ];
        $id = $request->input('id');
        if ($id) {
            $updated = DB::table('couriers')->where('company_id', $tid)->where('id', $id)->update($data);
            if (! $updated) return response()->json(['message' => 'Repartidor no encontrado.'], 404);
        } else {
            $id = DB::table('couriers')->insertGetId($data + ['created_at' => now()]);
        }
        return response()->json(DB::table('couriers')->where('id', $id)->first(), 201);
    }
}
