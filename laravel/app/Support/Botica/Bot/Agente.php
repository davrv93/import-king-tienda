<?php

namespace App\Support\Botica\Bot;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Schema;

/**
 * King, el agente de ventas con herramientas (ficha: resources/bot/agente.md). Es la capa SEMÁNTICA del bot: entiende
 * lo que el cliente escribió como sea (faltas, jerga, cantidades con letras, reclamos, retomar un pedido, elegir de
 * una lista) y actúa SOLO a través de Bot\Herramientas, que devuelven hechos del catálogo, la configuración y la base.
 *
 * Entra en Motor::decidir() cuando `ia.agente` está encendido, después de los guardarraíles deterministas (silencios,
 * pausa, voucher, menú por números, códigos, asentimientos) y antes del e5 y de las reglas. Con `ia.agente = 'sombra'`
 * corre sobre una copia del estado, deja la traza `bot.agente` con lo que HABRÍA contestado y responde el motor de siempre.
 *
 * Lo que devuelve pasa por el Verificador con los hechos de las herramientas (§8 de la ficha): una cifra que no venga de
 * ahí descarta ese mensaje; sin «mi king» se descarta el turno; máximo 2 mensajes / 350 caracteres; herramienta
 * desconocida → se ignora. Nunca lanza: si algo falla devuelve ok=false y el motor sigue con sus reglas.
 */
final class Agente
{
    public const MAX_HERRAMIENTAS = 3;
    public const PRESUPUESTO_S = 6.0;
    public const MAX_MENSAJES = 2;
    public const MAX_CARACTERES = 350;
    public const HISTORIAL = 6;

    /**
     * @return array{ok:bool, respuestas:array, accion:?string, motivo:?string, siguiente:?string, intencion:string, plantilla:?string,
     *               herramientas:array, rechazos:string[], modelo:string, ms:int, tokens:?int, error:?string, mensajes_modelo:array}
     */
    public static function responder(array &$S): array
    {
        $t0 = microtime(true);
        $R = ['ok' => false, 'respuestas' => [], 'accion' => null, 'motivo' => null, 'siguiente' => null, 'intencion' => 'desconocido', 'plantilla' => null,
            'herramientas' => [], 'rechazos' => [], 'modelo' => '', 'ms' => 0, 'tokens' => null, 'error' => null, 'mensajes_modelo' => []];
        try {
            $sistema = self::sistema($S);
            $contents = self::contents($S);
            $usadas = [];
            $acciones = [];
            $plantillas = [];
            $adjuntos = [];
            $ejecutar = function (string $nombre, array $args) use (&$S, &$usadas, &$acciones, &$plantillas, &$adjuntos) {
                if (! in_array($nombre, Herramientas::NOMBRES, true)) {
                    $usadas[] = ['nombre' => $nombre, 'args' => $args, 'ok' => false, 'error' => 'herramienta_desconocida'];
                    return ['error' => 'herramienta desconocida: no existe, usa solo las declaradas'];
                }
                $h = Herramientas::ejecutar($nombre, $args, $S);
                $usadas[] = ['nombre' => $nombre, 'args' => $args, 'ok' => $h['ok'], 'error' => $h['error'], 'hechos' => $h['hechos']];
                if ($h['accion']) $acciones[] = ['accion' => $h['accion'], 'motivo' => $h['motivo']];
                foreach ($h['plantillas'] as $p) $plantillas[] = $p;
                foreach ($h['adjuntos'] as $a) $adjuntos[] = $a;
                $res = ['ok' => $h['ok']] + $h['hechos'];
                if ($h['error']) $res['error'] = $h['error'];
                if ($h['plantillas']) $res['plantilla_del_sistema'] = 'ya adjunta: el motor la manda completa después de tu mensaje; no la reescribas ni repitas sus datos';
                if ($h['accion']) $res['nota'] = 'el motor ejecuta la acción; tú solo pon la línea que la acompaña';
                return $res;
            };
            $g = Llm::agente($sistema, $contents, Herramientas::declaraciones(), $ejecutar, self::MAX_HERRAMIENTAS, self::PRESUPUESTO_S);
            $R['herramientas'] = $usadas;
            $R['modelo'] = $g['modelo'];
            $R['tokens'] = $g['tokens'];
            $R['error'] = $g['error'] . (! empty($g['detalle_error']) ? ': ' . $g['detalle_error'] : '');
            if ($g['error'] === null) $R['error'] = null;
            $principal = null;
            foreach ($usadas as $u) if ($u['ok'] && ! in_array($u['nombre'], ['memoria', 'buscar_perfume'], true)) { $principal = $u['nombre']; break; }
            if ($principal === null) foreach ($usadas as $u) if ($u['ok']) { $principal = $u['nombre']; break; }
            // Sin herramientas (saludo, charla, pregunta sencilla) la intención es «conversacion»: el agente entendió y contestó.
            $R['intencion'] = $principal ? (Herramientas::INTENCION[$principal] ?? 'conversacion') : 'conversacion';
            if ($acciones) { $R['accion'] = $acciones[0]['accion']; $R['motivo'] = $acciones[0]['motivo']; }

            if ($g['texto'] === null && $R['accion'] === null) { $R['ms'] = (int) round((microtime(true) - $t0) * 1000); return $R; }

            // ── salida del modelo: {"mensajes": [...], "siguiente": ...} o texto suelto ──
            [$mensajes, $siguiente] = self::parsear((string) ($g['texto'] ?? ''));
            $R['mensajes_modelo'] = $mensajes;
            $R['siguiente'] = $siguiente;
            if ($R['accion'] === 'silencio') { $R['ok'] = true; $R['respuestas'] = []; $R['ms'] = (int) round((microtime(true) - $t0) * 1000); return $R; }

            // ── §8: Verificador con los hechos del turno, «mi king», tope de mensajes y de largo ──
            $perm = Verificador::permitido($S['cid'], $S['cfg'], $S['texto'], $S['extra']);
            $buenos = [];
            foreach ($mensajes as $m) {
                $m = trim((string) $m);
                if ($m === '') continue;
                $v = Verificador::verificar($m, $perm, ['chat' => true]);
                if ($v) { $R['rechazos'][] = 'verificador: ' . implode('; ', $v) . ' ← «' . mb_substr($m, 0, 80) . '»'; continue; }
                $buenos[] = $m;
            }
            if (count($buenos) > self::MAX_MENSAJES) { $R['rechazos'][] = 'más de ' . self::MAX_MENSAJES . ' mensajes: se deja el primero'; $buenos = [$buenos[0]]; }
            if ($buenos && mb_strlen(implode("\n", $buenos)) > self::MAX_CARACTERES) {
                $R['rechazos'][] = 'más de ' . self::MAX_CARACTERES . ' caracteres: se recorta al primero';
                $buenos = [mb_substr($buenos[0], 0, self::MAX_CARACTERES)];
            }
            $hayKing = false;
            foreach ($buenos as $b) $hayKing = $hayKing || Verificador::tieneMiKing($b);
            if ($buenos && ! $hayKing) { $R['rechazos'][] = 'sin «mi king»: se descarta'; $buenos = []; }
            if (! $buenos && ! $plantillas && ! $adjuntos && $R['accion'] === null) { $R['ms'] = (int) round((microtime(true) - $t0) * 1000); return $R; }

            // Mensajes del agente, luego la foto del perfume y las plantillas del sistema (tal cual).
            $resp = $buenos;
            foreach ($adjuntos as $a) $resp[] = $a;
            foreach ($plantillas as $p) $resp[] = $p;
            $R['respuestas'] = $resp;
            $R['plantilla'] = $plantillas ? 'agente+plantilla' : null;
            $R['ok'] = true;
            // «siguiente»: qué espera el bot del próximo mensaje (solo si la sesión tiene con qué).
            if ($siguiente === 'cantidad' && ! empty($S['ses']['pedido']['id'])) $S['ses']['espera'] = 'cantidad';
            elseif ($siguiente === 'eleccion' && ! empty($S['ses']['opciones'])) $S['ses']['espera'] = 'eleccion';
            elseif ($siguiente === 'retomar' && ! empty($S['ses']['pedido']['id'])) $S['ses']['espera'] = 'retomar';
        } catch (\Throwable $e) {
            $R['error'] = 'excepcion_' . class_basename($e);
            $R['ok'] = false;
        }
        $R['ms'] = (int) round((microtime(true) - $t0) * 1000);
        return $R;
    }

    /** @return array{0:string[],1:?string} [mensajes, siguiente] */
    public static function parsear(string $texto): array
    {
        $t = trim(preg_replace('/^```(?:json)?\s*|\s*```$/m', '', $texto));
        $j = json_decode($t, true);
        if (! is_array($j) && preg_match('/\{.*\}/su', $t, $m)) $j = json_decode($m[0], true);
        if (is_array($j) && isset($j['mensajes'])) {
            $ms = array_values(array_filter(array_map(fn ($x) => is_string($x) ? $x : (is_array($x) ? (string) ($x['texto'] ?? '') : ''), (array) $j['mensajes']), fn ($x) => trim($x) !== ''));
            $sig = isset($j['siguiente']) && is_string($j['siguiente']) && in_array($j['siguiente'], ['cantidad', 'eleccion', 'retomar', 'asesor'], true) ? $j['siguiente'] : null;
            return [$ms, $sig];
        }
        if (is_array($j) && isset($j['mensaje']) && is_string($j['mensaje'])) return [[$j['mensaje']], null];
        return [$t !== '' && $t[0] !== '{' ? [$t] : [], null];
    }

    // ═════════════════════════ prompt por capas (ficha §7) ═════════════════════════

    /** Secciones de la ficha (resources/bot/agente.md) por número: «## 1.» → texto. Cacheado por proceso. */
    private static function ficha(): array
    {
        static $sec = null;
        if ($sec !== null) return $sec;
        $sec = [];
        $f = resource_path('bot/agente.md');
        if (! is_file($f)) return $sec;
        $cuerpo = File::get($f);
        if (preg_match_all('/^## (\d+)\. (.+?)\n(.*?)(?=^## \d+\. |\z)/msu', $cuerpo, $mm, PREG_SET_ORDER)) {
            foreach ($mm as $m) $sec[(int) $m[1]] = ['titulo' => trim($m[2]), 'texto' => trim($m[3])];
        }
        return $sec;
    }

    private static function capa(int $n, string $respaldo): string
    {
        $f = self::ficha();
        return isset($f[$n]) ? "## {$f[$n]['titulo']}\n{$f[$n]['texto']}" : $respaldo;
    }

    /** El system prompt: identidad, reglas de la casa, criterios, modelo de venta, hechos y estado, herramientas, formato. */
    public static function sistema(array $S): string
    {
        $capas = [];
        $capas[] = 'Eres King, el agente de ventas de Imports King por WhatsApp. Esta es tu ficha; lo que no está aquí no lo haces.';
        $capas[] = self::capa(1, "## Quién es\nKing, asistente de ventas de Imports King (perfumes árabes, Lima). Tuteo, peruano, 1 a 3 líneas, «mi king» una vez por respuesta. Es un bot y lo dice si se lo preguntan.");
        $capas[] = self::capa(4, "## Reglas de la casa\n1. «mi king» en cada respuesta. 2. Nunca «pago confirmado». 3. Toda cifra sale de una herramienta. 4. Sin cantidades de stock. 5. Los pedidos se hacen en la web. 6. El asesor se ofrece; directo solo si lo pide, reclama o está molesto. 7. No inventes perfumes. 8. Un turno, un paso. 9. No repitas. 10. Privacidad.");
        $capas[] = self::capa(5, "## Criterios\nPregunta pendiente → interpreta en ese marco. Reclamo → pasar_asesor. Perfume → buscar_perfume/ficha_perfume. Paso de compra → su herramienta. Charla → una línea + siguiente paso. Asentimiento → silencio. No sabes → ofrecer_asesor.");
        // Iteración 2 (20-10): del resumen del modelo de venta se quitan «Diálogos modelo» y «Plantillas» (las dan las herramientas):
        // 4,1k tokens por llamada en la iteración 1 y la cuota por minuto de Gemini se agotaba.
        $capas[] = "## Modelo de venta del dueño\n" . trim(preg_replace('/^## (Diálogos modelo|Plantillas).*?(?=^## |\z)/msu', '', Llm::digest()));
        $capas[] = self::hechosYEstado($S);
        $capas[] = "## Herramientas\nTodo hecho (perfume, precio, total, cuenta, campaña, orden) sale de una herramienta; máximo " . self::MAX_HERRAMIENTAS . ' por turno. '
            . 'buscar_perfume ya aplica la ficha cuando hay un candidato claro (ficha_aplicada): no llames ficha_perfume; si hay empate, pregunta cuál. NUNCA calcules un total tú: llama cotizar (el Verificador descarta cualquier cifra que no venga de una herramienta). Un «ok/ya/gracias» de cierre → silencio. '
            . 'plantilla_del_sistema = el motor la manda completa tras tu mensaje: tú solo la línea de apertura («Ya mi king, aquí van los datos 👇»). '
            . 'ofrecer_asesor / pasar_asesor / silencio las ejecuta el motor; tú solo pones la línea que las acompaña (empática con pasar_asesor; vacía con silencio).';
        $capas[] = "## Formato de salida\nCuando ya no necesites herramientas responde SOLO este JSON, sin markdown alrededor:\n"
            . '{"mensajes": ["primer mensaje para el cliente", "segundo (opcional)"], "siguiente": "cantidad|eleccion|retomar|asesor|null"}' . "\n"
            . 'Máximo ' . self::MAX_MENSAJES . ' mensajes y ' . self::MAX_CARACTERES . ' caracteres en total; español de Perú; «mi king» una vez; sin markdown salvo *negrita* de WhatsApp. '
            . '«siguiente» = lo que esperas del próximo mensaje del cliente: cantidad (le pediste cuántas), eleccion (le diste una lista numerada), retomar (le preguntaste si sigue con su pedido), asesor (le ofreciste el asesor), null.';
        return implode("\n\n", $capas);
    }

    /** Capa 5 (ficha §6): hechos del negocio sin cifras, estado de la sesión, memoria del cliente, hora y si es la primera vez. */
    private static function hechosYEstado(array $S): string
    {
        $cfg = $S['cfg'];
        $ses = $S['ses'];
        $neg = $cfg['negocio'];
        $l = ['## Hechos del negocio (sin cifras: las cifras las dan las herramientas)'];
        $l[] = '- Negocio: ' . (trim((string) $neg['nombre']) ?: 'Imports King') . ' · tienda web: ' . (trim((string) $neg['tienda_url']) !== '' ? trim((string) $neg['tienda_url']) : 'sin configurar (no mandes a la web; ofrece el asesor)');
        $l[] = '- Recojo: ' . (trim((string) $neg['direccion_recojo']) !== '' ? 'hay dirección configurada (envio_info la da)' : 'sin dirección configurada') . ' · horario: ' . (trim((string) $neg['horario']) !== '' ? 'configurado' : 'sin configurar');
        $l[] = '- Mínimo mayorista: ' . ((int) $neg['minimo_mayorista'] > 0 ? 'configurado (mayorista lo da)' : 'sin definir: no cites ninguno') . ' · grupo de WhatsApp: ' . (trim((string) $neg['grupo_link']) !== '' ? 'hay enlace' : 'no hay');
        $l[] = '- Campañas: preventa ' . (! empty($cfg['preventa']['abierta']) ? 'ABIERTA' : 'cerrada') . ' · consolidado ' . (! empty($cfg['consolidado']['abierto']) ? 'ABIERTO' : 'cerrado') . ' · remate ' . (! empty($cfg['remate']['activo']) ? 'activo' : 'inactivo') . ' (campanas() da las plantillas).';
        $l[] = '- Pago por WhatsApp: ' . (! empty($S['ctx']['pago_wa_activo']) || (empty($S['sim']) && \App\Support\Botica\PagoWhatsApp::activo($S['cid'])) ? 'las capturas las registra el sistema y las valida un asesor' : 'un asesor revisa las capturas');

        $l[] = '';
        $l[] = '## Estado de la conversación';
        $productos = collect(Catalogo::productos($S['cid']));
        $ped = ! empty($ses['pedido']['id']) ? $productos->firstWhere('id', (int) $ses['pedido']['id']) : null;
        $l[] = '- Espera del bot: ' . ($ses['espera'] ?? 'ninguna') . ' (cantidad = le pediste cuántas; eleccion = le diste una lista; retomar = le preguntaste si sigue con su pedido; lista = le mandaste el catálogo; evidencia_mas = le mandaste una tanda de fotos de entregas y quedan más: un «más» las pide, el motor lo resuelve).';
        $l[] = '- Pedido en curso: ' . ($ped ? $ped->name . ' (id ' . (int) $ped->id . ')' . (! empty($ses['pedido']['cantidad']) ? ' × ' . (int) $ses['pedido']['cantidad'] . ' unidades, total ya dado' : ', sin cantidad todavía') : 'ninguno');
        if (! empty($ses['ultimo_pedido']['id']) && ($up = $productos->firstWhere('id', (int) $ses['ultimo_pedido']['id']))) $l[] = '- Ya mandó una captura de pago por ' . (int) $ses['ultimo_pedido']['cantidad'] . ' × ' . $up->name . ' (lo valida un asesor; no lo confirmes).';
        if (! empty($ses['ultima_consulta']['nombre'])) $l[] = '- Última consulta: ' . $ses['ultima_consulta']['nombre'] . ' (' . ($ses['ultima_consulta']['tipo'] ?? '') . ')';
        if (! empty($ses['opciones']) && is_array($ses['opciones'])) {
            $ops = [];
            foreach (array_values($ses['opciones']) as $k => $id) if ($o = $productos->firstWhere('id', (int) $id)) $ops[] = ($k + 1) . '=' . $o->name . ' (id ' . (int) $o->id . ')';
            if ($ops) $l[] = '- Lista numerada que le diste: ' . implode(', ', $ops) . '. Un número o un nombre elige de aquí → ficha_perfume(id).';
        }
        if (! empty($ses['oferta_asesor'])) $l[] = '- Le ofreciste el asesor en el turno anterior (motivo: ' . ($ses['oferta_asesor']['motivo'] ?? '') . ').';
        if (! empty($ses['reclamo'])) $l[] = '- Ya hubo un reclamo en esta conversación: la desconfianza va directo al asesor.';
        $l[] = '- Desvíos seguidos (charla/fuera de tema): ' . (int) ($ses['reconduce_n'] ?? 0) . ' (al tercero, ofrecer_asesor).';
        $l[] = '- Modalidad: ' . ($ses['modalidad'] ?? 'ninguna');

        $mem = [];
        foreach (Memoria::hechos($S['mem']) as $h) if (! in_array($h['clave'], ['tipo_cliente', 'notas', 'mensajes', 'primer'], true)) $mem[] = $h['etiqueta'] . ': ' . $h['valor'];
        $l[] = '';
        $l[] = '## Memoria del cliente';
        $l[] = $mem ? '- ' . implode("\n- ", $mem) : '- Nada todavía (no se inventa un nombre).';
        $nom = Memoria::primerNombre($S['nombre'] !== '' ? $S['nombre'] : (string) ($S['mem']['nombre'] ?? ''));
        if ($nom !== '') $l[] = "- Se le puede llamar por su nombre: {$nom}.";

        $hist = self::historial($S);
        $l[] = '';
        $l[] = '## Últimos mensajes del chat (antes del actual)';
        if ($hist) { foreach ($hist as $h) $l[] = '- [' . ($h['hora'] ?? '') . '] ' . ($h['de'] === 'bot' ? 'King' : 'Cliente') . ': ' . mb_substr(str_replace("\n", ' ⏎ ', (string) $h['texto']), 0, 220); }
        else $l[] = '- (ninguno: es su primer mensaje en esta conversación)';
        $ultBot = array_values(array_filter($hist, fn ($h) => $h['de'] === 'bot'));
        if ($ultBot) $l[] = '- No repitas tal cual lo que King ya dijo arriba.';

        $l[] = '';
        $l[] = '## Ahora';
        $l[] = '- Hora de Lima: ' . $S['ahora']->format('l d/m/Y H:i') . ' · ' . (empty($ses['visto']) && empty($S['mem']['existe']) ? 'PRIMERA VEZ que escribe' : (empty($ses['visto']) ? 'cliente que vuelve (sesión nueva)' : 'conversación en marcha'));
        $l[] = '- Mensaje del cliente (tipo ' . $S['tipo'] . '): «' . mb_substr($S['texto'], 0, 500) . '»';
        return implode("\n", $l);
    }

    /**
     * Los últimos mensajes del chat (cliente y bot) con su hora. En simular salen de ctx['historial'] (arreglo de
     * {de: cliente|bot, texto, hora}); en vivo de whatsapp_inbox (lo que escribió el cliente) y whatsapp_queue (lo que
     * mandó el bot, aviso 'bot'), si existen las tablas.
     *
     * @return array<int,array{de:string,texto:string,hora:?string}>
     */
    public static function historial(array $S): array
    {
        if (! empty($S['sim'])) {
            $h = array_values(array_filter((array) ($S['ctx']['historial'] ?? []), fn ($x) => is_array($x) && isset($x['texto'])));
            return array_slice(array_map(fn ($x) => ['de' => ($x['de'] ?? 'cliente') === 'bot' ? 'bot' : 'cliente', 'texto' => (string) $x['texto'], 'hora' => $x['hora'] ?? null], $h), -self::HISTORIAL);
        }
        try {
            $v = Memoria::variantes($S['numero']);
            if (! $v) return [];
            $filas = [];
            if (Schema::hasTable('whatsapp_inbox')) {
                foreach (DB::table('whatsapp_inbox')->where('company_id', $S['cid'])->whereIn('numero', $v)->orderByDesc('id')->limit(self::HISTORIAL)->get(['texto', 'created_at', 'wa_id']) as $f) {
                    if (! empty($S['ctx']['wa_id']) && (string) $f->wa_id === (string) $S['ctx']['wa_id']) continue;   // el mensaje actual
                    $filas[] = ['de' => 'cliente', 'texto' => (string) $f->texto, 'at' => (string) $f->created_at];
                }
            }
            if (Schema::hasTable('whatsapp_queue')) {
                foreach (DB::table('whatsapp_queue')->where('company_id', $S['cid'])->where('aviso', 'bot')->whereIn('numero', $v)->orderByDesc('id')->limit(self::HISTORIAL)->get(['texto', 'created_at']) as $f) {
                    $filas[] = ['de' => 'bot', 'texto' => (string) $f->texto, 'at' => (string) $f->created_at];
                }
            }
            usort($filas, fn ($a, $b) => strcmp($a['at'], $b['at']));
            $filas = array_slice($filas, -self::HISTORIAL);
            return array_map(function ($f) {
                $hora = null;
                try { $hora = \Carbon\Carbon::parse($f['at'])->setTimezone(Pausa::TZ)->format('H:i'); } catch (\Throwable $e) { }
                return ['de' => $f['de'], 'texto' => $f['texto'], 'hora' => $hora];
            }, $filas);
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** El historial como `contents` de Gemini (cliente = user, bot = model) y el mensaje actual al final. */
    private static function contents(array $S): array
    {
        $c = [];
        foreach (self::historial($S) as $h) {
            $rol = $h['de'] === 'bot' ? 'model' : 'user';
            $txt = mb_substr((string) $h['texto'], 0, 600);
            // Gemini exige turnos alternados: dos del mismo rol seguidos se funden.
            if ($c && $c[count($c) - 1]['role'] === $rol) { $c[count($c) - 1]['parts'][0]['text'] .= "\n" . $txt; continue; }
            $c[] = ['role' => $rol, 'parts' => [['text' => $txt]]];
        }
        $actual = mb_substr($S['texto'], 0, 800);
        if ($c && $c[count($c) - 1]['role'] === 'user') { $c[count($c) - 1]['parts'][0]['text'] .= "\n" . $actual; }
        else $c[] = ['role' => 'user', 'parts' => [['text' => $actual]]];
        if ($c[0]['role'] !== 'user') array_unshift($c, ['role' => 'user', 'parts' => [['text' => '(inicio de la conversación)']]]);
        return $c;
    }
}
