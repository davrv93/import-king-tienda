<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * BackfillSucursales — asigna a una sucursal las ventas y las cajas que se
 * registraron ANTES de que la empresa tuviera sucursales.
 *
 * El problema que resuelve: `sales.branch_id` y `cash_sessions.branch_id` se
 * estampan desde la FASE 2, así que todo el histórico anterior los tiene en
 * NULL. En cuanto los reportes filtran por sucursal, ese histórico desaparece
 * de la vista de CUALQUIER sucursal —no pertenece a ninguna— y el dueño abre
 * el reporte de su local de siempre y ve que las ventas empiezan el día que
 * activamos el módulo. No hay error, no hay aviso: los números simplemente son
 * otros.
 *
 * Qué hace: por empresa, toma su sucursal principal (is_default, o la activa
 * más antigua) y le asigna las filas huérfanas. Es la respuesta correcta
 * porque antes de tener sucursales TODO se vendía en el único local.
 *
 * ⚠️ NO es reversible. Una vez escrito, los NULL originales no se distinguen
 * de los que ya apuntaban a esa sucursal, así que no hay forma de deshacerlo
 * salvo con el respaldo de las 02:00. Por eso la ejecución por defecto es una
 * SIMULACIÓN y hay que pedir la escritura a propósito con --aplicar.
 *
 * Uso:
 *   php artisan sucursales:backfill                   # simula TODAS las empresas
 *   php artisan sucursales:backfill --company=8       # simula solo esa
 *   php artisan sucursales:backfill --company=8 --aplicar
 *   php artisan sucursales:backfill --aplicar --lote=2000
 *
 * NO va programado: se corre UNA vez por empresa al activar el módulo. Ponerlo
 * en el schedule sería pedirle que reasigne cada noche filas que a esas
 * alturas ya nacen con su sucursal.
 */
class BackfillSucursales extends Command
{
    use \App\Support\BelongsToBranch;

    protected $signature = 'sucursales:backfill
        {--company= : Solo esta empresa (companies.id)}
        {--aplicar : Escribe de verdad. Sin esto solo simula y no toca nada}
        {--lote=5000 : Filas por tanda del UPDATE}';

    protected $description = 'Asigna a la sucursal principal las ventas y cajas históricas que quedaron sin sucursal (branch_id NULL).';

    /** Tablas a rellenar: nombre => columna de fecha para informar el rango. */
    private const TABLAS = [
        'sales'          => 'created_at',
        'cash_sessions'  => 'opened_at',
    ];

    public function handle(): int
    {
        if (! Schema::hasTable('branches')) {
            $this->error('No existe la tabla branches. Corre primero la migración 2026_09_14_100000.');

            return 1;
        }

        $aplicar = (bool) $this->option('aplicar');
        $lote    = max(100, (int) $this->option('lote'));

        $empresas = DB::table('branches')
            ->select('company_id')
            ->where('is_active', true)
            ->when($this->option('company'), fn ($q) => $q->where('company_id', (int) $this->option('company')))
            ->groupBy('company_id')
            ->pluck('company_id');

        if ($empresas->isEmpty()) {
            $this->info('Ninguna empresa tiene sucursales activas: no hay nada que rellenar.');

            return 0;
        }

        if (! $aplicar) {
            $this->warn('SIMULACIÓN. No se escribe nada. Añade --aplicar para ejecutarlo de verdad.');
        }

        $totalGeneral = 0;

        foreach ($empresas as $companyId) {
            $companyId = (int) $companyId;
            $principal = $this->sucursalPrincipal($companyId);

            if (! $principal) {
                $this->warn("Empresa {$companyId}: sin sucursal activa utilizable. Se salta.");
                continue;
            }

            $this->line('');
            $this->info("Empresa {$companyId} → sucursal principal «{$principal->name}» ({$principal->code}, id {$principal->id})");

            foreach (self::TABLAS as $tabla => $colFecha) {
                $totalGeneral += $this->rellenarTabla($tabla, $colFecha, $companyId, (int) $principal->id, $aplicar, $lote);
            }

            $this->sembrarPivotes($companyId, $aplicar);
        }

        $this->line('');
        if ($aplicar) {
            $this->info("Listo. Filas asignadas: {$totalGeneral}.");
        } else {
            $this->info("Simulación terminada. Se asignarían {$totalGeneral} filas. Repite con --aplicar para escribirlas.");
        }

        return 0;
    }

    /**
     * La sucursal a la que pertenece el histórico: la marcada como principal y,
     * si ninguna lo está, la activa más antigua (que es la que se creó primero
     * y por tanto la que venía operando).
     */
    private function sucursalPrincipal(int $companyId): ?object
    {
        return DB::table('branches')
            ->where('company_id', $companyId)
            ->where('is_active', true)
            ->orderByDesc('is_default')
            ->orderBy('id')
            ->first();
    }

    /**
     * Crea las filas de `product_stock` que le falten a CADA sucursal activa.
     *
     * La migración de la pivote rellena con las sucursales que existían al
     * migrar, y en una instancia normal cuando se migra no hay ninguna: quien
     * activó el módulo antes de este arreglo tiene sucursales con la pivote
     * vacía, y la venta interpreta «sin fila» como stock cero. O sea, un local
     * donde no se puede vender nada, con el stock intacto en la base.
     *
     * Aquí se repara de una pasada porque este comando ES el de activación.
     */
    private function sembrarPivotes(int $companyId, bool $aplicar): void
    {
        if (! Schema::hasTable('product_stock')) {
            return;
        }

        $sucursales = DB::table('branches')
            ->where('company_id', $companyId)
            ->where('is_active', true)
            ->orderByDesc('is_default')
            ->orderBy('id')
            ->get(['id', 'code', 'name']);

        foreach ($sucursales as $s) {
            $faltan = (int) DB::table('products')
                ->where('products.company_id', $companyId)
                ->whereNotExists(function ($q) use ($s) {
                    $q->select(DB::raw(1))
                      ->from('product_stock as ps')
                      ->where('ps.branch_id', $s->id)
                      ->whereColumn('ps.product_id', 'products.id');
                })
                ->count();

            if ($faltan === 0) {
                continue;
            }

            if (! $aplicar) {
                $this->line("  · stock por sucursal: «{$s->name}» ({$s->code}) no tiene fila para {$faltan} producto(s) → se crearían.");
                continue;
            }

            $creadas = self::sembrarPivoteDeSucursal($companyId, (int) $s->id);
            $this->line("  · stock por sucursal: «{$s->name}» ({$s->code}) → {$creadas} fila(s) creadas.");
        }
    }

    /**
     * Ids que chocarían contra `cash_sessions_open_terminal_branch_unique`.
     *
     * Devuelve [] para cualquier tabla que no sea cash_sessions: es la única
     * con un índice único que dependa de branch_id.
     */
    private function idsQueChocan(string $tabla, int $companyId, int $branchId): array
    {
        if ($tabla !== 'cash_sessions' || ! Schema::hasColumn($tabla, 'status')) {
            return [];
        }

        return DB::table('cash_sessions as c')
            ->where('c.company_id', $companyId)
            ->whereNull('c.branch_id')
            ->where('c.status', 'open')
            ->whereExists(function ($q) use ($companyId, $branchId) {
                $q->select(DB::raw(1))
                  ->from('cash_sessions as o')
                  ->where('o.company_id', $companyId)
                  ->where('o.branch_id', $branchId)
                  ->where('o.status', 'open')
                  ->whereColumn('o.terminal_code', 'c.terminal_code');
            })
            ->pluck('c.id')
            ->map(fn ($id) => (int) $id)
            ->all();
    }

    /** Rellena una tabla por tandas. Devuelve cuántas filas tocó (o tocaría). */
    private function rellenarTabla(string $tabla, string $colFecha, int $companyId, int $branchId, bool $aplicar, int $lote): int
    {
        if (! Schema::hasTable($tabla) || ! Schema::hasColumn($tabla, 'branch_id')) {
            $this->line("  · {$tabla}: sin columna branch_id, se salta.");

            return 0;
        }

        // Filas que NO se pueden asignar porque el destino ya está ocupado.
        //
        // Solo le pasa a las cajas ABIERTAS: el índice único permite una sola
        // caja abierta por (empresa, sucursal, terminal). Si quedó una caja
        // vieja abierta sin sucursal en «CAJA-01» y en la sucursal principal ya
        // hay otra abierta en «CAJA-01», asignarle la sucursal viola el índice
        // y revienta el comando ENTERO a mitad de camino. Lo descubrió la
        // primera ejecución real; en simulación no podía verse, porque una
        // simulación no escribe y por tanto nunca choca.
        $chocan = $this->idsQueChocan($tabla, $companyId, $branchId);

        $base = fn () => DB::table($tabla)
            ->where('company_id', $companyId)
            ->whereNull('branch_id')
            ->when($chocan !== [], fn ($q) => $q->whereNotIn('id', $chocan));

        if ($chocan !== []) {
            $this->warn(sprintf(
                '  · %s: %d caja(s) abierta(s) se quedan sin sucursal porque su terminal ya tiene una caja abierta en la sucursal destino. Ciérralas y vuelve a correr el comando. Ids: %s',
                $tabla,
                count($chocan),
                implode(', ', array_slice($chocan, 0, 20)) . (count($chocan) > 20 ? '…' : '')
            ));
        }

        $pendientes = (int) $base()->count();
        if ($pendientes === 0) {
            $this->line("  · {$tabla}: nada que asignar.");

            return 0;
        }

        $rango = '';
        if (Schema::hasColumn($tabla, $colFecha)) {
            $r = $base()->selectRaw("MIN({$colFecha}) as desde, MAX({$colFecha}) as hasta")->first();
            if ($r && $r->desde) {
                $rango = ' · desde ' . substr((string) $r->desde, 0, 10) . ' hasta ' . substr((string) $r->hasta, 0, 10);
            }
        }

        if (! $aplicar) {
            $this->line("  · {$tabla}: {$pendientes} fila(s) sin sucursal{$rango} → irían a la sucursal {$branchId}.");

            return $pendientes;
        }

        // Por tandas y no de un solo UPDATE: en la tabla de ventas de una
        // botica con años de historia, un único UPDATE bloquea la tabla el
        // tiempo suficiente como para que una venta en curso espere. El
        // disparador pjg_trg_proteger_cash_sessions solo prohíbe DELETE, así
        // que el UPDATE pasa sin problema.
        $hechas = 0;
        while (true) {
            $ids = $base()->limit($lote)->pluck('id');
            if ($ids->isEmpty()) {
                break;
            }
            $hechas += DB::table($tabla)->whereIn('id', $ids)->update([
                'branch_id' => $branchId,
            ]);
            $this->output->write('.');
        }
        $this->line('');
        $this->line("  · {$tabla}: {$hechas} fila(s) asignadas a la sucursal {$branchId}{$rango}.");

        return $hechas;
    }
}
