<?php
namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Recargas y punto Yape — el cuadre del día.
 *
 * La botica recarga celulares y opera como punto Yape. Ese mostrador mueve
 * plata que no es venta: el monto de la operación entra y sale, y lo que la
 * botica GANA es la comisión. Mezclarlo con las ventas del día hace que
 * parezca que se facturó mucho más de lo que se ganó, y ese es justamente el
 * número que el dueño necesita separado.
 *
 * SE INFORMA EL DÍA DE AYER, el último día cerrado. Es el mismo criterio del
 * reporte matutino («ventas de ayer»): un cuadre del día en curso cambiaría
 * cada hora y no serviría para cuadrar nada.
 *
 * LAS FÓRMULAS SON LAS DE RechargeController (cashEffect/summary), que son
 * privadas y por eso se repiten aquí:
 *   celular y depósito Yape → entra a la caja  amount + commission
 *   retiro Yape             → sale de la caja  amount − commission
 * Si divergieran, este mensaje diría un número y el arqueo de caja otro.
 *
 * VIENE APAGADO: el módulo de recargas es del plan micro y no toda botica lo
 * usa. Donde no se usa, el aviso no diría nada nunca.
 */
class ComisionRecargasAviso implements Aviso
{
    public static function clave(): string { return 'comision_recargas'; }

    public static function titulo(): string { return 'Recargas y Yape del día'; }

    public static function descripcion(): string
    {
        return 'Cada mañana, el cuadre de las recargas de celular y las operaciones Yape del día anterior: cuánto se movió, cuánto ganaste de comisión y qué debió quedar en efectivo.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return false; }

    public static function frecuencia(): string { return 'diario'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            // Sin la migración del módulo micro no existe la tabla. En modo
            // real se calla, que es lo correcto en una botica que no vende
            // recargas; en la prueba se explica, porque un botón «Probar» que
            // no responde nada parece un botón roto.
            if (! Schema::hasTable('recharges')) {
                if (! $ejemplo) return [];
                return [[
                    'numero'       => $destino,
                    'texto'        => '📱 Prueba del aviso de recargas. Tu instancia todavía no tiene el módulo de recargas y punto Yape (falta una actualización del sistema), así que este aviso NO se enviaría. Coméntalo con soporte y luego vuelve a probar.',
                    'dedupe'       => null,
                    'dedupe_horas' => 0,
                ]];
            }

            $fecha = $ejemplo
                ? self::ultimoDiaConMovimiento($companyId)
                : now()->subDay()->toDateString();

            $filas = $fecha === null ? collect() : self::delDia($companyId, $fecha);

            if ($filas->isEmpty()) {
                if (! $ejemplo) return [];   // día sin recargas: no hay nada que cuadrar
                return [[
                    'numero'       => $destino,
                    'texto'        => '📱 Prueba del aviso de recargas. Todavía no hay ninguna operación de recarga ni de Yape registrada en tu botica, así que no hay cifras que mostrarte. En cuanto registren la primera, este mensaje te llega con el cuadre real del día.',
                    'dedupe'       => null,
                    'dedupe_horas' => 0,
                ]];
            }

            $texto = self::texto($filas, $fecha);
            // Un día en el que todo lo registrado terminó anulado no tiene
            // cuadre que contar: se calla en vez de mandar un cero.
            if ($texto === '') {
                if (! $ejemplo) return [];
                return [[
                    'numero'       => $destino,
                    'texto'        => '📱 Prueba del aviso de recargas. Todas las operaciones del último día con movimiento ('
                        . date('d/m/Y', strtotime((string) $fecha)) . ') quedaron anuladas, así que no hay cuadre que mostrarte.',
                    'dedupe'       => null,
                    'dedupe_horas' => 0,
                ]];
            }
            if ($ejemplo) {
                $texto .= "\n\n(Mensaje de prueba con el último día real que tuvo movimiento.)";
            }

            return [[
                'numero'       => $destino,
                'texto'        => $texto,
                // La fecha va en la huella: cada día es un cuadre distinto.
                'dedupe'       => $ejemplo ? null : 'recargas:' . $fecha,
                'dedupe_horas' => $ejemplo ? 0 : 30,
            ]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** @return \Illuminate\Support\Collection */
    private static function delDia(int $companyId, string $fecha)
    {
        return DB::table('recharges')
            ->where('company_id', $companyId)    // DB::table no aplica el scope del tenant
            ->whereDate('created_at', $fecha)
            ->orderBy('id')
            ->limit(1000)
            ->get();
    }

    /** El último día que tuvo operaciones, para que el ejemplo enseñe algo real. */
    private static function ultimoDiaConMovimiento(int $companyId): ?string
    {
        $v = DB::table('recharges')
            ->where('company_id', $companyId)
            ->max('created_at');
        $ts = $v ? strtotime((string) $v) : false;
        return $ts ? date('Y-m-d', $ts) : null;
    }

    private static function texto($filas, string $fecha): string
    {
        $s = [
            'celular_total' => 0.0, 'celular_n' => 0,
            'yape_in' => 0.0, 'yape_in_n' => 0,
            'yape_out' => 0.0, 'yape_out_n' => 0,
            'comision' => 0.0, 'efectivo_neto' => 0.0,
            'anuladas' => 0, 'sin_caja' => 0,
        ];

        foreach ($filas as $r) {
            if ((string) ($r->status ?? '') === 'anulada') { $s['anuladas']++; continue; }

            $monto     = (float) $r->amount;
            $comision  = (float) $r->commission;
            $kind      = (string) $r->kind;
            $direccion = (string) ($r->direction ?? 'in');

            if ($kind === 'celular') {
                $s['celular_total'] += $monto; $s['celular_n']++;
            } elseif ($direccion === 'out') {
                $s['yape_out'] += $monto; $s['yape_out_n']++;
            } else {
                $s['yape_in'] += $monto; $s['yape_in_n']++;
            }

            $s['comision'] += $comision;
            $s['efectivo_neto'] += ($kind === 'yape' && $direccion === 'out')
                ? -1 * ($monto - $comision)
                : ($monto + $comision);

            // Una operación registrada sin caja abierta NO generó movimiento en
            // el arqueo: el efectivo está pero el sistema no lo espera. Es el
            // origen más común de un descuadre, así que se dice.
            if (empty($r->cash_session_id)) $s['sin_caja']++;
        }

        $ops = $s['celular_n'] + $s['yape_in_n'] + $s['yape_out_n'];
        if ($ops === 0 && $s['anuladas'] === 0) return '';

        $l = [];
        $l[] = '📱 Recargas y Yape del ' . date('d/m/Y', strtotime($fecha));
        $l[] = 'Ganaste ' . self::soles(round($s['comision'], 2)) . ' de comisión en '
            . $ops . ' operaci' . ($ops === 1 ? 'ón' : 'ones') . '.';
        $l[] = '';

        if ($s['celular_n'] > 0) {
            $l[] = '· Recargas de celular: ' . $s['celular_n'] . ' por ' . self::soles(round($s['celular_total'], 2));
        }
        if ($s['yape_in_n'] > 0) {
            $l[] = '· Depósitos Yape: ' . $s['yape_in_n'] . ' por ' . self::soles(round($s['yape_in'], 2));
        }
        if ($s['yape_out_n'] > 0) {
            $l[] = '· Retiros Yape: ' . $s['yape_out_n'] . ' por ' . self::soles(round($s['yape_out'], 2));
        }

        $neto = round($s['efectivo_neto'], 2);
        $l[] = '';
        $l[] = $neto >= 0
            ? 'Debió ENTRAR ' . self::soles($neto) . ' de efectivo a la caja por estas operaciones.'
            : 'Debió SALIR ' . self::soles(abs($neto)) . ' de efectivo de la caja por estas operaciones.';

        if ($s['anuladas'] > 0) {
            $l[] = 'Anuladas: ' . $s['anuladas'] . ' (no cuentan en el cuadre).';
        }
        if ($s['sin_caja'] > 0) {
            $l[] = '⚠️ ' . $s['sin_caja'] . ' operaci' . ($s['sin_caja'] === 1 ? 'ón se registró' : 'ones se registraron')
                . ' sin caja abierta, así que no entr' . ($s['sin_caja'] === 1 ? 'ó' : 'aron')
                . ' al arqueo del turno.';
        }
        return implode("\n", $l);
    }

    private static function soles(float $v): string
    {
        return 'S/ ' . number_format($v, 2, '.', ',');
    }
}
