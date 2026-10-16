<?php
namespace App\Support\Avisos;

use App\Support\ComplaintBook;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Reclamo nuevo en el Libro de Reclamaciones.
 *
 * El consumidor llena el formulario desde su celular con el QR del mostrador:
 * no hay nadie del lado de la botica mirando cuando entra. El correo al dueño
 * ya sale, pero el plazo de Indecopi corre en días HÁBILES desde el registro y
 * un reclamo que se lee el lunes siguiente ya perdió media semana.
 *
 * El plazo se toma de ComplaintBook —días configurables por empresa y cómputo
 * de días hábiles— y no se recalcula aquí. Dos cuentas distintas del mismo
 * plazo es peor que no avisar: el dueño vería en la pantalla un número y en el
 * WhatsApp otro, y dejaría de creerle a los dos.
 */
class ReclamoEntranteAviso implements Aviso
{
    /**
     * Es un aviso de evento, pero se acota igual por si alguien lo evalúa a
     * mano: al encender el interruptor no puede salir de golpe el histórico
     * entero del libro.
     */
    private const VENTANA_HORAS = 36;

    public static function clave(): string { return 'reclamo_entrante'; }

    public static function titulo(): string { return 'Reclamo o queja nueva'; }

    public static function descripcion(): string
    {
        return 'Avisa apenas entra un reclamo o una queja al Libro de Reclamaciones, con el número de hoja y los días hábiles que te quedan para responder.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return true; }

    public static function frecuencia(): string { return 'evento'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            if (! Schema::hasTable('complaint_book')) {
                // En el botón «Probar», callarse se lee como «el aviso no
                // funciona». Se dice el motivo real: falta el módulo.
                return $ejemplo ? [[
                    'numero'       => $destino,
                    'texto'        => 'Prueba de aviso — Libro de Reclamaciones. Esta instancia todavía no tiene instalado el Libro de Reclamaciones digital, así que no hay reclamos que avisar.',
                    'dedupe'       => null,
                    'dedupe_horas' => 0,
                ]] : [];
            }

            $plazo = ComplaintBook::deadlineDays($companyId);

            $q = DB::table('complaint_book')
                ->where('company_id', $companyId)   // DB::table no aplica el scope del tenant
                ->orderByDesc('id');

            if ($ejemplo) {
                // El ejemplo usa el ÚLTIMO reclamo real, respondido o no: lo que
                // se está probando es que el mensaje llegue y se entienda, y
                // fabricar una hoja que no existe haría que el dueño la buscara
                // en el sistema.
                $fila = $q->first();
                if (! $fila) {
                    return [[
                        'numero'       => $destino,
                        'texto'        => 'Prueba de aviso: reclamo o queja nueva. Tu Libro de Reclamaciones todavía no tiene ninguna hoja registrada, así que no hay un caso real que mostrarte. Cuando entre el primero, el aviso llegará por aquí con el número de hoja, el consumidor y los días hábiles que te queden para responder.',
                        'dedupe'       => null,
                        'dedupe_horas' => 0,
                    ]];
                }
                return [[
                    'numero'       => $destino,
                    'texto'        => '[PRUEBA] ' . self::texto($fila, $plazo),
                    'dedupe'       => null,   // el botón «Probar» debe funcionar siempre
                    'dedupe_horas' => 0,
                ]];
            }

            $filas = $q->where('status', 'pendiente')
                ->where('created_at', '>=', now()->subHours(self::VENTANA_HORAS))
                ->limit(20)
                ->get();

            $salida = [];
            foreach ($filas as $f) {
                $salida[] = [
                    'numero'       => $destino,
                    'texto'        => self::texto($f, $plazo),
                    'dedupe'       => 'reclamo_entrante:' . $f->id,
                    // Más que la ventana de evaluación: si coincidieran, la
                    // huella caducaría justo cuando el reclamo todavía entra en
                    // la consulta y el mismo caso se avisaría dos veces.
                    'dedupe_horas' => 24 * 15,
                ];
            }
            return $salida;
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** Una hoja del libro, contada como se cuenta por teléfono. */
    private static function texto($fila, int $plazo): string
    {
        $tipo = ComplaintBook::kindLabel($fila->kind ?? null);   // RECLAMO | QUEJA
        $hoja = trim((string) ($fila->number ?? ''));
        $quien = trim((string) ($fila->consumer_name ?? ''));
        $doc   = ComplaintBook::docLabel($fila);

        $t = '📕 ' . $tipo . ' nuevo en tu Libro de Reclamaciones.';
        if ($hoja !== '') $t .= ' Hoja N.° ' . $hoja . '.';
        if ($quien !== '') {
            $t .= ' Consumidor: ' . $quien . ($doc !== '' ? ' (' . $doc . ')' : '') . '.';
        }

        $detalle = trim((string) ($fila->detail ?? ''));
        if ($detalle !== '') {
            $t .= ' Motivo: ' . mb_substr(preg_replace('/\s+/u', ' ', $detalle), 0, 160)
                . (mb_strlen($detalle) > 160 ? '…' : '');
        }

        $t .= ' ' . self::textoPlazo($fila, $plazo);
        $t .= ' Respóndelo en el sistema, sección Libro de Reclamaciones.';
        return $t;
    }

    /**
     * El estado del plazo sale de ComplaintBook::deadlineState, que ya descuenta
     * fines de semana y congela el contador si el reclamo está respondido.
     */
    private static function textoPlazo($fila, int $plazo): string
    {
        $e = ComplaintBook::deadlineState($fila, $plazo);
        $quedan = (int) $e['days_left'];

        switch ($e['level']) {
            case 'vencido':
                return 'El plazo de ' . $plazo . ' días hábiles YA VENCIÓ hace ' . abs($quedan)
                     . ' día' . (abs($quedan) === 1 ? '' : 's') . ' hábil' . (abs($quedan) === 1 ? '' : 'es') . '.';
            case 'respondido':
                return 'Ya está respondido, dentro del plazo de ' . $plazo . ' días hábiles.';
            case 'respondido_tarde':
                return 'Ya está respondido, pero fuera del plazo de ' . $plazo . ' días hábiles.';
            default:
                // en_plazo y por_vencer dicen lo mismo; el «te quedan 2» ya avisa
                // solo, sin necesidad de una etiqueta de urgencia aparte.
                return 'Te quedan ' . $quedan . ' día' . ($quedan === 1 ? '' : 's')
                     . ' hábil' . ($quedan === 1 ? '' : 'es') . ' para responder, del plazo de ' . $plazo . '.';
        }
    }
}
