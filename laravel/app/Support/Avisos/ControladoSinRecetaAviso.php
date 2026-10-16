<?php
namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Ventas de productos con receta obligatoria, sin receta registrada.
 *
 * Esto es lo que sanciona una inspección de DIREMID/DIGEMID, y el dueño no se
 * entera hasta que llega el acta. El sistema ya guarda la receta en
 * sales.rx_data cuando el cajero la carga; el aviso mira lo contrario: qué se
 * vendió ayer sin ella.
 *
 * QUÉ COLUMNA. No existe `requires_prescription`: en products las columnas
 * reales son `prescription_required` (exige receta) y `controlled` (fiscalizado
 * / estupefaciente). Se miran las DOS porque son cosas distintas y el riesgo es
 * el mismo — se avisa de la que exista en el esquema de cada instancia.
 *
 * QUÉ CUENTA COMO RECETA. Misma regla que PosMicroController@rxSales: rx_data
 * puede traer json_encode(null) o un objeto sin datos cuando el cajero solo
 * marcó «visto». Eso NO es una receta registrada, y contarlo como tal dejaría
 * el aviso siempre en cero — que es justo el fallo que hace inútil un control.
 *
 * VIENE APAGADO. Es un aviso que señala al personal, y encenderlo sin que el
 * dueño lo decida es meterse en su relación con su cajero.
 */
class ControladoSinRecetaAviso implements Aviso
{
    /** Espejo de PosMicroController::RX_DETAIL_KEYS: si divergen, el conteo miente. */
    private const RX_DETAIL_KEYS = ['num', 'doctor', 'cmp', 'validity', 'patientName', 'patient_name', 'patientDoc', 'rxFile', 'notes', 'file'];

    /** Espejo de PosMicroController::VOID_STATUSES: una venta anulada no infringe nada. */
    private const VOID_STATUSES = ['cancelado', 'cancelada', 'anulado', 'anulada', 'void', 'cancelled'];

    /** Cuántas ventas se nombran en el mensaje antes de resumir. */
    private const MAX_DETALLE = 5;

    /** Días hacia atrás que mira el ejemplo cuando ayer no hubo nada. */
    private const DIAS_EJEMPLO = 60;

    public static function clave(): string { return 'controlado_sin_receta'; }

    public static function titulo(): string { return 'Venta con receta obligatoria sin receta'; }

    public static function descripcion(): string
    {
        return 'Cada mañana revisa las ventas del día anterior y te avisa si se vendió algún producto que exige receta sin haberla registrado en el sistema.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return false; }

    public static function frecuencia(): string { return 'diario'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            if (! Schema::hasTable('sales') || ! Schema::hasTable('sale_items') || ! Schema::hasTable('products')) return [];
            if (! self::columnasReceta()) {
                return $ejemplo
                    ? [self::aviso($destino, 'Este sistema no tiene marcadas las columnas de receta obligatoria en el catálogo, así que no hay nada que revisar.')]
                    : [];
            }

            $ayer = Carbon::yesterday();

            if ($ejemplo) {
                // Se amplía la ventana solo en el ejemplo: si ayer no hubo
                // ninguna, mostrar un caso real de la semana pasada prueba lo
                // mismo. Lo que no se hace es inventar una venta.
                $casos = self::casos($companyId, $ayer->copy()->startOfDay(), $ayer->copy()->endOfDay());
                $periodo = 'ayer ' . $ayer->format('d/m');
                if (! $casos) {
                    $desde = Carbon::today()->subDays(self::DIAS_EJEMPLO)->startOfDay();
                    $casos = self::casos($companyId, $desde, Carbon::now());
                    $periodo = 'en los últimos ' . self::DIAS_EJEMPLO . ' días';
                }
                if (! $casos) {
                    return [self::aviso(
                        $destino,
                        'No encontramos ninguna venta de producto con receta obligatoria sin receta registrada en los últimos ' . self::DIAS_EJEMPLO . ' días. '
                        . 'Puede ser que todo esté en orden o que tu catálogo aún no tenga productos marcados como «requiere receta»: revísalo en Catálogo antes de confiar en este aviso.'
                    )];
                }
                return [[
                    'numero'       => $destino,
                    'texto'        => '[PRUEBA] ' . self::texto($casos, $periodo),
                    'dedupe'       => null,   // el botón «Probar» debe funcionar siempre
                    'dedupe_horas' => 0,
                ]];
            }

            $casos = self::casos($companyId, $ayer->copy()->startOfDay(), $ayer->copy()->endOfDay());
            if (! $casos) return [];   // el día limpio no se avisa: solo sube el ruido

            return [[
                'numero'       => $destino,
                'texto'        => self::texto($casos, 'ayer ' . $ayer->format('d/m')),
                'dedupe'       => 'controlado_sin_receta:' . $ayer->toDateString(),
                'dedupe_horas' => 48,
            ]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** Qué columnas de «exige receta» existen de verdad en esta instancia. */
    private static function columnasReceta(): array
    {
        $cols = [];
        foreach (['prescription_required', 'controlled'] as $c) {
            if (Schema::hasColumn('products', $c)) $cols[] = $c;
        }
        return $cols;
    }

    /**
     * Ventas del periodo con algún producto de receta obligatoria y sin receta.
     *
     * Va en dos pasos a propósito: SQL trae las candidatas (barato, indexado) y
     * PHP decide si el rx_data tiene datos de verdad. Esa decisión no se puede
     * escribir en SQL sin repetir la lista de claves dentro de un LIKE, y una
     * copia más de esa lista es una copia más que se desincroniza.
     */
    private static function casos(int $companyId, Carbon $desde, Carbon $hasta): array
    {
        $q = DB::table('sales as s')
            ->join('sale_items as si', 'si.sale_id', '=', 's.id')
            ->join('products as p', 'p.id', '=', 'si.product_id')
            ->where('s.company_id', $companyId)          // DB::table no aplica el scope del tenant
            ->whereBetween('s.created_at', [$desde, $hasta])
            ->where(function ($w) {
                foreach (self::columnasReceta() as $c) $w->orWhere('p.' . $c, true);
            });

        // El producto también se acota: un id de producto de otra botica en
        // sale_items (fila legada) no puede arrastrar su nombre hasta aquí.
        if (Schema::hasColumn('products', 'company_id')) {
            $q->where('p.company_id', $companyId);
        }
        if (Schema::hasColumn('sales', 'status')) {
            $q->whereNotIn('s.status', self::VOID_STATUSES);
        }

        $sel = ['s.id as sale_id', 's.number as number', 's.created_at as created_at', 'p.name as producto'];
        $sel[] = Schema::hasColumn('sales', 'rx_data') ? 's.rx_data as rx_data' : DB::raw('NULL as rx_data');

        $filas = $q->orderBy('s.id')->limit(500)->get($sel);

        $ventas = [];
        foreach ($filas as $f) {
            if (self::tieneReceta($f->rx_data ?? null)) continue;
            $id = (int) $f->sale_id;
            if (! isset($ventas[$id])) {
                $ventas[$id] = [
                    'number'    => trim((string) ($f->number ?? '')),
                    'fecha'     => $f->created_at,
                    'productos' => [],
                ];
            }
            $nombre = trim((string) ($f->producto ?? ''));
            if ($nombre !== '') $ventas[$id]['productos'][$nombre] = true;
        }
        return array_values($ventas);
    }

    /** ¿El rx_data trae datos reales de receta, o solo el «visto» del cajero? */
    private static function tieneReceta($raw): bool
    {
        $raw = trim((string) ($raw ?? ''));
        if ($raw === '' || in_array($raw, ['null', '{}', '[]'], true)) return false;
        $rx = json_decode($raw, true);
        if (! is_array($rx)) return false;
        foreach (self::RX_DETAIL_KEYS as $k) {
            if (! empty($rx[$k])) return true;
        }
        return false;
    }

    private static function texto(array $casos, string $periodo): string
    {
        $n = count($casos);
        $t = '💊 ' . $n . ' venta' . ($n === 1 ? '' : 's') . ' ' . $periodo
           . ' con producto de receta obligatoria y SIN receta registrada.';

        foreach (array_slice($casos, 0, self::MAX_DETALLE) as $c) {
            $prods = array_keys($c['productos']);
            $t .= "\n· " . ($c['number'] !== '' ? $c['number'] : 'Venta sin número');
            if ($prods) {
                $t .= ' — ' . mb_substr(implode(', ', array_slice($prods, 0, 3)), 0, 110)
                    . (count($prods) > 3 ? ' (+' . (count($prods) - 3) . ')' : '');
            }
        }
        if ($n > self::MAX_DETALLE) {
            $t .= "\n· y " . ($n - self::MAX_DETALLE) . ' venta' . (($n - self::MAX_DETALLE) === 1 ? '' : 's') . ' más.';
        }

        $t .= "\nRegulariza la receta en el sistema o corrige con tu personal: esto es lo primero que revisa una inspección.";
        return $t;
    }

    private static function aviso(string $destino, string $texto): array
    {
        return [
            'numero'       => $destino,
            'texto'        => 'Prueba de aviso — Receta obligatoria. ' . $texto,
            'dedupe'       => null,
            'dedupe_horas' => 0,
        ];
    }
}
