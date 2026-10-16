<?php

namespace App\Support\Botica;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Número de orden de un pedido, por empresa: «OV01-000001».
 *
 * El correlativo vive en pedido_secuencias y se toma con bloqueo de fila: dos
 * pedidos que llegan en el mismo instante no pueden salir con el mismo número.
 * Se asigna la primera vez que alguien lo pide (al crear el pedido web, o al
 * primer mensaje que lo nombra), así que todos los sitios que muestran un
 * pedido usan `de($p)` y nunca arman el código a mano.
 */
class PedidoCodigo
{
    private static ?bool $hayColumna = null;

    public static function disponible(): bool
    {
        if (self::$hayColumna === null) {
            try {
                self::$hayColumna = Schema::hasTable('pedido_secuencias') && Schema::hasColumn('wa_pedidos', 'codigo');
            } catch (\Throwable $e) {
                self::$hayColumna = false;
            }
        }
        return self::$hayColumna;
    }

    /** Código visible del pedido; lo asigna si aún no tiene. */
    public static function de($p): string
    {
        if (! $p) return '';
        if (! empty($p->codigo)) return (string) $p->codigo;
        if (! self::disponible() || empty($p->company_id) || empty($p->id)) return 'WA-' . (int) ($p->id ?? 0);
        $p->codigo = self::asignar((int) $p->company_id, (int) $p->id);
        return $p->codigo;
    }

    /** Toma el siguiente número de la empresa y lo graba en el pedido. */
    public static function asignar(int $companyId, int $pedidoId): string
    {
        return DB::transaction(function () use ($companyId, $pedidoId) {
            // Otro proceso pudo asignarlo entre la lectura y aquí.
            $ya = DB::table('wa_pedidos')->where('id', $pedidoId)->lockForUpdate()->value('codigo');
            if ($ya) return (string) $ya;

            DB::table('pedido_secuencias')->insertOrIgnore([
                'company_id' => $companyId, 'prefijo' => 'OV01', 'ultimo' => 0,
                'created_at' => now(), 'updated_at' => now(),
            ]);
            $seq = DB::table('pedido_secuencias')->where('company_id', $companyId)->lockForUpdate()->first();
            $n = (int) $seq->ultimo + 1;
            DB::table('pedido_secuencias')->where('company_id', $companyId)
                ->update(['ultimo' => $n, 'updated_at' => now()]);

            $codigo = self::formato((string) $seq->prefijo, $n);
            DB::table('wa_pedidos')->where('id', $pedidoId)->update(['codigo' => $codigo]);
            return $codigo;
        });
    }

    public static function formato(string $prefijo, int $n): string
    {
        return strtoupper($prefijo) . '-' . str_pad((string) $n, 6, '0', STR_PAD_LEFT);
    }

    /**
     * Pedido a partir de lo que escribió una persona: «OV01-000012»,
     * «ov01-12» o el histórico «WA-345». Null si no hay.
     */
    public static function buscar(int $companyId, string $texto)
    {
        $texto = trim($texto);
        if (self::disponible() && preg_match('/\b([a-z]{2}\d{2})-0*(\d{1,9})\b/i', $texto, $m)) {
            $codigo = self::formato($m[1], (int) $m[2]);
            $p = DB::table('wa_pedidos')->where('company_id', $companyId)->where('codigo', $codigo)->first();
            if ($p) return $p;
        }
        if (preg_match('/\bwa-?(\d{1,10})\b/i', $texto, $m)) {
            return DB::table('wa_pedidos')->where('company_id', $companyId)->where('id', (int) $m[1])->first();
        }
        return null;
    }
}
