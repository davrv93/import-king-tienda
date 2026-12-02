<?php

namespace App\Support\Botica\Bot;

use Illuminate\Support\Facades\DB;

/**
 * Flujos de preguntas del dueño (Conocimiento del bot, fase 4): conversaciones con opciones numeradas que el dueño arma por pasos
 * («¿Qué perfume me recomiendas?» → «¿Para qué ocasión? 1. Diario 2. Fiesta…» → …) sin tocar código. Tabla `bot_flujos`.
 *
 * Nodos (hasta 40 por flujo):
 *   mensaje               texto (+ foto o video opcional) y luego `siguiente`.
 *   pregunta              texto + opciones numeradas 1–9, cada una con etiqueta (y otras formas de decirla) y `siguiente`. Entiende «1», «el 2»,
 *                         «opción 3», «el segundo», el texto de la opción o una forma parecida. `guardar` deja la etiqueta elegida en una variable.
 *   captura               pide un dato libre y lo guarda en una variable de la sesión del flujo; valida texto | numero | celular | dni.
 *   condicion             si la variable es igual a / contiene / es mayor o igual que un valor → rama `si`, si no → `sino`.
 *   respuesta_conocimiento responde una pregunta (FAQ) o el comienzo de un documento concreto.
 *   ir_a_flujo            sigue en otro flujo.
 *   asesor                ofrece (o pasa directo a) un asesor, con motivo.
 *   fin                   cierra y vuelve a la venta: «¿Te paso el catálogo o buscas un perfume en especial?».
 *
 * Borrador y publicar: el dueño edita el `borrador`; el flujo que atiende a los clientes es el PUBLICADO (`nodos`, `inicio`,
 * `disparadores`). Publicar valida: nodo de inicio, sin nodos huérfanos, toda opción apunta a un nodo válido, sin ciclos sin salida
 * (ni ciclos sin pausa), preguntas y capturas bien formadas, y las reglas duras de la casa en cada texto.
 *
 * Estado en la sesión (30 min desde el último mensaje): `ses['flujo'] = {clave, version, nodo, vars, reint, hasta, espera_previa}`
 * y `ses['espera'] = 'flujo'`. Dentro de un flujo la respuesta del cliente se lee primero en ese marco; la salen las palabras de salida
 * («menú», «cancelar», «asesor») y los guardarraíles duros del Motor (ver Motor::marcoActivo). Los datos que captura (nombre,
 * ciudad…) viven solo en la sesión de 30 minutos: no se guardan en la base ni se mandan a Gemini; en la traza solo van los nombres.
 */
final class Flujos
{
    public const MAX_NODOS = 40;
    public const MAX_DISPARADORES = 20;
    public const MAX_OPCIONES = 9;
    public const MAX_TEXTO = 1000;
    public const VIGENCIA_S = 1800;
    public const MAX_PASOS_TURNO = 14;
    public const MAX_SALTOS = 3;
    public const MAX_REINTENTOS = 3;
    public const TIPOS = ['mensaje', 'pregunta', 'captura', 'condicion', 'respuesta_conocimiento', 'ir_a_flujo', 'asesor', 'fin'];
    public const VALIDAR = ['texto', 'numero', 'celular', 'dni'];
    public const OPERADORES = ['igual', 'contiene', 'mayor_igual'];

    /** Lo que se le pide al cliente cuando el dato no vale, por tipo de validación (marcador {pide} de flujo.dato_invalido). */
    private const PIDE = ['texto' => 'una respuesta corta', 'numero' => 'un número', 'celular' => 'tu celular de 9 dígitos', 'dni' => 'tu DNI de 8 dígitos'];

    private static ?bool $hay = null;
    /** @var array<string,array> */
    private static array $cacheActivos = [];

    public static function disponible(): bool
    {
        try {
            return self::$hay ??= Conocimiento::tabla('bot_flujos');
        } catch (\Throwable $e) {
            return false;
        }
    }

    // ═════════════════════════ lectura ═════════════════════════

    public static function lista(int $cid): array
    {
        if (! self::disponible()) return [];
        $out = [];
        foreach (DB::table('bot_flujos')->where('company_id', $cid)->orderBy('id')->get() as $r) {
            $pub = self::publicadoDe($r);
            $bor = $r->borrador ? json_decode((string) $r->borrador, true) : null;
            $def = is_array($bor) ? $bor : $pub;
            $val = self::validar($cid, $def);
            $out[] = [
                'clave' => (string) $r->clave, 'titulo' => (string) ($def['titulo'] ?? $r->titulo), 'activo' => (bool) $r->activo, 'publicado' => $pub['nodos'] !== [], 'version' => (int) $r->version,
                'publicado_at' => $r->publicado_at ? (string) $r->publicado_at : null, 'con_borrador' => is_array($bor), 'nodos' => count($def['nodos'] ?? []), 'disparadores' => count($def['disparadores'] ?? []),
                'errores' => count($val['errores']), 'avisos' => count($val['avisos']), 'updated_at' => (string) $r->updated_at,
            ];
        }
        return $out;
    }

    /** El flujo con su versión publicada, su borrador (si hay) y la validación de lo que se está editando. */
    public static function de(int $cid, string $clave): ?array
    {
        if (! self::disponible()) return null;
        $r = DB::table('bot_flujos')->where('company_id', $cid)->where('clave', $clave)->first();
        if (! $r) return null;
        $pub = self::publicadoDe($r);
        $bor = $r->borrador ? json_decode((string) $r->borrador, true) : null;
        $edit = is_array($bor) ? $bor + ['titulo' => $pub['titulo']] : $pub;
        return [
            'clave' => (string) $r->clave, 'titulo' => (string) ($edit['titulo'] ?? $r->titulo), 'activo' => (bool) $r->activo, 'version' => (int) $r->version,
            'publicado_at' => $r->publicado_at ? (string) $r->publicado_at : null, 'publicado' => $pub, 'con_borrador' => is_array($bor),
            'editable' => ['titulo' => (string) ($edit['titulo'] ?? ''), 'disparadores' => array_values((array) ($edit['disparadores'] ?? [])), 'inicio' => $edit['inicio'] ?? null, 'nodos' => array_values((array) ($edit['nodos'] ?? []))],
            'validacion' => self::validar($cid, $edit),
            'limites' => ['nodos' => self::MAX_NODOS, 'disparadores' => self::MAX_DISPARADORES, 'opciones' => self::MAX_OPCIONES, 'texto' => self::MAX_TEXTO],
        ];
    }

    /** @return array{titulo:string,disparadores:array,inicio:?string,nodos:array} */
    private static function publicadoDe(object $r): array
    {
        return ['titulo' => (string) $r->titulo, 'disparadores' => array_values((array) (json_decode((string) $r->disparadores, true) ?: [])),
            'inicio' => $r->inicio ?: null, 'nodos' => array_values((array) (json_decode((string) $r->nodos, true) ?: []))];
    }

    /** El flujo PUBLICADO y ACTIVO, listo para el motor (nodos por id), o null. */
    public static function activo(int $cid, string $clave): ?array
    {
        if (! self::disponible()) return null;
        $r = DB::table('bot_flujos')->where('company_id', $cid)->where('clave', $clave)->where('activo', true)->first();
        if (! $r || ! $r->inicio) return null;
        $d = self::publicadoDe($r);
        if (! $d['nodos']) return null;
        $nodos = [];
        foreach ($d['nodos'] as $n) $nodos[(string) $n['id']] = $n;
        return ['clave' => (string) $r->clave, 'titulo' => (string) $r->titulo, 'version' => (int) $r->version, 'inicio' => (string) $r->inicio, 'nodos' => $nodos, 'disparadores' => $d['disparadores']];
    }

    // ═════════════════════════ escritura ═════════════════════════

    public static function crear(int $cid, array $in): array
    {
        if (! self::disponible()) throw new \RuntimeException('Los flujos todavía no están instalados (falta la migración bot_conocimiento).');
        $titulo = trim(preg_replace('/\s+/u', ' ', (string) ($in['titulo'] ?? '')));
        if ($titulo === '') throw new \InvalidArgumentException('Escribe el título del flujo.');
        if (mb_strlen($titulo) > 80) throw new \InvalidArgumentException('El título pasa de 80 caracteres.');
        if (DB::table('bot_flujos')->where('company_id', $cid)->count() >= 30) throw new \InvalidArgumentException('Llegaste al máximo de 30 flujos.');
        $clave = trim((string) ($in['clave'] ?? ''));
        if ($clave === '') {
            $base = trim(preg_replace('/[^a-z0-9]+/', '_', Texto::norm($titulo)), '_') ?: 'flujo';
            $base = mb_substr(preg_match('/^[a-z]/', $base) ? $base : 'f_' . $base, 0, 34);
            $clave = $base; $k = 2;
            while (DB::table('bot_flujos')->where('company_id', $cid)->where('clave', $clave)->exists()) $clave = $base . '_' . $k++;
        }
        if (! self::claveValida($clave)) throw new \InvalidArgumentException('La clave del flujo no es válida (minúsculas, números y guion bajo).');
        if (DB::table('bot_flujos')->where('company_id', $cid)->where('clave', $clave)->exists()) throw new \InvalidArgumentException('Ya tienes un flujo con esa clave.');
        $borrador = ['titulo' => $titulo, 'disparadores' => [], 'inicio' => null, 'nodos' => []];
        if (isset($in['nodos']) || isset($in['disparadores'])) $borrador = self::sanear($cid, $in + $borrador);
        DB::table('bot_flujos')->insert(['company_id' => $cid, 'clave' => $clave, 'titulo' => $titulo, 'activo' => false, 'disparadores' => json_encode([]), 'nodos' => json_encode([]),
            'inicio' => null, 'borrador' => json_encode($borrador, JSON_UNESCAPED_UNICODE), 'version' => 0, 'created_at' => now(), 'updated_at' => now()]);
        self::olvidar($cid);
        return self::de($cid, $clave);
    }

    /** Guarda el BORRADOR. Solo se rechaza lo que rompe una regla dura de la casa; los errores de estructura se muestran en `validacion`. */
    public static function guardarBorrador(int $cid, string $clave, array $in): array
    {
        $r = DB::table('bot_flujos')->where('company_id', $cid)->where('clave', $clave)->first();
        if (! $r) throw new \InvalidArgumentException('Ese flujo no existe.');
        $actual = $r->borrador ? json_decode((string) $r->borrador, true) : null;
        if (! is_array($actual)) $actual = self::publicadoDe($r);
        $def = self::sanear($cid, $in + $actual);
        DB::table('bot_flujos')->where('id', $r->id)->update(['borrador' => json_encode($def, JSON_UNESCAPED_UNICODE), 'updated_at' => now()]);
        return self::de($cid, $clave);
    }

    public static function descartarBorrador(int $cid, string $clave): array
    {
        DB::table('bot_flujos')->where('company_id', $cid)->where('clave', $clave)->update(['borrador' => null, 'updated_at' => now()]);
        return self::de($cid, $clave) ?? [];
    }

    /** Valida el borrador y lo publica (el flujo en uso cambia de golpe, nunca a medias). Lanza con la lista de errores si no vale. */
    public static function publicar(int $cid, string $clave): array
    {
        $r = DB::table('bot_flujos')->where('company_id', $cid)->where('clave', $clave)->first();
        if (! $r) throw new \InvalidArgumentException('Ese flujo no existe.');
        $bor = $r->borrador ? json_decode((string) $r->borrador, true) : null;
        if (! is_array($bor)) throw new \InvalidArgumentException('No hay cambios que publicar.');
        $v = self::validar($cid, $bor);
        if ($v['errores']) {
            $e = new \InvalidArgumentException('El flujo tiene ' . count($v['errores']) . ' error(es) y no se puede publicar: ' . $v['errores'][0]['texto']);
            throw $e;
        }
        DB::table('bot_flujos')->where('id', $r->id)->update([
            'titulo' => $bor['titulo'], 'disparadores' => json_encode($bor['disparadores'], JSON_UNESCAPED_UNICODE), 'nodos' => json_encode($bor['nodos'], JSON_UNESCAPED_UNICODE),
            'inicio' => $bor['inicio'], 'borrador' => null, 'version' => (int) $r->version + 1, 'publicado_at' => now(), 'updated_at' => now(),
        ]);
        self::olvidar($cid);
        return self::de($cid, $clave);
    }

    public static function activar(int $cid, string $clave, bool $on): array
    {
        $r = DB::table('bot_flujos')->where('company_id', $cid)->where('clave', $clave)->first();
        if (! $r) throw new \InvalidArgumentException('Ese flujo no existe.');
        if ($on && (! $r->inicio || ! json_decode((string) $r->nodos, true))) throw new \InvalidArgumentException('Publica el flujo antes de activarlo: todavía no tiene una versión publicada.');
        DB::table('bot_flujos')->where('id', $r->id)->update(['activo' => $on, 'updated_at' => now()]);
        self::olvidar($cid);
        return self::de($cid, $clave);
    }

    public static function borrar(int $cid, string $clave): bool
    {
        // Un menú libre que apuntaba a este flujo se apaga solo (no se borra: el dueño lo ve con su aviso).
        if (Conocimiento::tabla('bot_menu')) DB::table('bot_menu')->where('company_id', $cid)->where('destino_tipo', 'flujo')->where('destino_clave', $clave)->update(['activo' => false, 'updated_at' => now()]);
        $n = DB::table('bot_flujos')->where('company_id', $cid)->where('clave', $clave)->delete();
        self::olvidar($cid);
        return $n > 0;
    }

    public static function claveValida(string $c): bool
    {
        return (bool) preg_match('/^[a-z][a-z0-9_]{1,39}$/', $c);
    }

    public static function olvidar(int $cid = 0): void
    {
        self::$cacheActivos = [];
        if ($cid) Conocimiento::tocar($cid);
    }

    // ═════════════════════════ sanear (borrador) ═════════════════════════

    /**
     * Normaliza lo que manda la pantalla: solo claves conocidas, tipos y largos, y las reglas duras de la casa en cada texto
     * (sin «pago confirmado», sin voseo). No exige que el flujo esté completo: eso lo dice validar().
     */
    public static function sanear(int $cid, array $in): array
    {
        $titulo = trim(preg_replace('/\s+/u', ' ', (string) ($in['titulo'] ?? '')));
        if ($titulo === '') throw new \InvalidArgumentException('Escribe el título del flujo.');
        if (mb_strlen($titulo) > 80) throw new \InvalidArgumentException('El título pasa de 80 caracteres.');
        $nodosIn = $in['nodos'] ?? [];
        if (! is_array($nodosIn)) throw new \InvalidArgumentException('Los pasos no son válidos.');
        if (count($nodosIn) > self::MAX_NODOS) throw new \InvalidArgumentException('Un flujo tiene como máximo ' . self::MAX_NODOS . ' pasos.');
        $nodos = []; $ids = [];
        foreach (array_values($nodosIn) as $k => $n) {
            if (! is_array($n)) throw new \InvalidArgumentException('El paso n.º ' . ($k + 1) . ' no es válido.');
            $nodo = self::nodo($cid, $n, $k + 1);
            if (isset($ids[$nodo['id']])) throw new \InvalidArgumentException("El identificador «{$nodo['id']}» está repetido en dos pasos.");
            $ids[$nodo['id']] = true;
            $nodos[] = $nodo;
        }
        $disp = self::disparadores($in['disparadores'] ?? []);
        $inicio = isset($in['inicio']) && $in['inicio'] !== '' && $in['inicio'] !== null ? trim((string) $in['inicio']) : null;
        return ['titulo' => $titulo, 'disparadores' => $disp, 'inicio' => $inicio, 'nodos' => $nodos];
    }

    /** @return array<int,array{texto:string,modo:string}> */
    private static function disparadores($d): array
    {
        if ($d === null || $d === []) return [];
        if (! is_array($d)) throw new \InvalidArgumentException('Los disparadores no son válidos.');
        if (count($d) > self::MAX_DISPARADORES) throw new \InvalidArgumentException('Máximo ' . self::MAX_DISPARADORES . ' frases que inician el flujo.');
        $out = []; $vistas = [];
        foreach (array_values($d) as $x) {
            $t = trim(preg_replace('/\s+/u', ' ', (string) (is_array($x) ? ($x['texto'] ?? '') : $x)));
            $modo = is_array($x) && ($x['modo'] ?? '') === 'contiene' ? 'contiene' : 'exacta';
            if ($t === '') continue;
            if (mb_strlen($t) > 80) throw new \InvalidArgumentException('Una frase que inicia el flujo pasa de 80 caracteres.');
            $k = Texto::norm($t);
            if ($k === '' || isset($vistas[$k])) continue;
            $vistas[$k] = true;
            $out[] = ['texto' => $t, 'modo' => $modo];
        }
        return $out;
    }

    private static function texto(int $cid, $v, string $donde, bool $obligatorio = false): string
    {
        $t = trim((string) ($v ?? ''));
        if ($t === '') {
            if ($obligatorio) throw new \InvalidArgumentException("Escribe el texto de {$donde}.");
            return '';
        }
        if (mb_strlen($t) > self::MAX_TEXTO) throw new \InvalidArgumentException("El texto de {$donde} pasa de " . self::MAX_TEXTO . ' caracteres.');
        $viol = Verificador::verificar($t, Verificador::permitido($cid, [], $t));
        if ($viol) throw new \InvalidArgumentException("El texto de {$donde} rompe una regla de la casa: " . implode('; ', $viol) . '.');
        return $t;
    }

    private static function nodo(int $cid, array $n, int $k): array
    {
        $id = strtolower(trim((string) ($n['id'] ?? '')));
        if (! preg_match('/^[a-z][a-z0-9_]{0,19}$/', $id)) throw new \InvalidArgumentException("El paso n.º {$k} tiene un identificador no válido (minúsculas, números y guion bajo).");
        $tipo = (string) ($n['tipo'] ?? '');
        if (! in_array($tipo, self::TIPOS, true)) throw new \InvalidArgumentException("El paso «{$id}» tiene un tipo que no existe.");
        $sig = fn ($v) => ($v === null || $v === '') ? null : strtolower(trim((string) $v));
        $o = ['id' => $id, 'tipo' => $tipo];
        $d = "el paso «{$id}»";
        switch ($tipo) {
            case 'mensaje':
                $o['texto'] = self::texto($cid, $n['texto'] ?? '', $d);
                $o['medio'] = self::medio($cid, $n['medio'] ?? null, $d);
                $o['siguiente'] = $sig($n['siguiente'] ?? null);
                break;
            case 'pregunta':
                $o['texto'] = self::texto($cid, $n['texto'] ?? '', $d);
                $ops = $n['opciones'] ?? [];
                if (! is_array($ops)) throw new \InvalidArgumentException("Las opciones de {$d} no son válidas.");
                if (count($ops) > self::MAX_OPCIONES) throw new \InvalidArgumentException("{$d} tiene más de " . self::MAX_OPCIONES . ' opciones.');
                $o['opciones'] = [];
                foreach (array_values($ops) as $j => $op) {
                    if (! is_array($op)) throw new \InvalidArgumentException('La opción ' . ($j + 1) . " de {$d} no es válida.");
                    $et = self::texto($cid, preg_replace('/\s+/u', ' ', (string) ($op['etiqueta'] ?? '')), 'la opción ' . ($j + 1) . " de {$d}");
                    if (mb_strlen($et) > 60) throw new \InvalidArgumentException('La opción ' . ($j + 1) . " de {$d} pasa de 60 caracteres.");
                    $vars = [];
                    foreach (array_slice(array_values((array) ($op['variantes'] ?? [])), 0, 5) as $v) { $v = trim((string) $v); if ($v !== '' && mb_strlen($v) <= 60) $vars[] = $v; }
                    $o['opciones'][] = ['etiqueta' => $et, 'variantes' => $vars, 'siguiente' => $sig($op['siguiente'] ?? null)];
                }
                $g = strtolower(trim((string) ($n['guardar'] ?? '')));
                $o['guardar'] = $g !== '' && preg_match('/^[a-z][a-z0-9_]{0,19}$/', $g) ? $g : null;
                break;
            case 'captura':
                $o['texto'] = self::texto($cid, $n['texto'] ?? '', $d);
                $var = strtolower(trim((string) ($n['variable'] ?? '')));
                $o['variable'] = preg_match('/^[a-z][a-z0-9_]{0,19}$/', $var) ? $var : '';
                $o['validar'] = in_array($n['validar'] ?? 'texto', self::VALIDAR, true) ? (string) ($n['validar'] ?? 'texto') : 'texto';
                $o['siguiente'] = $sig($n['siguiente'] ?? null);
                break;
            case 'condicion':
                $var = strtolower(trim((string) ($n['variable'] ?? '')));
                $o['variable'] = preg_match('/^[a-z][a-z0-9_]{0,19}$/', $var) ? $var : '';
                $o['operador'] = in_array($n['operador'] ?? 'igual', self::OPERADORES, true) ? (string) ($n['operador'] ?? 'igual') : 'igual';
                $o['valor'] = mb_substr(trim((string) ($n['valor'] ?? '')), 0, 80);
                $o['si'] = $sig($n['si'] ?? null);
                $o['sino'] = $sig($n['sino'] ?? null);
                break;
            case 'respuesta_conocimiento':
                $o['fuente'] = ($n['fuente'] ?? 'pregunta') === 'documento' ? 'documento' : 'pregunta';
                $o['fuente_id'] = (int) ($n['fuente_id'] ?? 0) ?: null;
                $o['siguiente'] = $sig($n['siguiente'] ?? null);
                break;
            case 'ir_a_flujo':
                $f = strtolower(trim((string) ($n['flujo'] ?? '')));
                $o['flujo'] = self::claveValida($f) ? $f : '';
                break;
            case 'asesor':
                $o['modo'] = ($n['modo'] ?? 'ofrecer') === 'pasar' ? 'pasar' : 'ofrecer';
                $o['motivo'] = mb_substr(trim(preg_replace('/\s+/u', ' ', (string) ($n['motivo'] ?? ''))), 0, 120);
                $o['texto'] = self::texto($cid, $n['texto'] ?? '', $d);
                break;
            case 'fin':
                $o['texto'] = self::texto($cid, $n['texto'] ?? '', $d);
                break;
        }
        return $o;
    }

    private static function medio(int $cid, $m, string $donde): ?array
    {
        if ($m === null || $m === [] || $m === '') return null;
        if (! is_array($m)) throw new \InvalidArgumentException("El archivo de {$donde} no es válido.");
        $ruta = Guion::rutaDe($cid, (string) ($m['ruta'] ?? ''));
        if ($ruta === null) throw new \InvalidArgumentException("El archivo de {$donde} no es de este negocio: súbelo de nuevo.");
        $mime = strtolower((string) ($m['mime'] ?? 'image/jpeg'));
        if (! isset(Guion::MIMES[$mime])) throw new \InvalidArgumentException("El archivo de {$donde} debe ser una foto JPEG, PNG o WebP, o un video mp4.");
        return ['ruta' => $ruta, 'disco' => in_array($m['disco'] ?? '', ['s3', 'local'], true) ? $m['disco'] : 's3', 'mime' => $mime, 'tipo' => $mime === 'video/mp4' ? 'video' : 'foto',
            'nombre' => mb_substr(trim((string) ($m['nombre'] ?? basename($ruta))), 0, 80), 'ancho' => (int) ($m['ancho'] ?? 0) ?: null, 'alto' => (int) ($m['alto'] ?? 0) ?: null, 'bytes' => (int) ($m['bytes'] ?? 0) ?: null];
    }

    // ═════════════════════════ validar (para publicar) ═════════════════════════

    /**
     * La estructura del flujo. `errores` impiden publicar; `avisos` no.
     *
     * @return array{errores:array<int,array{nodo:?string,texto:string}>,avisos:array<int,array{nodo:?string,texto:string}>}
     */
    public static function validar(int $cid, array $def): array
    {
        $err = []; $avi = [];
        $E = function (?string $n, string $t) use (&$err) { $err[] = ['nodo' => $n, 'texto' => $t]; };
        $A = function (?string $n, string $t) use (&$avi) { $avi[] = ['nodo' => $n, 'texto' => $t]; };
        $nodos = array_values((array) ($def['nodos'] ?? []));
        if (! $nodos) { $E(null, 'El flujo está vacío: agrega al menos un paso.'); return ['errores' => $err, 'avisos' => $avi]; }
        if (count($nodos) > self::MAX_NODOS) $E(null, 'Un flujo tiene como máximo ' . self::MAX_NODOS . ' pasos.');
        $por = [];
        foreach ($nodos as $n) $por[(string) $n['id']] = $n;
        $inicio = (string) ($def['inicio'] ?? '');
        if ($inicio === '' || ! isset($por[$inicio])) $E(null, $inicio === '' ? 'Elige el paso con el que empieza el flujo.' : "El paso de inicio «{$inicio}» no existe.");
        $existe = fn ($x) => $x !== null && $x !== '' && isset($por[(string) $x]);

        // ── cada nodo bien formado y con salidas válidas ──
        $captura = []; $guarda = [];
        foreach ($nodos as $n) {
            $id = (string) $n['id']; $t = (string) $n['tipo'];
            $va = function ($x, string $que) use ($E, $existe, $id) { if ($x === null || $x === '') $E($id, "Falta {$que}."); elseif (! $existe($x)) $E($id, "{$que} apunta al paso «{$x}», que no existe."); };
            switch ($t) {
                case 'mensaje':
                    if (trim((string) ($n['texto'] ?? '')) === '' && empty($n['medio'])) $E($id, 'El mensaje está vacío: escribe un texto o sube una foto.');
                    $va($n['siguiente'] ?? null, 'el paso siguiente (cada mensaje debe llevar a otro paso o a un «Fin»)');
                    break;
                case 'pregunta':
                    if (trim((string) ($n['texto'] ?? '')) === '') $E($id, 'Escribe la pregunta.');
                    $ops = (array) ($n['opciones'] ?? []);
                    if (count($ops) < 1) $E($id, 'La pregunta necesita al menos una opción.');
                    $vistas = [];
                    foreach ($ops as $j => $op) {
                        $nom = 'la opción ' . ($j + 1);
                        $et = trim((string) ($op['etiqueta'] ?? ''));
                        if ($et === '') $E($id, "Escribe el texto de {$nom}.");
                        else {
                            foreach (array_merge([$et], (array) ($op['variantes'] ?? [])) as $f) {
                                $k = Texto::norm((string) $f);
                                if ($k !== '' && isset($vistas[$k]) && $vistas[$k] !== $j) $E($id, "«{$f}» está en dos opciones distintas: el cliente no podría elegir.");
                                $vistas[$k] = $j;
                            }
                        }
                        $va($op['siguiente'] ?? null, "{$nom}: el paso al que lleva");
                    }
                    if (! empty($n['guardar'])) $guarda[$n['guardar']] = true;
                    break;
                case 'captura':
                    if (trim((string) ($n['texto'] ?? '')) === '') $E($id, 'Escribe lo que le pides al cliente.');
                    if (($n['variable'] ?? '') === '') $E($id, 'Ponle nombre al dato (por ejemplo «ciudad»): minúsculas, sin espacios.'); else $captura[$n['variable']] = true;
                    $va($n['siguiente'] ?? null, 'el paso siguiente');
                    break;
                case 'condicion':
                    if (($n['variable'] ?? '') === '') $E($id, 'Elige la variable que se compara.');
                    if (trim((string) ($n['valor'] ?? '')) === '') $E($id, 'Escribe el valor con el que se compara.');
                    if (($n['operador'] ?? '') === 'mayor_igual' && ! is_numeric(str_replace(',', '.', (string) ($n['valor'] ?? '')))) $E($id, 'Para «mayor o igual que» el valor tiene que ser un número.');
                    $va($n['si'] ?? null, 'el paso «si se cumple»');
                    $va($n['sino'] ?? null, 'el paso «si no se cumple»');
                    break;
                case 'respuesta_conocimiento':
                    if (empty($n['fuente_id'])) $E($id, 'Elige la pregunta o el documento que se responde.');
                    elseif ($n['fuente'] === 'pregunta' && Preguntas::disponible() && ! DB::table('bot_preguntas')->where('company_id', $cid)->where('id', (int) $n['fuente_id'])->exists()) $E($id, 'La pregunta elegida ya no existe.');
                    elseif ($n['fuente'] === 'documento' && Documentos::disponible() && ! DB::table('bot_documentos')->where('company_id', $cid)->where('id', (int) $n['fuente_id'])->exists()) $E($id, 'El documento elegido ya no existe.');
                    $va($n['siguiente'] ?? null, 'el paso siguiente');
                    break;
                case 'ir_a_flujo':
                    if (($n['flujo'] ?? '') === '') $E($id, 'Elige a qué flujo sigue.');
                    elseif (! DB::table('bot_flujos')->where('company_id', $cid)->where('clave', $n['flujo'])->exists()) $E($id, "El flujo «{$n['flujo']}» no existe.");
                    break;
            }
        }
        // ── variables usadas en textos y condiciones ──
        $conocidas = $captura + $guarda;
        foreach ($nodos as $n) {
            foreach ([$n['texto'] ?? '', ...array_map(fn ($o) => $o['etiqueta'] ?? '', (array) ($n['opciones'] ?? []))] as $tx) {
                if (preg_match_all('/\{([a-z][a-z0-9_]{0,19})\}/', (string) $tx, $m)) foreach ($m[1] as $v) if (! isset($conocidas[$v])) $A((string) $n['id'], "El texto usa {{$v}}, que ningún paso captura.");
            }
            if (($n['tipo'] ?? '') === 'condicion' && ($n['variable'] ?? '') !== '' && ! isset($conocidas[$n['variable']])) $A((string) $n['id'], "La condición mira «{$n['variable']}», que ningún paso captura ni guarda.");
        }
        if (! $err || $existe($inicio)) {
            $sal = self::salidas($por);
            // ── alcanzables desde el inicio ──
            $vistos = [];
            if ($existe($inicio)) {
                $pila = [$inicio];
                while ($pila) { $x = array_pop($pila); if (isset($vistos[$x])) continue; $vistos[$x] = true; foreach ($sal[$x] ?? [] as $y) if (isset($por[$y]) && ! isset($vistos[$y])) $pila[] = $y; }
                foreach ($por as $id => $_) if (! isset($vistos[$id])) $E((string) $id, 'Este paso no se alcanza desde el inicio: nada lleva a él. Enlázalo o bórralo.');
                // ── todo alcanzable debe poder llegar a un cierre (fin, asesor o ir_a_flujo) ──
                $terminal = [];
                foreach ($por as $id => $n) if (in_array($n['tipo'], ['fin', 'asesor', 'ir_a_flujo'], true)) $terminal[$id] = true;
                $cambia = true;
                while ($cambia) { $cambia = false; foreach ($sal as $x => $ys) { if (isset($terminal[$x])) continue; foreach ($ys as $y) if (isset($terminal[$y])) { $terminal[$x] = true; $cambia = true; break; } } }
                foreach ($vistos as $id => $_) if (! isset($terminal[$id])) $E((string) $id, 'Desde este paso el cliente no tiene cómo terminar (ciclo sin salida). Agrega una opción que lleve a un «Fin» o a un asesor.');
                // ── ciclos sin pausa: pasos automáticos que se llaman entre sí sin esperar nada del cliente ──
                $auto = array_keys(array_filter($por, fn ($n) => in_array($n['tipo'], ['mensaje', 'condicion', 'respuesta_conocimiento'], true)));
                $estado = [];
                $enCiclo = function ($x) use (&$enCiclo, &$estado, $sal, $por) {
                    $estado[$x] = 1;
                    foreach ($sal[$x] ?? [] as $y) {
                        if (! isset($por[$y]) || ! in_array($por[$y]['tipo'], ['mensaje', 'condicion', 'respuesta_conocimiento'], true)) continue;
                        if (($estado[$y] ?? 0) === 1) return true;
                        if (($estado[$y] ?? 0) === 0 && $enCiclo($y)) return true;
                    }
                    $estado[$x] = 2;
                    return false;
                };
                foreach ($auto as $x) if (($estado[$x] ?? 0) === 0 && $enCiclo($x)) { $E((string) $x, 'Hay un ciclo de pasos automáticos que nunca espera al cliente. Pon una pregunta en el camino.'); break; }
            }
        }
        // ── disparadores ──
        foreach ((array) ($def['disparadores'] ?? []) as $d) {
            if (($d['modo'] ?? '') === 'contiene' && mb_strlen(Texto::norm((string) $d['texto'])) < 4) $E(null, "La frase «{$d['texto']}» es muy corta para «contiene»: usa «exacta» o una frase de 4 letras o más.");
        }
        return ['errores' => $err, 'avisos' => $avi];
    }

    /** @return array<string,string[]> a qué pasos puede ir cada paso */
    private static function salidas(array $por): array
    {
        $s = [];
        foreach ($por as $id => $n) {
            $y = [];
            switch ($n['tipo']) {
                case 'mensaje': case 'captura': case 'respuesta_conocimiento': if (! empty($n['siguiente'])) $y[] = (string) $n['siguiente']; break;
                case 'pregunta': foreach ((array) ($n['opciones'] ?? []) as $o) if (! empty($o['siguiente'])) $y[] = (string) $o['siguiente']; break;
                case 'condicion': foreach (['si', 'sino'] as $k) if (! empty($n[$k])) $y[] = (string) $n[$k]; break;
            }
            $s[(string) $id] = array_values(array_unique($y));
        }
        return $s;
    }

    // ═════════════════════════ disparadores ═════════════════════════

    /** La clave del flujo activo y publicado que inicia con este texto (la frase más larga gana), o null. @return array{clave:string,frase:string,modo:string}|null */
    public static function disparador(int $cid, string $texto): ?array
    {
        if (! self::disponible() || mb_strlen($texto) > 200) return null;
        $k = $cid . ':' . Conocimiento::version($cid);
        if (! isset(self::$cacheActivos[$k])) {
            if (count(self::$cacheActivos) > 10) self::$cacheActivos = [];
            $l = [];
            foreach (DB::table('bot_flujos')->where('company_id', $cid)->where('activo', true)->whereNotNull('inicio')->orderBy('id')->get(['clave', 'disparadores']) as $r) {
                foreach ((array) (json_decode((string) $r->disparadores, true) ?: []) as $d) {
                    $n = Conocimiento::consultaNorm((string) ($d['texto'] ?? ''));
                    if ($n !== '') $l[] = ['clave' => (string) $r->clave, 'n' => $n, 'frase' => (string) $d['texto'], 'modo' => ($d['modo'] ?? '') === 'contiene' ? 'contiene' : 'exacta'];
                }
            }
            self::$cacheActivos[$k] = $l;
        }
        $t = Conocimiento::consultaNorm($texto);
        if ($t === '') return null;
        $mejor = null;
        foreach (self::$cacheActivos[$k] as $d) {
            $ok = $d['modo'] === 'exacta' ? $t === $d['n'] : ($t === $d['n'] || (bool) preg_match('/(?<![a-z0-9])' . preg_quote($d['n'], '/') . '(?![a-z0-9])/', $t));
            if ($ok && ($mejor === null || mb_strlen($d['n']) > mb_strlen($mejor['n']))) $mejor = $d;
        }
        return $mejor ? ['clave' => $mejor['clave'], 'frase' => $mejor['frase'], 'modo' => $mejor['modo']] : null;
    }

    // ═════════════════════════ motor ═════════════════════════

    /** Palabras con las que el cliente abandona el flujo (el Motor las mira antes de leer su respuesta en el marco del flujo). */
    public static function esSalida(string $texto): bool
    {
        return (bool) preg_match('/^(cancelar|cancela|cancelalo|cancelo|salir|salgo|terminar|terminar flujo|ya no|olvidalo|olvidalo nomas|basta|detener|parar|stop)( (porfa|por favor|nomas|mi king|ya|pe|ps))*$/u', Texto::norm($texto));
    }

    /**
     * Un turno de flujo sobre la sesión del Motor. `$iniciar` = clave de un flujo que arranca (disparador, menú o ir_a_flujo); null =
     * continúa el de `ses['flujo']`. Deja `ses['flujo']`, `ses['espera']` y la traza `bot.flujo` en `$S`.
     *
     * @return array{mensajes:array,accion:?array,salir:bool,fin:bool,clave:string,titulo:string}|null  null = no hay flujo que atender
     */
    public static function turno(array &$S, ?string $iniciar, ?string $texto = null): ?array
    {
        $cid = (int) $S['cid'];
        $est = null;
        $previa = $S['ses']['flujo']['espera_previa'] ?? null;
        if ($iniciar !== null) {
            $def = self::activo($cid, $iniciar);
            if (! $def) return null;
            if (($S['ses']['espera'] ?? null) !== 'flujo') $previa = $S['ses']['espera'] ?? null;
        } else {
            $f = $S['ses']['flujo'] ?? null;
            if (! is_array($f)) return null;
            $def = self::activo($cid, (string) ($f['clave'] ?? ''));
            if ($def && is_array($f['definicion'] ?? null) && (int) ($f['version'] ?? 0) !== (int) $def['version']) $def = $f['definicion'];
            if (! $def || ! isset($def['nodos'][(string) ($f['nodo'] ?? '')])) { self::limpiar($S); return null; }
            $est = ['nodo' => (string) $f['nodo'], 'vars' => (array) ($f['vars'] ?? []), 'reint' => (int) ($f['reint'] ?? 0)];
        }
        $mensajes = []; $recorrido = []; $vars = $est['vars'] ?? []; $saltos = 0;
        while (true) {
            $r = self::avanzar($def, $est, $texto, $S, $vars);
            $mensajes = array_merge($mensajes, $r['mensajes']);
            $recorrido = array_merge($recorrido, $r['recorrido']);
            $vars = $r['vars'];
            if ($r['ir_a'] !== null && $saltos < self::MAX_SALTOS && ($otro = self::activo($cid, $r['ir_a']))) {
                $saltos++; $def = $otro; $est = null; $texto = null;
                continue;
            }
            break;
        }
        $fin = $r['fin']; $accion = $r['accion']; $salir = $r['salir']; $est = $r['estado'];
        if ($r['ir_a'] !== null) {   // el flujo al que iba no está activo (o demasiados saltos): se cierra con la línea de siempre
            $fin = true;
            $mensajes[] = Variantes::texto($S, 'guion.cierre');
        }
        if ($est !== null && ! $fin && ! $salir && ! $accion) {
            $S['ses']['flujo'] = ['clave' => $def['clave'], 'version' => $def['version'], 'definicion' => $def, 'nodo' => $est['nodo'], 'vars' => $est['vars'], 'reint' => $est['reint'], 'hasta' => time() + self::VIGENCIA_S, 'espera_previa' => $previa];
            $S['ses']['espera'] = 'flujo';
        } else {
            unset($S['ses']['flujo']);
            $S['ses']['espera'] = $previa;
            if ($fin) $S['etapa'] = ['interesado', 'completó el flujo «' . mb_substr($def['titulo'], 0, 40) . '»'];
        }
        // Lo que escribió el cliente y lo que se le repite es un hecho del turno (el Verificador admite sus cifras).
        foreach ($vars as $v) $S['extra'][] = (string) $v;
        $S['pasos'][] = ['paso' => 'bot.flujo', 'resumen' => "Flujo «{$def['titulo']}»: " . implode(' → ', array_slice($recorrido, 0, 8)) . ($fin ? ' · fin' : ($accion ? ' · asesor' : ($salir ? ' · salió' : ' · espera respuesta'))),
            'detalle' => ['clave' => $def['clave'], 'version' => $def['version'] ?? null, 'iniciado' => $iniciar !== null, 'recorrido' => $recorrido, 'variables' => array_keys($vars), 'reintentos' => $est['reint'] ?? 0,
                'fin' => $fin, 'asesor' => $accion['modo'] ?? null, 'salio' => $salir, 'saltos' => $saltos], 'ms' => null];
        return ['mensajes' => $mensajes, 'accion' => $accion, 'salir' => $salir, 'fin' => $fin, 'clave' => $def['clave'], 'titulo' => $def['titulo']];
    }

    /** Saca al cliente del flujo (palabra de salida o guardarraíl) y le devuelve la espera que tenía antes. */
    public static function limpiar(array &$S): void
    {
        $previa = $S['ses']['flujo']['espera_previa'] ?? null;
        unset($S['ses']['flujo']);
        if (($S['ses']['espera'] ?? null) === 'flujo') $S['ses']['espera'] = $previa;
    }

    /**
     * El motor puro del flujo: dado el flujo, dónde está el cliente (`$est`: nodo, vars, reint) y lo que escribió, recorre los pasos
     * automáticos hasta que haya que esperar al cliente o se cierre. Sin efectos fuera de `$S` (solo las redacciones de Variantes y el
     * `extra`). La pantalla «Probar» usa esta misma función.
     *
     * @param  array{clave:string,titulo:string,version?:int,inicio:string,nodos:array<string,array>} $def
     * @param  array{nodo:string,vars:array,reint:int}|null $est  null = empieza por el inicio
     * @param  array $vars0  variables que ya trae el cliente (al saltar de un flujo a otro)
     * @return array{mensajes:array,estado:?array,fin:bool,accion:?array,ir_a:?string,salir:bool,recorrido:string[],vars:array}
     */
    public static function avanzar(array $def, ?array $est, ?string $texto, array &$S, array $vars0 = []): array
    {
        $nodos = $def['nodos'];
        $m = []; $rec = []; $vars = $est['vars'] ?? $vars0;
        $res = function (array $x = []) use (&$m, &$rec, &$vars) {
            return $x + ['mensajes' => $m, 'estado' => null, 'fin' => false, 'accion' => null, 'ir_a' => null, 'salir' => false, 'recorrido' => $rec, 'vars' => $vars];
        };
        $actual = $def['inicio'];

        if ($est !== null) {
            $n = $nodos[$est['nodo']] ?? null;
            if (! $n) return $res(['salir' => true]);
            $rec[] = $n['id'];
            $reint = (int) $est['reint'];
            if ($n['tipo'] === 'pregunta') {
                $k = self::opcion($n, (string) $texto);
                if ($k === null) {
                    $reint++;
                    if ($reint >= self::MAX_REINTENTOS) return $res(['salir' => true]);
                    $m[] = Variantes::texto($S, 'flujo.no_entendi');
                    foreach (self::mostrar($n, $vars, $S) as $x) $m[] = $x;
                    return $res(['estado' => ['nodo' => $n['id'], 'vars' => $vars, 'reint' => $reint]]);
                }
                $op = $n['opciones'][$k];
                if (! empty($n['guardar'])) $vars[$n['guardar']] = (string) $op['etiqueta'];
                $actual = $op['siguiente'] ?? null;
            } elseif ($n['tipo'] === 'captura') {
                $v = self::validarDato((string) ($n['validar'] ?? 'texto'), (string) $texto);
                if ($v === null) {
                    $reint++;
                    if ($reint >= self::MAX_REINTENTOS) return $res(['salir' => true]);
                    $m[] = Variantes::texto($S, 'flujo.dato_invalido', ['pide' => self::PIDE[$n['validar'] ?? 'texto'] ?? self::PIDE['texto']]);
                    return $res(['estado' => ['nodo' => $n['id'], 'vars' => $vars, 'reint' => $reint]]);
                }
                $vars[(string) $n['variable']] = $v;
                $actual = $n['siguiente'] ?? null;
            } else {
                return $res(['salir' => true]);
            }
        }

        for ($paso = 0; $actual !== null && $paso < self::MAX_PASOS_TURNO; $paso++) {
            $n = $nodos[$actual] ?? null;
            if (! $n) break;
            if (isset($n['texto'])) $S['extra'][] = $n['texto'];
            $rec[] = $n['id'];
            switch ($n['tipo']) {
                case 'mensaje':
                    foreach (self::mensajeNodo($n, $vars, $S) as $x) $m[] = $x;
                    $actual = $n['siguiente'] ?? null;
                    break;
                case 'pregunta':
                    foreach (self::mostrar($n, $vars, $S) as $x) $m[] = $x;
                    return $res(['estado' => ['nodo' => $n['id'], 'vars' => $vars, 'reint' => 0]]);
                case 'captura':
                    $m[] = self::rellenar((string) $n['texto'], $vars);
                    return $res(['estado' => ['nodo' => $n['id'], 'vars' => $vars, 'reint' => 0]]);
                case 'condicion':
                    $actual = self::cumple($n, $vars) ? ($n['si'] ?? null) : ($n['sino'] ?? null);
                    break;
                case 'respuesta_conocimiento':
                    foreach (self::conocimientoNodo($n, $S) as $x) $m[] = $x;
                    $actual = $n['siguiente'] ?? null;
                    break;
                case 'ir_a_flujo':
                    return $res(['ir_a' => (string) $n['flujo']]);
                case 'asesor':
                    return $res(['accion' => ['modo' => $n['modo'], 'motivo' => ($n['motivo'] ?? '') !== '' ? $n['motivo'] : 'flujo «' . $def['titulo'] . '»', 'texto' => self::rellenar((string) ($n['texto'] ?? ''), $vars)]]);
                case 'fin':
                    $t = trim(self::rellenar((string) ($n['texto'] ?? ''), $vars));
                    $m[] = $t !== '' ? $t : Variantes::texto($S, 'guion.cierre');
                    return $res(['fin' => true]);
                default:
                    $actual = null;
            }
        }
        return $res(['fin' => true]);   // se acabó el camino (o el tope de pasos por turno): el flujo termina
    }

    /** Pregunta con sus opciones numeradas y la pista de cómo responder. @return array<int,string> */
    private static function mostrar(array $n, array $vars, array &$S): array
    {
        $l = [self::rellenar((string) $n['texto'], $vars), ''];
        foreach ((array) $n['opciones'] as $i => $o) $l[] = '*' . ($i + 1) . '.* ' . self::rellenar((string) $o['etiqueta'], $vars);
        $l[] = '';
        $l[] = Variantes::texto($S, 'flujo.elige');
        return [implode("\n", $l)];
    }

    /** @return array<int,string|array> */
    private static function mensajeNodo(array $n, array $vars, array &$S): array
    {
        $t = trim(self::rellenar((string) ($n['texto'] ?? ''), $vars));
        $medio = $n['medio'] ?? null;
        if (is_array($medio) && ! empty($medio['ruta'])) {
            return [['texto' => $t !== '' ? $t : ($medio['tipo'] === 'video' ? '🎥 Video' : '📷 Foto'), 'interactivo' => ['medio' => $medio + ['pie' => $t, 'guion' => 'flujo', 'paso' => 0]]]];
        }
        return $t !== '' ? [$t] : [];
    }

    /** @return array<int,string|array> */
    private static function conocimientoNodo(array $n, array &$S): array
    {
        $cid = (int) $S['cid'];
        if (($n['fuente'] ?? '') === 'documento') {
            $d = Documentos::apertura($cid, (int) ($n['fuente_id'] ?? 0));
            if ($d) {
                $S['extra'][] = $d['texto'];
                $S['ses']['conocimiento_doc'] = ['id' => $d['id'], 'hasta' => time() + self::VIGENCIA_S];
                return [Conocimiento::conVocativo($d['texto'], $S)];
            }
        } else {
            $p = Preguntas::activa($cid, (int) ($n['fuente_id'] ?? 0));
            if ($p) { if (empty($S['sim'])) Preguntas::usada($cid, $p['id']); return Preguntas::mensajes($p, $S); }
        }
        return [Variantes::texto($S, 'asesor.confirmar')];
    }

    private static function cumple(array $n, array $vars): bool
    {
        $v = (string) ($vars[$n['variable']] ?? '');
        $w = (string) ($n['valor'] ?? '');
        switch ($n['operador'] ?? 'igual') {
            case 'contiene': return $w !== '' && str_contains(Texto::norm($v), Texto::norm($w));
            case 'mayor_igual': return is_numeric(str_replace(',', '.', $v)) && is_numeric(str_replace(',', '.', $w)) && (float) str_replace(',', '.', $v) >= (float) str_replace(',', '.', $w);
            default: return Texto::norm($v) === Texto::norm($w) && $v !== '';
        }
    }

    /** `{ciudad}` → lo capturado; una variable sin valor se quita. */
    public static function rellenar(string $t, array $vars): string
    {
        $t = preg_replace_callback('/\{([a-z][a-z0-9_]{0,19})\}/', fn ($m) => (string) ($vars[$m[1]] ?? ''), $t);
        return trim(preg_replace('/[ \t]{2,}/u', ' ', (string) $t));
    }

    /**
     * Qué opción eligió el cliente (índice 0-based) o null: «1», «el 2», «opción 3», «el segundo», «dos», el texto de la opción, una de sus formas,
     * o una parte única de él. Un texto que encaja en dos opciones no elige ninguna.
     */
    public static function opcion(array $nodo, string $texto): ?int
    {
        $ops = array_values((array) ($nodo['opciones'] ?? []));
        $n = Texto::norm($texto);
        $n = trim(preg_replace('/\s+/u', ' ', preg_replace('/[\.\)\]:]+$/', '', $n)));
        if ($n === '' || ! $ops) return null;
        $ord = ['primero' => 1, 'primera' => 1, 'uno' => 1, 'segundo' => 2, 'segunda' => 2, 'dos' => 2, 'tercero' => 3, 'tercera' => 3, 'tres' => 3, 'cuarto' => 4, 'cuarta' => 4, 'cuatro' => 4,
            'quinto' => 5, 'quinta' => 5, 'cinco' => 5, 'sexto' => 6, 'sexta' => 6, 'seis' => 6, 'septimo' => 7, 'septima' => 7, 'siete' => 7, 'octavo' => 8, 'octava' => 8, 'ocho' => 8, 'noveno' => 9, 'novena' => 9, 'nueve' => 9];
        if (preg_match('/^(?:el |la |opcion |la opcion |el numero |numero |nro |n |ponme |quiero |dame |elijo |escojo |me quedo con |la numero |el de |la de )*(\d{1,2}|' . implode('|', array_keys($ord)) . ')(?: (?:nomas|no mas|porfa|por favor|pe|ps|mi king|pues|gracias))*$/u', $n, $m)) {
            $k = ctype_digit($m[1]) ? (int) $m[1] : $ord[$m[1]];
            if ($k >= 1 && $k <= count($ops)) return $k - 1;
            if (ctype_digit($m[1])) return null;   // un número fuera de rango no es el texto de una opción
        }
        $conc = [];
        foreach ($ops as $i => $o) {
            foreach (array_merge([(string) $o['etiqueta']], (array) ($o['variantes'] ?? [])) as $f) {
                $fn = Texto::norm((string) $f);
                if ($fn === '') continue;
                if ($fn === $n) return $i;
                if (mb_strlen($fn) >= 3 && preg_match('/(?<![a-z0-9])' . preg_quote($fn, '/') . '(?![a-z0-9])/', $n)) $conc[$i] = max($conc[$i] ?? 0, mb_strlen($fn));
                elseif (mb_strlen($n) >= 4 && preg_match('/(?<![a-z0-9])' . preg_quote($n, '/') . '(?![a-z0-9])/', $fn)) $conc[$i] = max($conc[$i] ?? 0, mb_strlen($n) * 0.9);
                elseif (mb_strlen($fn) >= 4 && Conocimiento::similitud($n, $fn) >= 0.8) $conc[$i] = max($conc[$i] ?? 0, 3);
            }
        }
        if (count($conc) === 1) return (int) array_key_first($conc);
        if (count($conc) > 1) {
            arsort($conc);
            $v = array_values($conc);
            if ($v[0] >= $v[1] * 1.5) return (int) array_key_first($conc);   // una gana claramente («polo azul» sobre «azul»)
        }
        return null;
    }

    /** El dato ya limpio si vale, o null. texto: 1–80 caracteres; numero: entero 0–999999 (también «seis»); celular: 9 dígitos que empiezan en 9; dni: 8 dígitos. */
    public static function validarDato(string $tipo, string $texto): ?string
    {
        $t = trim(preg_replace('/\s+/u', ' ', $texto));
        if ($t === '') return null;
        switch ($tipo) {
            case 'numero':
                $q = Texto::cantidadTexto($t);
                if ($q !== null && $q >= 0 && $q <= 999999 && ! preg_match('/\d{7,}/', $t)) return (string) $q;
                if (preg_match('/^\D{0,15}(\d{1,6})\D{0,15}$/', $t, $m)) return (string) (int) $m[1];
                return null;
            case 'celular':
                $d = preg_replace('/\D/', '', $t);
                if (strlen($d) === 11 && str_starts_with($d, '51')) $d = substr($d, 2);
                return preg_match('/^9\d{8}$/', $d) ? $d : null;
            case 'dni':
                $d = preg_replace('/\D/', '', $t);
                return preg_match('/^\d{8}$/', $d) ? $d : null;
            default:
                return mb_strlen($t) <= 80 ? $t : null;
        }
    }
}
