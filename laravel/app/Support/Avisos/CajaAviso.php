<?php
namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Apertura y cierre de caja — el parte del turno.
 *
 * Al abrir: con cuánto arrancó y quién. Al cerrar: cuánto se vendió y con qué
 * pagaron. Es el aviso que le deja al dueño saber cómo va el local sin estar en
 * el local.
 *
 * VIENE APAGADO. Es un mensaje por turno, todos los días: quien lo quiera lo
 * enciende. El que sí viene encendido es DescuadreCajaAviso, que llega solo
 * cuando el conteo no cuadra — el motivo está explicado allá.
 *
 * FRECUENCIA 'evento': lo dispara el cierre, no el reloj. El comando programado
 * salta los avisos de evento, así que hoy nadie llama a este método en modo
 * real; aun así mensajes(false) está resuelto de verdad y no como un `return
 * []`, porque el día que el controlador de caja lo encole tiene que funcionar.
 * La ventana de 24 h más la huella por sesión hacen que se pueda llamar cuantas
 * veces se quiera sin repetir un solo mensaje.
 *
 * EL DESGLOSE POR MÉTODO sale de las VENTAS de la sesión, no de
 * cash_reconciliations: ahí el efectivo carga el monto de apertura y los
 * movimientos de caja (retiros, gastos), y «vendiste S/ 250 en efectivo» cuando
 * S/ 250 era el sencillo con el que se abrió sería falso.
 */
class CajaAviso implements Aviso
{
    /**
     * Cuánto hacia atrás se mira. Un cierre de anoche todavía interesa por la
     * mañana; uno de la semana pasada ya no le sirve a nadie.
     */
    private const VENTANA_HORAS = 24;

    /** Las cinco formas de pago que el arqueo cuenta de verdad. */
    private const METODOS = ['efectivo', 'yape', 'plin', 'tarjeta', 'transferencia'];

    public static function clave(): string { return 'caja'; }

    public static function titulo(): string { return 'Apertura y cierre de caja'; }

    public static function descripcion(): string
    {
        return 'Te avisa cuando abren la caja (con cuánto arrancaron) y cuando la cierran, con el total vendido y el desglose por forma de pago.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return false; }

    public static function frecuencia(): string { return 'evento'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino || ! Schema::hasTable('cash_sessions')) return [];

            if ($ejemplo) return self::ejemplo($companyId, $destino);

            $desde  = now()->subHours(self::VENTANA_HORAS);
            $salida = [];

            // Cerradas primero: si en la misma pasada hay una apertura y un
            // cierre, lo que el dueño quiere leer arriba es cuánto se vendió.
            foreach (self::sesiones($companyId, 'closed', $desde) as $s) {
                $salida[] = [
                    'numero'       => $destino,
                    'texto'        => self::textoCierre($s),
                    'dedupe'       => 'caja:' . $s->id . ':cerrada',
                    'dedupe_horas' => 72,
                ];
            }
            foreach (self::sesiones($companyId, 'open', $desde) as $s) {
                $salida[] = [
                    'numero'       => $destino,
                    'texto'        => self::textoApertura($s),
                    'dedupe'       => 'caja:' . $s->id . ':abierta',
                    'dedupe_horas' => 72,
                ];
            }
            return $salida;
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * El ejemplo usa la ÚLTIMA caja real de la botica, sin ventana de tiempo:
     * probar el aviso no puede depender de que hoy alguien haya cerrado turno.
     * Si nunca se abrió una caja se dice tal cual — un cierre inventado no
     * probaría que la consulta funciona, que es justo lo que se está probando.
     */
    private static function ejemplo(int $companyId, string $destino): array
    {
        $s = DB::table('cash_sessions')
            ->where('company_id', $companyId)     // DB::table no aplica el scope del tenant
            ->orderByDesc('id')->limit(1)->first();

        $texto = $s === null
            ? '🧾 Prueba del aviso de caja. Todavía no hay ninguna caja registrada en tu botica, así que no hay cifras que mostrarte. En cuanto abran y cierren el primer turno, este mensaje te llega con el detalle real.'
            : (($s->status ?? '') === 'closed' ? self::textoCierre($s) : self::textoApertura($s))
                . "\n\n(Mensaje de prueba con datos reales de tu último turno.)";

        return [[
            'numero'       => $destino,
            'texto'        => $texto,
            'dedupe'       => null,   // el botón «Probar» debe funcionar siempre
            'dedupe_horas' => 0,
        ]];
    }

    /** @return \Illuminate\Support\Collection */
    private static function sesiones(int $companyId, string $estado, $desde)
    {
        $campo = $estado === 'closed' ? 'closed_at' : 'opened_at';
        return DB::table('cash_sessions')
            ->where('company_id', $companyId)
            ->where('status', $estado)
            ->whereNotNull($campo)
            ->where($campo, '>=', $desde)
            ->orderBy($campo)
            ->limit(10)
            ->get();
    }

    private static function textoApertura($s): string
    {
        $quien = trim((string) ($s->opened_by_name ?? ''));
        $l = [];
        $l[] = '🔓 Caja abierta' . self::sufijoTerminal($s);
        $l[] = 'Monto de apertura: ' . self::soles((float) ($s->opening_amount ?? 0));
        if ($quien !== '') $l[] = 'Abrió: ' . $quien;
        $l[] = 'Hora: ' . self::hora($s->opened_at ?? null);
        return implode("\n", $l);
    }

    private static function textoCierre($s): string
    {
        $ventas = self::ventasPorMetodo((int) $s->id);
        $quien  = trim((string) ($s->closed_by_name ?? ''));

        $l = [];
        $l[] = '🔒 Caja cerrada' . self::sufijoTerminal($s);
        $l[] = 'Vendido en el turno: ' . self::soles((float) ($s->total_sales ?? 0))
            . ' en ' . $ventas['n'] . ' venta' . ($ventas['n'] === 1 ? '' : 's');

        if ($ventas['n'] > 0) {
            foreach ($ventas['metodos'] as $m => $monto) {
                if (abs($monto) < 0.005) continue;
                $l[] = '· ' . self::etiquetaMetodo($m) . ': ' . self::soles($monto);
            }
        }

        $l[] = 'Apertura: ' . self::soles((float) ($s->opening_amount ?? 0));

        // La diferencia va como dato, sin dramatizarla: el aviso que grita
        // cuando NO cuadra es otro, y duplicar la alarma acá solo lograría que
        // se lean los dos por encima.
        $dif = (float) ($s->difference ?? 0);
        $l[] = abs($dif) <= 0.05
            ? 'Arqueo: cuadra ✅'
            : 'Arqueo: ' . ($dif > 0 ? 'sobran ' : 'faltan ') . self::soles(abs($dif));

        if ($quien !== '') $l[] = 'Cerró: ' . $quien;
        $l[] = 'Hora: ' . self::hora($s->closed_at ?? null);
        return implode("\n", $l);
    }

    /**
     * Cuánto entró por cada forma de pago EN VENTAS de esta sesión.
     *
     * Se lee mixed_payments_json cuando existe: una venta pagada mitad Yape
     * mitad efectivo cuenta en las dos columnas, y sumarla entera a
     * payment_method inflaría una y vaciaría la otra.
     */
    private static function ventasPorMetodo(int $cashSessionId): array
    {
        $out = ['n' => 0, 'metodos' => array_fill_keys(self::METODOS, 0.0)];
        if (! Schema::hasTable('sales') || ! Schema::hasColumn('sales', 'cash_session_id')) return $out;

        $q = DB::table('sales')->where('cash_session_id', $cashSessionId);
        if (Schema::hasColumn('sales', 'status')) {
            $q->whereNotIn('status', ['anulado', 'devuelto', 'anulada']);
        }
        $ventas = $q->limit(2000)->get();
        $out['n'] = $ventas->count();

        $mixto = Schema::hasColumn('sales', 'mixed_payments_json');
        foreach ($ventas as $v) {
            $pagos = null;
            if ($mixto && ! empty($v->mixed_payments_json)) {
                $dec = json_decode((string) $v->mixed_payments_json, true);
                if (is_array($dec) && count($dec)) $pagos = $dec;
            }
            if ($pagos === null) {
                $pagos = [['method' => $v->payment_method ?? 'efectivo', 'amount' => (float) ($v->total ?? 0)]];
            }
            foreach ($pagos as $p) {
                $m = self::normalizarMetodo($p['method'] ?? 'efectivo');
                // 'fiado' no es dinero en caja: es crédito. Se deja fuera del
                // desglose por el mismo criterio que el arqueo del sistema.
                if (! isset($out['metodos'][$m])) continue;
                $out['metodos'][$m] += (float) ($p['amount'] ?? 0);
            }
        }
        foreach ($out['metodos'] as $k => $v) $out['metodos'][$k] = round($v, 2);
        return $out;
    }

    /** Mismas equivalencias que CashSessionController: si divergieran, no cuadraría. */
    private static function normalizarMetodo($metodo): string
    {
        $m = strtolower(trim((string) $metodo));
        if (in_array($m, ['card', 'tarjeta', 'visa', 'mastercard', 'niubiz', 'izipay'], true)) return 'tarjeta';
        if (in_array($m, ['transfer', 'transferencia', 'deposito'], true)) return 'transferencia';
        if (in_array($m, ['fiado', 'credito', 'credit'], true)) return 'fiado';
        if (in_array($m, self::METODOS, true)) return $m;
        return 'efectivo';
    }

    private static function etiquetaMetodo(string $m): string
    {
        $et = [
            'efectivo' => 'Efectivo', 'yape' => 'Yape', 'plin' => 'Plin',
            'tarjeta' => 'Tarjeta', 'transferencia' => 'Transferencia',
        ];
        return $et[$m] ?? ucfirst($m);
    }

    private static function sufijoTerminal($s): string
    {
        $t = trim((string) ($s->terminal_code ?? ''));
        return $t !== '' ? ' · ' . $t : '';
    }

    private static function hora($valor): string
    {
        $ts = $valor ? strtotime((string) $valor) : false;
        return $ts ? date('d/m/Y H:i', $ts) : 's/d';
    }

    /** Soles al modo peruano: S/ 1,234.50. Siempre con dos decimales. */
    private static function soles(float $v): string
    {
        return 'S/ ' . number_format($v, 2, '.', ',');
    }
}
