<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Validator;
use App\Support\Innomax\Pase;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\Log;

/**
 * InnomaxTicketController — edición y cierre de una incidencia de campo.
 *
 * InnomaxController deja el ticket como lo creó el bot y solo sabe MOVERLO de
 * estado. Eso alcanza para el tablero, pero no para trabajar: el bot de
 * WhatsApp abre la incidencia con lo que el cliente acierta a decir por
 * teléfono («no graba la cámara»), muchas veces sin sede, sin sistema y sin
 * equipo, y quien la atiende necesita corregir esos datos, apuntar a quién se
 * la asignó y —al terminar— escribir QUÉ hizo. Este controlador es esa mitad
 * de escritura y vive aparte para no engordar el de lectura del panel.
 *
 * Rutas que espera (las registra el orquestador en routes/api.php, dentro del
 * grupo middleware ['oauth','tenant']):
 *   POST /innomax/tickets/{id}            → actualizar
 *   POST /innomax/tickets/{id}/tecnico    → asignarTecnico
 *   POST /innomax/tickets/{id}/nota       → agregarNota
 *   POST /innomax/tickets/{id}/cerrar     → cerrar
 *   POST /innomax/tickets/{id}/reabrir    → reabrir
 *
 * TRES REGLAS QUE SOSTIENEN TODO EL MÓDULO
 * ----------------------------------------
 * 1) Nada se escribe sin dejar línea en innomax_ticket_historial: quién, cuándo
 *    y de qué a qué. Un ticket que cambió de sede, de prioridad y de técnico
 *    tres veces y solo guarda su estado final es imposible de reconstruir
 *    cuando el cliente reclama por qué se demoró; la bitácora es lo único que
 *    permite responder con hechos. Por eso el cambio y su línea van SIEMPRE en
 *    la misma transacción: si falla la bitácora, no se guarda el cambio.
 *
 * 2) cerrado_at se sella al cerrar y se LIMPIA al reabrir. Si al reabrir se
 *    dejara la fecha vieja, el ticket contaría como abierto (estado != resuelta)
 *    pero con hora de cierre anterior a la reapertura, y cualquier resta de
 *    tiempos de atención saldría negativa.
 *
 * 3) No se cierra sin describir la solución. Un ticket «resuelta» en blanco no
 *    sirve de historial: la próxima vez que la misma cámara falle, nadie sabrá
 *    qué se le hizo la vez anterior, que es justo para lo que se guarda.
 *
 * Se usa DB::table() (no hay modelos Eloquent para estas tablas), que NO aplica
 * el scope de tenant: cada consulta filtra company_id a mano y lo dice.
 */
class InnomaxTicketController extends Controller
{
    /**
     * Estados válidos, en el orden real del flujo de campo.
     *
     * Repetidos aquí y no importados de InnomaxController porque allí son
     * `private const`: PHP no las hereda ni las deja leer desde fuera. Si un día
     * se añade un estado hay que tocar los dos sitios; se prefiere esa deuda
     * conocida a exponer la constante y que cualquier controlador escriba
     * estados sin pasar por la lista blanca.
     */
    private const ESTADOS = ['pendiente', 'evaluacion', 'proceso', 'resuelta'];

    /** Estado terminal: el único que sella cerrado_at y saca el ticket de "abiertas". */
    private const ESTADO_CERRADO = 'resuelta';

    /** Prioridades del esquema (innomax_tickets.prioridad, default 'media'). */
    private const PRIORIDADES = ['baja', 'media', 'alta'];

    /**
     * Mínimo de la solución al cerrar.
     *
     * No es un capricho de formulario: «ok», «listo» y «ya» son exactamente lo
     * que se escribe cuando se cierra por cerrar, y dejan el ticket tan vacío
     * como si no se hubiera escrito nada. Con 10 caracteres no se consigue una
     * buena descripción, pero sí se obliga a una frase.
     */
    private const MIN_SOLUCION = 10;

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
     * nuevo se olvide del filtro y edite el ticket de otro cliente.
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
    // Guardas comunes
    // ------------------------------------------------------------------

    /**
     * Empresa activa + ticket, o la respuesta de error ya montada.
     *
     * Devuelve la tupla [tid, ticket, error] en vez de lanzar una excepción para
     * que cada endpoint siga leyéndose de arriba abajo; y el ticket se busca
     * SIEMPRE acotado a la empresa porque el id llega por URL: sin ese filtro
     * bastaría con probar números para editar los tickets de otro cliente.
     */
    private function contexto($id): array
    {
        $tid = $this->tenantId();
        if (! $tid) {
            return [0, null, response()->json(['message' => 'Empresa no resuelta.'], 400)];
        }
        if (! $this->hay('innomax_tickets')) {
            return [$tid, null, response()->json(['message' => 'Ticket no encontrado.'], 404)];
        }

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $ticket = $this->scoped('innomax_tickets', $tid)->where('id', (int) $id)->first();
        if (! $ticket) {
            return [$tid, null, response()->json(['message' => 'Ticket no encontrado.'], 404)];
        }

        // Sin bitácora no se escribe NADA (regla 1 de la cabecera). Se prefiere
        // negar el cambio a guardarlo mudo: un ticket que cambió sin rastro es
        // peor que un ticket sin cambiar, porque nadie sabe que cambió.
        if (! $this->hay('innomax_ticket_historial')) {
            return [$tid, null, response()->json([
                'message' => 'La bitácora de incidencias no existe en esta instancia: no se puede registrar el cambio. Ejecuta las migraciones del módulo INNOMAX.',
            ], 422)];
        }

        return [$tid, $ticket, null];
    }

    /** Nombre de quien firma el movimiento; la tabla guarda el nombre, no el id. */
    private function usuario(Request $request): ?string
    {
        $u = $request->user();
        $n = $u ? trim((string) ($u->name ?? '')) : '';
        return $n !== '' ? mb_substr($n, 0, 120) : null;
    }

    /**
     * Escribe una línea de bitácora.
     *
     * Un movimiento que no cambia de estado (editar datos, asignar técnico,
     * añadir nota) escribe igualmente estado_anterior = estado_nuevo = el estado
     * vigente: la columna estado_nuevo es NOT NULL, y dejarla en el estado real
     * hace que la línea de tiempo siga leyéndose entera sin huecos ni saltos
     * inventados. Lo que cambió se cuenta en `nota`.
     */
    private function anotar(int $tid, int $ticketId, ?string $anterior, string $nuevo, ?string $nota, ?string $usuario): void
    {
        DB::table('innomax_ticket_historial')->insert([
            'company_id'      => $tid,
            'ticket_id'       => $ticketId,
            'estado_anterior' => $anterior,
            'estado_nuevo'    => $nuevo,
            'nota'            => ($nota !== null && trim($nota) !== '') ? trim($nota) : null,
            'usuario'         => $usuario,
            'created_at'      => now(),
            'updated_at'      => now(),
        ]);
    }

    /** 422 con el primer mensaje en `message` (es el que lee el toast del frontend). */
    private function invalido($v)
    {
        return response()->json([
            'message' => $v->errors()->first(),
            'errors'  => $v->errors()->toArray(),
        ], 422);
    }

    /**
     * Nombre legible de una fila de catálogo, para la bitácora.
     *
     * La bitácora se lee meses después: «Sede: 14 → 27» no le dice nada a nadie,
     * y los ids se reciclan si algún día se reimporta el catálogo. Se guarda el
     * nombre resuelto en el momento del cambio.
     */
    private function etiqueta(string $tabla, int $tid, $id): string
    {
        $id = (int) $id;
        if (! $id) return 'sin asignar';
        if (! $this->hay($tabla)) return "#$id";

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $f = $this->scoped($tabla, $tid)->where('id', $id)->first();
        $n = trim((string) ($f->nombre ?? ''));
        return $n !== '' ? $n : "#$id";
    }

    /** Devuelve la ficha recién guardada, con la misma forma que usa el frontend. */
    private function respuesta(int $tid, int $id, string $accion, string $detalle)
    {
        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $t = $this->scoped('innomax_tickets', $tid)->where('id', $id)->first([
            'id', 'numero', 'cliente_id', 'sede_id', 'sistema_id', 'equipo_id',
            'falla', 'descripcion', 'estado', 'prioridad', 'canal', 'numero_origen',
            'tecnico', 'abierto_at', 'created_at', 'cerrado_at',
        ]);

        return response()->json([
            'ok'      => true,
            'accion'  => $accion,
            'detalle' => $detalle,
            'id'      => $id,
            'numero'  => $t->numero ?? null,
            'ticket'  => $t,
        ]);
    }

    // ------------------------------------------------------------------
    // 1) Editar los datos de la incidencia
    // ------------------------------------------------------------------

    /**
     * POST /innomax/tickets/{id} — corrige sede, sistema, equipo, falla,
     * descripción y prioridad.
     *
     * Es una edición PARCIAL: solo se toca lo que venga en el cuerpo (`sometimes`
     * en las reglas y `has()` en el recorrido). Si se aplicaran todos los campos
     * siempre, abrir el formulario para cambiar la prioridad borraría la
     * descripción que dictó el cliente en cuanto el frontend no la mandara.
     */
    public function actualizar(Request $request, $id)
    {
        [$tid, $ticket, $error] = $this->contexto($id);
        if ($error) return $error;

        $v = Validator::make($request->all(), [
            'sede_id'     => 'sometimes|nullable|integer|min:1',
            'sistema_id'  => 'sometimes|nullable|integer|min:1',
            'equipo_id'   => 'sometimes|nullable|integer|min:1',
            'falla'       => 'sometimes|required|string|max:200',
            'descripcion' => 'sometimes|nullable|string|max:4000',
            'prioridad'   => 'sometimes|required|string|in:' . implode(',', self::PRIORIDADES),
            'nota'        => 'nullable|string|max:1000',
        ], [
            'falla.required'   => 'La falla no puede quedar vacía: es lo que identifica la incidencia en la bandeja.',
            'falla.max'        => 'La falla es demasiado larga (máximo 200 caracteres). El detalle va en la descripción.',
            'descripcion.max'  => 'La descripción es demasiado larga (máximo 4000 caracteres).',
            'prioridad.in'     => 'La prioridad debe ser baja, media o alta.',
            'prioridad.required' => 'Elige una prioridad.',
        ]);
        if ($v->fails()) return $this->invalido($v);

        $campos = [];   // columna => valor nuevo
        $partes = [];   // el «de qué a qué» que se escribe en la bitácora

        // Relaciones. Cada id se comprueba DENTRO de la empresa: un sede_id
        // válido de otro tenant colaría el ticket a la sede de otro cliente, y
        // el listado lo mostraría vacío porque su LEFT JOIN sí filtra empresa.
        // El artículo va en la tupla y no se deduce del rótulo: «La Sistema
        // seleccionada no existe» es el tipo de mensaje que hace dudar al usuario
        // de si el error es suyo o del sistema.
        $relaciones = [
            ['sede_id',    'innomax_sedes',    'Sede',    'La sede seleccionada'],
            ['sistema_id', 'innomax_sistemas', 'Sistema', 'El sistema seleccionado'],
            ['equipo_id',  'innomax_equipos',  'Equipo',  'El equipo seleccionado'],
        ];

        foreach ($relaciones as [$col, $tabla, $rotulo, $sujeto]) {
            if (! $request->has($col)) continue;

            $bruto = $request->input($col);
            $nuevo = ($bruto === null || $bruto === '') ? null : (int) $bruto;

            if ($nuevo !== null) {
                // company_id a mano: DB::table() no aplica el scope de Eloquent.
                $existe = $this->hay($tabla) && $this->scoped($tabla, $tid)->where('id', $nuevo)->exists();
                if (! $existe) {
                    return response()->json(['message' => "$sujeto no existe en esta empresa."], 422);
                }
            }

            $anterior = $ticket->$col === null ? null : (int) $ticket->$col;
            if ($anterior === $nuevo) continue;   // sin cambio real no se anota nada

            $campos[$col] = $nuevo;
            $partes[] = sprintf('%s: %s → %s', $rotulo,
                $this->etiqueta($tabla, $tid, $anterior),
                $this->etiqueta($tabla, $tid, $nuevo));
        }

        // Coherencia equipo↔sede con los valores YA resueltos (los nuevos si
        // vinieron, los guardados si no): un ticket que dice «sede Miraflores»
        // y apunta a una cámara instalada en San Isidro manda al técnico al
        // local equivocado, y el error solo se descubre estando allí.
        $sedeFinal   = array_key_exists('sede_id', $campos)   ? $campos['sede_id']   : ($ticket->sede_id === null ? null : (int) $ticket->sede_id);
        $equipoFinal = array_key_exists('equipo_id', $campos) ? $campos['equipo_id'] : ($ticket->equipo_id === null ? null : (int) $ticket->equipo_id);

        if ($equipoFinal && $sedeFinal && $this->hay('innomax_equipos')) {
            // company_id a mano: DB::table() no aplica el scope de Eloquent.
            $eq = $this->scoped('innomax_equipos', $tid)->where('id', $equipoFinal)->first();
            $sedeEquipo = isset($eq->sede_id) && $eq->sede_id !== null ? (int) $eq->sede_id : null;
            // Se admite el equipo sin sede (parque cargado a medias); solo se
            // rechaza la contradicción explícita.
            if ($sedeEquipo !== null && $sedeEquipo !== $sedeFinal) {
                return response()->json([
                    'message' => 'Ese equipo está instalado en ' . $this->etiqueta('innomax_sedes', $tid, $sedeEquipo)
                        . ', no en ' . $this->etiqueta('innomax_sedes', $tid, $sedeFinal)
                        . '. Corrige la sede o elige un equipo de esa sede.',
                ], 422);
            }
        }

        // Campos de texto y prioridad.
        $textos = [
            ['falla',       'Falla',       200],
            ['descripcion', 'Descripción', 4000],
            ['prioridad',   'Prioridad',   20],
        ];

        foreach ($textos as [$col, $rotulo, $largo]) {
            if (! $request->has($col)) continue;

            $bruto = $request->input($col);
            $nuevo = $bruto === null ? null : mb_substr(trim((string) $bruto), 0, $largo);
            if ($nuevo === '') $nuevo = null;

            $anterior = $ticket->$col === null ? null : (string) $ticket->$col;
            if ((string) $anterior === (string) $nuevo) continue;

            $campos[$col] = $nuevo;
            $partes[] = sprintf('%s: %s → %s', $rotulo,
                $this->recorte($anterior),
                $this->recorte($nuevo));
        }

        if (! $campos) {
            // Sin diferencias no se escribe bitácora: guardar el formulario sin
            // tocar nada llenaría la línea de tiempo de líneas idénticas y
            // taparía los movimientos que sí importan.
            return response()->json([
                'ok' => true, 'id' => (int) $ticket->id, 'numero' => $ticket->numero ?? null,
                'sin_cambios' => true, 'message' => 'No había nada que cambiar.',
            ]);
        }

        $campos['updated_at'] = now();
        $estado  = (string) ($ticket->estado ?? '');
        $libre   = trim((string) $request->input('nota', ''));
        $nota    = implode(' · ', $partes) . ($libre !== '' ? ' — ' . $libre : '');
        $usuario = $this->usuario($request);

        // Cambio y bitácora en la MISMA transacción: si la línea de historial
        // falla, el ticket no se mueve. Un cambio sin rastro no se puede auditar
        // ni deshacer, y aquí es justo lo que se está prometiendo al cliente.
        DB::transaction(function () use ($tid, $ticket, $campos, $estado, $nota, $usuario) {
            $this->scoped('innomax_tickets', $tid)->where('id', $ticket->id)->update($campos);
            $this->anotar($tid, (int) $ticket->id, $estado, $estado, $nota, $usuario);
        });

        return $this->respuesta($tid, (int) $ticket->id, 'actualizado', $nota);
    }

    /** Texto para la bitácora: recortado, porque la nota resume el cambio, no lo copia entero. */
    private function recorte(?string $v, int $max = 90): string
    {
        $v = trim((string) $v);
        if ($v === '') return 'vacío';
        return mb_strlen($v) > $max ? mb_substr($v, 0, $max) . '…' : $v;
    }

    // ------------------------------------------------------------------
    // 2) Técnico
    // ------------------------------------------------------------------

    /**
     * POST /innomax/tickets/{id}/tecnico — asigna o libera al responsable.
     *
     * El técnico se guarda en la columna del ticket (es el dato que hay que ver
     * de un vistazo en la bandeja) Y en la bitácora (para saber quién la tenía
     * cuando se demoró). Antes de este endpoint el panel lo metía dentro de la
     * nota del cambio de estado, así que la columna `tecnico` quedaba siempre
     * vacía y no se podía filtrar «lo mío» por ninguna parte.
     *
     * Se admite vaciarlo (mandar cadena vacía o null): un técnico que renuncia o
     * se va de baja tiene que poder soltar sus tickets sin cerrarlos.
     */
    public function asignarTecnico(Request $request, $id)
    {
        [$tid, $ticket, $error] = $this->contexto($id);
        if ($error) return $error;

        $v = Validator::make($request->all(), [
            'tecnico' => 'present|nullable|string|max:120',
            'nota'    => 'nullable|string|max:1000',
        ], [
            'tecnico.present' => 'Falta el campo del técnico.',
            'tecnico.max'     => 'El nombre del técnico es demasiado largo (máximo 120 caracteres).',
        ]);
        if ($v->fails()) return $this->invalido($v);

        $nuevo    = trim((string) $request->input('tecnico', ''));
        $nuevo    = $nuevo !== '' ? $nuevo : null;
        $anterior = trim((string) ($ticket->tecnico ?? ''));
        $anterior = $anterior !== '' ? $anterior : null;

        if ($anterior === $nuevo) {
            return response()->json([
                'ok' => true, 'id' => (int) $ticket->id, 'numero' => $ticket->numero ?? null,
                'tecnico' => $nuevo, 'sin_cambios' => true,
                'message' => 'La incidencia ya estaba asignada a esa persona.',
            ]);
        }

        $estado  = (string) ($ticket->estado ?? '');
        $libre   = trim((string) $request->input('nota', ''));
        $nota    = $nuevo === null
            ? 'Asignación liberada (antes: ' . $anterior . ')'
            : 'Técnico: ' . ($anterior ?? 'sin asignar') . ' → ' . $nuevo;
        if ($libre !== '') $nota .= ' — ' . $libre;
        $usuario = $this->usuario($request);

        DB::transaction(function () use ($tid, $ticket, $nuevo, $estado, $nota, $usuario) {
            $this->scoped('innomax_tickets', $tid)->where('id', $ticket->id)
                ->update(['tecnico' => $nuevo, 'updated_at' => now()]);
            $this->anotar($tid, (int) $ticket->id, $estado, $estado, $nota, $usuario);
        });

        // Innomax Pase (módulo Notificaciones): avisa al cliente por WhatsApp
        // que su ticket ya tiene técnico. Solo con la licencia activa, solo si
        // hay a quién avisar (numero_origen), y NUNCA bloquea la respuesta.
        $this->avisarCliente($tid, $ticket, $nuevo === null
            ? null   // liberar la asignación no se anuncia: sería alarmar sin noticia
            : "🛡️ Tu ticket *{$ticket->numero}* ya tiene técnico asignado: *{$nuevo}*. Te avisaremos cuando esté resuelto.");

        return $this->respuesta($tid, (int) $ticket->id, 'tecnico', $nota);
    }

    // ------------------------------------------------------------------
    // 3) Nota suelta
    // ------------------------------------------------------------------

    /**
     * POST /innomax/tickets/{id}/nota — apunta algo sin mover el ticket.
     *
     * Es el hueco que faltaba: «el cliente no abrió el local», «falta el
     * repuesto, llega el jueves». Hasta ahora la única forma de escribir en la
     * bitácora era cambiar de estado, así que o se inventaba un cambio de estado
     * falso para poder dejar el comentario, o el dato se perdía en un WhatsApp
     * interno donde nadie lo vuelve a encontrar.
     */
    public function agregarNota(Request $request, $id)
    {
        [$tid, $ticket, $error] = $this->contexto($id);
        if ($error) return $error;

        $v = Validator::make($request->all(), [
            'nota' => 'required|string|min:3|max:2000',
        ], [
            'nota.required' => 'Escribe la nota.',
            'nota.min'      => 'La nota es demasiado corta para que se entienda después.',
            'nota.max'      => 'La nota es demasiado larga (máximo 2000 caracteres).',
        ]);
        if ($v->fails()) return $this->invalido($v);

        $estado = (string) ($ticket->estado ?? '');
        $nota   = trim((string) $request->input('nota'));

        // Solo bitácora: el ticket no cambia, así que tampoco se toca su
        // updated_at (movería el ticket en cualquier orden por modificación sin
        // que nada haya cambiado en él).
        $this->anotar($tid, (int) $ticket->id, $estado, $estado, $nota, $this->usuario($request));

        return $this->respuesta($tid, (int) $ticket->id, 'nota', $nota);
    }

    // ------------------------------------------------------------------
    // 4) Cierre
    // ------------------------------------------------------------------

    /**
     * POST /innomax/tickets/{id}/cerrar — resuelve la incidencia con su solución.
     *
     * Endpoint aparte del cambio de estado genérico a propósito: el cierre es el
     * único movimiento que EXIGE contenido. Pasar a «resuelta» por el selector
     * de estados dejaba cerrar con la nota vacía, y el resultado era un parque
     * de tickets resueltos que no explican nada.
     *
     * La solución se guarda en la bitácora, que es donde vive el relato del
     * ticket. Si algún día el esquema añade innomax_tickets.solucion, se escribe
     * también allí (guarda con hasColumn) para poder listarla sin recorrer el
     * historial; mientras no exista, no se pierde nada.
     */
    public function cerrar(Request $request, $id)
    {
        [$tid, $ticket, $error] = $this->contexto($id);
        if ($error) return $error;

        $v = Validator::make($request->all(), [
            'solucion' => 'required|string|min:' . self::MIN_SOLUCION . '|max:4000',
            'tecnico'  => 'nullable|string|max:120',
        ], [
            'solucion.required' => 'Describe qué se hizo para resolverla: sin eso el ticket cerrado no sirve de historial.',
            'solucion.min'      => 'Explica la solución con algo más de detalle (mínimo ' . self::MIN_SOLUCION . ' caracteres).',
            'solucion.max'      => 'La solución es demasiado larga (máximo 4000 caracteres).',
            'tecnico.max'       => 'El nombre del técnico es demasiado largo (máximo 120 caracteres).',
        ]);
        if ($v->fails()) return $this->invalido($v);

        $anterior = (string) ($ticket->estado ?? '');
        if ($anterior === self::ESTADO_CERRADO) {
            // Cerrar dos veces re-sellaría cerrado_at y falsearía el tiempo de
            // atención hacia arriba. Para añadir información a un ticket ya
            // cerrado está la nota; para volver a trabajarlo, reabrir.
            return response()->json([
                'message' => 'La incidencia ya está resuelta. Si hay algo más que contar, añade una nota; si hay que volver a intervenir, reábrela.',
            ], 422);
        }

        $solucion = trim((string) $request->input('solucion'));
        $tecnico  = trim((string) $request->input('tecnico', ''));

        $cambios = [
            'estado'     => self::ESTADO_CERRADO,
            'cerrado_at' => now(),      // el sello del cierre (regla 2 de la cabecera)
            'updated_at' => now(),
        ];
        if ($tecnico !== '') $cambios['tecnico'] = mb_substr($tecnico, 0, 120);

        // Columna opcional: si el esquema la tiene, la solución también queda en
        // el ticket; si no, vive solo en la bitácora y el módulo funciona igual.
        if (Schema::hasColumn('innomax_tickets', 'solucion')) {
            $cambios['solucion'] = $solucion;
        }

        $nota = 'Solución: ' . $solucion
            . ($tecnico !== '' ? ' — Cerrada por ' . $tecnico : '');
        $usuario = $this->usuario($request);

        DB::transaction(function () use ($tid, $ticket, $cambios, $anterior, $nota, $usuario) {
            $this->scoped('innomax_tickets', $tid)->where('id', $ticket->id)->update($cambios);
            $this->anotar($tid, (int) $ticket->id, $anterior, self::ESTADO_CERRADO, $nota, $usuario);
        });

        // Innomax Pase (módulo Notificaciones): el cierre sí es noticia.
        $this->avisarCliente($tid, $ticket,
            "✅ Tu ticket *{$ticket->numero}* fue resuelto. Si la falla persiste, responde este mensaje y lo reabrimos.");

        return $this->respuesta($tid, (int) $ticket->id, 'cerrado', $nota);
    }

    // ------------------------------------------------------------------
    // 5) Reapertura
    // ------------------------------------------------------------------

    /**
     * POST /innomax/tickets/{id}/reabrir — la falla volvió.
     *
     * Se reabre el MISMO ticket en vez de crear uno nuevo porque la reincidencia
     * es el dato que se le cobra al cliente y el que decide si un equipo hay que
     * cambiarlo: con un ticket nuevo cada vez, tres visitas por la misma cámara
     * se ven como tres incidencias distintas y el patrón no aparece por ningún
     * lado.
     *
     * Exige motivo: reabrir sin decir por qué borra el cierre anterior y deja la
     * bitácora contando que el ticket «volvió a pendiente» porque sí.
     */
    public function reabrir(Request $request, $id)
    {
        [$tid, $ticket, $error] = $this->contexto($id);
        if ($error) return $error;

        // El destino no puede ser el estado cerrado: se está reabriendo.
        $destinos = array_values(array_filter(self::ESTADOS, fn ($e) => $e !== self::ESTADO_CERRADO));

        $v = Validator::make($request->all(), [
            'motivo' => 'required|string|min:3|max:2000',
            'estado' => 'nullable|string|in:' . implode(',', $destinos),
        ], [
            'motivo.required' => 'Explica por qué se reabre: es lo que justifica anular el cierre anterior.',
            'motivo.min'      => 'El motivo es demasiado corto.',
            'motivo.max'      => 'El motivo es demasiado largo (máximo 2000 caracteres).',
            'estado.in'       => 'Al reabrir, el estado debe ser uno de: ' . implode(', ', $destinos) . '.',
        ]);
        if ($v->fails()) return $this->invalido($v);

        $anterior = (string) ($ticket->estado ?? '');
        if ($anterior !== self::ESTADO_CERRADO) {
            return response()->json([
                'message' => 'Esta incidencia no está cerrada: sigue abierta. Usa el cambio de estado si quieres moverla.',
            ], 422);
        }

        $nuevo  = trim((string) $request->input('estado', '')) ?: 'pendiente';
        $motivo = trim((string) $request->input('motivo'));

        $cambios = [
            'estado'     => $nuevo,
            // Se LIMPIA el sello (regla 2): con la fecha de cierre vieja el
            // ticket contaría abierto y con hora de cierre anterior, y el tiempo
            // de atención saldría negativo en cualquier reporte.
            'cerrado_at' => null,
            'updated_at' => now(),
        ];
        // abierto_at NO se toca: es cuándo se reportó la falla original, y es la
        // fecha contra la que se mide el SLA de toda la incidencia.

        $nota    = 'Reapertura: ' . $motivo;
        $usuario = $this->usuario($request);

        DB::transaction(function () use ($tid, $ticket, $cambios, $anterior, $nuevo, $nota, $usuario) {
            $this->scoped('innomax_tickets', $tid)->where('id', $ticket->id)->update($cambios);
            $this->anotar($tid, (int) $ticket->id, $anterior, $nuevo, $nota, $usuario);
        });

        return $this->respuesta($tid, (int) $ticket->id, 'reabierto', $nota);
    }
    /**
     * Aviso al cliente del ticket por WhatsApp (Innomax Pase). Mejor no avisar
     * que tumbar la operación: cualquier tropiezo queda en el log y ya.
     */
    private function avisarCliente(int $tid, $ticket, ?string $texto): void
    {
        if ($texto === null || ! Pase::activa($tid)) return;
        $numero = preg_replace('/\D/', '', (string) ($ticket->numero_origen ?? ''));
        if ($numero === '') return;   // ticket manual, sin canal de vuelta
        try {
            WhatsApp::enviar($tid, $numero, $texto);
        } catch (\Throwable $e) {
            Log::warning("Innomax Pase: no se pudo avisar al {$numero} del ticket {$ticket->numero}: " . $e->getMessage());
        }
    }

}
