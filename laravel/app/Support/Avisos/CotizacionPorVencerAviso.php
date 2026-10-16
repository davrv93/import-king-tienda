<?php
namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Cotizaciones por vencer — plata ya trabajada que está por caducar.
 *
 * Una cotización vencida no es una venta perdida todavía: es una llamada que
 * nadie hizo. El trabajo de armarla ya está hecho y el cliente ya mostró
 * interés; lo único que falta es acordarse antes de la fecha.
 *
 * ANTICIPACIÓN DE 2 DÍAS. QuoteController crea las cotizaciones con 7 días de
 * validez de fábrica (validity_days), así que avisar con dos días de margen
 * deja tiempo de llamar sin avisar de algo que recién se emitió. Con una
 * ventana más ancha el aviso saldría casi el mismo día de la emisión y sería
 * ruido; con menos, llegaría cuando ya no se puede hacer nada.
 *
 * SE INCLUYEN LOS VOUCHERS PENDIENTES. `quotes.voucher_at` marca que el cliente
 * subió su comprobante de pago por la página pública y todavía nadie lo revisó
 * —es lo que alimenta GET /quotes/voucher-alerts—. Esas son las urgentes de
 * verdad: el cliente ya pagó. Van aparte y arriba, sin importar la fecha de
 * vencimiento, porque no es lo mismo «se te vence una cotización» que «alguien
 * te pagó y no lo has atendido».
 *
 * VIENE APAGADO: no toda botica cotiza. Donde no se usa el módulo, este aviso
 * no diría nada nunca y solo ocuparía sitio en la pantalla de configuración.
 */
class CotizacionPorVencerAviso implements Aviso
{
    /** Días de anticipación. Ver la nota de arriba sobre los 7 días de validez. */
    private const DIAS_AVISO = 2;

    private const MAX_DETALLE = 6;

    public static function clave(): string { return 'cotizacion_por_vencer'; }

    public static function titulo(): string { return 'Cotizaciones por vencer'; }

    public static function descripcion(): string
    {
        return 'Cada mañana, las cotizaciones que caducan en los próximos días y las que ya tienen un voucher de pago esperando que alguien lo revise.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return false; }

    public static function frecuencia(): string { return 'diario'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            if (! Schema::hasTable('quotes')) {
                if (! $ejemplo) return [];
                return [[
                    'numero'       => $destino,
                    'texto'        => '📄 Prueba del aviso de cotizaciones. Tu instancia todavía no tiene el módulo de cotizaciones (falta una actualización del sistema), así que este aviso NO se enviaría. Coméntalo con soporte y luego vuelve a probar.',
                    'dedupe'       => null,
                    'dedupe_horas' => 0,
                ]];
            }

            $vouchers  = self::vouchersPendientes($companyId);
            $porVencer = self::porVencer($companyId, $ejemplo);

            // Una cotización con voucher pendiente ya salió arriba, y con más
            // urgencia. Repetirla abajo haría contar dos veces el mismo monto y
            // el total del mensaje no cuadraría con la realidad.
            $yaListadas = $vouchers->pluck('id')->all();
            $porVencer  = $porVencer->reject(fn ($q) => in_array($q->id, $yaListadas, false))->values();

            if ($porVencer->isEmpty() && $vouchers->isEmpty()) {
                if (! $ejemplo) return [];
                return [[
                    'numero'       => $destino,
                    'texto'        => '📄 Prueba del aviso de cotizaciones. Ahora mismo no tienes cotizaciones vigentes por caducar ni vouchers de pago sin revisar, así que no hay cifras que mostrarte. Cuando las haya, este mensaje te llega con el cliente, el monto y los días que faltan.',
                    'dedupe'       => null,
                    'dedupe_horas' => 0,
                ]];
            }

            $texto = self::texto($porVencer, $vouchers);
            if ($ejemplo) {
                $texto .= "\n\n(Mensaje de prueba con tus cotizaciones reales.)";
            }

            return [[
                'numero'       => $destino,
                'texto'        => $texto,
                'dedupe'       => $ejemplo ? null : 'cotiza:' . now()->toDateString(),
                'dedupe_horas' => $ejemplo ? 0 : 20,
            ]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * Vigentes con fecha de caducidad dentro de la ventana. Las que no tienen
     * valid_until quedan fuera: sin fecha no hay vencimiento que avisar y
     * ponerles una sería inventarla.
     *
     * En modo ejemplo la ventana se amplía a 30 días hacia adelante, para que
     * el botón «Probar» tenga algo real que enseñar aunque hoy no caduque nada.
     *
     * @return \Illuminate\Support\Collection
     */
    private static function porVencer(int $companyId, bool $ejemplo)
    {
        if (! Schema::hasColumn('quotes', 'valid_until')) {
            return collect();
        }
        $hasta = now()->addDays($ejemplo ? 30 : self::DIAS_AVISO)->toDateString();

        return DB::table('quotes')
            ->where('company_id', $companyId)      // DB::table no aplica el scope del tenant
            ->where('status', 'vigente')
            ->whereNotNull('valid_until')
            ->whereBetween('valid_until', [now()->toDateString(), $hasta])
            ->orderBy('valid_until')
            ->limit(self::MAX_DETALLE + 20)
            ->get(['id', 'code', 'tipo', 'customer_name', 'customer_phone', 'total', 'valid_until']);
    }

    /**
     * Mismos criterios que GET /quotes/voucher-alerts: hay comprobante subido y
     * el documento sigue sin atenderse (ni convertido ni anulado). Se incluyen
     * las ya vencidas a propósito — si el cliente pagó, que la cotización haya
     * caducado no borra la deuda de atenderlo.
     *
     * @return \Illuminate\Support\Collection
     */
    private static function vouchersPendientes(int $companyId)
    {
        if (! Schema::hasColumn('quotes', 'voucher_at')) {
            return collect();
        }
        return DB::table('quotes')
            ->where('company_id', $companyId)
            ->whereNotNull('voucher_at')
            ->whereIn('status', ['vigente', 'vencida'])
            ->orderByDesc('voucher_at')
            ->limit(10)
            ->get(['id', 'code', 'tipo', 'customer_name', 'total', 'voucher_at']);
    }

    private static function texto($porVencer, $vouchers): string
    {
        $l = [];

        if ($vouchers->isNotEmpty()) {
            $n = $vouchers->count();
            $l[] = '💰 ' . $n . ' cliente' . ($n === 1 ? '' : 's')
                . ' pagó y sigue' . ($n === 1 ? '' : 'n') . ' sin atender ('
                . self::soles((float) $vouchers->sum('total')) . '):';
            foreach ($vouchers->take(self::MAX_DETALLE) as $q) {
                $l[] = '· ' . self::nombre($q) . ' — ' . self::soles((float) $q->total)
                    . ' · ' . $q->code . ' · voucher del ' . self::fechaHora($q->voucher_at);
            }
            $resto = $n - self::MAX_DETALLE;
            if ($resto > 0) $l[] = '· y ' . $resto . ' más.';
            if ($porVencer->isNotEmpty()) $l[] = '';
        }

        if ($porVencer->isNotEmpty()) {
            $n = $porVencer->count();
            $l[] = '📄 ' . $n . ' cotizaci' . ($n === 1 ? 'ón' : 'ones') . ' por caducar ('
                . self::soles((float) $porVencer->sum('total')) . '):';
            foreach ($porVencer->take(self::MAX_DETALLE) as $q) {
                $l[] = '· ' . self::nombre($q) . ' — ' . self::soles((float) $q->total)
                    . ' · ' . self::cuando((string) $q->valid_until)
                    . ' (' . date('d/m', strtotime((string) $q->valid_until)) . ')'
                    . self::telefono($q);
            }
            $resto = $n - self::MAX_DETALLE;
            if ($resto > 0) $l[] = '· y ' . $resto . ' más.';
        }

        $l[] = '';
        $l[] = 'Las ves en Ventas → Cotizaciones.';
        return implode("\n", $l);
    }

    private static function nombre($q): string
    {
        $n = trim((string) ($q->customer_name ?? ''));
        return $n !== '' ? $n : 'Cliente varios';
    }

    /** El teléfono va en el mensaje para poder llamar sin buscarlo en el sistema. */
    private static function telefono($q): string
    {
        $t = trim((string) ($q->customer_phone ?? ''));
        return $t !== '' ? ' · ' . $t : '';
    }

    private static function cuando(string $fecha): string
    {
        $hoy = strtotime(date('Y-m-d') . ' 00:00:00');
        $f   = strtotime(substr($fecha, 0, 10) . ' 00:00:00');
        if (! $hoy || ! $f) return 'sin fecha';
        $dias = (int) round(($f - $hoy) / 86400);
        if ($dias < 0)  return 'venció hace ' . abs($dias) . ' día' . (abs($dias) === 1 ? '' : 's');
        if ($dias === 0) return 'vence HOY';
        if ($dias === 1) return 'vence mañana';
        return 'vence en ' . $dias . ' días';
    }

    private static function fechaHora($valor): string
    {
        $ts = $valor ? strtotime((string) $valor) : false;
        return $ts ? date('d/m H:i', $ts) : 's/d';
    }

    private static function soles(float $v): string
    {
        return 'S/ ' . number_format($v, 2, '.', ',');
    }
}
