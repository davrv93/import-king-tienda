<?php

namespace App\Support\Innomax;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Convierte una nota de voz de WhatsApp en texto.
 *
 * PARA QUÉ. Mucha gente prefiere hablar antes que escribir, sobre todo desde
 * un taller o subida a una escalera. Hasta ahora esos mensajes llegaban al
 * buzón con el texto vacío: el bot no podía hacer nada con ellos y el titular
 * recibía un aviso que solo decía «te mandó un audio».
 *
 * QUÉ DEVUELVE. Texto, y nada más. Lo que se haga con él lo decide el bot, que
 * ya sabe interpretar frases sueltas: una nota de voz diciendo «la cámara del
 * almacén no enciende» acaba abriendo el mismo ticket que si se hubiera
 * escrito. Esta clase no interpreta, no responde y no crea nada.
 *
 * POR QUÉ UN MODELO DISTINTO AL DEL RESTO. La cuota gratuita es de 15
 * peticiones por minuto **por modelo** —medido: al agotar el modelo de texto,
 * éste seguía respondiendo 8 de 8—, así que darle el suyo evita que una tanda
 * de audios deje sin clasificador al chatbot, o al revés. Además cobra el audio
 * a la mitad y responde algo más rápido.
 *
 * CUÁNTO TARDA. Medido sobre notas reales de ~90 KB: mediana 1,46 s, con seis
 * pasadas entre 1,3 y 1,6 s. Pero la PRIMERA medición dio 34 s, así que el pico
 * existe: por eso hay {@see TIMEOUT} y por eso quien llama avisa antes al
 * cliente en lugar de dejarlo mirando la pantalla.
 *
 * CUÁNTO CUESTA. 963 tokens de entrada y 179 de salida en una nota de voz real
 * = US$ 0,0007. Unas 1.350 notas por dólar. El coste no es un factor.
 */
class Transcripcion
{
    /**
     * Corte de espera.
     *
     * Generoso comparado con el resto de llamadas al modelo porque esto NO
     * corre en el camino del webhook: se ejecuta después de haberle contestado
     * a Evolution, así que agotar el tiempo aquí no provoca reintentos ni
     * mensajes duplicados. Solo hace esperar a una persona que ya recibió un
     * «te estoy escuchando».
     */
    private const TIMEOUT = 25;

    /** Tope del audio aceptado. Por encima, ni se intenta. */
    private const MAX_BYTES = 12 * 1024 * 1024;

    /** Recorte del texto devuelto: una nota de voz no es un dictado de horas. */
    private const MAX_CARACTERES = 1500;

    /** Modelo propio, para no competir por la cuota con el clasificador. */
    private const MODELO_POR_DEFECTO = 'gemini-3.5-flash-lite';

    // ═════════════════════════════════════════════════════════════════════

    public static function disponible(): bool
    {
        return self::clave() !== '' && WhatsApp::configurado();
    }

    /**
     * Baja el audio de Evolution y lo transcribe.
     *
     * @return string|null  El texto dicho, o null si no se pudo (sin clave, sin
     *                      cuota, audio purgado, ruido ininteligible…). Nunca
     *                      lanza: quien llama sigue con lo que tenía.
     */
    public static function deWhatsApp(string $instancia, string $waId): ?string
    {
        if (! self::disponible() || trim($instancia) === '' || trim($waId) === '') return null;

        $medio = self::bajar($instancia, $waId);
        if (! $medio) return null;

        return self::transcribir($medio['base64'], $medio['mime']);
    }

    // ═════════════════════════════════════════════════════════════════════

    /**
     * Pide el archivo a Evolution.
     *
     * Se pide SIN convertir a mp4: el modelo acepta el opus original de
     * WhatsApp, y la conversión solo añadiría segundos y un punto más donde
     * fallar.
     *
     * @return array{base64:string,mime:string}|null
     */
    private static function bajar(string $instancia, string $waId): ?array
    {
        // El baile de versiones y de motores vive en WhatsApp::bajarMedia().
        $medio = WhatsApp::bajarMedia($instancia, $waId);
        if ($medio === null) {
            // Evolution purga sus medios: un audio de hace semanas ya no está,
            // y eso no es un error del sistema.
            Log::info("Innomax Transcripción: Evolution no entregó el audio {$waId}.");
            return null;
        }

        $b64 = $medio['base64'];

        // El tamaño se mide sobre lo recibido, no sobre lo que declare nadie.
        if ((int) (strlen($b64) * 3 / 4) > self::MAX_BYTES) {
            Log::info("Innomax Transcripción: audio {$waId} demasiado grande; no se transcribe.");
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
                        // Se pide LITERAL: si resume, el bot pierde justo las
                        // palabras con las que reconoce la sede o la falla.
                        ['text' => 'Transcribe literalmente este audio en español. '
                                 . 'Responde SOLO la transcripción, sin comentarios ni comillas. '
                                 . 'Si no se entiende nada, responde exactamente: SIN_VOZ'],
                        ['inline_data' => ['mime_type' => $mime, 'data' => $b64]],
                    ]]],
                    'generationConfig' => ['maxOutputTokens' => 600, 'temperature' => 0],
                ]
            );
        } catch (\Throwable $e) {
            Log::info('Innomax Transcripción: no se pudo consultar el modelo (' . get_class($e) . ').');
            return null;
        }

        if ($r->status() === 429) {
            Log::info('Innomax Transcripción: cuota del modelo de audio agotada.');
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
