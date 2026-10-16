<?php

namespace App\Console\Commands;

use App\Support\DigemidMatch;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Revisa los lotes bloqueados por DIGEMID y libera los que nunca debieron
 * bloquearse.
 *
 * El bloqueo se hacía solo por número de lote, y los números de lote no son
 * únicos entre laboratorios. El 2026-08-27 los 5 lotes bloqueados en Botica
 * Lima eran falsos —47 unidades vendibles retenidas— y en la instancia demo el
 * bloqueo de una botica alcanzó a otras cinco.
 *
 * SIMULACRO POR DEFECTO. Sin --aplicar solo enseña qué haría. Desbloquear es
 * poner producto a la venta: no puede pasar por accidente al teclear mal un
 * comando.
 *
 * NO INVENTA EL ESTADO AL QUE VUELVE. Restituye 'ok' / 'aprobado', que es lo
 * que tienen los lotes sanos de la tabla, y solo toca los lotes cuyo bloqueo
 * es de DIGEMID: un lote parado por otra razón (vencido, devuelto) no se libera
 * aquí.
 */
class RevisarBloqueosDigemid extends Command
{
    protected $signature = 'digemid:revisar-bloqueos
        {--aplicar : Libera de verdad. Sin esta bandera solo simula}
        {--company= : Acotar a una empresa}';

    protected $description = 'Revisa los lotes bloqueados por DIGEMID y libera los que no corresponden al producto retirado.';

    public function handle(): int
    {
        if (! Schema::hasTable('product_lots') || ! Schema::hasTable('digemid_alerts')) {
            $this->warn('Esta instancia no tiene el módulo de DIGEMID.');
            return 0;
        }

        $aplicar = (bool) $this->option('aplicar');

        $lotCol = Schema::hasColumn('product_lots', 'lot') ? 'lot'
                : (Schema::hasColumn('product_lots', 'lot_number') ? 'lot_number' : null);
        if (! $lotCol) { $this->warn('Sin columna de lote.'); return 0; }

        $rsCol = Schema::hasColumn('products', 'sanitary_registry') ? 'p.sanitary_registry'
               : (Schema::hasColumn('products', 'rs') ? 'p.rs' : "''");
        $qtyCol = Schema::hasColumn('product_lots', 'qty_available') ? 'pl.qty_available'
                : (Schema::hasColumn('product_lots', 'stock') ? 'pl.stock' : 'pl.qty');

        $bloqueados = DB::table('product_lots as pl')
            ->join('products as p', 'p.id', '=', 'pl.product_id')
            ->where('pl.status', 'digemid')
            ->when($this->option('company'), fn ($q, $c) => $q->where('p.company_id', $c))
            ->selectRaw("pl.id, pl.{$lotCol} as lote, p.company_id, p.name as nombre, {$rsCol} as rs, COALESCE({$qtyCol},0) as unidades")
            ->get();

        if ($bloqueados->isEmpty()) {
            $this->info('No hay lotes bloqueados por DIGEMID.');
            return 0;
        }

        // Las alertas se cargan UNA vez y se cruzan en memoria: una consulta
        // por lote sobre una tabla que crece con cada ingesta sería un N+1.
        $alertas = DB::table('digemid_alerts')
            ->when(Schema::hasColumn('digemid_alerts', 'status'), fn ($q) => $q->where('status', 'activa'))
            ->get(['id', 'code', 'title', 'product', 'lot', 'affected_product_code', 'company_id']);

        $porLote = [];
        foreach ($alertas as $a) {
            foreach (DigemidMatch::lotes($a->lot ?? '') as $l) {
                $porLote[strtoupper(trim($l))][] = $a;
            }
        }

        $legitimos = []; $falsos = [];

        foreach ($bloqueados as $b) {
            $clave = strtoupper(trim((string) $b->lote));
            $motivo = null;

            foreach ($porLote[$clave] ?? [] as $a) {
                if (! empty($a->company_id) && (int) $a->company_id !== (int) $b->company_id) continue;
                if (DigemidMatch::coincide($a, (string) $b->nombre, $b->rs)) {
                    $motivo = trim((string) ($a->code ?: $a->product ?: $a->title));
                    break;
                }
            }

            $motivo === null ? $falsos[] = $b : $legitimos[] = [$b, $motivo];
        }

        $this->line('');
        $this->info('Bloqueos legítimos (se quedan): ' . count($legitimos));
        foreach (array_slice($legitimos, 0, 15) as [$b, $m]) {
            $this->line(sprintf('   empresa %-3s %-44s lote %-12s %s u   ← %s',
                $b->company_id, mb_substr($b->nombre, 0, 44), $b->lote, rtrim(rtrim(number_format((float) $b->unidades, 2), '0'), '.'), $m));
        }

        $this->line('');
        $this->warn('Bloqueos INDEBIDOS (a liberar): ' . count($falsos));
        $unidades = 0.0;
        foreach ($falsos as $b) {
            $unidades += (float) $b->unidades;
            $this->line(sprintf('   empresa %-3s %-44s lote %-12s %s u',
                $b->company_id, mb_substr($b->nombre, 0, 44), $b->lote, rtrim(rtrim(number_format((float) $b->unidades, 2), '0'), '.')));
        }
        $this->line('   unidades retenidas sin motivo: ' . rtrim(rtrim(number_format($unidades, 2), '0'), '.'));

        if (! $falsos) { $this->line(''); $this->info('Nada que liberar.'); return 0; }

        if (! $aplicar) {
            $this->line('');
            $this->comment('SIMULACRO: no se ha tocado nada. Repite con --aplicar para liberarlos.');
            return 0;
        }

        $update = ['status' => 'ok', 'updated_at' => now()];
        if (Schema::hasColumn('product_lots', 'digemid_alert'))  $update['digemid_alert']  = false;
        if (Schema::hasColumn('product_lots', 'quality_status')) $update['quality_status'] = 'aprobado';

        $n = DB::table('product_lots')->whereIn('id', array_map(fn ($b) => $b->id, $falsos))->update($update);

        $this->line('');
        $this->info("Liberados {$n} lote(s). Vuelven a estar disponibles en el punto de venta.");
        return 0;
    }
}
