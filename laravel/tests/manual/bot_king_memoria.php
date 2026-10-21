<?php
/**
 * Prueba de la memoria del bot de Imports King (Bot\Memoria) en MODO VIVO, que el evaluador (simular) no toca:
 * registrar, cargar, tipo de cliente, notas del vendedor, olvidar, retención, gancho de Embedding.
 * Corre dentro de una transacción que se deshace; no envía WhatsApp ni deja nada en la base.
 *
 *   docker exec ik_tienda_backend php tests/manual/bot_king_memoria.php
 */

use App\Support\Botica\Bot\Config;
use App\Support\Botica\Bot\Memoria;
use App\Support\Botica\Bot\Motor;
use App\Support\GlobalSetting;
use Carbon\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

// 21-10: en vivo el bot elige al azar entre 4 redacciones de cada texto (Bot\Variantes). Esta suite mira textos exactos: se fija la original.
\App\Support\Botica\Bot\Variantes::fijar(0);

$cid = 2;
$num = '51999000222';
$ok = 0; $mal = 0;
$chk = function (string $que, bool $cond, string $extra = '') use (&$ok, &$mal) {
    $cond ? $ok++ : $mal++;
    echo sprintf("%-4s %s%s\n", $cond ? 'ok' : 'FAIL', $que, ($cond || $extra === '') ? '' : "  → {$extra}");
};
$texto = function (array $R): string {
    $o = [];
    foreach ($R['respuestas'] as $r) $o[] = is_array($r) ? ($r['texto'] ?? '') : $r;
    return implode("\n", $o);
};

DB::beginTransaction();
try {
    DB::table('products')->where('company_id', $cid)->update(['status' => 'baja']);
    foreach ([['Hawas Ice', 88, 12], ['Khamrah', 96, 8], ['Yara', 84, 15]] as $k => [$n, $pr, $st]) {
        DB::table('products')->insert(['name' => $n, 'presentation' => 'Unidad x 1', 'stock' => $st, 'price' => $pr, 'cost' => 50, 'status' => 'ok',
            'company_id' => $cid, 'code' => 'MEMIK-' . $k, 'created_at' => now(), 'updated_at' => now()]);
    }
    GlobalSetting::set("pago_wa.c{$cid}.enabled", '0');
    GlobalSetting::set("pago_wa.c{$cid}.avisar", '0');
    GlobalSetting::set("whatsapp.c{$cid}.piloto", '');
    Config::guardar($cid, ['negocio' => ['nombre' => 'Imports King', 'tienda_url' => 'https://tienda.imports-king.test/', 'minimo_mayorista' => 6],
        'pagos' => ['banco' => 'BCP', 'titular' => 'Titular de Prueba', 'cuenta' => '000-000-000', 'cci' => '000-000-000-000', 'yape' => '900000000']]);
    Config::encender($cid, true);
    DB::table('wa_memoria')->where('company_id', $cid)->where('numero', $num)->delete();
    Cache::forget("bot_ik:ses:{$cid}:{$num}");

    $vivo = fn (string $t, array $ctx = []) => Motor::responder($cid, $num, $t, $ctx + ['nombre' => 'Pedro Pérez']);
    $fila = fn () => DB::table('wa_memoria')->where('company_id', $cid)->where('numero', $num)->first();

    echo "── registrar en vivo ──\n";
    $chk('la memoria arranca vacía', ! Memoria::cargar($cid, $num)['existe']);
    $R = $vivo('hola');
    $chk('primer «hola»: menú de siempre', str_contains($texto($R), 'Bienvenido a Imports King'), $texto($R));
    $f = $fila();
    $chk('tras el primer turno hay fila con nombre «Pedro» y 1 mensaje', $f && $f->nombre === 'Pedro Pérez' && (int) $f->mensajes === 1 && $f->primer_contacto_at !== null, json_encode($f));
    $chk('tipo «nuevo» (aún no compra)', ($f->tipo_cliente ?? '') === 'nuevo');

    $R = $vivo('tienes khamrah?');
    $f = $fila();
    $perf = json_decode((string) $f->perfumes, true);
    $chk('el perfume consultado queda en la memoria', count($perf) === 1 && $perf[0]['nombre'] === 'Khamrah' && $perf[0]['veces'] === 1, (string) $f->perfumes);
    $ped = json_decode((string) $f->pedido_en_curso, true);
    $chk('pedido en curso: Khamrah esperando la cantidad', ($ped['nombre'] ?? '') === 'Khamrah' && ($ped['etapa'] ?? '') === 'cantidad', (string) $f->pedido_en_curso);
    $chk('línea favorita contada', (json_decode((string) $f->lineas_favoritas, true)['lattafa'] ?? 0) === 1, (string) $f->lineas_favoritas);

    $R = $vivo('quiero 3');
    $ped = json_decode((string) $fila()->pedido_en_curso, true);
    $chk('con la cantidad: etapa web y 3 unidades', ($ped['etapa'] ?? '') === 'web' && (int) ($ped['cantidad'] ?? 0) === 3, json_encode($ped));

    $R = $vivo('tienes khamrah?');
    $chk('mismo perfume otra vez: «otra vez mi king»', str_contains($texto($R), 'otra vez mi king'), $texto($R));
    $perf = json_decode((string) $fila()->perfumes, true);
    $chk('veces = 2', ($perf[0]['veces'] ?? 0) === 2);

    echo "── no se guarda texto de mensajes ──\n";
    $vivo('mi dni es 12345678 y mi dirección es Calle Secreta 99');
    $crudo = json_encode($fila());
    $chk('ni el DNI ni la dirección están en la fila', ! str_contains($crudo, '12345678') && ! str_contains($crudo, 'Secreta'));

    echo "── notas del vendedor ──\n";
    $m = Memoria::guardarNotas($cid, $num, '  Prefiere Lattafa, paga por Yape.  ');
    $chk('guardarNotas recorta y guarda', $m['notas'] === 'Prefiere Lattafa, paga por Yape.');
    $vivo('tienes yara?');
    $chk('un turno del bot NO pisa las notas', $fila()->notas === 'Prefiere Lattafa, paga por Yape.');
    $m = Memoria::guardarNotas($cid, $num, str_repeat('x', 1500));
    $chk('notas con tope de 1000', mb_strlen($m['notas']) === 1000);
    Memoria::guardarNotas($cid, $num, 'Prefiere Lattafa, paga por Yape.');

    echo "── tipo de cliente ──\n";
    Cache::forget("bot_ik:ses:{$cid}:{$num}");
    $vivo('tienes hawas ice?');
    $vivo('quiero 6');
    $chk('6 unidades en un mensaje → revendedor', $fila()->tipo_cliente === 'revendedor', (string) $fila()->tipo_cliente);
    DB::table('wa_memoria')->where('company_id', $cid)->where('numero', $num)->update(['tipo_cliente' => 'nuevo']);
    DB::table('wa_pedidos')->insert([
        ['company_id' => $cid, 'numero' => $num, 'estado' => 'pagado', 'total' => 100, 'created_at' => now(), 'updated_at' => now()],
        ['company_id' => $cid, 'numero' => substr($num, 2), 'estado' => 'entregado', 'total' => 100, 'created_at' => now(), 'updated_at' => now()],
    ]);
    $m = Memoria::cargar($cid, $num);
    $chk('cargar cuenta las dos variantes del celular (51+9 dígitos): 2 compras pagadas', $m['compras_pagadas'] === 2, (string) $m['compras_pagadas']);
    $chk('el pedido en curso se da por cerrado al haber pagado', ($m['pedido_en_curso']['etapa'] ?? '') === 'cerrado');
    $chk('2 compras pagadas → revendedor', $m['tipo_cliente'] === 'revendedor');
    $vivo('hola');
    $f = $fila();
    $chk('registrar guarda las compras y el tipo', (int) $f->compras_pagadas === 2 && $f->tipo_cliente === 'revendedor');

    echo "── saludo de quien vuelve (en vivo) ──\n";
    DB::table('wa_memoria')->where('company_id', $cid)->where('numero', $num)->update([
        'ultimo_contacto_at' => now()->subHours(9),
        'pedido_en_curso' => json_encode(['id' => (int) DB::table('products')->where('company_id', $cid)->where('name', 'Yara')->value('id'), 'nombre' => 'Yara', 'cantidad' => 2, 'etapa' => 'web', 'actualizado_at' => now()->subHours(3)->toDateTimeString()]),
    ]);
    Cache::forget("bot_ik:ses:{$cid}:{$num}");
    $R = $vivo('hola');
    $chk('vuelve tras 9 h: «de nuevo» + Íbamos con el Yara (2 u.)', str_contains($texto($R), 'Hola de nuevo, Pedro mi king') && str_contains($texto($R), 'Íbamos con el Yara (2 u.)'), $texto($R));
    $chk('queda la traza bot.memoria', DB::table('wa_trazas')->where('company_id', $cid)->where('numero', $num)->where('paso', 'bot.memoria')->exists());

    echo "── olvidar ──\n";
    $n = Memoria::olvidar($cid, substr($num, 2));
    $chk('olvidar (por el número de 9 dígitos) borra la fila', $n === 1 && ! $fila() && ! Memoria::cargar($cid, $num)['existe']);

    echo "── LID: nada se guarda ──\n";
    Cache::forget("bot_ik:ses:{$cid}:123456789012345");
    Motor::responder($cid, '123456789012345', 'tienes khamrah?', ['nombre' => 'Anon']);
    $chk('un número de 15 dígitos (LID) no deja memoria', ! DB::table('wa_memoria')->where('company_id', $cid)->where('numero', '123456789012345')->exists());

    echo "── retención de 12 meses ──\n";
    DB::table('wa_memoria')->insert(['company_id' => $cid, 'numero' => '51999000333', 'tipo_cliente' => 'nuevo', 'compras_pagadas' => 0, 'mensajes' => 1,
        'created_at' => now()->subMonths(13), 'updated_at' => now()->subMonths(13)]);
    for ($i = 0; $i < 900 && DB::table('wa_memoria')->where('numero', '51999000333')->exists(); $i++) {
        Memoria::registrar($cid, '51999000444', ['nombre' => '', 'ses' => [], 'an' => ['items' => []], 'pedido_antes' => 0], ['intencion' => 'saludo']);
    }
    $chk('la fila de 13 meses se borra sola (limpieza perezosa)', ! DB::table('wa_memoria')->where('numero', '51999000333')->exists());

    echo "── gancho de Embedding ──\n";
    $clase = \App\Support\Botica\Bot\Embedding::class;
    if (class_exists($clase)) {
        echo "SKIP la clase Embedding ya existe (de otro agente): su comportamiento no se simula aquí\n";
    } else {
        eval('namespace App\Support\Botica\Bot; class Embedding { public static ?array $r = null; public static function clasificar(string $t, array $c = []): ?array { return self::$r; } }');
        $sim = fn (string $t, array $ses = []) => Motor::responder($cid, '51999000555', $t, ['simular' => true, 'ia' => false, 'sesion' => $ses, 'nombre' => 'Pedro']);
        \App\Support\Botica\Bot\Embedding::$r = null;
        $R = $sim('asdf qwer zxcv', ['visto' => true]);
        $chk('clase sin resultado (null): igual que hoy (reconduce)', $R['intencion'] === 'desconocido' && ! $R['derivar']);
        \App\Support\Botica\Bot\Embedding::$r = ['activa' => false, 'intencion' => 'envio_info', 'confianza' => 0.99];
        $R = $sim('asdf qwer zxcv', ['visto' => true]);
        $chk('activa=false: se ignora', $R['intencion'] === 'desconocido');
        \App\Support\Botica\Bot\Embedding::$r = ['activa' => true, 'intencion' => 'envio_info', 'confianza' => 0.91];
        $R = $sim('asdf qwer zxcv', ['visto' => true]);
        $pasos = implode(' | ', array_column($R['pasos'], 'resumen'));
        $chk('activa=true: usa su intención (envio_info) y la deja en la traza', $R['intencion'] === 'envio_info' && str_contains($pasos, 'embedding: envio_info 0.91'), $pasos);
        \App\Support\Botica\Bot\Embedding::$r = ['activa' => true, 'intencion' => 'fuera_tema', 'confianza' => 0.88];
        $R = $sim('asdf qwer zxcv', ['visto' => true]);
        $chk('fuera_tema → reconduce con una línea y la pista del menú', $R['intencion'] === 'desconocido' && ! $R['derivar'] && str_contains($texto($R), 'De eso no te puedo ayudar') && str_contains($texto($R), 'menú'), $texto($R));
        \App\Support\Botica\Bot\Embedding::$r = ['activa' => true, 'intencion' => 'charla', 'confianza' => 0.8];
        $R = $sim('asdf qwer zxcv', ['visto' => true]);
        $chk('charla → reconduce', str_contains($texto($R), 'mi king') && ! $R['derivar']);
        \App\Support\Botica\Bot\Embedding::$r = ['activa' => true, 'intencion' => 'inventada', 'confianza' => 0.99];
        $R = $sim('asdf qwer zxcv', ['visto' => true]);
        $chk('intención fuera de la lista: se ignora', $R['intencion'] === 'desconocido');
    }
} finally {
    DB::rollBack();
    Cache::forget("bot_ik:ses:{$cid}:{$num}");
}
echo "\nComprobaciones: {$ok}/" . ($ok + $mal) . "\nTransacción deshecha: no quedó nada en la base.\n";
exit($mal ? 1 : 0);
