<?php

namespace App\Support\Avisos;

use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * «Avisos por WhatsApp v2» — las reglas del canal que la v1 no tenía.
 *
 * ES UNA APP DEL HUB, NO UN REEMPLAZO. Con `avisos-whatsapp-v2` instalada y
 * activa, el webhook aplica estas reglas y la pantalla muestra la v2; con la
 * app pausada o desinstalada, TODO vuelve a comportarse exactamente como la
 * v1: cada método de aquí devuelve el valor neutro («deja pasar», «no tapes»,
 * «no hay menú») en cuanto {@see activa()} dice que no. Los datos —lista
 * blanca, nodos, facturas por revisar— se conservan: reactivar la app los
 * encuentra donde se dejaron.
 *
 * Mismo patrón que {@see \App\Support\Innomax\Pase}: una licencia leída con
 * caché de 30 s, porque se consulta en el webhook (ruta caliente) y el estado
 * de una app del hub no cambia a mitad de una conversación.
 */
class V2
{
    public const SLUG = 'avisos-whatsapp-v2';

    /** Minutos que dura el paso del menú en el que está cada número. */
    private const SESION_MINUTOS = 30;

    /**
     * Avisos que NUNCA se retienen por «No molestar»: la conversación en curso
     * (bot, venta, respuesta de una persona) y lo que no puede esperar a
     * mañana. Un pánico que sale a las 7:00 no sirvió de nada.
     */
    private const URGENTES = [
        'bot', 'venta_wa', 'comprobante', 'respuesta', 'panico', 'fraude',
        'sunat_rechazo', 'sesion_caida',
    ];

    public const TIPOS_ACCION = ['texto', 'submenu', 'stock', 'horario', 'ubicacion', 'humano', 'pedido'];
    public const QUIEN_VE = ['todos', 'clientes', 'equipo'];
    public const DIAS = ['lu', 'ma', 'mi', 'ju', 'vi', 'sa', 'do'];

    // ═════════════════════════════════════════════════════════════════════
    // Licencia
    // ═════════════════════════════════════════════════════════════════════

    public static function activa(int $companyId): bool
    {
        if ($companyId <= 0) return false;

        return (bool) Cache::remember("avisos-v2:{$companyId}", 30, function () use ($companyId) {
            try {
                if (! Schema::hasTable('core_app_installations')) return false;
                return DB::table('core_app_installations')
                    ->where('company_id', $companyId)
                    ->where('app_slug', self::SLUG)
                    ->where('status', 'active')
                    ->exists();
            } catch (\Throwable $e) {
                return false;   // fail-closed: sin certeza, la v1 tal cual
            }
        });
    }

    // ═════════════════════════════════════════════════════════════════════
    // Reglas (un solo JSON por empresa en system_settings)
    // ═════════════════════════════════════════════════════════════════════

    /** Lo que trae una empresa que nunca tocó la pantalla: igual que la v1. */
    public static function porDefecto(): array
    {
        $dias = [];
        foreach (self::DIAS as $d) {
            $dias[$d] = ['on' => $d !== 'do', 'abre' => '08:00', 'cierra' => $d === 'sa' ? '14:00' : '21:00'];
        }

        return [
            'modo_entrantes'   => 'todos',          // todos | clientes | lista
            'adjuntos'         => ['imagen' => true, 'audio' => true, 'documento' => true, 'video' => false],
            'retencion_dias'   => 90,
            'censurar'         => false,
            'no_guardar_texto' => false,
            'horario'          => [
                'activo'  => false,
                'dias'    => $dias,
                'mensaje' => 'Ya cerramos por hoy. Te respondemos mañana desde las 8:00. 🙏',
            ],
            'menu_activo'      => false,
            'menu_saludo'      => '',
            'menu_formato'     => 'texto',          // texto | botones
            'facturas_modo'    => 'revisar',        // revisar | directo
            'no_molestar'      => ['activo' => false, 'desde' => '22:00', 'hasta' => '07:00'],
            'silenciar_hasta'  => null,
        ];
    }

    private static function clave(int $companyId): string
    {
        return "whatsapp.c{$companyId}.v2";
    }

    public static function reglas(int $companyId): array
    {
        $base = self::porDefecto();
        try {
            $crudo = GlobalSetting::get(self::clave($companyId));
            $guardado = is_string($crudo) && $crudo !== '' ? json_decode($crudo, true) : null;
        } catch (\Throwable $e) {
            $guardado = null;
        }
        if (! is_array($guardado)) return $base;

        // Mezcla a dos niveles: una clave nueva que se agregue mañana aparece
        // con su valor de fábrica en las empresas que guardaron antes.
        foreach ($guardado as $k => $v) {
            if (! array_key_exists($k, $base)) continue;
            $base[$k] = is_array($base[$k]) && is_array($v) ? array_replace_recursive($base[$k], $v) : $v;
        }
        return $base;
    }

    /**
     * Valida y guarda. Lanza \InvalidArgumentException con un mensaje para el
     * usuario cuando la combinación no tiene sentido.
     */
    public static function guardarReglas(int $companyId, array $entrada): array
    {
        $r = self::reglas($companyId);

        if (isset($entrada['modo_entrantes']) && in_array($entrada['modo_entrantes'], ['todos', 'clientes', 'lista'], true)) {
            $r['modo_entrantes'] = $entrada['modo_entrantes'];
        }
        if (isset($entrada['adjuntos']) && is_array($entrada['adjuntos'])) {
            foreach (array_keys($r['adjuntos']) as $t) {
                if (array_key_exists($t, $entrada['adjuntos'])) $r['adjuntos'][$t] = (bool) $entrada['adjuntos'][$t];
            }
        }
        if (isset($entrada['retencion_dias'])) {
            $dias = (int) $entrada['retencion_dias'];
            if (! in_array($dias, [30, 90, 365], true)) throw new \InvalidArgumentException('La retención va de 30 días, 90 días o 1 año.');
            $r['retencion_dias'] = $dias;
        }
        foreach (['censurar', 'no_guardar_texto', 'menu_activo'] as $b) {
            if (array_key_exists($b, $entrada)) $r[$b] = (bool) $entrada[$b];
        }
        if (isset($entrada['menu_saludo'])) $r['menu_saludo'] = mb_substr(trim((string) $entrada['menu_saludo']), 0, 300);
        if (isset($entrada['menu_formato']) && in_array($entrada['menu_formato'], ['texto', 'botones'], true)) {
            $r['menu_formato'] = $entrada['menu_formato'];
        }
        if (isset($entrada['facturas_modo']) && in_array($entrada['facturas_modo'], ['revisar', 'directo'], true)) {
            $r['facturas_modo'] = $entrada['facturas_modo'];
        }

        if (isset($entrada['horario']) && is_array($entrada['horario'])) {
            $h = $entrada['horario'];
            if (array_key_exists('activo', $h)) $r['horario']['activo'] = (bool) $h['activo'];
            if (isset($h['mensaje'])) $r['horario']['mensaje'] = mb_substr(trim((string) $h['mensaje']), 0, 400);
            foreach (self::DIAS as $d) {
                $x = $h['dias'][$d] ?? null;
                if (! is_array($x)) continue;
                if (array_key_exists('on', $x)) $r['horario']['dias'][$d]['on'] = (bool) $x['on'];
                foreach (['abre', 'cierra'] as $k) {
                    if (isset($x[$k])) {
                        if (! preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', (string) $x[$k])) {
                            throw new \InvalidArgumentException('Las horas van en formato 24 h, como 08:00 o 21:30.');
                        }
                        $r['horario']['dias'][$d][$k] = (string) $x[$k];
                    }
                }
            }
            if ($r['horario']['activo'] && trim($r['horario']['mensaje']) === '') {
                throw new \InvalidArgumentException('Escribe la respuesta de fuera de horario: sin ella el cliente no recibe nada.');
            }
        }

        if (isset($entrada['no_molestar']) && is_array($entrada['no_molestar'])) {
            $n = $entrada['no_molestar'];
            if (array_key_exists('activo', $n)) $r['no_molestar']['activo'] = (bool) $n['activo'];
            foreach (['desde', 'hasta'] as $k) {
                if (isset($n[$k])) {
                    if (! preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', (string) $n[$k])) {
                        throw new \InvalidArgumentException('Las horas de «No molestar» van en formato 24 h.');
                    }
                    $r['no_molestar'][$k] = (string) $n[$k];
                }
            }
        }
        if (array_key_exists('silenciar_minutos', $entrada)) {
            $min = (int) $entrada['silenciar_minutos'];
            $r['silenciar_hasta'] = $min > 0 ? now()->addMinutes(min($min, 24 * 60))->toIso8601String() : null;
        }

        // No guardar el texto y a la vez tener un bot que lee es prometer dos
        // cosas incompatibles: el bot de ventas y la sesión del bot de
        // servicio guardan lo que el cliente escribe en sus propias tablas.
        if ($r['no_guardar_texto'] && (self::hayBotQueLee($companyId) || $r['menu_activo'])) {
            throw new \InvalidArgumentException('Con el bot o el menú encendidos no se puede dejar de guardar el texto: el bot necesita leerlo. Apágalos primero.');
        }

        GlobalSetting::set(self::clave($companyId), json_encode($r, JSON_UNESCAPED_UNICODE));
        return $r;
    }

    public static function hayBotQueLee(int $companyId): bool
    {
        $on = fn ($k) => filter_var((string) GlobalSetting::get($k), FILTER_VALIDATE_BOOLEAN);
        if ($on("bot.c{$companyId}.enabled")) return true;
        try {
            return class_exists(\App\Support\Botica\VentaBot::class) && \App\Support\Botica\VentaBot::activo($companyId);
        } catch (\Throwable $e) {
            return false;
        }
    }

    // ═════════════════════════════════════════════════════════════════════
    // Quién escribe
    // ═════════════════════════════════════════════════════════════════════

    private static function digitos($n): string
    {
        return preg_replace('/\D/', '', (string) $n);
    }

    /** El titular y los números autorizados: el equipo nunca se filtra. */
    public static function esEquipo(int $companyId, string $numero): bool
    {
        $n = self::digitos($numero);
        if ($n === '') return false;
        $titular = WhatsApp::destino($companyId);
        if ($titular && self::digitos($titular) === $n) return true;
        try {
            return Schema::hasTable('whatsapp_contactos') && DB::table('whatsapp_contactos')
                ->where('company_id', $companyId)->where('numero', $n)->where('activo', true)->exists();
        } catch (\Throwable $e) {
            return false;
        }
    }

    public static function enListaBlanca(int $companyId, string $numero): bool
    {
        $n = self::digitos($numero);
        if ($n === '' || ! Schema::hasTable('whatsapp_lista_blanca')) return false;
        $variantes = [$n];
        if (strlen($n) === 11 && str_starts_with($n, '51')) $variantes[] = substr($n, 2);
        if (strlen($n) === 9) $variantes[] = '51' . $n;
        return DB::table('whatsapp_lista_blanca')->where('company_id', $companyId)->whereIn('numero', $variantes)->exists();
    }

    /**
     * ¿Se atiende a este número? Devuelve null si sí, o el motivo corto por el
     * que se descarta (queda en el buzón para la bitácora).
     */
    public static function motivoDescarte(int $companyId, string $numero, ?int $customerId): ?string
    {
        if (! self::activa($companyId)) return null;
        $modo = self::reglas($companyId)['modo_entrantes'];
        if ($modo === 'todos' || self::esEquipo($companyId, $numero)) return null;
        if (self::enListaBlanca($companyId, $numero)) return null;
        if ($modo === 'clientes' && $customerId) return null;
        return $modo === 'clientes' ? 'fuera_de_cartera' : 'fuera_de_lista';
    }

    public static function adjuntoPermitido(int $companyId, string $tipo): bool
    {
        if (! self::activa($companyId)) return true;
        $a = self::reglas($companyId)['adjuntos'];
        return array_key_exists($tipo, $a) ? (bool) $a[$tipo] : true;
    }

    /** Lo que se guarda en el buzón (el bot recibe siempre el texto original). */
    public static function textoParaGuardar(int $companyId, string $texto): string
    {
        if (! self::activa($companyId) || $texto === '') return $texto;
        $r = self::reglas($companyId);
        if ($r['no_guardar_texto']) return '[mensaje recibido]';
        return $r['censurar'] ? self::censurar($texto) : $texto;
    }

    /**
     * Tapa tarjetas (13-19 dígitos que pasan Luhn), DNI y claves dichas por
     * chat. Se prefiere tapar de más un número largo que dejar una tarjeta a
     * la vista de todo el equipo en la bandeja.
     */
    public static function censurar(string $texto): string
    {
        $texto = preg_replace_callback('/\b\d(?:[ -]?\d){12,18}\b/', function ($m) {
            $d = preg_replace('/\D/', '', $m[0]);
            return self::luhn($d) ? '•••• ' . substr($d, -4) : $m[0];
        }, $texto);
        $texto = preg_replace('/\b(dni|d\.n\.i\.?|documento)(\s*(?:n[°ºo.]?|:)?\s*)\d{8}\b/iu', '$1$2••••••••', $texto);
        $texto = preg_replace('/\b(clave|contraseña|contrasena|password|pin)(\s*(?:es|:)?\s*)\S+/iu', '$1$2••••', $texto);
        return $texto;
    }

    private static function luhn(string $d): bool
    {
        $s = 0; $alt = false;
        for ($i = strlen($d) - 1; $i >= 0; $i--) {
            $n = (int) $d[$i];
            if ($alt) { $n *= 2; if ($n > 9) $n -= 9; }
            $s += $n; $alt = ! $alt;
        }
        return strlen($d) >= 13 && $s % 10 === 0;
    }

    // ═════════════════════════════════════════════════════════════════════
    // Horario y «No molestar» (hora de Lima: el servidor corre en UTC)
    // ═════════════════════════════════════════════════════════════════════

    private static function enRango(string $ahora, string $desde, string $hasta): bool
    {
        // «22:00 → 07:00» cruza la medianoche: se lee como dos tramos.
        return $desde <= $hasta ? ($ahora >= $desde && $ahora < $hasta) : ($ahora >= $desde || $ahora < $hasta);
    }

    /** Mensaje a responder si el bot está fuera de horario, o null. */
    public static function fueraDeHorario(int $companyId): ?string
    {
        if (! self::activa($companyId)) return null;
        $h = self::reglas($companyId)['horario'];
        if (empty($h['activo'])) return null;

        $lima = now('America/Lima');
        $dia = self::DIAS[((int) $lima->format('N')) - 1];
        $cfg = $h['dias'][$dia] ?? null;
        if (! $cfg || empty($cfg['on'])) return (string) $h['mensaje'];
        return self::enRango($lima->format('H:i'), $cfg['abre'], $cfg['cierra']) ? null : (string) $h['mensaje'];
    }

    /** ¿Se retiene este aviso ahora? Lo retenido sale en la pasada siguiente. */
    public static function retener(int $companyId, string $aviso): bool
    {
        if (in_array($aviso, self::URGENTES, true) || ! self::activa($companyId)) return false;
        $r = self::reglas($companyId);
        if (! empty($r['silenciar_hasta']) && strtotime((string) $r['silenciar_hasta']) > time()) return true;
        $nm = $r['no_molestar'];
        return ! empty($nm['activo']) && self::enRango(now('America/Lima')->format('H:i'), $nm['desde'], $nm['hasta']);
    }

    // ═════════════════════════════════════════════════════════════════════
    // Conversaciones: bot ↔ persona
    // ═════════════════════════════════════════════════════════════════════

    /**
     * ¿La lleva una persona? Caduca sola: si el bot la derivó y nadie la tomó,
     * a las 2 h vuelve al bot; si una persona la tomó a mano, a las 12 h. Sin
     * caducidad, un «devolver» olvidado deja a ese cliente sin bot para siempre.
     */
    public static function conversacionTomada(int $companyId, string $numero): bool
    {
        if (! self::activa($companyId) || ! Schema::hasTable('whatsapp_conversaciones')) return false;
        $c = DB::table('whatsapp_conversaciones')
            ->where('company_id', $companyId)->where('numero', self::digitos($numero))
            ->where('estado', 'humano')->first();
        if (! $c) return false;
        $horas = $c->tomada_por ? 12 : 2;
        return $c->tomada_at && strtotime((string) $c->tomada_at) > time() - $horas * 3600;
    }

    public static function tomar(int $companyId, string $numero, ?int $userId): void
    {
        if (! Schema::hasTable('whatsapp_conversaciones')) return;
        DB::table('whatsapp_conversaciones')->updateOrInsert(
            ['company_id' => $companyId, 'numero' => self::digitos($numero)],
            ['estado' => 'humano', 'tomada_por' => $userId, 'tomada_at' => now(), 'updated_at' => now(), 'created_at' => now()]
        );
        Cache::forget(self::claveSesion($companyId, $numero));
    }

    public static function devolver(int $companyId, string $numero): void
    {
        if (! Schema::hasTable('whatsapp_conversaciones')) return;
        DB::table('whatsapp_conversaciones')
            ->where('company_id', $companyId)->where('numero', self::digitos($numero))
            ->update(['estado' => 'bot', 'tomada_por' => null, 'updated_at' => now()]);
    }

    // ═════════════════════════════════════════════════════════════════════
    // Menú de nodos
    // ═════════════════════════════════════════════════════════════════════

    /** Los ocho de fábrica: lo que cualquier botica contesta diez veces al día. */
    public static function nodosDeFabrica(): array
    {
        return [
            ['etiqueta' => 'Consultar stock de un producto', 'tipo_accion' => 'stock',     'parametros' => []],
            ['etiqueta' => 'Hacer un pedido',                'tipo_accion' => 'pedido',    'parametros' => ['texto' => 'Escríbeme qué necesitas y te lo preparo. 🛒']],
            ['etiqueta' => 'Horario de atención',            'tipo_accion' => 'horario',   'parametros' => []],
            ['etiqueta' => 'Cómo llegar',                    'tipo_accion' => 'ubicacion', 'parametros' => ['texto' => '', 'mapa' => '']],
            ['etiqueta' => 'Delivery',                       'tipo_accion' => 'texto',     'parametros' => ['texto' => '']],
            ['etiqueta' => 'Formas de pago',                 'tipo_accion' => 'texto',     'parametros' => ['texto' => 'Aceptamos efectivo, Yape, Plin y tarjeta.']],
            ['etiqueta' => 'Tengo una receta',               'tipo_accion' => 'humano',    'parametros' => ['texto' => 'Mándanos la foto de la receta y un químico farmacéutico te responde. 📋']],
            ['etiqueta' => 'Hablar con una persona',         'tipo_accion' => 'humano',    'parametros' => ['texto' => 'Te paso con una persona del equipo. 🙋']],
        ];
    }

    /** Siembra los de fábrica UNA vez: si el dueño los borra todos, no vuelven. */
    public static function sembrarNodos(int $companyId): void
    {
        if (! Schema::hasTable('whatsapp_menu_nodos')) return;
        $bandera = "whatsapp.c{$companyId}.v2.menu_sembrado";
        if (GlobalSetting::get($bandera) === '1') return;
        if (! DB::table('whatsapp_menu_nodos')->where('company_id', $companyId)->exists()) {
            foreach (self::nodosDeFabrica() as $i => $n) {
                DB::table('whatsapp_menu_nodos')->insert([
                    'company_id'  => $companyId,
                    'padre_id'    => null,
                    'orden'       => $i + 1,
                    'etiqueta'    => $n['etiqueta'],
                    'tipo_accion' => $n['tipo_accion'],
                    'parametros'  => json_encode($n['parametros'], JSON_UNESCAPED_UNICODE),
                    'quien_ve'    => 'todos',
                    // Los que dependen de un dato que la botica no ha escrito
                    // (dirección, zona de delivery) nacen apagados: un nodo que
                    // responde vacío es peor que no ofrecerlo.
                    'activo'      => ! in_array($n['tipo_accion'], ['ubicacion'], true) && ! ($n['tipo_accion'] === 'texto' && ($n['parametros']['texto'] ?? '') === ''),
                    'created_at'  => now(),
                    'updated_at'  => now(),
                ]);
            }
        }
        GlobalSetting::set($bandera, '1');
    }

    private static function claveSesion(int $companyId, string $numero): string
    {
        // La vista previa usa «preview:<usuario>»: no son dígitos y no puede
        // chocar con la sesión de un número real.
        $id = str_starts_with($numero, 'preview:') ? $numero : self::digitos($numero);
        return "wa2:ses:{$companyId}:" . $id;
    }

    public static function reiniciarSesion(int $companyId, string $numero): void
    {
        Cache::forget(self::claveSesion($companyId, $numero));
    }

    private static function hijos(int $companyId, ?int $padre, bool $equipo, bool $cliente): array
    {
        if (! Schema::hasTable('whatsapp_menu_nodos')) return [];
        return DB::table('whatsapp_menu_nodos')
            ->where('company_id', $companyId)->where('activo', true)
            ->when($padre === null, fn ($q) => $q->whereNull('padre_id'), fn ($q) => $q->where('padre_id', $padre))
            ->orderBy('orden')->orderBy('id')->get()
            ->filter(fn ($n) => $n->quien_ve === 'todos'
                || ($n->quien_ve === 'equipo' && $equipo)
                || ($n->quien_ve === 'clientes' && ($cliente || $equipo)))
            ->values()->all();
    }

    public static function renderMenu(int $companyId, array $nodos, bool $anidado, string $nombre = '', ?string $titulo = null): string
    {
        $l = [self::encabezado($companyId, $nombre, $titulo), ''];
        foreach ($nodos as $i => $n) $l[] = '*' . ($i + 1) . '.* ' . $n->etiqueta;
        if ($anidado) $l[] = '*0.* Volver al inicio';
        $l[] = '';
        $l[] = '_Responde con el número de la opción._';
        return implode("\n", $l);
    }

    private static function encabezado(int $companyId, string $nombre, ?string $titulo): string
    {
        if ($titulo !== null) return "*{$titulo}*";
        $saludo = trim((string) self::reglas($companyId)['menu_saludo']);
        return $saludo !== '' ? $saludo : ('Hola' . ($nombre !== '' ? " {$nombre}" : '') . ' 👋 ¿En qué te ayudo?');
    }

    private static function conBotones(int $companyId): bool
    {
        return (self::reglas($companyId)['menu_formato'] ?? 'texto') === 'botones';
    }

    /** Id que viaja en el botón: lo devuelve WhatsApp al tocarlo. */
    public const ID_MENU = 'wa2:menu';
    public const ID_NODO = 'wa2n:';

    /**
     * El menú como respuesta. En formato «botones» sale como mensaje
     * interactivo (hasta 3 opciones: botones; 4 a 10: lista), llevando SIEMPRE
     * el texto numerado como respaldo — es lo que manda la cola si el servidor
     * rechaza los botones y lo que se lee en la bitácora. Más de 10 opciones
     * no caben en una lista de WhatsApp: salen como texto.
     *
     * @return string|array{texto:string,interactivo:array}
     */
    public static function mensajeMenu(int $companyId, array $nodos, bool $anidado, string $nombre = '', ?string $titulo = null)
    {
        $texto = self::renderMenu($companyId, $nodos, $anidado, $nombre, $titulo);
        $opciones = array_map(fn ($n) => ['id' => self::ID_NODO . $n->id, 'titulo' => $n->etiqueta], $nodos);
        if ($anidado) $opciones[] = ['id' => self::ID_MENU, 'titulo' => '↩️ Volver al inicio'];
        if (! self::conBotones($companyId) || count($opciones) > 10) return $texto;

        return ['texto' => $texto, 'interactivo' => [
            'titulo'   => $titulo ?? 'Menú',
            'cuerpo'   => self::encabezado($companyId, $nombre, $titulo === null ? null : $titulo),
            'pie'      => 'Toca una opción',
            'boton'    => 'Ver opciones',
            'opciones' => $opciones,
        ]];
    }

    /** Una respuesta final con el botón «Ver menú» debajo (formato botones). */
    private static function conVolver(int $companyId, string $texto)
    {
        if (! self::conBotones($companyId)) return $texto;
        return ['texto' => $texto . "\n\n_Escribe *menú* para volver a las opciones._", 'interactivo' => [
            'titulo' => ' ', 'cuerpo' => $texto, 'pie' => ' ',
            'opciones' => [['id' => self::ID_MENU, 'titulo' => '📋 Ver menú']],
        ]];
    }

    /**
     * El motor. Devuelve ['respuestas'=>[], 'escalar'=>bool] o null si el
     * mensaje no es para el menú (y entonces sigue el camino de la v1: bot de
     * ventas, bot de servicio o aviso al titular).
     *
     * Cada respuesta es un texto o ['texto', 'interactivo'] (botones/lista).
     * El cliente puede contestar tocando un botón (llega su id: «wa2n:12»,
     * «wa2:menu») o escribiendo el número: las dos vías llevan al mismo sitio.
     *
     * @param array $ctx  equipo, cliente (bool), nombre, otro_bot (bool), simular
     */
    public static function menuResponder(int $companyId, string $numero, string $texto, array $ctx = []): ?array
    {
        if (! self::activa($companyId) || ! Schema::hasTable('whatsapp_menu_nodos')) return null;
        // `simular` = vista previa de la pantalla: corre aunque el menú esté
        // apagado (se prueba ANTES de encenderlo) y sin efectos secundarios.
        $simular = (bool) ($ctx['simular'] ?? false);
        if (! $simular && empty(self::reglas($companyId)['menu_activo'])) return null;

        $equipo  = (bool) ($ctx['equipo'] ?? false);
        $cliente = (bool) ($ctx['cliente'] ?? false);
        $nombre  = (string) ($ctx['nombre'] ?? '');
        $otroBot = (bool) ($ctx['otro_bot'] ?? false);

        $raiz = self::hijos($companyId, null, $equipo, $cliente);
        if (! $raiz) return null;

        $k = self::claveSesion($companyId, $numero);
        $ses = Cache::get($k);
        $t = mb_strtolower(trim($texto));
        $guardar = fn (array $s) => Cache::put($k, $s, now()->addMinutes(self::SESION_MINUTOS));

        $pideMenu = $t === self::ID_MENU || in_array($t, ['menu', 'menú', 'inicio', 'opciones', '0'], true);

        if ($pideMenu || ! is_array($ses)) {
            $guardar(['nivel' => null, 'espera' => null]);
            return ['respuestas' => [self::mensajeMenu($companyId, $raiz, false, $nombre)], 'escalar' => false];
        }

        // Botón tocado: el id dice el nodo sin depender del nivel en que esté
        // la sesión (el cliente puede tocar un botón de un mensaje anterior).
        if (str_starts_with($t, self::ID_NODO)) {
            $id = (int) substr($t, strlen(self::ID_NODO));
            $nodo = self::nodoVisible($companyId, $id, $equipo, $cliente);
            if (! $nodo) {
                return ['respuestas' => ['Esa opción ya no está disponible.', self::mensajeMenu($companyId, $raiz, false, $nombre)], 'escalar' => false];
            }
            $ses = ['nivel' => $nodo->padre_id !== null ? (int) $nodo->padre_id : null, 'espera' => null];
            return self::ejecutar($companyId, $numero, $nodo, $ses, $guardar, $equipo, $cliente, $simular);
        }

        if (($ses['espera'] ?? null) === 'stock' && $t !== '' && ! ctype_digit($t)) {
            $guardar(['nivel' => $ses['nivel'] ?? null, 'espera' => null]);
            return ['respuestas' => [self::conVolver($companyId, self::buscarStock($companyId, $texto))], 'escalar' => false];
        }
        // En «pedido» manda el bot de ventas hasta que pidan el menú. Si la
        // botica NO tiene bot de ventas, el pedido lo toma una persona: se
        // acusa recibo, se le pasa la conversación al equipo y se avisa al
        // titular con el texto. Antes esto devolvía null y el cliente
        // escribía «Paracetamol» al vacío (visto el 25-09-2026).
        if (($ses['espera'] ?? null) === 'pedido') {
            if ($otroBot) return null;
            // Un emoji o dos letras no son un pedido: se vuelve a preguntar.
            if (! preg_match('/[\p{L}\p{N}]{3,}/u', $texto)) {
                return ['respuestas' => ['¿Qué necesitas? Escríbeme el nombre del producto 🛒'], 'escalar' => false];
            }
            $guardar(['nivel' => $ses['nivel'] ?? null, 'espera' => null]);
            if (! $simular) self::tomar($companyId, $numero, null);
            $lineas = self::stockLineas($companyId, $texto);
            $pedido = mb_substr(trim($texto), 0, 200);
            $texto  = $lineas
                ? "Esto tengo para «{$pedido}»:\n" . implode("\n", $lineas) . "\n\nUna persona del equipo te confirma el pedido en un momento 🙋"
                : "No encontré «{$pedido}» en el catálogo, pero anoté tu pedido 📝. Una persona del equipo te confirma en un momento 🙋";
            return ['respuestas' => [$texto], 'escalar' => true];
        }

        if (ctype_digit($t)) {
            $nivel = $ses['nivel'] ?? null;
            $opciones = $nivel === null ? $raiz : self::hijos($companyId, (int) $nivel, $equipo, $cliente);
            $i = (int) $t - 1;
            if (! isset($opciones[$i])) {
                return ['respuestas' => ['Esa opción no está en la lista.', self::mensajeMenu($companyId, $opciones, $nivel !== null, $nombre)], 'escalar' => false];
            }
            return self::ejecutar($companyId, $numero, $opciones[$i], $ses, $guardar, $equipo, $cliente, $simular);
        }

        if ($otroBot) return null;
        return ['respuestas' => ['No te entendí 🙈', self::mensajeMenu($companyId, $raiz, false, $nombre)], 'escalar' => false];
    }

    private static function nodoVisible(int $companyId, int $id, bool $equipo, bool $cliente): ?object
    {
        $n = DB::table('whatsapp_menu_nodos')->where('company_id', $companyId)->where('id', $id)->where('activo', true)->first();
        if (! $n) return null;
        $ve = $n->quien_ve === 'todos' || ($n->quien_ve === 'equipo' && $equipo) || ($n->quien_ve === 'clientes' && ($cliente || $equipo));
        return $ve ? $n : null;
    }

    private static function ejecutar(int $companyId, string $numero, object $nodo, array $ses, callable $guardar, bool $equipo, bool $cliente, bool $simular = false): array
    {
        $p = json_decode((string) ($nodo->parametros ?? '{}'), true) ?: [];
        $txt = trim((string) ($p['texto'] ?? ''));

        switch ($nodo->tipo_accion) {
            case 'submenu':
                $hijos = self::hijos($companyId, (int) $nodo->id, $equipo, $cliente);
                if (! $hijos) return ['respuestas' => [self::conVolver($companyId, $txt !== '' ? $txt : 'Esta sección todavía no tiene opciones.')], 'escalar' => false];
                $guardar(['nivel' => (int) $nodo->id, 'espera' => null]);
                return ['respuestas' => [self::mensajeMenu($companyId, $hijos, true, '', $nodo->etiqueta)], 'escalar' => false];

            case 'stock':
                // Sin botón: lo que sigue es que el cliente ESCRIBA el producto.
                $guardar(['nivel' => $ses['nivel'] ?? null, 'espera' => 'stock']);
                return ['respuestas' => [$txt !== '' ? $txt : '¿Qué producto buscas? Escribe el nombre. 🔎'], 'escalar' => false];

            case 'horario':
                $guardar(['nivel' => $ses['nivel'] ?? null, 'espera' => null]);
                return ['respuestas' => [self::conVolver($companyId, self::horarioTexto($companyId))], 'escalar' => false];

            case 'ubicacion':
                $guardar(['nivel' => $ses['nivel'] ?? null, 'espera' => null]);
                $mapa = trim((string) ($p['mapa'] ?? ''));
                return ['respuestas' => [self::conVolver($companyId, trim($txt . ($mapa !== '' ? "\n📍 {$mapa}" : '')) ?: 'Escríbenos y te indicamos cómo llegar.')], 'escalar' => false];

            case 'humano':
                // Sin botón: desde aquí contesta una persona, no el menú.
                if (! $simular) self::tomar($companyId, $numero, null);
                return ['respuestas' => [$txt !== '' ? $txt : 'Te paso con una persona del equipo. 🙋'], 'escalar' => true];

            case 'pedido':
                $guardar(['nivel' => $ses['nivel'] ?? null, 'espera' => 'pedido']);
                return ['respuestas' => [$txt !== '' ? $txt : 'Escríbeme qué necesitas y te lo preparo. 🛒'], 'escalar' => false];

            default: // texto
                $guardar(['nivel' => $ses['nivel'] ?? null, 'espera' => null]);
                return ['respuestas' => [self::conVolver($companyId, $txt !== '' ? $txt : 'Pronto tendremos esta información.')], 'escalar' => false];
        }
    }

    public static function horarioTexto(int $companyId): string
    {
        $h = self::reglas($companyId)['horario'];
        $nombres = ['lu' => 'Lunes', 'ma' => 'Martes', 'mi' => 'Miércoles', 'ju' => 'Jueves', 'vi' => 'Viernes', 'sa' => 'Sábado', 'do' => 'Domingo'];
        $l = ['🕘 *Horario de atención*'];
        foreach (self::DIAS as $d) {
            $x = $h['dias'][$d];
            $l[] = $nombres[$d] . ': ' . (! empty($x['on']) ? "{$x['abre']} – {$x['cierra']}" : 'cerrado');
        }
        return implode("\n", $l);
    }

    /** Stock real del catálogo. Sin coincidencias se dice, no se inventa. */
    public static function buscarStock(int $companyId, string $texto): string
    {
        try {
            if (! Schema::hasTable('products')) return 'Ahora no puedo revisar el stock. Escribe *menú* y elige hablar con una persona.';
            $lineas = self::stockLineas($companyId, $texto);
            if (! $lineas) return "No encontré «" . mb_substr(trim($texto), 0, 40) . "» en el catálogo. Prueba con otro nombre o escribe *menú*.";
            return implode("\n", $lineas);
        } catch (\Throwable $e) {
            Log::info('Avisos v2 stock: ' . $e->getMessage());
            return 'Ahora no puedo revisar el stock. Escribe *menú* y elige hablar con una persona.';
        }
    }

    /** Hasta 4 líneas «• producto — N und. · S/ precio»; vacío si no hay coincidencias. */
    public static function stockLineas(int $companyId, string $texto): array
    {
        try {
            if (! Schema::hasTable('products')) return [];
            $cols = Schema::getColumnListing('products');
            $q = DB::table('products')->where('name', 'ilike', '%' . str_replace(['%', '_'], ['\%', '\_'], trim($texto)) . '%');
            if (in_array('company_id', $cols, true)) $q->where('company_id', $companyId);
            if (in_array('is_active', $cols, true)) $q->where('is_active', true);
            $filas = $q->orderByDesc(in_array('stock', $cols, true) ? 'stock' : 'id')->limit(4)->get();
            $l = [];
            foreach ($filas as $f) {
                $stock = isset($f->stock) ? (float) $f->stock : null;
                $precio = isset($f->price) && (float) $f->price > 0 ? ' · S/ ' . number_format((float) $f->price, 2) : '';
                $l[] = '• ' . $f->name . ' — ' . ($stock === null ? 'consultar' : ($stock > 0 ? ((int) $stock) . ' und.' : 'sin stock')) . $precio;
            }
            return $l;
        } catch (\Throwable $e) {
            Log::info('Avisos v2 stock: ' . $e->getMessage());
            return [];
        }
    }

    // ═════════════════════════════════════════════════════════════════════
    // Retención de adjuntos (cron diario)
    // ═════════════════════════════════════════════════════════════════════

    /**
     * Borra el mensaje crudo de los adjuntos vencidos: sin él ya no se puede
     * volver a bajar el archivo, que es justo lo que la retención promete. El
     * registro del buzón se queda (quién escribió y cuándo).
     */
    public static function purgarAdjuntos(): int
    {
        if (! Schema::hasTable('core_app_installations') || ! Schema::hasTable('whatsapp_inbox')
            || ! Schema::hasColumn('whatsapp_inbox', 'mensaje_crudo')) return 0;

        $total = 0;
        $empresas = DB::table('core_app_installations')->where('app_slug', self::SLUG)->where('status', 'active')->pluck('company_id');
        foreach ($empresas as $cid) {
            $dias = (int) self::reglas((int) $cid)['retencion_dias'];
            $total += DB::table('whatsapp_inbox')
                ->where('company_id', $cid)->whereNotNull('mensaje_crudo')
                ->where('recibido_at', '<', now()->subDays(max(1, $dias)))
                ->update(['mensaje_crudo' => null, 'updated_at' => now()]);
        }
        return $total;
    }
}
