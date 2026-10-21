<?php
/**
 * Siembra un guion del bot (Bot\Guion) desde una carpeta con `guion.json` y sus archivos:
 * sube cada foto/video al disco de archivos bajo guiones/{company_id}/ (las fotos se
 * reducen a JPEG de hasta 1280 px; los videos van tal cual), crea o reemplaza el guion y
 * lo deja ACTIVO. Funciona con FILESYSTEM_DRIVER=s3 (Garage) y con local: Guion::subir
 * prueba s3 y luego local.
 *
 *   docker cp <carpeta> ik_tienda_backend:/tmp/evidencia
 *   docker exec -u www-data ik_tienda_backend php tests/manual/guion_sembrar.php /tmp/evidencia [--company=2] [--reemplazar] [--seco]
 *
 * guion.json: {clave, titulo, etiqueta_menu, posicion_menu, activo, pasos: [{tipo: texto, texto, variantes?} | {tipo: foto|video, archivo, pie, variantes?}]}.
 * `variantes` (opcional, hasta 3 cadenas por paso): redacciones alternativas del texto o del pie. El bot manda una distinta a cada
 * cliente y no repite la última (Bot\Variantes). Se validan igual que el texto principal; con --seco también.
 * Los archivos se buscan en la carpeta (nunca en subcarpetas como `excluidas/`). Sin --reemplazar, si el guion ya
 * está guardado se detiene. --seco: lee y valida todo, no sube ni guarda nada. Sale con código 1 si algo falla.
 */

use App\Support\Botica\Bot\Guion;
use Illuminate\Support\Facades\DB;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$carpeta = null; $cid = 2; $reemplazar = false; $seco = false;
foreach (array_slice($argv, 1) as $a) {
    if (str_starts_with($a, '--company=')) $cid = (int) substr($a, 10);
    elseif ($a === '--reemplazar') $reemplazar = true;
    elseif ($a === '--seco') $seco = true;
    elseif ($a[0] !== '-') $carpeta = rtrim($a, '/');
}
$falla = function (string $m): void { fwrite(STDERR, "ERROR: {$m}\n"); exit(1); };
if ($carpeta === null || ! is_dir($carpeta)) $falla('indica la carpeta con guion.json');
if (! is_file("{$carpeta}/guion.json")) $falla("no existe {$carpeta}/guion.json");
if (! Guion::disponible()) $falla('falta la tabla wa_guiones (php artisan migrate)');

$j = json_decode((string) file_get_contents("{$carpeta}/guion.json"), true);
if (! is_array($j) || empty($j['pasos']) || ! is_array($j['pasos'])) $falla('guion.json no trae pasos');
$clave = (string) ($j['clave'] ?? Guion::EVIDENCIA);
if (! Guion::claveValida($clave)) $falla("clave «{$clave}» no válida");
if (count($j['pasos']) > Guion::MAX_PASOS) $falla('más de ' . Guion::MAX_PASOS . ' pasos');

$previo = Guion::de($cid, $clave);
if ($previo && $previo['guardado'] && ! $reemplazar) $falla("el guion «{$clave}» ya está guardado en la empresa {$cid} (" . count($previo['pasos']) . ' pasos); usa --reemplazar');

$etiqueta = trim((string) ($j['etiqueta_menu'] ?? ($previo['etiqueta_menu'] ?? 'Evidencia')));
if (mb_strlen($etiqueta) > 24) {
    // WhatsApp muestra 24 caracteres por fila: se queda lo de antes de «:» (o «-», «(») más el emoji final si lo hay, y se avisa.
    $base = trim((string) preg_replace('/\s*[:\-(].*$/u', '', $etiqueta));
    $emoji = preg_match('/((?:\p{So}|\p{Cs}|\x{FE0F})+)\s*$/u', $etiqueta, $me) ? ' ' . $me[1] : '';
    $corta = mb_substr(($base !== '' ? $base : $etiqueta) . $emoji, 0, 24);
    if (mb_strlen($corta) > 24 || trim($corta) === '') $corta = preg_replace('/\s+\S*$/u', '', mb_substr($etiqueta, 0, 24)) ?: mb_substr($etiqueta, 0, 24);
    echo "AVISO: la etiqueta del menú «{$etiqueta}» pasa de 24 caracteres; se usa «{$corta}» (cámbiala en la pantalla si prefieres otra).\n";
    $etiqueta = $corta;
}

echo "Guion «{$clave}» para la empresa {$cid}" . ($seco ? ' (SECO: no se sube ni guarda nada)' : '') . "\n";
$pasos = []; $subidos = [];
foreach (array_values($j['pasos']) as $k => $p) {
    $n = $k + 1;
    $tipo = (string) ($p['tipo'] ?? 'texto');
    // Variaciones del paso (texto o pie): se validan ya, también en --seco, con las reglas de Guion::guardar.
    try {
        $variantes = Guion::limpiarVariantes($cid, $n, trim((string) ($tipo === 'texto' ? ($p['texto'] ?? '') : ($p['pie'] ?? ''))), $p['variantes'] ?? []);
    } catch (\InvalidArgumentException $e) {
        $falla($e->getMessage());
    }
    $conVar = $variantes ? ['variantes' => $variantes] : [];
    $nVar = $variantes ? ' · ' . count($variantes) . ' variaciones' : '';
    if ($tipo === 'texto') {
        $pasos[] = ['tipo' => 'texto', 'texto' => (string) ($p['texto'] ?? '')] + $conVar;
        echo sprintf("  %2d. texto   %s%s\n", $n, mb_substr(str_replace("\n", ' ', (string) ($p['texto'] ?? '')), 0, 70), $nVar);
        continue;
    }
    if (! in_array($tipo, Guion::MEDIOS, true)) $falla("paso {$n}: tipo «{$tipo}» no existe");
    $archivo = basename((string) ($p['archivo'] ?? ''));
    $ruta = "{$carpeta}/{$archivo}";
    if ($archivo === '' || ! is_file($ruta)) $falla("paso {$n}: no existe el archivo «{$archivo}» en la carpeta");
    $bin = (string) file_get_contents($ruta);
    $mime = Guion::mimeDe($bin) ?? '';
    if ($tipo === 'video' && $mime !== 'video/mp4') $falla("paso {$n}: «{$archivo}» no es un mp4");
    if ($tipo === 'foto' && ! str_starts_with($mime, 'image/')) $falla("paso {$n}: «{$archivo}» no es una imagen JPEG/PNG/WebP");
    $dim = $tipo === 'foto' && function_exists('getimagesizefromstring') ? (@getimagesizefromstring($bin) ?: null) : null;
    $antes = sprintf('%s %s', $mime, number_format(strlen($bin) / 1024) . ' KB') . ($dim ? " {$dim[0]}×{$dim[1]}" : '');
    if ($seco) { echo sprintf("  %2d. %-7s %s (%s) → se subiría%s\n", $n, $tipo, $archivo, $antes, $nVar); $pasos[] = ['tipo' => $tipo, 'pie' => (string) ($p['pie'] ?? ''), 'imagen' => ['ruta' => "guiones/{$cid}/seco", 'mime' => $mime]] + $conVar; continue; }
    $r = Guion::subir($cid, $clave, $bin, $mime, $archivo);
    if ($r['imagen'] === null) $falla("paso {$n}: {$r['error']}");
    $img = $r['imagen'];
    $subidos[] = $img['ruta'];
    $despues = sprintf('%s %s', $img['mime'], number_format($img['bytes'] / 1024) . ' KB') . ($img['ancho'] ? " {$img['ancho']}×{$img['alto']}" : '');
    echo sprintf("  %2d. %-7s %s (%s) → %s · %s en %s%s\n", $n, $tipo, $archivo, $antes, $despues, basename($img['ruta']), $img['disco'], $nVar);
    $pasos[] = ['tipo' => $tipo, 'pie' => (string) ($p['pie'] ?? ''), 'imagen' => $img] + $conVar;
}

if ($seco) { echo "Lectura correcta: " . count($pasos) . " pasos.\n"; exit(0); }

try {
    $g = Guion::guardar($cid, $clave, [
        'titulo' => (string) ($j['titulo'] ?? ($previo['titulo'] ?? 'Evidencia de entregas')),
        'etiqueta_menu' => $etiqueta,
        'posicion_menu' => (int) ($j['posicion_menu'] ?? ($previo['posicion_menu'] ?? 6)),
        'activo' => array_key_exists('activo', $j) ? (bool) $j['activo'] : true,
        'pasos' => $pasos,
    ]);
} catch (\Throwable $e) {
    // Lo subido no se deja huérfano.
    foreach ($subidos as $ruta) Guion::borrarFoto($cid, $ruta);
    $falla('al guardar: ' . $e->getMessage());
}
$id = DB::table('wa_guiones')->where('company_id', $cid)->where('clave', $clave)->value('id');
$res = Guion::resumen($g);
$totalVar = array_sum(array_map(fn ($p) => count((array) ($p['variantes'] ?? [])), $g['pasos']));
echo "Guardado: wa_guiones id {$id} · «{$g['titulo']}» · menú {$g['posicion_menu']}: «{$g['etiqueta_menu']}» · " . ($g['activo'] ? 'ACTIVO' : 'apagado')
    . " · {$res['pasos']} pasos ({$res['textos']} textos, {$res['fotos']} fotos, {$res['videos']} videos) en {$res['envios']} tanda(s) · {$totalVar} variaciones\n";
$e = Guion::envio($g);
echo "Lo que manda el bot (" . count($e['respuestas']) . " mensajes" . ($e['siguiente'] !== null ? ', pide «más» para seguir' : ', completo') . "):\n";
foreach ($e['respuestas'] as $i => $r) {
    $txt = is_array($r) ? '[' . ($r['interactivo']['medio']['tipo'] ?? 'medio') . ' ' . basename((string) ($r['interactivo']['medio']['ruta'] ?? '')) . '] ' . $r['texto'] : $r;
    echo sprintf("  %2d. %s\n", $i + 1, mb_substr(str_replace("\n", ' ⏎ ', $txt), 0, 110));
}
exit(0);
