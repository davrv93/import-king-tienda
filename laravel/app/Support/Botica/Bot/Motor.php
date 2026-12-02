<?php

namespace App\Support\Botica\Bot;

use App\Support\Avisos\Cola;
use App\Support\Botica\PagoWhatsApp;
use App\Support\Botica\Prospectos;
use App\Support\Botica\Traza;
use App\Support\WhatsApp;
use Carbon\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;

/**
 * Motor conversacional del bot de ventas de Imports King (fase 4).
 *
 * Contrato (lo usan la pantalla Bot y el webhook):
 *
 *   Motor::responder(int $cid, string $numero, string $texto, array $ctx = []): array
 *     → ['respuestas' => array<string|array{texto,interactivo}>, 'derivar' => bool, 'intencion' => string,
 *        'regla' => ?string, 'plantilla' => ?string, 'modelo' => ?string, 'motivo_derivacion' => ?string,
 *        'pasos' => array, 'sesion' => array]
 *
 *   ctx: tipo (texto|imagen|audio|documento|ubicacion…), nombre, simular (sin efectos: ni cola, ni trazas, ni
 *        etapas, ni sesión guardada, ni memoria), ahora (Carbon), sesion (entra y sale en simular), ia (false apaga Gemini),
 *        wa_id, pago_wa_activo (fuerza el valor), aprendido (solo simular: clave normalizada → intención, para probar una sugerencia de Aprendizaje antes de aprobarla), filtros (true = respeta apagado/piloto/persona también al simular),
 *        memoria (array de Bot\Memoria: en simular sustituye a la tabla wa_memoria para sembrar casos).
 *        variantes (qué redacción de cada texto: índice 0–3, ['clave' => n] o 'azar'; ver Bot\Variantes: en simular es la 0).
 *
 * Flujo (20-10: la comprensión es semántica; las reglas quedan como estructura y guardarraíles):
 *   filtros de silencio → pausa semanal → adjuntos → ¿contesta a la oferta del asesor? → reglas ESTRUCTURALES (menú por
 *   números, ik:, códigos OV, datos de envío, asentimientos, un número suelto como cantidad/elección) → agente con
 *   herramientas (Bot\Agente, si `ia.agente` está encendido; en 'sombra' solo deja traza) → clasificador e5 (Embedding,
 *   si está activo y seguro) → reglas (Intencion) → Gemini clasificador → reconducir → Verificador → efectos.
 *
 * Memoria y reconducción: el bot recuerda por cliente (Bot\Memoria) y, cuando la charla se sale del hilo,
 * la devuelve al siguiente paso de venta (reconducir); al tercer desvío seguido deriva a un asesor.
 */
final class Motor
{
    private const SESION_MIN = 30;

    public static function responder(int $cid, string $numero, string $texto, array $ctx = []): array
    {
        $sim = ! empty($ctx['simular']);
        $t0 = microtime(true);
        $S = [
            'cid' => $cid, 'numero' => preg_replace('/\D/', '', $numero), 'texto' => trim($texto), 'tipo' => (string) ($ctx['tipo'] ?? 'texto'),
            'nombre' => (string) ($ctx['nombre'] ?? ''), 'sim' => $sim, 'ctx' => $ctx, 'pasos' => [], 'extra' => [], 'etapa' => null, 'cfg' => [],
            'ahora' => isset($ctx['ahora']) ? Carbon::instance($ctx['ahora'])->setTimezone(Pausa::TZ) : Carbon::now(Pausa::TZ),
            'ia' => ($ctx['ia'] ?? true) !== false,
        ];
        try {
            $S['cfg'] = Config::de($cid);
            // Guion «evidencia» (Bot\Guion): si está activo y con pasos, aparece en el menú (opción 6) y atiende la confianza.
            try { $S['guion'] = Guion::activo($cid, Guion::EVIDENCIA); } catch (\Throwable $e) { $S['guion'] = null; }
            $S['ses'] = $sim ? (array) ($ctx['sesion'] ?? []) : (array) Cache::get(self::claveSesion($cid, $numero), []);
            $S['pedido_antes'] = (int) ($S['ses']['pedido']['id'] ?? 0);
            $S['mem'] = Memoria::vacia();
            try {
                $S['mem'] = $sim ? Memoria::normalizar((array) ($ctx['memoria'] ?? [])) : Memoria::cargar($cid, $numero);
            } catch (\Throwable $e) { /* sin memoria se sigue */ }
            $R = self::decidir($S);
        } catch (\Throwable $e) {
            Log::warning("Bot IK [{$cid}] falló: " . $e->getMessage() . ' @' . basename($e->getFile()) . ':' . $e->getLine());
            $S['pasos'][] = ['paso' => 'bot.error', 'resumen' => mb_substr($e->getMessage(), 0, 150), 'detalle' => ['archivo' => basename($e->getFile()) . ':' . $e->getLine()], 'ms' => null];
            $R = self::falloInterno($S);
        }

        // El Verificador tampoco puede tumbar el turno: si falla, sale una línea segura y el bot sigue.
        try {
            $R = self::cerrar($S, $R);
        } catch (\Throwable $e) {
            Log::warning("Bot IK [{$cid}] cerrar falló: " . $e->getMessage() . ' @' . basename($e->getFile()) . ':' . $e->getLine());
            $S['pasos'][] = ['paso' => 'bot.error', 'resumen' => 'cerrar: ' . mb_substr($e->getMessage(), 0, 150), 'detalle' => [], 'ms' => null];
            $R = ['respuestas' => [Variantes::original('error.reintenta')], 'derivar' => false, 'intencion' => (string) ($R['intencion'] ?? 'desconocido'),
                'regla' => 'error_interno', 'plantilla' => null, 'modelo' => $R['modelo'] ?? null, 'motivo_derivacion' => null];
        }
        $ms = (int) round((microtime(true) - $t0) * 1000);
        $R['pasos'] = $S['pasos'];
        $R['sesion'] = $S['ses'];
        if (! $sim) self::efectos($S, $R, $ms);
        return $R;
    }

    /**
     * Fallo interno del motor: el bot NUNCA muestra el error al cliente ni le entrega el chat a un asesor por un
     * fallo propio (eso dejaba al cliente con «error: Error» y el bot callado 2 h). Contesta algo seguro y sigue;
     * el detalle queda en el log y en la traza `bot.error` —la notificación es interna, no en la conversación—.
     */
    private static function falloInterno(array &$S): array
    {
        return self::r($S, [Variantes::texto($S, 'error.reintenta')], 'desconocido', 'error_interno');
    }

    /** ¿Está en pausa semanal este momento? (lo usa el webhook antes de transcribir un audio). */
    public static function enPausa(int $cid, ?Carbon $ahora = null): bool
    {
        return Pausa::activa(Config::de($cid), $ahora ?? Carbon::now(Pausa::TZ));
    }

    // ═════════════════════════ decisión ═════════════════════════

    private static function decidir(array &$S): array
    {
        $cid = $S['cid'];
        $cfg = $S['cfg'];
        $ctx = $S['ctx'];

        // ── Silencios: apagado, persona, equipo, piloto ────────────────
        if (! $S['sim'] || ! empty($ctx['filtros'])) {
            $motivo = null;
            if (! Config::activo($cid)) $motivo = 'apagado';
            elseif (Prospectos::tomada($cid, $S['numero'])) $motivo = 'persona';
            elseif (self::esEquipo($cid, $S['numero'])) $motivo = 'equipo';
            elseif (WhatsApp::fueraDePiloto($cid, $S['numero'])) $motivo = 'piloto';
            if ($motivo !== null) return self::r($S, [], 'silencio', $motivo, null, false, null, 1.0);
        }

        // ── Pausa semanal: UN aviso por cliente y día, nada más ────────
        if (Pausa::activa($cfg, $S['ahora'])) {
            $dia = $S['ahora']->toDateString();
            $toca = $S['sim'] ? (($S['ses']['pausa_dia'] ?? null) !== $dia) : Pausa::tocaAvisar($cid, $S['numero'], $S['ahora']);
            $S['ses']['pausa_dia'] = $dia;
            $S['pasos'][] = ['paso' => 'bot.pausa', 'resumen' => $toca ? 'Pausa semanal: se avisa al cliente (1 vez al día)' : 'Pausa semanal: ya se le avisó hoy, en silencio', 'detalle' => ['hasta' => Pausa::ventana($cfg, $S['ahora'])[1]->toIso8601String()], 'ms' => null];
            return self::r($S, $toca ? [Pausa::mensaje($cfg, $S)] : [], 'pausa', '§10.8', null, false, null, 1.0);
        }

        // ── Adjuntos ───────────────────────────────────────────────────
        $tipo = $S['tipo'];
        if (in_array($tipo, ['imagen', 'documento'], true)) {
            $comoTexto = $S['texto'] !== '' && ($S['ses']['modalidad'] ?? null) === 'consolidado'
                && Texto::tiene(Texto::norm($S['texto']), '(llevo|son|total|seleccion|escogi)\D{0,12}\d|\d{1,3}\s+(perfumes|unidades|frascos)');
            if (! $comoTexto) return self::voucher($S);
        } elseif (in_array($tipo, ['audio'], true) && $S['texto'] === '') {
            return self::r($S, [Variantes::texto($S, 'audio.no_escuche')], 'desconocido', '§10.8', null, false, null, 0.5);
        } elseif (! in_array($tipo, ['texto', 'audio', 'imagen', 'documento'], true) && $S['texto'] === '') {
            return self::r($S, [], 'adjunto', 'sin_respuesta', null, false, null, 1.0);
        }

        // ── Modo menú (Bot\MenuFijo): solo responde a los números; nada de interpretar ni redactar ──
        $fijo = $S['sim'] && is_array($ctx['menu_fijo'] ?? null) ? $ctx['menu_fijo'] : MenuFijo::de($cid);
        if (MenuFijo::activo($fijo)) {
            $R = self::menuFijo($S, $fijo);
            $S['ses']['visto'] = true;
            $S['ses']['ultima_intencion'] = $R['intencion'];
            if (! empty($S['etapa']) && ! $S['sim']) PagoWhatsApp::avanzar($cid, $S['numero'], $S['etapa'][0], $S['etapa'][1]);
            return $R;
        }

        // ── ¿Contesta a «¿te paso con un asesor?» del turno anterior? ──
        if ($S['texto'] !== '' && ($of = self::ofertaAsesor($S)) !== null) return $of;

        // ── Intención ──────────────────────────────────────────────────
        $esPrimero = empty($S['ses']['visto']);
        $an = Catalogo::analizar($cid, $S['texto']);
        $S['an'] = $an;
        $cls = Intencion::clasificar($S['texto'], $S['ses'], $cfg, $an, ['guion_evidencia' => $S['guion'] ?? null]);
        $S['pide_datos_envio'] = $cls['regla'] === 'pide_datos_envio';
        $S['pasos'][] = ['paso' => 'bot.intencion', 'resumen' => $cls['intencion'] . ' (' . $cls['como'] . ', ' . number_format($cls['confianza'], 2) . ')',
            'detalle' => ['intencion' => $cls['intencion'], 'confianza' => $cls['confianza'], 'como' => $cls['como'], 'regla_interna' => $cls['regla'],
                'productos' => array_map(fn ($i) => $i['tipo'] . ':' . $i['nombre'], $an['items'])], 'ms' => null];

        $R = self::conocimientoTurno($S, $cls);
        if ($R === null && ! self::esEstructural($cls, $S)) {
            // 0) Una frase que el dueño aprobó en Aprendizaje (21-10): coincidencia EXACTA del texto normalizado, sin similitud.
            $R = self::aprendida($S, $cls);
            // 1) El agente con herramientas (capa semántica), si está encendido. En 'sombra' deja traza y devuelve null.
            $modoAgente = Config::agente($cfg);
            if ($R === null && $modoAgente !== 'off' && $S['ia'] && Llm::disponible($cfg)) {
                $R = self::agente($S, $modoAgente);
            }
            // 2) El clasificador e5 decide si está seguro (y no contradice un perfume nombrado); si no, opina en sombra.
            if ($R === null && ($e = self::embedding($S, $cls)) !== null) {
                $R = in_array($e['intencion'], ['charla', 'fuera_tema'], true)
                    ? self::reconducir($S, $e['intencion'])
                    : self::atender($S, ['intencion' => $e['intencion'], 'confianza' => $e['confianza'], 'como' => 'embedding', 'regla' => 'embedding', 'extra' => $e['extra'] ?? []]);
            }
        }
        // 3) Las reglas (y, para lo desconocido, Gemini clasificador y la reconducción).
        if ($R === null) {
            if (in_array($cls['intencion'], ['charla', 'fuera_tema'], true)) {
                $R = self::reconducir($S, $cls['intencion']);
            } elseif ($cls['intencion'] === 'desconocido') {
                $R = self::desconocido($S, $cls, $esPrimero);
            } else {
                $R = self::atender($S, $cls);
            }
        }

        // Los desvíos se cuentan «seguidos»: cualquier respuesta que no reconduce reinicia la cuenta.
        if (empty($S['reconducido'])) $S['ses']['reconduce_n'] = 0;
        // La tanda de evidencia pendiente («responde más») se olvida en cuanto el cliente habla de otra cosa.
        if ($R['intencion'] !== 'evidencia' && ($S['ses']['espera'] ?? null) === 'evidencia_mas') { $S['ses']['espera'] = null; unset($S['ses']['guion_desde']); }
        $S['ses']['visto'] = true;
        $S['ses']['ultima_intencion'] = $R['intencion'];
        // El menú sigue armado (menu_hasta) aunque se hayan dado otras respuestas: el cliente ve el menú
        // más arriba en el chat y teclea «3» después de haber pedido el stock.
        if (! empty($S['etapa']) && ! $S['sim']) PagoWhatsApp::avanzar($cid, $S['numero'], $S['etapa'][0], $S['etapa'][1]);
        return $R;
    }

    /**
     * Modo menú: «0»/«menú»/saludo → el menú; un número → la respuesta que escribió el dueño + el pie; con `espera = orden`,
     * lo que no sea un número se lee como código OV01-…; cualquier otra cosa → «te atiendo por el menú» + el menú.
     * Lo que escribió el dueño entra en $S['extra']: sus cifras pasan el Verificador.
     */
    private static function claveMenu(int $cid, string $numero): string
    {
        return "bot_ik:menu_enviado:{$cid}:{$numero}";
    }

    private static function menuFijo(array &$S, array $m): array
    {
        $cfg = $S['cfg'];
        $S['fijo'] = true;
        foreach (['saludo', 'pie', 'pie_menu', 'no_entiendo'] as $k) $S['extra'][] = $m[$k];
        $pie = fn (string $t) => MenuFijo::conPie($t, $m, $cfg, $S['nombre']);
        $menu = function (?string $intro, string $regla) use (&$S, $m, $cfg) {
            $S['ses']['espera'] = null;
            $S['ses']['menu_hasta'] = time() + 1200;
            // Fuera de la sesión, que dura 30 min: el silencio puede durar horas.
            $S['ses']['menu_enviado'] = time();
            if (! $S['sim']) Cache::put(self::claveMenu($S['cid'], $S['numero']), time(), now()->addHours(MenuFijo::MAX_SILENCIO_HORAS));
            return self::r($S, [MenuFijo::mensajeMenu($m, $cfg, $S['nombre'], $intro)], 'menu', $regla, ['plantilla' => 'modo menú', 'vars' => ['OPCIONES' => 'escritas por el dueño']], false, null, 1.0);
        };

        $elige = MenuFijo::eleccion($m, $S['texto']);
        $S['pasos'][] = ['paso' => 'bot.menu_fijo', 'resumen' => $elige === null ? 'No es una opción del menú' : ($elige === 0 ? 'Vuelve al menú' : "Opción {$elige}"),
            'detalle' => ['eleccion' => $elige, 'espera' => $S['ses']['espera'] ?? null], 'ms' => null];

        // Esperaba el código de la orden: lo que no sea una opción se lee como código.
        if ($elige === null && ($S['ses']['espera'] ?? null) === 'orden') {
            $S['ses']['espera'] = null;
            $R = self::orden($S, []);
            $ult = count($R['respuestas']) - 1;
            if ($ult >= 0 && is_string($R['respuestas'][$ult])) $R['respuestas'][$ult] = $pie($R['respuestas'][$ult]);
            return $R;
        }
        // Su voucher llegó antes que el pedido y el acuse le preguntó qué perfume quiere: eso NO se manda al menú, se
        // anota en la orden que creó el voucher (la caja la valida contra la captura).
        if ($elige === null && ! $S['sim']) {
            $item = collect(Catalogo::analizar($S['cid'], $S['texto'])['items'] ?? [])->first(fn ($x) => ! empty($x['id']));
            $q = $item ? (Texto::cantidad($S['texto']) ?? 1) : 0;
            if ($item && ($cod = self::completarOrdenVacia($S, (int) $item['id'], $q))) {
                $S['extra'][] = $cod;
                $S['extra'][] = (string) $q;
                $S['etapa'] = ['pago', "completó {$cod} con {$q} × {$item['nombre']}"];
                return self::r($S, [$pie(Variantes::texto($S, 'producto.orden_registrada', ['orden' => $cod]))], 'stock_consulta', 'menu_fijo:orden_vacia');
            }
        }
        // Ya tiene el menú: repetirlo a cada mensaje era spam. Calla hasta que elija o pase el tiempo configurado.
        $enviado = (int) ($S['sim'] ? ($S['ses']['menu_enviado'] ?? 0) : Cache::get(self::claveMenu($S['cid'], $S['numero']), 0));
        if ($elige === null && time() - $enviado < (float) ($m['silencio_horas'] ?? 0) * 3600) {
            return self::r($S, [], 'silencio', 'menu_fijo:ignorado', null, false, null, 1.0);
        }
        if ($elige === 0 || ($elige === null && empty($S['ses']['visto']))) return $menu(null, 'menu_fijo');
        if ($elige === null || $elige > count($m['opciones'])) return $menu($m['no_entiendo'], 'menu_fijo:no_es_opcion');

        $o = $m['opciones'][$elige - 1];
        $S['extra'][] = $o['texto'];
        $texto = MenuFijo::rellenar($o['texto'], $cfg, $S['nombre']);
        $S['ses']['espera'] = null;
        $regla = "menu_fijo:{$elige}";
        switch ($o['tipo']) {
            case 'asesor':
                return self::derivacion($S, 'asesor', 'eligió «' . $o['etiqueta'] . '» en el menú', $regla, $texto, true);
            case 'pago':
                $p = Plantillas::pago($cfg, 'pagos');
                $S['etapa'] = ['cotizando', 'pidió los datos de pago'];
                $S['ses']['pago_enviado'] = true;
                // Sin cuenta en la configuración, solo vale si el dueño la escribió en su propio texto.
                if (! $p && ! preg_match('/\d{6,}/', preg_replace('/[\s\-]/', '', $texto))) return self::faltante($S, 'pago_datos', 'cuenta o titular de pagos');
                $l = array_values(array_filter([$texto, $p['texto'] ?? null]));
                $l[count($l) - 1] = $pie($l[count($l) - 1]);
                return self::r($S, $l, 'pago_datos', $regla, $p ?: null);
            case 'voucher':
                $S['ses']['espera'] = 'voucher';
                $S['etapa'] = ['cotizando', 'va a mandar su pago'];
                return self::r($S, [$pie($texto)], 'voucher', $regla);
            case 'orden':
                $S['ses']['espera'] = 'orden';
                return self::r($S, [$pie($texto)], 'orden_estado', $regla);
            case 'catalogo':
                $S['etapa'] = ['interesado', 'pidió el catálogo'];
                return self::r($S, [$pie($texto)], 'stock_lista', $regla);
        }
        return self::r($S, [$pie($texto)], 'menu_opcion', $regla);
    }

    /** El conocimiento participa después de silencios, adjuntos y reglas de seguridad. */
    private static function conocimientoTurno(array &$S, array $cls): ?array
    {
        if (! Conocimiento::ajustes($S['cfg'])['activo']) return null;
        $cid = $S['cid'];
        $n = Texto::norm($S['texto']);
        // Una regla dura o un perfume nombrado conserva la decisión del catálogo.
        $duro = ! empty($S['an']['items']) || in_array($cls['intencion'], ['asesor', 'saldo_reclamo', 'incidencia_envio', 'devolucion', 'voucher', 'pago', 'orden_estado', 'orden_pago'], true);
        if ($duro || Flujos::esSalida($S['texto'])) {
            Flujos::limpiar($S); unset($S['ses']['conocimiento_opciones']);
            return null;
        }
        $libres = MenuLibre::de($cid);
        $eleccion = null;
        if (preg_match('/^ik:libre([6-9])$/', $n, $m)) $eleccion = (int) $m[1] - 6;
        elseif (! empty($S['ses']['ultimo_menu']) && ($S['ses']['menu_hasta'] ?? 0) >= time() && empty($S['ses']['flujo']) && empty($S['ses']['conocimiento_opciones']) && preg_match('/^[6-9]$/', $n)) $eleccion = (int) $n - 6;
        if ($eleccion !== null && isset($libres[$eleccion])) {
            $x = $libres[$eleccion];
            $S['pasos'][] = ['paso' => 'bot.menu_libre', 'resumen' => $x['etiqueta'], 'detalle' => $x, 'ms' => null];
            switch ($x['tipo']) {
                case 'flujo': return self::flujoRespuesta($S, Flujos::turno($S, $x['destino']));
                case 'pregunta':
                    $p = Preguntas::activa($cid, (int) $x['destino']);
                    if ($p) return self::faqRespuesta($S, $p);
                    break;
                case 'documento':
                    $d = Documentos::apertura($cid, (int) $x['destino']);
                    if ($d) { $S['extra'][] = $d['texto']; $S['ses']['conocimiento_doc'] = ['id' => $d['id'], 'hasta' => time() + 1800]; return self::r($S, [Conocimiento::conVocativo($d['texto'], $S)], 'conocimiento', 'documento:' . $d['id']); }
                    break;
                case 'evidencia': return self::evidencia($S, []);
                case 'asesor': return self::derivacion($S, 'asesor', 'menú libre', 'menu_libre');
                case 'texto': $S['extra'][] = $x['destino']; return self::r($S, [Conocimiento::conVocativo($x['destino'], $S)], 'conocimiento', 'menu_libre');
            }
            return self::r($S, ['Mi king, esa opción ya no está disponible. Escribe menú para volver.'], 'conocimiento', 'destino_no_disponible');
        }
        if (! empty($S['ses']['flujo'])) {
            if (($S['ses']['flujo']['hasta'] ?? 0) < time()) Flujos::limpiar($S);
            else { $r = self::flujoRespuesta($S, Flujos::turno($S, null, $S['texto'])); if ($r) return $r; }
        }
        $ops = $S['ses']['conocimiento_opciones'] ?? null;
        if ($ops) {
            unset($S['ses']['conocimiento_opciones']);
            if (($ops['hasta'] ?? 0) >= time() && preg_match('/^[1-3]$/', $n)) {
                $id = $ops['ids'][(int) $n - 1] ?? null;
                $p = $id ? Preguntas::activa($cid, (int) $id) : null;
                if ($p) return self::faqRespuesta($S, $p);
            }
        }
        if (self::esEstructural($cls, $S)) return null;
        if (! empty($S['ses']['espera']) && ! in_array($S['ses']['espera'], ['retomar', 'evidencia_mas'], true)) return null;
        if ($f = Flujos::disparador($cid, $S['texto'])) {
            $r = self::flujoRespuesta($S, Flujos::turno($S, $f['clave']));
            if ($r) return $r;
        }
        $foco = $S['ses']['conocimiento_doc'] ?? [];
        $r = Conocimiento::responder($cid, $S['texto'], ['cfg' => $S['cfg'], 'ia' => $S['ia'], 'simular' => $S['sim'],
            'numero' => $S['numero'], 'nombre' => $S['nombre'], 'doc_foco' => ($foco['hasta'] ?? 0) >= time() ? ($foco['id'] ?? null) : null]);
        if (! $r) {
            if ($cls['intencion'] === 'desconocido' && ! $S['sim']) Conocimiento::registrarHueco($cid, $S['texto'], $S['numero'], $S['nombre'], 'sin_coincidencia');
            return null;
        }
        if (isset($r['traza'])) $S['pasos'][] = ['paso' => 'bot.conocimiento'] + $r['traza'];
        if ($r['tipo'] === 'faq') return self::faqRespuesta($S, $r);
        if ($r['tipo'] === 'ambigua') {
            $S['ses']['conocimiento_opciones'] = ['ids' => array_column($r['opciones'], 'id'), 'hasta' => time() + 900];
            $lineas = ['Mi king, ¿a cuál de estas preguntas te refieres?'];
            foreach ($r['opciones'] as $i => $o) $lineas[] = ($i + 1) . '. ' . $o['pregunta'];
            return self::r($S, [implode("\n", $lineas)], 'conocimiento', 'faq_ambigua');
        }
        if ($r['tipo'] === 'documento') {
            // Solo hechos recuperados, nunca admitir las cifras que redactó el modelo como fuente de sí mismo.
            foreach ($r['fragmentos'] as $f) foreach (Documentos::fragmentos($cid, (int) $f['documento_id']) as $frag) if ($frag['id'] === $f['id']) $S['extra'][] = $frag['texto'];
            $S['modelo'] = $r['modelo'] ?? null;
            return self::r($S, [Conocimiento::conVocativo($r['respuesta'], $S)], 'conocimiento', 'documento:' . $r['documento_id']);
        }
        if (! $S['sim']) Conocimiento::registrarHueco($cid, $S['texto'], $S['numero'], $S['nombre'], $r['motivo'], $r['traza']['detalle'] ?? []);
        return self::derivacion($S, 'conocimiento', 'sin_conocimiento', 'sin_conocimiento', 'Mi king, no tengo ese dato en la información del negocio.');
    }

    private static function faqRespuesta(array &$S, array $p): array
    {
        if (! $S['sim']) Preguntas::usada($S['cid'], $p['id']);
        $S['pasos'][] = ['paso' => 'bot.pregunta', 'resumen' => 'Pregunta n.º ' . $p['id'] . ': ' . $p['pregunta'], 'detalle' => ['id' => $p['id']], 'ms' => null];
        return self::r($S, Preguntas::mensajes($p, $S), 'conocimiento', 'pregunta:' . $p['id']);
    }

    private static function flujoRespuesta(array &$S, ?array $r): ?array
    {
        if (! $r || $r['salir']) return null;
        if ($r['accion']) {
            $a = $r['accion'];
            return self::derivacion($S, 'flujo', $a['motivo'], 'flujo:' . $r['clave'], $a['texto'] ?: null, $a['modo'] === 'pasar');
        }
        return self::r($S, $r['mensajes'], 'flujo', 'flujo:' . $r['clave']);
    }

    private static function desconocido(array &$S, array $cls, bool $esPrimero): array
    {
        $cfg = $S['cfg'];
        // «ok», «ya», «a ver»: asiente o pide un momento. Se calla (contestar pisaba lo que acababa de mandar).
        // Si es lo primero que escribe, sí se le atiende: no hay nada antes a lo que asentir.
        if (! empty($cls['extra']['asentimiento']) && ! $esPrimero) {
            $S['pasos'][] = ['paso' => 'bot.silencio', 'resumen' => 'asentimiento: no hay nada que contestar', 'detalle' => ['regla' => 'asentimiento'], 'ms' => null];
            return self::r($S, [], 'silencio', null, null, false, null, 0.7);
        }
        if (! empty($cls['extra']['charla'])) return self::reconducir($S, 'charla');
        // «¿Eres un bot?»: lo dice y OFRECE el asesor (ficha §1); antes el e5 lo mandaba derecho a una persona (20-10, hallazgo 8).
        if (! empty($cls['extra']['es_bot'])) {
            return self::derivacion($S, 'como_funciona', 'preguntó si es un bot', '§10.8', Variantes::texto($S, 'asesor.es_bot'));
        }

        // (El clasificador e5 ya tuvo su turno en decidir(): aquí llega lo que ni él entendió.)
        // Primer mensaje corto que no se entiende («hey», «info»): el menú. Uno largo no es un saludo (20-10, hallazgo 3).
        if ($esPrimero && count(Texto::palabras($S['texto'])) <= 4) {
            $R = self::menuR($S);
            $R['regla'] = 'primer_contacto';
            return $R;
        }
        // ¿Gemini entiende lo que las reglas no? Solo clasifica; la respuesta sigue siendo la fija.
        if ($S['ia'] && empty($S['gemini_caido']) && Llm::disponible($cfg)) {
            $c = Llm::clasificar($S['texto'], Intencion::PARA_IA, $S['ses']['ultima_intencion'] ?? null);
            $S['pasos'][] = ['paso' => 'bot.modelo', 'resumen' => 'clasificar: ' . ($c['intencion'] ?? ($c['charla'] ? 'charla' : 'sin resultado')) . ($c['error'] ? ' (' . $c['error'] . ')' : ''),
                'detalle' => ['modelo' => $c['modelo'], 'ms' => $c['ms'], 'tokens' => $c['tokens'], 'fallback' => $c['error']], 'ms' => $c['ms']];
            $S['modelo'] = $c['modelo'];
            if ($c['intencion']) {
                $cls2 = ['intencion' => $c['intencion'], 'confianza' => 0.7, 'como' => 'ia', 'regla' => 'gemini', 'extra' => []];
                $S['pasos'][] = ['paso' => 'bot.intencion', 'resumen' => $c['intencion'] . ' (ia)', 'detalle' => ['intencion' => $c['intencion'], 'como' => 'ia'], 'ms' => null];
                return self::atender($S, $cls2);
            }
            // La charla ya no la redacta el modelo: se contesta con una línea fija y se devuelve al siguiente paso de venta.
            if ($c['charla']) return self::reconducir($S, 'charla');
        }
        return self::reconducir($S, 'desconocido');
    }

    /**
     * Gancho del clasificador por embeddings (servicio aparte, opcional). Si la clase no existe, devuelve null o no
     * está activa, el comportamiento es exactamente el de siempre (Gemini y, si no, reconducir/derivar).
     *
     * @return array{intencion:string,confianza:float}|null
     */
    private static function embedding(array &$S, array $cls = []): ?array
    {
        if (! class_exists(\App\Support\Botica\Bot\Embedding::class)) return null;
        try {
            $r = \App\Support\Botica\Bot\Embedding::clasificar($S['texto'], [
                'ultima_intencion' => $S['ses']['ultima_intencion'] ?? null, 'espera' => $S['ses']['espera'] ?? null,
            ]);
        } catch (\Throwable $e) {
            return null;
        }
        if (! is_array($r) || empty($r['intencion'])) return null;
        $i = (string) $r['intencion'];
        $conf = (float) ($r['confianza'] ?? 0);
        $reglas = (string) ($cls['intencion'] ?? 'desconocido');
        // Sombra: cuando las reglas también opinan, la traza anota si coinciden (sirve para medir con mensajes reales).
        if ($reglas !== 'desconocido') {
            $coincide = $i === $reglas;
            $S['pasos'][] = ['paso' => 'bot.embedding', 'resumen' => 'sombra: ' . $i . ' ' . number_format($conf, 2) . ($coincide ? ' (coincide)' : ' (DIFIERE de las reglas: ' . $reglas . ')'),
                'detalle' => ['embedding' => $i, 'confianza' => $conf, 'reglas' => $reglas, 'coincide' => $coincide, 'activa' => $r['activa'] ?? null, 'top' => $r['top'] ?? null, 'modelo' => $r['modelo'] ?? null], 'ms' => $r['ms'] ?? null];
        }
        if (($r['activa'] ?? false) !== true) return null;
        $permitidas = array_merge(Intencion::PARA_IA, ['saludo', 'menu', 'gracias', 'charla', 'fuera_tema']);
        // Guardarraíles cuando las reglas ya decidieron: un perfume nombrado no es charla (hallazgo 9), y un saludo/gracias/menú
        // del e5 no pisa una intención concreta de las reglas.
        $hayItems = ! empty($S['an']['items']);
        if ($reglas !== 'desconocido') {
            // Misma intención: se queda la lectura de las reglas (trae los extras: código, cantidad, DNI, insiste…).
            if ($i === $reglas) return null;
            // Respuesta a una pregunta pendiente del bot (cantidad, elección, retomar) o un número con contexto: criterio §5.2 de la ficha.
            if ($i === 'cantidad' || in_array((string) ($cls['regla'] ?? ''), ['cantidad_pedido', 'cantidad_ambigua', 'eleccion_lista', 'retomar_si', 'retomar_no', 'retomar_cuantas', 'unidades_del_consolidado', 'dni_que_tiene'], true)) return null;
            if (in_array($i, ['charla', 'fuera_tema', 'desconocido', 'saludo', 'gracias', 'menu'], true)) return null;
            if ($hayItems && ! in_array($i, ['stock_consulta', 'precio_consulta', 'preventa_unirse', 'consolidado_pedido'], true)) return null;
            if (in_array($reglas, Intencion::DERIVAN, true)) return null;   // un reclamo detectado no se reinterpreta
            // Corrige a las reglas solo muy seguro (INFORME.md §4: con ≥ 0,90 la combinada sube de 0,69 a 0,83).
            if ($conf < 0.90) return null;
        } elseif ($hayItems && in_array($i, ['charla', 'fuera_tema', 'desconocido'], true)) {
            return null;
        }
        $S['pasos'][] = ['paso' => 'bot.modelo', 'resumen' => 'embedding: ' . $i . ' ' . number_format($conf, 2),
            'detalle' => ['modelo' => $r['modelo'] ?? 'embedding', 'intencion' => $i, 'confianza' => $conf, 'ms' => $r['ms'] ?? null], 'ms' => isset($r['ms']) ? (int) $r['ms'] : null];
        $extra = [];
        // La etiqueta `cantidad` del e5 vale cuando hay un pedido en la sesión esperando la cantidad (20-10, hallazgo 1).
        if ($i === 'cantidad') {
            $q = Texto::cantidadTexto($S['texto']);
            if ($q === null) return null;
            $i = 'stock_consulta';
            // Con pedido esperando la cantidad es esa cantidad; sin pedido («3 nomas» tras un nombre que no ubicó) se pregunta de cuál.
            $extra = ! empty($S['ses']['pedido']['id']) && ($S['ses']['espera'] ?? null) === 'cantidad' ? ['web' => true, 'cantidad' => $q] : ['cantidad_suelta' => $q];
        }
        if (! in_array($i, $permitidas, true)) return null;
        // Umbral por intención (20-10, hallazgo 8): descuento, confianza y asesor derivan o cambian de tema; el e5 solo
        // manda ahí con ≥ 0,85 («eres un bot» → asesor 0,57 derivaba y el bot se callaba 2 h).
        if (in_array($i, ['descuento_pedido', 'confianza', 'asesor'], true) && $conf < 0.85) {
            $S['pasos'][] = ['paso' => 'bot.modelo', 'resumen' => "embedding: {$i} por debajo del umbral 0,85, se descarta", 'detalle' => ['intencion' => $i, 'confianza' => $conf, 'umbral' => 0.85], 'ms' => null];
            return null;
        }
        $S['modelo'] = (string) ($r['modelo'] ?? 'embedding');
        $S['pasos'][] = ['paso' => 'bot.intencion', 'resumen' => $i . ' (embedding)', 'detalle' => ['intencion' => $i, 'como' => 'embedding', 'confianza' => $conf], 'ms' => null];
        return ['intencion' => $i, 'confianza' => $conf, 'extra' => $extra];
    }

    /**
     * Reglas que son ESTRUCTURA, no comprensión (20-10): deterministas y baratas, deciden antes que el agente y el e5.
     * Menú por números e ik:, «menú», códigos OV01-…, datos de envío con DNI/celular, el fallo de la web al subir la
     * captura, asentimientos y charla ligera de una palabra, y un número suelto cuando el bot espera cantidad o elección.
     */
    private static function esEstructural(array $cls, array $S): bool
    {
        $regla = (string) ($cls['regla'] ?? '');
        if (in_array($regla, ['menu_id', 'menu_numero', 'menu_palabra', 'espera_separar', 'datos_envio_recibidos', 'web_no_deja_subir', 'asentimiento', 'charla_ligera', 'evidencia_mas'], true)) return true;
        if ($regla === 'orden_o_pago_declarado' && ! empty($cls['extra']['codigo'])) return true;
        $n = Texto::norm($S['texto']);
        if (in_array($regla, ['cantidad_pedido', 'eleccion_lista', 'retomar_si', 'retomar_no', 'retomar_cuantas'], true) && preg_match('/^\d{1,4}$/', $n)) return true;
        return false;
    }

    /**
     * Frase aprendida (Bot\Aprendizaje, 21-10): el dueño aprobó que este texto —igual una vez normalizado— es una intención de la
     * lista. Va después de los guardarraíles y de las reglas estructurales y antes del agente, el e5 y las reglas. Solo coincidencia
     * exacta. No se aplica mientras el bot espera una respuesta concreta (cantidad, elección, retomar): ahí manda la pregunta pendiente.
     * Traza `bot.aprendizaje` con el id del caso. Si algo falla devuelve null y el turno sigue como siempre.
     */
    private static function aprendida(array &$S, array $cls): ?array
    {
        if ($S['texto'] === '' || ! empty($S['ses']['espera'])) return null;
        try {
            $a = Aprendizaje::frase($S['cid'], $S['texto'], is_array($S['ctx']['aprendido'] ?? null) ? $S['ctx']['aprendido'] : null);
        } catch (\Throwable $e) {
            return null;
        }
        if (! $a || ! in_array($a['intencion'], Aprendizaje::APLICABLES, true)) return null;
        $i = $a['intencion'];
        $S['pasos'][] = ['paso' => 'bot.aprendizaje', 'resumen' => "Frase aprendida #{$a['id']}: {$i}" . (! empty($a['hipotetica']) ? ' (prueba)' : ''),
            'detalle' => ['id' => $a['id'], 'intencion' => $i, 'reglas' => $cls['intencion'] ?? null, 'hipotetica' => ! empty($a['hipotetica'])], 'ms' => null];
        if ($i === 'silencio') {
            $S['pasos'][] = ['paso' => 'bot.silencio', 'resumen' => 'frase aprendida: no hay nada que contestar', 'detalle' => ['regla' => 'aprendizaje'], 'ms' => null];
            return self::r($S, [], 'silencio', null, null, false, null, 0.9);
        }
        if (in_array($i, ['charla', 'fuera_tema'], true)) return self::reconducir($S, $i);
        return self::atender($S, ['intencion' => $i, 'confianza' => 1.0, 'como' => 'aprendizaje', 'regla' => 'aprendizaje', 'extra' => []]);
    }

    /**
     * El agente con herramientas (Bot\Agente). Modo 'on': su respuesta es la del turno (acciones → derivación/silencio del
     * motor). Modo 'sombra': corre sobre una copia del estado, deja la traza `bot.agente` con lo que habría contestado y
     * devuelve null para que responda el motor de siempre. Si falla o el Verificador lo tumba, null (siguen e5 y reglas).
     */
    private static function agente(array &$S, string $modo): ?array
    {
        $T = $S;
        $T['agente_sombra'] = $modo === 'sombra';
        $A = Agente::responder($T);
        $resumen = "agente ({$modo}): " . ($A['ok'] ? 'ok' : 'sin respuesta' . ($A['error'] ? " ({$A['error']})" : '')) . ' · ' . count($A['herramientas']) . ' herr. · ' . $A['ms'] . ' ms'
            . ($A['tokens'] !== null ? ' · ' . $A['tokens'] . ' tokens' : '') . ($A['rechazos'] ? ' · ' . count($A['rechazos']) . ' rechazos' : '') . ($A['accion'] ? ' · acción ' . $A['accion'] : '');
        $detalle = ['modo' => $modo, 'ok' => $A['ok'], 'herramientas' => array_map(fn ($h) => ['nombre' => $h['nombre'], 'args' => $h['args'], 'ok' => $h['ok'], 'error' => $h['error']], $A['herramientas']),
            'mensajes' => array_map(fn ($m) => is_array($m) ? ($m['texto'] ?? '') : $m, $A['respuestas']), 'mensajes_modelo' => $A['mensajes_modelo'], 'rechazos' => $A['rechazos'], 'accion' => $A['accion'], 'motivo' => $A['motivo'],
            'siguiente' => $A['siguiente'], 'intencion' => $A['intencion'], 'modelo' => $A['modelo'], 'tokens' => $A['tokens'], 'error' => $A['error']];
        $paso = ['paso' => 'bot.agente', 'resumen' => $resumen, 'detalle' => $detalle, 'ms' => $A['ms']];
        if ($modo === 'sombra') { $S['pasos'][] = $paso; return null; }
        if (! $A['ok']) {
            $S['pasos'][] = $paso;
            // Gemini no contestó a tiempo o no hubo conexión: no se le vuelve a preguntar en este turno (el clasificador de
            // desconocido() tardaría otros 20 s). Iteración 3: un turno llegó a 26 s por esto.
            if (preg_match('/tiempo_agotado|excepcion_|http_(429|5)/', (string) $A['error'])) $S['gemini_caido'] = true;
            return null;
        }
        // En vivo las herramientas ya tocaron la copia: se adopta (sesión, etapa, cifras permitidas, pasos).
        $S = $T;
        $S['pasos'][] = $paso;
        $S['modelo'] = $A['modelo'];
        $linea = $A['respuestas'] && is_string($A['respuestas'][0]) ? $A['respuestas'][0] : null;
        if ($A['accion'] === 'pasar_asesor') {
            return self::derivacion($S, 'asesor', 'agente: ' . ($A['motivo'] ?? 'pidió un asesor'), 'agente', $linea ?? Variantes::texto($S, 'asesor.directo'), true);
        }
        // La oferta del asesor lleva la intención del turno (lo que hizo con herramientas, o «conversacion»), no «desconocido»: el agente sí entendió.
        if ($A['accion'] === 'ofrecer_asesor') {
            return self::derivacion($S, $A['intencion'], 'agente: ' . ($A['motivo'] ?? 'no puede ayudar'), 'agente', $linea);
        }
        if ($A['accion'] === 'silencio') {
            $S['pasos'][] = ['paso' => 'bot.silencio', 'resumen' => 'agente: nada que contestar', 'detalle' => ['regla' => 'agente'], 'ms' => null];
            return self::r($S, [], 'silencio', null, null, false, null, 0.8);
        }
        if ($A['siguiente'] === 'asesor' && empty($S['ses']['oferta_asesor'])) {
            return self::derivacion($S, $A['intencion'], 'agente: ofrece el asesor', 'agente', $linea);
        }
        return self::r($S, $A['respuestas'], $A['intencion'], 'agente', $A['plantilla'] ? ['plantilla' => $A['plantilla'], 'vars' => ['HECHOS' => 'herramientas del agente']] : null, false, null, 0.85);
    }

    // ═════════════════════════ memoria y reconducción ═════════════════════════

    /** Anota en la traza `bot.memoria` qué hechos de la memoria usó esta respuesta (solo en vivo se guarda). */
    private static function usoMemoria(array &$S, string $para, array $hechos): void
    {
        $S['pasos'][] = ['paso' => 'bot.memoria', 'resumen' => $para, 'detalle' => $hechos, 'ms' => null];
    }

    /**
     * Saludo. Si el cliente vuelve (más de 6 h sin escribir) lo recibe por su nombre y, si dejó un pedido a medias
     * (menos de 24 h), le propone seguirlo. Con la conversación en marcha o sin memoria, es el menú de siempre.
     */
    private static function saludo(array &$S): array
    {
        $h = Memoria::horasSinEscribir($S['mem'], $S['ahora']);
        if ($h === null || ! empty($S['ses']['visto']) || ! empty($S['ses']['saludo_vuelta'])) {
            $R = self::menuR($S);
            $R['intencion'] = 'saludo';
            return $R;
        }
        $S['ses']['saludo_vuelta'] = true;
        $nom = Memoria::primerNombre($S['nombre'] !== '' ? $S['nombre'] : (string) ($S['mem']['nombre'] ?? ''));
        $texto = Variantes::texto($S, 'saludo.vuelve', ['cliente' => $nom !== '' ? ' ' . $nom : '']);
        $hechos = ['horas_sin_escribir' => $h, 'nombre_usado' => $nom !== ''];
        $ped = Memoria::pedidoVigente($S['mem'], $S['ahora']);
        if ($ped) {
            $texto .= "\n" . Variantes::texto($S, 'saludo.pedido', ['perfume' => $ped['nombre'], 'cant' => ! empty($ped['cantidad']) ? ' (' . (int) $ped['cantidad'] . ' u.)' : '']);
            $hechos['pedido_en_curso'] = ['nombre' => $ped['nombre'], 'cantidad' => $ped['cantidad'] ?? null, 'etapa' => $ped['etapa']];
            // El «sí / ese mismo / ¿cuántas te dije?» siguiente retoma ese pedido (20-10, hallazgo 11).
            $S['ses']['pedido'] = ['id' => (int) $ped['id']] + (! empty($ped['cantidad']) ? ['cantidad' => (int) $ped['cantidad']] : []);
            $S['ses']['espera'] = 'retomar';
        }
        self::usoMemoria($S, $ped ? 'Cliente que vuelve con un pedido a medias: lo retoma' : 'Cliente que vuelve: saludo por su nombre', $hechos);
        $m = Plantillas::menu($S['cfg'], $S['nombre'] !== '' ? $S['nombre'] : (string) ($S['mem']['nombre'] ?? ''), true, $S['guion'] ?? null, $S);
        $S['ses']['ultimo_menu'] = true;
        $S['ses']['menu_hasta'] = time() + 1200;
        return self::r($S, [$texto, $m], 'saludo', '§10.8', ['plantilla' => 'menú', 'vars' => ['NOMBRE' => 'perfil de WhatsApp', 'PEDIDO_EN_CURSO' => 'memoria del cliente']]);
    }

    /**
     * Reconducir: una línea corta y amable que devuelve al cliente al siguiente paso de venta según el estado
     * (cantidad pendiente → total/web pendiente → último perfume → pista del menú). Al tercer desvío seguido,
     * un asesor. Todo texto sale de plantillas fijas, de la memoria o del catálogo.
     */
    private static function reconducir(array &$S, string $motivo): array
    {
        $S['reconducido'] = true;
        $n = (int) ($S['ses']['reconduce_n'] ?? 0);
        if ($n >= 2) {
            $S['pasos'][] = ['paso' => 'bot.reconduce', 'resumen' => 'tercer desvío seguido → asesor', 'detalle' => ['motivo' => $motivo, 'intento' => $n + 1], 'ms' => null];
            return self::derivacion($S, 'desconocido', 'conversación fuera de tema', '§10.2', Variantes::texto($S, 'reconduce.tercero'));
        }
        [$estado, $paso, $fuente, $hechos] = self::siguientePaso($S);
        $tipo = in_array($motivo, ['charla', 'fuera_tema'], true) ? $motivo : 'desconocido';
        $linea = Variantes::texto($S, "reconduce.{$tipo}." . (min($n, 1) + 1)) . ' ' . $paso;
        $S['ses']['reconduce_n'] = $n + 1;
        $S['pasos'][] = ['paso' => 'bot.reconduce', 'resumen' => "{$estado} → " . mb_substr($paso, 0, 90),
            'detalle' => ['motivo' => $motivo, 'estado' => $estado, 'intento' => $n + 1, 'fuente' => $fuente], 'ms' => null];
        if ($fuente === 'memoria') self::usoMemoria($S, "Reconducción con datos de la memoria ({$estado})", $hechos);
        return self::r($S, [$linea], 'desconocido', '§10.8', null, false, null, 0.6);
    }

    /**
     * El siguiente paso de venta según lo que está pendiente. Prioridad: cantidad por responder → total/web por hacer
     * → último perfume consultado → pista del menú. Mira primero la sesión y luego la memoria del cliente.
     * Deja la sesión lista para que un número o un «sí» siguiente se entienda como respuesta.
     *
     * @return array{0:string,1:string,2:string,3:array} [estado, texto, fuente (sesion|memoria|ninguna), hechos]
     */
    private static function siguientePaso(array &$S): array
    {
        $cid = $S['cid'];
        $productos = collect(Catalogo::productos($cid));
        $ses = $S['ses'];
        $url = trim((string) ($S['cfg']['negocio']['tienda_url'] ?? ''));
        $ped = null; $fuente = 'sesion';
        $idSes = (int) ($ses['pedido']['id'] ?? 0);
        $ped = $idSes ? $productos->firstWhere('id', $idSes) : null;
        $cant = isset($ses['pedido']['cantidad']) ? (int) $ses['pedido']['cantidad'] : null;
        $espera = $ses['espera'] ?? null;
        $etapa = null;
        if ($ped && $espera === 'cantidad') $etapa = 'cantidad';
        elseif ($ped && $cant) $etapa = 'web';
        if (! $etapa) {
            // Sin pedido en la sesión (se venció o el cliente volvió): ¿lo recuerda la memoria?
            $m = Memoria::pedidoVigente($S['mem'], $S['ahora']);
            if ($m) {
                $p = $productos->firstWhere('id', (int) $m['id']);
                if ($p) { $ped = $p; $etapa = $m['etapa']; $cant = ! empty($m['cantidad']) ? (int) $m['cantidad'] : null; $fuente = 'memoria'; }
            }
        }
        if ($ped && $etapa === 'cantidad' && (float) $ped->stock > 0) {
            $S['ses']['pedido'] = ['id' => (int) $ped->id];
            $S['ses']['espera'] = 'cantidad';
            return ['espera cantidad', Variantes::texto($S, 'paso.cantidad', ['perfume' => $ped->name]), $fuente,
                ['pedido_en_curso' => ['nombre' => $ped->name, 'etapa' => 'cantidad']]];
        }
        if ($ped && $etapa === 'web' && $cant && $url !== '') {
            $S['ses']['pedido'] = ['id' => (int) $ped->id, 'cantidad' => $cant];
            return ['total dado, falta la web', Variantes::texto($S, 'paso.web', ['cant' => $cant, 'perfume' => $ped->name, 'url' => $url]), $fuente,
                ['pedido_en_curso' => ['nombre' => $ped->name, 'cantidad' => $cant, 'etapa' => 'web']]];
        }
        // Último perfume consultado: de la sesión, o de la memoria si fue hace menos de 24 h.
        $uc = $ses['ultima_consulta'] ?? null;
        $p = null; $fuente = 'sesion';
        if ($uc && ($uc['tipo'] ?? '') === 'producto') {
            $p = $productos->first(fn ($x) => Texto::norm((string) $x->name) === Texto::norm((string) $uc['nombre']));
        }
        if (! $p) {
            $r = Memoria::perfumeReciente($S['mem'], $S['ahora']);
            if ($r) { $p = $productos->firstWhere('id', (int) $r['id']); $fuente = 'memoria'; }
        }
        if ($p && (float) $p->stock > 0) {
            $S['ses']['pedido'] = ['id' => (int) $p->id];
            $S['ses']['espera'] = 'cantidad';
            return ['último perfume consultado', Variantes::texto($S, 'paso.ultimo', ['perfume' => $p->name]), $fuente, ['perfume_reciente' => $p->name]];
        }
        return ['sin pendientes', Variantes::texto($S, 'paso.menu'), 'ninguna', []];
    }

    // ═════════════════════════ respuestas por intención ═════════════════════════

    private static function atender(array &$S, array $cls): array
    {
        $cid = $S['cid'];
        $cfg = $S['cfg'];
        $i = $cls['intencion'];
        $x = $cls['extra'];
        $n = Texto::norm($S['texto']);
        $t = fn (string $re) => Texto::tiene($n, $re);
        $url = trim((string) $cfg['negocio']['tienda_url']);

        switch ($i) {
            case 'saludo':
                return self::saludo($S);
            case 'menu':
                $R = self::menuR($S);
                $R['intencion'] = $i;
                return $R;

            case 'gracias':
                return self::r($S, [Variantes::texto($S, 'gracias')], 'gracias', '§10.8');

            case 'asesor':
                // Enfado (estafa, denuncia, «no quiero bot»): una línea empática y directo a una persona (20-10, hallazgo 15).
                if ($cls['regla'] === 'enfado') {
                    $S['ses']['reclamo'] = true;
                    return self::derivacion($S, 'asesor', 'cliente molesto', '§10.4', Variantes::texto($S, 'asesor.enfado'));
                }
                $pAs = ! empty($x['producto_id']) ? collect(Catalogo::productos($cid))->firstWhere('id', (int) $x['producto_id']) : null;
                return self::derivacion($S, 'asesor', $pAs ? 'pidió un asesor por el ' . $pAs->name : 'pidió un asesor', '§10.4',
                    $pAs ? Variantes::texto($S, 'asesor.producto', ['perfume' => $pAs->name]) : Variantes::texto($S, 'asesor.directo'));
            case 'descuento_pedido':
                $desde = (int) $cfg['negocio']['descuento_desde'];
                return self::derivacion($S, $i, 'pide descuento', '§10.4', $desde > 0
                    ? Variantes::texto($S, 'asesor.descuento_desde', ['monto' => Texto::soles($desde)])
                    : Variantes::texto($S, 'asesor.descuento'));
            case 'saldo_reclamo':
                return self::derivacion($S, $i, 'consulta o reclamo de un monto', '§10.4', Variantes::texto($S, 'asesor.saldo'));
            case 'incidencia_envio':
                return self::derivacion($S, $i, 'incidencia con el envío', '§10.4', Variantes::texto($S, 'asesor.incidencia'));
            case 'devolucion':
                return self::derivacion($S, $i, 'pide devolución', '§10.4', Variantes::texto($S, 'asesor.devolucion'));
            case 'fuera_alcance':
                $dis = $cls['regla'] === 'disenador_sin_consolidado';
                return self::derivacion($S, $i, $dis ? 'perfume de diseñador sin consolidado configurado' : 'pide algo que no es perfume', '§10.4', $dis
                    ? Variantes::texto($S, 'fuera.disenador')
                    : Variantes::texto($S, 'fuera.otro'));

            case 'voucher':
                return self::r($S, [Variantes::texto($S, 'voucher.pide_captura'), Variantes::texto($S, 'voucher.pide_codigo')], 'voucher', '§10.5');

            case 'consejo_revender':
                return self::consejo($S);

            case 'como_funciona':
                if ($t('grupo|comunidad')) {
                    $g = Plantillas::grupo($cfg);
                    if ($g) return self::r($S, [Variantes::texto($S, 'grupo.intro'), $g['texto']], $i, '§10.8', $g);
                    return self::faltante($S, $i, 'grupo_link');
                }
                $p = Plantillas::comoFunciona($cfg, $S);
                return $p ? self::r($S, [$p['texto']], $i, '§10.3', $p) : self::faltante($S, $i, 'tienda_url');

            case 'mayorista_minimo':
                return self::mayorista($S);

            case 'evidencia':
            case 'confianza':
                // Con un reclamo previo en la sesión, «¿cómo sé que no es estafa?» no es curiosidad: va directo a una persona (20-10, hallazgo 15).
                if (! empty($S['ses']['reclamo'])) {
                    return self::derivacion($S, 'confianza', 'desconfianza tras un reclamo', '§10.4', Variantes::texto($S, 'confianza.reclamo'), true);
                }
                // Con el guion «evidencia» activo (lo escribe el dueño: fotos y videos de entregas), el bot lo manda tal cual.
                if (! empty($S['guion'])) return self::evidencia($S, $x);
                $i = 'confianza';
                $link = trim((string) $cfg['negocio']['grupo_link']);
                if ($link === '') return self::derivacion($S, $i, 'sin link del grupo para mostrar entregas', '§10.2', Variantes::texto($S, 'confianza.sin_grupo'));
                return self::r($S, [Variantes::texto($S, 'confianza.grupo', ['link' => $link]), Variantes::texto($S, 'confianza.grupo_mas')], $i, '§10.8', ['plantilla' => null, 'vars' => ['LINK_GRUPO' => 'config:negocio.grupo_link']]);

            case 'pago_datos':
                return self::pago($S, $x);

            case 'stock_lista':
                return self::stockLista($S, ! empty($x['pagina']) ? (int) $x['pagina'] : (! empty($x['siguiente']) ? ((int) ($S['ses']['cat_pagina'] ?? 1)) + 1 : 1));

            case 'stock_consulta':
            case 'precio_consulta':
                return self::producto($S, $i, $x);

            case 'preventa_info':
                return self::preventaInfo($S);
            case 'preventa_unirse':
                return self::preventaUnirse($S, $x);

            case 'consolidado_info':
            case 'consolidado_pedido':
                return self::consolidado($S, $i);
            case 'consolidado_dni':
                return self::consolidadoDni($S, $x);

            case 'remate_info':
                $f = Config::faltantesDe($cfg, 'remate');
                if ($f) return self::faltante($S, $i, 'remate: ' . implode(', ', $f));
                $S['etapa'] = ['interesado', 'preguntó por remates'];
                return self::r($S, [Variantes::texto($S, 'remate.intro'), trim($cfg['remate']['texto'])], $i, '§10.2', ['plantilla' => 'texto del dueño', 'vars' => ['TEXTO_REMATE' => 'config:remate.texto']]);

            case 'envio_info':
                return self::envioInfo($S);
            case 'envio_datos':
                // Datos de envío sin pago registrado: se anotan, pero lo que falta es el pago; el bot no da por
                // cerrado un pedido que nadie ha pagado (20-10, captura real: «debería pedirme el pago»).
                if (! self::tienePago($S)) {
                    $p = Plantillas::pago($cfg, 'pagos');
                    $S['etapa'] = ['cotizando', 'dio sus datos de envío sin pagar'];
                    $l = [Variantes::texto($S, 'envio.sin_pago')];
                    if ($p && empty($S['ses']['pago_enviado'])) { $l[] = $p['texto']; $S['ses']['pago_enviado'] = true; }
                    return self::r($S, $l, $i, '§10.1', count($l) > 1 ? $p : null);
                }
                return self::r($S, [Variantes::texto($S, 'envio.queda_a'), Variantes::texto($S, 'envio.queda_b')], $i, '§10.1');

            case 'orden_estado':
                return self::orden($S, $x);
        }
        return self::derivacion($S, 'desconocido', 'intención sin respuesta: ' . $i, '§10.2');
    }

    /**
     * Guion «evidencia» (Bot\Guion, 20-10): los pasos que armó el dueño, en orden; los textos como mensajes y las fotos y
     * videos por la cola (`interactivo.medio`). Hasta MEDIOS_POR_ENVIO fotos/videos por tanda: con más, «¿Quieres ver más?
     * Responde *más*» y `espera = evidencia_mas` manda la siguiente. Lo que escribió el dueño es un hecho del turno
     * ($S['extra']): sus cifras pasan el Verificador. Cierra volviendo a la venta.
     */
    private static function evidencia(array &$S, array $x): array
    {
        $g = $S['guion'];
        $desde = ! empty($x['mas']) ? (int) ($S['ses']['guion_desde'] ?? 0) : 0;
        $m = Guion::envio($g, $desde, $S);
        foreach ($m['respuestas'] as $r) $S['extra'][] = is_array($r) ? (string) ($r['texto'] ?? '') : (string) $r;
        // Todas las redacciones de los pasos de esta tanda son hechos del turno: lo que escribió el dueño nunca lo tumba el Verificador.
        foreach (Guion::textosDe($g, $desde, $m['hasta']) as $t) $S['extra'][] = $t;
        if ($m['siguiente'] !== null) {
            $S['ses']['espera'] = 'evidencia_mas';
            $S['ses']['guion_desde'] = $m['siguiente'];
        } else {
            if (($S['ses']['espera'] ?? null) === 'evidencia_mas') $S['ses']['espera'] = null;
            unset($S['ses']['guion_desde']);
        }
        $S['etapa'] = ['interesado', 'pidió evidencia de entregas'];
        $S['pasos'][] = ['paso' => 'bot.guion', 'resumen' => "Guion «{$g['clave']}»: pasos " . ($desde + 1) . "–{$m['hasta']} de {$m['total']} ({$m['medios']} fotos/videos)" . ($m['siguiente'] !== null ? ', quedan más (responde «más»)' : ', completo'),
            'detalle' => ['guion' => $g['clave'], 'desde' => $desde + 1, 'hasta' => $m['hasta'], 'total' => $m['total'], 'medios' => $m['medios'], 'siguiente' => $m['siguiente'] !== null ? $m['siguiente'] + 1 : null, 'mas' => ! empty($x['mas'])], 'ms' => null];
        return self::r($S, $m['respuestas'], 'evidencia', 'guion', ['plantilla' => 'guion:' . $g['clave'], 'vars' => ['PASOS' => 'guion escrito por el dueño (wa_guiones)']]);
    }

    private static function menuR(array &$S): array
    {
        $m = Plantillas::menu($S['cfg'], $S['nombre'], false, $S['guion'] ?? null, $S);
        $S['ses']['ultimo_menu'] = true;
        $S['ses']['menu_hasta'] = time() + 1200;
        return self::r($S, [$m], 'menu', '§10.8', ['plantilla' => 'menú', 'vars' => ['NOMBRE' => 'perfil de WhatsApp']]);
    }

    private static function voucher(array &$S): array
    {
        // Mandó la captura con el total ya dado: el pedido en curso terminó (la memoria lo marca cerrado).
        // Lo pedido se conserva aparte: PagoWhatsApp corre DESPUÉS del bot y con eso
        // carga los productos de la orden que crea el voucher (antes nacía vacía).
        if (! empty($S['ses']['pedido']['cantidad']) && empty($S['ses']['espera'])) {
            $S['ses']['ultimo_pedido'] = ['id' => (int) $S['ses']['pedido']['id'], 'cantidad' => (int) $S['ses']['pedido']['cantidad'], 'at' => time()];
            $S['ses']['pedido'] = null;
            $S['pedido_cerrado'] = true;
        }
        $activo = array_key_exists('pago_wa_activo', $S['ctx']) ? (bool) $S['ctx']['pago_wa_activo'] : PagoWhatsApp::activo($S['cid']);
        if ($activo) {
            // PagoWhatsApp (acuse de recibo, orden, etapa) se encarga: contestar aquí duplicaría la respuesta.
            return self::r($S, [], 'voucher', 'pago_wa_atiende', null, false, null, 1.0);
        }
        $n = Texto::norm($S['texto']);
        $l = [Variantes::texto($S, 'voucher.recibido')];
        if (Texto::tiene($n, 'todo de una vez|completo|todo junto')) $l = [Variantes::texto($S, 'voucher.todo_a'), Variantes::texto($S, 'voucher.todo_b')];
        return self::r($S, $l, 'voucher', '§10.5', null, false, null, 1.0);
    }

    private static function consejo(array &$S): array
    {
        $fijo = [Variantes::texto($S, 'consejo.margen'), Variantes::texto($S, 'consejo.precio'), Variantes::texto($S, 'consejo.canales')];
        if ($S['ia'] && Llm::disponible($S['cfg'])) {
            $g = Llm::redactar('El cliente revende y pide consejo. Dale el consejo de precio y de canales.', $S['texto'], [
                'Margen recomendado: ganar entre 20 y 25 % por perfume', 'Canal: videos cortos en TikTok y lives en horario pico',
                'Razón: con precio accesible se vende más y la plata rota más rápido']);
            $v = $g['texto'] !== null ? Verificador::verificar($g['texto'], Verificador::permitido($S['cid'], $S['cfg'], $S['texto']), ['chat' => true]) : [];
            $S['pasos'][] = ['paso' => 'bot.modelo', 'resumen' => 'consejo: ' . ($g['texto'] === null ? 'sin texto (' . $g['error'] . ')' : ($v ? 'rechazado por el verificador' : 'ok')),
                'detalle' => ['modelo' => $g['modelo'], 'ms' => $g['ms'], 'tokens' => $g['tokens'], 'fallback' => $g['texto'] === null ? $g['error'] : ($v ? 'verificador: ' . implode('; ', $v) : null)], 'ms' => $g['ms']];
            if ($g['texto'] !== null && ! $v) return array_merge(self::r($S, [$g['texto']], 'consejo_revender', '§8', null, false, null, 0.95), ['modelo' => $g['modelo']]);
        }
        return self::r($S, $fijo, 'consejo_revender', '§8');
    }

    private static function mayorista(array &$S): array
    {
        $cfg = $S['cfg'];
        $n = Texto::norm($S['texto']);
        $t = fn (string $re) => Texto::tiene($n, $re);
        $S['etapa'] = ['cotizando', 'preguntó por mínimos'];
        $hayMay = $t('mayorista|por mayor|a partir de|desde cuantas');
        $hayMin = $t('compra minima|minimo|cantidad minima');
        $min = (int) $cfg['negocio']['minimo_mayorista'];
        $l = [];
        if ($hayMin || ! $hayMay) $l[] = Variantes::texto($S, 'mayorista.desde_1');
        $falta = false;
        if ($hayMay) {
            if ($min > 0) $l[] = Variantes::texto($S, $l ? 'mayorista.precio_y' : 'mayorista.precio', ['min' => $min]);
            else $falta = true;
        }
        if ($t('empresa|persona|titular|a nombre')) $l[] = Variantes::texto($S, 'mayorista.persona');
        if ($falta) {
            $l[] = Variantes::texto($S, 'mayorista.minimo_asesor');
            return self::derivacion($S, 'mayorista_minimo', 'mínimo mayorista sin configurar', '§10.2', implode("\n", $l));
        }
        return self::r($S, [implode("\n", $l)], 'mayorista_minimo', '§10.2');
    }

    private static function pago(array &$S, array $x): array
    {
        $cfg = $S['cfg'];
        // «ahora te envío», «ya te mando la cap»: no hay que explicarle nada, solo esperar la captura (20-10, captura real).
        if (! empty($x['va_a_pagar'])) {
            $S['etapa'] = ['cotizando', 'va a mandar su pago'];
            return self::r($S, [Variantes::texto($S, 'pago.va_a_pagar')], 'pago_datos', '§10.5');
        }
        if (! empty($x['web_falla'])) {
            $S['etapa'] = ['cotizando', 'pago por WhatsApp'];
            return self::r($S, [Variantes::texto($S, 'pago.web_falla_a'), Variantes::texto($S, 'pago.web_falla_b')], 'pago_datos', '§10.5');
        }
        $mod = $S['ses']['modalidad'] ?? null;
        $mod = $mod === 'preventa' && ! empty($cfg['preventa']['abierta']) ? 'preventa' : ($mod === 'consolidado' && ! empty($cfg['consolidado']['abierto']) ? 'consolidado' : 'pagos');
        $p = Plantillas::pago($cfg, $mod);
        if (! $p) return self::faltante($S, 'pago_datos', 'cuenta o titular de pagos');
        $S['ses']['pago_enviado'] = true;
        // «¿Tienes Plin?» con Plin sin configurar: se dice que no y se da el medio que sí hay, en vez de repetir toda la
        // plantilla (20-10, hallazgo 10). Lo mismo al revés con Yape.
        $n = Texto::norm($S['texto']);
        $cta = Config::cuentaDe($cfg, $mod);
        foreach (['plin' => 'Plin', 'yape' => 'Yape'] as $medio => $etq) {
            $otro = $medio === 'plin' ? 'yape' : 'plin';
            if (Texto::tiene($n, "\\b{$medio}\\b") && ! Texto::tiene($n, "\\b{$otro}\\b") && trim((string) ($cta[$medio] ?? '')) === '') {
                $alt = trim((string) ($cta[$otro] ?? ''));
                $cuenta = trim((string) ($cta['cuenta'] ?? '')) ?: trim((string) ($cta['cci'] ?? ''));
                $l = $alt !== '' ? Variantes::texto($S, 'pago.medio_alterno', ['etq' => $etq, 'otro' => $medio === 'plin' ? 'Yape' : 'Plin', 'numero' => $alt])
                    : Variantes::texto($S, 'pago.medio_cuenta', ['etq' => $etq, 'cuenta' => $cuenta]);
                $S['etapa'] = ['cotizando', 'pidió los datos de pago'];
                return self::r($S, [$l, Variantes::texto($S, 'pago.al_pagar')], 'pago_datos', '§10.2', ['plantilla' => null, 'vars' => ['YAPE' => 'config', 'PLIN' => 'config', 'CUENTA' => 'config']]);
            }
        }
        $l = [Texto::tiene(Texto::norm($S['texto']), 'empresa|persona|titular|a nombre') ? Variantes::texto($S, 'pago.intro_persona') : Variantes::texto($S, 'pago.intro')];
        $S['etapa'] = ['cotizando', 'pidió los datos de pago'];
        return self::r($S, [$l[0], $p['texto']], 'pago_datos', '§10.2', $p);
    }

    /**
     * «Ver catálogo»: el catálogo completo ya está en la tienda web, así que se manda el enlace
     * (decisión del dueño, 19-10: listarlo por WhatsApp sobraba). Si busca uno en específico,
     * lo dice por su nombre y el bot le manda la foto, el precio y le pregunta cuántas unidades.
     */
    private static function stockLista(array &$S, int $pagina = 1): array
    {
        $cfg = $S['cfg'];
        if (Config::faltantesDe($cfg, 'stock')) return self::faltante($S, 'stock_lista', 'tienda_url');
        $url = trim((string) $cfg['negocio']['tienda_url']);
        $S['etapa'] = ['interesado', 'pidió el catálogo'];
        return self::r($S, [Variantes::texto($S, 'stock.lista_intro'), $url,
            Variantes::texto($S, 'stock.lista_cierre')], 'stock_lista', '§10.3',
            ['plantilla' => null, 'vars' => ['TIENDA_URL' => 'config:negocio.tienda_url']]);
    }

    /** URL pública (firmada) de la foto de un perfume, para que WhatsApp la baje; null si no tiene. */
    private static function fotoUrl(object $p): ?string
    {
        try {
            $rel = \App\Http\Controllers\Api\ProductController::imageUrlFor($p);
            $base = rtrim((string) (env('PUBLIC_APP_URL') ?: config('app.url')), '/');
            return $rel && $base !== '' ? $base . '/api' . $rel : null;
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** «¿Tienes X?» y «¿a cuánto el X?» (modelo §4.4). */
    private static function producto(array &$S, string $i, array $x): array
    {
        $cid = $S['cid'];
        $cfg = $S['cfg'];
        $an = $S['an'];
        $items = $an['items'];
        $url = trim((string) $cfg['negocio']['tienda_url']);
        $precio = $i === 'precio_consulta';
        $S['etapa'] = [$precio ? 'cotizando' : 'interesado', $precio ? 'preguntó un precio' : 'preguntó por un producto'];
        $productos = collect(Catalogo::productos($cid));

        // ¿Retoma el pedido que le recordó el bot? (20-10, hallazgo 11: «sí, seguimos con ese», «ese mismo», «¿cuántas te dije?»)
        if (! empty($x['retomar']) || ! empty($x['retomar_no'])) {
            $p = $productos->firstWhere('id', (int) ($S['ses']['pedido']['id'] ?? 0));
            $cant = (int) ($S['ses']['pedido']['cantidad'] ?? 0);
            if (! empty($x['retomar_no']) || ! $p || (float) $p->stock <= 0) {
                $S['ses']['pedido'] = null; $S['ses']['espera'] = null;
                $l = $p && (float) $p->stock <= 0 && empty($x['retomar_no']) ? Variantes::texto($S, 'retomar.agotado', ['perfume' => $p->name]) : Variantes::texto($S, 'retomar.no_pre');
                return self::r($S, [$l . ' ' . Variantes::texto($S, 'retomar.dime_nombre')], $i, '§10.2', ['plantilla' => null, 'vars' => ['PRODUCTO' => 'catalogo']]);
            }
            self::usoMemoria($S, 'Retoma el pedido que recordaba', ['perfume' => $p->name, 'cantidad' => $cant ?: null]);
            $cuantas = ! empty($x['cuantas']);
            if ($cant > 0 && $url !== '') {
                $x = ['web' => true, 'cantidad' => $cant];
                $S['ses']['pedido'] = ['id' => (int) $p->id];
                $S['ses']['espera'] = 'cantidad';
                $S['retomando'] = $cuantas ? Variantes::texto($S, 'retomar.cuantas_dije', ['cant' => $cant, 'perfume' => $p->name]) : Variantes::texto($S, 'retomar.seguimos');
                // sigue abajo por la rama de la cantidad: total y web
            } else {
                $S['ses']['pedido'] = ['id' => (int) $p->id];
                $S['ses']['espera'] = 'cantidad';
                $S['etapa'] = ['cotizando', 'retoma ' . $p->name];
                $l = $cuantas ? Variantes::texto($S, 'retomar.sin_cantidad_cuantas', ['perfume' => $p->name]) : Variantes::texto($S, 'retomar.sin_cantidad_seguimos', ['perfume' => $p->name, 'precio' => Texto::soles($p->price)]);
                return self::r($S, [$l], $i, '§10.1', ['plantilla' => null, 'vars' => ['PRODUCTO' => 'catalogo', 'PRECIO' => 'catalogo']]);
            }
        }
        // «quiero 4 pe» sin pedido en la sesión (20-10, hallazgo 1): si hay un perfume reciente (sesión o memoria) es su cantidad; si no, se pregunta cuál.
        if (! empty($x['cantidad_suelta'])) {
            $q = (int) $x['cantidad_suelta'];
            $p = $productos->firstWhere('id', (int) ($S['ses']['pedido']['id'] ?? 0));
            if (! $p && ! empty($S['ses']['ultima_consulta']['nombre'])) $p = $productos->first(fn ($r) => Texto::norm((string) $r->name) === Texto::norm((string) $S['ses']['ultima_consulta']['nombre']));
            if (! $p && ($rec = Memoria::perfumeReciente($S['mem'], $S['ahora']))) { $p = $productos->firstWhere('id', (int) $rec['id']); if ($p) self::usoMemoria($S, 'Cantidad suelta: se aplica al perfume reciente de la memoria', ['perfume' => $p->name]); }
            if ($p && (float) $p->stock > 0 && $url !== '') {
                $S['ses']['pedido'] = ['id' => (int) $p->id];
                $S['ses']['espera'] = 'cantidad';
                $x = ['web' => true, 'cantidad' => $q];
            } else {
                $S['extra'][] = (string) $q;
                return self::r($S, [Variantes::texto($S, 'producto.de_que_perfume', ['q' => $q])], $i, '§10.2');
            }
        }

        // Sí → "¿Te lo separo?": los pedidos de stock van por la web (§10.3).
        if (! empty($x['web'])) {
            if ($url === '') return self::faltante($S, $i, 'tienda_url');
            $S['ses']['espera'] = null;
            // Eligió un perfume del catálogo (P2, un botón viejo o un número de la lista «de Armaf tengo estos»): cantidad, total y la web.
            if (! empty($x['producto_id'])) {
                $p = $productos->firstWhere('id', (int) $x['producto_id']);
                if ($p && (float) $p->stock > 0) {
                    $S['ses']['pedido'] = ['id' => (int) $p->id];
                    $S['ses']['espera'] = 'cantidad';
                    $S['ses']['opciones'] = null;
                    $S['ses']['ultima_consulta'] = ['nombre' => $p->name, 'linea' => Catalogo::lineaDe((string) $p->name, (string) ($p->manufacturer ?? '')), 'tipo' => 'producto'];
                    $S['etapa'] = ['cotizando', 'eligió ' . $p->name];
                    $l = [Variantes::texto($S, 'producto.eleccion', ['perfume' => $p->name, 'precio' => Texto::soles($p->price)])];
                    $l[] = Variantes::texto($S, 'producto.cuantas');
                    return self::r($S, $l, $i, '§10.1', ['plantilla' => null, 'vars' => ['PRODUCTO' => 'catalogo', 'PRECIO' => 'catalogo', 'MINIMO' => 'config:negocio.minimo_mayorista']]);
                }
            }
            // «¿4 o 5?»: que diga el número exacto (20-10, hallazgo 1); sigue esperando la cantidad.
            if (! empty($x['cantidad_entre']) && ! empty($S['ses']['pedido']['id'])) {
                [$a, $b] = $x['cantidad_entre'];
                $S['ses']['espera'] = 'cantidad';
                return self::r($S, [Variantes::texto($S, 'producto.cantidad_entre', ['a' => $a, 'b' => $b])], $i, '§10.1');
            }
            // «Todas las que tengas» = lo que hay en stock (20-10, hallazgo 12).
            if (! empty($x['todas']) && ! empty($S['ses']['pedido']['id'])) {
                $p = $productos->firstWhere('id', (int) $S['ses']['pedido']['id']);
                $S['ses']['espera'] = 'cantidad';
                if (! $p || (float) $p->stock <= 0) { $S['ses']['espera'] = null; return self::noDisponible($S, $i, $p->name ?? 'ese perfume', null, [], true); }
                if ((float) $p->stock >= 1000) return self::r($S, [Variantes::texto($S, 'producto.todas_stock_alto', ['perfume' => $p->name])], $i, '§10.1');
                $x['cantidad'] = (int) $p->stock;
                $S['extra'][] = (string) (int) $p->stock;
            }
            // Dijo la cantidad: total con el precio del catálogo y pasa a la web (§10.3).
            if (! empty($x['cantidad']) && ! empty($S['ses']['pedido']['id'])) {
                $p = $productos->firstWhere('id', (int) $S['ses']['pedido']['id']);
                $q = (int) $x['cantidad'];
                if (! $p || (float) $p->stock <= 0) { $S['ses']['espera'] = null; return self::noDisponible($S, $i, $p->name ?? 'ese perfume', null, [], true); }
                if ((float) $p->stock < 1000 && $q > (int) $p->stock) {
                    // Sigue esperando la cantidad: antes el siguiente número no se entendía (20-10, hallazgo 2).
                    $S['ses']['espera'] = 'cantidad';
                    return self::r($S, [Variantes::texto($S, 'producto.pocas', ['n' => (int) $p->stock])], $i, '§10.2', ['plantilla' => null, 'vars' => ['UNIDADES' => 'catalogo']]);
                }
                $total = round($q * (float) $p->price, 2);
                $S['extra'][] = (string) $total; $S['extra'][] = (string) $q;
                $S['unidades_turno'] = $q;
                $S['ses']['espera'] = null;
                $S['ses']['pedido']['cantidad'] = $q;
                $S['etapa'] = ['cotizando', "pidió {$q} × {$p->name}"];
                // Su pago llegó ANTES de decir qué quería (orden creada por el voucher, sin
                // productos): se completa esa orden, no se le manda a la web a hacer otra.
                $vacia = $S['sim'] ? null : self::completarOrdenVacia($S, (int) $p->id, $q);
                if ($vacia) {
                    $S['extra'][] = $vacia;                         // el código de la orden es un hecho del turno (verificador)
                    $S['ses']['ultimo_pedido'] = ['id' => (int) $p->id, 'cantidad' => $q, 'at' => time()];
                    $S['ses']['pedido'] = null;
                    $S['pedido_cerrado'] = true;
                    $S['etapa'] = ['pago', "completó {$vacia} con {$q} × {$p->name}"];
                    return self::r($S, [Variantes::texto($S, 'producto.total_pre') . " {$q} × {$p->name} = " . Texto::soles($total) . '.',
                        Variantes::texto($S, 'producto.orden_registrada', ['orden' => $vacia])], $i, '§10.3',
                        ['plantilla' => null, 'vars' => ['PRODUCTO' => 'catalogo', 'PRECIO' => 'catalogo', 'TOTAL' => 'calculado: cantidad × precio del catálogo', 'ORDEN' => 'orden creada por su voucher']]);
                }
                $cabeza = ! empty($S['retomando']) ? $S['retomando'] . " {$q} × {$p->name} = " . Texto::soles($total) . '.' : Variantes::texto($S, 'producto.total_pre') . " {$q} × {$p->name} = " . Texto::soles($total) . '.';
                return self::r($S, [$cabeza,
                    Variantes::texto($S, 'producto.web', ['url' => $url, 'q' => $q, 'perfume' => $p->name]), Variantes::texto($S, 'producto.pagar_cap'),
                    Variantes::texto($S, 'producto.otro_perfume')], $i, '§10.3',
                    ['plantilla' => null, 'vars' => ['PRODUCTO' => 'catalogo', 'PRECIO' => 'catalogo', 'TOTAL' => 'calculado: cantidad × precio del catálogo', 'TIENDA_URL' => 'config:negocio.tienda_url']]);
            }
            return self::r($S, [Variantes::texto($S, 'producto.web_sin_cantidad_a', ['url' => $url]), Variantes::texto($S, 'producto.web_sin_cantidad_b')], $i, '§10.3', ['plantilla' => null, 'vars' => ['TIENDA_URL' => 'config:negocio.tienda_url']]);
        }
        // De diseñador: solo dentro de un consolidado configurado (§12).
        if (! empty($x['disenador'])) {
            $c = Plantillas::consolidado($cfg);
            $S['ses']['modalidad'] = 'consolidado';
            return self::r($S, [Variantes::texto($S, 'producto.disenador'), $c['texto']], $i, '§10.2', $c);
        }
        // «el de lattafa»: sigue con lo que preguntó antes.
        if (! $items && ! empty($x['seguimiento']) && ! empty($S['ses']['ultima_consulta'])) {
            $u = $S['ses']['ultima_consulta'];
            $linea = $an['marca'] ?? $u['linea'] ?? null;
            return self::noDisponible($S, $i, $u['nombre'], $linea, [], ($u['tipo'] ?? '') === 'agotado');
        }
        if (! $items) {
            // Nombre que no reconozco: nunca digo que existe (§4.4.3). Solo si de verdad parece un nombre (20-10, hallazgo 16):
            // «quiero 3 bro» o «cuántos años tienes» no merecen «¿me mandas una foto de la caja?».
            if ($an['sobrantes'] && Catalogo::pareceNombre($an['sobrantes'])) {
                $S['etapa'] = null;
                return self::r($S, [Variantes::texto($S, 'producto.no_ubico')], $i, '§10.2');
            }
            if ($precio) return self::r($S, [Variantes::texto($S, 'producto.precio_de_que')], $i, '§10.2');
            if ($an['sobrantes']) return self::reconducir($S, 'desconocido');
            return self::stockLista($S);
        }

        // Varios productos a la vez («2 hawas ice, 2 kobra y 2 malibú»): la web es el canal (§10.3).
        $reales = array_filter($items, fn ($it) => in_array($it['tipo'], ['producto', 'agotado', 'conocido'], true));
        if (count($items) > 1 || (count($reales) === 1 && Texto::tiene(Texto::norm($S['texto']), 'mi lista|mi pedido|te mando|lista')) ) {
            return self::variosProductos($S, $i, $items);
        }

        $it = $items[0];
        $S['ses']['ultima_consulta'] = ['nombre' => $it['nombre'], 'linea' => $it['linea'], 'tipo' => $it['tipo']];
        switch ($it['tipo']) {
            case 'producto':
                $r = $it['row'];
                $stock = (int) $r->stock;
                $S['ses']['pedido'] = ['id' => (int) $r->id];
                $S['ses']['espera'] = 'cantidad';
                $min = (int) $cfg['negocio']['minimo_mayorista'];
                $linea = trim((string) $r->manufacturer);
                // Foto con su nombre y precio (si no tiene o no sale, llega el mismo texto sin foto).
                $caption = '*' . $r->name . "*\n" . Texto::soles($r->price) . ($linea !== '' ? ' · ' . $linea : '')
                    . ($stock > 0 && $stock < 1000 ? ' · quedan ' . $stock : '');
                $tarjeta = ['texto' => $caption, 'interactivo' => ['foto' => ['producto_id' => (int) $r->id]]];
                $cuantas = Variantes::texto($S, 'producto.cuantas');
                // ¿Ya había preguntado por este perfume (otra vez en esta sesión o en una conversación anterior)?
                $antes = Memoria::consultado($S['mem'], (int) $r->id);
                $enSesion = in_array((int) $r->id, (array) ($S['ses']['vistos'] ?? []), true);
                $S['ses']['vistos'] = array_slice(array_values(array_unique(array_merge((array) ($S['ses']['vistos'] ?? []), [(int) $r->id]))), -10);
                if ($antes || $enSesion) {
                    self::usoMemoria($S, 'Perfume que ya había consultado', ['perfume' => $r->name, 'veces_antes' => (int) ($antes['veces'] ?? 1)]);
                    $intro = Variantes::texto($S, 'producto.otra_vez', ['perfume' => $r->name, 'precio' => Texto::soles($r->price)]);
                } else {
                    $intro = $precio ? Variantes::texto($S, 'producto.precio', ['perfume' => $r->name, 'precio' => Texto::soles($r->price)])
                        : Variantes::texto($S, 'producto.hay', ['perfume' => $r->name, 'precio' => Texto::soles($r->price)]);
                }
                $l = [$intro, $tarjeta, $cuantas];
                return self::r($S, $l, $i, $precio ? '§10.7' : '§10.2', ['plantilla' => null, 'vars' => ['PRODUCTO' => 'catalogo', 'PRECIO' => 'catalogo', 'UNIDADES' => 'catalogo', 'MINIMO' => 'config:negocio.minimo_mayorista']]);
            case 'varios':
                $con = array_values(array_filter($it['opciones'], fn ($o) => (float) $o->stock > 0));
                if (! $con) return self::noDisponible($S, $i, $it['nombre'], $it['linea'], [], false);
                $con = array_slice($con, 0, 4);
                $l = [Variantes::texto($S, 'producto.varios_intro', ['linea' => ucfirst((string) ($it['linea'] ?? 'esa línea'))])];
                // Sin cantidades: el dueño no quiere mostrar el stock en el chat (20-10). Numerada y con las opciones en la
                // sesión: el «1», «el segundo» o «ponme 2» siguiente elige (20-10, hallazgo 7).
                foreach ($con as $k => $o) $l[] = '*' . ($k + 1) . '.* ' . $o->name . ' — ' . Texto::soles($o->price);
                $l[] = Variantes::texto($S, 'producto.varios_cierre');
                $S['ses']['espera'] = 'eleccion';
                $S['ses']['opciones'] = array_map(fn ($o) => (int) $o->id, $con);
                $S['ses']['pedido'] = null;
                return self::r($S, [implode("\n", $l)], $i, '§10.2', ['plantilla' => null, 'vars' => ['PRODUCTO' => 'catalogo', 'PRECIO' => 'catalogo']]);
            default:   // agotado | conocido (no está en el catálogo)
                $S['ses']['ultima_consulta'] = ['nombre' => $it['nombre'], 'linea' => $it['linea'], 'tipo' => $it['tipo']];
                return self::noDisponible($S, $i, $it['nombre'], $it['linea'], $it['row'] ? [(int) $it['row']->id] : [], $it['tipo'] === 'agotado');
        }
    }

    /** No hay: lo digo directo, ofrezco consultarlo y UNA alternativa de la misma línea (§4.4.2). */
    private static function noDisponible(array &$S, string $i, string $nombre, ?string $linea, array $excluir, bool $agotado): array
    {
        $alt = Catalogo::alternativa($S['cid'], $linea, $excluir);
        // Con el nombre: «Ahorita no lo tengo» a secas dejaba al cliente sin saber de qué perfume hablaba el bot (20-10).
        $l = [Variantes::texto($S, $agotado ? 'no_disponible.agotado' : 'no_disponible.no_tengo', ['perfume' => $nombre])];
        if ($alt) {
            $l[] = Variantes::texto($S, 'no_disponible.alternativa', ['alt' => $alt->name, 'precio' => Texto::soles($alt->price)]);
        } else {
            $l[] = Variantes::texto($S, 'no_disponible.sin_alternativa');
            $S['ses']['espera'] = 'lista';
        }
        return self::r($S, $l, $i, '§10.2', ['plantilla' => null, 'vars' => ['PRODUCTO' => 'catalogo', 'ALTERNATIVA' => 'catalogo']]);
    }

    private static function variosProductos(array &$S, string $i, array $items): array
    {
        $url = trim((string) $S['cfg']['negocio']['tienda_url']);
        $hay = []; $faltan = []; $avisos = [];
        foreach ($items as $it) {
            if ($it['tipo'] === 'producto') {
                $hay[] = $it['nombre'];
                if ($it['cantidad'] && $it['cantidad'] > (int) $it['row']->stock) $avisos[] = rtrim(Variantes::texto($S, 'varios.solo_quedan', ['perfume' => $it['nombre'], 'n' => (int) $it['row']->stock]), '.');
            } elseif ($it['tipo'] === 'agotado') {
                $faltan[] = Variantes::texto($S, 'varios.agotado', ['perfume' => $it['nombre']]);
            } elseif ($it['tipo'] === 'conocido') {
                $faltan[] = Variantes::texto($S, 'varios.no_tengo', ['perfume' => $it['nombre']]);
            } else {
                $o = array_values(array_filter($it['opciones'], fn ($r) => (float) $r->stock > 0));
                if ($o) $hay[] = $it['nombre'] . ' (varios)';
            }
        }
        $l = [Variantes::texto($S, 'varios.abre') . ($hay ? ' ' . Variantes::texto($S, 'varios.tengo', ['lista' => count($hay) > 1 ? implode(', ', array_slice($hay, 0, -1)) . ' y ' . end($hay) : $hay[0]]) : '')];
        foreach ($avisos as $a) $l[] = $a . '.';
        if ($faltan) $l[] = implode('. ', $faltan) . ' ' . Variantes::texto($S, 'varios.consulto');
        if ($url === '') return self::faltante($S, $i, 'tienda_url');
        $S['ses']['espera'] = null;
        return self::r($S, [implode("\n", $l), Variantes::texto($S, 'varios.web', ['url' => $url])], $i, $faltan ? '§10.2' : '§10.3', ['plantilla' => null, 'vars' => ['PRODUCTO' => 'catalogo', 'TIENDA_URL' => 'config:negocio.tienda_url']]);
    }

    /**
     * Preventa o consolidado CERRADOS: se dice sin cifras y se sigue con el catálogo (20-10, hallazgo 4). Antes
     * «abierta = false» se trataba como un dato que faltaba y salía «eso lo ve mejor un asesor», dos veces igual.
     * El asesor se ofrece solo cuando sí está abierta y falta un dato (eso sigue en faltante()).
     */
    private static function campanaCerrada(array &$S, string $i, string $que): array
    {
        $nombre = $que === 'preventa' ? 'preventa' : 'consolidado';
        $abierta = $que === 'preventa' ? 'abierta' : 'abierto';
        $cerrada = $que === 'preventa' ? 'cerrada' : 'cerrado';
        $S['ses']['modalidad'] = null;
        $S['etapa'] = ['interesado', "preguntó por {$nombre} ({$cerrada})"];
        $veces = (int) ($S['ses']['cerrada_dicha'][$que] ?? 0);
        $S['ses']['cerrada_dicha'][$que] = $veces + 1;
        $url = trim((string) $S['cfg']['negocio']['tienda_url']);
        // La segunda vez no se repite igual (regla 9 de la casa).
        if ($veces === 0) $l = [Variantes::texto($S, 'campana.cerrada_a', ['campana' => $nombre, 'abierta' => $abierta]), Variantes::texto($S, 'campana.cerrada_b')];
        else $l = [Variantes::texto($S, 'campana.sigue_cerrada', ['cerrada' => $cerrada]) . ($url !== '' ? ' ' . Variantes::texto($S, 'campana.sigue_cerrada_url', ['url' => $url]) : '')];
        return self::r($S, $l, $i, '§10.2', ['plantilla' => null, 'vars' => ['TIENDA_URL' => 'config:negocio.tienda_url']]);
    }

    private static function preventaInfo(array &$S): array
    {
        if (empty($S['cfg']['preventa']['abierta'])) return self::campanaCerrada($S, 'preventa_info', 'preventa');
        $f = Config::faltantesDe($S['cfg'], 'preventa');
        if ($f) return self::faltante($S, 'preventa_info', 'preventa: ' . implode(', ', $f));
        $p = Plantillas::preventa($S['cfg']);
        $S['ses']['modalidad'] = 'preventa';
        $S['etapa'] = ['interesado', 'preguntó por la preventa'];
        return self::r($S, [Variantes::texto($S, 'preventa.intro'), $p['texto']], 'preventa_info', '§10.2', $p);
    }

    /** §10.6: antes de cobrar una separación, % + fecha de pago total + que se pierde. */
    private static function preventaUnirse(array &$S, array $x): array
    {
        $cfg = $S['cfg'];
        if (empty($cfg['preventa']['abierta'])) return self::campanaCerrada($S, 'preventa_unirse', 'preventa');
        $f = Config::faltantesDe($cfg, 'preventa');
        if ($f) return self::faltante($S, 'preventa_unirse', 'preventa: ' . implode(', ', $f));
        $S['ses']['modalidad'] = 'preventa';
        $S['etapa'] = ['cotizando', 'quiere separar en la preventa'];
        if (! empty($x['todo_de_una'])) {
            return self::r($S, [Variantes::texto($S, 'voucher.todo_a') . ' ' . Variantes::texto($S, 'preventa.todo_de_una'), Variantes::texto($S, 'voucher.todo_b')], 'preventa_unirse', '§10.5');
        }
        $p = $cfg['preventa'];
        $ack = [];
        foreach ($S['an']['items'] as $it) {
            if ($it['tipo'] === 'varios') continue;
            $ack[] = ($it['cantidad'] ? $it['cantidad'] . ' ' : '') . $it['nombre'];
        }
        $cabeza = $ack ? Variantes::texto($S, 'preventa.cabeza', ['lista' => implode(' y ', $ack)]) : Variantes::texto($S, 'preventa.cabeza_sola');
        $regla = Variantes::texto($S, 'preventa.regla', ['porcentaje' => (int) $p['porcentaje'], 'fecha' => trim($p['fecha_pago_total'])]);
        $pago = Plantillas::pago($cfg, 'preventa');
        $m = [$cabeza, $regla];
        if ($pago) $m[] = $pago['texto'];
        return self::r($S, $m, 'preventa_unirse', '§10.6', $pago ?? ['plantilla' => null, 'vars' => []]);
    }

    private static function consolidado(array &$S, string $i): array
    {
        if (empty($S['cfg']['consolidado']['abierto'])) return self::campanaCerrada($S, $i, 'consolidado');
        $f = Config::faltantesDe($S['cfg'], 'consolidado');
        if ($f) return self::faltante($S, $i, 'consolidado: ' . implode(', ', $f));
        $S['ses']['modalidad'] = 'consolidado';
        if ($i === 'consolidado_pedido') {
            $S['ses']['espera'] = 'unidades';
            $S['etapa'] = ['cotizando', 'envió su selección del consolidado'];
            return self::r($S, [Variantes::texto($S, 'consolidado.unidades')], $i, '§10.1');
        }
        $c = Plantillas::consolidado($S['cfg']);
        $S['etapa'] = ['interesado', 'preguntó por el consolidado'];
        return self::r($S, [Variantes::texto($S, 'consolidado.intro'), $c['texto']], $i, '§10.2', $c);
    }

    /** DNI = ceil(unidades / unidades_por_dni) (§7.3, §11.7); un DNI faltante se deriva. */
    private static function consolidadoDni(array &$S, array $x): array
    {
        $cfg = $S['cfg'];
        if (empty($cfg['consolidado']['abierto'])) return self::campanaCerrada($S, 'consolidado_dni', 'consolidado');
        $f = Config::faltantesDe($cfg, 'consolidado');
        if ($f) return self::faltante($S, 'consolidado_dni', 'consolidado: ' . implode(', ', $f));
        $por = max(1, (int) $cfg['consolidado']['unidades_por_dni']);
        $S['ses']['modalidad'] = 'consolidado';
        $S['etapa'] = ['cotizando', 'cuenta sus unidades del consolidado'];
        $dniT = Plantillas::dni($cfg);

        if (isset($x['unidades'])) {
            $u = (int) $x['unidades'];
            $need = (int) ceil($u / $por);
            $S['ses']['unidades'] = $u; $S['ses']['espera'] = null;
            $S['unidades_turno'] = $u;
            $S['extra'][] = (string) $need;
            return self::r($S, [Variantes::texto($S, 'consolidado.dni_necesito', ['por' => $por, 'need' => $need]), $dniT['texto']], 'consolidado_dni', '§10.1', $dniT);
        }
        $tiene = (int) ($x['dnis'] ?? 0);
        if (empty($S['ses']['unidades'])) {
            return self::r($S, [Variantes::texto($S, 'consolidado.cuantos_dni')], 'consolidado_dni', '§10.1');
        }
        $u = (int) $S['ses']['unidades'];
        $need = (int) ceil($u / $por);
        $S['extra'][] = (string) $need; $S['extra'][] = (string) $tiene;
        if ($tiene >= $need) {
            return self::r($S, [Variantes::texto($S, 'consolidado.dni_ok', ['tiene' => $tiene, 'u' => $u])], 'consolidado_dni', '§10.1');
        }
        return self::derivacion($S, 'consolidado_dni', "tiene {$tiene} DNI y necesita {$need}", '§10.4',
            Variantes::texto($S, 'consolidado.dni_falta'));
    }

    private static function envioInfo(array &$S): array
    {
        $cfg = $S['cfg'];
        $n = Texto::norm($S['texto']);
        $dir = trim((string) $cfg['negocio']['direccion_recojo']);
        $S['etapa'] = ['interesado', 'preguntó por envíos'];
        if (Texto::tiene($n, 'recojo|recoger|recojer|almacen|ir a buscar|pasar a')) {
            if ($dir === '') return self::faltante($S, 'envio_info', 'direccion_recojo');
            $l = [Variantes::texto($S, 'envio.recojo', ['dir' => $dir])];
            if (trim((string) $cfg['negocio']['horario']) !== '') $l[] = 'Horario: ' . trim($cfg['negocio']['horario']);
            return self::r($S, $l, 'envio_info', '§10.2', ['plantilla' => null, 'vars' => ['DIRECCION_RECOJO' => 'config:negocio.direccion_recojo']]);
        }
        $e = Plantillas::envio();
        $l = [Variantes::texto($S, 'envio.shalom', ['recojo' => $dir !== '' ? " o lo recoges en {$dir}." : '']), Variantes::texto($S, 'envio.datos_intro'), $e['texto']];
        return self::r($S, $l, 'envio_info', $S['pide_datos_envio'] ?? false ? '§10.1' : '§10.2', $e);
    }

    private static function orden(array &$S, array $x): array
    {
        $cid = $S['cid'];
        $codigo = $x['codigo'] ?? null;
        $pedido = null;
        try { $pedido = PagoWhatsApp::ordenEnTexto($cid, $S['texto']); } catch (\Throwable $e) { /* sin tabla: se sigue sin orden */ }
        $cod = $pedido ? \App\Support\Botica\PedidoCodigo::de($pedido) : ($codigo ? strtoupper(preg_replace('/\s+/', '', $codigo)) : null);
        if ($cod) $S['extra'][] = $cod;

        if (! empty($x['pago_declarado'])) {
            $l = [Variantes::texto($S, 'voucher.recibido')];
            if ($cod) $l[] = Variantes::texto($S, 'orden.anoto', ['cod' => $cod]);
            return self::r($S, $l, 'orden_estado', '§10.5');
        }
        if (! empty($x['insiste'])) {
            // La segunda insistencia seguida no recibe el mismo texto (regla 9 de la casa).
            $n = (int) ($S['ses']['insiste_n'] ?? 0);
            $S['ses']['insiste_n'] = $n + 1;
            $l = $n === 0 ? [Variantes::texto($S, 'orden.insiste_a'), Variantes::texto($S, 'orden.insiste_b')]
                : [Variantes::texto($S, 'orden.insiste_otra')];
            return self::r($S, $l, 'orden_estado', '§10.5');
        }
        if ($pedido) {
            $estado = (string) ($pedido->estado ?? '');
            if ($estado === 'web') return self::r($S, [Variantes::texto($S, 'orden.web', ['cod' => $cod])], 'orden_estado', '§10.5');
            if ($estado === 'por_validar') return self::r($S, [Variantes::texto($S, 'orden.por_validar', ['cod' => $cod])], 'orden_estado', '§10.5');
            return self::r($S, [Variantes::texto($S, 'orden.curso', ['cod' => $cod])], 'orden_estado', '§10.5');
        }
        if ($cod) return self::r($S, [Variantes::texto($S, 'orden.no_ubico', ['cod' => $cod])], 'orden_estado', '§10.5');
        return self::r($S, [Variantes::texto($S, 'orden.pide_codigo')], 'orden_estado', '§10.5');
    }

    // ═════════════════════════ armado de la respuesta ═════════════════════════

    /** Arma el resultado y anota los pasos regla/plantilla. */
    private static function r(array &$S, array $respuestas, string $intencion, ?string $regla, ?array $plantilla = null, bool $derivar = false, ?string $motivo = null, float $conf = 0.9): array
    {
        // Qué redacción de cada texto salió (Variantes): `variante` = la del primer texto, `variantes` = clave → índice (0 = la original).
        $var = (array) ($S['var_turno'] ?? []);
        $traza = $var ? ['variante' => reset($var), 'variantes' => $var] : [];
        $marca = ! $var ? '' : (count($var) === 1 ? ' · variante ' . reset($var) : ' · variantes ' . implode('/', array_values($var)));
        if ($regla !== null && $intencion !== 'silencio') {
            $S['pasos'][] = ['paso' => 'bot.regla', 'resumen' => "Regla {$regla}{$marca}", 'detalle' => ['regla' => $regla] + $traza, 'ms' => null];
        }
        if ($plantilla && ! empty($plantilla['plantilla'])) {
            $S['pasos'][] = ['paso' => 'bot.plantilla', 'resumen' => "Plantilla {$plantilla['plantilla']}{$marca}", 'detalle' => ['plantilla' => $plantilla['plantilla'], 'variables' => $plantilla['vars'] ?? []] + $traza, 'ms' => null];
        }
        return [
            'respuestas' => $respuestas, 'derivar' => $derivar, 'intencion' => $intencion, 'regla' => $regla,
            'plantilla' => $plantilla['plantilla'] ?? null, 'modelo' => $S['modelo'] ?? null, 'motivo_derivacion' => $motivo,
        ];
    }

    /**
     * ¿Hay un pago de este cliente que respalde coordinar el envío? Mandó la cap en esta sesión, o tiene una orden
     * reciente con voucher o ya validada. En simular se puede forzar con ctx['tiene_pago'].
     */
    private static function tienePago(array $S): bool
    {
        if (! empty($S['ses']['ultimo_pedido']) || ! empty($S['pedido_cerrado'])) return true;
        // Un pedido en curso con su total dado y sin cap todavía: lo que falta es ESE pago, aunque haya pagos viejos.
        if (! empty($S['ses']['pedido']['cantidad'])) return false;
        if ($S['sim']) return ! empty($S['ctx']['tiene_pago']);
        try {
            if (! \Illuminate\Support\Facades\Schema::hasTable('wa_pedidos')) return false;
            return \Illuminate\Support\Facades\DB::table('wa_pedidos')->where('company_id', $S['cid'])
                ->whereIn('numero', Memoria::variantes($S['numero']))
                ->where('created_at', '>', now()->subDays(7))
                ->where(fn ($q) => $q->whereNotNull('yape_ruta')->orWhereIn('estado', ['por_validar', 'pagado', 'por_recoger', 'en_camino', 'entregado']))
                ->exists();
        } catch (\Throwable $e) {
            return false;
        }
    }

    /** Falta un dato de Config: no se inventa, se deriva (§10.2). */
    private static function faltante(array &$S, string $intencion, string $que): array
    {
        return self::derivacion($S, $intencion, 'falta en la configuración: ' . $que, '§10.2');
    }

    /** Intenciones que van DIRECTO a una persona: lo pidió, o es un reclamo que el bot no debe manejar. */
    private const DERIVA_DIRECTO = ['asesor', 'saldo_reclamo', 'incidencia_envio', 'devolucion'];

    /**
     * Derivar. Desde el 20-10 el pase al asesor se OFRECE y solo se hace si el cliente acepta: antes el
     * bot se callaba 2 h al derivar y el cliente que seguía preguntando («y el maleka?», «hola?») se
     * quedaba sin respuesta. Va directo (como antes) cuando pidió una persona, cuando es un reclamo
     * (saldo, envío, devolución), cuando el motor falló, o con `$directo` (el cliente ya aceptó).
     */
    private static function derivacion(array &$S, string $intencion, string $motivo, ?string $regla, ?string $texto = null, bool $directo = false): array
    {
        $directo = $directo || in_array($intencion, self::DERIVA_DIRECTO, true) || str_starts_with($motivo, 'error');
        if (! $directo) {
            $texto ??= Variantes::texto($S, 'asesor.oferta');
            // Si insiste en lo mismo («otros me dan más barato» tras pedir descuento) no se repite igual (regla 9 de la casa).
            if (($S['ses']['ultima_oferta'] ?? null) === $intencion) $texto = Variantes::texto($S, 'asesor.insiste');
            $S['ses']['ultima_oferta'] = $intencion;
            $S['ses']['oferta_asesor'] = ['intencion' => $intencion, 'motivo' => $motivo, 'regla' => $regla, 'hasta' => time() + 900];
            $S['pasos'][] = ['paso' => 'bot.oferta_asesor', 'resumen' => 'Ofrece el asesor: ' . $motivo, 'detalle' => ['intencion' => $intencion, 'motivo' => $motivo], 'ms' => null];
            return self::r($S, [$texto . ' ' . Variantes::texto($S, 'asesor.pregunta')], $intencion, $regla, null, false, null, 0.9);
        }
        $texto ??= Variantes::texto($S, 'asesor.confirmar');
        $S['etapa'] = null;
        $S['ses']['espera'] = null;
        // Un reclamo deja huella en la sesión: la desconfianza que venga después ya no es curiosidad (20-10, hallazgo 15).
        if (in_array($intencion, ['saldo_reclamo', 'incidencia_envio', 'devolucion'], true)) $S['ses']['reclamo'] = true;
        $R = self::r($S, [$texto], $intencion, $regla, null, true, $motivo, 0.9);
        $S['pasos'][] = ['paso' => 'bot.deriva', 'resumen' => $motivo, 'detalle' => ['intencion' => $intencion, 'motivo' => $motivo], 'ms' => null];
        return $R;
    }

    /**
     * Qué contestó a «¿te paso con un asesor?» (15 min de vigencia). Sí → se deriva de verdad (toma la
     * conversación y avisa). No → el bot sigue. Cualquier otra cosa → la oferta se olvida y se atiende normal.
     */
    private static function ofertaAsesor(array &$S): ?array
    {
        $of = $S['ses']['oferta_asesor'] ?? null;
        if (! is_array($of)) return null;
        unset($S['ses']['oferta_asesor']);
        if ((int) ($of['hasta'] ?? 0) < time()) return null;
        $n = Texto::norm($S['texto']);
        $pal = preg_split('/\s+/', trim($n), -1, PREG_SPLIT_NO_EMPTY);
        if (count($pal) > 6) return null;
        $rechaza = preg_match('/^(no|nop|nel|nah|mejor no|no gracias|no hace falta|todavia no|aun no|asi nomas|tranqui|nada)(\s|$)/u', $n);
        // «ya gracias», «chau», «ok gracias» cierran la charla, no aceptan al asesor (20-10, hallazgo 13); «ya» solo tampoco.
        if (! $rechaza && preg_match('/gracias|grax|thanks|chau|chao|adios|bye|hasta luego/u', $n)) return null;
        $acepta = ! $rechaza && preg_match('/^(si+|sip|see|dale|ok|oka|okey|okay|claro|bueno|va|porfa|por favor|pasame|pasa|pasalo|asesor|yes|obvio|de una)(\s|$)/u', $n)
            && ! preg_match('/\bno\b/u', $n);
        if ($acepta) {
            $S['pasos'][] = ['paso' => 'bot.oferta_asesor', 'resumen' => 'Aceptó: se pasa con el asesor', 'detalle' => ['motivo' => $of['motivo'] ?? null], 'ms' => null];
            return self::derivacion($S, (string) ($of['intencion'] ?? 'asesor'), ($of['motivo'] ?? 'asesor') . ' · el cliente aceptó', $of['regla'] ?? '§10.4',
                Variantes::texto($S, 'asesor.acepto'), true);
        }
        if ($rechaza) {
            $S['pasos'][] = ['paso' => 'bot.oferta_asesor', 'resumen' => 'No quiso: sigue el bot', 'detalle' => ['motivo' => $of['motivo'] ?? null], 'ms' => null];
            return self::r($S, [Variantes::texto($S, 'asesor.rechazo')], 'asesor', '§10.4', null, false, null, 0.8);
        }
        return null;
    }

    /** Verificador + «mi king» en cada turno; si algo no pasa, se deriva con el texto de siempre. */
    private static function cerrar(array &$S, array $R): array
    {
        if (! $R['respuestas']) return $R;
        $perm = Verificador::permitido($S['cid'], $S['cfg'], $S['texto'], $S['extra']);

        $planas = [];
        $violaciones = [];
        foreach ($R['respuestas'] as $m) {
            $txt = is_array($m) ? (string) $m['texto'] : (string) $m;
            $violaciones = array_merge($violaciones, Verificador::verificar($txt, $perm));
        }
        if ($violaciones) {
            $S['pasos'][] = ['paso' => 'bot.verificador', 'resumen' => 'Rechazado: ' . implode('; ', array_slice($violaciones, 0, 3)), 'detalle' => ['violaciones' => $violaciones], 'ms' => null];
            $S['etapa'] = null;
            $R = [
                'respuestas' => [Variantes::texto($S, 'asesor.confirmar')], 'derivar' => true, 'intencion' => $R['intencion'],
                'regla' => '§10.2', 'plantilla' => null, 'modelo' => $R['modelo'] ?? null, 'motivo_derivacion' => 'verificador: ' . implode('; ', array_slice($violaciones, 0, 2)),
            ];
            $S['pasos'][] = ['paso' => 'bot.deriva', 'resumen' => $R['motivo_derivacion'], 'detalle' => ['motivo' => $R['motivo_derivacion']], 'ms' => null];
            return $R;
        }
        $S['pasos'][] = ['paso' => 'bot.verificador', 'resumen' => 'ok', 'detalle' => ['violaciones' => []], 'ms' => null];

        // Un solo «mi king» por mensaje y al menos uno por turno.
        $hay = false;
        foreach ($R['respuestas'] as $k => $m) {
            if (is_array($m)) {
                $m['texto'] = Verificador::unSoloVocativo($m['texto']);
                $hay = $hay || Verificador::tieneMiKing($m['texto']) || Verificador::tieneMiKing((string) ($m['interactivo']['cuerpo'] ?? ''));
            } else {
                $m = Verificador::unSoloVocativo($m);
                $hay = $hay || Verificador::tieneMiKing($m);
            }
            $R['respuestas'][$k] = $m;
        }
        // En modo menú los textos son del dueño, tal cual los escribió: no se les antepone nada.
        if (! $hay && empty($S['fijo'])) array_unshift($R['respuestas'], Variantes::texto($S, 'cerrar.sin_king'));
        return $R;
    }

    // ═════════════════════════ efectos (solo en vivo) ═════════════════════════

    private static function efectos(array $S, array $R, int $ms): void
    {
        $cid = $S['cid'];
        $n = $S['numero'];
        $wa = (string) ($S['ctx']['wa_id'] ?? '') ?: null;
        try {
            Cache::put(self::claveSesion($cid, $n), $S['ses'], now()->addMinutes(self::SESION_MIN));
        } catch (\Throwable $e) { /* sin sesión se sigue */ }

        foreach ($S['pasos'] as $p) {
            Traza::anotar($cid, $n, 'bot', $p['paso'], $p['resumen'], $p['detalle'] ?? [], null, $wa, $p['ms'] ?? null);
        }
        if ($R['intencion'] === 'silencio') return;
        Memoria::registrar($cid, $n, $S, $R);

        if ($R['derivar']) {
            try {
                Prospectos::tomar($cid, $n, null, 'bot');
                if (! empty($S['cfg']['derivacion']['avisar']) && PagoWhatsApp::avisoActivo($cid)) {
                    $dest = WhatsApp::destino($cid);
                    if ($dest) {
                        $ult = mb_substr(class_exists(\App\Support\Avisos\V2::class) ? \App\Support\Avisos\V2::textoParaGuardar($cid, $S['texto']) : $S['texto'], 0, 140);
                        Cola::encolar($cid, 'bot_deriva', $dest,
                            "🙋 *Un cliente necesita un asesor*\nNúmero: +{$n}\nMotivo: " . ($R['motivo_derivacion'] ?? $R['intencion']) . "\nÚltimo mensaje: «{$ult}»\nEl bot se calla 2 h con este cliente.",
                            'bot-deriva:' . $n . ':' . now('America/Lima')->format('YmdH'), 1);
                    }
                }
            } catch (\Throwable $e) {
                Log::warning('Bot IK derivar: ' . $e->getMessage());
            }
        }
    }

    // ═════════════════════════ utilitarios ═════════════════════════

    /**
     * Lo que el cliente ya le dijo al bot que quiere (perfume + cantidad), para
     * que el voucher que llega sin orden no cree una orden vacía. Primero la
     * sesión (el pedido en curso, o el que se cerró con la captura hace menos de
     * un día); si no, la memoria del cliente. Null si el bot no sabe nada.
     *
     * @return array{product_id:int, qty:int, de:string}|null
     */
    public static function pedidoDelBot(int $cid, string $numero): ?array
    {
        $n = preg_replace('/\D/', '', $numero);
        try {
            $ses = (array) Cache::get(self::claveSesion($cid, $n), []);
            $id = (int) ($ses['pedido']['id'] ?? 0);
            $q = (int) ($ses['pedido']['cantidad'] ?? 0);
            if ($id && $q > 0) return ['product_id' => $id, 'qty' => $q, 'de' => 'sesión'];
            $u = $ses['ultimo_pedido'] ?? null;
            if (is_array($u) && (int) ($u['id'] ?? 0) && (int) ($u['cantidad'] ?? 0) > 0 && (int) ($u['at'] ?? 0) > time() - 86400) {
                return ['product_id' => (int) $u['id'], 'qty' => (int) $u['cantidad'], 'de' => 'sesión'];
            }
        } catch (\Throwable $e) { /* sin sesión se mira la memoria */ }
        try {
            $m = Memoria::cargar($cid, $n)['pedido_en_curso'] ?? null;
            if (is_array($m) && (int) ($m['id'] ?? 0) && (int) ($m['cantidad'] ?? 0) > 0
                && strtotime((string) ($m['actualizado_at'] ?? '')) > time() - 2 * 86400) {
                return ['product_id' => (int) $m['id'], 'qty' => (int) $m['cantidad'], 'de' => 'memoria'];
            }
        } catch (\Throwable $e) { /* sin memoria no hay pedido */ }
        return null;
    }

    /** Si el cliente tiene una orden abierta SIN productos (la creó su voucher), la completa y devuelve su código. */
    private static function completarOrdenVacia(array &$S, int $productId, int $qty): ?string
    {
        try {
            $p = PagoWhatsApp::completarOrdenVacia($S['cid'], $S['numero'], [['product_id' => $productId, 'qty' => $qty]], 'bot');
            if (! $p) return null;
            $codigo = \App\Support\Botica\PedidoCodigo::de($p);
            $S['pasos'][] = ['paso' => 'bot.orden', 'resumen' => "Completó {$codigo} (había llegado el pago sin productos)", 'detalle' => ['pedido_id' => (int) $p->id], 'ms' => null];
            return $codigo;
        } catch (\Throwable $e) {
            Log::warning("Bot IK [{$S['cid']}] completar orden vacía: " . $e->getMessage());
            return null;
        }
    }

    private static function claveSesion(int $cid, string $numero): string
    {
        return "bot_ik:ses:{$cid}:" . preg_replace('/\D/', '', $numero);
    }

    private static function esEquipo(int $cid, string $numero): bool
    {
        try {
            if (class_exists(\App\Support\Avisos\V2::class) && \App\Support\Avisos\V2::esEquipo($cid, $numero)) return true;
            $d = preg_replace('/\D/', '', (string) WhatsApp::destino($cid));
            return $d !== '' && substr($d, -9) === substr(preg_replace('/\D/', '', $numero), -9);
        } catch (\Throwable $e) {
            return false;
        }
    }
}
