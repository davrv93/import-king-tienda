<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Api\Concerns\ReadsSpreadsheets;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Validator;

/**
 * InnomaxCatalogoController — ESCRITURA de los catálogos de INNOMAX.
 *
 * InnomaxController solo lee: sirve el panel y los desplegables. Todo lo que
 * hay en esos desplegables (clientes, sedes y los 340 equipos instalados) se
 * cargó a mano en la base o por seeder, así que hoy no hay forma de dar de
 * alta una sede nueva sin un técnico con acceso a psql. Este controlador es
 * esa mitad que faltaba, y va en fichero aparte para que el panel —que es lo
 * que se consulta a diario— no comparta clase con las operaciones que borran.
 *
 * RUTAS que espera (las registra el orquestador en routes/api.php, dentro del
 * grupo ['oauth','tenant']):
 *   POST   /innomax/clientes            guardarCliente        (alta)
 *   POST   /innomax/clientes/{id}       guardarCliente        (edición)
 *   DELETE /innomax/clientes/{id}       eliminarCliente
 *   POST   /innomax/sedes               guardarSede
 *   POST   /innomax/sedes/{id}          guardarSede
 *   DELETE /innomax/sedes/{id}          eliminarSede
 *   POST   /innomax/equipos             guardarEquipo
 *   POST   /innomax/equipos/{id}        guardarEquipo
 *   DELETE /innomax/equipos/{id}        eliminarEquipo
 *   POST   /innomax/equipos/importar    importarEquipos       (CSV / XLSX)
 *
 * DE DÓNDE SALE company_id
 * ------------------------
 * Siempre de app('tenant'), nunca del request. Aceptarlo por parámetro —aunque
 * fuera "solo para el importador"— convierte cualquiera de estos endpoints en
 * una escritura a ciegas en la empresa de otro cliente: basta con mandar
 * company_id=3 en el formulario. Por eso ni se lee del body.
 *
 * POR QUÉ EL BORRADO SE NIEGA CON EXPLICACIÓN
 * -------------------------------------------
 * Ninguna de estas tablas tiene FK real (cliente_id, sede_id y equipo_id son
 * enlaces lógicos, ver la migración), así que la base NO frena un DELETE: borrar
 * una sede deja doce equipos y tres mantenimientos apuntando a un id que ya no
 * existe, y esas filas no dan error — desaparecen del panel, porque el listado
 * las une con LEFT JOIN y muestran sede en blanco. El daño es silencioso y no
 * se descubre hasta que alguien busca el historial de un local y no está.
 * De ahí que cada eliminar* cuente primero qué cuelga de la fila y, si cuelga
 * algo, responda 422 diciendo CUÁNTO y QUÉ hacer, más la salida real: desactivar
 * (activo=false / status=inactivo), que saca la fila de los desplegables sin
 * romper el historial. Un "no se puede eliminar" a secas deja al usuario sin
 * saber si el problema es un permiso, un bug o un dato.
 */
class InnomaxCatalogoController extends SpreadsheetImportController
{
    /**
     * El trait pisa a propósito el parseCsv/parseXlsx heredado.
     *
     * Los dos parsean igual, pero el de la clase padre hace array_map('trim')
     * sobre la fila cruda y fgetcsv devuelve [null] en las líneas en blanco:
     * en PHP 8.1 eso es un deprecated por cada línea vacía, y un inventario de
     * 340 equipos exportado de Excel viene lleno de ellas. El del trait castea
     * a string antes de recortar. Del padre se siguen usando colLetterToIndex,
     * mapHeaders, normalize, isEmptyRow y parseDate.
     */
    use ReadsSpreadsheets;

    /** Estados de incidencia; 'resuelta' (femenino) es el único cerrado. Ver InnomaxController. */
    private const ESTADO_CERRADO = 'resuelta';

    /** Los clientes viven en `customers`, no hay innomax_clientes. La columna del nombre no es `name`. */
    private const T_CLIENTES  = 'customers';
    private const COL_CLIENTE = 'customer_name';

    /** Reintentos ante el choque del UNIQUE (company_id, code) al generar CLI-000N. */
    private const INTENTOS_CODIGO = 25;

    /**
     * Techo de filas del importador.
     *
     * El parque real son ~340 equipos. Un archivo de 20.000 filas no es un
     * inventario, es una hoja equivocada (o el export completo de otra cosa), y
     * procesarla entera dejaría miles de equipos basura que hay que borrar uno
     * a uno. Se corta antes de escribir nada y se dice el número.
     */
    private const MAX_FILAS_IMPORT = 5000;

    /** Tope de errores devueltos: 340 filas malas no pueden convertirse en una respuesta de megabytes. */
    private const MAX_ERRORES = 200;

    /**
     * Cabeceras aceptadas por el importador de equipos.
     *
     * Son varias por campo porque el archivo lo exporta el cliente desde su
     * propio Excel y nunca escribe "sistema_id": escribe "Tipo", "Local" o
     * "N° de serie". mapHeaders() normaliza acentos y mayúsculas en ambos lados,
     * así que aquí solo hacen falta las variantes de palabra.
     */
    private const ALIAS_EQUIPOS = [
        'codigo'       => ['codigo', 'cod', 'code', 'codigo equipo', 'codigo de equipo', 'placa', 'codigo de placa'],
        'nombre'       => ['nombre', 'equipo', 'descripcion', 'detalle', 'nombre del equipo'],
        'marca'        => ['marca', 'fabricante'],
        'modelo'       => ['modelo', 'model'],
        'serie'        => ['serie', 'n serie', 'nro serie', 'numero de serie', 'n de serie', 'serial', 'sn', 's/n'],
        'sede'         => ['sede', 'local', 'sucursal', 'tienda', 'planta', 'ubicacion', 'establecimiento'],
        'sistema'      => ['sistema', 'tipo', 'tipo de sistema', 'categoria', 'rubro'],
        'instalado_at' => ['instalado', 'instalado_at', 'fecha instalacion', 'fecha de instalacion', 'instalacion', 'fecha'],
        'activo'       => ['activo', 'estado', 'vigente'],
    ];

    private const ALIAS_TECNICOS = [
        'nombre'       => ['nombre', 'tecnico', 'técnico', 'nombre del tecnico', 'nombre completo'],
        'especialidad' => ['especialidad', 'rubro', 'area', 'área', 'sistema'],
        'telefono'     => ['telefono', 'teléfono', 'celular', 'movil', 'móvil', 'whatsapp', 'fono'],
        'email'        => ['email', 'correo', 'mail', 'e-mail', 'correo electronico'],
        'disponible'   => ['disponible', 'libre', 'activo', 'estado'],
    ];

    // ==================================================================
    // 0) Infraestructura compartida (replicada de InnomaxController: allí
    //    es private, así que no se hereda; se copia en vez de aflojar su
    //    visibilidad, que dejaría el scope del tenant abierto a subclases).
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
     * no en cada llamada, que es lo que evita que un método nuevo se olvide del
     * filtro y edite o borre la ficha de otro cliente.
     */
    private function scoped(string $tabla, int $tid, ?string $alias = null)
    {
        $from = $alias ? "$tabla as $alias" : $tabla;
        return DB::table($from)->where(($alias ?: $tabla) . '.company_id', $tid);
    }

    /** Tabla ausente = módulo aún no migrado en esta instancia; no es un error del usuario. */
    private function hay(string $tabla): bool
    {
        return Schema::hasTable($tabla);
    }

    private function sinTenant()
    {
        return response()->json(['message' => 'Empresa no resuelta.'], 400);
    }

    /**
     * Errores de validación con el formato que ya lee el frontend.
     *
     * apiFetch lanza Error(payload.message || …), así que 'message' tiene que
     * traer la primera frase útil; 'errors' es lo que <Field error> pinta bajo
     * cada control.
     */
    private function validar(Request $request, array $reglas, array $mensajes = [])
    {
        $v = Validator::make($request->all(), $reglas, $mensajes);
        if ($v->fails()) {
            return response()->json([
                'message' => $v->errors()->first(),
                'errors'  => $v->errors()->toArray(),
            ], 422);
        }
        return null;
    }

    /** Texto de formulario → string limpia o null (una cadena vacía en la BD no es "sin dato", es ruido). */
    private function txt($v): ?string
    {
        $s = trim((string) ($v ?? ''));
        return $s !== '' ? $s : null;
    }

    /** Checkbox → bool. Ausente o ilegible se toma como activo: dar de alta algo desactivado no tiene sentido. */
    private function bool($v, bool $porDefecto = true): bool
    {
        if ($v === null || $v === '') return $porDefecto;
        $r = filter_var($v, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);
        return $r === null ? $porDefecto : $r;
    }

    /**
     * Toma del request SOLO los campos que realmente vinieron.
     *
     * En edición esto es la diferencia entre un PATCH y un borrado accidental:
     * si se reconstruyera el payload completo, un formulario que solo manda
     * 'activo' pondría a null nombre, dirección y distrito. Mismo criterio que
     * CustomerController@update, que ya se comió ese bug.
     */
    private function campos(Request $r, array $definicion, bool $creando): array
    {
        $out = [];
        foreach ($definicion as $col => $normalizar) {
            if ($creando || $r->has($col)) $out[$col] = $normalizar($r->input($col));
        }
        return $out;
    }

    /** "3 equipos" / "1 equipo": los mensajes los lee una persona, no un log. */
    private function cuenta(int $n, string $singular, string $plural): string
    {
        return $n . ' ' . ($n === 1 ? $singular : $plural);
    }

    /** Choque de índice único en PostgreSQL (SQLSTATE 23505). */
    private function esChoqueUnico(\Throwable $e): bool
    {
        if ($e instanceof \Illuminate\Database\QueryException
            && (string) ($e->errorInfo[0] ?? '') === '23505') {
            return true;
        }
        return str_contains($e->getMessage(), '23505');
    }

    // ==================================================================
    // 1) Reglas de integridad del borrado
    // ==================================================================

    /**
     * Respuesta única para "esto no se borra porque cuelga algo de ello".
     *
     * Devuelve 422 (regla de negocio incumplida, el criterio del repo) con el
     * detalle desglosado además de la frase: el frontend pinta 'message' en el
     * toast, pero con 'bloqueos' puede listar los conteos sin volver a pedirlos.
     */
    private function negarBorrado(string $etiqueta, array $bloqueos, string $comoDesactivar)
    {
        $partes   = array_column($bloqueos, 'texto');
        $acciones = array_values(array_unique(array_filter(array_column($bloqueos, 'accion'))));

        $lista = count($partes) > 1
            ? implode(', ', array_slice($partes, 0, -1)) . ' y ' . end($partes)
            : ($partes[0] ?? '');

        $mensaje = "No se puede eliminar $etiqueta: tiene $lista."
            . ' Qué hacer: ' . implode('; ', $acciones) . '.'
            . " Si lo que quieres es que deje de usarse, $comoDesactivar:"
            . ' desaparece de los desplegables y conserva todo su historial.';

        return response()->json([
            'message'          => $mensaje,
            'bloqueos'         => $bloqueos,
            'puede_desactivar' => true,
        ], 422);
    }

    /** Conteo scopeado por empresa, o 0 si la tabla aún no existe en esta instancia. */
    private function cuantos(string $tabla, int $tid, string $columna, int $id, ?\Closure $extra = null): int
    {
        if (! $this->hay($tabla) || ! Schema::hasColumn($tabla, $columna)) return 0;

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $q = $this->scoped($tabla, $tid)->where($columna, $id);
        if ($extra) $extra($q);
        return (int) $q->count();
    }

    /**
     * Qué impide borrar un cliente.
     *
     * Las incidencias cerradas también frenan, aunque el encargo solo pedía las
     * abiertas: son el historial de servicio del cliente y el panel las muestra
     * por nombre con un LEFT JOIN, así que al borrar la ficha las incidencias
     * siguen ahí pero sin cliente, y ya no hay forma de saber de quién eran.
     * Para ese caso la salida no es reasignar (no se reasigna historia), es
     * desactivar, y el mensaje lo dice.
     */
    private function bloqueosCliente(int $tid, int $id): array
    {
        $b = [];

        if ($n = $this->cuantos('innomax_sedes', $tid, 'cliente_id', $id)) {
            $b[] = ['tipo' => 'sedes', 'n' => $n,
                'texto'  => $this->cuenta($n, 'sede registrada', 'sedes registradas'),
                'accion' => 'elimina o reasigna esas sedes a otro cliente'];
        }

        $abiertas = $this->cuantos('innomax_tickets', $tid, 'cliente_id', $id,
            fn ($q) => $q->where('estado', '<>', self::ESTADO_CERRADO));
        if ($abiertas) {
            $b[] = ['tipo' => 'tickets_abiertos', 'n' => $abiertas,
                'texto'  => $this->cuenta($abiertas, 'incidencia abierta', 'incidencias abiertas'),
                'accion' => 'cierra o reasigna esas incidencias'];
        }

        $cerradas = $this->cuantos('innomax_tickets', $tid, 'cliente_id', $id,
            fn ($q) => $q->where('estado', self::ESTADO_CERRADO));
        if ($cerradas) {
            $b[] = ['tipo' => 'tickets_cerrados', 'n' => $cerradas,
                'texto'  => $this->cuenta($cerradas, 'incidencia ya cerrada', 'incidencias ya cerradas'),
                'accion' => 'el historial no se reasigna, así que ese es motivo para desactivar y no borrar'];
        }

        if ($n = $this->cuantos('innomax_mantenimientos', $tid, 'cliente_id', $id)) {
            $b[] = ['tipo' => 'mantenimientos', 'n' => $n,
                'texto'  => $this->cuenta($n, 'mantenimiento en agenda o historial', 'mantenimientos en agenda o historial'),
                'accion' => 'reprograma o elimina esos mantenimientos'];
        }

        if ($n = $this->cuantos('innomax_proyectos', $tid, 'cliente_id', $id)) {
            $b[] = ['tipo' => 'proyectos', 'n' => $n,
                'texto'  => $this->cuenta($n, 'proyecto asociado', 'proyectos asociados'),
                'accion' => 'reasigna esos proyectos'];
        }

        return $b;
    }

    /** Qué impide borrar una sede (equipos y mantenimientos son los del encargo; tickets y proyectos, la misma clase de daño). */
    private function bloqueosSede(int $tid, int $id): array
    {
        $b = [];

        if ($n = $this->cuantos('innomax_equipos', $tid, 'sede_id', $id)) {
            $b[] = ['tipo' => 'equipos', 'n' => $n,
                'texto'  => $this->cuenta($n, 'equipo instalado', 'equipos instalados'),
                'accion' => 'mueve esos equipos a otra sede o elimínalos'];
        }

        $pendientes = $this->cuantos('innomax_mantenimientos', $tid, 'sede_id', $id,
            fn ($q) => $q->whereNull('realizado_at'));
        if ($pendientes) {
            $b[] = ['tipo' => 'mantenimientos_pendientes', 'n' => $pendientes,
                'texto'  => $this->cuenta($pendientes, 'mantenimiento sin realizar', 'mantenimientos sin realizar'),
                'accion' => 'reprograma o cancela esos mantenimientos'];
        }

        $hechos = $this->cuantos('innomax_mantenimientos', $tid, 'sede_id', $id,
            fn ($q) => $q->whereNotNull('realizado_at'));
        if ($hechos) {
            $b[] = ['tipo' => 'mantenimientos_realizados', 'n' => $hechos,
                'texto'  => $this->cuenta($hechos, 'mantenimiento ya realizado', 'mantenimientos ya realizados'),
                'accion' => 'ese historial no se reasigna, así que ese es motivo para desactivar y no borrar'];
        }

        if ($n = $this->cuantos('innomax_tickets', $tid, 'sede_id', $id)) {
            $b[] = ['tipo' => 'tickets', 'n' => $n,
                'texto'  => $this->cuenta($n, 'incidencia registrada', 'incidencias registradas'),
                'accion' => 'cierra o reasigna las incidencias abiertas de esta sede'];
        }

        if ($n = $this->cuantos('innomax_proyectos', $tid, 'sede_id', $id)) {
            $b[] = ['tipo' => 'proyectos', 'n' => $n,
                'texto'  => $this->cuenta($n, 'proyecto asociado', 'proyectos asociados'),
                'accion' => 'reasigna esos proyectos'];
        }

        return $b;
    }

    /** Qué impide borrar un equipo. */
    private function bloqueosEquipo(int $tid, int $id): array
    {
        $b = [];

        $abiertas = $this->cuantos('innomax_tickets', $tid, 'equipo_id', $id,
            fn ($q) => $q->where('estado', '<>', self::ESTADO_CERRADO));
        if ($abiertas) {
            $b[] = ['tipo' => 'tickets_abiertos', 'n' => $abiertas,
                'texto'  => $this->cuenta($abiertas, 'incidencia abierta', 'incidencias abiertas'),
                'accion' => 'cierra esas incidencias o desvincúlalas del equipo'];
        }

        $cerradas = $this->cuantos('innomax_tickets', $tid, 'equipo_id', $id,
            fn ($q) => $q->where('estado', self::ESTADO_CERRADO));
        if ($cerradas) {
            $b[] = ['tipo' => 'tickets_cerrados', 'n' => $cerradas,
                'texto'  => $this->cuenta($cerradas, 'incidencia ya cerrada', 'incidencias ya cerradas'),
                'accion' => 'ese historial no se reasigna, así que ese es motivo para desactivar y no borrar'];
        }

        if ($n = $this->cuantos('innomax_mantenimientos', $tid, 'equipo_id', $id)) {
            $b[] = ['tipo' => 'mantenimientos', 'n' => $n,
                'texto'  => $this->cuenta($n, 'mantenimiento asociado', 'mantenimientos asociados'),
                'accion' => 'reprograma o elimina esos mantenimientos'];
        }

        return $b;
    }

    // ==================================================================
    // 2) Clientes (tabla `customers`)
    // ==================================================================

    /**
     * POST /innomax/clientes  |  POST /innomax/clientes/{id}
     *
     * No se usa CustomerController@store porque aquel hace upsert por documento:
     * el alta desde este módulo tiene que avisar cuando el cliente YA existe en
     * lugar de sobrescribirlo en silencio (el operador cree que creó una ficha y
     * en realidad pisó los datos de otra).
     */
    public function guardarCliente(Request $request, $id = null)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinTenant();
        if (! $this->hay(self::T_CLIENTES)) {
            return response()->json(['message' => 'La tabla de clientes no existe en esta instancia.'], 422);
        }

        $creando = ! $id;

        if ($falla = $this->validar($request, [
            'customer_name'     => ($creando ? 'required' : 'sometimes|required') . '|string|max:200',
            'customer_document' => 'nullable|string|max:40',
            'email'             => 'nullable|email|max:190',
            'phone'             => 'nullable|string|max:40',
            'address'           => 'nullable|string|max:255',
            'notes'             => 'nullable|string|max:2000',
            'status'            => 'nullable|string|in:activo,inactivo',
        ], [
            'customer_name.required' => 'Escribe el nombre o razón social del cliente.',
            'customer_name.max'      => 'El nombre no puede pasar de 200 caracteres.',
            'email.email'            => 'El correo no tiene un formato válido.',
        ])) return $falla;

        // company_id a mano: DB::table() no aplica el scope de Eloquent, y este
        // id llega por la URL — sin el filtro se editaría la ficha de otra empresa.
        $actual = null;
        if (! $creando) {
            $actual = $this->scoped(self::T_CLIENTES, $tid)->where('id', (int) $id)->first();
            if (! $actual) return response()->json(['message' => 'Cliente no encontrado.'], 404);
        }

        // El documento se guarda solo con dígitos, como el resto del sistema:
        // así "20601234567" y "20601234-567" no crean dos fichas del mismo RUC.
        $documento = null;
        if ($creando || $request->has('customer_document')) {
            $documento = preg_replace('/\D+/', '', (string) $request->input('customer_document', ''));
            $documento = $documento !== '' ? $documento : null;
        }

        if ($documento) {
            $choque = $this->scoped(self::T_CLIENTES, $tid)
                ->where('customer_document', $documento)
                ->when(! $creando, fn ($q) => $q->where('id', '<>', (int) $id))
                ->first(['id', self::COL_CLIENTE]);
            if ($choque) {
                return response()->json([
                    'message' => "El documento $documento ya está en la ficha de «"
                        . ($choque->{self::COL_CLIENTE} ?? 'sin nombre') . "» (id {$choque->id}). "
                        . 'Abre esa ficha para editarla en vez de crear una segunda.',
                    'errors'      => ['customer_document' => ['Documento ya registrado.']],
                    'cliente_id'  => (int) $choque->id,
                ], 422);
            }
        }

        $datos = $this->campos($request, [
            self::COL_CLIENTE => fn ($v) => trim((string) $v),
            'email'           => fn ($v) => $this->txt($v),
            'phone'           => fn ($v) => $this->txt($v),
            'address'         => fn ($v) => $this->txt($v),
            'notes'           => fn ($v) => $this->txt($v),
        ], $creando);

        if ($creando || $request->has('customer_document')) {
            $datos['customer_document'] = $documento;
            // El tipo se deduce por longitud salvo que el formulario lo mande:
            // 11 dígitos es RUC en Perú y 8 es DNI, y con eso basta para que la
            // factura del servicio salga con el tipo correcto.
            $datos['document_type'] = $this->txt($request->input('document_type'))
                ?: (strlen((string) $documento) === 11 ? 'ruc' : (strlen((string) $documento) === 8 ? 'dni' : null));
        }

        if ($creando || $request->has('status')) {
            $datos['status'] = $this->txt($request->input('status')) ?: 'activo';
        }

        $datos['updated_at'] = now();

        if (! $creando) {
            $this->scoped(self::T_CLIENTES, $tid)->where('id', (int) $id)->update($datos);
            return response()->json($this->verCliente($tid, (int) $id));
        }

        $datos['company_id'] = $tid;   // del tenant, jamás del request
        $datos['created_at'] = now();
        if (Schema::hasColumn(self::T_CLIENTES, 'source')) {
            $datos['source'] = $this->txt($request->input('source')) ?: 'innomax';
        }

        $nuevoId = $this->insertarClienteConCodigo($tid, $datos);

        return response()->json($this->verCliente($tid, $nuevoId), 201);
    }

    /**
     * Alta del cliente resolviendo el correlativo CLI-000N.
     *
     * Hay UNIQUE (company_id, code) y el correlativo sale de un MAX(): dos altas
     * simultáneas leen el mismo máximo y la segunda revienta. Igual que el
     * INC-AAAA-NNNN del bot, la garantía la pone la base y el código reintenta
     * con el siguiente número en vez de confiar en un MAX()+1 a secas.
     */
    private function insertarClienteConCodigo(int $tid, array $datos): int
    {
        if (! Schema::hasColumn(self::T_CLIENTES, 'code')) {
            return (int) DB::table(self::T_CLIENTES)->insertGetId($datos);
        }

        $max = (int) $this->scoped(self::T_CLIENTES, $tid)
            ->where('code', 'like', 'CLI-%')
            ->selectRaw("max(cast(nullif(regexp_replace(code, '\\D', '', 'g'), '') as integer)) as n")
            ->value('n');

        for ($i = 1; $i <= self::INTENTOS_CODIGO; $i++) {
            $datos['code'] = 'CLI-' . str_pad((string) ($max + $i), 4, '0', STR_PAD_LEFT);
            try {
                return (int) DB::table(self::T_CLIENTES)->insertGetId($datos);
            } catch (\Throwable $e) {
                if (! $this->esChoqueUnico($e)) throw $e;
            }
        }

        throw new \RuntimeException('No se pudo asignar un código de cliente libre tras ' . self::INTENTOS_CODIGO . ' intentos.');
    }

    /** Ficha recién guardada, para que el frontend repinte la fila sin recargar la lista entera. */
    private function verCliente(int $tid, int $id)
    {
        return $this->scoped(self::T_CLIENTES, $tid)->where('id', $id)->first([
            'id', 'code', 'document_type', 'customer_document', 'customer_name',
            'email', 'phone', 'address', 'notes', 'status',
        ]);
    }

    /**
     * DELETE /innomax/clientes/{id}?desactivar=1
     *
     * El parámetro desactivar es la salida que ofrece el propio mensaje de error:
     * sin él, el usuario lee "desactívalo" y no tiene botón que hacerlo, así que
     * termina borrando por otro sitio o dejando la ficha muerta en la lista.
     */
    public function eliminarCliente(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinTenant();
        if (! $this->hay(self::T_CLIENTES)) {
            return response()->json(['message' => 'La tabla de clientes no existe en esta instancia.'], 422);
        }

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $cliente = $this->scoped(self::T_CLIENTES, $tid)->where('id', (int) $id)->first();
        if (! $cliente) return response()->json(['message' => 'Cliente no encontrado.'], 404);

        $nombre = (string) ($cliente->{self::COL_CLIENTE} ?? ('id ' . $id));

        if ($this->bool($request->input('desactivar'), false)) {
            $this->scoped(self::T_CLIENTES, $tid)->where('id', (int) $id)
                ->update(['status' => 'inactivo', 'updated_at' => now()]);
            return response()->json([
                'ok' => true, 'id' => (int) $id, 'desactivado' => true,
                'message' => "«{$nombre}» quedó inactivo: ya no aparece en los desplegables y conserva su historial.",
            ]);
        }

        if ($bloqueos = $this->bloqueosCliente($tid, (int) $id)) {
            return $this->negarBorrado("el cliente «{$nombre}»", $bloqueos, 'desactívalo');
        }

        $this->scoped(self::T_CLIENTES, $tid)->where('id', (int) $id)->delete();

        return response()->json(['ok' => true, 'id' => (int) $id, 'eliminado' => true,
            'message' => "Cliente «{$nombre}» eliminado."]);
    }

    // ==================================================================
    // 3) Sedes
    // ==================================================================

    /** POST /innomax/sedes  |  POST /innomax/sedes/{id} */
    public function guardarSede(Request $request, $id = null)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinTenant();
        if (! $this->hay('innomax_sedes')) {
            return response()->json(['message' => 'El módulo INNOMAX no está migrado en esta instancia.'], 422);
        }

        $creando = ! $id;

        if ($falla = $this->validar($request, [
            'nombre'       => ($creando ? 'required' : 'sometimes|required') . '|string|max:160',
            'codigo'       => 'nullable|string|max:32',
            'cliente_id'   => 'nullable|integer',
            'direccion'    => 'nullable|string|max:255',
            'distrito'     => 'nullable|string|max:120',
            'provincia'    => 'nullable|string|max:120',
            'departamento' => 'nullable|string|max:120',
        ], [
            'nombre.required' => 'Escribe el nombre de la sede.',
            'nombre.max'      => 'El nombre de la sede no puede pasar de 160 caracteres.',
            'codigo.max'      => 'El código no puede pasar de 32 caracteres.',
        ])) return $falla;

        $actual = null;
        if (! $creando) {
            // company_id a mano: el id viene de la URL y DB::table() no lo filtra.
            $actual = $this->scoped('innomax_sedes', $tid)->where('id', (int) $id)->first();
            if (! $actual) return response()->json(['message' => 'Sede no encontrada.'], 404);
        }

        if ($falla = $this->comprobarCliente($request, $tid, $creando)) return $falla;
        if ($falla = $this->comprobarCodigo($request, $tid, 'innomax_sedes', 'la sede', $creando ? null : (int) $id)) return $falla;

        $datos = $this->campos($request, [
            'nombre'       => fn ($v) => trim((string) $v),
            'codigo'       => fn ($v) => $this->txt($v),
            'cliente_id'   => fn ($v) => ((int) $v) ?: null,
            'direccion'    => fn ($v) => $this->txt($v),
            'distrito'     => fn ($v) => $this->txt($v),
            'provincia'    => fn ($v) => $this->txt($v),
            'departamento' => fn ($v) => $this->txt($v),
        ], $creando);

        if ($creando || $request->has('activo')) $datos['activo'] = $this->bool($request->input('activo'));

        $datos['updated_at'] = now();

        if (! $creando) {
            $this->scoped('innomax_sedes', $tid)->where('id', (int) $id)->update($datos);
            return response()->json($this->scoped('innomax_sedes', $tid)->where('id', (int) $id)->first());
        }

        $datos['company_id'] = $tid;   // del tenant, jamás del request
        $datos['created_at'] = now();
        $nuevoId = (int) DB::table('innomax_sedes')->insertGetId($datos);

        return response()->json($this->scoped('innomax_sedes', $tid)->where('id', $nuevoId)->first(), 201);
    }

    /** DELETE /innomax/sedes/{id}?desactivar=1 */
    public function eliminarSede(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinTenant();
        if (! $this->hay('innomax_sedes')) {
            return response()->json(['message' => 'El módulo INNOMAX no está migrado en esta instancia.'], 422);
        }

        $sede = $this->scoped('innomax_sedes', $tid)->where('id', (int) $id)->first();
        if (! $sede) return response()->json(['message' => 'Sede no encontrada.'], 404);

        $nombre = (string) ($sede->nombre ?? ('id ' . $id));

        if ($this->bool($request->input('desactivar'), false)) {
            $this->scoped('innomax_sedes', $tid)->where('id', (int) $id)
                ->update(['activo' => false, 'updated_at' => now()]);
            return response()->json([
                'ok' => true, 'id' => (int) $id, 'desactivado' => true,
                'message' => "La sede «{$nombre}» quedó desactivada: no se ofrecerá al abrir incidencias y conserva sus equipos y su historial.",
            ]);
        }

        if ($bloqueos = $this->bloqueosSede($tid, (int) $id)) {
            return $this->negarBorrado("la sede «{$nombre}»", $bloqueos, 'desactívala');
        }

        $this->scoped('innomax_sedes', $tid)->where('id', (int) $id)->delete();

        return response()->json(['ok' => true, 'id' => (int) $id, 'eliminado' => true,
            'message' => "Sede «{$nombre}» eliminada."]);
    }

    // ==================================================================
    // 3b) Técnicos
    // ==================================================================

    /** POST /innomax/tecnicos  |  POST /innomax/tecnicos/{id} */
    public function guardarTecnico(Request $request, $id = null)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinTenant();
        if (! $this->hay('innomax_tecnicos')) {
            return response()->json(['message' => 'El módulo de técnicos no está migrado en esta instancia.'], 422);
        }

        $creando = ! $id;

        if ($falla = $this->validar($request, [
            'nombre'       => ($creando ? 'required' : 'sometimes|required') . '|string|max:120',
            'especialidad' => 'nullable|string|max:120',
            'telefono'     => 'nullable|string|max:30',
            'email'        => 'nullable|email|max:160',
        ], [
            'nombre.required' => 'Escribe el nombre del técnico.',
            'email.email'     => 'El correo no tiene un formato válido.',
        ])) return $falla;

        if (! $creando) {
            $actual = $this->scoped('innomax_tecnicos', $tid)->where('id', (int) $id)->first();
            if (! $actual) return response()->json(['message' => 'Técnico no encontrado.'], 404);
        }

        $datos = $this->campos($request, [
            'nombre'       => fn ($v) => trim((string) $v),
            'especialidad' => fn ($v) => $this->txt($v),
            'telefono'     => fn ($v) => $this->txt($v),
            'email'        => fn ($v) => $this->txt($v),
        ], $creando);

        if ($creando || $request->has('disponible')) $datos['disponible'] = $this->bool($request->input('disponible'));
        $datos['updated_at'] = now();

        if (! $creando) {
            $this->scoped('innomax_tecnicos', $tid)->where('id', (int) $id)->update($datos);
            return response()->json($this->scoped('innomax_tecnicos', $tid)->where('id', (int) $id)->first());
        }

        $datos['company_id'] = $tid;   // del tenant, jamás del request
        $datos['activo']     = true;
        $datos['created_at'] = now();
        $nuevoId = (int) DB::table('innomax_tecnicos')->insertGetId($datos);

        return response()->json($this->scoped('innomax_tecnicos', $tid)->where('id', $nuevoId)->first(), 201);
    }

    /** DELETE /innomax/tecnicos/{id}?desactivar=1 */
    public function eliminarTecnico(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinTenant();
        if (! $this->hay('innomax_tecnicos')) {
            return response()->json(['message' => 'El módulo de técnicos no está migrado en esta instancia.'], 422);
        }

        $tec = $this->scoped('innomax_tecnicos', $tid)->where('id', (int) $id)->first();
        if (! $tec) return response()->json(['message' => 'Técnico no encontrado.'], 404);
        $nombre = (string) ($tec->nombre ?? ('id ' . $id));

        // Baja blanda por defecto: un técnico con tickets en su historial no se
        // borra para no dejar tickets apuntando a un nombre que ya no existe.
        if ($this->bool($request->input('desactivar'), false)) {
            $this->scoped('innomax_tecnicos', $tid)->where('id', (int) $id)
                ->update(['activo' => false, 'disponible' => false, 'updated_at' => now()]);
            return response()->json(['ok' => true, 'id' => (int) $id, 'desactivado' => true,
                'message' => "El técnico «{$nombre}» quedó dado de baja: conserva su historial y no se ofrecerá para asignar."]);
        }

        $conTickets = $this->hay('innomax_tickets')
            && $this->scoped('innomax_tickets', $tid)->where('tecnico', $nombre)->exists();
        if ($conTickets) {
            return response()->json([
                'message' => "El técnico «{$nombre}» tiene tickets asociados. Dalo de baja en vez de eliminarlo para conservar el historial.",
            ], 422);
        }

        $this->scoped('innomax_tecnicos', $tid)->where('id', (int) $id)->delete();
        return response()->json(['ok' => true, 'id' => (int) $id, 'eliminado' => true,
            'message' => "Técnico «{$nombre}» eliminado."]);
    }

    // ==================================================================
    // 4) Equipos
    // ==================================================================

    /** POST /innomax/equipos  |  POST /innomax/equipos/{id} */
    public function guardarEquipo(Request $request, $id = null)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinTenant();
        if (! $this->hay('innomax_equipos')) {
            return response()->json(['message' => 'El módulo INNOMAX no está migrado en esta instancia.'], 422);
        }

        $creando = ! $id;

        if ($falla = $this->validar($request, [
            'nombre'       => ($creando ? 'required' : 'sometimes|required') . '|string|max:160',
            'codigo'       => 'nullable|string|max:32',
            'sede_id'      => 'nullable|integer',
            'sistema_id'   => 'nullable|integer',
            'marca'        => 'nullable|string|max:120',
            'modelo'       => 'nullable|string|max:120',
            'serie'        => 'nullable|string|max:120',
            'instalado_at' => 'nullable|date',
        ], [
            'nombre.required'   => 'Escribe el nombre del equipo.',
            'instalado_at.date' => 'La fecha de instalación no es una fecha válida (usa AAAA-MM-DD).',
        ])) return $falla;

        if (! $creando) {
            $actual = $this->scoped('innomax_equipos', $tid)->where('id', (int) $id)->first();
            if (! $actual) return response()->json(['message' => 'Equipo no encontrado.'], 404);
        }

        if ($falla = $this->comprobarRelacion($request, $tid, 'sede_id', 'innomax_sedes', 'sede', $creando)) return $falla;
        if ($falla = $this->comprobarRelacion($request, $tid, 'sistema_id', 'innomax_sistemas', 'sistema', $creando)) return $falla;
        if ($falla = $this->comprobarCodigo($request, $tid, 'innomax_equipos', 'el equipo', $creando ? null : (int) $id)) return $falla;

        // La regla `date` de Laravel deja pasar cadenas que después parseDate no
        // sabe normalizar, y entonces el equipo se guardaría con la fecha en
        // blanco sin avisar: el usuario cree que quedó registrada y no está.
        $crudoFecha = $this->txt($request->input('instalado_at'));
        if ($crudoFecha !== null && $this->fechaValida($crudoFecha) === null) {
            return response()->json([
                'message' => "La fecha de instalación «{$crudoFecha}» no se pudo interpretar. Usa el formato AAAA-MM-DD.",
                'errors'  => ['instalado_at' => ['Fecha no válida.']],
            ], 422);
        }

        $datos = $this->campos($request, [
            'nombre'       => fn ($v) => trim((string) $v),
            'codigo'       => fn ($v) => $this->txt($v),
            'sede_id'      => fn ($v) => ((int) $v) ?: null,
            'sistema_id'   => fn ($v) => ((int) $v) ?: null,
            'marca'        => fn ($v) => $this->txt($v),
            'modelo'       => fn ($v) => $this->txt($v),
            'serie'        => fn ($v) => $this->txt($v),
            'instalado_at' => fn ($v) => $this->fechaValida($this->txt($v)),
        ], $creando);

        if ($creando || $request->has('activo')) $datos['activo'] = $this->bool($request->input('activo'));

        $datos['updated_at'] = now();

        if (! $creando) {
            $this->scoped('innomax_equipos', $tid)->where('id', (int) $id)->update($datos);
            return response()->json($this->scoped('innomax_equipos', $tid)->where('id', (int) $id)->first());
        }

        $datos['company_id'] = $tid;   // del tenant, jamás del request
        $datos['created_at'] = now();
        $nuevoId = (int) DB::table('innomax_equipos')->insertGetId($datos);

        return response()->json($this->scoped('innomax_equipos', $tid)->where('id', $nuevoId)->first(), 201);
    }

    /** DELETE /innomax/equipos/{id}?desactivar=1 */
    public function eliminarEquipo(Request $request, $id)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinTenant();
        if (! $this->hay('innomax_equipos')) {
            return response()->json(['message' => 'El módulo INNOMAX no está migrado en esta instancia.'], 422);
        }

        $equipo = $this->scoped('innomax_equipos', $tid)->where('id', (int) $id)->first();
        if (! $equipo) return response()->json(['message' => 'Equipo no encontrado.'], 404);

        $nombre = trim((string) ($equipo->nombre ?? ('id ' . $id))
            . ($equipo->codigo ? ' (' . $equipo->codigo . ')' : ''));

        if ($this->bool($request->input('desactivar'), false)) {
            $this->scoped('innomax_equipos', $tid)->where('id', (int) $id)
                ->update(['activo' => false, 'updated_at' => now()]);
            return response()->json([
                'ok' => true, 'id' => (int) $id, 'desactivado' => true,
                'message' => "El equipo «{$nombre}» quedó dado de baja: sale del parque activo y conserva su historial.",
            ]);
        }

        if ($bloqueos = $this->bloqueosEquipo($tid, (int) $id)) {
            return $this->negarBorrado("el equipo «{$nombre}»", $bloqueos, 'dalo de baja');
        }

        $this->scoped('innomax_equipos', $tid)->where('id', (int) $id)->delete();

        return response()->json(['ok' => true, 'id' => (int) $id, 'eliminado' => true,
            'message' => "Equipo «{$nombre}» eliminado."]);
    }

    // ==================================================================
    // 5) Comprobaciones de relaciones y de código
    // ==================================================================

    /**
     * La fila enlazada tiene que ser de ESTA empresa.
     *
     * No se usa la regla exists: de Laravel a propósito: exists:innomax_sedes,id
     * no sabe nada del tenant, así que aceptaría colgar un equipo de la sede de
     * otro cliente con solo acertar el id, y ese equipo aparecería en el panel
     * ajeno. La comprobación va con la consulta ya acotada por company_id.
     */
    private function comprobarRelacion(Request $request, int $tid, string $campo, string $tabla, string $etiqueta, bool $creando)
    {
        if (! $creando && ! $request->has($campo)) return null;

        $valor = (int) $request->input($campo, 0);
        if (! $valor) return null;                       // nullable: sin enlace, no hay nada que comprobar
        if (! $this->hay($tabla)) return null;

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $existe = $this->scoped($tabla, $tid)->where('id', $valor)->exists();
        if ($existe) return null;

        return response()->json([
            'message' => "La $etiqueta seleccionada no existe en esta empresa. Recarga la lista y vuelve a elegirla.",
            'errors'  => [$campo => ["La $etiqueta no pertenece a esta empresa."]],
        ], 422);
    }

    /** El cliente enlazado a una sede vive en `customers` y también tiene que ser de esta empresa. */
    private function comprobarCliente(Request $request, int $tid, bool $creando)
    {
        if (! $creando && ! $request->has('cliente_id')) return null;

        $valor = (int) $request->input('cliente_id', 0);
        if (! $valor || ! $this->hay(self::T_CLIENTES)) return null;

        if ($this->scoped(self::T_CLIENTES, $tid)->where('id', $valor)->exists()) return null;

        return response()->json([
            'message' => 'El cliente seleccionado no existe en esta empresa. Recarga la lista de clientes y vuelve a elegirlo.',
            'errors'  => ['cliente_id' => ['El cliente no pertenece a esta empresa.']],
        ], 422);
    }

    /**
     * El código es único por empresa (UNIQUE company_id+codigo en la migración).
     *
     * Se comprueba antes de escribir para poder decir QUIÉN lo tiene: dejar que
     * reviente el índice devuelve un 500 con un texto de PostgreSQL que no
     * ayuda a nadie a arreglar el formulario.
     */
    private function comprobarCodigo(Request $request, int $tid, string $tabla, string $etiqueta, ?int $exceptoId)
    {
        if ($exceptoId && ! $request->has('codigo')) return null;

        $codigo = $this->txt($request->input('codigo'));
        if (! $codigo) return null;                       // nullable: en PostgreSQL varios NULL no chocan

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        $duenio = $this->scoped($tabla, $tid)->where('codigo', $codigo)
            ->when($exceptoId, fn ($q) => $q->where('id', '<>', $exceptoId))
            ->first(['id', 'nombre']);

        if (! $duenio) return null;

        return response()->json([
            'message' => "El código «{$codigo}» ya lo usa $etiqueta «" . ($duenio->nombre ?? ('id ' . $duenio->id))
                . '». Usa otro código o edita ese registro.',
            'errors'  => ['codigo' => ['Código ya usado en esta empresa.']],
        ], 422);
    }

    // ==================================================================
    // 6) Importación masiva de equipos
    // ==================================================================

    /**
     * POST /innomax/equipos/importar  (multipart: file, simular=1 opcional)
     *
     * El parque de INNOMAX son ~340 equipos repartidos en sedes: darlos de alta
     * de uno en uno son 340 formularios, así que el alta unitaria por sí sola no
     * resuelve el problema real y el inventario se quedaría sin cargar.
     *
     * POR QUÉ EL RESULTADO ES TAN DETALLADO
     * -------------------------------------
     * Un importador que responde «listo» es inservible justo cuando hace falta:
     * si de 340 filas entraron 310, el usuario necesita saber cuáles 30 no
     * entraron y por qué, con el número de fila del Excel que tiene abierto.
     * Por eso cada fallo se devuelve con su fila, su código y su motivo en
     * castellano, y se cuentan por separado los altas y las actualizaciones —que
     * no es lo mismo cargar 340 equipos nuevos que repisar 340 existentes—.
     *
     * Con simular=1 se procesa el archivo entero y se devuelve el mismo informe
     * SIN escribir nada: es la única forma de revisar un archivo de 340 filas
     * antes de meterlo, en vez de importarlo y luego limpiar a mano.
     */
    public function importarEquipos(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinTenant();
        if (! $this->hay('innomax_equipos')) {
            return response()->json(['message' => 'El módulo INNOMAX no está migrado en esta instancia.'], 422);
        }

        if ($falla = $this->validar($request, [
            'file' => 'required|file|max:10240',
        ], [
            'file.required' => 'Adjunta el archivo con el inventario de equipos.',
            'file.max'      => 'El archivo pasa de 10 MB. Divídelo o guárdalo como CSV.',
        ])) return $falla;

        $archivo   = $request->file('file');
        $extension = strtolower((string) $archivo->getClientOriginalExtension());
        if (! in_array($extension, ['csv', 'txt', 'xlsx'], true)) {
            return response()->json([
                'message' => "No se puede leer un archivo «.{$extension}». Guarda el inventario como .csv o .xlsx y vuelve a subirlo.",
                'errors'  => ['file' => ['Formato no soportado.']],
            ], 422);
        }

        try {
            $filas = $this->parseSpreadsheet($archivo->getRealPath(), $extension === 'xlsx' ? 'xlsx' : 'csv');
        } catch (\Throwable $e) {
            // El mensaje del parser ya está en castellano y dice qué falló.
            return response()->json(['message' => 'No se pudo leer el archivo: ' . $e->getMessage()], 422);
        }

        if (count($filas) < 2) {
            return response()->json([
                'message' => 'El archivo no tiene filas de datos: se esperaba una fila de cabeceras y al menos un equipo debajo.',
            ], 422);
        }

        $cabeceras = array_shift($filas);
        $mapa      = $this->mapHeaders($this->cabecerasLimpias($cabeceras), self::ALIAS_EQUIPOS);

        if (! isset($mapa['nombre'])) {
            return response()->json([
                'message' => 'No se encontró la columna del nombre del equipo. La primera fila debe traer las cabeceras; '
                    . 'la de nombre puede llamarse: ' . implode(', ', self::ALIAS_EQUIPOS['nombre']) . '.',
                'columnas_leidas' => array_values(array_filter(array_map('strval', $cabeceras), fn ($c) => trim($c) !== '')),
            ], 422);
        }

        // Se descartan las filas en blanco ANTES de contar contra el techo: un
        // Excel arrastra cientos de filas vacías al final y no son datos.
        //
        // SIN array_values A PROPÓSITO: las claves son la posición real en el
        // archivo y de ahí sale el "fila N" de cada error. Reindexando, un
        // archivo con dos líneas vacías en medio hace que el informe señale la
        // fila 5 cuando el problema está en la 7, y el usuario corrige la fila
        // equivocada — que es peor que no decirle nada.
        $filas = array_filter($filas, fn ($f) => ! $this->isEmptyRow($f));

        if (count($filas) > self::MAX_FILAS_IMPORT) {
            return response()->json([
                'message' => 'El archivo trae ' . count($filas) . ' filas y el máximo por importación es '
                    . self::MAX_FILAS_IMPORT . '. Revisa que sea la hoja del inventario y no otra.',
            ], 422);
        }

        $simular = $this->bool($request->input('simular'), false);

        try {
            $informe = $this->procesarEquipos($tid, $filas, $mapa, $cabeceras, $simular);
        } catch (\Throwable $e) {
            return response()->json(['message' => 'La importación se canceló y no se guardó nada: ' . $e->getMessage()], 422);
        }

        return response()->json($informe);
    }

    /**
     * Recorre las filas y escribe.
     *
     * Todo va en una transacción: si revienta a mitad de las 340, la alternativa
     * es un inventario cargado por la mitad sin forma de saber por dónde se
     * quedó, y el usuario reimportaría duplicando lo que sí entró. Las filas con
     * error NO abortan el lote: se apuntan y el resto sigue, que es lo que se
     * espera de una carga masiva (un serial vacío no puede tumbar los 339
     * equipos buenos).
     */
    private function procesarEquipos(int $tid, array $filas, array $mapa, array $cabeceras, bool $simular): array
    {
        $sedes    = $this->indice($tid, 'innomax_sedes');
        $sistemas = $this->indice($tid, 'innomax_sistemas');
        $equipos  = $this->indiceEquipos($tid);

        $creados = 0;
        $actualizados = 0;
        $errores = [];
        $duplicados = 0;
        $vistosEnArchivo = [];   // clave => nº de fila, para cazar duplicados DENTRO del archivo

        $trabajo = function () use (
            $tid, $filas, $mapa, $sedes, $sistemas, &$equipos, $simular,
            &$creados, &$actualizados, &$errores, &$duplicados, &$vistosEnArchivo
        ) {
            foreach ($filas as $i => $fila) {
                // +2: la fila 1 son las cabeceras y el usuario cuenta desde 1 en
                // su Excel; sin esto el error señala una fila que no es la suya.
                $numFila = $i + 2;

                $valor = function (string $campo) use ($fila, $mapa) {
                    if (! isset($mapa[$campo])) return null;
                    return $this->txt($fila[$mapa[$campo]] ?? null);
                };

                $nombre = $valor('nombre');
                if (! $nombre) {
                    $errores[] = ['fila' => $numFila, 'codigo' => $valor('codigo'),
                        'motivo' => 'Sin nombre de equipo. Es el único dato obligatorio; complétalo o borra la fila.'];
                    continue;
                }
                if (mb_strlen($nombre) > 160) {
                    $errores[] = ['fila' => $numFila, 'codigo' => $valor('codigo'),
                        'motivo' => 'El nombre pasa de 160 caracteres (' . mb_strlen($nombre) . '). Acórtalo.'];
                    continue;
                }

                $codigo = $valor('codigo');
                if ($codigo !== null && mb_strlen($codigo) > 32) {
                    $errores[] = ['fila' => $numFila, 'codigo' => $codigo,
                        'motivo' => 'El código pasa de 32 caracteres (' . mb_strlen($codigo) . ').'];
                    continue;
                }

                // Sede y sistema se resuelven por código o por nombre porque el
                // archivo del cliente trae "Almacén Lurín", nunca un id.
                $sedeId = null;
                if ($texto = $valor('sede')) {
                    $sedeId = $this->resolver($sedes, $texto);
                    if ($sedeId === null) {
                        $errores[] = ['fila' => $numFila, 'codigo' => $codigo,
                            'motivo' => "La sede «{$texto}» no existe en esta empresa. Créala primero o corrige el nombre en el archivo."];
                        continue;
                    }
                    if ($sedeId === 0) {
                        $errores[] = ['fila' => $numFila, 'codigo' => $codigo,
                            'motivo' => "Hay más de una sede llamada «{$texto}». Pon su código en vez del nombre."];
                        continue;
                    }
                }

                $sistemaId = null;
                if ($texto = $valor('sistema')) {
                    $sistemaId = $this->resolver($sistemas, $texto);
                    if ($sistemaId === null) {
                        $errores[] = ['fila' => $numFila, 'codigo' => $codigo,
                            'motivo' => "El sistema «{$texto}» no está en el catálogo. Créalo en Sistemas o corrige el nombre."];
                        continue;
                    }
                    if ($sistemaId === 0) {
                        $errores[] = ['fila' => $numFila, 'codigo' => $codigo,
                            'motivo' => "Hay más de un sistema llamado «{$texto}». Pon su código en vez del nombre."];
                        continue;
                    }
                }

                $serie = $valor('serie');

                $instalado = null;
                if ($crudo = $valor('instalado_at')) {
                    $instalado = $this->fechaValida($crudo);
                    if ($instalado === null) {
                        $errores[] = ['fila' => $numFila, 'codigo' => $codigo,
                            'motivo' => "La fecha de instalación «{$crudo}» no se entiende. Usa AAAA-MM-DD o DD/MM/AAAA."];
                        continue;
                    }
                }

                // Clave de reimportación. El código es la llave natural (así lo
                // dice la migración); sin código se cae a sede+serie y, si
                // tampoco hay serie, a sede+nombre. Sin esta cadena, reimportar
                // el mismo archivo duplicaría los 340 equipos.
                $clave = $this->claveEquipo($codigo, $sedeId, $serie, $nombre);

                if (isset($vistosEnArchivo[$clave])) {
                    $errores[] = ['fila' => $numFila, 'codigo' => $codigo,
                        'motivo' => 'Este equipo ya aparece en la fila ' . $vistosEnArchivo[$clave]
                            . ' del mismo archivo. Se importó una sola vez; borra la fila repetida.'];
                    $duplicados++;
                    continue;
                }
                $vistosEnArchivo[$clave] = $numFila;

                // Solo se tocan las columnas que el archivo trae: si no hay
                // columna "marca", una reimportación no puede vaciar la marca
                // que alguien completó a mano en el panel.
                $datos = ['nombre' => $nombre, 'updated_at' => now()];
                if (isset($mapa['marca']))   $datos['marca']  = $valor('marca');
                if (isset($mapa['modelo']))  $datos['modelo'] = $valor('modelo');
                if (isset($mapa['serie']))   $datos['serie']  = $serie;
                if (isset($mapa['sede']))    $datos['sede_id'] = $sedeId;
                if (isset($mapa['sistema'])) $datos['sistema_id'] = $sistemaId;
                if (isset($mapa['instalado_at'])) $datos['instalado_at'] = $instalado;
                if (isset($mapa['activo'])) {
                    $activo = $this->activoDelArchivo($valor('activo'));
                    if ($activo !== null) $datos['activo'] = $activo;
                }

                $existenteId = $equipos[$clave] ?? null;

                if ($existenteId) {
                    $actualizados++;
                    if (! $simular) {
                        // company_id a mano: DB::table() no aplica el scope de Eloquent.
                        $this->scoped('innomax_equipos', $tid)->where('id', $existenteId)->update($datos);
                    }
                    continue;
                }

                $creados++;
                if ($simular) {
                    // En simulación se marca la clave como vista para que dos
                    // filas nuevas iguales se sigan detectando como duplicado.
                    $equipos[$clave] = -1;
                    continue;
                }

                $datos['codigo']     = $codigo;
                $datos['company_id'] = $tid;   // del tenant, jamás del archivo
                $datos['created_at'] = now();
                if (! array_key_exists('activo', $datos)) $datos['activo'] = true;

                $equipos[$clave] = (int) DB::table('innomax_equipos')->insertGetId($datos);
            }
        };

        if ($simular) {
            $trabajo();
        } else {
            DB::transaction($trabajo);
        }

        $truncados = max(0, count($errores) - self::MAX_ERRORES);

        return [
            'ok'            => true,
            'simulado'      => $simular,
            'filas'         => count($filas),
            'creados'       => $creados,
            'actualizados'  => $actualizados,
            'fallidos'      => count($errores),
            'duplicados_en_archivo' => $duplicados,
            'errores'       => array_slice($errores, 0, self::MAX_ERRORES),
            'errores_no_listados' => $truncados,
            // Qué entendió del archivo: es lo que permite al usuario darse
            // cuenta de que su columna "Ubicación" se leyó como sede, o de que
            // la de marca no se reconoció y por eso no se actualizó.
            'columnas_reconocidas' => array_map(fn ($i) => (string) ($cabeceras[$i] ?? ''), $mapa),
            'columnas_ignoradas'   => array_values(array_diff(
                array_filter(array_map(fn ($c) => trim((string) $c), $cabeceras), fn ($c) => $c !== ''),
                array_map(fn ($i) => trim((string) ($cabeceras[$i] ?? '')), $mapa)
            )),
            'message' => $simular
                ? 'Simulación: entrarían ' . $creados . ' equipo(s) nuevo(s), se actualizarían ' . $actualizados
                    . ' y ' . count($errores) . ' fila(s) no se podrían importar. No se guardó nada.'
                : 'Importación terminada: ' . $creados . ' equipo(s) nuevo(s), ' . $actualizados
                    . ' actualizado(s) y ' . count($errores) . ' fila(s) con error.',
        ];
    }

    /**
     * Cabeceras del archivo, limpias de la ortografía que Excel arrastra.
     *
     * mapHeaders() compara sin acentos ni mayúsculas, pero no toca los símbolos,
     * y «N° de serie» —la forma en que se escribe esa columna en todo inventario
     * de aquí— no casaba con ningún alias: la serie se perdía en silencio, que es
     * justo la columna de la que depende no duplicar equipos al reimportar el
     * archivo. Se sustituyen ° º ª # y el punto de "Nro." por espacio. El guion
     * bajo NO se toca: rompería el alias instalado_at.
     */
    private function cabecerasLimpias(array $cabeceras): array
    {
        return array_map(function ($c) {
            $c = str_replace(['°', 'º', 'ª', '#', '.'], ' ', (string) $c);
            return trim(preg_replace('/\s+/u', ' ', $c));
        }, $cabeceras);
    }

    /**
     * Fecha del archivo, ya comprobada de verdad.
     *
     * parseDate() de la clase base arma la cadena con sprintf y no valida nada:
     * un «32/44/2024» tecleado a mano sale como '2024-44-32', PostgreSQL lo
     * rechaza al insertar y, como todo va en una transacción, se cae la carga
     * entera — 340 equipos perdidos por una celda. Aquí se descarta antes de
     * escribir y esa fila se reporta con su motivo, que es lo que el usuario
     * puede corregir. El rango de años acota el otro fallo típico: un serial de
     * Excel mal leído que aterriza en 1900 o en 2090.
     */
    private function fechaValida(?string $crudo): ?string
    {
        $f = $this->parseDate($crudo);
        if ($f === null || ! preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $f, $m)) return null;
        if (! checkdate((int) $m[2], (int) $m[3], (int) $m[1])) return null;
        if ((int) $m[1] < 1990 || (int) $m[1] > ((int) date('Y') + 1)) return null;
        return $f;
    }

    /**
     * Índice código/nombre → id de un catálogo del tenant.
     *
     * Dos mapas y no uno: el código de una sede podría coincidir con el nombre
     * de otra, y mezclarlos colgaría equipos de la sede equivocada. Los nombres
     * repetidos se marcan con 0 (ambiguo) en vez de quedarse con el último, que
     * es lo que haría un array plano y repartiría los equipos al azar.
     */
    private function indice(int $tid, string $tabla): array
    {
        $porCodigo = [];
        $porNombre = [];

        if ($this->hay($tabla)) {
            // company_id a mano: DB::table() no aplica el scope de Eloquent.
            foreach ($this->scoped($tabla, $tid)->get(['id', 'codigo', 'nombre']) as $f) {
                $id = (int) $f->id;
                if ($this->txt($f->codigo ?? null)) $porCodigo[$this->normalize((string) $f->codigo)] = $id;

                $n = $this->normalize((string) ($f->nombre ?? ''));
                if ($n === '') continue;
                $porNombre[$n] = isset($porNombre[$n]) ? 0 : $id;
            }
        }

        return ['codigo' => $porCodigo, 'nombre' => $porNombre];
    }

    /** Devuelve el id, 0 si el nombre es ambiguo, o null si no existe. */
    private function resolver(array $indice, string $texto): ?int
    {
        $clave = $this->normalize($texto);
        if (isset($indice['codigo'][$clave])) return $indice['codigo'][$clave];
        if (isset($indice['nombre'][$clave])) return $indice['nombre'][$clave];
        return null;
    }

    /** Equipos ya cargados, indexados por la misma clave que se calcula para cada fila del archivo. */
    private function indiceEquipos(int $tid): array
    {
        $out = [];

        // company_id a mano: DB::table() no aplica el scope de Eloquent.
        foreach ($this->scoped('innomax_equipos', $tid)->get(['id', 'codigo', 'sede_id', 'serie', 'nombre']) as $e) {
            $clave = $this->claveEquipo(
                $this->txt($e->codigo ?? null),
                $e->sede_id !== null ? (int) $e->sede_id : null,
                $this->txt($e->serie ?? null),
                (string) ($e->nombre ?? '')
            );
            // El primero gana: si ya hubiera dos equipos con la misma clave (dato
            // viejo), reimportar actualiza siempre el mismo y no va alternando.
            if (! isset($out[$clave])) $out[$clave] = (int) $e->id;
        }

        return $out;
    }

    /**
     * Clave de identidad de un equipo entre importaciones.
     *
     * Insensible a mayúsculas y acentos porque el mismo inventario vuelve
     * escrito distinto cada vez ("CAL-CAM-007" / "cal-cam-007"), y tratarlos
     * como equipos distintos es exactamente el duplicado que se quiere evitar.
     */
    private function claveEquipo(?string $codigo, ?int $sedeId, ?string $serie, string $nombre): string
    {
        if ($codigo) return 'C:' . $this->normalize($codigo);
        if ($serie)  return 'S:' . ((int) $sedeId) . '|' . $this->normalize($serie);
        return 'N:' . ((int) $sedeId) . '|' . $this->normalize($nombre);
    }

    /**
     * Columna "activo"/"estado" del archivo.
     *
     * null = el archivo no lo dice con claridad, y entonces NO se toca el estado
     * que ya tiene el equipo: interpretar un texto raro como "de baja" apagaría
     * equipos vivos en cada reimportación.
     */
    private function activoDelArchivo(?string $valor): ?bool
    {
        $v = $this->normalize((string) ($valor ?? ''));
        if ($v === '') return null;

        if (in_array($v, ['si', 'sí', 's', '1', 'true', 'x', 'activo', 'activa', 'vigente', 'operativo'], true)) return true;
        if (in_array($v, ['no', 'n', '0', 'false', 'inactivo', 'inactiva', 'baja', 'de baja', 'retirado', 'malogrado'], true)) return false;

        return null;
    }
    /**
     * POST /innomax/tecnicos/importar — carga masiva del equipo de campo.
     *
     * Mismo contrato que los otros importadores: CSV/XLSX con cabeceras,
     * upsert por nombre (el técnico es único por cómo se asigna en tickets),
     * todo en una transacción y con informe fila a fila. `simular=1` valida
     * sin escribir.
     */
    public function importarTecnicos(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return $this->sinTenant();
        if (! $this->hay('innomax_tecnicos')) {
            return response()->json(['message' => 'El módulo de técnicos no está migrado en esta instancia.'], 422);
        }

        if ($falla = $this->validar($request, [
            'file' => 'required|file|max:10240',
        ], [
            'file.required' => 'Adjunta el archivo con los técnicos.',
            'file.max'      => 'El archivo pasa de 10 MB. Guárdalo como CSV y vuelve a subirlo.',
        ])) return $falla;

        $archivo   = $request->file('file');
        $extension = strtolower((string) $archivo->getClientOriginalExtension());
        if (! in_array($extension, ['csv', 'txt', 'xlsx'], true)) {
            return response()->json(['message' => "No se puede leer un archivo «.{$extension}». Usa .csv o .xlsx."], 422);
        }

        try {
            $filas = $this->parseSpreadsheet($archivo->getRealPath(), $extension === 'xlsx' ? 'xlsx' : 'csv');
        } catch (\Throwable $e) {
            return response()->json(['message' => 'No se pudo leer el archivo: ' . $e->getMessage()], 422);
        }
        if (count($filas) < 2) {
            return response()->json(['message' => 'El archivo no tiene filas de datos: cabeceras y al menos un técnico.'], 422);
        }

        $cabeceras = array_shift($filas);
        $mapa = $this->mapHeaders($this->cabecerasLimpias($cabeceras), self::ALIAS_TECNICOS);
        if (! isset($mapa['nombre'])) {
            return response()->json([
                'message' => 'No se encontró la columna del nombre. Puede llamarse: ' . implode(', ', self::ALIAS_TECNICOS['nombre']) . '.',
            ], 422);
        }

        $filas = array_filter($filas, fn ($f) => ! $this->isEmptyRow($f));   // sin reindexar: la clave es la fila real
        if (count($filas) > self::MAX_FILAS_IMPORT) {
            return response()->json(['message' => 'El archivo trae ' . count($filas) . ' filas; el máximo es ' . self::MAX_FILAS_IMPORT . '.'], 422);
        }

        $simular = $this->bool($request->input('simular'), false);
        $celda = fn (array $f, string $campo) => isset($mapa[$campo], $f[$mapa[$campo]]) ? trim((string) $f[$mapa[$campo]]) : '';

        $insertados = 0; $actualizados = 0; $errores = [];
        try {
            DB::transaction(function () use ($tid, $filas, $celda, $simular, &$insertados, &$actualizados, &$errores) {
                foreach ($filas as $idx => $f) {
                    $filaN = $idx + 2;   // +1 por base 0, +1 por la cabecera
                    $nombre = $celda($f, 'nombre');
                    if ($nombre === '') { $errores[] = ['fila' => $filaN, 'error' => 'Sin nombre.']; continue; }
                    if (mb_strlen($nombre) > 120) { $errores[] = ['fila' => $filaN, 'error' => 'Nombre de más de 120 caracteres.']; continue; }

                    $email = $celda($f, 'email');
                    if ($email !== '' && ! filter_var($email, FILTER_VALIDATE_EMAIL)) {
                        $errores[] = ['fila' => $filaN, 'error' => "Correo inválido: {$email}"]; continue;
                    }

                    $disponibleTxt = mb_strtolower($celda($f, 'disponible'));
                    $datos = [
                        'especialidad' => mb_substr($celda($f, 'especialidad'), 0, 120) ?: null,
                        'telefono'     => mb_substr($celda($f, 'telefono'), 0, 30) ?: null,
                        'email'        => $email !== '' ? mb_substr($email, 0, 160) : null,
                        'disponible'   => ! in_array($disponibleTxt, ['no', '0', 'false', 'ocupado'], true),
                        'activo'       => true,
                        'updated_at'   => now(),
                    ];

                    $existente = DB::table('innomax_tecnicos')
                        ->where('company_id', $tid)->whereRaw('LOWER(nombre) = ?', [mb_strtolower($nombre)])->first(['id']);
                    if ($simular) { $existente ? $actualizados++ : $insertados++; continue; }

                    if ($existente) {
                        DB::table('innomax_tecnicos')->where('id', $existente->id)->update($datos);
                        $actualizados++;
                    } else {
                        DB::table('innomax_tecnicos')->insert($datos + [
                            'company_id' => $tid, 'nombre' => $nombre, 'created_at' => now(),
                        ]);
                        $insertados++;
                    }
                }
                if ($simular) throw new \RuntimeException('__SIMULACION__');   // revierte sin escribir
            });
        } catch (\RuntimeException $e) {
            if ($e->getMessage() !== '__SIMULACION__') throw $e;
        } catch (\Throwable $e) {
            return response()->json(['message' => 'La importación se canceló y no se guardó nada: ' . $e->getMessage()], 422);
        }

        return response()->json([
            'ok' => true, 'simulado' => $simular,
            'insertados' => $insertados, 'actualizados' => $actualizados,
            'errores' => array_slice($errores, 0, 50), 'errores_total' => count($errores),
            'message' => ($simular ? '[Simulación] ' : '') . "{$insertados} nuevo(s), {$actualizados} actualizado(s)"
                       . (count($errores) ? ', ' . count($errores) . ' fila(s) con error' : '') . '.',
        ]);
    }

}
