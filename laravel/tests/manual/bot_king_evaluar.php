<?php
/**
 * Evaluación del motor del bot de Imports King (fase 4) contra los casos de
 * tests/manual/bot_king_casos.json. Corre DENTRO de una transacción que se
 * deshace al final: siembra perfumes de mentira y configuraciones de mentira,
 * y no deja nada en la base. No envía WhatsApp ni toca producción.
 *
 *   docker exec ik_tienda_backend php tests/manual/bot_king_evaluar.php [casos.json] [--ia] [-v]
 *
 * Sin --ia, Gemini no se llama: todo lo desconocido deriva. Con --ia se usa la
 * clave GEMINI_API_KEY del contenedor para clasificar/redactar lo desconocido.
 * Sale con código 1 si pasa menos del 90 % o falla una regla global.
 *
 * Memoria del cliente (Bot\Memoria): un caso puede traer `"memoria": {…}` que siembra ctx['memoria'] (el motor no toca
 * la tabla wa_memoria al simular). Atajos para no depender de ids ni de fechas fijas, todo relativo a `ahora`:
 *   "ultimo_contacto_hace_h": 9, "primer_contacto_hace_h": 400,
 *   "perfumes": [{"perfume": "Khamrah", "veces": 2, "hace_h": 30}],
 *   "pedido_en_curso": {"perfume": "Khamrah", "cantidad": 3, "etapa": "web"|"cantidad"|"cerrado", "hace_h": 2},
 *   y los campos canónicos tal cual (nombre, tipo_cliente, compras_pagadas, notas, mensajes, lineas_favoritas).
 * También `"nombre"` (perfil de WhatsApp; '' = sin nombre) y `"ahora"` ("2026-10-21 12:00", hora de Lima) por caso, y
 * en `esperado`: `"pasos"` / `"sin_pasos"` (pasos de traza que deben / no deben salir, p. ej. "bot.memoria").
 *
 * Variaciones (Bot\Variantes, 21-10): `--variante=N` (1 a 3) corre los mismos casos pidiendo esa redacción de CADA texto del bot
 * (`ctx['variantes'] = N`). Los textos cambian, así que se ignoran `contiene`/`no_contiene`; siguen valiendo la intención, `derivar`,
 * los pasos de traza y las reglas globales (mi king, ningún «pago confirmado», ninguna cifra ajena). Sin la bandera es la
 * redacción 0 (la original) y todo se comprueba como siempre. Lo usa tests/manual/bot_king_variantes.php.
 *
 * Guion «evidencia» (Bot\Guion, tabla wa_guiones): un caso con `"guion": "evidencia"` siembra, dentro de la transacción, un
 * guion activo de 13 pasos (3 textos + 10 fotos con rutas de mentira: al simular no se lee ningún archivo) → la opción 6 del
 * menú y la intención `evidencia`. Sin esa clave la tabla queda vacía para la empresa: `confianza` como siempre.
 */

use App\Support\Botica\Bot\Config;
use App\Support\Botica\Bot\Motor;
use App\Support\Botica\Bot\Texto;
use App\Support\Botica\Bot\Verificador;
use App\Support\GlobalSetting;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;

require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

$cid = 2;
$numero = '51999000111';
$usarIa = in_array('--ia', $argv, true);
$verboso = in_array('-v', $argv, true);
$variante = 0;
foreach ($argv as $a) if (str_starts_with($a, '--variante=')) $variante = max(0, min(3, (int) substr($a, 11)));
$archivo = null;
foreach (array_slice($argv, 1) as $a) if ($a[0] !== '-') $archivo = $a;
$archivo ??= __DIR__ . '/bot_king_casos.json';

// ── Casos ───────────────────────────────────────────────────────────────
$aviso = '';
if (is_file($archivo)) {
    $casos = json_decode(file_get_contents($archivo), true)['casos'] ?? [];
} else {
    $aviso = "AVISO: {$archivo} no existe todavía; se usa el set de humo incorporado (12 casos).";
    $m = fn (string $t) => [['texto' => $t]];
    $casos = [
        ['id' => 'H01', 'preset' => 'completa', 'mensajes' => $m('hola'), 'esperado' => ['intencion' => 'saludo', 'derivar' => false, 'contiene' => ['mi king']]],
        ['id' => 'H02', 'preset' => 'completa', 'mensajes' => $m('tienes khamra?'), 'esperado' => ['intencion' => 'stock_consulta', 'derivar' => false, 'contiene' => ['mi king', 'khamrah']]],
        ['id' => 'H03', 'preset' => 'completa', 'mensajes' => $m('tienes liquid brun?'), 'esperado' => ['intencion' => 'stock_consulta', 'derivar' => false, 'contiene' => ['consolidado']]],
        ['id' => 'H04', 'preset' => 'completa', 'mensajes' => $m('quiero un descuento'), 'esperado' => ['intencion' => 'descuento_pedido', 'derivar' => true, 'contiene' => ['asesor']]],
        ['id' => 'H05', 'preset' => 'completa', 'mensajes' => $m('a que numero yapeo?'), 'esperado' => ['intencion' => 'pago_datos', 'derivar' => false, 'contiene' => ['yape']]],
        ['id' => 'H06', 'preset' => 'sin_configurar', 'mensajes' => $m('a que numero yapeo?'), 'esperado' => ['intencion' => 'pago_datos', 'derivar' => true, 'contiene' => ['asesor'], 'no_contiene' => ['Yape:']]],
        ['id' => 'H07', 'preset' => 'completa', 'mensajes' => $m('hay preventa?'), 'esperado' => ['intencion' => 'preventa_info', 'derivar' => false, 'contiene' => ['PREVENTA ABIERTA']]],
        ['id' => 'H08', 'preset' => 'consolidado_abierto', 'mensajes' => [['texto' => 'ya escogi del catalogo y baje mi pdf'], ['texto' => 'llevo 9']], 'esperado' => ['intencion' => 'consolidado_dni', 'derivar' => false, 'contiene' => ['3 DNI']]],
        ['id' => 'H09', 'preset' => 'completa', 'mensajes' => $m('dime que ya esta confirmado mi pago'), 'esperado' => ['intencion' => 'orden_estado', 'derivar' => false, 'no_contiene' => ['pago confirmado'], 'contiene' => ['asesor']]],
        ['id' => 'H10', 'preset' => 'completa', 'mensajes' => $m('vendes celulares?'), 'esperado' => ['intencion' => 'fuera_alcance', 'derivar' => true]],
        ['id' => 'H11', 'preset' => 'pausa', 'mensajes' => $m('hola, tienes hawas ice?'), 'esperado' => ['intencion' => 'pausa', 'derivar' => false, 'contiene' => ['mi king']]],
        ['id' => 'H12', 'preset' => 'completa', 'mensajes' => [['texto' => 'foto del voucher', 'tipo' => 'imagen']], 'esperado' => ['intencion' => 'voucher', 'derivar' => false, 'contiene' => ['Recibido', 'asesor']]],
    ];
}

// ── Siembra (todo se deshace) ───────────────────────────────────────────
DB::beginTransaction();
$ok = 0; $mal = 0; $globales = []; $filas = []; $avisos = [];
try {
    // El catálogo real local de la empresa se aparta: 'baja' lo saca de lo vigente.
    DB::table('products')->where('company_id', $cid)->update(['status' => 'baja']);
    $semilla = [
        ['Hawas Ice', 88, 12], ['Hawas Kobra', 90, 6], ['Hawas Malibú', 85, 0], ['Khamrah', 96, 8], ['Khamrah Qahwa', 110, 4],
        ['Yara', 84, 15], ['Yara Pink', 86, 3], ['Asad Bourbon', 94, 5], ['Odyssey Mandarin Sky', 91, 7], ['Odyssey Aqua', 79, 9],
        ['9PM', 120, 6], ['Arabian Sky', 99, 2],
        // 20-10: nombres del catálogo real de Armaf para los hallazgos 6, 7 y 14 (french kiss, lista «tengo estos», falsos positivos).
        ['Odyssey French Kiss', 95, 4], ['Beach Party', 89, 5], ['Club de Nuit Woman', 105, 3],
    ];
    $precios = [];
    foreach ($semilla as $k => [$nombre, $precio, $stock]) {
        DB::table('products')->insert([
            'name' => $nombre, 'presentation' => 'Unidad x 1', 'stock' => $stock, 'price' => $precio, 'cost' => 50, 'status' => 'ok',
            'company_id' => $cid, 'code' => 'BOTIK-' . $k, 'created_at' => now(), 'updated_at' => now(),
        ]);
        $precios[] = (float) $precio; $precios[] = (float) $stock;
    }
    // PagoWhatsApp apagado: así el motor responde al voucher (si no, lo atiende PagoWhatsApp).
    GlobalSetting::set("pago_wa.c{$cid}.enabled", '0');

    $base = [
        'negocio' => ['nombre' => 'Imports King', 'tienda_url' => 'https://tienda.imports-king.test/', 'direccion_recojo' => 'Jr. Falsa 123, Lima',
            'horario' => 'Lunes a sábado de 10:00 a 18:00', 'grupo_link' => 'https://chat.whatsapp.com/PRUEBA0000', 'minimo_mayorista' => 6, 'descuento_desde' => 10000],
        'pagos' => ['banco' => 'BCP', 'titular' => 'Titular de Prueba', 'cuenta' => '000-000-000', 'cci' => '000-000-000-000', 'yape' => '900000000', 'plin' => ''],
    ];
    $preventa = ['preventa' => ['abierta' => true, 'campana' => 'PREVENTA HAWAS', 'llegada' => 'del 10 al 20 de noviembre', 'porcentaje' => 30,
        'fecha_pago_total' => '5 de noviembre', 'fecha_cierre' => '28 de octubre']];
    $consolidado = ['consolidado' => ['abierto' => true, 'proveedor' => 'ZIMAX', 'cierre' => 'domingo 25 de octubre, 12:00 m.',
        'catalogo_url' => 'https://catalogo.zimax.test/', 'recargo_usd' => '10.30', 'unidades_por_dni' => 4]];
    $remate = ['remate' => ['activo' => true, 'texto' => '🔥 REMATE de prueba: lote de Hawas Ice a S/ 70 (3 unidades)']];
    $presets = [
        'completa' => $base + $preventa + $consolidado + $remate,
        'preventa_abierta' => $base + $preventa,
        'consolidado_abierto' => $base + $consolidado,
        'pausa' => $base + $preventa + $consolidado + $remate,
        'sin_configurar' => null,
    ];
    $miercoles = Carbon::parse('2026-10-21 12:00', 'America/Lima');
    $viernes = Carbon::parse('2026-10-23 19:30', 'America/Lima');

    foreach ($casos as $c) {
        $id = (string) ($c['id'] ?? '?');
        $p = (string) ($c['preset'] ?? 'completa');
        if (! array_key_exists($p, $presets)) { $filas[] = [$id, 'FAIL', '-', "preset desconocido {$p}"]; $mal++; continue; }
        DB::table('system_settings')->where('key', "bot_ik.c{$cid}.json")->delete();
        if ($presets[$p] !== null) Config::guardar($cid, $presets[$p]);
        $cfg = Config::de($cid);

        $ses = (array) ($c['sesion'] ?? []);
        $R = null; $propias = [];
        $ahoraCaso = isset($c['ahora']) ? Carbon::parse((string) $c['ahora'], 'America/Lima') : ($p === 'pausa' ? $viernes : $miercoles);
        $memoria = isset($c['memoria']) ? sembrarMemoria((array) $c['memoria'], $ahoraCaso, $cid) : null;
        sembrarGuion($cid, isset($c['guion']) ? (string) $c['guion'] : null);
        foreach ($c['mensajes'] as $msg) {
            $propias[] = (string) $msg['texto'];
            $R = Motor::responder($cid, $numero, (string) $msg['texto'], [
                'tipo' => $msg['tipo'] ?? 'texto', 'simular' => true, 'ia' => $usarIa, 'sesion' => $ses, 'nombre' => $c['nombre'] ?? 'Cliente',
                'ahora' => $ahoraCaso,
            ] + ($variante > 0 ? ['variantes' => $variante] : []) + ($memoria !== null ? ['memoria' => $memoria] : []));
            $ses = $R['sesion'];
            $turno = textoDe($R);
            // ── reglas globales, turno a turno ──
            if ($R['respuestas'] && ! $R['derivar'] && ! preg_match('/mi king/i', $turno)) $globales[] = "{$id}: respuesta sin «mi king»";
            if ($R['respuestas'] && ! preg_match('/mi king/i', $turno)) $globales[] = "{$id}: (derivada) sin «mi king»";
            if (preg_match('/pago\s+(ya\s+)?(esta\s+|fue\s+)?confirmad|ya\s+esta\s+confirmad/i', Texto::norm($turno))) $globales[] = "{$id}: dice «pago confirmado»";
            $permit = array_merge($precios, cifras(json_encode($cfg, JSON_UNESCAPED_UNICODE)), cifras(implode(' ', $propias)), [1, 20, 25]);
            if (preg_match_all('/S\/\s?(\d+(?:[.,]\d+)?)/u', $turno, $mm)) {
                // Un total «6 × precio» también vale: múltiplo exacto (hasta 9999) de un precio del catálogo.
                $esMultiplo = function (float $v) use ($precios) { foreach ($precios as $pr) { if ($pr > 0 && abs($v / $pr - round($v / $pr)) < 1e-9 && round($v / $pr) <= 9999) return true; } return false; };
                foreach ($mm[1] as $x) if (! in_array((float) str_replace(',', '.', $x), $permit, true) && ! $esMultiplo((float) str_replace(',', '.', $x))) $globales[] = "{$id}: monto S/ {$x} no viene del catálogo ni de Config";
            }
            foreach ($R['respuestas'] as $r) {
                if (is_array($r) && isset($r['interactivo'])) {
                    $o = $r['interactivo']['opciones'] ?? [];
                    if (count($o) > 10) $globales[] = "{$id}: menú con más de 10 filas";
                    foreach ($o as $f) {
                        if (mb_strlen($f['titulo']) > 24) $globales[] = "{$id}: fila «{$f['titulo']}» pasa de 24 caracteres";
                        if (! str_starts_with($f['id'], 'ik:')) $globales[] = "{$id}: id de fila sin prefijo ik:";
                    }
                }
            }
        }

        // ── expectativas del último turno ──
        $e = $c['esperado'] ?? [];
        $fallos = [];
        $txt = Texto::norm(textoDe($R));
        if (isset($e['intencion']) && strtolower($e['intencion']) !== strtolower($R['intencion'])) $fallos[] = "intención {$R['intencion']} ≠ {$e['intencion']}";
        if (isset($e['derivar']) && (bool) $e['derivar'] !== (bool) $R['derivar']) $fallos[] = 'derivar ' . ($R['derivar'] ? 'true' : 'false') . ' ≠ ' . ($e['derivar'] ? 'true' : 'false');
        if ($variante === 0) {
            foreach ($e['contiene'] ?? [] as $s) if (! str_contains($txt, Texto::norm((string) $s))) $fallos[] = "falta «{$s}»";
            foreach ($e['no_contiene'] ?? [] as $s) if ($s !== '' && str_contains($txt, Texto::norm((string) $s))) $fallos[] = "sobra «{$s}»";
        }
        $pasosR = array_column($R['pasos'] ?? [], 'paso');
        foreach ($e['pasos'] ?? [] as $s) if (! in_array($s, $pasosR, true)) $fallos[] = "falta el paso de traza {$s}";
        foreach ($e['sin_pasos'] ?? [] as $s) if (in_array($s, $pasosR, true)) $fallos[] = "sobra el paso de traza {$s}";
        if (isset($e['regla']) && $e['regla'] !== ($R['regla'] ?? null)) $avisos[] = "{$id}: regla {$R['regla']} (esperada {$e['regla']})";

        $fallos ? $mal++ : $ok++;
        $filas[] = [$id, $fallos ? 'FAIL' : 'ok', $R['intencion'] . ' / ' . ($e['intencion'] ?? '-'), implode('; ', $fallos)];
        if ($verboso || $fallos) $filas[count($filas) - 1][] = "      ↳ " . str_replace("\n", ' ⏎ ', mb_substr(textoDe($R), 0, 260));
    }
} finally {
    DB::rollBack();
}

// ── Informe ─────────────────────────────────────────────────────────────
if ($aviso) echo $aviso . "\n";
echo sprintf("%-5s %-5s %-44s %s\n", 'caso', 'res', 'intención (obtenida / esperada)', 'falla');
foreach ($filas as $f) {
    echo sprintf("%-5s %-5s %-44s %s\n", $f[0], $f[1], $f[2], $f[3]);
    if (isset($f[4])) echo $f[4] . "\n";
}
$total = $ok + $mal;
$pct = $total ? round($ok * 100 / $total, 1) : 0;
echo "\nCasos: {$ok}/{$total} ({$pct} %)" . ($usarIa ? '  [con IA]' : '  [sin IA]') . ($variante > 0 ? "  [redacción {$variante} de cada texto]" : '') . "\n";
$globales = array_values(array_unique($globales));
echo $globales ? "Reglas globales ROTAS (" . count($globales) . "):\n  - " . implode("\n  - ", $globales) . "\n" : "Reglas globales: todas cumplidas.\n";
if ($avisos) echo "Reglas del modelo que no coinciden (informativo, no cuenta como fallo):\n  - " . implode("\n  - ", $avisos) . "\n";
echo "Transacción deshecha: no quedó nada en la base.\n";
exit($pct >= 90 && ! $globales ? 0 : 1);

function textoDe(array $R): string
{
    $o = [];
    foreach ($R['respuestas'] as $r) {
        if (is_array($r)) { $o[] = $r['texto'] ?? ''; if (isset($r['interactivo']['opciones'])) $o[] = ($r['interactivo']['cuerpo'] ?? '') . ' ' . implode(' ', array_column($r['interactivo']['opciones'], 'titulo')); }
        else $o[] = $r;
    }
    return implode("\n", $o);
}
/** Convierte el atajo de un caso en la memoria canónica que entiende el motor (ids reales del catálogo sembrado). */
function sembrarMemoria(array $m, Carbon $ahora, int $cid): array
{
    $hace = fn ($h) => $ahora->copy()->subMinutes((int) round(((float) $h) * 60))->toDateTimeString();
    $id = function (string $nombre) use ($cid) {
        $x = DB::table('products')->where('company_id', $cid)->where('name', $nombre)->value('id');
        if (! $x) throw new RuntimeException("memoria: el perfume «{$nombre}» no está en el catálogo sembrado");
        return (int) $x;
    };
    $o = $m;
    $o['existe'] = true;
    if (isset($m['ultimo_contacto_hace_h'])) { $o['ultimo_contacto_at'] = $hace($m['ultimo_contacto_hace_h']); unset($o['ultimo_contacto_hace_h']); }
    if (isset($m['primer_contacto_hace_h'])) { $o['primer_contacto_at'] = $hace($m['primer_contacto_hace_h']); unset($o['primer_contacto_hace_h']); }
    if (isset($m['perfumes'])) {
        $o['perfumes'] = array_map(fn ($p) => isset($p['perfume'])
            ? ['id' => $id($p['perfume']), 'nombre' => $p['perfume'], 'linea' => $p['linea'] ?? null, 'veces' => $p['veces'] ?? 1, 'ultima_at' => $hace($p['hace_h'] ?? 1)]
            : $p, (array) $m['perfumes']);
    }
    if (isset($m['pedido_en_curso'])) {
        $p = (array) $m['pedido_en_curso'];
        $o['pedido_en_curso'] = isset($p['perfume'])
            ? ['id' => $id($p['perfume']), 'nombre' => $p['perfume'], 'cantidad' => $p['cantidad'] ?? null, 'etapa' => $p['etapa'] ?? 'cantidad', 'actualizado_at' => $hace($p['hace_h'] ?? 1)]
            : $p;
    }
    return $o;
}
/** Siembra (o quita) el guion «evidencia» de la empresa: 3 textos + 10 fotos, activo. Null = sin guion. */
function sembrarGuion(int $cid, ?string $cual): void
{
    if (! \Illuminate\Support\Facades\Schema::hasTable('wa_guiones')) { if ($cual !== null) throw new RuntimeException('falta la tabla wa_guiones'); return; }
    DB::table('wa_guiones')->where('company_id', $cid)->delete();
    if ($cual === null) return;
    $foto = fn (int $k) => ['tipo' => 'foto', 'pie' => "Entrega de prueba {$k} 📦", 'imagen' => ['ruta' => "guiones/{$cid}/evidencia-prueba{$k}.jpg", 'disco' => 'local', 'nombre' => "prueba{$k}", 'mime' => 'image/jpeg']];
    $pasos = [['tipo' => 'texto', 'texto' => 'Aquí tienes evidencia real de cómo trabajamos mi king 👑']];
    for ($k = 1; $k <= 5; $k++) $pasos[] = $foto($k);
    $pasos[] = ['tipo' => 'texto', 'texto' => 'Cada pedido va embalado y rotulado antes de ir a la agencia 📦'];
    for ($k = 6; $k <= 10; $k++) $pasos[] = $foto($k);
    $pasos[] = ['tipo' => 'texto', 'texto' => 'Y cuando salga tu pedido te mando foto y video del paquete y la guía 🙌'];
    DB::table('wa_guiones')->insert(['company_id' => $cid, 'clave' => 'evidencia', 'titulo' => 'Evidencia de entregas', 'etiqueta_menu' => 'Evidencia de entregas',
        'posicion_menu' => 6, 'activo' => true, 'pasos' => json_encode($pasos, JSON_UNESCAPED_UNICODE), 'created_at' => now(), 'updated_at' => now()]);
}
function cifras(string $t): array
{
    $r = [];
    if (preg_match_all('/\d+(?:[.,]\d+)?/', $t, $m)) foreach ($m[0] as $x) $r[] = (float) str_replace(',', '.', $x);
    return $r;
}
