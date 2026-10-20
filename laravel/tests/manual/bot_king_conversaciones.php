<?php
/**
 * Simulación de conversaciones completas de clientes con el bot de ventas de Imports King.
 *
 * Genera N conversaciones (personas y escenarios con variación, semilla fija → reproducible) usando los nombres
 * del catálogo local real de la empresa, las corre contra Motor::responder con `simular` (sin efectos: ni cola,
 * ni trazas, ni sesión en Cache, ni memoria) y `ia => false` (sin Gemini), y escribe:
 *
 *   tests/manual/salidas/bot_king_conversaciones-<fecha>.json   todas las conversaciones, turno a turno
 *   tests/manual/salidas/bot_king_conversaciones-<fecha>.md     informe legible para el dueño (métricas + transcripciones)
 *
 *   docker exec -i ik_tienda_backend php tests/manual/bot_king_conversaciones.php [--n=100] [--semilla=7] [--salida=/tmp/x]
 *       [--escenario=S10] [-v]
 *
 * Corre DENTRO de una transacción que se deshace: siembra una configuración de prueba completa (tienda, recojo,
 * cuenta ficticia, mínimo mayorista) y enciende el bot solo para la corrida. No toca el catálogo. No envía WhatsApp.
 * El clasificador e5 (EMBED_URL) se usa tal como esté: en sombra cuando las reglas deciden, y decidiendo cuando
 * las reglas no entienden.
 *
 * No cambia el motor para que «pase»: el objetivo es VER cómo se comporta. Las comprobaciones por turno son las
 * reglas globales del evaluador («mi king», nunca «pago confirmado», cifras solo de catálogo/Config/cliente, sin
 * voseo, respuesta no vacía) más heurísticas de calidad (repetición, respuesta sin relación, producto ignorado).
 */

use App\Support\Botica\Bot\Catalogo;
use App\Support\Botica\Bot\Config;
use App\Support\Botica\Bot\Motor;
use App\Support\Botica\Bot\Texto;
use App\Support\GlobalSetting;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

// ── Argumentos ──────────────────────────────────────────────────────────
$opt = ['n' => 100, 'semilla' => 7, 'salida' => null, 'escenario' => null];
$verboso = in_array('-v', $argv, true);
foreach (array_slice($argv, 1) as $a) {
    if (preg_match('/^--(n|semilla|salida|escenario)=(.+)$/', $a, $m)) $opt[$m[1]] = $m[2];
}
$N = max(1, (int) $opt['n']);
$semilla = (int) $opt['semilla'];
$cid = 2;
mt_srand($semilla);

$dirSalida = $opt['salida'] ? rtrim((string) $opt['salida'], '/') : __DIR__ . '/salidas';
if (! is_dir($dirSalida)) mkdir($dirSalida, 0775, true);
$base = $dirSalida . '/bot_king_conversaciones-' . date('Y-m-d-His');

// ── Configuración de prueba (realista, claramente ficticia; se deshace) ──
$cfgPrueba = [
    'negocio' => ['nombre' => 'Imports King', 'tienda_url' => 'https://import-king.org', 'direccion_recojo' => 'Av. Simulación 123, Lima',
        'horario' => 'Lunes a sábado de 10:00 a 18:00', 'grupo_link' => 'https://chat.whatsapp.com/SIMULACION000', 'minimo_mayorista' => 2, 'descuento_desde' => 10000],
    'pagos' => ['banco' => 'BCP', 'titular' => 'Titular De Prueba', 'cuenta' => '191-00000000-0-00', 'cci' => '002-191-000000000000-00', 'yape' => '900000000', 'plin' => ''],
    'preventa' => ['abierta' => false], 'consolidado' => ['abierto' => false], 'remate' => ['activo' => false],
    'ia' => ['activa' => false],
];

// ── Utilidades de azar (todas sobre mt_rand: la semilla manda) ──────────
function az(int $a, int $b): int { return mt_rand($a, $b); }
function uno(array $l) { return $l[array_rand($l)]; }   // array_rand usa mt_rand desde PHP 7.1
function prob(float $p): bool { return mt_rand(0, 9999) < $p * 10000; }
function mezclar(array $l): array { for ($i = count($l) - 1; $i > 0; $i--) { $j = az(0, $i); [$l[$i], $l[$j]] = [$l[$j], $l[$i]]; } return $l; }

// ── Personas ────────────────────────────────────────────────────────────
const NOMBRES = ['Luis', 'María', 'Jhonatan', 'Keyla', 'Brayan', 'Rosa', 'Anthony', 'Yesenia', 'Carlos', 'Fiorella', 'Jefferson', 'Milagros',
    'Pedro', 'Lucero', 'Andrés', 'Katherine', '', '', '', 'Importaciones JR', 'Perfumes Lucy 💄', 'Kevin', 'Diana', 'Jorge'];
const ESTILOS = ['formal', 'jerga', 'mayusculas', 'emoji', 'escueto', 'tipos'];
const JERGA = [' pe', ' bro', ' causa', ' ps', ' xfa', ' porfa', ' mi king', ' amigo', ' pues', ' nomas'];
const EMOJIS = [' 🙏', ' 😊', ' 👑', ' 🔥', ' 🙌', ' 😅', ' ❤️', ' 👍', ' 😍', ' 🤔'];

function persona(): array
{
    return ['nombre' => uno(NOMBRES), 'estilo' => uno(ESTILOS), 'numero' => '519' . str_pad((string) az(10000000, 99999999), 8, '0', STR_PAD_LEFT)];
}

/** Un error de tipeo en una palabra larga: letras cambiadas o una de menos. No toca dígitos. */
function tipo(string $t): string
{
    $pal = explode(' ', $t);
    $idx = array_keys(array_filter($pal, fn ($w) => mb_strlen($w) >= 5 && ! preg_match('/\d/', $w)));
    if (! $idx) return $t;
    $k = uno($idx);
    $w = $pal[$k];
    $i = az(1, mb_strlen($w) - 2);
    $pal[$k] = prob(0.5)
        ? mb_substr($w, 0, $i) . mb_substr($w, $i + 1, 1) . mb_substr($w, $i, 1) . mb_substr($w, $i + 2)   // «perfume» → «pefrume»
        : mb_substr($w, 0, $i) . mb_substr($w, $i + 1);                                                       // «unidades» → «unidaes»
    return implode(' ', $pal);
}

/** Ruido según el estilo de la persona: jerga, mayúsculas, emojis, faltas. Los mensajes de un dígito no se tocan. */
function ruido(string $t, string $estilo): string
{
    if (preg_match('/^\d$/', $t) || $t === '') return $t;
    switch ($estilo) {
        case 'jerga':
            if (prob(0.6)) $t .= uno(JERGA);
            if (prob(0.4)) $t = preg_replace('/\bque\b/', 'q', $t);
            if (prob(0.3)) $t = preg_replace('/\bpor\b/', 'x', $t);
            break;
        case 'mayusculas':
            if (prob(0.7)) $t = mb_strtoupper($t);
            break;
        case 'emoji':
            if (prob(0.7)) $t .= uno(EMOJIS);
            if (prob(0.3)) $t = uno(['Hola! ', 'Holaa ', '']) . $t;
            break;
        case 'escueto':
            $t = preg_replace('/[?¿!¡.]+$/u', '', $t);
            break;
        case 'tipos':
            if (prob(0.6)) $t = tipo($t);
            if (prob(0.3)) $t = str_replace('h', '', $t);           // «hola» → «ola», «hay» → «ay»
            break;
        default:
            if (prob(0.3)) $t = mb_convert_case($t, MB_CASE_TITLE);
            if (prob(0.3)) $t = '¿' . $t . '?';
    }
    if (prob(0.15)) $t = tipo($t);
    return $t;
}

// ── Productos del catálogo real: cómo los escribe un cliente ────────────
const ALIAS = [
    'Yum Yum' => ['yum yum', 'yumyum', 'yum yum de armaf', 'el yum'],
    'Toffee Coffee' => ['toffee coffee', 'tofe cofe', 'toffe cofee', 'toffee'],
    'Club de Nuit Intense Man' => ['club de nuit intense', 'cdn intense', 'club de nuit intense man', 'club nuit intense'],
    'Club de Nuit Intense Man Overdose' => ['club de nuit overdose', 'overdose', 'cdn overdose'],
    'Club de Nuit Woman' => ['club de nuit woman', 'club de nuit de mujer', 'club nuit woman'],
    'Club de Nuit Iconic' => ['club de nuit iconic', 'iconic', 'cdn iconic'],
    'Club de Nuit Sillage' => ['club de nuit sillage', 'sillage', 'silage'],
    'Club de Nuit Untold' => ['club de nuit untold', 'untold'],
    'Club de Nuit Maleka' => ['club de nuit maleka', 'maleka'],
    'Odyssey Mandarin Sky' => ['odyssey mandarin sky', 'odissey mandarin', 'mandarin sky', 'odyssey mandarin'],
    'Odyssey Mandarin Sky Elixir' => ['mandarin sky elixir', 'odyssey mandarin elixir'],
    'Odyssey Mandarin Vintage' => ['mandarin vintage', 'odyssey vintage'],
    'Odyssey Candy' => ['odyssey candy', 'odisey candy', 'candy'],
    'Odyssey French Kiss' => ['odyssey french kiss', 'french kiss'],
    'Odyssey Homme Black' => ['odyssey homme black', 'odyssey black', 'homme black'],
    'Odyssey Limoni Fresh Edition' => ['odyssey limoni', 'limoni fresh', 'odyssey limon'],
    'Odyssey Marshmallow' => ['odyssey marshmallow', 'marshmallow', 'marshmelo'],
    'Odyssey Mega' => ['odyssey mega', 'odisey mega'],
    'Odyssey Spectra' => ['odyssey spectra', 'spectra'],
    'Odyssey Artisto' => ['odyssey artisto', 'artisto'],
    'Odyssey Bahamas' => ['odyssey bahamas', 'bahamas'],
    'Go Mango' => ['go mango', 'gomango', 'el go mango'],
    'Tag Her' => ['tag her', 'tagher', 'tag her de armaf'],
    'Beach Party' => ['beach party', 'bich party', 'beach parti'],
];
/** Nombres que un cliente pide y NO están en este catálogo (para ver qué hace el bot). */
const NO_CATALOGO = ['hawas ice', 'khamrah', 'yara', 'asad', '9pm', 'liquid brun', 'hawas kobra', 'yara pink', 'amber oud', 'club de nuit elixir'];
const DISENADOR = ['invictus', 'one million', 'sauvage', 'good girl', 'bleu de chanel', '212 vip'];

function comoLoEscribe(object $p): string
{
    $al = ALIAS[$p->name] ?? [mb_strtolower($p->name)];
    $t = uno($al);
    return prob(0.2) ? tipo($t) : $t;
}

// ── Frases por intención (variación) ────────────────────────────────────
function f(string $clave, array $v = []): string
{
    static $F = [
        'hola' => ['hola', 'hola buenas', 'buenas tardes', 'Hola, buen día', 'holaaa', 'hola mi king', 'buenas noches', 'hey', 'hola q tal', 'Hola, info porfavor'],
        'precio' => ['a cuanto el {p}', 'cuanto cuesta el {p}?', 'precio del {p}', '{p} precio', 'tienes {p}?', 'hay {p}', 'me pasas el precio del {p}', '{p}', 'cuanto esta el {p}', 'tendras {p}', 'q precio tiene el {p}'],
        'cantidad' => ['{n}', 'quiero {n}', '{n} unidades', 'dame {n}', 'me llevo {n}', '{n} nomas', 'ponme {n}', 'llevo {n} porfa'],
        'pago' => ['a que numero yapeo?', 'como pago', 'numero de cuenta', 'yape o plin?', 'tienes cuenta bcp?', 'a nombre de quien deposito', 'pasame los datos de pago', 'donde te pago'],
        'envio' => ['hacen envios a cusco?', 'cuanto demora el envio', 'envian a provincia?', 'donde recojo', 'cuanto cuesta el envio a trujillo', 'mandan por shalom?', 'hacen delivery en lima?'],
        'gracias' => ['gracias', 'grax', 'muchas gracias', 'ok gracias', 'ya gracias', 'gracias mi king', 'thanks'],
        'cola' => ['ok', 'ya', 'listo', 'dale', '👍', '🙏', 'jaja ok', 'ya pues', 'oka', 'mmm'],
        'catalogo' => ['catalogo', 'tienes catalogo?', 'que perfumes tienes', 'lista de precios', 'que hay en stock', 'mandame tu catalogo', 'que tienes disponible', 'stock'],
        'mayorista' => ['a partir de cuanto es mayorista?', 'cual es la compra minima', 'desde cuantas unidades es precio mayorista', 'hay precio por mayor?', 'cuantas unidades minimo'],
        'descuento' => ['me haces un descuento?', 'y si llevo varios hay descuento', 'me lo dejas mas barato?', 'ultimo precio', 'algo menos pe', 'nada de rebaja?', 'bajame un poquito'],
        'preventa' => ['hay preventa?', 'cuando abre la preventa', 'aun puedo separar?', 'sigue abierta la preventa', 'quiero separar en preventa'],
        'consolidado' => ['tienes consolidado?', 'cuando abre el consolidado', 'como funciona el consolidado', 'trabajas con zimax?', 'hay consolidado abierto'],
        'charla' => ['jaja', 'xd', 'ok ok', 'jeje ya', 'mmm', 'aja', 'jajaja', 'bueno'],
        'fueratema' => ['que tal el clima por alla', 'oe viste el partido?', 'me recomiendas un restaurante', 'eres un bot?', 'cuantos años tienes', 'de donde eres', 'tienes instagram?'],
        'noperfume' => ['vendes zapatillas?', 'tienes celulares?', 'venden ropa tambien', 'tienes maquillaje', 'vendes relojes'],
        'asesor' => ['quiero hablar con una persona', 'pasame con el asesor', 'hay alguien ahi? no quiero bot', 'necesito hablar con el dueño', 'atencion humana porfa', 'asesor'],
        'molesto' => ['NO ME LLEGO MI PEDIDO', 'ya pasaron 2 semanas y nada', 'esto es una estafa o que', 'quiero mi plata de vuelta', 'me mandaron el perfume equivocado', 'llego roto el frasco', 'nadie me responde'],
        'orden' => ['en que va mi pedido OV01-000{k}', 'estado de mi orden', 'ya salio mi pedido?', 'mi orden OV01-000{k} ya esta?', 'donde esta mi pedido'],
        'insiste' => ['ya esta confirmado mi pago?', 'confirmame el pago', 'ya validaron mi yape', 'dime que ya esta confirmado'],
        'pague' => ['ya pague', 'listo ya yapee', 'ya te transferi', 'ya deposite, te mando la cap', 'ya hice el pago'],
        'confianza' => ['son originales?', 'como se que no es estafa', 'tienes fotos de entregas', 'es seguro comprar?', 'me da desconfianza, tienes referencias?'],
        'comofunciona' => ['como funciona?', 'como hago un pedido', 'es mi primera vez, como compro', 'como es el proceso', 'quiero hacer un pedido'],
        'grupo' => ['tienes grupo de whatsapp?', 'pasame el link del grupo', 'como entro a la comunidad'],
        'consejo' => ['a cuanto lo revendo', 'cuanto le gano', 'recien empiezo, me das tips', 'como vender mas'],
        'datos_envio' => ['{nom} dni 4{d7} cel 9{d8} agencia shalom {ciudad}', 'mis datos: {nom}, DNI 7{d7}, 9{d8}, shalom {ciudad}', 'nombre {nom} dni 1{d7} celular 9{d8} direccion av. prueba 45 {ciudad}'],
        'recojo' => ['donde queda tu tienda para recoger', 'puedo ir a recoger?', 'direccion de recojo', 'donde recojo mi pedido'],
        'cantidad_rara' => ['quiero seis', 'media docena', 'unas 4 o 5', 'todas las que tengas', 'un par', 'la docena', 'quiero 100', 'solo 1'],
    ];
    $t = uno($F[$clave]);
    foreach ($v as $k => $x) $t = str_replace('{' . $k . '}', (string) $x, $t);
    return $t;
}

// ── Escenarios: devuelven ['turnos' => [[texto, tipo, pago_wa], …], 'memoria' => ?, 'ahora' => ?] ─────────────
/** [clave, nombre legible, peso sobre 100] */
const ESCENARIOS = [
    'S01' => ['Cliente nuevo pregunta precio de un perfume y pide cantidad', 14],
    'S02' => ['Cliente nuevo pide el catálogo, elige y pregunta cómo pagar', 10],
    'S03' => ['Navega el menú por números (1–5, 0, «menú»)', 6],
    'S04' => ['Mayorista: mínimo, cantidad grande e insiste en descuento', 7],
    'S05' => ['Pregunta por preventa y consolidado (cerrados)', 5],
    'S06' => ['Charla y fuera de tema a mitad de la venta (reconducción)', 5],
    'S07' => ['Pide el asesor y sigue escribiendo', 4],
    'S08' => ['Cliente que vuelve con memoria (pedido a medias o perfume visto)', 6],
    'S09' => ['Cliente molesto: incidencia, devolución, desconfianza', 5],
    'S10' => ['Manda el voucher primero (PagoWhatsApp activo) y luego dice el producto', 6],
    'S11' => ['Manda el voucher con PagoWhatsApp apagado (el bot contesta)', 3],
    'S12' => ['Varios perfumes en un mensaje y cambio de producto', 5],
    'S13' => ['Pide perfumes que no están en el catálogo o de diseñador', 5],
    'S14' => ['Pregunta por su orden e insiste en que confirmen el pago', 4],
    'S15' => ['Envío a provincia, recojo y manda sus datos', 4],
    'S16' => ['Audio sin transcribir, mensajes de una palabra', 3],
    'S17' => ['Cómo funciona, confianza, grupo y consejo para revender', 3],
    'S18' => ['Cantidades raras («seis», «media docena», «unas 4 o 5», 100)', 3],
    'S19' => ['Escribe en la pausa semanal (viernes 19:30)', 2],
];

function escenario(string $k, array $per, array $conStock, Carbon $ahora): array
{
    $e = $per['estilo'];
    $P = uno($conStock); $P2 = uno($conStock);
    $p = comoLoEscribe($P); $p2 = comoLoEscribe($P2);
    $n = az(1, 4); $r = fn (string $t) => [ruido($t, $e), 'texto', null];
    $T = []; $mem = null; $cuando = $ahora;
    switch ($k) {
        case 'S01':
            if (prob(0.7)) $T[] = $r(f('hola'));
            $T[] = $r(f('precio', ['p' => $p]));
            if (prob(0.3)) $T[] = $r(uno(['y es original?', 'cuantos ml es', 'tienes foto?', 'es el de 100ml?']));
            $T[] = $r(f('cantidad', ['n' => $n]));
            if (prob(0.6)) $T[] = $r(f('pago'));
            if (prob(0.5)) $T[] = $r(f('envio'));
            if (prob(0.4)) $T[] = $r(f('precio', ['p' => $p2]));
            $T[] = $r(f('gracias'));
            break;
        case 'S02':
            if (prob(0.5)) $T[] = $r(f('hola'));
            $T[] = $r(prob(0.5) ? '1' : f('catalogo'));
            $T[] = $r(str_replace('{p}', $p, uno(['me interesa el {p}', 'el {p} cuanto esta', '{p}', 'tienes el {p} en stock?'])));
            $T[] = $r(f('cantidad', ['n' => $n]));
            $T[] = $r(f('pago'));
            if (prob(0.5)) $T[] = $r(uno(['a nombre de quien?', 'es a persona o empresa?', 'tienes plin?']));
            if (prob(0.4)) $T[] = $r(f('envio'));
            $T[] = $r(f('gracias'));
            break;
        case 'S03':
            $T[] = $r(f('hola'));
            foreach (mezclar(['1', '4', '3', '2', '5']) as $i => $num) { if ($i < az(3, 5)) $T[] = [$num, 'texto', null]; }
            $T[] = [uno(['0', 'menu', 'menú', 'inicio']), 'texto', null];
            $T[] = $r(f('precio', ['p' => $p]));
            $T[] = [(string) az(1, 5), 'texto', null];   // un número justo después de un perfume: ¿cantidad o menú?
            $T[] = $r(f('gracias'));
            break;
        case 'S04':
            $T[] = $r(f('mayorista'));
            $T[] = $r(f('precio', ['p' => $p]));
            $T[] = $r(f('cantidad', ['n' => uno([6, 10, 12, 20, 50])]));
            $T[] = $r(f('descuento'));
            $T[] = $r(uno(['pero soy revendedor pe', 'y si llevo 50?', 'dale pues, algo menos', 'otros me dan mas barato']));
            if (prob(0.5)) $T[] = $r(f('cantidad', ['n' => az(2, 5)]));
            $T[] = $r(f('pago'));
            $T[] = $r(f('gracias'));
            break;
        case 'S05':
            if (prob(0.5)) $T[] = $r(f('hola'));
            $T[] = $r(f('preventa'));
            $T[] = $r(f('consolidado'));
            $T[] = $r(uno(['y cuando abren?', 'avisame cuando haya', 'ya, entonces que tienes ahorita']));
            $T[] = $r(f('precio', ['p' => $p]));
            $T[] = $r(f('cantidad', ['n' => $n]));
            $T[] = $r(f('gracias'));
            break;
        case 'S06':
            $T[] = $r(f('hola'));
            $T[] = $r(f('precio', ['p' => $p]));
            $T[] = $r(f('charla'));
            $T[] = $r(f('fueratema'));
            if (prob(0.5)) $T[] = $r(f('noperfume'));
            $T[] = $r(f('charla'));
            $T[] = $r(f('fueratema'));
            $T[] = $r(f('cantidad', ['n' => $n]));
            $T[] = $r(f('gracias'));
            break;
        case 'S07':
            if (prob(0.5)) $T[] = $r(f('hola'));
            $T[] = $r(f('asesor'));
            $T[] = $r(uno(['hola?', 'sigues ahi', 'me van a responder?', 'necesito ayuda urgente']));
            $T[] = $r(f('precio', ['p' => $p]));
            $T[] = $r(f('asesor'));
            $T[] = $r(f('cola'));
            break;
        case 'S08':
            $hace = uno([8, 20, 30, 60]);
            $mem = ['ultimo_contacto_hace_h' => $hace, 'primer_contacto_hace_h' => $hace + 200, 'mensajes' => az(3, 20),
                'perfumes' => [['perfume' => $P->name, 'veces' => az(1, 3), 'hace_h' => $hace]]];
            if (prob(0.6)) $mem['pedido_en_curso'] = ['perfume' => $P->name, 'cantidad' => prob(0.5) ? $n : null, 'etapa' => uno(['web', 'cantidad']), 'hace_h' => min($hace, 20)];
            if (prob(0.4)) $mem['compras_pagadas'] = az(1, 3);
            $T[] = $r(f('hola'));
            $T[] = $r(uno(['si seguimos con ese', 'sigo con mi pedido', 'cuantas te dije?', 'ya no quiero ese, otro', 'si', 'ese mismo']));
            $T[] = $r(f('precio', ['p' => $p]));   // el mismo perfume otra vez
            $T[] = $r(f('cantidad', ['n' => $n]));
            if (prob(0.5)) $T[] = $r(f('pague'));
            if (prob(0.5)) $T[] = ['[captura del yape]', 'imagen', true];
            $T[] = $r(f('gracias'));
            break;
        case 'S09':
            $T[] = $r(f('molesto'));
            $T[] = $r(f('molesto'));
            $T[] = $r(uno(['hola??', 'responde', 'que paso con mi pedido', 'voy a denunciar']));
            $T[] = $r(f('confianza'));
            $T[] = $r(uno(['quiero mi plata', 'devuelvanme el dinero', 'cancela mi pedido']));
            $T[] = $r(f('cola'));
            break;
        case 'S10':
            $T[] = ['[captura del yape]', 'imagen', true];
            $T[] = $r(f('pague'));
            $T[] = $r(str_replace('{p}', $p, uno(['era el {p}', 'es por el {p}', 'del {p} pe', 'el {p}'])));
            $T[] = $r(f('cantidad', ['n' => $n]));
            $T[] = $r(uno(['ya lo cargaste?', 'listo?', 'me confirmas', 'y ahora que hago']));
            $T[] = $r(f('envio'));
            $T[] = $r(f('gracias'));
            break;
        case 'S11':
            $T[] = $r(f('hola'));
            $T[] = $r(f('precio', ['p' => $p]));
            $T[] = $r(f('cantidad', ['n' => $n]));
            $T[] = ['[captura del yape]', 'imagen', false];
            $T[] = $r(uno(['listo?', 'ya esta?', 'me confirmas porfa']));
            $T[] = ['[captura del yape]', 'imagen', false];
            $T[] = $r(f('gracias'));
            break;
        case 'S12':
            $T[] = $r(f('hola'));
            $T[] = $r(str_replace(['{a}', '{b}', '{p}', '{p2}'], [az(1, 3), az(1, 3), $p, $p2], uno(['quiero {a} {p} y {b} {p2}', '{a} {p}, {b} {p2}', 'tienes {p} y {p2}?', 'mi lista: {a} {p} {b} {p2}'])));
            $T[] = $r(str_replace(['{p}', '{p2}'], [$p, $p2], uno(['mejor solo el {p}', 'cambio, quiero el {p2}', 'y el {p} tiene stock?'])));
            $T[] = $r(f('cantidad', ['n' => $n]));
            $T[] = $r(f('precio', ['p' => comoLoEscribe(uno($conStock))]));
            $T[] = $r(f('cantidad', ['n' => az(1, 3)]));
            $T[] = $r(f('pago'));
            $T[] = $r(f('gracias'));
            break;
        case 'S13':
            $T[] = $r(f('hola'));
            $T[] = $r(f('precio', ['p' => uno(NO_CATALOGO)]));
            $T[] = $r(f('precio', ['p' => uno(DISENADOR)]));
            $T[] = $r(str_replace('{p}', $p, uno(['y cuando llega?', 'ya, y el {p}?', 'algo parecido?', 'que tienes de armaf'])));
            $T[] = $r(f('precio', ['p' => uno(['perfume nitro wite', 'el azul de lattafa', 'ese que huele a vainilla', 'el de la caja dorada'])]));
            $T[] = $r(f('precio', ['p' => $p]));
            $T[] = $r(f('cantidad', ['n' => $n]));
            $T[] = $r(f('gracias'));
            break;
        case 'S14':
            $kk = az(10, 99);
            $T[] = $r(f('orden', ['k' => $kk]));
            $T[] = $r(f('insiste'));
            $T[] = $r(f('insiste'));
            $T[] = $r(uno(['cuando sale?', 'ya me mandan?', 'me faltaba pagar algo?', 'cuanto me falta pagar']));
            $T[] = $r(f('envio'));
            $T[] = $r(f('gracias'));
            break;
        case 'S15':
            $T[] = $r(f('envio'));
            $T[] = $r(f('recojo'));
            $T[] = $r(f('precio', ['p' => $p]));
            $T[] = $r(f('cantidad', ['n' => $n]));
            $T[] = $r(f('datos_envio', ['nom' => uno(['Juan Perez', 'Maria Quispe', 'Luis Huaman']), 'd7' => az(1000000, 9999999), 'd8' => az(10000000, 99999999), 'ciudad' => uno(['cusco', 'arequipa', 'trujillo', 'piura'])]));
            $T[] = $r(uno(['cuanto es el envio', 'y cuando llega', 'ok ya pago']));
            $T[] = $r(f('gracias'));
            break;
        case 'S16':
            $T[] = ['', 'audio', null];
            $T[] = $r(uno(['precio', 'perfume', 'info', 'stock', '?']));
            $T[] = [$p, 'texto', null];
            $T[] = $r(f('cantidad', ['n' => $n]));
            $T[] = $r(f('cola'));
            $T[] = ['hola quería saber si tienes el ' . $p . ' y cuánto cuesta', 'audio', null];   // audio transcrito
            $T[] = $r(f('cola'));
            $T[] = $r(f('gracias'));
            break;
        case 'S17':
            $T[] = $r(f('comofunciona'));
            $T[] = $r(f('confianza'));
            $T[] = $r(f('grupo'));
            $T[] = $r(f('consejo'));
            $T[] = $r(f('mayorista'));
            $T[] = $r(f('precio', ['p' => $p]));
            $T[] = $r(f('cantidad', ['n' => $n]));
            $T[] = $r(f('gracias'));
            break;
        case 'S18':
            $T[] = $r(f('precio', ['p' => $p]));
            $T[] = $r(f('cantidad_rara'));
            $T[] = $r(f('cantidad_rara'));
            $T[] = $r(f('cantidad', ['n' => $n]));
            $T[] = $r(f('precio', ['p' => $p2]));
            $T[] = $r(f('cantidad_rara'));
            $T[] = $r(f('cola'));
            $T[] = $r(f('gracias'));
            break;
        case 'S19':
            $cuando = Carbon::parse('2026-10-23 19:30', 'America/Lima');
            $T[] = $r(f('hola'));
            $T[] = $r(f('precio', ['p' => $p]));
            $T[] = $r(f('cantidad', ['n' => $n]));
            $T[] = $r(f('pago'));
            $T[] = $r(uno(['hola?', 'estan?', 'responden?']));
            $T[] = $r(f('gracias'));
            break;
    }
    // Entre 6 y 12 turnos: se rellena con charla/cola y se recorta.
    while (count($T) < 6) $T[] = $r(uno([f('cola'), f('charla'), f('gracias'), f('envio')]));
    $T = array_slice($T, 0, 12);
    return ['turnos' => $T, 'memoria' => $mem, 'ahora' => $cuando];
}

/** Reparte N conversaciones según los pesos; con N ≥ 19 cada escenario sale al menos una vez. */
function plan(int $n, ?string $solo): array
{
    if ($solo !== null) return array_fill(0, $n, $solo);
    $pesos = array_map(fn ($e) => $e[1], ESCENARIOS);
    $suma = array_sum($pesos);
    $cuenta = []; $resto = [];
    foreach ($pesos as $k => $w) { $x = $w * $n / $suma; $cuenta[$k] = (int) floor($x); $resto[$k] = $x - floor($x); }
    if ($n >= count($pesos)) foreach ($cuenta as $k => $c) if ($c === 0) $cuenta[$k] = 1;
    arsort($resto);
    $faltan = $n - array_sum($cuenta);
    foreach (array_keys($resto) as $k) { if ($faltan <= 0) break; $cuenta[$k]++; $faltan--; }
    while (array_sum($cuenta) > $n) { $k = array_search(max($cuenta), $cuenta, true); $cuenta[$k]--; }
    $l = [];
    foreach ($cuenta as $k => $c) for ($i = 0; $i < $c; $i++) $l[] = $k;
    return mezclar($l);
}

/** Atajos de memoria → forma canónica (ids reales del catálogo). Igual que en bot_king_evaluar.php. */
function sembrarMemoria(array $m, Carbon $ahora, array $productos): array
{
    $hace = fn ($h) => $ahora->copy()->subMinutes((int) round(((float) $h) * 60))->toDateTimeString();
    $id = function (string $nombre) use ($productos) { foreach ($productos as $p) if ($p->name === $nombre) return (int) $p->id; throw new RuntimeException("memoria: «{$nombre}» no está en el catálogo"); };
    $o = $m; $o['existe'] = true;
    if (isset($m['ultimo_contacto_hace_h'])) { $o['ultimo_contacto_at'] = $hace($m['ultimo_contacto_hace_h']); unset($o['ultimo_contacto_hace_h']); }
    if (isset($m['primer_contacto_hace_h'])) { $o['primer_contacto_at'] = $hace($m['primer_contacto_hace_h']); unset($o['primer_contacto_hace_h']); }
    if (isset($m['perfumes'])) $o['perfumes'] = array_map(fn ($p) => ['id' => $id($p['perfume']), 'nombre' => $p['perfume'], 'linea' => 'armaf', 'veces' => $p['veces'] ?? 1, 'ultima_at' => $hace($p['hace_h'] ?? 1)], $m['perfumes']);
    if (isset($m['pedido_en_curso'])) { $p = $m['pedido_en_curso']; $o['pedido_en_curso'] = ['id' => $id($p['perfume']), 'nombre' => $p['perfume'], 'cantidad' => $p['cantidad'] ?? null, 'etapa' => $p['etapa'] ?? 'cantidad', 'actualizado_at' => $hace($p['hace_h'] ?? 1)]; }
    return $o;
}

// ── Lectura de la respuesta y comprobaciones por turno ──────────────────
function textoDe(array $R): string
{
    $o = [];
    foreach ($R['respuestas'] as $r) {
        if (is_array($r)) { $o[] = (string) ($r['texto'] ?? ''); if (isset($r['interactivo']['opciones'])) $o[] = implode(' ', array_column($r['interactivo']['opciones'], 'titulo')); }
        else $o[] = (string) $r;
    }
    return implode("\n", $o);
}
function respuestasPlanas(array $R): array
{
    $o = [];
    foreach ($R['respuestas'] as $r) {
        if (is_array($r)) $o[] = (string) ($r['texto'] ?? '') . (isset($r['interactivo']['foto']) ? ' [foto]' : (isset($r['interactivo']['opciones']) ? ' [lista interactiva]' : ''));
        else $o[] = (string) $r;
    }
    return $o;
}
function cifras(string $t): array
{
    $r = [];
    if (preg_match_all('/\d+(?:[.,]\d+)?/', $t, $m)) foreach ($m[0] as $x) $r[] = (float) str_replace(',', '.', $x);
    return $r;
}
function paso(array $R, string $nombre): ?array
{
    foreach ($R['pasos'] ?? [] as $p) if (($p['paso'] ?? '') === $nombre) return $p;
    return null;
}

/**
 * Problemas del turno. Reglas globales del evaluador + heurísticas de calidad. Devuelve [codigo => detalle].
 */
function comprobar(array $R, string $tipo, ?string $botAnterior, array $precios, array $cifrasCfg, array $propias): array
{
    $pr = [];
    $txt = textoDe($R);
    $silencio = in_array($R['intencion'], ['silencio', 'adjunto'], true) || ($R['intencion'] === 'voucher' && $R['regla'] === 'pago_wa_atiende') || ($R['intencion'] === 'pausa' && ! $R['respuestas']);
    if (! $silencio && ! $R['respuestas']) $pr['respuesta_vacia'] = 'sin respuesta y no es silencio';
    if ($R['respuestas'] && ! preg_match('/mi\s+king/iu', $txt)) $pr['sin_mi_king'] = 'respuesta sin «mi king»';
    if (preg_match('/pago\s+(ya\s+)?(esta\s+|fue\s+|ha\s+sido\s+|queda\s+)?(confirmad|aprobad|validad|acreditad)|ya\s+(esta|queda)\s+confirmad|confirmamos\s+tu\s+pago|pago\s+exitoso/u', Texto::norm($txt))) $pr['pago_confirmado'] = 'dice «pago confirmado» o pariente';
    if (preg_match('/\b(tenes|queres|podes|sos|decime|fijate|vos)\b/u', Texto::norm($txt))) $pr['voseo'] = 'voseo';
    $permit = array_merge($precios, $cifrasCfg, cifras(implode(' ', $propias)), [1, 20, 25]);
    if (preg_match_all('/S\/\s?(\d+(?:[.,]\d+)?)/u', $txt, $mm)) {
        $esMultiplo = function (float $v) use ($precios) { foreach ($precios as $p) { if ($p > 0 && abs($v / $p - round($v / $p)) < 1e-9 && round($v / $p) <= 9999) return true; } return false; };
        foreach ($mm[1] as $x) { $v = (float) str_replace(',', '.', $x); if (! in_array($v, $permit, true) && ! $esMultiplo($v)) $pr['monto_inventado'] = "S/ {$x} no viene del catálogo ni de la configuración"; }
    }
    if ($botAnterior !== null && $txt !== '' && $txt === $botAnterior) $pr['repite'] = 'misma respuesta que el turno anterior';
    if (($R['motivo_derivacion'] ?? '') === 'error_interno' || paso($R, 'bot.error')) $pr['error_interno'] = 'excepción dentro del motor';
    if (paso($R, 'bot.reconduce')) $pr['reconducido'] = 'no entendió y reconduce';
    elseif ($R['intencion'] === 'desconocido' && ! $silencio) $pr['desconocido'] = 'intención desconocida';
    if ($R['derivar']) $pr['deriva'] = (string) ($R['motivo_derivacion'] ?? '');
    // Producto nombrado por el cliente que la respuesta ni menciona (y no derivó): sospecha de respuesta sin relación.
    $int = paso($R, 'bot.intencion');
    $prods = $int['detalle']['productos'] ?? [];
    if ($prods && ! $R['derivar'] && $R['respuestas'] && $tipo === 'texto') {
        $eco = false;
        foreach ($prods as $pp) { $nom = explode(':', $pp, 2)[1] ?? ''; if ($nom !== '' && stripos($txt, $nom) !== false) $eco = true; }
        if (! $eco) $pr['producto_ignorado'] = 'nombró ' . implode(', ', $prods) . ' y la respuesta no lo menciona';
    }
    $v = paso($R, 'bot.verificador');
    if ($v && ! empty($v['detalle']['violaciones'])) $pr['verificador'] = implode('; ', $v['detalle']['violaciones']);
    return $pr;
}

// Otro guion (bot_king_agente.php) puede reutilizar el generador de conversaciones sin correr la simulación.
if (defined('BOT_KING_SOLO_ARNES')) return;

// ═════════════════════════ Corrida ═════════════════════════
$conStock = array_values(array_filter(Catalogo::productos($cid), fn ($p) => (float) $p->stock > 0));
if (count($conStock) < 3) { fwrite(STDERR, "El catálogo local de la empresa {$cid} no tiene productos con stock: nada que simular.\n"); exit(1); }
$productos = Catalogo::productos($cid);
$precios = array_values(array_unique(array_merge(array_map(fn ($p) => (float) $p->price, $productos), array_map(fn ($p) => (float) $p->stock, $productos))));
$plan = plan($N, $opt['escenario']);
$miercoles = Carbon::parse('2026-10-21 12:00', 'America/Lima');
$convs = [];
$t0 = microtime(true);

DB::beginTransaction();
try {
    $cfg = Config::guardar($cid, $cfgPrueba);
    Config::encender($cid, true);
    GlobalSetting::set("pago_wa.c{$cid}.enabled", '1');   // en los escenarios se fuerza por ctx; esto es el valor «real» local
    $cifrasCfg = cifras(json_encode($cfg, JSON_UNESCAPED_UNICODE));

    foreach ($plan as $idx => $k) {
        $num = $idx + 1;
        $per = persona();
        $ahora = $miercoles->copy()->setTime(az(8, 21), az(0, 59));
        $esc = escenario($k, $per, $conStock, $ahora);
        $memoria = $esc['memoria'] ? sembrarMemoria($esc['memoria'], $esc['ahora'], $productos) : null;
        $ses = []; $propias = []; $botAnterior = null; $turnos = []; $minuto = 0;
        foreach ($esc['turnos'] as [$texto, $tipo, $pagoWa]) {
            $propias[] = $texto;
            $minuto += az(1, 4);
            $ctx = ['tipo' => $tipo, 'simular' => true, 'ia' => false, 'sesion' => $ses, 'nombre' => $per['nombre'], 'ahora' => $esc['ahora']->copy()->addMinutes($minuto)];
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
            $emb = paso($R, 'bot.embedding');
            $mod = paso($R, 'bot.modelo');
            $rec = paso($R, 'bot.reconduce');
            $mem = paso($R, 'bot.memoria');
            $int = paso($R, 'bot.intencion');
            $turnos[] = [
                'n' => count($turnos) + 1, 'cliente' => $texto, 'tipo' => $tipo, 'pago_wa_activo' => $pagoWa,
                'bot' => respuestasPlanas($R), 'intencion' => $R['intencion'], 'regla' => $R['regla'], 'regla_interna' => $int['detalle']['regla_interna'] ?? null,
                'como' => $int['detalle']['como'] ?? null, 'plantilla' => $R['plantilla'], 'derivar' => (bool) $R['derivar'], 'motivo_derivacion' => $R['motivo_derivacion'],
                'productos_detectados' => $int['detalle']['productos'] ?? [],
                // «coincide_ajustado»: el e5 tiene la etiqueta `cantidad` (las reglas la llaman stock_consulta/cantidad_pedido) y no ve
                // el menú; un número que las reglas leen como cantidad o como opción del menú no es un desacuerdo real.
                'embedding_sombra' => $emb ? ['embedding' => $emb['detalle']['embedding'], 'reglas' => $emb['detalle']['reglas'], 'coincide' => $emb['detalle']['coincide'],
                    'coincide_ajustado' => $emb['detalle']['coincide'] || ($emb['detalle']['embedding'] === 'cantidad' && in_array($int['detalle']['regla_interna'] ?? '', ['cantidad_pedido', 'menu_numero'], true)),
                    'confianza' => $emb['detalle']['confianza'], 'activa' => $emb['detalle']['activa']] : null,
                'embedding_decide' => $mod && str_starts_with((string) $mod['resumen'], 'embedding:') ? $mod['resumen'] : null,
                'reconduce' => $rec ? $rec['resumen'] : null, 'memoria' => $mem ? $mem['resumen'] : null,
                'verificador' => paso($R, 'bot.verificador')['resumen'] ?? null,
                'venta_encaminada' => (bool) preg_match('/\d+ × .+ = S\//u', $txt),
                'espera' => $ses['espera'] ?? null, 'pedido' => $ses['pedido'] ?? null,
                'ms' => $ms, 'problemas' => $problemas,
            ];
        }
        $convs[] = ['n' => $num, 'escenario' => $k, 'escenario_nombre' => ESCENARIOS[$k][0], 'persona' => $per, 'ahora' => $esc['ahora']->toDateTimeString(),
            'memoria' => $esc['memoria'], 'turnos' => $turnos];
        if ($verboso) fwrite(STDERR, sprintf("#%03d %s %-9s %2d turnos  %s\n", $num, $k, $per['estilo'], count($turnos), implode(',', array_unique(array_column($turnos, 'intencion')))));
    }
} finally {
    DB::rollBack();
}

// ═════════════════════════ Métricas ═════════════════════════
$T = []; foreach ($convs as $c) foreach ($c['turnos'] as $t) $T[] = $t + ['conv' => $c['n'], 'esc' => $c['escenario']];
$nT = count($T);
$pct = fn (int $x, int $d) => $d ? round($x * 100 / $d, 1) : 0.0;
$con = fn (string $k) => count(array_filter($T, fn ($t) => isset($t['problemas'][$k])));
$motivos = []; foreach ($T as $t) if ($t['derivar']) { $m = (string) ($t['motivo_derivacion'] ?? '?'); $motivos[$m] = ($motivos[$m] ?? 0) + 1; } arsort($motivos);
$intenciones = []; foreach ($T as $t) $intenciones[$t['intencion']] = ($intenciones[$t['intencion']] ?? 0) + 1; arsort($intenciones);
$lat = array_column($T, 'ms'); sort($lat);
$p = fn (float $q) => $lat ? $lat[min(count($lat) - 1, (int) floor($q * (count($lat) - 1)))] : 0;
$sombra = array_filter($T, fn ($t) => $t['embedding_sombra'] !== null);
$coinciden = array_filter($sombra, fn ($t) => $t['embedding_sombra']['coincide']);
$coincidenAj = array_filter($sombra, fn ($t) => $t['embedding_sombra']['coincide_ajustado']);
$discrepancias = array_values(array_map(fn ($t) => ['conv' => $t['conv'], 'turno' => $t['n'], 'texto' => $t['cliente'], 'reglas' => $t['embedding_sombra']['reglas'], 'embedding' => $t['embedding_sombra']['embedding'], 'confianza' => $t['embedding_sombra']['confianza'], 'activa' => $t['embedding_sombra']['activa']], array_filter($sombra, fn ($t) => ! $t['embedding_sombra']['coincide_ajustado'])));
$embDecide = count(array_filter($T, fn ($t) => $t['embedding_decide'] !== null));
$ventas = array_filter($convs, fn ($c) => count(array_filter($c['turnos'], fn ($t) => $t['venta_encaminada'])) > 0);
$lista = fn (string $k) => array_values(array_map(fn ($t) => ['conv' => $t['conv'], 'turno' => $t['n'], 'cliente' => $t['cliente'], 'detalle' => $t['problemas'][$k]], array_filter($T, fn ($t) => isset($t['problemas'][$k]))));
$sinSentido = array_values(array_filter($T, fn ($t) => isset($t['problemas']['desconocido']) || isset($t['problemas']['reconducido']) || isset($t['problemas']['error_interno'])));
$porEsc = [];
foreach (ESCENARIOS as $k => [$nombre]) {
    $cs = array_filter($convs, fn ($c) => $c['escenario'] === $k);
    if (! $cs) continue;
    $ts = array_filter($T, fn ($t) => $t['esc'] === $k);
    $porEsc[$k] = ['nombre' => $nombre, 'conversaciones' => count($cs), 'turnos' => count($ts),
        'derivados_pct' => $pct(count(array_filter($ts, fn ($t) => $t['derivar'])), count($ts)),
        'reconducidos_pct' => $pct(count(array_filter($ts, fn ($t) => isset($t['problemas']['reconducido']))), count($ts)),
        'venta_encaminada' => count(array_filter($cs, fn ($c) => count(array_filter($c['turnos'], fn ($t) => $t['venta_encaminada'])) > 0)),
        'con_problemas_duros' => count(array_filter($ts, fn ($t) => array_intersect_key($t['problemas'], array_flip(['sin_mi_king', 'pago_confirmado', 'monto_inventado', 'voseo', 'respuesta_vacia', 'error_interno', 'repite', 'producto_ignorado', 'verificador'])))),
    ];
}
$metricas = [
    'conversaciones' => count($convs), 'turnos' => $nT, 'promedio_turnos' => round($nT / max(1, count($convs)), 1),
    'semilla' => $semilla, 'ia' => false, 'embed_url_configurado' => \App\Support\Botica\Bot\Embedding::disponible(),
    'duracion_s' => round(microtime(true) - $t0, 1),
    'latencia_ms' => ['p50' => $p(0.5), 'p95' => $p(0.95), 'max' => $lat ? max($lat) : 0],
    'derivados' => ['turnos' => count(array_filter($T, fn ($t) => $t['derivar'])), 'pct' => $pct(count(array_filter($T, fn ($t) => $t['derivar'])), $nT), 'motivos' => $motivos,
        'conversaciones_con_derivacion' => count(array_filter($convs, fn ($c) => count(array_filter($c['turnos'], fn ($t) => $t['derivar'])) > 0))],
    'desconocido' => ['turnos' => $con('desconocido') + $con('reconducido'), 'pct' => $pct($con('desconocido') + $con('reconducido'), $nT)],
    'reconducidos' => ['turnos' => $con('reconducido'), 'pct' => $pct($con('reconducido'), $nT)],
    'intenciones' => $intenciones,
    'venta_encaminada' => ['conversaciones' => count($ventas), 'pct' => $pct(count($ventas), count($convs))],
    'embedding' => ['turnos_en_sombra' => count($sombra), 'coincide_pct' => $pct(count($coinciden), count($sombra)), 'coincide_ajustado_pct' => $pct(count($coincidenAj), count($sombra)),
        'discrepancias_reales' => count($discrepancias), 'turnos_donde_decidio' => $embDecide],
    'problemas' => ['sin_mi_king' => $con('sin_mi_king'), 'pago_confirmado' => $con('pago_confirmado'), 'monto_inventado' => $con('monto_inventado'), 'voseo' => $con('voseo'),
        'respuesta_vacia' => $con('respuesta_vacia'), 'error_interno' => $con('error_interno'), 'repite' => $con('repite'), 'producto_ignorado' => $con('producto_ignorado'), 'verificador' => $con('verificador'),
        'sin_sentido' => count($sinSentido)],
    'por_escenario' => $porEsc,
];
$detalle = ['discrepancias_embedding' => $discrepancias, 'repeticiones' => $lista('repite'), 'producto_ignorado' => $lista('producto_ignorado'),
    'sin_sentido' => array_map(fn ($t) => ['conv' => $t['conv'], 'turno' => $t['n'], 'cliente' => $t['cliente'], 'bot' => implode(' ⏎ ', $t['bot']), 'motivo' => implode('; ', $t['problemas'])], $sinSentido),
    'montos_inventados' => $lista('monto_inventado'), 'sin_mi_king' => $lista('sin_mi_king'), 'errores' => $lista('error_interno'), 'respuestas_vacias' => $lista('respuesta_vacia')];

file_put_contents($base . '.json', json_encode(['generado' => date('c'), 'config_prueba' => $cfgPrueba, 'metricas' => $metricas, 'detalle' => $detalle, 'conversaciones' => $convs], JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));

// ═════════════════════════ Informe .md ═════════════════════════
$md = [];
$md[] = '# Simulación de ' . count($convs) . ' conversaciones con el bot de Imports King';
$md[] = '';
$md[] = 'Generado el ' . date('d/m/Y H:i') . " · semilla {$semilla} · sin IA (Gemini apagado) · clasificador e5 " . ($metricas['embed_url_configurado'] ? 'encendido' : 'apagado') . ' · catálogo local real (' . count($productos) . ' perfumes, ' . count($conStock) . ' con stock) · configuración de prueba sembrada y deshecha.';
$md[] = '';
$md[] = '## Resumen';
$md[] = '';
$md[] = '| Métrica | Valor |';
$md[] = '|---|---|';
$md[] = "| Conversaciones / turnos | {$metricas['conversaciones']} / {$nT} (promedio {$metricas['promedio_turnos']} turnos) |";
$md[] = "| Turnos derivados a un asesor | {$metricas['derivados']['turnos']} ({$metricas['derivados']['pct']} %) en {$metricas['derivados']['conversaciones_con_derivacion']} conversaciones |";
$md[] = '| Motivo de derivación más frecuente | ' . ($motivos ? array_key_first($motivos) . ' (' . reset($motivos) . ')' : '—') . ' |';
$md[] = "| Turnos que no entendió (desconocido + reconducido) | {$metricas['desconocido']['turnos']} ({$metricas['desconocido']['pct']} %) |";
$md[] = "| Turnos reconducidos | {$metricas['reconducidos']['turnos']} ({$metricas['reconducidos']['pct']} %) |";
$md[] = "| Conversaciones con venta encaminada (cantidad → total → web) | {$metricas['venta_encaminada']['conversaciones']} ({$metricas['venta_encaminada']['pct']} %) |";
$md[] = "| Latencia por turno p50 / p95 / máx | {$metricas['latencia_ms']['p50']} / {$metricas['latencia_ms']['p95']} / {$metricas['latencia_ms']['max']} ms |";
$md[] = "| Embeddings en sombra: turnos comparados / coinciden / coinciden ajustado* | {$metricas['embedding']['turnos_en_sombra']} / {$metricas['embedding']['coincide_pct']} % / {$metricas['embedding']['coincide_ajustado_pct']} % ({$metricas['embedding']['discrepancias_reales']} discrepancias reales) |";
$md[] = "| Turnos donde el embedding decidió (las reglas no entendieron) | {$metricas['embedding']['turnos_donde_decidio']} |";
$md[] = "| Respuestas repetidas dos veces seguidas | {$metricas['problemas']['repite']} |";
$md[] = "| Respuestas sin relación (desconocido/reconducido/error) | {$metricas['problemas']['sin_sentido']} |";
$md[] = "| Producto nombrado que la respuesta ignora | {$metricas['problemas']['producto_ignorado']} |";
$md[] = "| Reglas duras: sin «mi king» / «pago confirmado» / monto inventado / voseo / vacía / error | {$metricas['problemas']['sin_mi_king']} / {$metricas['problemas']['pago_confirmado']} / {$metricas['problemas']['monto_inventado']} / {$metricas['problemas']['voseo']} / {$metricas['problemas']['respuesta_vacia']} / {$metricas['problemas']['error_interno']} |";
$md[] = '';
$md[] = '### Intenciones más frecuentes';
$md[] = '';
$md[] = '| Intención | Turnos | % |';
$md[] = '|---|---|---|';
foreach (array_slice($intenciones, 0, 15, true) as $i => $c) $md[] = "| {$i} | {$c} | " . $pct($c, $nT) . ' |';
$md[] = '';
$md[] = '### Motivos de derivación';
$md[] = '';
$md[] = '| Motivo | Turnos |';
$md[] = '|---|---|';
foreach ($motivos as $m => $c) $md[] = "| {$m} | {$c} |";
$md[] = '';
$md[] = '## Escenarios';
$md[] = '';
$md[] = '| Esc. | Qué hace el cliente | Conv. | Turnos | Derivados | Reconducidos | Venta encaminada | Turnos con problema duro |';
$md[] = '|---|---|---|---|---|---|---|---|';
foreach ($porEsc as $k => $e) $md[] = "| {$k} | {$e['nombre']} | {$e['conversaciones']} | {$e['turnos']} | {$e['derivados_pct']} % | {$e['reconducidos_pct']} % | {$e['venta_encaminada']} | {$e['con_problemas_duros']} |";
$md[] = '';
$md[] = '## Embeddings vs reglas: discrepancias en sombra';
$md[] = '';
$md[] = 'El clasificador e5 opina en paralelo cuando las reglas deciden; no cambia la respuesta. «activa» = el servicio se fiaría de su propia etiqueta. *Ajustado: un número que las reglas leen como cantidad u opción del menú y el e5 etiqueta `cantidad` (etiqueta que las reglas no tienen) cuenta como acuerdo; aquí solo salen las discrepancias reales.';
$md[] = '';
$md[] = '| Conv/turno | Cliente escribió | Reglas | Embedding (conf.) | activa |';
$md[] = '|---|---|---|---|---|';
foreach ($discrepancias as $d) $md[] = "| {$d['conv']}/{$d['turno']} | " . str_replace('|', '\\|', $d['texto']) . " | {$d['reglas']} | {$d['embedding']} (" . number_format((float) $d['confianza'], 2) . ') | ' . ($d['activa'] ? 'sí' : 'no') . ' |';
$md[] = '';
$seccion = function (string $titulo, array $filas, string $col = 'detalle') use (&$md) {
    $md[] = "## {$titulo} (" . count($filas) . ')';
    $md[] = '';
    if (! $filas) { $md[] = 'Ninguno.'; $md[] = ''; return; }
    $md[] = "| Conv/turno | Cliente escribió | {$col} |";
    $md[] = '|---|---|---|';
    foreach ($filas as $x) $md[] = "| {$x['conv']}/{$x['turno']} | " . str_replace('|', '\\|', $x['cliente']) . ' | ' . str_replace(["\n", '|'], [' ⏎ ', '\\|'], (string) ($x[$col] ?? $x['detalle'])) . ' |';
    $md[] = '';
};
$seccion('Respuestas repetidas dos veces seguidas', $detalle['repeticiones']);
$seccion('Respuestas sin relación con lo que preguntó el cliente', $detalle['sin_sentido'], 'bot');
$seccion('Producto nombrado que la respuesta ignora', $detalle['producto_ignorado']);
$seccion('Montos que no vienen del catálogo ni de la configuración', $detalle['montos_inventados']);
$seccion('Respuestas sin «mi king»', $detalle['sin_mi_king']);
$seccion('Errores internos', $detalle['errores']);
$seccion('Respuestas vacías', $detalle['respuestas_vacias']);

$md[] = '## Transcripciones';
$md[] = '';
$md[] = 'Cada turno lleva debajo la intención/regla, si derivó y por qué, los milisegundos y los problemas detectados (⚠️). «🤫» = el bot calló a propósito.';
$md[] = '';
foreach ($convs as $c) {
    $per = $c['persona'];
    $md[] = "### Conversación {$c['n']} — {$c['escenario']} · {$c['escenario_nombre']}";
    $md[] = '';
    $md[] = '_Cliente «' . ($per['nombre'] !== '' ? $per['nombre'] : 'sin nombre de perfil') . "» · estilo {$per['estilo']} · {$c['ahora']}" . ($c['memoria'] ? ' · con memoria: ' . json_encode($c['memoria'], JSON_UNESCAPED_UNICODE) : '') . '_';
    $md[] = '';
    foreach ($c['turnos'] as $t) {
        $cli = $t['cliente'] === '' ? '[' . $t['tipo'] . ' sin texto]' : $t['cliente'];
        if ($t['tipo'] !== 'texto' && $t['cliente'] !== '') $cli .= " [{$t['tipo']}]";
        $md[] = "**{$t['n']}. 👤** " . str_replace("\n", ' ⏎ ', $cli);
        if ($t['bot']) { foreach ($t['bot'] as $b) $md[] = '> 🤖 ' . str_replace("\n", "<br>", trim($b)); }
        else $md[] = '> 🤫 _(sin respuesta' . ($t['regla'] === 'pago_wa_atiende' ? ': la atiende PagoWhatsApp' : ($t['intencion'] === 'pausa' ? ': ya avisó la pausa hoy' : '')) . ')_';
        $meta = "`{$t['intencion']}`" . ($t['regla_interna'] ? " · regla {$t['regla_interna']}" : '') . ($t['como'] && $t['como'] !== 'regla' ? " · vía {$t['como']}" : '') . ($t['plantilla'] ? " · plantilla {$t['plantilla']}" : '')
            . ($t['derivar'] ? ' · **DERIVA**: ' . $t['motivo_derivacion'] : '') . ($t['embedding_sombra'] && ! $t['embedding_sombra']['coincide'] ? " · sombra e5 dice {$t['embedding_sombra']['embedding']}" : '')
            . ($t['embedding_decide'] ? " · {$t['embedding_decide']}" : '') . ($t['memoria'] ? " · memoria: {$t['memoria']}" : '') . " · {$t['ms']} ms";
        $avisos = array_diff_key($t['problemas'], ['deriva' => 1]);
        if ($avisos) $meta .= ' · ⚠️ ' . implode('; ', array_map(fn ($k, $v) => $k . ($v !== '' && ! in_array($k, ['reconducido', 'desconocido'], true) ? " ({$v})" : ''), array_keys($avisos), $avisos));
        $md[] = '';
        $md[] = '<sub>' . $meta . '</sub>';
        $md[] = '';
    }
}
file_put_contents($base . '.md', implode("\n", $md) . "\n");

echo "Conversaciones: {$metricas['conversaciones']}  turnos: {$nT}  derivados: {$metricas['derivados']['pct']} %  no entendió: {$metricas['desconocido']['pct']} %  venta encaminada: {$metricas['venta_encaminada']['pct']} %  sombra coincide: {$metricas['embedding']['coincide_pct']} %  p50/p95: {$metricas['latencia_ms']['p50']}/{$metricas['latencia_ms']['p95']} ms\n";
echo 'Problemas: ' . json_encode($metricas['problemas']) . "\n";
echo "JSON: {$base}.json\nMD:   {$base}.md\nTransacción deshecha: no quedó nada en la base.\n";
