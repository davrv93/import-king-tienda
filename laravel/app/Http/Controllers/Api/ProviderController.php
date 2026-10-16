<?php
namespace App\Http\Controllers\Api;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class ProviderController extends Controller
{
    public function index()
    {
        $query = DB::table('providers')->orderBy('name');
        $this->applyTenant($query);
        return response()->json($query->get());
    }

    public function store(Request $request)
    {
        $request->validate(['name' => 'required|string|max:200']);
        $data = $this->payload($request);
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id) && Schema::hasColumn('providers', 'company_id')) {
            $data['company_id'] = $tenant->id;
        }
        $id = DB::table('providers')->insertGetId($data);
        return response()->json(DB::table('providers')->where('id', $id)->first(), 201);
    }

    public function update(Request $request, $id)
    {
        $query = DB::table('providers')->where('id', $id);
        $this->applyTenant($query);
        $query->update($this->payload($request));
        return response()->json(DB::table('providers')->where('id', $id)->first());
    }

    public function destroy($id)
    {
        $query = DB::table('providers')->where('id', $id);
        $this->applyTenant($query);
        $query->delete();
        return response()->json(['deleted' => true]);
    }

    /**
     * Filtra una query por la compañía (tenant) resuelta en la request actual,
     * igual que ProductController::applyTenant.
     */
    private function applyTenant($q): void
    {
        if (! Schema::hasColumn('providers', 'company_id')) {
            return;
        }
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id)) {
            $q->where('company_id', $tenant->id);
        } else {
            // Sin tenant resuelto nunca devolvemos proveedores de otras compañías.
            $q->whereRaw('1 = 0');
        }
    }

    private function payload(Request $request): array
    {
        $data = [
            'name'          => $request->input('name'),
            'ruc'           => $request->input('ruc'),
            'contact'       => $request->input('contact'),
            'email'         => $request->input('email'),
            'contact_email' => $request->input('contact_email', $request->input('email')),
            'phone'         => $request->input('phone'),
            'address'       => $request->input('address', $request->input('fiscal_address')),
            'payment_terms' => $request->input('payment_terms'),
            'delivery_days' => (int) $request->input('delivery_days', 3),
            'quality_score' => (int) $request->input('quality_score', 85),
            'on_time_rate'  => (int) $request->input('on_time_rate', 80),
            'notes'         => $request->input('notes'),
            'active'        => $request->boolean('active', true),
            'status'        => $request->input('status', $request->boolean('active', true) ? 'activo' : 'inactivo'),
            'updated_at'    => now(),
            'created_at'    => $request->isMethod('post') ? now() : DB::raw('created_at'),
        ];
        $optional = [
            'fiscal_address' => $request->input('fiscal_address'),
            'commercial_contact' => $request->input('commercial_contact'),
            'credit_limit' => (float) $request->input('credit_limit', 0),
            'default_currency' => $request->input('default_currency', 'PEN'),
            'ruc_validated_at' => $request->boolean('ruc_validated') ? now() : null,
        ];
        foreach ($optional as $key => $value) {
            if (Schema::hasColumn('providers', $key)) { $data[$key] = $value; }
        }
        return $data;
    }
}
