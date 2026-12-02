<?php
/**
 * Modo menú (Bot\MenuFijo): el bot solo responde a los números, siempre con el pie «0 = menú».
 *   docker exec -i ik_tienda_backend php tests/manual/bot_king_menu_fijo.php [--company=2]
 * Simula (sin enviar nada) y valida/guarda dentro de una transacción que se deshace.
 */
require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

use App\Support\Botica\Bot\MenuFijo;
use App\Support\Botica\Bot\Motor;
use Illuminate\Support\Facades\DB;

$cid = 2;
foreach ($argv as $a) if (preg_match('/^--company=(\d+)$/', $a, $m)) $cid = (int) $m[1];

$ok = 0; $mal = 0;
$check = function (string $nombre, bool $cond, string $extra = '') use (&$ok, &$mal) {
    $cond ? $ok++ : $mal++;
    echo ($cond ? '  ✓ ' : '  ✗ ') . $nombre . ($cond || $extra === '' ? '' : "  → {$extra}") . "\n";
};
$texto = fn (array $r) => implode("\n---\n", array_map(fn ($x) => is_array($x) ? $x['texto'] : $x, $r['respuestas']));

$menu = MenuFijo::porDefecto();
$menu['activo'] = true;
$ses = [];
$di = function (string $t) use (&$ses, $cid, $menu) {
    $r = Motor::responder($cid, '51900000000', $t, ['simular' => true, 'sesion' => $ses, 'menu_fijo' => $menu, 'ia' => false, 'nombre' => 'Luis Pérez']);
    $ses = $r['sesion'];
    return $r;
};

echo "Conversación\n";
$r = $di('hola');
$check('saludo → menú numerado', $r['intencion'] === 'menu' && str_contains($texto($r), '*1.*') && str_contains($texto($r), 'Luis'), $texto($r));
$r = $di('3');
$check('3 → pide voucher + pie', str_contains($texto($r), 'voucher') && str_contains($texto($r), 'Escribe *0*'), $texto($r));
$check('3 deja espera=voucher', ($r['sesion']['espera'] ?? null) === 'voucher');
$r = $di('¿y cuánto cuesta el khamrah?');
$check('pregunta libre con el menú reciente → calla', $r['regla'] === 'menu_fijo:ignorado' && $r['respuestas'] === [], $texto($r));
$ses['menu_enviado'] = time() - 7300;
$r = $di('¿y cuánto cuesta el khamrah?');
$check('pasadas las 2 h → «te atiendo por el menú» + menú', $r['regla'] === 'menu_fijo:no_es_opcion' && str_contains($texto($r), '*1.*'), $texto($r));
$r = $di('2️⃣');
$check('2️⃣ → datos de pago', $r['intencion'] === 'pago_datos' || $r['derivar'], $r['regla'] . ' ' . $texto($r));
$r = $di('la uno');
$check('«la uno» → catálogo', $r['regla'] === 'menu_fijo:1', $r['regla']);
$r = $di('0');
$check('0 → menú', $r['intencion'] === 'menu');
$r = $di('menú');
$check('«menú» → menú', $r['intencion'] === 'menu');
$r = $di('4');
$check('4 → pide código y espera orden', ($r['sesion']['espera'] ?? null) === 'orden');
$r = $di('OV01-999999');
$check('código → estado de orden + pie', $r['intencion'] === 'orden_estado' && str_contains($texto($r), 'Escribe *0*'), $texto($r));
$r = $di('ik:m5');
$check('ik:m5 (toque en la lista) → asesor y deriva', $r['derivar'] === true, json_encode($r['derivar']));
$r = $di('9');
$check('9 (no existe) → menú', $r['regla'] === 'menu_fijo:no_es_opcion');
$r = $di('Ver catálogo');
$check('nombre exacto de la opción → esa opción', $r['regla'] === 'menu_fijo:1', $r['regla']);

echo "Agente/Gemini nunca participan\n";
$check('sin modelo en ninguna respuesta', ($r['modelo'] ?? null) === null);

echo "Validación al guardar\n";
DB::beginTransaction();
try {
    $mal1 = $menu; $mal1['opciones'][0]['texto'] = 'Tu pago está confirmado mi king';
    try { MenuFijo::guardar($cid, $mal1); $check('rechaza «pago confirmado»', false); } catch (InvalidArgumentException $e) { $check('rechaza «pago confirmado»', str_contains($e->getMessage(), 'confirmado'), $e->getMessage()); }
    $mal2 = $menu; $mal2['pie'] = 'Gracias por escribir';
    try { MenuFijo::guardar($cid, $mal2); $check('rechaza un pie sin «volver al menú»', false); } catch (InvalidArgumentException $e) { $check('rechaza un pie sin «volver al menú»', true); }
    $mal3 = $menu; $mal3['opciones'][1]['texto'] = 'Si querés pagar decime';
    try { MenuFijo::guardar($cid, $mal3); $check('rechaza voseo', false); } catch (InvalidArgumentException $e) { $check('rechaza voseo', true); }
    $g = MenuFijo::guardar($cid, $menu);
    $check('guarda el menú por defecto', count($g['opciones']) === 5 && $g['activo'] === true);
    $check('se lee lo guardado', MenuFijo::de($cid)['opciones'][2]['tipo'] === 'voucher');
} finally {
    DB::rollBack();
}

echo "\n{$ok} ok, {$mal} mal\n";
exit($mal ? 1 : 0);
