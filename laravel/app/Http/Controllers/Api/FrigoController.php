<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\MonthlyGoal;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * FrigoController — panel de frío del rubro frigorífico. FEFO y ocupación de
 * cámaras se calculan REAL desde product_lots; la curva de temperatura y el
 * consumo eléctrico son simulados (la pyme arranca sin IoT; ver propuesta).
 * Tenant-scoped por company_id de la empresa activa.
 */
class FrigoController extends Controller
{
    private function companyId(): int
    {
        return (int) (app()->bound('tenant') ? (app('tenant')->id ?? 0) : 0);
    }

    public function dashboard(Request $request)
    {
        $cid = $this->companyId();
        if (! $cid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $hasPeso = Schema::hasColumn('product_lots', 'peso_kg');
        $hasCam  = Schema::hasColumn('product_lots', 'camara');

        $lots = DB::table('product_lots as l')
            ->join('products as p', 'p.id', '=', 'l.product_id')
            ->leftJoin('categories as c', 'c.id', '=', 'p.category_id')
            ->where('p.company_id', $cid)
            ->selectRaw('l.expiry_date, l.expiry, '
                . 'COALESCE(' . ($hasPeso ? 'l.peso_kg,' : '') . ' l.qty_available, l.qty, l.stock, 0) as kg, '
                . ($hasCam ? 'l.camara' : "'—' as camara")
                . ", p.name, COALESCE(p.price,0) as price, COALESCE(c.name,'Sin categoría') as categoria")
            ->get();

        // ── FEFO + valor en riesgo (datos REALES) ─────────────────────────────
        $fefo = ['critico' => 0.0, 'advertencia' => 0.0, 'ok' => 0.0];
        $porVencer = []; $valorRiesgo = 0.0;
        $hoy = now()->startOfDay();
        foreach ($lots as $l) {
            $exp = $l->expiry_date ?: $l->expiry;
            if (! $exp) continue;
            $dias = (int) $hoy->diffInDays(\Carbon\Carbon::parse($exp), false);
            $kg = (float) $l->kg;
            if ($dias <= 7) {
                $fefo['critico'] += $kg;
                $valorRiesgo += $kg * (float) $l->price;
                $porVencer[] = ['producto' => $l->name, 'dias' => $dias, 'kg' => round($kg, 1), 'camara' => $l->camara];
            } elseif ($dias <= 30) $fefo['advertencia'] += $kg;
            else $fefo['ok'] += $kg;
        }
        usort($porVencer, fn ($a, $b) => $a['dias'] <=> $b['dias']);

        // ── Ocupación por cámara (kg vs capacidad asumida) ────────────────────
        $capPorCamara = 800.0; // kg de capacidad demo por cámara
        $ocup = [];
        foreach ($lots as $l) {
            $cam = $this->camaraCorta($l->camara);
            $ocup[$cam] = ($ocup[$cam] ?? 0) + (float) $l->kg;
        }
        $camaras = [];
        foreach ($ocup as $nombre => $kg) {
            $camaras[] = ['camara' => $nombre, 'kg' => round($kg, 1), 'capacidad' => $capPorCamara, 'pct' => min(100, round($kg / $capPorCamara * 100))];
        }
        usort($camaras, fn ($a, $b) => $b['pct'] <=> $a['pct']);

        // ── Stock por categoría (kg + valor S/) — datos REALES ────────────────
        $catAgg = [];
        foreach ($lots as $l) {
            $k = $l->categoria ?: 'Sin categoría';
            if (! isset($catAgg[$k])) $catAgg[$k] = ['kg' => 0.0, 'valor' => 0.0];
            $catAgg[$k]['kg'] += (float) $l->kg;
            $catAgg[$k]['valor'] += (float) $l->kg * (float) $l->price;
        }
        // ── Vendido por categoría (últimos 30 días) ───────────────────────────
        // Permite mostrar la ROTACIÓN: de lo que compré, cuánto ya vendí.
        // comprado = stock actual + vendido (misma relación que usa el cliente
        // en su Excel: sobrante = comprado − vendido).
        $vendidoPorCat = [];
        if (Schema::hasTable('sales') && Schema::hasTable('sale_items')) {
            $vq = DB::table('sale_items as si')
                ->join('sales as s', 's.id', '=', 'si.sale_id')
                ->join('products as p', 'p.id', '=', 'si.product_id')
                ->leftJoin('categories as c', 'c.id', '=', 'p.category_id')
                ->where('s.company_id', $cid)
                ->where('s.created_at', '>=', now()->subDays(30));
            if (Schema::hasColumn('sales', 'status')) {
                $vq->where(function ($w) {
                    $w->whereNull('s.status')->orWhereNotIn('s.status', ['anulado', 'anulada', 'cancelado', 'cancelada']);
                });
            }
            foreach ($vq->selectRaw("COALESCE(c.name,'Sin categoría') as categoria, SUM(si.qty) as kg, SUM(si.total) as soles")
                ->groupBy('c.name')->get() as $r) {
                $vendidoPorCat[$r->categoria] = ['kg' => (float) $r->kg, 'soles' => (float) $r->soles];
            }
        }

        $porCategoria = [];
        foreach ($catAgg as $cat => $v) {
            $vend = $vendidoPorCat[$cat] ?? ['kg' => 0.0, 'soles' => 0.0];
            $porCategoria[] = [
                'categoria'    => $cat,
                'kg'           => round($v['kg'], 1),
                'valor'        => round($v['valor'], 2),
                'vendido_kg'   => round($vend['kg'], 1),
                'vendido_soles'=> round($vend['soles'], 2),
                'comprado_kg'  => round($v['kg'] + $vend['kg'], 1),
            ];
        }
        usort($porCategoria, fn ($a, $b) => $b['kg'] <=> $a['kg']);

        $kgTotal = round(array_sum(array_map(fn ($l) => (float) $l->kg, $lots->all())), 0);
        $valorTotal = round(array_sum(array_map(fn ($l) => (float) $l->kg * (float) $l->price, $lots->all())), 2);

        // Meta mensual: MISMO servicio core que usan el Dashboard de farmacia,
        // BI Comercial y el reporte matutino. Así una meta definida en
        // cualquier pantalla vale también aquí, sin duplicar el dato.
        $mesInicio = Carbon::now()->startOfMonth()->format('Y-m-d');
        $hoy = Carbon::now()->format('Y-m-d');
        $qMes = DB::table('sales')
            ->where('company_id', $cid)
            ->whereBetween('created_at', ["{$mesInicio} 00:00:00", "{$hoy} 23:59:59"]);
        if (Schema::hasColumn('sales', 'status')) {
            $qMes->where(function ($w) {
                $w->whereNull('status')
                  ->orWhereNotIn('status', ['anulado', 'anulada', 'cancelado', 'cancelada']);
            });
        }
        $goal = MonthlyGoal::block($cid, (float) $qMes->sum('total'));

        return response()->json([
            'goal' => $goal,
            'kpis' => [
                'kg_total'      => $kgTotal,
                'kg_por_vencer' => round($fefo['critico'], 1),
                'lotes'         => $lots->count(),
                'ocupacion_max' => $camaras[0]['pct'] ?? 0,
            ],
            'fefo'     => [
                'critico'     => round($fefo['critico'], 1),
                'advertencia' => round($fefo['advertencia'], 1),
                'ok'          => round($fefo['ok'], 1),
                'detalle'     => array_slice($porVencer, 0, 8),
            ],
            'camaras'       => $camaras,
            'por_categoria' => $porCategoria,
            'valor'         => ['total' => $valorTotal, 'en_riesgo' => round($valorRiesgo, 2)],
        ]);
    }

    private function camaraCorta(?string $c): string
    {
        if (! $c) return 'Sin asignar';
        if (stripos($c, 'Congelad') !== false) return 'Cámara 1 · Congelados';
        if (stripos($c, 'Refriger') !== false) return 'Cámara 2 · Refrigerados';
        return trim(explode('·', $c)[0]);
    }

}
