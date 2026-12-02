<?php

namespace App\Support\Botica\Bot;

use App\Support\GlobalSetting;

/**
 * Datos del negocio que el bot necesita y NUNCA saca del modelo de IA
 * (modelo de venta §9: «precios, cuentas y fechas siempre desde la
 * configuración»). Un solo JSON por empresa en `bot_ik.c{id}.json`; el
 * interruptor general vive aparte en `bot_ik.c{id}.enabled` (apagado hasta que
 * el dueño lo encienda).
 *
 * Todo dato que falta se dice: `faltantes()` devuelve qué le falta a una
 * modalidad, y el motor, en vez de inventar, deriva al asesor.
 */
class Config
{
    /** Lo que trae una empresa que nunca tocó la pantalla. Sin cifras inventadas: vacío = «no configurado». */
    public static function vacia(): array
    {
        $cuenta = ['banco' => '', 'titular' => '', 'cuenta' => '', 'cci' => '', 'yape' => '', 'plin' => ''];
        return [
            'negocio' => [
                'nombre' => 'Imports King',
                'tienda_url' => '',
                'direccion_recojo' => '',
                'horario' => '',
                'grupo_link' => '',
                'minimo_mayorista' => 0,     // 0 = sin definir (modelo §13.2)
                'descuento_desde' => 10000,   // única regla de descuento confirmada
            ],
            'pagos' => $cuenta,
            'preventa' => $cuenta + [
                'abierta' => false, 'campana' => '', 'llegada' => '', 'porcentaje' => 0,
                'fecha_pago_total' => '', 'fecha_cierre' => '', 'cuenta_distinta' => false,
            ],
            'consolidado' => $cuenta + [
                'abierto' => false, 'proveedor' => '', 'cierre' => '', 'catalogo_url' => '',
                'recargo_usd' => '', 'unidades_por_dni' => 4, 'cuenta_distinta' => false,
            ],
            'remate' => ['activo' => false, 'texto' => ''],
            // Pausa de viernes 18:00 a sábado 18:00 (hora de Lima): sin envíos ni atención.
            'pausa' => ['activa' => true, 'desde_dia' => 5, 'desde_hora' => '18:00', 'hasta_dia' => 6, 'hasta_hora' => '18:00', 'mensaje' => ''],
            // `agente`: false (apagado), true (el agente con herramientas decide) o 'sombra' (corre y deja traza, responde el motor). Ver README «Agente con herramientas».
            // `aprendizaje`: el análisis nocturno con Gemini de lo que el bot no entendió (Bot\Aprendizaje). Apagado por defecto: manda
            // textos enmascarados de clientes a Gemini, así que el dueño lo enciende a propósito.
            'ia' => ['activa' => true, 'agente' => false, 'aprendizaje' => false, 'conocimiento' => false, 'conocimiento_modo' => 'literal', 'conocimiento_umbral' => 0.72],
            'derivacion' => ['avisar' => true],
        ];
    }

    public static function activo(int $cid): bool
    {
        return (string) GlobalSetting::get("bot_ik.c{$cid}.enabled") === '1';
    }

    public static function encender(int $cid, bool $on): void
    {
        GlobalSetting::set("bot_ik.c{$cid}.enabled", $on ? '1' : '0');
    }

    /** La configuración guardada, completada con los valores por defecto. */
    public static function de(int $cid): array
    {
        $guardada = json_decode((string) GlobalSetting::get("bot_ik.c{$cid}.json"), true);
        return self::mezclar(self::vacia(), is_array($guardada) ? $guardada : []);
    }

    /**
     * Guarda (parcial o completa) y devuelve la configuración resultante. Solo
     * se aceptan las claves conocidas, con su tipo; lo demás se ignora.
     */
    public static function guardar(int $cid, array $entrada): array
    {
        $nueva = self::mezclar(self::de($cid), self::limpiar($entrada));
        GlobalSetting::set("bot_ik.c{$cid}.json", json_encode($nueva, JSON_UNESCAPED_UNICODE));
        return $nueva;
    }

    /**
     * Qué le falta a una modalidad para poder hablar de ella con cifras
     * propias: ['preventa' => ['porcentaje', 'fecha_cierre']]. Vacío = completa.
     *
     * @param  'preventa'|'consolidado'|'stock'|'pagos'|'remate' $que
     * @return string[]
     */
    public static function faltantes(int $cid, string $que): array
    {
        return self::faltantesDe(self::de($cid), $que);
    }

    /** Lo mismo que faltantes() sobre una configuración ya leída (la usan las plantillas). */
    public static function faltantesDe(array $c, string $que): array
    {
        $falta = [];
        $pide = function (array $campos, array $seccion) use (&$falta) {
            foreach ($campos as $k) {
                $v = $seccion[$k] ?? '';
                if ($v === '' || $v === 0 || $v === null) $falta[] = $k;
            }
        };
        switch ($que) {
            case 'pagos':
                $pide(['titular'], $c['pagos']);
                if (self::vacio($c['pagos'], ['cuenta', 'cci', 'yape', 'plin'])) $falta[] = 'cuenta_o_yape';
                break;
            case 'stock':
                $pide(['tienda_url'], $c['negocio']);
                break;
            case 'preventa':
                if (! $c['preventa']['abierta']) return ['abierta'];
                $pide(['campana', 'llegada', 'porcentaje', 'fecha_pago_total', 'fecha_cierre'], $c['preventa']);
                if (self::vacio(self::cuentaDe($c, 'preventa'), ['cuenta', 'cci', 'yape', 'plin'])) $falta[] = 'cuenta_o_yape';
                break;
            case 'consolidado':
                if (! $c['consolidado']['abierto']) return ['abierto'];
                $pide(['proveedor', 'cierre', 'catalogo_url', 'recargo_usd', 'unidades_por_dni'], $c['consolidado']);
                break;
            case 'remate':
                if (! $c['remate']['activo']) return ['activo'];
                $pide(['texto'], $c['remate']);
                break;
        }
        return $falta;
    }

    /** Modo del agente con herramientas: 'on' | 'sombra' | 'off' (Bot\Agente, ficha resources/bot/agente.md). */
    public static function agente(array $cfg): string
    {
        $v = $cfg['ia']['agente'] ?? false;
        if ($v === 'sombra') return 'sombra';
        return filter_var($v, FILTER_VALIDATE_BOOLEAN) ? 'on' : 'off';
    }

    /** La cuenta que va en la plantilla de pago de una modalidad (la propia si la campaña usa una distinta). */
    public static function cuentaDe(array $config, string $modalidad = 'pagos'): array
    {
        $s = $config[$modalidad] ?? [];
        $propia = $modalidad !== 'pagos' && ! empty($s['cuenta_distinta']);
        return $propia ? array_intersect_key($s, array_flip(['banco', 'titular', 'cuenta', 'cci', 'yape', 'plin'])) : $config['pagos'];
    }

    // ═════════════════════════ Utilitarios ═════════════════════════

    private static function vacio(array $s, array $claves): bool
    {
        foreach ($claves as $k) if (trim((string) ($s[$k] ?? '')) !== '') return false;
        return true;
    }

    /** Mezcla recursiva: `$b` pisa a `$a` solo en claves que `$a` ya conoce. */
    private static function mezclar(array $a, array $b): array
    {
        foreach ($a as $k => $v) {
            if (! array_key_exists($k, $b)) continue;
            $a[$k] = is_array($v) ? (is_array($b[$k]) ? self::mezclar($v, $b[$k]) : $v) : $b[$k];
        }
        return $a;
    }

    /** Fuerza el tipo de cada clave conocida y recorta; descarta lo desconocido. */
    private static function limpiar(array $in, ?array $molde = null): array
    {
        $molde ??= self::vacia();
        $out = [];
        foreach ($molde as $k => $v) {
            if (! array_key_exists($k, $in)) continue;
            $x = $in[$k];
            if (is_array($v)) { $out[$k] = is_array($x) ? self::limpiar($x, $v) : $v; continue; }
            if ($k === 'agente') { $out[$k] = $x === 'sombra' ? 'sombra' : filter_var($x, FILTER_VALIDATE_BOOLEAN); continue; }   // tres estados
            if ($k === 'conocimiento_modo') { $out[$k] = in_array($x, ['literal', 'redactado'], true) ? $x : 'literal'; continue; }
            if ($k === 'conocimiento_umbral') { $out[$k] = max(0.4, min(0.95, (float) $x)); continue; }
            if (is_bool($v)) { $out[$k] = filter_var($x, FILTER_VALIDATE_BOOLEAN); continue; }
            if (is_int($v)) { $out[$k] = max(0, min(1000000, (int) $x)); continue; }
            $t = trim(preg_replace('/\s+/u', ' ', (string) $x));
            if (str_ends_with((string) $k, '_url') || $k === 'grupo_link') {
                $t = preg_match('#^https://[^\s]+$#i', $t) ? mb_substr($t, 0, 300) : '';
            } elseif (in_array($k, ['desde_hora', 'hasta_hora'], true)) {
                $t = preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $t) ? $t : (string) $v;
            } elseif (in_array($k, ['texto', 'mensaje'], true)) {
                $t = mb_substr(trim((string) $x), 0, 1500);
            } else {
                $t = mb_substr($t, 0, 200);
            }
            $out[$k] = $t;
        }
        return $out;
    }
}
