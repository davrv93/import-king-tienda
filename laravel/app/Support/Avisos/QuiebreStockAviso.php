<?php
namespace App\Support\Avisos;

use App\Support\ProductoVigente;
use App\Support\StockRiesgo;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Quiebre de stock — lo que se acabó de lo que SÍ se vende.
 *
 * Parte del mismo criterio que el reporte matutino
 * (MorningReportController::buildBrief, claves `agotados` y `por_agotarse`):
 * products.stock contra products.min_stock. No se llama a buildBrief porque
 * ese método arma el reporte entero —ventas, margen, meta, lotes— y devuelve
 * un CONTEO y una lista de nombres SIN rotación; acá hace falta justo lo que
 * no trae: el orden por lo que más se vende.
 *
 * Y ese orden es el aviso. Botica Lima tiene 1.100 productos en cero y 670
 * bajo el mínimo: mandar esa lista es lo mismo que no mandar nada. Lo que se
 * avisa es el corte útil —lo que tiene mínimo declarado, se vendió en los
 * últimos 30 días y hoy no está— porque es lo único que se traduce en una
 * orden de compra.
 */
class QuiebreStockAviso implements Aviso
{
    private const DIAS_ROTACION = 30;
    private const MAX_LINEAS = 5;

    /**
     * 72 horas de huella.
     *
     * El quiebre no se arregla en un día: el pedido llega a los dos o tres.
     * Repetir la misma lista mañana no aporta nada nuevo, así que la huella se
     * arma con los productos listados: si aparece uno distinto el mensaje sale
     * igual, y si nada cambió el recordatorio vuelve a los tres días.
     */
    private const HORAS_HUELLA = 72;

    public static function clave(): string { return 'quiebre_stock'; }
    public static function titulo(): string { return 'Quiebre de stock'; }
    public static function descripcion(): string
    {
        return 'Una vez al día, los productos con más rotación que se agotaron o están bajo el mínimo. '
            . 'Solo los que vendiste en los últimos ' . self::DIAS_ROTACION . ' días.';
    }
    public static function publico(): string { return 'dueno'; }
    public static function porDefecto(): bool { return true; }
    public static function frecuencia(): string { return 'diario'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];
            if (! Schema::hasTable('products') || ! Schema::hasColumn('products', 'company_id')) return [];
            if (! Schema::hasColumn('products', 'stock')) return [];

            $filas = self::enQuiebre($companyId, 60);

            if ($ejemplo) {
                return [[
                    'numero' => $destino,
                    'texto'  => $filas
                        ? self::texto(array_slice($filas, 0, self::MAX_LINEAS), count($filas))
                        : "📦 Quiebre de stock\n\nAhora mismo no hay productos con rotación agotados ni bajo el mínimo. "
                          . "Cuando los haya, acá te llega qué falta y cuánto vendiste de eso en los últimos "
                          . self::DIAS_ROTACION . " días.",
                ]];
            }

            if (! $filas) return [];

            // Un mensaje al día como máximo, aunque el comando corra cada
            // cinco minutos: la lista cambia con cada venta y sin este freno
            // un producto que entra y sale del mínimo dispararía un mensaje
            // por cambio de huella.
            if (self::avisadoHoy($companyId)) return [];

            $listados = array_slice($filas, 0, self::MAX_LINEAS);
            $ids = array_map(fn ($f) => (int) $f->id, $listados);
            sort($ids);

            return [[
                'numero' => $destino,
                'texto'  => self::texto($listados, count($filas)),
                'dedupe' => 'quiebre_stock:' . md5(implode(',', $ids)),
                'dedupe_horas' => self::HORAS_HUELLA,
            ]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** ¿Ya salió un mensaje de este aviso hoy? */
    private static function avisadoHoy(int $companyId): bool
    {
        if (! Schema::hasTable('whatsapp_queue')) return false;

        return DB::table('whatsapp_queue')
            ->where('company_id', $companyId)          // DB::table() no aplica el scope de Eloquent
            ->where('aviso', self::clave())
            ->where('created_at', '>=', now()->startOfDay())
            ->exists();
    }

    /**
     * Productos en quiebre ordenados por rotación.
     *
     * La rotación sale de sale_items × sales, NUNCA de sale_items.product_lot_id:
     * esa columna está vacía en casi todas las filas (9 de 36.676 en producción)
     * y cualquier cosa apoyada en ella devolvería una lista casi vacía.
     */
    private static function enQuiebre(int $companyId, int $limite): array
    {
        $q = self::consulta($companyId);

        if (self::hayRotacion()) {
            $q->selectRaw("p.id, COALESCE(NULLIF(p.name,''),'Producto') as nombre, COALESCE(p.stock,0) as stock, COALESCE(p.min_stock,0) as minimo, COALESCE(r.u,0) as rotacion")
                ->orderByRaw('COALESCE(r.u,0) desc')
                ->orderByRaw('COALESCE(p.stock,0) asc');
        } else {
            // Sin historial de ventas no hay forma de priorizar: se ordena por
            // lo más lejos del mínimo y se dice que no hay rotación.
            $q->selectRaw("p.id, COALESCE(NULLIF(p.name,''),'Producto') as nombre, COALESCE(p.stock,0) as stock, COALESCE(p.min_stock,0) as minimo, 0 as rotacion")
                ->orderByRaw('(COALESCE(p.stock,0) - COALESCE(p.min_stock,0)) asc');
        }

        return $q->limit($limite)->get()->all();
    }

    /**
     * Cuántos productos hay en quiebre ÚTIL, con este mismo criterio.
     *
     * Es pública para que el resumen del mediodía cuente lo mismo que avisa
     * este aviso. Contar aparte «productos con stock en cero» daría 1.097 en
     * Botica Lima —casi todo el catálogo descatalogado— y un pendiente de
     * 1.097 elementos no es un pendiente: es ruido que enseña a ignorar la
     * lista entera.
     */
    public static function contar(int $companyId): int
    {
        try {
            return self::consulta($companyId)->count();
        } catch (\Throwable $e) {
            return 0;
        }
    }

    private static function hayRotacion(): bool
    {
        return Schema::hasTable('sale_items') && Schema::hasTable('sales')
            && Schema::hasColumn('sales', 'company_id');
    }

    /**
     * La consulta base, SIN select ni orden: lo que define qué es un quiebre.
     *
     * Vive aparte porque la usan dos cosas —la lista del aviso y el conteo del
     * resumen del mediodía— y si cada una llevara su copia acabarían diciendo
     * números distintos del mismo hecho.
     *
     * @return \Illuminate\Database\Query\Builder
     */
    private static function consulta(int $companyId)
    {
        $hayRotacion = self::hayRotacion();
        // Criterio configurable de riesgo (umbral % del mínimo + filtro sin lote).
        $cfg = StockRiesgo::cfg($companyId);

        // El mínimo mayor que cero es el segundo filtro imprescindible: es la
        // declaración de que ese producto SE REPONE. Sin él entran las
        // partidas que están en cero por naturaleza —«SERVICIO DE IMPRESION»,
        // «RECARGA DE CELULAR», el delivery— que en Botica Lima son además las
        // de mayor rotación del mes y coparían las cinco líneas del aviso con
        // cosas que nadie va a comprar a una droguería.
        $q = DB::table('products as p')
            ->where('p.company_id', $companyId)
            // Un producto dado de baja no es un quiebre: nadie lo va a reponer.
            ->whereRaw(ProductoVigente::sql('p'))
            ->whereRaw(StockRiesgo::sqlBajo('p', $cfg))
            ->whereRaw(StockRiesgo::sqlLotes('p', $cfg));

        // Un servicio no se agota: no tiene anaquel que reponer.
        if (Schema::hasColumn('products', 'is_service')) {
            $q->whereRaw('COALESCE(p.is_service, false) = false');
        }

        if ($hayRotacion) {
            $qty = Schema::hasColumn('sale_items', 'qty') ? 'si.qty' : 'si.quantity';

            $sub = DB::table('sale_items as si')
                ->join('sales as s', 's.id', '=', 'si.sale_id')
                ->where('s.company_id', $companyId)   // DB::table() no aplica el scope: se filtra a mano
                ->where('s.created_at', '>=', now()->subDays(self::DIAS_ROTACION))
                ->whereNotNull('si.product_id')
                ->selectRaw("si.product_id, COALESCE(SUM({$qty}),0) as u")
                ->groupBy('si.product_id');

            if (Schema::hasColumn('sales', 'status')) {
                $sub->whereNotIn('s.status', ['anulada', 'anulado', 'cancelado', 'cancelada', 'void', 'cancelled']);
            }

            $q->joinSub($sub, 'r', fn ($j) => $j->on('r.product_id', '=', 'p.id'))
                ->whereRaw('COALESCE(r.u,0) > 0');
        }

        return $q;
    }

    private static function texto(array $filas, int $total): string
    {
        $l = ['📦 *Quiebre de stock*', ''];

        foreach ($filas as $f) {
            $estado = ((float) $f->stock) <= 0
                ? 'AGOTADO'
                : self::num($f->stock) . ' u (mín ' . self::num($f->minimo) . ')';
            $rot = ((float) $f->rotacion) > 0
                ? ' · vendiste ' . self::num($f->rotacion) . ' en ' . self::DIAS_ROTACION . ' d'
                : '';
            $l[] = '• ' . self::corto((string) $f->nombre) . ' — ' . $estado . $rot;
        }

        $resto = $total - count($filas);
        if ($resto > 0) $l[] = 'y ' . $resto . ' producto(s) más en la misma situación.';

        $l[] = '';
        $l[] = 'Arma el pedido en Compras → Reposición.';

        return implode("\n", $l);
    }

    private static function corto(string $s, int $max = 34): string
    {
        $s = trim(preg_replace('/\s+/', ' ', $s));
        return mb_strlen($s) > $max ? mb_substr($s, 0, $max - 1) . '…' : $s;
    }

    /** products.stock es numeric por la venta al peso: 12.000 se lee «12». */
    private static function num($v): string
    {
        $f = (float) $v;
        return fmod($f, 1.0) === 0.0 ? (string) (int) $f : rtrim(rtrim(number_format($f, 3, '.', ''), '0'), '.');
    }
}
