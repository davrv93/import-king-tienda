<?php
/**
 * Paridad de la búsqueda semántica de perfumes (Catalogo::sugerencias, herramienta `buscar_perfume` del agente) con las
 * frases con faltas de la simulación y con los falsos positivos del buscador fonético (20-10, hallazgos 5, 6, 9 y 14).
 * Corre contra el catálogo local real (24 Armaf). No toca la base.
 *
 *   docker exec ik_tienda_backend php tests/manual/bot_king_buscar_perfume.php [-v]
 *
 * Sale con 1 si alguna frase no da lo esperado.
 */

use App\Support\Botica\Bot\Catalogo;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$cid = 2;
$verboso = in_array('-v', $argv, true);
// [frase, nombre esperado del primer candidato ('' = ninguno), ¿se admite empate?]
$casos = [
    ['odysey blck', 'Odyssey Homme Black', false],
    ['club de nuit intense', 'Club de Nuit Intense Man', true],
    ['tienes el french kiss en stock', 'Odyssey French Kiss', false],
    ['precio del french kiss', 'Odyssey French Kiss', false],
    ['YUMYUM', 'Yum Yum', false],
    ['tienes spectra?', 'Odyssey Spectra', false],
    ['mejor solo el maleka', 'Club de Nuit Maleka', false],
    ['es por el cdn iconic', 'Club de Nuit Iconic', false],
    ['cunato cuesta el tofe cofe', 'Toffee Coffee', false],
    ['PRECIO DEL ODYSSEY MNADARIN', 'Odyssey Mandarin Sky', true],
    ['marshmelo', 'Odyssey Marshmallow', false],
    ['el go mago', 'Go Mango', false],
    ['tagher', 'Tag Her', false],
    ['bich party', 'Beach Party', false],
    ['silage', 'Club de Nuit Sillage', false],
    ['club de nuit de mujer', 'Club de Nuit Woman', false],
    ['odisey candy', 'Odyssey Candy', false],
    ['tienes candy y malkea', 'Odyssey Candy', true],
    ['limoni fresh', 'Odyssey Limoni Fresh Edition', false],
    ['hay marshmelo', 'Odyssey Marshmallow', false],
    // falsos positivos: no debe salir nada
    ['a partir de cuanto es mayorista', '', false],
    ['Luis Huaman dni 45678912 cel 987654321 agencia shalom cusco', '', false],
    ['avisame cuando haya', '', false],
    ['que tal el clima por alla', '', false],
    ['cuantos años tienes', '', false],
    ['quiero 3 bro', '', false],
    ['hola buenas tardes', '', false],
    ['a que numero yapeo', '', false],
];
$ok = 0; $mal = 0;
foreach ($casos as [$frase, $esperado, $admiteEmpate]) {
    $r = Catalogo::sugerencias($cid, $frase);
    $top = $r['candidatos'][0]['nombre'] ?? '';
    $bien = $esperado === '' ? $top === '' : ($top === $esperado && ($admiteEmpate || ! $r['empate']));
    $bien ? $ok++ : $mal++;
    $lista = implode(' · ', array_map(fn ($c) => $c['nombre'] . ' ' . number_format($c['puntuacion'], 2), $r['candidatos']));
    if ($verboso || ! $bien) printf("%-4s %-62s → %s%s\n", $bien ? 'ok' : 'FAIL', mb_substr($frase, 0, 60), $lista !== '' ? $lista : '(nada)', $r['empate'] ? ' [empate]' : '');
}
echo "\nbuscar_perfume: {$ok}/" . ($ok + $mal) . " frases como se esperaba\n";
exit($mal ? 1 : 0);
