<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;

class UserController extends Controller
{
    // GET /api/superadmin/users - lista todos los usuarios
    public function list()
    {
        try {
            $users = User::all()->map(function($u) {
                return [
                    'id' => $u->id,
                    'name' => $u->name,
                    'email' => $u->email,
                    'dni' => $u->dni ?? null,
                    'phone' => $u->phone ?? null,
                    'company_id' => $u->company_id ?? 1,
                    'role' => $u->role,
                    'is_active' => (bool)$u->is_active,
                    'created_at' => $u->created_at?->format('Y-m-d')
                ];
            });
            return response()->json($users);
        } catch (\Exception $e) {
            return response()->json(['error' => $e->getMessage()], 500);
        }
    }

    // POST /api/superadmin/users - crear nuevo usuario
    public function store(Request $req)
    {
        try {
            $val = $req->validate([
                'name' => 'required|string',
                'email' => 'required|string|min:3|max:160|regex:/^[a-z0-9._@\-]+$/i|unique:users',
                // Ver M-08 de la auditoría: mínimo 10 caracteres.
                'password' => 'required|string|min:10',
                'company_id' => 'required|integer|exists:companies,id',
                'role' => 'nullable|string',
                'is_active' => 'nullable|boolean',
                'dni' => 'nullable|string|max:20',
                'phone' => 'nullable|string|max:20',
            ]);

            $companyId = $val['company_id'];
            // El tope del plan vive en App\Support\LimitePlan, no aquí: la
            // misma consulta estaba copiada en tres controladores y en dos de
            // ellos —este incluido— contaba a la cuenta de soporte como un
            // usuario más del cliente, comiéndole un cupo que no había
            // contratado. Ver el encabezado de LimitePlan.
            //
            // `paraCliente: false` porque esta pantalla es la consola de
            // superadmin: la lee el equipo de PJG, no el dueño de la botica.
            $limite = \App\Support\LimitePlan::usuarios(
                (int) $companyId,
                \App\Support\Soporte::esCuenta($req->user()),
                false
            );
            if ($limite !== null) {
                return response()->json(['error' => $limite], 422);
            }

            $user = User::create([
                'name' => $val['name'],
                'email' => $val['email'],
                'password' => Hash::make($val['password']),
                'company_id' => $val['company_id'],
                'role' => $val['role'] ?? 'user',
                'is_active' => $val['is_active'] ?? true,
                'dni' => $val['dni'] ?? null,
                'phone' => $val['phone'] ?? null,
            ]);

            $this->syncToStagingIfLinked($user);

            return response()->json([
                'id' => $user->id,
                'name' => $user->name,
                'email' => $user->email,
                'dni' => $user->dni,
                'phone' => $user->phone,
                'company_id' => $user->company_id,
                'role' => $user->role,
                'is_active' => (bool)$user->is_active
            ], 201);
        } catch (\Exception $e) {
            return response()->json(['error' => $e->getMessage()], 400);
        }
    }

    /**
     * Si la compañía de este usuario tiene una compañía de staging vinculada
     * (companies.staging_company_id), replica el usuario allá (upsert por
     * email) para que pueda loguear en demo.pjgfactsalud.com.pe con la misma
     * contraseña. El hash bcrypt se copia tal cual — es portable entre apps,
     * no depende del APP_KEY como sí depende Crypt::encryptString().
     * Un fallo aquí no debe romper la creación/edición del usuario en prod.
     */
    private function syncToStagingIfLinked(User $user): void
    {
        if (!Schema::hasColumn('companies', 'staging_company_id')) return;
        $stagingId = DB::table('companies')->where('id', $user->company_id)->value('staging_company_id');
        if (!$stagingId) return;

        try {
            \App\Services\StagingSyncService::pushUser((int) $stagingId, [
                'name' => $user->name,
                'email' => $user->email,
                'password_hash' => $user->password,
                'role' => $user->role,
                'is_active' => (bool) $user->is_active,
            ]);
        } catch (\Throwable $e) {
            \Log::warning("No se pudo sincronizar usuario {$user->email} hacia staging: {$e->getMessage()}");
        }
    }

    // PUT /api/superadmin/users/{id} - actualizar usuario
    public function update($id, Request $req)
    {
        try {
            $user = User::findOrFail($id);

            if ($req->has('company_id') && (int) $req->input('company_id') !== (int) $user->company_id) {
                $newCompanyId = (int) $req->input('company_id');
                $company = DB::table('companies')->where('id', $newCompanyId)->first();
                if ($company) {
                    $maxUsers = DB::table('plans')->where('id', $company->plan_id)->value('max_users');
                    if ($maxUsers !== null && User::where('company_id', $newCompanyId)->count() >= $maxUsers) {
                        return response()->json([
                            'error' => "El plan de la compañía destino ya alcanzó su límite de {$maxUsers} usuarios.",
                        ], 422);
                    }
                }
            }

            $data = [];
            if ($req->has('name')) $data['name'] = $req->input('name');
            if ($req->has('email')) $data['email'] = $req->input('email');
            if ($req->has('password')) $data['password'] = Hash::make($req->input('password'));
            if ($req->has('company_id')) $data['company_id'] = $req->input('company_id');
            if ($req->has('role')) $data['role'] = $req->input('role');
            if ($req->has('is_active')) $data['is_active'] = (bool)$req->input('is_active');
            if ($req->has('dni')) $data['dni'] = $req->input('dni');
            if ($req->has('phone')) $data['phone'] = $req->input('phone');

            $user->update($data);
            $this->syncToStagingIfLinked($user);

            return response()->json([
                'id' => $user->id,
                'name' => $user->name,
                'email' => $user->email,
                'dni' => $user->dni,
                'phone' => $user->phone,
                'company_id' => $user->company_id,
                'role' => $user->role,
                'is_active' => (bool)$user->is_active
            ]);
        } catch (\Exception $e) {
            return response()->json(['error' => $e->getMessage()], 400);
        }
    }

    // DELETE /api/superadmin/users/{id} - eliminar usuario
    public function destroy($id)
    {
        try {
            $user = User::findOrFail($id);
            $user->delete();
            return response()->json(['message' => 'Usuario eliminado']);
        } catch (\Exception $e) {
            return response()->json(['error' => $e->getMessage()], 400);
        }
    }
}
