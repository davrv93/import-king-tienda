<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * ══════════════════════════════════════════════════════════════════════════
 * Optimización del Local (slug: store-optimization)
 *
 * Compara cuánto ESPACIO/SURTIDO ocupa cada categoría contra cuánto APORTA a
 * la venta. De ahí salen las decisiones de qué ampliar, qué podar y qué poner
 * al alcance de la mano.
 *
 * ⚠️ En una botica, "poca venta" NO significa "prescindible": hay medicamentos
 * críticos y de tratamiento crónico que rotan poco y aun así deben estar. Por
 * eso esta app sugiere REVISAR, nunca eliminar, y lo dice en la respuesta.
 * ══════════════════════════════════════════════════════════════════════════
 */
class StoreOptimizationController extends Controller
{
    use MicroAppGate;
    use GeminiNarrator;

    private const SLUG     = 'store-optimization';
    private const APP_NAME = 'Optimización del Local';

    /** GET /overview?months=12&refresh=0 */
    public function overview(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();

        $meses   = max(1, min(24, (int) $request->query('months', 12)));
        $refresh = (bool) $request->query('refresh', 0);

        $key = "so:overview:{$cid}:{$meses}";
        if ($refresh) Cache::forget($key);

        $data = Cache::remember($key, 45 * 60, fn () => $this->construir($cid, $meses));

        $data['resumen'] = $this->narrarResumen($data, $meses);
        $data['ai'] = ($data['_ai'] ?? false);
        unset($data['_ai']);

        return response()->json($data);
    }

    /** GET /category/{id}?months=12 — estrellas y cola larga de una categoría. */
    public function category(Request $request, $id)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();
        $meses = max(1, min(24, (int) $request->query('months', 12)));
        $desde = now()->subMonths($meses);

        $rows = DB::select(
            "SELECT p.id, p.name, COALESCE(p.stock,0) AS stock,
                    COALESCE(SUM(si.qty),0)   AS unidades,
                    COALESCE(SUM(si.total),0) AS venta
               FROM products p
               LEFT JOIN sale_items si ON si.product_id = p.id
               LEFT JOIN sales s ON s.id = si.sale_id AND {$this->notVoid('s')} AND s.created_at >= ?
              WHERE p.company_id = ? AND p.category_id = ? AND {$this->notService('p')}
              GROUP BY p.id, p.name, p.stock
              ORDER BY venta DESC",
            [$desde, $cid, (int) $id]
        );

        $total = array_sum(array_map(fn ($r) => (float) $r->venta, $rows));
        $acum = 0.0; $estrellas = []; $cola = [];
        foreach ($rows as $r) {
            $v = (float) $r->venta;
            $item = ['id' => (int) $r->id, 'producto' => $r->name, 'unidades' => (int) $r->unidades,
                     'venta' => round($v, 2), 'stock' => (float) $r->stock];
            // Regla 80/20: lo que acumula el primer 80% de la venta es "estrella".
            if ($total > 0 && $acum < $total * 0.8 && $v > 0) { $estrellas[] = $item; $acum += $v; }
            else $cola[] = $item;
        }

        return response()->json([
            'categoria_id' => (int) $id,
            'venta_total'  => round($total, 2),
            'estrellas'    => array_slice($estrellas, 0, 50),
            'cola_larga'   => array_slice($cola, 0, 50),
            'nota'         => 'La "cola larga" no es descarte: revisa caso por caso, hay productos necesarios que rotan poco.',
        ]);
    }

    /** GET /affinity?months=6 — categorías que se compran juntas. */
    public function affinity(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        $cid = $this->companyId();
        $meses = max(1, min(12, (int) $request->query('months', 6)));
        $desde = now()->subMonths($meses);

        try {
            // Auto-join acotado: solo pares de categorías distintas dentro del
            // mismo ticket, con soporte mínimo y tope de filas.
            $rows = DB::select(
                "WITH tc AS (
                    SELECT DISTINCT s.id AS sale_id, p.category_id AS cat
                      FROM sales s
                      JOIN sale_items si ON si.sale_id = s.id
                      JOIN products p ON p.id = si.product_id
                     WHERE s.company_id = ? AND {$this->notVoid('s')} AND s.created_at >= ?
                       AND p.category_id IS NOT NULL
                 )
                 SELECT a.cat AS cat_a, b.cat AS cat_b, COUNT(*) AS juntos
                   FROM tc a JOIN tc b ON a.sale_id = b.sale_id AND a.cat < b.cat
                  GROUP BY 1,2 HAVING COUNT(*) >= 5
                  ORDER BY juntos DESC LIMIT 25",
                [$cid, $desde]
            );
            if (! $rows) return response()->json(['pares' => [], 'nota' => 'Sin suficientes tickets con varias categorías.']);

            $ids = array_unique(array_merge(array_column($rows, 'cat_a'), array_column($rows, 'cat_b')));
            $nombres = DB::table('categories')->where('company_id', $cid)->whereIn('id', $ids)->pluck('name', 'id');

            return response()->json(['pares' => array_map(fn ($r) => [
                'categoria_a' => $nombres[$r->cat_a] ?? ('#' . $r->cat_a),
                'categoria_b' => $nombres[$r->cat_b] ?? ('#' . $r->cat_b),
                'tickets_juntos' => (int) $r->juntos,
            ], $rows)]);
        } catch (\Throwable $e) {
            Log::warning('store-optimization affinity: ' . $e->getMessage());
            return response()->json(['pares' => [], 'nota' => 'No se pudo calcular la afinidad.']);
        }
    }

    // ── Cálculo principal ────────────────────────────────────────────────────

    private function construir(int $cid, int $meses): array
    {
        $desde = now()->subMonths($meses);

        // Venta, unidades y utilidad por categoría + cuántos SKUs tiene cada una.
        $rows = DB::select(
            "SELECT COALESCE(c.id,0) AS cat_id,
                    COALESCE(c.name,'(sin categoría)') AS categoria,
                    COUNT(DISTINCT p.id) AS skus,
                    COALESCE(SUM(si.qty),0)   AS unidades,
                    COALESCE(SUM(si.total),0) AS venta,
                    COALESCE(SUM(si.qty * COALESCE(p.cost,0)),0) AS costo
               FROM products p
               LEFT JOIN categories c ON c.id = p.category_id
               LEFT JOIN sale_items si ON si.product_id = p.id
               LEFT JOIN sales s ON s.id = si.sale_id AND {$this->notVoid('s')} AND s.created_at >= ?
              WHERE p.company_id = ? AND {$this->notService('p')}
              GROUP BY 1,2
              ORDER BY venta DESC",
            [$desde, $cid]
        );

        if (! $rows) return $this->vacio($meses);

        $ventaTotal = array_sum(array_map(fn ($r) => (float) $r->venta, $rows));
        $skusTotal  = array_sum(array_map(fn ($r) => (int) $r->skus, $rows));

        $cats = [];
        foreach ($rows as $r) {
            $venta = (float) $r->venta;
            $skus  = (int) $r->skus;
            $pctVenta = $ventaTotal > 0 ? ($venta / $ventaTotal) * 100 : 0;
            $pctSkus  = $skusTotal  > 0 ? ($skus  / $skusTotal)  * 100 : 0;
            // Productividad: >1 aporta más venta que espacio; <1 ocupa más de lo que rinde.
            $prod = $pctSkus > 0 ? $pctVenta / $pctSkus : 0;
            $cats[] = [
                'categoria_id' => (int) $r->cat_id,
                'categoria'    => $r->categoria,
                'skus'         => $skus,
                'unidades'     => (int) $r->unidades,
                'venta'        => round($venta, 2),
                'utilidad'     => round($venta - (float) $r->costo, 2),
                'pct_venta'    => round($pctVenta, 1),
                'pct_surtido'  => round($pctSkus, 1),
                'productividad' => round($prod, 2),
            ];
        }

        // Sobre-surtidas: mucho espacio, poca venta. Sub-surtidas: al revés.
        $conSkus = array_filter($cats, fn ($c) => $c['skus'] >= 3);
        $sobre = array_values(array_filter($conSkus, fn ($c) => $c['productividad'] < 0.6));
        $sub   = array_values(array_filter($conSkus, fn ($c) => $c['productividad'] > 1.8));
        usort($sobre, fn ($a, $b) => $a['productividad'] <=> $b['productividad']);
        usort($sub,   fn ($a, $b) => $b['productividad'] <=> $a['productividad']);

        // Top 10 categorías: cuánta venta concentran.
        $top10 = array_sum(array_column(array_slice($cats, 0, 10), 'venta'));
        $pctTop10 = $ventaTotal > 0 ? round(($top10 / $ventaTotal) * 100, 1) : 0;

        return [
            'kpis' => [
                'categorias_activas' => count(array_filter($cats, fn ($c) => $c['venta'] > 0)),
                'categorias_totales' => count($cats),
                'skus_totales'       => $skusTotal,
                'venta_periodo'      => round($ventaTotal, 2),
                'pct_venta_top10'    => $pctTop10,
                'sin_ubicacion'      => $this->sinUbicacion($cid, $desde, true),
            ],
            'categorias'      => array_slice($cats, 0, 50),
            'sobre_surtidas'  => array_slice($sobre, 0, 10),
            'sub_surtidas'    => array_slice($sub, 0, 10),
            'sin_ubicacion'   => $this->sinUbicacion($cid, $desde, false),
            'parametros'      => ['meses' => $meses],
            'generado_en'     => now()->toDateTimeString(),
            'aviso'           => 'Antes de reducir surtido, revisa caso por caso: hay medicamentos necesarios que rotan poco y deben seguir disponibles.',
            '_ai'             => false,
        ];
    }

    /**
     * Productos que rotan bien pero no tienen ubicación asignada en tienda.
     * Si la columna `location` no existe o está vacía en general, se informa
     * como oportunidad de ordenar el local, no como error.
     */
    private function sinUbicacion(int $cid, $desde, bool $soloConteo)
    {
        try {
            if (! Schema::hasColumn('products', 'location')) {
                return $soloConteo ? 0 : ['disponible' => false, 'motivo' => 'El catálogo no maneja ubicación física.', 'items' => []];
            }
            $rows = DB::select(
                "SELECT p.id, p.name, COALESCE(SUM(si.qty),0) AS unidades, COALESCE(SUM(si.total),0) AS venta
                   FROM products p
                   JOIN sale_items si ON si.product_id = p.id
                   JOIN sales s ON s.id = si.sale_id AND {$this->notVoid('s')} AND s.created_at >= ?
                  WHERE p.company_id = ? AND {$this->notService('p')}
                    AND (p.location IS NULL OR trim(p.location) = '')
                  GROUP BY p.id, p.name
                  ORDER BY venta DESC LIMIT 30",
                [$desde, $cid]
            );
            if ($soloConteo) return count($rows);
            return [
                'disponible' => true,
                'items' => array_map(fn ($r) => [
                    'producto' => $r->name, 'unidades' => (int) $r->unidades, 'venta' => round((float) $r->venta, 2),
                ], $rows),
                'nota' => 'Son productos que sí rotan pero nadie sabe dónde están ubicados: asignarles sitio acelera la atención.',
            ];
        } catch (\Throwable $e) {
            Log::warning('store-optimization sinUbicacion: ' . $e->getMessage());
            return $soloConteo ? 0 : ['disponible' => false, 'motivo' => 'No se pudo calcular.', 'items' => []];
        }
    }

    private function narrarResumen(array &$d, int $meses): ?string
    {
        $k = $d['kpis'];
        $texto = $this->narrate(
            'asesor de retail farmacéutico en Perú',
            [
                'meses'              => $meses,
                'categorias_activas' => $k['categorias_activas'],
                'pct_venta_top10'    => $k['pct_venta_top10'],
                'sobre_surtidas'     => array_map(fn ($c) => [$c['categoria'], $c['pct_surtido'], $c['pct_venta']], array_slice($d['sobre_surtidas'], 0, 3)),
                'sub_surtidas'       => array_map(fn ($c) => [$c['categoria'], $c['pct_surtido'], $c['pct_venta']], array_slice($d['sub_surtidas'], 0, 3)),
            ],
            'En 2-3 frases: qué categorías ocupan más espacio del que rinden y cuáles merecen más surtido. '
            . 'Aclara que reducir surtido se revisa caso por caso porque hay medicamentos necesarios de baja rotación. '
            . 'Español peruano, sin inventar cifras.'
        );
        if ($texto) { $d['_ai'] = true; return $texto; }

        $s = $d['sobre_surtidas'][0] ?? null;
        $u = $d['sub_surtidas'][0] ?? null;
        $partes = ["Tus 10 mejores categorías concentran el {$k['pct_venta_top10']}% de la venta."];
        if ($s) $partes[] = "\"{$s['categoria']}\" ocupa {$s['pct_surtido']}% del surtido y aporta {$s['pct_venta']}%: conviene revisarla.";
        if ($u) $partes[] = "\"{$u['categoria']}\" rinde más de lo que ocupa ({$u['pct_venta']}% de venta con {$u['pct_surtido']}% del surtido): ahí hay espacio para ampliar.";
        return implode(' ', $partes);
    }

    private function vacio(int $meses): array
    {
        return [
            'kpis' => ['categorias_activas' => 0, 'categorias_totales' => 0, 'skus_totales' => 0,
                       'venta_periodo' => 0, 'pct_venta_top10' => 0, 'sin_ubicacion' => 0],
            'categorias' => [], 'sobre_surtidas' => [], 'sub_surtidas' => [],
            'sin_ubicacion' => ['disponible' => false, 'motivo' => 'Sin datos.', 'items' => []],
            'parametros' => ['meses' => $meses], 'generado_en' => now()->toDateTimeString(),
            '_ai' => false, 'nota' => 'No hay ventas en el periodo elegido.',
        ];
    }
}
