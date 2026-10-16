<?php

namespace App\Support\Botica;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;

/**
 * Lee con Gemini (visión, flash-lite) el voucher que el cliente adjuntó y dice
 * si de verdad es un comprobante de pago (Yape, Plin, transferencia o depósito),
 * con su monto, operación, fecha y a nombre de quién. No decide nada: el cajero
 * sigue confirmando con su app o su banco. Lo que hace es avisarle cuando la
 * foto NO es un pago (una selfie, un producto, una captura cualquiera).
 *
 * El resultado se guarda en el pedido: yape_monto / yape_nombre / yape_operacion /
 * yape_fecha (lo que ya mostraba «Pedidos web») y voucher_valido + voucher_nota.
 */
class LectorVoucher
{
    private const PROMPT = 'Eres revisor de pagos de una tienda peruana. Mira el archivo y responde SOLO un JSON:'
        . ' {"es_pago": true|false, "medio": "yape"|"plin"|"transferencia"|"deposito"|"otro"|null,'
        . ' "monto": número o null, "nombre": "a quién se pagó o quién pagó, tal como se ve" o null,'
        . ' "operacion": "número de operación o código" o null, "fecha": "fecha y hora tal como aparece" o null,'
        . ' "motivo": "una frase corta: qué es la imagen si no es un pago, o qué falta"}.'
        . ' es_pago=true SOLO si es una constancia de pago o transferencia con monto visible.'
        . ' Una foto de una persona, de un producto, de un paisaje, una pantalla cualquiera o un recibo sin monto es es_pago=false.'
        . ' No inventes datos: si algo no se ve, null.';

    public static function disponible(): bool
    {
        return (string) (env('GEMINI_API_KEY') ?: env('GEMINI_API_KEY_FALLBACK')) !== '';
    }

    /** @return array{es_pago:?bool,medio:?string,monto:?float,nombre:?string,operacion:?string,fecha:?string,motivo:?string}|null */
    public static function leer(string $bin, string $mime): ?array
    {
        $key = env('GEMINI_API_KEY') ?: env('GEMINI_API_KEY_FALLBACK');
        if (! $key) return null;
        foreach (array_filter([env('GEMINI_MODEL', 'gemini-3.1-flash-lite'), env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it')]) as $modelo) {
            try {
                // Corto a propósito: corre después de responder al cliente y no
                // debe quedarse ocupando un worker de PHP si Google tarda.
                $r = Http::connectTimeout(8)->timeout(25)->post(
                    "https://generativelanguage.googleapis.com/v1beta/models/{$modelo}:generateContent?key={$key}",
                    ['contents' => [['parts' => [
                        ['text' => self::PROMPT],
                        ['inline_data' => ['mime_type' => $mime, 'data' => base64_encode($bin)]],
                    ]]], 'generationConfig' => ['temperature' => 0, 'maxOutputTokens' => 300]]
                );
                if (! $r->ok()) continue;
                $txt = trim(preg_replace('/^```(?:json)?|```$/m', '', (string) data_get($r->json(), 'candidates.0.content.parts.0.text', '')));
                $j = json_decode($txt, true);
                if (! is_array($j)) continue;
                return [
                    'es_pago' => array_key_exists('es_pago', $j) ? (bool) $j['es_pago'] : null,
                    'medio' => isset($j['medio']) ? mb_substr((string) $j['medio'], 0, 20) : null,
                    'monto' => is_numeric($j['monto'] ?? null) ? round((float) $j['monto'], 2) : null,
                    'nombre' => isset($j['nombre']) ? mb_substr((string) $j['nombre'], 0, 120) : null,
                    'operacion' => isset($j['operacion']) ? mb_substr((string) $j['operacion'], 0, 40) : null,
                    'fecha' => isset($j['fecha']) ? mb_substr((string) $j['fecha'], 0, 40) : null,
                    'motivo' => isset($j['motivo']) ? mb_substr((string) $j['motivo'], 0, 200) : null,
                ];
            } catch (\Throwable $e) {
                Log::warning("LectorVoucher {$modelo}: " . $e->getMessage());
            }
        }
        return null;
    }

    /**
     * Lee el voucher guardado de un pedido y graba el resultado. Devuelve el resultado o null.
     * NUNCA lanza: si la IA no responde, falla o devuelve algo raro, el pedido queda
     * sin lectura (voucher_valido = null) y el cajero lo revisa a mano como siempre.
     */
    public static function revisarPedido(int $pedidoId): ?array
    {
        try {
            return self::revisar($pedidoId);
        } catch (\Throwable $e) {
            Log::warning("LectorVoucher pedido {$pedidoId}: " . $e->getMessage());
            return null;
        }
    }

    private static function revisar(int $pedidoId): ?array
    {
        $p = DB::table('wa_pedidos')->where('id', $pedidoId)->first();
        if (! $p || ! $p->yape_ruta || ! $p->yape_disco) return null;
        try {
            $bin = Storage::disk($p->yape_disco)->get($p->yape_ruta);
        } catch (\Throwable $e) {
            return null;
        }
        if (! $bin) return null;
        $l = self::leer($bin, $p->yape_mime ?: 'image/jpeg');
        // Respuesta sin veredicto claro: no se graba nada (queda «sin lectura»).
        if (! $l || $l['es_pago'] === null) return null;
        DB::table('wa_pedidos')->where('id', $pedidoId)->update([
            'yape_monto' => $l['es_pago'] ? $l['monto'] : null,
            'yape_nombre' => $l['es_pago'] ? $l['nombre'] : null,
            'yape_operacion' => $l['es_pago'] ? ($l['operacion'] ?? $p->yape_operacion) : null,
            'yape_fecha' => $l['es_pago'] ? $l['fecha'] : null,
            'voucher_valido' => $l['es_pago'],
            'voucher_nota' => $l['motivo'] ?: ($l['medio'] ? 'Pago por ' . $l['medio'] : null),
            'updated_at' => DB::raw('updated_at'),
        ]);
        return $l;
    }
}
