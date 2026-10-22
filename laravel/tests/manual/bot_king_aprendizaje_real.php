<?php
/**
 * UNA corrida real contra Gemini con casos SINTÉTICOS (sin datos de clientes ni de producción) para ver la calidad de las
 * sugerencias del aprendizaje. No escribe en la base: llama a AprendizajeGemini::lote() y muestra lo que devolvió el modelo
 * ya validado. Gasta una llamada (~4 mil tokens).
 *
 *   docker exec -i ik_tienda_backend php tests/manual/bot_king_aprendizaje_real.php [--cid=2]
 */

use App\Support\Botica\Bot\AprendizajeGemini;
use App\Support\Botica\Bot\Catalogo;
use App\Support\Botica\Bot\Config;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$cid = 2;
foreach ($argv as $a) if (str_starts_with($a, '--cid=')) $cid = (int) substr($a, 6);
if (! AprendizajeGemini::disponible()) { echo "Sin GEMINI_API_KEY en este contenedor.\n"; exit(2); }

$productos = [];
foreach (Catalogo::productos($cid) as $p) $productos[(int) $p->id] = (string) $p->name;
echo 'Modelos: ' . implode(', ', AprendizajeGemini::modelos()) . "\nProductos del catálogo (solo nombres): " . count($productos) . "\n\n";

$c = fn (string $id, string $senal, string $texto, array $ctx, array $bot) => ['id' => $id, 'senal' => $senal, 'texto' => $texto, 'contexto' => $ctx, 'bot' => $bot];
$casos = [
    $c('c1', 'auditoria', 'hola, ¿me pasas el número de Yape para pagar mi pedido?', [], ['intencion' => 'orden_estado', 'regla' => '§10.5', 'respuesta' => 'Para ver tu orden mi king, pásame tu código OV01-…']),
    $c('c2', 'reconduce', 'ya mi rey', [['de' => 'bot', 'texto' => 'El Khamrah está a su precio de catálogo mi king 👑 ¿Cuántas unidades?'], ['de' => 'cliente', 'texto' => 'ya lo voy a pensar']], ['intencion' => 'charla', 'reconducia' => true, 'respuesta' => 'Jaja mi king 😄 ¿Qué perfume te llevo?']),
    $c('c3', 'baja_confianza', 'pediré cerca a. un k', [['de' => 'cliente', 'texto' => 'quiero revender'], ['de' => 'bot', 'texto' => 'El mínimo mayorista lo define el asesor mi king.']], ['intencion' => 'mayorista_minimo', 'regla' => '§10.2', 'respuesta' => 'Desde 6 unidades ya es mayorista mi king.']),
    $c('c4', 'baja_confianza', '780 soles aprox', [['de' => 'bot', 'texto' => 'Desde 6 unidades ya es mayorista mi king.']], ['intencion' => 'mayorista_minimo', 'regla' => '§10.2', 'respuesta' => 'Desde 6 unidades ya es mayorista mi king.']),
    $c('c5', 'desconocido', 'ahora te envío', [['de' => 'bot', 'texto' => 'Puedes depositar a la cuenta de abajo mi king. Cuando pagues, mándame la cap por aquí 👑']], ['intencion' => 'desconocido', 'reconducia' => true, 'respuesta' => 'Aquí estoy mi king 👑 ¿qué perfume buscas?']),
    $c('c6', 'respuesta_repetida', 'ok a ver', [['de' => 'cliente', 'texto' => 'quiero info'], ['de' => 'bot', 'texto' => 'Aquí estoy mi king 👑 ¿qué perfume buscas?']], ['intencion' => 'desconocido', 'reconducia' => true, 'respuesta' => 'Aquí estoy mi king 👑 ¿qué perfume buscas?']),
    $c('c7', 'desconocido', 'tienen el cdn intense? el de lattafa no', [], ['intencion' => 'desconocido', 'reconducia' => true, 'respuesta' => '¿Me mandas una foto de la caja mi king?']),
    $c('c8', 'embedding_difiere', 'como se si es original', [], ['intencion' => 'como_funciona', 'e5' => 'confianza (0.82)', 'respuesta' => 'Comprar es fácil mi king: entra a la tienda y arma tu pedido.']),
    $c('c9', 'derivacion', 'quiero comprarlo todo y que me lo manden a trujillo, cuanto sale el envio', [], ['intencion' => 'envio_info', 'derivo_por' => 'intención sin respuesta: envio_info', 'respuesta' => 'Déjame confirmarlo con el asesor y te aviso mi king.']),
    $c('c10', 'auditoria', 'tienes hawas ice?', [], ['intencion' => 'stock_consulta', 'regla' => '§10.1', 'respuesta' => 'Sí mi king, el Hawas Ice está disponible. ¿Cuántas unidades te llevo?']),
];

$g = AprendizajeGemini::lote($casos, ['cid' => $cid, 'cfg' => Config::de($cid), 'productos' => $productos]);
printf("modelo: %s · llamadas: %d · tokens: %d · %d ms · error: %s\n\n", $g['modelo'], $g['llamadas'], $g['tokens'], $g['ms'], $g['error'] ?? 'ninguno');
foreach ($casos as $x) {
    echo "── {$x['id']} [{$x['senal']}] «{$x['texto']}»\n   el bot: " . json_encode($x['bot'], JSON_UNESCAPED_UNICODE) . "\n";
    if (isset($g['items'][$x['id']])) {
        $r = $g['items'][$x['id']];
        echo '   → entendió: ' . ($r['bot_entendio'] ? 'sí' : 'NO') . ' · tipo ' . $r['tipo'] . "\n   → " . json_encode($r['sugerencia'], JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT) . "\n";
    } else {
        echo '   → RECHAZADO: ' . ($g['rechazados'][$x['id']] ?? 'sin respuesta') . "\n";
    }
}
