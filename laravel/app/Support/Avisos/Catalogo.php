<?php
namespace App\Support\Avisos;

use App\Support\GlobalSetting;
use App\Support\WhatsApp;

/**
 * Catálogo de avisos.
 *
 * Registrar uno nuevo = añadir su clase a CLASES. Nada más: la pantalla de
 * configuración, el botón de probar y el comando programado lo recogen solos.
 *
 * El interruptor de cada aviso vive por empresa, con el mismo patrón que el
 * resto del sistema:  aviso.c{empresa}.{clave}
 */
class Catalogo
{
    /**
     * Se listan a mano y no por escaneo de directorio: el orden ES el de la
     * pantalla, y un escaneo lo dejaría al azar del sistema de archivos.
     */
    public const CLASES = [
        // ── Al dueño: seguridad y cumplimiento ──────────────────────────
        \App\Support\Avisos\PanicoAviso::class,
        \App\Support\Avisos\ReclamoEntranteAviso::class,
        \App\Support\Avisos\MensajeEntranteAviso::class,
        \App\Support\Avisos\RetiroDigemidAviso::class,
        \App\Support\Avisos\AlertaDigemidAviso::class,
        \App\Support\Avisos\ControladoSinRecetaAviso::class,
        \App\Support\Avisos\SunatRechazoAviso::class,
        \App\Support\Avisos\SunatSinEnviarAviso::class,

        // ── Al dueño: cómo va el negocio ────────────────────────────────
        \App\Support\Avisos\MediodiaAviso::class,

        // ── Al dueño: dinero ────────────────────────────────────────────
        \App\Support\Avisos\CajaAviso::class,
        \App\Support\Avisos\DescuadreCajaAviso::class,
        \App\Support\Avisos\CuentasPorPagarAviso::class,
        \App\Support\Avisos\SubidaPrecioProveedorAviso::class,
        \App\Support\Avisos\CotizacionPorVencerAviso::class,
        \App\Support\Avisos\ComisionRecargasAviso::class,
        \App\Support\Avisos\MetaCumplidaAviso::class,

        // ── Al dueño: inventario y operación ────────────────────────────
        \App\Support\Avisos\VencimientosAviso::class,
        \App\Support\Avisos\QuiebreStockAviso::class,
        \App\Support\Avisos\SensibleLuzAviso::class,
        \App\Support\Avisos\FraudeAviso::class,
        \App\Support\Avisos\SesionCaidaAviso::class,

        // ── Al dueño: servicio técnico (INNOMAX) ────────────────────────
        // Va al final del bloque del dueño y no en otro sitio porque solo tiene
        // sentido donde hay proyectos entregados; en una botica la tabla
        // innomax_proyectos no existe y el aviso no manda nada —lo dice su
        // propio botón «Probar» en vez de inventar un ejemplo—.
        \App\Support\Avisos\MantenimientoAnualAviso::class,

        // ── Al cliente: exigen consentimiento y respetan la baja ────────
        \App\Support\Avisos\RecompraAviso::class,
        \App\Support\Avisos\SustitutoQuiebreAviso::class,
        \App\Support\Avisos\CobranzaAviso::class,
        \App\Support\Avisos\ComprobanteAviso::class,
        \App\Support\Avisos\RespuestaReclamoAviso::class,
    ];

    /**
     * Avisos cuya CONFIGURACIÓN vive en una pantalla del plan micro.
     *
     * El botón de pánico necesita sus contactos de emergencia, y el antifraude
     * sus umbrales y eventos. Esas dos pantallas solo existen en el menú micro,
     * así que en la versión completa el aviso se podría encender pero no
     * configurar: un interruptor que no hace nada y que además promete
     * seguridad. Se ofrece solo donde se puede configurar.
     */
    private const SOLO_MICRO = ['panico', 'fraude'];

    /**
     * Clases del catálogo aplicables a ESTE entorno.
     *
     * Se filtra por existencia —para poder desplegar por partes— y por
     * disponibilidad de su configuración.
     */
    public static function clases(): array
    {
        $enMicro = (bool) env('MICRO_POD');

        return array_values(array_filter(self::CLASES, function ($c) use ($enMicro) {
            if (! class_exists($c)) return false;
            if (! $enMicro && in_array($c::clave(), self::SOLO_MICRO, true)) return false;
            return true;
        }));
    }

    public static function settingKey(int $companyId, string $clave): string
    {
        return "aviso.c{$companyId}.{$clave}";
    }

    /** ¿Está encendido para esta empresa? Si nunca se tocó, manda su valor por defecto. */
    public static function activo(int $companyId, string $clave): bool
    {
        foreach (self::clases() as $c) {
            if ($c::clave() !== $clave) continue;
            $v = GlobalSetting::get(self::settingKey($companyId, $clave));
            if ($v === null || $v === '') return $c::porDefecto();
            return (bool) filter_var($v, FILTER_VALIDATE_BOOLEAN);
        }
        return false;
    }

    public static function activar(int $companyId, string $clave, bool $on): void
    {
        GlobalSetting::set(self::settingKey($companyId, $clave), $on ? '1' : '0');
    }

    public static function porClave(string $clave): ?string
    {
        foreach (self::clases() as $c) {
            if ($c::clave() === $clave) return $c;
        }
        return null;
    }

    /** Lo que consume la pantalla de configuración. */
    public static function listar(int $companyId): array
    {
        $out = [];
        foreach (self::clases() as $c) {
            $out[] = [
                'clave'       => $c::clave(),
                'titulo'      => $c::titulo(),
                'descripcion' => $c::descripcion(),
                'publico'     => $c::publico(),
                'frecuencia'  => $c::frecuencia(),
                'activo'      => self::activo($companyId, $c::clave()),
            ];
        }
        return $out;
    }

    /**
     * Estado general del canal, para que la pantalla pueda explicar por qué no
     * sale nada: un aviso encendido con la sesión caída no manda, y sin este
     * dato el boticario cree que el interruptor no sirve.
     */
    public static function estadoCanal(int $companyId): array
    {
        $cfg = WhatsApp::config($companyId);
        return [
            'configurado' => $cfg['configurado'],
            'habilitado'  => $cfg['enabled'],
            'instancia'   => $cfg['instance'],
            'destino'     => WhatsApp::destino($companyId),
            'sesion'      => $cfg['configurado'] && $cfg['enabled'] ? WhatsApp::estado($companyId) : 'sin_revisar',
            // Servidor en uso ('node' | 'go'): con él la pantalla dice CUÁL no
            // responde en vez de pedir que se vincule un teléfono que sí lo está.
            'motor'       => $cfg['configurado'] ? WhatsApp::motorDe((string) $cfg['instance']) : null,
        ];
    }
}
