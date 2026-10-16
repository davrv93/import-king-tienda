<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Avisos\Cola;
use App\Support\ProductoVigente;
use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Agenda de servicios: citas de inyectables, presión, glucosa… con
 * recordatorio automático por WhatsApp y recurrencia para crónicos.
 *
 * El servicio es un producto is_service del catálogo (no hay catálogo
 * duplicado). Los recordatorios los manda el comando agenda:recordatorios;
 * aquí solo se agenda, se reprograma y se cierra.
 */
class AgendaCitaController extends Controller
{
    public const ESTADOS = ['pendiente', 'recordada', 'confirmada', 'atendida', 'no_vino', 'cancelada'];

    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    private function hay(): bool
    {
        return Schema::hasTable('agenda_citas');
    }

    /** GET /botica/agenda?desde=YYYY-MM-DD&hasta=YYYY-MM-DD */
    public function index(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! $this->hay()) return response()->json(['items' => [], 'sin_tabla' => true]);

        $desde = (string) $request->query('desde', now()->toDateString());
        $hasta = (string) $request->query('hasta', $desde);
        // Agenda incrustada en «Mi día» del doctor: solo sus citas.
        $doctorId = (int) $request->query('doctor_user_id', 0);

        $rows = DB::table('agenda_citas')->where('company_id', $tid)
            ->whereBetween('fecha', [$desde, $hasta])
            ->when($doctorId && Schema::hasColumn('agenda_citas', 'doctor_user_id'), fn ($q) => $q->where('doctor_user_id', $doctorId))
            ->orderBy('fecha')->orderBy('hora')
            ->get();
        $nombres = $this->nombresDoctores($rows);
        $items = $rows->map(fn ($c) => $this->fila($c, $nombres))->all();

        // Los «no vino» de días pasados sin resolver acompañan a la vista Día:
        // son la cola de reagendar que no debe perderse de vista.
        $colgados = [];
        if ($desde === $hasta) {
            $colgadosRows = DB::table('agenda_citas')->where('company_id', $tid)
                ->where('estado', 'no_vino')->where('fecha', '<', $desde)
                ->when($doctorId && Schema::hasColumn('agenda_citas', 'doctor_user_id'), fn ($q) => $q->where('doctor_user_id', $doctorId))
                ->orderByDesc('fecha')->limit(5)
                ->get();
            $colgados = $colgadosRows->map(fn ($c) => $this->fila($c, $this->nombresDoctores($colgadosRows)))->all();
        }

        return response()->json(['items' => $items, 'colgados' => $colgados]);
    }

    /**
     * GET /botica/agenda/ocupadas?doctor_user_id=&fecha=YYYY-MM-DD[&excluir=id]
     * Horas ya tomadas por ese doctor ese día (para que el formulario avise
     * antes de guardar). Sin doctor no hay tope: los servicios de mostrador
     * pueden solaparse.
     */
    public function ocupadas(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['items' => []]);
        $doctorId = (int) $request->query('doctor_user_id', 0);
        $fecha = (string) $request->query('fecha', '');
        if (! $doctorId || ! preg_match('/^\d{4}-\d{2}-\d{2}$/', $fecha) || ! Schema::hasColumn('agenda_citas', 'doctor_user_id')) {
            return response()->json(['items' => []]);
        }
        $excluir = (int) $request->query('excluir', 0);
        $items = DB::table('agenda_citas')->where('company_id', $tid)
            ->where('doctor_user_id', $doctorId)->where('fecha', $fecha)
            ->whereNotIn('estado', ['cancelada', 'no_vino'])
            ->when($excluir, fn ($q) => $q->where('id', '!=', $excluir))
            ->orderBy('hora')
            ->get(['id', 'hora', 'cliente_nombre', 'estado'])
            ->map(fn ($c) => ['id' => (int) $c->id, 'hora' => $c->hora, 'cliente_nombre' => $c->cliente_nombre, 'estado' => $c->estado])->all();
        return response()->json(['items' => $items]);
    }

    /**
     * Regla transversal: un doctor no puede tener dos citas activas a la misma
     * hora del mismo día (cancelada y no_vino liberan la hora). Sin doctor la
     * cita es de mostrador y no compite. Devuelve la cita que choca o null.
     */
    public static function choqueDoctor(int $tid, ?int $doctorId, string $fecha, string $hora, ?int $excluirId = null): ?object
    {
        if (! $doctorId || ! Schema::hasColumn('agenda_citas', 'doctor_user_id')) return null;
        return DB::table('agenda_citas')->where('company_id', $tid)
            ->where('doctor_user_id', $doctorId)->where('fecha', $fecha)->where('hora', $hora)
            ->whereNotIn('estado', ['cancelada', 'no_vino'])
            ->when($excluirId, fn ($q) => $q->where('id', '!=', $excluirId))
            ->first(['id', 'cliente_nombre', 'servicio_nombre', 'hora']);
    }

    /** Respuesta 422 estándar para el choque (misma redacción en toda la app). */
    public static function respuestaChoque(object $choque, string $fecha, string $hora)
    {
        return response()->json([
            'message' => "El doctor ya tiene una cita a las {$hora} el " . self::fechaHumanaEstatica($fecha) . " ({$choque->cliente_nombre} · {$choque->servicio_nombre}). Elige otra hora.",
            'conflicto' => ['cita_id' => (int) $choque->id, 'hora' => $choque->hora, 'cliente_nombre' => $choque->cliente_nombre],
        ], 422);
    }

    /** GET /botica/agenda/servicios — el catálogo real (products.is_service). */
    public function servicios(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Schema::hasColumn('products', 'is_service')) return response()->json(['items' => []]);

        $items = DB::table('products')->where('company_id', $tid)->where('is_service', true)
            ->whereRaw(ProductoVigente::sql('products'))
            ->orderBy('name')->limit(100)
            ->get(['id', 'name', 'price'])
            ->map(fn ($p) => ['id' => (int) $p->id, 'nombre' => $p->name, 'precio' => (float) $p->price])->all();

        return response()->json(['items' => $items]);
    }

    /** POST /botica/agenda — crea (o edita con id) y confirma por WhatsApp. */
    public function guardar(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);

        $nombre = mb_substr(trim((string) $request->input('cliente_nombre')), 0, 120);
        if ($nombre === '') return response()->json(['message' => 'Escribe el nombre del cliente.'], 422);
        $fecha = (string) $request->input('fecha');
        if (! preg_match('/^\d{4}-\d{2}-\d{2}$/', $fecha)) return response()->json(['message' => 'Elige la fecha de la cita.'], 422);
        $hora = (string) $request->input('hora');
        if (! preg_match('/^\d{2}:\d{2}$/', $hora)) return response()->json(['message' => 'Elige la hora de la cita.'], 422);

        $numero = WhatsApp::normalizar((string) $request->input('numero', ''));

        $servicioNombre = mb_substr(trim((string) $request->input('servicio_nombre')), 0, 120);
        $serviceId = (int) $request->input('service_id', 0) ?: null;
        $precio = null;
        if ($serviceId) {
            $svc = DB::table('products')->where('company_id', $tid)->where('id', $serviceId)->first(['name', 'price']);
            if ($svc) { $servicioNombre = $svc->name; $precio = (float) $svc->price; }
        }
        if ($servicioNombre === '') return response()->json(['message' => 'Elige el servicio.'], 422);
        if ($request->filled('precio')) $precio = round((float) $request->input('precio'), 2);

        $datos = [
            'customer_id' => (int) $request->input('customer_id', 0) ?: null,
            'cliente_nombre' => $nombre, 'numero' => $numero,
            'service_id' => $serviceId, 'servicio_nombre' => $servicioNombre, 'precio' => $precio,
            'fecha' => $fecha, 'hora' => $hora,
            'recurrente_dias' => (int) $request->input('recurrente_dias', 0) ?: null,
            'nota' => mb_substr(trim((string) $request->input('nota', '')), 0, 300) ?: null,
            'updated_at' => now(),
        ];
        // Consulta médica (app historia-clinica): la cita conoce a su doctor.
        if (Schema::hasColumn('agenda_citas', 'doctor_user_id')) {
            $datos['doctor_user_id'] = (int) $request->input('doctor_user_id', 0) ?: null;
        }

        $id = (int) $request->input('id', 0);
        if ($choque = self::choqueDoctor($tid, $datos['doctor_user_id'] ?? null, $fecha, $hora, $id ?: null)) {
            return self::respuestaChoque($choque, $fecha, $hora);
        }
        if ($id) {
            $ok = DB::table('agenda_citas')->where('company_id', $tid)->where('id', $id)->update($datos);
            if (! $ok) return response()->json(['message' => 'Cita no encontrada.'], 404);
        } else {
            $id = DB::table('agenda_citas')->insertGetId($datos + [
                'company_id' => $tid, 'estado' => 'pendiente', 'created_at' => now(),
            ]);
            if ($numero) {
                $this->avisar($tid, $numero,
                    "🗓️ Hola, {$nombre}. Tu cita de *{$servicioNombre}* quedó agendada para el *" . $this->fechaHumana($fecha) . " a las {$hora}*"
                    . $this->enDonde($tid) . ".\nTe lo recordaré un día antes.");
            }
        }

        return response()->json(['ok' => true, 'id' => $id]);
    }

    /** POST /botica/agenda/{id}/estado — atendida (siembra la recurrencia) / no_vino / cancelada / confirmada. */
    public function estado(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $c = DB::table('agenda_citas')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $c) return response()->json(['message' => 'Cita no encontrada.'], 404);

        $estado = (string) $request->input('estado');
        if (! in_array($estado, ['atendida', 'no_vino', 'cancelada', 'confirmada'], true)) {
            return response()->json(['message' => 'Estado no soportado.'], 422);
        }

        DB::table('agenda_citas')->where('id', $c->id)->update(['estado' => $estado, 'updated_at' => now()]);

        $siguiente = null;
        if ($estado === 'atendida' && $c->recurrente_dias) {
            // El crónico nunca se pierde: cada atendida siembra la del próximo
            // ciclo, con los mismos datos y sus propios recordatorios.
            $fecha2 = date('Y-m-d', strtotime($c->fecha . " +{$c->recurrente_dias} days"));
            $sid = DB::table('agenda_citas')->insertGetId([
                'company_id' => $tid, 'customer_id' => $c->customer_id,
                'cliente_nombre' => $c->cliente_nombre, 'numero' => $c->numero,
                'service_id' => $c->service_id, 'servicio_nombre' => $c->servicio_nombre, 'precio' => $c->precio,
                'fecha' => $fecha2, 'hora' => $c->hora, 'estado' => 'pendiente',
                'recurrente_dias' => $c->recurrente_dias, 'nota' => $c->nota,
                'origen_cita_id' => $c->id, 'created_at' => now(), 'updated_at' => now(),
            ]);
            $siguiente = ['id' => $sid, 'fecha' => $fecha2, 'hora' => $c->hora];
            if ($c->numero) {
                $this->avisar($tid, $c->numero,
                    "¡Listo, {$c->cliente_nombre}! Tu próxima *{$c->servicio_nombre}* quedó agendada para el *" . $this->fechaHumana($fecha2) . " a las {$c->hora}*.\nTe lo recuerdo un día antes, como siempre. 🗓️");
            }
        }

        return response()->json(['ok' => true, 'estado' => $estado, 'siguiente' => $siguiente]);
    }

    /** POST /botica/agenda/{id}/reprogramar {fecha, hora} — avisa al cliente del cambio. */
    public function reprogramar(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $c = DB::table('agenda_citas')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $c) return response()->json(['message' => 'Cita no encontrada.'], 404);

        $fecha = (string) $request->input('fecha');
        $hora = (string) $request->input('hora');
        if (! preg_match('/^\d{4}-\d{2}-\d{2}$/', $fecha) || ! preg_match('/^\d{2}:\d{2}$/', $hora)) {
            return response()->json(['message' => 'Elige la nueva fecha y hora.'], 422);
        }
        $doctorCita = property_exists($c, 'doctor_user_id') && $c->doctor_user_id ? (int) $c->doctor_user_id : null;
        if ($choque = self::choqueDoctor($tid, $doctorCita, $fecha, $hora, (int) $c->id)) {
            return self::respuestaChoque($choque, $fecha, $hora);
        }

        DB::table('agenda_citas')->where('id', $c->id)->update([
            'fecha' => $fecha, 'hora' => $hora, 'estado' => 'pendiente',
            'recordatorio_enviado_at' => null, 'recordatorio2_enviado_at' => null,
            'updated_at' => now(),
        ]);
        if ($c->numero) {
            $this->avisar($tid, $c->numero,
                "🗓️ {$c->cliente_nombre}, tu cita de *{$c->servicio_nombre}* cambió al *" . $this->fechaHumana($fecha) . " a las {$hora}*. Te lo recordaré un día antes.");
        }
        return response()->json(['ok' => true]);
    }

    /** POST /botica/agenda/{id}/recordar — reenvía el recordatorio ahora mismo. */
    public function recordar(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $c = DB::table('agenda_citas')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $c) return response()->json(['message' => 'Cita no encontrada.'], 404);
        if (! $c->numero) return response()->json(['message' => 'Esta cita no tiene WhatsApp del cliente.'], 422);

        $this->avisar($tid, $c->numero, self::textoRecordatorio($c, $this->marca($tid)));
        DB::table('agenda_citas')->where('id', $c->id)->update([
            'estado' => $c->estado === 'pendiente' ? 'recordada' : $c->estado,
            'recordatorio_enviado_at' => now(), 'updated_at' => now(),
        ]);
        return response()->json(['ok' => true]);
    }

    /** POST /botica/agenda/{id}/eliminar — borra la cita (la UI confirma antes). */
    public function eliminar(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['message' => 'No disponible.'], 400);
        $ok = DB::table('agenda_citas')->where('company_id', $tid)->where('id', (int) $id)->delete();
        if (! $ok) return response()->json(['message' => 'Cita no encontrada.'], 404);
        return response()->json(['ok' => true]);
    }

    /**
     * GET /botica/agenda/reporte?desde&hasta[&doctor_user_id][&estado]
     * Reporte administrativo: cada cita con su doctor, día, hora, estado y lo
     * que el paciente compró ese día (ventas del mismo cliente en la fecha de
     * la cita, más la venta de la receta si la hubo). Resúmenes por doctor,
     * por día y por hora para los filtros de la pantalla.
     */
    public function reporte(Request $request)
    {
        \App\Support\Roles::requiereNegocio($request->user());
        $tid = $this->tenantId();
        if (! $tid || ! $this->hay()) return response()->json(['rows' => [], 'por_doctor' => [], 'por_dia' => [], 'por_hora' => [], 'totales' => []]);

        $desde = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $request->query('desde')) ? $request->query('desde') : now()->startOfMonth()->toDateString();
        $hasta = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $request->query('hasta')) ? $request->query('hasta') : now()->toDateString();
        $doctorId = (int) $request->query('doctor_user_id', 0);
        $estado = (string) $request->query('estado', '');
        $tieneDoctor = Schema::hasColumn('agenda_citas', 'doctor_user_id');

        $rows = DB::table('agenda_citas')->where('company_id', $tid)
            ->whereBetween('fecha', [$desde, $hasta])
            ->when($doctorId && $tieneDoctor, fn ($q) => $q->where('doctor_user_id', $doctorId))
            ->when($estado !== '' && in_array($estado, self::ESTADOS, true), fn ($q) => $q->where('estado', $estado))
            ->orderBy('fecha')->orderBy('hora')->limit(2000)->get();
        $nombres = $this->nombresDoctores($rows);

        // Compras del paciente el día de la cita (ventas no anuladas del mismo cliente).
        $clientes = $rows->pluck('customer_id')->filter()->unique()->values()->all();
        $compras = [];
        if ($clientes && Schema::hasTable('sales') && Schema::hasColumn('sales', 'customer_id')) {
            $ventas = DB::table('sales')->where('company_id', $tid)
                ->whereIn('customer_id', $clientes)
                ->whereBetween(DB::raw('date(created_at)'), [$desde, $hasta])
                ->whereNotIn('status', ['anulado', 'anulada', 'cancelado', 'cancelled'])
                ->get(['id', 'customer_id', 'total', 'number', 'created_at']);
            $ventaIds = $ventas->pluck('id')->all();
            $itemsPorVenta = [];
            if ($ventaIds && Schema::hasTable('sale_items')) {
                $its = DB::table('sale_items as si')->leftJoin('products as p', 'p.id', '=', 'si.product_id')
                    ->whereIn('si.sale_id', $ventaIds)
                    ->get(['si.sale_id', 'si.qty', DB::raw("coalesce(p.name, si.product_name, 'ítem') as nombre")]);
                foreach ($its as $it) $itemsPorVenta[$it->sale_id][] = trim(rtrim(rtrim(number_format((float) $it->qty, 2, '.', ''), '0'), '.') . ' × ' . $it->nombre);
            }
            foreach ($ventas as $v) {
                $k = $v->customer_id . '|' . substr((string) $v->created_at, 0, 10);
                $compras[$k] = $compras[$k] ?? ['n' => 0, 'total' => 0.0, 'items' => [], 'comprobantes' => []];
                $compras[$k]['n']++;
                $compras[$k]['total'] += (float) $v->total;
                $compras[$k]['comprobantes'][] = $v->number;
                foreach ($itemsPorVenta[$v->id] ?? [] as $t) $compras[$k]['items'][] = $t;
            }
        }
        // Receta de la consulta ligada a la cita (venta exacta si se dispensó).
        $recetas = [];
        if (Schema::hasTable('hc_consultas') && Schema::hasTable('hc_recetas')) {
            $citaIds = $rows->pluck('id')->all();
            if ($citaIds) {
                $rx = DB::table('hc_consultas as c')->join('hc_recetas as r', 'r.consulta_id', '=', 'c.id')
                    ->whereIn('c.cita_id', $citaIds)
                    ->get(['c.cita_id', 'r.id as receta_id', 'r.estado as receta_estado', 'r.sale_id']);
                foreach ($rx as $r) $recetas[$r->cita_id] = ['receta_id' => (int) $r->receta_id, 'estado' => $r->receta_estado, 'sale_id' => $r->sale_id ? (int) $r->sale_id : null];
            }
        }

        $out = []; $porDoctor = []; $porDia = []; $porHora = [];
        $tot = ['citas' => 0, 'atendidas' => 0, 'no_vino' => 0, 'canceladas' => 0, 'compras_total' => 0.0, 'con_compra' => 0];
        foreach ($rows as $c) {
            $did = $tieneDoctor && $c->doctor_user_id ? (int) $c->doctor_user_id : null;
            $dnom = $did ? ($nombres[$did] ?? "Doctor #{$did}") : 'Sin doctor (mostrador)';
            $k = ($c->customer_id ?: '') . '|' . $c->fecha;
            $cp = $c->customer_id ? ($compras[$k] ?? null) : null;
            $fila = $this->fila($c, $nombres) + [
                'compras_n' => $cp['n'] ?? 0,
                'compras_total' => round($cp['total'] ?? 0, 2),
                'compras_items' => array_slice($cp['items'] ?? [], 0, 12),
                'compras_comprobantes' => $cp['comprobantes'] ?? [],
                'receta' => $recetas[$c->id] ?? null,
            ];
            $out[] = $fila;
            $tot['citas']++;
            if ($c->estado === 'atendida') $tot['atendidas']++;
            if ($c->estado === 'no_vino') $tot['no_vino']++;
            if ($c->estado === 'cancelada') $tot['canceladas']++;
            if (($cp['n'] ?? 0) > 0) { $tot['con_compra']++; $tot['compras_total'] += (float) $cp['total']; }
            foreach ([['porDoctor', $dnom], ['porDia', (string) $c->fecha], ['porHora', substr((string) $c->hora, 0, 2) . ':00']] as [$grupo, $key]) {
                $ref = &$$grupo;
                $ref[$key] = $ref[$key] ?? ['label' => $key, 'citas' => 0, 'atendidas' => 0, 'no_vino' => 0, 'compras_total' => 0.0];
                $ref[$key]['citas']++;
                if ($c->estado === 'atendida') $ref[$key]['atendidas']++;
                if ($c->estado === 'no_vino') $ref[$key]['no_vino']++;
                $ref[$key]['compras_total'] = round($ref[$key]['compras_total'] + (float) ($cp['total'] ?? 0), 2);
                unset($ref);
            }
        }
        $tot['compras_total'] = round($tot['compras_total'], 2);
        ksort($porDia); ksort($porHora);
        usort($porDoctor, fn ($a, $b) => $b['citas'] <=> $a['citas']);

        return response()->json([
            'rango' => ['desde' => $desde, 'hasta' => $hasta],
            'rows' => $out,
            'por_doctor' => array_values($porDoctor),
            'por_dia' => array_values($porDia),
            'por_hora' => array_values($porHora),
            'totales' => $tot,
        ]);
    }

    // ═══════════ compartidos con el comando y el webhook ═══════════

    public static function textoRecordatorio(object $c, string $marca, bool $esHoy = false): string
    {
        $cuando = $esHoy ? "hoy a las {$c->hora}" : 'mañana ' . self::fechaHumanaEstatica($c->fecha) . " a las {$c->hora}";
        $base = "Hola, {$c->cliente_nombre}. " . ($esHoy ? 'Te esperamos ' : 'Recuerda: ') . "*{$cuando}* — tu *{$c->servicio_nombre}* en {$marca}.";
        return $esHoy
            ? $base . "\nSi no puedes venir, responde *2* y buscamos otra hora."
            : $base . "\n\nResponde *1* para confirmar o *2* para cambiar la hora.";
    }

    public static function fechaHumanaEstatica(string $fecha): string
    {
        $dias = ['Sun' => 'dom', 'Mon' => 'lun', 'Tue' => 'mar', 'Wed' => 'mié', 'Thu' => 'jue', 'Fri' => 'vie', 'Sat' => 'sáb'];
        $meses = [1 => 'ene', 2 => 'feb', 3 => 'mar', 4 => 'abr', 5 => 'may', 6 => 'jun', 7 => 'jul', 8 => 'ago', 9 => 'set', 10 => 'oct', 11 => 'nov', 12 => 'dic'];
        $ts = strtotime($fecha);
        return ($dias[date('D', $ts)] ?? '') . ' ' . (int) date('j', $ts) . ' ' . ($meses[(int) date('n', $ts)] ?? '');
    }

    private function fechaHumana(string $fecha): string
    {
        return self::fechaHumanaEstatica($fecha);
    }

    private function marca(int $tid): string
    {
        try {
            $co = DB::table('companies')->where('id', $tid)->first();
            return $co->nombre_comercial ?? $co->razon_social ?? 'la botica';
        } catch (\Throwable $e) {
            return 'la botica';
        }
    }

    private function enDonde(int $tid): string
    {
        $m = $this->marca($tid);
        return $m !== 'la botica' ? " en *{$m}*" : '';
    }

    /** Nombres de los doctores presentes en un conjunto de citas (una sola consulta). */
    private function nombresDoctores($rows): array
    {
        if (! Schema::hasColumn('agenda_citas', 'doctor_user_id')) return [];
        $ids = collect($rows)->pluck('doctor_user_id')->filter()->unique()->values()->all();
        if (! $ids) return [];
        return DB::table('users')->whereIn('id', $ids)->pluck('name', 'id')->all();
    }

    private function fila(object $c, array $nombres = []): array
    {
        $doctorId = property_exists($c, 'doctor_user_id') && $c->doctor_user_id ? (int) $c->doctor_user_id : null;
        return [
            'id' => (int) $c->id,
            // Antes no viajaba: al editar, el selector de doctor quedaba vacío y
            // el guardado borraba el doctor de la cita.
            'doctor_user_id' => $doctorId,
            'doctor_nombre' => $doctorId ? ($nombres[$doctorId] ?? null) : null,
            'cliente_nombre' => $c->cliente_nombre, 'numero' => $c->numero, 'customer_id' => $c->customer_id ? (int) $c->customer_id : null,
            'service_id' => $c->service_id ? (int) $c->service_id : null,
            'servicio_nombre' => $c->servicio_nombre,
            'precio' => $c->precio !== null ? (float) $c->precio : null,
            'fecha' => (string) $c->fecha, 'hora' => $c->hora, 'estado' => $c->estado,
            'recurrente_dias' => $c->recurrente_dias ? (int) $c->recurrente_dias : null,
            'nota' => $c->nota,
            'recordada_at' => $c->recordatorio_enviado_at,
        ];
    }

    private function avisar(int $tid, string $numero, string $texto): void
    {
        try {
            Cola::encolar($tid, 'agenda', $numero, $texto, 'agenda:' . $numero . ':' . md5($texto), 1);
            Cola::drenar(5, 0, 0, $tid, 'agenda');
        } catch (\Throwable $e) {
            Log::warning('Agenda avisar: ' . $e->getMessage());
        }
    }
}
