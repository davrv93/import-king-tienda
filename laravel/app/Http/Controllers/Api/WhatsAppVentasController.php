<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Avisos\Cola;
use App\Support\Botica\Bot\Config as BotConfig;
use App\Support\Botica\Bot\Memoria;
use App\Support\Botica\Bot\Motor;
use App\Support\Botica\ComprobanteWhatsApp;
use App\Support\Botica\PagoWhatsApp;
use App\Support\Botica\PedidoCodigo;
use App\Support\Botica\Prospectos;
use App\Support\Botica\Traza;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Tienda → WhatsApp (Import King): el número del negocio conectado al sistema,
 * los prospectos por etapa y las conversaciones que se toman o se devuelven.
 *
 * La vinculación (QR y código) la sirve AvisosController (/avisos/vinculacion):
 * aquí solo se lee su estado. Nada de esta pantalla envía un mensaje por sí
 * solo: responder es un clic de una persona, y exige el canal encendido.
 */
class WhatsAppVentasController extends Controller
{
    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    private static function digitos($n): string
    {
        return preg_replace('/\D/', '', (string) $n);
    }

    /** GET /botica/whatsapp/estado — canal, ajustes de pagos y cuántos prospectos hay por etapa. */
    public function estado(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $cfg = WhatsApp::config($tid);
        $s = fn (string $k) => (string) GlobalSetting::get("pago_wa.c{$tid}.{$k}");

        return response()->json([
            'servidor'  => WhatsApp::configurado(),
            'canal'     => (bool) $cfg['enabled'],       // ¿el sistema puede enviar?
            'instancia' => $cfg['instance'],
            'validador' => $cfg['destino'],
            'pagos' => [
                'vincular' => $s('enabled') !== '0',
                'acuse'    => $s('acuse') === '1',
                'avisar'   => $s('avisar') === '1',
            ],
            'perdido_dias' => Prospectos::diasPerdido($tid),
            // Piloto: con lista, lo automático solo sale a estos números (y al titular).
            'piloto'       => WhatsApp::piloto($tid),
            'disponible'   => Prospectos::disponible() && PagoWhatsApp::activo($tid),
            // Texto bajo el PDF de la nota de venta; vacío = el de siempre.
            'pie_comprobante' => ComprobanteWhatsApp::plantilla($tid),
            'horario'         => ComprobanteWhatsApp::horario($tid),
        ]);
    }

    /**
     * PUT /botica/whatsapp/ajustes {canal?, vincular?, acuse?, avisar?, validador?, perdido_dias?}
     *
     * Encender el canal es lo que permite que salgan mensajes: respuestas desde
     * esta pantalla, la confirmación del pago y el comprobante al validar una
     * orden. Por eso exige `confirmar` al encenderlo.
     */
    public function ajustes(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        if ($request->has('canal')) {
            $on = $request->boolean('canal');
            if ($on && ! $request->boolean('confirmar')) {
                return response()->json([
                    'requiere_confirmacion' => true,
                    'message' => 'Al encender el canal, el sistema empieza a escribir a los clientes: tus respuestas, la confirmación del pago y el comprobante al validar una orden.',
                ], 409);
            }
            GlobalSetting::set(WhatsApp::settingKey($tid, 'enabled'), $on ? '1' : '0');
        }
        foreach (['vincular' => 'enabled', 'acuse' => 'acuse', 'avisar' => 'avisar'] as $campo => $clave) {
            if ($request->has($campo)) GlobalSetting::set("pago_wa.c{$tid}.{$clave}", $request->boolean($campo) ? '1' : '0');
        }
        if ($request->has('validador')) {
            $v = self::digitos($request->input('validador'));
            if ($v !== '' && strlen($v) === 9) $v = '51' . $v;
            if ($v !== '' && ! preg_match('/^51\d{9}$/', $v)) {
                return response()->json(['message' => 'El número del validador debe ser un celular de 9 dígitos.'], 422);
            }
            GlobalSetting::set(WhatsApp::settingKey($tid, 'destino'), $v);
        }
        if ($request->has('piloto')) {
            $nums = [];
            foreach (preg_split('/[\s,;]+/', (string) $request->input('piloto', '')) as $x) {
                if (trim($x) === '') continue;
                $n = WhatsApp::normalizar($x);
                if (! $n) return response()->json(['message' => "«{$x}» no es un celular válido."], 422);
                $nums[] = $n;
            }
            GlobalSetting::set(WhatsApp::settingKey($tid, 'piloto'), implode(',', array_unique($nums)));
        }
        if ($request->has('pie_comprobante')) {
            $t = trim(str_replace("\r\n", "\n", (string) $request->input('pie_comprobante', '')));
            if (mb_strlen($t) > 1000) return response()->json(['message' => 'El texto es muy largo (máximo 1000 caracteres).'], 422);
            GlobalSetting::set(ComprobanteWhatsApp::claveTexto($tid), $t);
        }
        if ($request->has('perdido_dias')) {
            GlobalSetting::set("pago_wa.c{$tid}.perdido_dias", (string) max(1, min(90, (int) $request->input('perdido_dias'))));
        }
        Log::info('whatsapp ventas: ajustes cambiados', ['company_id' => $tid, 'campos' => array_keys($request->except('confirmar')), 'user_id' => optional($request->user())->id]);
        return $this->estado($request);
    }

    /** GET /botica/whatsapp/prospectos?dias=30&q= — las conversaciones con su etapa y su orden. */
    public function prospectos(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid || ! Prospectos::disponible()) return response()->json(['items' => [], 'disponible' => false]);
        Prospectos::marcarPerdidos($tid);

        $dias = max(1, min(180, (int) $request->input('dias', 30)));
        $q = trim((string) $request->input('q', ''));
        $filas = DB::table('whatsapp_conversaciones as c')
            ->leftJoin('wa_pedidos as p', 'p.id', '=', 'c.pedido_id')
            ->where('c.company_id', $tid)
            ->where('c.ultimo_mensaje_at', '>=', now()->subDays($dias))
            ->when($q !== '', function ($w) use ($q) {
                $like = '%' . str_replace(['%', '_'], ['\%', '\_'], $q) . '%';
                $w->where(fn ($x) => $x->where('c.nombre', 'ilike', $like)->orWhere('c.numero', 'like', '%' . self::digitos($q) . '%')
                    ->orWhere('c.pedido_codigo', 'ilike', $like));
            })
            ->orderByDesc('c.ultimo_mensaje_at')->limit(300)
            ->get(['c.numero', 'c.nombre', 'c.etapa', 'c.etapa_at', 'c.estado', 'c.tomada_por', 'c.tomada_at',
                'c.ultimo_texto', 'c.ultimo_mensaje_at', 'c.pedido_id', 'c.pedido_codigo',
                'p.estado as pedido_estado', 'p.total as pedido_total']);

        $cuentas = Schema::hasTable('whatsapp_inbox') ? DB::table('whatsapp_inbox')->where('company_id', $tid)
            ->where('recibido_at', '>=', now()->subDays($dias))->selectRaw('numero, count(*) AS n')->groupBy('numero')->pluck('n', 'numero') : collect();
        $usuarios = DB::table('users')->whereIn('id', $filas->pluck('tomada_por')->filter()->unique())->pluck('name', 'id');

        $items = $filas->map(fn ($c) => [
            'numero' => $c->numero, 'nombre' => $c->nombre, 'etapa' => $c->etapa ?: 'nuevo',
            'etapa_at' => $c->etapa_at ? (string) $c->etapa_at : null,
            'tomada' => Prospectos::tomada($tid, $c->numero),
            'tomada_por' => $c->tomada_por ? ($usuarios[$c->tomada_por] ?? null) : null,
            'ultimo_texto' => $c->ultimo_texto,
            'ultimo_mensaje_at' => $c->ultimo_mensaje_at ? (string) $c->ultimo_mensaje_at : null,
            'mensajes' => (int) ($cuentas[$c->numero] ?? 0),
            'pedido' => $c->pedido_id ? [
                'id' => (int) $c->pedido_id, 'codigo' => $c->pedido_codigo,
                'estado' => $c->pedido_estado, 'total' => $c->pedido_total !== null ? (float) $c->pedido_total : null,
            ] : null,
        ])->values();

        return response()->json(['items' => $items, 'disponible' => true, 'perdido_dias' => Prospectos::diasPerdido($tid)]);
    }

    /** GET /botica/whatsapp/prospectos/{numero} — el chat (entrantes + salientes) y sus órdenes. */
    public function detalle(Request $request, string $numero)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $n = self::digitos($numero);
        $variantes = array_values(array_unique(array_filter([$n, WhatsApp::normalizar($n), strlen($n) === 11 ? substr($n, 2) : null])));
        $conCrudo = Schema::hasColumn('whatsapp_inbox', 'mensaje_crudo');

        $entrantes = DB::table('whatsapp_inbox')->where('company_id', $tid)->whereIn('numero', $variantes)
            ->orderByDesc('recibido_at')->limit(120)
            ->get(array_merge(['id', 'texto', 'tipo', 'recibido_at'], $conCrudo ? [DB::raw('(mensaje_crudo IS NOT NULL) AS tiene_adjunto')] : []))
            ->map(fn ($m) => ['id' => 'in-' . $m->id, 'inbox_id' => $m->id, 'sentido' => 'entrante', 'texto' => $m->texto,
                'tipo' => $m->tipo, 'at' => (string) $m->recibido_at, 'adjunto' => (bool) ($m->tiene_adjunto ?? false)]);
        $salientes = DB::table('whatsapp_queue')->where('company_id', $tid)->whereIn('numero', $variantes)
            ->orderByDesc('id')->limit(120)->get(['id', 'aviso', 'texto', 'estado', 'error', 'created_at', 'enviado_at'])
            ->map(fn ($m) => ['id' => 'out-' . $m->id, 'sentido' => 'saliente', 'texto' => $m->texto, 'aviso' => $m->aviso,
                'estado' => $m->estado, 'error' => $m->error, 'at' => (string) ($m->enviado_at ?: $m->created_at)]);

        $c = DB::table('whatsapp_conversaciones')->where('company_id', $tid)->where('numero', $n)->first();
        $ordenes = DB::table('wa_pedidos')->where('company_id', $tid)->whereIn('numero', $variantes)
            ->when(Schema::hasColumn('wa_pedidos', 'archivado_at'), fn ($w) => $w->whereNull('archivado_at'))
            ->orderByDesc('id')->limit(10)->get(['id', 'codigo', 'company_id', 'estado', 'total', 'created_at'])
            ->map(fn ($p) => ['id' => (int) $p->id, 'codigo' => PedidoCodigo::de($p), 'estado' => $p->estado,
                'total' => $p->total !== null ? (float) $p->total : null, 'creado_at' => (string) $p->created_at]);

        return response()->json([
            'numero' => $n, 'nombre' => $c->nombre ?? null, 'etapa' => $c->etapa ?? 'nuevo',
            'tomada' => Prospectos::tomada($tid, $n), 'pedido_id' => $c->pedido_id ?? null, 'pedido_codigo' => $c->pedido_codigo ?? null,
            'mensajes' => $entrantes->concat($salientes)->sortBy('at')->values()->all(),
            'ordenes' => $ordenes,
            'canal' => (bool) WhatsApp::config($tid)['enabled'],
        ]);
    }

    /** GET /botica/whatsapp/trazas?numero=&pedido_id=&tipo=&limite= — qué pasó y por qué. */
    public function trazas(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $numero = $request->filled('numero') ? (string) $request->input('numero') : null;
        $pedido = $request->filled('pedido_id') ? (int) $request->input('pedido_id') : null;
        $tipo = $request->filled('tipo') ? (string) $request->input('tipo') : null;
        return response()->json([
            'items' => Traza::lista($tid, $numero, $pedido, $tipo, (int) $request->input('limite', 200)),
            'disponible' => Traza::disponible(),
        ]);
    }

    // ═════════════════════════ Memoria del bot por cliente ═════════════════════════

    private function memoriaPayload(int $tid, string $numero): array
    {
        $m = Memoria::cargar($tid, $numero);
        return ['memoria' => $m, 'hechos' => Memoria::hechos($m), 'disponible' => Memoria::disponible()];
    }

    /** GET /botica/whatsapp/prospectos/{numero}/memoria — lo que el bot recuerda de este cliente (solo hechos, nunca mensajes). */
    public function memoria(Request $request, string $numero)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        return response()->json($this->memoriaPayload($tid, $numero));
    }

    /** PUT /botica/whatsapp/prospectos/{numero}/memoria {notas} — el vendedor edita SOLO sus notas (máx. 1000). */
    public function memoriaNotas(Request $request, string $numero)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Memoria::disponible()) return response()->json(['message' => 'La memoria del bot todavía no está instalada (falta la migración).'], 503);
        $notas = $request->input('notas', '');
        if (! is_string($notas) && $notas !== null) return response()->json(['message' => 'Las notas deben ser texto.'], 422);
        if (mb_strlen((string) $notas) > 1000) return response()->json(['message' => 'Las notas pasan de 1000 caracteres.'], 422);
        Memoria::guardarNotas($tid, $numero, (string) $notas);
        return response()->json($this->memoriaPayload($tid, $numero) + ['ok' => true]);
    }

    /** DELETE /botica/whatsapp/prospectos/{numero}/memoria — olvidar a este cliente (perfumes, pedido, notas, todo). */
    public function memoriaOlvidar(Request $request, string $numero)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $n = self::digitos($numero);
        $filas = Memoria::olvidar($tid, $n);
        $quien = optional($request->user())->name ?? 'una persona';
        Log::info('whatsapp bot: memoria del cliente olvidada', ['company_id' => $tid, 'numero' => '…' . substr($n, -4), 'filas' => $filas, 'por' => $quien]);
        Traza::anotar($tid, $n, 'persona', 'memoria.olvidada', "{$quien} borró lo que el bot recordaba de este cliente", ['por' => $quien, 'user_id' => optional($request->user())->id, 'filas' => $filas]);
        return response()->json(['ok' => true, 'olvidado' => $filas > 0] + $this->memoriaPayload($tid, $n));
    }

    /** GET /botica/whatsapp/adjunto/{inboxId} — la foto o el archivo de un mensaje, bajado al vuelo. */
    public function adjunto(Request $request, $inboxId)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $m = DB::table('whatsapp_inbox')->where('company_id', $tid)->where('id', (int) $inboxId)->first();
        if (! $m || ! $m->wa_id) return response()->json(['message' => 'Mensaje no encontrado.'], 404);
        if (Schema::hasColumn('whatsapp_inbox', 'mensaje_crudo') && empty($m->mensaje_crudo)) {
            return response()->json(['message' => 'Este archivo ya no está disponible.'], 410);
        }
        $medio = WhatsApp::bajarMedia((string) $m->instancia, (string) $m->wa_id);
        if (! $medio) return response()->json(['message' => 'WhatsApp ya no tiene el archivo.'], 410);
        return response(base64_decode($medio['base64']), 200, [
            'Content-Type' => $medio['mime'] ?: 'application/octet-stream',
            'Cache-Control' => 'private, max-age=600',
        ]);
    }

    /** PUT /botica/whatsapp/prospectos/{numero}/etapa {etapa} — mover la tarjeta a mano. */
    public function etapa(Request $request, string $numero)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $etapa = (string) $request->input('etapa');
        if (! isset(PagoWhatsApp::ETAPAS[$etapa]) && $etapa !== 'perdido') {
            return response()->json(['message' => 'Etapa no válida.'], 422);
        }
        $n = self::digitos($numero);
        $antes = DB::table('whatsapp_conversaciones')->where('company_id', $tid)->where('numero', $n)->value('etapa');
        $hecho = DB::table('whatsapp_conversaciones')->where('company_id', $tid)->where('numero', $n)
            ->update(['etapa' => $etapa, 'etapa_at' => now(), 'updated_at' => now()]);
        if (! $hecho) return response()->json(['message' => 'Conversación no encontrada.'], 404);
        Traza::anotar($tid, $n, 'etapa', 'etapa.manual', "{$antes} → {$etapa} (a mano)",
            ['de' => $antes, 'a' => $etapa, 'motivo' => 'la movió ' . (optional($request->user())->name ?? 'una persona')]);
        return response()->json(['ok' => true, 'etapa' => $etapa]);
    }

    public function tomar(Request $request, string $numero)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        Prospectos::tomar($tid, $numero, optional($request->user())->id);
        return response()->json(['ok' => true, 'tomada' => true]);
    }

    public function devolver(Request $request, string $numero)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        Prospectos::devolver($tid, $numero, optional($request->user())->id);
        return response()->json(['ok' => true, 'tomada' => false]);
    }

    /** Responde una persona desde el sistema. Responder toma la conversación: el bot se calla. */
    public function responder(Request $request, string $numero)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $texto = trim((string) $request->input('texto', ''));
        if ($texto === '') return response()->json(['message' => 'Escribe la respuesta.'], 422);
        if (mb_strlen($texto) > 3000) return response()->json(['message' => 'El mensaje es muy largo (máximo 3000 caracteres).'], 422);
        if (! WhatsApp::config($tid)['enabled']) {
            return response()->json(['message' => 'El canal está apagado: el sistema todavía no envía mensajes. Enciéndelo en Ajustes, o responde desde el celular.'], 422);
        }

        Prospectos::tomar($tid, $numero, optional($request->user())->id);
        if (! Cola::encolar($tid, 'respuesta', self::digitos($numero), $texto)) {
            return response()->json(['message' => 'No se pudo poner el mensaje en la cola (¿número válido?).'], 422);
        }
        $r = Cola::drenar(1, 0, 0, $tid, 'respuesta');
        Traza::anotar($tid, $numero, 'persona', 'respuesta', mb_substr($texto, 0, 180),
            ['por' => optional($request->user())->name, 'enviado' => $r['enviados'] > 0]);
        return response()->json(['ok' => $r['enviados'] > 0, 'message' => $r['enviados'] > 0 ? 'Enviado.' : 'Quedó en cola: sale en la próxima pasada.']);
    }

    // ═════════════════════════ Bot de ventas (configuración + simulador) ═════════════════════════

    /** Lo que la pantalla «Bot» necesita de un vistazo: interruptor, datos, lo que falta y el contexto del canal. */
    private function botPayload(int $tid, ?string $aviso = null): array
    {
        $faltantes = [];
        foreach (['pagos', 'stock', 'preventa', 'consolidado', 'remate'] as $que) {
            $faltantes[$que] = BotConfig::faltantes($tid, $que);
        }
        $canal = (bool) WhatsApp::config($tid)['enabled'];
        $activo = BotConfig::activo($tid);
        $out = [
            'activo'    => $activo,
            'config'    => BotConfig::de($tid),
            'faltantes' => $faltantes,
            'piloto'    => WhatsApp::piloto($tid),
            'canal'     => $canal,
            'motor'     => class_exists(Motor::class),
        ];
        if ($aviso === null && $activo && ! $canal) {
            $aviso = 'El bot está encendido, pero el canal de WhatsApp está apagado: no puede enviar nada hasta que lo enciendas en Ajustes.';
        }
        if ($aviso !== null) $out['aviso'] = $aviso;
        return $out;
    }

    /** Las claves «sección.campo» cuyo valor cambió; nunca los valores (hay cuentas bancarias). */
    private static function clavesCambiadas(array $antes, array $despues, string $pref = ''): array
    {
        $out = [];
        foreach ($despues as $k => $v) {
            $ruta = $pref === '' ? (string) $k : "{$pref}.{$k}";
            if (is_array($v)) $out = array_merge($out, self::clavesCambiadas((array) ($antes[$k] ?? []), $v, $ruta));
            elseif (($antes[$k] ?? null) !== $v) $out[] = $ruta;
        }
        return $out;
    }

    /** GET /botica/whatsapp/bot — interruptor, configuración, lo que falta por modalidad y el piloto. */
    public function bot(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        return response()->json($this->botPayload($tid));
    }

    /**
     * PUT /botica/whatsapp/bot {activo?, config?, confirmar?}
     *
     * Encender el bot con el piloto vacío lo deja hablando con TODOS los clientes
     * que escriban: por eso pide confirmación explícita (409). Encenderlo con el
     * canal apagado se permite, pero se avisa que no podrá enviar.
     */
    public function botGuardar(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if ($request->has('config') && ! is_array($request->input('config'))) {
            return response()->json(['message' => 'La configuración no es válida.'], 422);
        }

        $cambios = [];
        $aviso = null;
        if ($request->has('activo')) {
            $on = $request->boolean('activo');
            if ($on && ! BotConfig::activo($tid) && ! WhatsApp::piloto($tid) && ! $request->boolean('confirmar')) {
                return response()->json([
                    'requiere_confirmacion' => true,
                    'message' => 'Con el piloto vacío el bot le responderá a TODOS los clientes que escriban. Si quieres probarlo primero, agrega tus números de prueba en Ajustes → Piloto.',
                ], 409);
            }
            if ($on !== BotConfig::activo($tid)) $cambios[] = $on ? 'activo=on' : 'activo=off';
            BotConfig::encender($tid, $on);
            if ($on && ! WhatsApp::config($tid)['enabled']) {
                $aviso = 'El bot quedó encendido, pero el canal de WhatsApp está apagado: no podrá enviar nada hasta que lo enciendas en Ajustes.';
            }
        }
        if ($request->has('config')) {
            $antes = BotConfig::de($tid);
            $despues = BotConfig::guardar($tid, (array) $request->input('config'));
            $cambios = array_merge($cambios, self::clavesCambiadas($antes, $despues));
        }

        if ($cambios) {
            $user = optional($request->user());
            Log::info('whatsapp bot: configuración cambiada', ['company_id' => $tid, 'user_id' => $user->id, 'claves' => $cambios]);
            Traza::anotar($tid, 'persona', 'bot.config', 'bot.config', 'Bot: ' . implode(', ', array_slice($cambios, 0, 12)),
                ['por' => $user->name ?? null, 'claves' => $cambios]);
        }
        return response()->json($this->botPayload($tid, $aviso));
    }

    /**
     * POST /botica/whatsapp/bot/simular {texto, tipo?, sesion?, preset?}
     *
     * Ensayo en seco: le pasa el mensaje al motor con `simular=true`, que por
     * contrato no envía, no encola, no escribe trazas ni conversaciones. Este
     * método no llama a nada más: ni Cola, ni WhatsApp::enviar, ni Traza.
     */
    public function botSimular(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $texto = trim((string) $request->input('texto', ''));
        if ($texto === '') return response()->json(['message' => 'Escribe un mensaje para simular.'], 422);
        if (mb_strlen($texto) > 1000) return response()->json(['message' => 'El mensaje es muy largo (máximo 1000 caracteres).'], 422);
        $sesion = $request->input('sesion');
        $sesion = is_array($sesion) ? $sesion : [];
        if (strlen(json_encode($sesion)) > 100000) $sesion = [];

        if (! class_exists(Motor::class)) {
            return response()->json([
                'stub' => true, 'respuestas' => ['(motor no disponible)'], 'derivar' => false, 'intencion' => 'stub',
                'regla' => null, 'plantilla' => null, 'modelo' => null, 'motivo_derivacion' => null,
                'pasos' => ['El motor del bot todavía no está instalado en esta instalación.'], 'sesion' => $sesion,
            ]);
        }

        $opciones = [
            'simular' => true,
            'tipo'    => mb_substr(preg_replace('/[^a-z_]/', '', strtolower((string) $request->input('tipo', 'texto'))) ?: 'texto', 0, 20),
            'sesion'  => $sesion,
        ];
        if ($request->filled('preset')) $opciones['preset'] = mb_substr((string) $request->input('preset'), 0, 40);
        // 20-10: el agente con herramientas lee los últimos mensajes del chat; en el simulador llegan en `historial` [{de: cliente|bot, texto, hora}].
        if (is_array($request->input('historial'))) $opciones['historial'] = array_slice(array_values(array_filter($request->input('historial'), 'is_array')), -6);

        try {
            $r = Motor::responder($tid, '51900000000', $texto, $opciones);
        } catch (\Throwable $e) {
            Log::warning('whatsapp bot: el simulador falló', ['company_id' => $tid, 'error' => $e->getMessage()]);
            return response()->json(['message' => 'El motor falló al simular: ' . $e->getMessage()], 500);
        }
        $r = is_array($r) ? $r : [];
        $r['sesion'] = $r['sesion'] ?? $sesion;
        return response()->json($r);
    }
}
