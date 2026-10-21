<?php
/**
 * Prueba de las variaciones de redacción del bot (Bot\Variantes, 21-10). WhatsApp cerró la sesión del número y una señal
 * de envío automático es mandar el MISMO texto a muchos números seguidos: cada texto fijo tiene 4 redacciones.
 *
 *   docker exec -i ik_tienda_backend php tests/manual/bot_king_variantes.php [--sin-evaluador]
 *
 * Comprueba, sobre TODO el catálogo (Variantes::CATALOGO) y los pasos del guion:
 *   1. que cada ítem tenga exactamente 4 redacciones distintas (la 0 es la original);
 *   2. las reglas duras de cada redacción con el Verificador (ni «pago confirmado» ni parientes, sin voseo, sin cifras
 *      nuevas), «mi king» donde la original lo lleva, solo los emojis de la casa, 1–3 líneas, los mismos {marcadores}
 *      y las mismas cifras que la original, y las frases que dan el siguiente paso;
 *   3. que en `simular` salga la 0 por defecto y que `ctx['variantes']` pida otra (índice, por clave o 'azar');
 *   4. que dos clientes con semilla distinta reciban redacciones distintas en una ráfaga de 20 saludos y que el MISMO
 *      cliente nunca reciba la misma redacción dos veces seguidas (motor, acuses de PagoWhatsApp y guion);
 *   5. el guion: hasta 3 variantes por paso (validadas como el texto principal), `probar` con `variante`, y que el
 *      Verificador acepte las cifras de cualquier variante;
 *   6. que los 141 casos del evaluador sigan dando la misma intención / derivación con la redacción 1, 2 y 3
 *      (`bot_king_evaluar.php --variante=N`).
 *
 * El motor corre en `simular` dentro de una transacción que se deshace. No envía nada por WhatsApp.
 */

use App\Http\Controllers\Api\WhatsAppGuionesController;
use App\Support\Botica\Bot\Config;
use App\Support\Botica\Bot\Guion;
use App\Support\Botica\Bot\Motor;
use App\Support\Botica\Bot\Pausa;
use App\Support\Botica\Bot\Variantes;
use App\Support\Botica\Bot\Verificador;
use App\Support\Botica\PagoWhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

Variantes::fijar(null);
$cid = 2;
$ok = 0; $mal = 0;
$chk = function (string $que, bool $cond, string $extra = '') use (&$ok, &$mal) {
    $cond ? $ok++ : $mal++;
    echo sprintf("%-4s %s%s\n", $cond ? 'ok' : 'FAIL', $que, ($cond || $extra === '') ? '' : "  → {$extra}");
};
$falla = function (callable $f): ?string { try { $f(); return null; } catch (\InvalidArgumentException $e) { return $e->getMessage(); } };
$textoDe = function (array $R): string {
    $o = [];
    foreach ($R['respuestas'] as $r) $o[] = is_array($r) ? ($r['texto'] ?? '') : $r;
    return implode("\n", $o);
};
$mapa = [];
foreach (Variantes::EJEMPLOS as $k => $v) $mapa['{' . $k . '}'] = $v;
$llena = fn (string $t) => strtr($t, $mapa);
$emojisDe = function (string $t): array {
    preg_match_all('/[\x{1F000}-\x{1FFFF}\x{2600}-\x{27BF}\x{2B00}-\x{2BFF}\x{2190}-\x{21FF}\x{2300}-\x{23FF}]/u', $t, $m);
    return array_values(array_unique($m[0]));
};

// ═════════════ 0. El evaluador con las redacciones 1, 2 y 3 (antes de abrir la transacción: toca los mismos productos) ═════════════
$evaluador = [];
if (! in_array('--sin-evaluador', $argv, true)) {
    foreach ([1, 2, 3] as $v) {
        $salida = (string) shell_exec(escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__DIR__ . '/bot_king_evaluar.php') . " --variante={$v} 2>&1");
        $evaluador[$v] = [str_contains($salida, 'Casos: 141/141'), str_contains($salida, 'Reglas globales: todas cumplidas.')];
    }
}

// ═════════════ 1. El catálogo: 4 redacciones por ítem y las reglas duras de cada una ═════════════
echo "── catálogo: " . count(Variantes::CATALOGO) . " ítems ──\n";
$perm = Verificador::permitido($cid, [], '', array_values(Variantes::EJEMPLOS));
$voseo = '/\b(vos|tenés|querés|podés|sos|sabés|necesitás|decime|fijate|mirá|decí|mandá|pasá|escribí|avisá|andá|venís|sentís|mandame|pasame|avisame|escribime|dame vos)\b/iu';
$needles = [
    'pagowa.creada_sin_productos' => ['qué perfume', 'cuántas unidades', 'asesor'],
    'pagowa.resumen' => ['resumen', 'web', 'cap'],
    'pagowa.sin_orden_probable' => ['captura', 'asesor'],
    'pagowa.sin_orden' => ['asesor'],
    'pagowa.unida' => ['orden', 'validando'],
    'pagowa.duplicada' => ['captura', 'orden'],
    'asesor.pregunta' => ['*sí*', 'asesor', 'sigo contigo'],
    'asesor.es_bot' => ['asistente', 'Imports King', 'precios, pedidos y pagos'],
    'guion.pide_mas' => ['*más*'],
    'guion.cierre' => ['catálogo', 'perfume'],
    'orden.pide_codigo' => ['OV01'], 'voucher.pide_codigo' => ['OV01', 'orden'],
    'voucher.pide_captura' => ['captura'],
    'voucher.recibido' => ['asesor', 'pago'],
    'preventa.regla' => ['pierde', 'todo de una vez'],
    'consolidado.dni_necesito' => ['1 DNI', 'ambos lados', 'aduana'],
    'consolidado.dni_ok' => ['DNI', 'ambos lados'],
    'paso.cantidad' => ['unidades', 'número'], 'paso.ultimo' => ['unidades'], 'producto.cuantas' => ['cuánt'],
    'menu.hola' => ['fragancias que hablan por ti'], 'menu.vuelve' => ['fragancias que hablan por ti'],
    'producto.web' => ['web', 'registrado'], 'varios.web' => ['web', 'cap'], 'producto.web_sin_cantidad_a' => ['web', 'registrad'],
    'paso.web' => ['web', 'cap'], 'envio.shalom' => ['Shalom', 'asesor'], 'envio.recojo' => ['recog'],
    'envio.sin_pago' => ['pago', 'asesor'], 'pago.va_a_pagar' => ['cap', 'asesor'],
    'producto.orden_registrada' => ['orden', 'asesor'], 'producto.pagar_cap' => ['cap', 'asesor'],
    'campana.cerrada_a' => ['abra'], 'campana.sigue_cerrada' => ['abra'],
    'asesor.saldo' => ['asesor'], 'asesor.devolucion' => ['asesor'], 'asesor.incidencia' => ['asesor'],
    'pausa.aviso' => ['envíos', 'pedidos'],
];
$malas = [];
foreach (Variantes::CATALOGO as $clave => $ops) {
    $mal0 = count($malas);
    if (count($ops) !== Variantes::TOTAL || count(array_unique(array_map(fn ($t) => mb_strtolower(trim($t)), $ops))) !== Variantes::TOTAL) { $malas[] = "{$clave}: no tiene 4 redacciones distintas"; continue; }
    $v0 = $llena($ops[0]);
    $ph0 = []; preg_match_all('/\{(\w+)\}/', $ops[0], $m0); $ph0 = array_unique($m0[1]); sort($ph0);
    $king0 = preg_match_all('/mi king/iu', $v0);
    $digs0 = []; preg_match_all('/\d+/', $v0, $d0); $digs0 = $d0[0]; sort($digs0);
    foreach ($ops as $i => $raw) {
        $t = $llena($raw);
        $et = "{$clave}[{$i}]";
        if (preg_match('/\{\w+\}/', $t)) $malas[] = "{$et}: marcador sin valor de muestra";
        preg_match_all('/\{(\w+)\}/', $raw, $m); $ph = array_unique($m[1]); sort($ph);
        if ($ph !== $ph0) $malas[] = "{$et}: sus {marcadores} no son los de la original";
        $v = Verificador::verificar($t, $perm);
        if ($v) $malas[] = "{$et}: Verificador → " . implode('; ', $v);
        if (preg_match($voseo, $t)) $malas[] = "{$et}: voseo";
        if (preg_match('/pag(o|os)\b.{0,25}confirmad/iu', $t)) $malas[] = "{$et}: parece «pago confirmado»";
        $k = preg_match_all('/mi king/iu', $t);
        if ($k > 1) $malas[] = "{$et}: más de un «mi king»";
        if ($king0 >= 1 && $k < 1) $malas[] = "{$et}: la original lleva «mi king» y esta no";
        preg_match_all('/\d+/', $t, $d); $dg = $d[0]; sort($dg);
        if ($dg !== $digs0) $malas[] = "{$et}: cifras distintas a la original (" . implode(',', $dg) . ' vs ' . implode(',', $digs0) . ')';
        if (preg_match('/https?:|www\./i', $raw)) $malas[] = "{$et}: lleva una URL escrita a mano";
        if ($i > 0) {
            $raros = array_diff($emojisDe($t), Variantes::EMOJIS);
            if ($raros) $malas[] = "{$et}: emojis fuera de la lista (" . implode('', $raros) . ')';
        }
        if (count(array_filter(explode("\n", $t))) > 3 || mb_strlen($t) > 330) $malas[] = "{$et}: pasa de 1–3 líneas cortas";
        foreach ($needles[$clave] ?? [] as $n) if (mb_stripos($t, $n) === false) $malas[] = "{$et}: le falta «{$n}» (el siguiente paso de la original)";
        if (trim($t) !== $t || preg_match('/\s{2,}/u', $t)) $malas[] = "{$et}: espacios de más";
    }
    if (count($malas) === $mal0 && $ops[1] === $ops[0]) $malas[] = "{$clave}: la 1 repite la 0";
}
$chk('cada ítem tiene exactamente 4 redacciones distintas y cumple las reglas duras (' . count(Variantes::CATALOGO) . ' ítems × 4)', ! $malas, implode("\n      ", array_slice($malas, 0, 25)) . (count($malas) > 25 ? "\n      … y " . (count($malas) - 25) . ' más' : ''));
$chk('hay ítems en el catálogo (≥ 140)', count(Variantes::CATALOGO) >= 140, (string) count(Variantes::CATALOGO));
$chk('cada {marcador} usado tiene valor de muestra', ! array_filter(array_keys(Variantes::CATALOGO), function ($c) { foreach (Variantes::CATALOGO[$c] as $t) { preg_match_all('/\{(\w+)\}/', $t, $m); foreach ($m[1] as $x) if (! isset(Variantes::EJEMPLOS[$x])) return true; } return false; }));
$chk('la original de las constantes coincide: Guion::CIERRE, Guion::PIDE_MAS y Pausa::MENSAJE',
    Variantes::CATALOGO['guion.cierre'][0] === Guion::CIERRE && Variantes::CATALOGO['guion.pide_mas'][0] === Guion::PIDE_MAS
    && $llena(Variantes::CATALOGO['pausa.aviso'][0]) === Pausa::MENSAJE);
$chk('una clave que no existe se avisa (no sale un texto vacío)', (function () { try { $n = null; Variantes::texto($n, 'no.existe'); return false; } catch (\InvalidArgumentException $e) { return true; } })());

if ($evaluador) {
    echo "── los 141 casos del evaluador con cada redacción ──\n";
    foreach ($evaluador as $v => [$casos, $globales]) {
        $chk("redacción {$v} de cada texto: 141/141 con la misma intención y derivación, y las reglas globales cumplidas", $casos && $globales, $casos ? 'reglas globales rotas' : 'fallan casos: corre bot_king_evaluar.php --variante=' . $v);
    }
}

// ═════════════ 2. El motor (simulado) ═════════════
DB::beginTransaction();
try {
    DB::table('products')->where('company_id', $cid)->update(['status' => 'baja']);
    foreach ([['Hawas Ice', 88, 12], ['Khamrah', 96, 8], ['Yara', 84, 15]] as $k => [$n, $pr, $st]) {
        DB::table('products')->insert(['name' => $n, 'presentation' => 'Unidad x 1', 'stock' => $st, 'price' => $pr, 'cost' => 50, 'status' => 'ok',
            'company_id' => $cid, 'code' => 'VARIK-' . $k, 'created_at' => now(), 'updated_at' => now()]);
    }
    DB::table('wa_guiones')->where('company_id', $cid)->delete();
    DB::table('system_settings')->where('key', "bot_ik.c{$cid}.json")->delete();
    Config::guardar($cid, ['negocio' => ['nombre' => 'Imports King', 'tienda_url' => 'https://tienda.imports-king.test/', 'grupo_link' => 'https://chat.whatsapp.com/PRUEBA0000', 'minimo_mayorista' => 6],
        'pagos' => ['banco' => 'BCP', 'titular' => 'Titular de Prueba', 'cuenta' => '000-000-000', 'cci' => '000-000-000-000', 'yape' => '900000000'], 'ia' => ['activa' => false, 'agente' => false]]);
    $ahora = \Carbon\Carbon::parse('2026-10-21 12:00', 'America/Lima');
    $bot = fn (string $num, string $t, array $ses = [], array $ctx = []) => Motor::responder($cid, $num, $t, $ctx + ['simular' => true, 'ia' => false, 'sesion' => $ses, 'nombre' => 'Cliente', 'ahora' => $ahora]);
    $cuerpoMenu = fn (array $R) => (string) ($R['respuestas'][0]['interactivo']['cuerpo'] ?? '');
    $menuHola = array_map(fn ($t) => strtr($t, ['{cliente}' => ' Cliente', '{negocio}' => 'Imports King']), Variantes::CATALOGO['menu.hola']);

    echo "── simular: la 0 por defecto, y ctx['variantes'] pide otra ──\n";
    $R = $bot('51999000001', 'hola');
    $chk('por defecto el saludo sale con la redacción 0 (la de siempre)', $cuerpoMenu($R) === $menuHola[0], $cuerpoMenu($R));
    $traza = array_values(array_filter($R['pasos'], fn ($p) => $p['paso'] === 'bot.regla'))[0]['detalle'] ?? [];
    $chk('la traza bot.regla anota la variante usada (variante: 0 y el mapa por clave)', ($traza['variante'] ?? null) === 0 && ($traza['variantes']['menu.hola'] ?? null) === 0, json_encode($traza));
    $trazaPl = array_values(array_filter($R['pasos'], fn ($p) => $p['paso'] === 'bot.plantilla'))[0]['detalle'] ?? [];
    $chk('la traza bot.plantilla también', ($trazaPl['variante'] ?? null) === 0, json_encode($trazaPl));
    foreach ([1, 2, 3] as $v) {
        $R = $bot('51999000001', 'hola', [], ['variantes' => $v]);
        $t = array_values(array_filter($R['pasos'], fn ($p) => $p['paso'] === 'bot.regla'))[0]['detalle'] ?? [];
        $chk("ctx['variantes'] = {$v} → la redacción {$v}, en el cuerpo y en el texto de respaldo, con variante: {$v} en la traza",
            $cuerpoMenu($R) === $menuHola[$v] && str_contains((string) $R['respuestas'][0]['texto'], $menuHola[$v]) && ($t['variante'] ?? null) === $v, $cuerpoMenu($R));
    }
    $R = $bot('51999000001', 'hola', [], ['variantes' => ['menu.hola' => 3, 'menu.pie' => 2]]);
    $chk("ctx['variantes'] por clave: solo cambia esa clave", $cuerpoMenu($R) === $menuHola[3] && str_contains((string) $R['respuestas'][0]['texto'], Variantes::CATALOGO['menu.pie'][2]));
    $R = $bot('51999000001', 'gracias', [], ['variantes' => 2]);
    $chk('el agradecimiento sale en la 2 (otro ítem, mismo mecanismo)', $textoDe($R) === Variantes::CATALOGO['gracias'][2], $textoDe($R));
    $R = $bot('51999000001', 'gracias', [], ['variantes' => 9]);
    $chk('un índice fuera de rango cae a la 0 (nunca un texto vacío)', $textoDe($R) === Variantes::CATALOGO['gracias'][0]);

    echo "── ráfaga de 20 saludos ──\n";
    $indiceMenu = function (array $R) use ($cuerpoMenu, $menuHola): int { $i = array_search($cuerpoMenu($R), $menuHola, true); return $i === false ? -1 : $i; };
    $rafaga = function (int $semilla) use ($bot, $indiceMenu): array {
        mt_srand($semilla);
        $ses = []; $seq = [];
        for ($k = 0; $k < 20; $k++) {
            $R = $bot('51999100' . $semilla, 'hola', $ses, ['variantes' => 'azar']);
            $ses = $R['sesion'];
            $seq[] = $indiceMenu($R);
        }
        return $seq;
    };
    $A = $rafaga(101); $B = $rafaga(202);
    $seguidas = function (array $s) { for ($i = 1; $i < count($s); $i++) if ($s[$i] === $s[$i - 1]) return true; return false; };
    $chk('el mismo cliente, 20 saludos: aparecen al menos 3 de las 4 redacciones', count(array_unique($A)) >= 3 && ! in_array(-1, $A, true), implode('', $A));
    $chk('el mismo cliente nunca recibe la misma redacción dos veces seguidas', ! $seguidas($A) && ! $seguidas($B), implode('', $A) . ' / ' . implode('', $B));
    $chk('dos clientes con semilla distinta reciben secuencias distintas (y cada uno ve ≥ 3 redacciones)', $A !== $B && count(array_unique($B)) >= 3, implode('', $A) . ' / ' . implode('', $B));
    mt_srand(7);
    $flota = [];
    for ($k = 0; $k < 20; $k++) $flota[] = $indiceMenu($bot('51998000' . str_pad((string) $k, 3, '0', STR_PAD_LEFT), 'hola', [], ['variantes' => 'azar']));
    $chk('20 clientes distintos (sesiones nuevas): al menos 3 de las 4 redacciones y ninguna fuera del catálogo', count(array_unique($flota)) >= 3 && ! in_array(-1, $flota, true), implode('', $flota));
    mt_srand(99);
    $ses = []; $pagoIdx = [];
    $pagoIntro = array_map(fn ($t) => $t, Variantes::CATALOGO['pago.intro']);
    for ($k = 0; $k < 12; $k++) {
        $R = $bot('51999200001', 'a que numero yapeo?', $ses, ['variantes' => 'azar']);
        $ses = $R['sesion'];
        $pagoIdx[] = array_search((string) $R['respuestas'][0], $pagoIntro, true);
    }
    $chk('«Ya mi king, aquí van los datos» no se repite igual dos veces seguidas al mismo cliente (12 pedidos de datos)', ! in_array(false, $pagoIdx, true) && ! $seguidas($pagoIdx), implode('', array_map('strval', $pagoIdx)));
    $ses = []; $grIdx = [];
    mt_srand(5);
    for ($k = 0; $k < 12; $k++) {
        $R = $bot('51999200002', 'gracias', $ses, ['variantes' => 'azar']);
        $ses = $R['sesion'];
        $grIdx[] = array_search($textoDe($R), Variantes::CATALOGO['gracias'], true);
    }
    $chk('lo mismo con el agradecimiento (12 «gracias» seguidos)', ! in_array(false, $grIdx, true) && ! $seguidas($grIdx), implode('', array_map('strval', $grIdx)));
    $chk('el mapa de lo último recibido queda en la sesión (ses.var) para el siguiente turno', isset($ses['var']['gracias']) && is_int($ses['var']['gracias']));

    echo "── en vivo (sin simular): al azar y sin repetir la última ──\n";
    mt_srand(3);
    $S = ['sim' => false, 'ctx' => [], 'ses' => []];
    $vivo = [];
    for ($k = 0; $k < 40; $k++) { Variantes::texto($S, 'gracias'); $vivo[] = $S['ses']['var']['gracias']; }
    $chk('Variantes en vivo: usa las 4 redacciones en 40 turnos y nunca repite la última', count(array_unique($vivo)) === 4 && ! $seguidas($vivo), implode('', $vivo));
    Variantes::fijar(2);
    $S = ['sim' => false, 'ctx' => [], 'ses' => []];
    $chk('Variantes::fijar(2) fuerza la redacción 2 (las suites con texto exacto fijan la 0)', Variantes::texto($S, 'gracias') === Variantes::CATALOGO['gracias'][2]);
    Variantes::fijar(null);

    echo "── Pausa y acuses de PagoWhatsApp ──\n";
    $cfg = Config::de($cid);
    $chk('Pausa::mensaje sin $S: la de siempre (MENSAJE)', Pausa::mensaje($cfg) === Pausa::MENSAJE);
    $S = ['sim' => true, 'ctx' => ['variantes' => 2], 'ses' => []];
    $txt = Pausa::mensaje($cfg, $S);
    $chk('Pausa::mensaje con la redacción 2 conserva días y horas', str_contains($txt, 'viernes 18:00') && str_contains($txt, 'sábado 18:00') && $txt !== Pausa::MENSAJE && ! Verificador::verificar($txt, Verificador::permitido($cid, $cfg, '')), $txt);
    $cfgP = $cfg; $cfgP['pausa']['mensaje'] = 'No atendemos hoy por inventario';
    $S = ['sim' => true, 'ctx' => ['variantes' => 3], 'ses' => []];
    $chk('el mensaje de pausa que escribió el dueño sale tal cual (solo se le antepone «Mi king»)', Pausa::mensaje($cfgP, $S) === 'Mi king, no atendemos hoy por inventario');
    $R = $bot('51999300001', 'hola, tienes khamrah?', [], ['ahora' => \Carbon\Carbon::parse('2026-10-23 19:30', 'America/Lima'), 'variantes' => 1]);
    $chk('en pausa el aviso sale con la redacción pedida y sin derivar', $R['intencion'] === 'pausa' && str_contains($textoDe($R), 'entre el viernes a las 18:00'), $textoDe($R));

    $tx = fn (string $e, ?string $cod, $monto, bool $sinProd, ?array $lec, bool $orden, ?string $num) => PagoWhatsApp::textoCliente($e, $cod, $monto, $sinProd, $lec, 'https://import-king.org', $orden, $num ? $cid : null, $num);
    $chk('PagoWhatsApp::textoCliente sin número: siempre la original (las suites de pagos no cambian)',
        $tx('unida', 'OV01-000045', 288, false, null, true, null) === strtr(Variantes::CATALOGO['pagowa.unida'][0], ['{soles}' => ' de *S/ 288.00*', '{cod}' => 'OV01-000045']));
    mt_srand(21);
    $num = '51999400001'; Cache::forget("bot_ik:var:{$cid}:{$num}");
    $vistos = []; $textos = [];
    for ($k = 0; $k < 24; $k++) {
        $t = $tx('unida', 'OV01-000045', 288, false, null, true, $num);
        $i = -1; foreach (Variantes::CATALOGO['pagowa.unida'] as $j => $raw) if (strtr($raw, ['{soles}' => ' de *S/ 288.00*', '{cod}' => 'OV01-000045']) === $t) $i = $j;
        $vistos[] = $i; $textos[] = $t;
    }
    $chk('acuse «unida»: 24 pagos del mismo cliente usan las 4 redacciones y no se repite la última', count(array_unique($vistos)) === 4 && ! in_array(-1, $vistos, true) && ! $seguidas($vistos), implode('', $vistos));
    $chk('…y todas llevan el código de la orden, «mi king», y ninguna dice «pago confirmado»', ! array_filter($textos, fn ($t) => ! str_contains($t, 'OV01-000045') || ! str_contains($t, 'mi king') || preg_match('/pago\s+(ya\s+)?confirmad/iu', $t)));
    $otros = [];
    foreach (['creada' => [false, null, false], 'duplicada' => [false, null, true]] as $estado => [$sp, $lec, $ord]) {
        for ($k = 0; $k < 8; $k++) $otros[] = $tx($estado, 'OV01-000046', 50, $sp, $lec, $ord, '51999400002');
    }
    for ($k = 0; $k < 8; $k++) { $otros[] = $tx('creada', 'OV01-000047', 100, true, null, false, '51999400003'); $otros[] = $tx('sin_orden', null, null, false, ['tipo' => 'pago_probable'], false, '51999400004'); $otros[] = $tx('no_es_pago', null, null, false, ['tipo' => 'resumen_pedido'], false, '51999400005'); }
    $chk('los demás acuses (creada, duplicada, sin productos, sin orden, resumen) pasan el Verificador y mantienen su sentido',
        ! array_filter($otros, fn ($t) => $t === '' || Verificador::verificar($t, Verificador::permitido($cid, ['negocio' => ['tienda_url' => 'https://import-king.org']], '', ['OV01-000046', 'OV01-000047', 'S/ 50.00', 'S/ 100.00', 'https://import-king.org'])) ), implode(' | ', array_slice($otros, 0, 3)));
    $chk('el acuse sin productos siempre pide el perfume y las unidades', ! array_filter(array_filter($otros, fn ($t) => str_contains($t, 'OV01-000047')), fn ($t) => ! str_contains($t, 'qué perfume') || ! str_contains($t, 'cuántas unidades')));
    Cache::forget("bot_ik:var:{$cid}:{$num}");
    foreach (['51999400002', '51999400003', '51999400004', '51999400005'] as $n) Cache::forget("bot_ik:var:{$cid}:{$n}");

    // ═════════════ 3. El guion ═════════════
    echo "── guion: variantes por paso ──\n";
    $foto = ['ruta' => "guiones/{$cid}/evidencia-0123456789abcdef.jpg", 'disco' => 'local', 'nombre' => 'prueba', 'mime' => 'image/jpeg'];
    $pasosOk = [
        ['tipo' => 'texto', 'texto' => 'Claro mi king 👑 Así trabajamos siempre', 'variantes' => ['Mira mi king 👑 Así es como trabajamos', 'Dale mi king 🙌 Esto es lo que hacemos siempre', 'Con gusto mi king 👑 Así lo hacemos todos los días']],
        ['tipo' => 'foto', 'pie' => 'Así llega el stock a nuestro almacén', 'imagen' => $foto, 'variantes' => ['Este es el stock cuando llega al almacén', 'Aquí el stock tal como llega a nuestro almacén', 'Así recibimos el stock en el almacén 📦']],
        ['tipo' => 'foto', 'pie' => 'Sin variaciones en este paso', 'imagen' => $foto],
        ['tipo' => 'texto', 'texto' => 'El envío cuesta S/ 35 mi king', 'variantes' => ['Mi king, el envío cuesta S/ 35']],
    ];
    $g = Guion::guardar($cid, 'evidencia', ['titulo' => 'Evidencia', 'etiqueta_menu' => 'Evidencia 📸', 'posicion_menu' => 6, 'activo' => true, 'pasos' => $pasosOk]);
    $chk('se guardan hasta 3 variantes por paso de texto y por pie, y se leen de vuelta', count($g['pasos'][0]['variantes'] ?? []) === 3 && count($g['pasos'][1]['variantes'] ?? []) === 3 && ! isset($g['pasos'][2]['variantes']) && ($g['pasos'][3]['variantes'][0] ?? '') === 'Mi king, el envío cuesta S/ 35');
    $e = fn (array $p) => $falla(fn () => Guion::guardar($cid, 'evidencia', ['pasos' => [$p]]));
    $chk('4 variantes se rechazan (el máximo es 3)', str_contains((string) $e(['tipo' => 'texto', 'texto' => 'hola mi king', 'variantes' => ['a1', 'b2', 'c3', 'd4']]), '3'));
    $chk('una variante vacía se rechaza', str_contains((string) $e(['tipo' => 'texto', 'texto' => 'hola mi king', 'variantes' => ['Hola de nuevo mi king', '  ']]), 'vacía'));
    $chk('una variante repetida (igual al principal o a otra) se rechaza', str_contains((string) $e(['tipo' => 'texto', 'texto' => 'hola mi king', 'variantes' => [' HOLA   mi king ']]), 'repite') && str_contains((string) $e(['tipo' => 'texto', 'texto' => 'hola mi king', 'variantes' => ['Buenas mi king', 'buenas mi king']]), 'repite'));
    $chk('una variante de más de 1000 caracteres se rechaza', str_contains((string) $e(['tipo' => 'texto', 'texto' => 'hola mi king', 'variantes' => [str_repeat('a', 1001)]]), '1000'));
    $chk('una variante con voseo o con «pago confirmado» se rechaza, como el texto principal', str_contains((string) $e(['tipo' => 'texto', 'texto' => 'hola mi king', 'variantes' => ['Fijate vos en la foto']]), 'voseo') && str_contains((string) $e(['tipo' => 'texto', 'texto' => 'hola mi king', 'variantes' => ['Tu pago está confirmado']]), 'pago'));
    $chk('variaciones sin texto o sin pie principal se rechazan', (bool) $e(['tipo' => 'texto', 'texto' => '', 'variantes' => ['hola mi king']]) && str_contains((string) $e(['tipo' => 'foto', 'pie' => '', 'imagen' => $foto, 'variantes' => ['algo']]), 'Escribe primero'));
    $chk('variantes que no es un arreglo se rechaza', (bool) $e(['tipo' => 'texto', 'texto' => 'hola mi king', 'variantes' => 'texto suelto']));
    $chk('Guion::textosDe junta el principal, el pie y todas las variantes', count(Guion::textosDe($g)) === 4 + 7 /* 4 textos y pies principales + 3 + 3 + 1 variantes */ && in_array('Aquí el stock tal como llega a nuestro almacén', Guion::textosDe($g), true));

    $g = Guion::de($cid, 'evidencia');
    foreach ([0, 1, 2, 3] as $v) {
        $S = ['sim' => true, 'ctx' => ['variantes' => $v], 'ses' => []];
        $env = Guion::envio($g, 0, $S);
        $r = $env['respuestas'];
        $esperadoTexto = $v === 0 ? $pasosOk[0]['texto'] : $pasosOk[0]['variantes'][$v - 1];
        $esperadoPie = $v === 0 ? $pasosOk[1]['pie'] : $pasosOk[1]['variantes'][$v - 1];
        $esperadoUlt = $v === 1 ? $pasosOk[3]['variantes'][0] : $pasosOk[3]['texto'];
        $chk("envío con la redacción {$v}: texto del paso 1, pie de la foto, paso sin variaciones intacto y último paso (solo tiene 1 variación)",
            $r[0] === $esperadoTexto && $r[1]['texto'] === $esperadoPie && $r[1]['interactivo']['medio']['pie'] === $esperadoPie && $r[2]['texto'] === 'Sin variaciones en este paso' && $r[3] === $esperadoUlt, json_encode($r, JSON_UNESCAPED_UNICODE));
    }
    $sinS = Guion::envio($g);
    $chk('Guion::envio sin $S (como antes): principal de cada paso y el cierre original', $sinS['respuestas'][0] === $pasosOk[0]['texto'] && end($sinS['respuestas']) === Guion::CIERRE);

    mt_srand(8);
    $S = ['sim' => false, 'ctx' => [], 'ses' => []];
    $vistos = [];
    for ($k = 0; $k < 24; $k++) {
        $env = Guion::envio($g, 0, $S);
        $vistos[] = array_search($env['respuestas'][0], array_merge([$pasosOk[0]['texto']], $pasosOk[0]['variantes']), true);
    }
    $chk('guion en vivo: el paso con 3 variantes usa las 4 redacciones y no repite la última al mismo cliente', count(array_unique($vistos)) === 4 && ! in_array(false, $vistos, true) && ! $seguidas($vistos), implode('', array_map('strval', $vistos)));

    // El Verificador acepta las cifras de CUALQUIER variante (S/ 35 solo está en la variante del último paso).
    $R6 = null;
    $chk('motor simulado + guion: «6» con la redacción 1 manda la variante con «S/ 35» y no deriva (el Verificador la admite)', (function () use ($bot, &$R6, $textoDe) {
        $R6 = $bot('51999500001', '6', ['visto' => true, 'ultimo_menu' => true, 'menu_hasta' => time() + 600], ['variantes' => 1]);
        return $R6['intencion'] === 'evidencia' && ! $R6['derivar'] && str_contains($textoDe($R6), 'Mi king, el envío cuesta S/ 35');
    })(), $R6 ? json_encode([$R6['intencion'], $R6['derivar'], $textoDe($R6)], JSON_UNESCAPED_UNICODE) : '');
    $R6b = $bot('51999500002', '6', ['visto' => true, 'ultimo_menu' => true, 'menu_hasta' => time() + 600]);
    $chk('motor simulado + guion por defecto: la redacción 0 de cada paso', $R6b['intencion'] === 'evidencia' && ! $R6b['derivar'] && str_contains($textoDe($R6b), 'El envío cuesta S/ 35 mi king'));

    // Endpoint probar: variante opcional
    app()->instance('tenant', (object) ['id' => $cid]);
    $ctl = app(WhatsAppGuionesController::class);
    $probar = function (array $body) use ($ctl) { return json_decode($ctl->probar(Request::create('/x', 'POST', $body), 'evidencia')->getContent(), true); };
    $p0 = $probar([]); $p2 = $probar(['variante' => 2]); $p9 = $probar(['variante' => 9]);
    $chk('probar sin «variante»: la principal de cada paso (variante 0)', ($p0['variante'] ?? null) === 0 && $p0['mensajes'][0]['texto'] === $pasosOk[0]['texto'] && $p0['mensajes'][1]['texto'] === $pasosOk[1]['pie'], json_encode($p0['mensajes'][0] ?? null, JSON_UNESCAPED_UNICODE));
    $chk('probar con variante 2: la variación 2 de cada paso (y la principal donde no la hay)', ($p2['variante'] ?? null) === 2 && $p2['mensajes'][0]['texto'] === $pasosOk[0]['variantes'][1] && $p2['mensajes'][1]['texto'] === $pasosOk[1]['variantes'][1] && $p2['mensajes'][2]['texto'] === 'Sin variaciones en este paso' && ($p2['variantes'] ?? null) === 3);
    $chk('probar con variante fuera de 0–3 se acota a 3', ($p9['variante'] ?? null) === 3 && $p9['mensajes'][0]['texto'] === $pasosOk[0]['variantes'][2]);
    $nuevo = $probar(['variante' => 1, 'pasos' => [['tipo' => 'texto', 'texto' => 'Principal mi king', 'variantes' => ['Variación mi king']], ['tipo' => 'foto', 'pie' => 'Pie principal', 'imagen' => $foto, 'variantes' => ['Pie variación']]]]);
    $chk('probar con pasos sin guardar usa sus variantes', $nuevo['mensajes'][0]['texto'] === 'Variación mi king' && $nuevo['mensajes'][1]['texto'] === 'Pie variación');
    app()->forgetInstance('tenant');
} finally {
    DB::rollBack();
    Variantes::fijar(null);
    foreach (['51999400001'] as $n) Cache::forget("bot_ik:var:{$cid}:{$n}");
}

$fmt = fn (int $n) => number_format($n, 0, ',', '.');
echo "\nÍtems del catálogo: " . count(Variantes::CATALOGO) . " · redacciones: " . $fmt(count(Variantes::CATALOGO) * Variantes::TOTAL) . "\n";
echo "Comprobaciones: {$ok}/" . ($ok + $mal) . "\nTransacción deshecha: no quedó nada en la base.\n";
exit($mal === 0 ? 0 : 1);
