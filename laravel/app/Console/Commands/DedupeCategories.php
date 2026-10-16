<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * Fusiona categorías duplicadas por (empresa, nombre normalizado): conserva la
 * de menor id, repunta los productos a esa y elimina las repetidas. Idempotente.
 */
class DedupeCategories extends Command
{
    protected $signature = 'categories:dedupe {--company= : Solo esta empresa (id)} {--dry : No modifica, solo reporta}';
    protected $description = 'Fusiona categorías duplicadas (mismo nombre) repuntando los productos.';

    public function handle(): int
    {
        $cats = DB::table('categories')
            ->when($this->option('company'), fn ($q, $c) => $q->where('company_id', $c))
            ->select('id', 'company_id', 'name')->orderBy('id')->get();

        $groups = [];
        foreach ($cats as $c) {
            $key = ($c->company_id ?? 'null') . '|' . mb_strtoupper(trim((string) $c->name));
            $groups[$key][] = (int) $c->id;
        }

        $merged = 0; $deleted = 0; $repointed = 0;
        $dry = (bool) $this->option('dry');
        foreach ($groups as $key => $ids) {
            if (count($ids) < 2) continue;
            $survivor = min($ids);
            $dups = array_values(array_diff($ids, [$survivor]));
            $n = DB::table('products')->whereIn('category_id', $dups)->count();
            $this->line("[$key] {" . count($ids) . "} → survivor #{$survivor}, elimina " . count($dups) . ", repunta {$n} producto(s)" . ($dry ? ' (dry)' : ''));
            if (! $dry) {
                DB::table('products')->whereIn('category_id', $dups)->update(['category_id' => $survivor, 'updated_at' => now()]);
                DB::table('categories')->whereIn('id', $dups)->delete();
            }
            $merged++; $deleted += count($dups); $repointed += $n;
        }
        $this->info(($dry ? '[DRY] ' : '') . "Grupos fusionados: {$merged} · categorías eliminadas: {$deleted} · productos repuntados: {$repointed}.");
        return 0;
    }
}
