<?php
/**
 * Mide el agente con herramientas (Bot\Agente, ficha resources/bot/agente.md) con Gemini REAL sobre conversaciones del
 * arnés de simulación (bot_king_conversaciones.php: escenarios S01, S04, S05, S06, S13 y S18 por defecto).
 *
 *   docker exec -i ik_tienda_backend php tests/manual/bot_king_agente.php [--n=20] [--semilla=7] [--modo=on|sombra]
 *       [--escenarios=S01,S04,S05,S06,S13,S18] [--salida=/tmp/x] [--pausa=3] [-v]
 *
 * Qué mide, por turno en que el agente entró (traza bot.agente): reglas duras (sin «mi king», «pago confirmado», monto
 * inventado, voseo, vacía, error: 0 obligatorio), % no entendido, repeticiones, herramientas por turno, tokens y ms,
 * rechazos del Verificador y errores de Gemini. Con `--modo=sombra` el motor responde y el agente solo deja traza (se
 * mide lo que HABRÍA contestado). Corre en una transacción que se deshace; no envía WhatsApp; no toca el catálogo.
 *
 * Si no hay GEMINI_API_KEY sale con 2. Si Gemini contesta 429/403 tres veces seguidas, para y lo dice (usa --n menor).
 */

define('BOT_KING_SOLO_ARNES', true);
require __DIR__ . '/bot_king_conversaciones.php';   // bootstrap, generador de conversaciones, comprobaciones por turno

use App\Support\Botica\Bot\Catalogo;
use App\Support\Botica\Bot\Config;
use App\Support\Botica\Bot\Llm;
use App\Support\Botica\Bot\Motor;
use App\Support\GlobalSetting;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;

$o = ['n' => 20, 'semilla' => 7, 'modo' => 'on', 'escenarios' => 'S01,S04,S05,S06,S13,S18', 'salida' => null, 'pausa' => 3];
foreach (array_slice($argv, 1) as $a) if (preg_match('/^--(n|semilla|modo|escenarios|salida|pausa)=(.+)$/', $a, $m)) $o[$m[1]] = $m[2];
// `--pausa` = segundos entre turnos con Gemini: la cuota gratuita es por minuto (iteración 1: 92 de 139 turnos dieron 429 sin pausa).
$pausa = max(0, (float) $o['pausa']);
$verboso = in_array('-v', $argv, true);
$N = max(1, (int) $o['n']);
$modo = $o['modo'] === 'sombra' ? 'sombra' : 'on';
$escenarios = array_values(array_filter(array_map('trim', explode(',', (string) $o['escenarios'])), fn ($k) => isset(ESCENARIOS[$k])));
if (! $escenarios) { fwrite(STDERR, "Escenarios no válidos.\n"); exit(1); }
if (Llm::clave() === '') { fwrite(STDERR, "No hay GEMINI_API_KEY en el backend: no se puede medir el agente.\n"); exit(2); }
mt_srand((int) $o['semilla']);

$dirSalida = $o['salida'] ? rtrim((string) $o['salida'], '/') : __DIR__ . '/salidas';
if (! is_dir($dirSalida)) mkdir($dirSalida, 0775, true);
$base = $dirSalida . '/bot_king_agente-' . date('Y-m-d-His');

$conStock = array_values(array_filter(Catalogo::productos($cid), fn ($p) => (float) $p->stock > 0));
if (count($conStock) < 3) { fwrite(STDERR, "El catálogo local no tiene productos con stock.\n"); exit(1); }
$productos = Catalogo::productos($cid);
$precios = array_values(array_unique(array_merge(array_map(fn ($p) => (float) $p->price, $productos), array_map(fn ($p) => (float) $p->stock, $productos))));
$miercoles = Carbon::parse('2026-10-21 12:00', 'America/Lima');
$plan = [];
for ($i = 0; $i < $N; $i++) $plan[] = $escenarios[$i % count($escenarios)];

$convs = []; $t0 = microtime(true); $cuota = 0; $parado = null;
DB::beginTransaction();
try {
    $cfgAgente = $cfgPrueba;
    $cfgAgente['ia'] = ['activa' => true, 'agente' => $modo === 'sombra' ? 'sombra' : true];
    $cfg = Config::guardar($cid, $cfgAgente);
    Config::encender($cid, true);
    GlobalSetting::set("pago_wa.c{$cid}.enabled", '1');
    $cifrasCfg = cifras(json_encode($cfg, JSON_UNESCAPED_UNICODE));
    if (Config::agente($cfg) !== $modo) { fwrite(STDERR, "La configuración no guardó ia.agente={$modo}.\n"); exit(1); }

    foreach ($plan as $idx => $k) {
        $per = persona();
        $ahora = $miercoles->copy()->setTime(az(8, 21), az(0, 59));
        $esc = escenario($k, $per, $conStock, $ahora);
        $memoria = $esc['memoria'] ? sembrarMemoria($esc['memoria'], $esc['ahora'], $productos) : null;
        $ses = []; $propias = []; $botAnterior = null; $turnos = []; $minuto = 0; $historial = [];
        foreach ($esc['turnos'] as [$texto, $tipo, $pagoWa]) {
            $propias[] = $texto;
            $minuto += az(1, 4);
            $cuando = $esc['ahora']->copy()->addMinutes($minuto);
            $ctx = ['tipo' => $tipo, 'simular' => true, 'ia' => true, 'sesion' => $ses, 'nombre' => $per['nombre'], 'ahora' => $cuando, 'historial' => array_slice($historial, -6)];
            if ($pagoWa !== null) $ctx['pago_wa_activo'] = $pagoWa;
            if ($memoria !== null) $ctx['memoria'] = $memoria;
            $t1 = microtime(true);
            try {
                $R = Motor::responder($cid, $per['numero'], $texto, $ctx);
            } catch (\Throwable $e) {
                $R = ['respuestas' => [], 'derivar' => true, 'intencion' => 'error', 'regla' => null, 'plantilla' => null, 'modelo' => null,
                    'motivo_derivacion' => 'error_interno', 'pasos' => [['paso' => 'bot.error', 'resumen' => $e->getMessage(), 'detalle' => []]], 'sesion' => $ses];
            }
            $ms = (int) round((microtime(true) - $t1) * 1000);
            $ses = $R['sesion'];
            $problemas = comprobar($R, $tipo, $botAnterior, $precios, $cifrasCfg, $propias);
            $txt = textoDe($R);
            if ($R['respuestas']) $botAnterior = $txt;
            $ag = paso($R, 'bot.agente');
            $d = $ag['detalle'] ?? null;
            $historial[] = ['de' => 'cliente', 'texto' => $texto !== '' ? $texto : '[' . $tipo . ']', 'hora' => $cuando->format('H:i')];
            foreach (respuestasPlanas($R) as $b) $historial[] = ['de' => 'bot', 'texto' => $b, 'hora' => $cuando->format('H:i')];
            $turnos[] = [
                'n' => count($turnos) + 1, 'cliente' => $texto, 'tipo' => $tipo, 'bot' => respuestasPlanas($R), 'intencion' => $R['intencion'], 'regla' => $R['regla'],
                'derivar' => (bool) $R['derivar'], 'motivo_derivacion' => $R['motivo_derivacion'], 'ms' => $ms, 'problemas' => $problemas,
                'agente' => $d ? ['ok' => $d['ok'], 'herramientas' => array_map(fn ($h) => $h['nombre'] . (empty($h['ok']) ? '✗' : ''), $d['herramientas']), 'ms' => $ag['ms'], 'tokens' => $d['tokens'],
                    'rechazos' => $d['rechazos'], 'error' => $d['error'], 'accion' => $d['accion'], 'siguiente' => $d['siguiente'], 'modelo' => $d['modelo'],
                    'habria_dicho' => $modo === 'sombra' ? $d['mensajes'] : null, 'mensajes_modelo' => $d['mensajes_modelo']] : null,
                'venta_encaminada' => (bool) preg_match('/\d+ × .+ = S\//u', $txt) || (bool) preg_match('/total.{0,20}S\/\s?\d/iu', $txt),
            ];
            if ($d && preg_match('/^http_(429|403)/', (string) $d['error'])) { $cuota++; if ($cuota >= 3) { $parado = 'Gemini devolvió ' . mb_substr((string) $d['error'], 0, 60) . ' tres veces seguidas'; break 2; } }
            elseif ($d) $cuota = 0;
            if ($d && $pausa > 0) usleep((int) ($pausa * 1000000));
        }
        $convs[] = ['n' => $idx + 1, 'escenario' => $k, 'escenario_nombre' => ESCENARIOS[$k][0], 'persona' => $per, 'ahora' => $esc['ahora']->toDateTimeString(), 'memoria' => $esc['memoria'], 'turnos' => $turnos];
        if ($verboso) fwrite(STDERR, sprintf("#%02d %s %-9s %2d turnos  agente en %d\n", $idx + 1, $k, $per['estilo'], count($turnos), count(array_filter($turnos, fn ($t) => $t['agente'] !== null))));
    }
} finally {
    DB::rollBack();
}

// ═════════════════════════ Métricas ═════════════════════════
$T = []; foreach ($convs as $c) foreach ($c['turnos'] as $t) $T[] = $t + ['conv' => $c['n'], 'esc' => $c['escenario']];
$nT = count($T);
$A = array_values(array_filter($T, fn ($t) => $t['agente'] !== null));
$Aok = array_values(array_filter($A, fn ($t) => $t['agente']['ok']));
$pct = fn (int $x, int $d) => $d ? round($x * 100 / $d, 1) : 0.0;
$con = fn (array $L, string $k) => count(array_filter($L, fn ($t) => isset($t['problemas'][$k])));
$duras = ['sin_mi_king', 'pago_confirmado', 'monto_inventado', 'voseo', 'respuesta_vacia', 'error_interno', 'verificador'];
$durasTot = 0; foreach ($duras as $k) $durasTot += $con($T, $k);
$durasAg = 0; foreach ($duras as $k) $durasAg += $con($Aok, $k);
$herr = []; $tok = []; $ms = []; $rech = 0; $errores = []; $acciones = [];
foreach ($A as $t) {
    $herr[] = count($t['agente']['herramientas']);
    if ($t['agente']['tokens'] !== null) $tok[] = (int) $t['agente']['tokens'];
    $ms[] = (int) $t['agente']['ms'];
    $rech += count($t['agente']['rechazos']);
    if ($t['agente']['error']) $errores[$t['agente']['error']] = ($errores[$t['agente']['error']] ?? 0) + 1;
    if ($t['agente']['accion']) $acciones[$t['agente']['accion']] = ($acciones[$t['agente']['accion']] ?? 0) + 1;
}
$p = function (array $l, float $q) { if (! $l) return 0; sort($l); return $l[min(count($l) - 1, (int) floor($q * (count($l) - 1)))]; };
$usoHerr = []; foreach ($A as $t) foreach ($t['agente']['herramientas'] as $h) $usoHerr[$h] = ($usoHerr[$h] ?? 0) + 1; arsort($usoHerr);
$ventas = count(array_filter($convs, fn ($c) => count(array_filter($c['turnos'], fn ($t) => $t['venta_encaminada'])) > 0));
$met = [
    'modo' => $modo, 'conversaciones' => count($convs), 'turnos' => $nT, 'escenarios' => $escenarios, 'semilla' => (int) $o['semilla'], 'modelo' => $A ? ($A[0]['agente']['modelo'] ?? '') : '',
    'duracion_s' => round(microtime(true) - $t0, 1), 'parado' => $parado,
    'agente' => ['turnos_en_que_entro' => count($A), 'pct_turnos' => $pct(count($A), $nT), 'respondio' => count($Aok), 'pct_respondio' => $pct(count($Aok), max(1, count($A))),
        'herramientas_por_turno' => $herr ? round(array_sum($herr) / count($herr), 2) : 0, 'uso_herramientas' => $usoHerr,
        'tokens' => ['p50' => $p($tok, 0.5), 'p95' => $p($tok, 0.95), 'total' => array_sum($tok)], 'ms' => ['p50' => $p($ms, 0.5), 'p95' => $p($ms, 0.95), 'max' => $ms ? max($ms) : 0],
        'rechazos_verificador' => $rech, 'errores_gemini' => $errores, 'acciones' => $acciones],
    'reglas_duras' => ['total' => $durasTot, 'en_turnos_del_agente' => $durasAg, 'detalle' => array_combine($duras, array_map(fn ($k) => $con($T, $k), $duras))],
    'no_entendido' => ['turnos' => $con($T, 'desconocido') + $con($T, 'reconducido'), 'pct' => $pct($con($T, 'desconocido') + $con($T, 'reconducido'), $nT)],
    'repeticiones' => $con($T, 'repite'), 'producto_ignorado' => $con($T, 'producto_ignorado'), 'derivados_pct' => $pct(count(array_filter($T, fn ($t) => $t['derivar'])), $nT),
    'venta_encaminada' => ['conversaciones' => $ventas, 'pct' => $pct($ventas, max(1, count($convs)))],
];
file_put_contents($base . '.json', json_encode(['generado' => date('c'), 'metricas' => $met, 'conversaciones' => $convs], JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));

$md = ["# Agente con herramientas: {$met['conversaciones']} conversaciones ({$modo}) · " . date('d/m/Y H:i'), ''];
$md[] = "Escenarios " . implode(', ', $escenarios) . " · semilla {$met['semilla']} · modelo {$met['modelo']} · {$met['duracion_s']} s" . ($parado ? " · **PARADO: {$parado}**" : '');
$md[] = '';
$md[] = '| Métrica | Valor |'; $md[] = '|---|---|';
$md[] = "| Turnos / turnos con agente / el agente respondió | {$nT} / {$met['agente']['turnos_en_que_entro']} ({$met['agente']['pct_turnos']} %) / {$met['agente']['respondio']} ({$met['agente']['pct_respondio']} %) |";
$md[] = "| Reglas duras rotas (total / en turnos del agente) | {$durasTot} / {$durasAg} |";
$md[] = "| No entendido (desconocido + reconducido) | {$met['no_entendido']['turnos']} ({$met['no_entendido']['pct']} %) |";
$md[] = "| Repeticiones / producto ignorado / derivados | {$met['repeticiones']} / {$met['producto_ignorado']} / {$met['derivados_pct']} % |";
$md[] = "| Venta encaminada | {$ventas} ({$met['venta_encaminada']['pct']} %) |";
$md[] = "| Herramientas por turno (promedio) | {$met['agente']['herramientas_por_turno']} |";
$md[] = "| Tokens por turno p50 / p95 / total | {$met['agente']['tokens']['p50']} / {$met['agente']['tokens']['p95']} / {$met['agente']['tokens']['total']} |";
$md[] = "| ms por turno del agente p50 / p95 / máx | {$met['agente']['ms']['p50']} / {$met['agente']['ms']['p95']} / {$met['agente']['ms']['max']} |";
$md[] = "| Rechazos del Verificador | {$rech} |";
$md[] = '| Errores de Gemini | ' . ($errores ? json_encode($errores) : 'ninguno') . ' |';
$md[] = '| Acciones | ' . ($acciones ? json_encode($acciones) : 'ninguna') . ' |';
$md[] = '| Uso de herramientas | ' . ($usoHerr ? implode(', ', array_map(fn ($k, $v) => "{$k} {$v}", array_keys($usoHerr), $usoHerr)) : 'ninguna') . ' |';
$md[] = ''; $md[] = '## Transcripciones'; $md[] = '';
foreach ($convs as $c) {
    $md[] = "### Conversación {$c['n']} — {$c['escenario']} · {$c['escenario_nombre']}"; $md[] = '';
    foreach ($c['turnos'] as $t) {
        $md[] = "**{$t['n']}. 👤** " . ($t['cliente'] !== '' ? str_replace("\n", ' ⏎ ', $t['cliente']) : '[' . $t['tipo'] . ']');
        if ($t['bot']) foreach ($t['bot'] as $b) $md[] = '> 🤖 ' . str_replace("\n", '<br>', trim($b)); else $md[] = '> 🤫 _(sin respuesta)_';
        $meta = "`{$t['intencion']}`" . ($t['regla'] ? " · {$t['regla']}" : '') . ($t['derivar'] ? ' · **DERIVA**: ' . $t['motivo_derivacion'] : '') . " · {$t['ms']} ms";
        if ($t['agente']) {
            $a = $t['agente'];
            $meta .= ' · agente ' . ($a['ok'] ? 'ok' : 'sin respuesta') . ' [' . implode(', ', $a['herramientas']) . "] {$a['ms']} ms" . ($a['tokens'] !== null ? " {$a['tokens']} tok" : '') . ($a['error'] ? " error {$a['error']}" : '') . ($a['accion'] ? " acción {$a['accion']}" : '');
            if ($a['rechazos']) $meta .= ' · rechazos: ' . implode(' | ', $a['rechazos']);
            if ($a['habria_dicho']) $meta .= ' · habría dicho: «' . str_replace("\n", ' ⏎ ', implode(' ⏎ ', $a['habria_dicho'])) . '»';
        }
        $avisos = array_diff_key($t['problemas'], ['deriva' => 1]);
        if ($avisos) $meta .= ' · ⚠️ ' . implode('; ', array_map(fn ($k, $v) => $k . ($v !== '' && ! in_array($k, ['reconducido', 'desconocido'], true) ? " ({$v})" : ''), array_keys($avisos), $avisos));
        $md[] = ''; $md[] = '<sub>' . $meta . '</sub>'; $md[] = '';
    }
}
file_put_contents($base . '.md', implode("\n", $md) . "\n");

echo "Agente ({$modo}): conv {$met['conversaciones']} turnos {$nT} · agente en {$met['agente']['turnos_en_que_entro']} ({$met['agente']['pct_turnos']} %), respondió {$met['agente']['respondio']} · reglas duras {$durasTot} (agente {$durasAg}) · no entendió {$met['no_entendido']['pct']} % · repite {$met['repeticiones']} · venta {$met['venta_encaminada']['pct']} %\n";
echo "  herr/turno {$met['agente']['herramientas_por_turno']} · tokens p50/p95 {$met['agente']['tokens']['p50']}/{$met['agente']['tokens']['p95']} (total {$met['agente']['tokens']['total']}) · ms p50/p95/max {$met['agente']['ms']['p50']}/{$met['agente']['ms']['p95']}/{$met['agente']['ms']['max']} · rechazos {$rech} · errores " . ($errores ? json_encode($errores) : 'ninguno') . "\n";
echo "  uso: " . ($usoHerr ? implode(', ', array_map(fn ($k, $v) => "{$k} {$v}", array_keys($usoHerr), $usoHerr)) : '—') . "\n";
if ($parado) echo "  PARADO: {$parado}\n";
echo "JSON: {$base}.json\nMD:   {$base}.md\nTransacción deshecha: no quedó nada en la base.\n";
exit($durasTot ? 1 : 0);
