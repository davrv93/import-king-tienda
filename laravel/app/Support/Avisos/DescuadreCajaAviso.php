<?php
namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Descuadre de caja — solo cuando el conteo NO cuadra.
 *
 * POR QUÉ ESTE VIENE ENCENDIDO Y CajaAviso APAGADO.
 * Un aviso que llega raras veces se lee siempre; uno que llega todos los días
 * se ignora en una semana. El cierre de caja ocurre a diario y el 95 % de las
 * veces no dice nada nuevo: si esos mensajes entran por defecto, para cuando de
 * verdad falte plata el dueño ya habrá aprendido a deslizar la notificación sin
 * abrirla — y el aviso importante se habría perdido dentro del ruido que
 * generó el aviso trivial. Por eso el rutinario (CajaAviso) se enciende a mano
 * y este, que es la excepción, viene de fábrica.
 *
 * UMBRALES — los del sistema, no unos nuevos:
 *   · 0.05 → por debajo de eso el ticket de cierre ya pinta el arqueo en verde
 *            (renderClosureTicketHtml). Redondeos de céntimos, no descuadres.
 *   · 5.00 → a partir de ahí CashSessionController@close deja la sesión en
 *            approval_status = 'pending', o sea que el sistema YA exige que un
 *            admin la apruebe. El mensaje lo dice porque cambia lo que hay que
 *            hacer: no es solo mirar, es entrar a aprobar o rechazar.
 *
 * FRECUENCIA 'evento': lo dispara el cierre. Igual que en CajaAviso,
 * mensajes(false) resuelve de verdad sobre una ventana de 24 h con huella por
 * sesión, para que llamarlo dos veces no mande el susto dos veces.
 */
class DescuadreCajaAviso implements Aviso
{
    private const VENTANA_HORAS = 24;

    /** Por debajo de esto es redondeo, no descuadre. Mismo corte que el ticket de cierre. */
    private const TOLERANCIA = 0.05;

    /** A partir de acá el cierre queda pendiente de aprobación de un admin. */
    private const UMBRAL_APROBACION = 5.0;

    public static function clave(): string { return 'descuadre_caja'; }

    public static function titulo(): string { return 'Descuadre de caja'; }

    public static function descripcion(): string
    {
        return 'Te avisa solo cuando el conteo del cierre no coincide con lo que el sistema esperaba: cuánto falta o sobra y en qué forma de pago.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return true; }

    public static function frecuencia(): string { return 'evento'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino || ! Schema::hasTable('cash_sessions')) return [];

            if ($ejemplo) return self::ejemplo($companyId, $destino);

            $filas = DB::table('cash_sessions')
                ->where('company_id', $companyId)          // DB::table no aplica el scope del tenant
                ->where('status', 'closed')
                ->whereNotNull('closed_at')
                ->where('closed_at', '>=', now()->subHours(self::VENTANA_HORAS))
                ->whereRaw('abs(coalesce(difference, 0)) > ?', [self::TOLERANCIA])
                ->orderBy('closed_at')
                ->limit(10)
                ->get();

            $salida = [];
            foreach ($filas as $s) {
                $salida[] = [
                    'numero'       => $destino,
                    'texto'        => self::texto($s),
                    'dedupe'       => 'descuadre:' . $s->id,
                    'dedupe_horas' => 72,
                ];
            }
            return $salida;
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * El ejemplo busca el último descuadre REAL de la botica, sin ventana. Si
     * nunca hubo uno, la respuesta honesta es «no hubo ninguno» — y además es
     * una buena noticia, así que se dice como tal. Fabricar un faltante de
     * mentira para que el mensaje se vea completo sería exactamente el error que
     * este aviso existe para evitar.
     */
    private static function ejemplo(int $companyId, string $destino): array
    {
        $s = DB::table('cash_sessions')
            ->where('company_id', $companyId)
            ->where('status', 'closed')
            ->whereRaw('abs(coalesce(difference, 0)) > ?', [self::TOLERANCIA])
            ->orderByDesc('closed_at')
            ->limit(1)->first();

        $texto = $s === null
            ? '⚖️ Prueba del aviso de descuadre. Buena noticia: no hay ningún cierre de caja descuadrado en tu botica, así que no tengo cifras que mostrarte. Si algún día el conteo no cuadra, este mensaje te llega con el monto y la forma de pago.'
            : self::texto($s) . "\n\n(Mensaje de prueba con tu último descuadre real.)";

        return [[
            'numero'       => $destino,
            'texto'        => $texto,
            'dedupe'       => null,
            'dedupe_horas' => 0,
        ]];
    }

    private static function texto($s): string
    {
        $dif   = (float) ($s->difference ?? 0);
        $falta = $dif < 0;

        $l = [];
        $l[] = '⚠️ La caja no cuadró' . self::sufijoTerminal($s);
        $l[] = ($falta ? 'FALTAN ' : 'SOBRAN ') . self::soles(abs($dif))
            . ' respecto de lo esperado.';

        foreach (self::porMetodo((int) $s->id) as $linea) {
            $l[] = $linea;
        }

        $l[] = 'Vendido en el turno: ' . self::soles((float) ($s->total_sales ?? 0));

        $quien = trim((string) ($s->closed_by_name ?? ''));
        if ($quien !== '') $l[] = 'Cerró: ' . $quien;
        $l[] = 'Hora: ' . self::hora($s->closed_at ?? null);

        if (abs($dif) > self::UMBRAL_APROBACION) {
            $l[] = 'El cierre quedó PENDIENTE DE APROBACIÓN: entra a Caja → Cierres para aprobarlo o rechazarlo.';
        }
        return implode("\n", $l);
    }

    /**
     * Desglose por forma de pago. Sale de cash_reconciliations, que es donde el
     * cierre guardó esperado y contado línea por línea; es el único lugar donde
     * consta de dónde salió la diferencia. Sin esa tabla se calla en vez de
     * repartir el faltante a ojo.
     */
    private static function porMetodo(int $sessionId): array
    {
        if (! Schema::hasTable('cash_reconciliations')) return [];

        $filas = DB::table('cash_reconciliations')
            ->where('cash_session_id', $sessionId)
            ->whereRaw('abs(coalesce(difference, 0)) > ?', [self::TOLERANCIA])
            ->orderByRaw('abs(coalesce(difference, 0)) desc')
            ->limit(5)->get();

        $out = [];
        foreach ($filas as $f) {
            $d = (float) $f->difference;
            $out[] = '· ' . self::etiquetaMetodo((string) $f->method) . ': '
                . ($d < 0 ? 'faltan ' : 'sobran ') . self::soles(abs($d))
                . ' (esperado ' . self::soles((float) $f->expected_amount)
                . ', contado ' . self::soles((float) $f->counted_amount) . ')';
        }
        return $out;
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

    private static function soles(float $v): string
    {
        return 'S/ ' . number_format($v, 2, '.', ',');
    }
}
