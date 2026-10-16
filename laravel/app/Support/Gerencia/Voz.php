<?php

namespace App\Support\Gerencia;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Nota de voz → texto, para el asistente de gerencia.
 *
 * Es el mismo mecanismo probado en el bot de INNOMAX (mediana 1,46 s por nota,
 * pico medido de 34 s, ~1.350 notas por dólar), duplicado aquí con namespace
 * propio porque Support\Innomax es opcional y solo existe en una instancia:
 * este asistente corre en TODAS las boticas.
 *
 * Modelo de audio separado del de texto a propósito: la cuota gratuita es de
 * 15 peticiones/minuto POR MODELO, así que una tanda de audios no deja sin
 * clasificador al bot, ni al revés.
 */
class Voz
{
    /** Corre en terminating (el acuse ya salió): se puede esperar. */
    private const TIMEOUT = 25;

    private const MAX_BYTES = 12 * 1024 * 1024;

    private const MAX_CARACTERES = 1500;

    private const MODELO_POR_DEFECTO = 'gemini-3.5-flash-lite';

    public static function disponible(): bool
    {
        return self::clave() !== '' && WhatsApp::configurado();
    }

    /** @return string|null El texto dicho, o null. Nunca lanza. */
    public static function deWhatsApp(string $instancia, string $waId): ?string
    {
        if (! self::disponible() || trim($instancia) === '' || trim($waId) === '') return null;

        $medio = self::bajar($instancia, $waId);
        if (! $medio) return null;

        return self::transcribir($medio['base64'], $medio['mime']);
    }

    /** @return array{base64:string,mime:string}|null */
    private static function bajar(string $instancia, string $waId): ?array
    {        // El baile de versiones y de motores vive en WhatsApp::bajarMedia().
        $medio = WhatsApp::bajarMedia($instancia, $waId);
        if ($medio === null) {
            Log::info("Gerencia Voz: Evolution no entregó el audio {$waId}.");
            return null;
        }

        $b64 = $medio['base64'];

        if ((int) (strlen($b64) * 3 / 4) > self::MAX_BYTES) {
            Log::info("Gerencia Voz: audio {$waId} demasiado grande; no se transcribe.");
            return null;
        }

        return ['base64' => $b64, 'mime' => $medio['mime'] !== '' ? $medio['mime'] : 'audio/ogg'];
    }

    /** Una llamada, sin reintentos. El base64 NUNCA se registra en el log. */
    private static function transcribir(string $b64, string $mime): ?string
    {
        $modelo = (string) env('GEMINI_AUDIO_MODEL', self::MODELO_POR_DEFECTO);

        try {
            $r = Http::timeout(self::TIMEOUT)->post(
                'https://generativelanguage.googleapis.com/v1beta/models/'
                    . rawurlencode($modelo) . ':generateContent?key=' . self::clave(),
                [
                    'contents' => [['parts' => [
                        ['text' => 'Transcribe literalmente este audio en español. '
                                 . 'Responde SOLO la transcripción, sin comentarios ni comillas. '
                                 . 'Si no se entiende nada, responde exactamente: SIN_VOZ'],
                        ['inline_data' => ['mime_type' => $mime, 'data' => $b64]],
                    ]]],
                    'generationConfig' => ['maxOutputTokens' => 600, 'temperature' => 0],
                ]
            );
        } catch (\Throwable $e) {
            Log::info('Gerencia Voz: no se pudo consultar el modelo (' . get_class($e) . ').');
            return null;
        }

        if ($r->status() === 429) {
            Log::info('Gerencia Voz: cuota del modelo de audio agotada.');
            return null;
        }
        if (! $r->successful()) return null;

        $texto = trim((string) $r->json('candidates.0.content.parts.0.text'));
        if ($texto === '' || strtoupper($texto) === 'SIN_VOZ') return null;

        return mb_substr($texto, 0, self::MAX_CARACTERES);
    }

    private static function clave(): string
    {
        $k = trim((string) env('GEMINI_API_KEY'));
        return $k !== '' ? $k : trim((string) env('GEMINI_API_KEY_FALLBACK'));
    }
}
