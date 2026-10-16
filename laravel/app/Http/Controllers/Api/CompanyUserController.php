<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;

class CompanyUserController extends Controller
{
    private function companyId(): int
    {
        try {
            if (app()->has('tenant') && app('tenant')) {
                return (int)(app('tenant')->id ?? 1);
            }
        } catch (\Throwable) {}
        return 1;
    }

    private function currentUserId(): ?int
    {
        return auth()->id();
    }

    /**
     * Regla de validación del rol: los 8 roles del sistema MÁS los roles
     * propios de la empresa (`rol_…`, tabla company_roles). Antes la lista
     * estaba fija en el `in:` y cualquier usuario con rol personalizado
     * («Vendedor botica lima») no se podía crear ni editar: 422 «The given
     * data was invalid» sin decir por qué.
     */
    private function reglaRol(int $companyId): array
    {
        $permitidos = array_merge(\App\Support\ActiveRoles::ALL, \App\Support\ActiveRoles::customs($companyId));
        return ['required', 'string', \Illuminate\Validation\Rule::in($permitidos)];
    }

    private const MSG_ROL = ['role.in' => 'El rol elegido no existe en esta empresa. Revísalo en «Accesos y roles».'];

    /**
     * Cuentas de SOPORTE: no se pintan en la tabla de usuarios de la empresa.
     * Existen para que el equipo de PJG pueda entrar a asistir sin aparecer en
     * la administración del cliente (ni contar para el límite de su plan).
     */
    // La lista vive en App\Support\Soporte: estaba escrita aquí, otra vez en
    // AuthController y otra más en el frontend, y hay que actualizarlas a la
    // vez o divergen. Se conserva el nombre OCULTOS porque lo usan varias
    // consultas de esta clase.
    private const OCULTOS = \App\Support\Soporte::CUENTAS;

    public function index()
    {
        $companyId = $this->companyId();
        $users = \App\User::where('company_id', $companyId)
            ->whereNotIn('email', self::OCULTOS)
            ->orderBy('name')
            ->get()
            ->map(fn($u) => [
                'id'         => $u->id,
                'name'       => $u->name,
                'email'      => $u->email,
                'dni'        => $u->dni ?? null,
                'phone'      => $u->phone ?? null,
                'role'       => $u->role ?? 'vendedor',
                'is_active'  => (bool)$u->is_active,
                'created_at' => $u->created_at?->format('Y-m-d'),
            ]);
        return response()->json($users);
    }

    // planLimitError() se retiró el 14-09-2026: su consulta estaba copiada en
    // otros dos controladores (UserController, InnomaxOperacionController) y
    // con criterios distintos sobre si la cuenta de soporte consume cupo del
    // cliente. Ahora la responde App\Support\LimitePlan para los tres, con la
    // excepción de soporte escrita una sola vez. Ver el encabezado de esa
    // clase para el detalle de lo que divergía.

    public function store(Request $request)
    {
        $companyId = $this->companyId();
        $request->validate([
            'name'     => 'required|string|max:120',
            // Correo O usuario simple (sin arroba): «paul», «caja2»… El login ya
            // busca por este campo en minúsculas, así que aquí se normaliza igual.
            'email'    => 'required|string|min:3|max:160|regex:/^[a-z0-9._@\-]+$/i|unique:users,email',
            // Mínimo 10 (auditoría 13-09-2026 · M-08). Con 6 caracteres una
            // contraseña se prueba entera; el tope de intentos ayuda, pero la
            // primera defensa es que haya algo que probar.
            'password' => 'required|string|min:10',
            'role'     => $this->reglaRol($companyId),
            'dni'      => 'nullable|string|max:20',
            'phone'    => 'nullable|string|max:20',
        ], self::MSG_ROL);

        // Soporte puede crear por encima del tope (se acuerda y se factura
        // aparte); el dueño del negocio no puede saltarse el suyo.
        // Se pregunta SIN la excepción para saber si el tope habría bloqueado.
        // Así la bitácora de más abajo solo anota cuando la excepción cambió el
        // resultado de verdad —el alta que hay que facturar— y no cada vez que
        // soporte crea un usuario dentro del cupo que el cliente ya pagó.
        $esSoporte  = \App\Support\Soporte::esCuenta($request->user());
        $topeLleno  = \App\Support\LimitePlan::usuarios((int) $companyId);
        if ($topeLleno && ! $esSoporte) {
            return response()->json(['error' => $topeLleno], 422);
        }

        $user = \App\User::create([
            'name'       => $request->name,
            'email'      => strtolower(trim($request->email)),
            'password'   => Hash::make($request->password),
            'role'       => $request->role,
            'company_id' => $companyId,
            'is_active'  => true,
            'dni'        => $request->input('dni'),
            'phone'      => $request->input('phone'),
        ]);

        // Alta por encima del plan: queda anotada con quién la hizo y sobre qué
        // tope, que es lo que después permite cobrarla. `siempre: true` porque
        // esto debe registrarse aunque la empresa no tenga instalada la app
        // «Personalizar Roles», igual que los cambios de roles.
        if ($topeLleno && $esSoporte) {
            \App\Support\Permisos\Permisos::registrar(
                $request->user(),
                'usuarios:tope_excedido',
                'permitida',
                "creó a {$user->email} por encima del tope de usuarios de su plan",
                'usuarios',
                true
            );
        }

        return response()->json([
            'id' => $user->id, 'name' => $user->name, 'email' => $user->email,
            'dni' => $user->dni, 'phone' => $user->phone,
            'role' => $user->role, 'is_active' => true,
        ], 201);
    }

    public function update(Request $request, $id)
    {
        $objetivo = \App\User::find($id);
        if ($objetivo && in_array($objetivo->email, self::OCULTOS, true)) {
            return response()->json(['error' => 'Usuario no encontrado.'], 404);
        }
        $companyId = $this->companyId();
        $user = \App\User::where('id', $id)->where('company_id', $companyId)->firstOrFail();

        // Prevent self-demotion
        if ($user->id === $this->currentUserId() && $request->has('role') && $request->role !== 'admin') {
            return response()->json(['error' => 'No puedes cambiar tu propio rol.'], 422);
        }

        // Blindaje: el rol solo puede ser uno de los 7 válidos (refactor de
        // roles). Sin esto, update aceptaba cualquier string como rol.
        if ($request->has('role')) {
            $request->validate(['role' => $this->reglaRol($companyId)], self::MSG_ROL);
        }

        $data = [];
        if ($request->has('name'))      $data['name']      = $request->name;
        if ($request->has('email'))     $data['email']      = strtolower(trim($request->email));
        if ($request->has('role'))      $data['role']       = $request->role;
        if ($request->has('is_active')) $data['is_active']  = (bool)$request->is_active;
        if ($request->has('dni'))       $data['dni']        = $request->input('dni');
        if ($request->has('phone'))     $data['phone']      = $request->input('phone');
        if ($request->filled('password')) $data['password'] = Hash::make($request->password);

        $user->update($data);
        return response()->json([
            'id' => $user->id, 'name' => $user->name, 'email' => $user->email,
            'dni' => $user->dni, 'phone' => $user->phone,
            'role' => $user->role, 'is_active' => (bool)$user->is_active,
        ]);
    }

    public function destroy($id)
    {
        $objetivo = \App\User::find($id);
        if ($objetivo && in_array($objetivo->email, self::OCULTOS, true)) {
            return response()->json(['error' => 'Usuario no encontrado.'], 404);
        }
        $companyId = $this->companyId();
        $user = \App\User::where('id', $id)->where('company_id', $companyId)->firstOrFail();
        if ($user->id === $this->currentUserId()) {
            return response()->json(['error' => 'No puedes eliminarte a ti mismo.'], 422);
        }
        $user->delete();
        return response()->json(['deleted' => true]);
    }
}
