<?php

namespace App\Domain\Inventario;

use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Motor PEPS (primeras entradas, primeras salidas).
 *
 * Una capa es una fila de `product_lots`: conserva su cantidad, su costo y su
 * fecha de ingreso, y nunca se reescriben. Una salida (venta, merma,
 * corrección) consume primero la capa más antigua del producto que aún tenga
 * unidades y sigue con la siguiente. El orden es la fecha de la CAPA
 * (`ingresado_at`), no la del lote: unas unidades que se agregan hoy a un
 * lote viejo salen después que las de un lote de la semana pasada.
 *
 * Las capas de un lote en borrador (`pendiente`) o cerrado no se venden.
 */
final class MotorPeps
{
    /** Expresión de orden PEPS: fecha de la capa y, a igualdad, la fila más antigua. */
    public const ORDEN = 'COALESCE(pl.ingresado_at, pl.created_at) ASC NULLS LAST, pl.id ASC';

    /**
     * Capas vendibles de un producto, en orden PEPS y BLOQUEADAS (FOR UPDATE)
     * hasta el final de la transacción: dos cajeros que venden la última
     * unidad a la vez se ordenan aquí y el segundo ve la capa ya descontada.
     */
    public static function capasVendibles(int $productId, array $estadosBloqueados = []): Collection
    {
        return self::consultaVendibles($productId, $estadosBloqueados)
            ->lock('FOR UPDATE OF pl')
            ->get();
    }

    /**
     * Simula la salida de $cantidad unidades sin escribir nada (vista previa
     * del formulario de venta). Usa el mismo orden que la venta real.
     *
     * @return array{asignaciones: array<int, array>, faltante: int, costo_centimos: int}
     */
    public static function simularVenta(int $productId, int $cantidad, array $estadosBloqueados = []): array
    {
        $capas = self::consultaVendibles($productId, $estadosBloqueados)
            ->leftJoin('lotes_ingreso as li2', 'li2.id', '=', 'pl.lote_ingreso_id')
            ->addSelect('li2.codigo as lote_codigo', 'li2.nombre as lote_nombre')
            ->get();

        return self::repartir($capas, $cantidad);
    }

    /** Capas con stock de un producto DENTRO de un lote, en orden PEPS y bloqueadas. */
    public static function capasDelLote(int $loteId, int $productId): Collection
    {
        return DB::table('product_lots as pl')
            ->where('pl.lote_ingreso_id', $loteId)
            ->where('pl.product_id', $productId)
            ->orderByRaw(self::ORDEN)
            ->select('pl.*')
            ->lock('FOR UPDATE OF pl')
            ->get();
    }

    /**
     * Reparte $cantidad entre las capas en el orden recibido.
     *
     * @return array{asignaciones: array<int, array>, faltante: int, costo_centimos: int}
     */
    public static function repartir(Collection $capas, int $cantidad): array
    {
        $resto = $cantidad;
        $asignaciones = [];
        $costo = 0;
        foreach ($capas as $capa) {
            if ($resto <= 0) {
                break;
            }
            $disponible = Dinero::q($capa->qty_available ?? 0);
            if ($disponible <= 0) {
                continue;
            }
            $toma = min($resto, $disponible);
            $unit = Dinero::c($capa->cost ?? 0);
            $asignaciones[] = [
                'capa_id' => (int) $capa->id,
                'lote_ingreso_id' => $capa->lote_ingreso_id !== null ? (int) $capa->lote_ingreso_id : null,
                'lote_codigo' => $capa->lote_codigo ?? null,
                'lote_nombre' => $capa->lote_nombre ?? null,
                'capa_codigo' => $capa->lot ?? ($capa->lot_number ?? ('LOT-' . $capa->id)),
                'ingresado_at' => $capa->ingresado_at ?? $capa->created_at ?? null,
                'cantidad' => $toma,
                'disponible_antes' => $disponible,
                'costo_unitario_centimos' => $unit,
                'costo_centimos' => $toma * $unit,
            ];
            $costo += $toma * $unit;
            $resto -= $toma;
        }

        return ['asignaciones' => $asignaciones, 'faltante' => max(0, $resto), 'costo_centimos' => $costo];
    }

    private static function consultaVendibles(int $productId, array $estadosBloqueados)
    {
        $q = DB::table('product_lots as pl')
            ->where('pl.product_id', $productId)
            ->where('pl.qty_available', '>', 0)
            ->whereNotExists(function ($w) {
                $w->select(DB::raw(1))->from('lotes_ingreso as lx')
                    ->whereColumn('lx.id', 'pl.lote_ingreso_id')
                    ->whereIn('lx.estado', ['pendiente', 'cerrado']);
            });
        if (Schema::hasColumn('product_lots', 'quality_status')) {
            $q->where(fn ($w) => $w->whereNull('pl.quality_status')->orWhere('pl.quality_status', 'aprobado'));
        }
        if ($estadosBloqueados && Schema::hasColumn('product_lots', 'status')) {
            $q->where(fn ($w) => $w->whereNull('pl.status')->orWhereNotIn('pl.status', $estadosBloqueados));
        }

        return $q->orderByRaw(self::ORDEN)->select('pl.*');
    }
}
