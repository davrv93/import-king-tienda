<?php
namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Cola de envíos por WhatsApp.
 *
 * Encolar es barato y no falla; enviar es lento y falla. Separarlos es lo que
 * permite que un controlador avise sin arriesgar la operación del usuario.
 */
class Cola
{
    /** Reintentos antes de darlo por perdido. */
    private const MAX_INTENTOS = 3;

    /**
     * Cuánto se respeta una reserva antes de darla por muerta.
     *
     * Diez minutos porque un envío tarda segundos: si una fila lleva más que
     * eso en 'enviando', el proceso que la tomó ya no existe. Bajarlo mucho
     * traería de vuelta el envío doble que la reserva viene a evitar.
     */
    private const MINUTOS_RESERVA = 10;

    /**
     * Encola un mensaje. Devuelve false si se descartó (repetido o número malo).
     *
     * @param string|null $dedupe  Huella anti-repetición.
     * @param int         $horas   Cuánto vale esa huella.
     */
    /** Evita que una copia genere sus propias copias. */
    private static $enFanout = false;

    /** Encola las copias de un aviso para los números autorizados. */
    private static function fanout(int $companyId, string $aviso, array $copias, string $texto, ?string $dedupe, int $horas): void
    {
        foreach ($copias as $c) {
            self::$enFanout = true;
            try {
                self::encolar($companyId, $aviso, $c, $texto, $dedupe ? $dedupe . ':' . $c : null, $horas);
            } catch (\Throwable $e) {
                // una copia fallida no tumba el aviso principal
            } finally {
                self::$enFanout = false;
            }
        }
    }

    public static function encolar(
        int $companyId,
        string $aviso,
        string $numero,
        string $texto,
        ?string $dedupe = null,
        int $horas = 24,
        ?array $interactivo = null
    ): bool {
        if (! Schema::hasTable('whatsapp_queue')) return false;

        $n = WhatsApp::destinoEnvio($numero);       // celular, o «<lid>@lid» de quien escribe con nombre de usuario
        if (! $n || trim($texto) === '') return false;

        // ── Copias a números autorizados ─────────────────────────────────
        // Si el aviso va al TITULAR, los contactos suscritos reciben copia
        // (la lista la administra el titular desde el bot). 'bot' queda
        // fuera: es conversación dirigida a una persona, no un aviso.
        $copias = [];
        if (! self::$enFanout && ! in_array($aviso, ['bot', \App\Support\Botica\ComprobanteWhatsApp::AVISO], true) && class_exists(Contactos::class)) {
            try {
                $dest = WhatsApp::destino($companyId);
                if ($dest && $n === $dest) {
                    $copias = Contactos::paraAviso($companyId, $aviso);
                }
            } catch (\Throwable $e) {
                $copias = [];
            }
        }

        $fila = [
            'company_id'   => $companyId,
            'aviso'        => $aviso,
            'numero'       => $n,
            'texto'        => $texto,
            'dedupe'       => $dedupe,
            'dedupe_hasta' => $dedupe ? now()->addHours($horas) : null,
            'estado'       => 'pendiente',
            'created_at'   => now(),
            'updated_at'   => now(),
        ];
        // Avisos v2: botones o lista. `texto` sigue siendo el mensaje entero
        // en texto plano — es el respaldo si el interactivo no sale y lo que
        // muestran la bitácora y la bandeja.
        if ($interactivo && self::tieneInteractivo()) {
            $fila['interactivo'] = json_encode($interactivo, JSON_UNESCAPED_UNICODE);
        }

        if (! $dedupe) {
            DB::table('whatsapp_queue')->insert($fila);
            self::fanout($companyId, $aviso, $copias, $texto, null, $horas);
            return true;
        }

        // Se limpia la huella vencida ANTES de insertar: si no, un aviso
        // legítimo de la semana siguiente chocaría con el de la anterior y no
        // se enviaría nunca más.
        DB::table('whatsapp_queue')
            ->where('company_id', $companyId)->where('dedupe', $dedupe)
            ->where('dedupe_hasta', '<', now())->delete();

        try {
            DB::table('whatsapp_queue')->insert($fila);
            self::fanout($companyId, $aviso, $copias, $texto, $dedupe, $horas);
            return true;
        } catch (\Throwable $e) {
            // Choque con la clave única: ya se avisó de esto. No es un error.
            return false;
        }
    }

    private static ?bool $conInteractivo = null;

    private static function tieneInteractivo(): bool
    {
        return self::$conInteractivo ??= Schema::hasColumn('whatsapp_queue', 'interactivo');
    }

    /**
     * Drena lo pendiente con pausa entre envíos.
     *
     * La pausa marca el ritmo; lo que evita una suspensión es escribirle solo
     * a quien dio su número. Va ENTRE mensajes, nunca después del último.
     *
     * @return array{enviados:int, fallidos:int}
     */
    public static function drenar(
        int $limite = 50,
        int $minSeg = 15,
        int $maxSeg = 30,
        ?int $soloEmpresa = null,
        ?string $soloAviso = null,
        array $excluirEmpresas = [],
        int $pausaMinMs = 0,
        int $pausaMaxMs = 0
    ): array {
        if (! Schema::hasTable('whatsapp_queue')) return ['enviados' => 0, 'fallidos' => 0];

        $filas = DB::table('whatsapp_queue')
            // El PDF del comprobante aguanta más reintentos que un aviso: una
            // caída de la sesión dura horas (ComprobanteWhatsApp).
            ->where(function ($q) {
                $q->where('intentos', '<', self::MAX_INTENTOS)
                  ->orWhere(function ($w) {
                      $w->where('aviso', \App\Support\Botica\ComprobanteWhatsApp::AVISO)
                        ->where('intentos', '<', \App\Support\Botica\ComprobanteWhatsApp::MAX_INTENTOS);
                  });
            })
            ->where(function ($q) {
                // 'enviando' vencido = un proceso que murió a medio envío. Se
                // recupera pasada la ventana; antes, no, porque lo más
                // probable es que siga vivo esperando a Evolution.
                $q->where('estado', 'pendiente')
                  ->orWhere(function ($w) {
                      $w->where('estado', 'enviando')
                        ->where('updated_at', '<', now()->subMinutes(self::MINUTOS_RESERVA));
                  });
            })
            // Acotable a propósito: el despacho inmediato de un aviso urgente
            // no puede arrastrar la cola entera de las demás boticas, que sí
            // debe salir con su pausa entre mensajes.
            ->when($soloEmpresa !== null, fn ($q) => $q->where('company_id', $soloEmpresa))
            ->when($soloAviso !== null, fn ($q) => $q->where('aviso', $soloAviso))
            // Las empresas que procesa el pod Go (Procesador): su cola la
            // drena él. La reserva atómica de abajo ya impide el doble envío;
            // esto impide además que PHP mande por un camino que no es el
            // elegido en la pantalla.
            ->when($excluirEmpresas !== [], fn ($q) => $q->whereNotIn('company_id', $excluirEmpresas))
            ->orderBy('id')->limit($limite)->get();

        $enviados = 0; $fallidos = 0; $total = count($filas); $i = 0;

        foreach ($filas as $f) {
            // ── Reserva atómica ──────────────────────────────────────────
            //
            // Sin esto, dos drenados simultáneos leen la MISMA fila como
            // pendiente y los dos la mandan: el destinatario recibe el mensaje
            // duplicado y en la tabla solo queda una fila enviada, así que el
            // duplicado es invisible desde el sistema.
            //
            // No es hipotético: el 2026-08-27 a las 13:00:00 coincidieron el
            // corte de retiros DIGEMID y la pasada 'continuo' de cada diez
            // minutos, y el retiro salió dos veces con el texto idéntico.
            // Coinciden por diseño —una es diaria a en punto y la otra cae en
            // los múltiplos de diez—, y el mismo choque puede darse entre el
            // cron y el despacho inmediato de un reclamo.
            //
            // El candado ES la condición del UPDATE: Postgres bloquea la fila
            // mientras la actualiza, así que de dos procesos solo uno la ve
            // todavía en el estado de partida. El otro actualiza cero filas y
            // se aparta. No hace falta transacción ni SELECT ... FOR UPDATE.
            $reservada = DB::table('whatsapp_queue')
                ->where('id', $f->id)
                ->where('estado', $f->estado)          // el estado con que se leyó
                ->update(['estado' => 'enviando', 'updated_at' => now()]);

            if ($reservada === 0) continue;            // otro proceso se la llevó

            // Avisos v2 — «No molestar» / «Silenciar 1 hora»: se suelta la
            // reserva sin gastar intento y sale en la primera pasada fuera de
            // la ventana. Sin la app, retener() es siempre false.
            if (V2::retener((int) $f->company_id, (string) $f->aviso)) {
                DB::table('whatsapp_queue')->where('id', $f->id)
                    ->update(['estado' => 'pendiente', 'updated_at' => now()]);
                continue;
            }

            $i++;
            // Se comprueba el interruptor AQUÍ y no solo al encolar: entre una
            // cosa y otra pueden pasar horas, y el dueño pudo apagarlo.
            if (! WhatsApp::config((int) $f->company_id)['enabled']) {
                DB::table('whatsapp_queue')->where('id', $f->id)
                    ->update(['estado' => 'descartado', 'error' => 'WhatsApp apagado para la empresa', 'updated_at' => now()]);
                continue;
            }
            // Piloto: lo automático solo sale a los números de prueba. Lo que
            // escribe una persona desde el sistema («respuesta») sale siempre.
            if ($f->aviso !== 'respuesta' && WhatsApp::fueraDePiloto((int) $f->company_id, (string) $f->numero)) {
                DB::table('whatsapp_queue')->where('id', $f->id)
                    ->update(['estado' => 'descartado', 'error' => 'Piloto: solo se envía a los números de prueba', 'updated_at' => now()]);
                continue;
            }

            $nota = null;
            $inter = ! empty($f->interactivo) ? json_decode((string) $f->interactivo, true) : null;
            if (is_array($inter) && ! empty($inter['foto']['producto_id'])) {
                // Tarjeta de catálogo: foto con su texto debajo. Si la foto no sale, sale el texto solo.
                [$ok, $error] = \App\Support\Botica\Bot\Foto::enviar((int) $f->company_id, $f->numero, (int) $inter['foto']['producto_id'], (string) $f->texto);
                if (! $ok) {
                    $nota = 'Foto no enviada, salió como texto: ' . $error;
                    [$ok, $error] = WhatsApp::enviar((int) $f->company_id, $f->numero, $f->texto);
                }
            } elseif (is_array($inter) && ! empty($inter['medio']['ruta'])) {
                // Foto o video de un guion del bot (Bot\Guion), con su pie. Si el archivo no sale y hay pie, sale el pie
                // como texto; sin pie, queda como fallo y se reintenta (el almacén pudo no responder).
                $pie = trim((string) ($inter['medio']['pie'] ?? ''));
                [$ok, $error] = \App\Support\Botica\Bot\Guion::enviarMedio((int) $f->company_id, $f->numero, $inter['medio'], $pie);
                if (! $ok && $pie !== '') {
                    $nota = 'Archivo del guion no enviado, salió el pie como texto: ' . $error;
                    [$ok, $error] = WhatsApp::enviar((int) $f->company_id, $f->numero, $pie);
                } elseif (! $ok) {
                    $error = 'Archivo del guion no enviado: ' . $error;
                }
            } elseif (is_array($inter) && ! empty($inter['comprobante']['sale_id'])) {
                // PDF de la venta (ComprobanteWhatsApp): si la venta se anuló o el número no sirve, no se reintenta.
                $r = \App\Support\Botica\ComprobanteWhatsApp::enviar((int) $f->company_id, (string) $f->numero, $inter['comprobante']);
                if ($r['descartar']) {
                    DB::table('whatsapp_queue')->where('id', $f->id)
                        ->update(['estado' => 'descartado', 'error' => substr((string) $r['error'], 0, 300), 'updated_at' => now()]);
                    continue;
                }
                [$ok, $error, $nota] = [$r['ok'], $r['error'], $r['nota']];
            } elseif (is_array($inter)) {
                // Botones primero; si el servidor los rechaza, el mismo menú
                // sale numerado en texto — responder «2» funciona igual.
                [$ok, $error] = WhatsApp::enviarInteractivo((int) $f->company_id, $f->numero, $inter);
                if (! $ok) {
                    $nota = 'Botones no aceptados, salió como texto: ' . $error;
                    [$ok, $error] = WhatsApp::enviar((int) $f->company_id, $f->numero, $f->texto);
                }
            } else {
                [$ok, $error] = WhatsApp::enviar((int) $f->company_id, $f->numero, $f->texto);
            }

            if ($ok) {
                $enviados++;
                DB::table('whatsapp_queue')->where('id', $f->id)->update([
                    'estado' => 'enviado', 'enviado_at' => now(),
                    'error' => $nota !== null ? substr($nota, 0, 300) : null, 'updated_at' => now(),
                ]);
            } else {
                $fallidos++;
                $intentos = (int) $f->intentos + 1;
                $tope = $f->aviso === \App\Support\Botica\ComprobanteWhatsApp::AVISO
                    ? \App\Support\Botica\ComprobanteWhatsApp::MAX_INTENTOS : self::MAX_INTENTOS;
                DB::table('whatsapp_queue')->where('id', $f->id)->update([
                    'estado'   => $intentos >= $tope ? 'error' : 'pendiente',
                    'intentos' => $intentos,
                    'error'    => substr((string) $error, 0, 300),
                    'updated_at' => now(),
                ]);
                Log::warning("WhatsApp: no enviado a {$f->numero} ({$f->aviso}): {$error}");
            }

            // La pausa va ENTRE mensajes: si esta era la última reservada, no
            // se duerme de más. Se compara contra lo leído, que es el techo.
            if ($i < $total && ($minSeg > 0 || $maxSeg > 0)) {
                sleep(random_int($minSeg, max($minSeg, $maxSeg)));
            } elseif ($i < $total && $pausaMaxMs > 0) {
                // Pausa corta con jitter (milisegundos) para las ráfagas del bot: varios mensajes seguidos sin ningún
                // espacio parecen un envío automático. Tras una foto o un video se espera un poco más (tardan en subir).
                $conMedio = is_array($inter) && (isset($inter['medio']) || isset($inter['foto']));
                $min = $pausaMinMs + ($conMedio ? 500 : 0);
                $max = max($min, $pausaMaxMs + ($conMedio ? 700 : 0));
                usleep(random_int($min, $max) * 1000);
            }
        }
        return ['enviados' => $enviados, 'fallidos' => $fallidos];
    }

    /** Pausa entre los mensajes de una misma respuesta del bot (ms): ~1 s, algo más tras una foto o un video. */
    public const PAUSA_BOT_MS = [1000, 1700];

    /**
     * Drena las respuestas del bot con una pausa de ~1 s entre mensajes, para que una ráfaga (el menú, un guion de
     * fotos) no se vea como envío masivo (21-10: WhatsApp cerró la sesión del número). La pausa va ENTRE mensajes.
     *
     * @return array{enviados:int, fallidos:int}
     */
    public static function drenarBot(int $limite, ?int $companyId = null): array
    {
        return self::drenar($limite, 0, 0, $companyId, 'bot', [], self::PAUSA_BOT_MS[0], self::PAUSA_BOT_MS[1]);
    }

    /**
     * ¿Se le puede escribir a este cliente?
     *
     * Solo mira la baja. El consentimiento inicial es cosa de quien encola:
     * este método responde «no ha pedido la baja», no «aceptó».
     */
    public static function clientePermiteWhatsApp(int $customerId): bool
    {
        if (! Schema::hasTable('customers') || ! Schema::hasColumn('customers', 'whatsapp_opt_out')) return true;
        $c = DB::table('customers')->where('id', $customerId)->first();
        return $c ? ! (bool) ($c->whatsapp_opt_out ?? false) : false;
    }

    /** Marca la baja a partir de un número. Devuelve cuántos clientes se marcaron. */
    public static function darDeBaja(int $companyId, string $numero): int
    {
        if (! Schema::hasTable('customers') || ! Schema::hasColumn('customers', 'whatsapp_opt_out')) return 0;
        $n = WhatsApp::normalizar($numero);
        if (! $n) return 0;

        // El teléfono guardado puede estar con guiones o sin código de país, así
        // que se compara por los últimos 9 dígitos, que es lo que no cambia.
        $cola = substr($n, -9);
        $ids = DB::table('customers')->where('company_id', $companyId)
            ->whereRaw("regexp_replace(coalesce(phone,''), '[^0-9]', '', 'g') LIKE ?", ['%' . $cola])
            ->pluck('id');

        if ($ids->isEmpty()) return 0;
        DB::table('customers')->whereIn('id', $ids)
            ->update(['whatsapp_opt_out' => true, 'whatsapp_opt_out_at' => now()]);
        return $ids->count();
    }
}
