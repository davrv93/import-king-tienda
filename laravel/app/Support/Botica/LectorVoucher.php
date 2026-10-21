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
        . ' {"es_pago": true|false, "tipo": "pago"|"resumen_pedido"|"otro", "medio": "yape"|"plin"|"transferencia"|"deposito"|"otro"|null,'
        . ' "monto": número o null, "nombre": "a quién se pagó o quién pagó, tal como se ve" o null,'
        . ' "operacion": "número de operación o código" o null, "fecha": "fecha y hora tal como aparece" o null,'
        . ' "motivo": "una frase corta: qué es la imagen si no es un pago, o qué falta"}.'
        . ' es_pago=true SOLO si es una constancia de pago o transferencia con monto visible.'
        . ' tipo="resumen_pedido" si es el resumen de una compra (lista de productos con su total) y no una constancia de pago.'
        . ' Una foto de una persona, de un producto, de un paisaje, una pantalla cualquiera o un recibo sin monto es es_pago=false.'
        . ' No inventes datos: si algo no se ve, null.';

    public static function disponible(): bool
    {
        return (string) (env('GEMINI_API_KEY') ?: env('GEMINI_API_KEY_FALLBACK')) !== '';
    }

    /**
     * Modelos de visión en orden de preferencia (GEMINI_VISION_MODELS, separados por coma). Medido el 21-10 desde el
     * servidor: gemini-3.1-flash-lite daba 503 («alta demanda») o tardaba 10 s, y gemma-4-31b-it se agotaba a los 25 s,
     * así que la captura quedaba «sin IA». Los «lite» nuevos contestan en ~1 s y distinguen pago de resumen de pedido.
     *
     * @return string[]
     */
    public static function modelos(): array
    {
        $env = trim((string) env('GEMINI_VISION_MODELS', ''));
        $lista = $env !== '' ? array_map('trim', explode(',', $env))
            : ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-3.5-flash'];
        return array_values(array_unique(array_filter($lista)));
    }

    /** @return array{es_pago:?bool,tipo:?string,medio:?string,monto:?float,nombre:?string,operacion:?string,fecha:?string,motivo:?string,fuente:string}|null */
    public static function leer(string $bin, string $mime): ?array
    {
        $key = env('GEMINI_API_KEY') ?: env('GEMINI_API_KEY_FALLBACK');
        if (! $key) return null;
        // Presupuesto total: corre después de responder al cliente y no debe ocupar un worker de PHP si Google se cae.
        $t0 = microtime(true);
        foreach (self::modelos() as $modelo) {
            // Un 503/429 se reintenta UNA vez tras una pausa corta; cualquier otra cosa pasa al siguiente modelo.
            for ($intento = 1; $intento <= 2; $intento++) {
                $restante = 40 - (microtime(true) - $t0);
                if ($restante < 3) break 2;
                try {
                    $r = Http::connectTimeout(6)->timeout((int) max(3, min(14, $restante)))->post(
                        "https://generativelanguage.googleapis.com/v1beta/models/{$modelo}:generateContent?key={$key}",
                        ['contents' => [['parts' => [
                            ['text' => self::PROMPT],
                            ['inline_data' => ['mime_type' => $mime, 'data' => base64_encode($bin)]],
                        ]]], 'generationConfig' => ['temperature' => 0, 'maxOutputTokens' => 300]]
                    );
                } catch (\Throwable $e) {
                    Log::warning("LectorVoucher {$modelo}: " . preg_replace('/key=[\w-]+/', 'key=[clave]', $e->getMessage()));
                    break;   // tiempo agotado o sin conexión: otro modelo
                }
                if (in_array($r->status(), [429, 503], true) && $intento === 1) { usleep(700000); continue; }
                if (! $r->ok()) break;
                $txt = trim(preg_replace('/^```(?:json)?|```$/m', '', (string) data_get($r->json(), 'candidates.0.content.parts.0.text', '')));
                $j = json_decode($txt, true);
                if (! is_array($j)) break;
                return [
                    'es_pago' => array_key_exists('es_pago', $j) ? (bool) $j['es_pago'] : null,
                    'tipo' => isset($j['tipo']) ? mb_substr((string) $j['tipo'], 0, 20) : null,
                    'medio' => isset($j['medio']) ? mb_substr((string) $j['medio'], 0, 20) : null,
                    'monto' => is_numeric($j['monto'] ?? null) ? round((float) $j['monto'], 2) : null,
                    'nombre' => isset($j['nombre']) ? mb_substr((string) $j['nombre'], 0, 120) : null,
                    'operacion' => isset($j['operacion']) ? mb_substr((string) $j['operacion'], 0, 40) : null,
                    'fecha' => isset($j['fecha']) ? mb_substr((string) $j['fecha'], 0, 40) : null,
                    'motivo' => isset($j['motivo']) ? mb_substr((string) $j['motivo'], 0, 200) : null,
                    'fuente' => 'ia:' . $modelo,
                ];
            }
        }
        return null;
    }

    /**
     * Plan B cuando ninguna IA contesta: mira la imagen con GD (el equivalente de Pillow en PHP: la imagen nunca sale
     * del servidor). NO decide si es un pago ni lee montos: solo dice si PARECE una captura de pago (pantalla vertical de
     * celular con el color de marca de Yape o Plin ocupando buena parte) para que el aviso al cliente no sea confuso.
     * Nunca crea ni une órdenes: eso solo lo hace una lectura de la IA.
     *
     * @return array{es_pago:null,tipo:string,motivo:string,fuente:string}
     */
    public static function leerLocal(string $bin): array
    {
        $desconocida = ['es_pago' => null, 'tipo' => 'desconocida', 'motivo' => 'sin lectura de la IA', 'fuente' => 'local'];
        if (! function_exists('imagecreatefromstring') || strlen($bin) < 200) return $desconocida;
        try {
            $im = @imagecreatefromstring($bin);
            if (! $im) return $desconocida;
            $w = imagesx($im); $h = imagesy($im);
            if ($w < 200 || $h < 200) return $desconocida;
            $mini = imagecreatetruecolor(48, 96);
            imagecopyresampled($mini, $im, 0, 0, 0, 0, 48, 96, $w, $h);
            $morado = 0; $turquesa = 0; $total = 48 * 96;
            for ($y = 0; $y < 96; $y++) for ($x = 0; $x < 48; $x++) {
                $c = imagecolorat($mini, $x, $y);
                [$r, $g, $b] = [($c >> 16) & 255, ($c >> 8) & 255, $c & 255];
                $max = max($r, $g, $b); $min = min($r, $g, $b);
                if ($max < 60 || ($max - $min) < 70) continue;           // oscuro o poco saturado: no es color de marca
                $d = $max - $min;
                $tono = $max === $r ? fmod((($g - $b) / $d), 6) * 60 : ($max === $g ? (($b - $r) / $d + 2) * 60 : (($r - $g) / $d + 4) * 60);
                if ($tono < 0) $tono += 360;
                if ($tono >= 270 && $tono <= 320) $morado++;              // Yape
                elseif ($tono >= 165 && $tono <= 195) $turquesa++;        // Plin
            }
            $vertical = $h / max(1, $w) >= 1.6;
            $marca = max($morado, $turquesa) / $total;
            if ($vertical && $marca >= 0.08) {
                return ['es_pago' => null, 'tipo' => 'pago_probable', 'motivo' => 'pantalla vertical con color de ' . ($morado >= $turquesa ? 'Yape' : 'Plin'), 'fuente' => 'local'];
            }
        } catch (\Throwable $e) {
            Log::info('LectorVoucher local: ' . $e->getMessage());
        }
        return $desconocida;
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
