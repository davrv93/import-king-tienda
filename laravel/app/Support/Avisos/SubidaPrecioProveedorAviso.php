<?php
namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Subida de precio del proveedor — llegó mercadería más cara que la anterior.
 *
 * QUÉ SE MIRA: purchase_cost_alerts, la bitácora de la función 127. Ahí queda
 * una fila cada vez que, al recibir, el costo nuevo superó al del último lote Y
 * el margen resultante cayó por debajo del mínimo configurado. Ese doble
 * requisito es de InventoryAdvancedController y se respeta tal cual: una subida
 * del 2 % que el margen aguanta no es noticia, y avisarla enseñaría a ignorar
 * el aviso. `resolved` se apaga solo cuando el precio deja de estar por debajo
 * del mínimo, así que un aviso vivo es plata que se sigue perdiendo en cada
 * venta.
 *
 * EL COSTO ANTERIOR ES EL DEL LOTE, nunca products.cost. En buena parte del
 * catálogo products.cost está por CAJA y el lote por unidad de venta —hasta 34
 * veces de diferencia—, así que compararlos daría rojos falsos todos los días.
 * La tabla ya guarda previous_cost tomado de product_lots.cost (y previous_lot
 * para poder auditarlo), y aquí solo se lee: no se recalcula ningún costo.
 *
 * VENTANA DE 36 HORAS con un aviso agrupado al día. Son más de 24 a propósito:
 * si un día el comando no corre, una subida de costo no puede perderse en
 * silencio. El precio de esa holgura es que un aviso pueda repetirse una vez, y
 * para lo que está en juego —vender por debajo del costo hasta que alguien lo
 * note— repetir es mucho más barato que callar.
 */
class SubidaPrecioProveedorAviso implements Aviso
{
    private const VENTANA_HORAS = 36;

    /** Cuántos productos se detallan antes de resumir el resto. */
    private const MAX_DETALLE = 6;

    public static function clave(): string { return 'subida_precio'; }

    public static function titulo(): string { return 'Subida de precio del proveedor'; }

    public static function descripcion(): string
    {
        return 'Te avisa cuando llega mercadería más cara que la compra anterior y el margen queda por debajo de tu mínimo, con el precio que tendrías que cobrar.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return true; }

    public static function frecuencia(): string { return 'diario'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            // Sin la tabla no hay aviso posible. En modo real se calla; en la
            // prueba se dice por qué, que es justo lo que el botón «Probar»
            // tiene que servir para descubrir.
            if (! Schema::hasTable('purchase_cost_alerts')) {
                if (! $ejemplo) return [];
                return [[
                    'numero'       => $destino,
                    'texto'        => '📈 Prueba del aviso de subida de precios. Tu instancia todavía no tiene el registro de avisos de costo (falta una actualización del sistema), así que este aviso NO se enviaría. Coméntalo con soporte y luego vuelve a probar.',
                    'dedupe'       => null,
                    'dedupe_horas' => 0,
                ]];
            }

            $filas = self::abiertas($companyId, $ejemplo);

            if ($filas->isEmpty()) {
                if (! $ejemplo) return [];
                return [[
                    'numero'       => $destino,
                    'texto'        => '📈 Prueba del aviso de subida de precios. No tienes ningún aviso de costo abierto: nada de lo que recibiste últimamente llegó tan caro como para dejar el margen bajo tu mínimo. Cuando pase, este mensaje te llega con el producto, el costo nuevo y el precio que deberías cobrar.',
                    'dedupe'       => null,
                    'dedupe_horas' => 0,
                ]];
            }

            $texto = self::texto($filas);
            if ($ejemplo) {
                $texto .= "\n\n(Mensaje de prueba con tus avisos de costo reales.)";
            }

            return [[
                'numero'       => $destino,
                'texto'        => $texto,
                'dedupe'       => $ejemplo ? null : 'subida_precio:' . now()->toDateString(),
                'dedupe_horas' => $ejemplo ? 0 : 20,
            ]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * Avisos de costo vivos. En modo ejemplo se levanta la ventana de tiempo:
     * probar el aviso no puede depender de que la última compra cara haya sido
     * ayer, y el aviso más viejo que sigue sin resolverse es un dato real.
     *
     * @return \Illuminate\Support\Collection
     */
    private static function abiertas(int $companyId, bool $ejemplo)
    {
        $q = DB::table('purchase_cost_alerts as a')
            // DB::table no aplica el scope del tenant: el company_id va a mano.
            ->where('a.company_id', $companyId)
            ->where('a.resolved', false);

        if (! $ejemplo) {
            $q->where('a.created_at', '>=', now()->subHours(self::VENTANA_HORAS));
        }

        if (Schema::hasTable('products')) {
            // Solo presta el NOMBRE a una alerta de costo que ya ocurrió: no se
            // filtra por ProductoVigente porque la fila que se cuenta/avisa es
            // la de purchase_cost_alerts, no el producto.
            $q->leftJoin('products as p', 'p.id', '=', 'a.product_id')
              ->addSelect('p.name as product_name');
        }

        return $q->addSelect('a.*')
            ->orderByRaw('coalesce(a.exposure, 0) asc')  // lo que más plata cuesta, primero
            ->orderByDesc('a.id')
            ->limit(self::MAX_DETALLE + 20)
            ->get();
    }

    private static function texto($filas): string
    {
        $n = $filas->count();
        $enJuego = 0.0;
        foreach ($filas as $f) {
            // Solo la exposición NEGATIVA suma: es la que representa plata que
            // se pierde. Sumar las positivas taparía la pérdida con ganancias
            // de otros productos y daría un número tranquilizador y falso.
            $e = (float) ($f->exposure ?? 0);
            if ($e < 0) $enJuego += $e;
        }

        $l = [];
        $l[] = '📈 ' . ($n === 1
            ? '1 producto llegó más caro y su margen quedó bajo tu mínimo.'
            : $n . ' productos llegaron más caros y su margen quedó bajo tu mínimo.');
        if ($enJuego < 0) {
            $l[] = 'Si vendes ese stock a los precios de hoy, pierdes ' . self::soles(abs($enJuego)) . '.';
        }
        $l[] = '';

        foreach ($filas->take(self::MAX_DETALLE) as $f) {
            $l[] = '· ' . self::linea($f);
        }
        $resto = $n - self::MAX_DETALLE;
        if ($resto > 0) {
            $l[] = '· y ' . $resto . ' producto' . ($resto === 1 ? '' : 's') . ' más.';
        }

        $l[] = '';
        $l[] = 'Los resuelves en Compras → Avisos de costo.';
        return implode("\n", $l);
    }

    private static function linea($f): string
    {
        $nombre = trim((string) ($f->product_name ?? '')) ?: ('Producto #' . (int) $f->product_id);
        $prev   = $f->previous_cost === null ? null : (float) $f->previous_cost;
        $nuevo  = (float) $f->new_cost;

        $t = $nombre . ': costo ';
        if ($prev !== null && $prev > 0) {
            $t .= self::soles($prev) . ' → ' . self::soles($nuevo)
                . ' (+' . number_format((($nuevo - $prev) / $prev) * 100, 1, '.', ',') . '%)';
        } else {
            // Sin lote anterior no hay con qué comparar. Se dice, en vez de
            // inventar un costo de referencia.
            $t .= self::soles($nuevo) . ' (sin compra anterior con la que comparar)';
        }

        if ($f->new_margin_pct !== null) {
            $m = (float) $f->new_margin_pct;
            $t .= '. Margen ' . number_format($m, 1, '.', ',') . '%';
            if ($f->min_margin_pct !== null) {
                $t .= ' (tu mínimo: ' . number_format((float) $f->min_margin_pct, 1, '.', ',') . '%)';
            }
            if ($m < 0) $t .= ' — LO VENDES POR DEBAJO DEL COSTO';
        }

        if ($f->suggested_price !== null && (float) $f->suggested_price > 0) {
            $t .= '. Para mantener lo que ganabas antes: ' . self::soles((float) $f->suggested_price);
        }

        $etiquetaDecision = self::decision((string) ($f->decision ?? 'pending'));
        if ($etiquetaDecision !== '') $t .= '. ' . $etiquetaDecision;

        return $t;
    }

    /** Qué se decidió al recibirlo. Cambia lo que hay que hacer, así que se dice. */
    private static function decision(string $d): string
    {
        $mapa = [
            'accepted'     => 'Decidiste aceptarlo y seguir con el mismo precio',
            'review'       => 'Lo dejaste marcado para revisar',
            'price_raised' => 'Ya subiste el precio, pero el margen sigue bajo el mínimo',
        ];
        return $mapa[$d] ?? '';
    }

    private static function soles(float $v): string
    {
        return 'S/ ' . number_format($v, 2, '.', ',');
    }
}
