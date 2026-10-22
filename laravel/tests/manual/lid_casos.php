<?php
/**
 * Respuestas a quien escribe con «nombre de usuario» de WhatsApp (LID, sin celular visible).
 * Caso real 21-10: @Tonyxd147 (LID 34093886603398) escribió, el bot preparó la respuesta y nada salió porque
 * WhatsApp::normalizar() lo rechazaba. Corre en transacción y en modo prueba: no manda nada.
 *
 *   docker exec -i ik_tienda_backend php tests/manual/lid_casos.php
 */

use App\Support\Avisos\Cola;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$cid = 2; $lid = '99999999999999'; $ok = 0; $mal = 0;
$chk = function (string $n, bool $c, string $d = '') use (&$ok, &$mal) { $c ? $ok++ : $mal++; echo ($c ? 'ok   ' : 'FAIL ') . $n . ($c ? '' : "  → {$d}") . "\n"; };
Cache::forget("wa:esLid:{$lid}");
DB::beginTransaction();
try {
    $chk('normalizar() sigue siendo estricto: un LID no es un celular', WhatsApp::normalizar($lid) === null);
    $chk('un LID sin marcar no tiene destino de envío', WhatsApp::destinoEnvio($lid) === null);
    $chk('un celular normal no cambia', WhatsApp::destinoEnvio('986149476') === '51986149476' && WhatsApp::destinoEnvio('51986149476') === '51986149476');
    WhatsApp::marcarLid($lid);
    $chk('marcado por el webhook: destino «<lid>@lid»', WhatsApp::destinoEnvio($lid) === "{$lid}@lid", (string) WhatsApp::destinoEnvio($lid));
    $chk('escrito ya con @lid también vale', WhatsApp::destinoEnvio("{$lid}@lid") === "{$lid}@lid");
    $chk('con sufijo de dispositivo (:12@lid) vale', WhatsApp::destinoEnvio("{$lid}:12@lid") === "{$lid}@lid");
    WhatsApp::marcarSalida($cid, $lid);
    $chk('lo que sale del sistema a un LID no se toma por «el vendedor escribió»', WhatsApp::salioDelSistema($cid, $lid));

    GlobalSetting::set("whatsapp.c{$cid}.piloto", '');
    GlobalSetting::set(WhatsApp::settingKey($cid, 'enabled'), '1');
    $okEnc = Cola::encolar($cid, 'bot', $lid, 'Hola mi king', "bot:{$lid}:prueba", 1);
    $fila = DB::table('whatsapp_queue')->where('company_id', $cid)->where('aviso', 'bot')->where('numero', 'like', "{$lid}%")->first();
    $chk('la cola acepta el LID y lo guarda con @lid', $okEnc && $fila && $fila->numero === "{$lid}@lid", json_encode($fila));
    if (WhatsApp::configurado() && $fila) {
        WhatsApp::activarModoPrueba();
        try { $d = Cola::drenar(5, 0, 0, $cid, 'bot'); $caps = WhatsApp::capturasDePrueba(); } finally { WhatsApp::desactivarModoPrueba(); }
        $cuerpo = $caps[0]['cuerpo'] ?? [];
        $chk('el envío sale a «<lid>@lid» por /send/text', $d['enviados'] === 1 && ($cuerpo['number'] ?? '') === "{$lid}@lid" && str_contains((string) ($caps[0]['ruta'] ?? ''), 'send/text'), json_encode([$d, $caps[0] ?? null]));
    } else {
        echo "AVISO: sin servidor de WhatsApp configurado aquí; se omite el envío en seco.\n";
    }
    $chk('un número inválido cualquiera sigue rechazado', Cola::encolar($cid, 'bot', '12345', 'x', 'bot:12345:prueba', 1) === false);
} finally {
    DB::rollBack();
    Cache::forget("wa:esLid:{$lid}"); Cache::forget("wa:sistema:{$cid}:{$lid}@lid");
}
echo "\nComprobaciones: {$ok}/" . ($ok + $mal) . "\n";
exit($mal === 0 ? 0 : 1);
