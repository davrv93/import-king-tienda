<?php
namespace App\Support\Avisos;

use App\Support\FraudWatch;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Antifraude por WhatsApp.
 *
 * No detecta nada: FraudScanner ya hizo el trabajo y dejó cada hecho en
 * `fraud_alerts` con su texto redactado. Esto solo lo lleva al celular.
 *
 * DOS COSAS QUE NO SE TOCAN, a propósito:
 *
 *  1. La VENTANA de agrupación es la del módulo (FraudWatch::DIGEST_MINUTES),
 *     no una propia. Si el correo junta las anulaciones de los últimos 5
 *     minutos en un solo aviso y WhatsApp usara otra ventana, el dueño
 *     recibiría el mismo hecho partido de dos formas distintas y ninguna
 *     cuadraría con la otra. Un mensaje con lo del periodo, nunca uno por
 *     hecho: una ráfaga de 20 anulaciones = 1 mensaje.
 *
 *  2. `fraud_alerts.notified` / `notified_at` son la contabilidad del CORREO.
 *     Acá no se escriben. Si este aviso marcara las filas como notificadas, el
 *     correo del módulo dejaría de salir —y el dueño perdería el canal que sí
 *     deja constancia—. El control de repetición de WhatsApp vive en su propia
 *     cola, que es donde corresponde.
 */
class FraudeAviso implements Aviso
{
    /** Cuántas alertas se detallan antes de resumir el resto. */
    private const MAX_LINEAS = 5;

    /** Techo de alertas por mensaje: más que esto es historia, no aviso. */
    private const MAX_ALERTAS = 50;

    /** La huella dura un día: identifica un tramo ya avisado, no un periodo. */
    private const HORAS_HUELLA = 24;

    public static function clave(): string { return 'fraude'; }
    public static function titulo(): string { return 'Alertas antifraude'; }
    public static function descripcion(): string
    {
        return 'Anulaciones, notas de crédito, descuentos altos y retiros de caja, agrupados cada '
            . FraudWatch::DIGEST_MINUTES . ' minutos en un solo mensaje.';
    }
    public static function publico(): string { return 'dueno'; }
    public static function porDefecto(): bool { return true; }
    public static function frecuencia(): string { return 'continuo'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];
            if (! Schema::hasTable('fraud_alerts')) return [];

            if ($ejemplo) {
                // El ejemplo muestra lo ÚLTIMO que pasó de verdad, saltándose
                // ventana y huella: probar el botón no puede consumir el aviso
                // real ni depender de que justo ahora haya un fraude.
                $ultimas = self::alertas($companyId, 0, now()->subDays(7), self::MAX_LINEAS);
                return [[
                    'numero' => $destino,
                    'texto'  => $ultimas
                        ? self::texto($ultimas, count($ultimas), true)
                        : "🚨 Antifraude\n\nNo hay alertas en los últimos 7 días. Cuando alguien anule un "
                          . "comprobante, haga un descuento alto o saque plata de la caja, te llega acá.",
                ]];
            }

            $ultima = self::ultimaEnCola($companyId);

            // Freno 1 — misma ventana que el correo: si el último mensaje salió
            // hace menos de DIGEST_MINUTES, lo nuevo espera y se va junto.
            if ($ultima && strtotime((string) $ultima->created_at) > time() - FraudWatch::DIGEST_MINUTES * 60) {
                return [];
            }

            // Freno 2 — hasta dónde se avisó ya. El corte viaja dentro de la
            // propia huella («fraude:hasta-512»), así que no hace falta ni
            // tabla ni setting aparte: la cola es la memoria.
            $desdeId = self::corte($ultima);

            // En el primer envío no hay corte: se limita a las últimas 24 h
            // para no volcar de golpe el historial entero de la bandeja.
            $desdeFecha = $desdeId > 0 ? null : now()->subDay();

            $alertas = self::alertas($companyId, $desdeId, $desdeFecha, self::MAX_ALERTAS);
            if (! $alertas) return [];

            $maxId = 0;
            foreach ($alertas as $a) $maxId = max($maxId, (int) $a->id);

            return [[
                'numero' => $destino,
                'texto'  => self::texto(array_slice($alertas, 0, self::MAX_LINEAS), count($alertas), false),
                'dedupe' => 'fraude:hasta-' . $maxId,
                'dedupe_horas' => self::HORAS_HUELLA,
            ]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** Última fila encolada de este aviso: marca la ventana y el corte. */
    private static function ultimaEnCola(int $companyId)
    {
        if (! Schema::hasTable('whatsapp_queue')) return null;

        return DB::table('whatsapp_queue')
            ->where('company_id', $companyId)          // sin esto se leería la cola de otra empresa
            ->where('aviso', self::clave())
            ->orderByDesc('id')
            ->first();
    }

    private static function corte($fila): int
    {
        $d = (string) ($fila->dedupe ?? '');
        return preg_match('/hasta-(\d+)/', $d, $m) ? (int) $m[1] : 0;
    }

    /** Alertas de la empresa posteriores al corte, las más antiguas primero. */
    private static function alertas(int $companyId, int $desdeId, $desdeFecha, int $limite): array
    {
        $q = DB::table('fraud_alerts')
            ->where('company_id', $companyId)          // DB::table() no aplica el scope de Eloquent
            ->orderBy('id')
            ->limit($limite);

        if ($desdeId > 0) $q->where('id', '>', $desdeId);

        if ($desdeFecha) {
            // occurred_at es la hora real del hecho y puede venir nula; en ese
            // caso vale la del escaneo.
            $q->where(function ($w) use ($desdeFecha) {
                $w->where('occurred_at', '>=', $desdeFecha)
                  ->orWhere(function ($w2) use ($desdeFecha) {
                      $w2->whereNull('occurred_at')->where('created_at', '>=', $desdeFecha);
                  });
            });
        }

        return $q->get()->all();
    }

    private static function texto(array $alertas, int $total, bool $ejemplo): string
    {
        $l = ['🚨 *Antifraude*' . ($total > 1 ? " — {$total} avisos" : ''), ''];

        foreach ($alertas as $a) {
            $icono = FraudWatch::eventIcon($a->event ?? null);
            $hora  = self::hora($a->occurred_at ?? $a->created_at ?? null);
            $l[] = $icono . ' ' . rtrim(trim((string) $a->message), '.') . ($hora !== '' ? " ({$hora})" : '');
        }

        $resto = $total - count($alertas);
        if ($resto > 0) $l[] = 'y ' . $resto . ' aviso(s) más en el mismo periodo.';

        $l[] = '';
        // Se pide preguntar, no acusar: la mayoría de estas alertas tiene una
        // explicación y una acusación equivocada cuesta un trabajador.
        $l[] = $ejemplo
            ? '(Ejemplo con tus últimas alertas reales.) Míralas en Seguridad → Antifraude.'
            : 'Míralas en Seguridad → Antifraude y pregunta antes de sacar conclusiones.';

        return implode("\n", $l);
    }

    private static function hora($ts): string
    {
        if (! $ts) return '';
        try {
            $c = \Carbon\Carbon::parse($ts);
            return $c->isToday() ? $c->format('H:i') : $c->format('d/m H:i');
        } catch (\Throwable $e) {
            return '';
        }
    }
}
