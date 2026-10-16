<?php

namespace App\Console\Commands;

use App\Http\Controllers\Api\PurchaseProfilesController;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * perfiles:clasificar-productos — la parte con Gemini de «Perfiles de compra»,
 * sacada de la venta.
 *
 * Hasta el 26-09-2026 el build() de los perfiles clasificaba productos con
 * Gemini DENTRO de la petición del POS (anonymous-match): con Gemini en
 * timeout eran 3 intentos de 25 s encadenados, p99 de 39,5 s y hasta 5 de los
 * 6 workers de php-fpm ocupados en horario de venta. Ahora el POS y las
 * pantallas usan lo guardado y la heurística; este comando, una vez por
 * noche y por consola (no ocupa php-fpm):
 *
 *  1. clasifica con Gemini los productos pendientes (todos los lotes de 40
 *     que haga falta, con pausa entre lotes);
 *  2. lo guarda en la tabla perfiles_compra_clasificacion;
 *  3. si Gemini falla, deja el motivo en el log y NO lo reintenta hasta la
 *     noche siguiente (--forzar lo salta);
 *  4. recalcula la caché de perfiles (12 meses y los demás períodos que haya
 *     en caché) y la lectura IA del resumen.
 *
 * Solo toca empresas con la app `customers-repurchase` instalada y activa.
 *
 *   php artisan perfiles:clasificar-productos
 *   php artisan perfiles:clasificar-productos --company=1 --forzar
 *   php artisan perfiles:clasificar-productos --sin-ia    → solo recalcula
 */
class PerfilesClasificarProductos extends Command
{
    protected $signature = 'perfiles:clasificar-productos
        {--company= : Solo esta empresa}
        {--forzar : Llama a Gemini aunque haya fallado en las últimas 20 h}
        {--sin-ia : No llama a Gemini; solo recalcula con lo guardado}
        {--pausa=4 : Segundos entre lotes de 40 productos}';

    protected $description = 'Perfiles de compra: clasifica productos con Gemini (de noche), lo persiste y recalcula la caché de perfiles.';

    public const SLUG = 'customers-repurchase';

    public function handle(): int
    {
        // build() carga hasta 60.000 tickets con sus ítems; el CLI trae 128M
        // por defecto y php-fpm tiene su propio límite.
        $lim = ini_get('memory_limit');
        if ($lim !== '-1' && $this->bytes((string) $lim) < 512 * 1024 * 1024) @ini_set('memory_limit', '512M');

        $empresas = $this->option('company') ? [(int) $this->option('company')] : self::empresasConApp();
        if (! $empresas) {
            $this->line('Ninguna empresa tiene «Perfiles de compra» activa. Nada que hacer.');
            return 0;
        }

        $fallos = 0;
        foreach ($empresas as $cid) {
            $previo = app()->bound('tenant') ? app('tenant') : null;
            $co = Schema::hasTable('companies') ? DB::table('companies')->where('id', $cid)->first() : null;
            // build() y exclusiones() resuelven la empresa por app('tenant'),
            // como en una petición. Se ata a mano y se restaura al salir.
            app()->instance('tenant', $co ?: (object) ['id' => $cid]);
            $t0 = microtime(true);
            try {
                $ctrl = app(PurchaseProfilesController::class);
                $r = $ctrl->corridaNocturna($cid, $ctrl->mesesEnCache($cid), (bool) $this->option('forzar'),
                    (float) $this->option('pausa'), ! $this->option('sin-ia'));
                $seg = round(microtime(true) - $t0, 1);
                $msg = "c{$cid}: {$r['perfiles']} perfiles (meses " . implode(',', $r['meses']) . "), IA {$r['ia']}, "
                    . "{$r['clasificados_ia']} productos clasificados, {$r['pendientes']} pendientes, {$seg} s.";
                $this->line($msg);
                Log::info("perfiles:clasificar-productos {$msg}");
                if ($r['fallo']) { $fallos++; $this->warn("c{$cid}: Gemini falló — {$r['fallo']}"); }
            } catch (\Throwable $e) {
                // Una empresa que falla no deja sin recalcular a las demás.
                $fallos++;
                $this->error("c{$cid}: " . $e->getMessage());
                Log::warning("perfiles:clasificar-productos c{$cid} falló: " . $e->getMessage());
            } finally {
                if ($previo) app()->instance('tenant', $previo);
                else app()->forgetInstance('tenant');
            }
        }
        $this->info('perfiles:clasificar-productos OK — ' . count($empresas) . ' empresa(s), ' . $fallos . ' con fallo.');
        return 0;
    }

    /** Empresas con la app instalada y activa (usado también por el cron). */
    public static function empresasConApp(): array
    {
        try {
            if (! Schema::hasTable('core_app_installations')) return [];
            $q = DB::table('core_app_installations')->where('app_slug', self::SLUG)->where('status', 'active');
            if (Schema::hasColumn('core_app_installations', 'company_id')) {
                return array_values(array_unique(array_map('intval', $q->whereNotNull('company_id')->pluck('company_id')->all())));
            }
            // Esquema antiguo sin company_id: la instalación vale para la instancia.
            return $q->exists() && Schema::hasTable('companies') ? array_map('intval', DB::table('companies')->pluck('id')->all()) : [];
        } catch (\Throwable $e) {
            Log::warning('perfiles:clasificar-productos no pudo listar empresas: ' . $e->getMessage());
            return [];
        }
    }

    private function bytes(string $v): int
    {
        $n = (int) $v;
        switch (strtolower(substr(trim($v), -1))) {
            case 'g': return $n * 1024 * 1024 * 1024;
            case 'm': return $n * 1024 * 1024;
            case 'k': return $n * 1024;
            default:  return $n;
        }
    }
}
