<?php
/**
 * Prueba manual del cliente Embedding contra el servicio ik-embed (local: http://embed:8000).
 * No toca la base ni envía WhatsApp.
 *
 *   docker exec ik_tienda_backend php tests/manual/embedding_probar.php
 *
 * Con el servicio caído o EMBED_URL vacío muestra «null» en cada frase (es lo esperado: el bot sigue con sus reglas).
 */

use App\Support\Botica\Bot\Embedding;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

echo 'EMBED_URL = ' . (Embedding::disponible() ? Embedding::url() : '(vacío: desactivado)') . "\n\n";

$casos = [
    ['hola buenas, tienes khamra?', []],
    ['a cuanto el hawas ice xfa', []],
    ['jaja ya son las 9 y sigo en la chamba', []],
    ['quien gano el partido anoche', []],
    ['me hacen un descuentito si llevo 10?', []],
    ['mi paquete no llego a la agencia', []],
    ['quiero separar 4 yara de la preventa', []],
    ['6', ['espera' => 'cantidad']],
    ['una docena', ['espera' => 'cantidad']],
    ['asdfgh', []],
];
$ok = 0;
foreach ($casos as [$t, $ctx]) {
    $t0 = microtime(true);
    $r = Embedding::clasificar($t, $ctx);
    $ms = (int) round((microtime(true) - $t0) * 1000);
    if ($r === null) {
        echo sprintf("%-42s -> null (%d ms)\n", $t, $ms);
        continue;
    }
    $ok++;
    echo sprintf("%-42s -> %-18s conf=%.2f activa=%s no_venta=%.2f  [servicio %d ms, ida y vuelta %d ms]\n",
        $t, $r['intencion'], $r['confianza'], $r['activa'] ? 'sí' : 'no', $r['no_venta'] ?? 0, $r['ms'], $ms);
}
echo "\n$ok de " . count($casos) . " respondieron.\n";
exit(Embedding::disponible() && $ok === 0 ? 1 : 0);
