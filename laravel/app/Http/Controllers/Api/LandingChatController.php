<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Avisos\Cola;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Contacto desde el landing → WhatsApp del número vinculado.
 *
 * El visitante escribe en la página, sin salir de ella y sin necesitar
 * WhatsApp, y el mensaje aterriza en el teléfono que atiende el negocio.
 *
 * ES UNA RUTA ABIERTA A INTERNET, y eso manda sobre todo el diseño. Cualquiera
 * puede llamarla mil veces: si cada llamada mandara un WhatsApp, bastaría un
 * script aburrido para inundar el teléfono del dueño y, de paso, para que
 * WhatsApp restrinja el número por volumen. Por eso hay cuatro frenos, y
 * ninguno sobra:
 *
 *   1. Cepo por IP     — pocos mensajes por hora desde el mismo origen.
 *   2. Cepo global     — techo por hora para toda la instancia, que es lo que
 *                        salva el número cuando el ataque viene de mil IPs.
 *   3. Trampa (honeypot) — un campo que un humano no ve y un robot rellena.
 *   4. Anti-repetido   — el mismo texto desde la misma IP no se reenvía.
 *
 * SIEMPRE RESPONDE 200. A quien tantea no se le dice cuál de los frenos saltó:
 * decirlo es enseñarle a esquivarlo. El visitante legítimo nunca los toca.
 */
class LandingChatController extends Controller
{
    /** Mensajes por hora desde una misma IP. */
    private const TOPE_IP = 5;

    /** Mensajes por hora de TODO el landing. Freno de emergencia del número. */
    private const TOPE_GLOBAL = 60;

    private const MIN_MENSAJE = 5;
    private const MAX_MENSAJE = 800;

    public function contacto(Request $request)
    {
        try {
            // ── Trampa: campo oculto por CSS. Un humano no lo ve; un robot que
            //    rellena todo el formulario, sí. Se responde 200 para que el
            //    robot crea que funcionó y no reintente por otra vía.
            if (trim((string) $request->input('web_site', '')) !== '') {
                return $this->gracias();
            }

            $nombre  = trim((string) $request->input('nombre', ''));
            $telefono = trim((string) $request->input('telefono', ''));
            $mensaje = trim((string) $request->input('mensaje', ''));

            if (mb_strlen($mensaje) < self::MIN_MENSAJE) {
                return response()->json(['ok' => false, 'message' => 'Escribe un poco más para poder ayudarte.'], 422);
            }
            if (mb_strlen($mensaje) > self::MAX_MENSAJE) {
                $mensaje = mb_substr($mensaje, 0, self::MAX_MENSAJE);
            }

            $companyId = $this->empresaDestino();
            if (! $companyId) {
                Log::warning('Landing: no hay empresa con WhatsApp para recibir el contacto.');
                return $this->gracias();   // el visitante no tiene culpa de la configuración
            }

            $ip = (string) $request->ip();
            if ($this->frenado($companyId, $ip, $mensaje)) return $this->gracias();

            $fila = $this->guardar($companyId, $nombre, $telefono, $mensaje, $ip);
            if (! $fila) return $this->gracias();

            // Se despacha DESPUÉS de responder: el visitante ve «recibido» al
            // instante y no espera a que WhatsApp conteste.
            app()->terminating(function () use ($companyId, $nombre, $telefono, $mensaje, $fila) {
                try {
                    $destino = WhatsApp::destino($companyId);
                    if (! $destino) return;

                    Cola::encolar(
                        $companyId,
                        'landing_contacto',
                        $destino,
                        $this->texto($nombre, $telefono, $mensaje),
                        // Una huella por fila: cada contacto es uno distinto y
                        // todos tienen que llegar. El freno al abuso está
                        // arriba, no aquí.
                        'landing:' . $fila,
                        24
                    );
                    Cola::drenar(5, 0, 0, $companyId, 'landing_contacto');
                } catch (\Throwable $e) {
                    Log::warning('Landing: no se pudo avisar del contacto: ' . $e->getMessage());
                }
            });

            return $this->gracias();
        } catch (\Throwable $e) {
            Log::warning('Landing contacto: ' . $e->getMessage());
            return $this->gracias();
        }
    }

    /**
     * A qué empresa le llega. Se puede fijar a mano con la clave
     * `landing.company_id`; si no, se toma la única que tenga WhatsApp
     * encendido. Con varias encendidas y sin elección explícita NO se adivina:
     * mandarle el lead a la botica equivocada es peor que no mandarlo.
     */
    private function empresaDestino(): ?int
    {
        $fijada = trim((string) GlobalSetting::get('landing.company_id'));
        if ($fijada !== '' && ctype_digit($fijada)) return (int) $fijada;

        if (! Schema::hasTable('companies')) return null;

        $candidatas = [];
        foreach (DB::table('companies')->where('is_active', true)->pluck('id') as $id) {
            if (WhatsApp::config((int) $id)['enabled']) $candidatas[] = (int) $id;
        }
        return count($candidatas) === 1 ? $candidatas[0] : null;
    }

    /** ¿Toca frenar? Devuelve true si no hay que enviar nada. */
    private function frenado(int $companyId, string $ip, string $mensaje): bool
    {
        if (! Schema::hasTable('whatsapp_inbox')) return true;

        $desde = now()->subHour();
        $base = DB::table('whatsapp_inbox')->where('tipo', 'web')->where('created_at', '>=', $desde);

        if ((clone $base)->count() >= self::TOPE_GLOBAL) {
            Log::warning('Landing: tope global por hora alcanzado; contacto descartado.');
            return true;
        }
        if ((clone $base)->where('numero', $this->huellaIp($ip))->count() >= self::TOPE_IP) {
            return true;
        }
        // El mismo texto desde la misma IP: doble clic o insistencia. No se
        // reenvía, pero tampoco se le dice al visitante que ya lo mandó.
        if ((clone $base)->where('numero', $this->huellaIp($ip))->where('texto', $mensaje)->exists()) {
            return true;
        }
        return false;
    }

    /**
     * La IP se guarda HASHEADA y recortada, nunca en claro.
     *
     * Sirve para contar por origen, que es lo único que hace falta; guardar la
     * IP entera de quien escribe a una farmacia sería recoger un dato personal
     * que nadie necesita.
     */
    private function huellaIp(string $ip): string
    {
        return 'web-' . substr(hash_hmac('sha256', $ip, (string) config('app.key')), 0, 12);
    }

    private function guardar(int $companyId, string $nombre, string $telefono, string $mensaje, string $ip): ?int
    {
        $tel = WhatsApp::normalizar($telefono);

        try {
            return (int) DB::table('whatsapp_inbox')->insertGetId([
                'company_id' => $companyId,
                // Si dejó un teléfono válido se guarda ese, que es con lo que
                // se le puede devolver el contacto; si no, la huella de la IP.
                'numero'     => $tel ?: $this->huellaIp($ip),
                'nombre'     => $nombre !== '' ? mb_substr($nombre, 0, 120) : null,
                'texto'      => $mensaje,
                'tipo'       => 'web',
                'instancia'  => 'landing',
                'avisado'    => true,   // lo avisa este controlador, no el aviso de WhatsApp entrante
                'recibido_at'=> now(),
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        } catch (\Throwable $e) {
            Log::warning('Landing: no se pudo guardar el contacto: ' . $e->getMessage());
            return null;
        }
    }

    private function texto(string $nombre, string $telefono, string $mensaje): string
    {
        $l = [];
        $l[] = '🌐 *Consulta desde la web*';
        $l[] = $nombre !== '' ? 'De: *' . mb_substr($nombre, 0, 80) . '*' : 'De: _no dejó su nombre_';

        $tel = WhatsApp::normalizar($telefono);
        // Se dice explícitamente cuándo NO se puede responder: quien lee el
        // aviso tiene que saberlo sin ponerse a buscar el número.
        $l[] = $tel
            ? 'Teléfono: ' . $tel . '  ·  https://wa.me/' . $tel
            : 'Teléfono: _no dejó ninguno, no se le puede responder_';
        $l[] = '';
        foreach (explode("\n", $mensaje) as $linea) $l[] = '> ' . $linea;

        return implode("\n", $l);
    }

    /** Misma respuesta pase lo que pase: a quien tantea no se le da información. */
    private function gracias()
    {
        return response()->json([
            'ok' => true,
            'message' => 'Gracias, recibimos tu mensaje. Te respondemos a la brevedad.',
        ], 200);
    }
}
