<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Avisos\Cola;
use App\Support\Botica\HubApp;
use App\Support\Permisos\Permisos;
use App\Support\ProductoVigente;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

/**
 * Consultorio en botica (app del hub «historia-clinica», fail-closed):
 * cita (agenda_citas) → consulta con nota SOAP sobre la historia del
 * paciente → receta con firma adjunta + CMP del doctor → cobro en el POS.
 *
 * Privacidad: la nota clínica solo la ven roles con hc:leer; el cajero
 * consume /hc/recetas/{id}/para-pos, que devuelve ítems y totales SIN nada
 * clínico. El stock de la receta usa LA MISMA regla del POS (lotes
 * aprobados + precio FEFO), nunca products.stock.
 */
class HistoriaClinicaController extends Controller
{
    private const SLUG = 'historia-clinica';

    private function tid(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    /** Gate + tenant en un paso; null = ok, si no una respuesta de error. */
    private function guard(&$tid)
    {
        $tid = $this->tid();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! HubApp::activa($tid, self::SLUG)) {
            return response()->json(['message' => 'La app Historia Clínica no está instalada en esta empresa.'], 403);
        }
        return null;
    }

    private function esAdmin($user): bool
    {
        $rol = strtolower((string) ($user->role ?? ''));
        return in_array($rol, ['admin', 'administrador', 'superadmin'], true);
    }

    public static function firmaPublica(int $recetaId): string
    {
        return substr(hash_hmac('sha256', 'hc-rx:' . $recetaId, (string) config('app.key')), 0, 16);
    }

    /* ─── Perfil médico ─────────────────────────────────────────────────── */

    public function estado(Request $r)
    {
        $tid = $this->tid();
        if (! $tid) return response()->json(['activa' => false]);
        $activa = HubApp::activa($tid, self::SLUG);
        $perfil = null;
        if ($activa && $r->user()) {
            $perfil = DB::table('hc_medicos')->where('company_id', $tid)
                ->where('user_id', $r->user()->id)->first();
        }
        return response()->json([
            'activa' => $activa,
            'perfil' => $perfil,
            'puede_recetar' => $perfil && $perfil->cmp && $perfil->firma_b64 && $perfil->activo,
        ]);
    }

    public function guardarPerfil(Request $r)
    {
        if ($err = $this->guard($tid)) return $err;
        $user = $r->user();
        // El doctor edita SU perfil; el admin puede editar el de cualquiera.
        $targetId = (int) ($r->input('user_id') ?: $user->id);
        if ($targetId !== (int) $user->id && ! $this->esAdmin($user)) {
            return response()->json(['message' => 'Solo un administrador edita el perfil de otro usuario.'], 403);
        }
        $firma = (string) $r->input('firma_b64', '');
        // PNG base64 razonable (≤ 300 KB): la firma viaja dentro de la receta.
        if ($firma !== '' && strlen($firma) > 400000) {
            return response()->json(['message' => 'La firma es muy pesada: usa un PNG de hasta 300 KB.'], 422);
        }
        $datos = [
            'cmp'          => mb_substr(trim((string) $r->input('cmp', '')), 0, 20) ?: null,
            'especialidad' => mb_substr(trim((string) $r->input('especialidad', '')), 0, 80) ?: null,
            'activo'       => (bool) $r->input('activo', true),
            'updated_at'   => now(),
        ];
        if ($r->has('firma_b64')) $datos['firma_b64'] = $firma ?: null;

        $fila = DB::table('hc_medicos')->where('company_id', $tid)->where('user_id', $targetId)->first();
        if ($fila) {
            DB::table('hc_medicos')->where('id', $fila->id)->update($datos);
        } else {
            DB::table('hc_medicos')->insert($datos + [
                'company_id' => $tid, 'user_id' => $targetId, 'created_at' => now(),
            ]);
        }
        return response()->json(['ok' => true]);
    }

    /** Doctores con perfil activo (para asignar la cita). */
    public function doctores(Request $r)
    {
        if ($err = $this->guard($tid)) return $err;
        $rows = DB::table('hc_medicos as m')
            ->join('users as u', 'u.id', '=', 'm.user_id')
            ->where('m.company_id', $tid)->where('m.activo', true)
            ->orderBy('u.name')
            ->get(['m.user_id', 'u.name', 'm.cmp', 'm.especialidad',
                   DB::raw("(m.cmp IS NOT NULL AND m.firma_b64 IS NOT NULL) AS puede_recetar")]);
        return response()->json(['items' => $rows]);
    }

    /* ─── Mi día (agenda del doctor) ────────────────────────────────────── */

    public function miDia(Request $r)
    {
        if ($err = $this->guard($tid)) return $err;
        $uid = (int) $r->user()->id;
        $esAdmin = $this->esAdmin($r->user());
        $hoy = now()->toDateString();

        $citas = collect();
        if (Schema::hasTable('agenda_citas') && Schema::hasColumn('agenda_citas', 'doctor_user_id')) {
            $q = DB::table('agenda_citas')->where('company_id', $tid)
                ->where('fecha', $hoy)
                ->whereNotIn('estado', ['cancelada', 'no_vino'])
                ->whereNotNull('doctor_user_id')
                ->orderBy('hora');
            if (! $esAdmin) $q->where('doctor_user_id', $uid);
            $citas = $q->get();
            // Nombre del doctor (el admin ve las de todos).
            $nombres = DB::table('users')->whereIn('id', $citas->pluck('doctor_user_id')->filter()->unique()->all() ?: [0])->pluck('name', 'id');
            $citas = $citas->map(function ($c) use ($nombres) { $c->doctor_nombre = $nombres[$c->doctor_user_id] ?? null; return $c; });
        }
        // Citas de HOY sin doctor: no son consultas (aún). Se listan aparte para
        // asignarles doctor desde aquí; antes desaparecían y parecía que la
        // cita «no se había guardado».
        $sinDoctor = collect();
        if (Schema::hasTable('agenda_citas') && Schema::hasColumn('agenda_citas', 'doctor_user_id')) {
            $sinDoctor = DB::table('agenda_citas')->where('company_id', $tid)
                ->where('fecha', $hoy)->whereNull('doctor_user_id')
                ->whereNotIn('estado', ['cancelada', 'no_vino', 'atendida'])
                ->orderBy('hora')->limit(20)
                ->get(['id', 'hora', 'cliente_nombre', 'servicio_nombre', 'estado', 'customer_id']);
        }
        // Consultas de la cita ya iniciadas (para pintar «continuar»).
        $consultas = DB::table('hc_consultas')->where('company_id', $tid)
            ->whereIn('cita_id', $citas->pluck('id')->filter()->all() ?: [0])
            ->get(['id', 'cita_id', 'estado']);

        $abiertas = DB::table('hc_consultas as c')
            ->leftJoin('hc_historias as h', 'h.id', '=', 'c.historia_id')
            ->leftJoin('customers as cu', 'cu.id', '=', 'h.customer_id')
            ->where('c.company_id', $tid)->where('c.estado', 'abierta')
            ->when(! $esAdmin, fn ($q) => $q->where('c.doctor_user_id', $uid))
            ->orderByDesc('c.id')->limit(10)
            ->get(['c.id', 'c.cita_id', 'c.motivo', 'c.created_at', 'cu.customer_name as paciente', 'h.customer_id']);

        return response()->json(['citas' => $citas, 'consultas_cita' => $consultas, 'abiertas' => $abiertas, 'sin_doctor' => $sinDoctor, 'es_admin' => $esAdmin]);
    }

    /**
     * POST /hc/citas/{id}/doctor {doctor_user_id?}
     * Asigna (o toma) el doctor de una cita de hoy sin doctor. El doctor solo
     * puede tomarla para sí; el admin elige a quién. Misma regla de choque que
     * la agenda: el doctor no puede tener otra cita activa a esa hora.
     */
    public function asignarDoctor(Request $r, $id)
    {
        if ($err = $this->guard($tid)) return $err;
        if (! Schema::hasTable('agenda_citas') || ! Schema::hasColumn('agenda_citas', 'doctor_user_id')) {
            return response()->json(['message' => 'El módulo de agenda no está migrado en esta empresa.'], 422);
        }
        $c = DB::table('agenda_citas')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $c) return response()->json(['message' => 'Cita no encontrada.'], 404);
        $uid = (int) $r->user()->id;
        $doctorId = (int) $r->input('doctor_user_id', $uid) ?: $uid;
        if (! $this->esAdmin($r->user()) && $doctorId !== $uid) {
            return response()->json(['message' => 'Solo puedes tomar la cita para ti.'], 403);
        }
        $esDoctor = DB::table('hc_medicos')->where('company_id', $tid)->where('user_id', $doctorId)->where('activo', true)->exists();
        if (! $esDoctor) return response()->json(['message' => 'Ese usuario no está registrado como doctor (Mi perfil → CMP).'], 422);
        if ($choque = AgendaCitaController::choqueDoctor($tid, $doctorId, (string) $c->fecha, (string) $c->hora, (int) $c->id)) {
            return AgendaCitaController::respuestaChoque($choque, (string) $c->fecha, (string) $c->hora);
        }
        DB::table('agenda_citas')->where('id', $c->id)->update(['doctor_user_id' => $doctorId, 'updated_at' => now()]);
        return response()->json(['ok' => true, 'cita_id' => (int) $c->id, 'doctor_user_id' => $doctorId]);
    }

    /* ─── Historia y consultas ──────────────────────────────────────────── */

    private function historiaDe(int $tid, int $customerId): object
    {
        $h = DB::table('hc_historias')->where('company_id', $tid)->where('customer_id', $customerId)->first();
        if ($h) return $h;
        $id = DB::table('hc_historias')->insertGetId([
            'company_id' => $tid, 'customer_id' => $customerId,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        return DB::table('hc_historias')->where('id', $id)->first();
    }

    public function historia(Request $r, $customerId)
    {
        if ($err = $this->guard($tid)) return $err;
        $cu = DB::table('customers')->where('company_id', $tid)->where('id', (int) $customerId)->first();
        if (! $cu) return response()->json(['message' => 'Paciente no encontrado.'], 404);
        $h = $this->historiaDe($tid, (int) $customerId);
        $consultas = DB::table('hc_consultas as c')
            ->leftJoin('users as u', 'u.id', '=', 'c.doctor_user_id')
            ->where('c.company_id', $tid)->where('c.historia_id', $h->id)
            ->orderByDesc('c.id')->limit(30)
            ->get(['c.*', 'u.name as doctor']);
        $recetas = DB::table('hc_recetas')->where('company_id', $tid)
            ->where('customer_id', (int) $customerId)->orderByDesc('id')->limit(30)
            ->get(['id', 'codigo', 'estado', 'created_at', 'doctor_nombre']);
        $tareas = Schema::hasTable('hc_tareas')
            ? DB::table('hc_tareas')->where('company_id', $tid)->where('historia_id', $h->id)
                ->orderByDesc('id')->limit(50)->get()
            : collect();
        $adjuntos = Schema::hasTable('hc_adjuntos')
            ? DB::table('hc_adjuntos')->where('company_id', $tid)->where('historia_id', $h->id)
                ->orderByDesc('id')->limit(50)
                ->get(['id', 'consulta_id', 'tarea_id', 'nombre', 'mime', 'tamano', 'created_at'])
            : collect();
        return response()->json(['paciente' => $cu, 'historia' => $h, 'consultas' => $consultas,
                                 'recetas' => $recetas, 'tareas' => $tareas, 'adjuntos' => $adjuntos]);
    }

    public function guardarHistoria(Request $r, $customerId)
    {
        if ($err = $this->guard($tid)) return $err;
        $h = $this->historiaDe($tid, (int) $customerId);
        $datos = [
            'antecedentes' => mb_substr((string) $r->input('antecedentes', ''), 0, 4000) ?: null,
            'alergias'     => mb_substr((string) $r->input('alergias', ''), 0, 300) ?: null,
            'medicacion'   => mb_substr((string) $r->input('medicacion', ''), 0, 2000) ?: null,
            'updated_at'   => now(),
        ];
        if (Schema::hasColumn('hc_historias', 'notas')) {
            $datos['notas'] = mb_substr((string) $r->input('notas', ''), 0, 4000) ?: null;
        }
        // NTS 139-MINSA: filiación complementaria, antecedentes familiares,
        // fisiológicos y hábitos, patológicos y quirúrgicos (JSON acotado).
        if (Schema::hasColumn('hc_historias', 'antecedentes_json') && $r->has('antecedentes_json')) {
            $aj = (array) $r->input('antecedentes_json', []);
            $keys = ['ocupacion', 'estado_civil', 'sexo', 'residencia', 'grado_instruccion', 'familiares', 'fisiologicos', 'habitos', 'patologicos', 'quirurgicos', 'ginecoobstetricos', 'vacunas'];
            $limpio = [];
            foreach ($keys as $k) if (isset($aj[$k]) && trim((string) $aj[$k]) !== '') $limpio[$k] = mb_substr(trim((string) $aj[$k]), 0, 2000);
            $datos['antecedentes_json'] = $limpio ? json_encode($limpio, JSON_UNESCAPED_UNICODE) : null;
        }
        DB::table('hc_historias')->where('id', $h->id)->update($datos);
        return response()->json(['ok' => true]);
    }

    public function iniciarConsulta(Request $r)
    {
        if ($err = $this->guard($tid)) return $err;
        $uid = (int) $r->user()->id;
        $citaId = (int) $r->input('cita_id', 0);
        $customerId = (int) $r->input('customer_id', 0);
        $cita = null;

        if ($citaId) {
            $cita = DB::table('agenda_citas')->where('company_id', $tid)->where('id', $citaId)->first();
            if (! $cita) return response()->json(['message' => 'Cita no encontrada.'], 404);
            // Continuar una consulta ya iniciada en vez de duplicarla.
            $previa = DB::table('hc_consultas')->where('company_id', $tid)->where('cita_id', $citaId)->first();
            if ($previa) return response()->json(['consulta_id' => $previa->id, 'customer_id' => $this->customerDeConsulta($previa)]);
            $customerId = (int) ($cita->customer_id ?: 0);
            // Cita sin cliente registrado: se crea el cliente con lo que hay
            // (la HC necesita un paciente real al que colgarse).
            if (! $customerId) {
                $customerId = (int) DB::table('customers')->insertGetId([
                    'company_id' => $tid,
                    'customer_name' => mb_substr((string) $cita->cliente_nombre, 0, 120) ?: 'Paciente',
                    'phone'      => $cita->numero ?: null,
                    'created_at' => now(), 'updated_at' => now(),
                ]);
                DB::table('agenda_citas')->where('id', $citaId)->update(['customer_id' => $customerId]);
            }
        }
        if (! $customerId) return response()->json(['message' => 'Falta el paciente (customer_id o cita_id).'], 422);

        $h = $this->historiaDe($tid, $customerId);
        $id = DB::table('hc_consultas')->insertGetId([
            'company_id' => $tid, 'historia_id' => $h->id,
            'cita_id' => $citaId ?: null, 'doctor_user_id' => $uid,
            'motivo' => mb_substr((string) ($r->input('motivo') ?: ($cita->servicio_nombre ?? '')), 0, 200) ?: null,
            'estado' => 'abierta', 'created_at' => now(), 'updated_at' => now(),
        ]);
        return response()->json(['consulta_id' => $id, 'customer_id' => $customerId]);
    }

    private function customerDeConsulta(object $consulta): ?int
    {
        $h = DB::table('hc_historias')->where('id', $consulta->historia_id)->first();
        return $h ? (int) $h->customer_id : null;
    }

    public function guardarConsulta(Request $r, $id)
    {
        if ($err = $this->guard($tid)) return $err;
        $c = DB::table('hc_consultas')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $c) return response()->json(['message' => 'Consulta no encontrada.'], 404);
        $user = $r->user();
        if ((int) $c->doctor_user_id !== (int) $user->id && ! $this->esAdmin($user)) {
            return response()->json(['message' => 'Esta consulta es de otro doctor.'], 403);
        }
        $datos = ['updated_at' => now()];
        foreach (['motivo' => 200, 'cie10' => 10] as $campo => $max) {
            if ($r->has($campo)) $datos[$campo] = mb_substr(trim((string) $r->input($campo, '')), 0, $max) ?: null;
        }
        foreach (['soap_s', 'soap_o', 'soap_a', 'soap_p', 'examenes', 'indicaciones', 'observaciones'] as $campo) {
            // indicaciones/observaciones llegaron después: guardas hasColumn
            // para pods donde esa migración aún no corre.
            if (! $r->has($campo)) continue;
            if (in_array($campo, ['indicaciones', 'observaciones'], true) && ! Schema::hasColumn('hc_consultas', $campo)) continue;
            $datos[$campo] = mb_substr((string) $r->input($campo, ''), 0, 4000) ?: null;
        }
        if ($r->has('referencia')) $datos['referencia'] = mb_substr(trim((string) $r->input('referencia', '')), 0, 300) ?: null;
        if ($r->has('descanso_dias')) $datos['descanso_dias'] = (int) $r->input('descanso_dias', 0) ?: null;
        if ($r->has('signos')) {
            $signos = array_intersect_key((array) $r->input('signos', []),
                array_flip(['pa', 'fc', 'fr', 'temp', 'spo2', 'peso', 'talla', 'imc']));
            $signos = array_filter(array_map(fn ($v) => mb_substr(trim((string) $v), 0, 12), $signos));
            $datos['signos_json'] = $signos ? json_encode($signos) : null;
        }
        // NTS 139-MINSA: tipo de atención y ficha estructurada (anamnesis,
        // examen físico, diagnósticos, plan, evolución/epicrisis) en JSON.
        if (Schema::hasColumn('hc_consultas', 'tipo_atencion') && $r->has('tipo_atencion')) {
            $tipo = (string) $r->input('tipo_atencion');
            if (in_array($tipo, ['externa', 'emergencia', 'hospitalizacion'], true)) $datos['tipo_atencion'] = $tipo;
        }
        if (Schema::hasColumn('hc_consultas', 'ficha_json') && $r->has('ficha')) {
            $ficha = (array) $r->input('ficha', []);
            $texto = fn ($v, $max = 4000) => mb_substr(trim((string) $v), 0, $max);
            $limpio = [];
            foreach (['enfermedad_actual' => ['tiempo', 'inicio', 'curso', 'relato'],
                      'examen_general' => ['estado_general', 'conciencia', 'piel_mucosas', 'otros'],
                      'examen_sistemas' => ['cabeza_cuello', 'torax_pulmones', 'cardiovascular', 'abdomen', 'genitourinario', 'extremidades', 'neurologico', 'otros'],
                      'plan' => ['examenes_auxiliares', 'procedimientos', 'tratamiento', 'recomendaciones', 'interconsulta'],
                      'emergencia' => ['prioridad', 'hora_llegada', 'forma_llegada', 'estabilizacion', 'destino'],
                      'hospitalizacion' => ['fecha_ingreso', 'servicio', 'cama', 'epicrisis', 'fecha_alta', 'condicion_alta']] as $grupo => $campos) {
                $g = (array) ($ficha[$grupo] ?? []);
                // OJO: no usar $c aquí — es la consulta cargada arriba.
                foreach ($campos as $campo) if (isset($g[$campo]) && trim((string) $g[$campo]) !== '') $limpio[$grupo][$campo] = $texto($g[$campo]);
            }
            // Diagnósticos: lista [{cie10, descripcion, tipo: presuntivo|definitivo|descartado}]
            $dx = [];
            foreach (array_slice((array) ($ficha['diagnosticos'] ?? []), 0, 12) as $d) {
                $d = (array) $d;
                $cod = mb_substr(trim((string) ($d['cie10'] ?? '')), 0, 10);
                $desc = mb_substr(trim((string) ($d['descripcion'] ?? '')), 0, 200);
                if ($cod === '' && $desc === '') continue;
                $tipo = in_array($d['tipo'] ?? '', ['presuntivo', 'definitivo', 'descartado'], true) ? $d['tipo'] : 'presuntivo';
                $dx[] = ['cie10' => $cod, 'descripcion' => $desc, 'tipo' => $tipo];
            }
            if ($dx) { $limpio['diagnosticos'] = $dx; if (empty($datos['cie10']) && $dx[0]['cie10'] !== '') $datos['cie10'] = $dx[0]['cie10']; }
            // Evoluciones (hospitalización): [{fecha, nota, autor}]
            $ev = [];
            foreach (array_slice((array) ($ficha['evoluciones'] ?? []), 0, 60) as $e) {
                $e = (array) $e;
                $nota = mb_substr(trim((string) ($e['nota'] ?? '')), 0, 4000);
                if ($nota === '') continue;
                $ev[] = ['fecha' => mb_substr((string) ($e['fecha'] ?? now()->toDateTimeString()), 0, 19), 'nota' => $nota, 'autor' => mb_substr((string) ($e['autor'] ?? ($user->name ?? '')), 0, 120)];
            }
            if ($ev) $limpio['evoluciones'] = $ev;
            $datos['ficha_json'] = $limpio ? json_encode($limpio, JSON_UNESCAPED_UNICODE) : null;
        }
        if ($r->boolean('cerrar')) {
            $datos['estado'] = 'cerrada';
            if ($c->cita_id) {
                DB::table('agenda_citas')->where('company_id', $tid)->where('id', $c->cita_id)
                    ->update(['estado' => 'atendida', 'updated_at' => now()]);
            }
        } elseif ($r->boolean('reabrir')) {
            // La consulta cerrada se abre en solo lectura; para corregir la nota
            // se reabre explícitamente. La cita sigue atendida.
            $datos['estado'] = 'abierta';
        }
        DB::table('hc_consultas')->where('id', $c->id)->update($datos);
        return response()->json(['ok' => true]);
    }

    /**
     * GET /hc/consultas — histórico de atenciones, paginado en el servidor.
     * Filtros: desde, hasta, doctor_user_id (admin), estado (abierta|cerrada),
     * tipo_atencion, q (paciente, DNI, motivo, CIE-10), page, per_page.
     * El doctor ve solo las suyas.
     */
    public function listarConsultas(Request $r)
    {
        if ($err = $this->guard($tid)) return $err;
        $user = $r->user();
        $soloMias = strtolower((string) ($user->role ?? '')) === 'dr';
        $q = DB::table('hc_consultas as c')
            ->leftJoin('hc_historias as h', 'h.id', '=', 'c.historia_id')
            ->leftJoin('customers as cu', 'cu.id', '=', 'h.customer_id')
            ->leftJoin('users as u', 'u.id', '=', 'c.doctor_user_id')
            ->leftJoin('agenda_citas as a', 'a.id', '=', 'c.cita_id')
            ->where('c.company_id', $tid);
        if ($soloMias) $q->where('c.doctor_user_id', (int) $user->id);
        elseif ((int) $r->query('doctor_user_id', 0)) $q->where('c.doctor_user_id', (int) $r->query('doctor_user_id'));
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $r->query('desde'))) $q->where('c.created_at', '>=', $r->query('desde') . ' 00:00:00');
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $r->query('hasta'))) $q->where('c.created_at', '<=', $r->query('hasta') . ' 23:59:59');
        if (in_array($r->query('estado'), ['abierta', 'cerrada'], true)) $q->where('c.estado', $r->query('estado'));
        if (Schema::hasColumn('hc_consultas', 'tipo_atencion') && in_array($r->query('tipo_atencion'), ['externa', 'emergencia', 'hospitalizacion'], true)) {
            $q->where('c.tipo_atencion', $r->query('tipo_atencion'));
        }
        if ($r->filled('q')) {
            $term = '%' . strtolower(trim((string) $r->query('q'))) . '%';
            $q->where(function ($w) use ($term) {
                $w->whereRaw("lower(coalesce(cu.customer_name, '')) like ?", [$term])
                  ->orWhereRaw("lower(coalesce(cu.customer_document, '')) like ?", [$term])
                  ->orWhereRaw("lower(coalesce(c.motivo, '')) like ?", [$term])
                  ->orWhereRaw("lower(coalesce(c.cie10, '')) like ?", [$term])
                  ->orWhereRaw("lower(coalesce(u.name, '')) like ?", [$term]);
            });
        }
        $total = (clone $q)->count();
        $perPage = max(5, min(100, (int) $r->query('per_page', 20)));
        $pages = max(1, (int) ceil($total / $perPage));
        $page = max(1, min($pages, (int) $r->query('page', 1)));
        $cols = ['c.id', 'c.created_at', 'c.updated_at', 'c.estado', 'c.motivo', 'c.cie10', 'c.cita_id', 'c.doctor_user_id',
                 'h.customer_id', 'cu.customer_name as paciente', 'cu.customer_document as paciente_doc', 'u.name as doctor',
                 'a.hora as cita_hora', 'a.estado as cita_estado', 'a.servicio_nombre'];
        if (Schema::hasColumn('hc_consultas', 'tipo_atencion')) $cols[] = 'c.tipo_atencion';
        $rows = $q->orderByDesc('c.id')->forPage($page, $perPage)->get($cols);
        // Receta ligada (código/estado) en una sola consulta.
        $recetas = DB::table('hc_recetas')->where('company_id', $tid)
            ->whereIn('consulta_id', $rows->pluck('id')->all() ?: [0])
            ->orderBy('id')->get(['id', 'consulta_id', 'codigo', 'estado'])->groupBy('consulta_id');
        $rows = $rows->map(function ($c) use ($recetas) {
            $rx = $recetas->get($c->id);
            $c->receta = $rx ? ['id' => (int) $rx->last()->id, 'codigo' => $rx->last()->codigo, 'estado' => $rx->last()->estado, 'n' => $rx->count()] : null;
            return $c;
        });
        return response()->json(['items' => $rows, 'total' => $total, 'page' => $page, 'per_page' => $perPage, 'pages' => $pages, 'solo_mias' => $soloMias]);
    }

    /**
     * GET /hc/consultas/{id} — datos mínimos para abrir una consulta desde la
     * URL (hc_dia/123): a quién pertenece y en qué estado está. El detalle
     * completo sigue viniendo de /hc/historia/{customerId}.
     */
    public function consulta(Request $r, $id)
    {
        if ($err = $this->guard($tid)) return $err;
        $c = DB::table('hc_consultas')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $c) return response()->json(['message' => 'Consulta no encontrada.'], 404);
        $user = $r->user();
        if ((int) $c->doctor_user_id !== (int) $user->id && ! $this->esAdmin($user)) {
            return response()->json(['message' => 'Esta consulta es de otro doctor.'], 403);
        }
        return response()->json([
            'id' => (int) $c->id, 'customer_id' => $this->customerDeConsulta($c),
            'cita_id' => $c->cita_id ? (int) $c->cita_id : null, 'estado' => $c->estado,
            'doctor_user_id' => (int) $c->doctor_user_id, 'motivo' => $c->motivo, 'cie10' => $c->cie10,
        ]);
    }

    /** Programar la cita de CONTROL en la agenda desde la consulta. */
    public function programarControl(Request $r, $id)
    {
        if ($err = $this->guard($tid)) return $err;
        $c = DB::table('hc_consultas')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $c) return response()->json(['message' => 'Consulta no encontrada.'], 404);
        if (! Schema::hasTable('agenda_citas')) {
            return response()->json(['message' => 'El módulo de agenda no está migrado en esta empresa.'], 422);
        }
        $dias = max(1, min(180, (int) $r->input('dias', 3)));
        $hora = preg_match('/^\d{2}:\d{2}$/', (string) $r->input('hora', '')) ? $r->input('hora') : '10:00';
        $h = DB::table('hc_historias')->where('id', $c->historia_id)->first();
        $cu = $h ? DB::table('customers')->where('id', $h->customer_id)->first() : null;
        $citaOrigen = $c->cita_id ? DB::table('agenda_citas')->where('id', $c->cita_id)->first() : null;

        $datos = [
            'company_id' => $tid,
            'customer_id' => $h->customer_id ?? null,
            'cliente_nombre' => mb_substr((string) ($cu->customer_name ?? $citaOrigen->cliente_nombre ?? 'Paciente'), 0, 120),
            'numero' => $citaOrigen->numero ?? ($cu->phone ?? null),
            'service_id' => $citaOrigen->service_id ?? null,
            'servicio_nombre' => mb_substr('Control · ' . ($citaOrigen->servicio_nombre ?? 'Consulta médica'), 0, 120),
            'precio' => $citaOrigen->precio ?? null,
            'fecha' => now()->addDays($dias)->toDateString(),
            'hora' => $hora,
            'estado' => 'pendiente',
            'nota' => mb_substr('Control de la consulta #' . $c->id, 0, 300),
            'origen_cita_id' => $c->cita_id ?: null,
            'created_at' => now(), 'updated_at' => now(),
        ];
        if (Schema::hasColumn('agenda_citas', 'doctor_user_id')) {
            $datos['doctor_user_id'] = $c->doctor_user_id;
            // Misma regla que la agenda: el doctor no puede tener dos citas a la
            // misma hora. Si la hora pedida está tomada, se corre de media en
            // media hora hasta encontrar hueco ese día (hasta las 20:00).
            $intentos = 0;
            while (\App\Http\Controllers\Api\AgendaCitaController::choqueDoctor($tid, (int) $c->doctor_user_id, $datos['fecha'], $hora) && $intentos < 20) {
                [$hh, $mm] = array_map('intval', explode(':', $hora));
                $mm += 30; if ($mm >= 60) { $mm -= 60; $hh++; }
                if ($hh > 20) {
                    return response()->json(['message' => 'El doctor no tiene horas libres ese día. Elige otro día para el control.'], 422);
                }
                $hora = sprintf('%02d:%02d', $hh, $mm);
                $intentos++;
            }
            $datos['hora'] = $hora;
        }
        $citaId = DB::table('agenda_citas')->insertGetId($datos);
        return response()->json(['ok' => true, 'cita_id' => $citaId, 'fecha' => $datos['fecha'], 'hora' => $hora]);
    }

    /* ─── Productos con la regla del POS ────────────────────────────────── */

    public function productos(Request $r)
    {
        if ($err = $this->guard($tid)) return $err;
        $q = trim((string) $r->query('q', ''));
        if (strlen($q) < 2) return response()->json(['items' => []]);

        $base = DB::table('products as p')
            ->where('p.company_id', $tid)
            ->whereRaw(ProductoVigente::sql('p'));

        $lotsCol = null;
        if (Schema::hasTable('product_lots')) {
            $lotsCol = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available'
                     : (Schema::hasColumn('product_lots', 'stock') ? 'stock'
                        : (Schema::hasColumn('product_lots', 'qty') ? 'qty' : null));
        }
        if ($lotsCol) {
            $base->leftJoin(DB::raw("(
                    SELECT product_id,
                           COALESCE(SUM(CASE WHEN quality_status IS NULL OR quality_status = 'aprobado'
                                             THEN {$lotsCol} ELSE 0 END), 0) AS lots_stock
                    FROM product_lots GROUP BY product_id
                ) AS agg"), 'agg.product_id', '=', 'p.id')
                ->select('p.id', 'p.name', 'p.generic_name', 'p.price', 'p.presentation',
                         'p.status', 'p.digemid_alert',
                         DB::raw('COALESCE(agg.lots_stock, 0) AS stock_pos'));
        } else {
            $base->select('p.id', 'p.name', 'p.generic_name', 'p.price', 'p.presentation',
                          'p.status', 'p.digemid_alert', DB::raw('p.stock AS stock_pos'));
        }

        $rows = $base->where(function ($w) use ($q) {
                $w->where('p.name', 'ILIKE', "%{$q}%")->orWhere('p.generic_name', 'ILIKE', "%{$q}%");
            })
            ->orderByDesc(DB::raw($lotsCol ? 'COALESCE(agg.lots_stock, 0)' : 'p.stock'))
            ->limit(8)->get()
            ->map(function ($p) {
                $p->stock_pos = round((float) $p->stock_pos, 3);
                $p->bloqueado = ($p->status === 'digemid') || (bool) $p->digemid_alert;
                return $p;
            });
        return response()->json(['items' => $rows]);
    }

    /* ─── Recetas ───────────────────────────────────────────────────────── */

    public function emitirReceta(Request $r)
    {
        if ($err = $this->guard($tid)) return $err;
        $user = $r->user();
        $perfil = DB::table('hc_medicos')->where('company_id', $tid)
            ->where('user_id', $user->id)->first();
        if (! $perfil || ! $perfil->cmp || ! $perfil->firma_b64 || ! $perfil->activo) {
            return response()->json(['message' => 'Completa tu perfil médico (CMP y firma adjunta) para poder recetar.'], 422);
        }
        $items = collect($r->input('items', []))->filter(fn ($i) => trim((string) ($i['nombre'] ?? '')) !== '');
        if ($items->isEmpty()) return response()->json(['message' => 'La receta necesita al menos un medicamento.'], 422);

        $consultaId = (int) $r->input('consulta_id', 0) ?: null;
        $customerId = null;
        if ($consultaId) {
            $c = DB::table('hc_consultas')->where('company_id', $tid)->where('id', $consultaId)->first();
            if (! $c) return response()->json(['message' => 'Consulta no encontrada.'], 404);
            $customerId = $this->customerDeConsulta($c);
        }

        $recetaId = DB::transaction(function () use ($tid, $user, $perfil, $items, $consultaId, $customerId, $r) {
            $numero = (int) DB::table('hc_recetas')->where('company_id', $tid)
                ->orderByDesc('numero')->lockForUpdate()->value('numero') + 1;
            $codigo = sprintf('R-%s-%04d', now()->format('Y'), $numero);
            $id = DB::table('hc_recetas')->insertGetId([
                'company_id' => $tid, 'consulta_id' => $consultaId,
                'doctor_user_id' => $user->id, 'customer_id' => $customerId,
                'numero' => $numero, 'codigo' => $codigo, 'estado' => 'emitida',
                'indicaciones' => mb_substr((string) $r->input('indicaciones', ''), 0, 2000) ?: null,
                'doctor_nombre' => mb_substr((string) $user->name, 0, 120),
                'cmp' => $perfil->cmp, 'especialidad' => $perfil->especialidad,
                'firma_b64' => $perfil->firma_b64,
                'valida_hasta' => now()->addDays(30)->toDateString(),
                'created_at' => now(), 'updated_at' => now(),
            ]);
            foreach ($items as $i) {
                DB::table('hc_receta_items')->insert([
                    'receta_id' => $id,
                    'product_id' => (int) ($i['product_id'] ?? 0) ?: null,
                    'nombre' => mb_substr(trim((string) $i['nombre']), 0, 200),
                    'dosis' => mb_substr(trim((string) ($i['dosis'] ?? '')), 0, 220) ?: null,
                    'cantidad' => max(0.01, (float) ($i['cantidad'] ?? 1)),
                    'precio' => max(0, (float) ($i['precio'] ?? 0)),
                    'created_at' => now(), 'updated_at' => now(),
                ]);
            }
            return $id;
        });
        Permisos::registrar($user, 'hc:recetar', 'permitida', 'receta:' . $recetaId);
        return $this->receta($r, $recetaId);
    }

    public function recetas(Request $r)
    {
        if ($err = $this->guard($tid)) return $err;
        $user = $r->user();
        $q = DB::table('hc_recetas as x')
            ->leftJoin('customers as cu', 'cu.id', '=', 'x.customer_id')
            ->where('x.company_id', $tid);
        // Filtros: estado, rango de fechas, doctor (admin/cajería) y búsqueda
        // por código, paciente, documento o doctor. Paginado en el servidor.
        if (in_array($r->query('estado'), ['emitida', 'dispensada', 'anulada'], true)) $q->where('x.estado', $r->query('estado'));
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $r->query('desde'))) $q->where('x.created_at', '>=', $r->query('desde') . ' 00:00:00');
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $r->query('hasta'))) $q->where('x.created_at', '<=', $r->query('hasta') . ' 23:59:59');
        if ($r->filled('q')) {
            $term = '%' . strtolower(trim((string) $r->query('q'))) . '%';
            $q->where(function ($w) use ($term) {
                $w->whereRaw('lower(x.codigo) like ?', [$term])
                  ->orWhereRaw("lower(coalesce(cu.customer_name, '')) like ?", [$term])
                  ->orWhereRaw("lower(coalesce(cu.customer_document, '')) like ?", [$term])
                  ->orWhereRaw("lower(coalesce(x.doctor_nombre, '')) like ?", [$term]);
            });
        }
        // El doctor ve las suyas (rol `dr`; antes se comparaba con «doctor» y
        // veía las de todos); admin y cajería (para cobrar) ven todas y pueden
        // filtrar por doctor.
        if (strtolower((string) ($user->role ?? '')) === 'dr') $q->where('x.doctor_user_id', $user->id);
        elseif ((int) $r->query('doctor_user_id', 0)) $q->where('x.doctor_user_id', (int) $r->query('doctor_user_id'));
        $total = (clone $q)->count();
        $perPage = max(5, min(100, (int) $r->query('per_page', 20)));
        $pages = max(1, (int) ceil($total / $perPage));
        $page = max(1, min($pages, (int) $r->query('page', 1)));
        $rows = $q->orderByDesc('x.id')->forPage($page, $perPage)
            ->get(['x.id', 'x.codigo', 'x.estado', 'x.created_at', 'x.doctor_nombre',
                   'x.cmp', 'x.sale_id', 'cu.customer_name as paciente', 'cu.customer_document as paciente_doc', 'x.customer_id']);
        $totales = DB::table('hc_receta_items')
            ->whereIn('receta_id', $rows->pluck('id')->all() ?: [0])
            ->groupBy('receta_id')
            ->select('receta_id', DB::raw('SUM(cantidad * precio) AS total'), DB::raw('COUNT(*) AS items'))
            ->get()->keyBy('receta_id');
        $rows = $rows->map(function ($x) use ($totales) {
            $t = $totales->get($x->id);
            $x->total = round((float) ($t->total ?? 0), 2);
            $x->items = (int) ($t->items ?? 0);
            return $x;
        });
        return response()->json(['items' => $rows, 'total' => $total, 'page' => $page, 'per_page' => $perPage, 'pages' => $pages]);
    }

    public function receta(Request $r, $id)
    {
        if ($err = $this->guard($tid)) return $err;
        $x = DB::table('hc_recetas as x')
            ->leftJoin('customers as cu', 'cu.id', '=', 'x.customer_id')
            ->where('x.company_id', $tid)->where('x.id', (int) $id)
            ->first(['x.*', 'cu.customer_name as paciente', 'cu.customer_document as paciente_doc']);
        if (! $x) return response()->json(['message' => 'Receta no encontrada.'], 404);
        $items = DB::table('hc_receta_items')->where('receta_id', $x->id)->orderBy('id')->get();
        // Diagnóstico de la consulta (solo informativo en la impresión).
        $cie10 = null;
        if ($x->consulta_id) {
            $cie10 = optional(DB::table('hc_consultas')->where('id', $x->consulta_id)->first(['cie10', 'soap_a']));
        }
        $link = null;
        $vitrina = app(VitrinaController::class);
        $base = $vitrina->baseApi($tid);
        if ($base !== '') $link = $base . '/public/hc/receta/' . $x->id . '/' . self::firmaPublica((int) $x->id);
        return response()->json([
            'receta' => $x, 'items' => $items, 'dx' => $cie10,
            'link_publico' => $link,
            'qr_b64' => $link ? $vitrina->qrB64($link) : null,
        ]);
    }

    /** Lo que el POS necesita para precargar el carrito — SIN nota clínica. */
    public function paraPos(Request $r, $id)
    {
        if ($err = $this->guard($tid)) return $err;
        $x = DB::table('hc_recetas as x')
            ->leftJoin('customers as cu', 'cu.id', '=', 'x.customer_id')
            ->where('x.company_id', $tid)->where('x.id', (int) $id)
            ->first(['x.id', 'x.codigo', 'x.estado', 'x.doctor_nombre', 'x.cmp',
                     'x.customer_id', 'cu.customer_name as paciente']);
        if (! $x) return response()->json(['message' => 'Receta no encontrada.'], 404);
        if ($x->estado !== 'emitida') {
            return response()->json(['message' => "La receta {$x->codigo} ya está {$x->estado}."], 422);
        }
        $items = DB::table('hc_receta_items')->where('receta_id', $x->id)->orderBy('id')
            ->get(['product_id', 'nombre', 'dosis', 'cantidad', 'precio']);
        // La consulta cobrable (producto is_service de la cita) acompaña a la
        // receta para que el POS la cargue como línea de servicio.
        $servicio = null;
        $receta = DB::table('hc_recetas')->where('id', $x->id)->first(['consulta_id']);
        if ($receta && $receta->consulta_id) {
            $c = DB::table('hc_consultas')->where('id', $receta->consulta_id)->first(['cita_id']);
            if ($c && $c->cita_id) {
                $cita = DB::table('agenda_citas')->where('id', $c->cita_id)->first(['service_id', 'servicio_nombre', 'precio']);
                if ($cita && $cita->service_id) {
                    $servicio = ['product_id' => (int) $cita->service_id,
                                 'nombre' => $cita->servicio_nombre, 'precio' => (float) $cita->precio];
                }
            }
        }
        return response()->json(['receta' => $x, 'items' => $items, 'servicio' => $servicio]);
    }

    public function anularReceta(Request $r, $id)
    {
        if ($err = $this->guard($tid)) return $err;
        $x = DB::table('hc_recetas')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $x) return response()->json(['message' => 'Receta no encontrada.'], 404);
        $user = $r->user();
        if ((int) $x->doctor_user_id !== (int) $user->id && ! $this->esAdmin($user)) {
            return response()->json(['message' => 'Solo el doctor que la emitió (o un administrador) puede anularla.'], 403);
        }
        if ($x->estado === 'dispensada') {
            return response()->json(['message' => 'La receta ya fue dispensada: anula primero la venta.'], 422);
        }
        DB::table('hc_recetas')->where('id', $x->id)->update(['estado' => 'anulada', 'updated_at' => now()]);
        Permisos::registrar($user, 'hc:anular_receta', 'permitida', 'receta:' . $x->id);
        return response()->json(['ok' => true]);
    }

    /* ─── Tareas del paciente (las deja la doctora) ─────────────────────── */

    private function historiaDesdeRequest(Request $r, int $tid): ?object
    {
        if ($cid = (int) $r->input('consulta_id', 0)) {
            $c = DB::table('hc_consultas')->where('company_id', $tid)->where('id', $cid)->first();
            return $c ? DB::table('hc_historias')->where('id', $c->historia_id)->first() : null;
        }
        if ($cu = (int) $r->input('customer_id', 0)) return $this->historiaDe($tid, $cu);
        return null;
    }

    public function crearTarea(Request $r)
    {
        if ($err = $this->guard($tid)) return $err;
        $desc = mb_substr(trim((string) $r->input('descripcion', '')), 0, 300);
        if ($desc === '') return response()->json(['message' => 'Escribe la tarea (ej: sacarse hemograma).'], 422);
        $h = $this->historiaDesdeRequest($r, $tid);
        if (! $h) return response()->json(['message' => 'Falta el paciente (customer_id o consulta_id).'], 422);
        $id = DB::table('hc_tareas')->insertGetId([
            'company_id' => $tid, 'historia_id' => $h->id,
            'consulta_id' => (int) $r->input('consulta_id', 0) ?: null,
            'descripcion' => $desc, 'estado' => 'pendiente',
            'creada_por' => $r->user()->id ?? null,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        return response()->json(['ok' => true, 'id' => $id]);
    }

    public function estadoTarea(Request $r, $id)
    {
        if ($err = $this->guard($tid)) return $err;
        $t = DB::table('hc_tareas')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $t) return response()->json(['message' => 'Tarea no encontrada.'], 404);
        $cumplida = $r->boolean('cumplida');
        DB::table('hc_tareas')->where('id', $t->id)->update([
            'estado' => $cumplida ? 'cumplida' : 'pendiente',
            'cumplida_at' => $cumplida ? now() : null,
            'updated_at' => now(),
        ]);
        return response()->json(['ok' => true]);
    }

    /* ─── Adjuntos clínicos (resultados de exámenes, placas…) ───────────── */

    public function subirAdjunto(Request $r)
    {
        if ($err = $this->guard($tid)) return $err;
        $r->validate(['file' => 'required|file|max:10240|mimes:pdf,jpg,jpeg,png,webp,heic,heif']);
        $h = $this->historiaDesdeRequest($r, $tid);
        if (! $h) return response()->json(['message' => 'Falta el paciente (customer_id o consulta_id).'], 422);

        $file = $r->file('file');
        $path = 'hc/' . $tid . '/' . $h->id . '/' . date('YmdHis') . '-'
              . preg_replace('/[^A-Za-z0-9._-]/', '_', $file->getClientOriginalName());
        // Privado SIEMPRE: es data clínica; se sirve solo por el endpoint
        // autenticado de descarga (mismo par s3→local del resto del sistema).
        $disk = 's3';
        try { Storage::disk('s3')->put($path, file_get_contents($file->getRealPath())); }
        catch (\Throwable $e) { $disk = 'local'; Storage::disk('local')->put($path, file_get_contents($file->getRealPath())); }

        $tareaId = (int) $r->input('tarea_id', 0) ?: null;
        $id = DB::table('hc_adjuntos')->insertGetId([
            'company_id' => $tid, 'historia_id' => $h->id,
            'consulta_id' => (int) $r->input('consulta_id', 0) ?: null,
            'tarea_id' => $tareaId,
            'disk' => $disk, 'path' => $path,
            'nombre' => mb_substr($file->getClientOriginalName(), 0, 200),
            'mime' => $file->getMimeType(), 'tamano' => $file->getSize(),
            'subido_por' => $r->user()->id ?? null,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        // Subir el resultado de una tarea la marca cumplida sola.
        if ($tareaId) {
            DB::table('hc_tareas')->where('company_id', $tid)->where('id', $tareaId)
                ->update(['estado' => 'cumplida', 'cumplida_at' => now(), 'updated_at' => now()]);
        }
        return response()->json(['ok' => true, 'id' => $id]);
    }

    public function descargarAdjunto(Request $r, $id)
    {
        if ($err = $this->guard($tid)) return $err;
        $a = DB::table('hc_adjuntos')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $a) return response()->json(['message' => 'Adjunto no encontrado.'], 404);
        try {
            $contenido = Storage::disk($a->disk)->get($a->path);
        } catch (\Throwable $e) {
            return response()->json(['message' => 'El archivo no está disponible en el almacenamiento.'], 410);
        }
        return response($contenido, 200, [
            'Content-Type' => $a->mime ?: 'application/octet-stream',
            'Content-Disposition' => 'inline; filename="' . addslashes($a->nombre) . '"',
        ]);
    }

    /* ─── Reporte del consultorio (admin ve todo; la doctora, lo suyo) ──── */

    public function reporte(Request $r)
    {
        if ($err = $this->guard($tid)) return $err;
        $user = $r->user();
        $desde = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $r->query('desde')) ? $r->query('desde') : now()->startOfMonth()->toDateString();
        $hasta = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $r->query('hasta')) ? $r->query('hasta') : now()->toDateString();
        $hastaFin = $hasta . ' 23:59:59';
        // La doctora ve SU producción; admin (y quien tenga hc:leer con
        // alcance all) ve el consultorio completo.
        $soloMias = strtolower((string) ($user->role ?? '')) === 'dr';
        $uid = (int) $user->id;
        // Filtros del administrador: un doctor concreto y un estado de cita.
        // El doctor ve siempre lo suyo (el filtro de doctor se ignora).
        $doctorFiltro = $soloMias ? $uid : ((int) $r->query('doctor_user_id', 0) ?: null);
        $estadoFiltro = (string) $r->query('estado', '');
        if (! in_array($estadoFiltro, AgendaCitaController::ESTADOS, true)) $estadoFiltro = '';

        $qC = DB::table('hc_consultas')->where('company_id', $tid)
            ->whereBetween('created_at', [$desde, $hastaFin])
            ->when($doctorFiltro, fn ($q) => $q->where('doctor_user_id', $doctorFiltro));
        $consultas = (clone $qC)->count();
        $cerradas = (clone $qC)->where('estado', 'cerrada')->count();
        $pacientes = (clone $qC)->distinct('historia_id')->count('historia_id');

        $qR = DB::table('hc_recetas')->where('company_id', $tid)
            ->whereBetween('created_at', [$desde, $hastaFin])
            ->when($doctorFiltro, fn ($q) => $q->where('doctor_user_id', $doctorFiltro));
        $recetas = (clone $qR)->count();
        $dispensadas = (clone $qR)->where('estado', 'dispensada')->count();

        // Ingresos: las ventas que dispensaron recetas del período/doctor.
        $ingresos = 0.0;
        if (Schema::hasColumn('sales', 'hc_receta_id')) {
            $ingresos = (float) DB::table('sales as s')
                ->join('hc_recetas as x', 'x.id', '=', 's.hc_receta_id')
                ->where('x.company_id', $tid)
                ->whereBetween('s.created_at', [$desde, $hastaFin])
                ->when($doctorFiltro, fn ($q) => $q->where('x.doctor_user_id', $doctorFiltro))
                ->where('s.status', '!=', 'anulado')
                ->sum('s.total');
        }

        $tareas = ['pendientes' => 0, 'cumplidas' => 0];
        if (Schema::hasTable('hc_tareas')) {
            $qT = DB::table('hc_tareas')->where('company_id', $tid)
                ->whereBetween('created_at', [$desde, $hastaFin])
                ->when($soloMias, fn ($q) => $q->where('creada_por', $uid));
            $tareas['pendientes'] = (clone $qT)->where('estado', 'pendiente')->count();
            $tareas['cumplidas'] = (clone $qT)->where('estado', 'cumplida')->count();
        }

        // Serie diaria para el gráfico de líneas (consultas y recetas).
        $porDia = [];
        foreach ((clone $qC)->selectRaw('DATE(created_at) AS d, COUNT(*) AS n')->groupBy('d')->get() as $row) {
            $porDia[$row->d]['consultas'] = (int) $row->n;
        }
        foreach ((clone $qR)->selectRaw('DATE(created_at) AS d, COUNT(*) AS n')->groupBy('d')->get() as $row) {
            $porDia[$row->d]['recetas'] = (int) $row->n;
        }
        // Citas agendadas y atendidas por día (agenda integrada), con los
        // filtros de doctor y estado. La serie cubre TODOS los días del rango
        // (los vacíos en cero) para que las columnas del gráfico sean continuas.
        $citasDia = [];
        $tieneCitas = Schema::hasTable('agenda_citas') && Schema::hasColumn('agenda_citas', 'doctor_user_id');
        if ($tieneCitas) {
            $qCD = DB::table('agenda_citas')->where('company_id', $tid)
                ->whereBetween('fecha', [$desde, $hasta])->whereNotNull('doctor_user_id')
                ->when($doctorFiltro, fn ($q) => $q->where('doctor_user_id', $doctorFiltro))
                ->when($estadoFiltro !== '', fn ($q) => $q->where('estado', $estadoFiltro));
            foreach ($qCD->selectRaw("fecha AS d, COUNT(*) AS n, SUM(CASE WHEN estado='atendida' THEN 1 ELSE 0 END) AS a, SUM(CASE WHEN estado='no_vino' THEN 1 ELSE 0 END) AS nv, SUM(CASE WHEN estado='cancelada' THEN 1 ELSE 0 END) AS ca")->groupBy('d')->get() as $row) {
                $citasDia[(string) $row->d] = ['citas' => (int) $row->n, 'atendidas' => (int) $row->a, 'no_vino' => (int) $row->nv, 'canceladas' => (int) $row->ca];
            }
        }
        $serie = [];
        $cursor = \Carbon\Carbon::parse($desde);
        $fin = \Carbon\Carbon::parse($hasta);
        $guard = 0;
        while ($cursor->lte($fin) && $guard++ < 400) {
            $d = $cursor->toDateString();
            $v = $porDia[$d] ?? [];
            $c = $citasDia[$d] ?? [];
            $serie[] = [
                'fecha' => $d, 'consultas' => $v['consultas'] ?? 0, 'recetas' => $v['recetas'] ?? 0,
                'citas' => $c['citas'] ?? 0, 'atendidas' => $c['atendidas'] ?? 0, 'no_vino' => $c['no_vino'] ?? 0, 'canceladas' => $c['canceladas'] ?? 0,
            ];
            $cursor->addDay();
        }

        // Top diagnósticos del período.
        $topDx = (clone $qC)->whereNotNull('cie10')->where('cie10', '!=', '')
            ->selectRaw('cie10, COUNT(*) AS n')->groupBy('cie10')->orderByDesc('n')->limit(8)->get();

        // Desglose por doctor: solo para quien ve TODO el consultorio. Parte de
        // los doctores registrados (hc_medicos) para que un doctor sin consultas
        // en el rango también aparezca en el comparativo, con ceros.
        $porDoctor = [];
        if (! $soloMias) {
            $citasPorDoctor = [];
            if ($tieneCitas) {
                foreach (DB::table('agenda_citas')->where('company_id', $tid)
                    ->whereBetween('fecha', [$desde, $hasta])->whereNotNull('doctor_user_id')
                    ->when($estadoFiltro !== '', fn ($q) => $q->where('estado', $estadoFiltro))
                    ->selectRaw("doctor_user_id, COUNT(*) AS n, SUM(CASE WHEN estado='atendida' THEN 1 ELSE 0 END) AS a, SUM(CASE WHEN estado='no_vino' THEN 1 ELSE 0 END) AS nv")
                    ->groupBy('doctor_user_id')->get() as $row) {
                    $citasPorDoctor[(int) $row->doctor_user_id] = ['citas' => (int) $row->n, 'atendidas' => (int) $row->a, 'no_vino' => (int) $row->nv];
                }
            }
            $consultasPorDoctor = DB::table('hc_consultas')->where('company_id', $tid)->whereBetween('created_at', [$desde, $hastaFin])
                ->selectRaw("doctor_user_id, COUNT(*) AS n, SUM(CASE WHEN estado='cerrada' THEN 1 ELSE 0 END) AS cerradas")
                ->groupBy('doctor_user_id')->get()->keyBy('doctor_user_id');
            $medicos = DB::table('hc_medicos as m')->join('users as u', 'u.id', '=', 'm.user_id')
                ->where('m.company_id', $tid)->where('m.activo', true)
                ->when($doctorFiltro, fn ($q) => $q->where('m.user_id', $doctorFiltro))
                ->get(['m.user_id as doctor_user_id', 'u.name as doctor']);
            // Doctores con consultas pero sin ficha hc_medicos (histórico): también entran.
            $idsExtra = $consultasPorDoctor->keys()->diff($medicos->pluck('doctor_user_id'))->filter()->values()->all();
            if ($idsExtra && ! $doctorFiltro) {
                foreach (DB::table('users')->whereIn('id', $idsExtra)->get(['id', 'name']) as $u) {
                    $medicos->push((object) ['doctor_user_id' => $u->id, 'doctor' => $u->name]);
                }
            }
            $porDoctor = $medicos
                ->map(function ($d) use ($consultasPorDoctor, $citasPorDoctor) {
                    $cx = $consultasPorDoctor->get($d->doctor_user_id);
                    $d->consultas = (int) ($cx->n ?? 0);
                    $d->cerradas = (int) ($cx->cerradas ?? 0);
                    $d->citas = $citasPorDoctor[(int) $d->doctor_user_id]['citas'] ?? 0;
                    $d->atendidas = $citasPorDoctor[(int) $d->doctor_user_id]['atendidas'] ?? 0;
                    $d->no_vino = $citasPorDoctor[(int) $d->doctor_user_id]['no_vino'] ?? 0;
                    return $d;
                })
                ->sortByDesc('consultas')->values()
                ->map(function ($d) use ($tid, $desde, $hastaFin) {
                    $qDr = DB::table('hc_recetas')->where('company_id', $tid)
                        ->where('doctor_user_id', $d->doctor_user_id)
                        ->whereBetween('created_at', [$desde, $hastaFin]);
                    $d->recetas = (clone $qDr)->count();
                    $d->dispensadas = (clone $qDr)->where('estado', 'dispensada')->count();
                    $d->ingresos = Schema::hasColumn('sales', 'hc_receta_id')
                        ? (float) DB::table('sales as s')->join('hc_recetas as x', 'x.id', '=', 's.hc_receta_id')
                            ->where('x.company_id', $tid)->where('x.doctor_user_id', $d->doctor_user_id)
                            ->whereBetween('s.created_at', [$desde, $hastaFin])
                            ->where('s.status', '!=', 'anulado')->sum('s.total')
                        : 0.0;
                    return $d;
                });
        }

        // ── Integración con la BOTICA ────────────────────────────────────
        // Top de medicamentos recetados del período, cruzado con el stock
        // ACTUAL del POS (misma regla de lotes): si lo más recetado está por
        // quebrar, el reporte lo grita antes de que falte en mostrador.
        $lotsCol = null;
        if (Schema::hasTable('product_lots')) {
            $lotsCol = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available'
                     : (Schema::hasColumn('product_lots', 'stock') ? 'stock'
                        : (Schema::hasColumn('product_lots', 'qty') ? 'qty' : null));
        }
        $topMed = DB::table('hc_receta_items as i')
            ->join('hc_recetas as x', 'x.id', '=', 'i.receta_id')
            ->where('x.company_id', $tid)->whereBetween('x.created_at', [$desde, $hastaFin])
            ->when($doctorFiltro, fn ($q) => $q->where('x.doctor_user_id', $doctorFiltro))
            ->selectRaw('i.product_id, MAX(i.nombre) AS nombre, COUNT(DISTINCT x.id) AS recetas, SUM(i.cantidad) AS unidades')
            ->groupBy('i.product_id')->orderByDesc(DB::raw('SUM(i.cantidad)'))->limit(10)->get();
        $stocks = [];
        $ids = $topMed->pluck('product_id')->filter()->all();
        if ($ids && $lotsCol) {
            foreach (DB::table('product_lots')
                ->whereIn('product_id', $ids)
                ->whereRaw("(quality_status IS NULL OR quality_status = 'aprobado')")
                ->selectRaw("product_id, COALESCE(SUM({$lotsCol}), 0) AS s")->groupBy('product_id')->get() as $row) {
                $stocks[$row->product_id] = round((float) $row->s, 2);
            }
        }
        $topMed = $topMed->map(function ($m) use ($stocks) {
            $m->stock_actual = $m->product_id ? ($stocks[$m->product_id] ?? 0) : null;
            // Por quebrar: el stock actual no cubre lo recetado en un período igual.
            $m->por_quebrar = $m->product_id !== null && $m->stock_actual !== null && $m->stock_actual < (float) $m->unidades;
            return $m;
        });
        $sinStock = $topMed->filter(fn ($m) => $m->product_id === null || ($m->stock_actual ?? 0) <= 0)->values();

        // Conversión receta → venta (fuga del consultorio a la botica).
        $anuladas = (clone $qR)->where('estado', 'anulada')->count();
        $pendientes = max(0, $recetas - $dispensadas - $anuladas);
        $horasProm = null;
        if (Schema::hasColumn('sales', 'hc_receta_id')) {
            $horasProm = DB::table('hc_recetas as x')->join('sales as s', 's.hc_receta_id', '=', 'x.id')
                ->where('x.company_id', $tid)->whereBetween('x.created_at', [$desde, $hastaFin])
                ->when($doctorFiltro, fn ($q) => $q->where('x.doctor_user_id', $doctorFiltro))
                ->selectRaw('AVG(EXTRACT(EPOCH FROM (s.created_at - x.created_at)) / 3600) AS h')->value('h');
            $horasProm = $horasProm !== null ? round((float) $horasProm, 1) : null;
        }

        // Venta ADICIONAL: lo que la venta que dispensó la receta llevó de
        // MÁS (el consultorio jala venta extra al mostrador).
        $ventaAdicional = 0.0;
        if (Schema::hasColumn('sales', 'hc_receta_id')) {
            $totRecetas = (float) DB::table('hc_receta_items as i')
                ->join('hc_recetas as x', 'x.id', '=', 'i.receta_id')
                ->join('sales as s', 's.hc_receta_id', '=', 'x.id')
                ->where('x.company_id', $tid)->whereBetween('s.created_at', [$desde, $hastaFin])
                ->when($doctorFiltro, fn ($q) => $q->where('x.doctor_user_id', $doctorFiltro))
                ->selectRaw('SUM(i.cantidad * i.precio) AS t')->value('t');
            $ventaAdicional = max(0, round($ingresos - $totRecetas, 2));
        }

        // Asistencia a citas médicas del período (agenda integrada).
        $citasStats = null;
        if (Schema::hasTable('agenda_citas') && Schema::hasColumn('agenda_citas', 'doctor_user_id')) {
            $qCitas = DB::table('agenda_citas')->where('company_id', $tid)
                ->whereBetween('fecha', [$desde, $hasta])->whereNotNull('doctor_user_id')
                ->when($doctorFiltro, fn ($q) => $q->where('doctor_user_id', $doctorFiltro))
                ->when($estadoFiltro !== '', fn ($q) => $q->where('estado', $estadoFiltro));
            $tot = (clone $qCitas)->count();
            $citasStats = [
                'total' => $tot,
                'atendidas' => (clone $qCitas)->where('estado', 'atendida')->count(),
                'no_vino' => (clone $qCitas)->where('estado', 'no_vino')->count(),
                'canceladas' => (clone $qCitas)->where('estado', 'cancelada')->count(),
            ];
        }

        return response()->json([
            'desde' => $desde, 'hasta' => $hasta, 'solo_mias' => $soloMias,
            'filtros' => ['doctor_user_id' => $doctorFiltro, 'estado' => $estadoFiltro],
            'farmacia' => ['top_medicamentos' => $topMed, 'sin_stock' => $sinStock],
            'conversion' => ['emitidas' => $recetas, 'dispensadas' => $dispensadas, 'anuladas' => $anuladas,
                             'pendientes' => $pendientes,
                             'tasa' => $recetas ? round($dispensadas * 100 / $recetas) : null,
                             'horas_promedio' => $horasProm],
            'venta_adicional' => $ventaAdicional,
            'citas' => $citasStats,
            'kpis' => [
                'consultas' => $consultas, 'cerradas' => $cerradas, 'pacientes' => $pacientes,
                'recetas' => $recetas, 'dispensadas' => $dispensadas, 'ingresos' => round($ingresos, 2),
                'tareas_pendientes' => $tareas['pendientes'], 'tareas_cumplidas' => $tareas['cumplidas'],
            ],
            'serie' => $serie, 'top_dx' => $topDx, 'por_doctor' => $porDoctor,
        ]);
    }

    /* ─── Avisos WhatsApp al paciente ───────────────────────────────────── */

    private function telefonoDe(int $tid, ?int $customerId, ?int $citaId = null): string
    {
        $n = '';
        if ($customerId) {
            $n = preg_replace('/\D/', '', (string) DB::table('customers')
                ->where('company_id', $tid)->where('id', $customerId)->value('phone'));
        }
        if ($n === '' && $citaId) {
            $n = preg_replace('/\D/', '', (string) DB::table('agenda_citas')
                ->where('company_id', $tid)->where('id', $citaId)->value('numero'));
        }
        if (strlen($n) === 9) $n = '51' . $n;
        return strlen($n) >= 11 ? $n : '';
    }

    private function marcaDe(int $tid): string
    {
        $e = DB::table('companies')->where('id', $tid)->first(['nombre_comercial', 'razon_social']);
        return $e->nombre_comercial ?? $e->razon_social ?? 'la botica';
    }

    /** «Tu receta está lista para recoger en la botica» + link de verificación. */
    public function avisarReceta(Request $r, $id)
    {
        if ($err = $this->guard($tid)) return $err;
        $x = DB::table('hc_recetas')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $x) return response()->json(['message' => 'Receta no encontrada.'], 404);
        $citaId = null;
        if ($x->consulta_id) $citaId = DB::table('hc_consultas')->where('id', $x->consulta_id)->value('cita_id');
        $n = $this->telefonoDe($tid, $x->customer_id ? (int) $x->customer_id : null, $citaId ? (int) $citaId : null);
        if ($n === '') return response()->json(['message' => 'El paciente no tiene WhatsApp registrado (teléfono del cliente o de la cita).'], 422);

        $total = (float) DB::table('hc_receta_items')->where('receta_id', $x->id)
            ->selectRaw('SUM(cantidad * precio) AS t')->value('t');
        $link = null;
        $base = app(VitrinaController::class)->baseApi($tid);
        if ($base !== '') $link = $base . '/public/hc/receta/' . $x->id . '/' . self::firmaPublica((int) $x->id);

        $texto = "💊 Hola. Tu receta *{$x->codigo}* del Dr(a). {$x->doctor_nombre} (CMP {$x->cmp}) ya está lista en *" . $this->marcaDe($tid) . '*.'
               . ($total > 0 ? "\nTus medicamentos suman *S/ " . number_format($total, 2) . '*.' : '')
               . ($link ? "\nVerifícala aquí: {$link}" : '')
               . "\nPásala a recoger cuando gustes 🙌";
        Cola::encolar($tid, 'hc', $n, $texto, 'hc-rx:' . $x->id . ':' . md5($texto), 12);
        return response()->json(['ok' => true, 'numero' => $n]);
    }

    /** Recordatorio de tareas pendientes («tráenos tu hemograma…»). */
    public function recordarTareas(Request $r, $customerId)
    {
        if ($err = $this->guard($tid)) return $err;
        $h = DB::table('hc_historias')->where('company_id', $tid)->where('customer_id', (int) $customerId)->first();
        if (! $h) return response()->json(['message' => 'Historia no encontrada.'], 404);
        $pendientes = DB::table('hc_tareas')->where('company_id', $tid)->where('historia_id', $h->id)
            ->where('estado', 'pendiente')->orderBy('id')->pluck('descripcion');
        if ($pendientes->isEmpty()) return response()->json(['message' => 'No hay tareas pendientes que recordar.'], 422);
        $n = $this->telefonoDe($tid, (int) $customerId);
        if ($n === '') return response()->json(['message' => 'El paciente no tiene WhatsApp registrado.'], 422);

        $lista = $pendientes->map(fn ($d) => '• ' . $d)->implode("\n");
        $texto = '🩺 Hola. Tu doctor(a) en *' . $this->marcaDe($tid) . "* te recuerda lo pendiente para tu próxima consulta:\n{$lista}\nCuando lo tengas, tráelo o envíanoslo por aquí 🙏";
        Cola::encolar($tid, 'hc', $n, $texto, 'hc-tareas:' . $h->id . ':' . md5($texto), 12);
        return response()->json(['ok' => true, 'numero' => $n, 'tareas' => $pendientes->count()]);
    }

    /* ─── Verificación pública (QR de la receta) ────────────────────────── */

    public function publicoReceta(Request $r, $id, $firma)
    {
        $x = DB::table('hc_recetas')->where('id', (int) $id)->first();
        if (! $x || ! hash_equals(self::firmaPublica((int) $id), (string) $firma)) {
            return response('Receta no encontrada.', 404);
        }
        $empresa = DB::table('companies')->where('id', $x->company_id)->first();
        $items = DB::table('hc_receta_items')->where('receta_id', $x->id)->orderBy('id')->get();
        return response()->view('hc_receta_publica', [
            'receta' => $x, 'items' => $items,
            'marca' => $empresa->nombre_comercial ?? $empresa->razon_social ?? 'Botica',
        ]);
    }
}
