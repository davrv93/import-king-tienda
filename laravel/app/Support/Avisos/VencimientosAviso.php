<?php
namespace App\Support\Avisos;

use App\Support\ProductoVigente;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Lotes que vencen pronto.
 *
 * El dinero de una botica está en el anaquel, y un lote vencido no se
 * devuelve: se bota. Avisar con dos meses de anticipación es lo que da margen
 * para negociar el canje con el proveedor, rematarlo o moverlo a otro local.
 * Avisar el día que vence no sirve de nada.
 */
class VencimientosAviso implements Aviso
{
    /** 60 días: es el plazo que suelen pedir las droguerías para aceptar canje. */
    private const DIAS = 60;

    /** Cuántos lotes se detallan antes de resumir el resto. */
    private const MAX_LINEAS = 5;

    /**
     * Ventana de la huella anti-repetición, en horas (14 días).
     *
     * Es LARGA a propósito. Un lote por vencer sigue por vencer mañana y
     * pasado: si se avisara todos los días, en una semana el dueño silencia el
     * chat y con él se pierden los avisos que sí importan (pánico, fraude).
     * Dos semanas es el punto donde el recordatorio vuelve a ser útil —todavía
     * queda casi mes y medio para actuar— sin ser ruido.
     */
    private const HORAS_HUELLA = 14 * 24;

    public static function clave(): string { return 'vencimientos'; }
    public static function titulo(): string { return 'Lotes por vencer'; }
    public static function descripcion(): string
    {
        return 'Una vez al día, los lotes que vencen en los próximos ' . self::DIAS
            . ' días con stock en el anaquel. Un mismo lote no se repite antes de dos semanas.';
    }
    public static function publico(): string { return 'dueno'; }
    public static function porDefecto(): bool { return true; }
    public static function frecuencia(): string { return 'diario'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];
            if (! Schema::hasTable('product_lots') || ! Schema::hasTable('products')) return [];

            // Sin company_id en products no hay forma de separar empresas, y
            // DB::table() no aplica el scope de Eloquent: antes que filtrar mal
            // y mandarle a una botica los lotes de otra, no se manda nada.
            if (! Schema::hasColumn('products', 'company_id')) return [];

            $lotes    = self::lotesEnRiesgo($companyId, 60);
            $vencidos = self::vencidosConStock($companyId);

            if ($ejemplo) {
                return [[
                    'numero' => $destino,
                    'texto'  => $lotes
                        ? self::texto(array_slice($lotes, 0, self::MAX_LINEAS), count($lotes), $vencidos)
                        : "🗓️ Lotes por vencer\n\nHoy no tienes lotes que venzan en los próximos "
                          . self::DIAS . " días. Cuando los haya te llega acá el producto, el lote, "
                          . "la fecha y las unidades en riesgo.",
                ]];
            }

            if (! $lotes) return [];

            // Un mensaje al día como máximo. El freno vive acá y no en el
            // comando a propósito: «diario» es una propiedad del aviso, y si
            // dependiera de cada cuánto lo llamen, cambiar el cron a cada
            // cinco minutos convertiría este aviso en spam sin que nadie lo
            // note. Los lotes que no entran hoy salen mañana.
            if (self::avisadoHoy($companyId)) return [];

            // Control de repetición POR LOTE. La huella no es una sola cadena
            // opaca: lleva un token «.l{id}.» por cada lote incluido, así que
            // se puede leer al revés —mirar las huellas vivas de la cola y
            // saber qué lotes ya se avisaron— sin necesidad de una tabla
            // aparte. Un lote nuevo cambia la huella y el mensaje sale; un
            // lote ya avisado se cae de la lista hasta que su token venza.
            $yaAvisados = self::huellasVivas($companyId);
            $nuevos = array_values(array_filter(
                $lotes,
                fn ($l) => strpos($yaAvisados, '.l' . (int) $l->id . '.') === false
            ));
            if (! $nuevos) return [];

            $listados = array_slice($nuevos, 0, self::MAX_LINEAS);
            $huella   = 'vencimientos:.' . implode('', array_map(fn ($l) => 'l' . (int) $l->id . '.', $listados));

            return [[
                'numero' => $destino,
                'texto'  => self::texto($listados, count($lotes), $vencidos),
                'dedupe' => mb_substr($huella, 0, 190),
                'dedupe_horas' => self::HORAS_HUELLA,
            ]];
        } catch (\Throwable $e) {
            // Un aviso roto no puede impedir que salgan los demás.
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

    /** Huellas todavía vigentes de este aviso, concatenadas para buscar tokens. */
    private static function huellasVivas(int $companyId): string
    {
        if (! Schema::hasTable('whatsapp_queue')) return '';

        return (string) DB::table('whatsapp_queue')
            ->where('company_id', $companyId)
            ->where('aviso', self::clave())
            ->whereNotNull('dedupe')
            ->where(function ($q) {
                $q->whereNull('dedupe_hasta')->orWhere('dedupe_hasta', '>', now());
            })
            ->pluck('dedupe')
            ->implode('');
    }

    /**
     * Lotes con stock que vencen dentro de la ventana, los más urgentes primero.
     *
     * Las columnas se resuelven en caliente porque product_lots creció por dos
     * caminos distintos (lot/expiry/stock en las instancias viejas,
     * lot_number/expiry_date/qty_available en las nuevas) y ambas conviven en
     * producción.
     */
    private static function lotesEnRiesgo(int $companyId, int $limite): array
    {
        $expiry = self::exprFecha();
        if (! $expiry) return [];

        $q = DB::table('product_lots as pl')
            ->join('products as p', 'p.id', '=', 'pl.product_id')
            ->where('p.company_id', $companyId)
            // Producto dado de baja: su lote ya no es una pérdida que gestionar.
            ->whereRaw(ProductoVigente::sql('p'))
            ->whereRaw("{$expiry} is not null")
            ->whereRaw("{$expiry} >= ? and {$expiry} <= ?", [
                now()->toDateString(),
                now()->addDays(self::DIAS)->toDateString(),
            ])
            ->whereRaw(self::exprStock() . ' > 0')
            ->selectRaw(
                'pl.id, ' . self::exprNombre() . ' as producto, ' . self::exprLote() . ' as lote, '
                . "{$expiry} as vence, " . self::exprStock() . ' as unidades'
            )
            ->orderByRaw("{$expiry} asc")
            ->orderByRaw(self::exprStock() . ' desc')
            ->limit($limite);

        // Un lote rechazado en control de calidad ya está fuera de venta: su
        // vencimiento no es una pérdida nueva que anunciar.
        if (Schema::hasColumn('product_lots', 'quality_status')) {
            $q->where(function ($w) {
                $w->whereNull('pl.quality_status')->orWhere('pl.quality_status', '<>', 'rechazado');
            });
        }

        return $q->get()->all();
    }

    /** Cuántos lotes YA vencidos siguen con stock: se avisa como una sola línea. */
    private static function vencidosConStock(int $companyId): int
    {
        $expiry = self::exprFecha();
        if (! $expiry) return 0;

        return (int) DB::table('product_lots as pl')
            ->join('products as p', 'p.id', '=', 'pl.product_id')
            ->where('p.company_id', $companyId)
            ->whereRaw(ProductoVigente::sql('p'))
            ->whereRaw("{$expiry} is not null")
            ->whereRaw("{$expiry} < ?", [now()->toDateString()])
            ->whereRaw(self::exprStock() . ' > 0')
            ->count();
    }

    private static function texto(array $lotes, int $total, int $vencidos): string
    {
        $l = ['🗓️ *Lotes por vencer*', ''];

        foreach ($lotes as $x) {
            $dias  = (int) now()->startOfDay()->diffInDays(\Carbon\Carbon::parse($x->vence)->startOfDay(), false);
            $lote  = trim((string) $x->lote) !== '' ? ' · lote ' . $x->lote : '';
            $l[] = '• ' . self::corto((string) $x->producto) . $lote
                . ' · vence ' . \Carbon\Carbon::parse($x->vence)->format('d/m/y')
                . ' (' . $dias . ' d) · ' . self::num($x->unidades) . ' u';
        }

        $resto = $total - count($lotes);
        if ($resto > 0) $l[] = 'y ' . $resto . ' lote(s) más vencen en los próximos ' . self::DIAS . ' días.';

        if ($vencidos > 0) {
            $l[] = '';
            $l[] = '⚠️ Además hay ' . $vencidos . ' lote(s) YA vencidos con stock. Sácalos del anaquel.';
        }

        $l[] = '';
        $l[] = 'Míralos en Reportes → Productos por caducar.';

        return implode("\n", $l);
    }

    // ── Expresiones SQL tolerantes al esquema ────────────────────────────────

    private static function exprFecha(): ?string
    {
        $p = [];
        if (Schema::hasColumn('product_lots', 'expiry_date')) $p[] = 'pl.expiry_date';
        if (Schema::hasColumn('product_lots', 'expiry'))      $p[] = 'pl.expiry';
        if (! $p) return null;
        return count($p) === 1 ? $p[0] : 'COALESCE(' . implode(', ', $p) . ')';
    }

    private static function exprStock(): string
    {
        $p = [];
        foreach (['qty_available', 'stock', 'qty'] as $c) {
            if (Schema::hasColumn('product_lots', $c)) $p[] = 'pl.' . $c;
        }
        return $p ? 'COALESCE(' . implode(', ', $p) . ', 0)' : '0';
    }

    private static function exprLote(): string
    {
        $p = [];
        foreach (['lot_number', 'lot', 'batch_code'] as $c) {
            if (Schema::hasColumn('product_lots', $c)) $p[] = "NULLIF(pl.{$c},'')";
        }
        return $p ? 'COALESCE(' . implode(', ', $p) . ", '')" : "''";
    }

    private static function exprNombre(): string
    {
        return "COALESCE(NULLIF(p.name,''), 'Producto')";
    }

    /** El celular corta las líneas largas: un nombre de 90 caracteres estorba. */
    private static function corto(string $s, int $max = 34): string
    {
        $s = trim(preg_replace('/\s+/', ' ', $s));
        return mb_strlen($s) > $max ? mb_substr($s, 0, $max - 1) . '…' : $s;
    }

    /** El stock es numeric(12,3) por la venta al peso: 30.000 se lee «30». */
    private static function num($v): string
    {
        $f = (float) $v;
        return fmod($f, 1.0) === 0.0 ? (string) (int) $f : rtrim(rtrim(number_format($f, 3, '.', ''), '0'), '.');
    }
}
