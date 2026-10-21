<?php

namespace App\Support\Botica\Bot;

use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Gemini para tres cosas, y nada más:
 *   (a) clasificar un texto libre que las reglas no entendieron (JSON);
 *   (b) redactar corto el consejo para revendedores o una charla ligera;
 *   (c) el agente con herramientas (agente(): function calling sobre Bot\Herramientas, ficha resources/bot/agente.md).
 *
 * Las cifras NUNCA las pone el modelo: se le dan en un bloque de HECHOS y todo
 * lo que devuelva pasa por el Verificador. Sin clave, con ia.activa=false, con
 * error o con tiempo agotado devuelve ['error' => …] y el motor cae a su
 * respuesta fija. Nunca lanza.
 */
final class Llm
{
    private const TIMEOUT = 20;     // segundos en total (modelo principal + respaldo)

    public static function clave(): string
    {
        $k = trim((string) env('GEMINI_API_KEY'));
        return $k !== '' ? $k : trim((string) env('GEMINI_API_KEY_FALLBACK'));
    }

    public static function disponible(array $cfg): bool
    {
        return ! empty($cfg['ia']['activa']) && self::clave() !== '';
    }

    /** Resumen del modelo de venta, ya sin precios ni datos reales. */
    public static function digest(): string
    {
        static $d = null;
        if ($d === null) {
            $f = resource_path('bot/modelo_venta_digest.md');
            $d = is_file($f) ? File::get($f) : '';
        }
        return $d;
    }

    /**
     * @return array{intencion:?string, charla:bool, modelo:string, ms:int, tokens:?int, error:?string}
     */
    public static function clasificar(string $texto, array $intenciones, ?string $ultima = null): array
    {
        $sistema = "Clasificas mensajes de clientes de Imports King (perfumes árabes, WhatsApp, Perú) en UNA intención.\n"
            . 'Intenciones válidas: ' . implode(', ', $intenciones) . ", charla, desconocido.\n"
            . "Usa «charla» solo para conversación ligera sin pedido (risas, comentarios, frases sociales) y «desconocido» si no estás seguro.\n"
            . ($ultima ? "La intención anterior del cliente fue: {$ultima}.\n" : '')
            . 'Responde SOLO este JSON: {"intencion":"..."}';
        $r = self::llamar($sistema, 'Mensaje del cliente: «' . mb_substr($texto, 0, 400) . '»', 0.0, 60, true);
        if ($r['error'] !== null) return $r + ['intencion' => null, 'charla' => false];
        $j = json_decode(trim(preg_replace('/^```(?:json)?|```$/m', '', (string) $r['texto'])), true);
        $i = is_array($j) ? (string) ($j['intencion'] ?? '') : '';
        if ($i === 'charla') return ['intencion' => null, 'charla' => true, 'error' => null] + $r;
        if (! in_array($i, $intenciones, true)) return ['intencion' => null, 'charla' => false, 'error' => $i === '' ? 'salida_invalida' : null] + $r;
        return ['intencion' => $i, 'charla' => false, 'error' => null] + $r;
    }

    /**
     * Redacta la respuesta de chat para un objetivo, usando SOLO los hechos.
     *
     * @return array{texto:?string, modelo:string, ms:int, tokens:?int, error:?string}
     */
    public static function redactar(string $objetivo, string $textoCliente, array $hechos): array
    {
        $sistema = self::digest() . "\n\n## Tu tarea ahora\n{$objetivo}\n"
            . "Usa únicamente estos HECHOS para cualquier cifra, fecha, cuenta o dato:\n"
            . ($hechos ? '- ' . implode("\n- ", $hechos) : '- (ninguno: no menciones cifras)') . "\n"
            . 'Responde solo con el mensaje para el cliente: 1 a 3 líneas, en español de Perú, con «mi king» una vez.';
        return self::llamar($sistema, 'Mensaje del cliente: «' . mb_substr($textoCliente, 0, 400) . '»', 0.5, 220, false);
    }

    /** Modelos a probar, en orden: el principal y, si está configurado, el de respaldo. */
    private static function modelos(): array
    {
        return array_values(array_unique(array_filter([(string) env('GEMINI_MODEL', 'gemini-3.1-flash-lite'), (string) env('GEMINI_FALLBACK_MODEL', 'gemini-3.5-flash-lite')])));
    }

    /**
     * El agente con herramientas (ficha §7–§9): system prompt por capas, `tools` con las declaraciones, el historial como
     * `contents`, y un bucle de hasta $maxHerramientas llamadas a herramientas con $presupuestoS segundos en total.
     * $ejecutar(nombre, args) devuelve el arreglo que se le devuelve al modelo como `functionResponse`.
     *
     * Devuelve el texto final (JSON {"mensajes":[…],"siguiente":…} o lo que haya dicho), las herramientas pedidas con sus
     * respuestas, tokens y ms. Nunca lanza: con error devuelve ['error' => …] y el motor sigue con sus reglas.
     *
     * @param  array<int,array{role:string,parts:array}> $contents
     * @return array{texto:?string, herramientas:array, modelo:string, ms:int, tokens:?int, llamadas:int, error:?string}
     */
    public static function agente(string $sistema, array $contents, array $declaraciones, callable $ejecutar, int $maxHerramientas = 3, float $presupuestoS = 6.0): array
    {
        $clave = self::clave();
        $modelos = self::modelos();
        $salida = ['texto' => null, 'herramientas' => [], 'modelo' => $modelos[0] ?? '', 'ms' => 0, 'tokens' => null, 'llamadas' => 0, 'error' => 'sin_clave'];
        if ($clave === '') return $salida;
        $t0 = microtime(true);
        $tokens = 0;
        $usadas = 0;
        $modeloIdx = 0;
        try {
            for ($ronda = 0; $ronda <= $maxHerramientas; $ronda++) {
                $restante = $presupuestoS - (microtime(true) - $t0);
                if ($restante < 1.0) { $salida['error'] = 'tiempo_agotado'; break; }
                $cuerpo = [
                    'systemInstruction' => ['parts' => [['text' => $sistema]]],
                    'contents' => $contents,
                    'tools' => [['functionDeclarations' => $declaraciones]],
                    // Con herramientas no se pide responseMimeType: el modelo decide si llama o contesta (el JSON se extrae del texto).
                    'generationConfig' => ['temperature' => 0.3, 'maxOutputTokens' => 500],
                ];
                $r = null;
                // Mismo respaldo de modelo que llamar(): si el principal falla (HTTP/excepción) se prueba el siguiente una vez.
                for (; $modeloIdx < count($modelos); $modeloIdx++) {
                    $modelo = $modelos[$modeloIdx];
                    $salida['modelo'] = $modelo;
                    $restante = $presupuestoS - (microtime(true) - $t0);
                    if ($restante < 1.0) break;
                    try {
                        $salida['llamadas']++;
                        $r = Http::timeout((int) max(1, ceil($restante)))->post(
                            'https://generativelanguage.googleapis.com/v1beta/models/' . rawurlencode($modelo) . ':generateContent?key=' . $clave, $cuerpo);
                        if ($r->successful()) break;
                        $salida['error'] = 'http_' . $r->status();
                        $salida['detalle_error'] = mb_substr((string) $r->json('error.message'), 0, 200);
                        Log::info('Bot IK Llm agente ' . $salida['error'] . ': ' . $salida['detalle_error']);
                        $r = null;
                    } catch (\Throwable $e) {
                        $salida['error'] = 'excepcion_' . class_basename($e);
                        Log::info('Bot IK Llm agente: ' . $e->getMessage());
                        $r = null;
                    }
                }
                if ($r === null) break;
                $tokens += (int) ($r->json('usageMetadata.totalTokenCount') ?? 0);
                $salida['tokens'] = $tokens;
                $parts = (array) ($r->json('candidates.0.content.parts') ?? []);
                $llamadas = array_values(array_filter($parts, fn ($p) => is_array($p) && isset($p['functionCall'])));
                if (! $llamadas) {
                    $texto = '';
                    foreach ($parts as $p) if (is_array($p) && isset($p['text'])) $texto .= (string) $p['text'];
                    $texto = trim($texto);
                    if ($texto === '') { $salida['error'] = 'respuesta_vacia'; break; }
                    $salida['texto'] = $texto;
                    $salida['error'] = null;
                    break;
                }
                if ($usadas >= $maxHerramientas) { $salida['error'] = 'demasiadas_herramientas'; break; }
                // Se devuelve al modelo lo que dijo (sus functionCall) y, en el turno siguiente, la respuesta de cada herramienta.
                $eco = [];
                foreach ($parts as $p) {
                    if (! is_array($p)) continue;
                    // `args` vacío se decodifica como lista y Gemini lo rechaza al devolvérselo: siempre objeto.
                    if (isset($p['functionCall'])) $p['functionCall']['args'] = (object) ((array) ($p['functionCall']['args'] ?? []));
                    if (isset($p['functionCall']) || isset($p['text'])) $eco[] = $p;
                }
                $contents[] = ['role' => 'model', 'parts' => $eco];
                $respuestas = [];
                foreach ($llamadas as $p) {
                    if ($usadas >= $maxHerramientas) break;
                    $usadas++;
                    $nombre = (string) ($p['functionCall']['name'] ?? '');
                    $args = (array) ($p['functionCall']['args'] ?? []);
                    $res = $ejecutar($nombre, $args);
                    $salida['herramientas'][] = ['nombre' => $nombre, 'args' => $args, 'respuesta' => $res];
                    $respuestas[] = ['functionResponse' => ['name' => $nombre, 'response' => is_array($res) && $res ? $res : ['resultado' => $res]]];
                }
                $contents[] = ['role' => 'user', 'parts' => $respuestas];
            }
        } catch (\Throwable $e) {
            $salida['error'] = 'excepcion_' . class_basename($e);
            Log::info('Bot IK Llm agente: ' . $e->getMessage());
        }
        $salida['ms'] = (int) round((microtime(true) - $t0) * 1000);
        return $salida;
    }

    /** @return array{texto:?string, modelo:string, ms:int, tokens:?int, error:?string} */
    private static function llamar(string $sistema, string $usuario, float $temperatura, int $maxTokens, bool $json): array
    {
        $clave = self::clave();
        $modelos = self::modelos();
        $salida = ['texto' => null, 'modelo' => $modelos[0] ?? '', 'ms' => 0, 'tokens' => null, 'error' => 'sin_clave'];
        if ($clave === '') return $salida;

        $t0 = microtime(true);
        foreach ($modelos as $k => $modelo) {
            $restante = self::TIMEOUT - (microtime(true) - $t0);
            if ($restante < 2) break;
            try {
                $r = Http::timeout((int) max(2, $k === 0 && count($modelos) > 1 ? min(14, $restante) : $restante))->post(
                    'https://generativelanguage.googleapis.com/v1beta/models/' . rawurlencode($modelo) . ':generateContent?key=' . $clave,
                    [
                        'systemInstruction' => ['parts' => [['text' => $sistema]]],
                        'contents' => [['role' => 'user', 'parts' => [['text' => $usuario]]]],
                        'generationConfig' => array_filter([
                            'temperature' => $temperatura, 'maxOutputTokens' => $maxTokens,
                            'responseMimeType' => $json ? 'application/json' : null,
                        ], fn ($x) => $x !== null),
                    ]
                );
                $salida['modelo'] = $modelo;
                if (! $r->successful()) { $salida['error'] = 'http_' . $r->status(); continue; }
                $texto = trim((string) $r->json('candidates.0.content.parts.0.text'));
                $salida['tokens'] = $r->json('usageMetadata.totalTokenCount');
                if ($texto === '') { $salida['error'] = 'respuesta_vacia'; continue; }
                $salida['texto'] = $texto;
                $salida['error'] = null;
                break;
            } catch (\Throwable $e) {
                $salida['modelo'] = $modelo;
                $salida['error'] = 'excepcion_' . class_basename($e);
                Log::info('Bot IK Llm: ' . $e->getMessage());
            }
        }
        $salida['ms'] = (int) round((microtime(true) - $t0) * 1000);
        return $salida;
    }
}
