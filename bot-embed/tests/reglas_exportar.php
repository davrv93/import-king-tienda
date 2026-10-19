<?php
// Exporta lo que dicen las REGLAS actuales (Intencion::clasificar) para cada frase de data/prueba.jsonl.
//   docker cp data/prueba.jsonl ik_tienda_backend:/tmp/prueba.jsonl
//   docker exec -i ik_tienda_backend php < tests/reglas_exportar.php > data/reglas_prueba.jsonl
// Sin sesión salvo lo que trae `contexto` (espera=cantidad simula «¿cuántas unidades?» con un pedido abierto).
require '/var/www/html/vendor/autoload.php';
$app = require '/var/www/html/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

use App\Support\Botica\Bot\{Intencion, Config, Catalogo};

$cfg = Config::de(2);
foreach (file('/tmp/prueba.jsonl', FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $i => $l) {
    $f = json_decode($l, true);
    $ses = [];
    if (($f['contexto']['espera'] ?? null) === 'cantidad') $ses = ['espera' => 'cantidad', 'pedido' => ['id' => 1]];
    $r = Intencion::clasificar($f['texto'], $ses, $cfg, Catalogo::analizar(2, $f['texto']));
    echo json_encode(['i' => $i, 'texto' => $f['texto'], 'regla_intencion' => $r['intencion'], 'regla' => $r['regla'], 'confianza' => $r['confianza']], JSON_UNESCAPED_UNICODE) . "\n";
}
