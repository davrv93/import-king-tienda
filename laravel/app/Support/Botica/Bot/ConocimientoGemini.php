<?php

namespace App\Support\Botica\Bot;

use App\Support\Botica\LectorVoucher;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * La parte de Gemini del conocimiento del bot (Bot\Conocimiento, Bot\Documentos): una sola puerta para tres usos, todos con
 * la misma cadena de modelos que la lectura de vouchers (`LectorVoucher::modelos()`, o `GEMINI_CONOCIMIENTO_MODELS`):
 *
 *   - leer un PDF (el archivo del dueño va como `inline_data application/pdf`) y devolver su texto plano;
 *   - sugerir preguntas y respuestas a partir del texto de un documento (JSON);
 *   - redactar la respuesta a un cliente usando SOLO unos fragmentos (RAG).
 *
 * Privacidad: a Gemini solo va el archivo o el texto que cargó el dueño y, en el RAG, la pregunta del cliente YA enmascarada
 * (Bot\Enmascarar) con los fragmentos. Nunca imágenes ni datos del cliente (celular, nombre, DNI, cuentas).
 *
 * Un 429/503 se reintenta UNA vez tras una pausa corta; cualquier otro fallo pasa al modelo siguiente. Nunca lanza.
 */
final class ConocimientoGemini
{
    /**
     * Proveedor del análisis de documentos: 'openrouter' o 'gemini'. Con CONOCIMIENTO_PROVEEDOR se fija a la fuerza;
     * si no, se usa OpenRouter cuando hay OPENROUTER_API_KEY y, si no, Gemini. Así SOLO el conocimiento puede correr
     * en OpenRouter y el resto del bot (clasificar, agente, vouchers) sigue en Gemini.
     */
    public static function proveedor(): string
    {
        $p = strtolower(trim((string) env('CONOCIMIENTO_PROVEEDOR', '')));
        if (in_array($p, ['openrouter', 'gemini'], true)) return $p;
        return trim((string) env('OPENROUTER_API_KEY')) !== '' ? 'openrouter' : 'gemini';
    }

    public static function clave(): string
    {
        return self::proveedor() === 'openrouter' ? trim((string) env('OPENROUTER_API_KEY')) : Llm::clave();
    }

    /** @return string[] Modelos a probar, en orden: la cadena de OpenRouter o la de Gemini. */
    public static function modelos(): array
    {
        if (self::proveedor() === 'openrouter') {
            $env = trim((string) env('OPENROUTER_CONOCIMIENTO_MODEL', ''));
            $lista = $env !== '' ? array_map('trim', explode(',', $env)) : ['openai/gpt-6-luna'];
            return array_values(array_unique(array_filter($lista)));
        }
        $env = trim((string) env('GEMINI_CONOCIMIENTO_MODELS', ''));
        if ($env === '') return LectorVoucher::modelos();
        return array_values(array_unique(array_filter(array_map('trim', explode(',', $env)))));
    }

    public static function disponible(): bool
    {
        return self::clave() !== '';
    }

    /**
     * @param array<int,array<string,mixed>> $partes  partes del mensaje del usuario ({text} o {inline_data})
     * @param array{sistema?:string,temperatura?:float,max_tokens?:int,json?:bool,presupuesto?:float,por_llamada?:float} $o
     * @return array{texto:?string,modelo:?string,ms:int,tokens:int,llamadas:int,error:?string,fin:?string}
     */
    public static function generar(array $partes, array $o = []): array
    {
        $salida = ['texto' => null, 'modelo' => null, 'ms' => 0, 'tokens' => 0, 'llamadas' => 0, 'error' => 'sin_clave', 'fin' => null];
        $clave = self::clave();
        if ($clave === '' || ! $partes) return $salida;
        $salida['error'] = 'sin_respuesta';
        $presupuesto = (float) ($o['presupuesto'] ?? 30);
        $porLlamada = (float) ($o['por_llamada'] ?? 20);
        $openrouter = self::proveedor() === 'openrouter';

        $t0 = microtime(true);
        foreach (self::modelos() as $modelo) {
            for ($intento = 1; $intento <= 2; $intento++) {
                $restante = $presupuesto - (microtime(true) - $t0);
                if ($restante < 2.5) break 2;
                try {
                    if (($tope = Conocimiento::reservar((int) ($o['cid'] ?? 0))) !== null) { $salida['error'] = $tope; break 2; }
                    $salida['llamadas']++;
                    $timeout = (int) max(3, min($porLlamada, $restante));
                    $r = $openrouter
                        ? Http::connectTimeout(6)->timeout($timeout)->withToken($clave)
                            ->withHeaders(['HTTP-Referer' => (string) env('APP_URL', 'https://import-king.org'), 'X-Title' => 'Import King'])
                            ->post('https://openrouter.ai/api/v1/chat/completions', self::cuerpoOpenRouter($modelo, $partes, $o))
                        : Http::connectTimeout(6)->timeout($timeout)->post(
                            'https://generativelanguage.googleapis.com/v1beta/models/' . rawurlencode($modelo) . ':generateContent?key=' . $clave,
                            self::cuerpoGemini($partes, $o));
                } catch (\Throwable $e) {
                    Log::info("Conocimiento " . ($openrouter ? 'OpenRouter' : 'Gemini') . " {$modelo}: " . preg_replace('/key=[^&\s]+/', 'key=[clave]', $e->getMessage()));
                    $salida['error'] = str_contains($e->getMessage(), 'timed out') || str_contains($e->getMessage(), 'cURL error 28') ? 'tiempo_agotado' : 'excepcion_' . class_basename($e);
                    break;
                }
                $salida['modelo'] = $modelo;
                if (in_array($r->status(), [429, 503], true) && $intento === 1) { $salida['error'] = 'http_' . $r->status(); usleep(800000); continue; }
                if (! $r->successful()) { $salida['error'] = 'http_' . $r->status(); break; }
                if ($openrouter) {
                    $salida['tokens'] += (int) ($r->json('usage.total_tokens') ?? 0);
                    $txt = (string) ($r->json('choices.0.message.content') ?? '');
                    $salida['fin'] = (string) ($r->json('choices.0.finish_reason') ?? '');
                } else {
                    $salida['tokens'] += (int) ($r->json('usageMetadata.totalTokenCount') ?? 0);
                    $txt = '';
                    foreach ((array) ($r->json('candidates.0.content.parts') ?? []) as $p) if (is_array($p) && isset($p['text']) && empty($p['thought'])) $txt .= (string) $p['text'];
                    $salida['fin'] = (string) ($r->json('candidates.0.finishReason') ?? '');
                }
                if (trim($txt) === '') { $salida['error'] = 'respuesta_vacia'; break; }
                $salida['texto'] = trim($txt);
                $salida['error'] = null;
                break 2;
            }
        }
        $salida['ms'] = (int) round((microtime(true) - $t0) * 1000);
        return $salida;
    }

    /** Cuerpo de `generativelanguage…:generateContent` (formato nativo de Gemini). */
    private static function cuerpoGemini(array $partes, array $o): array
    {
        $cuerpo = [
            'contents' => [['role' => 'user', 'parts' => $partes]],
            'generationConfig' => array_filter([
                'temperature' => (float) ($o['temperatura'] ?? 0.0),
                'maxOutputTokens' => (int) ($o['max_tokens'] ?? 1000),
                'responseMimeType' => ! empty($o['json']) ? 'application/json' : null,
            ], fn ($x) => $x !== null),
        ];
        if (! empty($o['sistema'])) $cuerpo['systemInstruction'] = ['parts' => [['text' => (string) $o['sistema']]]];
        return $cuerpo;
    }

    /**
     * Cuerpo de `openrouter.ai/api/v1/chat/completions` (formato OpenAI). Las mismas partes de Gemini se traducen:
     * `{text}` → texto, `{inline_data}` de imagen → `image_url` con data URL, el resto (PDF) → `file` con data URL.
     */
    private static function cuerpoOpenRouter(string $modelo, array $partes, array $o): array
    {
        $contenido = [];
        foreach ($partes as $p) {
            if (! is_array($p)) continue;
            if (isset($p['text'])) { $contenido[] = ['type' => 'text', 'text' => (string) $p['text']]; continue; }
            if (isset($p['inline_data']['data'])) {
                $mime = (string) ($p['inline_data']['mime_type'] ?? 'application/octet-stream');
                $data = 'data:' . $mime . ';base64,' . (string) $p['inline_data']['data'];
                if (str_starts_with($mime, 'image/')) $contenido[] = ['type' => 'image_url', 'image_url' => ['url' => $data]];
                else $contenido[] = ['type' => 'file', 'file' => ['filename' => 'documento.' . (str_contains($mime, 'pdf') ? 'pdf' : 'bin'), 'file_data' => $data]];
            }
        }
        $mensajes = [];
        if (! empty($o['sistema'])) $mensajes[] = ['role' => 'system', 'content' => (string) $o['sistema']];
        $mensajes[] = ['role' => 'user', 'content' => $contenido];
        $cuerpo = [
            'model' => $modelo,
            'messages' => $mensajes,
            'temperature' => (float) ($o['temperatura'] ?? 0.0),
            'max_tokens' => (int) ($o['max_tokens'] ?? 1000),
        ];
        if (! empty($o['json'])) $cuerpo['response_format'] = ['type' => 'json_object'];
        return $cuerpo;
    }

    /** El JSON de una salida del modelo (con o sin ``` alrededor); null si no es JSON. */
    public static function json(?string $texto): ?array
    {
        if ($texto === null) return null;
        $j = json_decode(trim(preg_replace('/^```(?:json)?|```$/m', '', $texto)), true);
        return is_array($j) ? $j : null;
    }
}
