<?php


/*
|--------------------------------------------------------------------------
| Billing documents inbox
|--------------------------------------------------------------------------
| Lista comprobantes sin exigir modo de envío.
| El modo local/beta/production solo se usa al enviar, no al listar.
*/
Route::middleware(['oauth', 'tenant'])->get('/billing/documents', function (\Illuminate\Http\Request $request) {
    $perPage = max(20, min(100, (int) $request->query('per_page', $request->query('limit', 500))));
    $page = max(1, (int) $request->query('page', 1));
    $search = trim((string) $request->query('q', ''));
    $status = trim((string) $request->query('status', 'all'));
    $type = trim((string) $request->query('type', 'all'));
    $source = trim((string) $request->query('source', 'all'));

    $documents = [];

    $company = null;
    $companyId = null;
    $companyRuc = '';

    try {
        $tenant = app()->has('tenant') ? app('tenant') : null;

        if ($tenant && isset($tenant->id)) {
            $company = $tenant;
            $companyId = $tenant->id;
            $companyRuc = preg_replace('/\D+/', '', (string) ($tenant->ruc ?? ''));
        } elseif (\Illuminate\Support\Facades\Schema::hasTable('companies')) {
            // Sin tenant resuelto (proceso en background): primera compañía.
            $company = \Illuminate\Support\Facades\DB::table('companies')->orderBy('id')->first();
            $companyId = $company->id ?? null;
            $companyRuc = preg_replace('/\D+/', '', (string) ($company->ruc ?? ''));
        }
    } catch (\Throwable $e) {
    }

    // Contadores acumulados por SQL, tabla a tabla. Antes se calculaban
    // recorriendo en memoria TODOS los documentos del histórico para devolver
    // veinte. Ver $acumularConteos más abajo.
    $conteos = ['total' => 0, 'aceptado' => 0, 'pendiente' => 0, 'error_envio' => 0];

    // Valores distintos de una columna. Son un puñado (cuatro tipos en la tabla
    // más grande), y sirven para PREGUNTARLE a SunatDocTypes qué cumple, en vez
    // de traducir su criterio a SQL y arriesgarse a que los dos se separen.
    $memoDistintos = [];
    $distintos = function ($table, $col) use (&$memoDistintos) {
        $k = $table . '|' . $col;
        if (!array_key_exists($k, $memoDistintos)) {
            // Un SELECT DISTINCT recorre la tabla entera. El repertorio de tipos
            // de documento y de estados de envio no cambia de un minuto a otro,
            // asi que se guarda cinco minutos. Peor caso: un tipo estrenado hoy
            // tarda ese rato en contarse, y solo hasta el primer vencimiento.
            $memoDistintos[$k] = \Illuminate\Support\Facades\Cache::remember(
                'billing_docs:distintos:' . $k,
                300,
                function () use ($table, $col) {
                    return \Illuminate\Support\Facades\DB::table($table)->select($col)->distinct()->pluck($col)->all();
                }
            );
        }
        return $memoDistintos[$k];
    };

    $pushRows = function ($table, $sourceName, $label) use (&$documents, &$conteos, $distintos, $search, $status, $type, $source, $companyId, $companyRuc, $perPage, $page) {
        if (!\Illuminate\Support\Facades\Schema::hasTable($table)) {
            return;
        }

        if ($source !== 'all' && $source !== $sourceName) {
            return;
        }

        $cols = \Illuminate\Support\Facades\Schema::getColumnListing($table);
        $has = fn($col) => in_array($col, $cols, true);

        // El orden se aplica al final, sobre la consulta de filas. La de conteo
        // sale de la misma base clonada, así lista y contadores no pueden
        // filtrarse distinto.
        $ordenCol = $has('created_at') ? 'created_at' : 'id';
        // Desempate obligatorio: con solo la fecha, dos filas del mismo
        // instante salian en orden arbitrario y al acotar con LIMIT podia
        // entrar una u otra. Con el id el orden es unico y reproducible.
        $desempate = $has('id') ? 'id' : null;
        $q = \Illuminate\Support\Facades\DB::table($table);

        // Filtrar por compañía actual, pero permitir registros antiguos sin company_id/company_ruc para que no desaparezcan.
        if ($companyId && $has('company_id')) {
            $q->where(function ($w) use ($companyId) {
                $w->where('company_id', $companyId)->orWhereNull('company_id');
            });
        }

        if ($companyRuc && $has('company_ruc')) {
            $q->where(function ($w) use ($companyRuc) {
                $w->where('company_ruc', $companyRuc)->orWhereNull('company_ruc');
            });
        }

        $typeCol = $has('document_type') ? 'document_type' : ($has('type') ? 'type' : null);

        // ── "Pendiente de SUNAT", exacto y dentro de SQL ─────────────────────
        // No se traduce el criterio de SunatDocTypes: se le pregunta por cada valor
        // distinto de la tabla (cuatro tipos en la mas grande) y se lleva su
        // respuesta a la consulta. La regla sigue viviendo en un solo sitio.
        $codeCol = $has('sunat_code') ? 'sunat_code' : null;

        // Devuelve el predicado de "pendiente de SUNAT" como fragmento SQL y sus
        // parametros, para poder usarlo en dos sitios sin duplicar el criterio:
        // como filtro de la lista y dentro del count(*) filter de los contadores.
        $predicadoPendiente = function () use ($table, $typeCol, $codeCol, $has, $distintos, $sourceName) {
            $tipos   = $typeCol ? $distintos($table, $typeCol) : [null];
            $codigos = $codeCol ? $distintos($table, $codeCol) : [null];
            $ok = [];
            foreach ($tipos as $t) {
                foreach ($codigos as $c) {
                    if (\App\Support\SunatDocTypes::isSunatSendable($t ?? 'comprobante', $sourceName, $c)) {
                        $ok[] = ['t' => $t, 'c' => $c];
                    }
                }
            }
            if (!$ok) { return ['sql' => '1 = 0', 'bind' => []]; }

            $partes = []; $bind = [];
            if ($typeCol || $codeCol) {
                $ors = [];
                foreach ($ok as $par) {
                    $conds = [];
                    if ($typeCol) {
                        if ($par['t'] === null) { $conds[] = "\"$typeCol\" is null"; }
                        else { $conds[] = "\"$typeCol\" = ?"; $bind[] = $par['t']; }
                    }
                    if ($codeCol) {
                        if ($par['c'] === null) { $conds[] = "\"$codeCol\" is null"; }
                        else { $conds[] = "\"$codeCol\" = ?"; $bind[] = $par['c']; }
                    }
                    $ors[] = '(' . implode(' and ', $conds) . ')';
                }
                $partes[] = '(' . implode(' or ', $ors) . ')';
            }
            if ($has('sunat_status')) {
                // Se enumeran los valores REALES y se normalizan en PHP, para
                // respetar el trim/minusculas de SunatDocTypes sin envolver la
                // columna en una funcion (que anularia el indice).
                $pend = array_values(array_filter($distintos($table, 'sunat_status'), function ($x) {
                    return $x !== null && in_array(\Illuminate\Support\Str::lower(trim((string) $x)), \App\Support\SunatDocTypes::PENDING_SUNAT_STATUSES, true);
                }));
                if ($pend) {
                    $partes[] = '("sunat_status" is null or "sunat_status" in (' . implode(',', array_fill(0, count($pend), '?')) . '))';
                    $bind = array_merge($bind, $pend);
                } else {
                    $partes[] = '("sunat_status" is null)';
                }
            }
            return ['sql' => $partes ? implode(' and ', $partes) : '1 = 1', 'bind' => $bind];
        };

        if ($status !== 'all' && $has('sunat_status')) {
            if ($status === 'pendiente') {
                $p = $predicadoPendiente();
                $q->whereRaw('(' . $p['sql'] . ')', $p['bind']);
            } else {
                $q->where('sunat_status', $status);
            }
        }

        if ($type !== 'all' && $typeCol) {
            // "Notas de venta" cubre sus dos nombres históricos (nota / nota_venta):
            // filtrando solo por el literal del <select> se perdían las filas viejas.
            if (\App\Support\SunatDocTypes::isNotaVenta($type)) {
                $q->whereIn($typeCol, \App\Support\SunatDocTypes::NOTA_VENTA_DOC_TYPES);
            } else {
                $q->where($typeCol, $type);
            }
        }

        if ($search !== '') {
            $q->where(function ($w) use ($search, $has) {
                foreach (['number', 'document_number', 'series', 'serie', 'customer_name', 'client_name', 'customer_document', 'client_document', 'sunat_status'] as $col) {
                    if ($has($col)) {
                        $w->orWhere($col, 'ilike', '%' . $search . '%');
                    }
                }
            });
        }

        // ── Contadores, por cuenta de la base ────────────────────────────────
        // Se calculan sobre la MISMA consulta filtrada, clonada. Antes salian de
        // recorrer en memoria el historico entero para devolver veinte lineas.
        // Los cuatro contadores en UNA sola consulta por tabla, con los mismos
        // filtros que la lista. Antes salian de recorrer en memoria el historico
        // completo para devolver veinte lineas.
        $p = $predicadoPendiente();
        $sel = 'count(*) as total';
        $sel .= $has('sunat_status')
            ? ", count(*) filter (where \"sunat_status\" = 'aceptado') as aceptado"
              . ", count(*) filter (where \"sunat_status\" = 'error_envio') as error_envio"
            : ', 0 as aceptado, 0 as error_envio';
        $sel .= ', count(*) filter (where ' . $p['sql'] . ') as pendiente';
        $fila = (clone $q)->selectRaw($sel, $p['bind'])->first();
        $conteos['total']       += (int) ($fila->total ?? 0);
        $conteos['aceptado']    += (int) ($fila->aceptado ?? 0);
        $conteos['error_envio'] += (int) ($fila->error_envio ?? 0);
        $conteos['pendiente']   += (int) ($fila->pendiente ?? 0);

        // ── Solo las filas que pueden salir en la pagina ─────────────────────
        // Cada tabla viene ordenada por fecha descendente y la mezcla se ordena
        // por lo mismo, asi que los primeros N de cada una contienen con certeza
        // los primeros N del conjunto. Pagina 1 de 20: veinte filas por tabla en
        // vez del historico completo.
        $qFilas = (clone $q)->orderByDesc($ordenCol);
        if ($desempate) { $qFilas->orderByDesc($desempate); }
        foreach ($qFilas->limit($page * $perPage)->get() as $r) {
            $number = $r->number ?? $r->document_number ?? $r->serie_numero ?? $r->code ?? null;
            $docType = $r->document_type ?? $r->type ?? 'comprobante';

            // El mapeo vive en SunatDocTypes: aquí se resolvía aparte y dejaba
            // 'nota' (nombre viejo de la nota de venta) sin código ni etiqueta.
            $rowCode = $r->sunat_code ?? null;
            $sunatCode = \App\Support\SunatDocTypes::sunatCode($docType, $sourceName, $rowCode);
            $sunatLabel = \App\Support\SunatDocTypes::sunatLabel($docType, $sourceName, $rowCode);
            $sunatStatus = $r->sunat_status ?? 'pendiente_envio';

            $documents[] = [
                'source' => $sourceName,
                'source_label' => $label,
                'id' => $r->id ?? null,
                'document_number' => $number,
                'raw_document_number' => $number,
                'document_type' => $docType,
                'sunat_code' => $sunatCode,
                'sunat_label' => $sunatLabel,
                'customer_name' => $r->customer_name ?? $r->client_name ?? $r->razon_social_cliente ?? 'Cliente varios',
                'customer_document' => $r->customer_document ?? $r->client_document ?? $r->ruc_cliente ?? '',
                'total' => (float) ($r->total ?? $r->amount_total ?? $r->grand_total ?? 0),
                'base' => (float) ($r->base ?? $r->subtotal ?? $r->amount_untaxed ?? 0),
                'igv' => (float) ($r->igv ?? $r->tax ?? $r->amount_tax ?? 0),
                'status' => $r->status ?? 'emitido',
                'sunat_status' => $sunatStatus,
                // Flags resueltos en el servidor para que la tabla, el contador
                // y el botón "Enviar" usen exactamente el mismo criterio.
                'sunat_sendable' => \App\Support\SunatDocTypes::isSunatSendable($docType, $sourceName, $rowCode),
                'sunat_pendiente' => \App\Support\SunatDocTypes::isPendienteSunat($docType, $sourceName, $sunatStatus, $rowCode),
                'cdr' => $r->cdr ?? null,
                'cdr_json' => $r->cdr_json ?? null,
                'greenter_mode' => $r->greenter_mode ?? null,
                'created_at' => $r->created_at ?? null,
                'sunat_sent_at' => $r->sunat_sent_at ?? null,
                'company_id' => $r->company_id ?? null,
                'company_ruc' => $r->company_ruc ?? null,
                'public_token' => $r->public_token ?? null,
            ];
        }
    };

    $pushRows('sales', 'pos_sale', 'Punto de venta');
    $pushRows('sale_invoices_advanced', 'advanced_invoice', 'Facturación avanzada');
    $pushRows('sale_credit_notes', 'credit_note', 'Notas de crédito');
    $pushRows('sale_debit_notes', 'debit_note', 'Notas de débito');
    $pushRows('sale_deliveries_advanced', 'delivery_note', 'Guías');

    // Filtro DEFINITIVO de "Pendientes": el mismo predicado que alimenta el KPI
    // de abajo, aplicado sobre la lista ya reunida. Mientras cada uno resolvía
    // "pendiente" por su cuenta, el contador decía 21.656 y el detalle no traía
    // ninguno; ahora sale del mismo sitio y no pueden separarse.
    if ($status === 'pendiente') {
        $documents = array_values(array_filter($documents, fn($d) => !empty($d['sunat_pendiente'])));
    }

    // Mismo desempate que en SQL: con solo la fecha, dos documentos del mismo
    // instante quedaban en orden arbitrario y la frontera entre paginas bailaba.
    usort($documents, function ($a, $b) {
        $c = strcmp((string) ($b['created_at'] ?? ''), (string) ($a['created_at'] ?? ''));
        if ($c !== 0) return $c;
        return ((int) ($b['id'] ?? 0)) <=> ((int) ($a['id'] ?? 0));
    });

    // El total sale de SQL, no de contar lo que se trajo a memoria.
    // La consulta de conteo lleva exactamente los mismos filtros que la lista,
    // asi que su total ya refleja el filtro activo.
    $total = $conteos['total'];
    $lastPage = max(1, (int) ceil($total / $perPage));
    if ($page > $lastPage) {
        $page = $lastPage;
    }
    $offset = ($page - 1) * $perPage;
    $documentsPage = array_slice($documents, $offset, $perPage);
    $from = $total > 0 ? $offset + 1 : 0;
    $to = min($offset + count($documentsPage), $total);

    // Los cuatro indicadores vienen de agregaciones en SQL, con los mismos
    // filtros que la lista. El de pendientes usa el criterio de SunatDocTypes,
    // igual que antes: ni un documento mas, ni uno menos.
    $kpis = [
        'total' => $conteos['total'],
        'aceptado' => $conteos['aceptado'],
        'pendiente' => $conteos['pendiente'],
        'error_envio' => $conteos['error_envio'],
    ];

    $sunatSendCounter = $companyId
        ? app(\App\Services\SunatGreenletService::class)->sunatSendCounter((int) $companyId)
        : null;

    return response()->json([
        'ok' => true,
        'documents' => $documentsPage,
        'kpis' => $kpis,
        'pagination' => [
            'page' => $page,
            'per_page' => $perPage,
            'total' => $total,
            'last_page' => $lastPage,
            'from' => $from,
            'to' => $to,
        ],
        'sunat_send_counter' => $sunatSendCounter,
        'company' => [
            'id' => $companyId,
            'ruc' => $companyRuc,
            'name' => $company->razon_social
                ?? $company->legal_name
                ?? $company->nombre_comercial
                ?? $company->commercial_name
                ?? null,
        ],
        'source' => 'billing_documents_no_send_mode_filter',
    ]);
});




/*
|--------------------------------------------------------------------------
| SUNAT runtime settings
|--------------------------------------------------------------------------
| Separa modo de filtro del modo real de envío.
| filter_mode: all | local | beta | production
| send_mode:   local | beta | production
| strategy:    manual | bulk | cron
*/
// throttle (auditoría 13-09-2026 · M-06): es público y arranca un proceso de
// Python por petición. En una máquina de 2 GiB, repetirlo tumba la venta.
Route::post('/public/diagnostics/nlp', 'Api\DiagnosticNlpController@demo')->middleware('throttle:5,1');
Route::match(['GET', 'POST'], '/semantic-dispatcher/diagnose', function (\Illuminate\Http\Request $request, \App\Services\SemanticDispatcher $dispatcher) {
    $query = (string) ($request->input('q') ?? $request->query('q') ?? '');
    return response()->json($dispatcher->diagnose($query));
})->middleware('throttle:20,1');
Route::match(['GET', 'POST'], '/public/semantic-dispatcher/diagnose', function (\Illuminate\Http\Request $request, \App\Services\SemanticDispatcher $dispatcher) {
    $query = (string) ($request->input('q') ?? $request->query('q') ?? '');
    return response()->json($dispatcher->diagnose($query));
})->middleware('throttle:20,1');

Route::middleware(['oauth', 'tenant'])->group(function () {

    Route::match(['GET', 'POST'], '/sunat/settings', function (\Illuminate\Http\Request $request) {
        $filterAllowed = ['all', 'local', 'beta', 'production'];
        $sendAllowed = ['local', 'beta', 'production'];
        $strategyAllowed = ['manual', 'bulk', 'cron'];

        if (!\Illuminate\Support\Facades\Schema::hasTable('system_settings')) {
            \Illuminate\Support\Facades\Schema::create('system_settings', function ($table) {
                $table->id();
                $table->string('key')->unique();
                $table->text('value')->nullable();
                $table->timestamps();
            });
        }

        $getSetting = function ($key, $default = null) {
            $row = \Illuminate\Support\Facades\DB::table('system_settings')->where('key', $key)->first();
            return $row ? $row->value : $default;
        };

        $setSetting = function ($key, $value) {
            \Illuminate\Support\Facades\DB::table('system_settings')->updateOrInsert(
                ['key' => $key],
                ['value' => $value, 'updated_at' => now(), 'created_at' => now()]
            );
        };

        if ($request->isMethod('post')) {
            $filterMode = strtolower((string) $request->input('filter_mode', $getSetting('sunat.filter_mode', 'all')));
            $sendMode = strtolower((string) $request->input('send_mode', $getSetting('sunat.send_mode', 'production')));
            $strategy = strtolower((string) $request->input('strategy', $getSetting('sunat.strategy', 'manual')));

            if (!in_array($filterMode, $filterAllowed, true)) $filterMode = 'all';
            if (!in_array($sendMode, $sendAllowed, true)) $sendMode = 'production';
            if (!in_array($strategy, $strategyAllowed, true)) $strategy = 'manual';

            $setSetting('sunat.filter_mode', $filterMode);
            $setSetting('sunat.send_mode', $sendMode);
            $setSetting('sunat.strategy', $strategy);

            cache()->forever('sunat_filter_mode', $filterMode);
            cache()->forever('sunat_send_mode', $sendMode);
            cache()->forever('sunat_send_strategy', $strategy);

            return response()->json([
                'ok' => true,
                'message' => 'Configuración SUNAT guardada.',
                'settings' => [
                    'filter_mode' => $filterMode,
                    'send_mode' => $sendMode,
                    'strategy' => $strategy,
                ],
            ]);
        }

        $filterMode = cache()->get('sunat_filter_mode') ?: $getSetting('sunat.filter_mode', 'all');
        $sendMode = cache()->get('sunat_send_mode') ?: $getSetting('sunat.send_mode', env('SUNAT_MODE', 'production'));
        $strategy = cache()->get('sunat_send_strategy') ?: $getSetting('sunat.strategy', 'manual');

        if (!in_array($filterMode, $filterAllowed, true)) $filterMode = 'all';
        if (!in_array($sendMode, $sendAllowed, true)) $sendMode = 'production';
        if (!in_array($strategy, $strategyAllowed, true)) $strategy = 'manual';

        return response()->json([
            'ok' => true,
            'settings' => [
                'filter_mode' => $filterMode,
                'send_mode' => $sendMode,
                'strategy' => $strategy,
            ],
            'allowed' => [
                'filter_mode' => $filterAllowed,
                'send_mode' => $sendAllowed,
                'strategy' => $strategyAllowed,
            ],
        ]);
    });




    // SUNAT modo runtime para la interfaz: local | beta | production
    Route::match(['GET', 'POST'], '/sunat/mode', function (\Illuminate\Http\Request $request) {
        $allowed = ['local', 'beta', 'production'];

        if ($request->isMethod('post')) {
            $mode = strtolower((string) $request->input('mode', 'production'));

            if (!in_array($mode, $allowed, true)) {
                return response()->json([
                    'ok' => false,
                    'message' => 'Modo SUNAT inválido.',
                    'allowed' => $allowed,
                ], 422);
            }

            cache()->forever('sunat_runtime_mode', $mode);

            return response()->json([
                'ok' => true,
                'mode' => $mode,
                'message' => 'Modo SUNAT actualizado.',
            ]);
        }

        $mode = cache()->get('sunat_runtime_mode')
            ?: env('SUNAT_MODE')
            ?: env('GREENTER_MODE')
            ?: 'production';

        $mode = strtolower((string) $mode);

        if (!in_array($mode, $allowed, true)) {
            $mode = 'production';
        }

        return response()->json([
            'ok' => true,
            'mode' => $mode,
            'allowed' => $allowed,
        ]);
    });
    // ── Interruptor GLOBAL de motor (PHP ↔ Go) ───────────────────────────────
    // Sólo lectura para cualquier usuario con sesión (el panel lo enseña) y
    // escritura sólo para admin (lo comprueba el propio controlador).
    //
    // NO están en la lista blanca del interruptor, así que las contesta siempre
    // el PHP. Es la misma razón que en /api/health: el mando no puede viajar
    // por el motor que gobierna.
    Route::get('/motor/global',  'Api\MotorController@show');
    Route::put('/motor/global',  'Api\MotorController@update');

}); // end middleware(['oauth', 'tenant']) — sunat settings & mode


// SUNAT access sin master key.
// Las APIs SUNAT quedan habilitadas sin clave maestra adicional.
// Las tres rutas públicas `sunat/access/*` que había aquí eran copias muertas
// (Laravel se queda con la ÚLTIMA definición) y se borraron el 13-09-2026
// junto con las vivas de más abajo, que ahora exigen sesión de admin.


use App\Services\SemanticDispatcher;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\Facades\DB;

Route::get('/health', function (\Illuminate\Http\Request $request) {
    // ── OJO: ESTA RUTA ES EL PLANO DE CONTROL DEL INTERRUPTOR DE MOTOR ───────
    //
    // El interruptor de Botica Lima puede mandar el tráfico al pod Go. Esta ruta
    // queda DELIBERADAMENTE FUERA de su lista blanca (ver el map
    // $pjg_bl_ruta_en_go en interruptor-motor-boticalima2/), así que la contesta
    // siempre el PHP, esté el pod vivo, muerto o a medias.
    //
    // Por eso puede anunciar el ajuste global: el latido del frontend la llama
    // cada 25 s (frontend/src/core/netStatus.js) y de `motor_global` sale la
    // cookie que gobierna a quién se manda el tráfico. Si esta respuesta viajara
    // por el motor que se intenta apagar, apagarlo dependería de que funcionase.
    //
    // Sigue siendo pública y barata: una lectura de `companies.config_json`.
    // No añadir aquí nada que cueste, que se llama una vez cada 25 s por pestaña.
    return response()->json([
        'status'       => 'ok',
        'app'          => 'CAPITAL INVERSIONES LIMA API v1.0',
        'db'           => config('database.default'),
        'time'         => now()->toIso8601String(),
        'motor_global' => \App\Http\Controllers\Api\MotorController::leer(
            \Illuminate\Support\Facades\DB::table('companies')
                ->where('slug', strtolower(trim((string) $request->header('X-Tenant-Slug'))))
                ->where('is_active', true)
                ->value('id')
        ),
    ]);
});

// Seguimiento público del lote de lavandería (link firmado del WhatsApp)
Route::get('/public/lav/{id}/{sig}', 'Api\LavanderiaController@publicoPagina')->whereNumber('id');
Route::get('/public/lav/{id}/{sig}/datos', 'Api\LavanderiaController@publicoDatos')->whereNumber('id');
// Verificación pública de recetas del consultorio (QR impreso en la receta)
Route::get('/public/hc/receta/{id}/{sig}', 'Api\HistoriaClinicaController@publicoReceta')->whereNumber('id');

// ── Chat del Analista por ENLACE PÚBLICO (CONTRATO.md §11.6) ──────────────
// Sin sesión: el token del enlace viaja en la cabecera X-Analista-Enlace
// (nunca en la URL, que queda en los registros de nginx) y el controlador lo
// valida, pone la empresa DEL ENLACE y firma hacia el analista. Solo estas
// tres rutas: cualquier otra /public/analista/* es un 404. Los frenos (60/min
// por IP y 30/min por enlace) van en el controlador, con claves propias: un
// throttle:N,1 aquí compartiría contador con el throttle global del grupo api.
// Clase en el mismo commit (DEPLOY.md §6.1).
Route::post('/public/analista/preguntas', 'Api\AnalistaEnlaceController@preguntar');
Route::get('/public/analista/preguntas/catalogo', 'Api\AnalistaEnlaceController@catalogo');
Route::post('/public/analista/feedback', 'Api\AnalistaEnlaceController@feedback');

// Marca pública del login: JSON + logo y fondo como archivos con caché larga
// (F1.0, 26-09-2026). El detalle —resolución de empresa, ETag, `?sin_imagenes=1`,
// por qué las imágenes salieron del JSON— está en el controlador.
// OJO al desplegar: subir PublicCompanyController.php ANTES que este archivo.
Route::get('/public/company', 'Api\PublicCompanyController@show');
Route::get('/public/company/logo', 'Api\PublicCompanyController@logo');
Route::get('/public/company/login-bg', 'Api\PublicCompanyController@fondoLogin');

// Carril propio para el login: el sondeo con sesión vencida (401s) llena el
// balde por-IP del grupo api y tumbaba logins reales con 429. 30/min por IP
// basta para humanos y frena fuerza bruta.
Route::post('/oauth/token', 'Api\AuthController@token')->middleware('throttle:login');

// ── Cotizador (PÚBLICO, sin login): el cliente abre el enlace que le llegó
// por WhatsApp y adjunta su voucher de pago. El token largo y único ES la
// autorización; la cotización se resuelve por token, no por tenant. ──────────
Route::get('/public/coti/{token}',           'Api\QuoteController@publicShow')->where('token', '[a-f0-9]{40}');
Route::post('/public/coti/{token}/voucher',  'Api\QuoteController@publicVoucher')->where('token', '[a-f0-9]{40}');

// ── Comprobante (PÚBLICO, sin login): el enlace que el cliente recibe por
// WhatsApp cuando la impresora no responde o pide que se lo reenvíen. Solo
// lectura; el token largo y único ES la autorización, igual que el cotizador.
Route::get('/public/comprobante/{token}', 'Api\DocumentDeliveryController@publicShow')->where('token', '[a-f0-9]{40}');

// Seguimiento del pedido por WhatsApp: la página que abre el cliente. Firmada
// con HMAC del id — pública pero imposible de adivinar, sin datos personales.
Route::get('/public/pedido/{id}/{sig}/datos', 'Api\WaPedidoController@publicoDatos')->where('id', '[0-9]+')->where('sig', '[a-f0-9]{64}');
Route::get('/public/pedido/{id}/{sig}',       'Api\WaPedidoController@publicoPagina')->where('id', '[0-9]+')->where('sig', '[a-f0-9]{64}');

// Vitrina pública de la botica: marketing de barrio, activa solo con la app
// del hub instalada. La firma corta evita enumerar empresas.
Route::get('/public/vitrina/{id}/{sig}/buscar', 'Api\VitrinaController@publicaBuscar')->where('id', '[0-9]+')->where('sig', '[a-f0-9]{16}');
Route::post('/public/vitrina/{id}/{sig}/pedido', 'Api\VitrinaController@publicaPedido')->middleware('throttle:20,1')->where('id', '[0-9]+')->where('sig', '[a-f0-9]{16}');
Route::get('/public/vitrina/{id}/{sig}', 'Api\VitrinaController@publica')->where('id', '[0-9]+')->where('sig', '[a-f0-9]{16}');

// Tienda web pública (rubro perfumería): la API de la app estática de /<slug>/.
// La empresa sale de X-Tenant-Slug (nginx); sin sesión. Se enciende con la app
// vitrina-web. Clase en el mismo commit (DEPLOY.md §6.1).
Route::middleware(['tenant'])->group(function () {
    Route::get('/public/tienda', 'Api\TiendaController@inicio');
    Route::get('/public/tienda/productos', 'Api\TiendaController@productos');
    Route::get('/public/tienda/productos/{id}', 'Api\TiendaController@producto')->where('id', '[0-9]+');
    // Envío por Shalom: sedes cerca de la ciudad o de la ubicación del cliente, y su mapa.
    Route::get('/public/tienda/agencias', 'Api\TiendaController@agencias');
    Route::get('/public/tienda/agencias/mapa', 'Api\TiendaController@agenciasMapa');
    // Sin throttle:N,1 aquí: compartiría contador con el throttle global del
    // grupo api y las fotos de la tienda lo agotarían. El freno va en el
    // controlador con clave propia.
    Route::post('/public/tienda/pedido', 'Api\TiendaController@pedido');
    Route::post('/public/tienda/orden/{codigo}/{firma}/voucher', 'Api\TiendaController@ordenVoucher')
        ->where('codigo', '[A-Za-z0-9]{2,10}-[0-9]{1,9}')->where('firma', '[a-f0-9]{24}');
    Route::get('/public/tienda/orden/{codigo}/{firma}', 'Api\TiendaController@orden')
        ->where('codigo', '[A-Za-z0-9]{2,10}-[0-9]{1,9}')->where('firma', '[a-f0-9]{24}');
});

// Cierre en tiempo real de la sesión de SOPORTE desde el link del WhatsApp de
// aviso. Público pero firmado con HMAC (APP_KEY) en {sig}. Ver AuthController@cerrarSoporte.
Route::match(['get','post'], '/public/soporte/cerrar/{tid}/{sig}', 'Api\AuthController@cerrarSoporte')->where('tid', '[a-f0-9]{64}')->where('sig', '[a-f0-9]{64}');

// ── Libro de Reclamaciones (PÚBLICO, sin login): el cliente escanea el QR del
// mostrador y llena el formulario en SU celular. La empresa se resuelve por
// slug en la ruta —mismo criterio que /public/company—, no por sesión ni por
// tenant, porque aquí no hay ninguna de las dos.
//
// La variante SIN slug es para las instancias con subdominio propio
// (boticalima.pjgfactsalud.com.pe): ahí la empresa sale del DOMINIO y el cartel
// puede decir la dirección a secas, sin arrastrar un slug que el cliente
// teclearía mal. ────────────────────────────────────────────────────────────
// ── Mensajes ENTRANTES de WhatsApp (público: lo llama el servidor de Evolution,
// que no tiene sesión). Es lo único que permite atender una BAJA, y sin baja no
// se puede escribir a ningún cliente: quien la pide y sigue recibiendo reporta,
// y un reporte cuesta el número. Se protege con un token propio en la ruta.
Route::post('/public/whatsapp/entrante/{token}', 'Api\AvisosController@entrante')
    ->where('token', '[A-Za-z0-9_-]{16,80}');

// ── Resumen matutino, PÚBLICO por firma ─────────────────────────────────────
// El enlace que viaja por WhatsApp. Cuelga de /api/public/, que el borde manda
// al backend, así que NO choca con el SPA: para nginx todo lo que empieza por
// /api/ es del servidor y nunca llega al frontend.
//
// La firma ES la autorización —quien abre el enlace no tiene sesión—, igual
// que en la foto del producto y en el cotizador. Va sobre empresa y fecha, de
// modo que un enlace no sirve para ver otro día ni otra botica.
Route::get('/public/resumen/{company}/{fecha}/{sig}', 'Api\MorningReportController@publicShow')
    ->where(['company' => '[0-9]+', 'fecha' => '[0-9]{4}-[0-9]{2}-[0-9]{2}', 'sig' => '[a-f0-9]{40}']);

// El resumen del mediodía. Ruta aparte y no un parámetro opcional en la de
// arriba: el turno se intercala ANTES de la firma, así que los enlaces ya
// enviados —que no lo llevan— siguen entrando por la ruta de siempre y
// abriendo lo mismo que abrían.
// Va como closure y no como 'Controller@metodo' porque el turno se cuela en
// medio: Laravel pasa los parámetros por POSICIÓN, y apuntar las dos rutas al
// mismo método le entregaría el turno donde espera la firma.
Route::get('/public/resumen/{company}/{fecha}/{turno}/{sig}', function ($company, $fecha, $turno, $sig) {
    return (new \App\Http\Controllers\Api\MorningReportController())
        ->publicShow(request(), $company, $fecha, $sig, $turno);
})->where(['company' => '[0-9]+', 'fecha' => '[0-9]{4}-[0-9]{2}-[0-9]{2}', 'turno' => 'mediodia|matutino', 'sig' => '[a-f0-9]{40}']);

// ── Demostración INNOMAX ──────────────────────────────────────────────
// La página vive en /innomax/ sin login, así que necesita su propia puerta.
// Es estrecha a propósito: actúa SOLO sobre la empresa con slug «innomax»
// —que se resuelve en el servidor, nunca por parámetro— y exige una clave.
// Sin eso, esto sería un mando a distancia para desvincular el WhatsApp de
// cualquier botica. El throttle es la primera barrera, barata.
Route::prefix('public/innomax')->middleware('throttle:30,1')->group(function () {
    Route::post('/estado',       'Api\InnomaxPublicController@estado');
    Route::post('/vincular',     'Api\InnomaxPublicController@vincular');
    Route::post('/desvincular',  'Api\InnomaxPublicController@desvincular');
    Route::post('/bot',          'Api\InnomaxPublicController@bot');
});

// Contacto desde el landing. Abierta a internet a propósito —el visitante no
// tiene sesión— y por eso el controlador lleva sus propios frenos: cepo por IP,
// cepo global por hora, trampa anti-robot y descarte de repetidos. El
// throttle de Laravel va además, como primera barrera barata.
Route::post('/public/landing/contacto', 'Api\LandingChatController@contacto')
    ->middleware('throttle:10,1');

Route::get('/public/reclamaciones',         'Api\ComplaintBookController@publicShow');
Route::post('/public/reclamaciones',        'Api\ComplaintBookController@publicStore');
Route::get('/public/reclamaciones/{slug}',  'Api\ComplaintBookController@publicShow')->where('slug', '[A-Za-z0-9._-]{1,120}');
Route::post('/public/reclamaciones/{slug}', 'Api\ComplaintBookController@publicStore')->where('slug', '[A-Za-z0-9._-]{1,120}');

// ── Foto del producto (función 117), LECTURA firmada. Mismo criterio que el
// cotizador: la firma larga ES la autorización, porque un <img> del buscador
// del POS no puede mandar el header Authorization. La firma es HMAC(APP_KEY)
// sobre el id + la clave del objeto, así que no se puede pasar de un producto
// a otro y cambia sola cuando se reemplaza la foto. ─────────────────────────
Route::get('/public/product-image/{id}/{sig}', 'Api\ProductController@publicImage')
    ->where('id', '[0-9]+')->where('sig', '[a-f0-9]{40}');

// ── Alexa Skill (público): el skill POSTea aquí; la empresa se resuelve del
// token de la cuenta vinculada. Puente al asistente Gemini (Eule). ──────────────
Route::post('/alexa/webhook', 'Api\AlexaController@webhook');
// Vinculación de cuenta de Alexa (OAuth implicit grant): login → token → redirect.
Route::get('/oauth/authorize', 'Api\AlexaController@authorizeForm');
// throttle:login (auditoría 13-09-2026 · A-02): este segundo login no tenía
// ningún tope y emitía tokens de 365 días.
Route::post('/oauth/authorize', 'Api\AlexaController@authorizeSubmit')->middleware('throttle:login');
// Política de privacidad (requerida por Amazon para publicar/beta con account linking).
Route::get('/alexa/privacidad', 'Api\AlexaController@privacy');
Route::get('/alexa/terminos', 'Api\AlexaController@terms');

// ── Preview PÚBLICO de Inteligencia de Precios (sin login) ────────────────────
// Solo lectura y solo activo si PREVIEW_COMPANY_ID está definido (staging). En
// producción esa variable no existe, así que estas rutas responden 404 y nunca
// exponen datos. Fuerzan la empresa por config, no por el tenant del dominio.
Route::prefix('preview/precios')->group(function () {
    Route::get('/nearby',         'Api\MarketPreviewController@nearby');
    Route::get('/boticas',        'Api\MarketPreviewController@boticasList');
    Route::get('/nearby-insight', 'Api\MarketPreviewController@nearbyInsight');
    Route::get('/by-district',    'Api\MarketPreviewController@byDistrict');
    Route::get('/versus',         'Api\MarketPreviewController@versus');
});

// ── Rutas SuperAdmin (sin tenant, con clave X-SuperAdmin-Key) ─────────────────
Route::prefix('superadmin')->middleware('superadmin.key')->group(function () {
    // ── Consumo de TODOS los servicios, disparado con la clave maestra ──────
    // Recorre los GET de /api/** en el servidor con una sesión admin de la
    // empresa y guarda el estado (HTTP/ms) en storage/app/qa/servicios.json.
    // La lectura la sirve QaController@services (admin) para el panel de
    // pruebas; la clave no viaja al navegador.
    Route::post('/qa/services/run', 'Api\QaServicesController@run');
    Route::get('/qa/services',      'Api\QaController@services');

    Route::get('/plans',           'Api\SuperAdminController@plans');
    Route::put('/plans/{id}/limit', 'Api\SuperAdminController@updatePlanLimit');
    Route::get('/companies',       'Api\SuperAdminController@index');
    Route::post('/companies',      'Api\SuperAdminController@store');
    Route::put('/companies/{id}',  'Api\SuperAdminController@update');
    Route::get('/stats',           'Api\SuperAdminController@stats');

    // ── Configuración SUNAT completa por compañía (FIX 2026-06-30) ──────────
    // Sin la restricción de "clave maestra" que aplica al usuario normal en
    // Settings → SUNAT: el superadmin ya está autenticado vía X-SuperAdmin-Key.
    Route::get('/companies/{id}/sunat',              'Api\SuperAdminController@sunatConfig');
    Route::put('/companies/{id}/sunat',               'Api\SuperAdminController@saveSunatConfig');
    Route::post('/companies/{id}/sunat/certificate',  'Api\SuperAdminController@uploadSunatCertificate');
    // access-info e infra retiradas el 13-09-2026 (auditoría · C-04): la primera
    // devolvía contraseñas de usuarios acertadas por fuerza bruta contra una
    // lista de claves sembradas; la segunda, las credenciales de Jenkins, del
    // explorador de respaldos y de la consola, en claro.

    // ── Gestor de copias de seguridad (pg_dump de la BD de este backend) ────
    Route::get('/backups',                'Api\BackupController@index');
    Route::post('/backups/run',           'Api\BackupController@run');
    Route::get('/backups/{file}/download', 'Api\BackupController@download');
    Route::delete('/backups/{file}',      'Api\BackupController@destroy');

    // ── Sincronización producción → staging (StagingSyncService) ────────────
    Route::post('/sync/user',        'Api\SuperAdminController@syncUser');
    Route::post('/sync/sunat',       'Api\SuperAdminController@syncSunat');
    Route::post('/sync/certificate', 'Api\SuperAdminController@syncCertificate');

    // ── Gestión de usuarios (FIX 2026-06-30) ─────────────────────────────
    Route::get('/users',           'Api\UserController@list');
    Route::post('/users',          'Api\UserController@store');
    Route::put('/users/{id}',      'Api\UserController@update');
    Route::delete('/users/{id}',   'Api\UserController@destroy');

    // ── Ventas huérfanas (sin compañía asignada) ─────────────────────────
    Route::get('/orphan-sales',                 'Api\SuperAdminController@orphanSales');
    Route::put('/orphan-sales/{id}',            'Api\SuperAdminController@assignOrphanSale');
    Route::post('/orphan-sales/auto-repair',    'Api\SuperAdminController@autoRepairOrphanSales');
});

// ── API multicompañía: rutas con middleware oauth + tenant + branch ──────────
// 'branch' (FASE 2 sucursales): resuelve X-Branch-Id → app('branch_id') para
// TODO lo que scopa por sucursal. Con empresa sin branches es un no-op.
Route::middleware(['oauth', 'tenant', 'branch'])->group(function () {
    Route::get('/auth/me',           'Api\AuthController@me');
    Route::post('/auth/logout',      'Api\AuthController@logout');
    // Arranque de la SPA en UNA petición (plan de rendimiento 2.3): auth/me,
    // companies, role-permissions, apphub/installed, stock-riesgo/config,
    // test-data/status y las claves app-state de arranque. Contrato en
    // docs/perf/CONTRATO-BOOTSTRAP.md. OJO al desplegar (DEPLOY.md §6.1):
    // BootstrapController.php y app/Support/MarcaEmpresa.php ANTES que este archivo.
    Route::get('/bootstrap',         'Api\BootstrapController@show');


    // ── Companies (multi-compañía dinámico — FIX 2026-06-30) ──────────────────
    // Antes: closures inline que devolvían el shape snake_case crudo de BD
    // y nunca tocaban sunat_settings ni cifraban secretos. Ahora pasan por
    // CompanyController, que normaliza al shape camelCase que usa el
    // frontend y mantiene sincronizada la configuración SUNAT por compañía.
    Route::get('/companies',           'Api\\CompanyController@index');
    Route::get('/companies/current',   'Api\\CompanyController@current');
    Route::put('/companies/current/goals', 'Api\\CompanyController@saveGoals')->middleware('role:admin');
    Route::get('/companies/current/sales-goals', 'Api\\CompanyController@salesGoalsBoard');
    Route::put('/companies/current/sales-goals', 'Api\\CompanyController@saveSalesGoals');
    Route::get('/companies/{id}',      'Api\\CompanyController@show');
    Route::post('/companies', function (Request $request) {
        if (($request->user()->role ?? '') !== 'admin') {
            return response()->json(['message' => 'No autorizado.'], 403);
        }
        return app(\App\Http\Controllers\Api\CompanyController::class)->store($request);
    });
    Route::put('/companies/{id}', function (Request $request, $id) {
        if (($request->user()->role ?? '') !== 'admin') {
            return response()->json(['message' => 'No autorizado.'], 403);
        }
        return app(\App\Http\Controllers\Api\CompanyController::class)->update($request, (int) $id);
    });
    Route::delete('/companies/{id}', function (Request $request, $id) {
        if (($request->user()->role ?? '') !== 'admin') {
            return response()->json(['message' => 'No autorizado.'], 403);
        }
        return app(\App\Http\Controllers\Api\CompanyController::class)->destroy($request, (int) $id);
    });
    Route::post('/companies/{id}/certificate', function (Request $request, $id) {
        if (($request->user()->role ?? '') !== 'admin') {
            return response()->json(['message' => 'No autorizado.'], 403);
        }
        return app(\App\Http\Controllers\Api\CompanyController::class)->uploadCertificate($request, (int) $id);
    });
    Route::post('/companies/reseed', function (Request $request) {
        return app(\App\Http\Controllers\Api\CompanyController::class)->reseed($request);
    });

    // ── Estado UI persistente en PostgreSQL ───────────────────────────────────
    Route::get('/app-state',        'Api\AppStateController@index');
    Route::get('/app-state/{key}',  'Api\AppStateController@show');
    Route::put('/app-state/{key}',  'Api\AppStateController@update');

    // ── SUNAT / Greenlet-Greenter: reporte, vista previa, envio y cron ───────
    Route::get('/sunat/documents',            'Api\SunatDocumentController@index');
    Route::get('/sunat/config',               'Api\SunatDocumentController@config');
    // role:admin (auditoría 13-09-2026 · C-03): escribe usuario y clave SOL y
    // la contraseña del certificado. No es una tarea de mostrador.
    Route::put('/sunat/config',               'Api\SunatDocumentController@saveConfig')->middleware('role:admin');
    Route::post('/sunat/documents/preview',    'Api\SunatDocumentController@preview');
    Route::post('/sunat/documents/status',     'Api\SunatDocumentController@status');
    Route::post('/sunat/documents/exists',     'Api\SunatDocumentController@exists');
    Route::get('/sunat/deadlines',            'Api\SunatDocumentController@deadlines');
    // Anular un comprobante ante SUNAT no se deshace: solo admin.
    Route::post('/sunat/documents/cancel',     'Api\SunatDocumentController@cancel')->middleware('role:admin');
    Route::get('/sunat/documents/logs',       'Api\SunatDocumentController@logs');
    Route::get('/sunat/documents/files',      'Api\SunatDocumentController@files');
    Route::get('/sunat/documents/download',   'Api\SunatDocumentController@download');
    Route::post('/sunat/documents/send',       'Api\SunatDocumentController@send');
    Route::post('/sunat/documents/send-bulk',  'Api\SunatDocumentController@sendBulk');
    Route::match(['get', 'post', 'put'], '/sunat/cron', 'Api\SunatDocumentController@cron');
    Route::post('/sunat/cron/run',             'Api\SunatDocumentController@runCron');

    // ── Proveedores (CRUD completo) ──────────────────────────────────────────
    Route::get('/providers',      'Api\ProviderController@index');
    Route::post('/providers',      'Api\ProviderController@store');
    Route::put('/providers/{id}', 'Api\ProviderController@update');
    Route::delete('/providers/{id}', 'Api\ProviderController@destroy');

    // ── Clientes (repositorio POS / reportes) ───────────────────────────────
    Route::get('/customers',      'Api\CustomerController@index');
    Route::post('/customers',      'Api\CustomerController@store');
    Route::post('/customers/import', 'Api\CustomerController@import');
    Route::get('/customers/{id}', 'Api\CustomerController@show');
    Route::put('/customers/{id}', 'Api\CustomerController@update');
    Route::post('/customers/{id}/loyalty', 'Api\CustomerController@toggleLoyalty');
    Route::post('/customers/{id}/status',  'Api\CustomerController@setStatus');
    Route::delete('/customers/{id}', 'Api\CustomerController@destroy');

    // ── Consulta de documentos (RUC SUNAT / DNI RENIEC) vía Decolecta ────────
    Route::get('/lookup/ruc/{ruc}', 'Api\DocumentLookupController@ruc')->where('ruc', '[0-9]+');
    Route::get('/lookup/dni/{dni}', 'Api\DocumentLookupController@dni')->where('dni', '[0-9]+');

    // ── Integraciones (settings globales de plataforma, solo admin) ──────────
    Route::get('/integrations/decolecta',       'Api\IntegrationsController@showDecolecta')->middleware('role:admin');
    Route::put('/integrations/decolecta',       'Api\IntegrationsController@updateDecolecta')->middleware('role:admin');
    Route::post('/integrations/decolecta/test', 'Api\IntegrationsController@testDecolecta')->middleware('role:admin');

    // ── Usuarios y roles de la empresa ──────────────────────────────────────
    // role:admin OBLIGATORIO en las escrituras. Sin esto, CompanyUserController
    // @store solo valida que el rol del usuario NUEVO esté en la lista, nunca
    // el de quien llama: cualquier sesión (un vendedor) se creaba una cuenta
    // con role=admin en una sola petición. Verificado el 25/08/2026 con un
    // token real de vendedor → HTTP 201.
    Route::get('/company/users',        'Api\CompanyUserController@index');
    Route::post('/company/users',        'Api\CompanyUserController@store')->middleware('role:admin');
    Route::put('/company/users/{id}',   'Api\CompanyUserController@update')->middleware('role:admin');
    Route::delete('/company/users/{id}',   'Api\CompanyUserController@destroy')->middleware('role:admin');

    // ── Permisos granulares por rol ──────────────────────────────────────────
    // Escribir aquí reconfigura lo que ve CUALQUIER rol: es una operación de
    // administración, no de uso diario.
    Route::get('/role-permissions', 'Api\RolePermissionController@index');
    Route::put('/role-permissions', 'Api\RolePermissionController@update')->middleware('role:admin');
    Route::get('/permisos/bitacora', 'Api\RolePermissionController@bitacora')->middleware('role:admin');
    Route::get('/permisos/umbrales', 'Api\RolePermissionController@umbrales')->middleware('role:admin');
    Route::put('/permisos/umbrales', 'Api\RolePermissionController@guardarUmbrales')->middleware('role:admin');
    Route::post('/permisos/roles', 'Api\RolePermissionController@crearRol')->middleware('role:admin');
    Route::delete('/permisos/roles/{slug}', 'Api\RolePermissionController@eliminarRol')->middleware('role:admin');
    // Roles ACTIVOS por tenant (admin-only). La lectura viaja en el GET de arriba
    // (clave `roles_activos`); aquí solo se guarda. Controlador ya existente en
    // todas las instancias, así que la ruta es segura de desplegar.
    Route::put('/role-permissions/active', 'Api\RolePermissionController@updateActiveRoles')->middleware('role:admin');

    // ── Categorías (CRUD completo) ───────────────────────────────────────────
    Route::get('/categories',      'Api\CategoryController@index');
    Route::post('/categories',      'Api\CategoryController@store');
    Route::put('/categories/{id}', 'Api\CategoryController@update');
    Route::delete('/categories/{id}', 'Api\CategoryController@destroy')->middleware('role:admin');

    // ── Principios Activos (CRUD completo) ────────────────────────────────────
    Route::get('/principios-activos',       'Api\PrincipioActivoController@index');
    Route::post('/principios-activos',       'Api\PrincipioActivoController@store');
    Route::put('/principios-activos/{id}',  'Api\PrincipioActivoController@update');
    Route::delete('/principios-activos/{id}', 'Api\PrincipioActivoController@destroy')->middleware('role:admin');

    // ── Patologías (CRUD completo) ────────────────────────────────────────────
    Route::get('/patologias',       'Api\PatologiaController@index');
    Route::post('/patologias',       'Api\PatologiaController@store');
    Route::put('/patologias/{id}',  'Api\PatologiaController@update');
    Route::delete('/patologias/{id}', 'Api\PatologiaController@destroy')->middleware('role:admin');

    // ── Productos ────────────────────────────────────────────────────────────
    Route::get('/products',                       'Api\ProductController@index');
    // Panel de frío del rubro frigorífico (FEFO + ocupación reales).
    Route::get('/frigo/dashboard',                'Api\FrigoController@dashboard');
    // Reportes de cumplimiento (SENASA/SANIPES/DIGESA) — PDFs con datos reales de lotes.
    Route::get('/frigo/lots',                     'Api\FrigoReportsController@lots');
    Route::get('/frigo/camaras',                  'Api\FrigoReportsController@camaras');
    Route::post('/frigo/lots/{lotId}/camara',     'Api\FrigoReportsController@updateCamara');
    Route::get('/frigo/reportes/recepciones',     'Api\FrigoReportsController@reporteRecepciones');
    Route::get('/frigo/lots/{lotId}/acta',        'Api\FrigoReportsController@actaRecepcion');
    Route::get('/frigo/lots/{lotId}/kardex',      'Api\FrigoReportsController@kardexLote');
    // Reporte de ventas (por producto y por documento) + filtro por cobrar — nuevo, no toca ReportController.
    Route::get('/frigo/reportes/ventas',          'Api\FrigoReportsController@ventasReporte');
    Route::get('/frigo/reportes/ventas/excel',    'Api\FrigoReportsController@ventasExcel');
    Route::get('/frigo/reportes/ventas/pdf',      'Api\FrigoReportsController@ventasPdf');
    // Reporte de Producto Vendido (réplica del que usa el cliente hoy).
    Route::get('/frigo/reportes/producto-vendido',       'Api\FrigoReportsController@productoVendido');
    Route::get('/frigo/reportes/producto-vendido/excel', 'Api\FrigoReportsController@productoVendidoExcel');
    Route::get('/frigo/reportes/producto-vendido/pdf',   'Api\FrigoReportsController@productoVendidoPdf');
    Route::get('/frigo/vendedores',                      'Api\FrigoReportsController@vendedores');
    // Top 10 más vendidos + disponibilidad en kg + semáforo — nuevo, no toca MorningReportController.
    Route::get('/frigo/reportes/top-vendidos',    'Api\FrigoReportsController@topVendidosKg');
    // Valorización de stock y utilidad bruta por categoría — nuevo, replica el Excel del cliente.
    Route::get('/frigo/reportes/valorizacion',        'Api\FrigoReportsController@reporteValorizacion');
    Route::get('/frigo/reportes/valorizacion/excel',  'Api\FrigoReportsController@valorizacionExcel');
    Route::get('/frigo/reportes/valorizacion/pdf',    'Api\FrigoReportsController@valorizacionPdf');
    Route::post('/products',                       'Api\ProductController@store');
    Route::put('/products/{id}',                  'Api\ProductController@update');
    Route::post('/products/{id}/receive-stock',    'Api\ProductController@receiveStock')->middleware('puede:stock:adjust'); // TRANSFORMER PATH B
    Route::get('/products/{id}/kardex',          'Api\ProductController@kardex');
    // ── Foto del producto (función 117) ──────────────────────────────────────
    // Subir/borrar exigen sesión. La LECTURA para <img> va por la ruta pública
    // firmada de más abajo (/public/product-image/{id}/{sig}): un <img> no
    // puede mandar el header Authorization.
    Route::post('/products/{id}/image',          'Api\ProductController@uploadImage');
    Route::delete('/products/{id}/image',        'Api\ProductController@deleteImage');
    Route::get('/products/{id}/image',           'Api\ProductController@image');
    // Eliminar/archivar productos: si tiene ventas NO se borra (422 sugiere dar
    // de baja); status='baja' lo saca del POS y de todos los reportes vigentes.
    Route::delete('/products/{id}',            'Api\ProductController@destroy')->where('id', '[0-9]+');
    Route::patch('/products/{id}/status',      'Api\ProductController@setStatus')->where('id', '[0-9]+')->middleware('puede:catalog:baja');
    Route::patch('/products/{id}/publicado',   'Api\ProductController@setPublicado')->where('id', '[0-9]+');
    Route::post('/products/bulk-baja',         'Api\ProductController@bulkBaja')->middleware('puede:catalog:baja');
    // Criterio configurable de riesgo de stock (umbral % + productos sin lote).
    Route::get('/stock-riesgo/config',         'Api\StockRiesgoController@config');
    Route::put('/stock-riesgo/config',         'Api\StockRiesgoController@save')->middleware('role:admin');
    // ── Importación masiva de productos (CSV / XLSX) ─────────────────────────
    Route::post('/products/import',          'Api\ProductImportController@import');
    Route::get('/products/import/template', 'Api\ProductImportController@template');
    Route::post('/products/import/clear-all', 'Api\ProductImportController@clearAll');

    // ── Lotes de producto (N lotes por producto) ─────────────────────────────
    Route::get('/products/{productId}/lots',       'Api\ProductLotController@index');
    Route::post('/products/{productId}/lots',       'Api\ProductLotController@store');
    // Varios lotes en UNA transacción: o entran todos o no entra ninguno.
    Route::post('/products/{productId}/lots/bulk',  'Api\ProductLotController@storeBulk');
    Route::put('/products/{productId}/lots/{id}',  'Api\ProductLotController@update');
    Route::delete('/products/{productId}/lots/{id}',  'Api\ProductLotController@destroy');
    Route::post('/products/{productId}/lots/{id}/toggle-block', 'Api\ProductLotController@toggleBlock');
    Route::get('/products/{productId}/lots/{id}/evidence',     'Api\ProductLotController@evidence');
    Route::post('/products/{productId}/lots/{id}/receipt',      'Api\ProductLotController@uploadReceipt');
    Route::get('/products/{productId}/lots/{id}/receipt',      'Api\ProductLotController@receipt');
    Route::delete('/products/{productId}/lots/{id}/receipt',   'Api\ProductLotController@deleteReceipt');

    // ── Lotes de ingreso con PEPS (docs/PLAN_TRABAJO_LOTES_PEPS.md) ─────────
    // Permisos dentro del controlador: lotes:ver / lotes:gestionar (admin: todo).
    Route::get('/lotes-ingreso',                              'Api\LoteIngresoController@index');
    Route::post('/lotes-ingreso',                             'Api\LoteIngresoController@store');
    Route::post('/lotes-ingreso/simular',                     'Api\LoteIngresoController@simular');
    Route::get('/lotes-ingreso/kardex/{productId}',           'Api\LoteIngresoController@kardex');
    Route::get('/lotes-ingreso/{id}',                         'Api\LoteIngresoController@show');
    Route::put('/lotes-ingreso/{id}',                         'Api\LoteIngresoController@update');
    Route::delete('/lotes-ingreso/{id}',                      'Api\LoteIngresoController@destroy');
    Route::get('/lotes-ingreso/{id}/movimientos',             'Api\LoteIngresoController@movimientos');
    Route::post('/lotes-ingreso/{id}/confirmar',              'Api\LoteIngresoController@confirmar');
    Route::post('/lotes-ingreso/{id}/cerrar',                 'Api\LoteIngresoController@cerrar');
    Route::post('/lotes-ingreso/{id}/reabrir',                'Api\LoteIngresoController@reabrir');
    Route::post('/lotes-ingreso/{id}/stock',                  'Api\LoteIngresoController@agregarStock');
    Route::put('/lotes-ingreso/{id}/capas/{capaId}',          'Api\LoteIngresoController@editarCapa');
    Route::delete('/lotes-ingreso/{id}/capas/{capaId}',       'Api\LoteIngresoController@quitarCapa');
    Route::post('/lotes-ingreso/{id}/ajustes',                'Api\LoteIngresoController@ajustar');
    Route::get('/lotes-ingreso/{id}/ajustes/{ajusteId}/evidencia', 'Api\LoteIngresoController@evidencia');
    Route::post('/lotes-ingreso/{id}/ajustes/{ajusteId}/anular',   'Api\LoteIngresoController@anularAjuste');
    Route::post('/lotes-ingreso/{id}/gastos',                 'Api\LoteIngresoController@agregarGasto');
    Route::post('/lotes-ingreso/{id}/gastos/{gastoId}/anular', 'Api\LoteIngresoController@anularGasto');
    Route::post('/lotes-ingreso/{id}/metas',                  'Api\LoteIngresoController@nuevaMeta');


    // ── Inventario / Logística / Almacén producción ─────────────────────────
    Route::get('/inventory/advanced',                 'Api\InventoryAdvancedController@dashboard');
    Route::get('/inventory/kardex-regularizacion',    'Api\InventoryAdvancedController@regularizacion')->middleware('role:admin');
    Route::delete('/inventory/kardex-regularizacion', 'Api\InventoryAdvancedController@borrarRegularizacion')->middleware('role:admin');
    Route::post('/inventory/warehouses',              'Api\InventoryAdvancedController@storeWarehouse');
    Route::put('/inventory/warehouses/{id}',         'Api\InventoryAdvancedController@updateWarehouse');
    Route::get('/inventory/locations',                 'Api\ProductController@locations');
    Route::post('/inventory/locations',                'Api\InventoryAdvancedController@storeLocation');
    Route::post('/inventory/lots',                     'Api\InventoryAdvancedController@storeLot');
    Route::put('/inventory/lots/{id}',                'Api\InventoryAdvancedController@updateLot');
    Route::post('/inventory/lots/{id}/status',         'Api\InventoryAdvancedController@changeStatus');
    Route::post('/inventory/adjustments',              'Api\InventoryAdvancedController@adjustment');
    Route::post('/inventory/transfers',                'Api\InventoryAdvancedController@transfer');
    Route::post('/inventory/stock-counts',             'Api\InventoryAdvancedController@stockCount');
    Route::post('/inventory/scrap',                    'Api\InventoryAdvancedController@scrap');
    Route::post('/inventory/attachments',              'Api\InventoryAdvancedController@uploadAttachment');
    Route::get('/inventory/attachments',               'Api\InventoryAdvancedController@listAttachments');
    Route::delete('/inventory/attachments/{id}',       'Api\InventoryAdvancedController@deleteAttachment');

    // ── Caja ─────────────────────────────────────────────────────────────────
    Route::get('/cash/current',               'Api\CashSessionController@current');
    Route::get('/cash/open-sessions',         'Api\CashSessionController@openSessions');
    Route::get('/cash/monitor',               'Api\CashSessionController@monitor');
    Route::get('/cash/sessions',              'Api\CashSessionController@sessions');
    Route::post('/cash/open',                  'Api\CashSessionController@open');
    Route::post('/cash/{id}/movements',        'Api\CashSessionController@movement');
    Route::post('/cash/{id}/close',            'Api\CashSessionController@close');
    // Cambio de turno express (Caja micro): cierre parcial ciego + apertura
    // del cajero entrante en el mismo terminal, en una sola transacción.
    Route::post('/cash/{id}/handover',         'Api\CashSessionController@handover');
    Route::post('/cash/{id}/approve',          'Api\CashSessionController@approve')->middleware('role:admin');
    Route::post('/cash/movements/{id}/approve', 'Api\CashSessionController@approveMovement');
    Route::post('/cash/movements/{id}/reject',  'Api\CashSessionController@rejectMovement');
    Route::get('/cash/{id}/report',           'Api\CashSessionController@report');
    Route::get('/cash/{id}/ticket',           'Api\CashSessionController@ticket');

    // ── Recargas de celular y punto Yape (módulo micro; efectivo va a la caja) ──
    Route::get('/recharges',              'Api\RechargeController@index');
    Route::post('/recharges',              'Api\RechargeController@store');
    Route::post('/recharges/{id}/cancel',  'Api\RechargeController@cancel');

    // ── Programa de Puntos: tarjeta digital por WhatsApp (módulo micro) ──────
    // Puntos calculados de ventas no anuladas (S/ 10 = 1 pto); solo el canje
    // se persiste. El wa-link devuelve enlace wa.me con el saldo precargado.
    Route::get('/loyalty/balance/{customerId}', 'Api\LoyaltyController@balance');
    Route::post('/loyalty/redeem',               'Api\LoyaltyController@redeem');
    Route::get('/loyalty/wa-link/{customerId}', 'Api\LoyaltyController@waLink');
    // Configuración: cada botica define SU regla (se guarda por empresa en
    // system_settings). Lectura para cualquier usuario del tenant (el POS la
    // necesita); la escritura es solo del admin.
    Route::get('/loyalty/config',    'Api\LoyaltyController@showConfig');
    Route::put('/loyalty/config',    'Api\LoyaltyController@updateConfig')->middleware('role:admin');
    // Tablero de clientes con puntos (consultas agregadas, no una por cliente).
    Route::get('/loyalty/customers', 'Api\LoyaltyController@customers');

    // ── Botón de pánico silencioso (módulo micro) ───────────────────────────
    // /panic/arm y /panic/alert los usa CUALQUIER usuario del tenant: el
    // cajero es quien dispara. La configuración y el registro son del admin.
    // El disparo responde siempre 200 con cuerpo mínimo: en un asalto nada en
    // pantalla —ni un error de consola— puede delatar la función.
    Route::get('/panic/arm',      'Api\PanicController@arm');
    Route::post('/panic/alert',   'Api\PanicController@alert');
    Route::get('/panic/config',   'Api\PanicController@showConfig')->middleware('role:admin');
    Route::put('/panic/config',   'Api\PanicController@updateConfig')->middleware('role:admin');
    Route::get('/panic/alerts',   'Api\PanicController@alerts')->middleware('role:admin');

    // ── Alertas antifraude (módulo micro) ───────────────────────────────────
    // TODO es solo-admin: la bandeja dice quién anuló y quién descontó, así
    // que no la puede ver el cajero del que habla. Las alertas se DERIVAN de
    // la auditoría que ya se escribía (sale_audit_events, cash_audit_events)
    // más las filas de venta; ningún controlador quedó instrumentado.
    Route::get('/fraud/alerts',         'Api\FraudController@alerts')->middleware('role:admin');
    Route::post('/fraud/alerts/review', 'Api\FraudController@review')->middleware('role:admin');
    Route::get('/fraud/config',         'Api\FraudController@showConfig')->middleware('role:admin');
    Route::put('/fraud/config',         'Api\FraudController@updateConfig')->middleware('role:admin');
    Route::post('/fraud/scan',          'Api\FraudController@scan')->middleware('role:admin');

    // ── Libro de Reclamaciones: bandeja del boticario (módulo micro) ────────
    // El alta la hace el cliente por la ruta PÚBLICA /public/reclamaciones/
    // {slug}; acá solo se consulta y se responde. El plazo de respuesta es
    // configurable por empresa (default 15 días hábiles, ver ComplaintBook).
    // ── Avisos por WhatsApp: catálogo, interruptores y prueba ───────────────
    Route::get('/avisos',            'Api\AvisosController@index');
    Route::put('/avisos/toggle',     'Api\AvisosController@toggle')->middleware('role:admin');
    Route::put('/avisos/canal',      'Api\AvisosController@canal')->middleware('role:admin');
    Route::post('/avisos/probar',    'Api\AvisosController@probar')->middleware('role:admin');
    Route::get('/avisos/bitacora',   'Api\AvisosController@bitacora')->middleware('role:admin');

    // Destinatarios adicionales y flujos del bot (app «Avisos por WhatsApp»).
    Route::get('/avisos/contactos',          'Api\AvisosController@contactos')->middleware('role:admin');
    Route::post('/avisos/contactos',         'Api\AvisosController@contactoGuardar')->middleware('role:admin');
    Route::put('/avisos/contactos/{id}',     'Api\AvisosController@contactoGuardar')->middleware('role:admin');
    Route::delete('/avisos/contactos/{id}',  'Api\AvisosController@contactoQuitar')->middleware('role:admin');
    Route::put('/avisos/flujos',             'Api\AvisosController@flujos')->middleware('role:admin');
    // Flujos conversacionales (motor de evolution-go): sólo existen en el pod
    // Go, así que con el borde en motor PHP se reenvían a él por la red
    // interna (POD_INTERNO_URL). Sin esto el GET casaba con el PUT de arriba y
    // daba 405. El PUT exacto de arriba es de la v1 y se queda en Laravel; el
    // pod no tiene PUT sin id. Subrutas: {id}, probar, {id}/activar|pausar|
    // probar|enviar|runs y las que vengan.
    Route::match(['GET', 'POST'], '/avisos/flujos', 'Api\FlujosProxyController@reenviar')->middleware('role:admin');
    Route::match(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], '/avisos/flujos/{resto}', 'Api\FlujosProxyController@reenviar')
        ->where('resto', '[A-Za-z0-9_\-]+(?:/[A-Za-z0-9_\-]+)*')->middleware('role:admin');

    // Opciones dinámicas del menú del bot (validadas contra el dispatcher).
    Route::post('/avisos/menu/probar', 'Api\AvisosController@menuProbar')->middleware('role:admin');
    Route::get('/avisos/menu',         'Api\AvisosController@menuVer')->middleware('role:admin');
    Route::put('/avisos/menu',         'Api\AvisosController@menuGuardar')->middleware('role:admin');

    // Vinculación del WhatsApp de la botica desde la propia pantalla: QR,
    // código de emparejamiento y cierre de sesión. Solo-admin como el resto de
    // avisos — quien vincula elige desde qué número escribe el negocio, y
    // desvincular deja a la botica muda.
    Route::get('/avisos/vinculacion',              'Api\AvisosController@vinculacion')->middleware('role:admin');
    Route::post('/avisos/vinculacion/crear',       'Api\AvisosController@vincularCrear')->middleware('role:admin');
    // El QR y el código VIVOS: la pantalla los consulta para cambiar la
    // imagen justo cuando WhatsApp rota, en vez de fiarse de un
    // temporizador que se desfasa y acaba mostrando un código muerto.
    Route::get('/avisos/vinculacion/codigo', 'Api\AvisosController@vincularCodigo')->middleware('role:admin');
    Route::post('/avisos/vinculacion/desvincular', 'Api\AvisosController@vincularDesvincular')->middleware('role:admin');
    // El interruptor de motor: pasar esta botica al servidor nuevo (Evolution
    // Go) o devolverla al de siempre. Los dos motores no comparten sesión, así
    // que el controlador exige confirmación si hoy hay un teléfono vinculado.
    Route::post('/avisos/vinculacion/motor',       'Api\AvisosController@vincularMotor')->middleware('role:admin');
    // Quién PROCESA los avisos y los entrantes: PHP o el pod Go. Escribe
    // `whatsapp.despachador_go`, que Kernel.php y el pod leen en caliente.
    Route::get('/avisos/procesador',               'Api\AvisosProcesadorController@ver')->middleware('role:admin');
    Route::put('/avisos/procesador',               'Api\AvisosProcesadorController@fijar')->middleware('role:admin');

    // ── Avisos por WhatsApp v2 (app del Hub «avisos-whatsapp-v2») ────────────
    // Todo exige la app ACTIVA (409 si no): con la v2 pausada la pantalla
    // vuelve a la v1 y estas reglas no se aplican en el webhook.
    Route::prefix('avisos/v2')->middleware('role:admin')->group(function () {
        Route::get('/estado',                       'Api\AvisosV2Controller@estado');
        Route::put('/reglas',                       'Api\AvisosV2Controller@reglas');
        Route::get('/lista-blanca',                 'Api\AvisosV2Controller@listaBlanca');
        Route::post('/lista-blanca',                'Api\AvisosV2Controller@listaBlancaGuardar');
        Route::put('/lista-blanca/{id}',            'Api\AvisosV2Controller@listaBlancaGuardar')->where('id', '[0-9]+');
        Route::delete('/lista-blanca/{id}',         'Api\AvisosV2Controller@listaBlancaQuitar')->where('id', '[0-9]+');
        Route::get('/nodos',                        'Api\AvisosV2Controller@nodos');
        Route::post('/nodos',                       'Api\AvisosV2Controller@nodoGuardar');
        Route::put('/nodos-orden',                  'Api\AvisosV2Controller@nodosOrden');
        Route::post('/nodos/preview',               'Api\AvisosV2Controller@nodosPreview');
        Route::post('/nodos/enviar-prueba',         'Api\AvisosV2Controller@nodosEnviarPrueba');
        Route::put('/nodos/{id}',                   'Api\AvisosV2Controller@nodoGuardar')->where('id', '[0-9]+');
        Route::delete('/nodos/{id}',                'Api\AvisosV2Controller@nodoQuitar')->where('id', '[0-9]+');
        Route::get('/conversaciones',               'Api\AvisosV2Controller@conversaciones');
        Route::get('/conversaciones/{numero}',      'Api\AvisosV2Controller@conversacion')->where('numero', '[0-9]+');
        Route::post('/conversaciones/{numero}/tomar',     'Api\AvisosV2Controller@tomar')->where('numero', '[0-9]+');
        Route::post('/conversaciones/{numero}/devolver',  'Api\AvisosV2Controller@devolver')->where('numero', '[0-9]+');
        Route::post('/conversaciones/{numero}/responder', 'Api\AvisosV2Controller@responder')->where('numero', '[0-9]+');
        Route::delete('/conversaciones/{numero}',   'Api\AvisosV2Controller@conversacionEliminar')->where('numero', '[0-9]+');
        Route::delete('/conversaciones',            'Api\AvisosV2Controller@conversacionesEliminarTodas');
        Route::get('/adjunto/{id}',                 'Api\AvisosV2Controller@adjunto')->where('id', '[0-9]+');
        Route::get('/facturas',                     'Api\AvisosV2Controller@facturas');
        Route::put('/facturas/{id}',                'Api\AvisosV2Controller@facturaEditar')->where('id', '[0-9]+');
        Route::post('/facturas/{id}/confirmar',     'Api\AvisosV2Controller@facturaConfirmar')->where('id', '[0-9]+');
        Route::post('/facturas/{id}/descartar',     'Api\AvisosV2Controller@facturaDescartar')->where('id', '[0-9]+');
        Route::get('/bitacora',                     'Api\AvisosV2Controller@bitacora');
        Route::post('/bitacora/reintentar',         'Api\AvisosV2Controller@reintentar');
        Route::delete('/bitacora/{tipo}/{id}',      'Api\AvisosV2Controller@bitacoraEliminar')->where(['tipo' => 'saliente|entrante', 'id' => '[0-9]+']);
    });

    Route::get('/reclamaciones',                'Api\ComplaintBookController@index');
    // Excel del libro filtrado. Va ANTES de /reclamaciones/{id} porque si no
    // «export» entraría como id y devolvería un 404.
    Route::get('/reclamaciones/export',         'Api\ComplaintBookController@export');
    Route::get('/reclamaciones/config',         'Api\ComplaintBookController@showConfig');
    Route::put('/reclamaciones/config',         'Api\ComplaintBookController@updateConfig')->middleware('role:admin');
    Route::get('/reclamaciones/{id}',           'Api\ComplaintBookController@show')->where('id', '[0-9]+');
    Route::post('/reclamaciones/{id}/respond',  'Api\ComplaintBookController@respond')->where('id', '[0-9]+');

    // ── Inteligencia del Inicio (plan micro): los 8 avisos accionables + la
    // utilidad por hora (129) y la hora valle (131). UN solo endpoint porque
    // es la pantalla de aterrizaje; caché 15 min por empresa dentro del
    // controlador, `?refresh=1` la invalida.
    Route::get('/insights/home', 'Api\InsightsController@home');

    // ── POS micro: venta cruzada al cobrar + auditoría de recetas ────────────
    Route::get('/pos/cross-sell', 'Api\PosMicroController@crossSell');
    Route::get('/pos/rx-sales',   'Api\PosMicroController@rxSales');
    // «Puntero de Precios»: comparador genéricos vs marca (mismo DCI, stock
    // propio) nativo del POS — sin gate de instalación de microapp.
    Route::get('/pos/equivalentes/{id}', 'Api\PosEquivalentesController@pointer');

    // ── Preferencias del POS por empresa ───────────────────────────────────
    // Con qué comprobante ARRANCA cada venta (nota de venta o boleta). Cada
    // botica elige la suya: lo pidió Botica Lima y no puede imponerse al
    // resto. La lectura es de CUALQUIER usuario del tenant (el cajero abre el
    // POS y no es admin); solo el admin la cambia.
    Route::get('/pos/preferencias', 'Api\PosPreferencesController@show');
    Route::put('/pos/preferencias', 'Api\PosPreferencesController@update')->middleware('role:admin');

    Route::post('/cash/attachments',           'Api\CashSessionController@uploadAttachment');

    // ── Series documentarias SUNAT / POS ───────────────────────────────────
    Route::get('/document-series',              'Api\DocumentSeriesController@index');
    Route::post('/document-series',              'Api\DocumentSeriesController@store')->middleware('role:admin');
    Route::put('/document-series/{id}',         'Api\DocumentSeriesController@update');
    Route::delete('/document-series/{id}',         'Api\DocumentSeriesController@destroy');
    Route::get('/document-series/{id}/preview', 'Api\DocumentSeriesController@preview');

    // ── Ventas ───────────────────────────────────────────────────────────────
    Route::get('/sales',                 'Api\SaleController@index');
    Route::post('/sales',                 'Api\SaleController@store');
    Route::post('/sales/import',          'Api\SaleImportController@import');
    Route::get('/sales/import/template', 'Api\SaleImportController@template');
    Route::post('/sales/import/clear-all', 'Api\SaleImportController@clearAll')->middleware('role:admin');
    // Sincronizar productos: importa el reporte "ventas por producto" y crea/
    // actualiza productos + ventas ligadas a ellos (para que el BI funcione).
    Route::post('/sales/sync-products',          'Api\SalesProductSyncController@import');
    Route::get('/sales/sync-products/template', 'Api\SalesProductSyncController@template');
    Route::get('/sales/credit-notes',                  'Api\SaleCreditNoteController@index');
    Route::get('/sales/credit-notes/{id}',              'Api\SaleCreditNoteController@show');
    Route::post('/sales/credit-notes/import',           'Api\SaleCreditNoteController@import');
    Route::get('/sales/credit-notes/import/template',  'Api\SaleCreditNoteController@template');
    Route::post('/sales/credit-notes/{id}/send-sunat',   'Api\SaleCreditNoteController@sendSunat');
    // Nota rechazada por SUNAT → misma fila con el siguiente correlativo de su
    // serie. Sin middleware de rol: mismo nivel que send-sunat y que emitir la
    // nota (/sales/{id}/credit-note); la guarda es de estado, no de rol.
    Route::post('/sales/credit-notes/{id}/reemitir',     'Api\SaleCreditNoteController@reemitir');
    Route::post('/sales/credit-notes/{id}/void',         'Api\SaleCreditNoteController@void')->middleware('role:admin');
    Route::get('/sales/debit-notes',                    'Api\SaleDebitNoteController@index');
    Route::get('/sales/debit-notes/{id}',               'Api\SaleDebitNoteController@show');
    // Sin middleware de rol a propósito: la guarda vive ENTERA en
    // SaleController@cancel vía Permisos::puede('sales:anular') (acción,
    // alcance, condición — ver catalogo.json). Un 'role:admin,vendedor' aquí
    // bloqueaba por el STRING del rol antes de llegar a esa guarda: un rol
    // propio clonado de vendedor (company_roles, «personalizar-roles») o el
    // rol base 'supervisor' —ambos con sales:anular ya concedido en el
    // contrato— recibían 403 del middleware sin que el código de abajo
    // llegara a mirar su permiso real. Detectado en boticalima2: Cindy
    // Huarillocllia (rol_vendedor_botica_lima, clonado de vendedor) tenía
    // sales:anular concedido en role_action_permissions y aun así no podía
    // anular su propio ticket del día.
    Route::post('/sales/{id}/cancel',                    'Api\SaleController@cancel');

    // Modo prueba → producción (borrar datos de prueba, PDF observaciones §9).
    Route::get('/test-data/status',   'Api\TestDataController@status');
    Route::post('/test-data/go-live', 'Api\TestDataController@goLive')->middleware('role:admin');
    Route::get('/test-data/preview',  'Api\TestDataController@preview')->middleware('role:admin');
    Route::post('/test-data/clear',   'Api\TestDataController@clear')->middleware('role:admin');
    Route::post('/sales/{id}/return',                    'Api\SaleController@returnSale');
    Route::post('/sales/{id}/credit-note',               'Api\SaleCreditNoteController@storeFromSale');
    Route::post('/sales/{id}/debit-note',                'Api\SaleDebitNoteController@storeFromSale');
    Route::post('/sales/{id}/send-sunat',                'Api\SaleController@sendSunat');
    Route::get('/sales/dispatch-tracking',       'Api\SaleController@dispatchTrackingList');
    Route::get('/sales/{id}/dispatch-tracking',  'Api\SaleController@saleDispatchTracking');
    Route::post('/sales/{id}/dispatch-tracking',  'Api\SaleController@addSaleDispatchTracking');

    // ── Mostrador: entregar un comprobante YA emitido (funciones 140 y 142)
    // Reenviar NO emite nada nuevo. Las rutas de segmento fijo van primero
    // para que no las capture /sales/{id}/...
    Route::get('/comprobantes/buscar',           'Api\DocumentDeliveryController@buscar');
    Route::get('/comprobantes/envios',           'Api\DocumentDeliveryController@enviosBulk');
    Route::get('/sales/{id}/envios',             'Api\DocumentDeliveryController@envios');
    Route::post('/sales/{id}/enlace-publico',    'Api\DocumentDeliveryController@enlacePublico');
    Route::post('/sales/{id}/enviar',            'Api\DocumentDeliveryController@enviar');
    Route::post('/sales/{id}/impresion',         'Api\DocumentDeliveryController@registrarImpresion');
    // Mostrador: resumen del cliente para el POS (función 144) — nombre,
    // puntos, cumpleaños y deuda en UNA sola llamada.
    Route::get('/pos/cliente-resumen',           'Api\DocumentDeliveryController@posCustomerSummary');

    // ── Ventas avanzadas ─────────────────────────────────────────────────────
    Route::get('/sales/advanced',                    'Api\SaleAdvancedController@dashboard');
    Route::post('/sales/pricelists',                  'Api\SaleAdvancedController@storePricelist')->middleware('role:admin');
    Route::put('/sales/pricelists/{id}',             'Api\SaleAdvancedController@updatePricelist')->middleware('role:admin');
    Route::get('/sales/promotions/active',           'Api\SaleAdvancedController@activePromotions');
    Route::post('/sales/promotions/apply-cart',       'Api\SaleAdvancedController@applyCartPromotions');
    Route::post('/sales/promotions',                  'Api\SaleAdvancedController@storePromotion')->middleware('role:admin');
    Route::put('/sales/promotions/{id}',             'Api\SaleAdvancedController@updatePromotion');
    Route::delete('/sales/promotions/{id}',            'Api\SaleAdvancedController@deletePromotion');
    Route::post('/sales/promotions/validate',         'Api\SaleAdvancedController@validatePromotion');
    Route::post('/sales/quotations',                  'Api\SaleAdvancedController@createQuotation');
    Route::put('/sales/quotations/{id}',             'Api\SaleAdvancedController@updateQuotation');
    Route::post('/sales/quotations/{id}/send',        'Api\SaleAdvancedController@sendQuotation');
    Route::post('/sales/quotations/{id}/sign',        'Api\SaleAdvancedController@signQuotation');
    Route::post('/sales/quotations/{id}/pay',         'Api\SaleAdvancedController@payQuotation');
    Route::post('/sales/quotations/{id}/cancel',      'Api\SaleAdvancedController@cancelQuotation');
    Route::post('/sales/quotations/{id}/convert-so',  'Api\SaleAdvancedController@convertQuotation');
    Route::get('/sales/orders',                      'Api\SaleAdvancedController@listOrders');
    Route::get('/sales/orders/{id}',                 'Api\SaleAdvancedController@showOrder');
    Route::post('/sales/orders/{id}/reserve',         'Api\SaleAdvancedController@reserveStock');
    Route::post('/sales/orders/{id}/cancel',          'Api\SaleAdvancedController@cancelOrder');
    Route::post('/sales/orders/{id}/delivery',        'Api\SaleAdvancedController@createDelivery');
    Route::post('/sales/orders/{id}/deliver',         'Api\SaleAdvancedController@deliverOrder');
    Route::get('/sales/deliveries/{id}/tracking',    'Api\SaleAdvancedController@deliveryTracking');
    Route::post('/sales/deliveries/{id}/tracking',    'Api\SaleAdvancedController@addDeliveryTracking');
    Route::post('/sales/orders/{id}/return',          'Api\SaleAdvancedController@returnOrder');
    Route::post('/sales/orders/{id}/invoice',         'Api\SaleAdvancedController@createInvoice');
    Route::post('/sales/invoices/{id}/send-sunat',    'Api\SaleAdvancedController@sendInvoiceSunat');
    Route::post('/sales/deliveries/{id}/send-sunat',   'Api\SaleAdvancedController@sendDeliverySunat');
    Route::post('/sales/invoices/{id}/void',          'Api\SaleAdvancedController@voidInvoice');
    Route::post('/sales/invoices/{id}/credit-note',   'Api\SaleCreditNoteController@storeFromInvoice');
    Route::post('/sales/invoices/{id}/debit-note',    'Api\SaleDebitNoteController@storeFromInvoice');
    Route::post('/sales/debit-notes/{id}/send-sunat', 'Api\SaleDebitNoteController@sendSunat');
    Route::post('/sales/debit-notes/{id}/void',       'Api\SaleDebitNoteController@void')->middleware('role:admin');
    Route::post('/sales/attachments',                 'Api\SaleController@uploadAttachment');

    // ── Cotizaciones de venta (CRUD) ─────────────────────────────────────────
    Route::get('/quotations',      'Api\QuotationController@index');
    Route::post('/quotations',      'Api\QuotationController@store');
    Route::put('/quotations/{id}', 'Api\QuotationController@update');

    // ── Compras ───────────────────────────────────────────────────────────────
    Route::get('/purchases',  'Api\PurchaseController@index');
    Route::post('/purchases',  'Api\PurchaseController@store');
    Route::post('/purchases/quick', 'Api\PurchaseController@store');
    Route::get('/purchases/payables', 'Api\PurchaseController@payables');
    Route::post('/purchases/payables/{id}/pay', 'Api\PurchaseController@payPayable');
    Route::post('/purchases/payables/{id}/unpay', 'Api\PurchaseController@unpayPayable');
    Route::get('/purchases/payables/{id}/payments', 'Api\PurchaseController@payablePayments');
    Route::post('/purchases/{id}/anular', 'Api\PurchaseController@anular')->whereNumber('id');
    Route::put('/purchases/{id}/status', 'Api\PurchaseController@updateOrderState')->whereNumber('id');
    Route::get('/purchases/{id}', 'Api\PurchaseController@show')->whereNumber('id');
    // Carga por foto (Gemini visión) — market
    Route::post('/vision/invoice', 'Api\VisionCaptureController@invoice');
    Route::post('/vision/product', 'Api\VisionCaptureController@product');
    // Inteligencia operativa market
    Route::get('/market/reorder',     'Api\MarketInsightsController@reorder');
    Route::get('/market/perishables', 'Api\MarketInsightsController@perishables');
    Route::get('/market/suggestions', 'Api\MarketSuggestionsController@index');
    Route::get('/market/cash-guardian', 'Api\CashGuardianController@analyze');
    Route::post('/market/ask', 'Api\MarketAskController@ask');
    Route::post('/vision/sale', 'Api\VisionCaptureController@sale');
    Route::get('/couriers', 'Api\CourierController@index');
    Route::post('/couriers', 'Api\CourierController@store');
    Route::post('/purchases/import',          'Api\PurchaseImportController@import');
    Route::get('/purchases/import/template', 'Api\PurchaseImportController@template');

    // ── Compras avanzadas ─────────────────────────────────────────────────────
    Route::get('/purchases/advanced',                         'Api\PurchaseAdvancedController@dashboard');
    Route::get('/purchases/buyer-workbench',                  'Api\PurchaseAdvancedController@buyerWorkbench');
    Route::get('/purchases/provider-recommendations',          'Api\PurchaseAdvancedController@providerRecommendations');
    Route::get('/purchases/provider-recommendations/{productId}', 'Api\PurchaseAdvancedController@providerRecommendations');
    Route::post('/purchases/orders',                           'Api\PurchaseAdvancedController@createQuickOrder');
    Route::get('/purchases/orders/{id}',                      'Api\PurchaseAdvancedController@showOrder');
    Route::get('/purchases/orders/{id}/tracking',             'Api\PurchaseAdvancedController@showOrderTracking');
    Route::post('/purchases/orders/{id}/tracking',             'Api\PurchaseAdvancedController@addOrderTracking');
    Route::put('/purchases/orders/{id}',                      'Api\PurchaseAdvancedController@updateOrder');
    Route::post('/purchases/orders/{id}/approve',              'Api\PurchaseAdvancedController@approveOrder');
    Route::post('/purchases/orders/{id}/cancel',               'Api\PurchaseAdvancedController@cancelOrder');
    Route::get('/purchases/orders/{id}/pdf',                  'Api\PurchaseAdvancedController@orderPdf');
    // Comparador de precios de proveedores (precio real con bonificación N+M)
    // Ranking de proveedores (95) + entregas incompletas (96) + tiempo de
    // entrega (97), y los acuerdos del proveedor (125).
    Route::get('/purchases/provider-scorecard',                'Api\PurchaseAdvancedController@providerScorecard');
    Route::put('/purchases/providers/{id}/agreement',          'Api\PurchaseAdvancedController@updateProviderAgreement');
    Route::get('/purchases/price-comparison',                  'Api\PurchaseAdvancedController@priceComparison');
    Route::post('/purchases/price-comparison/quote',           'Api\PurchaseAdvancedController@storeComparisonQuote');
    // ── La orden completa (99) y las cotizaciones como documento (98) ────
    // El reparto óptimo lo calcula frontend/src/core/ordenCompra.js; acá solo
    // salen los datos crudos (mismas filas de supplier_price_lists).
    Route::get('/purchases/basket/suggestion',                 'Api\PurchaseBasketController@suggestion');
    Route::post('/purchases/basket/compare',                   'Api\PurchaseBasketController@compare');
    Route::post('/purchases/basket/orders',                    'Api\PurchaseBasketController@createOrders');
    Route::post('/purchases/basket/settings',                  'Api\PurchaseBasketController@updateSettings')->middleware('role:admin');
    Route::get('/purchases/quotes',                            'Api\PurchaseBasketController@quotesIndex');
    Route::post('/purchases/quotes',                           'Api\PurchaseBasketController@quotesStore');
    Route::get('/purchases/quotes/{id}',                      'Api\PurchaseBasketController@quotesShow')->whereNumber('id');
    Route::post('/purchases/supplier-prices',                  'Api\PurchaseAdvancedController@storeSupplierPrice');
    Route::put('/purchases/supplier-prices/{id}',             'Api\PurchaseAdvancedController@updateSupplierPrice');
    Route::delete('/purchases/supplier-prices/{id}',            'Api\PurchaseAdvancedController@deleteSupplierPrice');
    Route::post('/purchases/rfqs',                             'Api\PurchaseAdvancedController@createRfq');
    Route::get('/purchases/rfqs/{id}',                        'Api\PurchaseAdvancedController@showRfq');
    Route::put('/purchases/rfqs/{id}',                        'Api\PurchaseAdvancedController@updateRfq');
    Route::post('/purchases/rfqs/{id}/respond',                'Api\PurchaseAdvancedController@respondRfq');
    Route::post('/purchases/rfqs/{id}/cancel',                 'Api\PurchaseAdvancedController@cancelRfq');
    Route::post('/purchases/rfqs/{id}/convert-po',             'Api\PurchaseAdvancedController@convertRfqToPo');
    Route::post('/purchases/receipts',                         'Api\PurchaseAdvancedController@receive');
    Route::get('/purchases/receipts/{id}',                    'Api\PurchaseAdvancedController@showReceipt');
    Route::post('/purchases/receipts/{id}/cancel',             'Api\PurchaseAdvancedController@cancelReceipt');
    Route::post('/purchases/reordering-rules/run',             'Api\PurchaseAdvancedController@runReorderingRules');
    Route::put('/purchases/reordering-rules/{id}',            'Api\PurchaseAdvancedController@updateReorderingRule');
    Route::post('/purchases/supplier-bills',                   'Api\PurchaseAdvancedController@storeBill');
    Route::post('/purchases/supplier-bills/{id}/mark-paid',    'Api\PurchaseAdvancedController@markBillPaid');
    Route::post('/purchases/attachments',                      'Api\PurchaseAdvancedController@uploadAttachment');

    // ── Plan micro · Compras: recepción, aviso de costo y devoluciones ────────
    // Funciones 118 (foto al recibir), 127 (aviso de costo nuevo),
    // 123 (devolución a proveedor) y 124 (qué se puede devolver).
    //
    // El alta de la recepción sigue siendo POST /purchases/receipts
    // (PurchaseAdvancedController@receive). Estas rutas la COMPLETAN: la
    // factura y el responsable con los que la foto sirve de prueba, y el sello
    // de procedencia del lote (de qué orden y de qué proveedor vino) que sin
    // esto se perdía y dejaba a la función 124 sin saber a quién devolver.
    Route::get('/purchases/receipts/{id}/reception',   'Api\InventoryAdvancedController@receptionShow')->whereNumber('id');
    Route::put('/purchases/receipts/{id}/reception',   'Api\InventoryAdvancedController@receptionMeta')->whereNumber('id');
    Route::post('/purchases/lots/stamp-provenance',    'Api\InventoryAdvancedController@stampProvenance');

    Route::post('/purchases/cost-alerts',              'Api\InventoryAdvancedController@costAlerts');
    Route::get('/purchases/cost-alerts',               'Api\InventoryAdvancedController@costAlertsOpen');
    Route::post('/purchases/cost-alerts/decision',     'Api\InventoryAdvancedController@costAlertDecision');

    // OJO con el orden: /reasons antes que /{id}, o «reasons» se comería la ruta.
    Route::get('/purchases/returnable-lots',                   'Api\SupplierReturnController@returnableLots');
    Route::get('/purchases/supplier-returns/reasons',          'Api\SupplierReturnController@reasons');
    Route::get('/purchases/supplier-returns',                  'Api\SupplierReturnController@index');
    Route::post('/purchases/supplier-returns',                 'Api\SupplierReturnController@store');
    Route::get('/purchases/supplier-returns/{id}',             'Api\SupplierReturnController@show')->whereNumber('id');
    Route::post('/purchases/supplier-returns/{id}/status',     'Api\SupplierReturnController@updateStatus')->whereNumber('id');

    // ── DIGEMID / Cumplimiento ────────────────────────────────────────────────
    Route::get('/digemid-alerts',           'Api\DigemidAlertController@index');
    Route::post('/digemid-alerts',           'Api\DigemidAlertController@store');
    Route::get('/digemid-alerts/{id}/pdf',  'Api\DigemidAlertController@pdf');
    Route::post('/digemid-alerts/{id}/apply', 'Api\DigemidAlertController@apply');
    Route::post('/digemid-alerts/{id}/toggle', 'Api\DigemidAlertController@toggle');
    Route::post('/digemid-alerts/sync',         'Api\DigemidAlertController@sync');
    // Ingesta desde el navegador residencial del boticario (userscript): el
    // servidor no puede leer DIGEMID (baneo por ASN), así que el navegador baja
    // el HTML/PDF y estos endpoints solo parsean, guardan y bloquean.
    Route::post('/digemid-alerts/ingest/plan',  'Api\DigemidAlertController@ingestPlan');
    Route::post('/digemid-alerts/ingest',       'Api\DigemidAlertController@ingest');
    // Retiros del mercado / baja de registro sanitario (ConsultaRetiro.aspx)
    Route::get('/digemid-retiros',             'Api\DigemidAlertController@retiros');
    Route::post('/digemid-retiros/ingest',      'Api\DigemidAlertController@ingestRetiros');
    Route::get('/digemid-retiros/{id}/detail',    'Api\DigemidAlertController@retiroDetail');
    Route::post('/digemid-retiros/{id}/detail',    'Api\DigemidAlertController@ingestRetiroDetail');
    Route::post('/digemid-retiros/{id}/ai-advice', 'Api\DigemidAlertController@retiroAiAdvice');
    Route::get('/digemid-alerts/sync-status',  'Api\DigemidAlertController@syncStatus');
    Route::delete('/digemid-alerts/all',          'Api\DigemidAlertController@destroyAll')->middleware('role:admin');
    Route::post('/digemid-alerts/bulk-delete',   'Api\DigemidAlertController@bulkDestroy')->middleware('role:admin');
    Route::delete('/digemid-alerts/{id}',         'Api\DigemidAlertController@destroy');

    Route::get('/compliance/templates', 'Api\ComplianceFormatController@index');
    Route::get('/compliance/records',   'Api\ComplianceFormatController@records');
    Route::post('/compliance/records',   'Api\ComplianceFormatController@store');

    Route::get('/reports/financial-dashboard', 'Api\ExecutiveDashboardController@financialDashboard');
    Route::post('/reports/monthly-goal',       'Api\ExecutiveDashboardController@saveMonthlyGoal');
    Route::get('/reports/sales-by-year',       'Api\ExecutiveDashboardController@salesByYear');
    Route::get('/reports/stock-risk/export',   'Api\ExecutiveDashboardController@stockRiskExport');

    // ── Reportes ejecutivos desde PostgreSQL ─────────────────────────────────
    Route::get('/reports/summary',            'Api\ReportController@summary');
    Route::get('/reports/dashboard',          'Api\ReportController@dashboard');
    Route::get('/reports/morning-brief',      'Api\MorningReportController@brief');
    Route::post('/reports/morning-brief/send', 'Api\MorningReportController@sendEmail');
    Route::get('/reports/morning-brief/config',  'Api\MorningReportController@config');

    // ── Guías de Remisión Electrónicas (GRE, tipo 09) ────────────────────────
    Route::get('/guias/config',          'Api\GuiaRemisionController@config');
    Route::get('/guias',                 'Api\GuiaRemisionController@index');
    Route::get('/guias/comprobantes',    'Api\GuiaRemisionController@comprobantes');
    Route::get('/guias/comprobantes/{id}/items', 'Api\GuiaRemisionController@comprobanteItems')->where('id', '[0-9]+');
    Route::post('/guias',                'Api\GuiaRemisionController@store');
    Route::post('/guias/credenciales',   'Api\GuiaRemisionController@guardarCredenciales')->middleware('role:admin');
    Route::post('/guias/{id}/enviar',    'Api\GuiaRemisionController@enviar')->where('id', '[0-9]+');
    Route::get('/guias/{id}/estado',     'Api\GuiaRemisionController@estado')->where('id', '[0-9]+');
    Route::get('/guias/{id}/pdf',        'Api\GuiaRemisionController@pdf')->where('id', '[0-9]+');
    Route::get('/guias/{id}/xml',        'Api\GuiaRemisionController@xml')->where('id', '[0-9]+');
    Route::get('/guias/{id}/cdr',        'Api\GuiaRemisionController@cdr')->where('id', '[0-9]+');
    // ── Sucursales (multi-sucursal) ───────────────────────────────────────
    Route::get('/branches',                  'Api\BranchController@index');
    Route::post('/branches',                 'Api\BranchController@store')->middleware('role:admin');
    Route::put('/branches/{id}',             'Api\BranchController@update')->middleware('role:admin')->where('id', '[0-9]+');
    Route::delete('/branches/{id}',          'Api\BranchController@destroy')->middleware('role:admin')->where('id', '[0-9]+');
    Route::get('/branches/{id}/dashboard',   'Api\BranchController@dashboard')->where('id', '[0-9]+');
    // Stock disponible EN esa sucursal (pivote product_stock). Alimenta el
    // autocompletado del formulario de traspasos.
    Route::get('/branches/{id}/stock',       'Api\BranchController@stock')->where('id', '[0-9]+');
    // Traspasos entre sucursales + GRE
    Route::post('/branches/transfer',        'Api\BranchTransferController@store');
    Route::get('/branches/transfers',        'Api\BranchTransferController@index');
    Route::get('/branches/{id}/guias',       'Api\BranchTransferController@guias')->where('id', '[0-9]+');
    Route::get('/branches/guias/pending',    'Api\BranchTransferController@guiasPendientes');

    Route::put('/reports/morning-brief/config',  'Api\MorningReportController@saveConfig')->middleware('role:admin');
    Route::get('/reports/morning-brief/history', 'Api\MorningReportController@historial');

    // ── Analista autónomo (pantalla «Analista», CONTRATO.md §11.5) ───────────
    // Proxy firmado a pjg_analista (/v1/*). La empresa la pone el controlador
    // desde app('tenant'), nunca el navegador; el cajero no entra
    // (Roles::requiereNegocio). Revertir el aprendizaje es solo del admin: la
    // ruta exacta va ANTES del comodín y con role:admin, y el controlador lo
    // vuelve a comprobar. Clase en el mismo commit (DEPLOY.md §6.1).
    Route::post('/analista/aprendizaje/revertir', 'Api\AnalistaProxyController@reenviar')
        ->defaults('resto', 'aprendizaje/revertir')->middleware('role:admin');
    Route::match(['GET', 'POST'], '/analista/{resto}', 'Api\AnalistaProxyController@reenviar')
        ->where('resto', '[A-Za-z0-9_\-]+(?:/[A-Za-z0-9_\-]+)*');
    // Enlaces públicos del chat (CONTRATO.md §11.6): solo el admin los crea,
    // los lista y los revoca. Van a Laravel directo, sin pasar por el analista.
    // Clase en el mismo commit (DEPLOY.md §6.1).
    Route::get('/analista-enlaces', 'Api\AnalistaEnlaceController@index')->middleware('role:admin');
    Route::post('/analista-enlaces', 'Api\AnalistaEnlaceController@store')->middleware('role:admin');
    Route::post('/analista-enlaces/{id}/revocar', 'Api\AnalistaEnlaceController@revocar')
        ->whereNumber('id')->middleware('role:admin');
    Route::get('/promos/expiring/candidates', 'Api\PromoExpiringController@candidates');
    Route::post('/promos/expiring/campaign',  'Api\PromoExpiringController@createCampaign');
    // ── Estadistica de la migracion PHP <-> Go ────────────────────────────────
    // Las dos van con su clase (Api\MotorReportController), que es la regla de
    // DEPLOY.md §6.1: una ruta sin su controlador es un 500 en produccion.
    //
    // NO entran en la lista blanca del interruptor, asi que las contesta siempre
    // el PHP. Es deliberado, por lo mismo que /api/health y /api/motor/global: la
    // pantalla desde la que se decide apagar el motor nuevo no puede depender del
    // motor nuevo. Y `ventas` lee `sales`, que es la misma base para los dos.
    Route::get('/reports/motor/ventas',      'Api\MotorReportController@ventas');
    Route::get('/reports/motor/peticiones',  'Api\MotorReportController@peticiones');

    Route::get('/reports/bestsellers',        'Api\ReportController@bestsellers');
    Route::get('/reports/bestsellers/export',  'Api\ReportController@bestsellersExport');
    Route::get('/reports/sales',              'Api\ReportController@sales');
    Route::get('/reports/sales/export',       'Api\ReportController@salesExport')->middleware('puede:sales:export');
    Route::get('/reports/sales-items',        'Api\ReportController@salesItems');
    Route::get('/reports/sales-items/export', 'Api\ReportController@salesItemsExport');
    Route::get('/reports/sales/{id}',         'Api\ReportController@saleDocument');
    Route::get('/reports/purchases',          'Api\ReportController@purchases');
    Route::get('/reports/purchases/export',   'Api\ReportController@purchasesExport');
    Route::get('/reports/purchases/{id}',      'Api\ReportController@purchaseDocument');
    Route::get('/reports/expiring-products',   'Api\ReportController@expiringProducts');
    Route::get('/reports/expiring-products/export', 'Api\ReportController@expiringProductsExport');
    Route::get('/reports/products-lots/export',     'Api\ReportController@productsLotsExport');
    Route::get('/reports/export',             'Api\ReportController@export');


    // ── Ticketera / Impresión ESC/POS (v63) ──────────────────────────────────
    Route::get('/printer/config',  'Api\PrinterConfigController@show');
    Route::put('/printer/config',  'Api\PrinterConfigController@update')->middleware('role:admin');
    Route::post('/printer/log',     'Api\PrinterConfigController@logPrint');
    Route::get('/printer/logs',    'Api\PrinterConfigController@logs');
    Route::get('/printer/test',    'Api\PrinterConfigController@test');

    // ── Motor semántico ───────────────────────────────────────────────────────
    Route::match(['get', 'post'], '/semantic-dispatcher/search', 'Api\SemanticSearchController');
    Route::get('/semantic-dispatcher/stats', function (SemanticDispatcher $dispatcher) {
        return response()->json($dispatcher->stats());
    });

    // ── NLP diagnóstico con DuckDB + CSV seguro ─────────────────────────────
    Route::post('/diagnostics/nlp', 'Api\DiagnosticNlpController@analyze');
    Route::get('/diagnostics/nlp/stats', 'Api\DiagnosticNlpController@stats');
});


/*
|--------------------------------------------------------------------------
| SUNAT / Greenter access verification hotfix
|--------------------------------------------------------------------------
| Verifica runtime local sin exponer claves SOL ni contraseña de certificado.
*/
// ── SUNAT · comprobación de entorno ──────────────────────────────────────────
//
// Hasta el 13-09-2026 estas rutas eran PÚBLICAS y devolvían, sin login, el
// token maestro (`hash_hmac(SUNAT_MASTER_KEY, APP_KEY)`) que es lo único que
// pide `DocumentSeriesController::requireMasterAccess`, además del RUC, la
// razón social y qué secretos están configurados. La «clave maestra» no
// protegía nada: se regalaba a quien la pidiera.
//
// Ahora viven dentro de oauth+tenant+role:admin. El desbloqueo de la pantalla
// de ajustes sigue funcionando igual para un administrador con sesión.
Route::middleware(['oauth', 'tenant', 'role:admin'])->group(function () {
    Route::match(['GET', 'POST'], '/sunat/access/verify', function () {
        $issues = [];

        $soapOk = class_exists(\SoapClient::class);
        $greenterOk = class_exists(\Greenter\See::class);

        if (!$soapOk) {
            $issues[] = 'PHP ext-soap no está instalado: falta SoapClient.';
        }

        if (!$greenterOk) {
            $issues[] = 'Greenter no está instalado o Composer autoload no lo encuentra.';
        }

        $envRuc = preg_replace('/\D+/', '', (string) (
            env('SUNAT_RUC')
            ?: env('SUNAT_SOL_RUC')
            ?: env('SUNAT_COMPANY_RUC')
            ?: ''
        ));

        $mode = (string) (
            env('SUNAT_MODE')
            ?: env('GREENTER_MODE')
            ?: 'production'
        );

        $company = null;
        $dbRuc = null;

        try {
            $tenant = app()->has('tenant') ? app('tenant') : null;
            $company = $tenant ?: (\Illuminate\Support\Facades\Schema::hasTable('companies')
                ? \Illuminate\Support\Facades\DB::table('companies')->orderBy('id')->first()
                : null);

            if ($company) {
                foreach (['ruc', 'sunat_ruc', 'company_ruc'] as $field) {
                    if (isset($company->{$field}) && $company->{$field}) {
                        $dbRuc = preg_replace('/\D+/', '', (string) $company->{$field});
                        break;
                    }
                }
            }
        } catch (\Throwable $e) {
            $issues[] = 'No se pudo leer tabla companies: ' . $e->getMessage();
        }

        if (!$envRuc && !$dbRuc) {
            $issues[] = 'No hay RUC SUNAT configurado en .env ni en companies.';
        }

        if ($envRuc && $dbRuc && $envRuc !== $dbRuc) {
            $issues[] = "RUC .env ($envRuc) no coincide con RUC BD ($dbRuc).";
        }

        $certCandidates = array_filter([
            $company->sunat_cert_path ?? null,
            $company->id ?? null ? storage_path("app/sunat/certs/{$company->id}/certificado.pfx") : null,
            env('SUNAT_CERT_PATH'),
            env('GREENTER_CERT_PATH'),
            env('SUNAT_PFX_PATH'),
        ]);

        $certFound = null;

        foreach ($certCandidates as $candidate) {
            $path = str_starts_with($candidate, '/')
                ? $candidate
                : base_path($candidate);

            if (is_file($path)) {
                $certFound = $path;
                break;
            }
        }

        if (!$certFound) {
            $issues[] = 'No se encontró archivo PFX del certificado SUNAT.';
        }

        $solUserPresent = (bool) (
            env('SUNAT_SOL_USER')
            ?: env('SUNAT_USUARIO_SOL')
            ?: env('SUNAT_USER')
            ?: env('GREENTER_SOL_USER')
        );

        $solPassPresent = (bool) (
            env('SUNAT_SOL_PASS')
            ?: env('SUNAT_CLAVE_SOL')
            ?: env('SUNAT_PASSWORD')
            ?: env('GREENTER_SOL_PASS')
        );

        if (!$solUserPresent) {
            $issues[] = 'Falta usuario SOL.';
        }

        if (!$solPassPresent) {
            $issues[] = 'Falta clave SOL.';
        }

        $certPassPresent = (bool) (
            env('SUNAT_CERT_PASSWORD')
            ?: env('GREENTER_CERT_PASSWORD')
            ?: env('SUNAT_PFX_PASSWORD')
        );

        if (!$certPassPresent) {
            $issues[] = 'Falta contraseña del certificado PFX.';
        }

        return response()->json([
            'ok' => count($issues) === 0,
            'status' => count($issues) === 0 ? 'ready' : 'incomplete',
            'message' => count($issues) === 0
                ? 'SUNAT/Greenter está configurado para intentar envío.'
                : 'Hay configuración pendiente para SUNAT/Greenter.',
            'runtime' => [
                'soap' => $soapOk ? 'SOAP_OK' : 'SOAP_NO',
                'greenter' => $greenterOk ? 'GREENTER_OK' : 'GREENTER_NO',
            ],
            'sunat' => [
                'mode' => $mode,
                'env_ruc' => $envRuc,
                'db_ruc' => $dbRuc,
                'company_name' => $company->razon_social
                    ?? $company->legal_name
                    ?? $company->nombre_comercial
                    ?? $company->commercial_name
                    ?? null,
                'cert_found' => (bool) $certFound,
                'cert_file' => $certFound ? basename($certFound) : null,
                'sol_user_present' => $solUserPresent,
                'sol_pass_present' => $solPassPresent,
                'cert_pass_present' => $certPassPresent,
            ],
            'issues' => $issues,
            'source' => 'sunat_access_verify_hotfix',
            // DocumentSeriesController::requireMasterAccess() valida un token HMAC
            // derivado de SUNAT_MASTER_KEY antes de escribir series documentarias;
            // se emite aquí para que el flujo "unlock SUNAT" del frontend siga
            // funcionando contra ese check.
            'token' => (function () {
                $expectedKey = trim((string) env('SUNAT_MASTER_KEY', ''));
                return $expectedKey !== ''
                    ? hash_hmac('sha256', $expectedKey, (string) config('app.key', 'eule-sunat'))
                    : null;
            })(),
        ]);
    });


    Route::match(['GET', 'POST'], '/sunat/access/unlock', function (\Illuminate\Http\Request $request) {
        $required = filter_var(env('SUNAT_REQUIRE_MASTER_KEY', false), FILTER_VALIDATE_BOOLEAN);

        $master = (string) (
            env('SUNAT_MASTER_KEY')
            ?: env('SUNAT_ACCESS_KEY')
            ?: env('SUPERADMIN_KEY')
        );

        $given = (string) (
            $request->input('key')
            ?: $request->input('master_key')
            ?: $request->header('X-Sunat-Master-Key')
            ?: ''
        );

        if ($required && !hash_equals($master, $given)) {
            return response()->json([
                'ok' => false,
                'status' => 'restricted',
                'message' => 'Acceso SUNAT restringido. Ingresa la clave maestra.',
            ], 403);
        }

        return response()->json([
            'ok' => true,
            'status' => 'unlocked',
            'message' => 'Acceso SUNAT habilitado.',
            'mode' => env('SUNAT_MODE', 'production'),
            'ruc' => env('SUNAT_RUC') ?: env('SUNAT_COMPANY_RUC'),
        ]);
    });
});

// SUNAT series por compañía — oauth+tenant, y las escrituras solo admin
// (auditoría 13-09-2026 · A-01: antes bastaba un token maestro público).
Route::middleware(['oauth', 'tenant', 'role:admin'])->group(function () {
    Route::get('/sunat/series', 'Api\SunatSeriesController@index');
    Route::post('/sunat/series', 'Api\SunatSeriesController@store');
    Route::put('/sunat/series/{id}', 'Api\SunatSeriesController@update');
    Route::patch('/sunat/series/{id}', 'Api\SunatSeriesController@update');
    Route::delete('/sunat/series/{id}', 'Api\SunatSeriesController@destroy');

    // Alias por si el frontend usa otro nombre.
    Route::get('/sunat/document-series', 'Api\SunatSeriesController@index');
    Route::post('/sunat/document-series', 'Api\SunatSeriesController@store');
    Route::put('/sunat/document-series/{id}', 'Api\SunatSeriesController@update');
    Route::patch('/sunat/document-series/{id}', 'Api\SunatSeriesController@update');
    Route::delete('/sunat/document-series/{id}', 'Api\SunatSeriesController@destroy');
});

// Debug endpoints — datos de TODAS las companies: solo SuperAdmin.
// (Antes con solo 'oauth' cualquier usuario autenticado veía RUC/razón
// social de todas las empresas.)
Route::middleware(['superadmin.key'])->group(function () {
    Route::get('/debug/company/{id}', 'Api\DebugController@getCompanyFromDb');
    Route::get('/debug/companies', 'Api\DebugController@listAllCompanies');
});

// Receipts endpoints - Reportes de recetas
// FIX multi-tenant: receipts exigen oauth+tenant (antes: top-level sin auth
// y fallback a company 1 — mezclaba recetas entre companies).
Route::middleware(['oauth', 'tenant'])->group(function () {
    Route::get('/receipts/list', 'Api\ReceiptsController@listReceipts');
    Route::get('/receipts/export', 'Api\ReceiptsController@export');
    // El archivo de la receta se sirve vía backend: MinIO no es alcanzable
    // desde el navegador (Storage::url da https://minio:9000/... interno).
    Route::get('/receipts/{id}/file', 'Api\ReceiptsController@fileDownload');
    Route::post('/receipts', 'Api\ReceiptsController@store');
});

// RAG endpoints - Retrieval Augmented Generation con Gemini
// FIX multi-tenant: RAG exige oauth+tenant (antes sin auth, caía a company 1).
Route::middleware(['oauth', 'tenant'])->group(function () {
    Route::post('/rag/consult', 'Api\RAGController@consult');
    Route::get('/rag/medicines', 'Api\RAGController@searchMedicines');
    Route::post('/rag/send-to-pos', 'Api\RAGController@sendToPos');
});

// Eule chatbot IA — consultas de negocio (ventas, stock, recetas, alertas)
Route::middleware(['oauth', 'tenant'])->group(function () {
    Route::post('/eule/ask', 'Api\EuleController@ask');
});

// ── Vertical MARKET: agente (recargas/retiros con comisión), fiado y mermas ──
Route::middleware(['oauth', 'tenant'])->group(function () {
    Route::get('/agent/services', 'Api\AgentServiceController@services');
    Route::post('/agent/services', 'Api\AgentServiceController@saveService');
    Route::post('/agent/transactions', 'Api\AgentServiceController@transact');
    Route::get('/agent/transactions', 'Api\AgentServiceController@transactions');
    Route::get('/agent/transactions/export', 'Api\AgentServiceController@transactionsExport');

    Route::get('/receivables', 'Api\ReceivablesController@index');
    Route::get('/receivables/summary', 'Api\ReceivablesController@summary');
    Route::get('/receivables/tendencia', 'Api\ReceivablesController@tendencia');
    Route::get('/receivables/tendencia/lectura', 'Api\ReceivablesController@tendenciaLectura');
    Route::post('/receivables/{id}/payments', 'Api\ReceivablesController@pay');
    // Ventas al crédito: listado filtrable por estado + cobrar emitiendo comprobante.
    Route::get('/receivables/creditos', 'Api\ReceivablesController@creditos');
    Route::get('/receivables/{id}/detalle', 'Api\ReceivablesController@detalle');
    Route::post('/receivables/{id}/cobrar', 'Api\ReceivablesController@cobrar');
    // Reporte financiero unificado por cliente (deuda + antigüedad + ventas + cobros)
    Route::get('/receivables/cliente/{id}/reporte-360', 'Api\ReceivablesController@reporte360');
    // Excel con la técnica homologada del sistema (HTML como vnd.ms-excel).
    Route::get('/receivables/cliente/{id}/export', 'Api\ReceivablesController@exportCliente');
    // Recordatorio de cobro: correo se envía acá; WhatsApp devuelve el texto.
    Route::get('/receivables/recordatorio-alertas', 'Api\ReceivablesController@recordatorioAlertas');
    Route::post('/receivables/cliente/{id}/recordatorio', 'Api\ReceivablesController@recordatorio');
    // Compromiso de pago del cliente sobre un documento.
    Route::put('/receivables/{id}/compromiso', 'Api\ReceivablesController@compromiso');
    // Reparto propuesto de un abono general: vencimiento primero, antigüedad de desempate.
    Route::get('/receivables/cliente/{id}/reparto', 'Api\ReceivablesController@reparto');
    // Abono repartido entre varios documentos, en una sola transacción.
    Route::post('/receivables/cliente/{id}/abono-multiple', 'Api\ReceivablesController@abonoMultiple');

    // ── Gastos fijos y variables contra presupuesto ──────────────────────
    // ── INNOMAX — mantenimiento de sistemas de seguridad ──────────────
    // Van DENTRO del grupo autenticado: los tickets llevan la dirección de
    // una sede y el teléfono de quien reportó, así que no son públicos. La
    // empresa la resuelve el tenant, nunca un parámetro.
    Route::get('/innomax/resumen',              'Api\InnomaxController@resumen');
    Route::get('/innomax/tickets',              'Api\InnomaxController@tickets');
    Route::get('/innomax/tickets/{numero}',     'Api\InnomaxController@verTicket');
    Route::post('/innomax/tickets/{id}/estado', 'Api\InnomaxController@cambiarEstado');
    // Venta por WhatsApp (boticas): módulo de validación de pagos Yape.
    Route::get('/botica/wa-pedidos',                'Api\WaPedidoController@index');
    Route::match(['get', 'post'], '/botica/wa-pedidos/config', 'Api\WaPedidoController@config');
    Route::get('/botica/wa-pedidos/{id}',           'Api\WaPedidoController@show');
    Route::post('/botica/wa-pedidos/{id}/validar',  'Api\WaPedidoController@validar')->middleware('puede:wa:validar');
    Route::post('/botica/wa-pedidos/{id}/items',    'Api\WaPedidoController@items')->middleware('puede:wa:validar');
    // Tienda → WhatsApp (Import King): estado del canal, prospectos por etapa y
    // conversaciones que se toman. El QR lo sirve /avisos/vinculacion.
    Route::prefix('botica/whatsapp')->middleware('role:admin')->group(function () {
        Route::get('/estado',                                'Api\WhatsAppVentasController@estado');
        Route::put('/ajustes',                               'Api\WhatsAppVentasController@ajustes');
        Route::get('/prospectos',                            'Api\WhatsAppVentasController@prospectos');
        Route::get('/prospectos/{numero}',                   'Api\WhatsAppVentasController@detalle')->where('numero', '[0-9]+');
        Route::put('/prospectos/{numero}/etapa',             'Api\WhatsAppVentasController@etapa')->where('numero', '[0-9]+');
        // Memoria del bot por cliente: ver lo que recuerda, editar las notas del vendedor y olvidar al cliente.
        Route::get('/prospectos/{numero}/memoria',           'Api\WhatsAppVentasController@memoria')->where('numero', '[0-9]+');
        Route::put('/prospectos/{numero}/memoria',           'Api\WhatsAppVentasController@memoriaNotas')->where('numero', '[0-9]+');
        Route::delete('/prospectos/{numero}/memoria',        'Api\WhatsAppVentasController@memoriaOlvidar')->where('numero', '[0-9]+');
        Route::post('/prospectos/{numero}/tomar',            'Api\WhatsAppVentasController@tomar')->where('numero', '[0-9]+');
        Route::post('/prospectos/{numero}/devolver',         'Api\WhatsAppVentasController@devolver')->where('numero', '[0-9]+');
        Route::post('/prospectos/{numero}/responder',        'Api\WhatsAppVentasController@responder')->where('numero', '[0-9]+');
        Route::get('/adjunto/{id}',                          'Api\WhatsAppVentasController@adjunto')->where('id', '[0-9]+');
        Route::get('/trazas',                                'Api\WhatsAppVentasController@trazas');
        // Bot de ventas: configuración y simulador (el simulador no envía nada).
        Route::get('/bot',                                   'Api\WhatsAppVentasController@bot');
        Route::put('/bot',                                   'Api\WhatsAppVentasController@botGuardar');
        Route::post('/bot/simular',                          'Api\WhatsAppVentasController@botSimular');
        Route::prefix('/bot/conocimiento')->group(function () {
            Route::post('/huecos/{id}/responder', 'Api\\WhatsAppConocimientoController@responderHueco');
            Route::get('', 'Api\\WhatsAppConocimientoController@lista');
            Route::post('/preguntas', 'Api\\WhatsAppConocimientoController@pregunta');
            Route::put('/preguntas/{id}', 'Api\\WhatsAppConocimientoController@pregunta');
            Route::delete('/preguntas/{id}', 'Api\\WhatsAppConocimientoController@borrarPregunta');
            Route::post('/importar', 'Api\\WhatsAppConocimientoController@importar');
            Route::post('/aprobar', 'Api\\WhatsAppConocimientoController@aprobar');
            Route::post('/adjunto', 'Api\\WhatsAppConocimientoController@adjunto');
            Route::post('/documentos', 'Api\\WhatsAppConocimientoController@subir');
            Route::get('/documentos/{id}', 'Api\\WhatsAppConocimientoController@documento');
            Route::put('/documentos/{id}', 'Api\\WhatsAppConocimientoController@editarDocumento');
            Route::delete('/documentos/{id}', 'Api\\WhatsAppConocimientoController@borrarDocumento');
            Route::post('/documentos/{id}/reprocesar', 'Api\\WhatsAppConocimientoController@reprocesar');
            Route::post('/documentos/{id}/sugerir', 'Api\\WhatsAppConocimientoController@sugerir');
            Route::post('/flujos', 'Api\\WhatsAppConocimientoController@flujo');
            Route::get('/flujos/{clave}', 'Api\\WhatsAppConocimientoController@verFlujo');
            Route::put('/flujos/{clave}', 'Api\\WhatsAppConocimientoController@flujo');
            Route::post('/flujos/{clave}/publicar', 'Api\\WhatsAppConocimientoController@publicar');
            Route::put('/flujos/{clave}/activo', 'Api\\WhatsAppConocimientoController@activarFlujo');
            Route::delete('/flujos/{clave}', 'Api\\WhatsAppConocimientoController@borrarFlujo');
            Route::post('/flujos/{clave}/probar', 'Api\\WhatsAppConocimientoController@probarFlujo');
            Route::put('/menu', 'Api\\WhatsAppConocimientoController@menu');
        });
        // Modo menú (Bot\MenuFijo, 27-10): el bot solo responde a los números del menú que diseña el dueño. «probar» no envía nada.
        Route::get('/bot/menu-fijo',                         'Api\WhatsAppMenuFijoController@ver');
        Route::put('/bot/menu-fijo',                         'Api\WhatsAppMenuFijoController@guardar');
        Route::post('/bot/menu-fijo/probar',                 'Api\WhatsAppMenuFijoController@probar');
        // Guiones del bot (Bot\Guion): conversaciones armadas por el dueño con texto, fotos y videos. «evidencia» = opción 6 del menú.
        // Nada envía: «probar» devuelve lo que saldría. Despliegue: el controlador WhatsAppGuionesController va en el mismo lote.
        Route::get('/bot/guiones',                           'Api\WhatsAppGuionesController@lista');
        Route::get('/bot/guiones/{clave}',                   'Api\WhatsAppGuionesController@ver')->where('clave', '[a-z][a-z0-9_]+');
        Route::put('/bot/guiones/{clave}',                   'Api\WhatsAppGuionesController@guardar')->where('clave', '[a-z][a-z0-9_]+');
        Route::put('/bot/guiones/{clave}/activo',            'Api\WhatsAppGuionesController@activar')->where('clave', '[a-z][a-z0-9_]+');
        Route::post('/bot/guiones/{clave}/fotos',            'Api\WhatsAppGuionesController@subir')->where('clave', '[a-z][a-z0-9_]+');
        Route::delete('/bot/guiones/{clave}/fotos',          'Api\WhatsAppGuionesController@borrar')->where('clave', '[a-z][a-z0-9_]+');
        Route::get('/bot/guiones/{clave}/fotos/{archivo}',   'Api\WhatsAppGuionesController@archivo')->where('clave', '[a-z][a-z0-9_]+')->where('archivo', '[A-Za-z0-9_.\-]+');
        Route::post('/bot/guiones/{clave}/probar',           'Api\WhatsAppGuionesController@probar')->where('clave', '[a-z][a-z0-9_]+');
        // Aprendizaje del bot (Bot\Aprendizaje): lo que no entendió, analizado con Gemini, para que el dueño apruebe qué se aprende.
        // Nada envía un mensaje. Despliegue: el controlador WhatsAppAprendizajeController va en el mismo lote que esta ruta (y la migración 2026_10_21_000100).
        Route::get('/bot/aprendizaje',                       'Api\WhatsAppAprendizajeController@lista');
        Route::post('/bot/aprendizaje/analizar',             'Api\WhatsAppAprendizajeController@analizar');
        Route::get('/bot/aprendizaje/exportar',              'Api\WhatsAppAprendizajeController@exportar');
        Route::put('/bot/aprendizaje/{id}',                  'Api\WhatsAppAprendizajeController@actualizar')->where('id', '[0-9]+');
        Route::post('/bot/aprendizaje/{id}/probar',          'Api\WhatsAppAprendizajeController@probar')->where('id', '[0-9]+');
    });
    Route::delete('/botica/wa-pedidos/{id}',        'Api\WaPedidoController@eliminar')->middleware('puede:wa:validar');
    Route::post('/botica/wa-pedidos/{id}/anular',   'Api\WaPedidoController@anular')->middleware('puede:wa:rechazar');
    Route::post('/botica/wa-pedidos/{id}/archivar', 'Api\WaPedidoController@archivar')->middleware('puede:wa:validar');
    Route::post('/botica/wa-pedidos/{id}/cobrar',   'Api\WaPedidoController@cobrar')->middleware('puede:wa:cobrar');
    Route::post('/botica/wa-pedidos/{id}/despachar', 'Api\WaPedidoController@despachar')->middleware('puede:wa:despachar');
    Route::get('/botica/wa-pedidos/{id}/tracking',   'Api\WaPedidoController@tracking');
    Route::post('/botica/wa-pedidos/{id}/entregado', 'Api\WaPedidoController@entregado');
    // Deshacer la entrega (se marcó por error): vuelve a «pagado». Método en el mismo commit.
    Route::post('/botica/wa-pedidos/{id}/no-entregado', 'Api\WaPedidoController@noEntregado');
    Route::post('/botica/wa-pedidos/{id}/avisar-eta', 'Api\WaPedidoController@avisarEta');
    Route::get('/botica/repartidores',              'Api\WaPedidoController@repartidores');
    Route::post('/botica/repartidores',             'Api\WaPedidoController@repartidorGuardar')->middleware('puede:wa:repartidores');
    Route::post('/botica/repartidores/{id}/baja',   'Api\WaPedidoController@repartidorBaja')->middleware('puede:wa:repartidores');
    // Campañas de marca (app «campanas» del Hub): cada orden pertenece a una
    // campaña; aquí se crean, se cierran, se resumen y se asignan en masa.
    // Las escrituras llevan el mismo permiso que validar una orden.
    Route::get('/botica/campanas',                   'Api\CampanaController@index');
    Route::get('/botica/campanas/resumen',           'Api\CampanaController@resumen');
    Route::post('/botica/campanas/asignar',          'Api\CampanaController@asignar')->middleware('puede:wa:validar');
    Route::post('/botica/campanas',                  'Api\CampanaController@store')->middleware('puede:wa:validar');
    Route::get('/botica/campanas/{id}/resumen',      'Api\CampanaController@resumenDe')->where('id', '[0-9]+');
    Route::put('/botica/campanas/{id}',              'Api\CampanaController@update')->where('id', '[0-9]+')->middleware('puede:wa:validar');
    Route::post('/botica/campanas/{id}/cerrar',      'Api\CampanaController@cerrar')->where('id', '[0-9]+')->middleware('puede:wa:validar');
    Route::post('/botica/campanas/{id}/reabrir',     'Api\CampanaController@reabrir')->where('id', '[0-9]+')->middleware('puede:wa:validar');
    Route::post('/botica/campanas/{id}/actual',      'Api\CampanaController@actual')->where('id', '[0-9]+')->middleware('puede:wa:validar');
    Route::delete('/botica/campanas/{id}',           'Api\CampanaController@destroy')->where('id', '[0-9]+')->middleware('puede:wa:validar');
    Route::post('/botica/wa-pedidos/{id}/campana',   'Api\CampanaController@deOrden')->where('id', '[0-9]+')->middleware('puede:wa:validar');
    // Pedidos por cliente: las órdenes del mismo cliente unidas en un solo pedido
    // (solo lectura; el reparto del stock lo calcula la pantalla).
    Route::get('/botica/pedidos-por-cliente',        'Api\PedidosClienteController@index');
    Route::post('/botica/pedidos-por-cliente/faltante', 'Api\PedidosClienteController@faltante')->middleware('puede:wa:validar');
    Route::post('/botica/pedidos-por-cliente/stock',    'Api\PedidosClienteController@stock')->middleware('puede:wa:validar');

    // Agenda de servicios (citas con recordatorio por WhatsApp).
    Route::get('/botica/agenda',                    'Api\AgendaCitaController@index');
    Route::get('/botica/agenda/servicios',          'Api\AgendaCitaController@servicios');
    // Horas ya tomadas por un doctor un día (aviso previo del formulario) y
    // reporte administrativo de citas con compras del paciente.
    Route::get('/botica/agenda/ocupadas',           'Api\AgendaCitaController@ocupadas');
    Route::get('/botica/agenda/reporte',            'Api\AgendaCitaController@reporte');
    // Crear/editar y reprogramar exigen la acción agenda:citas (antes solo la
    // pedía la pantalla; el backend aceptaba a cualquiera).
    Route::post('/botica/agenda',                   'Api\AgendaCitaController@guardar')->middleware('puede:agenda:citas');
    Route::post('/botica/agenda/{id}/estado',       'Api\AgendaCitaController@estado');
    Route::post('/botica/agenda/{id}/reprogramar',  'Api\AgendaCitaController@reprogramar')->middleware('puede:agenda:citas');
    Route::post('/botica/agenda/{id}/recordar',     'Api\AgendaCitaController@recordar');
    Route::post('/botica/agenda/{id}/eliminar',     'Api\AgendaCitaController@eliminar')->middleware('puede:agenda:eliminar');

    // Vitrina Web Express y Encarte Digital (apps del hub, config en settings).
    // ── Lavandería por lotes (app del hub 'lavanderia') ──────────────────
    Route::match(['get', 'post'], '/botica/lav/servicios', 'Api\LavanderiaController@servicios');
    Route::get('/botica/lav/lotes',                'Api\LavanderiaController@lotes');
    Route::post('/botica/lav/lotes',               'Api\LavanderiaController@crearLote');
    Route::get('/botica/lav/lotes/{id}',           'Api\LavanderiaController@lote')->whereNumber('id');
    Route::post('/botica/lav/lotes/{id}/estado',   'Api\LavanderiaController@estadoLote')->whereNumber('id');
    Route::post('/botica/lav/lotes/{id}/avisar',   'Api\LavanderiaController@avisarLote')->whereNumber('id');
    Route::get('/botica/lav/lotes/{id}/etiquetas', 'Api\LavanderiaController@etiquetas')->whereNumber('id');
    Route::post('/botica/lav/prendas/{id}/estado', 'Api\LavanderiaController@estadoPrenda')->whereNumber('id');
    Route::post('/botica/lav/scan',                'Api\LavanderiaController@scan');
    Route::get('/botica/lav/hoy',                  'Api\LavanderiaController@hoy');
    Route::get('/botica/lav/frecuentes',           'Api\LavanderiaController@frecuentes');
    Route::get('/botica/lav/reconocer',            'Api\LavanderiaController@reconocer');
    Route::post('/botica/lav/lotes/{id}/pagar',    'Api\LavanderiaController@pagar')->whereNumber('id');

    // ── Historia Clínica / consultorio (app del hub 'historia-clinica') ──
    Route::get('/hc/estado',                    'Api\HistoriaClinicaController@estado');
    Route::post('/hc/perfil',                   'Api\HistoriaClinicaController@guardarPerfil');
    Route::get('/hc/doctores',                  'Api\HistoriaClinicaController@doctores');
    Route::get('/hc/mi-dia',                    'Api\HistoriaClinicaController@miDia');
    Route::post('/hc/citas/{id}/doctor',           'Api\HistoriaClinicaController@asignarDoctor');
    Route::get('/hc/historia/{customerId}',     'Api\HistoriaClinicaController@historia')->whereNumber('customerId');
    Route::post('/hc/historia/{customerId}',    'Api\HistoriaClinicaController@guardarHistoria')->whereNumber('customerId');
    Route::get('/hc/consultas',                   'Api\HistoriaClinicaController@listarConsultas');
    Route::get('/hc/consultas/{id}',              'Api\HistoriaClinicaController@consulta')->whereNumber('id');
    Route::post('/hc/consultas/iniciar',        'Api\HistoriaClinicaController@iniciarConsulta');
    Route::post('/hc/consultas/{id}',           'Api\HistoriaClinicaController@guardarConsulta')->whereNumber('id');
    Route::post('/hc/consultas/{id}/control',   'Api\HistoriaClinicaController@programarControl')->whereNumber('id');
    Route::get('/hc/productos',                 'Api\HistoriaClinicaController@productos');
    Route::post('/hc/recetas',                  'Api\HistoriaClinicaController@emitirReceta');
    Route::get('/hc/recetas',                   'Api\HistoriaClinicaController@recetas');
    Route::get('/hc/recetas/{id}',              'Api\HistoriaClinicaController@receta')->whereNumber('id');
    Route::get('/hc/recetas/{id}/para-pos',     'Api\HistoriaClinicaController@paraPos')->whereNumber('id');
    Route::post('/hc/recetas/{id}/anular',      'Api\HistoriaClinicaController@anularReceta')->whereNumber('id');
    Route::post('/hc/tareas',                   'Api\HistoriaClinicaController@crearTarea');
    Route::post('/hc/tareas/{id}/estado',       'Api\HistoriaClinicaController@estadoTarea')->whereNumber('id');
    Route::post('/hc/adjuntos',                 'Api\HistoriaClinicaController@subirAdjunto');
    Route::get('/hc/adjuntos/{id}/descargar',   'Api\HistoriaClinicaController@descargarAdjunto')->whereNumber('id');
    Route::get('/hc/reporte',                   'Api\HistoriaClinicaController@reporte');
    Route::post('/hc/recetas/{id}/avisar',      'Api\HistoriaClinicaController@avisarReceta')->whereNumber('id');
    Route::post('/hc/historia/{customerId}/recordar-tareas', 'Api\HistoriaClinicaController@recordarTareas')->whereNumber('customerId');


    Route::match(['get', 'post'], '/botica/vitrina/config', 'Api\VitrinaController@config');
    // Categorías de la tienda web (perfumería: una por marca). Clase en el mismo commit.
    Route::get('/botica/tienda/categorias', 'Api\TiendaController@categorias');
    Route::post('/botica/tienda/categorias/{id}/productos', 'Api\TiendaController@categoriaProductos')->whereNumber('id');
    Route::get('/botica/vitrina/buscar-productos',  'Api\VitrinaController@buscarProductos');
    Route::match(['get', 'post'], '/botica/encarte', 'Api\EncarteController@config');
    Route::post('/botica/encarte/redactar',         'Api\EncarteController@redactar');
    Route::post('/botica/encarte/imagen',           'Api\EncarteController@imagen');
    Route::post('/botica/encarte/enviar',           'Api\EncarteController@enviar');

    Route::get('/innomax/clientes',             'Api\InnomaxController@clientes');
    Route::get('/innomax/clientes/{id}/detalle', 'Api\InnomaxController@clienteDetalle');
    Route::get('/innomax/sedes',                'Api\InnomaxController@sedes');
    Route::get('/innomax/sistemas',             'Api\InnomaxController@sistemas');
    Route::get('/innomax/equipos',              'Api\InnomaxController@equipos');
    Route::get('/innomax/tecnicos',             'Api\InnomaxController@tecnicos');
    Route::get('/innomax/analitica',            'Api\InnomaxController@analitica');
    Route::get('/innomax/atencion/{numero}',    'Api\InnomaxController@verAtencion');
    Route::post('/innomax/atencion/{numero}',   'Api\InnomaxController@cambiarAtencion');
    Route::get('/innomax/mantenimientos',       'Api\InnomaxController@mantenimientos');
    Route::get('/innomax/buzon',                'Api\InnomaxController@buzon');
    // El binario de una evidencia, para pintarla en la ficha del ticket.
    Route::get('/innomax/evidencias/{id}',      'Api\InnomaxController@verEvidencia');

    // ── INNOMAX · escritura ──────────────────────────────────────────
    // Lo de arriba solo LEE. Lo de aquí abajo muta, y va en controladores
    // aparte a propósito para que se vea de un vistazo en este fichero qué
    // endpoints escriben. Todos heredan ['oauth','tenant'] del grupo: la
    // empresa la pone el tenant, jamás un parámetro del cuerpo.

    // Incidencias: editar la ficha, asignar, anotar, cerrar y reabrir.
    // El verbo POST y no PUT porque es lo que llama la vista, y cada uno de
    // estos deja línea en innomax_ticket_historial (no son idempotentes).
    Route::post('/innomax/tickets/{id}',         'Api\InnomaxTicketController@actualizar');
    Route::post('/innomax/tickets/{id}/tecnico', 'Api\InnomaxTicketController@asignarTecnico');
    Route::post('/innomax/tickets/{id}/nota',    'Api\InnomaxTicketController@agregarNota');
    Route::post('/innomax/tickets/{id}/cerrar',  'Api\InnomaxTicketController@cerrar');
    Route::post('/innomax/tickets/{id}/reabrir', 'Api\InnomaxTicketController@reabrir');

    // Catálogos. La edición va por POST /{id} (no PUT) porque el formulario de
    // la vista usa el mismo envío para el alta y para la edición.
    Route::post('/innomax/clientes',        'Api\InnomaxCatalogoController@guardarCliente');
    Route::post('/innomax/clientes/{id}',   'Api\InnomaxCatalogoController@guardarCliente');
    Route::delete('/innomax/clientes/{id}', 'Api\InnomaxCatalogoController@eliminarCliente');
    Route::post('/innomax/sedes',           'Api\InnomaxCatalogoController@guardarSede');
    Route::post('/innomax/sedes/{id}',      'Api\InnomaxCatalogoController@guardarSede');
    Route::delete('/innomax/sedes/{id}',    'Api\InnomaxCatalogoController@eliminarSede');
    Route::post('/innomax/tecnicos/importar', 'Api\InnomaxCatalogoController@importarTecnicos');
    Route::post('/innomax/tecnicos',        'Api\InnomaxCatalogoController@guardarTecnico');
    Route::post('/innomax/tecnicos/{id}',   'Api\InnomaxCatalogoController@guardarTecnico');
    Route::delete('/innomax/tecnicos/{id}', 'Api\InnomaxCatalogoController@eliminarTecnico');
    // ANTES que /equipos/{id}: Laravel resuelve por orden de declaración y
    // «importar» encajaría en {id}, mandando el multipart a guardarEquipo.
    Route::post('/innomax/equipos/importar', 'Api\InnomaxCatalogoController@importarEquipos');
    Route::post('/innomax/equipos',          'Api\InnomaxCatalogoController@guardarEquipo');
    Route::post('/innomax/equipos/{id}',     'Api\InnomaxCatalogoController@guardarEquipo');
    Route::delete('/innomax/equipos/{id}',   'Api\InnomaxCatalogoController@eliminarEquipo');

    // Agenda de mantenimiento. El informe se sube en llamada aparte del
    // «realizar»: si falla la subida, la visita ya quedó registrada y el
    // técnico reintenta solo el archivo, sin volver a sellar la fecha.
    Route::post('/innomax/mantenimientos',                 'Api\InnomaxOperacionController@guardarMantenimiento');
    Route::put('/innomax/mantenimientos/{id}',             'Api\InnomaxOperacionController@guardarMantenimiento');
    Route::post('/innomax/mantenimientos/{id}/realizar',   'Api\InnomaxOperacionController@marcarRealizado');
    // Alias: el controlador se documentó como /realizado y la vista llama
    // /realizar. Se aceptan las dos para que ninguna de las dos piezas mienta.
    Route::post('/innomax/mantenimientos/{id}/realizado',  'Api\InnomaxOperacionController@marcarRealizado');
    Route::post('/innomax/mantenimientos/{id}/informe',    'Api\InnomaxOperacionController@subirInforme');
    Route::get('/innomax/mantenimientos/{id}/informe',     'Api\InnomaxOperacionController@descargarInforme');
    Route::delete('/innomax/mantenimientos/{id}',          'Api\InnomaxOperacionController@eliminarMantenimiento');

    // Proyectos: de entregado_at sale el aviso de los 11 meses.
    Route::get('/innomax/proyectos',                'Api\InnomaxOperacionController@proyectos');
    Route::post('/innomax/proyectos',               'Api\InnomaxOperacionController@guardarProyecto');
    Route::put('/innomax/proyectos/{id}',           'Api\InnomaxOperacionController@guardarProyecto');
    Route::post('/innomax/proyectos/{id}/entrega',  'Api\InnomaxOperacionController@registrarEntrega');

    // Técnicos (users de la empresa) y reportes de operación.
    Route::get('/innomax/usuarios',         'Api\InnomaxOperacionController@usuarios');
    Route::post('/innomax/usuarios',        'Api\InnomaxOperacionController@guardarUsuario')->middleware('role:admin');
    Route::put('/innomax/usuarios/{id}',    'Api\InnomaxOperacionController@guardarUsuario')->middleware('role:admin');
    Route::delete('/innomax/usuarios/{id}', 'Api\InnomaxOperacionController@eliminarUsuario')->middleware('role:admin');
    Route::get('/innomax/reportes',         'Api\InnomaxOperacionController@reportes');

    Route::get('/gastos/resumen', 'Api\ExpensesController@resumen');
    Route::get('/gastos/export', 'Api\ExpensesController@export');
    Route::get('/gastos/historico', 'Api\ExpensesController@historico');
    Route::get('/gastos/presupuesto-anterior', 'Api\ExpensesController@presupuestoAnterior');
    Route::post('/gastos/copiar-presupuesto', 'Api\ExpensesController@copiarPresupuesto');
    Route::post('/gastos/lineas', 'Api\ExpensesController@guardarLinea');
    Route::put('/gastos/lineas/{id}', 'Api\ExpensesController@actualizarLinea');
    Route::delete('/gastos/lineas/{id}', 'Api\ExpensesController@eliminarLinea');
    Route::get('/gastos', 'Api\ExpensesController@gastos');
    Route::post('/gastos', 'Api\ExpensesController@registrarGasto');
    Route::put('/gastos/{id}', 'Api\ExpensesController@actualizarGasto');
    Route::delete('/gastos/{id}', 'Api\ExpensesController@eliminarGasto');
});

// ── Finanzas (plan micro) — calendario de pagos, punto de equilibrio y el
//    gasto con foto del recibo. Caja dice «cuánto hay»; esto, «cuánto voy a
//    necesitar». Funciones 92, 151 y 149.
Route::middleware(['oauth', 'tenant'])->group(function () {
    // 92 · Calendario financiero: compromisos con fecha, caja de hoy y ritmo.
    Route::get('/finanzas/calendario', 'Api\FinanceController@calendario');
    // 92 · La captura que faltaba: qué DÍA del mes se paga cada línea fija.
    Route::put('/finanzas/lineas/{id}/dia-pago', 'Api\FinanceController@asignarDiaPago');
    // 151 · Punto de equilibrio con sus tres pasos a la vista.
    Route::get('/finanzas/punto-equilibrio', 'Api\FinanceController@puntoEquilibrio');
    // 149 · Gasto con foto del recibo. La foto se sirve autenticada desde el
    //       bucket privado (mismo patrón que la evidencia de lotes).
    Route::get('/finanzas/gastos', 'Api\FinanceController@gastos');
    Route::post('/finanzas/gastos', 'Api\FinanceController@registrarGasto');
    Route::post('/finanzas/gastos/{id}/foto', 'Api\FinanceController@subirFoto');
    Route::get('/finanzas/gastos/{id}/foto', 'Api\FinanceController@foto');
});

// ── Calendario de CUENTAS POR PAGAR (versión completa) ───────────────────────
//    El calendario en sí lo sirve GET /finanzas/calendario (arriba): la vista
//    completa consume ESE endpoint, no uno propio. Acá van solo las piezas que
//    faltaban — agendar una cuenta y el aviso por correo antes del vencimiento.
Route::middleware(['oauth', 'tenant'])->group(function () {
    // Agendar/reprogramar: es lo que hace arrastrar una cuenta en el calendario.
    // (El día de pago de las líneas fijas ya se asigna con
    //  PUT /finanzas/lineas/{id}/dia-pago, y la vista usa ese.)
    Route::put('/payables/{id}/fecha-pago', 'Api\PayableCalendarController@setDueDate');

    // La alerta: configuración por empresa (payables.c{id}.*) y bitácora de lo
    // avisado. Solo-admin: define a quién se le manda correo desde el servidor.
    Route::get('/payables/alertas',         'Api\PayableCalendarController@showAlertas')->middleware('role:admin');
    Route::put('/payables/alertas',         'Api\PayableCalendarController@updateAlertas')->middleware('role:admin');
    Route::post('/payables/alertas/prueba', 'Api\PayableCalendarController@probarAlerta')->middleware('role:admin');
});

// ── Gestión de personal — trabajadores, adelantos y pagos de planilla ────────
Route::middleware(['oauth', 'tenant'])->group(function () {
    Route::get('/personal/catalogos', 'Api\PersonalController@catalogos');
    Route::get('/personal/workers', 'Api\PersonalController@index');
    Route::post('/personal/workers', 'Api\PersonalController@store');
    Route::post('/personal/workers/{id}', 'Api\PersonalController@update');
    Route::post('/personal/workers/{id}/status', 'Api\PersonalController@status');

    Route::get('/personal/advances', 'Api\PersonalPayrollController@advances');
    Route::post('/personal/advances', 'Api\PersonalPayrollController@storeAdvance');
    Route::get('/personal/advances/{id}', 'Api\PersonalPayrollController@advance');
    Route::post('/personal/advances/{id}/anular', 'Api\PersonalPayrollController@anularAdvance');

    Route::get('/personal/payments', 'Api\PersonalPayrollController@payments');
    Route::post('/personal/payments', 'Api\PersonalPayrollController@storePayment');
    Route::get('/personal/payments/{id}', 'Api\PersonalPayrollController@payment');
    Route::get('/personal/payments/{id}/boleta-pdf', 'Api\PersonalPayrollController@boletaPdf');
});

// ── MicroHub — plataforma de microaplicaciones instalables por empresa ───────
// Catálogo global (core_apps) + instalaciones tenant-scoped. Cada empresa
// instala, activa, pausa, configura (por sucursal) y desinstala las apps que
// necesita. Gestionar requiere admin (validado en el controller); leer el
// catálogo, cualquier usuario autenticado del tenant.
Route::middleware(['oauth', 'tenant'])->prefix('apphub')->group(function () {
    Route::get('/catalog',   'Api\MicroHubController@catalog');
    Route::get('/installed', 'Api\MicroHubController@installed');
    // Trazabilidad de indicadores (lupa 🔍): Gemini redacta sobre contexto controlado.
    Route::post('/explain',  'Api\ExplainController@explain');

    Route::get('/apps/{slug}/health',       'Api\MicroHubController@health');
    Route::post('/apps/{slug}/install',     'Api\MicroHubController@install');
    Route::post('/apps/{slug}/activate',    'Api\MicroHubController@activate');
    Route::post('/apps/{slug}/pause',       'Api\MicroHubController@pause');
    Route::post('/apps/{slug}/uninstall',   'Api\MicroHubController@uninstall');
    Route::delete('/apps/{slug}',           'Api\MicroHubController@uninstall');
    Route::put('/apps/{slug}/config',       'Api\MicroHubController@config');

    // ── App: Analítica 360 (APP-02) — endpoints gated por instalación ─────────
    Route::get('/apps/analytics-360/dashboard',    'Api\Analytics360Controller@dashboard');
    Route::get('/apps/analytics-360/findings',     'Api\Analytics360Controller@findings');
    Route::get('/apps/analytics-360/sales-trend',  'Api\Analytics360Controller@salesTrend');
    Route::get('/apps/analytics-360/abc-xyz',      'Api\Analytics360Controller@abcXyz');
    Route::get('/apps/analytics-360/goals-board', 'Api\Analytics360Controller@goalsBoard');
    Route::post('/apps/analytics-360/user-goal',   'Api\Analytics360Controller@saveUserGoal');
    // Capa de analítica profunda + IA (conclusiones, pronóstico, asistente).
    Route::get('/apps/analytics-360/executive-summary', 'Api\Analytics360AiController@executiveSummary');
    Route::get('/apps/analytics-360/forecast',          'Api\Analytics360AiController@forecast');
    Route::get('/apps/analytics-360/categories-trend',  'Api\Analytics360AiController@categoriesTrend');
    Route::get('/apps/analytics-360/strengths',         'Api\Analytics360AiController@strengths');
    Route::post('/apps/analytics-360/assistant',         'Api\Analytics360AiController@assistant');

    // ── App: BI Comercial — tableros descriptivos/comparativos (gated) ────────
    Route::get('/apps/bi-commercial/overview',      'Api\BiCommercialController@overview');
    Route::get('/apps/bi-commercial/by-period',     'Api\BiCommercialController@byPeriod');
    Route::get('/apps/bi-commercial/by-category',   'Api\BiCommercialController@byCategory');
    Route::get('/apps/bi-commercial/top-products',  'Api\BiCommercialController@topProducts');
    Route::get('/apps/bi-commercial/peak-hours',    'Api\BiCommercialController@peakHours');
    Route::get('/apps/bi-commercial/monthly-report', 'Api\BiCommercialController@monthlyReport');

    // ── App: Guardián de Inventario (gated) ───────────────────────────────────
    Route::get('/apps/inventory-guardian/overview', 'Api\InventoryGuardianController@overview');
    Route::get('/apps/inventory-guardian/items',    'Api\InventoryGuardianController@items');

    // ── App: Guardián de Vencimientos (gated) ─────────────────────────────────
    Route::get('/apps/expiry-guardian/overview',    'Api\ExpiryGuardianController@overview');

    // ── App: Riesgos y Auditoría (gated) ──────────────────────────────────────
    Route::get('/apps/risk-audit/overview',         'Api\RiskAuditController@overview');

    // ── App: Rentabilidad y Portafolio (gated) ────────────────────────────────
    Route::get('/apps/profitability/overview',      'Api\ProfitabilityController@overview');
    Route::get('/apps/profitability/by-product',    'Api\ProfitabilityController@byProduct');
    Route::get('/apps/profitability/by-category',   'Api\ProfitabilityController@byCategory');
    Route::get('/apps/profitability/by-provider',   'Api\ProfitabilityController@byProvider');
    Route::get('/apps/profitability/opportunities', 'Api\ProfitabilityController@opportunities');

    // ── App: Estado de Resultados — presupuesto vs real (gated) ───────────────
    // ── App: Simulador de Roles (role-simulator) ─────────────────────────────
    // Solo administración: enseña la matriz de permisos y dónde el menú y la
    // API no dicen lo mismo. No emite tokens ajenos ni suplanta a nadie.
    Route::get('/apps/role-simulator/users',    'Api\RoleSimulatorController@users')->middleware('role:admin');
    Route::get('/apps/role-simulator/simulate', 'Api\RoleSimulatorController@simulate')->middleware('role:admin');
    Route::get('/apps/role-simulator/coverage', 'Api\RoleSimulatorController@coverage')->middleware('role:admin');

    // ── Suplantación de sesión («ver el sistema como…») ──────────────────────
    // start/history: solo admin. status/stop los llama la sesión SUPLANTADA
    // con su propio token, que ya no es admin — por eso van sin role:.
    Route::post('/apps/role-simulator/impersonate/stop',   'Api\ImpersonationController@stop');
    Route::get('/apps/role-simulator/impersonate/status',  'Api\ImpersonationController@status');
    Route::get('/apps/role-simulator/impersonate/history', 'Api\ImpersonationController@history')->middleware('role:admin');
    Route::post('/apps/role-simulator/impersonate/{id}',   'Api\ImpersonationController@start')->middleware('role:admin');

    Route::get ('/apps/estado-resultados/resumen',    'Api\ProfitAndLossController@resumen');
    Route::get ('/apps/estado-resultados/acumulado',  'Api\ProfitAndLossController@acumulado');
    Route::post('/apps/estado-resultados/clasificar', 'Api\ProfitAndLossController@clasificar');

    // ── App: GeoMarket OSM — inteligencia geográfica (gated) ──────────────────
    Route::get('/apps/geomarket/overview',     'Api\GeoMarketController@overview');
    Route::get('/apps/geomarket/market-study', 'Api\GeoMarketController@marketStudy');
    Route::get('/apps/geomarket/geocode',      'Api\GeoMarketController@geocode');
    Route::post('/apps/geomarket/location',     'Api\GeoMarketController@saveLocation');

    // ── App: GeoMarket Google — precisión Google Maps Platform (gated) ────────
    // ── APP: Pronóstico de Demanda (demand-forecast) ─────────────────────────
    Route::get('/apps/demand-forecast/overview',     'Api\DemandForecastController@overview');
    Route::get('/apps/demand-forecast/product/{id}', 'Api\DemandForecastController@product');

    // ── APP: Precios de Mercado (market-prices) ──────────────────────────────
    // La consulta de precios del observatorio está protegida con reCAPTCHA v3,
    // que existe para que la haga una persona. En vez de rodearlo, el boticario
    // descarga el Excel desde el sitio público y lo sube acá. El backend nunca
    // sale a internet.
    Route::get('/apps/market-prices/config',   'Api\\MarketPricesController@config');
    Route::post('/apps/market-prices/match',    'Api\\MarketPricesController@match');
    Route::get('/apps/market-prices/report',   'Api\\MarketPricesController@report');
    // Precios por distrito para el mapa de GeoMarket: el observatorio no publica
    // dirección por botica, así que la granularidad honesta es la zona.
    Route::get('/apps/market-prices/by-district', 'Api\\MarketPricesController@byDistrict');
    // Las boticas una por una, con precio y distancia real desde la tuya.
    Route::get('/apps/market-prices/nearby',      'Api\\MarketPricesController@nearby');
    Route::get('/apps/market-prices/boticas',     'Api\\MarketPricesController@boticasList');
    // La lectura con IA de la zona, aparte para no bloquear la lista.
    Route::get('/apps/market-prices/nearby-insight', 'Api\\MarketPricesController@nearbyInsight');
    // Marcar competencia (se ordena primero) y el modo versus por botica.
    Route::post('/apps/market-prices/competitor', 'Api\\MarketPricesController@toggleCompetitor');
    Route::get('/apps/market-prices/versus',     'Api\\MarketPricesController@versus');

    // Importación de los archivos que produce digemid_top_productos.py.
    // Dos pasos: analyze devuelve la previsualización sin escribir nada;
    // import confirma ese mismo archivo (identificado por token) y lo carga
    // por bloques transaccionales.
    Route::post('/apps/market-prices/digemid/analyze', 'Api\\DigemidImportController@analyze');
    Route::post('/apps/market-prices/digemid/import',  'Api\\DigemidImportController@import');
    Route::get('/apps/market-prices/digemid/batches',      'Api\\DigemidImportController@batches');
    // Borrar un lote y todo lo que trajo. Es destructivo: sin ?confirmar=1
    // responde qué se borraría en vez de hacerlo.
    Route::delete('/apps/market-prices/digemid/batches/{id}', 'Api\\DigemidImportController@destroyBatch');

    // Geocodificación de las boticas. GASTA de la cuenta Google del cliente:
    // `estimate` dice cuántas llamadas serían ANTES de hacer ninguna, y toda
    // corrida tiene tope duro en el servidor.
    Route::get('/apps/market-prices/geo/estimate', 'Api\\DigemidGeoController@estimate');
    Route::get('/apps/market-prices/geo/status',   'Api\\DigemidGeoController@status');
    Route::post('/apps/market-prices/geo/run',      'Api\\DigemidGeoController@geocode');
    // Direcciones geocodificadas (pestaña «Direcciones» de Precios de Mercado).
    Route::get('/apps/market-prices/geo/establecimientos', 'Api\\DigemidGeoController@establecimientos');
    // Editar una dirección a mano y re-geocodificar (GASTA 1 llamada Google).
    Route::post('/apps/market-prices/geo/regeocode',        'Api\\DigemidGeoController@regeocode');

    // ── APP: Planificador de Personal (staff-planner) ────────────────────────
    Route::get('/apps/staff-planner/overview',       'Api\StaffPlannerController@overview');

    // ── APP: Optimización del Local (store-optimization) ─────────────────────
    Route::get('/apps/store-optimization/overview',        'Api\StoreOptimizationController@overview');
    Route::get('/apps/store-optimization/category/{id}',   'Api\StoreOptimizationController@category');
    Route::get('/apps/store-optimization/affinity',        'Api\StoreOptimizationController@affinity');

    // ── APP: Venta Cruzada (cross-sell) ──────────────────────────────────────
    Route::get('/apps/cross-sell/overview',      'Api\CrossSellController@overview');
    Route::get('/apps/cross-sell/product/{id}',  'Api\CrossSellController@product');

    // ── APP: Clientes y Recompra (customers-repurchase) ──────────────────────
    Route::get('/apps/customers-repurchase/overview',            'Api\CustomersRepurchaseController@overview');
    Route::get('/apps/customers-repurchase/at-risk',             'Api\CustomersRepurchaseController@atRisk');
    Route::get('/apps/customers-repurchase/repurchase-products', 'Api\CustomersRepurchaseController@repurchaseProducts');
    Route::get('/apps/customers-repurchase/anonymous-profiles',  'Api\CustomersRepurchaseController@anonymousProfiles');
    Route::post('/apps/customers-repurchase/anonymous-match',    'Api\PurchaseProfilesController@anonymousMatch');
    // v2 · Perfiles de compra (identificados + pacientes probables por cadencia)
    Route::get('/apps/customers-repurchase/profiles/summary',    'Api\PurchaseProfilesController@summary');
    Route::post('/apps/customers-repurchase/profiles/{id}/excluir',   'Api\PurchaseProfilesController@excluir');
    Route::delete('/apps/customers-repurchase/profiles/{id}/excluir', 'Api\PurchaseProfilesController@restaurar');
    Route::get('/apps/customers-repurchase/profiles/{id}',       'Api\PurchaseProfilesController@show');
    Route::get('/apps/customers-repurchase/profiles',            'Api\PurchaseProfilesController@index');
    Route::get('/apps/customers-repurchase/treatments',          'Api\PurchaseProfilesController@treatments');
    Route::get('/apps/customers-repurchase/portfolio',           'Api\PurchaseProfilesController@portfolio');

    // ── APP: Laboratorio de Precios (pricing-lab) ────────────────────────────
    Route::get('/apps/pricing-lab/overview',    'Api\PricingLabController@overview');
    Route::get('/apps/pricing-lab/elasticity',  'Api\PricingLabController@elasticity');
    Route::get('/apps/pricing-lab/simulate',    'Api\PricingLabController@simulate');

    // ── APP: Copiloto Gerencial (management-copilot) ─────────────────────────
    Route::get('/apps/management-copilot/briefing', 'Api\ManagementCopilotController@briefing');

    // ── APP: Forecasting (forecasting) · pronóstico de ventas y plan de acción ──
    Route::get('/apps/forecasting/sales',              'Api\ForecastingController@sales');
    Route::get('/apps/forecasting/plan',               'Api\ForecastingController@plan');
    Route::put('/apps/forecasting/plan',               'Api\ForecastingController@planSave');
    Route::post('/apps/forecasting/plan/sugerir',      'Api\ForecastingController@planSugerir');

    // ── APP: Memoria de decisiones (decision-memory) ────────────────────────
    Route::get('/apps/decision-memory/monthly',      'Api\DecisionMemoryController@monthly');
    Route::get('/apps/decision-memory/announcement', 'Api\DecisionMemoryController@announcement');

    // ── APP: Buscador Farmacéutico Interno (pharma-search) ───────────────────
    Route::get('/apps/pharma-search/search',        'Api\PharmaSearchController@search');
    Route::get('/apps/pharma-search/product/{id}',  'Api\PharmaSearchController@product');

    // ── APP: Equivalencias y Ahorro (equivalencias) ──────────────────────────
    // Sustituto disponible cuando falta stock + alternativa equivalente más
    // barata cuando sí hay. Cruza products.digemid_code con el catálogo DIGEMID
    // para el principio activo; cae a chemical_compound si no hay código.
    Route::get('/apps/equivalencias/overview',      'Api\EquivalenciasController@overview');
    Route::post('/apps/equivalencias/suggest',       'Api\EquivalenciasController@suggest');
    Route::get('/apps/equivalencias/product/{id}',  'Api\EquivalenciasController@product');
    // Curación de datos: propone concentración/forma (del nombre) + enlace DIGEMID
    // (con IA opcional para desambiguar); el QF revisa y aplica al maestro.
    Route::get('/apps/equivalencias/curation/preview', 'Api\EquivalenciasCuracionController@preview');
    Route::post('/apps/equivalencias/curation/ai',      'Api\EquivalenciasCuracionController@ai');
    Route::post('/apps/equivalencias/curation/apply',   'Api\EquivalenciasCuracionController@apply');
    // Deduplicación: detecta grupos de productos duplicados y los fusiona
    // (repunta ventas/lotes al superviviente + baja lógica de los sobrantes).
    Route::get('/apps/equivalencias/curation/duplicates', 'Api\EquivalenciasCuracionController@duplicates');
    Route::post('/apps/equivalencias/curation/merge',      'Api\EquivalenciasCuracionController@merge');

    // ── APP: Consulta Analítica en Lenguaje Natural (nl-analytics) ───────────
    // La IA solo clasifica la pregunta; el SQL es fijo y parametrizado en el
    // controlador (ver la nota de seguridad ahí).
    Route::get('/apps/nl-analytics/suggestions', 'Api\NlAnalyticsController@suggestions');
    Route::post('/apps/nl-analytics/ask',         'Api\NlAnalyticsController@ask');

    Route::get('/apps/geomarket-google/overview', 'Api\GeoMarketGoogleController@overview');
    Route::get('/apps/geomarket-google/geocode',  'Api\GeoMarketGoogleController@geocode');
    Route::get('/apps/geomarket-google/places',   'Api\GeoMarketGoogleController@placesAutocomplete');
    Route::get('/apps/geomarket-google/place',    'Api\GeoMarketGoogleController@placeResolve');
    Route::post('/apps/geomarket-google/location', 'Api\GeoMarketGoogleController@saveLocation');
    Route::get('/apps/geomarket-google/map',      'Api\GeoMarketGoogleController@mapImage');
    Route::get('/apps/geomarket-google/study',    'Api\GeoMarketGoogleController@study');
    // Ingesta de seguridad (Mapa del Delito PNP) vía userscript residencial —
    // EC2 tiene el MININTER bloqueado por ASN, igual que DIGEMID.
    Route::get('/apps/geomarket-google/crime-pending', 'Api\GeoMarketGoogleController@crimePending');
    Route::post('/apps/geomarket-google/crime-ingest',  'Api\GeoMarketGoogleController@crimeIngest');
    // Denuncias de TODOS los distritos de Lima (un fetch semanal, compartido).
    Route::post('/apps/geomarket-google/crime-bulk-ingest', 'Api\GeoMarketGoogleController@crimeBulkIngest');
    // Datos oficiales de salud (RENIPRESS + epidemiología MINSA) vía userscript.
    Route::get('/apps/geomarket-google/health-pending',  'Api\GeoMarketGoogleController@healthPending');
    Route::post('/apps/geomarket-google/renipress-ingest', 'Api\GeoMarketGoogleController@renipressIngest');
    // Sync IPRESS SIN userscript: lee el registro RENIPRESS local (CSV) y
    // georreferencia con el geocoder de Google, match por distrito.
    Route::post('/apps/geomarket-google/renipress-sync',   'Api\GeoMarketGoogleController@renipressSyncLocal');
    // Reporte "Locales del IPRESS": registro RENIPRESS completo, filtros
    // departamento/provincia/distrito, georreferenciado (batch nacional).
    Route::get ('/apps/geomarket-google/renipress-directorio', 'Api\GeoMarketGoogleController@renipressDirectorio');

    // ── Zona 360: jugadas accionables que cruzan las 4 fuentes ya ingeridas ──
    Route::get('/apps/zona-360/health',          'Api\Zona360Controller@health');
    Route::get('/apps/zona-360/pulso',           'Api\Zona360Controller@pulso');
    // Informe ejecutivo: posición + expansión a distritos vecinos + mapas + IA.
    Route::get('/apps/zona-360/informe-data',    'Api\Zona360Controller@informeData');

    // ── Impulso 360: consultoría de APERTURA — evalúa cualquier dirección ────
    Route::get('/apps/impulso-360/health',   'Api\Impulso360Controller@health');
    Route::get('/apps/impulso-360/buscar',   'Api\Impulso360Controller@buscar');
    Route::get('/apps/impulso-360/lugar',    'Api\Impulso360Controller@lugar');
    Route::get('/apps/impulso-360/mapa',     'Api\Impulso360Controller@mapa');
    Route::get('/apps/impulso-360/evaluar',  'Api\Impulso360Controller@evaluar');
    Route::post('/apps/zona-360/jugadas/estado',  'Api\Zona360Controller@jugadaEstado');
    // Evalúa con IA una enfermedad puntual contra el inventario (❓ del detalle).
    Route::post('/apps/zona-360/cobertura',       'Api\Zona360Controller@coberturaEnfermedad');
    Route::get('/apps/morbilidad/health',        'Api\MorbilidadController@health');
    Route::post('/apps/morbilidad/upload',        'Api\MorbilidadController@upload');
    Route::get('/apps/morbilidad/status/{id}',   'Api\MorbilidadController@status');
    Route::get('/apps/morbilidad/distrito',      'Api\MorbilidadController@distrito');
    // Morbilidad por etapa de vida (REUNIS, scraping del tablero oficial).
    Route::get('/apps/morbilidad/edad',           'Api\MorbilidadController@edad');
    Route::get('/apps/morbilidad/edad-distritos', 'Api\MorbilidadController@edadDistritos');
    Route::post('/apps/geomarket-google/epidemio-ingest',  'Api\GeoMarketGoogleController@epidemioIngest');
    // Reporte paginado con filtros de los datos oficiales guardados en BD.
    Route::get('/apps/geomarket-google/records', 'Api\GeoMarketGoogleController@records');
});

// ── Cotizaciones y Ventas pendientes (farmacia) ──────────────────────────
Route::middleware(['oauth', 'tenant'])->group(function () {
    Route::get('/quotes/voucher-alerts',           'Api\QuoteController@voucherAlerts');
    Route::get('/quotes',                          'Api\QuoteController@index');
    Route::post('/quotes',                          'Api\QuoteController@store');
    Route::get('/quotes/{id}',                     'Api\QuoteController@show');
    Route::put('/quotes/{id}',                     'Api\QuoteController@update');
    Route::get('/quotes/{id}/pdf',                 'Api\QuoteController@pdf');
    Route::get('/quotes/{id}/vouchers',            'Api\QuoteController@vouchers');
    Route::post('/quotes/{id}/public-link',        'Api\QuoteController@publicLink');
    Route::post('/quotes/{id}/anular',             'Api\QuoteController@anular');
    Route::post('/quotes/{id}/convertir',          'Api\QuoteController@convertir');
    Route::post('/quotes/{id}/mark-converted',     'Api\QuoteController@markConverted');
});

// ── QA Hub: matriz de pruebas por módulo (solo administradores) ───────────────
// Lectura: última corrida, histórico y manifest. `qa/services/run` es el
// disparo del consumo de servicios desde el panel (mismo barrido solo-GET que
// la clave maestra, pero autorizado por rol admin y acotado a su tenant, que es
// lo que permite «ejecutar las pruebas» en producción sin llave en el
// navegador). `qa/run` (la matriz) sigue siendo capacidad de local/instancia
// de pruebas (QA_RUNNER_ENABLED) porque lanza Chrome.
Route::middleware(['oauth', 'tenant', 'role:admin'])->group(function () {
    Route::get('/qa/results',  'Api\QaController@results');
    Route::get('/qa/history',  'Api\QaController@history');
    Route::get('/qa/manifest', 'Api\QaController@manifest');
    Route::get('/qa/services', 'Api\QaController@services');
    Route::get('/qa/services/progress', 'Api\QaController@servicesProgress');
    Route::get('/qa/services/config', 'Api\QaController@servicesConfig');
    Route::match(['put', 'post'], '/qa/services/config', 'Api\QaController@saveServicesConfig');
    Route::post('/qa/services/run', 'Api\QaController@runServices')->middleware('throttle:6,1');
    Route::post('/qa/run',     'Api\QaController@run');
    Route::get('/qa/run/progress', 'Api\QaController@runProgress');
    // El mismo avance, pero en vivo (SSE). El sondeo de arriba se conserva
    // porque es el respaldo del panel cuando el stream no llega —un proxy que
    // amortigua, una red que corta— y porque cuesta menos que dejar un worker
    // de PHP-FPM ocupado en una máquina de 2 GiB.
    Route::get('/qa/run/stream', 'Api\QaController@runStream');
});
