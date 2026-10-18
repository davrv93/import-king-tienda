<?php

namespace App\Support\Botica;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Traza de una decisión del canal de WhatsApp (tabla wa_trazas).
 *
 * Tipos:
 *   entrada  — llegó un mensaje (texto, imagen, audio…) o se descartó;
 *   etapa    — la conversación cambió de etapa de prospección, y por qué;
 *   orden    — se detectó, eligió, creó, reabrió, confirmó o anuló una orden;
 *   pago     — captura recibida, leída por la IA, duplicada o unida;
 *   persona  — alguien tomó, devolvió o respondió la conversación;
 *   bot      — lo que el asistente decidió y contestó (fase 4: intención,
 *              regla del modelo de venta, plantilla, modelo de IA);
 *   error    — algo falló; el mensaje sigue en el buzón.
 *
 * Nunca lanza ni frena el webhook: si la tabla no está o el insert falla, la
 * traza se pierde y todo lo demás sigue igual. No guarda archivos ni el texto
 * completo: el resumen pasa por la misma censura que el buzón.
 */
class Traza
{
    private const DIAS = 90;
    private static ?bool $hay = null;

    public static function disponible(): bool
    {
        if (self::$hay === null) {
            try {
                self::$hay = Schema::hasTable('wa_trazas');
            } catch (\Throwable $e) {
                self::$hay = false;
            }
        }
        return self::$hay;
    }

    public static function anotar(int $cid, string $numero, string $tipo, string $paso, string $resumen,
        array $detalle = [], ?int $pedidoId = null, ?string $waId = null, ?int $ms = null): void
    {
        try {
            if (! self::disponible()) return;
            $json = $detalle ? json_encode($detalle, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null;
            if ($json !== null && strlen($json) > 4000) $json = json_encode(['recortado' => mb_substr($json, 0, 3900)], JSON_UNESCAPED_UNICODE);
            DB::table('wa_trazas')->insert([
                'company_id' => $cid,
                'numero' => mb_substr(preg_replace('/\D/', '', $numero), 0, 20),
                'pedido_id' => $pedidoId,
                'wa_id' => $waId !== null && $waId !== '' ? mb_substr($waId, 0, 120) : null,
                'tipo' => mb_substr($tipo, 0, 16),
                'paso' => mb_substr($paso, 0, 40),
                'resumen' => mb_substr(self::censurar($cid, $resumen), 0, 200),
                'detalle' => $json,
                'duracion_ms' => $ms,
                'created_at' => now(),
            ]);
            // Limpieza perezosa: una de cada 300 trazas borra lo que pasó los 90 días.
            if (random_int(1, 300) === 1) {
                DB::table('wa_trazas')->where('created_at', '<', now()->subDays(self::DIAS))->delete();
            }
        } catch (\Throwable $e) {
            Log::debug('Traza no guardada: ' . $e->getMessage());
        }
    }

    /** Trazas de una conversación o de una orden, de la más nueva a la más vieja. */
    public static function lista(int $cid, ?string $numero = null, ?int $pedidoId = null, ?string $tipo = null, int $limite = 200): array
    {
        if (! self::disponible()) return [];
        $n = $numero !== null ? preg_replace('/\D/', '', $numero) : null;
        return DB::table('wa_trazas')->where('company_id', $cid)
            ->when($n, fn ($q) => $q->whereIn('numero', array_values(array_unique([$n, strlen($n) === 11 ? substr($n, 2) : '51' . $n]))))
            ->when($pedidoId, fn ($q) => $q->where('pedido_id', $pedidoId))
            ->when($tipo, fn ($q) => $q->where('tipo', $tipo))
            ->orderByDesc('id')->limit(max(1, min(500, $limite)))
            ->get(['id', 'numero', 'pedido_id', 'tipo', 'paso', 'resumen', 'detalle', 'duracion_ms', 'created_at'])
            ->map(fn ($t) => [
                'id' => (int) $t->id, 'numero' => $t->numero, 'pedido_id' => $t->pedido_id ? (int) $t->pedido_id : null,
                'tipo' => $t->tipo, 'paso' => $t->paso, 'resumen' => $t->resumen,
                'detalle' => $t->detalle ? json_decode((string) $t->detalle, true) : null,
                'duracion_ms' => $t->duracion_ms !== null ? (int) $t->duracion_ms : null,
                'at' => (string) $t->created_at,
            ])->all();
    }

    private static function censurar(int $cid, string $texto): string
    {
        return class_exists(\App\Support\Avisos\V2::class) ? \App\Support\Avisos\V2::textoParaGuardar($cid, $texto) : $texto;
    }
}
