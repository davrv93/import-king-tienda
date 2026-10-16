<?php

namespace App\Support\Avisos;

use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Quién PROCESA WhatsApp en esta instalación: Laravel (PHP) o el pod (Go).
 *
 * «Procesar» es evaluar el catálogo de avisos, drenar la cola y atender los
 * mensajes entrantes. No confundir con el SERVIDOR de WhatsApp (Evolution API
 * de Node o evolution-go, `whatsapp.motor.{instancia}`): el servidor es por
 * dónde sale el mensaje; el procesador es quién decide qué sale.
 *
 * UNA SOLA FUENTE DE VERDAD, la misma que lee el pod
 * (esqueleto-demo/pod/interno/whatsapp/procesador.go):
 *
 *   - `whatsapp.despachador_go` = '1' → la pantalla eligió Go; cualquier otra
 *     cosa (o nada) → PHP. La escribe la pantalla (PUT /avisos/procesador).
 *   - `whatsapp.despachador_go.latido` = {"t": unix, ...} → lo escribe el pod
 *     cada minuto mientras su despachador está en marcha (WHATSAPP_EN_GO=1).
 *     WHATSAPP_EN_GO ya no decide QUIÉN procesa: sólo habilita que el pod
 *     PUEDA hacerlo.
 *
 * El reparto es POR INSTANCIA de WhatsApp y exacto en los dos lados:
 *
 *   Go procesa la instancia I  ⇔  eligió Go  ∧  el pod late  ∧  el servidor de I es evolution-go
 *
 * La tercera condición no es un adorno: el pod sólo sabe hablar con
 * evolution-go, así que una botica cuyo servidor es el Node la procesa PHP
 * aunque la pantalla diga Go. La segunda es la que impide el silencio: si el
 * pod se cae (o nunca arrancó con la capa), su latido envejece y en tres
 * minutos PHP retoma solo — sin que nadie toque nada.
 *
 * Así nunca procesan los dos (el pod sólo trabaja con la bandera en '1' y
 * sobre instancias Go; Laravel se aparta exactamente de esas) ni ninguno (lo
 * que el pod no toma, lo toma PHP).
 */
class Procesador
{
    public const CLAVE        = 'whatsapp.despachador_go';
    public const CLAVE_LATIDO = 'whatsapp.despachador_go.latido';

    /** Tres latidos perdidos (el pod late cada minuto) y PHP retoma. */
    public const LATIDO_MAX_SEG = 180;

    /** Marca de un webhook que ya pasó por el otro procesador: se atiende aquí sin volver a decidir. */
    public const CABECERA_REENVIO = 'X-Pjg-Reenviado';

    /** 'go' | 'php' — lo que eligió la pantalla. */
    public static function elegido(): string
    {
        try {
            return GlobalSetting::get(self::CLAVE) === '1' ? 'go' : 'php';
        } catch (\Throwable $e) {
            return 'php';
        }
    }

    public static function fijar(string $procesador): void
    {
        GlobalSetting::set(self::CLAVE, $procesador === 'go' ? '1' : '0');
    }

    /**
     * El último latido del pod: ['t' => unix, 'reenvia_php' => bool] o null si
     * nunca latió (instancia sin pod, o pod sin la capa de WhatsApp).
     */
    public static function latido(): ?array
    {
        try {
            $crudo = trim((string) GlobalSetting::get(self::CLAVE_LATIDO, ''));
        } catch (\Throwable $e) {
            return null;
        }
        if ($crudo === '') return null;
        if (ctype_digit($crudo)) return ['t' => (int) $crudo, 'reenvia_php' => false];
        $d = json_decode($crudo, true);
        if (! is_array($d) || ! isset($d['t']) || ! is_numeric($d['t'])) return null;
        return ['t' => (int) $d['t'], 'reenvia_php' => ! empty($d['reenvia_php'])];
    }

    /** Segundos desde el último latido; null si nunca latió. */
    public static function segundosDesdeLatido(): ?int
    {
        $l = self::latido();
        return $l === null ? null : max(0, time() - $l['t']);
    }

    /** ¿El pod está vivo y con la capa de WhatsApp en marcha? */
    public static function podVivo(): bool
    {
        $s = self::segundosDesdeLatido();
        return $s !== null && $s <= self::LATIDO_MAX_SEG;
    }

    /** Eligió Go y el pod responde: el pod procesa las instancias Go. */
    public static function goActivo(): bool
    {
        return self::elegido() === 'go' && self::podVivo();
    }

    /**
     * El servidor de una instancia a efectos del reparto. Lo guardado por la
     * pantalla manda (y es idéntico en los dos lados porque vive en la base);
     * sin nada guardado, el mismo cálculo por .env que usa el envío.
     */
    public static function motorReparto(string $instancia): string
    {
        $g = WhatsApp::motorGuardado($instancia);
        return $g !== '' ? $g : WhatsApp::motorDe($instancia);
    }

    /** ¿Esta instancia la procesa el pod? */
    public static function instanciaEnGo(string $instancia): bool
    {
        return trim($instancia) !== '' && self::goActivo() && self::motorReparto($instancia) === 'go';
    }

    /** ¿Los avisos de esta empresa (su instancia principal) los procesa el pod? */
    public static function empresaEnGo(int $companyId): bool
    {
        if ($companyId <= 0 || ! self::goActivo()) return false;
        return self::instanciaEnGo((string) WhatsApp::config($companyId)['instance']);
    }

    /**
     * Empresas cuya cola NO debe drenar PHP: las que tienen filas pendientes y
     * las procesa el pod. Vacío si Go no está activo.
     *
     * @return int[]
     */
    public static function empresasEnGoConCola(): array
    {
        if (! self::goActivo()) return [];
        try {
            if (! Schema::hasTable('whatsapp_queue')) return [];
            $ids = DB::table('whatsapp_queue')->whereIn('estado', ['pendiente', 'enviando'])
                ->distinct()->pluck('company_id');
        } catch (\Throwable $e) {
            return [];
        }
        $out = [];
        foreach ($ids as $id) {
            if (self::empresaEnGo((int) $id)) $out[] = (int) $id;
        }
        return $out;
    }

    /**
     * ¿Le queda trabajo al despacho de PHP? Lo usa Kernel.php para no lanzar
     * un proceso por nada: false sólo si Go está activo y TODAS las empresas
     * activas con el canal encendido son del pod.
     */
    public static function phpTieneTrabajo(): bool
    {
        if (! self::goActivo()) return true;
        try {
            foreach (DB::table('companies')->where('is_active', true)->pluck('id') as $id) {
                $cfg = WhatsApp::config((int) $id);
                if ($cfg['enabled'] && ! self::instanciaEnGo((string) $cfg['instance'])) return true;
            }
        } catch (\Throwable $e) {
            return true;   // sin certeza, PHP trabaja: el silencio es peor
        }
        return false;
    }

    // ═════════════════════════════════════════════════════════════════════
    // Webhook: el que lo recibe y no es quien procesa, lo pasa al otro
    // ═════════════════════════════════════════════════════════════════════

    private static function urlPod(): string
    {
        return rtrim((string) (config('services.pod_interno.url') ?: env('POD_INTERNO_URL', '')), '/');
    }

    /**
     * Reenvía un entrante al pod si esa instancia la procesa Go. Devuelve true
     * si el pod lo recibió (quien llama contesta 200 y no hace nada más) y
     * false si hay que atenderlo aquí.
     *
     * Sin doble proceso: el pod atiende lo reenviado sin volver a decidir
     * (cabecera) y aquí no se atiende lo que el pod aceptó. Sin silencio: si
     * el pod no contesta al conectar, lo atiende PHP. La única ambigüedad —el
     * pod recibió pero no alcanzó a contestar— se resuelve dándolo por
     * entregado: el pod escribe el 200 antes de trabajar, así que agotar el
     * plazo significa que lo tiene, y atenderlo aquí también sería contestarle
     * dos veces al cliente.
     */
    public static function reenviarEntrante(Request $request, string $token): bool
    {
        if ($request->headers->has(self::CABECERA_REENVIO)) return false;
        if (! self::goActivo()) return false;

        $d = $request->all();
        $instancia = trim((string) ($d['instance'] ?? $d['instanceName'] ?? ''));
        if ($instancia === '' || ! self::instanciaEnGo($instancia)) return false;

        $base = self::urlPod();
        if ($base === '') return false;   // sin ruta al pod, mejor PHP que nadie

        try {
            $r = Http::withHeaders([self::CABECERA_REENVIO => 'php', 'Accept' => 'application/json'])
                ->connectTimeout(3)->timeout(10)
                ->withOptions(['allow_redirects' => false, 'http_errors' => false])
                ->withBody((string) $request->getContent(), 'application/json')
                ->post($base . '/api/public/whatsapp/entrante/' . rawurlencode($token));
        } catch (ConnectionException $e) {
            if (stripos($e->getMessage(), 'Operation timed out') !== false) {
                Log::warning('WhatsApp entrante: el pod tardó en contestar; se da por entregado.');
                return true;
            }
            Log::warning('WhatsApp entrante: el pod no contestó al reenvío; lo atiende PHP.');
            return false;
        } catch (\Throwable $e) {
            Log::warning('WhatsApp entrante: reenvío al pod falló; lo atiende PHP.');
            return false;
        }
        // 501 = el pod no lleva la capa de WhatsApp: no lo atendió.
        return $r->status() >= 200 && $r->status() < 300;
    }

    // ═════════════════════════════════════════════════════════════════════
    // Lo que ve la pantalla
    // ═════════════════════════════════════════════════════════════════════

    /**
     * Estado para GET /avisos/procesador. `efectivo` es quién procesa DE
     * VERDAD a esta empresa ahora mismo; si no coincide con `elegido`,
     * `motivo` dice por qué con palabras de la botica.
     */
    public static function estado(int $companyId): array
    {
        $elegido   = self::elegido();
        $segundos  = self::segundosDesdeLatido();
        $latido    = self::latido();
        $vivo      = self::podVivo();
        $instancia = (string) WhatsApp::config($companyId)['instance'];
        $servidor  = self::motorReparto($instancia);
        $efectivo  = self::empresaEnGo($companyId) ? 'go' : 'php';

        $motivo = null;
        $avisos = [];
        if ($elegido === 'go' && $efectivo === 'php') {
            if ($segundos === null) {
                $motivo = 'El motor Go no está instalado en esta instancia, así que los avisos los sigue procesando PHP.';
            } elseif (! $vivo) {
                $motivo = 'El motor Go no da señales desde hace ' . self::haceTexto($segundos)
                    . '. Para no dejarte sin avisos, PHP los procesa hasta que vuelva.';
            } elseif ($servidor !== 'go') {
                $motivo = 'Esta botica usa el servidor Evolution API y el motor Go solo sabe hablar con Evolution Go. '
                    . 'Mientras no cambies el servidor, los avisos los procesa PHP.';
            }
        }
        if ($efectivo === 'go' && self::urlPod() === '') {
            $avisos[] = 'Los mensajes que lleguen a PHP no se pueden pasar al motor Go (falta POD_INTERNO_URL): esos los atiende PHP.';
        }
        if ($elegido === 'php' && $latido !== null && $vivo && empty($latido['reenvia_php'])) {
            $avisos[] = 'Los mensajes que lleguen directo al motor Go no se pueden pasar a PHP (falta WHATSAPP_PHP_URL en el pod): esos los sigue atendiendo Go.';
        }

        return [
            'elegido'       => $elegido,
            'efectivo'      => $efectivo,
            'servidor'      => $servidor,
            'pod'           => [
                'instalado'      => $segundos !== null || self::urlPod() !== '',
                'disponible'     => $vivo,
                'latido_hace'    => $segundos,
            ],
            'alcance'       => 'instalacion',
            'motivo'        => $motivo,
            'avisos'        => $avisos,
        ];
    }

    private static function haceTexto(int $s): string
    {
        if ($s < 120) return "{$s} segundos";
        if ($s < 7200) return intdiv($s, 60) . ' minutos';
        if ($s < 172800) return intdiv($s, 3600) . ' horas';
        return intdiv($s, 86400) . ' días';
    }
}
