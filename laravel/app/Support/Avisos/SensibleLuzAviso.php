<?php
namespace App\Support\Avisos;

use App\Support\ProductoVigente;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Recordatorio de conservación: fotosensibles en anaquel.
 *
 * No es una alerta, es un recordatorio. Nada «pasó»: hay productos que se
 * degradan con la luz y siguen en la vitrina pegada a la ventana. El daño no
 * se ve —el blíster queda igual— y por eso hace falta que alguien lo recuerde
 * y camine hasta el anaquel.
 *
 * Viene APAGADO por defecto: en un local sin vitrina al sol es puro ruido, y
 * un aviso que no aplica enseña a ignorar todos los demás. Lo enciende quien
 * sabe que su local lo necesita.
 */
class SensibleLuzAviso implements Aviso
{
    private const MAX_LINEAS = 5;

    /**
     * Una semana de huella (168 h).
     *
     * La lista de fotosensibles con stock es CASI LA MISMA todos los días: es
     * el catálogo, no un hecho. Avisarla a diario sería repetir el mismo texto
     * siete veces por semana. La huella es la semana calendario: se manda una
     * vez y hasta la siguiente no vuelve, aunque el aviso se evalúe a diario.
     */
    private const HORAS_HUELLA = 168;

    public static function clave(): string { return 'sensible_luz'; }
    public static function titulo(): string { return 'Productos sensibles a la luz'; }
    public static function descripcion(): string
    {
        return 'Recordatorio semanal de los productos marcados «no exponer a la luz» que tienes en stock, '
            . 'para revisar dónde están guardados.';
    }
    public static function publico(): string { return 'dueno'; }
    public static function porDefecto(): bool { return false; }
    public static function frecuencia(): string { return 'diario'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];
            if (! Schema::hasTable('products') || ! Schema::hasColumn('products', 'company_id')) return [];

            // `light_sensitive` la agregó la migración 2026_08_26_000500 y hay
            // instancias que todavía no la corrieron (la local de Botica Lima,
            // sin ir más lejos). Sin la columna no se inventa el dato: no hay
            // aviso.
            if (! Schema::hasColumn('products', 'light_sensitive')) {
                return $ejemplo ? [[
                    'numero' => $destino,
                    'texto'  => "🔆 Sensibles a la luz\n\nTu catálogo todavía no tiene la marca «no exponer a la luz». "
                        . "Márcala en el producto (Catálogo → Conservación) y este aviso empieza a salir.",
                ]] : [];
            }

            $filas = self::fotosensiblesConStock($companyId, 60);

            if ($ejemplo) {
                return [[
                    'numero' => $destino,
                    'texto'  => $filas
                        ? self::texto(array_slice($filas, 0, self::MAX_LINEAS), count($filas))
                        : "🔆 Sensibles a la luz\n\nNo tienes productos marcados como sensibles a la luz con stock. "
                          . "Márcalos en Catálogo → Conservación y acá te llega el recordatorio semanal.",
                ]];
            }

            if (! $filas) return [];

            return [[
                'numero' => $destino,
                'texto'  => self::texto(array_slice($filas, 0, self::MAX_LINEAS), count($filas)),
                // La huella es la semana ISO, no la lista: el recordatorio es
                // el mismo aunque entre o salga un producto.
                'dedupe' => 'sensible_luz:' . now()->format('o-\WW'),
                'dedupe_horas' => self::HORAS_HUELLA,
            ]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    private static function fotosensiblesConStock(int $companyId, int $limite): array
    {
        $q = DB::table('products as p')
            ->where('p.company_id', $companyId)   // DB::table() no aplica el scope de Eloquent
            // Un producto dado de baja ya no está en el anaquel que se cuida.
            ->whereRaw(ProductoVigente::sql('p'))
            ->where('p.light_sensitive', true)
            ->selectRaw(
                "p.id, COALESCE(NULLIF(p.name,''),'Producto') as nombre, "
                . (Schema::hasColumn('products', 'stock') ? 'COALESCE(p.stock,0)' : '0') . ' as stock, '
                . (Schema::hasColumn('products', 'location') ? "COALESCE(NULLIF(p.location,''),'')" : "''") . ' as lugar'
            );

        // Solo lo que está en el anaquel: un producto en cero no se conserva mal.
        if (Schema::hasColumn('products', 'stock')) {
            $q->whereRaw('COALESCE(p.stock,0) > 0')->orderByRaw('COALESCE(p.stock,0) desc');
        } else {
            $q->orderBy('p.name');
        }

        return $q->limit($limite)->get()->all();
    }

    private static function texto(array $filas, int $total): string
    {
        $l = ['🔆 *Sensibles a la luz*', '', 'Revisa dónde están guardados estos:'];

        foreach ($filas as $f) {
            $lugar = trim((string) $f->lugar) !== '' ? ' · ' . self::corto((string) $f->lugar, 16) : '';
            $l[] = '• ' . self::corto((string) $f->nombre) . ' — ' . self::num($f->stock) . ' u' . $lugar;
        }

        $resto = $total - count($filas);
        if ($resto > 0) $l[] = 'y ' . $resto . ' producto(s) más marcados así.';

        $l[] = '';
        $l[] = 'Van en su caja original y lejos de la ventana o del foco directo.';

        return implode("\n", $l);
    }

    private static function corto(string $s, int $max = 34): string
    {
        $s = trim(preg_replace('/\s+/', ' ', $s));
        return mb_strlen($s) > $max ? mb_substr($s, 0, $max - 1) . '…' : $s;
    }

    private static function num($v): string
    {
        $f = (float) $v;
        return fmod($f, 1.0) === 0.0 ? (string) (int) $f : rtrim(rtrim(number_format($f, 3, '.', ''), '0'), '.');
    }
}
