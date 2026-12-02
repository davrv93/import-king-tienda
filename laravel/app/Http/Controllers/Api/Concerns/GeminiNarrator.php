<?php

namespace App\Http\Controllers\Api\Concerns;

use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * GeminiNarrator — redacción IA con contexto controlado para las microapps.
 *
 * Mismo principio que Analítica 360 (doc APP-02 §2.4): la IA SOLO recibe un
 * JSON de indicadores ya calculados y redacta; nunca consulta datos ni inventa
 * cifras. Si no hay API key o falla, devuelve null y el caller usa su
 * redacción determinística de respaldo — ninguna app depende de la IA.
 *
 * Respaldo por OpenRouter (02-11): si Gemini no responde (503 «high demand»),
 * se pregunta a OpenRouter ANTES que al modelo de respaldo de Gemini, que en ese
 * caso solía colgarse 25 s. Clave OPENROUTER_NARRADOR_API_KEY (u OPENROUTER_API_KEY);
 * modelos en OPENROUTER_NARRADOR_MODELS, separados por coma.
 */
trait GeminiNarrator
{
    /**
     * Motivos de los intentos fallidos de la última narrate()/narrateJson(),
     * uno por modelo probado («gemini-3.1-flash-lite: HTTP 429 {…}»). Sirve al
     * que llama para guardar POR QUÉ falló sin volver a pedirlo. Nunca lleva
     * la API key: ver sinClave().
     */
    protected array $geminiFallos = [];

    /**
     * Redacta un veredicto corto a partir de datos calculados.
     * $role p.ej. "asesor de inventario de una botica peruana".
     */
    protected function narrate(string $role, array $data, string $instruction, int $maxTokens = 320): ?string
    {
        $this->geminiFallos = [];
        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey === '' && $this->claveOpenRouter() === '') return null;

        $context = json_encode($data, JSON_UNESCAPED_UNICODE);
        if ($context === false || mb_strlen($context) > 10000) return null;

        $prompt = "Eres {$role}. Con base EXCLUSIVAMENTE en este JSON de indicadores ya calculados (no inventes cifras), {$instruction} Español, tono directo y cercano al dueño, montos en soles (S/). JSON:\n{$context}\nResponde solo el texto, sin viñetas ni JSON.";

        $model = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $fallbackModel = env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it');
        $text = ($apiKey !== '' ? $this->geminiCall($model, $apiKey, $prompt, $maxTokens) : null)
            ?? $this->openRouterCall($prompt, $maxTokens)
            ?? ($apiKey !== '' ? $this->geminiCall($fallbackModel, $apiKey, $prompt, $maxTokens) : null);
        if (! $text) {
            $fk = (string) env('GEMINI_API_KEY_FALLBACK', '');
            if ($fk !== '') {
                $text = $this->geminiCall($model, $fk, $prompt, $maxTokens)
                    ?? $this->geminiCall($fallbackModel, $fk, $prompt, $maxTokens);
            }
        }
        return $text ? trim($text) : null;
    }

    /**
     * Igual que narrate() pero pide y devuelve JSON (array asociativo) o null.
     * Se usa para clasificaciones acotadas (p.ej. tipo de tratamiento de una
     * lista de productos): la IA etiqueta, nunca calcula cifras del negocio.
     */
    protected function narrateJson(string $role, array $data, string $instruction, int $maxTokens = 2048): ?array
    {
        $this->geminiFallos = [];
        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey === '' && $this->claveOpenRouter() === '') { $this->geminiFallos[] = 'sin GEMINI_API_KEY ni OpenRouter'; return null; }
        $context = json_encode($data, JSON_UNESCAPED_UNICODE);
        if ($context === false || mb_strlen($context) > 30000) { $this->geminiFallos[] = 'contexto demasiado grande o no serializable'; return null; }
        $prompt = "Eres {$role}. {$instruction} Responde ÚNICAMENTE con JSON válido, sin texto adicional ni marcadores de código. Datos:\n{$context}";
        $model = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $fallbackModel = env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it');
        $text = ($apiKey !== '' ? $this->geminiCall($model, $apiKey, $prompt, $maxTokens, true) : null)
            ?? $this->openRouterCall($prompt, $maxTokens, true)
            ?? ($apiKey !== '' ? $this->geminiCall($fallbackModel, $apiKey, $prompt, $maxTokens, false) : null);
        if (! $text) {
            $fk = (string) env('GEMINI_API_KEY_FALLBACK', '');
            if ($fk !== '') $text = $this->geminiCall($model, $fk, $prompt, $maxTokens, true);
        }
        if (! $text) return null;
        $clean = trim(preg_replace('/^```(?:json)?|```$/m', '', trim($text)));
        $json = json_decode($clean, true);
        if (! is_array($json)) {
            // Rescate: primer bloque {...} o [...] del texto.
            if (preg_match('/[\[{].*[\]}]/s', $clean, $m)) $json = json_decode($m[0], true);
        }
        if (! is_array($json)) $this->geminiFallos[] = 'respuesta sin JSON válido: ' . mb_substr(preg_replace('/\s+/', ' ', $clean), 0, 200);
        return is_array($json) ? $json : null;
    }

    private function geminiCall(string $model, string $key, string $prompt, int $maxTokens, bool $json = false): ?string
    {
        try {
            $r = Http::timeout(25)->withHeaders(['Content-Type' => 'application/json'])
                ->post("https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$key}", [
                    'contents' => [['role' => 'user', 'parts' => [['text' => $prompt]]]],
                    'generationConfig' => array_merge(['temperature' => 0.25, 'maxOutputTokens' => $maxTokens], $json ? ['responseMimeType' => 'application/json'] : []),
                ]);
            if ($r->successful()) {
                $text = $r->json('candidates.0.content.parts.0.text') ?: null;
                if (! $text) $this->geminiFallo($model, 'HTTP ' . $r->status() . ' sin texto (finishReason ' . ($r->json('candidates.0.finishReason') ?? '¿?') . ')');
                return $text;
            }
            // Antes un 4xx/5xx volvía null EN SILENCIO: solo se veían los
            // timeouts. El cuerpo de Google dice el motivo (cuota, modelo
            // retirado, clave inválida) y no lleva la clave.
            $this->geminiFallo($model, 'HTTP ' . $r->status() . ' ' . mb_substr(preg_replace('/\s+/', ' ', (string) $r->body()), 0, 600));
            return null;
        } catch (\Throwable $e) {
            $this->geminiFallo($model, $e->getMessage());
            return null;
        }
    }

    private function claveOpenRouter(): string
    {
        return trim((string) (env('OPENROUTER_NARRADOR_API_KEY') ?: env('OPENROUTER_API_KEY', '')));
    }

    /** Mismo prompt por OpenRouter (formato OpenAI); prueba sus modelos en orden. */
    private function openRouterCall(string $prompt, int $maxTokens, bool $json = false): ?string
    {
        $key = $this->claveOpenRouter();
        if ($key === '') return null;
        $env = trim((string) env('OPENROUTER_NARRADOR_MODELS', ''));
        $modelos = $env !== '' ? array_filter(array_map('trim', explode(',', $env))) : ['anthropic/claude-haiku-5.5', 'openai/gpt-6-luna'];
        foreach ($modelos as $model) {
            try {
                $r = Http::connectTimeout(5)->timeout(15)->withToken($key)
                    ->withHeaders(['HTTP-Referer' => (string) env('APP_URL', 'https://import-king.org'), 'X-Title' => 'Microapps'])
                    ->post('https://openrouter.ai/api/v1/chat/completions', array_merge([
                        'model' => $model, 'temperature' => 0.25, 'max_tokens' => $maxTokens,
                        'messages' => [['role' => 'user', 'content' => $prompt]],
                    ], $json ? ['response_format' => ['type' => 'json_object']] : []));
                if ($r->successful() && ($text = $r->json('choices.0.message.content'))) return (string) $text;
                $this->geminiFallo("openrouter {$model}", 'HTTP ' . $r->status() . ' ' . mb_substr(preg_replace('/\s+/', ' ', (string) $r->body()), 0, 400));
            } catch (\Throwable $e) {
                $this->geminiFallo("openrouter {$model}", $e->getMessage());
            }
        }
        return null;
    }

    private function geminiFallo(string $model, string $motivo): void
    {
        $motivo = $this->sinClave($motivo);
        $this->geminiFallos[] = "{$model}: {$motivo}";
        Log::warning("MicroApp Gemini {$model}: {$motivo}");
    }

    /**
     * Guzzle añade la URL al mensaje de un error de cURL («… for https://…
     * ?key=AIza…») y solo tapa el usuario:contraseña, no la query. Sin esto la
     * API key acababa escrita en laravel.log con cada timeout.
     */
    private function sinClave(string $texto): string
    {
        return (string) preg_replace('/([?&]key=)[^&\s"\')]+/i', '$1***', $texto);
    }
}
