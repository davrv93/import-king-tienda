<?php

namespace App\Support\Botica\Bot;

use App\Support\Avisos\V2;
use App\Support\Botica\Traza;
use App\Support\Botica\Prospectos;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Carbon\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Aprendizaje del bot (21-10, pedido del dueño): analiza con Gemini lo que el bot no entendió y sugiere qué aprender; el dueño
 * aprueba en Tienda → WhatsApp → Bot → Aprendizaje. Documento: docs/APRENDIZAJE_BOT.md.
 *
 *   recolectar()  — arma los «casos» desde wa_trazas, whatsapp_inbox, whatsapp_queue (sin llamar a nadie). Señales:
 *                   desconocido · reconduce · derivación sin respuesta · e5 que difiere de las reglas · el cliente repite o dice «?» ·
 *                   la respuesta del bot se repite · baja confianza de las reglas · muestra de auditoría (que juzga Gemini) ·
 *                   mensaje sin respuesta en 5 minutos (hueco: LID, cola descartada o con error, sin fila) · captura sin lectura ·
 *                   dato de la configuración que falta (p. ej. el Yape).
 *   analizar()    — guarda los casos (idempotente: el mismo mensaje no suma dos veces; la misma frase suma `veces`) y pide a Gemini
 *                   las sugerencias de los pendientes, en lotes de 15 y con tope de llamadas por corrida y por día. Nunca lanza.
 *   frase() / aliases() — lo aprobado que usa el Motor y el Catalogo: coincidencia EXACTA de texto normalizado; alias → producto.
 *   lista / actualizar / resumen / exportar / probar — lo que usa la pantalla.
 *
 * Privacidad: todo texto pasa por Bot\Enmascarar ANTES de guardarse o de salir hacia Gemini. Del cliente solo quedan los 3 últimos
 * dígitos (meta.cliente_fin) y una huella con sal para contar clientes distintos. Jamás se guardan ni se mandan imágenes.
 */
final class Aprendizaje
{
    public const TIPOS = ['frase_intencion', 'alias_perfume', 'dato_faltante', 'respuesta_mala', 'sin_respuesta', 'regla_nueva', 'sin_conocimiento'];
    public const ESTADOS = ['pendiente', 'aprobada', 'descartada', 'aplicada'];

    /** Señales que SIEMPRE generan un caso; las blandas solo si Gemini dice que el bot falló. */
    public const DURAS = ['derivacion', 'desconocido', 'reconduce', 'repite', 'respuesta_repetida'];
    public const BLANDAS = ['embedding_difiere', 'baja_confianza', 'auditoria'];

    /** Intenciones que se pueden sugerir: las oficiales de Intencion::TODAS (sin desconocido ni pausa) + las que el e5 y el motor conocen. */
    public const INTENCIONES = [
        'saludo', 'menu', 'stock_lista', 'stock_consulta', 'precio_consulta', 'mayorista_minimo', 'como_funciona', 'confianza',
        'preventa_info', 'preventa_unirse', 'consolidado_info', 'consolidado_pedido', 'consolidado_dni', 'remate_info', 'envio_info',
        'envio_datos', 'orden_estado', 'consejo_revender', 'pago_datos', 'gracias', 'descuento_pedido', 'saldo_reclamo',
        'incidencia_envio', 'devolucion', 'fuera_alcance', 'asesor', 'voucher', 'evidencia', 'charla', 'fuera_tema', 'silencio',
    ];

    /** Las que el Motor puede atender con una frase aprendida sin más contexto (las demás necesitan un pedido, un guion o una captura). */
    public const APLICABLES = [
        'saludo', 'menu', 'stock_lista', 'stock_consulta', 'precio_consulta', 'mayorista_minimo', 'como_funciona', 'confianza',
        'preventa_info', 'consolidado_info', 'remate_info', 'envio_info', 'orden_estado', 'consejo_revender', 'pago_datos', 'gracias',
        'descuento_pedido', 'saldo_reclamo', 'incidencia_envio', 'devolucion', 'fuera_alcance', 'asesor', 'charla', 'fuera_tema', 'silencio',
    ];

    /** Datos del negocio que pueden faltar: clave → [etiqueta, sección de la pestaña Bot donde se cargan]. */
    public const DATOS = [
        'pagos.yape' => ['Yape', 'pagos'], 'pagos.plin' => ['Plin', 'pagos'], 'pagos.cuenta' => ['Cuenta bancaria o CCI', 'pagos'],
        'pagos.titular' => ['Titular de la cuenta', 'pagos'], 'negocio.tienda_url' => ['Enlace de la tienda', 'negocio'],
        'negocio.direccion_recojo' => ['Dirección de recojo', 'negocio'], 'negocio.horario' => ['Horario de atención', 'negocio'],
        'negocio.grupo_link' => ['Enlace del grupo', 'negocio'], 'negocio.minimo_mayorista' => ['Mínimo mayorista', 'negocio'],
        'preventa' => ['Datos de la preventa', 'preventa'], 'consolidado' => ['Datos del consolidado', 'consolidado'],
        'remate' => ['Texto del remate', 'remate'], 'otro' => ['Otro dato del negocio', 'negocio'],
    ];

    public const LOTE = 15;
    public const MAX_LLAMADAS_CORRIDA = 5;
    public const MAX_LLAMADAS_DIA = 12;
    public const HUECO_S = 300;            // un mensaje sin respuesta saliente en 5 minutos es un hueco
    public const AUDITORIA_MAX = 12;       // turnos «normales» que se muestrean para que Gemini juzgue si la respuesta tiene relación
    public const INTENTOS_MAX = 3;         // veces que se reintenta pedir la sugerencia de un caso

    /** Turnos de clientes que miró la última recolección (para las estadísticas). */
    private static int $turnos = 0;
    private static ?bool $hay = null;
    private static bool $sinAlias = false;

    public static function disponible(): bool
    {
        if (self::$hay === null) {
            try { self::$hay = Schema::hasTable('bot_aprendizaje'); } catch (\Throwable $e) { self::$hay = false; }
        }
        return self::$hay;
    }

    /** Interruptor `ia.aprendizaje` de la configuración del bot (apagado por defecto). */
    public static function encendido(int $cid): bool
    {
        $c = Config::de($cid);
        return ! empty($c['ia']['aprendizaje']);
    }

    // ═════════════════════════ 1. RECOLECTAR ═════════════════════════

    /**
     * Arma los casos del periodo. No escribe nada ni llama a nadie. Cada caso ya viene enmascarado.
     *
     * @param  \DateTimeInterface|string|null $desde  por omisión, hace 2 días
     * @return array<int,array<string,mixed>>
     */
    public static function recolectar(int $cid, $desde = null, $hasta = null): array
    {
        self::$turnos = 0;
        try {
            if (! Schema::hasTable('whatsapp_inbox')) return [];
            $hasta = $hasta ? Carbon::parse($hasta) : Carbon::now();
            $desde = $desde ? Carbon::parse($desde) : $hasta->copy()->subDays(2);
            return self::armarCasos($cid, $desde, $hasta);
        } catch (\Throwable $e) {
            Log::warning("Aprendizaje [{$cid}] recolectar: " . $e->getMessage() . ' @' . basename($e->getFile()) . ':' . $e->getLine());
            return [];
        }
    }

    private static function armarCasos(int $cid, Carbon $desde, Carbon $hasta): array
    {
        $cfg = Config::de($cid);
        $tienda = (string) ($cfg['negocio']['tienda_url'] ?? '');
        $ahora = Carbon::now();
        $previo = $desde->copy()->subHours(24);
        $f = fn (Carbon $c) => $c->format('Y-m-d H:i:s');

        // ── datos crudos ──
        $conDesc = Schema::hasColumn('whatsapp_inbox', 'descartado');
        $inbox = DB::table('whatsapp_inbox')->where('company_id', $cid)
            ->whereRaw('COALESCE(recibido_at, created_at) >= ?', [$f($previo)])->whereRaw('COALESCE(recibido_at, created_at) <= ?', [$f($hasta)])
            ->orderBy('id')->limit(10000)
            ->get(array_merge(['id', 'numero', 'nombre', 'texto', 'tipo', 'wa_id', 'recibido_at', 'created_at'], $conDesc ? ['descartado'] : []));
        $salidas = Schema::hasTable('whatsapp_queue') ? DB::table('whatsapp_queue')->where('company_id', $cid)
            ->whereIn('aviso', ['bot', 'respuesta', 'venta_wa'])->where('created_at', '>=', $f($previo))->where('created_at', '<=', $f($hasta->copy()->addMinutes(10)))
            ->orderBy('id')->limit(20000)->get(['id', 'aviso', 'numero', 'texto', 'estado', 'error', 'created_at']) : collect();
        $trazas = Traza::disponible() ? DB::table('wa_trazas')->where('company_id', $cid)
            ->where('created_at', '>=', $f($desde->copy()->subMinutes(2)))->where('created_at', '<=', $f($hasta->copy()->addMinutes(10)))
            ->whereIn('tipo', ['bot', 'pago', 'persona', 'error'])->orderBy('id')->limit(60000)
            ->get(['id', 'numero', 'tipo', 'paso', 'resumen', 'detalle', 'wa_id', 'duracion_ms', 'created_at']) : collect();

        // ── agrupar por cliente ──
        $cl = [];
        $nuevo = fn () => ['numero' => '', 'nombre' => '', 'msgs' => [], 'sal' => [], 'tr' => []];
        foreach ($inbox as $m) {
            $k = self::claveCliente((string) $m->numero);
            if ($k === '') continue;
            $cl[$k] ??= $nuevo();
            $cl[$k]['numero'] = (string) $m->numero;
            if ((string) $m->nombre !== '') $cl[$k]['nombre'] = (string) $m->nombre;
            $cl[$k]['msgs'][] = ['id' => (int) $m->id, 't' => strtotime((string) ($m->recibido_at ?: $m->created_at)), 'texto' => trim((string) $m->texto), 'tipo' => (string) $m->tipo,
                'wa_id' => (string) ($m->wa_id ?? ''), 'descartado' => $conDesc ? (string) ($m->descartado ?? '') : ''];
        }
        foreach ($salidas as $s) {
            $k = self::claveCliente((string) $s->numero);
            if (! isset($cl[$k])) continue;
            $cl[$k]['sal'][] = ['t' => strtotime((string) $s->created_at), 'texto' => (string) $s->texto, 'estado' => (string) $s->estado, 'error' => (string) ($s->error ?? ''), 'aviso' => (string) $s->aviso];
        }
        foreach ($trazas as $t) {
            $k = self::claveCliente((string) $t->numero);
            if (! isset($cl[$k])) continue;
            $cl[$k]['tr'][] = ['t' => strtotime((string) $t->created_at), 'tipo' => (string) $t->tipo, 'paso' => (string) $t->paso, 'resumen' => (string) $t->resumen,
                'detalle' => $t->detalle ? (json_decode((string) $t->detalle, true) ?: []) : [], 'wa_id' => (string) ($t->wa_id ?? ''), 'ms' => $t->duracion_ms !== null ? (int) $t->duracion_ms : null];
        }

        $botActivo = Config::activo($cid);
        $casos = [];
        $neutros = [];
        $capturas = [];
        $yapeCasos = [];
        foreach ($cl as $k => $c) {
            if (self::esEquipo($cid, $c['numero'])) continue;     // el equipo y el titular no son clientes
            usort($c['msgs'], fn ($a, $b) => [$a['t'], $a['id']] <=> [$b['t'], $b['id']]);
            usort($c['sal'], fn ($a, $b) => $a['t'] <=> $b['t']);
            $turnos = self::turnos($c);
            $huella = Enmascarar::huella($cid, $c['numero']);
            $fin = Enmascarar::fin($c['numero']);
            $esLid = self::esLid($c['numero']);

            foreach ($turnos as $i => $T) {
                $m = $T['msg'];
                if ($m['t'] < $desde->getTimestamp() || $m['t'] > $hasta->getTimestamp()) continue;

                // Capturas sin lectura de la IA (no se guarda ni se manda la imagen: solo el hecho).
                foreach ($T['tr'] as $t) {
                    if ($t['paso'] === 'captura.leida' && str_starts_with((string) ($t['detalle']['lectura'] ?? ''), 'sin IA')) {
                        $capturas[] = ['msg_id' => $m['id'], 'huella' => $huella, 'fin' => $fin, 'at' => $m['t']];
                    }
                }
                if (! in_array($m['tipo'], ['texto', 'audio'], true) || self::vacio($m['texto'])) continue;
                self::$turnos++;
                $mapa = [];
                $mask = ['nombre' => $c['nombre'], 'numero' => $c['numero'], 'tienda_url' => $tienda];
                $texto = Enmascarar::texto($m['texto'], $mask, $mapa);
                if ($texto === '' || Texto::norm($texto) === '') continue;      // «?», «...»: no hay frase que aprender (sirve de seguimiento del turno anterior)

                // ── el dato de la configuración que falta (Yape sin cargar y un cliente que lo pide) ──
                $n = Texto::norm($m['texto']);
                if (trim((string) ($cfg['pagos']['yape'] ?? '')) === '' && preg_match('/\byape\b/', $n)) $yapeCasos[] = ['dato' => 'pagos.yape', 'm' => $m, 'huella' => $huella, 'fin' => $fin, 'texto' => $texto];
                if (trim((string) ($cfg['pagos']['plin'] ?? '')) === '' && preg_match('/\bplin\b/', $n)) $yapeCasos[] = ['dato' => 'pagos.plin', 'm' => $m, 'huella' => $huella, 'fin' => $fin, 'texto' => $texto];

                $ev = self::evaluar($T, $turnos[$i + 1]['msg'] ?? null, $c, $cfg);
                $base = [
                    'msg_id' => $m['id'], 'cliente' => $huella, 'fin' => $fin, 'at' => $m['t'], 'texto' => $texto,
                ];

                // ── hueco: sin respuesta saliente en 5 minutos ──
                $hueco = self::hueco($cid, $T, $c, $esLid, $botActivo, $ahora);
                if ($hueco !== null) {
                    $casos[] = $base + [
                        'hash' => sha1('hueco|' . $hueco['causa'] . '|' . $huella), 'tipo' => 'sin_respuesta', 'senal' => 'hueco', 'modo' => 'mensajes', 'mecanico' => true,
                        'contexto' => self::contexto($c, $m, $mask, $mapa), 'lo_que_hizo' => ['causa' => $hueco['causa'], 'detalle' => $hueco['detalle'], 'respuesta' => null],
                        'sugerencia' => ['intencion' => null, 'frases' => [], 'motivo' => $hueco['motivo'], 'respuesta' => null, 'dato_faltante' => null, 'confianza' => 1.0, 'mecanico' => true],
                    ];
                    continue;
                }
                if ($ev['omitir']) continue;

                // ── dato faltante dicho por el propio bot («falta en la configuración: X») ──
                if ($ev['dato'] !== null) {
                    $casos[] = self::casoDato($base, $ev['dato'], $texto, $ev['motivo_deriva']);
                    continue;
                }
                if (! $ev['senales']) {
                    if ($ev['corrio']) $neutros[] = $base + ['T' => $T, 'c' => $c, 'ev' => $ev, 'mask' => $mask, 'mapa' => $mapa];
                    continue;
                }
                $senal = $ev['senales'][0];
                $casos[] = $base + [
                    'hash' => sha1(Texto::norm($texto) . '|' . $senal), 'tipo' => 'frase_intencion', 'senal' => $senal, 'modo' => 'clientes', 'mecanico' => false,
                    'contexto' => self::contexto($c, $m, $mask, $mapa), 'lo_que_hizo' => self::loQueHizo($ev, $T, $mask, $mapa),
                    'senales' => $ev['senales'],
                ];
            }
        }

        // ── Yape/Plin: un caso por dato, contando los mensajes ──
        foreach ($yapeCasos as $y) {
            $caso = self::casoDato(['msg_id' => $y['m']['id'], 'cliente' => $y['huella'], 'fin' => $y['fin'], 'at' => $y['m']['t'], 'texto' => $y['texto']], $y['dato'], $y['texto'], null);
            $casos[] = $caso;
        }
        // ── capturas sin lectura: un solo caso agregado ──
        foreach ($capturas as $x) {
            $casos[] = [
                'msg_id' => $x['msg_id'], 'cliente' => $x['huella'], 'fin' => $x['fin'], 'at' => $x['at'], 'texto' => '[imagen: captura sin lectura de la IA]',
                'hash' => sha1('captura_sin_lectura'), 'tipo' => 'sin_respuesta', 'senal' => 'captura_sin_lectura', 'modo' => 'mensajes', 'mecanico' => true,
                'contexto' => [], 'lo_que_hizo' => ['causa' => 'captura_sin_lectura', 'detalle' => 'La IA no pudo leer la captura: la caja la revisa a mano.', 'respuesta' => null],
                'sugerencia' => ['intencion' => null, 'frases' => [], 'motivo' => 'Llegaron capturas que la IA no pudo leer. Revisa la cadena de modelos de visión (GEMINI_VISION_MODELS) y la cuota.', 'respuesta' => null, 'dato_faltante' => null, 'confianza' => 1.0, 'mecanico' => true],
            ];
        }

        // ── muestra de auditoría: turnos normales que Gemini juzga (determinista, sin repetir los ya juzgados) ──
        usort($neutros, fn ($a, $b) => crc32(Texto::norm($a['texto'])) <=> crc32(Texto::norm($b['texto'])));
        $vistos = [];
        foreach ($neutros as $x) {
            if (count($vistos) >= self::AUDITORIA_MAX) break;
            $nn = Texto::norm($x['texto']);
            if (isset($vistos[$nn]) || mb_strlen($nn) < 4) continue;
            $hash = sha1($nn . '|auditoria');
            if (self::yaJuzgado($cid, $hash)) continue;
            $vistos[$nn] = true;
            $casos[] = [
                'msg_id' => $x['msg_id'], 'cliente' => $x['cliente'], 'fin' => $x['fin'], 'at' => $x['at'], 'texto' => $x['texto'],
                'hash' => $hash, 'tipo' => 'frase_intencion', 'senal' => 'auditoria', 'modo' => 'clientes', 'mecanico' => false,
                'contexto' => self::contexto($x['c'], $x['T']['msg'], $x['mask'], $x['mapa']), 'lo_que_hizo' => self::loQueHizo($x['ev'], $x['T'], $x['mask'], $x['mapa']), 'senales' => ['auditoria'],
            ];
        }
        return $casos;
    }

    // ── piezas de la recolección ──

    /** Une a cada mensaje del cliente sus trazas y las salidas que le siguen. */
    private static function turnos(array $c): array
    {
        $msgs = $c['msgs'];
        $T = [];
        foreach ($msgs as $i => $m) {
            $fin = isset($msgs[$i + 1]) ? $msgs[$i + 1]['t'] : PHP_INT_MAX;
            $T[$i] = ['msg' => $m, 'tr' => [], 'sal' => [], 'sal5' => [], 'sig' => $msgs[$i + 1] ?? null, 'ant' => $msgs[$i - 1] ?? null];
            foreach ($c['sal'] as $s) {
                if ($s['t'] >= $m['t'] - 2 && $s['t'] < $fin && $s['t'] <= $m['t'] + 600) $T[$i]['sal'][] = $s;
                if ($s['t'] >= $m['t'] - 2 && $s['t'] <= $m['t'] + self::HUECO_S) $T[$i]['sal5'][] = $s;
            }
        }
        $porWa = [];
        foreach ($T as $i => $x) if ($x['msg']['wa_id'] !== '') $porWa[$x['msg']['wa_id']] = $i;
        foreach ($c['tr'] as $t) {
            if ($t['wa_id'] !== '' && isset($porWa[$t['wa_id']])) { $T[$porWa[$t['wa_id']]]['tr'][] = $t; continue; }
            // Sin wa_id (o de otro mensaje): al último mensaje que llegó hasta 3 minutos antes.
            $dueno = null;
            foreach ($T as $i => $x) if ($x['msg']['t'] <= $t['t'] + 2 && $t['t'] - $x['msg']['t'] <= 180) $dueno = $i;
            if ($dueno !== null) $T[$dueno]['tr'][] = $t;
        }
        return $T;
    }

    /** Qué señales tiene un turno y qué hizo el bot (a partir de sus trazas). */
    private static function evaluar(array $T, ?array $siguiente, array $c, array $cfg): array
    {
        $pasos = [];
        foreach ($T['tr'] as $t) $pasos[$t['paso']][] = $t;
        $ult = fn (string $p) => isset($pasos[$p]) ? end($pasos[$p]) : null;
        $prim = fn (string $p) => $pasos[$p][0] ?? null;

        $ints = $pasos['bot.intencion'] ?? [];
        $final = $ints ? (string) ($ult('bot.intencion')['detalle']['intencion'] ?? '') : null;
        $reglas = $ints ? (string) ($prim('bot.intencion')['detalle']['intencion'] ?? '') : null;
        $ag = $ult('bot.agente');
        if ($ag && ! empty($ag['detalle']['ok']) && ($ag['detalle']['modo'] ?? '') === 'on' && ! empty($ag['detalle']['intencion'])) $final = (string) $ag['detalle']['intencion'];
        $como = $ints ? (string) ($ult('bot.intencion')['detalle']['como'] ?? '') : '';
        $conf = $ints ? (float) ($prim('bot.intencion')['detalle']['confianza'] ?? 1) : 1.0;
        $deriva = $ult('bot.deriva');
        $motivoDeriva = $deriva ? (string) ($deriva['detalle']['motivo'] ?? $deriva['resumen']) : null;
        $emb = $ult('bot.embedding');

        $ev = ['omitir' => false, 'senales' => [], 'dato' => null, 'motivo_deriva' => $motivoDeriva, 'final' => $final, 'reglas' => $reglas, 'como' => $como, 'conf' => $conf,
            'corrio' => (bool) ($ints || $ag), 'regla' => (string) ($prim('bot.regla')['detalle']['regla'] ?? ''), 'plantilla' => (string) ($prim('bot.plantilla')['detalle']['plantilla'] ?? ''),
            'variante' => $prim('bot.regla')['detalle']['variante'] ?? null, 'ms' => 0, 'pasos' => array_keys($pasos), 'emb' => null, 'reconduce' => null, 'deriva' => $motivoDeriva];
        foreach ($T['tr'] as $t) $ev['ms'] += (int) ($t['ms'] ?? 0);
        if ($emb) $ev['emb'] = ['intencion' => $emb['detalle']['embedding'] ?? null, 'confianza' => $emb['detalle']['confianza'] ?? null, 'coincide' => $emb['detalle']['coincide'] ?? null];
        if ($rc = $prim('bot.reconduce')) $ev['reconduce'] = ['estado' => $rc['detalle']['estado'] ?? null, 'motivo' => $rc['detalle']['motivo'] ?? null];

        // Cosas que no son un fallo de comprensión: ya aprendido, silencio a propósito, pausa, conversación de una persona.
        if (isset($pasos['bot.aprendizaje']) || isset($pasos['bot.silencio']) || isset($pasos['bot.pausa'])) { $ev['omitir'] = true; return $ev; }
        if (in_array($final, ['voucher', 'adjunto', 'pausa', 'silencio'], true)) { $ev['omitir'] = true; return $ev; }
        if (! $ints && ! $ag) return $ev;       // el bot no corrió con este mensaje: lo ve el hueco, no una señal de comprensión

        // Dato que falta: lo dice el propio bot al derivar.
        if ($motivoDeriva !== null && preg_match('/^falta en la configuración: (.+)$/u', $motivoDeriva, $m)) $ev['dato'] = self::datoDe($m[1]);
        $s = [];
        if ($motivoDeriva !== null && $ev['dato'] === null && preg_match('/^(intención sin respuesta|error|verificador)/u', $motivoDeriva)) $s[] = 'derivacion';
        if ($final === 'desconocido') $s[] = 'desconocido';
        if ($ev['reconduce'] !== null) $s[] = 'reconduce';

        // El cliente insiste: lo repite casi igual, o dice «?», «no entendí», «eso no te pregunté».
        if ($siguiente && $siguiente['t'] - $T['msg']['t'] <= 600) {
            $a = Texto::norm($T['msg']['texto']);
            $b = Texto::norm($siguiente['texto']);
            $crudo = trim((string) $siguiente['texto']);
            $reclama = ($crudo !== '' && preg_match('/^[\s?¿!¡.]*\?[\s?¿!¡.]*$/u', $crudo))       // «?», «??», «¿?»
                || ($b !== '' && preg_match('/^(hola\s*|alo|ola|q|que|que dices|como|no entend\w*|no te entend\w*|eso no te pregunt\w*|no te pregunt\w*|no (es|era) eso|no me respondes?|me respondes?|y)$/u', $b));
            if ($reclama || ($a !== '' && $a === $b) || ($a !== '' && mb_strlen($a) >= 6 && Texto::parecido($a, $b) >= 0.85)) $s[] = 'repite';
        }
        // La misma respuesta del bot dos veces seguidas.
        if (self::respuestaRepetida($T, $c)) $s[] = 'respuesta_repetida';
        if ($emb && ($ev['emb']['coincide'] ?? true) === false && (float) ($ev['emb']['confianza'] ?? 0) >= 0.6) $s[] = 'embedding_difiere';
        if ($como === 'regla' && $conf < 0.8 && $final !== null && $final !== 'desconocido') $s[] = 'baja_confianza';
        $orden = array_merge(self::DURAS, self::BLANDAS);
        usort($s, fn ($x, $y) => array_search($x, $orden, true) <=> array_search($y, $orden, true));
        $ev['senales'] = array_values(array_unique($s));
        if ($siguiente && in_array('repite', $ev['senales'], true)) $ev['seguimiento'] = $siguiente['texto'];
        return $ev;
    }

    private static function respuestaRepetida(array $T, array $c): bool
    {
        $mine = $T['sal'][0]['texto'] ?? null;
        if ($mine === null || trim($mine) === '') return false;
        $t0 = $T['msg']['t'];
        $previa = null;
        foreach ($c['sal'] as $s) if ($s['t'] < $t0 - 2 && $s['t'] >= $t0 - 1800 && trim($s['texto']) !== '') $previa = $s;
        return $previa !== null && Texto::norm($previa['texto']) === Texto::norm($mine) && mb_strlen(Texto::norm($mine)) >= 12;
    }

    /** ¿Este mensaje se quedó sin respuesta? Devuelve la causa, o null si se atendió o el silencio fue a propósito. */
    private static function hueco(int $cid, array $T, array $c, bool $esLid, bool $botActivo, Carbon $ahora): ?array
    {
        $m = $T['msg'];
        if (! in_array($m['tipo'], ['texto', 'audio'], true) || self::vacio($m['texto'])) return null;
        if ($m['t'] > $ahora->getTimestamp() - self::HUECO_S) return null;            // todavía no vence la ventana
        foreach ($T['sal5'] as $s) if (in_array($s['estado'], ['pendiente', 'enviado'], true)) return null;   // contestaron
        $pasos = array_column($T['tr'], 'paso');
        if (array_intersect($pasos, ['bot.silencio', 'bot.pausa', 'bot.aprendizaje'])) return null;          // silencio a propósito
        foreach ($T['tr'] as $t) if ($t['tipo'] === 'persona' || $t['paso'] === 'mensaje.del_vendedor') return null;   // lo atiende una persona

        foreach ($T['sal5'] as $s) {
            if ($s['estado'] === 'descartado') {
                $e = (string) $s['error'];
                $causa = stripos($e, 'piloto') !== false ? 'cola_descartado_piloto' : (stripos($e, 'apagado') !== false ? 'cola_descartado_apagado' : 'cola_descartado');
                return ['causa' => $causa, 'detalle' => 'La respuesta se preparó y la cola la descartó: ' . self::sinDigitos($e), 'motivo' => $causa === 'cola_descartado_piloto'
                    ? 'La cola descartó la respuesta porque el piloto solo deja salir a los números de prueba.' : 'La cola descartó la respuesta: ' . self::sinDigitos($e)];
            }
            if ($s['estado'] === 'error') {
                return ['causa' => 'cola_error', 'detalle' => 'Falló el envío: ' . self::sinDigitos((string) $s['error']), 'motivo' => 'La respuesta salió a la cola pero el envío falló: ' . self::sinDigitos((string) $s['error'])];
            }
        }
        if ($m['descartado'] !== '') {
            return ['causa' => 'descartado_' . preg_replace('/[^a-z0-9_]/', '', strtolower($m['descartado'])), 'detalle' => 'El webhook descartó el mensaje: ' . $m['descartado'],
                'motivo' => 'El webhook descartó el mensaje («' . $m['descartado'] . '») y el bot no lo atendió.'];
        }
        // Sin ninguna fila de salida. Desde aquí el silencio solo es esperado si el bot está apagado, el cliente lo atiende una persona o está fuera del piloto.
        if (! $botActivo) return null;
        try {
            if (Prospectos::tomada($cid, $c['numero'])) return null;
            if (WhatsApp::fueraDePiloto($cid, $c['numero'])) return null;
        } catch (\Throwable $e) { /* si no se puede saber, se reporta */ }
        if (in_array('bot.verificador', $pasos, true)) {
            return ['causa' => 'respuesta_no_encolada', 'detalle' => 'El bot decidió contestar pero no hay ninguna fila en la cola.', 'motivo' => 'El bot preparó una respuesta y no llegó a la cola de envío.'];
        }
        if ($esLid) {
            return ['causa' => 'lid_sin_celular', 'detalle' => 'Escribe con un identificador de WhatsApp (LID) sin celular y el bot no corrió.', 'motivo' => 'La persona escribe con nombre de usuario (LID) y no se resolvió su celular: el bot no llegó a correr o no pudo responderle.'];
        }
        return ['causa' => 'sin_fila', 'detalle' => 'No hay trazas del bot ni filas en la cola para este mensaje.', 'motivo' => 'El bot no corrió con este mensaje (sin trazas ni respuesta en la cola): revisa el webhook.'];
    }

    private static function casoDato(array $base, string $dato, string $texto, ?string $motivo): array
    {
        [$etq] = self::DATOS[$dato] ?? self::DATOS['otro'];
        return $base + [
            'hash' => sha1('config|' . $dato), 'tipo' => 'dato_faltante', 'senal' => 'config', 'modo' => 'mensajes', 'mecanico' => true,
            'contexto' => [], 'lo_que_hizo' => ['causa' => 'dato_faltante', 'detalle' => $motivo ? 'El bot derivó: ' . self::sinDigitos($motivo) : 'Un cliente lo pidió y el bot no lo tiene cargado.', 'respuesta' => null],
            'sugerencia' => ['intencion' => null, 'frases' => [], 'motivo' => "Al bot le falta «{$etq}» en la configuración: los clientes lo piden y no puede darlo.", 'respuesta' => null, 'dato_faltante' => $dato, 'confianza' => 1.0, 'mecanico' => true],
        ];
    }

    private static function datoDe(string $que): string
    {
        $q = Texto::norm($que);
        return match (true) {
            str_contains($q, 'tienda_url') => 'negocio.tienda_url', str_contains($q, 'grupo_link') => 'negocio.grupo_link',
            str_contains($q, 'direccion_recojo') => 'negocio.direccion_recojo', str_contains($q, 'cuenta') || str_contains($q, 'pagos') => 'pagos.cuenta',
            str_contains($q, 'titular') => 'pagos.titular', str_contains($q, 'preventa') => 'preventa', str_contains($q, 'consolidado') => 'consolidado',
            str_contains($q, 'remate') => 'remate', default => 'otro',
        };
    }

    private static function loQueHizo(array $ev, array $T, array $mask, array &$mapa): array
    {
        $resp = [];
        foreach ($T['sal'] as $s) if ($s['aviso'] === 'bot' && trim($s['texto']) !== '') $resp[] = $s['texto'];
        $r = Enmascarar::texto(implode("\n", $resp), $mask, $mapa);
        return array_filter([
            'intencion' => $ev['final'], 'intencion_reglas' => $ev['reglas'] !== $ev['final'] ? $ev['reglas'] : null, 'como' => $ev['como'] ?: null, 'confianza' => $ev['conf'],
            'regla' => $ev['regla'] ?: null, 'plantilla' => $ev['plantilla'] ?: null, 'variante' => $ev['variante'], 'embedding' => $ev['emb'], 'reconduce' => $ev['reconduce'],
            'deriva' => $ev['deriva'] !== null ? self::sinDigitos((string) $ev['deriva']) : null, 'ms' => $ev['ms'] ?: null,
            'seguimiento' => isset($ev['seguimiento']) ? Enmascarar::texto((string) $ev['seguimiento'], $mask, $mapa) : null,
            'respuesta' => $r !== '' ? mb_substr($r, 0, 500) : null,
        ], fn ($v) => $v !== null && $v !== '');
    }

    /** Los 4 turnos anteriores del chat (cliente y bot), enmascarados. */
    private static function contexto(array $c, array $m, array $mask, array &$mapa): array
    {
        $ev = [];
        foreach ($c['msgs'] as $x) if ($x['t'] < $m['t'] && $x['t'] >= $m['t'] - 86400 && ! self::vacio($x['texto'])) $ev[] = ['t' => $x['t'], 'de' => 'cliente', 'texto' => $x['texto']];
        foreach ($c['sal'] as $x) if ($x['t'] <= $m['t'] && $x['t'] >= $m['t'] - 86400 && $x['aviso'] === 'bot' && in_array($x['estado'], ['enviado', 'pendiente'], true)) $ev[] = ['t' => $x['t'], 'de' => 'bot', 'texto' => $x['texto']];
        usort($ev, fn ($a, $b) => $a['t'] <=> $b['t']);
        $ev = array_slice($ev, -4);
        return array_map(fn ($x) => ['de' => $x['de'], 'texto' => mb_substr(Enmascarar::texto($x['texto'], $mask, $mapa), 0, 300)], $ev);
    }

    // ═════════════════════════ 2. ANALIZAR ═════════════════════════

    /**
     * Guarda los casos y pide a Gemini las sugerencias de los pendientes. Nunca lanza.
     *
     * @param  array{max_llamadas?:int,max_dia?:int,sin_gemini?:bool} $opc
     * @return array<string,mixed>
     */
    public static function analizar(int $cid, $desde = null, int $tope = 40, array $opc = []): array
    {
        $r = ['turnos' => 0, 'candidatos' => 0, 'nuevos' => 0, 'actualizados' => 0, 'mecanicos' => 0, 'enviados' => 0, 'sugeridos' => 0, 'entendidos' => 0,
            'rechazados' => 0, 'llamadas' => 0, 'tokens' => 0, 'ms' => 0, 'modelo' => null, 'error' => null, 'aviso' => null];
        try {
            if (! self::disponible()) { $r['error'] = 'sin_tabla'; $r['aviso'] = 'Falta la migración de bot_aprendizaje.'; return $r; }
            $tope = max(1, min(200, $tope));
            $cfg = Config::de($cid);
            $casos = self::recolectar($cid, $desde);
            $r['turnos'] = self::$turnos;
            $r['candidatos'] = count($casos);

            // 1) Lo duro y lo mecánico se guarda de una vez; lo blando espera el veredicto de Gemini.
            $blandos = [];
            foreach ($casos as $c) {
                if (in_array($c['senal'], self::BLANDAS, true)) {
                    if (self::existe($cid, $c['hash'])) self::guardar($cid, $c);
                    elseif (! self::yaJuzgado($cid, $c['hash'])) $blandos[] = $c;
                    continue;
                }
                $g = self::guardar($cid, $c);
                if ($g === 'nuevo') $r['nuevos']++; elseif ($g === 'suma') $r['actualizados']++;
                if (! empty($c['mecanico'])) $r['mecanicos']++;
            }

            // 2) Gemini.
            if (! empty($opc['sin_gemini'])) { $r['aviso'] = 'Sin Gemini: los casos quedan guardados sin sugerencia.'; return self::cerrar($cid, $r); }
            if (! AprendizajeGemini::disponible() || ! Llm::disponible($cfg)) {
                $r['aviso'] = 'Sin clave de Gemini o la IA del bot está apagada: los casos quedan guardados sin sugerencia.';
                return self::cerrar($cid, $r);
            }
            $cola = [];
            $pend = DB::table('bot_aprendizaje')->where('company_id', $cid)->where('estado', 'pendiente')->whereNull('sugerencia')
                ->whereNotIn('tipo', ['sin_respuesta', 'dato_faltante'])->orderByDesc('veces')->orderByDesc('ultima_vez')->limit($tope * 2)->get();
            foreach ($pend as $row) {
                $meta = json_decode((string) $row->meta, true) ?: [];
                if ((int) ($meta['intentos'] ?? 0) >= self::INTENTOS_MAX) continue;
                $cola[] = ['row' => $row, 'senal' => (string) $row->senal, 'texto' => (string) $row->texto_cliente, 'contexto' => json_decode((string) $row->contexto, true) ?: [],
                    'hizo' => json_decode((string) $row->lo_que_hizo, true) ?: [], 'caso' => null];
                if (count($cola) >= $tope) break;
            }
            $orden = ['embedding_difiere' => 0, 'baja_confianza' => 1, 'auditoria' => 2];
            usort($blandos, fn ($a, $b) => $orden[$a['senal']] <=> $orden[$b['senal']]);
            $cupoBlandos = min(count($blandos), max(2, (int) floor($tope * 0.4)), max(0, $tope - count($cola)));
            foreach (array_slice($blandos, 0, $cupoBlandos) as $c) {
                $cola[] = ['row' => null, 'senal' => $c['senal'], 'texto' => $c['texto'], 'contexto' => $c['contexto'], 'hizo' => $c['lo_que_hizo'], 'caso' => $c];
            }
            if (! $cola) return self::cerrar($cid, $r);

            $productos = [];
            foreach (Catalogo::productos($cid) as $p) $productos[(int) $p->id] = (string) $p->name;
            $maxCorrida = (int) ($opc['max_llamadas'] ?? self::MAX_LLAMADAS_CORRIDA);
            $maxDia = (int) ($opc['max_dia'] ?? self::MAX_LLAMADAS_DIA);

            foreach (array_chunk($cola, self::LOTE) as $lote) {
                $dia = self::contadorDia($cid);
                if ($r['llamadas'] >= $maxCorrida) { $r['aviso'] = "Tope de {$maxCorrida} llamadas a Gemini por corrida: lo que falta queda para la próxima."; break; }
                if ($dia['llamadas'] >= $maxDia) { $r['aviso'] = "Tope de {$maxDia} llamadas a Gemini por día: lo que falta queda para mañana."; break; }

                $paraGemini = [];
                foreach ($lote as $k => $it) {
                    $id = 'c' . ($k + 1);
                    $paraGemini[] = ['id' => $id, 'senal' => $it['senal'], 'texto' => $it['texto'], 'contexto' => $it['contexto'], 'bot' => self::resumenBot($it['hizo'])];
                }
                $r['enviados'] += count($paraGemini);
                $g = AprendizajeGemini::lote($paraGemini, ['cid' => $cid, 'cfg' => $cfg, 'productos' => $productos]);
                $r['llamadas']++;
                $r['tokens'] += $g['tokens'];
                $r['ms'] += $g['ms'];
                $r['modelo'] = $g['modelo'] ?? $r['modelo'];
                self::sumarDia($cid, $g['tokens'], $g['ms']);
                if ($g['error'] !== null) { $r['error'] = $g['error']; }

                foreach ($lote as $k => $it) {
                    $id = 'c' . ($k + 1);
                    if (isset($g['items'][$id])) {
                        $res = $g['items'][$id];
                        if ($it['row'] !== null) {
                            self::poner($cid, $it['row'], $res, (string) $g['modelo']);
                            $r['sugeridos']++;
                        } elseif ($res['bot_entendio'] || ($res['tipo'] === 'respuesta_mala' && empty($res['sugerencia']['respuesta']) && empty($res['sugerencia']['dato_faltante']))) {
                            // El bot acertó, o el modelo ve un fallo del que no sale nada que el dueño pueda aprobar: no se guarda (se recuerda 14 días).
                            self::recordarJuzgado($cid, $it['caso']['hash']);
                            $r['entendidos']++;
                        } else {
                            $g2 = self::guardar($cid, $it['caso']);
                            if ($g2 === 'nuevo') $r['nuevos']++;
                            $row = DB::table('bot_aprendizaje')->where('company_id', $cid)->where('hash', $it['caso']['hash'])->first();
                            if ($row) { self::poner($cid, $row, $res, (string) $g['modelo']); $r['sugeridos']++; }
                        }
                    } else {
                        $r['rechazados']++;
                        if ($it['row'] !== null) self::fallo($cid, $it['row'], $g['rechazados'][$id] ?? ($g['error'] ?? 'sin respuesta del modelo'));
                    }
                }
                if ($g['error'] !== null && $g['llamadas'] === 0) break;
            }
        } catch (\Throwable $e) {
            $r['error'] = 'excepcion_' . class_basename($e);
            Log::warning("Aprendizaje [{$cid}] analizar: " . $e->getMessage() . ' @' . basename($e->getFile()) . ':' . $e->getLine());
        }
        return self::cerrar($cid, $r);
    }

    private static function cerrar(int $cid, array $r): array
    {
        try {
            $s = self::estadisticas($cid);
            $s['total']['turnos'] = (int) ($s['total']['turnos'] ?? 0) + $r['turnos'];
            $s['total']['casos'] = (int) ($s['total']['casos'] ?? 0) + $r['nuevos'];
            $s['total']['sugeridos'] = (int) ($s['total']['sugeridos'] ?? 0) + $r['sugeridos'];
            $s['ultima'] = ['at' => Carbon::now()->toIso8601String()] + array_intersect_key($r, array_flip(['turnos', 'nuevos', 'actualizados', 'mecanicos', 'enviados', 'sugeridos', 'entendidos', 'rechazados', 'llamadas', 'tokens', 'ms', 'modelo', 'error', 'aviso']));
            GlobalSetting::set("bot_aprendizaje.c{$cid}.stats", json_encode($s, JSON_UNESCAPED_UNICODE));
        } catch (\Throwable $e) { /* las estadísticas nunca frenan nada */ }
        return $r;
    }

    /** Lo que Gemini ve del bot: intención, regla, plantilla, su respuesta (enmascarada) y la opinión del e5. Nada más. */
    private static function resumenBot(array $h): array
    {
        return array_filter([
            'intencion' => $h['intencion'] ?? null, 'intencion_reglas' => $h['intencion_reglas'] ?? null, 'regla' => $h['regla'] ?? null, 'plantilla' => $h['plantilla'] ?? null,
            'e5' => isset($h['embedding']['intencion']) ? $h['embedding']['intencion'] . ' (' . ($h['embedding']['confianza'] ?? '?') . ')' : null,
            'reconducia' => ! empty($h['reconduce']) ? true : null, 'derivo_por' => $h['deriva'] ?? null,
            'el_cliente_despues_dijo' => $h['seguimiento'] ?? null, 'respuesta' => $h['respuesta'] ?? null,
        ], fn ($v) => $v !== null && $v !== '');
    }

    // ── hueco de conocimiento (Bot\Conocimiento) ──

    /**
     * Una pregunta que el bot no supo responder con lo que el dueño cargó (preguntas y documentos): queda como caso
     * `sin_conocimiento` para que la conteste. Solo en vivo. El texto se enmascara (Bot\Enmascarar) ANTES de guardarse; del
     * cliente solo quedan los 3 últimos dígitos y una huella con sal. El mismo texto suma `veces` (clientes distintos). Nunca lanza.
     * El caso nace con su sugerencia «mecánica» (no se manda a Gemini): lo que falta es la respuesta del dueño, que se convierte
     * en una pregunta con «Convertir en pregunta» (Bot\Preguntas::desdeAprendizaje).
     */
    public static function sinConocimiento(int $cid, string $texto, string $numero, string $nombre, string $motivo, array $info = []): void
    {
        try {
            if (! self::disponible()) return;
            $cfg = Config::de($cid);
            $mask = mb_substr(Enmascarar::texto($texto, ['nombre' => $nombre, 'numero' => $numero, 'tienda_url' => (string) ($cfg['negocio']['tienda_url'] ?? '')]), 0, 500);
            $norm = Texto::norm($mask);
            if ($norm === '') return;
            $motivos = [
                'no_se' => 'Había texto en tus documentos sobre esto, pero no alcanzó para responder con seguridad.',
                'verificador' => 'La respuesta redactada traía una cifra o dato que no está en tus documentos y se descartó.',
                'error_gemini' => 'Gemini no contestó a tiempo.', 'sin_ia' => 'Falta la IA para redactar la respuesta.',
                'faq_cerca' => 'Se parece a una de tus preguntas, pero no lo suficiente para contestarla sin riesgo.',
                'contradice_catalogo' => 'El texto habla de precio o stock de un perfume: eso lo da el catálogo.',
            ];
            $resumen = $motivos[$motivo] ?? 'No hay nada cargado que lo responda.';
            self::guardar($cid, [
                'msg_id' => 'cc:' . sha1(self::clave($numero) . '|' . $norm . '|' . intdiv(time(), 300)), 'cliente' => Enmascarar::huella($cid, $numero), 'fin' => Enmascarar::fin($numero),
                'at' => time(), 'texto' => $mask, 'hash' => sha1($norm . '|sin_conocimiento'), 'tipo' => 'sin_conocimiento', 'senal' => 'sin_conocimiento', 'modo' => 'clientes',
                'mecanico' => true, 'contexto' => [], 'lo_que_hizo' => ['motivo' => $motivo, 'detalle' => $resumen, 'respuesta' => null] + array_intersect_key($info, array_flip(['fragmentos', 'faq', 'puntaje'])),
                'sugerencia' => ['intencion' => null, 'frases' => [], 'motivo' => $resumen, 'respuesta' => null, 'dato_faltante' => null, 'confianza' => 1.0, 'mecanico' => true],
                'senales' => ['sin_conocimiento'],
            ]);
        } catch (\Throwable $e) {
            Log::info('Aprendizaje sinConocimiento: ' . $e->getMessage());
        }
    }

    // ── persistencia ──

    private static function existe(int $cid, string $hash): bool
    {
        return DB::table('bot_aprendizaje')->where('company_id', $cid)->where('hash', $hash)->exists();
    }

    /** @return 'nuevo'|'suma'|'igual' */
    private static function guardar(int $cid, array $c): string
    {
        $ahora = Carbon::now();
        $en = Carbon::createFromTimestamp((int) $c['at'])->format('Y-m-d H:i:s');
        $row = DB::table('bot_aprendizaje')->where('company_id', $cid)->where('hash', $c['hash'])->first();
        if ($row) {
            $meta = json_decode((string) $row->meta, true) ?: [];
            $ids = $meta['ids'] ?? [];
            if (in_array($c['msg_id'], $ids, true)) return 'igual';
            $ids[] = $c['msg_id'];
            $clientes = $meta['clientes'] ?? [];
            if (! in_array($c['cliente'], $clientes, true)) $clientes[] = $c['cliente'];
            $fines = $meta['cliente_fin'] ?? [];
            if ($c['fin'] !== '' && ! in_array($c['fin'], $fines, true)) $fines[] = $c['fin'];
            $meta['ids'] = array_slice($ids, -300);
            $meta['clientes'] = array_slice($clientes, -500);
            $meta['cliente_fin'] = array_slice($fines, -5);
            $veces = ($meta['modo'] ?? $c['modo']) === 'mensajes' ? (int) $row->veces + 1 : count($meta['clientes']);
            DB::table('bot_aprendizaje')->where('id', $row->id)->update([
                'veces' => max((int) $row->veces, $veces), 'meta' => json_encode($meta, JSON_UNESCAPED_UNICODE),
                'ultima_vez' => max((string) $row->ultima_vez, $en), 'primera_vez' => min((string) ($row->primera_vez ?: $en), $en), 'updated_at' => $ahora,
            ]);
            return 'suma';
        }
        DB::table('bot_aprendizaje')->insertOrIgnore([
            'company_id' => $cid, 'hash' => $c['hash'], 'tipo' => $c['tipo'], 'estado' => 'pendiente', 'senal' => $c['senal'],
            'texto_cliente' => mb_substr($c['texto'], 0, 500),
            'contexto' => json_encode($c['contexto'] ?? [], JSON_UNESCAPED_UNICODE), 'lo_que_hizo' => json_encode($c['lo_que_hizo'] ?? [], JSON_UNESCAPED_UNICODE),
            'sugerencia' => ! empty($c['sugerencia']) ? json_encode($c['sugerencia'], JSON_UNESCAPED_UNICODE) : null,
            'veces' => 1, 'primera_vez' => $en, 'ultima_vez' => $en,
            'meta' => json_encode(['ids' => [$c['msg_id']], 'clientes' => [$c['cliente']], 'cliente_fin' => $c['fin'] !== '' ? [$c['fin']] : [], 'modo' => $c['modo'],
                'senales' => $c['senales'] ?? [$c['senal']], 'intentos' => 0], JSON_UNESCAPED_UNICODE),
            'created_at' => $ahora, 'updated_at' => $ahora,
        ]);
        return 'nuevo';
    }

    /** Guarda la sugerencia validada de Gemini en un caso. */
    private static function poner(int $cid, object $row, array $res, string $modelo): void
    {
        $meta = json_decode((string) $row->meta, true) ?: [];
        unset($meta['rechazo']);
        $sug = $res['sugerencia'] + ['bot_entendio' => $res['bot_entendio']];
        // Un alias de perfume solo se queda si no choca con otro producto ni con otro alias.
        if (! empty($sug['alias'])) {
            $err = self::chequeoAlias($cid, (string) $sug['alias']['alias'], (int) $sug['alias']['producto_id'], (int) $row->id);
            if ($err !== null) { $sug['descartes'][] = 'alias descartado: ' . $err; $sug['alias'] = null; if ($res['tipo'] === 'alias_perfume') $res['tipo'] = 'frase_intencion'; }
        }
        DB::table('bot_aprendizaje')->where('id', $row->id)->where('company_id', $cid)->update([
            'sugerencia' => json_encode($sug, JSON_UNESCAPED_UNICODE), 'modelo' => mb_substr($modelo, 0, 60),
            'tipo' => $row->tipo === 'sin_respuesta' ? 'sin_respuesta' : $res['tipo'], 'meta' => json_encode($meta, JSON_UNESCAPED_UNICODE), 'updated_at' => Carbon::now(),
        ]);
    }

    private static function fallo(int $cid, object $row, string $motivo): void
    {
        $meta = json_decode((string) $row->meta, true) ?: [];
        $meta['intentos'] = (int) ($meta['intentos'] ?? 0) + 1;
        $meta['rechazo'] = mb_substr($motivo, 0, 160);
        DB::table('bot_aprendizaje')->where('id', $row->id)->where('company_id', $cid)->update(['meta' => json_encode($meta, JSON_UNESCAPED_UNICODE), 'updated_at' => Carbon::now()]);
    }

    private static function yaJuzgado(int $cid, string $hash): bool
    {
        try { return (bool) Cache::get("bot_apr:ok:{$cid}:{$hash}"); } catch (\Throwable $e) { return false; }
    }

    private static function recordarJuzgado(int $cid, string $hash): void
    {
        try { Cache::put("bot_apr:ok:{$cid}:{$hash}", 1, now()->addDays(14)); } catch (\Throwable $e) { /* sin caché se vuelve a juzgar */ }
    }

    // ── contadores de Gemini ──

    /** @return array{fecha:string,llamadas:int,tokens:int,ms:int} */
    public static function contadorDia(int $cid): array
    {
        $hoy = Carbon::now('America/Lima')->toDateString();
        $d = self::estadisticas($cid)['dia'] ?? [];
        return ($d['fecha'] ?? null) === $hoy ? $d + ['llamadas' => 0, 'tokens' => 0, 'ms' => 0] : ['fecha' => $hoy, 'llamadas' => 0, 'tokens' => 0, 'ms' => 0];
    }

    private static function sumarDia(int $cid, int $tokens, int $ms): void
    {
        try {
            $s = self::estadisticas($cid);
            $d = self::contadorDia($cid);
            $s['dia'] = ['fecha' => $d['fecha'], 'llamadas' => $d['llamadas'] + 1, 'tokens' => $d['tokens'] + $tokens, 'ms' => $d['ms'] + $ms];
            GlobalSetting::set("bot_aprendizaje.c{$cid}.stats", json_encode($s, JSON_UNESCAPED_UNICODE));
        } catch (\Throwable $e) { /* idem */ }
    }

    public static function estadisticas(int $cid): array
    {
        $j = json_decode((string) GlobalSetting::get("bot_aprendizaje.c{$cid}.stats"), true);
        $j = is_array($j) ? $j : [];
        $j['total'] = is_array($j['total'] ?? null) ? $j['total'] : [];
        return $j;
    }

    // ═════════════════════════ 3. LO APROBADO: frases exactas y alias ═════════════════════════

    /** Texto normalizado con el que se compara una frase aprendida (Texto::norm y sin puntos ni comas: sin tildes, signos ni mayúsculas). */
    public static function clave(string $texto): string
    {
        return trim(preg_replace('/\s+/', ' ', preg_replace('/[.,:]+/', ' ', Texto::norm($texto))));
    }

    /**
     * ¿El texto es EXACTAMENTE una frase aprobada? Solo coincidencia del texto normalizado idéntico: nada de similitud.
     * `$extra` (clave normalizada → intención) sirve para probar una sugerencia antes de aprobarla.
     *
     * @return array{id:int,intencion:string,hipotetica?:bool}|null
     */
    public static function frase(int $cid, string $texto, ?array $extra = null): ?array
    {
        $k = self::clave($texto);
        if ($k === '') return null;
        if ($extra && isset($extra[$k])) return ['id' => 0, 'intencion' => (string) $extra[$k], 'hipotetica' => true];
        if (! self::disponible()) return null;
        $mapa = self::mapaFrases($cid);
        return $mapa[$k] ?? null;
    }

    /** @return array<string,array{id:int,intencion:string}> */
    private static function mapaFrases(int $cid): array
    {
        $arma = function () use ($cid) {
            $mapa = [];
            $rows = DB::table('bot_aprendizaje')->where('company_id', $cid)->whereIn('estado', ['aprobada', 'aplicada'])
                ->whereIn('tipo', ['frase_intencion', 'regla_nueva'])->orderBy('id')->get(['id', 'texto_cliente', 'sugerencia']);
            foreach ($rows as $r) {
                $s = json_decode((string) $r->sugerencia, true) ?: [];
                $i = (string) ($s['intencion'] ?? '');
                if (! in_array($i, self::APLICABLES, true)) continue;
                foreach (self::frasesActivas((string) $r->texto_cliente, $s) as $f) {
                    $k = self::clave($f);
                    if (self::claveAplicable($k) && ! isset($mapa[$k])) $mapa[$k] = ['id' => (int) $r->id, 'intencion' => $i];
                }
            }
            return $mapa;
        };
        try { return Cache::remember("bot_apr:frases:{$cid}", 60, $arma); } catch (\Throwable $e) { return $arma(); }
    }

    /** Las frases que se aplican de un caso aprobado: la del cliente (si no lleva etiquetas de enmascarado) y las equivalentes que quedaron. */
    private static function frasesActivas(string $textoCliente, array $sug): array
    {
        $f = [];
        if (Enmascarar::limpio($textoCliente)) $f[] = $textoCliente;
        foreach ((array) ($sug['frases'] ?? []) as $x) if (is_string($x) && Enmascarar::limpio($x)) $f[] = $x;
        return $f;
    }

    /** Una frase aprendida debe tener letras, al menos 3 caracteres y no pasar de 14 palabras. */
    private static function claveAplicable(string $k): bool
    {
        return mb_strlen($k) >= 3 && preg_match('/[a-z]/', $k) && count(explode(' ', $k)) <= 14;
    }

    public static function olvidar(int $cid): void
    {
        try { Cache::forget("bot_apr:frases:{$cid}"); Cache::forget("bot_apr:alias:{$cid}"); } catch (\Throwable $e) { /* nada */ }
    }

    /** @return array<string,array{producto_id:int,nombre:string}> alias normalizado → producto */
    public static function aliases(int $cid): array
    {
        if (self::$sinAlias || ! self::disponible()) return [];
        $arma = function () use ($cid) {
            $mapa = [];
            $rows = DB::table('bot_aprendizaje')->where('company_id', $cid)->whereIn('estado', ['aprobada', 'aplicada'])->where('tipo', 'alias_perfume')->orderBy('id')->get(['sugerencia']);
            if (! $rows->count()) return [];
            $prod = [];
            foreach (Catalogo::productos($cid) as $p) $prod[(int) $p->id] = (string) $p->name;
            foreach ($rows as $r) {
                $a = (json_decode((string) $r->sugerencia, true) ?: [])['alias'] ?? null;
                if (! is_array($a) || empty($a['alias']) || ! isset($prod[(int) ($a['producto_id'] ?? 0)])) continue;   // el producto ya no existe: el alias no se aplica
                $k = Texto::norm((string) $a['alias']);
                if ($k !== '' && ! isset($mapa[$k])) $mapa[$k] = ['producto_id' => (int) $a['producto_id'], 'nombre' => $prod[(int) $a['producto_id']]];
            }
            return $mapa;
        };
        try { return Cache::remember("bot_apr:alias:{$cid}", 60, $arma); } catch (\Throwable $e) { return $arma(); }
    }

    /**
     * Reemplaza los alias aprobados por el nombre del producto (lo que usa Catalogo::analizar). Sin alias en el texto devuelve
     * el MISMO texto, así que sin alias aprobados el catálogo se comporta exactamente como antes.
     */
    public static function conAlias(int $cid, string $texto): string
    {
        $al = self::aliases($cid);
        if (! $al) return $texto;
        $n = Texto::norm($texto);
        $cambio = false;
        foreach ($al as $a => $p) {
            $re = '/(?<![a-z0-9])' . preg_quote($a, '/') . '(?![a-z0-9])/u';
            if (preg_match($re, $n)) { $n = preg_replace($re, ' ' . Texto::norm($p['nombre']) . ' ', $n); $cambio = true; }
        }
        return $cambio ? trim(preg_replace('/\s+/', ' ', $n)) : $texto;
    }

    /**
     * ¿Se puede aprobar este alias? null = sí; si no, el motivo. Comprueba que el producto exista en el catálogo, que el alias no
     * sea ya un nombre que el bot entiende (de otro producto o del mismo) y que ningún otro alias aprobado lo use para otro producto.
     */
    public static function chequeoAlias(int $cid, string $alias, int $productoId, int $propio = 0): ?string
    {
        $a = Texto::norm($alias);
        if ($a === '' || mb_strlen($a) < 3 || mb_strlen($a) > 40) return 'el alias debe tener entre 3 y 40 caracteres';
        if (! preg_match('/[a-z]/', $a)) return 'el alias debe llevar letras';
        $prod = null;
        foreach (Catalogo::productos($cid) as $p) if ((int) $p->id === $productoId) $prod = $p;
        if (! $prod) return 'el producto no existe en el catálogo de la empresa';
        self::$sinAlias = true;
        try {
            $an = Catalogo::analizar($cid, $a);
        } finally {
            self::$sinAlias = false;
        }
        foreach ($an['items'] as $it) {
            if (in_array($it['tipo'], ['producto', 'agotado'], true) && ! empty($it['row'])) {
                return (int) $it['row']->id === $productoId ? 'el bot ya lo reconoce como ese producto' : 'choca con «' . $it['row']->name . '»: el bot ya lo reconoce como ese perfume';
            }
            if ($it['tipo'] === 'varios') return 'es una palabra que ya corresponde a varios perfumes';
        }
        $otros = DB::table('bot_aprendizaje')->where('company_id', $cid)->where('tipo', 'alias_perfume')->whereIn('estado', ['aprobada', 'aplicada'])
            ->when($propio, fn ($q) => $q->where('id', '!=', $propio))->get(['id', 'sugerencia']);
        foreach ($otros as $o) {
            $x = (json_decode((string) $o->sugerencia, true) ?: [])['alias'] ?? null;
            if (is_array($x) && Texto::norm((string) ($x['alias'] ?? '')) === $a && (int) ($x['producto_id'] ?? 0) !== $productoId) return "ya es alias de otro producto (caso #{$o->id})";
        }
        return null;
    }

    // ═════════════════════════ 4. PANTALLA ═════════════════════════

    /**
     * @param  array{estado?:string,tipo?:string,sin_tipo?:string,q?:string,pagina?:int,por_pagina?:int} $f
     * @return array{items:array,total:int,pagina:int,paginas:int}
     */
    public static function lista(int $cid, array $f = []): array
    {
        $por = max(1, min(100, (int) ($f['por_pagina'] ?? 20)));
        $pag = max(1, (int) ($f['pagina'] ?? 1));
        $q = DB::table('bot_aprendizaje')->where('company_id', $cid);
        if (! empty($f['estado']) && in_array($f['estado'], self::ESTADOS, true)) $q->where('estado', $f['estado']);
        if (! empty($f['tipo']) && in_array($f['tipo'], self::TIPOS, true)) $q->where('tipo', $f['tipo']);
        if (! empty($f['sin_tipo']) && in_array($f['sin_tipo'], self::TIPOS, true)) $q->where('tipo', '!=', $f['sin_tipo']);
        if (! empty($f['q'])) {
            $t = '%' . str_replace(['%', '_'], ['\\%', '\\_'], mb_strtolower(trim((string) $f['q']))) . '%';
            $q->where(fn ($w) => $w->whereRaw('LOWER(texto_cliente) LIKE ?', [$t])->orWhereRaw('LOWER(CAST(sugerencia AS TEXT)) LIKE ?', [$t]));
        }
        $total = (int) (clone $q)->count();
        $rows = $q->orderByRaw("CASE estado WHEN 'pendiente' THEN 0 ELSE 1 END")->orderByDesc('veces')->orderByDesc('ultima_vez')->orderByDesc('id')
            ->offset(($pag - 1) * $por)->limit($por)->get();
        $cfg = Config::de($cid);
        return ['items' => $rows->map(fn ($r) => self::formatear($r, $cfg))->all(), 'total' => $total, 'pagina' => $pag, 'paginas' => max(1, (int) ceil($total / $por))];
    }

    public static function ver(int $cid, int $id): ?array
    {
        $r = DB::table('bot_aprendizaje')->where('company_id', $cid)->where('id', $id)->first();
        return $r ? self::formatear($r, Config::de($cid)) : null;
    }

    /** El caso para la pantalla: sin huellas ni ids de mensajes; el cliente solo con sus 3 últimos dígitos. */
    private static function formatear(object $r, array $cfg): array
    {
        $meta = json_decode((string) $r->meta, true) ?: [];
        $sug = $r->sugerencia ? json_decode((string) $r->sugerencia, true) : null;
        $dato = is_array($sug) ? ($sug['dato_faltante'] ?? null) : null;
        $out = [
            'id' => (int) $r->id, 'tipo' => $r->tipo, 'estado' => $r->estado, 'senal' => $r->senal, 'texto' => $r->texto_cliente,
            'contexto' => json_decode((string) $r->contexto, true) ?: [], 'lo_que_hizo' => json_decode((string) $r->lo_que_hizo, true) ?: [],
            'sugerencia' => $sug, 'veces' => (int) $r->veces, 'primera_vez' => $r->primera_vez, 'ultima_vez' => $r->ultima_vez, 'modelo' => $r->modelo,
            'clientes' => array_values((array) ($meta['cliente_fin'] ?? [])), 'senales' => (array) ($meta['senales'] ?? []), 'intentos' => (int) ($meta['intentos'] ?? 0),
            'rechazo' => $meta['rechazo'] ?? null, 'exportado' => (array) ($meta['exportado'] ?? []),
            'revisado_por' => $r->revisado_por, 'revisado_at' => $r->revisado_at,
            'aplicable' => is_array($sug) && in_array($sug['intencion'] ?? null, self::APLICABLES, true) && in_array($r->tipo, ['frase_intencion', 'regla_nueva'], true),
        ];
        if ($dato && isset(self::DATOS[$dato])) {
            $out['dato'] = ['clave' => $dato, 'etiqueta' => self::DATOS[$dato][0], 'seccion' => self::DATOS[$dato][1], 'cargado' => self::datoCargado($cfg, $dato)];
        }
        return $out;
    }

    private static function datoCargado(array $cfg, string $dato): bool
    {
        if (! str_contains($dato, '.')) {
            return match ($dato) {
                'preventa' => Config::faltantesDe($cfg, 'preventa') === [] , 'consolidado' => Config::faltantesDe($cfg, 'consolidado') === [],
                'remate' => Config::faltantesDe($cfg, 'remate') === [], default => false,
            };
        }
        [$sec, $k] = explode('.', $dato, 2);
        if ($dato === 'pagos.cuenta') return trim((string) ($cfg['pagos']['cuenta'] ?? '')) !== '' || trim((string) ($cfg['pagos']['cci'] ?? '')) !== '';
        $v = $cfg[$sec][$k] ?? '';
        return $v !== '' && $v !== 0 && $v !== null;
    }

    /**
     * Cambia el estado de un caso y/o edita su sugerencia. Lanza \InvalidArgumentException (mensaje en español) si algo no es válido.
     *
     * @param array{estado?:string,sugerencia?:array} $e
     */
    public static function actualizar(int $cid, int $id, array $e, ?string $usuario = null): ?array
    {
        $row = DB::table('bot_aprendizaje')->where('company_id', $cid)->where('id', $id)->first();
        if (! $row) return null;
        $sug = $row->sugerencia ? (json_decode((string) $row->sugerencia, true) ?: []) : [];
        $upd = ['updated_at' => Carbon::now()];

        if (isset($e['sugerencia']) && is_array($e['sugerencia'])) {
            $n = $e['sugerencia'];
            if (array_key_exists('intencion', $n)) {
                $i = trim((string) $n['intencion']);
                if ($i !== '' && ! in_array($i, self::INTENCIONES, true) && ! preg_match('/^nueva:[a-z][a-z0-9_]{2,30}$/', $i)) throw new \InvalidArgumentException('Esa intención no está en la lista oficial. Usa una de la lista o «nueva:nombre».');
                $sug['intencion'] = $i !== '' ? $i : null;
            }
            if (array_key_exists('frases', $n)) {
                $fr = [];
                foreach ((array) $n['frases'] as $f) {
                    $f = trim(preg_replace('/\s+/u', ' ', (string) $f));
                    if ($f === '') continue;
                    if (mb_strlen($f) > 120) throw new \InvalidArgumentException('Una frase pasa de 120 caracteres.');
                    if (! Enmascarar::limpio($f)) throw new \InvalidArgumentException("La frase «{$f}» parece llevar datos personales (números largos, correos, enlaces o nombres enmascarados). Quítalos.");
                    $fr[Texto::norm($f)] = $f;
                }
                if (count($fr) > 10) throw new \InvalidArgumentException('Máximo 10 frases por caso.');
                $sug['frases'] = array_values($fr);
            }
            if (array_key_exists('respuesta', $n)) {
                $r = trim((string) $n['respuesta']);
                if ($r === '') $sug['respuesta'] = null;
                else {
                    $cfg = Config::de($cid);
                    $viol = array_merge(Verificador::tieneMiKing($r) ? [] : ['Debe llevar «mi king».'], Enmascarar::limpio($r) ? [] : ['Lleva datos personales.'], mb_strlen($r) > 350 ? ['Pasa de 350 caracteres.'] : [],
                        Verificador::verificar($r, Verificador::permitido($cid, $cfg, (string) $row->texto_cliente, [])));
                    if ($viol) throw new \InvalidArgumentException('La respuesta no pasa el verificador: ' . implode(' ', array_slice($viol, 0, 2)));
                    $sug['respuesta'] = Verificador::unSoloVocativo($r);
                }
            }
            if (array_key_exists('dato_faltante', $n)) {
                $d = trim((string) $n['dato_faltante']);
                if ($d !== '' && ! isset(self::DATOS[$d])) throw new \InvalidArgumentException('Ese dato no está en la lista de datos del negocio.');
                $sug['dato_faltante'] = $d !== '' ? $d : null;
            }
            if (array_key_exists('alias', $n)) {
                $a = $n['alias'];
                if (is_array($a) && trim((string) ($a['alias'] ?? '')) !== '') {
                    $pid = (int) ($a['producto_id'] ?? 0);
                    $nom = null;
                    foreach (Catalogo::productos($cid) as $p) if ((int) $p->id === $pid) $nom = (string) $p->name;
                    if ($nom === null) throw new \InvalidArgumentException('El producto no existe en el catálogo de la empresa.');
                    $sug['alias'] = ['alias' => Texto::norm((string) $a['alias']), 'producto_id' => $pid, 'producto' => $nom];
                } else {
                    $sug['alias'] = null;
                }
            }
            $upd['sugerencia'] = json_encode($sug, JSON_UNESCAPED_UNICODE);
        }

        $estado = $e['estado'] ?? null;
        if ($estado !== null) {
            if (! in_array($estado, ['pendiente', 'aprobada', 'descartada'], true)) throw new \InvalidArgumentException('Estado no válido.');
            if ($estado === 'aprobada') self::puedeAprobar($cid, $row, $sug);
            $upd['estado'] = $estado;
            $upd['revisado_por'] = $estado === 'pendiente' ? null : ($usuario !== null ? mb_substr($usuario, 0, 80) : null);
            $upd['revisado_at'] = $estado === 'pendiente' ? null : Carbon::now();
        }
        DB::table('bot_aprendizaje')->where('id', $id)->where('company_id', $cid)->update($upd);
        self::olvidar($cid);
        return self::ver($cid, $id);
    }

    /** Lanza si lo que se aprueba choca: frase ya aprobada con otra intención, alias inválido, o nada que aprender. */
    private static function puedeAprobar(int $cid, object $row, array $sug): void
    {
        $tipo = (string) $row->tipo;
        if (in_array($tipo, ['frase_intencion', 'regla_nueva'], true)) {
            $i = (string) ($sug['intencion'] ?? '');
            if ($i === '') throw new \InvalidArgumentException('Elige la intención correcta antes de aprobar.');
            if (in_array($i, self::APLICABLES, true)) {
                $mias = [];
                foreach (self::frasesActivas((string) $row->texto_cliente, $sug) as $f) { $k = self::clave($f); if (self::claveAplicable($k)) $mias[$k] = $f; }
                if (! $mias) throw new \InvalidArgumentException('No hay ninguna frase que se pueda aplicar: el texto del cliente lleva datos enmascarados y no hay frases equivalentes.');
                $otras = DB::table('bot_aprendizaje')->where('company_id', $cid)->whereIn('estado', ['aprobada', 'aplicada'])->whereIn('tipo', ['frase_intencion', 'regla_nueva'])
                    ->where('id', '!=', $row->id)->get(['id', 'texto_cliente', 'sugerencia']);
                foreach ($otras as $o) {
                    $s = json_decode((string) $o->sugerencia, true) ?: [];
                    if (($s['intencion'] ?? null) === $i || ! in_array($s['intencion'] ?? '', self::APLICABLES, true)) continue;
                    foreach (self::frasesActivas((string) $o->texto_cliente, $s) as $f) {
                        if (isset($mias[self::clave($f)])) throw new \InvalidArgumentException("La frase «{$f}» ya está aprobada como «{$s['intencion']}» en el caso #{$o->id}. Descártala allí o quítala de aquí.");
                    }
                }
            }
        } elseif ($tipo === 'alias_perfume') {
            $a = $sug['alias'] ?? null;
            if (! is_array($a) || empty($a['alias']) || empty($a['producto_id'])) throw new \InvalidArgumentException('Elige el alias y el producto antes de aprobar.');
            $err = self::chequeoAlias($cid, (string) $a['alias'], (int) $a['producto_id'], (int) $row->id);
            if ($err !== null) throw new \InvalidArgumentException('Ese alias no se puede aprobar: ' . $err . '.');
        }
    }

    /** Corre el motor en simulación con la frase del caso: lo que contestaría ahora, y lo que contestaría si se aprobara la sugerencia. */
    public static function probar(int $cid, int $id): ?array
    {
        $row = DB::table('bot_aprendizaje')->where('company_id', $cid)->where('id', $id)->first();
        if (! $row) return null;
        $sug = $row->sugerencia ? (json_decode((string) $row->sugerencia, true) ?: []) : [];
        $texto = (string) $row->texto_cliente;
        if (! Enmascarar::limpio($texto)) {
            $alt = (array) ($sug['frases'] ?? []);
            if (! $alt) return ['probable' => false, 'motivo' => 'El texto del cliente lleva datos enmascarados y no hay frases equivalentes para probar.'];
            $texto = (string) $alt[0];
        }
        $resumen = function (array $r): array {
            $resp = array_map(fn ($m) => is_array($m) ? (string) ($m['texto'] ?? '') : (string) $m, $r['respuestas'] ?? []);
            return ['intencion' => $r['intencion'] ?? null, 'regla' => $r['regla'] ?? null, 'plantilla' => $r['plantilla'] ?? null, 'derivar' => ! empty($r['derivar']), 'respuestas' => $resp,
                'pasos' => array_values(array_map(fn ($p) => is_array($p) ? ($p['paso'] ?? '') : (string) $p, $r['pasos'] ?? []))];
        };
        $ahora = $resumen(Motor::responder($cid, '51900000000', $texto, ['simular' => true]));
        $out = ['probable' => true, 'texto' => $texto, 'ahora' => $ahora, 'con_sugerencia' => null];
        $i = (string) ($sug['intencion'] ?? '');
        if (in_array($i, self::APLICABLES, true)) {
            $out['con_sugerencia'] = ['intencion_aprendida' => $i] + $resumen(Motor::responder($cid, '51900000000', $texto, ['simular' => true, 'aprendido' => [self::clave($texto) => $i]]));
        }
        return $out;
    }

    /** KPIs de la barra de resumen. */
    public static function resumen(int $cid): array
    {
        $s = self::estadisticas($cid);
        $cuenta = fn (string $e) => (int) DB::table('bot_aprendizaje')->where('company_id', $cid)->where('estado', $e)->count();
        $out = [
            'interruptor' => self::encendido($cid), 'clave' => AprendizajeGemini::disponible(),
            'turnos_analizados' => (int) ($s['total']['turnos'] ?? 0), 'casos_nuevos_total' => (int) ($s['total']['casos'] ?? 0),
            'pendientes' => $cuenta('pendiente'), 'aprobadas' => $cuenta('aprobada') + $cuenta('aplicada'), 'descartadas' => $cuenta('descartada'),
            'sin_respuesta' => (int) DB::table('bot_aprendizaje')->where('company_id', $cid)->where('tipo', 'sin_respuesta')->where('estado', 'pendiente')->sum('veces'),
            'no_entendidos_7d' => self::noEntendidos($cid),
            'gemini' => ['llamadas_hoy' => self::contadorDia($cid)['llamadas'], 'tope_dia' => self::MAX_LLAMADAS_DIA, 'tokens_hoy' => self::contadorDia($cid)['tokens'], 'modelos' => AprendizajeGemini::modelos()],
            'ultima' => $s['ultima'] ?? null,
        ];
        return $out;
    }

    /** Turnos de los últimos 7 días que el bot no entendió (reconducción o derivación por falta de respuesta) sobre los que contestó. */
    private static function noEntendidos(int $cid): array
    {
        if (! Traza::disponible()) return ['n' => 0, 'de' => 0, 'pct' => null];
        $desde = Carbon::now()->subDays(7)->format('Y-m-d H:i:s');
        $de = (int) DB::table('wa_trazas')->where('company_id', $cid)->where('created_at', '>=', $desde)->where('paso', 'bot.verificador')->count();
        $n = (int) DB::table(DB::raw("(SELECT DISTINCT numero, COALESCE(wa_id, CAST(created_at AS TEXT)) AS k FROM wa_trazas WHERE company_id = " . (int) $cid
            . " AND created_at >= '{$desde}' AND (paso = 'bot.reconduce' OR (paso = 'bot.deriva' AND (resumen LIKE 'falta en la configuraci%' OR resumen LIKE 'intención sin respuesta%' OR resumen LIKE 'error:%')))) x"))->count();
        return ['n' => $n, 'de' => $de, 'pct' => $de > 0 ? round(100 * $n / $de, 1) : null];
    }

    // ═════════════════════════ 5. EXPORTAR PARA REENTRENAR ═════════════════════════

    /**
     * Lo aprobado, listo para el reentrenamiento (que sigue siendo un paso manual).
     *   entrenamiento — JSONL como bot-embed/data/entrenamiento.jsonl: {"texto","intencion","grupo"}. Solo frases ya enmascaradas.
     *   casos         — {"version":1,"casos":[…]} con el formato de tests/manual/bot_king_casos.json (ids C2xx).
     * Por omisión solo lo no exportado todavía en ese formato; `$todas` repite todo. `$marcar` pasa lo exportado a «aplicada».
     *
     * @return array{contenido:string,archivo:string,mime:string,n:int,casos:int[]}
     */
    public static function exportar(int $cid, string $formato, bool $marcar = true, bool $todas = false): array
    {
        $formato = $formato === 'casos' ? 'casos' : 'entrenamiento';
        $rows = DB::table('bot_aprendizaje')->where('company_id', $cid)->whereIn('estado', ['aprobada', 'aplicada'])
            ->whereIn('tipo', ['frase_intencion', 'regla_nueva', 'respuesta_mala'])->orderBy('id')->get();
        $lineas = [];
        $casos = [];
        $usadas = [];
        $vistas = [];
        $dia = Carbon::now('America/Lima');
        foreach ($rows as $r) {
            $meta = json_decode((string) $r->meta, true) ?: [];
            if (! $todas && isset(($meta['exportado'] ?? [])[$formato])) continue;
            $sug = json_decode((string) $r->sugerencia, true) ?: [];
            $i = (string) ($sug['intencion'] ?? '');
            if (! in_array($i, self::INTENCIONES, true)) continue;            // «nueva:…» y sin intención no se exportan
            if ($formato === 'entrenamiento') {
                if ($r->tipo === 'respuesta_mala') continue;
                $clase = $i === 'silencio' ? 'charla' : $i;                   // el e5 no tiene la clase «silencio»: es charla
                $n = 0;
                foreach (self::frasesActivas((string) $r->texto_cliente, $sug) as $f) {
                    $k = self::clave($f);
                    if ($k === '' || isset($vistas[$k])) continue;
                    $vistas[$k] = true;
                    $lineas[] = json_encode(['texto' => $f, 'intencion' => $clase, 'grupo' => "{$clase}:apr{$r->id}"], JSON_UNESCAPED_UNICODE);
                    $n++;
                }
                if ($n) $usadas[] = (int) $r->id;
            } else {
                if (! Enmascarar::limpio((string) $r->texto_cliente)) continue;     // un caso de prueba no puede llevar etiquetas de enmascarado
                $directo = in_array($i, ['asesor', 'saldo_reclamo', 'incidencia_envio', 'devolucion'], true);
                $esperado = ['intencion' => $i, 'derivar' => $directo];
                if ($i !== 'silencio') $esperado['contiene'] = ['mi king'];
                $casos[] = [
                    'id' => 'C' . (200 + (int) $r->id),
                    'fuente' => $dia->format('d-m') . " aprendizaje #{$r->id} ({$r->senal}): «" . mb_substr((string) $r->texto_cliente, 0, 60) . '»',
                    'preset' => 'completa', 'mensajes' => [['texto' => (string) $r->texto_cliente, 'tipo' => 'texto']], 'esperado' => $esperado,
                ];
                $usadas[] = (int) $r->id;
            }
        }
        if ($marcar && $usadas) {
            foreach ($usadas as $id) {
                $r = $rows->firstWhere('id', $id);
                $meta = json_decode((string) $r->meta, true) ?: [];
                $meta['exportado'][$formato] = $dia->toDateString();
                DB::table('bot_aprendizaje')->where('id', $id)->where('company_id', $cid)->update(['estado' => 'aplicada', 'meta' => json_encode($meta, JSON_UNESCAPED_UNICODE), 'updated_at' => Carbon::now()]);
            }
            self::olvidar($cid);
        }
        $archivo = $formato === 'casos' ? 'casos-aprendizaje-' . $dia->format('Ymd') . '.json' : 'entrenamiento-aprendizaje-' . $dia->format('Ymd') . '.jsonl';
        $contenido = $formato === 'casos'
            ? json_encode(['version' => 1, 'casos' => $casos], JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n"
            : ($lineas ? implode("\n", $lineas) . "\n" : '');
        return ['contenido' => $contenido, 'archivo' => $archivo, 'mime' => $formato === 'casos' ? 'application/json' : 'application/x-ndjson', 'n' => $formato === 'casos' ? count($casos) : count($lineas), 'casos' => $usadas];
    }

    // ═════════════════════════ utilitarios ═════════════════════════

    /** Clave de un cliente: el celular sin el 51 (con y sin país es el mismo cliente); un LID, entero. */
    private static function claveCliente(string $n): string
    {
        $d = preg_replace('/\D/', '', $n);
        return strlen($d) === 11 && str_starts_with($d, '51') ? substr($d, 2) : $d;
    }

    /** El titular que valida y el equipo no son clientes: no se analizan. */
    private static function esEquipo(int $cid, string $numero): bool
    {
        try {
            if (class_exists(V2::class) && V2::esEquipo($cid, $numero)) return true;
            $dest = preg_replace('/\D/', '', (string) WhatsApp::destino($cid));
            $n = preg_replace('/\D/', '', $numero);
            return $dest !== '' && $n !== '' && $dest === $n;
        } catch (\Throwable $e) {
            return false;
        }
    }

    private static function vacio(string $t): bool
    {
        $t = trim($t);
        return $t === '' || (bool) preg_match('/^\[(audio|imagen|image|video|sticker|documento|ubicaci[oó]n)[^\]]*\]$/iu', $t);
    }

    /** Un LID es un identificador largo que no es un celular peruano (51 + 9 dígitos) ni un celular de 9. */
    private static function esLid(string $numero): bool
    {
        $d = preg_replace('/\D/', '', $numero);
        return strlen($d) >= 12 && ! (strlen($d) === 11 && str_starts_with($d, '51'));
    }

    private static function sinDigitos(string $t): string
    {
        return mb_substr(preg_replace('/\d{4,}/', '[NUM]', $t), 0, 160);
    }
}
