<?php
/**
 * Prueba del aprendizaje del bot de Imports King (Bot\Aprendizaje, Bot\AprendizajeGemini, Bot\Enmascarar): recolección de cada
 * señal con trazas sembradas, enmascarado, validación de la salida de Gemini, deduplicación, frase exacta en el Motor, alias,
 * exportación, aislamiento entre empresas y tope de llamadas.
 *
 * Gemini va SIMULADO (Http::fake): no sale nada a la red. Todo corre dentro de una transacción que se deshace; no envía WhatsApp.
 * Los mensajes sembrados son sintéticos (números 5199900xxxx, un LID inventado); los 6 casos reales del 21-10 entran como frases
 * ya sin datos personales.
 *
 *   docker exec -i ik_tienda_backend php tests/manual/bot_king_aprendizaje.php
 */

use App\Http\Controllers\Api\WhatsAppAprendizajeController;
use App\Support\Botica\Bot\Aprendizaje;
use App\Support\Botica\Bot\AprendizajeGemini;
use App\Support\Botica\Bot\Catalogo;
use App\Support\Botica\Bot\Config;
use App\Support\Botica\Bot\Enmascarar;
use App\Support\Botica\Bot\Motor;
use App\Support\Botica\Bot\Texto;
use App\Support\Botica\Bot\Variantes;
use App\Support\GlobalSetting;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

Variantes::fijar(0);
$cid = 2;
$otra = 99999;     // otra empresa, para el aislamiento
$ok = 0; $mal = 0;
$chk = function (string $que, bool $cond, string $extra = '') use (&$ok, &$mal) {
    $cond ? $ok++ : $mal++;
    echo sprintf("%-4s %s%s\n", $cond ? 'ok' : 'FAIL', $que, ($cond || $extra === '') ? '' : "  → {$extra}");
};
$titulo = fn (string $t) => print("\n── {$t} ──\n");

DB::beginTransaction();
try {
    if (! Aprendizaje::disponible()) { echo "Falta la migración de bot_aprendizaje (php artisan migrate).\n"; exit(2); }

    // ── escenario base: catálogo, configuración SIN Yape, bot encendido ─────────────────────────────
    DB::table('products')->where('company_id', $cid)->update(['status' => 'baja']);
    $ids = [];
    foreach ([['Hawas Ice', 88, 12], ['Khamrah', 96, 8], ['Yara', 84, 15], ['Club de Nuit Intense', 110, 6]] as $k => [$n, $pr, $st]) {
        $ids[$n] = DB::table('products')->insertGetId(['name' => $n, 'presentation' => 'Unidad x 1', 'stock' => $st, 'price' => $pr, 'cost' => 50, 'status' => 'ok',
            'company_id' => $cid, 'code' => 'APRIK-' . $k, 'created_at' => now(), 'updated_at' => now()]);
    }
    GlobalSetting::set("pago_wa.c{$cid}.enabled", '0');
    GlobalSetting::set("pago_wa.c{$cid}.avisar", '0');
    GlobalSetting::set("whatsapp.c{$cid}.piloto", '');
    Config::guardar($cid, ['negocio' => ['nombre' => 'Imports King', 'tienda_url' => 'https://tienda.imports-king.test/', 'minimo_mayorista' => 6],
        'pagos' => ['banco' => 'BCP', 'titular' => 'Titular de Prueba', 'cuenta' => '000-000-000', 'cci' => '000-000-000-000', 'yape' => '', 'plin' => ''],
        'pausa' => ['activa' => false], 'ia' => ['activa' => true, 'agente' => false, 'aprendizaje' => true]]);
    Config::encender($cid, true);
    DB::table('bot_aprendizaje')->whereIn('company_id', [$cid, $otra])->delete();
    GlobalSetting::set("bot_aprendizaje.c{$cid}.stats", '');
    Aprendizaje::olvidar($cid);

    // ═════════════════════ A. Enmascarado ═════════════════════
    $titulo('A. Enmascarado (nada de datos personales sale ni se guarda)');
    $sucio = 'hola, mi cel es 986 128 509 y el otro +51 987-654-321, mi dni 12345678, ruc 20123456789, cuenta 00219300123456789012, '
        . 'escríbeme a juan.perez@mail.com o entra a https://otra-web.com/x?id=1 y www.spam.net, soy @tonyxd147, me llamo Pedro Quispe; '
        . 'LID 34093886603398@lid; op 123456; la tienda https://tienda.imports-king.test/khamrah y pedí 780 soles aprox, 3 khamrah, 12:30';
    $mapa = [];
    $lim = Enmascarar::texto($sucio, ['nombre' => 'Carlos Mamani Ríos', 'numero' => '51986128509', 'tienda_url' => 'https://tienda.imports-king.test/'], $mapa);
    $chk('ningún celular, DNI, RUC, cuenta ni operación queda', ! preg_match('/\d(?:[ \-.]?\d){5,}/', $lim), $lim);
    $chk('ni correo, ni enlaces ajenos, ni @usuario, ni JID', ! preg_match('/@|otra-web|spam\.net|tonyxd|mail\.com/i', $lim), $lim);
    $chk('el nombre dicho al presentarse se va', ! str_contains($lim, 'Pedro') && ! str_contains($lim, 'Quispe') && str_contains($lim, '[nombre]'), $lim);
    $chk('el celular propio es CLIENTE_1 y el otro número otra etiqueta', str_contains($lim, 'CLIENTE_1') && str_contains($lim, 'CLIENTE_2'), $lim);
    $chk('el enlace de la tienda se reconoce, el ajeno no', str_contains($lim, '[enlace de la tienda]') && str_contains($lim, '[enlace]'), $lim);
    $chk('lo útil se conserva: 780 soles, 3 khamrah, 12:30', str_contains($lim, '780 soles') && str_contains($lim, '3 khamrah') && str_contains($lim, '12:30'), $lim);
    $chk('limpio() rechaza el crudo y acepta el enmascarado de frases', ! Enmascarar::limpio($sucio) && Enmascarar::limpio('me pasas tu yape para pagar') && ! Enmascarar::limpio('hola CLIENTE_1'));
    $perfil = Enmascarar::texto('Hola soy Carlos Mamani, pásame el yape', ['nombre' => 'Carlos Mamani Ríos']);
    $chk('el nombre del perfil se enmascara aunque no se presente', ! str_contains($perfil, 'Carlos') && ! str_contains($perfil, 'Mamani'), $perfil);
    $chk('«soy de Lima» y «soy revendedor» no se tocan', Enmascarar::texto('soy de Lima y soy revendedor') === 'soy de Lima y soy revendedor');
    $chk('solo los 3 últimos dígitos del cliente', Enmascarar::fin('34093886603398') === '…398' && Enmascarar::fin('51986128509') === '…509');
    $chk('la huella del cliente es estable, no revela el número y es la misma con y sin 51',
        Enmascarar::huella($cid, '51986128509') === Enmascarar::huella($cid, '986128509') && ! str_contains(Enmascarar::huella($cid, '986128509'), '986'));

    // ═════════════════════ B. Recolección ═════════════════════
    $titulo('B. Recolección de cada señal (trazas sembradas)');
    $t0 = Carbon::now()->subHours(5);
    $seq = 0;
    $msg = function (string $num, ?string $nombre, string $texto, int $min, string $tipo = 'texto') use ($cid, $t0, &$seq) {
        $wa = 'WA-APR-' . (++$seq);
        $ts = $t0->copy()->addMinutes($min)->format('Y-m-d H:i:s');
        $id = DB::table('whatsapp_inbox')->insertGetId(['company_id' => $cid, 'numero' => $num, 'nombre' => $nombre, 'texto' => $texto, 'tipo' => $tipo,
            'wa_id' => $wa, 'avisado' => true, 'recibido_at' => $ts, 'created_at' => $ts, 'updated_at' => $ts]);
        return [$id, $wa, $ts];
    };
    $tz = function (string $num, string $wa, string $paso, string $resumen, array $det, string $ts, string $tipo = 'bot', ?int $ms = null) use ($cid) {
        DB::table('wa_trazas')->insert(['company_id' => $cid, 'numero' => $num, 'wa_id' => $wa, 'tipo' => $tipo, 'paso' => $paso, 'resumen' => $resumen,
            'detalle' => json_encode($det, JSON_UNESCAPED_UNICODE), 'duracion_ms' => $ms, 'created_at' => $ts]);
    };
    $sal = function (string $num, string $texto, string $estado, string $ts, ?string $err = null, string $aviso = 'bot') use ($cid) {
        $n = preg_replace('/\D/', '', $num);
        DB::table('whatsapp_queue')->insert(['company_id' => $cid, 'aviso' => $aviso, 'numero' => $n, 'texto' => $texto, 'estado' => $estado, 'error' => $err,
            'created_at' => Carbon::parse($ts)->addSeconds(2), 'updated_at' => $ts]);
    };
    $turno = function (string $num, ?string $nombre, string $texto, int $min, array $bot, ?string $resp = null, string $estado = 'enviado', ?string $err = null) use ($msg, $tz, $sal) {
        [$id, $wa, $ts] = $msg($num, $nombre, $texto, $min);
        if (isset($bot['intencion'])) $tz($num, $wa, 'bot.intencion', $bot['intencion'] . ' (' . ($bot['como'] ?? 'regla') . ')', ['intencion' => $bot['intencion'], 'confianza' => $bot['conf'] ?? 0.95, 'como' => $bot['como'] ?? 'regla', 'regla_interna' => 'x', 'productos' => []], $ts, 'bot', 3);
        if (isset($bot['regla'])) $tz($num, $wa, 'bot.regla', 'Regla ' . $bot['regla'], ['regla' => $bot['regla']], $ts);
        if (isset($bot['reconduce'])) $tz($num, $wa, 'bot.reconduce', 'reconduce', ['motivo' => $bot['reconduce'], 'estado' => 'sin_pedido', 'intento' => 1, 'fuente' => 'ninguna'], $ts);
        if (isset($bot['emb'])) $tz($num, $wa, 'bot.embedding', 'sombra', ['embedding' => $bot['emb'][0], 'confianza' => $bot['emb'][1], 'reglas' => $bot['intencion'], 'coincide' => false], $ts);
        if (isset($bot['deriva'])) $tz($num, $wa, 'bot.deriva', $bot['deriva'], ['motivo' => $bot['deriva']], $ts);
        if (isset($bot['silencio'])) $tz($num, $wa, 'bot.silencio', 'asentimiento', ['regla' => 'asentimiento'], $ts);
        if (isset($bot['intencion']) || isset($bot['silencio'])) $tz($num, $wa, 'bot.verificador', 'ok', ['violaciones' => []], $ts);
        if ($resp !== null) $sal($num, $resp, $estado, $ts, $err);
        return [$id, $wa, $ts];
    };

    // Los 6 casos reales del 21-10 (frases sin datos personales) + las demás señales.
    $A = '51999000101'; $B = '51999000102'; $C = '51999000103'; $D = '51999000104'; $E = '51999000105'; $F = '51999000106'; $G = '51999000107'; $H = '51999000108';
    $I = '51999000109'; $J = '51999000110'; $K = '51999000111'; $L = '51999000112'; $LID = '77712345678901'; $PII = '51999000113';
    $mensajes = [];
    // 1. «¿me pasas el Yape?» → el bot lo tomó por orden_estado (sin señal dura: lo juzga Gemini) + falta el Yape en la configuración
    $mensajes['yape'] = $turno($A, 'Cliente Uno', 'hola, ¿me pasas el número de Yape para pagar mi pedido?', 10, ['intencion' => 'orden_estado', 'regla' => '§10.5'], 'Para ver tu orden mi king, pásame tu código OV01-…');
    // 2. «ya mi rey» → charla → reconducción
    $mensajes['rey'] = $turno($B, 'Cliente Dos', 'ya mi rey', 20, ['intencion' => 'charla', 'reconduce' => 'charla'], 'Jaja mi king 😄 ¿Qué perfume te llevo?');
    // 3 y 4. «pediré cerca a. un k» y «780 soles aprox» → mayorista_minimo con baja confianza
    $mensajes['cerca'] = $turno($C, 'Cliente Tres', 'pediré cerca a. un k', 30, ['intencion' => 'mayorista_minimo', 'conf' => 0.7, 'regla' => '§10.2'], 'El mínimo mayorista es de 6 unidades mi king.');
    $mensajes['780'] = $turno($C, 'Cliente Tres', '780 soles aprox', 33, ['intencion' => 'mayorista_minimo', 'conf' => 0.75, 'regla' => '§10.2'], 'Desde 6 unidades ya es mayorista mi king.');
    // 5. «ahora te envío» → desconocido
    $mensajes['envio'] = $turno($D, 'Cliente Cuatro', 'ahora te envío', 40, ['intencion' => 'desconocido', 'reconduce' => 'desconocido'], 'Aquí estoy mi king 👑 ¿qué perfume buscas?');
    // 6. LID: escribe y no recibe nada (sin trazas ni cola)
    $mensajes['lid'] = $msg($LID, 'tonyxd', 'buenas, quiero 2 khamrah', 50);
    // 7. «ok a ver» respondido con «Aquí estoy…» (desconocido + reconduce) y misma respuesta repetida a la misma persona
    $mensajes['okver0'] = $turno($E, 'Cliente Cinco', 'quiero info', 60, ['intencion' => 'desconocido', 'reconduce' => 'desconocido'], 'Aquí estoy mi king 👑 ¿qué perfume buscas?');
    $mensajes['okver'] = $turno($E, 'Cliente Cinco', 'ok a ver', 66, ['intencion' => 'desconocido', 'reconduce' => 'desconocido'], 'Aquí estoy mi king 👑 ¿qué perfume buscas?');
    // 8. respuesta preparada pero la cola la descartó (piloto)
    $mensajes['piloto'] = $turno($F, 'Cliente Seis', 'cuanto sale el hawas ice', 70, ['intencion' => 'precio_consulta', 'regla' => '§10.1'], 'El Hawas Ice está a S/ 88 mi king.', 'descartado', 'Piloto: solo se envía a los números de prueba');
    // 9. el e5 opina distinto de las reglas
    $mensajes['emb'] = $turno($G, 'Cliente Siete', 'como se si es original', 80, ['intencion' => 'como_funciona', 'emb' => ['confianza_', 0.82]], 'Comprar es fácil mi king: entra a la tienda.');
    DB::table('wa_trazas')->where('wa_id', $mensajes['emb'][1])->where('paso', 'bot.embedding')->update(['detalle' => json_encode(['embedding' => 'confianza', 'confianza' => 0.82, 'reglas' => 'como_funciona', 'coincide' => false])]);
    // 10. el cliente repite casi lo mismo y luego dice «?»
    $mensajes['rep1'] = $turno($H, 'Cliente Ocho', 'tienes alguna promo de fin de mes', 90, ['intencion' => 'stock_lista', 'regla' => '§10.8'], 'Mira nuestro catálogo mi king: https://tienda.imports-king.test/');
    $mensajes['rep2'] = $turno($H, 'Cliente Ocho', '?', 93, ['intencion' => 'desconocido'], 'Aquí estoy mi king 👑');
    // 11. falta en la configuración
    $mensajes['falta'] = $turno($I, 'Cliente Nueve', 'tienen link del grupo', 100, ['intencion' => 'como_funciona', 'deriva' => 'falta en la configuración: grupo_link'], 'Déjame confirmarlo con el asesor y te aviso mi king.');
    // 12. intención sin respuesta
    $mensajes['sinresp'] = $turno($J, 'Cliente Diez', 'quiero hablar del tema de siempre', 110, ['intencion' => 'desconocido', 'deriva' => 'intención sin respuesta: x'], 'Déjame confirmarlo con el asesor y te aviso mi king.');
    // 13. captura sin lectura de la IA
    [$idc, $wac, $tsc] = $msg($K, 'Cliente Once', '', 120, 'imagen');
    $tz($K, $wac, 'captura.leida', 'Captura recibida; la IA no la pudo leer', ['es_pago' => null, 'lectura' => 'sin IA · local'], $tsc, 'pago');
    // 14. cola con error
    $mensajes['colaerr'] = $turno($L, 'Cliente Doce', 'hola tienes yara', 130, ['intencion' => 'stock_consulta', 'regla' => '§10.1'], 'Sí mi king, el Yara está a S/ 84.', 'error', 'cURL error 28');
    // 15. mensaje con TODOS los datos personales
    $mensajes['pii'] = $turno($PII, 'Pedro Quispe Huamán', 'mi cel es 986 128 509, dni 12345678, cuenta 00219300123456789012, juan.perez@mail.com, www.otra.com/x, soy @tonyxd147, me llamo Pedro Quispe no se que hacer', 140,
        ['intencion' => 'desconocido', 'reconduce' => 'desconocido'], 'Aquí estoy Pedro mi king 👑 ¿qué perfume buscas?');
    // 16. una frase bien entendida (no debe generar caso salvo auditoría)
    $mensajes['bien'] = $turno('51999000114', 'Cliente Quince', 'tienes hawas ice?', 150, ['intencion' => 'stock_consulta', 'regla' => '§10.1'], 'Sí mi king, el Hawas Ice está a S/ 88.');
    // 17. silencio a propósito (asentimiento) y mensaje recién llegado (no vence la ventana)
    $mensajes['silencio'] = $turno('51999000115', 'Cliente Dieciséis', 'ok', 160, ['intencion' => 'desconocido', 'silencio' => 1], null);
    $reciente = DB::table('whatsapp_inbox')->insertGetId(['company_id' => $cid, 'numero' => '51999000116', 'nombre' => 'x', 'texto' => 'hola buenas', 'tipo' => 'texto', 'wa_id' => 'WA-APR-RECIENTE',
        'avisado' => true, 'recibido_at' => now()->subMinutes(1), 'created_at' => now()->subMinutes(1), 'updated_at' => now()]);
    // 18. otra empresa: no debe mezclarse
    DB::table('whatsapp_inbox')->insert(['company_id' => $otra, 'numero' => '51999000199', 'nombre' => 'x', 'texto' => 'ya mi rey', 'tipo' => 'texto', 'wa_id' => 'WA-APR-OTRA', 'avisado' => true,
        'recibido_at' => $t0->copy()->addMinutes(20), 'created_at' => $t0, 'updated_at' => $t0]);
    DB::table('wa_trazas')->insert(['company_id' => $otra, 'numero' => '51999000199', 'wa_id' => 'WA-APR-OTRA', 'tipo' => 'bot', 'paso' => 'bot.reconduce', 'resumen' => 'x', 'detalle' => '{}', 'created_at' => $t0->copy()->addMinutes(20)]);

    $desde = Carbon::now()->subDay();
    $casos = Aprendizaje::recolectar($cid, $desde);
    $por = fn (string $texto, ?string $senal = null) => array_values(array_filter($casos, fn ($c) => str_contains(Texto::norm($c['texto']), Texto::norm($texto)) && ($senal === null || $c['senal'] === $senal)));
    $sen = fn (string $texto) => implode(',', array_map(fn ($c) => $c['senal'], $por($texto)));
    $chk('«ya mi rey» → reconduce', count($por('ya mi rey', 'reconduce')) === 1, $sen('ya mi rey'));
    $chk('«pediré cerca a. un k» → baja_confianza', count($por('cerca a', 'baja_confianza')) === 1, $sen('cerca a'));
    $chk('«780 soles aprox» → baja_confianza', count($por('780 soles', 'baja_confianza')) === 1, $sen('780 soles'));
    $chk('«ahora te envío» → desconocido', count($por('ahora te envio', 'desconocido')) === 1, $sen('ahora te envio'));
    $chk('«ok a ver» → desconocido y respuesta repetida', count($por('ok a ver', 'desconocido')) === 1 && in_array('respuesta_repetida', $por('ok a ver', 'desconocido')[0]['senales'] ?? [], true), $sen('ok a ver'));
    $chk('«¿me pasas el Yape…?» no tiene señal dura: entra a la muestra de auditoría', count($por('de yape para pagar', 'auditoria')) === 1, $sen('de yape para pagar'));
    $d = array_values(array_filter($casos, fn ($c) => $c['tipo'] === 'dato_faltante' && $c['hash'] === sha1('config|pagos.yape')));
    $chk('falta el Yape en la configuración → dato_faltante (mecánico, sin Gemini)', count($d) >= 1 && ! empty($d[0]['mecanico']) && ($d[0]['sugerencia']['dato_faltante'] ?? '') === 'pagos.yape');
    $h = array_values(array_filter($casos, fn ($c) => $c['senal'] === 'hueco' && ($c['lo_que_hizo']['causa'] ?? '') === 'lid_sin_celular'));
    $chk('la persona con LID sin respuesta → hueco lid_sin_celular, mostrada como …901', count($h) === 1 && $h[0]['fin'] === '…901' && $h[0]['tipo'] === 'sin_respuesta', json_encode(array_map(fn ($c) => [$c['senal'], $c['lo_que_hizo']['causa'] ?? ''], $casos)));
    $chk('respuesta descartada por el piloto → hueco cola_descartado_piloto', count(array_filter($casos, fn ($c) => ($c['lo_que_hizo']['causa'] ?? '') === 'cola_descartado_piloto')) === 1);
    $chk('envío con error en la cola → hueco cola_error', count(array_filter($casos, fn ($c) => ($c['lo_que_hizo']['causa'] ?? '') === 'cola_error')) === 1);
    $chk('e5 que difiere con ≥ 0,6 → embedding_difiere', count($por('como se si es original', 'embedding_difiere')) === 1, $sen('como se si es original'));
    $chk('el cliente insiste («?») → el turno anterior sale con la señal repite', count($por('promo de fin de mes', 'repite')) === 1, $sen('promo de fin de mes'));
    $chk('derivación por intención sin respuesta → derivacion', count($por('tema de siempre', 'derivacion')) === 1, $sen('tema de siempre'));
    $chk('«falta en la configuración: grupo_link» → dato_faltante, no una señal de comprensión', count($por('link del grupo', 'config')) === 1 && $por('link del grupo', 'config')[0]['tipo'] === 'dato_faltante');
    $chk('captura sin lectura de la IA → caso agregado, sin imagen', count(array_filter($casos, fn ($c) => $c['senal'] === 'captura_sin_lectura')) === 1);
    $chk('silencio a propósito, mensaje reciente, frase bien entendida y otra empresa NO generan casos',
        ! count($por('hola buenas')) && count($por('tienes hawas ice', 'desconocido')) === 0 && count($por('tienes hawas ice', 'reconduce')) === 0 && ! array_filter($casos, fn ($c) => $c['msg_id'] === $mensajes['silencio'][0]));
    $chk('ninguna otra empresa entra en la recolección', ! array_filter($casos, fn ($c) => str_contains($c['hash'], 'otra')) && count($por('ya mi rey')) === 1);
    $pii = array_values(array_filter($casos, fn ($c) => $c['msg_id'] === $mensajes['pii'][0] && $c['senal'] === 'desconocido'));
    $todoJson = json_encode(array_map(fn ($c) => array_diff_key($c, array_flip(['hash', 'cliente', 'msg_id', 'at'])), $casos), JSON_UNESCAPED_UNICODE);
    $chk('el caso con datos personales se guarda enmascarado', count($pii) === 1 && Enmascarar::limpio(preg_replace('/\[(?:DNI|NUM|nombre|correo|usuario|enlace)\]|CLIENTE_\d/', '', $pii[0]['texto'])), $pii[0]['texto'] ?? '');
    $chk('en NINGÚN caso queda un número, un nombre, un correo o una URL ajena',
        ! preg_match('/\d(?:[ \-.]?\d){5,}/', $todoJson) && ! preg_match('/Pedro|Quispe|juan\.perez|tonyxd|otra\.com|98612|51999|7771234/', $todoJson), '');
    $chk('del cliente solo los 3 últimos dígitos', $pii && $pii[0]['fin'] === '…113');
    $ctxPii = $pii[0]['contexto'] ?? [];
    $chk('el contexto lleva los turnos previos (máx. 4) y la respuesta del bot sin el nombre', count($ctxPii) <= 4 && ! str_contains(json_encode($pii[0]['lo_que_hizo']), 'Pedro'), json_encode($pii[0]['lo_que_hizo']));
    $okver = $por('ok a ver', 'desconocido')[0] ?? null;
    $chk('lo que hizo el bot: intención, respuesta enmascarada y turnos previos', $okver && ($okver['lo_que_hizo']['intencion'] ?? '') === 'desconocido' && str_contains($okver['lo_que_hizo']['respuesta'] ?? '', 'Aquí estoy') && count($okver['contexto']) === 2, json_encode($okver['contexto'] ?? null));

    // ═════════════════════ C. Gemini simulado: privacidad del prompt y validación de la salida ═════════════════════
    $titulo('C. Análisis con Gemini simulado');
    // Casos de validación sembrados aparte (cada uno es un «desconocido» con una palabra clave que dispara una salida del modelo simulado).
    $kw = ['zzinventa' => 'quiero algo zzinventa', 'zzcifra' => 'dame zzcifra', 'zzpago' => 'ya pague zzpago', 'zzsinking' => 'y entonces zzsinking', 'zzdatos' => 'mira zzdatos',
        'zzpocas' => 'oye zzpocas', 'zzentendio' => 'pasa zzentendio', 'zzdato' => 'necesito zzdato', 'zzalias' => 'tienen el cdn2 zzalias'];
    $min = 170;
    foreach ($kw as $k => $texto) { $turno('5199900' . str_pad((string) (200 + $min), 4, '0', STR_PAD_LEFT), 'Persona Prueba', $texto, $min, ['intencion' => 'desconocido', 'reconduce' => 'desconocido'], 'Aquí estoy mi king'); $min += 1; }

    $cuerpos = [];
    $llamadasFake = 0;
    $fake = function ($req) use (&$cuerpos, &$llamadasFake) {
        $llamadasFake++;
        $cuerpos[] = $req->body();
        $b = json_decode($req->body(), true);
        $u = (string) ($b['contents'][0]['parts'][0]['text'] ?? '');
        $casos = json_decode(substr($u, strpos($u, "\n") + 1), true) ?: [];
        $salida = [];
        foreach ($casos as $c) {
            $t = Texto::norm((string) $c['mensaje_del_cliente']);
            $r = ['id' => $c['id'], 'entendido' => false, 'tipo' => 'frase_intencion', 'intencion_correcta' => 'charla', 'frases_equivalentes' => ['listo gracias', 'ya entendi', 'ok perfecto', 'dale gracias'],
                'motivo' => 'prueba simulada', 'respuesta_recomendada' => null, 'dato_faltante' => null, 'alias' => null, 'confianza' => 0.8];
            if (str_contains($t, 'yape')) $r = array_merge($r, ['intencion_correcta' => 'pago_datos', 'frases_equivalentes' => ['me pasas tu yape', 'a que numero yapeo', 'cual es tu yape para pagar', 'pasame el yape pe'], 'dato_faltante' => 'pagos.yape', 'motivo' => 'Pidió el Yape y el bot lo tomó por una consulta de orden.']);
            elseif (str_contains($t, 'ya mi rey')) $r = array_merge($r, ['intencion_correcta' => 'silencio', 'frases_equivalentes' => ['ya mi rey', 'ya rey', 'ya mi king', 'listo mi rey'], 'motivo' => 'Es un acuse: no hay nada que contestar.']);
            elseif (str_contains($t, 'cerca a')) $r = array_merge($r, ['intencion_correcta' => 'stock_consulta', 'frases_equivalentes' => ['pediria como mil', 'voy a llevar bastante', 'quiero llevar harto', 'llevaria cerca de mil'], 'motivo' => 'Habla de cuánto va a comprar, no del mínimo.']);
            elseif (str_contains($t, '780 soles')) $r = array_merge($r, ['intencion_correcta' => 'stock_consulta', 'frases_equivalentes' => ['mi presupuesto es de unos 800', 'tengo como 800 soles', 'puedo gastar unos 800', 'invertiria unos 800'], 'motivo' => 'Dice su presupuesto.']);
            elseif (str_contains($t, 'zzinventa')) $r['intencion_correcta'] = 'intencion_que_no_existe';
            elseif (str_contains($t, 'zzcifra')) $r = array_merge($r, ['intencion_correcta' => 'precio_consulta', 'respuesta_recomendada' => 'Claro mi king, cuesta S/ 123.45 cada uno.']);
            elseif (str_contains($t, 'zzpago')) $r = array_merge($r, ['intencion_correcta' => 'orden_estado', 'respuesta_recomendada' => 'Listo mi king, tu pago está confirmado.']);
            elseif (str_contains($t, 'zzsinking')) $r = array_merge($r, ['intencion_correcta' => 'gracias', 'respuesta_recomendada' => 'Claro, con gusto te ayudo.']);
            elseif (str_contains($t, 'zzdatos')) $r = array_merge($r, ['intencion_correcta' => 'gracias', 'frases_equivalentes' => ['llama al 987654321', 'escribe a a@b.com', 'mi dni es 12345678', 'ok gracias', 'listo gracias', 'dale gracias', 'ya gracias']]);
            elseif (str_contains($t, 'zzpocas')) $r = array_merge($r, ['intencion_correcta' => 'gracias', 'frases_equivalentes' => ['gracias']]);
            elseif (str_contains($t, 'zzentendio')) $r = array_merge($r, ['entendido' => true, 'intencion_correcta' => null, 'frases_equivalentes' => []]);
            elseif (str_contains($t, 'zzdato')) $r = array_merge($r, ['tipo' => 'dato_faltante', 'intencion_correcta' => 'envio_info', 'dato_faltante' => 'campo.que.no.existe']);
            elseif (str_contains($t, 'zzalias')) $r = array_merge($r, ['tipo' => 'alias_perfume', 'intencion_correcta' => 'stock_consulta', 'alias' => ['alias' => 'cdn2', 'producto' => 'Club de Nuit Intense']]);
            $salida[] = $r;
        }
        return Http::response(['candidates' => [['content' => ['parts' => [['text' => json_encode(['casos' => $salida], JSON_UNESCAPED_UNICODE)]]]]], 'usageMetadata' => ['totalTokenCount' => 1500]], 200);
    };
    Http::preventStrayRequests();
    Http::fake(['generativelanguage.googleapis.com/*' => $fake]);
    putenv('GEMINI_API_KEY=clave-de-prueba'); $_ENV['GEMINI_API_KEY'] = 'clave-de-prueba'; $_SERVER['GEMINI_API_KEY'] = 'clave-de-prueba';

    $r1 = Aprendizaje::analizar($cid, $desde, 40);
    echo '   resultado: ' . json_encode(array_diff_key($r1, ['aviso' => 1]), JSON_UNESCAPED_UNICODE) . "\n";
    $chk('hubo llamadas a Gemini (simulado) y nada de red real', $llamadasFake >= 1 && $r1['llamadas'] === $llamadasFake, json_encode($r1));
    $chk('anota tokens y ms', $r1['tokens'] === 1500 * $r1['llamadas'] && $r1['ms'] >= 0);
    // Lo que viaja, ya decodificado (el cliente HTTP escapa los acentos en el JSON).
    $todo = implode("\n", array_map(function ($b) { $j = json_decode($b, true); return json_encode($j, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES); }, $cuerpos));
    $chk('PRIVACIDAD: el cuerpo enviado no trae ninguna secuencia de 6+ dígitos', ! preg_match('/\d(?:[ \-.]?\d){5,}/', $todo), '');
    $chk('PRIVACIDAD: ni correos, ni @usuarios, ni URLs, ni LID', ! preg_match('/@|https?:|www\.|otra\.com/i', $todo), '');
    $chk('PRIVACIDAD: ni el nombre del perfil ni lo que se presentó', ! preg_match('/Pedro|Quispe|Huam[aá]n|juan\.perez|tonyxd/i', $todo), '');
    $chk('PRIVACIDAD: ni los números de los clientes sembrados', ! preg_match('/51999000|7771234|98612|12345678/', $todo), '');
    $chk('el prompt lleva las intenciones oficiales, el modelo de venta, las reglas de la casa y solo NOMBRES de perfumes (sin precios)',
        str_contains($todo, 'pago_datos') && str_contains($todo, 'Reglas de la casa') && str_contains($todo, 'Club de Nuit Intense') && ! str_contains($todo, '"price"') && ! str_contains($todo, 'S/ 110'), '');
    $chk('el prompt prohíbe inventar cifras y confirmar pagos', str_contains($todo, 'NUNCA inventes cifras') && str_contains($todo, 'Jamás digas'));

    $row = fn (string $texto, string $senal) => DB::table('bot_aprendizaje')->where('company_id', $cid)->where('senal', $senal)->whereRaw('LOWER(texto_cliente) LIKE ?', ['%' . $texto . '%'])->first();
    $sug = fn ($r) => $r ? json_decode((string) $r->sugerencia, true) : null;
    $y = $row('de yape para pagar', 'auditoria');
    $chk('«Yape» (auditoría, Gemini dice que falló) → guardado con intención pago_datos y 4 frases', $y && ($sug($y)['intencion'] ?? '') === 'pago_datos' && count($sug($y)['frases']) === 4, json_encode($sug($y)));
    $chk('la sugerencia trae el dato faltante pagos.yape', ($sug($y)['dato_faltante'] ?? '') === 'pagos.yape');
    $chk('«ya mi rey» → silencio con 4 frases', ($sug($row('ya mi rey', 'reconduce'))['intencion'] ?? '') === 'silencio');
    $chk('«cerca a» (baja confianza, Gemini dice que falló) se guarda con sugerencia', ($sug($row('cerca a', 'baja_confianza'))['intencion'] ?? '') === 'stock_consulta');
    $chk('la sugerencia dice quién la dio: modelo y confianza', $y && $y->modelo !== null && ($sug($y)['confianza'] ?? 0) > 0);
    $v = fn (string $k) => $sug($row($k, 'desconocido'));
    $chk('VALIDACIÓN: una intención inventada se rechaza (el caso queda sin sugerencia)', $row('zzinventa', 'desconocido') && $v('zzinventa') === null && (json_decode((string) $row('zzinventa', 'desconocido')->meta, true)['intentos'] ?? 0) === 1);
    $chk('VALIDACIÓN: una respuesta con cifra inventada se descarta, lo demás se queda', $v('zzcifra') && $v('zzcifra')['respuesta'] === null && $v('zzcifra')['intencion'] === 'precio_consulta', json_encode($v('zzcifra')));
    $chk('VALIDACIÓN: una respuesta con «pago confirmado» se descarta', $v('zzpago') && $v('zzpago')['respuesta'] === null);
    $chk('VALIDACIÓN: una respuesta sin «mi king» se descarta', $v('zzsinking') && $v('zzsinking')['respuesta'] === null);
    $chk('VALIDACIÓN: las frases con teléfono, correo o DNI se descartan', $v('zzdatos') && ! array_filter($v('zzdatos')['frases'], fn ($f) => preg_match('/\d{4,}|@/', $f)) && count($v('zzdatos')['frases']) === 4, json_encode($v('zzdatos')['frases'] ?? null));
    $chk('VALIDACIÓN: menos de 3 frases → se rechaza', $row('zzpocas', 'desconocido') && $v('zzpocas') === null);
    $chk('VALIDACIÓN: dato faltante desconocido se descarta', $v('zzdato') && $v('zzdato')['dato_faltante'] === null);
    $chk('si Gemini dice que el bot sí entendió, el caso duro se guarda marcado así', $v('zzentendio') && $v('zzentendio')['bot_entendio'] === true);
    $al = $v('zzalias');
    $chk('alias de perfume: producto del catálogo resuelto a su id', $al && ($al['alias']['producto_id'] ?? 0) === $ids['Club de Nuit Intense'] && $al['alias']['alias'] === 'cdn2', json_encode($al));

    // ═════════════════════ D. Deduplicación y veces ═════════════════════
    $titulo('D. Deduplicación: el mismo mensaje no suma dos veces; otro cliente con la misma frase, sí');
    $antes = DB::table('bot_aprendizaje')->where('company_id', $cid)->count();
    $veces0 = (int) $row('ya mi rey', 'reconduce')->veces;
    $llam0 = $llamadasFake;
    $r2 = Aprendizaje::analizar($cid, $desde, 40);
    $chk('segunda corrida sin mensajes nuevos: ni casos ni veces nuevos', DB::table('bot_aprendizaje')->where('company_id', $cid)->count() === $antes && (int) $row('ya mi rey', 'reconduce')->veces === $veces0 && $r2['nuevos'] === 0, json_encode($r2));
    $chk('y no vuelve a pedir lo que ya tiene sugerencia (solo reintenta los rechazados)', $llamadasFake - $llam0 <= 1, 'llamadas: ' . ($llamadasFake - $llam0));
    $turno('51999000301', 'Otra Persona', 'Ya mi rey!!', 175, ['intencion' => 'charla', 'reconduce' => 'charla'], 'Jaja mi king 😄');
    $turno('51999000301', 'Otra Persona', 'ya mi rey', 176, ['intencion' => 'charla', 'reconduce' => 'charla'], 'Jaja mi king 😄 ¿Qué perfume?');
    Aprendizaje::analizar($cid, $desde, 40);
    $yr = $row('ya mi rey', 'reconduce');
    $chk('otro cliente con la misma frase: veces = 2 (clientes distintos, no mensajes) y la misma fila', (int) $yr->veces === 2 && DB::table('bot_aprendizaje')->where('company_id', $cid)->where('senal', 'reconduce')->whereRaw("LOWER(texto_cliente) LIKE '%ya mi rey%'")->count() === 1, (string) $yr->veces);
    $meta = json_decode((string) $yr->meta, true);
    $chk('se guardan los últimos 3 dígitos y una huella, nunca el número', count($meta['cliente_fin']) === 2 && str_starts_with($meta['cliente_fin'][0], '…') && ! str_contains(json_encode($meta), '51999000'), json_encode($meta));
    $mec = DB::table('bot_aprendizaje')->where('company_id', $cid)->where('hash', sha1('config|pagos.yape'))->first();
    $chk('el dato faltante del Yape se cuenta por mensajes (los que lo pidieron)', $mec && (int) $mec->veces >= 1);

    // ═════════════════════ E. Topes ═════════════════════
    $titulo('E. Tope de llamadas y de casos');
    for ($i = 0; $i < 32; $i++) $turno('5199977' . str_pad((string) $i, 4, '0', STR_PAD_LEFT), 'X', "frase rara numero {$i} abcd" . str_repeat('x', $i % 3), 180 + $i, ['intencion' => 'desconocido', 'reconduce' => 'desconocido'], 'Aquí estoy mi king');
    $llam1 = $llamadasFake;
    $r3 = Aprendizaje::analizar($cid, $desde, 40, ['max_llamadas' => 1]);
    $chk('tope por corrida: con max_llamadas=1 hace UNA llamada y avisa', $r3['llamadas'] === 1 && $llamadasFake - $llam1 === 1 && str_contains((string) $r3['aviso'], 'Tope'), json_encode($r3));
    $chk('en un lote van como máximo 15 casos', $r3['enviados'] <= Aprendizaje::LOTE, (string) $r3['enviados']);
    GlobalSetting::set("bot_aprendizaje.c{$cid}.stats", json_encode(['dia' => ['fecha' => Carbon::now('America/Lima')->toDateString(), 'llamadas' => Aprendizaje::MAX_LLAMADAS_DIA, 'tokens' => 1, 'ms' => 1], 'total' => []]));
    $llam2 = $llamadasFake;
    $r4 = Aprendizaje::analizar($cid, $desde, 40);
    $chk('tope por día: con el cupo gastado no se llama a Gemini', $llamadasFake === $llam2 && $r4['llamadas'] === 0 && str_contains((string) $r4['aviso'], 'día'), json_encode($r4));
    GlobalSetting::set("bot_aprendizaje.c{$cid}.stats", '');
    $r5 = Aprendizaje::analizar($cid, $desde, 40, ['sin_gemini' => true]);
    $chk('sin_gemini: guarda los casos y no llama a nadie', $r5['llamadas'] === 0);
    $sinClave = null;
    putenv('GEMINI_API_KEY='); $_ENV['GEMINI_API_KEY'] = ''; $_SERVER['GEMINI_API_KEY'] = ''; putenv('GEMINI_API_KEY_FALLBACK='); $_ENV['GEMINI_API_KEY_FALLBACK'] = ''; $_SERVER['GEMINI_API_KEY_FALLBACK'] = '';
    $llam3 = $llamadasFake;
    $r6 = Aprendizaje::analizar($cid, $desde, 40);
    $chk('sin clave de Gemini: no lanza, no llama y lo dice', $llamadasFake === $llam3 && $r6['error'] === null && str_contains((string) $r6['aviso'], 'clave'), json_encode($r6));
    putenv('GEMINI_API_KEY=clave-de-prueba'); $_ENV['GEMINI_API_KEY'] = 'clave-de-prueba'; $_SERVER['GEMINI_API_KEY'] = 'clave-de-prueba';
    Http::swap(new \Illuminate\Http\Client\Factory()); Http::preventStrayRequests();
    Http::fake(['generativelanguage.googleapis.com/*' => Http::sequence()->push('{"error":{"message":"alta demanda"}}', 503)->push('{"error":{"message":"alta demanda"}}', 503)
        ->push('{"error":{"message":"alta demanda"}}', 503)->push('{"error":{"message":"alta demanda"}}', 503)->push('no es json', 200)->whenEmpty(Http::response('{"error":{"message":"x"}}', 500))]);
    $turno('51999000401', 'Y', 'caso para ver la caida zzcaida', 215, ['intencion' => 'desconocido', 'reconduce' => 'desconocido'], 'Aquí estoy mi king');
    $r7 = Aprendizaje::analizar($cid, $desde, 5);
    $chk('Gemini caído (503/503/…): no lanza, el caso sigue pendiente y sin sugerencia', $r7['sugeridos'] === 0 && $r7['error'] !== null && $r7['rechazados'] >= 1, json_encode($r7));
    Http::swap(new \Illuminate\Http\Client\Factory()); Http::preventStrayRequests();
    Http::fake(['generativelanguage.googleapis.com/*' => $fake]);

    // ═════════════════════ F. Lo aprobado: frase exacta en el Motor ═════════════════════
    $titulo('F. Aplicar lo aprobado: frase exacta (Motor)');
    $reyId = (int) $row('ya mi rey', 'reconduce')->id;
    $yapeId = (int) $y->id;
    $chk('antes de aprobar, el Motor no la conoce', Aprendizaje::frase($cid, 'ya mi rey') === null);
    $c1 = Aprendizaje::actualizar($cid, $reyId, ['estado' => 'aprobada'], 'Dueño de prueba');
    $chk('aprobar: queda aprobada, con quién y cuándo', $c1['estado'] === 'aprobada' && $c1['revisado_por'] === 'Dueño de prueba' && $c1['revisado_at'] !== null);
    $chk('la frase aprobada se encuentra con el texto normalizado idéntico', ((Aprendizaje::frase($cid, 'YA mi REY!!') ?? [])['intencion'] ?? '') === 'silencio' && Aprendizaje::frase($cid, 'Ya, mi rey') !== null);
    $chk('una frase PARECIDA no cuenta (ni «ya mi reyy», ni «ya mi rey gracias»)', Aprendizaje::frase($cid, 'ya mi reyy') === null && Aprendizaje::frase($cid, 'ya mi rey gracias') === null);
    $chk('las frases equivalentes aprobadas también valen, exactas', Aprendizaje::frase($cid, 'listo mi rey') !== null);

    $vivo = fn (string $t, string $num = '51999000501', array $ctx = []) => Motor::responder($cid, $num, $t, $ctx + ['nombre' => 'Prueba', 'wa_id' => 'WA-VIVO-' . md5($t . microtime())]);
    Cache::forget("bot_ik:ses:{$cid}:51999000501");
    $Rv = $vivo('ya mi rey');
    $chk('el Motor la usa: silencio (no contesta) con la regla aprendida', $Rv['intencion'] === 'silencio' && $Rv['respuestas'] === [], json_encode($Rv['respuestas']));
    $tr = DB::table('wa_trazas')->where('company_id', $cid)->where('numero', '51999000501')->where('paso', 'bot.aprendizaje')->first();
    $chk('deja la traza bot.aprendizaje con el id del caso', $tr && str_contains($tr->resumen, "#{$reyId}") && (json_decode((string) $tr->detalle, true)['id'] ?? 0) === $reyId, $tr->resumen ?? 'sin traza');
    $Rp = $vivo('ya mi reyy', '51999000502');
    $chk('una frase parecida NO la usa (sigue el flujo de siempre, sin traza de aprendizaje)',
        ! DB::table('wa_trazas')->where('company_id', $cid)->where('numero', '51999000502')->where('paso', 'bot.aprendizaje')->exists(), json_encode($Rp['respuestas']));

    // pago_datos aprendido: el Motor responde con la plantilla de pago
    $c2 = Aprendizaje::actualizar($cid, $yapeId, ['estado' => 'aprobada']);
    $Ry = $vivo('cual es tu yape para pagar', '51999000503');
    $chk('«cual es tu yape para pagar» (frase equivalente aprobada) → pago_datos con la plantilla de pago', $Ry['intencion'] === 'pago_datos' && str_contains(implode(' ', array_map(fn ($m) => is_array($m) ? $m['texto'] : $m, $Ry['respuestas'])), '000-000-000'), json_encode($Ry['respuestas']));
    $chk('trae su traza bot.aprendizaje', DB::table('wa_trazas')->where('company_id', $cid)->where('numero', '51999000503')->where('paso', 'bot.aprendizaje')->exists());
    // No pisa la pregunta pendiente
    Cache::put("bot_ik:ses:{$cid}:51999000504", ['espera' => 'cantidad', 'visto' => true], 600);
    $Rc = $vivo('ya mi rey', '51999000504');
    $chk('mientras el bot espera una respuesta concreta (cantidad) la frase aprendida no se aplica', ! DB::table('wa_trazas')->where('company_id', $cid)->where('numero', '51999000504')->where('paso', 'bot.aprendizaje')->exists());
    // Conflicto
    $otraFila = DB::table('bot_aprendizaje')->where('company_id', $cid)->where('estado', 'pendiente')->whereRaw("LOWER(texto_cliente) LIKE '%ahora te env%'")->first();
    Aprendizaje::actualizar($cid, (int) $otraFila->id, ['sugerencia' => ['intencion' => 'gracias', 'frases' => ['ya mi rey', 'ok gracias', 'listo gracias']]]);
    $conflicto = null;
    try { Aprendizaje::actualizar($cid, (int) $otraFila->id, ['estado' => 'aprobada']); } catch (\InvalidArgumentException $e) { $conflicto = $e->getMessage(); }
    $chk('dos casos no pueden aprobar la misma frase con intenciones distintas', $conflicto !== null && str_contains($conflicto, 'ya está aprobada'), (string) $conflicto);
    $malInt = null;
    try { Aprendizaje::actualizar($cid, (int) $otraFila->id, ['sugerencia' => ['intencion' => 'inventada']]); } catch (\InvalidArgumentException $e) { $malInt = $e->getMessage(); }
    $chk('editar con una intención fuera de la lista se rechaza', $malInt !== null);
    $malFrase = null;
    try { Aprendizaje::actualizar($cid, (int) $otraFila->id, ['sugerencia' => ['frases' => ['llama al 987654321']]]); } catch (\InvalidArgumentException $e) { $malFrase = $e->getMessage(); }
    $chk('editar con una frase con teléfono se rechaza', $malFrase !== null);
    $malResp = null;
    try { Aprendizaje::actualizar($cid, (int) $otraFila->id, ['sugerencia' => ['respuesta' => 'Tu pago está confirmado mi king']]); } catch (\InvalidArgumentException $e) { $malResp = $e->getMessage(); }
    $chk('editar con una respuesta con «pago confirmado» se rechaza', $malResp !== null);
    $okResp = Aprendizaje::actualizar($cid, (int) $otraFila->id, ['sugerencia' => ['frases' => ['ok gracias', 'listo gracias', 'dale gracias'], 'respuesta' => 'De nada mi king 👑']]);
    $chk('editar con datos válidos funciona', ($okResp['sugerencia']['respuesta'] ?? '') === 'De nada mi king 👑' && count($okResp['sugerencia']['frases']) === 3);
    $dc = Aprendizaje::actualizar($cid, (int) $otraFila->id, ['estado' => 'descartada']);
    $chk('descartar no aplica nada', $dc['estado'] === 'descartada' && Aprendizaje::frase($cid, 'ahora te envio') === null);
    $re = Aprendizaje::actualizar($cid, $reyId, ['estado' => 'pendiente']);
    $chk('volver a pendiente desactiva la frase', $re['estado'] === 'pendiente' && Aprendizaje::frase($cid, 'ya mi rey') === null);
    Aprendizaje::actualizar($cid, $reyId, ['estado' => 'aprobada']);

    // Probar ahora
    $pr = Aprendizaje::probar($cid, $yapeId);
    $chk('«Probar ahora» corre el motor en simulación: qué contesta ahora y qué contestaría con la sugerencia', $pr && $pr['probable'] && isset($pr['ahora']['respuestas']) && $pr['con_sugerencia'] !== null && $pr['con_sugerencia']['intencion'] === 'pago_datos', json_encode($pr));
    $nT = DB::table('wa_trazas')->where('company_id', $cid)->count(); $nQ = DB::table('whatsapp_queue')->where('company_id', $cid)->count();
    Aprendizaje::probar($cid, $yapeId);
    $chk('probar no deja trazas ni toca la cola', DB::table('wa_trazas')->where('company_id', $cid)->count() === $nT && DB::table('whatsapp_queue')->where('company_id', $cid)->count() === $nQ);
    $nuevoPend = DB::table('bot_aprendizaje')->where('company_id', $cid)->where('estado', 'pendiente')->whereNotNull('sugerencia')->whereRaw("LOWER(texto_cliente) LIKE '%cerca a%'")->first();
    $pr2 = Aprendizaje::probar($cid, (int) $nuevoPend->id);
    $chk('probar un caso pendiente muestra el efecto hipotético sin aprobarlo', $pr2['con_sugerencia']['intencion_aprendida'] === 'stock_consulta' && Aprendizaje::frase($cid, 'pediré cerca a. un k') === null);

    // ═════════════════════ G. Alias de perfume ═════════════════════
    $titulo('G. Alias de perfume (Catalogo)');
    $aliasId = (int) $row('cdn2', 'desconocido')->id;
    $chk('antes de aprobar, «cdn2» no es nada para el catálogo', Catalogo::analizar($cid, 'tienen el cdn2')['items'] === []);
    Aprendizaje::actualizar($cid, $aliasId, ['estado' => 'aprobada']);
    $an = Catalogo::analizar($cid, 'tienen el cdn2 en stock?');
    $chk('aprobado, Catalogo::analizar lo reconoce como Club de Nuit Intense', ($an['items'][0]['nombre'] ?? '') === 'Club de Nuit Intense', json_encode(array_map(fn ($i) => $i['nombre'], $an['items'])));
    $sg = Catalogo::sugerencias($cid, 'cdn2', 3);
    $chk('Catalogo::sugerencias también (lo usa el agente)', ($sg['candidatos'][0]['nombre'] ?? '') === 'Club de Nuit Intense');
    $chk('un texto sin alias se comporta igual que siempre', Catalogo::analizar($cid, 'tienes hawas ice')['items'][0]['nombre'] === 'Hawas Ice');
    $e1 = Aprendizaje::chequeoAlias($cid, 'khamrah', $ids['Hawas Ice']);
    $chk('un alias que ya es el nombre de OTRO perfume choca', $e1 !== null && str_contains($e1, 'Khamrah'), (string) $e1);
    $e2 = Aprendizaje::chequeoAlias($cid, 'cdn2', $ids['Yara']);
    $chk('un alias ya usado para otro producto choca', $e2 !== null && str_contains($e2, 'otro producto'), (string) $e2);
    $e3 = Aprendizaje::chequeoAlias($cid, 'cdn3', 987654);
    $chk('un producto que no existe se rechaza', $e3 !== null && str_contains($e3, 'no existe'));
    $e4 = Aprendizaje::chequeoAlias($cid, 'ab', $ids['Yara']);
    $chk('un alias de menos de 3 letras se rechaza', $e4 !== null);
    $e5 = Aprendizaje::chequeoAlias($cid, 'hawas ice', $ids['Hawas Ice']);
    $chk('un alias que el bot ya entiende para ese producto es redundante', $e5 !== null && str_contains($e5, 'ya lo reconoce'), (string) $e5);
    DB::table('products')->where('id', $ids['Club de Nuit Intense'])->update(['status' => 'baja']);
    Aprendizaje::olvidar($cid);
    $chk('si el producto sale del catálogo el alias deja de aplicarse', Catalogo::analizar($cid, 'tienen el cdn2')['items'] === []);
    DB::table('products')->where('id', $ids['Club de Nuit Intense'])->update(['status' => 'ok']);
    Aprendizaje::olvidar($cid);

    // ═════════════════════ H. Exportación ═════════════════════
    $titulo('H. Exportar para reentrenar');
    $repo = __DIR__ . '/../../../bot-embed/data/entrenamiento.jsonl';
    $claves0 = is_file($repo) ? array_keys(json_decode((string) fgets(fopen($repo, 'r')), true)) : ['texto', 'intencion', 'grupo'];
    $x = Aprendizaje::exportar($cid, 'entrenamiento', true);
    $lineas = array_filter(explode("\n", $x['contenido']));
    $primera = $lineas ? json_decode(reset($lineas), true) : [];
    $chk('entrenamiento: JSONL con las mismas claves que bot-embed/data/entrenamiento.jsonl', $lineas && array_keys($primera) === $claves0, json_encode($primera));
    $chk('entrenamiento: «silencio» se exporta como «charla» (el e5 no tiene esa clase) y el grupo es intencion:apr<id>', in_array('charla', array_column(array_map(fn ($l) => json_decode($l, true), $lineas), 'intencion'), true) && str_contains($primera['grupo'], ':apr'), $x['contenido']);
    $chk('entrenamiento: solo frases ya enmascaradas', ! array_filter($lineas, fn ($l) => ! Enmascarar::limpio(json_decode($l, true)['texto'])));
    $chk('entrenamiento: sin duplicados por texto normalizado', count(array_unique(array_map(fn ($l) => Texto::norm(json_decode($l, true)['texto']), $lineas))) === count($lineas));
    $chk('lo exportado queda «aplicada» y la frase sigue funcionando', DB::table('bot_aprendizaje')->where('id', $reyId)->value('estado') === 'aplicada' && Aprendizaje::frase($cid, 'ya mi rey') !== null);
    $x2 = Aprendizaje::exportar($cid, 'entrenamiento', true);
    $chk('un segundo export en el mismo formato no repite lo ya exportado', $x2['n'] === 0);
    $x3 = Aprendizaje::exportar($cid, 'entrenamiento', false, true);
    $chk('con «todas» sí se repite todo, sin marcar de nuevo', $x3['n'] === $x['n']);
    $xc = Aprendizaje::exportar($cid, 'casos', true);
    $jc = json_decode($xc['contenido'], true);
    $repoCasos = json_decode((string) file_get_contents(__DIR__ . '/bot_king_casos.json'), true)['casos'];
    $chk('casos: {"version":1,"casos":[…]} con las claves de bot_king_casos.json', ($jc['version'] ?? null) === 1 && ! empty($jc['casos']) && array_keys($jc['casos'][0]) === array_keys($repoCasos[0]), json_encode(array_keys($jc['casos'][0] ?? [])));
    $chk('casos: esperado con intencion/derivar/contiene como los del repo', array_keys($jc['casos'][0]['esperado']) === ['intencion', 'derivar'] || array_diff(array_keys($jc['casos'][0]['esperado']), array_keys($repoCasos[0]['esperado'])) === [], json_encode($jc['casos'][0]['esperado']));
    $chk('casos: ids C2xx únicos y sin chocar con los existentes', count(array_unique(array_column($jc['casos'], 'id'))) === count($jc['casos']) && ! array_intersect(array_column($jc['casos'], 'id'), array_column($repoCasos, 'id')) && preg_match('/^C\d{3,}$/', $jc['casos'][0]['id']));
    $chk('casos: la fuente lleva la fecha y el caso, el mensaje va sin datos personales', str_contains($jc['casos'][0]['fuente'], 'aprendizaje #') && Enmascarar::limpio($jc['casos'][0]['mensajes'][0]['texto']));
    $chk('casos: «silencio» no exige «mi king» (no hay respuesta)', ! array_filter($jc['casos'], fn ($c) => $c['esperado']['intencion'] === 'silencio' && isset($c['esperado']['contiene'])));
    $tmpCasos = sys_get_temp_dir() . '/casos-aprendizaje-test.json';
    file_put_contents($tmpCasos, $xc['contenido']);
    $chk('casos: el archivo exportado es legible por el evaluador (JSON válido con "casos")', is_array(json_decode(file_get_contents($tmpCasos), true)['casos'] ?? null));
    @unlink($tmpCasos);

    // ═════════════════════ I. Aislamiento entre empresas ═════════════════════
    $titulo('I. Aislamiento entre empresas');
    $ajena = DB::table('bot_aprendizaje')->insertGetId(['company_id' => $otra, 'hash' => sha1('ajena'), 'tipo' => 'frase_intencion', 'estado' => 'pendiente', 'senal' => 'desconocido', 'texto_cliente' => 'frase ajena',
        'veces' => 1, 'created_at' => now(), 'updated_at' => now()]);
    $chk('lista: la otra empresa no ve los casos de ésta y viceversa', Aprendizaje::lista($otra)['total'] === 1 && ! array_filter(Aprendizaje::lista($cid, ['por_pagina' => 100])['items'], fn ($i) => $i['id'] === $ajena));
    $chk('ver / actualizar / probar con un id de otra empresa → null (404)', Aprendizaje::ver($cid, $ajena) === null && Aprendizaje::actualizar($cid, $ajena, ['estado' => 'aprobada']) === null && Aprendizaje::probar($cid, $ajena) === null);
    $chk('una frase aprobada en otra empresa no aplica aquí', Aprendizaje::frase($otra, 'ya mi rey') === null);
    app()->instance('tenant', (object) ['id' => $cid]);
    $ctl = app(WhatsAppAprendizajeController::class);
    $rq = fn (string $m = 'GET', array $q = [], array $b = []) => Request::create('/x', $m, $m === 'GET' ? $q : $b);
    $chk('HTTP actualizar de una fila ajena → 404', $ctl->actualizar($rq('PUT', [], ['estado' => 'aprobada']), $ajena)->getStatusCode() === 404);
    $chk('HTTP probar de una fila ajena → 404', $ctl->probar($rq('POST'), $ajena)->getStatusCode() === 404);
    $lj = $ctl->lista($rq('GET', ['estado' => 'pendiente', 'por_pagina' => 5]))->getData(true);
    $chk('HTTP lista: filtros, paginado y resumen', $lj['pagina'] === 1 && count($lj['items']) <= 5 && isset($lj['resumen']['pendientes'], $lj['resumen']['no_entendidos_7d'], $lj['resumen']['gemini']) && $lj['total'] > 5, json_encode(array_keys($lj)));
    $lq = $ctl->lista($rq('GET', ['q' => 'yape']))->getData(true);
    $chk('HTTP lista: búsqueda por texto', $lq['total'] >= 1);
    $lt = $ctl->lista($rq('GET', ['tipo' => 'sin_respuesta']))->getData(true);
    $chk('HTTP lista: filtro por tipo', $lt['total'] >= 1 && ! array_filter($lt['items'], fn ($i) => $i['tipo'] !== 'sin_respuesta'));
    $chk('HTTP lista: el cliente se muestra solo con 3 dígitos', ! preg_match('/51999000|7771234/', json_encode($lj)) && ! empty($lt['items'][0]['clientes']) && preg_match('/^…\d{3}$/', $lt['items'][0]['clientes'][0]));
    $chk('HTTP exportar con formato inválido → 422', $ctl->exportar($rq('GET', ['formato' => 'xml']))->getStatusCode() === 422);
    Aprendizaje::actualizar($cid, (int) $mec->id, ['estado' => 'descartada']);
    $apag = Config::guardar($cid, ['ia' => ['aprendizaje' => false]]);
    $chk('HTTP analizar con el interruptor apagado → 409', $ctl->analizar($rq('POST'))->getStatusCode() === 409);
    Config::guardar($cid, ['ia' => ['aprendizaje' => true]]);
    $ra = $ctl->analizar($rq('POST', [], ['dias' => 2, 'tope' => 5]))->getData(true);
    $chk('HTTP analizar con el interruptor: devuelve el resultado y el resumen', ($ra['ok'] ?? false) === true && isset($ra['resultado']['nuevos'], $ra['resumen']['pendientes']), json_encode(array_keys($ra)));
    $rutas = collect(app('router')->getRoutes()->getRoutes())->map(fn ($r) => implode('|', $r->methods()) . ' ' . $r->uri())->all();
    foreach (['GET|HEAD api/botica/whatsapp/bot/aprendizaje', 'POST api/botica/whatsapp/bot/aprendizaje/analizar', 'PUT api/botica/whatsapp/bot/aprendizaje/{id}', 'POST api/botica/whatsapp/bot/aprendizaje/{id}/probar', 'GET|HEAD api/botica/whatsapp/bot/aprendizaje/exportar'] as $rt) {
        $chk("ruta registrada: {$rt}", in_array($rt, $rutas, true), implode(' ; ', array_filter($rutas, fn ($x) => str_contains($x, 'aprendizaje'))));
    }
    $chk('el comando bot:aprender existe', isset(Artisan::all()['bot:aprender']));
    $chk('el interruptor ia.aprendizaje arranca apagado en una empresa nueva', Config::vacia()['ia']['aprendizaje'] === false);
    $chk('INTENCIONES coincide con Intencion::TODAS (menos desconocido y pausa) más charla, fuera_tema y silencio',
        array_values(array_diff(Aprendizaje::INTENCIONES, ['charla', 'fuera_tema', 'silencio'])) === array_values(array_diff(\App\Support\Botica\Bot\Intencion::TODAS, ['desconocido', 'pausa'])));

} catch (\Throwable $e) {
    $mal++;
    echo 'EXCEPCIÓN: ' . $e->getMessage() . ' @' . basename($e->getFile()) . ':' . $e->getLine() . "\n";
} finally {
    DB::rollBack();
    Aprendizaje::olvidar($cid);
}
echo "\nResultado: {$ok} ok, {$mal} fallan\nTransacción deshecha: no quedó nada en la base.\n";
exit($mal ? 1 : 0);
