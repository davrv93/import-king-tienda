<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * InnomaxController — panel de administración de INNOMAX.
 *
 * INNOMAX no vende productos: instala y mantiene sistemas (CCTV, alarmas,
 * control de acceso) en las sedes de sus clientes. El "ticket" de aquí es una
 * incidencia de servicio en campo, no una venta, así que este panel vive
 * aparte del POS y no toca ninguna tabla del negocio farmacéutico.
 *
 * ESQUEMA que consume (el de 2026_08_28_002000_create_innomax_tables):
 *   innomax_sedes          id, company_id, cliente_id, codigo, nombre, direccion,
 *                          distrito, provincia, departamento, activo
 *   innomax_sistemas       id, company_id, codigo, nombre, icono, orden, activo
 *   innomax_equipos        id, company_id, sede_id, sistema_id, codigo, nombre,
 *                          marca, modelo, serie, activo
 *   innomax_tickets        id, company_id, numero, cliente_id, sede_id, sistema_id,
 *                          equipo_id, falla, descripcion, estado, prioridad, canal,
 *                          numero_origen, tecnico, abierto_at, cerrado_at, created_at
 *   innomax_ticket_evidencias  id, ticket_id, tipo, ruta, mime, tamano, descripcion,
 *                              wa_id, created_at   ← SIN company_id: cuelga del ticket
 *   innomax_ticket_historial   id, company_id, ticket_id, estado_anterior,
 *                              estado_nuevo, nota, usuario, created_at
 *   innomax_mantenimientos id, company_id, cliente_id, sede_id, sistema_id, equipo_id,
 *                          tipo, descripcion, programado_para, realizado_at, estado,
 *                          tecnico
 *
 * El cliente NO tiene tabla propia: cliente_id apunta a `customers`, el
 * repositorio de clientes que ya usa el resto del sistema. Duplicarlo en un
 * innomax_clientes obligaría a mantener dos fichas del mismo cliente y a
 * decidir cuál manda al facturar el servicio.
 *
 * Todo se lee con DB::table, que NO aplica el scope de tenant de Eloquent: cada
 * consulta filtra company_id a mano y lo dice en su comentario. Se devuelve JSON
 * plano (sin recursos de Eloquent) porque no hay modelos para estas tablas.
 *
 * Si una tabla todavía no existe o está vacía se responde con ceros y listas
 * vacías, nunca con datos de ejemplo: un panel de servicio técnico con cifras
 * inventadas se toma por reales y se actúa sobre ellas.
 */
class InnomaxController extends Controller
{
    /**
     * Estados de una incidencia, en el orden real del flujo de campo.
     *
     * Es la lista blanca de cambiarEstado(): sin ella, un typo del frontend
     * ('en proceso') crea un estado fantasma que ningún filtro ni conteo
     * vuelve a encontrar, y el ticket desaparece del panel sin cerrarse.
     */
    private const ESTADOS = ['pendiente', 'evaluacion', 'proceso', 'resuelta'];

    /** Estado terminal: el único que sella cerrado_at y saca el ticket de "abiertas". */
    private const ESTADO_CERRADO = 'resuelta';

    /**
     * Tabla de clientes.
     *
     * Constante y no literal repetido: es el punto donde este módulo se
     * engancha al repositorio de clientes del sistema, y tenerlo en un sitio
     * evita que un método nuevo invente un `innomax_clientes` que no existe.
     * La columna del nombre difiere de la del resto (customer_name), así que
     * también se declara aquí.
     */
    private const T_CLIENTES     = 'customers';
    private const COL_CLIENTE    = 'customer_name';

    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    /**
     * Consulta ya acotada a la empresa activa.
     *
     * DB::table() no aplica el scope de Eloquent, así que el where company_id va
     * aquí y no en cada llamada: centralizarlo es lo que evita que un método
     * nuevo se olvide del filtro y muestre las incidencias de otro cliente.
     */
    private function scoped(string $tabla, int $tid, ?string $alias = null)
    {
        $from = $alias ? "$tabla as $alias" : $tabla;
        return DB::table($from)->where(($alias ?: $tabla) . '.company_id', $tid);
    }

    /** Tabla ausente = módulo aún no migrado en esta instancia; no es un error. */
    private function hay(string $tabla): bool
    {
        return Schema::hasTable($tabla);
    }

    // ------------------------------------------------------------------
    // 1) Resumen
    // ------------------------------------------------------------------

    /** GET /innomax/resumen — KPIs de cabecera, conteo por estado y dos listas cortas. */
    public function resumen(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        return response()->json([
            'kpis'             => $this->kpis($tid),
            'por_estado'       => $this->conteoPorEstado($tid),
            'tickets_recientes' => $this->ticketsRecientes($tid, 10),
            'proximos_mantenimientos' => $this->proximosMantenimientos($tid, 6),
        ]);
    }

    /** Contadores de cabecera. Cada uno es un COUNT, nunca un get()->count() en PHP. */
    private function kpis(int $tid): array
    {
        $k = [
            'clientes_activos'    => 0,
            'sedes'               => 0,
            'equipos'             => 0,
            'incidencias_abiertas' => 0,
            'tickets_mes'         => 0,
        ];

        // Los clientes viven en `customers` (ver cabecera), no en una tabla
        // innomax_*. company_id a mano: DB::table() se salta el scope del tenant.
        if ($this->hay(self::T_CLIENTES)) {
            $q = $this->scoped(self::T_CLIENTES, $tid);
            // 'status' es opcional en instancias viejas: sin la columna, todo
            // cliente cargado cuenta como activo en lugar de devolver 0.
            if (Schema::hasColumn(self::T_CLIENTES, 'status')) $q->where('status', 'activo');
            $k['clientes_activos'] = (int) $q->count();
        }

        if ($this->hay('innomax_sedes')) {
            $q = $this->scoped('innomax_sedes', $tid);
            if (Schema::hasColumn('innomax_sedes', 'activo')) $q->where('activo', true);
            $k['sedes'] = (int) $q->count();
        }

        if ($this->hay('innomax_equipos')) {
            $q = $this->scoped('innomax_equipos', $tid);
            if (Schema::hasColumn('innomax_equipos', 'activo')) $q->where('activo', true);
            $k['equipos'] = (int) $q->count();
        }

        if ($this->hay('innomax_tickets')) {
            $k['incidencias_abiertas'] = (int) $this->scoped('innomax_tickets', $tid)
                ->where('estado', '<>', self::ESTADO_CERRADO)->count();

            // "Del mes" es mes calendario en curso, que es como el cliente pide
            // el corte de facturación del servicio; no son los últimos 30 días.
            $k['tickets_mes'] = (int) $this->scoped('innomax_tickets', $tid)
                ->where('created_at', '>=', now()->startOfMonth())->count();
        }

        return $k;
    }

    /**
     * Conteo por estado en UNA consulta agrupada.
     *
     * Se hace con GROUP BY y no con un COUNT por estado a propósito: son cuatro
     * viajes a la base para el mismo dato, y el bloque crecería con cada estado
     * nuevo. Las claves se siembran en cero antes de rellenar para que el panel
     * pinte siempre las cuatro columnas, incluso sin tickets.
     */
    private function conteoPorEstado(int $tid): array
    {
        $out = array_fill_keys(self::ESTADOS, 0);
        if (! $this->hay('innomax_tickets')) return $out;

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $filas = $this->scoped('innomax_tickets', $tid)
            ->select('estado', DB::raw('COUNT(*) as n'))
            ->groupBy('estado')
            ->get();

        foreach ($filas as $f) {
            $e = (string) ($f->estado ?? '');
            // Un estado fuera de la lista blanca (dato viejo) no se pierde: se
            // suma como clave extra en vez de descartarse en silencio.
            $out[$e] = ($out[$e] ?? 0) + (int) $f->n;
        }

        return $out;
    }

    /**
     * Últimos tickets con el nombre de sede y sistema ya resueltos.
     *
     * Los joins son lo que evita el N+1 del panel: antes se traían los ids y el
     * frontend pedía sede por sede, 20 llamadas para pintar 10 filas.
     */
    private function ticketsRecientes(int $tid, int $limite): array
    {
        if (! $this->hay('innomax_tickets')) return [];

        // company_id a mano (DB::table sin scope), y sobre el alias t: el join
        // trae tablas que también tienen company_id y el where sería ambiguo.
        $q = $this->scoped('innomax_tickets', $tid, 't')
            ->select([
                't.id', 't.numero', 't.falla', 't.estado', 't.prioridad',
                't.created_at', 't.cerrado_at',
            ]);

        $this->unirCatalogos($q, $tid);

        return $q->orderByDesc('t.id')->limit($limite)->get()->all();
    }

    /**
     * Joins de sede/sistema/cliente compartidos por el listado y el resumen.
     *
     * Son LEFT JOIN porque un ticket puede llegar por teléfono antes de saber a
     * qué equipo corresponde; con INNER JOIN esos tickets —justo los recién
     * abiertos, los que hay que atender— desaparecerían del panel.
     *
     * Cada join lleva ADEMÁS el company_id en su condición: el where del
     * tenant solo acota la tabla de tickets, y un cliente_id apuntando por
     * error a la ficha de otra empresa traería su nombre al panel.
     */
    private function unirCatalogos($q, int $tid): void
    {
        if ($this->hay('innomax_sedes')) {
            $q->leftJoin('innomax_sedes as s', fn ($j) => $j->on('s.id', '=', 't.sede_id')->where('s.company_id', $tid))
              ->addSelect(['t.sede_id', 's.nombre as sede']);
        } else {
            $q->addSelect(['t.sede_id', DB::raw('NULL as sede')]);
        }

        if ($this->hay('innomax_sistemas')) {
            $q->leftJoin('innomax_sistemas as sis', fn ($j) => $j->on('sis.id', '=', 't.sistema_id')->where('sis.company_id', $tid))
              ->addSelect(['t.sistema_id', 'sis.nombre as sistema']);
        } else {
            $q->addSelect(['t.sistema_id', DB::raw('NULL as sistema')]);
        }

        if ($this->hay(self::T_CLIENTES)) {
            $q->leftJoin(self::T_CLIENTES . ' as c', fn ($j) => $j->on('c.id', '=', 't.cliente_id')->where('c.company_id', $tid))
              ->addSelect(['t.cliente_id', 'c.' . self::COL_CLIENTE . ' as cliente']);
        } else {
            $q->addSelect(['t.cliente_id', DB::raw('NULL as cliente')]);
        }
    }

    // ------------------------------------------------------------------
    // 2) Listado de tickets
    // ------------------------------------------------------------------

    /** GET /innomax/tickets?estado=&sede_id=&sistema_id=&desde=&hasta=&per_page=&page= */
    public function tickets(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $porPagina = max(1, min(200, (int) $request->query('per_page', 25)));

        if (! $this->hay('innomax_tickets')) {
            return response()->json($this->paginaVacia($porPagina));
        }

        // company_id a mano sobre el alias t: DB::table() no aplica el scope de
        // Eloquent y los joins traen tablas con la misma columna.
        $q = $this->scoped('innomax_tickets', $tid, 't')
            ->select([
                't.id', 't.numero', 't.falla', 't.estado', 't.prioridad',
                't.created_at', 't.cerrado_at',
            ]);

        $this->unirCatalogos($q, $tid);

        $estado = trim((string) $request->query('estado', ''));
        // Solo se filtra por un estado conocido: un valor basura filtraría a
        // cero filas y el usuario leería "no hay tickets" en vez de un error.
        if ($estado !== '' && in_array($estado, self::ESTADOS, true)) {
            $q->where('t.estado', $estado);
        }

        if ($sede = (int) $request->query('sede_id', 0))       $q->where('t.sede_id', $sede);
        if ($cli = (int) $request->query('cliente_id', 0))     $q->where('t.cliente_id', $cli);
        if ($sistema = (int) $request->query('sistema_id', 0)) $q->where('t.sistema_id', $sistema);

        // El rango va sobre la fecha de apertura. 'hasta' se compara con el fin
        // del día: con <= 'YYYY-MM-DD' a secas, un ticket abierto esa misma
        // tarde queda fuera y el reporte del día sale corto.
        if ($desde = $this->fecha($request->query('desde'))) $q->where('t.created_at', '>=', $desde->startOfDay());
        if ($hasta = $this->fecha($request->query('hasta'))) $q->where('t.created_at', '<=', $hasta->endOfDay());

        $p = $q->orderByDesc('t.id')->paginate($porPagina);

        return response()->json([
            'items'     => $p->items(),
            'page'      => $p->currentPage(),
            'per_page'  => $p->perPage(),
            'total'     => $p->total(),
            'last_page' => $p->lastPage(),
        ]);
    }

    /** Fecha de filtro; null si viene vacía o ilegible, para no romper el listado. */
    private function fecha($valor): ?\Carbon\Carbon
    {
        $v = trim((string) $valor);
        if ($v === '') return null;
        try {
            return \Carbon\Carbon::parse($v);
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** Respuesta paginada sin filas, con la misma forma que la real. */
    private function paginaVacia(int $porPagina): array
    {
        return ['items' => [], 'page' => 1, 'per_page' => $porPagina, 'total' => 0, 'last_page' => 1];
    }

    // ------------------------------------------------------------------
    // 3) Detalle de un ticket
    // ------------------------------------------------------------------

    /**
     * GET /innomax/tickets/{numero} — ficha completa.
     *
     * Se busca por 'numero' y no por id porque es el código que el técnico
     * apunta en campo y el cliente cita por teléfono; el id es interno.
     */
    public function verTicket(Request $request, $numero)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        if (! $this->hay('innomax_tickets')) {
            return response()->json(['message' => 'Ticket no encontrado.'], 404);
        }

        // company_id a mano: sin él, el número de otra empresa abriría su ticket.
        $q = $this->scoped('innomax_tickets', $tid, 't')
            ->select([
                't.id', 't.numero', 't.falla', 't.descripcion', 't.estado', 't.prioridad',
                't.canal', 't.numero_origen', 't.tecnico', 't.equipo_id',
                't.abierto_at', 't.created_at', 't.cerrado_at',
            ])
            ->where('t.numero', (string) $numero);

        $this->unirCatalogos($q, $tid);

        $ticket = $q->first();
        if (! $ticket) return response()->json(['message' => 'Ticket no encontrado.'], 404);

        return response()->json([
            'ticket'     => $ticket,
            'evidencias' => $this->evidencias($tid, (int) $ticket->id),
            'historial'  => $this->historial($tid, (int) $ticket->id),
        ]);
    }

    /**
     * Fotos y adjuntos del ticket.
     *
     * Esta tabla NO tiene company_id (cuelga del ticket, que ya lo acota), así
     * que el aislamiento se consigue con un join contra el ticket filtrado por
     * empresa: un `where ticket_id` a secas abriría las fotos de la sede de
     * otro cliente a quien acierte el id.
     */
    private function evidencias(int $tid, int $ticketId): array
    {
        if (! $this->hay('innomax_ticket_evidencias')) return [];

        return DB::table('innomax_ticket_evidencias as ev')
            ->join('innomax_tickets as t', 't.id', '=', 'ev.ticket_id')
            ->where('t.company_id', $tid)          // el tenant, a mano: DB::table() no lo aplica
            ->where('ev.ticket_id', $ticketId)
            ->select('ev.id', 'ev.tipo', 'ev.ruta', 'ev.mime', 'ev.descripcion', 'ev.wa_id', 'ev.created_at')
            ->orderBy('ev.id')
            ->get()->all();
    }

    /**
     * GET /innomax/evidencias/{id} — sirve el archivo para verlo en el panel.
     *
     * Hasta ahora la API devolvía la RUTA, y el panel la mostraba como texto:
     * el técnico veía «innomax/evidencias/2026/08/t133-….jpg» en vez de la foto
     * que mandó el cliente, que es justamente lo que necesita para saber si
     * lleva escalera o una fuente de repuesto.
     *
     * `inline`, no `attachment`: esto se mira, no se archiva. Con attachment el
     * navegador lo descargaría y el <img> no pintaría nada.
     *
     * El aislamiento va por el MISMO join que la lista —evidencias no tiene
     * company_id, cuelga del ticket—, así que un id ajeno da 404 y no la foto
     * de la sede de otro cliente.
     */
    public function verEvidencia(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! $this->hay('innomax_ticket_evidencias')) return response()->json(['message' => 'No instalado.'], 404);

        $ev = DB::table('innomax_ticket_evidencias as ev')
            ->join('innomax_tickets as t', 't.id', '=', 'ev.ticket_id')
            ->where('t.company_id', $tid)
            ->where('ev.id', (int) $id)
            ->select('ev.ruta', 'ev.mime', 'ev.tipo', 'ev.disco')
            ->first();

        if (! $ev || trim((string) $ev->ruta) === '') {
            return response()->json(['message' => 'Evidencia no encontrada.'], 404);
        }

        // Instancias anteriores a la columna `disco` no saben dónde quedó el
        // archivo: se prueban los dos en vez de fallar.
        $discos = ! empty($ev->disco) ? [(string) $ev->disco] : ['s3', 'local'];

        foreach ($discos as $disk) {
            try {
                if (! \Illuminate\Support\Facades\Storage::disk($disk)->exists($ev->ruta)) continue;
                $bin = \Illuminate\Support\Facades\Storage::disk($disk)->get($ev->ruta);
            } catch (\Throwable $e) {
                continue;
            }

            return response()->make($bin, 200, [
                'Content-Type'        => (string) ($ev->mime ?? '') ?: 'application/octet-stream',
                'Content-Disposition' => 'inline; filename="' . basename($ev->ruta) . '"',
                // La foto de un ticket no cambia: que el navegador la guarde
                // evita volver a bajar 125 KB cada vez que se abre la ficha.
                'Cache-Control'       => 'private, max-age=86400',
            ]);
        }

        return response()->json([
            'message' => 'La evidencia está registrada pero el archivo no se encuentra en el almacenamiento.',
        ], 404);
    }

    /**
     * Bitácora de cambios de estado, en orden cronológico.
     *
     * Ascendente a propósito: es lo que sustenta el SLA frente al cliente y se
     * lee como una línea de tiempo, de la apertura al cierre.
     */
    private function historial(int $tid, int $ticketId): array
    {
        if (! $this->hay('innomax_ticket_historial')) return [];

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        return $this->scoped('innomax_ticket_historial', $tid)
            ->where('ticket_id', $ticketId)
            ->select('id', 'estado_anterior', 'estado_nuevo', 'nota', 'usuario', 'created_at')
            ->orderBy('id')
            ->get()->all();
    }

    // ------------------------------------------------------------------
    // 4) Cambio de estado
    // ------------------------------------------------------------------

    /** POST /innomax/tickets/{id}/estado — mueve el ticket y deja rastro en el historial. */
    public function cambiarEstado(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        if (! $this->hay('innomax_tickets')) {
            return response()->json(['message' => 'Ticket no encontrado.'], 404);
        }

        $nuevo = trim((string) $request->input('estado', ''));
        if (! in_array($nuevo, self::ESTADOS, true)) {
            return response()->json([
                'message' => 'Estado no válido.',
                'estados' => self::ESTADOS,
            ], 422);
        }

        // company_id a mano: DB::table() no aplica el scope de Eloquent y este
        // id viene de la URL, así que sin el filtro se editaría el ticket de
        // otra empresa que casualmente comparta el número interno.
        $ticket = $this->scoped('innomax_tickets', $tid)->where('id', (int) $id)->first();
        if (! $ticket) return response()->json(['message' => 'Ticket no encontrado.'], 404);

        $anterior = (string) ($ticket->estado ?? '');
        if ($anterior === $nuevo) {
            // Sin cambio real no se escribe historial: repetir clic en el panel
            // llenaría la bitácora de líneas idénticas y taparía el SLA.
            return response()->json(['ok' => true, 'estado' => $nuevo, 'sin_cambios' => true]);
        }

        $cambios = ['estado' => $nuevo, 'updated_at' => now()];

        if ($nuevo === self::ESTADO_CERRADO) {
            $cambios['cerrado_at'] = now();
        } else {
            // Reabrir limpia el sello: si se queda la fecha vieja, el ticket
            // cuenta como abierto en los KPIs pero con hora de cierre, y el
            // tiempo de atención sale negativo.
            $cambios['cerrado_at'] = null;
        }

        $nota = trim((string) $request->input('nota', ''));

        // Estado e historial van juntos: un cierre sin su línea de bitácora deja
        // el SLA sin sustento y no hay forma de reconstruirlo después.
        DB::transaction(function () use ($tid, $ticket, $cambios, $anterior, $nuevo, $nota, $request) {
            $this->scoped('innomax_tickets', $tid)->where('id', $ticket->id)->update($cambios);

            if ($this->hay('innomax_ticket_historial')) {
                DB::table('innomax_ticket_historial')->insert([
                    'company_id'      => $tid,
                    'ticket_id'       => $ticket->id,
                    'estado_anterior' => $anterior,
                    'estado_nuevo'    => $nuevo,
                    'nota'            => $nota !== '' ? $nota : null,
                    'usuario'         => $request->user() ? ($request->user()->name ?? null) : null,
                    'created_at'      => now(),
                    'updated_at'      => now(),
                ]);
            }
        });

        return response()->json([
            'ok'         => true,
            'id'         => (int) $ticket->id,
            'numero'     => $ticket->numero ?? null,
            'estado'     => $nuevo,
            'cerrado_at' => $cambios['cerrado_at'],
        ]);
    }

    // ------------------------------------------------------------------
    // 5) Catálogos de los desplegables
    // ------------------------------------------------------------------

    /** GET /innomax/sedes?cliente_id= — sedes activas para el filtro del panel. */
    public function sedes(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! $this->hay('innomax_sedes')) return response()->json(['items' => []]);

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $q = $this->scoped('innomax_sedes', $tid, 's')
            ->select('s.id', 's.cliente_id', 's.codigo', 's.nombre', 's.direccion',
                     's.distrito', 's.provincia', 's.departamento');

        if ($this->hay(self::T_CLIENTES)) {
            $q->leftJoin(self::T_CLIENTES . ' as c', fn ($j) => $j->on('c.id', '=', 's.cliente_id')->where('c.company_id', $tid))
              ->addSelect(['c.' . self::COL_CLIENTE . ' as cliente']);
        }

        if ($cliente = (int) $request->query('cliente_id', 0)) $q->where('s.cliente_id', $cliente);
        // El desplegable solo lista lo vigente: una sede dada de baja seguiría
        // ofreciéndose para abrir tickets nuevos.
        if (Schema::hasColumn('innomax_sedes', 'activo')) $q->where('s.activo', true);

        return response()->json(['items' => $q->orderBy('s.nombre')->get()->all()]);
    }

    /**
     * GET /innomax/tecnicos — catálogo de técnicos con su carga de tickets.
     * La carga (abiertos) sale de innomax_tickets.tecnico por nombre, que es
     * como se asignan hoy; así «técnicos libres» = disponibles y sin abiertos.
     */
    public function tecnicos(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! $this->hay('innomax_tecnicos')) return response()->json(['items' => []]);

        $items = $this->scoped('innomax_tecnicos', $tid)
            ->where('activo', true)
            ->orderBy('nombre')
            ->get(['id', 'nombre', 'especialidad', 'telefono', 'email', 'disponible'])
            ->all();

        // Carga por nombre desde los tickets abiertos (sin viaje por técnico).
        $abiertos = [];
        if ($this->hay('innomax_tickets')) {
            $abiertos = $this->scoped('innomax_tickets', $tid)
                ->whereNotIn('estado', ['resuelta', 'resuelto', 'cerrado'])
                ->whereNotNull('tecnico')
                ->select('tecnico', DB::raw('COUNT(*) as n'))
                ->groupBy('tecnico')
                ->pluck('n', 'tecnico')
                ->all();
        }
        foreach ($items as $t) {
            $t->abiertos = (int) ($abiertos[$t->nombre] ?? 0);
        }

        return response()->json(['items' => $items]);
    }

    /** GET /innomax/sistemas — tipos de sistema (CCTV, alarma, control de acceso…). */
    public function sistemas(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! $this->hay('innomax_sistemas')) return response()->json(['items' => []]);

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        // El orden lo manda la columna 'orden' y solo se desempata por nombre:
        // el bot de WhatsApp numera este mismo listado, y si el panel y el bot
        // ordenaran distinto, el «2» del cliente sería otro sistema.
        $items = $this->scoped('innomax_sistemas', $tid)
            ->select('id', 'codigo', 'nombre', 'icono', 'orden')
            ->orderBy('orden')
            ->orderBy('nombre')
            ->get()->all();

        return response()->json(['items' => $items]);
    }

    /** GET /innomax/equipos?sede_id=&sistema_id= — parque instalado. */
    public function equipos(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! $this->hay('innomax_equipos')) return response()->json(['items' => []]);

        // company_id a mano: DB::table() no aplica el scope de Eloquent, y va
        // sobre el alias e porque los joins traen la misma columna.
        $q = $this->scoped('innomax_equipos', $tid, 'e')
            ->select('e.id', 'e.sede_id', 'e.sistema_id', 'e.codigo', 'e.nombre',
                     'e.marca', 'e.modelo', 'e.serie', 'e.instalado_at');

        // company_id también dentro del join: ver unirCatalogos().
        if ($this->hay('innomax_sedes')) {
            $q->leftJoin('innomax_sedes as s', fn ($j) => $j->on('s.id', '=', 'e.sede_id')->where('s.company_id', $tid))
              ->addSelect(['s.nombre as sede']);
        }
        if ($this->hay('innomax_sistemas')) {
            $q->leftJoin('innomax_sistemas as sis', fn ($j) => $j->on('sis.id', '=', 'e.sistema_id')->where('sis.company_id', $tid))
              ->addSelect(['sis.nombre as sistema']);
        }

        if ($sede = (int) $request->query('sede_id', 0))       $q->where('e.sede_id', $sede);
        if ($sistema = (int) $request->query('sistema_id', 0)) $q->where('e.sistema_id', $sistema);
        if (Schema::hasColumn('innomax_equipos', 'activo'))    $q->where('e.activo', true);

        return response()->json(['items' => $q->orderBy('e.nombre')->get()->all()]);
    }

    // ------------------------------------------------------------------
    // 6) Agenda de mantenimientos
    // ------------------------------------------------------------------

    /** GET /innomax/mantenimientos?sede_id=&sistema_id=&pendientes=1&limit= */
    public function mantenimientos(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! $this->hay('innomax_mantenimientos')) return response()->json(['items' => []]);

        $limite = max(1, min(300, (int) $request->query('limit', 100)));

        $q = $this->consultaMantenimientos($tid);

        if ($sede = (int) $request->query('sede_id', 0))       $q->where('m.sede_id', $sede);
        if ($sistema = (int) $request->query('sistema_id', 0)) $q->where('m.sistema_id', $sistema);

        // Por defecto la agenda muestra lo que falta hacer: los ya realizados
        // son historia y empujarían fuera de pantalla la visita de mañana.
        if ($request->query('pendientes', '1') !== '0') {
            $q->whereNull('m.realizado_at');
        }

        return response()->json(['items' => $q->limit($limite)->get()->all()]);
    }

    /** Los 6 más próximos, para el bloque de agenda del resumen. */
    private function proximosMantenimientos(int $tid, int $limite): array
    {
        if (! $this->hay('innomax_mantenimientos')) return [];

        return $this->consultaMantenimientos($tid)
            ->whereNull('m.realizado_at')
            ->limit($limite)->get()->all();
    }

    /**
     * Consulta base de la agenda, ordenada por fecha programada ascendente.
     *
     * Ascendente y con los vencidos delante: el mantenimiento preventivo que
     * ya se pasó de fecha es justo el que hay que reprogramar hoy, y con orden
     * descendente quedaba al final de la lista, donde nadie lo mira.
     */
    private function consultaMantenimientos(int $tid)
    {
        // company_id a mano sobre el alias m: DB::table() no aplica el scope de
        // Eloquent y las tablas unidas repiten la columna.
        $q = $this->scoped('innomax_mantenimientos', $tid, 'm')
            ->select([
                'm.id', 'm.cliente_id', 'm.sede_id', 'm.sistema_id', 'm.equipo_id',
                'm.tipo', 'm.descripcion', 'm.programado_para', 'm.realizado_at',
                'm.estado', 'm.tecnico', 'm.informe_ruta',
            ]);

        // company_id también dentro del join: ver unirCatalogos().
        if ($this->hay('innomax_sedes')) {
            $q->leftJoin('innomax_sedes as s', fn ($j) => $j->on('s.id', '=', 'm.sede_id')->where('s.company_id', $tid))
              ->addSelect(['s.nombre as sede']);
        }
        if ($this->hay('innomax_sistemas')) {
            $q->leftJoin('innomax_sistemas as sis', fn ($j) => $j->on('sis.id', '=', 'm.sistema_id')->where('sis.company_id', $tid))
              ->addSelect(['sis.nombre as sistema']);
        }
        if ($this->hay(self::T_CLIENTES)) {
            $q->leftJoin(self::T_CLIENTES . ' as c', fn ($j) => $j->on('c.id', '=', 'm.cliente_id')->where('c.company_id', $tid))
              ->addSelect(['c.' . self::COL_CLIENTE . ' as cliente']);
        }

        // NULLS LAST explícito: en PostgreSQL el nulo ordena al principio en
        // ascendente, así que una visita sin fecha encabezaría la agenda por
        // delante de las vencidas de verdad.
        return $q->orderByRaw('m.programado_para asc nulls last')->orderBy('m.id');
    }

    /**
     * Buzón: lo que la gente le ha escrito al WhatsApp del negocio.
     *
     * Es la otra mitad del bot. El panel enseña los TICKETS —lo que el bot
     * llegó a formalizar—, pero el que no completa el flujo, el que solo
     * pregunta un precio o el que manda una foto sin más no deja ticket y
     * hoy no se ve en ninguna parte. Sin esta pantalla esas conversaciones se
     * pierden, que es justo lo que el negocio no puede permitirse.
     *
     * Se enlaza cada mensaje con el ticket que generó, si lo hubo, para poder
     * seguir la conversación de punta a punta.
     */
    public function buzon(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Schema::hasTable('whatsapp_inbox')) return response()->json(['items' => [], 'total' => 0]);

        $limite = min(200, max(10, (int) $request->input('limite', 60)));

        // DB::table no aplica el scope de Eloquent: company_id va a mano.
        $q = DB::table('whatsapp_inbox')->where('company_id', $tid);

        if ($n = trim((string) $request->input('numero', ''))) {
            $q->where('numero', 'like', '%' . preg_replace('/\D/', '', $n) . '%');
        }
        if ($request->boolean('solo_hoy')) {
            $q->whereDate('recibido_at', now()->toDateString());
        }

        $items = $q->orderByDesc('id')->limit($limite)->get([
            'id', 'numero', 'nombre', 'customer_id', 'texto', 'tipo',
            'instancia', 'avisado', 'recibido_at',
        ]);

        // El ticket que salió de cada número, si el bot llegó a crearlo. Se
        // resuelve en UNA consulta y no una por fila: el buzón crece solo.
        $porNumero = [];
        if ($items->isNotEmpty() && Schema::hasTable('innomax_tickets')
            && Schema::hasColumn('innomax_tickets', 'numero_origen')) {
            $porNumero = DB::table('innomax_tickets')
                ->where('company_id', $tid)
                ->whereIn('numero_origen', $items->pluck('numero')->unique()->all())
                ->orderByDesc('id')
                ->get(['numero', 'numero_origen', 'estado'])
                ->groupBy('numero_origen')
                ->map(fn ($g) => $g->first())
                ->all();
        }

        return response()->json([
            'items' => $items->map(function ($m) use ($porNumero) {
                $t = $porNumero[$m->numero] ?? null;
                return array_merge((array) $m, [
                    'ticket'        => $t->numero ?? null,
                    'ticket_estado' => $t->estado ?? null,
                ]);
            })->values(),
            'total' => DB::table('whatsapp_inbox')->where('company_id', $tid)->count(),
            'hoy'   => DB::table('whatsapp_inbox')->where('company_id', $tid)
                          ->whereDate('recibido_at', now()->toDateString())->count(),
        ]);
    }
    // ══════════ Innomax Pase: filtro bot↔humano por número ══════════

    /** GET /innomax/atencion/{numero} — ¿lo atiende el bot o una persona? */
    public function verAtencion(Request $request, $numero)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $n = preg_replace('/\D/', '', (string) $numero);
        $humano = $this->hay('innomax_atencion_humana') && $n !== ''
            && $this->scoped('innomax_atencion_humana', $tid)->where('numero', $n)->exists();
        return response()->json(['numero' => $n, 'modo' => $humano ? 'humano' : 'bot']);
    }

    /** POST /innomax/atencion/{numero} {modo: bot|humano} — cambia quién atiende. */
    public function cambiarAtencion(Request $request, $numero)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! $this->hay('innomax_atencion_humana')) {
            return response()->json(['message' => 'El módulo de atención no está migrado en esta instancia.'], 422);
        }
        $n = preg_replace('/\D/', '', (string) $numero);
        if ($n === '') return response()->json(['message' => 'Número inválido.'], 422);

        $modo = strtolower(trim((string) $request->input('modo', '')));
        if (! in_array($modo, ['bot', 'humano'], true)) {
            return response()->json(['message' => 'El modo debe ser «bot» o «humano».'], 422);
        }

        if ($modo === 'humano') {
            DB::table('innomax_atencion_humana')->updateOrInsert(
                ['company_id' => $tid, 'numero' => $n],
                ['marcado_por' => (string) ($request->user()->name ?? ''), 'updated_at' => now(), 'created_at' => now()],
            );
        } else {
            $this->scoped('innomax_atencion_humana', $tid)->where('numero', $n)->delete();
        }

        return response()->json(['ok' => true, 'numero' => $n, 'modo' => $modo,
            'message' => $modo === 'humano'
                ? "El {$n} pasa a atención humana: el bot no le responderá y sus mensajes avisarán al titular."
                : "El {$n} vuelve al bot."]);
    }

    // ══════════ Innomax Pase: analítica de tickets ══════════

    /**
     * GET /innomax/analitica — tiempos de resolución, top demoras y carga por
     * técnico. Del historial real; sin tickets cerrados no hay promedios y se
     * devuelve null, no un cero que parezca instantáneo.
     */
    public function analitica(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! $this->hay('innomax_tickets')) return response()->json(['items' => []]);

        $cerrados = ['resuelta', 'resuelto', 'cerrado'];   // terminal real: 'resuelta' (ESTADO_CERRADO) + variantes

        $resueltos = $this->scoped('innomax_tickets', $tid)
            ->whereIn('estado', $cerrados)->whereNotNull('abierto_at')->whereNotNull('cerrado_at')
            ->get(['prioridad', 'abierto_at', 'cerrado_at']);
        $porPrioridad = [];
        foreach ($resueltos as $r) {
            $h = (strtotime($r->cerrado_at) - strtotime($r->abierto_at)) / 3600;
            if ($h < 0) continue;
            $porPrioridad[$r->prioridad ?: 'media'][] = $h;
        }
        $promedios = [];
        foreach ($porPrioridad as $pri => $horas) {
            $promedios[$pri] = ['n' => count($horas), 'horas_promedio' => round(array_sum($horas) / count($horas), 1)];
        }

        $demoras = $this->scoped('innomax_tickets', $tid)
            ->whereNotIn('estado', $cerrados)->whereNotNull('abierto_at')
            ->orderBy('abierto_at')->limit(5)
            ->get(['numero', 'falla', 'prioridad', 'tecnico', 'abierto_at'])
            ->map(function ($t) {
                $t->dias = (int) floor((time() - strtotime($t->abierto_at)) / 86400);
                return $t;
            })->all();

        $carga = $this->scoped('innomax_tickets', $tid)
            ->whereNotIn('estado', $cerrados)->whereNotNull('tecnico')->where('tecnico', '<>', '')
            ->select('tecnico', DB::raw('COUNT(*) as abiertos'))->groupBy('tecnico')
            ->orderByDesc('abiertos')->get()->all();

        return response()->json([
            'resueltos_analizados' => $resueltos->count(),
            'horas_por_prioridad'  => $promedios ?: null,
            'top_demoras'          => $demoras,
            'carga_por_tecnico'    => $carga,
        ]);
    }
    // ══════════ Clientes v2: lista plana escalable + ficha ══════════

    /**
     * GET /innomax/clientes?buscar=&page=&per_page=
     *
     * La lista que reemplaza al panel maestro-detalle: búsqueda por nombre o
     * documento EN EL SERVIDOR y paginación, porque con miles de clientes la
     * lista completa ni se carga ni se recorre. Cada fila trae los agregados
     * que la tabla pinta (sedes, equipos, abiertas y último ticket) resueltos
     * como subconsultas — un viaje, no N+1.
     */
    public function clientes(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! $this->hay(self::T_CLIENTES)) return response()->json(['items' => [], 'total' => 0]);

        $cerrados = ['resuelta', 'resuelto', 'cerrado'];
        $porPagina = min(100, max(1, (int) $request->query('per_page', 25)));
        $buscar = trim((string) $request->query('buscar', ''));

        $q = $this->scoped(self::T_CLIENTES, $tid, 'c')
            ->select('c.id', 'c.' . self::COL_CLIENTE . ' as nombre', 'c.customer_document as documento');

        if ($buscar !== '') {
            $q->where(function ($w) use ($buscar) {
                $w->where('c.' . self::COL_CLIENTE, 'ilike', "%{$buscar}%")
                  ->orWhere('c.customer_document', 'like', "%{$buscar}%");
            });
        }

        if ($this->hay('innomax_sedes')) {
            $q->selectSub(DB::table('innomax_sedes')->whereColumn('cliente_id', 'c.id')
                ->where('company_id', $tid)->selectRaw('COUNT(*)'), 'sedes_count');
            if ($this->hay('innomax_equipos')) {
                $q->selectSub(DB::table('innomax_equipos as e')
                    ->join('innomax_sedes as s2', 's2.id', '=', 'e.sede_id')
                    ->whereColumn('s2.cliente_id', 'c.id')->where('e.company_id', $tid)
                    ->selectRaw('COUNT(*)'), 'equipos_count');
            }
        }
        if ($this->hay('innomax_tickets')) {
            // Hay tickets con sede_id pero cliente_id NULL (los abre el bot por
            // sede): un ticket es «del cliente» por cliente_id directo O porque
            // su sede pertenece al cliente. Sin el OR los conteos subestiman.
            $delCliente = fn ($t) => $t->where(fn ($w) => $w->whereColumn('cliente_id', 'c.id')
                ->orWhereIn('sede_id', DB::table('innomax_sedes')
                    ->whereColumn('cliente_id', 'c.id')->where('company_id', $tid)->select('id')));
            $q->selectSub($delCliente(DB::table('innomax_tickets')->where('company_id', $tid))
                ->whereNotIn('estado', $cerrados)->selectRaw('COUNT(*)'), 'abiertas_count');
            $q->selectSub($delCliente(DB::table('innomax_tickets')->where('company_id', $tid))
                ->orderByDesc('id')->limit(1)->select('numero'), 'ultimo_ticket');
            $q->selectSub($delCliente(DB::table('innomax_tickets')->where('company_id', $tid))
                ->orderByDesc('id')->limit(1)->select('created_at'), 'ultimo_ticket_at');
        }

        $pagina = $q->orderBy('c.' . self::COL_CLIENTE)->paginate($porPagina);

        return response()->json([
            'items' => $pagina->items(), 'total' => $pagina->total(),
            'page' => $pagina->currentPage(), 'last_page' => $pagina->lastPage(),
        ]);
    }

    /**
     * GET /innomax/clientes/{id}/detalle — la ficha del nivel 2: datos del
     * cliente, KPIs, sus sedes (cada una con equipos y abiertas: son la tabla
     * navegable hacia el nivel 3) y las últimas incidencias.
     */
    public function clienteDetalle(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $cerrados = ['resuelta', 'resuelto', 'cerrado'];

        $ficha = $this->scoped(self::T_CLIENTES, $tid, 'c')->where('c.id', (int) $id)
            ->first(['c.id', 'c.' . self::COL_CLIENTE . ' as nombre', 'c.customer_document as documento',
                     'c.document_type as tipo_documento', 'c.phone as telefono', 'c.email', 'c.address as direccion']);
        if (! $ficha) return response()->json(['message' => 'Cliente no encontrado.'], 404);

        $sedes = [];
        if ($this->hay('innomax_sedes')) {
            $q = $this->scoped('innomax_sedes', $tid, 's')->where('s.cliente_id', (int) $id)
                ->select('s.id', 's.codigo', 's.nombre', 's.direccion', 's.distrito', 's.provincia');
            if ($this->hay('innomax_equipos')) {
                $q->selectSub(DB::table('innomax_equipos')->whereColumn('sede_id', 's.id')
                    ->where('company_id', $tid)->selectRaw('COUNT(*)'), 'equipos_count');
            }
            if ($this->hay('innomax_tickets')) {
                $q->selectSub(DB::table('innomax_tickets')->whereColumn('sede_id', 's.id')
                    ->where('company_id', $tid)->whereNotIn('estado', $cerrados)
                    ->selectRaw('COUNT(*)'), 'abiertas_count');
            }
            $sedes = $q->orderBy('s.nombre')->get()->all();
        }

        $abiertas = 0; $sinTecnico = 0; $ultimas = [];
        if ($this->hay('innomax_tickets')) {
            // Mismo criterio que la lista: del cliente por cliente_id directo o
            // por sede suya (el bot abre tickets por sede con cliente_id NULL).
            $sedeIds = array_map(fn ($s) => (int) $s->id, $sedes);
            $delCliente = fn ($w) => $w->where('cliente_id', (int) $id)->orWhereIn('sede_id', $sedeIds);
            $base = fn () => $this->scoped('innomax_tickets', $tid)->where($delCliente);
            $abiertas   = (int) $base()->whereNotIn('estado', $cerrados)->count();
            $sinTecnico = (int) $base()->whereNotIn('estado', $cerrados)
                ->where(fn ($w) => $w->whereNull('tecnico')->orWhere('tecnico', ''))->count();
            $ultimas = $this->scoped('innomax_tickets', $tid, 't')
                ->where(fn ($w) => $w->where('t.cliente_id', (int) $id)->orWhereIn('t.sede_id', $sedeIds))
                ->leftJoin('innomax_sedes as s', 's.id', '=', 't.sede_id')
                ->orderByDesc('t.id')->limit(5)
                ->get(['t.numero', 't.falla', 't.estado', 't.abierto_at', 's.nombre as sede'])->all();
        }
        $mant = $this->hay('innomax_mantenimientos')
            ? (int) $this->scoped('innomax_mantenimientos', $tid)->where('cliente_id', (int) $id)->whereNull('realizado_at')->count()
            : 0;

        return response()->json([
            'ficha' => $ficha,
            'kpis'  => [
                'sedes' => count($sedes),
                'equipos' => array_sum(array_map(fn ($s) => (int) ($s->equipos_count ?? 0), $sedes)),
                'abiertas' => $abiertas, 'sin_tecnico' => $sinTecnico, 'mantenimientos' => $mant,
            ],
            'sedes' => $sedes,
            'ultimas' => $ultimas,
        ]);
    }


}
