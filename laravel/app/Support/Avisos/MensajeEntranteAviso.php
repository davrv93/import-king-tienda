<?php
namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Alguien escribió al WhatsApp de la botica.
 *
 * El aviso que cierra el círculo: hasta ahora el sistema solo HABLABA. Un
 * cliente podía escribir preguntando por un producto y ese mensaje se quedaba
 * en el teléfono del mostrador hasta que alguien lo mirara.
 *
 * SOLO EL PRIMER MENSAJE DE LA CONVERSACIÓN. Es la parte que evita que esto se
 * vuelva insoportable: si se avisara de cada mensaje, una conversación de diez
 * idas y vueltas daría diez avisos al teléfono del dueño, y en dos días los
 * silenciaría. Se avisa cuando alguien ROMPE EL HIELO y no se vuelve a avisar
 * por ese número mientras la conversación siga viva. Lo consigue la huella de
 * la cola —`mensaje_entrante:{numero}`, VENTANA_HORAS de vigencia—, sin tabla
 * de estado ni contadores que mantener.
 *
 * NUNCA AL PROPIO NÚMERO. Si el destino del aviso fuera el mismo número que
 * recibe, cada aviso generaría un mensaje entrante que generaría otro aviso.
 * Se comprueba explícitamente.
 *
 * EL MENSAJE VA COMPLETO, no un «tienes un mensaje nuevo». Quien lo recibe
 * tiene que poder decidir desde la pantalla de bloqueo si atiende ahora o
 * puede esperar, y para eso necesita leer qué le dijeron.
 */
class MensajeEntranteAviso implements Aviso
{
    /**
     * Cuánto dura una «conversación» a efectos del aviso.
     *
     * Seis horas: dentro de la jornada, quien ya escribió no vuelve a
     * disparar aviso; al día siguiente sí, porque es una consulta nueva.
     */
    private const VENTANA_HORAS = 6;

    /** Cuántos mensajes se detallan como mucho en una pasada. */
    private const MAX_LINEAS = 4;

    /** Recorte del texto citado: en el aviso se lee, no se archiva. */
    private const MAX_TEXTO = 280;

    public static function clave(): string { return 'mensaje_entrante'; }

    public static function titulo(): string { return 'Alguien te escribió'; }

    public static function descripcion(): string
    {
        return 'Cuando un cliente escribe al WhatsApp de la botica, te llega el mensaje al teléfono del titular en segundos, con su nombre si está en tu cartera. Solo avisa del primer mensaje de cada conversación: si la persona sigue escribiendo, no te vuelve a sonar.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return true; }

    public static function frecuencia(): string { return 'evento'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino || ! Schema::hasTable('whatsapp_inbox')) {
                return $ejemplo ? [self::sinDatos($destino)] : [];
            }

            if ($ejemplo) return self::ejemplo($companyId, $destino);

            $nuevos = DB::table('whatsapp_inbox')
                ->where('company_id', $companyId)      // DB::table no aplica el scope del tenant
                ->where('avisado', false)
                ->orderBy('id')
                ->limit(50)
                ->get();

            if ($nuevos->isEmpty()) return [];

            $salida = [];
            $marcar = [];

            foreach ($nuevos as $m) {
                $marcar[] = $m->id;

                // No avisarse a uno mismo: sería un bucle.
                if (WhatsApp::normalizar($m->numero) === $destino) continue;

                $salida[] = [
                    'numero'       => $destino,
                    'texto'        => self::texto($m),
                    // La huella es el NÚMERO, no el mensaje: eso convierte
                    // «un aviso por mensaje» en «un aviso por conversación».
                    'dedupe'       => 'mensaje_entrante:' . $m->numero,
                    'dedupe_horas' => self::VENTANA_HORAS,
                ];
            }

            // Se marcan SIEMPRE los leídos, se avise o no. Un mensaje del propio
            // número, o uno cuya huella lo descarte, no puede quedar pendiente
            // para siempre haciendo crecer la consulta de cada pasada.
            if ($marcar) {
                DB::table('whatsapp_inbox')->whereIn('id', $marcar)
                    ->update(['avisado' => true, 'updated_at' => now()]);
            }

            return $salida;
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * El ejemplo usa el ÚLTIMO mensaje recibido de verdad. Si nunca llegó
     * ninguno se dice tal cual, porque es el fallo más probable —el webhook sin
     * conectar— y es justo lo que el botón «Probar» tiene que destapar.
     */
    private static function ejemplo(int $companyId, string $destino): array
    {
        $m = DB::table('whatsapp_inbox')->where('company_id', $companyId)
            ->orderByDesc('id')->first();

        $texto = $m === null
            ? '💬 Prueba del aviso de mensaje entrante. Todavía no ha llegado ningún mensaje al WhatsApp de la botica, '
              . 'así que no hay nada real que mostrarte. Si esperabas que hubiera, avísale a soporte: puede que el '
              . 'webhook de entrada no esté conectado.'
            : self::texto($m) . "\n\n_(Mensaje de prueba, con el último que recibiste de verdad.)_";

        return [[
            'numero'       => $destino,
            'texto'        => $texto,
            'dedupe'       => null,   // el botón «Probar» debe funcionar siempre
            'dedupe_horas' => 0,
        ]];
    }

    private static function texto(object $m): string
    {
        $quien = trim((string) ($m->nombre ?? ''));
        $num = self::bonito((string) $m->numero);

        $l = [];
        $l[] = '💬 *Te escribieron por WhatsApp*';
        $l[] = $quien !== '' ? "De: *{$quien}*  ·  {$num}" : "De: *{$num}*";

        if (! empty($m->customer_id)) {
            $l[] = '_Está en tu cartera de clientes._';
        }

        $l[] = '';

        if (($m->tipo ?? 'texto') !== 'texto') {
            $l[] = 'Te mandó ' . self::etiquetaTipo((string) $m->tipo) . '.';
            if (trim((string) $m->texto) !== '') $l[] = '';
        }

        $t = trim((string) $m->texto);
        if ($t !== '') {
            if (mb_strlen($t) > self::MAX_TEXTO) $t = mb_substr($t, 0, self::MAX_TEXTO) . '…';
            // Cada línea con «> » para que se lea como cita y no se confunda
            // con algo que escribió el sistema.
            foreach (explode("\n", $t) as $linea) $l[] = '> ' . $linea;
        }

        $l[] = '';
        $l[] = '👉 Respóndele desde el WhatsApp de la botica.';

        // Si esa conversación está en manos de una persona, hay que decir cómo
        // devolvérsela al bot: un traspaso sin vuelta deja al cliente hablando
        // con nadie cuando el técnico termina. La comprobación es por tabla, así
        // que en las instalaciones sin bot esta línea no aparece nunca.
        foreach (self::pistaDeTraspaso($m) as $linea) $l[] = $linea;

        return implode("\n", $l);
    }

    /**
     * Línea extra cuando el bot ya cedió el turno por esta conversación.
     *
     * @return array<int,string>  vacío = no hay bot, o no está pausada.
     */
    private static function pistaDeTraspaso(object $m): array
    {
        try {
            if (! Schema::hasTable('innomax_bot_sesiones')) return [];
            if (! Schema::hasColumn('innomax_bot_sesiones', 'pausado_hasta')) return [];

            $fila = DB::table('innomax_bot_sesiones')
                ->where('company_id', $m->company_id ?? 0)
                ->where('numero', (string) $m->numero)
                ->first(['pausado_hasta', 'escalada_motivo']);

            if (! $fila || ! $fila->pausado_hasta || strtotime((string) $fila->pausado_hasta) <= time()) return [];

            $porque = [
                'modelo'   => 'pidió hablar con una persona',
                'contexto' => 'el bot no lo entendió dos veces seguidas',
                'palabras' => 'pidió hablar con una persona',
            ][$fila->escalada_motivo ?? ''] ?? 'necesita atención';

            return [
                '',
                "🤝 *El bot se apartó*: {$porque}. No va a responder mientras tú atiendes.",
                'Cuando termines, escribe *#bot ' . preg_replace('/\D/', '', (string) $m->numero) . '* para devolvérselo.',
            ];
        } catch (\Throwable $e) {
            return [];   // el aviso principal vale más que esta cortesía
        }
    }

    private static function etiquetaTipo(string $tipo): string
    {
        return [
            'imagen'    => 'una imagen 📷',
            'audio'     => 'un audio 🎤',
            'documento' => 'un documento 📄',
            'video'     => 'un video 🎥',
            'ubicacion' => 'su ubicación 📍',
            'contacto'  => 'un contacto 👤',
        ][$tipo] ?? 'un archivo';
    }

    /** «51983644486» → «+51 983 644 486», que es como se lee un teléfono. */
    private static function bonito(string $n): string
    {
        if (preg_match('/^51(9\d{8})$/', $n, $m)) {
            return '+51 ' . substr($m[1], 0, 3) . ' ' . substr($m[1], 3, 3) . ' ' . substr($m[1], 6);
        }
        return '+' . $n;
    }

    private static function sinDatos(?string $destino): array
    {
        return [
            'numero'       => $destino ?: '',
            'texto'        => 'Prueba del aviso de mensaje entrante. Este sistema todavía no tiene el buzón de entrada instalado.',
            'dedupe'       => null,
            'dedupe_horas' => 0,
        ];
    }
}
