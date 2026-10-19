<?php

namespace App\Support\Botica\Bot;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;

/**
 * Cliente del servicio `ik-embed` (bot-embed/): clasifica la intención de un mensaje con embeddings e5 + regresión
 * logística. NUNCA lanza y NUNCA añade latencia cuando el servicio está caído:
 *
 *   - EMBED_URL vacío (por defecto)  → desactivado: devuelve null sin tocar la red.
 *   - tiempo total máximo 1,5 s      → si no contesta, null.
 *   - cortacircuitos de 30 s         → tras un fallo no se vuelve a intentar durante 30 s (null al instante).
 *
 * Devuelve el JSON del servicio tal cual:
 *   ['intencion' => 'stock_consulta', 'confianza' => 0.91, 'top' => [['x', 0.91], …3], 'activa' => true,
 *    'modelo' => 'e5-small-q+lr1', 'ms' => 12, 'no_venta' => 0.02, 'no_venta_activa' => false]
 * o null. Quien lo use debe tratar null como «no hay opinión» y seguir con las reglas.
 * `activa` = la intención está en la lista de las que se midió que ayudan Y la confianza llega a su umbral.
 */
final class Embedding
{
    private const TIMEOUT = 1.5;          // segundos, total (conexión incluida)
    private const CONEXION = 0.5;         // segundos para abrir la conexión
    private const PAUSA = 30;             // segundos sin reintentar tras un fallo
    private const CLAVE_PAUSA = 'ik_embed_caido';

    public static function url(): string
    {
        return rtrim(trim((string) env('EMBED_URL', '')), '/');
    }

    public static function disponible(): bool
    {
        return self::url() !== '';
    }

    /**
     * @param array{ultima_intencion?:?string, espera?:?string} $contexto
     * @return array<string,mixed>|null
     */
    public static function clasificar(string $texto, array $contexto = []): ?array
    {
        try {
            $base = self::url();
            if ($base === '') return null;
            if (Cache::get(self::CLAVE_PAUSA)) return null;

            $texto = trim($texto);
            if ($texto === '') return null;
            $ctx = array_intersect_key($contexto, ['ultima_intencion' => 1, 'espera' => 1]);

            try {
                $r = Http::timeout(self::TIMEOUT)->connectTimeout(self::CONEXION)->acceptJson()
                    ->post($base . '/clasificar', ['texto' => mb_substr($texto, 0, 500), 'contexto' => (object) $ctx]);
            } catch (\Throwable $e) {
                self::caido();
                return null;
            }
            if (! $r->successful()) {
                // 422 = petición mal formada (culpa nuestra, el servicio está vivo): no abre el cortacircuitos.
                if ($r->status() >= 500 || $r->status() === 404) self::caido();
                return null;
            }
            $j = $r->json();
            return is_array($j) && isset($j['intencion']) ? $j : null;
        } catch (\Throwable $e) {
            return null;
        }
    }

    private static function caido(): void
    {
        try {
            Cache::put(self::CLAVE_PAUSA, 1, self::PAUSA);
        } catch (\Throwable $e) {
        }
    }
}
