<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

class DigemidAlertController extends Controller
{
    /**
     * Listado de alertas DIGEMID almacenadas, con indicador de cuántos
     * productos de la botica están afectados por cada alerta.
     */
    public function index()
    {
        // El listado embarcaba pdf_base64 (los PDF de TODAS las alertas: 4,6 MB
        // de los 5,2 MB de cada respuesta según el informe de tráfico). El PDF
        // tiene su propio endpoint ({id}/pdf); aquí solo viajan los metadatos.
        $cols = array_diff(
            \Illuminate\Support\Facades\Schema::getColumnListing('digemid_alerts'),
            ['pdf_base64']
        );
        $alerts = DB::table('digemid_alerts')
            ->select(array_values($cols))
            ->orderByDesc('published_at')
            ->orderByDesc('id')
            ->get();

        // Dedup de listado: una carrera entre la auto-sync y el "Sincronizar
        // ahora" pudo insertar la MISMA alerta dos veces. Se muestra una sola
        // por clave natural (URL de detalle → código → título), conservando la
        // primera según el orden de arriba (la más reciente).
        $seen = [];
        $alerts = $alerts->filter(function ($a) use (&$seen) {
            $key = trim((string) ($a->action ?: $a->code ?: $a->title));
            if ($key === '') return true;
            if (isset($seen[$key])) return false;
            $seen[$key] = true;
            return true;
        })->values();

        // Orden por NÚMERO de alerta (Nº 79-2026 antes que Nº 78-2026). Ordenar
        // solo por fecha dejaba 78,79,76,77: varias alertas comparten el mismo día.
        $alerts = $alerts->sort(function ($a, $b) {
            [$ay, $an] = $this->alertSeq($a);
            [$by, $bn] = $this->alertSeq($b);
            if ($ay !== $by) return $by <=> $ay;   // año desc
            if ($an !== $bn) return $bn <=> $an;   // número desc
            return strcmp((string) ($b->published_at ?? ''), (string) ($a->published_at ?? ''));
        })->values();

        // Enriquecer con conteo de productos afectados en el inventario local
        // (acotado a la botica actual — sin esto se filtraba el conteo entre boticas).
        $enriched = $alerts->map(function ($alert) {
            $lots = $this->splitLots($alert->lot ?? '');
            $q = DB::table('products');
            $this->applyTenant($q, '', 'products');
            if ($lots) {
                $upper = array_map('strtoupper', $lots);
                $ph = implode(',', array_fill(0, count($upper), '?'));
                $q->whereRaw("UPPER(TRIM(lot)) IN ($ph)", $upper);
            } elseif ($alert->product) {
                $q->where('name', 'ilike', '%' . $alert->product . '%');
            } elseif ($alert->active) {
                $q->where('chemical_compound', 'ilike', '%' . $alert->active . '%');
            } else {
                // Sin criterio de match: no afecta productos locales
                return array_merge((array) $alert, ['local_affected' => 0]);
            }
            $count = $q->count();
            return array_merge((array) $alert, ['local_affected' => $count]);
        });

        // ETag/304: abrir el listado dos veces sin cambios ya no re-descarga
        // nada. Comparación DÉBIL (EtagCondicional::coincide): nginx vuelve
        // débil el ETag al comprimir y la comparación estricta de antes no
        // coincidía nunca en producción.
        $json = json_encode($enriched);
        $etag = 'W/"' . md5($json) . '"';
        if (\App\Support\EtagCondicional::coincide(request(), $etag)) {
            return \App\Support\EtagCondicional::noModificado($etag);
        }
        return response($json, 200)
            ->header('Content-Type', 'application/json')
            ->header('ETag', $etag)
            ->header('Cache-Control', \App\Support\EtagCondicional::CACHE_CONTROL);
    }

    /**
     * Registrar alerta manualmente.
     */
    public function store(Request $request)
    {
        $id = DB::table('digemid_alerts')->insertGetId([
            'code'         => $request->input('code'),
            'title'        => $request->input('title'),
            'product'      => $request->input('product'),
            'active'       => $request->input('active'),
            'lot'          => $request->input('lot'),
            'type'         => $request->input('type', 'Producto falsificado'),
            'severity'     => $request->input('severity', 'alta'),
            'status'       => $request->input('status', 'activa'),
            'source'       => $request->input('source', 'DIGEMID'),
            'published_at' => $request->input('published_at'),
            'url'          => $request->input('url'),
            'action'       => $request->input('action'),
            'created_at'   => now(),
            'updated_at'   => now(),
        ]);

        $saved = DB::table('digemid_alerts')->where('id', $id)->first();

        // Auto-aplicar bloqueo si el owner marcó la opción
        if ($request->boolean('auto_apply', false)) {
            $this->applyAlertToProducts($saved);
            if (Schema::hasColumn('digemid_alerts', 'blocked')) {
                DB::table('digemid_alerts')->where('id', $id)->update(['blocked' => true]);
                $saved = DB::table('digemid_alerts')->where('id', $id)->first();
            }
        }

        return response()->json($saved, 201);
    }

    /**
     * Aplicar alerta a productos del inventario local (bloqueo manual desde UI).
     */
    public function apply($id)
    {
        $alert = DB::table('digemid_alerts')->where('id', $id)->first();
        if (! $alert) {
            return response()->json(['message' => 'Alerta no encontrada.'], 404);
        }

        $affected = $this->applyAlertToProducts($alert);
        if (Schema::hasColumn('digemid_alerts', 'blocked')) {
            DB::table('digemid_alerts')->where('id', $id)->update(['blocked' => true, 'updated_at' => now()]);
        }
        return response()->json(['affected' => $affected, 'blocked' => true]);
    }

    /**
     * Alternar bloqueo/desbloqueo de una alerta con un solo botón: si está
     * bloqueada la desbloquea (libera el lote/producto), si no lo está la
     * bloquea (aplica la alerta). Evita tener dos botones separados
     * "suspender"/"revertir" en el front.
     */
    public function toggle($id)
    {
        $alert = DB::table('digemid_alerts')->where('id', $id)->first();
        if (! $alert) {
            return response()->json(['message' => 'Alerta no encontrada.'], 404);
        }

        $isBlocked = Schema::hasColumn('digemid_alerts', 'blocked') ? (bool) $alert->blocked : false;

        if ($isBlocked) {
            $affected = $this->unblockAlertProducts($alert);
            $blocked = false;
        } else {
            $affected = $this->applyAlertToProducts($alert);
            $blocked = true;
        }

        if (Schema::hasColumn('digemid_alerts', 'blocked')) {
            DB::table('digemid_alerts')->where('id', $id)->update(['blocked' => $blocked, 'updated_at' => now()]);
        }

        return response()->json(['affected' => $affected, 'blocked' => $blocked]);
    }

    /**
     * Eliminar una alerta. Si unblock=true (default), también libera los
     * productos que esa alerta había bloqueado, siempre que ningún otro
     * alerta activa siga afectándolos.
     */
    public function destroy(Request $request, $id)
    {
        if (($request->user()->role ?? '') !== 'admin') {
            return response()->json(['message' => 'Solo un administrador puede eliminar alertas DIGEMID (son compartidas entre todas las boticas).'], 403);
        }

        $alert = DB::table('digemid_alerts')->where('id', $id)->first();
        if (! $alert) {
            return response()->json(['message' => 'Alerta no encontrada.'], 404);
        }

        $unblocked = 0;
        if ($request->boolean('unblock', true)) {
            $stillBlocked = DB::table('digemid_alerts')
                ->where('id', '<>', $id)
                ->where('code', $alert->code)
                ->exists();

            if (! $stillBlocked) {
                $unblocked = $this->unblockAlertProducts($alert);
            }
        }

        DB::table('digemid_alerts')->where('id', $id)->delete();

        return response()->json(['deleted' => true, 'unblocked' => $unblocked]);
    }

    /**
     * Borrado en bloque de las alertas marcadas en la pantalla.
     *
     * No es azúcar sobre N llamadas a `destroy`: el desbloqueo de productos
     * mira si QUEDA otra alerta con el mismo código, y esa respuesta cambia
     * según lo ya borrado en esta misma tanda. Hecho desde el navegador, el
     * orden de llegada decide el resultado; aquí es una transacción y no hay
     * carrera.
     *
     * Mismo permiso que el borrado individual —solo administrador—: las
     * alertas son compartidas entre todas las boticas de la base.
     */
    public function bulkDestroy(Request $request)
    {
        if (($request->user()->role ?? '') !== 'admin') {
            return response()->json([
                'message' => 'Solo un administrador puede eliminar alertas DIGEMID (son compartidas entre todas las boticas).',
            ], 403);
        }

        $ids = array_values(array_unique(array_filter(
            array_map('intval', (array) $request->input('ids', [])),
            fn ($i) => $i > 0
        )));

        if (! $ids) {
            return response()->json(['message' => 'No se recibió ninguna alerta que eliminar.'], 422);
        }

        // Tope de seguridad: un bloque enorme es casi siempre un «seleccionar
        // todo» sin querer. Para vaciar la lista está `destroyAll`, que lo dice
        // por su nombre.
        if (count($ids) > 500) {
            return response()->json([
                'message' => 'Demasiadas alertas en un solo bloque (máximo 500). Para vaciar la lista usa «Vaciar todas».',
            ], 422);
        }

        $desbloqueados = 0;
        $borrados = 0;
        $desbloquear = $request->boolean('unblock', true);

        DB::transaction(function () use ($ids, $desbloquear, &$desbloqueados, &$borrados) {
            foreach ($ids as $id) {
                $alerta = DB::table('digemid_alerts')->where('id', $id)->first();
                if (! $alerta) continue;

                DB::table('digemid_alerts')->where('id', $id)->delete();
                $borrados++;

                // Se comprueba DESPUÉS de borrar: si otra alerta de la misma
                // tanda comparte código y aún no le toca, el producto sigue
                // bloqueado con razón.
                if ($desbloquear && $alerta->code) {
                    $quedaOtra = DB::table('digemid_alerts')
                        ->where('code', $alerta->code)
                        ->exists();
                    if (! $quedaOtra) {
                        $desbloqueados += $this->unblockAlertProducts($alerta);
                    }
                }
            }
        });

        return response()->json([
            'deleted'   => $borrados,
            'unblocked' => $desbloqueados,
            'message'   => $borrados === 1
                ? 'Se eliminó 1 alerta.'
                : "Se eliminaron {$borrados} alertas.",
        ]);
    }

    /**
     * Eliminar todas las alertas de una fuente (útil para limpiar datos de
     * prueba antes de una sincronización real). No desbloquea productos
     * automáticamente — usar con cuidado.
     */
    public function destroyAll(Request $request)
    {
        // El filtro por empresa faltaba: un admin de una botica borraba las
        // alertas de TODAS las de la misma base (auditoría 13-09-2026 · C-05).
        $companyId = optional(app()->has('tenant') ? app('tenant') : null)->id
            ?? optional($request->user())->company_id;
        if (! $companyId) {
            return response()->json(['message' => 'No se pudo resolver la compañía activa.'], 422);
        }
        $source = trim((string) $request->input('source', ''));
        $q = DB::table('digemid_alerts');
        // Solo las filas de ESTA botica. Las nacionales (company_id nulo) las
        // comparten todas y no se tocan desde aquí.
        if (Schema::hasColumn('digemid_alerts', 'company_id')) {
            $q->where('company_id', $companyId);
        }
        if ($source !== '') {
            $q->where('source', $source);
        }
        $count = $q->count();
        $q->delete();

        return response()->json(['deleted' => $count]);
    }

    /**
     * Sincronizar alertas desde el portal público de DIGEMID.
     * Endpoint: POST /digemid-alerts/sync
     *
     * DIGEMID no expone una API JSON/RSS pública real (se intentó antes y
     * siempre devolvía vacío): el listado de alertas es HTML server-rendered
     * en https://www.digemid.minsa.gob.pe/webDigemid/publicaciones/alertas-modificaciones/alertas/
     * Aquí se hace scraping real de ese listado y, por cada alerta nueva, de
     * su página de detalle (título, PDF adjunto, fecha), y se importa al
     * reporte. Si auto_block=true, bloquea automáticamente los productos del
     * inventario que coincidan con el lote/nombre/principio activo.
     */
    /** Mínimo de segundos entre corridas de "Sincronizar ahora" (1 hora). */
    private const SYNC_COOLDOWN_SECONDS = 3600;

    /**
     * Estado del cooldown de sincronización: cuándo fue la última corrida y,
     * si aplica, cuánto falta para poder volver a sincronizar.
     * Endpoint: GET /digemid-alerts/sync-status
     */
    public function syncStatus()
    {
        return response()->json($this->buildSyncStatus());
    }

    private function buildSyncStatus(): array
    {
        if (! Schema::hasTable('digemid_sync_state')) {
            return ['can_sync' => true, 'retry_after_seconds' => 0, 'last_synced_at' => null];
        }

        $state = DB::table('digemid_sync_state')->where('id', 1)->first();
        if (! $state || ! $state->last_synced_at) {
            return ['can_sync' => true, 'retry_after_seconds' => 0, 'last_synced_at' => null];
        }

        // FIX 2026-07-09: diffInSeconds($otro, false) de Carbon devuelve el
        // signo invertido de lo esperado cuando $this (now()) es posterior a
        // $otro (last_synced_at) — daba un "elapsed" negativo que, al restarlo
        // del cooldown, alargaba el bloqueo en vez de acortarlo (llegó a
        // reportar +50 horas de espera con un cooldown real de 1 hora).
        //
        // Con Carbon 3 el `true` va explícito: el valor absoluto dejó de ser
        // el comportamiento por defecto, así que omitirlo devolvería otra vez
        // un número con signo — el mismo fallo, por otro camino.
        $elapsed = (int) \Illuminate\Support\Carbon::parse($state->last_synced_at)->diffInSeconds(now(), true);
        $remaining = max(0, self::SYNC_COOLDOWN_SECONDS - $elapsed);

        return [
            'can_sync'            => $remaining <= 0,
            'retry_after_seconds' => $remaining,
            'last_synced_at'      => $state->last_synced_at,
        ];
    }

    /**
     * Marca "ahora" como el último intento de sincronización — se llama
     * apenas se pasa el gate de cooldown, antes de tocar DIGEMID, para que
     * dos clics casi simultáneos no dupliquen la corrida.
     */
    private function markSyncAttempt(): void
    {
        if (! Schema::hasTable('digemid_sync_state')) {
            return;
        }
        DB::table('digemid_sync_state')->updateOrInsert(
            ['id' => 1],
            ['last_synced_at' => now(), 'updated_at' => now(), 'created_at' => now()]
        );
    }

    public function sync(Request $request)
    {
        $status = $this->buildSyncStatus();
        if (! $status['can_sync']) {
            $minutes = (int) ceil($status['retry_after_seconds'] / 60);
            return response()->json([
                'ok'                  => false,
                'rate_limited'        => true,
                'imported'            => 0,
                'blocked'             => 0,
                'errors'              => [],
                'retry_after_seconds' => $status['retry_after_seconds'],
                'retry_after_minutes' => $minutes,
                'message'             => "Ya sincronizaste hace poco. Para no arriesgar un baneo de DIGEMID, intenta nuevamente en {$minutes} minuto" . ($minutes === 1 ? '' : 's') . '.',
            ]); // 200 a propósito: apiFetch() del frontend trata cualquier 429
                // como rate-limit genérico de la API y descarta el mensaje —
                // este es un límite de negocio, no de transporte HTTP.
        }
        $this->markSyncAttempt();

        $autoBlock = $request->boolean('auto_block', true);
        // Default: solo la última página (10 alertas del listado) y se
        // recortan a las 5 más recientes — DIGEMID banea/limita (HTTP 429)
        // rápido si se piden muchas páginas + detalle + PDF por corrida.
        // El límite es configurable (hasta 50) para quien de verdad
        // necesite un backfill más profundo, a su propio riesgo.
        $pages     = max(1, min(30, (int) $request->input('pages', 1)));
        $limit     = max(1, min(50, (int) $request->input('limit', 5)));
        $imported  = 0;
        $blocked   = 0;
        $errors    = [];

        try {
            $entries = array_slice($this->scrapeDigemidListing($pages), 0, $limit);

            foreach ($entries as $entry) {
                // Idempotencia: la URL de detalle de DIGEMID es la llave natural.
                // Se guarda siempre dentro de "action" (además de "url", que
                // apunta al PDF) para poder deduplicar contra ella.
                $marker = 'Ver detalle: ' . $entry['url_detalle'];
                $exists = DB::table('digemid_alerts')->where('action', $marker)->exists();
                if ($exists) {
                    continue;
                }

                try {
                    $detail = $this->scrapeDigemidDetail($entry['url_detalle'], $entry['titulo']);
                } catch (\Throwable $e) {
                    $errors[] = "Detalle {$entry['url_detalle']}: " . $e->getMessage();
                    continue;
                }

                // El título del listado no siempre trae el número; el PDF sí.
                // Se vuelve a mirar con lo que salió del documento.
                if ($detail['numero_alerta'] && $this->yaExisteElNumero($detail['numero_alerta'])) {
                    continue;
                }

            [$type, $severity] = $this->classifyDigemidTitle($detail['titulo']);

                // Un aviso puede afectar VARIOS lotes (tabla con varias filas):
                // se guardan todos en "lot" separados por coma para bloquearlos y
                // mostrarlos todos; "affected_lot" conserva el primero.
                $allLots = $this->normalizeLotList($detail['analysis']['affected_lots'] ?? [], $detail['analysis']['affected_lot'] ?? null);

                $id = DB::table('digemid_alerts')->insertGetId([
                    'code'         => $detail['numero_alerta'] ? 'ALERTA DIGEMID Nº ' . $detail['numero_alerta'] : null,
                    'title'        => $detail['titulo'],
                    'product'      => null,
                    'active'       => null,
                    // "lot" (uno o varios, separados por coma) es lo que usa
                    // applyAlertToProducts() para bloquear cada lote afectado.
                    'lot'          => $allLots ? implode(', ', $allLots) : null,
                    'affected_lot' => $allLots[0] ?? null,
                    'affected_product_code' => self::comoTexto($detail['analysis']['affected_product_code'] ?? null),
                    'type'         => $type,
                    'severity'     => $severity,
                    'status'       => 'activa',
                    'source'       => 'DIGEMID-SYNC',
                    'published_at' => $detail['fecha_publicacion'],
                    // "url" queda como referencia pública (portal DIGEMID);
                    // "pdf_url" es la key en MinIO (o la URL externa si la
                    // subida falló) y se sirve vía GET /digemid-alerts/{id}/pdf.
                    'url'          => $detail['url_pdf_original'] ?: $entry['url_detalle'],
                    'pdf_url'      => $detail['url_pdf'] ?: null,
                    'pdf_text'     => $detail['pdf_text'] ?? null,
                    'pdf_base64'   => $detail['pdf_base64'] ?? null,
                    'pdf_analysis_json' => isset($detail['analysis']) ? json_encode($detail['analysis'], JSON_UNESCAPED_UNICODE) : null,
                    'action'       => $marker,
                    'alert_hash'   => $detail['alert_hash'] ?? null,
                    'created_at'   => now(),
                    'updated_at'   => now(),
                ]);

                $imported++;

                if ($autoBlock) {
                    $alert   = DB::table('digemid_alerts')->where('id', $id)->first();
                    $blocked += $this->applyAlertToProducts($alert);
                }
            }
        } catch (\Throwable $e) {
            Log::error('DigemidAlertController@sync error: ' . $e->getMessage());
            $errors[] = $e->getMessage();
        }

        $rateLimited = $imported === 0 && !empty($errors) && str_contains($errors[0], '429');

        return response()->json([
            'ok'       => $imported > 0 || empty($errors),
            'imported' => $imported,
            'blocked'  => $blocked,
            'errors'   => $errors,
            'message'  => $imported > 0
                ? "Se importaron {$imported} alerta(s) nueva(s) de DIGEMID." . ($blocked > 0 ? " Se bloquearon {$blocked} producto(s) automáticamente." : '')
                : ($rateLimited
                    ? 'DIGEMID está limitando las peticiones por exceso de solicitudes recientes desde este servidor. Espera unos minutos y vuelve a intentar.'
                    : (empty($errors) ? 'No hay alertas nuevas de DIGEMID.' : 'Error al sincronizar con DIGEMID: ' . $errors[0])),
        ]);
    }

    /**
     * INGESTA DESDE EL NAVEGADOR RESIDENCIAL DEL BOTICARIO (sin baneo).
     *
     * DIGEMID banea por ASN todas las IPs de datacenter (el EC2 recibe
     * Cloudflare 1005 / HTTP 403), así que el SERVIDOR no puede leer el portal.
     * La única IP que sí pasa es la residencial del navegador del boticario.
     * Estos dos endpoints permiten que un userscript (Tampermonkey) corriendo
     * en ESE navegador haga las peticiones a DIGEMID y nos entregue el HTML y
     * el PDF ya descargados; el servidor solo parsea, guarda y bloquea,
     * reutilizando exactamente el mismo pipeline que sync().
     *
     * Flujo (dos pasos):
     *   1) El userscript baja el LISTADO y lo manda a /ingest/plan; el servidor
     *      responde qué alertas son nuevas (dedup contra las ya guardadas), así
     *      el navegador no descarga detalles ni PDFs que ya tenemos.
     *   2) El userscript baja el DETALLE + PDF de cada alerta nueva y los manda
     *      a /ingest; el servidor parsea, importa y bloquea los lotes.
     *
     * A diferencia de sync(), estos endpoints NO tocan DIGEMID, así que no
     * necesitan el cooldown anti-baneo de una hora.
     *
     * POST /digemid-alerts/ingest/plan  { listing_html, limit? }
     */
    public function ingestPlan(Request $request)
    {
        $html = (string) $request->input('listing_html', '');
        if (trim($html) === '') {
            return response()->json(['ok' => false, 'message' => 'Falta listing_html.'], 422);
        }

        $limit   = max(1, min(50, (int) $request->input('limit', 10)));
        $entries = $this->parseListingHtml($html);

        $pending = [];
        foreach ($entries as $entry) {
            // Misma llave natural / idempotencia que sync(): la URL de detalle.
            $marker = 'Ver detalle: ' . $entry['url_detalle'];
            if (DB::table('digemid_alerts')->where('action', $marker)->exists()) {
                continue;
            }
            $pending[] = $entry;
            if (count($pending) >= $limit) {
                break;
            }
        }

        return response()->json([
            'ok'         => true,
            'total_seen' => count($entries),
            'pending'    => $pending,
        ]);
    }

    /**
     * POST /digemid-alerts/ingest
     * {
     *   auto_block?: bool,
     *   entries: [ { url_detalle, listing_title?, detail_html, pdf_base64? } ]
     * }
     */
    public function ingest(Request $request)
    {
        $autoBlock = $request->boolean('auto_block', true);
        $entries   = $request->input('entries', []);
        if (! is_array($entries) || empty($entries)) {
            return response()->json(['ok' => false, 'message' => 'Falta entries (arreglo de alertas).'], 422);
        }

        $r = $this->ingestarEntradas($entries, $autoBlock);

        return response()->json([
            'ok'       => $r['imported'] > 0 || empty($r['errors']),
            'imported' => $r['imported'],
            'blocked'  => $r['blocked'],
            'errors'   => $r['errors'],
            'message'  => $r['imported'] > 0
                ? "Se importaron {$r['imported']} alerta(s) de DIGEMID desde el navegador." . ($r['blocked'] > 0 ? " Se bloquearon {$r['blocked']} producto(s)/lote(s) automáticamente." : '')
                : (empty($r['errors']) ? 'No hay alertas nuevas.' : 'No se pudo importar: ' . $r['errors'][0]),
        ]);
    }

    /**
     * El trabajo de ingerir, sin HTTP de por medio.
     *
     * Se separa de `ingest()` para que lo pueda usar también el comando
     * programado (`digemid:importar`). Ese camino no tiene sesión de usuario
     * —corre desde el planificador, no desde el navegador— y `/ingest` exige
     * oauth + tenant + branch. Llamando aquí no hace falta ninguna de las tres:
     * las alertas de DIGEMID son nacionales y el bloqueo de lotes no depende de
     * qué usuario esté mirando.
     *
     * @param  array<int,array<string,mixed>>  $entries
     * @return array{imported:int,blocked:int,errors:array<int,string>}
     */
    public function ingestarEntradas(array $entries, bool $autoBlock = true): array
    {
        $imported = 0;
        $blocked  = 0;
        $errors   = [];

        foreach ($entries as $entry) {
            $urlDetalle   = trim((string) ($entry['url_detalle'] ?? ''));
            $detailHtml   = (string) ($entry['detail_html'] ?? '');
            $listingTitle = trim((string) ($entry['listing_title'] ?? ''));
            $pdfBase64    = $entry['pdf_base64'] ?? null;

            if ($urlDetalle === '' || trim($detailHtml) === '') {
                $errors[] = 'Entrada inválida: falta url_detalle o detail_html.';
                continue;
            }

            $marker = 'Ver detalle: ' . $urlDetalle;
            if (DB::table('digemid_alerts')->where('action', $marker)->exists()) {
                continue;
            }

            // Segunda llave: el NÚMERO de alerta.
            //
            // La de arriba es la URL de detalle, y solo sirve mientras haya una
            // sola procedencia. Desde el 19-09-2026 hay dos: la extensión del
            // navegador manda la ficha de digemid.minsa.gob.pe y el servicio
            // digemid-alerts-api manda la de gob.pe, porque el portal veta por
            // ASN a la nube. Misma alerta, dos URLs, dos filas.
            //
            // `alert_hash` no vale para esto: se calcula con la URL del PDF,
            // que también difiere entre las dos procedencias.
            //
            // Lo que no cambia es «ALERTA DIGEMID Nº 109-2026». Se comprueba
            // ANTES de construir el detalle porque eso analiza el PDF entero:
            // saltarlo aquí ahorra el trabajo, no solo la fila duplicada.
            $numeroPrevio = self::numeroDeAlerta($listingTitle) ?: self::numeroDeAlerta($urlDetalle);
            if ($numeroPrevio !== null && $this->yaExisteElNumero($numeroPrevio)) {
                continue;
            }

            try {
                $detail = $this->buildDetailFromProvided(
                    $detailHtml,
                    $listingTitle,
                    is_string($pdfBase64) ? $pdfBase64 : null
                );
            } catch (\Throwable $e) {
                $errors[] = "Detalle {$urlDetalle}: " . $e->getMessage();
                continue;
            }

            // Segunda pasada: el título del listado no siempre trae el número,
            // el PDF sí. Se comprueba con lo que salió del documento antes de
            // insertar, porque es la última oportunidad de no duplicar.
            if ($detail['numero_alerta'] && $this->yaExisteElNumero($detail['numero_alerta'])) {
                continue;
            }

            [$type, $severity] = $this->classifyDigemidTitle($detail['titulo']);

            // Un aviso puede afectar VARIOS lotes (tabla con varias filas): se
            // guardan todos en "lot" separados por coma para bloquearlos y
            // mostrarlos todos; "affected_lot" conserva el primero.
            $allLots = $this->normalizeLotList($detail['analysis']['affected_lots'] ?? [], $detail['analysis']['affected_lot'] ?? null);

            $id = DB::table('digemid_alerts')->insertGetId([
                'code'                  => $detail['numero_alerta'] ? 'ALERTA DIGEMID Nº ' . $detail['numero_alerta'] : null,
                'title'                 => $detail['titulo'],
                'product'               => null,
                'active'                => null,
                'lot'                   => $allLots ? implode(', ', $allLots) : null,
                'affected_lot'          => $allLots[0] ?? null,
                'affected_product_code' => self::comoTexto($detail['analysis']['affected_product_code'] ?? null),
                'type'                  => $type,
                'severity'              => $severity,
                'status'                => 'activa',
                'source'                => 'DIGEMID-INGEST',
                'published_at'          => $detail['fecha_publicacion'],
                'url'                   => $detail['url_pdf_original'] ?: $urlDetalle,
                'pdf_url'               => $detail['url_pdf'] ?: null,
                'pdf_text'              => $detail['pdf_text'] ?? null,
                'pdf_base64'            => $detail['pdf_base64'] ?? null,
                'pdf_analysis_json'     => isset($detail['analysis']) ? json_encode($detail['analysis'], JSON_UNESCAPED_UNICODE) : null,
                'action'                => $marker,
                'alert_hash'            => $detail['alert_hash'] ?? null,
                'created_at'            => now(),
                'updated_at'            => now(),
            ]);
            $imported++;

            if ($autoBlock) {
                $alert    = DB::table('digemid_alerts')->where('id', $id)->first();
                $blocked += $this->applyAlertToProducts($alert);
            }
        }

        return ['imported' => $imported, 'blocked' => $blocked, 'errors' => $errors];
    }

    // ─────────────────────────────────────────────────────────────────────────
    // RETIROS DEL MERCADO / baja de registro sanitario (ConsultaRetiro.aspx)
    // Se guardan en la MISMA tabla digemid_alerts con source='DIGEMID-RETIRO'
    // para reutilizar el bloqueo de lote en el POS.
    // ─────────────────────────────────────────────────────────────────────────

    /** GET /digemid-retiros — lista de retiros con conteo de afectados en inventario. */
    public function retiros()
    {
        $rows = DB::table('digemid_alerts')
            ->where('source', 'DIGEMID-RETIRO')
            ->orderByDesc('published_at')
            ->orderByDesc('id')
            ->get();

        $seen = [];
        $rows = $rows->filter(function ($a) use (&$seen) {
            $key = trim((string) ($a->action ?: $a->code ?: $a->title));
            if ($key === '') return true;
            if (isset($seen[$key])) return false;
            $seen[$key] = true;
            return true;
        })->values();

        // Conteo de inventario afectado en UNA sola query agrupada (evita N+1:
        // antes se consultaba product_lots por cada retiro). Acotado a la botica.
        $allLots = [];
        foreach ($rows as $a) {
            foreach ($this->splitLots($a->lot ?? '') as $l) $allLots[] = $l;
        }
        try {
            $lotCounts = $this->retiroLotCounts($allLots);
        } catch (\Throwable $e) {
            $lotCounts = []; // no tumbar el listado si la query agrupada falla
        }

        $enriched = $rows->map(function ($alert) use ($lotCounts) {
            // Columnas pesadas fuera del listado (el detalle cacheado vive en
            // pdf_analysis_json y se sirve aparte por /digemid-retiros/{id}/detail).
            $base = array_diff_key((array) $alert, array_flip(['pdf_analysis_json', 'pdf_base64', 'pdf_text']));
            // has_detail: hay detalle cacheado listo para abrir al instante.
            $bag = json_decode((string) ($alert->pdf_analysis_json ?? ''), true);
            $base['has_detail'] = is_array($bag) && ! empty($bag['detail']);

            try {
                $lots = $this->splitLots($alert->lot ?? '');
                if ($lots) {
                    // local_affected = lotes CON stock → riesgo real de venta (rojo).
                    // local_present  = lotes registrados aunque agotados (informativo).
                    $conStock = 0; $presentes = 0;
                    foreach ($lots as $l) {
                        $hit = $lotCounts[strtoupper($l)] ?? null;
                        if (! $hit) continue;
                        $conStock  += $hit['con_stock'];
                        $presentes += $hit['total'];
                    }
                    $base['local_affected'] = $conStock;
                    $base['local_present']  = $presentes;
                } elseif ($alert->product) {
                    $q = DB::table('products')->where('name', 'ilike', '%' . $alert->product . '%');
                    $this->applyTenant($q, '', 'products');
                    $base['local_affected'] = $q->count();
                } else {
                    $base['local_affected'] = 0;
                }
            } catch (\Throwable $e) {
                $base['local_affected'] = 0; // ante cualquier error, degradar el conteo (no tumbar la lista)
            }
            return $base;
        });

        return response()->json($enriched);
    }

    /**
     * POST /digemid-retiros/ingest  { grid_html, auto_block? }
     * Recibe el HTML de la grilla #gvRetiroProducto que la extensión/userscript
     * descargó de ConsultaRetiro.aspx (IP residencial). Parsea, guarda con
     * source='DIGEMID-RETIRO' y bloquea los lotes presentes en inventario.
     */
    public function ingestRetiros(Request $request)
    {
        $autoBlock = $request->boolean('auto_block', true);
        $html = (string) $request->input('grid_html', '');
        if (trim($html) === '') {
            return response()->json(['ok' => false, 'message' => 'Falta grid_html.'], 422);
        }

        $items = $this->parseRetirosGrid($html);
        $imported = 0; $blocked = 0; $skipped = 0;

        foreach ($items as $it) {
            $cod = $it['nro'];
            $loteFull = (string) $it['lote'];
            // Llave natural: Nº de retiro + lote (truncado; la columna action es acotada).
            $marker = 'Retiro: ' . $cod . '|' . mb_substr($loteFull, 0, 200);
            if (DB::table('digemid_alerts')->where('action', $marker)->exists()) { $skipped++; continue; }

            // El lote se GUARDA cortado a 255 (un retiro puede traer decenas de
            // lotes), pero se BLOQUEAN todos usando la lista completa.
            $loteStore = $loteFull;
            if (mb_strlen($loteStore) > 255) {
                $loteStore = mb_substr($loteStore, 0, 255);
                $cut = mb_strrpos($loteStore, ',');
                if ($cut) $loteStore = mb_substr($loteStore, 0, $cut);
            }
            $firstLote = trim(explode(',', $loteFull)[0] ?? '');

            [$type, $severity] = $this->classifyRetiroMotivo($it['motivo']);
            try {
                $id = DB::table('digemid_alerts')->insertGetId([
                    'code'                  => 'RETIRO Nº ' . $cod,
                    'title'                 => mb_substr((trim($it['producto'] . ($it['ff'] ? ' — ' . $it['ff'] : '')) ?: ('Retiro ' . $cod)), 0, 240),
                    'product'               => $it['producto'] ? mb_substr($it['producto'], 0, 240) : null,
                    'active'                => null,
                    'lot'                   => $loteStore ?: null,
                    'affected_lot'          => $firstLote ?: null,
                    'affected_product_code' => $it['rs'] ? mb_substr($it['rs'], 0, 120) : null,
                    'type'                  => $type,
                    'severity'              => $severity,
                    'status'                => 'activa',
                    'source'                => 'DIGEMID-RETIRO',
                    'published_at'          => $it['fecha'],
                    'url'                   => mb_substr($it['url'], 0, 250),
                    'action'                => mb_substr($marker, 0, 250),
                    'created_at'            => now(),
                    'updated_at'            => now(),
                ]);
                $imported++;
                if ($autoBlock && $loteFull !== '') {
                    // Se pasa el producto y el registro sanitario, no solo el lote:
                    // DigemidMatch los necesita para confirmar que el lote es
                    // de ESTE producto y no de otro con el mismo número.
                    $blocked += $this->applyAlertToProducts((object) [
                        'lot'                   => $loteFull,
                        'code'                  => 'RETIRO Nº ' . $cod,
                        'product'               => $it['producto'] ?: null,
                        'title'                 => $it['producto'] ?: null,
                        'affected_product_code' => $it['rs'] ?: null,
                        'active'                => null,
                        'company_id'            => null,
                    ]);
                }
            } catch (\Throwable $e) {
                Log::warning('ingestRetiros fila ' . $cod . ': ' . $e->getMessage());
            }
        }

        return response()->json([
            'ok'       => true,
            // `parsed` = filas que traía la grilla (nuevas + repetidas). El
            // navegador pagina hasta que llega 0: así sabe que se acabó el
            // listado sin adivinar cuántas páginas hay.
            'parsed'   => count($items),
            'imported' => $imported,
            'blocked'  => $blocked,
            'skipped'  => $skipped,
            'message'  => $imported > 0
                ? "Se importaron {$imported} retiro(s)." . ($blocked > 0 ? " Se bloquearon {$blocked} lote(s) en inventario." : '')
                : ($skipped > 0 ? 'Sin retiros nuevos (ya estaban).' : 'No se hallaron retiros en la grilla.'),
        ]);
    }

    /** CodRetiro de una alerta (desde la URL guardada o el código "RETIRO Nº ...."). */
    private function retiroCod(object $alert): string
    {
        if (! empty($alert->url) && preg_match('/CodRetiro=(\d+)/i', (string) $alert->url, $m)) return $m[1];
        return preg_replace('/\D+/', '', (string) ($alert->code ?? ''));
    }

    /** Lee el "bag" JSON de un retiro (detalle cacheado + sugerencia IA conviven aquí). */
    private function retiroBag(object $alert): array
    {
        if (empty($alert->pdf_analysis_json)) return [];
        $j = json_decode((string) $alert->pdf_analysis_json, true);
        return is_array($j) ? $j : [];
    }

    /**
     * Guarda el "bag" JSON del RETIRO (reusa pdf_analysis_json, vacía en retiros —
     * sin cambio de esquema). El WHERE fuerza source='DIGEMID-RETIRO': jamás puede
     * pisar el pdf_analysis_json de una ALERTA (que guarda el análisis IA del PDF).
     */
    private function saveRetiroBag($id, array $bag): void
    {
        if (! Schema::hasColumn('digemid_alerts', 'pdf_analysis_json')) return;
        DB::table('digemid_alerts')
            ->where('id', $id)
            ->where('source', 'DIGEMID-RETIRO') // candado: solo filas de retiro
            ->update([
                'pdf_analysis_json' => json_encode($bag, JSON_UNESCAPED_UNICODE),
                'updated_at'        => now(),
            ]);
    }

    /**
     * [año, número] de una alerta a partir de su código/título ("ALERTA DIGEMID
     * Nº 79-2026" → [2026, 79]). Devuelve [0,0] si no se puede leer (alertas
     * manuales), que caen al final y se ordenan entre sí por fecha.
     */
    private function alertSeq(object $a): array
    {
        $txt = (string) ($a->code ?: $a->title ?: '');
        if (preg_match('/(\d{1,4})\s*-\s*(\d{4})/', $txt, $m)) {
            return [(int) $m[2], (int) $m[1]];
        }
        return [0, 0];
    }

    /** Acota una consulta a la botica actual (mismo patrón que ProductController). */
    private function applyTenant($q, string $alias, string $table): void
    {
        if (! Schema::hasColumn($table, 'company_id')) return; // tabla legado sin multitenancy
        $column = $alias !== '' ? "$alias.company_id" : 'company_id';
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id)) {
            $q->where($column, $tenant->id);
        } else {
            $q->whereRaw('1 = 0'); // sin tenant: no devolver datos de otras boticas
        }
    }

    /**
     * Lotes de MI inventario (product_lots) que coinciden con los lotes del retiro,
     * acotado a la botica actual. Con $withDetail=false devuelve solo el conteo;
     * con true, las filas (producto, lote, stock, vencimiento, bloqueado).
     */
    private function retiroLotRows(object $alert, bool $withDetail = false)
    {
        $lots = $this->splitLots($alert->lot ?? '');
        if (! $lots || ! Schema::hasTable('product_lots')) return $withDetail ? [] : 0;
        $lotCol = Schema::hasColumn('product_lots', 'lot') ? 'lot'
                : (Schema::hasColumn('product_lots', 'lot_number') ? 'lot_number' : null);
        if (! $lotCol) return $withDetail ? [] : 0;

        $upper = array_map('strtoupper', $lots);
        $ph = implode(',', array_fill(0, count($upper), '?'));
        $q = DB::table('product_lots as pl')
            ->join('products as p', 'p.id', '=', 'pl.product_id')
            ->whereRaw("UPPER(TRIM(pl.$lotCol)) IN ($ph)", $upper);
        $this->applyTenant($q, 'p', 'products');

        if (! $withDetail) return $q->count();

        $qtyCol = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available'
                : (Schema::hasColumn('product_lots', 'stock') ? 'stock'
                : (Schema::hasColumn('product_lots', 'qty') ? 'qty' : null));
        $expCol = Schema::hasColumn('product_lots', 'expiry_date') ? 'expiry_date'
                : (Schema::hasColumn('product_lots', 'expiry') ? 'expiry' : null);
        $select = ['p.name as product', "pl.$lotCol as lot"];
        if (Schema::hasColumn('products', 'code')) $select[] = 'p.code as code';
        if ($qtyCol) $select[] = "pl.$qtyCol as stock";
        if ($expCol) $select[] = "pl.$expCol as expiry";
        if (Schema::hasColumn('product_lots', 'status')) $select[] = 'pl.status';
        if (Schema::hasColumn('product_lots', 'quality_status')) $select[] = 'pl.quality_status';

        // orderBy fija el orden → la firma del cache de IA es estable para el mismo inventario.
        return $q->orderBy("pl.$lotCol")->limit(100)->get($select)->map(function ($r) {
            $blocked = (isset($r->status) && in_array($r->status, ['digemid', 'bloqueado', 'rechazado'], true))
                    || (isset($r->quality_status) && $r->quality_status === 'observado');
            return [
                'product' => $r->product,
                'code'    => $r->code ?? null,
                'lot'     => $r->lot,
                'stock'   => isset($r->stock) ? (int) $r->stock : null,
                'expiry'  => $r->expiry ?? null,
                'blocked' => $blocked,
            ];
        })->all();
    }

    /**
     * Conteo de product_lots por lote (UPPER/TRIM) en UNA sola query agrupada,
     * acotado a la botica. Devuelve mapa [LOTE_MAYUS => cantidad] para que el
     * listado de retiros sume sin hacer N+1.
     */
    private function retiroLotCounts(array $allLots): array
    {
        if (! $allLots || ! Schema::hasTable('product_lots')) return [];
        $lotCol = Schema::hasColumn('product_lots', 'lot') ? 'lot'
                : (Schema::hasColumn('product_lots', 'lot_number') ? 'lot_number' : null);
        if (! $lotCol) return [];

        // Un lote retirado solo es un PROBLEMA REAL si además queda stock: si el
        // lote ya se agotó, tenerlo registrado no implica riesgo de venta. Por eso
        // se cuentan por separado los que tienen stock (rojo) y los presentes sin
        // stock (informativo).
        $qtyCol = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available'
                : (Schema::hasColumn('product_lots', 'stock') ? 'stock'
                : (Schema::hasColumn('product_lots', 'qty') ? 'qty' : null));

        $upper = array_values(array_unique(array_map('strtoupper', $allLots)));
        $ph = implode(',', array_fill(0, count($upper), '?'));
        $withStock = $qtyCol ? "SUM(CASE WHEN COALESCE(pl.$qtyCol,0) > 0 THEN 1 ELSE 0 END)" : 'COUNT(*)';
        $q = DB::table('product_lots as pl')
            ->join('products as p', 'p.id', '=', 'pl.product_id')
            ->whereRaw("UPPER(TRIM(pl.$lotCol)) IN ($ph)", $upper)
            ->groupByRaw("UPPER(TRIM(pl.$lotCol))")
            ->selectRaw("UPPER(TRIM(pl.$lotCol)) as k, COUNT(*) as total, {$withStock} as con_stock");
        $this->applyTenant($q, 'p', 'products');

        $map = [];
        foreach ($q->get() as $r) {
            $map[$r->k] = ['total' => (int) $r->total, 'con_stock' => (int) $r->con_stock];
        }
        return $map;
    }

    /**
     * GET /digemid-retiros/{id}/detail
     * Devuelve el detalle enriquecido (ConsultaRetiroDetalle.aspx) si ya está en
     * caché; si no, indica el CodRetiro/URL para que el navegador (extensión) lo
     * baje y lo mande a POST /digemid-retiros/{id}/detail. El EC2 no puede pedirlo
     * (Cloudflare banea su ASN), por eso el fetch lo hace el navegador residencial.
     */
    public function retiroDetail($id)
    {
        $alert = DB::table('digemid_alerts')->where('id', $id)->where('source', 'DIGEMID-RETIRO')->first();
        if (! $alert) return response()->json(['message' => 'Retiro no encontrado.'], 404);

        $cod = $this->retiroCod($alert);
        $url = 'https://www.digemid.minsa.gob.pe/ConsultasWeb/RetiroProductoMercado/ConsultaRetiroDetalle.aspx?CodRetiro=' . $cod;

        $bag = $this->retiroBag($alert);
        $cached = ! empty($bag['detail']) ? $bag['detail'] : null;

        return response()->json([
            'cached'         => $cached !== null,
            'detail'         => $cached,
            'cod'            => $cod,
            'url'            => $url,
            // Productos de MI inventario con este lote (dato local, siempre disponible).
            'local_products' => $this->retiroLotRows($alert, true),
        ]);
    }

    /**
     * POST /digemid-retiros/{id}/detail  { detail_html }
     * Recibe el HTML de ConsultaRetiroDetalle.aspx que bajó el navegador, lo
     * parsea, lo cachea (reusa la columna pdf_analysis_json, vacía en retiros —
     * sin cambio de esquema) y, si la grilla no tenía lote pero el detalle sí,
     * registra y bloquea esos lotes en el POS.
     */
    public function ingestRetiroDetail(Request $request, $id)
    {
        $alert = DB::table('digemid_alerts')->where('id', $id)->where('source', 'DIGEMID-RETIRO')->first();
        if (! $alert) return response()->json(['message' => 'Retiro no encontrado.'], 404);

        $html = (string) $request->input('detail_html', '');
        if (trim($html) === '') return response()->json(['ok' => false, 'message' => 'Falta detail_html.'], 422);

        $detail = $this->parseRetiroDetalle($html);
        if (empty($detail['nro'])) {
            return response()->json(['ok' => false, 'message' => 'DIGEMID no devolvió el detalle (puede estar temporalmente no disponible).'], 422);
        }

        $blocked = 0;
        try {
            // Merge en el bag para no pisar una sugerencia IA ya cacheada.
            $bag = $this->retiroBag($alert);
            $bag['detail'] = $detail;
            $bag['detail_cached_at'] = now()->toDateTimeString();
            $this->saveRetiroBag($id, $bag);

            // Si la grilla no trajo lote pero el detalle sí, regístralo y bloquéalo (pura protección extra).
            $detailLots = array_values(array_filter(array_map(
                fn ($l) => trim((string) ($l['lote'] ?? '')),
                $detail['lotes'] ?? []
            )));
            $gridHadLot = trim((string) ($alert->lot ?? '')) !== '';
            if ($detailLots && ! $gridHadLot) {
                // Se reutiliza la alerta ya guardada para conservar producto y
                // registro sanitario, que es lo que identifica al producto.
                $blocked = $this->applyAlertToProducts((object) [
                    'lot'                   => implode(',', $detailLots),
                    'code'                  => $alert->code ?? null,
                    'product'               => $alert->product ?? null,
                    'title'                 => $alert->title ?? null,
                    'affected_product_code' => $alert->affected_product_code ?? null,
                    'active'                => $alert->active ?? null,
                    'company_id'            => $alert->company_id ?? null,
                ]);
                DB::table('digemid_alerts')->where('id', $id)->update([
                    'lot'          => mb_substr(implode(',', $detailLots), 0, 255),
                    'affected_lot' => mb_substr($detailLots[0], 0, 250),
                    'updated_at'   => now(),
                ]);
            }
        } catch (\Throwable $e) {
            Log::warning('ingestRetiroDetail ' . $id . ': ' . $e->getMessage());
        }

        return response()->json(['ok' => true, 'detail' => $detail, 'blocked' => $blocked]);
    }

    /**
     * POST /digemid-retiros/{id}/ai-advice
     * Genera con IA (Gemini, misma cadena que el resto) un mensaje corto y cálido
     * de la mascota Eule para el boticario, aprovechando el retiro + los productos
     * afectados de SU inventario. Cachea por firma (retiro+inventario) para no
     * regenerar en cada apertura; si la IA no está disponible, usa una plantilla.
     */
    public function retiroAiAdvice($id)
    {
        $alert = DB::table('digemid_alerts')->where('id', $id)->where('source', 'DIGEMID-RETIRO')->first();
        if (! $alert) return response()->json(['message' => 'Retiro no encontrado.'], 404);

        $products = $this->retiroLotRows($alert, true);
        $affected = count($products);
        $sig = md5(($alert->type ?? '') . '|' . json_encode(array_map(
            fn ($p) => [$p['lot'], $p['stock'], $p['blocked']],
            $products
        )));

        // Cache: misma sugerencia si el retiro y el inventario afectado no cambiaron.
        $bag = $this->retiroBag($alert);
        if (isset($bag['ai_advice']) && ($bag['ai_advice']['sig'] ?? null) === $sig && ! empty($bag['ai_advice']['message'])) {
            return response()->json([
                'message'  => $bag['ai_advice']['message'],
                'ai'       => (bool) ($bag['ai_advice']['ai'] ?? false),
                'affected' => $affected,
            ]);
        }

        $msg  = $this->askGeminiText($this->buildRetiroAdvicePrompt($alert, $products));
        $isAi = $msg !== null && $msg !== '';
        if (! $isAi) $msg = $this->fallbackAdvice($alert, $products);
        $msg = mb_substr($msg, 0, 400);

        try {
            $bag['ai_advice'] = ['message' => $msg, 'ai' => $isAi, 'sig' => $sig, 'at' => now()->toDateTimeString()];
            $this->saveRetiroBag($id, $bag);
        } catch (\Throwable $e) {
            Log::warning('retiroAiAdvice cache ' . $id . ': ' . $e->getMessage());
        }

        return response()->json(['message' => $msg, 'ai' => $isAi, 'affected' => $affected]);
    }

    /** Arma el prompt para la sugerencia de la mascota (retiro + inventario afectado). */
    private function buildRetiroAdvicePrompt(object $alert, array $products): string
    {
        $producto = $alert->product ?: ($alert->title ?: 'el producto');
        $motivo   = $alert->type ?: 'retiro del mercado';
        $rs       = $alert->affected_product_code ?: '—';

        if ($products) {
            $lines = [];
            foreach (array_slice($products, 0, 8) as $p) {
                $lines[] = '- lote ' . $p['lot'] . ' (stock ' . ($p['stock'] ?? '?') . ($p['blocked'] ? ', ya bloqueado en el POS' : '') . ')';
            }
            $inv = "El boticario SÍ TIENE este producto en su inventario:\n" . implode("\n", $lines)
                 . "\nEstos lotes ya se bloquearon automáticamente en su Punto de Venta.";
        } else {
            $inv = 'El boticario NO tiene este lote en su inventario ahora mismo.';
        }

        return "Eres Eule, la mascota asistente (un búho amigable y cercano) de una botica peruana. "
            . "DIGEMID retiró un producto del mercado. Escribe un mensaje MUY CORTO (máximo 3 frases, máximo 45 palabras) "
            . "para el boticario, en español peruano, cálido, claro y que dé confianza, con 1 emoji. Explica el riesgo en "
            . "simple y da UNA acción concreta y útil. No inventes datos que no te di. No uses markdown ni comillas. "
            . "Devuelve SOLO el mensaje.\n\nDATOS:\nProducto: {$producto}\nMotivo del retiro: {$motivo}\n"
            . "Registro sanitario: {$rs}\n{$inv}";
    }

    /** Mensaje de respaldo (sin IA) — determinista, siempre útil. */
    private function fallbackAdvice(object $alert, array $products): string
    {
        $producto = $alert->product ?: ($alert->title ?: 'este producto');
        $motivo   = mb_strtolower($alert->type ?: 'retiro del mercado');
        if ($products) {
            $n = count($products);
            return "¡Atención! 🦉 Tienes {$n} lote(s) de {$producto} que DIGEMID retiró ({$motivo}). "
                . 'Ya los bloqueé en tu Punto de Venta — sepáralos del stock vendible y coordina la devolución con tu proveedor.';
        }
        return "Buenas noticias 🦉: {$producto} fue retirado por DIGEMID ({$motivo}), pero no tienes ese lote en tu inventario. "
            . 'Igual, revísalo antes de comprarle a tus proveedores.';
    }

    /**
     * Parsea la grilla #gvRetiroProducto de ConsultaRetiro.aspx.
     * Columnas: Ver | Nº Retiro | RS | Producto | FF | Lote | Nom.Comercial | Fecha | Motivo | Situación
     */
    private function parseRetirosGrid(string $html): array
    {
        if (preg_match('/<table[^>]*id="[^"]*gvRetiroProducto"[\s\S]*?<\/table>/i', $html, $tm)) {
            $html = $tm[0];
        }
        $out = [];
        if (! preg_match_all('/<tr[\s\S]*?<\/tr>/i', $html, $trs)) return $out;
        foreach ($trs[0] as $tr) {
            if (! preg_match_all('/<td[^>]*>([\s\S]*?)<\/td>/i', $tr, $tds)) continue;
            $cells = array_map(function ($c) {
                return trim(html_entity_decode(strip_tags(preg_replace('/\s+/', ' ', $c)), ENT_QUOTES | ENT_HTML5));
            }, $tds[1]);
            if (count($cells) < 9) continue;

            $nro = '';
            if (preg_match('/consultaDetalleRetiro\(\s*[\'"]?(\d+)/i', $tr, $mm)) $nro = $mm[1];
            if ($nro === '') $nro = preg_replace('/\D+/', '', $cells[1] ?? '');
            if (! $nro) continue; // salta encabezado/paginación

            $lote = strtoupper(trim((string) ($cells[5] ?? ''), " \t\n\r\0\x0B*-—."));
            if ($lote === '' || $lote === 'NBSP' || strtoupper($lote) === 'SIN DATO') $lote = '';

            $fecha = null;
            if (preg_match('#(\d{2})/(\d{2})/(\d{4})#', (string) ($cells[7] ?? ''), $fm)) {
                $fecha = "{$fm[3]}-{$fm[2]}-{$fm[1]}";
            }

            $out[] = [
                'nro'       => $nro,
                'rs'        => $cells[2] ?? '',
                'producto'  => $cells[3] ?? '',
                'ff'        => $cells[4] ?? '',
                'lote'      => $lote,
                'comercial' => $cells[6] ?? '',
                'fecha'     => $fecha,
                'motivo'    => $cells[8] ?? '',
                'situacion' => $cells[9] ?? '',
                'url'       => 'https://www.digemid.minsa.gob.pe/ConsultasWeb/RetiroProductoMercado/ConsultaRetiroDetalle.aspx?CodRetiro=' . $nro,
            ];
        }
        return $out;
    }

    /** Extrae el texto de un <span/label id="ID"> del detalle (o null si vacío/placeholder). */
    private function rdLabel(string $html, string $id): ?string
    {
        // id="[^"]*ID" tolera prefijos ASP.NET (ctl00_..._lblX) si algún día los emiten.
        if (! preg_match('/id="[^"]*' . preg_quote($id, '/') . '"[^>]*>(.*?)<\//is', $html, $m)) return null;
        $v = html_entity_decode(strip_tags($m[1]), ENT_QUOTES | ENT_HTML5);
        $v = trim(preg_replace('/\s+/', ' ', $v));
        // Trata como vacío los placeholders de sólo puntuación (".", "-", "--", …).
        if ($v === '' || preg_replace('/[\s.\-–—]+/u', '', $v) === '') return null;
        return $v;
    }

    /**
     * Parsea la ventana de detalle ConsultaRetiroDetalle.aspx?CodRetiro=N.
     * Devuelve la info del retiro, del producto/titular y la tabla de lotes con
     * su fecha de vencimiento (gvLote). Si la página no trae lblNumRetiro (error
     * 500 temporal de DIGEMID), 'nro' viene null y el caller lo ignora.
     */
    private function parseRetiroDetalle(string $html): array
    {
        $out = [
            'nro'           => $this->rdLabel($html, 'lblNumRetiro'),
            'expediente'    => $this->rdLabel($html, 'lblExpediente'),
            'situacion'     => $this->rdLabel($html, 'lblSituacion'),
            'motivo'        => $this->rdLabel($html, 'lblMotivo'),
            'est_nombre'    => $this->rdLabel($html, 'lblEstNomCom'),
            'est_direccion' => $this->rdLabel($html, 'lblEstDireccion'),
            'est_razon'     => $this->rdLabel($html, 'lblEstRazSoc'),
            'rs'            => $this->rdLabel($html, 'lblRS'),
            'producto'      => $this->rdLabel($html, 'lblProducto'),
            'presentacion'  => $this->rdLabel($html, 'lblPresentacion'),
            'forma'         => $this->rdLabel($html, 'lblFF'),
            'tit_nombre'    => $this->rdLabel($html, 'lblRetNomCom'),
            'tit_razon'     => $this->rdLabel($html, 'lblRetRazSoc'),
            'lotes'         => [],
        ];

        if (preg_match('/<table[^>]*id="[^"]*gvLote"[\s\S]*?<\/table>/i', $html, $tm)
            && preg_match_all('/<tr[\s\S]*?<\/tr>/i', $tm[0], $trs)) {
            foreach ($trs[0] as $tr) {
                if (stripos($tr, '<th') !== false) continue; // cabecera
                if (! preg_match_all('/<td[^>]*>([\s\S]*?)<\/td>/i', $tr, $tds)) continue;
                $c = array_map(function ($x) {
                    return trim(html_entity_decode(strip_tags(preg_replace('/\s+/', ' ', $x)), ENT_QUOTES | ENT_HTML5));
                }, $tds[1]);
                $lote = $c[1] ?? '';
                // Salta vacíos, placeholders y una eventual cabecera renderizada con <td>.
                if ($lote === '' || in_array(mb_strtoupper($lote), ['SIN DATO', 'LOTE', 'N° DE LOTE', 'NRO. LOTE'], true)) continue;
                $out['lotes'][] = ['lote' => $lote, 'vencimiento' => ($c[2] ?? '') ?: null];
            }
        }

        return $out;
    }

    /** Clasifica el motivo del retiro en [tipo, severidad]. */
    private function classifyRetiroMotivo(string $motivo): array
    {
        $m = mb_strtoupper($motivo);
        if (str_contains($m, 'CANCELAD'))   return ['Registro sanitario cancelado', 'alta'];
        if (str_contains($m, 'VENCID'))     return ['Registro sanitario vencido', 'alta'];
        if (str_contains($m, 'NO CONFORME')) return ['Retiro por control de calidad', 'alta'];
        if (str_contains($m, 'VOLUNTARIO')) return ['Retiro voluntario', 'media'];
        if (str_contains($m, 'AUTORIDAD') || str_contains($m, 'REQUERIMIENTO')) return ['Retiro por requerimiento', 'alta'];
        return ['Retiro del mercado', 'alta'];
    }

    /**
     * Igual que scrapeDigemidDetail() pero a partir del HTML y el PDF que ya
     * bajó el navegador residencial (no se toca DIGEMID desde el servidor). Si
     * el userscript no adjuntó el PDF, se intenta bajarlo server-side como
     * último recurso (suele fallar por el baneo, y en ese caso queda sin PDF).
     */
    /**
     * Saca «109-2026» de un texto. null si no hay nada reconocible.
     *
     * Mismo patrón que `parseDetailHtml`, aquí como método propio para poder
     * usarlo antes de analizar el PDF y para poder probarlo suelto.
     */
    public static function numeroDeAlerta(?string $texto): ?string
    {
        if (! $texto) return null;
        // El punto puede ir ANTES de la ordinal —gob.pe escribe «N.º 100 - 2026»—
        // o después. Con el patrón que solo admitía «Nº 100», las alertas que
        // llegan por gob.pe no daban número y se colaban duplicadas.
        if (! preg_match('/[Nn]\s*\.?\s*[°ºo]?\s*\.?\s*(\d{1,4})\s*[-–]\s*(\d{4})/u', $texto, $m)) {
            // Segundo intento: la ruta o el nombre del fichero, donde el
            // separador es un guion y el año puede ir en dos cifras
            // («alerta-digemid-n-109-2026», «alerta_109-26.pdf»).
            if (preg_match('/alerta[-_ ]?(?:digemid[-_ ]?)?n?[o°º]?[-_ ](\d{1,4})[-_](\d{2,4})/iu', $texto, $m2)) {
                return self::normalizarNumero($m2[1], $m2[2]);
            }

            return null;
        }

        // Sin ceros a la izquierda: «N.º 076» y «N.º 76» son la misma alerta y
        // llegan escritas de las dos formas según la procedencia.
        return self::normalizarNumero($m[1], $m[2]);
    }

    /** «076» y «2026» -> «76-2026». Un año de dos cifras se expande a 20xx. */
    private static function normalizarNumero(string $numero, string $anio): string
    {
        $a = (int) $anio;
        if ($a < 100) $a += 2000;

        return ((int) $numero) . '-' . $a;
    }

    /**
     * ¿Ya está esa alerta, venga de donde venga?
     *
     * Los retiros quedan fuera: viven en esta misma tabla con
     * source = 'DIGEMID-RETIRO' y su numeración es otra, así que compararlos
     * escondería retiros legítimos.
     */
    private function yaExisteElNumero(string $numero): bool
    {
        return DB::table('digemid_alerts')
            ->where('code', 'ALERTA DIGEMID Nº ' . $numero)
            ->where(function ($w) {
                $w->whereNull('source')->orWhere('source', '<>', 'DIGEMID-RETIRO');
            })
            ->exists();
    }

    private function buildDetailFromProvided(string $html, string $tituloListado, ?string $pdfBase64): array
    {
        [$titulo, $urlPdf, $fecha, $numero] = $this->parseDetailHtml($html, $tituloListado);

        $pdfText  = null;
        $pdfB64   = null;
        $analysis = null;
        $minioUrl = null;

        if ($pdfBase64 !== null && trim($pdfBase64) !== '') {
            $binary = base64_decode($this->stripDataUri($pdfBase64), true);
            if ($binary !== false && $binary !== '') {
                [$pdfText, $pdfB64, $analysis, $minioUrl] = $this->analyzePdfBinary(
                    $binary,
                    $urlPdf ?: 'ingest://pdf',
                    $titulo,
                    $numero
                );
            }
        } elseif ($urlPdf) {
            try {
                [$pdfText, $pdfB64, $analysis, $minioUrl] = $this->downloadAndAnalyzePdf($urlPdf, $titulo, $numero);
            } catch (\Throwable $e) {
                Log::info('Digemid ingest: PDF no adjuntado y descarga server-side falló: ' . $e->getMessage());
            }
        }

        return [
            'titulo'            => $titulo,
            'url_pdf'           => $minioUrl ?: $urlPdf,
            'url_pdf_original'  => $urlPdf,
            'fecha_publicacion' => $fecha,
            'numero_alerta'     => $numero,
            'pdf_text'          => $pdfText,
            'pdf_base64'        => $pdfB64,
            'analysis'          => $analysis,
            'alert_hash'        => hash('sha256', strtolower(trim($titulo)) . '|' . strtolower(trim((string) $numero)) . '|' . strtolower(trim((string) $urlPdf))),
        ];
    }

    /** Quita el prefijo "data:...;base64," si el navegador mandó un data URI. */
    private function stripDataUri(string $b64): string
    {
        if (str_starts_with($b64, 'data:') && ($comma = strpos($b64, ',')) !== false) {
            return substr($b64, $comma + 1);
        }
        return $b64;
    }

    /**
     * Headers de navegador real — el WAF de DIGEMID responde 403 a peticiones
     * con User-Agent/Accept genéricos (verificado contra el sitio real).
     */
    private function digemidHttp()
    {
        return Http::timeout(20)->withHeaders([
            'User-Agent' => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
                . '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            'Accept' => 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
            'Accept-Language' => 'es-PE,es;q=0.9,en;q=0.8',
            'Referer' => 'https://www.digemid.minsa.gob.pe/',
        ]);
    }

    /**
     * GET con reintentos ante 429 (rate limit del WAF de DIGEMID). Con el
     * volumen de páginas que trae "Sincronizar ahora" es fácil gatillarlo,
     * así que se reintenta con espera creciente antes de darse por vencido.
     */
    private function digemidGet(string $url)
    {
        $attempts = 3;
        $delaySeconds = 3;
        $response = null;

        for ($i = 1; $i <= $attempts; $i++) {
            $response = $this->digemidHttp()->get($url);
            if ($response->status() !== 429) {
                return $response;
            }
            if ($i < $attempts) {
                sleep($delaySeconds);
                $delaySeconds *= 2;
            }
        }

        return $response;
    }

    /**
     * Escanea el listado público de alertas y devuelve [['titulo'=>..,'url_detalle'=>..], ...]
     * únicos, en el orden en que aparecen en el HTML.
     */
    private function scrapeDigemidListing(int $pages): array
    {
        $baseUrl = env(
            'DIGEMID_ALERTS_URL',
            'https://www.digemid.minsa.gob.pe/webDigemid/publicaciones/alertas-modificaciones/alertas/'
        );

        $found = [];
        $seen  = [];

        for ($page = 1; $page <= $pages; $page++) {
            $url = $page <= 1 ? $baseUrl : rtrim($baseUrl, '/') . '/page/' . $page . '/';
            $response = $this->digemidGet($url);
            if (! $response->successful()) {
                throw new \RuntimeException("No se pudo cargar el listado DIGEMID (HTTP {$response->status()}).");
            }

            foreach ($this->parseListingHtml($response->body()) as $entry) {
                if (isset($seen[$entry['url_detalle']])) {
                    continue;
                }
                $seen[$entry['url_detalle']] = true;
                $found[] = $entry;
            }
        }

        return $found;
    }

    /**
     * Extrae [['titulo'=>..,'url_detalle'=>..], ...] del HTML del listado de
     * alertas. Aislado de scrapeDigemidListing() para poder reutilizarlo tanto
     * con el HTML que baja el servidor (sync) como con el que baja el navegador
     * residencial del boticario (ingestPlan) — este último es la única forma de
     * leer DIGEMID sin caer en el baneo por ASN de Cloudflare.
     */
    private function parseListingHtml(string $html): array
    {
        $found = [];
        $seen  = [];

        // Enlaces a detalle: /alertas-modificaciones/<año>/<slug>/
        if (preg_match_all('#<a[^>]+href=["\']([^"\']*\/alertas-modificaciones\/\d{4}\/[^"\']+\/?)["\'][^>]*>(.*?)</a>#is', $html, $matches, PREG_SET_ORDER)) {
            foreach ($matches as $m) {
                $href   = html_entity_decode($m[1]);
                $titulo = trim(html_entity_decode(strip_tags($m[2])));
                if (! $titulo || isset($seen[$href])) {
                    continue;
                }
                $seen[$href] = true;
                $found[] = ['titulo' => $titulo, 'url_detalle' => $href];
            }
        }

        return $found;
    }

    /**
     * Entra al detalle de una alerta y extrae título real, PDF adjunto y fecha.
     */
    private function scrapeDigemidDetail(string $urlDetalle, string $tituloListado): array
    {
        $response = $this->digemidGet($urlDetalle);
        if (! $response->successful()) {
            throw new \RuntimeException("HTTP {$response->status()}");
        }

        [$titulo, $urlPdf, $fecha, $numero] = $this->parseDetailHtml($response->body(), $tituloListado);

        $pdfText = null;
        $pdfBase64 = null;
        $analysis = null;
        $minioUrl = null;
        if ($urlPdf) {
            [$pdfText, $pdfBase64, $analysis, $minioUrl] = $this->downloadAndAnalyzePdf($urlPdf, $titulo, $numero);
        }

        return [
            'titulo'            => $titulo,
            'url_pdf'           => $minioUrl ?: $urlPdf,
            'url_pdf_original'  => $urlPdf,
            'fecha_publicacion' => $fecha,
            'numero_alerta'     => $numero,
            'pdf_text'          => $pdfText,
            'pdf_base64'        => $pdfBase64,
            'analysis'          => $analysis,
            'alert_hash'        => hash('sha256', strtolower(trim($titulo)) . '|' . strtolower(trim((string) $numero)) . '|' . strtolower(trim((string) $urlPdf))),
        ];
    }

    /**
     * Extrae [titulo, urlPdf, fecha, numero] del HTML de la página de detalle.
     * Aislado de scrapeDigemidDetail() para reutilizarlo con el HTML que baja
     * el servidor (sync) y con el que baja el navegador residencial (ingest).
     */
    private function parseDetailHtml(string $html, string $tituloListado): array
    {
        $titulo = $tituloListado;
        if (preg_match('#<h1[^>]*>(.*?)</h1>#is', $html, $m)) {
            $titulo = trim(html_entity_decode(strip_tags($m[1])));
        }

        $urlPdf = null;
        if (preg_match('#<a[^>]+href=["\']([^"\']+\.pdf)["\']#i', $html, $m)) {
            $href = html_entity_decode($m[1]);
            $urlPdf = str_starts_with($href, 'http') ? $href : 'https://www.digemid.minsa.gob.pe' . $href;
        }

        $fecha = null;
        if (preg_match('#<meta[^>]+property=["\']article:published_time["\'][^>]+content=["\']([^"\']+)["\']#i', $html, $m)) {
            $fecha = substr($m[1], 0, 10);
        } elseif (preg_match('#<time[^>]+datetime=["\']([^"\']+)["\']#i', $html, $m)) {
            $fecha = substr($m[1], 0, 10);
        }

        $numero = null;
        if (preg_match('/[Nn][°ºo]\s*(\d+\s*-\s*\d{4})/u', $titulo, $m)) {
            $numero = preg_replace('/\s+/', '', $m[1]);
        }

        return [$titulo, $urlPdf, $fecha, $numero];
    }

    private function downloadAndAnalyzePdf(string $urlPdf, string $titulo, ?string $numero): array
    {
        $response = $this->digemidGet($urlPdf);
        if (! $response->successful()) {
            throw new \RuntimeException("No se pudo descargar el PDF ({$response->status()}).");
        }

        return $this->analyzePdfBinary($response->body(), $urlPdf, $titulo, $numero);
    }

    /**
     * Analiza los BYTES de un PDF (ya descargados, sea por el servidor o por el
     * navegador residencial): extrae texto, corre el análisis heurístico/Gemini
     * y lo sube a MinIO. Devuelve [texto, base64, analysis, keyMinio].
     */
    private function analyzePdfBinary(string $binary, string $urlPdf, string $titulo, ?string $numero): array
    {
        $base64 = base64_encode($binary);
        $text = $this->extractPdfText($binary);
        $analysis = $this->analyzePdfText($titulo, $numero, $text, $urlPdf);
        $minioUrl = $this->uploadPdfToMinio($binary, $urlPdf, $numero);

        return [$text, $base64, $analysis, $minioUrl];
    }

    /**
     * Sube el PDF descargado a MinIO (mismo bucket que certificados y
     * adjuntos del resto de la app) para que quede guardado en nuestra
     * propia infraestructura y no dependa de que digemid.minsa.gob.pe siga
     * arriba o accesible. El bucket es privado (igual que los certificados
     * SUNAT), así que se sirve a través de GET /digemid-alerts/{id}/pdf
     * (ver método pdf()) en vez de exponer una URL pública de MinIO — un
     * endpoint público habría expuesto también los certificados del mismo
     * bucket. Devuelve la KEY del objeto (no una URL), o null si falla.
     */
    private function uploadPdfToMinio(string $binary, string $urlPdf, ?string $numero): ?string
    {
        $slug = $numero ? preg_replace('/[^A-Za-z0-9\-]/', '', $numero) : substr(hash('sha256', $urlPdf), 0, 12);
        $path = 'digemid/' . date('Y') . '/alerta-' . $slug . '-' . substr(hash('sha256', $urlPdf), 0, 8) . '.pdf';

        try {
            Storage::disk('s3')->put($path, $binary, 'private');
            return $path;
        } catch (\Throwable $e) {
            Log::warning('Digemid: no se pudo subir el PDF a MinIO, se usa la URL original: ' . $e->getMessage());
            return null;
        }
    }

    /**
     * Sirve el PDF de una alerta. Si se subió a MinIO, lo transmite desde ahí
     * (el bucket es privado, así que este endpoint autenticado es la única
     * forma de verlo); si no, redirige a la URL original de DIGEMID.
     */
    public function pdf($id)
    {
        $alert = DB::table('digemid_alerts')->where('id', $id)->first();
        if (! $alert || empty($alert->pdf_url)) {
            return response()->json(['message' => 'Esta alerta no tiene PDF adjunto.'], 404);
        }

        // Valor histórico: si ya guardaba una URL externa completa (http…),
        // redirige tal cual. Si es una key de MinIO (sin esquema), la sirve.
        if (str_starts_with($alert->pdf_url, 'http')) {
            return redirect()->away($alert->pdf_url);
        }

        try {
            if (! Storage::disk('s3')->exists($alert->pdf_url)) {
                return response()->json(['message' => 'El PDF ya no está disponible en el almacenamiento.'], 404);
            }
            $binary = Storage::disk('s3')->get($alert->pdf_url);
            $filename = str_replace('"', '', $alert->code ?: ('alerta-digemid-' . $id)) . '.pdf';
            return response($binary, 200, [
                'Content-Type' => 'application/pdf',
                'Content-Disposition' => 'inline; filename="' . $filename . '"',
            ]);
        } catch (\Throwable $e) {
            Log::error('Digemid pdf(): ' . $e->getMessage());
            return response()->json(['message' => 'No se pudo obtener el PDF: ' . $e->getMessage()], 500);
        }
    }

    private function extractPdfText(string $binary): ?string
    {
        $tmp = tempnam(sys_get_temp_dir(), 'digemid_pdf_');
        if ($tmp === false) {
            return null;
        }
        file_put_contents($tmp, $binary);

        try {
            if (class_exists(\Smalot\PdfParser\Parser::class)) {
                $parser = new \Smalot\PdfParser\Parser();
                return trim((string) $parser->parseFile($tmp)->getText());
            }
        } catch (\Throwable $e) {
            Log::warning('Digemid PDF parser failed: ' . $e->getMessage());
        } finally {
            @unlink($tmp);
        }

        return null;
    }

    private function analyzePdfText(string $titulo, ?string $numero, ?string $text, string $urlPdf): array
    {
        $text = trim((string) $text);
        $prompt = "Analiza esta ALERTA de DIGEMID (Perú) y devuelve SOLO un JSON válido con las claves: "
            . "affected_products (array de nombres comerciales), affected_lots (array con los NÚMEROS DE LOTE afectados, tal cual, ej. \"Z23-969\", \"20200343\"), "
            . "affected_product_code (registro sanitario si aparece, o null), alert_type, severity (\"alta\"|\"media\"|\"baja\"), summary, recommended_action. "
            . "IMPORTANTE: el/los número(s) de lote casi siempre vienen en una TABLA (columnas como NOMBRE DEL PRODUCTO, Nº DE LOTE, REGISTRO SANITARIO, FECHA DE VENCIMIENTO); "
            . "extrae TODOS los lotes de la columna de lote y NO confundas el lote con el registro sanitario ni con la fecha de vencimiento. "
            . "Si no hay lote, usa []. Responde solo con el JSON, sin texto adicional. Texto de la alerta:\n" . mb_substr($text, 0, 12000);

        $result = [
            'summary' => null,
            'recommended_action' => null,
            'alert_type' => null,
            'severity' => null,
            'affected_products' => [],
            'affected_lots' => [],
            'affected_lot' => null,
            'affected_product_code' => null,
            'source' => 'heuristic',
            'pdf_url' => $urlPdf,
        ];

        $heuristicLots = $this->extractLotsFromPdfText($text);
        if ($heuristicLots) {
            $result['affected_lots'] = $heuristicLots;
            $result['affected_lot'] = $heuristicLots[0];
        }
        if (preg_match('/\b(?:c[oó]digo|codigo)\s*(?:DIGEMID)?[:\s\-]*([A-Z0-9\-]{4,})/iu', $text, $m)) {
            $result['affected_product_code'] = trim($m[1]);
        }

        if (env('GEMINI_API_KEY')) {
            // askGeminiForPdfAnalysis ya maneja la cadena de modelos y captura
            // sus propios errores (devuelve null si todo falla), así que aquí
            // no hace falta try/catch: si falla, se conservan los lotes del
            // heurístico y la extracción no se cae.
            $gemini = $this->askGeminiForPdfAnalysis($prompt);
            if (is_array($gemini)) {
                // La IA entiende la tabla mejor que el regex, así que sus lotes
                // ganan — pero si no devolvió ninguno, NO se pisan los del
                // heurístico con un array vacío.
                $aiLots = array_values(array_filter(array_map(
                    fn ($l) => strtoupper(trim((string) $l, " \t\n\r\0\x0B*.")),
                    (array) ($gemini['affected_lots'] ?? [])
                ), fn ($l) => $l !== ''));
                if ($aiLots) {
                    $gemini['affected_lots'] = $aiLots;
                } else {
                    unset($gemini['affected_lots']);
                }
                $result = array_merge($result, array_filter($gemini, fn ($v) => $v !== null && $v !== '' && $v !== []));
                $result['source'] = 'gemini';
            }
        }

        // El campo singular affected_lot (que usa el insert para bloquear el
        // lote) debe quedar sincronizado con el primer lote hallado por
        // cualquier vía (IA o heurístico).
        if (empty($result['affected_lot']) && ! empty($result['affected_lots'])) {
            $result['affected_lot'] = $result['affected_lots'][0];
        }

        $result['summary'] = $result['summary'] ?: Str::limit(preg_replace('/\s+/', ' ', $text), 280);
        $result['recommended_action'] = $result['recommended_action'] ?: 'Revisar PDF y bloquear lotes/productos relacionados.';
        $result['alert_type'] = $result['alert_type'] ?: 'Alerta sanitaria';
        $result['severity'] = $result['severity'] ?: 'media';

        return $result;
    }

    /**
     * Extrae el/los número(s) de lote reales del texto del PDF.
     *
     * Los PDFs de DIGEMID traen una tabla con encabezado "NOMBRE LOTE FECHA
     * DE VENCIMIENTO ..." que al extraerse a texto plano queda como líneas
     * sueltas — un regex ingenuo tipo "LOTE\s*(.+)" termina capturando la
     * palabra "FECHA" o "REGISTRO" (el siguiente encabezado), no el lote
     * real. En cambio, casi todas las alertas de producto falsificado
     * incluyen una frase explícita tipo "El lote 20702534 corresponde a…",
     * que es mucho más confiable. Se prioriza esa frase; el fallback
     * genérico descarta palabras de encabezado conocidas.
     */
    private function extractLotsFromPdfText(string $text): array
    {
        $lots = [];

        // 1) Patrón confiable: "el lote XXXXX corresponde/pertenece/es…"
        if (preg_match_all('/\bel\s+lote\s+([A-Z0-9][A-Z0-9\-\/\*]{2,17})\s+(?:corresponde|pertenece|es\s|fue)/iu', $text, $m)) {
            foreach ($m[1] as $candidate) {
                $lots[] = strtoupper(trim($candidate, " \t\n\r\0\x0B*"));
            }
        }

        // 2) Patrón "Lote N.º XXXXX" / "Lote: XXXXX" / "Lote Nº XXXXX"
        if (!$lots && preg_match_all('/\bLote\s*(?:N[°ºo]?\.?)?\s*[:\-]\s*([A-Z0-9][A-Z0-9\-\/\*]{2,17})/iu', $text, $m)) {
            foreach ($m[1] as $candidate) {
                $lots[] = strtoupper(trim($candidate, " \t\n\r\0\x0B*"));
            }
        }

        // 3) TABLA: el caso real más común. Las alertas de DIGEMID traen el
        // lote dentro de una tabla cuyo encabezado incluye "LOTE" (p. ej.
        // "Nº DE LOTE" o "NOMBRE LOTE"), pero el VALOR aparece varias líneas
        // más abajo, tras el nombre del producto — un "LOTE\s+(token)" ingenuo
        // captura la siguiente palabra del encabezado ("REGISTRO"), no el lote.
        // Aquí se busca, a partir del encabezado, el primer token con pinta de
        // lote real (mayúsculas + al menos un dígito, que no sea fecha, año ni
        // palabra de encabezado). Ejemplos reales: "Z23-969", "20200343".
        if (!$lots) {
            $lots = array_merge($lots, $this->extractLotsFromTable($text));
        }

        return array_values(array_unique($lots));
    }

    /**
     * Extrae lote(s) de la tabla de la alerta. Ancla en el encabezado "LOTE"
     * (en MAYÚSCULAS, como aparece en el encabezado de tabla) y toma el primer
     * candidato válido que aparece después. Devuelve como máximo el primero
     * (el más fiable): la IA se encarga de los casos multi-lote, esto es el
     * respaldo cuando la IA no está disponible.
     */
    private function extractLotsFromTable(string $text): array
    {
        // Encabezado de columna de lote en mayúsculas ("… LOTE …").
        if (! preg_match('/\bLOTE\b/u', $text, $mm, PREG_OFFSET_CAPTURE)) {
            return [];
        }
        $after = substr($text, $mm[0][1] + strlen($mm[0][0]));

        $headerWords = ['FECHA', 'REGISTRO', 'VENCIMIENTO', 'NOMBRE', 'PRODUCTO', 'FABRICANTE',
            'PAIS', 'PAÍS', 'DEPARTAMENTO', 'DIRECCION', 'DIRECCIÓN', 'LABORATORIO', 'SANITARIO',
            'PRESENTACION', 'PRESENTACIÓN', 'MARCA', 'DOSIS', 'TITULAR', 'RESULTADOS', 'ANALITICOS',
            'ANALÍTICOS', 'INTERVENCION', 'INTERVENCIÓN', 'INCAUTACION', 'INCAUTACIÓN', 'MEDIATO', 'INMEDIATO'];
        $months = 'ENE|FEB|MAR|ABR|MAY|JUN|JUL|AGO|SET|SEP|OCT|NOV|DIC';

        if (preg_match_all('/\b([A-Z0-9][A-Z0-9\-\/]{3,17})\*?/u', $after, $cands)) {
            foreach ($cands[1] as $cand) {
                $c = strtoupper(trim($cand, " \t\n\r\0\x0B*.-/"));
                if ($c === '' || ! preg_match('/\d/', $c)) continue;               // debe tener dígito
                if (in_array($c, $headerWords, true)) continue;                    // no encabezados
                if (preg_match('/^(19|20)\d{2}$/', $c)) continue;                  // no años sueltos
                if (preg_match('/^(?:' . $months . ')-?\d{2,4}$/', $c)) continue;  // no "FEB-2028"
                if (preg_match('/^\d{1,2}[-\/]\d{2,4}$/', $c)) continue;           // no "02-2028"
                return [$c]; // primer candidato válido = el lote real
            }
        }

        return [];
    }

    /**
     * Análisis del PDF por IA con la MISMA cadena de modelos que el resto del
     * sistema (ver EuleController / DiagnosticNlpController): se intenta primero
     * el modelo flash-lite y, si falla o no da texto, se reintenta con gemma;
     * si la GEMINI_API_KEY principal falla del todo (cuota agotada — que es
     * justo lo que pasó con gemini-2.0-flash), se reintenta la misma cadena con
     * GEMINI_API_KEY_FALLBACK si hay una configurada. Devuelve el JSON parseado
     * o null (en cuyo caso el heurístico de regex cubre el lote).
     */
    /**
     * Igual que askGeminiForPdfAnalysis pero devuelve TEXTO plano (no JSON) — para
     * mensajes en lenguaje natural (la sugerencia de la mascota). Misma cadena de
     * modelos y clave de respaldo. Null si no hay API key o todos fallan.
     */
    private function askGeminiText(string $prompt): ?string
    {
        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey === '') return null;

        $model         = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $fallbackModel = env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it');

        $text = $this->callGeminiModel($model, $apiKey, $prompt)
             ?? $this->callGeminiModel($fallbackModel, $apiKey, $prompt);

        if (! $text) {
            $fallbackKey = env('GEMINI_API_KEY_FALLBACK');
            if ($fallbackKey) {
                $text = $this->callGeminiModel($model, (string) $fallbackKey, $prompt)
                     ?? $this->callGeminiModel($fallbackModel, (string) $fallbackKey, $prompt);
            }
        }
        if (! $text) return null;

        $text = trim($text);
        $text = preg_replace('/^```(?:\w+)?\s*/m', '', $text);
        $text = preg_replace('/\s*```$/m', '', $text);
        $text = trim($text, " \t\n\r\"'");
        return $text !== '' ? $text : null;
    }

    private function askGeminiForPdfAnalysis(string $prompt): ?array
    {
        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey === '') {
            return null;
        }

        $model         = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $fallbackModel = env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it');

        $text = $this->callGeminiModel($model, $apiKey, $prompt)
             ?? $this->callGeminiModel($fallbackModel, $apiKey, $prompt);

        if (! $text) {
            $fallbackKey = env('GEMINI_API_KEY_FALLBACK');
            if ($fallbackKey) {
                $text = $this->callGeminiModel($model, (string) $fallbackKey, $prompt)
                     ?? $this->callGeminiModel($fallbackModel, (string) $fallbackKey, $prompt);
            }
        }

        if (! $text) {
            return null;
        }

        // Limpia posibles ```json … ``` que a veces devuelve el modelo.
        $text = preg_replace('/^```(?:json)?\s*/m', '', trim($text));
        $text = preg_replace('/\s*```$/m', '', $text);
        $decoded = json_decode(trim($text), true);
        return is_array($decoded) ? $decoded : ['summary' => $text];
    }

    /**
     * Llama a un modelo Gemini/Gemma puntual y devuelve el texto crudo, o null
     * si falla — para encadenar modelo primario y de respaldo con "??".
     */
    private function callGeminiModel(string $model, string $apiKey, string $prompt): ?string
    {
        try {
            $response = Http::timeout(30)
                ->withHeaders(['Content-Type' => 'application/json'])
                ->post(
                    "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$apiKey}",
                    [
                        'contents'         => [[
                            'role'  => 'user',
                            'parts' => [['text' => $prompt]],
                        ]],
                        // Config simple (sin responseMimeType/thinkingConfig):
                        // gemma los ignora o falla con ellos. El prompt ya exige JSON.
                        'generationConfig' => [
                            'temperature'     => 0.1,
                            'maxOutputTokens' => 800,
                        ],
                    ]
                );

            if (! $response->successful()) {
                Log::warning("Digemid Gemini model {$model} HTTP {$response->status()}");
                return null;
            }

            return $response->json('candidates.0.content.parts.0.text') ?: null;
        } catch (\Throwable $e) {
            Log::warning("Digemid Gemini model {$model} exception: " . $e->getMessage());
            return null;
        }
    }

    /**
     * Clasificación heurística de severidad/tipo a partir del título.
     */
    private function classifyDigemidTitle(string $titulo): array
    {
        $t = mb_strtolower($titulo);
        if (str_contains($t, 'falsific')) return ['Producto falsificado', 'alta'];
        if (str_contains($t, 'retiro') || str_contains($t, 'retirar')) return ['Retiro del mercado', 'alta'];
        if (str_contains($t, 'cuarentena') || str_contains($t, 'suspensi') || str_contains($t, 'prohibi')) return ['Suspensión / cuarentena', 'alta'];
        return ['Alerta sanitaria', 'media'];
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Privados
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Aplica el bloqueo de una alerta a los productos locales que coincidan.
     * Retorna el número de productos afectados.
     */
    /**
     * Normaliza la lista de lotes del análisis (IA/regex) a un arreglo limpio y
     * sin duplicados; si viene vacía, usa el lote simple de respaldo.
     */
    /**
     * Lo que va a una columna de texto tiene que ser texto.
     *
     * `analysis` lo produce un modelo de lenguaje a partir del PDF, y su
     * contrato es una sugerencia: cuando el documento trae varios registros
     * sanitarios, `affected_product_code` ha vuelto como ARREGLO. Metido tal
     * cual en el insert, PostgreSQL responde «Array to string conversion» y la
     * alerta se pierde — el 19-09-2026 así se quedaron fuera dos alertas sin
     * que nadie supiera por qué.
     */
    private static function comoTexto($v, int $max = 120): ?string
    {
        if ($v === null || $v === '') return null;
        if (is_array($v)) {
            $v = implode(', ', array_filter(array_map(
                fn ($x) => is_scalar($x) ? trim((string) $x) : null,
                $v
            )));
        }
        if (! is_scalar($v)) return null;
        $v = trim((string) $v);

        return $v === '' ? null : mb_substr($v, 0, $max);
    }

    private function normalizeLotList($lots, ?string $fallback = null): array
    {
        $out = [];
        foreach ((array) $lots as $l) {
            $l = trim((string) $l, " \t\n\r\0\x0B*.");
            if ($l !== '' && strtoupper($l) !== 'SIN DATO'
                && ! in_array(strtoupper($l), array_map('strtoupper', $out), true)) {
                $out[] = $l;
            }
        }
        if (! $out && $fallback !== null) {
            $f = trim((string) $fallback, " \t\n\r\0\x0B*.");
            if ($f !== '' && strtoupper($f) !== 'SIN DATO') $out[] = $f;
        }
        return $out;
    }

    /** Lee la columna `lot` (uno o varios lotes separados por coma) como arreglo. */
    private function splitLots(?string $lot): array
    {
        return array_values(array_filter(
            array_map('trim', explode(',', (string) $lot)),
            fn ($l) => $l !== '' && strtoupper($l) !== 'SIN DATO'
        ));
    }

    private function applyAlertToProducts(object $alert): int
    {
        // Un aviso puede afectar VARIOS lotes (columna `lot` con varios separados
        // por coma). El bloqueo queda acotado a ESOS lotes (product_lots) y no a
        // todo el producto — un producto puede tener otros lotes en buen estado
        // que sí se pueden seguir vendiendo. El POS (FEFO en SaleController)
        // excluye lotes con status digemid/bloqueado/rechazado al asignar stock.
        $lots = $this->splitLots($alert->lot ?? '');

        if ($lots) {
            if (! Schema::hasTable('product_lots')) {
                return 0;
            }

            $lotUpdate = [
                'digemid_alert' => true,
                'status'        => 'digemid',
                'updated_at'    => now(),
            ];
            if (Schema::hasColumn('product_lots', 'quality_status')) {
                $lotUpdate['quality_status'] = 'observado';
            }

            // EL LOTE ACOTA; EL PRODUCTO CONFIRMA.
            //
            // Antes se bloqueaba TODO lote con ese número, de cualquier
            // producto y de cualquier empresa. Los números de lote no son
            // únicos entre laboratorios, así que el 2026-08-27 en Botica Lima
            // los 5 lotes bloqueados eran falsos —47 unidades vendibles fuera
            // de circulación— y en la instancia demo el bloqueo de una botica
            // alcanzó a otras cinco. Cero aciertos entre los dos.
            //
            // Se usa el MISMO criterio que el aviso de WhatsApp (DigemidMatch):
            // si divergieran, el mensaje diría una cosa y el mostrador haría
            // otra.
            $candidatos = DB::table('product_lots as pl')
                ->join('products as p', 'p.id', '=', 'pl.product_id')
                ->whereIn(DB::raw('UPPER(TRIM(pl.lot))'), array_map('strtoupper', $lots));

            // Un retiro nacional (company_id nulo) alcanza a todas las boticas
            // que tengan el producto — es lo correcto. Pero si la alerta es de
            // UNA empresa, no puede tocar el stock de las demás.
            if (! empty($alert->company_id) && Schema::hasColumn('products', 'company_id')) {
                $candidatos->where('p.company_id', $alert->company_id);
            }

            $rsCol = Schema::hasColumn('products', 'sanitary_registry') ? 'p.sanitary_registry'
                   : (Schema::hasColumn('products', 'rs') ? 'p.rs' : "''");

            $filas = $candidatos
                ->selectRaw("pl.id, p.name as nombre, {$rsCol} as rs")
                ->limit(5000)
                ->get();

            $ids = [];
            foreach ($filas as $f) {
                if (\App\Support\DigemidMatch::coincide($alert, (string) $f->nombre, $f->rs)) {
                    $ids[] = $f->id;
                }
            }
            if (! $ids) return 0;

            return DB::table('product_lots')->whereIn('id', $ids)->update($lotUpdate);
        }

        // Sin lote identificable (recall por nombre/principio activo sin
        // lote específico): no hay granularidad para bloquear un lote en
        // particular, así que el bloqueo aplica al producto completo.
        $query = DB::table('products');
        if (! empty($alert->product)) {
            $query->where('name', 'ilike', '%' . $alert->product . '%');
        } elseif (! empty($alert->active)) {
            $query->where('chemical_compound', 'ilike', '%' . $alert->active . '%');
        } else {
            return 0;
        }

        return $query->update([
            'digemid_alert' => true,
            'status'        => 'digemid',
            'alert_code'    => $alert->code ?? null,
            'updated_at'    => now(),
        ]);
    }

    /**
     * Inverso de applyAlertToProducts(): libera el lote/producto que la
     * alerta había bloqueado. Compartido por destroy() (al eliminar la
     * alerta) y toggle() (al desactivar el bloqueo sin borrar la alerta).
     */
    private function unblockAlertProducts(object $alert): int
    {
        $lots = $this->splitLots($alert->lot ?? '');

        if ($lots && Schema::hasTable('product_lots')) {
            $lotUpdate = [
                'digemid_alert' => false,
                'status'        => 'ok',
                'updated_at'    => now(),
            ];
            if (Schema::hasColumn('product_lots', 'quality_status')) {
                $lotUpdate['quality_status'] = 'aprobado';
            }
            $unblocked = 0;
            foreach ($lots as $l) {
                $unblocked += DB::table('product_lots')
                    ->whereRaw('UPPER(TRIM(lot)) = ?', [strtoupper($l)])
                    ->update($lotUpdate);
            }
            return $unblocked;
        }

        $unblocked = 0;
        $products = DB::table('products')->where('alert_code', $alert->code)->get();
        foreach ($products as $product) {
            DB::table('products')->where('id', $product->id)->update([
                'digemid_alert' => false,
                'status'        => 'activo',
                'alert_code'    => null,
                'updated_at'    => now(),
            ]);
            $unblocked++;
        }
        return $unblocked;
    }

}
