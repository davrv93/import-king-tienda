<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Vinculación del número de INNOMAX desde su propia página de demostración.
 *
 * POR QUÉ EXISTE, HABIENDO YA UNA PANTALLA DE VINCULACIÓN. La que existe vive
 * dentro del sistema autenticado y resuelve la empresa por la sesión del
 * usuario. La demostración de INNOMAX se sirve como página suelta en
 * /innomax/, sin login, así que necesita su propia puerta.
 *
 * ES UNA PUERTA ESTRECHA A PROPÓSITO:
 *
 *   · Solo actúa sobre LA empresa de INNOMAX, nunca sobre otra. La empresa no
 *     viene en la petición: se resuelve en el servidor por su slug. Aceptarla
 *     como parámetro convertiría esto en un mando a distancia para desvincular
 *     el WhatsApp de cualquier botica.
 *   · Exige una clave que el usuario teclea. Crear instancias de WhatsApp es
 *     caro y ruidoso; sin clave, un script deja el servidor lleno de sesiones
 *     muertas.
 *   · La clave se guarda HASHEADA, y se compara con hash_equals. Comparar con
 *     == filtra información por el tiempo que tarda en fallar.
 *
 * NO devuelve nunca la clave de la API de Evolution: esa no sale del backend.
 */
class InnomaxPublicController extends Controller
{
    /** El slug manda; la empresa NO se acepta por parámetro. */
    private const SLUG = 'innomax';

    private const CLAVE_KEY = 'innomax.demo_clave_hash';

    // ═════════════════════════════════════════════════════════════════════
    // Puerta
    // ═════════════════════════════════════════════════════════════════════

    private function empresa(): ?int
    {
        try {
            if (! Schema::hasTable('companies')) return null;
            $id = DB::table('companies')->where('slug', self::SLUG)->value('id');
            return $id ? (int) $id : null;
        } catch (\Throwable $e) {
            return null;
        }
    }

    /**
     * ¿La clave es la buena?
     *
     * LA CLAVE SE SIEMBRA EN EL SERVIDOR, NUNCA DESDE LA WEB. La primera
     * versión de este método registraba la primera clave que llegara, para
     * ahorrarle al usuario entrar por SSH. Es una idea pésima en una ruta
     * abierta a internet: el primero en llamar se queda con la puerta, y el
     * primero en llamar puede ser cualquiera que escanee el dominio. Pasó en
     * la propia prueba —una clave de descarte quedó fijada como la buena— y
     * eso fue con alguien mirando.
     *
     * Sin clave sembrada, la puerta está CERRADA para todos. Es el único
     * estado por defecto seguro.
     */
    private function claveOk(Request $request): bool
    {
        $dada = trim((string) $request->input('clave', ''));
        if ($dada === '') return false;

        $hash = trim((string) GlobalSetting::get(self::CLAVE_KEY));
        if ($hash === '') {
            Log::warning('INNOMAX: intento de acceso con la clave de la demostración sin sembrar.');
            return false;
        }

        return password_verify($dada, $hash);
    }

    private function noAutorizado()
    {
        // Mismo mensaje tanto si la clave es mala como si no hay empresa: a
        // quien tantea no se le dice cuál de las dos cosas falló.
        return response()->json(['ok' => false, 'message' => 'Clave incorrecta.'], 401);
    }

    // ═════════════════════════════════════════════════════════════════════
    // Estado
    // ═════════════════════════════════════════════════════════════════════

    /** GET — cómo está la vinculación ahora mismo. */
    public function estado(Request $request)
    {
        $cid = $this->empresa();
        if (! $cid || ! $this->claveOk($request)) return $this->noAutorizado();

        return response()->json($this->foto($cid));
    }

    /**
     * POST — crea la instancia y devuelve el QR.
     *
     * El número es OBLIGATORIO, y no por capricho: Evolution solo entrega el
     * código de ocho caracteres —la vía para quien no puede escanear— si la
     * instancia nació asociada a un número. Crearla sin él obliga a rehacerla
     * más adelante, y rehacerla corta la sesión ya conectada.
     */
    public function vincular(Request $request)
    {
        $cid = $this->empresa();
        if (! $cid || ! $this->claveOk($request)) return $this->noAutorizado();
        if (! WhatsApp::configurado()) {
            return response()->json(['ok' => false, 'message' => 'Este servidor no tiene WhatsApp configurado.'], 422);
        }

        $crudo  = trim((string) $request->input('numero', ''));
        $numero = WhatsApp::normalizar($crudo);
        if (! $numero) {
            return response()->json([
                'ok' => false,
                'message' => $crudo === ''
                    ? 'Escribe el celular con el que vas a escanear.'
                    : "«{$crudo}» no es un celular válido. Escríbelo con código de país (51) o los 9 dígitos que empiezan en 9.",
            ], 422);
        }

        $instancia = $this->instancia($cid);
        $info = $this->info($instancia);

        // Ya conectada: no se toca. Recrear una instancia viva corta la sesión
        // y obliga a volver a escanear, que es justo lo que nadie espera al
        // pulsar un botón que dice «vincular».
        if ($info['estado'] === 'open') {
            return response()->json(array_merge($this->foto($cid), [
                'ok' => true,
                'message' => 'Ya está vinculada. Si quieres cambiar de número, desvincula primero.',
            ]));
        }

        // Si existe pero no está conectada, se borra antes de recrear: dejar la
        // vieja produce dos instancias con el mismo nombre en distinto estado.
        // (En evolution-go, además, una instancia creada con otro token no nos
        // responde nunca: ver WhatsApp::crearInstancia().)
        if ($info['existe']) {
            WhatsApp::eliminarInstancia($instancia);
        }

        [$okAlta, $errAlta] = WhatsApp::crearInstancia($instancia, $numero);
        if (! $okAlta) {
            Log::warning("INNOMAX: no se pudo crear la instancia: {$errAlta}");
            return response()->json(['ok' => false, 'message' => 'No se pudo crear la vinculación: ' . $errAlta], 502);
        }

        // Suscribir la instancia RECIÉN creada a los mensajes entrantes. Va
        // aquí, pegado a la creación, porque borrar y recrear la instancia
        // —lo que se acaba de hacer para poder mostrar un QR nuevo— se lleva
        // por delante el webhook anterior. Sin esto, el bot queda mudo: la
        // pantalla dice «vinculado» y el número contesta, pero los mensajes
        // nunca llegan al backend y no aparece ningún error.
        [$whOk, $whErr] = WhatsApp::registrarWebhook($instancia);

        // El destino de los avisos se deja apuntando al mismo número mientras
        // no se configure otro: sin destino, los avisos se encolan y nadie los
        // recibe, que es un fallo silencioso.
        GlobalSetting::set(WhatsApp::settingKey($cid, 'destino'), $numero);
        GlobalSetting::set(WhatsApp::settingKey($cid, 'enabled'), '1');

        return response()->json(array_merge($this->foto($cid), [
            'ok'      => true,
            'message' => 'Escanea el código con WhatsApp desde el celular ' . $numero . '.',
            // Se avisa en la respuesta en vez de fallar: la vinculación sí
            // funcionó y cortar aquí obligaría a repetirla entera. Pero
            // callarlo dejaría un bot mudo pareciendo sano.
            'aviso'   => $whOk ? null : 'La vinculación quedó lista, pero el bot no podrá recibir mensajes: ' . $whErr,
        ]));
    }

    /** POST — suelta el número. */
    public function desvincular(Request $request)
    {
        $cid = $this->empresa();
        if (! $cid || ! $this->claveOk($request)) return $this->noAutorizado();

        $instancia = $this->instancia($cid);
        WhatsApp::eliminarInstancia($instancia);
        GlobalSetting::set(WhatsApp::settingKey($cid, 'enabled'), '0');

        return response()->json(array_merge($this->foto($cid), [
            'ok' => true, 'message' => 'Número desvinculado.',
        ]));
    }

    /** POST — enciende o apaga el bot para INNOMAX. */
    public function bot(Request $request)
    {
        $cid = $this->empresa();
        if (! $cid || ! $this->claveOk($request)) return $this->noAutorizado();

        GlobalSetting::set("bot.c{$cid}.enabled", $request->boolean('activo') ? '1' : '0');
        return response()->json(array_merge($this->foto($cid), ['ok' => true]));
    }

    // ═════════════════════════════════════════════════════════════════════

    private function instancia(int $cid): string
    {
        $guardada = trim((string) GlobalSetting::get(WhatsApp::settingKey($cid, 'instance')));
        return $guardada !== '' ? $guardada : self::SLUG;
    }

    /**
     * Estado de la instancia. «No existe» no es un fallo.
     *
     * La lógica vive en WhatsApp porque el Node dice «no existe» con un 404 y
     * evolution-go con un 401 (la instancia se identifica por su token).
     */
    private function info(string $instancia): array
    {
        return WhatsApp::infoInstancia($instancia);
    }

    /**
     * Foto completa del estado, que es lo que devuelven las cuatro rutas.
     *
     * El QR se pide SIEMPRE que no esté conectada: Evolution lo rota cada 40-60
     * segundos, así que uno cacheado se enseña muerto y el usuario escanea en
     * vano hasta que se cansa.
     */
    private function foto(int $cid): array
    {
        $instancia = $this->instancia($cid);
        $info = $this->info($instancia);

        $qr = null; $codigo = null; $numero = null;

        if ($info['existe'] && $info['estado'] !== 'open') {
            $q = WhatsApp::qr($instancia);
            if ($q['ok']) {
                $qr     = $q['base64'];
                $codigo = $q['pairingCode'];
            }
        }
        if ($info['estado'] === 'open') {
            $numero = WhatsApp::destino($cid);
        }

        return [
            'ok'          => true,
            'instancia'   => $instancia,
            'estado'      => $info['estado'],
            'conectado'   => $info['estado'] === 'open',
            'qr'          => $qr,
            'codigo'      => $codigo,
            'numero'      => $numero,
            'bot_activo'  => (bool) filter_var((string) GlobalSetting::get("bot.c{$cid}.enabled"), FILTER_VALIDATE_BOOLEAN),
            // La huella permite a la página saber si el QR cambió sin
            // compararlo entero: son 20 KB de base64 en cada sondeo.
            'huella'      => $qr ? substr(md5($qr), 0, 10) : null,
        ];
    }
}
