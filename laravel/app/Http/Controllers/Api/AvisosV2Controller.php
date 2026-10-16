<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Avisos\Cola;
use App\Support\Avisos\FacturaWhatsApp;
use App\Support\Avisos\V2;
use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Avisos por WhatsApp v2 — lo que añade la app del Hub sobre la v1.
 *
 * El canal, la vinculación, el catálogo y la cola siguen siendo los de
 * {@see AvisosController}: esta clase solo sirve las pantallas nuevas (reglas,
 * lista blanca, nodos del menú, conversaciones, facturas por foto y la
 * bitácora con filtros). Cada acción exige la app ACTIVA: con la v2 pausada,
 * la pantalla vuelve a la v1 y estas rutas responden 409 en vez de escribir
 * reglas que nadie aplicaría.
 */
class AvisosV2Controller extends Controller
{
    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    /** @return array{0:?int,1:?\Illuminate\Http\JsonResponse} */
    private function empresa(): array
    {
        $tid = $this->tenantId();
        if (! $tid) return [null, response()->json(['message' => 'Empresa no resuelta.'], 400)];
        if (! V2::activa($tid)) {
            return [null, response()->json([
                'message' => 'La app «Avisos por WhatsApp v2» no está activa: se está usando la versión clásica.',
                'v2'      => false,
            ], 409)];
        }
        return [$tid, null];
    }

    private static function digitos($n): string
    {
        return preg_replace('/\D/', '', (string) $n);
    }

    /** Inicio del día de hoy en Lima, expresado en UTC (la base guarda UTC). */
    private static function hoyUtc(): \Illuminate\Support\Carbon
    {
        return now('America/Lima')->startOfDay()->utc();
    }

    // ═════════════════════════════════════════════════════════════════════
    // Reglas del canal
    // ═════════════════════════════════════════════════════════════════════

    public function estado(Request $request)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        $hoy = self::hoyUtc();
        $n = fn (string $t, callable $f) => Schema::hasTable($t) ? (int) $f(DB::table($t)->where('company_id', $tid)) : 0;

        return response()->json([
            'v2'     => true,
            'reglas' => V2::reglas($tid),
            'bot_lee' => V2::hayBotQueLee($tid),
            'resumen' => [
                'clientes_con_celular' => Schema::hasTable('customers') && Schema::hasColumn('customers', 'phone')
                    ? (int) DB::table('customers')->where('company_id', $tid)->whereRaw("length(regexp_replace(coalesce(phone,''), '\\D', '', 'g')) >= 9")->count()
                    : 0,
                'lista_blanca'         => $n('whatsapp_lista_blanca', fn ($q) => $q->count()),
                'recibidos_hoy'        => $n('whatsapp_inbox', fn ($q) => $q->where('recibido_at', '>=', $hoy)->count()),
                'enviados_hoy'         => $n('whatsapp_queue', fn ($q) => $q->where('estado', 'enviado')->where('enviado_at', '>=', $hoy)->count()),
                'facturas_pendientes'  => $n('whatsapp_facturas_foto', fn ($q) => $q->where('estado', 'pendiente')->count()),
                'conversaciones_humano' => $n('whatsapp_conversaciones', fn ($q) => $q->where('estado', 'humano')->count()),
            ],
        ]);
    }

    public function reglas(Request $request)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        try {
            $r = V2::guardarReglas($tid, (array) $request->all());
        } catch (\InvalidArgumentException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
        return response()->json(['ok' => true, 'reglas' => $r]);
    }

    // ═════════════════════════════════════════════════════════════════════
    // Lista blanca
    // ═════════════════════════════════════════════════════════════════════

    public function listaBlanca(Request $request)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;
        return response()->json(['items' => DB::table('whatsapp_lista_blanca')->where('company_id', $tid)->orderBy('nombre')->orderBy('id')->get()]);
    }

    public function listaBlancaGuardar(Request $request, $id = null)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        $nombre = mb_substr(trim((string) $request->input('nombre', '')), 0, 120) ?: null;
        $nota   = mb_substr(trim((string) $request->input('nota', '')), 0, 200) ?: null;

        if ($id !== null) {
            $ok = DB::table('whatsapp_lista_blanca')->where('company_id', $tid)->where('id', (int) $id)
                ->update(['nombre' => $nombre, 'nota' => $nota, 'updated_at' => now()]);
            if (! $ok) return response()->json(['message' => 'Número no encontrado.'], 404);
            return $this->listaBlanca($request);
        }

        $numero = WhatsApp::normalizar((string) $request->input('numero', ''));
        if (! $numero) {
            return response()->json(['message' => 'Ese número no parece un celular válido. Escríbelo con los 9 dígitos o con el 51 delante.'], 422);
        }
        if (DB::table('whatsapp_lista_blanca')->where('company_id', $tid)->where('numero', $numero)->exists()) {
            return response()->json(['message' => 'Ese número ya está en la lista.'], 422);
        }
        DB::table('whatsapp_lista_blanca')->insert([
            'company_id' => $tid, 'numero' => $numero, 'nombre' => $nombre, 'nota' => $nota,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        return $this->listaBlanca($request);
    }

    public function listaBlancaQuitar(Request $request, $id)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;
        DB::table('whatsapp_lista_blanca')->where('company_id', $tid)->where('id', (int) $id)->delete();
        return $this->listaBlanca($request);
    }

    // ═════════════════════════════════════════════════════════════════════
    // Menú de nodos
    // ═════════════════════════════════════════════════════════════════════

    private function nodosDe(int $tid): array
    {
        return DB::table('whatsapp_menu_nodos')->where('company_id', $tid)
            ->orderByRaw('padre_id NULLS FIRST')->orderBy('orden')->orderBy('id')->get()
            ->map(function ($n) {
                $n->parametros = json_decode((string) ($n->parametros ?? '{}'), true) ?: new \stdClass();
                $n->activo = (bool) $n->activo;
                return $n;
            })->all();
    }

    public function nodos(Request $request)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;
        V2::sembrarNodos($tid);
        return response()->json([
            'nodos'  => $this->nodosDe($tid),
            'tipos'  => V2::TIPOS_ACCION,
            'menu_activo' => (bool) V2::reglas($tid)['menu_activo'],
        ]);
    }

    public function nodoGuardar(Request $request, $id = null)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        $etiqueta = mb_substr(trim((string) $request->input('etiqueta', '')), 0, 80);
        $tipo     = (string) $request->input('tipo_accion', 'texto');
        $quien    = (string) $request->input('quien_ve', 'todos');
        $padre    = $request->input('padre_id');
        $padre    = $padre === null || $padre === '' ? null : (int) $padre;
        $param    = (array) $request->input('parametros', []);

        if ($etiqueta === '') return response()->json(['message' => 'Escribe cómo se llama la opción.'], 422);
        if (! in_array($tipo, V2::TIPOS_ACCION, true)) return response()->json(['message' => 'Tipo de acción desconocido.'], 422);
        if (! in_array($quien, V2::QUIEN_VE, true)) return response()->json(['message' => '«Quién la ve» no es válido.'], 422);

        if ($padre !== null) {
            $p = DB::table('whatsapp_menu_nodos')->where('company_id', $tid)->where('id', $padre)->first();
            if (! $p || $p->tipo_accion !== 'submenu') return response()->json(['message' => 'Solo se anidan opciones dentro de un submenú.'], 422);
            // Dos niveles como máximo: un tercero ya no se recorre desde el teléfono.
            if ($p->padre_id !== null) return response()->json(['message' => 'Máximo dos niveles: un submenú no puede ir dentro de otro submenú.'], 422);
            if ($id !== null && (int) $id === $padre) return response()->json(['message' => 'Una opción no puede ir dentro de sí misma.'], 422);
        }
        if ($tipo !== 'submenu' && $id !== null
            && DB::table('whatsapp_menu_nodos')->where('company_id', $tid)->where('padre_id', (int) $id)->exists()) {
            return response()->json(['message' => 'Esta opción tiene opciones dentro: muévelas o bórralas antes de cambiarle el tipo.'], 422);
        }

        // Solo se guardan los parámetros que el tipo usa.
        $limpios = [];
        if (in_array($tipo, ['texto', 'humano', 'pedido', 'stock', 'submenu', 'ubicacion'], true)) {
            $limpios['texto'] = mb_substr(trim((string) ($param['texto'] ?? '')), 0, 1000);
        }
        if ($tipo === 'ubicacion') $limpios['mapa'] = mb_substr(trim((string) ($param['mapa'] ?? '')), 0, 300);
        if ($tipo === 'texto' && $limpios['texto'] === '') {
            return response()->json(['message' => 'Escribe la respuesta: una opción de texto sin texto contesta en blanco.'], 422);
        }

        $campos = [
            'etiqueta'    => $etiqueta,
            'tipo_accion' => $tipo,
            'quien_ve'    => $quien,
            'padre_id'    => $padre,
            'parametros'  => json_encode($limpios, JSON_UNESCAPED_UNICODE),
            'activo'      => $request->has('activo') ? $request->boolean('activo') : true,
            'updated_at'  => now(),
        ];

        if ($id !== null) {
            $ok = DB::table('whatsapp_menu_nodos')->where('company_id', $tid)->where('id', (int) $id)->update($campos);
            if (! $ok) return response()->json(['message' => 'Opción no encontrada.'], 404);
        } else {
            $orden = (int) DB::table('whatsapp_menu_nodos')->where('company_id', $tid)
                ->when($padre === null, fn ($q) => $q->whereNull('padre_id'), fn ($q) => $q->where('padre_id', $padre))
                ->max('orden');
            DB::table('whatsapp_menu_nodos')->insert($campos + ['company_id' => $tid, 'orden' => $orden + 1, 'created_at' => now()]);
        }
        return response()->json(['ok' => true, 'nodos' => $this->nodosDe($tid)]);
    }

    public function nodoQuitar(Request $request, $id)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;
        // Borrar un submenú se lleva sus opciones: dejarlas huérfanas las
        // escondería sin avisar.
        DB::table('whatsapp_menu_nodos')->where('company_id', $tid)->where('padre_id', (int) $id)->delete();
        DB::table('whatsapp_menu_nodos')->where('company_id', $tid)->where('id', (int) $id)->delete();
        return response()->json(['ok' => true, 'nodos' => $this->nodosDe($tid)]);
    }

    public function nodosOrden(Request $request)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;
        foreach (array_values((array) $request->input('ids', [])) as $i => $id) {
            DB::table('whatsapp_menu_nodos')->where('company_id', $tid)->where('id', (int) $id)
                ->update(['orden' => $i + 1, 'updated_at' => now()]);
        }
        return response()->json(['ok' => true, 'nodos' => $this->nodosDe($tid)]);
    }

    /** Conversa con el menú como lo haría un cliente, sin enviar nada. */
    public function nodosPreview(Request $request)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        $clave = 'preview:' . (optional($request->user())->id ?? 0);
        if ($request->boolean('reiniciar')) V2::reiniciarSesion($tid, $clave);

        $r = V2::menuResponder($tid, $clave, (string) $request->input('texto', ''), [
            'equipo'  => $request->input('como') === 'equipo',
            'cliente' => $request->input('como', 'cliente') !== 'desconocido',
            'nombre'  => '',
            'simular' => true,
        ]);
        return response()->json([
            'respuestas' => $r['respuestas'] ?? ['(El menú no respondería: el mensaje seguiría hacia el bot de ventas o al aviso del dueño.)'],
            'escalar'    => (bool) ($r['escalar'] ?? false),
        ]);
    }

    /**
     * Manda el menú principal, tal como lo recibiría un cliente, al teléfono
     * del dueño. Es la única forma honesta de saber si los botones SE VEN: el
     * servidor puede aceptarlos y el teléfono no pintarlos, y eso ninguna API
     * lo cuenta.
     */
    public function nodosEnviarPrueba(Request $request)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        $destino = WhatsApp::destino($tid);
        if (! $destino) return response()->json(['message' => 'Falta el teléfono del dueño en el canal.'], 422);
        if (! WhatsApp::config($tid)['enabled']) return response()->json(['message' => 'WhatsApp está apagado para esta empresa.'], 422);

        $clave = 'preview:envio:' . (optional($request->user())->id ?? 0);
        V2::reiniciarSesion($tid, $clave);
        $r = V2::menuResponder($tid, $clave, 'menu', ['equipo' => false, 'cliente' => true, 'simular' => true]);
        $m = $r['respuestas'][0] ?? null;
        if ($m === null) return response()->json(['message' => 'El menú no tiene opciones activas.'], 422);

        $texto = is_array($m) ? (string) $m['texto'] : (string) $m;
        $inter = is_array($m) ? ($m['interactivo'] ?? null) : null;
        Cola::encolar($tid, 'bot', $destino, $texto, null, 24, $inter);
        $fila = DB::table('whatsapp_queue')->where('company_id', $tid)->where('aviso', 'bot')->where('numero', WhatsApp::normalizar($destino))->orderByDesc('id')->first();
        // Hasta 5: si quedaba alguna respuesta del bot en cola, sale antes que esta.
        Cola::drenar(5, 0, 0, $tid, 'bot');
        $fila = $fila ? DB::table('whatsapp_queue')->where('id', $fila->id)->first() : null;

        $enviado = $fila && $fila->estado === 'enviado';
        return response()->json([
            'ok'          => $enviado,
            'interactivo' => (bool) $inter,
            'respaldo'    => $enviado && $inter && ! empty($fila->error),
            'destino'     => $destino,
            'message'     => ! $enviado ? ('No salió: ' . ($fila->error ?? 'sin respuesta del servidor'))
                : (! $inter ? "Menú enviado en texto a {$destino}."
                    : (! empty($fila->error) ? "El servidor no aceptó los botones; salió como texto a {$destino}."
                        : "Menú con botones enviado a {$destino}. Mira tu teléfono: si no ves los botones, usa el formato texto.")),
        ]);
    }

    // ═════════════════════════════════════════════════════════════════════
    // Conversaciones
    // ═════════════════════════════════════════════════════════════════════

    public function conversaciones(Request $request)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        $dias = max(1, min(90, (int) $request->input('dias', 30)));
        $ultimos = DB::select(
            'SELECT DISTINCT ON (numero) id, numero, nombre, texto, tipo, recibido_at, customer_id, '
            . (Schema::hasColumn('whatsapp_inbox', 'descartado') ? 'descartado' : 'NULL AS descartado')
            . ' FROM whatsapp_inbox WHERE company_id = ? AND recibido_at >= ? ORDER BY numero, recibido_at DESC',
            [$tid, now()->subDays($dias)]
        );
        $cuentas = DB::table('whatsapp_inbox')->where('company_id', $tid)->where('recibido_at', '>=', now()->subDays($dias))
            ->selectRaw('numero, count(*) AS n')->groupBy('numero')->pluck('n', 'numero');
        $estados = DB::table('whatsapp_conversaciones')->where('company_id', $tid)->get()->keyBy('numero');

        $items = collect($ultimos)->map(function ($m) use ($cuentas, $estados, $tid) {
            $e = $estados->get($m->numero);
            return [
                'numero'      => $m->numero,
                'nombre'      => $m->nombre,
                'ultimo'      => $m->texto,
                'tipo'        => $m->tipo,
                'recibido_at' => $m->recibido_at,
                'cliente'     => (bool) $m->customer_id,
                'descartado'  => $m->descartado,
                'mensajes'    => (int) ($cuentas[$m->numero] ?? 0),
                'estado'      => V2::conversacionTomada($tid, $m->numero) ? 'humano' : 'bot',
                'tomada_por'  => $e->tomada_por ?? null,
                'lista_blanca' => V2::enListaBlanca($tid, $m->numero),
            ];
        })->sortByDesc('recibido_at')->values()->take(150)->all();

        return response()->json(['items' => $items]);
    }

    public function conversacion(Request $request, string $numero)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        $n = self::digitos($numero);
        $variantes = array_values(array_unique(array_filter([$n, WhatsApp::normalizar($n)])));
        $conCrudo = Schema::hasColumn('whatsapp_inbox', 'mensaje_crudo');

        $entrantes = DB::table('whatsapp_inbox')->where('company_id', $tid)->whereIn('numero', $variantes)
            ->orderByDesc('recibido_at')->limit(100)
            ->get(array_merge(['id', 'texto', 'tipo', 'recibido_at', 'nombre'], $conCrudo ? [DB::raw('(mensaje_crudo IS NOT NULL) AS tiene_adjunto')] : []))
            ->map(fn ($m) => [
                'id' => 'in-' . $m->id, 'inbox_id' => $m->id, 'sentido' => 'entrante', 'texto' => $m->texto, 'tipo' => $m->tipo,
                'at' => $m->recibido_at, 'adjunto' => (bool) ($m->tiene_adjunto ?? false),
            ]);
        $salientes = DB::table('whatsapp_queue')->where('company_id', $tid)->whereIn('numero', $variantes)
            ->orderByDesc('id')->limit(100)->get(['id', 'aviso', 'texto', 'estado', 'error', 'created_at', 'enviado_at'])
            ->map(fn ($m) => [
                'id' => 'out-' . $m->id, 'sentido' => 'saliente', 'texto' => $m->texto, 'aviso' => $m->aviso,
                'estado' => $m->estado, 'error' => $m->error, 'at' => $m->enviado_at ?: $m->created_at,
            ]);

        $mensajes = $entrantes->concat($salientes)->sortBy('at')->values()->all();
        return response()->json([
            'numero'   => $n,
            'estado'   => V2::conversacionTomada($tid, $n) ? 'humano' : 'bot',
            'mensajes' => $mensajes,
        ]);
    }

    public function tomar(Request $request, string $numero)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;
        V2::tomar($tid, $numero, optional($request->user())->id);
        return response()->json(['ok' => true, 'estado' => 'humano']);
    }

    public function devolver(Request $request, string $numero)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;
        V2::devolver($tid, $numero);
        return response()->json(['ok' => true, 'estado' => 'bot']);
    }

    /**
     * Responde una persona. Responder TOMA la conversación: si el bot siguiera
     * contestando encima, el cliente recibiría dos voces a la vez.
     */
    public function responder(Request $request, string $numero)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        $texto = trim((string) $request->input('texto', ''));
        if ($texto === '') return response()->json(['message' => 'Escribe la respuesta.'], 422);
        if (mb_strlen($texto) > 3000) return response()->json(['message' => 'El mensaje es demasiado largo (máximo 3000 caracteres).'], 422);

        $cfg = WhatsApp::config($tid);
        if (! $cfg['enabled']) return response()->json(['message' => 'WhatsApp está apagado para esta empresa.'], 422);

        V2::tomar($tid, $numero, optional($request->user())->id);
        $ok = Cola::encolar($tid, 'respuesta', self::digitos($numero), $texto);
        if (! $ok) return response()->json(['message' => 'No se pudo poner el mensaje en la cola (¿número válido?).'], 422);

        $r = Cola::drenar(1, 0, 0, $tid, 'respuesta');
        return response()->json([
            'ok'      => $r['enviados'] > 0,
            'message' => $r['enviados'] > 0 ? 'Enviado.' : 'Quedó en cola: se reintentará en la próxima pasada.',
        ]);
    }

    /**
     * Borra una conversación: sus entrantes del buzón, el estado bot/persona
     * y las respuestas conversacionales de la cola (bot, respuesta, venta).
     * Los AVISOS del catálogo que salieron a ese número se quedan: son la
     * bitácora de lo que la botica mandó, no la conversación.
     */
    private function borrarConversacion(int $tid, ?string $numero): array
    {
        $variantes = null;
        if ($numero !== null) {
            $n = self::digitos($numero);
            $variantes = array_values(array_unique(array_filter([$n, WhatsApp::normalizar($n)])));
            if (! $variantes) return ['entrantes' => 0, 'salientes' => 0];
        }
        $solo = fn ($q) => $variantes === null ? $q : $q->whereIn('numero', $variantes);

        $entrantes = $solo(DB::table('whatsapp_inbox')->where('company_id', $tid))->delete();
        $salientes = $solo(DB::table('whatsapp_queue')->where('company_id', $tid))
            ->whereIn('aviso', ['bot', 'respuesta', 'venta_wa'])
            ->whereNotIn('estado', ['pendiente', 'enviando'])   // lo que está saliendo, sale
            ->delete();
        if (Schema::hasTable('whatsapp_conversaciones')) {
            $solo(DB::table('whatsapp_conversaciones')->where('company_id', $tid))->delete();
        }
        return ['entrantes' => (int) $entrantes, 'salientes' => (int) $salientes];
    }

    public function conversacionEliminar(Request $request, string $numero)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;
        $r = $this->borrarConversacion($tid, $numero);
        return response()->json(['ok' => true] + $r + ['message' => "Conversación eliminada ({$r['entrantes']} mensajes recibidos)."]);
    }

    /** Borra TODAS las conversaciones de la empresa. Exige confirmar=SI en el cuerpo. */
    public function conversacionesEliminarTodas(Request $request)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;
        if ($request->input('confirmar') !== 'SI') {
            return response()->json(['message' => 'Falta la confirmación: envía confirmar=SI.'], 422);
        }
        $r = $this->borrarConversacion($tid, null);
        Log::info("Avisos v2 [{$tid}]: conversaciones eliminadas por usuario " . (optional($request->user())->id ?? '?') . " ({$r['entrantes']} entrantes, {$r['salientes']} salientes)");
        return response()->json(['ok' => true] + $r + ['message' => "Se eliminaron todas las conversaciones ({$r['entrantes']} mensajes recibidos)."]);
    }

    /** El archivo de un entrante, bajado al vuelo desde el motor de WhatsApp. */
    public function adjunto(Request $request, $inboxId)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        $m = DB::table('whatsapp_inbox')->where('company_id', $tid)->where('id', (int) $inboxId)->first();
        if (! $m || ! $m->wa_id) return response()->json(['message' => 'Mensaje no encontrado.'], 404);
        if (Schema::hasColumn('whatsapp_inbox', 'mensaje_crudo') && empty($m->mensaje_crudo)) {
            return response()->json(['message' => 'Este adjunto ya no está disponible (pasó la retención o su tipo no se acepta).'], 410);
        }

        $medio = WhatsApp::bajarMedia((string) $m->instancia, (string) $m->wa_id);
        if (! $medio) return response()->json(['message' => 'WhatsApp ya no tiene el archivo.'], 410);

        return response(base64_decode($medio['base64']), 200, [
            'Content-Type'  => $medio['mime'] ?: 'application/octet-stream',
            'Cache-Control' => 'private, max-age=600',
        ]);
    }

    // ═════════════════════════════════════════════════════════════════════
    // Facturas por foto
    // ═════════════════════════════════════════════════════════════════════

    public function facturas(Request $request)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        $estado = (string) $request->input('estado', '');
        $items = DB::table('whatsapp_facturas_foto')->where('company_id', $tid)
            ->when($estado !== '', fn ($q) => $q->where('estado', $estado))
            ->orderByDesc('id')->limit(100)->get()
            ->map(function ($f) use ($tid) {
                $f->lectura = json_decode((string) $f->lectura, true) ?: [];
                $f->inbox_id = $f->wa_id ? DB::table('whatsapp_inbox')->where('company_id', $tid)->where('wa_id', $f->wa_id)->value('id') : null;
                return $f;
            });

        return response()->json([
            'items' => $items,
            'modo'  => V2::reglas($tid)['facturas_modo'],
        ]);
    }

    /** Guarda las correcciones del borrador (sin registrarlo todavía). */
    public function facturaEditar(Request $request, $id)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        $f = DB::table('whatsapp_facturas_foto')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $f) return response()->json(['message' => 'Factura no encontrada.'], 404);
        if ($f->estado !== 'pendiente') return response()->json(['message' => 'Solo se corrige un borrador pendiente.'], 422);

        $lectura = array_replace(json_decode((string) $f->lectura, true) ?: [], (array) $request->input('lectura', []));
        DB::table('whatsapp_facturas_foto')->where('id', $f->id)->update([
            'lectura'    => json_encode($lectura, JSON_UNESCAPED_UNICODE),
            'proveedor'  => mb_substr((string) ($lectura['provider'] ?? $f->proveedor), 0, 200) ?: null,
            'documento'  => mb_substr((string) ($lectura['document'] ?? $f->documento), 0, 60) ?: null,
            'total'      => isset($lectura['total']) ? round((float) $lectura['total'], 2) : $f->total,
            'updated_at' => now(),
        ]);
        return response()->json(['ok' => true]);
    }

    public function facturaConfirmar(Request $request, $id)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        // Candado: dos clics seguidos no registran la compra dos veces.
        $tomada = DB::table('whatsapp_facturas_foto')->where('company_id', $tid)->where('id', (int) $id)
            ->where('estado', 'pendiente')->update(['estado' => 'procesando', 'updated_at' => now()]);
        if (! $tomada) return response()->json(['message' => 'Esta factura ya no está pendiente.'], 409);

        $f = DB::table('whatsapp_facturas_foto')->where('id', (int) $id)->first();
        $lectura = json_decode((string) $f->lectura, true) ?: [];

        try {
            $r = FacturaWhatsApp::registrarLectura($tid, $lectura);
        } catch (\Throwable $e) {
            Log::warning("Avisos v2 factura {$id}: " . $e->getMessage());
            $r = ['ok' => false, 'codigo' => null, 'motivo' => $e->getMessage(), 'nuevos' => []];
        }
        // registrar() ata el tenant a mano; se deja como estaba la petición.
        $empresa = DB::table('companies')->find($tid);
        if ($empresa) app()->instance('tenant', $empresa);

        DB::table('whatsapp_facturas_foto')->where('id', $f->id)->update([
            'estado'        => $r['ok'] ? 'registrada' : 'pendiente',
            'codigo_compra' => $r['codigo'] ?? null,
            'motivo'        => $r['ok'] ? null : mb_substr((string) $r['motivo'], 0, 300),
            'revisada_por'  => optional($request->user())->id,
            'revisada_at'   => now(),
            'updated_at'    => now(),
        ]);

        if (! $r['ok']) return response()->json(['message' => 'No se pudo registrar: ' . $r['motivo']], 422);

        // Se le cuenta al que mandó la foto: la dejó en borrador esperando esto.
        try {
            Cola::encolar($tid, 'bot', (string) $f->numero,
                '✅ La factura' . ($f->proveedor ? " de *{$f->proveedor}*" : '') . ' quedó registrada en Compras'
                . ($r['codigo'] ? " (compra {$r['codigo']})" : '') . '.'
                . ($r['nuevos'] ? "\n⚠️ " . count($r['nuevos']) . ' producto(s) nuevo(s) quedaron sin precio de venta.' : ''),
                'factura-ok:' . $f->id, 24);
            app()->terminating(fn () => Cola::drenar(3, 0, 0, $tid, 'bot'));
        } catch (\Throwable $e) {
            // la compra ya está; el acuse es cortesía
        }

        return response()->json(['ok' => true, 'codigo' => $r['codigo'], 'nuevos' => $r['nuevos']]);
    }

    public function facturaDescartar(Request $request, $id)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;
        $ok = DB::table('whatsapp_facturas_foto')->where('company_id', $tid)->where('id', (int) $id)
            ->where('estado', 'pendiente')
            ->update(['estado' => 'descartada', 'revisada_por' => optional($request->user())->id, 'revisada_at' => now(), 'updated_at' => now()]);
        if (! $ok) return response()->json(['message' => 'Esta factura ya no está pendiente.'], 409);
        return response()->json(['ok' => true]);
    }

    // ═════════════════════════════════════════════════════════════════════
    // Bitácora con filtros
    // ═════════════════════════════════════════════════════════════════════

    public function bitacora(Request $request)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        $sentido = (string) $request->input('sentido', 'todos');   // todos | salientes | entrantes
        $estado  = (string) $request->input('estado', '');          // enviado | error | pendiente | descartado | recibido
        $q       = trim((string) $request->input('q', ''));
        $fecha   = (string) $request->input('fecha', '');           // YYYY-MM-DD (Lima)

        $desde = null; $hasta = null;
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $fecha)) {
            $desde = \Illuminate\Support\Carbon::parse($fecha, 'America/Lima')->startOfDay()->utc();
            $hasta = $desde->copy()->addDay();
        }
        $like = $q !== '' ? '%' . str_replace(['%', '_'], ['\%', '\_'], $q) . '%' : null;

        $filas = collect();
        if ($sentido !== 'entrantes' && $estado !== 'recibido') {
            $filas = $filas->concat(DB::table('whatsapp_queue')->where('company_id', $tid)
                ->when($estado !== '', fn ($w) => $estado === 'pendiente' ? $w->whereIn('estado', ['pendiente', 'enviando']) : $w->where('estado', $estado))
                ->when($desde, fn ($w) => $w->where('created_at', '>=', $desde)->where('created_at', '<', $hasta))
                ->when($like, fn ($w) => $w->where(fn ($x) => $x->where('texto', 'ilike', $like)->orWhere('numero', 'ilike', $like)->orWhere('aviso', 'ilike', $like)))
                ->orderByDesc('id')->limit(200)
                ->get(['id', 'aviso', 'numero', 'texto', 'estado', 'intentos', 'error', 'created_at', 'enviado_at'])
                ->map(fn ($r) => [
                    'id' => 'out-' . $r->id, 'queue_id' => $r->id, 'sentido' => 'saliente', 'aviso' => $r->aviso,
                    'numero' => $r->numero, 'texto' => $r->texto, 'estado' => $r->estado, 'intentos' => (int) $r->intentos,
                    'error' => $r->error, 'at' => $r->created_at, 'enviado_at' => $r->enviado_at,
                ]));
        }
        if ($sentido !== 'salientes' && in_array($estado, ['', 'recibido', 'descartado'], true)) {
            $conDesc = Schema::hasColumn('whatsapp_inbox', 'descartado');
            $filas = $filas->concat(DB::table('whatsapp_inbox')->where('company_id', $tid)
                ->when($estado === 'descartado', fn ($w) => $conDesc ? $w->whereNotNull('descartado') : $w->whereRaw('1=0'))
                ->when($estado === 'recibido' && $conDesc, fn ($w) => $w->whereNull('descartado'))
                ->when($desde, fn ($w) => $w->where('recibido_at', '>=', $desde)->where('recibido_at', '<', $hasta))
                ->when($like, fn ($w) => $w->where(fn ($x) => $x->where('texto', 'ilike', $like)->orWhere('numero', 'ilike', $like)->orWhere('nombre', 'ilike', $like)))
                ->orderByDesc('id')->limit(200)
                ->get(array_merge(['id', 'numero', 'nombre', 'texto', 'tipo', 'recibido_at'], $conDesc ? ['descartado'] : []))
                ->map(fn ($r) => [
                    'id' => 'in-' . $r->id, 'sentido' => 'entrante', 'aviso' => 'mensaje_entrante',
                    'numero' => $r->numero, 'nombre' => $r->nombre, 'texto' => $r->texto, 'tipo' => $r->tipo,
                    'estado' => ! empty($r->descartado) ? 'descartado' : 'recibido', 'motivo' => $r->descartado ?? null,
                    'intentos' => null, 'at' => $r->recibido_at,
                ]));
        }

        $hoy = self::hoyUtc();
        return response()->json([
            'items' => $filas->sortByDesc('at')->values()->take(250)->all(),
            'kpis'  => [
                'enviados_hoy'  => DB::table('whatsapp_queue')->where('company_id', $tid)->where('estado', 'enviado')->where('enviado_at', '>=', $hoy)->count(),
                'entrantes_hoy' => Schema::hasTable('whatsapp_inbox') ? DB::table('whatsapp_inbox')->where('company_id', $tid)->where('recibido_at', '>=', $hoy)->count() : 0,
                'fallidos'      => DB::table('whatsapp_queue')->where('company_id', $tid)->where('estado', 'error')->where('created_at', '>=', now()->subDays(7))->count(),
                'en_cola'       => DB::table('whatsapp_queue')->where('company_id', $tid)->whereIn('estado', ['pendiente', 'enviando'])->count(),
            ],
            'motor' => WhatsApp::motorDe((string) (WhatsApp::config($tid)['instance'] ?? '')),
        ]);
    }

    /**
     * Borra UNA fila de la bitácora: un saliente de la cola o un entrante del
     * buzón. Borrar un saliente aún pendiente equivale a cancelar ese envío.
     */
    public function bitacoraEliminar(Request $request, string $tipo, $id)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        if ($tipo === 'saliente') {
            $fila = DB::table('whatsapp_queue')->where('company_id', $tid)->where('id', (int) $id)->first();
            if (! $fila) return response()->json(['message' => 'Mensaje no encontrado.'], 404);
            if ($fila->estado === 'enviando') {
                return response()->json(['message' => 'Ese mensaje está saliendo ahora mismo; espera unos segundos.'], 409);
            }
            DB::table('whatsapp_queue')->where('id', $fila->id)->delete();
            return response()->json(['ok' => true, 'message' => $fila->estado === 'pendiente' ? 'Envío cancelado y eliminado.' : 'Mensaje eliminado de la bitácora.']);
        }
        if ($tipo === 'entrante') {
            $n = DB::table('whatsapp_inbox')->where('company_id', $tid)->where('id', (int) $id)->delete();
            if (! $n) return response()->json(['message' => 'Mensaje no encontrado.'], 404);
            return response()->json(['ok' => true, 'message' => 'Mensaje eliminado de la bitácora.']);
        }
        return response()->json(['message' => 'Tipo desconocido.'], 422);
    }

    /** Vuelve a poner en cola los fallidos (todos los de 7 días, o los indicados). */
    public function reintentar(Request $request)
    {
        [$tid, $err] = $this->empresa();
        if ($err) return $err;

        $ids = array_map('intval', (array) $request->input('ids', []));
        $n = DB::table('whatsapp_queue')->where('company_id', $tid)->where('estado', 'error')
            ->when($ids, fn ($q) => $q->whereIn('id', $ids), fn ($q) => $q->where('created_at', '>=', now()->subDays(7)))
            ->update(['estado' => 'pendiente', 'intentos' => 0, 'error' => null, 'updated_at' => now()]);

        // Con pausa entre mensajes, como la cola normal, y DESPUÉS de
        // contestar: diez reintentos seguidos no pueden colgar la pantalla.
        if ($n > 0) app()->terminating(fn () => Cola::drenar(20, 3, 8, $tid));

        return response()->json(['ok' => true, 'reencolados' => $n,
            'message' => $n ? "{$n} mensaje(s) vuelven a la cola." : 'No había fallidos que reintentar.']);
    }
}
