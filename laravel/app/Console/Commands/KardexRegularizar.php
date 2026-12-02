<?php

namespace App\Console\Commands;

use App\Support\KardexRegularizacion;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * KardexRegularizar — registra como entrada el stock de lote que nunca pasó por
 * el kardex.
 *
 * El lote que nacía con el producto no dejaba movimiento: Hawas Ice tenía 188 en
 * lote y 140 en entradas. Compara lo ingresado a los lotes (`qty`, que las ventas
 * no tocan) con las entradas del kardex y escribe la diferencia, fechada cuando
 * se creó el lote para que quede antes de las ventas. Volver a correrlo no
 * duplica nada: tras aplicarlo la diferencia es cero.
 *
 * Por defecto es una SIMULACIÓN. Para escribir hay que pedir --aplicar.
 *
 * Uso:
 *   php artisan kardex:regularizar --empresa=2
 *   php artisan kardex:regularizar --empresa=2 --excluir=27 --aplicar
 *   php artisan kardex:regularizar --empresa=2 --deshacer --aplicar   (borra lo regularizado)
 */
class KardexRegularizar extends Command
{
    protected $signature = 'kardex:regularizar {--empresa= : Id de la empresa} {--excluir= : Ids de producto separados por coma} {--deshacer : Borra los movimientos regularizados} {--aplicar : Escribe los cambios}';
    protected $description = 'Registra en el kardex el stock de lote que no tiene entrada';

    public function handle(): int
    {
        $empresa = (int) $this->option('empresa');
        if (! $empresa) {
            $this->error('Falta --empresa=<id>.');
            return self::FAILURE;
        }
        $aplicar = (bool) $this->option('aplicar');
        if ($this->option('deshacer')) return $this->deshacer($empresa, $aplicar);
        $excluidos = array_map('intval', array_filter(explode(',', (string) $this->option('excluir'))));

        $filas = DB::select("
            select p.id, p.name, l.total, coalesce(m.entradas, 0) as entradas, l.primero
            from products p
            join (
                select product_id, sum(qty) as total, min(id) as primero
                from product_lots group by product_id
            ) l on l.product_id = p.id
            left join (
                select product_id, sum(qty) as entradas
                from inventory_movements
                where type in ('purchase_in', 'inventory_initial', 'ajuste_lote')
                group by product_id
            ) m on m.product_id = p.id
            where p.company_id = ?
            order by p.name
        ", [$empresa]);

        $pendientes = 0;
        foreach ($filas as $f) {
            $falta = round((float) $f->total - (float) $f->entradas, 3);
            if ($falta === 0.0 || in_array((int) $f->id, $excluidos, true)) continue;

            if ($falta < 0) {
                $this->warn("Revisar a mano: {$f->name} tiene más entradas ({$f->entradas}) que lote ({$f->total}).");
                continue;
            }

            $pendientes++;
            $this->line("{$f->name}: lote {$f->total}, entradas {$f->entradas}, falta {$falta}");
            if (! $aplicar) continue;

            $lote = DB::table('product_lots')->where('id', $f->primero)->first();
            DB::table('inventory_movements')->insert([
                'product_id'     => $f->id,
                'product_lot_id' => $lote->id,
                'lot'            => $lote->lot_number ?? $lote->lot,
                'type'           => 'inventory_initial',
                'qty'            => $falta,
                'unit_cost'      => (float) ($lote->cost ?? 0),
                'unit_price'     => 0,
                'source_type'    => 'regularizacion',
                'source_id'      => $lote->id,
                'notes'          => 'Regularización: ingreso sin registrar en kardex',
                'created_at'     => $lote->created_at,
                'updated_at'     => now(),
            ]);
        }

        $this->info(($aplicar ? 'Regularizados' : 'Por regularizar') . ": {$pendientes} productos.");
        return self::SUCCESS;
    }

    private function deshacer(int $empresa, bool $aplicar): int
    {
        $q = KardexRegularizacion::movimientos($empresa);
        $n = $aplicar ? $q->delete() : $q->count();
        $this->info(($aplicar ? 'Borrados' : 'Por borrar') . ": {$n} movimientos.");
        return self::SUCCESS;
    }
}
