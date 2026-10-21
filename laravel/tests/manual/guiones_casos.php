<?php
/**
 * Prueba de los guiones del bot (Bot\Guion): validación al guardar, subida y reducción de fotos, videos, lo que manda
 * el motor (tandas de 8 fotos/videos y «más»), el menú con la opción 6, y la cola EN SECO: el motor corre en vivo (sin
 * simular), lo que devuelve se encola y se drena con WhatsApp en modo prueba, que captura lo que habría mandado a
 * evolution-go (/send/media con type image y video) sin llamar a nadie.
 *
 *   docker exec -i ik_tienda_backend php tests/manual/guiones_casos.php
 *
 * Corre dentro de una transacción que se deshace. Los archivos que sube al almacén los borra al final.
 */

use App\Support\Avisos\Cola;
use App\Support\Botica\Bot\Config;
use App\Support\Botica\Bot\Guion;
use App\Support\Botica\Bot\Intencion;
use App\Support\Botica\Bot\Motor;
use App\Support\Botica\Bot\Plantillas;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

// 21-10: en vivo el bot elige al azar entre 4 redacciones de cada texto (Bot\Variantes). Esta suite mira textos exactos: se fija la original.
\App\Support\Botica\Bot\Variantes::fijar(0);

$cid = 2;
$num = '51999000333';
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
/** PNG de prueba con GD (ancho × alto, con un degradado para que no comprima a nada). */
$png = function (int $w, int $h): string {
    $im = imagecreatetruecolor($w, $h);
    for ($x = 0; $x < $w; $x += 8) imagefilledrectangle($im, $x, 0, $x + 7, $h, imagecolorallocate($im, ($x * 7) % 255, ($x * 3) % 255, 120));
    ob_start(); imagepng($im); $b = (string) ob_get_clean(); imagedestroy($im);
    return $b;
};
// Un «mp4» mínimo: solo la firma ftyp (Guion::mimeDe la reconoce; no se envía a ningún lado).
$mp4 = "\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" . str_repeat("\x00", 4096);

if (! Guion::disponible()) { echo "FAIL falta la tabla wa_guiones (php artisan migrate)\n"; exit(1); }
$subidos = [];
DB::beginTransaction();
try {
    DB::table('products')->where('company_id', $cid)->update(['status' => 'baja']);
    foreach ([['Hawas Ice', 88, 12], ['Khamrah', 96, 8]] as $k => [$n, $pr, $st]) {
        DB::table('products')->insert(['name' => $n, 'presentation' => 'Unidad x 1', 'stock' => $st, 'price' => $pr, 'cost' => 50, 'status' => 'ok',
            'company_id' => $cid, 'code' => 'GUIK-' . $k, 'created_at' => now(), 'updated_at' => now()]);
    }
    DB::table('wa_guiones')->where('company_id', $cid)->delete();
    DB::table('whatsapp_queue')->where('company_id', $cid)->where('numero', $num)->delete();
    Config::guardar($cid, ['negocio' => ['nombre' => 'Imports King', 'tienda_url' => 'https://tienda.imports-king.test/', 'grupo_link' => 'https://chat.whatsapp.com/PRUEBA0000'],
        'pagos' => ['banco' => 'BCP', 'titular' => 'Titular de Prueba', 'cuenta' => '000-000-000', 'yape' => '900000000'], 'ia' => ['activa' => false, 'agente' => false]]);
    Cache::forget("bot_ik:ses:{$cid}:{$num}");

    echo "── lista y validación ──\n";
    $lista = Guion::lista($cid);
    $chk('la lista trae el guion «evidencia» de fábrica, vacío y apagado', count($lista) === 1 && $lista[0]['clave'] === 'evidencia' && ! $lista[0]['activo'] && ! $lista[0]['guardado']);
    $chk('activar sin pasos no se puede', str_contains((string) $falla(fn () => Guion::guardar($cid, 'evidencia', ['activo' => true])), 'al menos un paso'));
    $chk('etiqueta de más de 24 caracteres se rechaza', str_contains((string) $falla(fn () => Guion::guardar($cid, 'evidencia', ['etiqueta_menu' => str_repeat('a', 25)])), '24'));
    $muchos = array_fill(0, 16, ['tipo' => 'texto', 'texto' => 'hola mi king']);
    $chk('más de 15 pasos se rechaza', str_contains((string) $falla(fn () => Guion::guardar($cid, 'evidencia', ['pasos' => $muchos])), '15'));
    $chk('un paso con «pago confirmado» se rechaza', str_contains((string) $falla(fn () => Guion::guardar($cid, 'evidencia', ['pasos' => [['tipo' => 'texto', 'texto' => 'Tu pago está confirmado']]])), 'pago'));
    $chk('un paso con voseo se rechaza', str_contains((string) $falla(fn () => Guion::guardar($cid, 'evidencia', ['pasos' => [['tipo' => 'texto', 'texto' => 'Fijate vos en la foto']]])), 'voseo'));
    $chk('un paso de foto sin archivo se rechaza', str_contains((string) $falla(fn () => Guion::guardar($cid, 'evidencia', ['pasos' => [['tipo' => 'foto', 'pie' => 'x', 'imagen' => []]]])), 'súbelo'));
    $chk('una foto de otra empresa se rechaza', (bool) $falla(fn () => Guion::guardar($cid, 'evidencia', ['pasos' => [['tipo' => 'foto', 'pie' => 'x', 'imagen' => ['ruta' => 'guiones/1/evidencia-abc.jpg']]]])));
    $chk('un texto con cifras del dueño SÍ se acepta (S/ 35, 20 de octubre)', $falla(fn () => Guion::guardar($cid, 'evidencia', ['pasos' => [['tipo' => 'texto', 'texto' => 'Enviamos por Shalom a S/ 35 desde el 20 de octubre, 987654321 mi king']]])) === null);
    $chk('clave rara no vale', ! Guion::claveValida('Evidencia!') && Guion::claveValida('evidencia_2'));

    echo "── subida de fotos y videos ──\n";
    $r = Guion::subir($cid, 'evidencia', $png(2000, 1000), 'image/png', 'Caja grande.png');
    $chk('PNG de 2000×1000 → JPEG de 1280×640', $r['imagen'] !== null && $r['imagen']['mime'] === 'image/jpeg' && $r['imagen']['ancho'] === 1280 && $r['imagen']['alto'] === 640, json_encode($r));
    if ($r['imagen']) $subidos[] = $r['imagen']['ruta'];
    $foto1 = $r['imagen'];
    $chk('la ruta va bajo guiones/{cid}/ y el nombre viene del archivo', str_starts_with((string) ($foto1['ruta'] ?? ''), "guiones/{$cid}/evidencia-") && ($foto1['nombre'] ?? '') === 'Caja grande');
    [$bin, $mime] = Guion::leer($cid, $foto1);
    $chk('se puede leer de vuelta y es un JPEG', $bin !== null && substr($bin, 0, 2) === "\xFF\xD8" && $mime === 'image/jpeg');
    $r2 = Guion::subir($cid, 'evidencia', $png(640, 480), 'image/png', 'chica.png');
    $chk('una foto chica no se agranda', $r2['imagen'] !== null && $r2['imagen']['ancho'] === 640);
    if ($r2['imagen']) $subidos[] = $r2['imagen']['ruta'];
    $foto2 = $r2['imagen'];
    $rv = Guion::subir($cid, 'evidencia', $mp4, 'video/mp4', 'embalaje.mp4');
    $chk('un mp4 se guarda tal cual como video', $rv['imagen'] !== null && $rv['imagen']['mime'] === 'video/mp4' && $rv['imagen']['bytes'] === strlen($mp4), json_encode($rv));
    if ($rv['imagen']) $subidos[] = $rv['imagen']['ruta'];
    $video = $rv['imagen'];
    $chk('un mp4 que dice ser foto se detecta por la firma', ($x = Guion::subir($cid, 'evidencia', $mp4, 'image/jpeg', 'falso.jpg'))['imagen'] === null || $x['imagen']['mime'] === 'video/mp4');
    if (! empty($x['imagen'])) $subidos[] = $x['imagen']['ruta'];
    $chk('un PDF se rechaza', Guion::subir($cid, 'evidencia', '%PDF-1.4 hola', 'application/pdf', 'x.pdf')['imagen'] === null);
    $chk('una foto de más de 5 MB se rechaza', Guion::subir($cid, 'evidencia', str_repeat("\xFF\xD8\xFF", 2 * 1048576), 'image/jpeg', 'x.jpg')['imagen'] === null);
    $chk('borrar una foto que ningún paso usa', Guion::borrarFoto($cid, $foto2['ruta'])['ok'] === true && Guion::leer($cid, $foto2)[0] === null);

    echo "── guardar y menú ──\n";
    $pasos = [['tipo' => 'texto', 'texto' => 'Aquí tienes evidencia real de cómo trabajamos mi king 👑']];
    for ($k = 1; $k <= 9; $k++) $pasos[] = ['tipo' => 'foto', 'pie' => "Entrega {$k} 📦", 'imagen' => $foto1];
    $pasos[] = ['tipo' => 'video', 'pie' => 'Así embalamos cada lote', 'imagen' => $video];
    $pasos[] = ['tipo' => 'texto', 'texto' => 'Y cuando salga tu pedido te mando foto y video del paquete 🙌'];
    $g = Guion::guardar($cid, 'evidencia', ['titulo' => 'Evidencia de entregas', 'etiqueta_menu' => 'Evidencia 📸', 'posicion_menu' => 6, 'activo' => true, 'pasos' => $pasos]);
    $chk('guardado activo con 12 pasos (2 textos, 9 fotos, 1 video)', $g['activo'] && count($g['pasos']) === 12 && Guion::resumen($g) == ['pasos' => 12, 'fotos' => 9, 'videos' => 1, 'textos' => 2, 'envios' => 2], json_encode(Guion::resumen($g)));
    $chk('la foto aún usada no se puede borrar', Guion::borrarFoto($cid, $foto1['ruta'])['ok'] === false);
    $ops = Plantillas::opcionesMenu($g);
    $chk('el menú tiene 6 opciones y la 6 es ik:evidencia con la etiqueta del dueño', count($ops) === 6 && $ops[5]['id'] === 'ik:evidencia' && $ops[5]['titulo'] === 'Evidencia 📸');
    $g3 = Guion::guardar($cid, 'evidencia', ['posicion_menu' => 2]);
    $chk('en posición 2 desplaza a las demás', Plantillas::opcionesMenu($g3)[1]['id'] === 'ik:evidencia' && Plantillas::opcionesMenu($g3)[2]['id'] === 'ik:voucher');
    $cls = Intencion::clasificar('2', ['ultimo_menu' => true, 'menu_hasta' => time() + 100], Config::de($cid), ['items' => [], 'sobrantes' => []], ['guion_evidencia' => $g3]);
    $chk('Intencion lee «2» como evidencia cuando está en la posición 2', $cls['intencion'] === 'evidencia' && $cls['regla'] === 'menu_numero');
    $g = Guion::guardar($cid, 'evidencia', ['posicion_menu' => 6]);
    $apagado = Guion::activar($cid, 'evidencia', false);
    $chk('apagado: el menú vuelve a 5 y Guion::activo() es null', count(Plantillas::opcionesMenu($apagado)) === 5 && Guion::activo($cid, 'evidencia') === null);
    $g = Guion::activar($cid, 'evidencia', true);

    echo "── lo que manda (tandas de 8) ──\n";
    $e = Guion::envio($g);
    $medios = array_filter($e['respuestas'], fn ($r) => is_array($r));
    $chk('primera tanda: 8 fotos/videos, sin apertura extra (el primer paso trae «mi king») y pide «más»', count($medios) === 8 && $e['siguiente'] === 9 && end($e['respuestas']) === Guion::PIDE_MAS && $e['respuestas'][0] === $pasos[0]['texto'], json_encode(array_map(fn ($r) => is_array($r) ? '[medio]' : $r, $e['respuestas'])));
    $e2 = Guion::envio($g, $e['siguiente']);
    $m2 = array_values(array_filter($e2['respuestas'], fn ($r) => is_array($r)));
    $chk('segunda tanda: «Van más mi king», la foto 9, el video y el cierre que vuelve a la venta', $e2['respuestas'][0] === 'Van más mi king 👇' && count($m2) === 2 && $m2[1]['interactivo']['medio']['tipo'] === 'video' && end($e2['respuestas']) === Guion::CIERRE && $e2['siguiente'] === null);
    $chk('la foto va como interactivo.medio con ruta, pie, guion y paso', $m2[0]['interactivo']['medio']['ruta'] === $foto1['ruta'] && $m2[0]['interactivo']['medio']['pie'] === 'Entrega 9 📦' && $m2[0]['interactivo']['medio']['paso'] === 10);
    $sinKing = ['clave' => 'x', 'pasos' => [['tipo' => 'foto', 'pie' => '', 'imagen' => $foto1]]];
    $e3 = Guion::envio($sinKing);
    $chk('sin «mi king» en el primer paso se antepone la apertura; una foto sin pie lleva un texto de respaldo', str_contains($e3['respuestas'][0], 'mi king') && $e3['respuestas'][1]['texto'] !== '');
    $conCierre = ['clave' => 'x', 'pasos' => [['tipo' => 'texto', 'texto' => 'Mira mi king ¿Te paso el catálogo o buscas un perfume en especial?']]];
    $chk('si el dueño ya cierra con el catálogo, no se repite el cierre', count(Guion::envio($conCierre)['respuestas']) === 1);

    echo "── motor en vivo + cola en seco ──\n";
    Config::encender($cid, true);
    GlobalSetting::set("pago_wa.c{$cid}.enabled", '0');
    GlobalSetting::set("pago_wa.c{$cid}.avisar", '0');
    GlobalSetting::set("whatsapp.c{$cid}.piloto", '');
    GlobalSetting::set(WhatsApp::settingKey($cid, 'enabled'), '1');
    $vivo = fn (string $t) => Motor::responder($cid, $num, $t, ['nombre' => 'Cliente Prueba']);
    $R = $vivo('hola');
    $chk('el menú en vivo trae la opción 6', str_contains($textoDe($R), '*6.* Evidencia 📸'), $textoDe($R));
    $R = $vivo('6');
    $chk('«6» en vivo → evidencia con traza bot.guion y espera evidencia_mas', $R['intencion'] === 'evidencia' && in_array('bot.guion', array_column($R['pasos'], 'paso'), true) && ($R['sesion']['espera'] ?? null) === 'evidencia_mas', json_encode([$R['intencion'], $R['sesion']['espera'] ?? null]));
    $chk('la sesión quedó en caché con el paso siguiente', (Cache::get("bot_ik:ses:{$cid}:{$num}")['guion_desde'] ?? null) === 9);
    $chk('la traza bot.guion quedó en wa_trazas', DB::table('wa_trazas')->where('company_id', $cid)->where('paso', 'bot.guion')->exists());
    // Como hace el webhook: cada respuesta a la cola y se drena. WhatsApp en modo prueba: captura, no manda.
    foreach ($R['respuestas'] as $i => $m) {
        $inter = null;
        if (is_array($m)) { $inter = $m['interactivo'] ?? null; $m = (string) ($m['texto'] ?? ''); }
        Cola::encolar($cid, 'bot', $num, $m, 'bot:' . $num . ':prueba:' . $i, 1, $inter);
    }
    $enCola = DB::table('whatsapp_queue')->where('company_id', $cid)->where('numero', $num)->where('estado', 'pendiente')->count();
    $chk('10 mensajes en cola (texto + 8 medios + «más»)', $enCola === 10, (string) $enCola);
    if (! WhatsApp::configurado()) {
        echo "AVISO: sin servidor de WhatsApp configurado en este entorno; se omite el drenado en seco.\n";
    } else {
        WhatsApp::activarModoPrueba();
        try {
            $d = Cola::drenar(20, 0, 0, $cid, 'bot');
        } finally {
            $caps = WhatsApp::capturasDePrueba();
            WhatsApp::desactivarModoPrueba();
        }
        $chk('se drenaron 10 sin fallos (modo prueba: nada salió de verdad)', $d['enviados'] === 10 && $d['fallidos'] === 0, json_encode($d));
        $media = array_values(array_filter($caps, fn ($c) => str_contains((string) $c['ruta'], 'media') || str_contains((string) $c['ruta'], 'Media')));
        $tipos = array_map(fn ($c) => $c['cuerpo']['type'] ?? $c['cuerpo']['mediatype'] ?? null, $media);
        $chk('8 llamadas a /send/media: 8 imágenes (los binarios no se capturan, solo su tamaño)', count($media) === 8 && count(array_filter($tipos, fn ($t) => $t === 'image')) === 8, json_encode($tipos));
        $chk('el pie va como caption y el archivo lleva nombre .jpg', ($media[0]['cuerpo']['caption'] ?? '') === 'Entrega 1 📦' && str_ends_with((string) ($media[0]['cuerpo']['filename'] ?? $media[0]['cuerpo']['fileName'] ?? ''), '.jpg'));
        $chk('todas las filas quedaron «enviado»', DB::table('whatsapp_queue')->where('company_id', $cid)->where('numero', $num)->where('estado', 'enviado')->count() === 10);
        // Segunda tanda: «más» → la foto 9 y el VIDEO.
        $R = $vivo('más');
        DB::table('whatsapp_queue')->where('company_id', $cid)->where('numero', $num)->delete();
        foreach ($R['respuestas'] as $i => $m) {
            $inter = null;
            if (is_array($m)) { $inter = $m['interactivo'] ?? null; $m = (string) ($m['texto'] ?? ''); }
            Cola::encolar($cid, 'bot', $num, $m, 'bot:' . $num . ':prueba2:' . $i, 1, $inter);
        }
        WhatsApp::activarModoPrueba();
        try { $d = Cola::drenar(20, 0, 0, $cid, 'bot'); } finally { $caps = WhatsApp::capturasDePrueba(); WhatsApp::desactivarModoPrueba(); }
        $media = array_values(array_filter($caps, fn ($c) => str_contains(strtolower((string) $c['ruta']), 'media')));
        $tipos = array_map(fn ($c) => $c['cuerpo']['type'] ?? $c['cuerpo']['mediatype'] ?? null, $media);
        $chk('«más»: 1 imagen + 1 video por /send/media con type video y nombre .mp4', $R['intencion'] === 'evidencia' && $tipos === ['image', 'video'] && str_ends_with((string) ($media[1]['cuerpo']['filename'] ?? $media[1]['cuerpo']['fileName'] ?? ''), '.mp4'), json_encode([$R['intencion'], $tipos, $d]));
        $chk('tras «más» la espera se limpia', ($R['sesion']['espera'] ?? null) === null);
    }
    // Un medio cuyo archivo no existe: sale el pie como texto y la fila queda enviada con nota.
    DB::table('whatsapp_queue')->where('company_id', $cid)->where('numero', $num)->delete();
    Cola::encolar($cid, 'bot', $num, 'Pie de respaldo', null, 1, ['medio' => ['tipo' => 'foto', 'ruta' => "guiones/{$cid}/evidencia-noexiste.jpg", 'mime' => 'image/jpeg', 'pie' => 'Pie de respaldo']]);
    if (WhatsApp::configurado()) {
        WhatsApp::activarModoPrueba();
        try { $d = Cola::drenar(5, 0, 0, $cid, 'bot'); } finally { $caps = WhatsApp::capturasDePrueba(); WhatsApp::desactivarModoPrueba(); }
        $fila = DB::table('whatsapp_queue')->where('company_id', $cid)->where('numero', $num)->first();
        $chk('archivo perdido: sale el pie como texto y la fila lo anota', $d['enviados'] === 1 && $fila->estado === 'enviado' && str_contains((string) $fila->error, 'no enviado'), json_encode([$d, $fila->error ?? null]));
    }
    // Pausa entre los mensajes del bot (21-10): 4 textos seguidos NO salen en ráfaga. 3 pausas de ~1,0-1,7 s.
    DB::table('whatsapp_queue')->where('company_id', $cid)->where('numero', $num)->delete();
    foreach (range(1, 4) as $k) Cola::encolar($cid, 'bot', $num, "Mensaje {$k} mi king", 'bot:' . $num . ':pausa:' . $k, 1);
    if (WhatsApp::configurado()) {
        WhatsApp::activarModoPrueba();
        $t0 = microtime(true);
        try { $d = Cola::drenarBot(10, $cid); } finally { WhatsApp::desactivarModoPrueba(); }
        $seg = microtime(true) - $t0;
        $chk('drenarBot: 4 mensajes con ~1 s entre cada uno (3 pausas: 3-5,5 s)', $d['enviados'] === 4 && $seg >= 2.9 && $seg <= 6.5, sprintf('%.2f s · %s', $seg, json_encode($d)));
        DB::table('whatsapp_queue')->where('company_id', $cid)->where('numero', $num)->delete();
        foreach (range(1, 2) as $k) Cola::encolar($cid, 'bot', $num, "Solo {$k} mi king", 'bot:' . $num . ':sinpausa:' . $k, 1);
        WhatsApp::activarModoPrueba();
        $t0 = microtime(true);
        try { Cola::drenar(10, 0, 0, $cid, 'bot'); } finally { WhatsApp::desactivarModoPrueba(); }
        $chk('el resto de los envíos (drenar sin pausa) no cambia: sin espera', (microtime(true) - $t0) < 1.0);
    }
} finally {
    DB::rollBack();
    foreach (array_unique($subidos) as $ruta) Guion::borrarFoto($cid, $ruta);
    Cache::forget("bot_ik:ses:{$cid}:{$num}");
}
echo "\nComprobaciones: {$ok}/" . ($ok + $mal) . "\nTransacción deshecha y archivos de prueba borrados: no quedó nada.\n";
exit($mal === 0 ? 0 : 1);
