<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\Rule;

/**
 * InnomaxOperacionController — la mitad de ESCRITURA del módulo INNOMAX.
 *
 * InnomaxController es de solo lectura (resumen, listados, catálogos y un único
 * cambio de estado del ticket). Todo lo que aquí se añade es lo que convierte
 * ese panel en una herramienta de trabajo: programar y cerrar visitas de
 * mantenimiento con su informe, registrar la entrega de un proyecto —que es lo
 * que dispara el aviso de garantía—, administrar a los técnicos y medir la
 * operación.
 *
 * Va en un controlador aparte y no dentro de InnomaxController por dos razones
 * concretas: aquel ya pasa de 690 líneas y son responsabilidades distintas
 * (leer un tablero vs. mutar datos con reglas de negocio), y porque separar la
 * escritura deja evidente en `routes/api.php` qué endpoints modifican datos.
 *
 * Los helpers de aislamiento (tenantId/scoped/hay) están DUPLICADOS a propósito:
 * en InnomaxController son `private`, así que no se heredan. Copiarlos es
 * preferible a relajar su visibilidad, porque son la barrera multi-tenant y
 * cualquiera que los toque debe verlos junto al código que los usa.
 *
 * REGLA QUE ATRAVIESA TODO EL FICHERO: DB::table() NO aplica el scope de
 * Eloquent. El company_id sale SIEMPRE del tenant resuelto (app('tenant')),
 * nunca del request, y se filtra a mano en cada consulta y dentro de cada join.
 *
 * Y la otra: si un dato no está, se devuelve null y se explica por qué. Ningún
 * indicador de este fichero se rellena con una estimación; un tiempo medio de
 * respuesta inventado se toma por real y se firma un SLA encima.
 */
class InnomaxOperacionController extends Controller
{
    /** Ver InnomaxController::ESTADOS — 'resuelta' es femenino y es el terminal. */
    private const ESTADO_TICKET_CERRADO = 'resuelta';

    /**
     * Estados de una visita de mantenimiento.
     *
     * El panel deduce "Realizado" y "Vencido" de las FECHAS (realizado_at y
     * programado_para), no de esta columna. Así que 'estado' solo aporta lo que
     * las fechas no pueden decir: que la visita se canceló y por tanto no debe
     * contar como incumplimiento en el reporte.
     */
    private const ESTADOS_MANT = ['programado', 'realizado', 'cancelado'];

    /** Tipos de visita. Mismo vocabulario que el default de la migración. */
    private const TIPOS_MANT = ['preventivo', 'correctivo'];

    /** Los clientes viven en `customers`; no existe innomax_clientes (ver InnomaxController). */
    private const T_CLIENTES  = 'customers';
    private const COL_CLIENTE = 'customer_name';

    /**
     * Roles que el sistema de permisos conoce (RolePermissionController::DEFAULTS).
     *
     * No se inventa un rol 'tecnico': un rol que no está en esa tabla no tiene
     * ninguna vista asignada y el usuario entraría a un sistema en blanco. Si la
     * empresa quiere un rol propio, lo crea en «Usuarios y roles» (queda en
     * role_permissions) y este controlador lo acepta automáticamente —ver
     * rolesPermitidos().
     */
    private const ROLES_BASE = ['admin', 'farmaceutico', 'vendedor', 'compras', 'visualizador'];

    /**
     * Tope de filas que se traen para calcular un reporte.
     *
     * Los promedios se calculan en PHP y no con EXTRACT(EPOCH…) para no atarse a
     * PostgreSQL, pero eso obliga a traer las filas: el tope evita que un tenant
     * con años de historia se lleve la memoria del proceso por delante. Cuando
     * se alcanza, el reporte lo DICE en 'truncado' en vez de devolver una media
     * calculada sobre un trozo arbitrario sin avisar.
     */
    private const MAX_FILAS_REPORTE = 20000;

    /** Meses de garantía de un proyecto entregado (ver registrarEntrega). */
    private const MESES_GARANTIA = 12;
    private const MESES_AVISO    = 11;

    // ==================================================================
    // Helpers de aislamiento y utilidades
    // ==================================================================

    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    /**
     * Consulta ya acotada a la empresa activa.
     *
     * DB::table() no aplica el scope de Eloquent: el where company_id va aquí y
     * no en cada llamada, para que un método nuevo no se olvide del filtro y
     * escriba sobre los datos de otro cliente.
     */
    private function scoped(string $tabla, int $tid, ?string $alias = null)
    {
        $from = $alias ? "$tabla as $alias" : $tabla;
        return DB::table($from)->where(($alias ?: $tabla) . '.company_id', $tid);
    }

    /** Tabla ausente = módulo no migrado en esta instancia; no es un error del usuario. */
    private function hay(string $tabla): bool
    {
        return Schema::hasTable($tabla);
    }

    /** 400 estándar cuando el middleware de tenant no resolvió empresa. */
    private function sinEmpresa()
    {
        return response()->json(['message' => 'Empresa no resuelta.'], 400);
    }

    /**
     * 501 cuando la tabla no existe todavía.
     *
     * Se distingue del 500 a propósito: "no instalado" es una instancia sin
     * migrar (acción: correr migrate), no un fallo de código.
     */
    private function noInstalado(string $que)
    {
        return response()->json(['message' => "El módulo de $que no está instalado en esta instancia."], 501);
    }

    /** 422 con el primer mensaje en español arriba: es lo que lee el toast del frontend. */
    private function fallo(\Illuminate\Contracts\Validation\Validator $v)
    {
        return response()->json([
            'message' => $v->errors()->first(),
            'errors'  => $v->errors()->toArray(),
        ], 422);
    }

    /** No hay flag is_admin en `users`: admin es exactamente role === 'admin'. */
    private function esAdmin(Request $request): bool
    {
        return (string) ($request->user()->role ?? '') === 'admin';
    }

    /**
     * Filtra un array de columna=>valor dejando solo las que la tabla TIENE.
     *
     * Existen instancias con las tablas INNOMAX creadas por la migración vieja y
     * sin las columnas que añade 2026_08_28_003100 (notas, informe_*). Sin este
     * filtro, guardar allí revienta con "column does not exist" y el técnico
     * pierde el parte que acaba de escribir; con él, se guarda lo que sí cabe.
     */
    private function soloColumnas(string $tabla, array $fila): array
    {
        return array_filter(
            $fila,
            fn ($col) => Schema::hasColumn($tabla, $col),
            ARRAY_FILTER_USE_KEY
        );
    }

    /**
     * ¿Ese id de sede/sistema/equipo/cliente es de ESTA empresa?
     *
     * Los ids llegan por el body, así que sin esta comprobación un request
     * manipulado colgaría una visita de la sede de otro cliente y ese cliente la
     * vería en su panel. Un id vacío es válido (todas estas relaciones son
     * nullable: se puede programar una visita antes de saber a qué equipo va).
     */
    private function perteneceAlTenant(string $tabla, ?int $id, int $tid): bool
    {
        if (! $id) return true;
        if (! $this->hay($tabla)) return false;
        return DB::table($tabla)->where('id', $id)->where('company_id', $tid)->exists();
    }

    /** Comprueba de golpe las relaciones de un mantenimiento/proyecto. Devuelve el error o null. */
    private function validarRelaciones(Request $request, int $tid, array $campos): ?array
    {
        $tablas = [
            'cliente_id' => [self::T_CLIENTES, 'El cliente indicado'],
            'sede_id'    => ['innomax_sedes', 'La sede indicada'],
            'sistema_id' => ['innomax_sistemas', 'El sistema indicado'],
            'equipo_id'  => ['innomax_equipos', 'El equipo indicado'],
        ];

        foreach ($campos as $campo) {
            $id = (int) $request->input($campo, 0);
            if ($id <= 0) continue;

            [$tabla, $etiqueta] = $tablas[$campo];
            if (! $this->perteneceAlTenant($tabla, $id, $tid)) {
                return [$campo, "$etiqueta no existe o no pertenece a esta empresa."];
            }
        }

        return null;
    }

    /** Id de relación tal cual se guarda: 0/'' se normaliza a null, no a 0. */
    private function relacion(Request $request, string $campo): ?int
    {
        $v = (int) $request->input($campo, 0);
        return $v > 0 ? $v : null;
    }

    /** Fecha tolerante: null si viene vacía o ilegible, para no reventar el guardado. */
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

    // ==================================================================
    // 1) MANTENIMIENTOS — programar, cerrar y borrar una visita
    // ==================================================================

    /**
     * POST /innomax/mantenimientos            (alta)
     * PUT  /innomax/mantenimientos/{id}       (edición)
     *
     * Un mismo método para los dos verbos: el formulario del panel es idéntico y
     * duplicarlo garantizaba que una validación nueva se añadiera solo en uno.
     *
     * `programado_para` es obligatorio aunque la columna sea nullable: una visita
     * sin fecha no entra en la agenda, no vence nunca y no cuenta en el reporte
     * de cumplimiento; es decir, se guarda y desaparece.
     */
    public function guardarMantenimiento(Request $request, $id = null)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinEmpresa();
        if (! $this->hay('innomax_mantenimientos')) return $this->noInstalado('mantenimientos');

        $v = Validator::make($request->all(), [
            'tipo'            => ['nullable', 'string', Rule::in(self::TIPOS_MANT)],
            'descripcion'     => 'nullable|string|max:255',
            'programado_para' => 'required|date',
            'tecnico'         => 'nullable|string|max:120',
            'notas'           => 'nullable|string|max:4000',
            'estado'          => ['nullable', 'string', Rule::in(self::ESTADOS_MANT)],
            'cliente_id'      => 'nullable|integer',
            'sede_id'         => 'nullable|integer',
            'sistema_id'      => 'nullable|integer',
            'equipo_id'       => 'nullable|integer',
        ], [
            'programado_para.required' => 'Indica para qué día se programa la visita.',
            'programado_para.date'     => 'La fecha programada no es una fecha válida.',
            'tipo.in'                  => 'El tipo de mantenimiento debe ser preventivo o correctivo.',
            'estado.in'                => 'El estado del mantenimiento no es válido.',
            'descripcion.max'          => 'La descripción no puede pasar de 255 caracteres.',
            'tecnico.max'              => 'El nombre del técnico es demasiado largo.',
        ]);
        if ($v->fails()) return $this->fallo($v);

        if ($err = $this->validarRelaciones($request, $tid, ['cliente_id', 'sede_id', 'sistema_id', 'equipo_id'])) {
            return response()->json(['message' => $err[1], 'errors' => [$err[0] => [$err[1]]]], 422);
        }

        $fila = $this->soloColumnas('innomax_mantenimientos', [
            'tipo'            => (string) $request->input('tipo', 'preventivo'),
            'descripcion'     => $request->filled('descripcion') ? trim((string) $request->input('descripcion')) : null,
            'programado_para' => $this->fecha($request->input('programado_para'))->toDateString(),
            'tecnico'         => $request->filled('tecnico') ? trim((string) $request->input('tecnico')) : null,
            'notas'           => $request->filled('notas') ? trim((string) $request->input('notas')) : null,
            'cliente_id'      => $this->relacion($request, 'cliente_id'),
            'sede_id'         => $this->relacion($request, 'sede_id'),
            'sistema_id'      => $this->relacion($request, 'sistema_id'),
            'equipo_id'       => $this->relacion($request, 'equipo_id'),
            'updated_at'      => now(),
        ]);

        if ($id) {
            // company_id a mano: el id viene de la URL y sin el filtro se
            // editaría la visita de otra empresa que comparta el número interno.
            $actual = $this->scoped('innomax_mantenimientos', $tid)->where('id', (int) $id)->first();
            if (! $actual) return response()->json(['message' => 'Mantenimiento no encontrado.'], 404);

            // El estado solo se toca si el formulario lo manda: el cierre lo hace
            // marcarRealizado() y una edición de la descripción no debe revertirlo.
            if ($request->filled('estado')) {
                $fila['estado'] = (string) $request->input('estado');
            }

            $this->scoped('innomax_mantenimientos', $tid)->where('id', (int) $id)->update($fila);

            return response()->json([
                'ok'     => true,
                'creado' => false,
                'id'     => (int) $id,
                'item'   => $this->filaMantenimiento($tid, (int) $id),
            ]);
        }

        $fila['company_id'] = $tid;                                   // del tenant, jamás del request
        $fila['estado']     = (string) $request->input('estado', 'programado');
        $fila['created_at'] = now();
        $fila = $this->soloColumnas('innomax_mantenimientos', $fila);

        $nuevo = (int) DB::table('innomax_mantenimientos')->insertGetId($fila);

        return response()->json([
            'ok'     => true,
            'creado' => true,
            'id'     => $nuevo,
            'item'   => $this->filaMantenimiento($tid, $nuevo),
        ], 201);
    }

    /**
     * POST /innomax/mantenimientos/{id}/realizado — cierra la visita.
     *
     * Acepta multipart: si viene el fichero `informe`, se sube y se guarda su
     * RUTA (nunca el binario: un PDF de 8 MB por visita haría impagable el dump).
     *
     * `realizado_at` se guarda aparte de `programado_para` porque es la única
     * forma de medir cumplimiento: si se sobrescribiera una sola fecha, toda
     * visita parecería puntual.
     */
    public function marcarRealizado(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinEmpresa();
        if (! $this->hay('innomax_mantenimientos')) return $this->noInstalado('mantenimientos');

        $v = Validator::make($request->all(), [
            'realizado_at' => 'nullable|date',
            'tecnico'      => 'nullable|string|max:120',
            'notas'        => 'nullable|string|max:4000',
            'informe'      => 'nullable|file|max:10240',   // 10 MB, en KB como manda Laravel
        ], [
            'realizado_at.date' => 'La fecha de realización no es una fecha válida.',
            'informe.file'      => 'El informe debe ser un archivo.',
            'informe.max'       => 'El informe no puede pesar más de 10 MB.',
            'tecnico.max'       => 'El nombre del técnico es demasiado largo.',
        ]);
        if ($v->fails()) return $this->fallo($v);

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $m = $this->scoped('innomax_mantenimientos', $tid)->where('id', (int) $id)->first();
        if (! $m) return response()->json(['message' => 'Mantenimiento no encontrado.'], 404);

        $realizado = $this->fecha($request->input('realizado_at')) ?: now();

        // Una visita "realizada" mañana es un dedazo en el datepicker, y ese dato
        // envenena el cumplimiento (sale puntual algo que aún no ha ocurrido).
        if ($realizado->greaterThan(now()->endOfDay())) {
            return response()->json([
                'message' => 'No se puede marcar como realizada una visita con fecha futura.',
                'errors'  => ['realizado_at' => ['La fecha de realización no puede ser posterior a hoy.']],
            ], 422);
        }

        $cambios = [
            'realizado_at' => $realizado,
            'estado'       => 'realizado',
            'updated_at'   => now(),
        ];

        if ($request->filled('tecnico')) $cambios['tecnico'] = trim((string) $request->input('tecnico'));
        if ($request->filled('notas'))   $cambios['notas']   = trim((string) $request->input('notas'));

        $informe = null;
        if ($request->hasFile('informe')) {
            $informe = $this->guardarInforme($request->file('informe'));
            $cambios['informe_ruta']   = $informe['ruta'];
            $cambios['informe_disk']   = $informe['disk'];
            $cambios['informe_nombre'] = $informe['nombre'];
            $cambios['informe_mime']   = $informe['mime'];
        }

        $this->scoped('innomax_mantenimientos', $tid)
            ->where('id', (int) $id)
            ->update($this->soloColumnas('innomax_mantenimientos', $cambios));

        return response()->json([
            'ok'           => true,
            'id'           => (int) $id,
            'realizado_at' => $realizado->toDateTimeString(),
            'informe'      => $informe,
            'item'         => $this->filaMantenimiento($tid, (int) $id),
        ]);
    }

    /**
     * Sube el informe al almacenamiento y devuelve sus metadatos.
     *
     * Intenta s3 (MinIO) y CAE a `local` si no responde, igual que
     * InventoryAdvancedController@uploadAttachment: que MinIO esté caído no
     * puede impedir cerrar una visita en campo. El disco elegido se guarda
     * porque sin él la descarga tendría que adivinar dónde acabó el fichero.
     */
    private function guardarInforme($archivo): array
    {
        $carpeta = 'innomax/informes/' . date('Y/m');

        $disk = 's3';
        try {
            $ruta = $archivo->store($carpeta, 's3');
        } catch (\Throwable $e) {
            $disk = 'local';
            $ruta = $archivo->store($carpeta, 'local');
        }

        // La URL pública solo tiene sentido en s3; en local la ruta no es
        // servible por el navegador y se devuelve null antes que un enlace roto.
        $url = null;
        if ($disk === 's3') {
            try { $url = Storage::disk('s3')->url($ruta); } catch (\Throwable $e) { $url = null; }
        }

        return [
            'ruta'   => $ruta,
            'disk'   => $disk,
            'nombre' => $archivo->getClientOriginalName(),
            'mime'   => $archivo->getMimeType(),
            'tamano' => $archivo->getSize(),
            'url'    => $url,
        ];
    }

    /**
     * POST /innomax/mantenimientos/{id}/informe — adjunta el parte a una visita.
     *
     * Existe aparte de marcarRealizado porque la vista sube el archivo en una
     * SEGUNDA llamada: si el multipart falla (la foto pesa, la red del local es
     * la del cliente), la visita ya quedó sellada y el técnico reintenta solo el
     * archivo. Metiéndolo dentro del «realizar» el reintento volvería a escribir
     * realizado_at y el cumplimiento contaría dos cierres de la misma visita.
     *
     * También sirve para REEMPLAZAR un informe: se pisa la ruta y el fichero
     * anterior se queda en el almacén a propósito —mismo criterio que el borrado
     * del mantenimiento—, porque un parte firmado no se recupera si se borra por
     * error y unos KB huérfanos no hacen daño.
     *
     * El campo se llama `file`, como en todo el resto del sistema
     * (InventoryAdvancedController@uploadAttachment, el importador de equipos);
     * se acepta `informe` como alias porque es el nombre que usa el multipart de
     * marcarRealizado y quien pruebe con curl copiará ese.
     */
    public function subirInforme(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinEmpresa();
        if (! $this->hay('innomax_mantenimientos')) return $this->noInstalado('mantenimientos');

        $campo = $request->hasFile('file') ? 'file' : 'informe';

        $v = Validator::make($request->all(), [
            $campo => 'required|file|max:10240',   // 10 MB, en KB como manda Laravel
        ], [
            $campo . '.required' => 'Adjunta el archivo del informe.',
            $campo . '.file'     => 'El informe debe ser un archivo.',
            $campo . '.max'      => 'El informe no puede pesar más de 10 MB.',
        ]);
        if ($v->fails()) return $this->fallo($v);

        // company_id a mano: DB::table() no aplica el scope de Eloquent y el id
        // llega por la URL — sin el filtro se adjuntaría al parte de otra empresa.
        $m = $this->scoped('innomax_mantenimientos', $tid)->where('id', (int) $id)->first();
        if (! $m) return response()->json(['message' => 'Mantenimiento no encontrado.'], 404);

        $informe = $this->guardarInforme($request->file($campo));

        $this->scoped('innomax_mantenimientos', $tid)
            ->where('id', (int) $id)
            ->update($this->soloColumnas('innomax_mantenimientos', [
                'informe_ruta'   => $informe['ruta'],
                'informe_disk'   => $informe['disk'],
                'informe_nombre' => $informe['nombre'],
                'informe_mime'   => $informe['mime'],
                'updated_at'     => now(),
            ]));

        return response()->json([
            'ok'      => true,
            'id'      => (int) $id,
            'informe' => $informe,
            'item'    => $this->filaMantenimiento($tid, (int) $id),
        ]);
    }

    /**
     * GET /innomax/mantenimientos/{id}/informe — devuelve el PDF/foto del parte.
     *
     * Sin este endpoint, `informe_ruta` es una ruta que nadie puede abrir: el
     * informe quedaba subido y perdido. Se sirve desde el backend y no con un
     * enlace directo al bucket porque el parte lleva la dirección de la sede del
     * cliente y el bucket no distingue tenants.
     */
    public function descargarInforme(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinEmpresa();
        if (! $this->hay('innomax_mantenimientos')) return $this->noInstalado('mantenimientos');

        // company_id a mano: sin él, el id de otra empresa descarga su informe.
        $m = $this->scoped('innomax_mantenimientos', $tid)->where('id', (int) $id)->first();
        if (! $m) return response()->json(['message' => 'Mantenimiento no encontrado.'], 404);

        $ruta = (string) ($m->informe_ruta ?? '');
        if ($ruta === '') return response()->json(['message' => 'Este mantenimiento no tiene informe adjunto.'], 404);

        // Instancias sin la columna informe_disk (migración vieja): se prueban
        // los dos discos en vez de fallar, que es lo que hacía la subida.
        $discos = ! empty($m->informe_disk) ? [(string) $m->informe_disk] : ['s3', 'local'];

        foreach ($discos as $disk) {
            try {
                if (! Storage::disk($disk)->exists($ruta)) continue;
                $bin = Storage::disk($disk)->get($ruta);
            } catch (\Throwable $e) {
                continue;
            }

            $nombre = (string) ($m->informe_nombre ?? '') ?: basename($ruta);

            return response()->make($bin, 200, [
                'Content-Type'        => (string) ($m->informe_mime ?? '') ?: 'application/octet-stream',
                'Content-Disposition' => 'attachment; filename="' . str_replace('"', '', $nombre) . '"',
            ]);
        }

        return response()->json(['message' => 'El informe está registrado pero el archivo no se encuentra en el almacenamiento.'], 404);
    }

    /**
     * DELETE /innomax/mantenimientos/{id}
     *
     * Borra la fila pero NO el fichero del informe: quitar la fila es reversible
     * a mano (se vuelve a programar), borrar el binario no. Un adjunto huérfano
     * ocupa unos KB; un parte de servicio borrado por error no se recupera.
     */
    public function eliminarMantenimiento(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinEmpresa();
        if (! $this->hay('innomax_mantenimientos')) return $this->noInstalado('mantenimientos');

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $m = $this->scoped('innomax_mantenimientos', $tid)->where('id', (int) $id)->first();
        if (! $m) return response()->json(['message' => 'Mantenimiento no encontrado.'], 404);

        $this->scoped('innomax_mantenimientos', $tid)->where('id', (int) $id)->delete();

        return response()->json([
            'ok'      => true,
            'deleted' => true,
            'id'      => (int) $id,
            // Se avisa de que el adjunto sigue en el almacenamiento: el usuario
            // que borra "para limpiar" tiene derecho a saber qué queda.
            'informe_conservado' => ! empty($m->informe_ruta),
        ]);
    }

    /**
     * Una fila de la agenda con los nombres ya resueltos.
     *
     * Se devuelve tras guardar para que el panel actualice la fila en sitio sin
     * recargar los 300 mantenimientos; los joins evitan el N+1 de pedir sede y
     * sistema por separado.
     */
    private function filaMantenimiento(int $tid, int $id)
    {
        // company_id a mano sobre el alias m: los joins repiten la columna.
        $q = $this->scoped('innomax_mantenimientos', $tid, 'm')
            ->where('m.id', $id)
            ->select([
                'm.id', 'm.cliente_id', 'm.sede_id', 'm.sistema_id', 'm.equipo_id',
                'm.tipo', 'm.descripcion', 'm.programado_para', 'm.realizado_at',
                'm.estado', 'm.tecnico', 'm.informe_ruta', 'm.created_at',
            ]);

        // El company_id va TAMBIÉN dentro del join: el where del tenant solo
        // acota la tabla de mantenimientos, y un sede_id apuntando por error a
        // otra empresa traería su nombre a la ficha.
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

        if (Schema::hasColumn('innomax_mantenimientos', 'notas'))          $q->addSelect('m.notas');
        if (Schema::hasColumn('innomax_mantenimientos', 'informe_nombre')) $q->addSelect('m.informe_nombre');

        return $q->first();
    }

    // ==================================================================
    // 2) PROYECTOS — alta y registro de la entrega
    // ==================================================================

    /**
     * GET /innomax/proyectos — cartera de proyectos entregados y en curso.
     *
     * Hasta ahora la tabla existía sin endpoint, así que el panel no podía
     * mostrar nada de aquí (y lo decía en pantalla).
     */
    public function proyectos(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinEmpresa();
        if (! $this->hay('innomax_proyectos')) return response()->json(['items' => []]);

        $limite = max(1, min(300, (int) $request->query('limit', 200)));

        // company_id a mano sobre el alias p: DB::table() no aplica el scope.
        $q = $this->scoped('innomax_proyectos', $tid, 'p')
            ->select([
                'p.id', 'p.cliente_id', 'p.sede_id', 'p.codigo', 'p.nombre', 'p.descripcion',
                'p.entregado_at', 'p.aviso_entrega_at', 'p.aviso_11m_at', 'p.created_at',
            ]);

        // company_id también dentro del join (ver filaMantenimiento).
        if ($this->hay(self::T_CLIENTES)) {
            $q->leftJoin(self::T_CLIENTES . ' as c', fn ($j) => $j->on('c.id', '=', 'p.cliente_id')->where('c.company_id', $tid))
              ->addSelect(['c.' . self::COL_CLIENTE . ' as cliente']);
        }
        if ($this->hay('innomax_sedes')) {
            $q->leftJoin('innomax_sedes as s', fn ($j) => $j->on('s.id', '=', 'p.sede_id')->where('s.company_id', $tid))
              ->addSelect(['s.nombre as sede']);
        }

        if ($cliente = (int) $request->query('cliente_id', 0)) $q->where('p.cliente_id', $cliente);

        // Los entregados primero por fecha reciente y los que aún no se entregan
        // al final: NULLS LAST explícito porque en PostgreSQL el nulo va primero
        // en descendente y la cartera abriría con lo que todavía no existe.
        $items = $q->orderByRaw('p.entregado_at desc nulls last')
            ->orderByDesc('p.id')
            ->limit($limite)
            ->get()
            ->map(fn ($p) => array_merge((array) $p, $this->garantia($p->entregado_at ?? null)))
            ->all();

        return response()->json(['items' => $items]);
    }

    /**
     * Fechas derivadas de la entrega. Calculadas, no almacenadas: si mañana la
     * garantía pasa a 24 meses, no hay que reescribir ninguna fila.
     */
    private function garantia($entregadoAt): array
    {
        $f = $this->fecha($entregadoAt);
        if (! $f) return ['garantia_vence' => null, 'aviso_11m_para' => null, 'dias_para_aviso' => null];

        $aviso = $f->copy()->addMonthsNoOverflow(self::MESES_AVISO);

        return [
            'garantia_vence'  => $f->copy()->addMonthsNoOverflow(self::MESES_GARANTIA)->toDateString(),
            'aviso_11m_para'  => $aviso->toDateString(),
            'dias_para_aviso' => (int) now()->startOfDay()->diffInDays($aviso->startOfDay(), false),
        ];
    }

    /**
     * POST /innomax/proyectos          (alta)
     * PUT  /innomax/proyectos/{id}     (edición)
     */
    public function guardarProyecto(Request $request, $id = null)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinEmpresa();
        if (! $this->hay('innomax_proyectos')) return $this->noInstalado('proyectos');

        $v = Validator::make($request->all(), [
            'nombre'       => 'required|string|max:200',
            'codigo'       => 'nullable|string|max:32',
            'descripcion'  => 'nullable|string|max:4000',
            'entregado_at' => 'nullable|date',
            'cliente_id'   => 'nullable|integer',
            'sede_id'      => 'nullable|integer',
        ], [
            'nombre.required'   => 'El proyecto necesita un nombre.',
            'nombre.max'        => 'El nombre del proyecto es demasiado largo.',
            'codigo.max'        => 'El código no puede pasar de 32 caracteres.',
            'entregado_at.date' => 'La fecha de entrega no es una fecha válida.',
        ]);
        if ($v->fails()) return $this->fallo($v);

        if ($err = $this->validarRelaciones($request, $tid, ['cliente_id', 'sede_id'])) {
            return response()->json(['message' => $err[1], 'errors' => [$err[0] => [$err[1]]]], 422);
        }

        // OJO: entregado_at NO es un campo decorativo. De él sale el aviso
        // automático de los 11 meses (un mes antes de que venza la garantía de
        // 12, que es cuando todavía da tiempo a agendar la revisión y a vender
        // la renovación). Mientras sea null el proyecto NO entra en ese cálculo
        // y el cliente no recibe nada. Quien lo borre creyendo que es adorno
        // apaga el recordatorio de toda la cartera.
        $entrega = $this->fecha($request->input('entregado_at'));

        $fila = $this->soloColumnas('innomax_proyectos', [
            'nombre'       => trim((string) $request->input('nombre')),
            'codigo'       => $request->filled('codigo') ? trim((string) $request->input('codigo')) : null,
            'descripcion'  => $request->filled('descripcion') ? trim((string) $request->input('descripcion')) : null,
            'entregado_at' => $entrega ? $entrega->toDateString() : null,
            'cliente_id'   => $this->relacion($request, 'cliente_id'),
            'sede_id'      => $this->relacion($request, 'sede_id'),
            'updated_at'   => now(),
        ]);

        try {
            if ($id) {
                // company_id a mano: el id viene de la URL.
                $actual = $this->scoped('innomax_proyectos', $tid)->where('id', (int) $id)->first();
                if (! $actual) return response()->json(['message' => 'Proyecto no encontrado.'], 404);

                // Si la fecha de entrega cambia, los avisos ya enviados dejan de
                // corresponder: se limpian para que el cron vuelva a avisar sobre
                // la fecha buena. Sin esto, corregir una entrega mal tecleada
                // significa que ese cliente no recibe NUNCA el aviso de garantía.
                $antes = $this->fecha($actual->entregado_at ?? null);
                $cambioFecha = ($antes ? $antes->toDateString() : null) !== ($entrega ? $entrega->toDateString() : null);
                if ($cambioFecha) {
                    $fila['aviso_entrega_at'] = null;
                    $fila['aviso_11m_at']     = null;
                }

                $this->scoped('innomax_proyectos', $tid)->where('id', (int) $id)->update($fila);
                $nuevo = (int) $id;
            } else {
                $fila['company_id'] = $tid;              // del tenant, jamás del request
                $fila['created_at'] = now();
                $nuevo = (int) DB::table('innomax_proyectos')->insertGetId($this->soloColumnas('innomax_proyectos', $fila));
            }
        } catch (\Throwable $e) {
            // UNIQUE (company_id, codigo): el choque es un dato repetido del
            // usuario, no un fallo del sistema, y merece un mensaje suyo.
            if ($this->esChoqueUnico($e)) {
                return response()->json([
                    'message' => 'Ya existe un proyecto con ese código en esta empresa.',
                    'errors'  => ['codigo' => ['Código repetido.']],
                ], 422);
            }
            throw $e;
        }

        $p = $this->scoped('innomax_proyectos', $tid)->where('id', $nuevo)->first();

        return response()->json([
            'ok'     => true,
            'creado' => ! $id,
            'id'     => $nuevo,
            'item'   => $p ? array_merge((array) $p, $this->garantia($p->entregado_at ?? null)) : null,
        ], $id ? 200 : 201);
    }

    /**
     * POST /innomax/proyectos/{id}/entrega — sella la fecha de entrega.
     *
     * ESTA FECHA ES EL DISPARADOR DEL AVISO DE LOS 11 MESES. No es un dato de
     * archivo: el recordatorio de garantía (y la oportunidad comercial de
     * renovar el mantenimiento) se calcula sobre ella. Un proyecto entregado sin
     * registrar aquí la fecha es un cliente al que nadie avisará.
     *
     * Acepta entregado_at vacío para DESHACER una entrega mal registrada; en ese
     * caso el proyecto vuelve a "en curso" y sale del cálculo de avisos.
     */
    public function registrarEntrega(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinEmpresa();
        if (! $this->hay('innomax_proyectos')) return $this->noInstalado('proyectos');

        $v = Validator::make($request->all(), [
            'entregado_at' => 'nullable|date',
        ], [
            'entregado_at.date' => 'La fecha de entrega no es una fecha válida.',
        ]);
        if ($v->fails()) return $this->fallo($v);

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $p = $this->scoped('innomax_proyectos', $tid)->where('id', (int) $id)->first();
        if (! $p) return response()->json(['message' => 'Proyecto no encontrado.'], 404);

        // Sin fecha explícita se asume hoy: el caso normal es el jefe de obra
        // registrando la entrega el mismo día que firma el acta.
        $entrega = $request->exists('entregado_at') && ! $request->filled('entregado_at')
            ? null
            : ($this->fecha($request->input('entregado_at')) ?: now());

        if ($entrega && $entrega->greaterThan(now()->endOfDay())) {
            return response()->json([
                'message' => 'La fecha de entrega no puede ser futura.',
                'errors'  => ['entregado_at' => ['Todavía no ha ocurrido.']],
            ], 422);
        }

        $this->scoped('innomax_proyectos', $tid)->where('id', (int) $id)->update($this->soloColumnas('innomax_proyectos', [
            'entregado_at' => $entrega ? $entrega->toDateString() : null,
            // Se reinician los sellos de aviso: la fecha cambió, así que el aviso
            // que se hubiera mandado ya no corresponde a esta garantía.
            'aviso_entrega_at' => null,
            'aviso_11m_at'     => null,
            'updated_at'       => now(),
        ]));

        return response()->json(array_merge([
            'ok'           => true,
            'id'           => (int) $id,
            'entregado_at' => $entrega ? $entrega->toDateString() : null,
        ], $this->garantia($entrega)));
    }

    /** ¿El error es una violación de UNIQUE? En PostgreSQL, SQLSTATE 23505 (igual que en Bot.php). */
    private function esChoqueUnico(\Throwable $e): bool
    {
        if ((string) $e->getCode() === '23505') return true;
        $m = strtolower($e->getMessage());
        return str_contains($m, '23505')
            || str_contains($m, 'duplicate key')
            || str_contains($m, 'unique constraint');
    }

    // ==================================================================
    // 3) USUARIOS — técnicos y administradores de la empresa
    // ==================================================================

    /**
     * Roles aceptados: los del sistema de permisos MÁS los que esta empresa haya
     * creado en «Usuarios y roles» (viven en role_permissions).
     *
     * Aquí no se inventa un rol 'tecnico': un rol que no está en ninguna de las
     * dos fuentes no tiene vistas asignadas y el usuario entraría a un sistema
     * en blanco sin entender por qué.
     */
    private function rolesPermitidos(int $tid): array
    {
        $roles = self::ROLES_BASE;

        if ($this->hay('role_permissions')) {
            // company_id a mano: DB::table() no aplica el scope de Eloquent.
            $propios = DB::table('role_permissions')->where('company_id', $tid)
                ->distinct()->pluck('role')->filter()->all();
            $roles = array_values(array_unique(array_merge($roles, $propios)));
        }

        return $roles;
    }

    /**
     * GET /innomax/usuarios — el padrón real de la empresa, con su carga.
     *
     * Antes esta pantalla se dibujaba agrupando el campo de texto `tecnico` de
     * la agenda, que no es un padrón: no trae correo, ni rol, ni acceso. Aquí se
     * devuelve `users` de la empresa y ADEMÁS se cruza con la agenda por nombre
     * (que es el único enganche que existe: `tecnico` es texto libre, no un
     * user_id) para mostrar carga de trabajo verdadera.
     *
     * Los nombres de la agenda que no casan con ningún usuario NO se descartan:
     * salen en `sin_usuario` para que el administrador vea a quién le falta
     * cuenta —o dónde se escribió el nombre distinto.
     *
     * Los datos de contacto solo se devuelven a un admin: el resto del equipo
     * puede necesitar saber quién atiende, no el correo y DNI de sus compañeros.
     */
    public function usuarios(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinEmpresa();

        $admin = $this->esAdmin($request);
        $carga = $this->cargaPorTecnico($tid);

        $usuarios = \App\User::where('company_id', $tid)->orderBy('name')->get();

        $vistos = [];
        $items  = $usuarios->map(function ($u) use ($admin, $carga, &$vistos) {
            $clave = $this->clave((string) $u->name);
            $vistos[$clave] = true;
            $c = $carga[$clave] ?? ['pendientes' => 0, 'realizados' => 0, 'vencidos' => 0, 'tickets_abiertos' => 0];
            // El 'nombre' de la agenda se descarta aquí: la fila ya tiene el
            // nombre de la cuenta y dos campos casi iguales confunden al pintar.
            unset($c['nombre']);

            return array_merge([
                'id'         => (int) $u->id,
                'name'       => $u->name,
                'role'       => $u->role ?? 'vendedor',
                'is_active'  => (bool) $u->is_active,
                'created_at' => $u->created_at ? $u->created_at->format('Y-m-d') : null,
                // NUNCA el hash de la contraseña: no se selecciona ni se expone.
                'email'      => $admin ? $u->email : null,
                'dni'        => $admin ? ($u->dni ?? null) : null,
                'phone'      => $admin ? ($u->phone ?? null) : null,
            ], $c);
        })->all();

        // Nombres que figuran en la agenda y no corresponden a ninguna cuenta.
        $sinUsuario = [];
        foreach ($carga as $clave => $c) {
            if (isset($vistos[$clave])) continue;
            $sinUsuario[] = array_merge(['tecnico' => $c['nombre']], $c);
        }

        return response()->json([
            'items'             => $items,
            'sin_usuario'       => $sinUsuario,
            'roles'             => $this->rolesPermitidos($tid),
            'puede_administrar' => $admin,
            // El id propio para que el panel deshabilite en pantalla el botón de
            // borrarse a sí mismo, en vez de dejar que lo pulse y reciba un 422.
            'yo'                => (int) ($request->user()->id ?? 0),
        ]);
    }

    /** Clave de comparación de nombres: sin mayúsculas ni espacios de sobra. */
    private function clave(string $nombre): string
    {
        return mb_strtolower(trim(preg_replace('/\s+/u', ' ', $nombre)));
    }

    /**
     * Carga de trabajo agrupada por nombre de técnico.
     *
     * El enganche es el NOMBRE porque `innomax_mantenimientos.tecnico` e
     * `innomax_tickets.tecnico` son texto libre, no un user_id. Se dice tal cual
     * en la respuesta (sin_usuario) en vez de fingir una relación que el esquema
     * no tiene.
     */
    private function cargaPorTecnico(int $tid): array
    {
        $out = [];
        $hoy = now()->startOfDay();

        $sumar = function (string $nombre) use (&$out): string {
            $clave = $this->clave($nombre);
            if (! isset($out[$clave])) {
                $out[$clave] = [
                    'nombre' => trim($nombre), 'pendientes' => 0, 'realizados' => 0,
                    'vencidos' => 0, 'tickets_abiertos' => 0,
                ];
            }
            return $clave;
        };

        if ($this->hay('innomax_mantenimientos')) {
            // company_id a mano: DB::table() no aplica el scope de Eloquent.
            $filas = $this->scoped('innomax_mantenimientos', $tid)
                ->whereNotNull('tecnico')
                ->select('tecnico', 'realizado_at', 'programado_para', 'estado')
                ->limit(self::MAX_FILAS_REPORTE)->get();

            foreach ($filas as $f) {
                $nombre = trim((string) $f->tecnico);
                if ($nombre === '') continue;
                $clave = $sumar($nombre);

                if (! empty($f->realizado_at)) {
                    $out[$clave]['realizados']++;
                    continue;
                }
                if ((string) ($f->estado ?? '') === 'cancelado') continue;

                $out[$clave]['pendientes']++;
                $p = $this->fecha($f->programado_para ?? null);
                if ($p && $p->startOfDay()->lessThan($hoy)) $out[$clave]['vencidos']++;
            }
        }

        if ($this->hay('innomax_tickets')) {
            $filas = $this->scoped('innomax_tickets', $tid)
                ->whereNotNull('tecnico')
                ->where('estado', '<>', self::ESTADO_TICKET_CERRADO)
                ->select('tecnico')
                ->limit(self::MAX_FILAS_REPORTE)->get();

            foreach ($filas as $f) {
                $nombre = trim((string) $f->tecnico);
                if ($nombre === '') continue;
                $out[$sumar($nombre)]['tickets_abiertos']++;
            }
        }

        return $out;
    }

    /**
     * POST /innomax/usuarios         (alta)
     * PUT  /innomax/usuarios/{id}    (edición)
     *
     * La contraseña se hashea con Hash::make, igual que CompanyUserController:
     * el modelo App\User de Laravel 8 NO tiene el cast 'hashed', así que sin esa
     * llamada se guardaría en claro y ese usuario no podría entrar nunca.
     * El hash no se devuelve en ninguna respuesta de este fichero.
     */
    public function guardarUsuario(Request $request, $id = null)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinEmpresa();

        if (! $this->esAdmin($request)) {
            return response()->json(['message' => 'Solo un administrador puede crear o editar usuarios.'], 403);
        }

        $id     = $id ? (int) $id : null;
        $actual = null;

        if ($id) {
            // company_id del tenant: sin ese filtro se editaría al usuario de
            // otra empresa cuyo id se acierte desde la URL.
            $actual = \App\User::where('id', $id)->where('company_id', $tid)->first();
            if (! $actual) return response()->json(['message' => 'Usuario no encontrado.'], 404);
        }

        $roles = $this->rolesPermitidos($tid);

        $v = Validator::make($request->all(), [
            'name'      => 'required|string|max:120',
            // El unique es global sobre users: el email es la credencial de
            // acceso y no puede repetirse ni entre empresas distintas.
            'email'     => ['required', 'email', 'max:190', Rule::unique('users', 'email')->ignore($id)],
            'password'  => ($id ? 'nullable' : 'required') . '|string|min:6|max:100',
            'role'      => ['required', 'string', Rule::in($roles)],
            'dni'       => 'nullable|string|max:20',
            'phone'     => 'nullable|string|max:20',
            'is_active' => 'nullable|boolean',
        ], [
            'name.required'     => 'Escribe el nombre del usuario.',
            'email.required'    => 'El correo es obligatorio: es con lo que inicia sesión.',
            'email.email'       => 'Ese correo no tiene un formato válido.',
            'email.unique'      => 'Ya hay una cuenta con ese correo.',
            'password.required' => 'Define una contraseña para el usuario nuevo.',
            'password.min'      => 'La contraseña debe tener al menos 6 caracteres.',
            'role.required'     => 'Elige un rol.',
            'role.in'           => 'Ese rol no existe en el sistema de permisos.',
        ]);
        if ($v->fails()) return $this->fallo($v);

        $rol    = (string) $request->input('role');
        $activo = $request->exists('is_active') ? $request->boolean('is_active') : ($actual ? (bool) $actual->is_active : true);
        $yo     = (int) ($request->user()->id ?? 0);

        if ($actual) {
            // Un admin no puede quitarse a sí mismo el rol ni desactivarse: en el
            // instante siguiente ya no podría volver a entrar a esta pantalla
            // para deshacerlo, y si es el único admin la empresa se queda sin
            // nadie que administre usuarios, roles ni configuración.
            if ($actual->id === $yo && (string) $actual->role === 'admin') {
                if ($rol !== 'admin') {
                    return response()->json([
                        'message' => 'No puedes quitarte a ti mismo el rol de administrador: perderías el acceso a esta pantalla y nadie podría devolvértelo desde dentro.',
                        'errors'  => ['role' => ['Pide a otro administrador que haga el cambio.']],
                    ], 422);
                }
                if (! $activo) {
                    return response()->json([
                        'message' => 'No puedes desactivar tu propio usuario: te quedarías fuera del sistema.',
                        'errors'  => ['is_active' => ['Desactívalo desde otra cuenta de administrador.']],
                    ], 422);
                }
            }

            // Y tampoco se puede dejar a la empresa sin NINGÚN admin activo,
            // aunque el cambio sea sobre otra cuenta: sin admin no hay quien
            // cree usuarios ni toque la configuración, y eso solo se arregla
            // metiendo mano en la base de datos.
            if ((string) $actual->role === 'admin' && (bool) $actual->is_active
                && ($rol !== 'admin' || ! $activo)
                && $this->adminsActivos($tid, $actual->id) === 0) {
                return response()->json([
                    'message' => 'Es el único administrador activo de la empresa: nombra otro administrador antes de cambiarle el rol o desactivarlo.',
                    'errors'  => ['role' => ['La empresa se quedaría sin administrador.']],
                ], 422);
            }
        }

        $datos = [
            'name'      => trim((string) $request->input('name')),
            'email'     => mb_strtolower(trim((string) $request->input('email'))),
            'role'      => $rol,
            'is_active' => $activo,
            'dni'       => $request->filled('dni') ? trim((string) $request->input('dni')) : null,
            'phone'     => $request->filled('phone') ? trim((string) $request->input('phone')) : null,
        ];

        if ($request->filled('password')) {
            $datos['password'] = Hash::make((string) $request->input('password'));
        }

        if ($actual) {
            $actual->update($datos);
            $u = $actual->fresh();
        } else {
            // Soporte puede crear por encima del tope (se acuerda y se
            // factura aparte); el dueño del negocio no.
            $limite = \App\Support\LimitePlan::usuarios(
                (int) $tid,
                \App\Support\Soporte::esCuenta($request->user())
            );
            if ($limite) {
                return response()->json(['message' => $limite], 422);
            }

            // company_id del TENANT, nunca del request: es lo que decide en qué
            // empresa entra esa cuenta.
            $datos['company_id'] = $tid;
            $u = \App\User::create($datos);
        }

        // Respuesta sin password ni remember_token, campo a campo y no con
        // toArray(): un $hidden mal configurado en el modelo filtraría el hash.
        return response()->json([
            'id'        => (int) $u->id,
            'name'      => $u->name,
            'email'     => $u->email,
            'dni'       => $u->dni ?? null,
            'phone'     => $u->phone ?? null,
            'role'      => $u->role,
            'is_active' => (bool) $u->is_active,
        ], $actual ? 200 : 201);
    }

    /**
     * DELETE /innomax/usuarios/{id}
     *
     * Si la base rechaza el borrado por una clave foránea (el usuario firmó
     * ventas, cajas o partes), se DESACTIVA en lugar de fallar: el objetivo del
     * administrador es quitarle el acceso, y borrar su rastro histórico ni se
     * puede ni se debe. La respuesta dice cuál de las dos cosas ocurrió.
     */
    public function eliminarUsuario(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinEmpresa();

        if (! $this->esAdmin($request)) {
            return response()->json(['message' => 'Solo un administrador puede eliminar usuarios.'], 403);
        }

        // company_id del tenant: el id viene de la URL.
        $u = \App\User::where('id', (int) $id)->where('company_id', $tid)->first();
        if (! $u) return response()->json(['message' => 'Usuario no encontrado.'], 404);

        if ((int) $u->id === (int) ($request->user()->id ?? 0)) {
            return response()->json([
                'message' => 'No puedes eliminar tu propio usuario: perderías el acceso al sistema y nadie podría devolvértelo desde dentro.',
            ], 422);
        }

        // Igual que en la edición: la empresa no puede quedarse sin admin activo.
        if ((string) $u->role === 'admin' && (bool) $u->is_active && $this->adminsActivos($tid, $u->id) === 0) {
            return response()->json([
                'message' => 'Es el único administrador activo de la empresa: nombra otro administrador antes de eliminarlo.',
            ], 422);
        }

        try {
            $u->delete();
            return response()->json(['ok' => true, 'deleted' => true, 'id' => (int) $id]);
        } catch (\Throwable $e) {
            $u->update(['is_active' => false]);
            return response()->json([
                'ok'          => true,
                'deleted'     => false,
                'desactivado' => true,
                'id'          => (int) $id,
                'message'     => 'El usuario tiene movimientos registrados y no se puede borrar sin perder ese historial, así que se desactivó: ya no puede iniciar sesión.',
            ]);
        }
    }

    /** Cuántos admins ACTIVOS quedarían en la empresa sin contar a $excepto. */
    private function adminsActivos(int $tid, $excepto = null): int
    {
        $q = \App\User::where('company_id', $tid)->where('role', 'admin')->where('is_active', true);
        if ($excepto) $q->where('id', '<>', $excepto);
        return (int) $q->count();
    }

    // El tope de usuarios ya no se replica aquí (14-09-2026). El comentario que
    // había —«se repite aquí porque, si no, este endpoint sería la puerta de
    // atrás para saltarse el límite que la pantalla oficial sí respeta»— tenía
    // toda la razón en el problema y no en la solución: replicar la consulta
    // hizo que las tres copias se desincronizaran. Esta, en concreto, contaba
    // a la cuenta de soporte como un usuario del cliente, así que un plan de 3
    // se sentía de 2. Ahora la responde App\Support\LimitePlan para los tres
    // caminos, y la puerta de atrás sigue cerrada porque es la MISMA función.

    // ==================================================================
    // 4) REPORTES
    // ==================================================================

    /**
     * GET /innomax/reportes?periodo=30|90|ano
     *
     * Cuatro cosas, todas calculadas sobre filas reales del periodo:
     *   · tiempos de atención (primera respuesta y resolución),
     *   · incidencias por sede,
     *   · incidencias por sistema,
     *   · cumplimiento de la agenda de mantenimiento.
     *
     * Cuando una métrica no se puede calcular NO se estima: se devuelve null y
     * se explica por qué en `nota`. Un tiempo medio de respuesta inventado se
     * toma por real y se firma un SLA encima.
     */
    public function reportes(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinEmpresa();

        // El rango manda sobre `periodo`. La pantalla ofrece cortes de
        // CALENDARIO —«mes en curso», «mes pasado», «año en curso» y uno
        // personalizado— y ninguno de ellos se puede expresar con 30/90/365
        // días hacia atrás: si aquí se ignorara desde/hasta, el usuario elegiría
        // «mes pasado» y leería los últimos 30 días bajo ese rótulo, que es
        // peor que no dar el dato. `periodo` se conserva para quien llame sin
        // fechas (curl, un enlace viejo).
        $rDesde = $this->fecha($request->query('desde'));
        $rHasta = $this->fecha($request->query('hasta'));

        if ($rDesde || $rHasta) {
            // Con una sola punta se completa la otra: sin `hasta` se cuenta
            // hasta hoy, y sin `desde` desde el alta más antigua que quepa en
            // el tope de filas. Invertidas, se ordenan en vez de devolver cero
            // filas y dejar creer que no hubo incidencias.
            $desde = ($rDesde ?: now()->subDays(30))->startOfDay();
            $hasta = ($rHasta ?: now())->endOfDay();
            if ($desde->greaterThan($hasta)) [$desde, $hasta] = [$hasta->copy()->startOfDay(), $desde->copy()->endOfDay()];
            $clave = 'rango';
            $dias  = (int) $desde->diffInDays($hasta, true) + 1;
        } else {
            [$clave, $dias] = $this->periodo($request->query('periodo', '30'));
            $desde = now()->subDays($dias)->startOfDay();
            $hasta = now();
        }

        $periodo = [
            'clave' => $clave,
            'dias'  => $dias,
            'desde' => $desde->toDateString(),
            'hasta' => $hasta->toDateString(),
        ];

        if (! $this->hay('innomax_tickets')) {
            return response()->json([
                'periodo'      => $periodo,
                'totales'      => ['tickets' => 0, 'resueltos' => 0, 'abiertos' => 0, 'truncado' => false],
                'tiempos'      => $this->tiemposVacios('El módulo de incidencias no está instalado en esta instancia.'),
                'atencion'     => ['abiertas' => 0, 'sin_tecnico' => 0, 'criticas' => 0, 'mas_antigua' => null, 'espera' => []],
                'por_sede'     => [],
                'por_sistema'  => [],
                'serie'        => [],
                'serie_granularidad' => $dias <= 45 ? 'semana' : 'mes',
                'franjas'      => [],
                'cumplimiento' => $this->cumplimiento($tid, $desde, $hasta),
            ]);
        }

        // Total real ANTES del tope: es lo que permite avisar de que el cálculo
        // se hizo sobre una parte, en vez de dar una media que parece completa.
        $total = (int) $this->scoped('innomax_tickets', $tid)
            ->whereBetween('created_at', [$desde, $hasta])->count();

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $tickets = $this->scoped('innomax_tickets', $tid)
            ->whereBetween('created_at', [$desde, $hasta])
            ->select('id', 'numero', 'sede_id', 'sistema_id', 'estado', 'tecnico', 'prioridad', 'created_at', 'cerrado_at')
            ->orderBy('id')
            ->limit(self::MAX_FILAS_REPORTE)
            ->get();

        $abiertos = $tickets->filter(fn ($t) => (string) $t->estado !== self::ESTADO_TICKET_CERRADO);
        $nombresSedes = $this->nombres($tid, 'innomax_sedes');

        // Atención ahora: STOCK de abiertas hoy, sin filtro de fechas. El 1 del
        // mes, «mes en curso» dejaría el panel en cero con pendientes vivas de
        // los días anteriores, que es exactamente lo que hay que ver.
        $abiertosHoy = $this->scoped('innomax_tickets', $tid)
            ->where('estado', '<>', self::ESTADO_TICKET_CERRADO)
            ->select('id', 'numero', 'falla', 'sede_id', 'tecnico', 'prioridad', 'created_at')
            ->orderBy('created_at')->limit(500)->get();
        $masAntigua = $abiertosHoy->first();

        return response()->json([
            'periodo' => $periodo,
            'totales' => [
                'tickets'   => $total,
                'resueltos' => $tickets->count() - $abiertos->count(),
                'abiertos'  => $abiertos->count(),
                'truncado'  => $total > self::MAX_FILAS_REPORTE,
            ],
            // Lo accionable HOY para la pantalla de Gerencia: quién no tiene
            // técnico, qué es crítico ('alta') y cuál lleva más tiempo abierta.
            'atencion' => [
                'abiertas'    => $abiertosHoy->count(),
                'sin_tecnico' => $abiertosHoy->filter(fn ($t) => trim((string) ($t->tecnico ?? '')) === '')->count(),
                'criticas'    => $abiertosHoy->filter(fn ($t) => (string) ($t->prioridad ?? '') === 'alta')->count(),
                'mas_antigua' => $masAntigua ? [
                    'numero' => $masAntigua->numero,
                    'dias'   => max(0, (int) floor((now()->getTimestamp() - (strtotime((string) $masAntigua->created_at) ?: now()->getTimestamp())) / 86400)),
                    'sede'   => $nombresSedes[$masAntigua->sede_id] ?? null,
                ] : null,
                // Las 5 que más esperan, para la tabla de Gerencia: el detalle
                // que el panel de arriba resume en un solo número.
                'espera' => $abiertosHoy->take(5)->map(fn ($t) => [
                    'numero'    => $t->numero,
                    'falla'     => mb_substr((string) ($t->falla ?? ''), 0, 90),
                    'prioridad' => $t->prioridad,
                    'tecnico'   => $t->tecnico,
                    'sede'      => $nombresSedes[$t->sede_id] ?? null,
                    'dias'      => max(0, (int) floor((now()->getTimestamp() - (strtotime((string) $t->created_at) ?: now()->getTimestamp())) / 86400)),
                ])->values()->all(),
            ],
            'tiempos'      => $this->tiempos($tid, $tickets),
            'por_sede'     => $this->agrupar($tickets, 'sede_id', $nombresSedes, 'sede', 'Sin sede asignada'),
            'por_sistema'  => $this->agrupar($tickets, 'sistema_id', $this->nombres($tid, 'innomax_sistemas'), 'sistema', 'Sin sistema asignado'),
            // Tendencia para Gerencia: semanal en rangos cortos (un mes en
            // barras mensuales sería una sola barra), mensual en los largos.
            'serie'        => $dias <= 45 ? $this->serieSemanal($tickets, $desde, $hasta) : $this->serieMensual($tickets),
            'serie_granularidad' => $dias <= 45 ? 'semana' : 'mes',
            'franjas'      => $this->franjasResolucion($tickets),
            'cumplimiento' => $this->cumplimiento($tid, $desde, $hasta),
        ]);
    }

    /** Incidencias por semana de apertura (cortes de 7 días desde el inicio del rango). */
    private function serieSemanal($tickets, $desde, $hasta): array
    {
        $meses = [1 => 'ene', 2 => 'feb', 3 => 'mar', 4 => 'abr', 5 => 'may', 6 => 'jun',
                  7 => 'jul', 8 => 'ago', 9 => 'sep', 10 => 'oct', 11 => 'nov', 12 => 'dic'];
        $base = $desde->getTimestamp();
        $buckets = [];
        foreach ($tickets as $t) {
            $ts = strtotime((string) ($t->created_at ?? ''));
            if (! $ts) continue;
            $i = max(0, (int) floor(($ts - $base) / 604800));
            $buckets[$i] = $buckets[$i] ?? ['total' => 0, 'resueltas' => 0];
            $buckets[$i]['total']++;
            if ((string) $t->estado === self::ESTADO_TICKET_CERRADO) $buckets[$i]['resueltas']++;
        }
        ksort($buckets);
        $out = [];
        foreach ($buckets as $i => $v) {
            $ini = $desde->copy()->addDays($i * 7);
            $fin = $ini->copy()->addDays(6);
            if ($fin->greaterThan($hasta)) $fin = $hasta->copy();
            $label = $ini->format('n') === $fin->format('n')
                ? $ini->format('j') . '–' . $fin->format('j') . ' ' . $meses[(int) $fin->format('n')]
                : $ini->format('j') . ' ' . $meses[(int) $ini->format('n')] . ' – ' . $fin->format('j') . ' ' . $meses[(int) $fin->format('n')];
            $out[] = ['periodo' => $label, 'total' => $v['total'], 'resueltas' => $v['resueltas']];
        }
        return $out;
    }

    /** Incidencias por mes de apertura: total y cuántas terminaron resueltas. */
    private function serieMensual($tickets): array
    {
        $meses = ['01' => 'ene', '02' => 'feb', '03' => 'mar', '04' => 'abr', '05' => 'may', '06' => 'jun',
                  '07' => 'jul', '08' => 'ago', '09' => 'sep', '10' => 'oct', '11' => 'nov', '12' => 'dic'];
        $mapa = [];
        foreach ($tickets as $t) {
            $ym = substr((string) ($t->created_at ?? ''), 0, 7);
            if (strlen($ym) !== 7) continue;
            $mapa[$ym] = $mapa[$ym] ?? ['total' => 0, 'resueltas' => 0];
            $mapa[$ym]['total']++;
            if ((string) $t->estado === self::ESTADO_TICKET_CERRADO) $mapa[$ym]['resueltas']++;
        }
        ksort($mapa);
        $out = [];
        foreach ($mapa as $ym => $v) {
            [$y, $m] = explode('-', $ym);
            $out[] = ['periodo' => ($meses[$m] ?? $m) . ' ' . $y, 'total' => $v['total'], 'resueltas' => $v['resueltas']];
        }
        return $out;
    }

    /** Reparto del tiempo de resolución de las resueltas en franjas fijas. */
    private function franjasResolucion($tickets): array
    {
        $franjas = [
            ['label' => '≤ 4 horas', 'tope' => 4, 'n' => 0],
            ['label' => '≤ 24 horas', 'tope' => 24, 'n' => 0],
            ['label' => '1 a 3 días', 'tope' => 72, 'n' => 0],
            ['label' => 'más de 3 días', 'tope' => null, 'n' => 0],
        ];
        foreach ($tickets as $t) {
            if ((string) $t->estado !== self::ESTADO_TICKET_CERRADO) continue;
            $h = $this->horasEntre($t->created_at ?? null, $t->cerrado_at ?? null);
            if ($h === null) continue;
            foreach ($franjas as $i => $f) {
                if ($f['tope'] === null || $h <= $f['tope']) { $franjas[$i]['n']++; break; }
            }
        }
        return array_map(fn ($f) => ['label' => $f['label'], 'n' => $f['n']], $franjas);
    }

    /** Periodos que ofrece el selector. Un valor desconocido cae a 30 días, no a un error. */
    private function periodo($valor): array
    {
        $v = mb_strtolower(trim((string) $valor));
        $mapa = ['30' => 30, '90' => 90, '365' => 365, 'ano' => 365, 'anio' => 365, 'año' => 365];
        return isset($mapa[$v]) ? [$v, $mapa[$v]] : ['30', 30];
    }

    /**
     * Tiempos de atención.
     *
     * PRIMERA RESPUESTA = del alta del ticket a su PRIMER cambio de estado en
     * innomax_ticket_historial. Es la única marca real de "alguien lo tocó": el
     * ticket no guarda una fecha de primera atención, así que sin bitácora este
     * indicador no existe y se devuelve null diciéndolo, en vez de asumir que el
     * cierre fue la primera respuesta (que daría un SLA falsamente perfecto).
     *
     * RESOLUCIÓN = del alta a cerrado_at, solo en los tickets ya resueltos.
     *
     * Se dan promedio Y mediana: en servicio técnico dos incidencias olvidadas
     * un mes disparan la media y hacen creer que todo va mal; la mediana enseña
     * el caso típico. Las dos, porque cada una miente por su lado sin la otra.
     */
    private function tiempos(int $tid, $tickets): array
    {
        $resolucion = [];
        foreach ($tickets as $t) {
            if ((string) $t->estado !== self::ESTADO_TICKET_CERRADO) continue;
            $h = $this->horasEntre($t->created_at ?? null, $t->cerrado_at ?? null);
            if ($h !== null) $resolucion[] = $h;
        }

        $primera = [];
        $notaPrimera = null;

        if (! $this->hay('innomax_ticket_historial')) {
            $notaPrimera = 'No hay bitácora de cambios de estado en esta instancia, que es de donde sale la primera respuesta.';
        } else {
            $ids = $tickets->pluck('id')->all();
            $primerCambio = [];

            // En trozos de 1000: un whereIn con miles de ids genera una consulta
            // que PostgreSQL acepta pero que tarda más que las cuatro sueltas.
            foreach (array_chunk($ids, 1000) as $trozo) {
                if (! $trozo) continue;
                // company_id a mano: DB::table() no aplica el scope de Eloquent.
                $filas = $this->scoped('innomax_ticket_historial', $tid)
                    ->whereIn('ticket_id', $trozo)
                    ->select('ticket_id', DB::raw('MIN(created_at) as primera'))
                    ->groupBy('ticket_id')
                    ->get();
                foreach ($filas as $f) $primerCambio[(int) $f->ticket_id] = $f->primera;
            }

            foreach ($tickets as $t) {
                $p = $primerCambio[(int) $t->id] ?? null;
                if (! $p) continue;
                $h = $this->horasEntre($t->created_at ?? null, $p);
                if ($h !== null) $primera[] = $h;
            }

            if (! $primera) {
                $notaPrimera = 'Ningún ticket del periodo tiene todavía un cambio de estado registrado, así que no hay primera respuesta que medir.';
            }
        }

        return [
            'primera_respuesta' => $this->metrica($primera, $notaPrimera),
            'resolucion'        => $this->metrica(
                $resolucion,
                $resolucion ? null : 'Ningún ticket del periodo se ha cerrado todavía.'
            ),
        ];
    }

    /** Misma forma que tiempos(), para cuando ni siquiera hay tabla de tickets. */
    private function tiemposVacios(string $nota): array
    {
        return [
            'primera_respuesta' => $this->metrica([], $nota),
            'resolucion'        => $this->metrica([], $nota),
        ];
    }

    /** Promedio, mediana y tamaño de muestra. Sin muestra: null y el motivo. */
    private function metrica(array $horas, ?string $nota): array
    {
        if (! $horas) {
            return ['horas_promedio' => null, 'horas_mediana' => null, 'muestra' => 0, 'nota' => $nota];
        }

        sort($horas);
        $n = count($horas);
        $mediana = $n % 2
            ? $horas[intdiv($n, 2)]
            : ($horas[$n / 2 - 1] + $horas[$n / 2]) / 2;

        return [
            'horas_promedio' => round(array_sum($horas) / $n, 1),
            'horas_mediana'  => round($mediana, 1),
            'muestra'        => $n,
            'nota'           => $nota,
        ];
    }

    /**
     * Horas entre dos marcas. null si falta alguna o si el intervalo sale
     * NEGATIVO: un cierre anterior al alta es un dato corrupto, y meterlo en la
     * media la desplaza sin que nadie lo note.
     */
    private function horasEntre($inicio, $fin): ?float
    {
        $a = $this->fecha($inicio);
        $b = $this->fecha($fin);
        if (! $a || ! $b) return null;

        // En segundos y no con floatDiffInHours: el segundo argumento `false`
        // (diferencia con signo) se mantiene igual en Carbon 3, y así el
        // intervalo invertido se detecta en vez de venir en absoluto. Lo que
        // sí cambió en Carbon 3 es el tipo devuelto, que ahora es float; aquí
        // da igual, porque el valor se divide y se redondea.
        $seg = (int) $a->diffInSeconds($b, false);
        return $seg >= 0 ? round($seg / 3600, 3) : null;
    }

    /** Diccionario id => nombre de un catálogo, para no hacer un join por fila. */
    private function nombres(int $tid, string $tabla): array
    {
        if (! $this->hay($tabla)) return [];
        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        return $this->scoped($tabla, $tid)->pluck('nombre', 'id')->all();
    }

    /**
     * Incidencias agrupadas por sede o por sistema.
     *
     * Las filas sin sede/sistema NO se descartan: se agrupan bajo una etiqueta
     * explícita. Son justo las que hay que clasificar, y ocultarlas haría que
     * los totales del reporte no cuadraran con el listado de tickets.
     */
    private function agrupar($tickets, string $campo, array $nombres, string $etiqueta, string $sinAsignar): array
    {
        $out = [];

        foreach ($tickets as $t) {
            $id    = $t->{$campo} ? (int) $t->{$campo} : 0;
            $clave = (string) $id;

            if (! isset($out[$clave])) {
                $out[$clave] = [
                    $etiqueta . '_id' => $id ?: null,
                    $etiqueta         => $id ? ($nombres[$id] ?? 'No encontrado (#' . $id . ')') : $sinAsignar,
                    'total'           => 0,
                    'resueltas'       => 0,
                    'abiertas'        => 0,
                ];
            }

            $out[$clave]['total']++;
            if ((string) $t->estado === self::ESTADO_TICKET_CERRADO) $out[$clave]['resueltas']++;
            else $out[$clave]['abiertas']++;
        }

        $items = array_values($out);
        usort($items, fn ($a, $b) => $b['total'] <=> $a['total']);

        return $items;
    }

    /**
     * Cumplimiento de la agenda de mantenimiento en el periodo.
     *
     * Se mide sobre `programado_para` (lo comprometido) contra `realizado_at`
     * (lo ejecutado); por eso la migración guarda las dos fechas por separado.
     *
     * Las visitas CANCELADAS se excluyen del denominador: una visita que el
     * cliente anuló no es un incumplimiento del servicio técnico, y contarla
     * como tal castigaría al equipo por algo que no depende de él.
     */
    private function cumplimiento(int $tid, $desde, $hasta): array
    {
        $vacio = [
            'programados' => 0, 'realizados' => 0, 'a_tiempo' => 0, 'tarde' => 0,
            'pendientes' => 0, 'vencidos_pendientes' => 0, 'cancelados' => 0,
            'porcentaje' => null, 'nota' => null,
        ];

        if (! $this->hay('innomax_mantenimientos')) {
            $vacio['nota'] = 'El módulo de mantenimientos no está instalado en esta instancia.';
            return $vacio;
        }

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $filas = $this->scoped('innomax_mantenimientos', $tid)
            ->whereNotNull('programado_para')
            ->whereBetween('programado_para', [$desde->toDateString(), $hasta->toDateString()])
            ->select('programado_para', 'realizado_at', 'estado')
            ->limit(self::MAX_FILAS_REPORTE)
            ->get();

        if ($filas->isEmpty()) {
            $vacio['nota'] = 'No hay visitas programadas con fecha dentro del periodo, así que no hay cumplimiento que medir.';
            return $vacio;
        }

        $hoy = now()->startOfDay();
        $r   = $vacio;

        foreach ($filas as $f) {
            if ((string) ($f->estado ?? '') === 'cancelado') { $r['cancelados']++; continue; }

            $r['programados']++;
            $programada = $this->fecha($f->programado_para);
            $realizada  = $this->fecha($f->realizado_at ?? null);

            if ($realizada) {
                $r['realizados']++;
                // Se compara por DÍA: la visita comprometida para el martes y
                // hecha el martes a las 18:00 es puntual, no tardía.
                if ($programada && $realizada->startOfDay()->lessThanOrEqualTo($programada->startOfDay())) $r['a_tiempo']++;
                else $r['tarde']++;
                continue;
            }

            $r['pendientes']++;
            if ($programada && $programada->startOfDay()->lessThan($hoy)) $r['vencidos_pendientes']++;
        }

        // El porcentaje es "hechas en fecha sobre comprometidas". Lo pendiente
        // que aún no ha vencido también está en el denominador a propósito: es
        // trabajo comprometido en el periodo, y sacarlo maquillaría el número.
        $r['porcentaje'] = $r['programados'] > 0
            ? round($r['a_tiempo'] * 100 / $r['programados'], 1)
            : null;

        if ($r['programados'] === 0) {
            $r['nota'] = 'Todas las visitas del periodo están canceladas: no hay compromiso que medir.';
        }

        return $r;
    }
}
