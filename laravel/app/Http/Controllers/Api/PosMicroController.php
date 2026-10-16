<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * PosMicroController — endpoints LIGEROS del POS micro (plan Micro / boticas).
 *
 * 1) GET /pos/cross-sell?product_ids=1,2,3
 *    Venta cruzada sugerida al cobrar: co-ocurrencia simple en sale_items de
 *    los últimos 90 días («quien lleva X suele llevar Y»), tenant-scoped,
 *    máximo 3 sugerencias con stock, cache 1 hora por empresa+carrito.
 *
 *    A diferencia de la microapp «Venta Cruzada» (CrossSellController, rutas
 *    /apphub/apps/cross-sell/*), este endpoint NO exige instalación de la app:
 *    es parte del flujo de cobro del POS. REGLA DURA: nada inventado — sin
 *    datos reales de co-ocurrencia la respuesta es vacía y el POS no muestra
 *    ninguna tira (cero sugerencias hardcodeadas).
 *
 * 2) GET /pos/rx-sales?date_from=YYYY-MM-DD&date_to=YYYY-MM-DD
 *    Mapa {numero_de_venta → receta} de las ventas del rango que registraron
 *    datos REALES de receta en sales.rx_data (mismas claves que valida
 *    SaleController::storeRxReceipt). Alimenta el filtro «Con receta» del
 *    reporte de ventas del modo micro (auditoría DIGEMID) sin tocar
 *    ReportController. Las ventas con solo acknowledged_without_details
 *    (vendido sin receta, reconocido) NO cuentan como «con receta».
 *
 * Patrón RechargeController: tenant resuelto o respuesta vacía (nunca datos de
 * otra empresa), guards Schema::hasTable/hasColumn, errores → respuesta vacía.
 */
class PosMicroController extends Controller
{
    /** Ventana de co-ocurrencia (días) y límites del endpoint de cross-sell. */
    private const XSELL_DAYS = 90;
    private const XSELL_MIN_TOGETHER = 2;
    private const XSELL_LIMIT = 3;
    private const XSELL_CACHE_TTL = 3600; // 1 hora

    /** Claves de rx_data que cuentan como datos reales de receta (espejo de storeRxReceipt). */
    private const RX_DETAIL_KEYS = ['num', 'doctor', 'cmp', 'validity', 'patientName', 'patient_name', 'patientDoc', 'rxFile', 'notes', 'file'];

    /** Estados de venta anulada (mismo criterio que MicroAppGate::$voidStatuses). */
    private const VOID_STATUSES = ['cancelado', 'cancelada', 'anulado', 'anulada', 'void', 'cancelled'];

    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    /** GET /pos/cross-sell?product_ids=1,2,3 → { suggestions: [{id,name,price,stock,together}] } */
    public function crossSell(Request $request)
    {
        $empty = response()->json(['suggestions' => []]);

        $tid = $this->tenantId();
        if ($tid === null) return $empty;
        if (! Schema::hasTable('sales') || ! Schema::hasTable('sale_items') || ! Schema::hasTable('products')) return $empty;

        // ids saneados: solo enteros positivos, únicos, máximo 20 (carrito).
        $ids = array_values(array_unique(array_filter(
            array_map('intval', explode(',', (string) $request->query('product_ids', ''))),
            fn ($v) => $v > 0
        )));
        if (empty($ids)) return $empty;
        $ids = array_slice($ids, 0, 20);
        sort($ids);

        $cid = (int) $tid;
        $key = 'pos_xsell:' . $cid . ':' . md5(implode(',', $ids));

        $suggestions = Cache::remember($key, self::XSELL_CACHE_TTL, function () use ($cid, $ids) {
            try {
                return $this->coOccurrence($cid, $ids);
            } catch (\Throwable $e) {
                Log::warning('PosMicro cross-sell: ' . $e->getMessage());
                return [];
            }
        });

        return response()->json(['suggestions' => is_array($suggestions) ? $suggestions : []]);
    }

    /**
     * Co-ocurrencia simple: tickets no anulados de los últimos 90 días que
     * contienen algún producto del carrito → qué OTROS productos aparecieron
     * en esos mismos tickets. Se exigen ≥2 tickets juntos y stock disponible;
     * servicios y placeholders (stock absurdo) quedan fuera.
     */
    private function coOccurrence(int $cid, array $ids): array
    {
        $lista = implode(',', array_map('intval', $ids));
        $desde = Carbon::now()->subDays(self::XSELL_DAYS)->startOfDay()->toDateTimeString();
        $notVoid = "COALESCE(lower(s.status),'') NOT IN ('" . implode("','", self::VOID_STATUSES) . "')";
        $noService = Schema::hasColumn('products', 'is_service') ? ' AND COALESCE(p.is_service, false) = false' : '';

        $sql = "WITH tk AS (
                    SELECT DISTINCT si.sale_id
                    FROM sale_items si
                    JOIN sales s ON s.id = si.sale_id AND s.company_id = {$cid}
                    WHERE si.company_id = {$cid}
                      AND si.product_id IN ({$lista})
                      AND s.created_at >= ?
                      AND {$notVoid}
                )
                SELECT si.product_id,
                       p.name,
                       COALESCE(p.price, 0)  AS price,
                       COALESCE(p.stock, 0)  AS stock,
                       COUNT(DISTINCT si.sale_id) AS together
                FROM sale_items si
                JOIN tk ON tk.sale_id = si.sale_id
                JOIN products p ON p.id = si.product_id AND p.company_id = {$cid}
                WHERE si.company_id = {$cid}
                  AND si.product_id NOT IN ({$lista})
                  AND COALESCE(p.stock, 0) > 0
                  AND COALESCE(p.stock, 0) < 100000{$noService}
                GROUP BY si.product_id, p.name, p.price, p.stock
                HAVING COUNT(DISTINCT si.sale_id) >= " . self::XSELL_MIN_TOGETHER . '
                ORDER BY together DESC, p.name ASC
                LIMIT ' . self::XSELL_LIMIT;

        $out = [];
        foreach (DB::select($sql, [$desde]) as $r) {
            $out[] = [
                'id'       => (int) $r->product_id,
                'name'     => (string) $r->name,
                'price'    => round((float) $r->price, 2),
                'stock'    => (float) $r->stock,
                'together' => (int) $r->together,
            ];
        }
        return $out;
    }

    /** GET /pos/rx-sales?date_from&date_to → { items: { "NV01-123": {cmp,num,notes,doctor,patient} } } */
    public function rxSales(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null || ! Schema::hasTable('sales') || ! Schema::hasColumn('sales', 'rx_data')) {
            return response()->json(['items' => new \stdClass()]);
        }

        try {
            $from = Carbon::parse((string) $request->query('date_from', Carbon::now()->startOfMonth()->toDateString()))->startOfDay();
        } catch (\Throwable $e) {
            $from = Carbon::now()->startOfMonth()->startOfDay();
        }
        try {
            $to = Carbon::parse((string) $request->query('date_to', Carbon::today()->toDateString()))->endOfDay();
        } catch (\Throwable $e) {
            $to = Carbon::today()->endOfDay();
        }

        $items = [];
        try {
            $rows = DB::table('sales')
                ->where('company_id', $tid)
                ->whereBetween('created_at', [$from, $to])
                ->whereNotNull('rx_data')
                // VENTA ANULADA NO ES RECETA DISPENSADA (CP-REC-007). El mapa
                // alimenta el chip «Con receta» del reporte y su columna CVP/CMP:
                // incluir una anulada hacía figurar como dispensada una venta que
                // se dio de baja (mercadería devuelta), que es justo la cifra que
                // DIGEMID audita. Detectado por E2E-BOT-014.
                ->where('status', '<>', 'anulado')
                // El POS guarda json_encode(null) = 'null' en ventas sin receta:
                // se descartan en SQL para no gastar el límite en filas vacías.
                ->whereRaw("rx_data::text NOT IN ('null', '{}', '[]')")
                ->orderByDesc('id')
                ->limit(1000)
                ->get(['id', 'number', 'rx_data']);

            foreach ($rows as $row) {
                $rx = json_decode((string) $row->rx_data, true);
                if (! is_array($rx)) continue;
                $hasDetails = false;
                foreach (self::RX_DETAIL_KEYS as $k) {
                    if (! empty($rx[$k])) { $hasDetails = true; break; }
                }
                if (! $hasDetails) continue; // solo acknowledged: no es «con receta»
                $number = (string) ($row->number ?? '');
                if ($number === '') continue;
                $items[$number] = [
                    'cmp'     => (string) ($rx['cmp'] ?? ''),
                    'num'     => (string) ($rx['num'] ?? ''),
                    'notes'   => (string) ($rx['notes'] ?? ''),
                    'doctor'  => (string) ($rx['doctor'] ?? ''),
                    'patient' => (string) ($rx['patientName'] ?? $rx['patient_name'] ?? ''),
                ];
            }
        } catch (\Throwable $e) {
            Log::warning('PosMicro rx-sales: ' . $e->getMessage());
            $items = [];
        }

        return response()->json(['items' => empty($items) ? new \stdClass() : $items]);
    }
}
