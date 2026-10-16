<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Gestión de personal: trabajadores y sus catálogos (cargos / áreas).
 *
 * Los cargos y áreas se escriben libremente: si el nombre no existe para la
 * empresa se crea al vuelo, así no hace falta un CRUD aparte para mantenerlos.
 *
 * Los adelantos y pagos viven en PersonalPayrollController.
 */
class PersonalController extends Controller
{
    /**
     * Blindaje de rol (refactor de roles). Personal/planilla (sueldos, dato sensible): SOLO admin. Decision: la matriz no lista personal para contador; se deja admin-only (mas estricto).
     * El middleware `role` corre tras OAuth/Tenant, con el usuario ya fijado.
     */
    public function __construct()
    {
        $this->middleware('role:admin');
    }

    private const TILDES = 'áéíóúüñ';
    private const LLANAS = 'aeiouun';

    private function sinTildes(string $s): string
    {
        return str_replace(
            mb_str_split(self::TILDES),
            mb_str_split(self::LLANAS),
            $s
        );
    }

    private function tenantId(): int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return (int) ($t->id ?? 0) ?: abort(403, 'Tenant no resuelto.');
    }

    private function userId(Request $r)   { return $r->user() ? ($r->user()->id ?? null) : null; }
    private function userName(Request $r) { return $r->user() ? ($r->user()->name ?? 'Usuario') : 'Usuario'; }

    private function audit(Request $r, $entity, $id, $event, $payload = [])
    {
        if (! Schema::hasTable('worker_audit_events')) return;
        DB::table('worker_audit_events')->insert([
            'entity_type' => $entity, 'entity_id' => $id, 'event' => $event,
            'user_id' => $this->userId($r), 'user_name' => $this->userName($r),
            'ip_address' => $r->ip(), 'user_agent' => substr((string) $r->userAgent(), 0, 500),
            'payload_json' => json_encode($payload),
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    /** Devuelve el id del catálogo, creándolo si el nombre es nuevo. */
    private function catalogoId(string $tabla, int $tid, $nombre): ?int
    {
        $nombre = trim((string) $nombre);
        if ($nombre === '') return null;
        $row = DB::table($tabla)->where('company_id', $tid)->whereRaw('LOWER(name) = ?', [mb_strtolower($nombre)])->first();
        if ($row) return (int) $row->id;
        return (int) DB::table($tabla)->insertGetId([
            'company_id' => $tid, 'name' => $nombre,
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    /* ─── GET /personal/catalogos ───────────────────────────────────────── */
    public function catalogos()
    {
        $tid = $this->tenantId();
        return response()->json([
            'cargos' => DB::table('worker_cargos')->where('company_id', $tid)->orderBy('name')->get(['id', 'name']),
            'areas'  => DB::table('worker_areas')->where('company_id', $tid)->orderBy('name')->get(['id', 'name']),
        ]);
    }

    /* ─── GET /personal/workers ─────────────────────────────────────────── */
    public function index(Request $request)
    {
        $tid = $this->tenantId();
        $q = DB::table('workers as w')
            ->leftJoin('worker_cargos as c', 'c.id', '=', 'w.cargo_id')
            ->leftJoin('worker_areas as a', 'a.id', '=', 'w.area_id')
            ->where('w.company_id', $tid)
            ->select('w.*', 'c.name as cargo', 'a.name as area');

        if ($request->filled('estado')) $q->where('w.estado', strtoupper($request->query('estado')));
        if ($search = trim((string) $request->query('q', ''))) {
            // Sin tildes a ambos lados: nadie escribe "Químico" en el buscador.
            $like = '%' . $this->sinTildes(mb_strtolower($search)) . '%';
            $q->where(function ($sub) use ($like) {
                foreach (['w.nombres', 'w.apellidos', 'w.dni', 'c.name', 'a.name'] as $col) {
                    $sub->orWhereRaw("TRANSLATE(LOWER($col), '" . self::TILDES . "', '" . self::LLANAS . "') LIKE ?", [$like]);
                }
            });
        }
        $rows = $q->orderBy('w.apellidos')->orderBy('w.nombres')->limit(500)->get();

        $activos = $rows->where('estado', 'ACTIVO');
        return response()->json([
            'rows'    => $rows,
            'totals'  => [
                'activos'       => $activos->count(),
                'inactivos'     => $rows->count() - $activos->count(),
                'masa_salarial' => round((float) $activos->sum('salario_base'), 2),
            ],
        ]);
    }

    /**
     * 422 con los errores por campo Y un `message` que se explica solo: el
     * cliente (apiFetch) descarta el cuerpo y solo conserva `message`, así que
     * si ahí dijera "revisa los campos" el usuario no sabría cuál.
     */
    private function error422(array $err)
    {
        return response()->json([
            'message' => implode(' ', array_values($err)),
            'errors'  => $err,
        ], 422);
    }

    /** Valida y normaliza el payload del trabajador. Devuelve [datos, errores]. */
    private function payload(Request $request, int $tid, ?int $ignoreId = null): array
    {
        $err = [];
        $dni = preg_replace('/\D/', '', (string) $request->input('dni'));
        if ($dni === '')            $err['dni'] = 'El DNI es obligatorio.';
        elseif (strlen($dni) !== 8) $err['dni'] = 'El DNI debe tener 8 dígitos.';
        else {
            $dup = DB::table('workers')->where('company_id', $tid)->where('dni', $dni)
                ->when($ignoreId, fn ($q) => $q->where('id', '<>', $ignoreId))->exists();
            if ($dup) $err['dni'] = 'Ya existe un trabajador con este DNI.';
        }

        $nombres   = trim((string) $request->input('nombres'));
        $apellidos = trim((string) $request->input('apellidos'));
        if ($nombres === '')   $err['nombres'] = 'Los nombres son obligatorios.';
        if ($apellidos === '') $err['apellidos'] = 'Los apellidos son obligatorios.';

        $cargo = trim((string) $request->input('cargo'));
        if ($cargo === '') $err['cargo'] = 'El cargo es obligatorio.';

        $fecha = trim((string) $request->input('fecha_ingreso'));
        if ($fecha === '') $err['fecha_ingreso'] = 'La fecha de ingreso es obligatoria.';

        $salario = round((float) $request->input('salario_base', 0), 2);
        if ($salario < 0) $err['salario_base'] = 'El salario no puede ser negativo.';

        $email = trim((string) $request->input('email'));
        if ($email !== '' && ! filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $err['email'] = 'El correo no tiene un formato válido.';
        }

        if ($err) return [null, $err];

        return [[
            'dni'            => $dni,
            'nombres'        => mb_strtoupper($nombres),
            'apellidos'      => mb_strtoupper($apellidos),
            'telefono'       => trim((string) $request->input('telefono')) ?: null,
            'email'          => $email ?: null,
            'cargo_id'       => $this->catalogoId('worker_cargos', $tid, $cargo),
            'area_id'        => $this->catalogoId('worker_areas', $tid, $request->input('area')),
            'tipo_contrato'  => trim((string) $request->input('tipo_contrato')) ?: 'Indefinido',
            'fecha_ingreso'  => $fecha,
            'salario_base'   => $salario,
            'banco'          => trim((string) $request->input('banco')) ?: null,
            'numero_cuenta'  => trim((string) $request->input('numero_cuenta')) ?: null,
            'direccion'      => trim((string) $request->input('direccion')) ?: null,
        ], []];
    }

    /* ─── POST /personal/workers ────────────────────────────────────────── */
    public function store(Request $request)
    {
        $tid = $this->tenantId();
        [$data, $err] = $this->payload($request, $tid);
        if ($err) return $this->error422($err);

        return DB::transaction(function () use ($request, $tid, $data) {
            $id = DB::table('workers')->insertGetId($data + [
                'company_id' => $tid, 'estado' => 'ACTIVO',
                'created_at' => now(), 'updated_at' => now(),
            ]);
            $this->audit($request, 'worker', $id, 'created', ['dni' => $data['dni'], 'salario_base' => $data['salario_base']]);
            return response()->json(DB::table('workers')->where('id', $id)->first(), 201);
        });
    }

    /* ─── POST /personal/workers/{id} (actualizar) ──────────────────────── */
    public function update(Request $request, $id)
    {
        $tid = $this->tenantId();
        $worker = DB::table('workers')->where('company_id', $tid)->where('id', $id)->first();
        if (! $worker) return response()->json(['message' => 'Trabajador no encontrado.'], 404);

        [$data, $err] = $this->payload($request, $tid, (int) $id);
        if ($err) return $this->error422($err);

        return DB::transaction(function () use ($request, $id, $data, $worker) {
            DB::table('workers')->where('id', $id)->update($data + ['updated_at' => now()]);
            $this->audit($request, 'worker', $id, 'updated', [
                'antes'   => ['salario_base' => $worker->salario_base, 'cargo_id' => $worker->cargo_id],
                'despues' => ['salario_base' => $data['salario_base'], 'cargo_id' => $data['cargo_id']],
            ]);
            return response()->json(DB::table('workers')->where('id', $id)->first());
        });
    }

    /* ─── POST /personal/workers/{id}/status ────────────────────────────── */
    /**
     * Cambia ACTIVO/INACTIVO. Nunca se borra un trabajador: puede tener pagos
     * y adelantos con valor contable, y borrarlo dejaría huérfano ese historial.
     */
    public function status(Request $request, $id)
    {
        $tid = $this->tenantId();
        $worker = DB::table('workers')->where('company_id', $tid)->where('id', $id)->first();
        if (! $worker) return response()->json(['message' => 'Trabajador no encontrado.'], 404);

        $nuevo = strtoupper((string) $request->input('estado'));
        if (! in_array($nuevo, ['ACTIVO', 'INACTIVO'], true)) {
            return response()->json(['message' => 'Estado inválido.'], 422);
        }

        if ($nuevo === 'INACTIVO') {
            $pendientes = DB::table('worker_advances')->where('worker_id', $id)->where('estado', 'PENDIENTE')->count();
            if ($pendientes > 0) {
                return response()->json([
                    'message' => "No se puede dar de baja: tiene {$pendientes} adelanto(s) pendiente(s) de descuento.",
                ], 422);
            }
        }

        return DB::transaction(function () use ($request, $id, $worker, $nuevo) {
            DB::table('workers')->where('id', $id)->update(['estado' => $nuevo, 'updated_at' => now()]);
            $this->audit($request, 'worker', $id, 'status', ['antes' => $worker->estado, 'despues' => $nuevo]);
            return response()->json(['ok' => true, 'estado' => $nuevo]);
        });
    }
}
