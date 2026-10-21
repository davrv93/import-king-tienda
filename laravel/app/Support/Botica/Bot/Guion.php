<?php

namespace App\Support\Botica\Bot;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

/**
 * Guiones del bot: conversaciones que arma el dueño paso a paso (texto, fotos y
 * videos) y que el bot manda tal cual, en orden. El primero es «evidencia»
 * (opción 6 del menú): fotos y videos de productos y de entregas reales con su
 * descripción, para mostrar que el negocio es confiable (pedido del dueño, 20-10).
 *
 * Tabla `wa_guiones`, una fila por (empresa, clave). Cada paso:
 *   {tipo: texto|foto|video, texto, pie, imagen: {ruta, disco, nombre, mime, ancho, alto, bytes}}
 * (`imagen` es el archivo del paso también cuando es un video: así la pantalla
 * y la cola tratan igual a los dos). Los archivos viven en el disco de archivos
 * (s3 = Garage, o local) bajo guiones/{company_id}/. Las fotos se guardan como
 * JPEG de hasta 1280 px cuando GD las puede leer (un WebP sin soporte en GD se
 * guarda tal cual); los videos (mp4 de hasta 16 MB) no se convierten.
 *
 * Lo que el dueño escribe es un hecho del turno: el motor lo mete en
 * $S['extra'] para que el Verificador admita sus cifras. Lo único que no se
 * acepta ni al guardar es «pago confirmado» y el voseo (reglas duras de la casa).
 */
final class Guion
{
    public const EVIDENCIA = 'evidencia';
    public const MAX_PASOS = 15;
    /** Fotos y videos juntos por tanda: con más, el bot manda los primeros y pide «más». */
    public const MEDIOS_POR_ENVIO = 8;
    public const MAX_BYTES_FOTO = 5 * 1048576;
    public const MAX_BYTES_VIDEO = 16 * 1048576;
    public const LADO_MAX = 1280;
    public const MAX_TEXTO = 1000;
    public const TIPOS = ['texto', 'foto', 'video'];
    public const MEDIOS = ['foto', 'video'];
    public const MIMES = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp', 'video/mp4' => 'mp4'];

    /** Redacciones alternativas por paso (además de la principal): el cliente recibe una distinta cada vez (Variantes). */
    public const MAX_VARIANTES = 3;

    /** La redacción original de la línea de cierre y de «¿quieres ver más?» (Variantes: guion.cierre, guion.pide_mas). */
    public const CIERRE = '¿Te paso el catálogo o buscas un perfume en especial? 🙌';
    public const PIDE_MAS = '¿Quieres ver más? Responde *más* 🙌';

    /** Guiones que el sistema conoce de fábrica (aparecen en la lista aunque nadie los haya guardado). */
    public const DE_FABRICA = [
        'evidencia' => ['titulo' => 'Evidencia de entregas', 'etiqueta_menu' => 'Evidencia', 'posicion_menu' => 6,
            'descripcion' => 'Fotos y videos de productos y de entregas reales con su descripción: el bot los manda cuando el cliente elige la opción del menú o pregunta si son confiables.'],
    ];

    private static ?bool $disponible = null;

    public static function disponible(): bool
    {
        try {
            return self::$disponible ??= Schema::hasTable('wa_guiones');
        } catch (\Throwable $e) {
            return false;
        }
    }

    // ═════════════════════════ lectura ═════════════════════════

    /** Todos los guiones de la empresa, con los de fábrica que todavía no se guardaron (vacíos y apagados). */
    public static function lista(int $cid): array
    {
        $out = [];
        if (self::disponible()) {
            foreach (DB::table('wa_guiones')->where('company_id', $cid)->orderBy('posicion_menu')->orderBy('id')->get() as $row) {
                $out[$row->clave] = self::normalizar($row);
            }
        }
        foreach (self::DE_FABRICA as $clave => $f) {
            if (! isset($out[$clave])) $out[$clave] = self::vacio($cid, $clave);
        }
        return array_values($out);
    }

    public static function de(int $cid, string $clave): ?array
    {
        if (! self::disponible()) return isset(self::DE_FABRICA[$clave]) ? self::vacio($cid, $clave) : null;
        $row = DB::table('wa_guiones')->where('company_id', $cid)->where('clave', $clave)->first();
        if ($row) return self::normalizar($row);
        return isset(self::DE_FABRICA[$clave]) ? self::vacio($cid, $clave) : null;
    }

    /** El guion solo si está activo y tiene pasos: es lo que el menú y el motor consideran «hay guion». */
    public static function activo(int $cid, string $clave): ?array
    {
        $g = self::de($cid, $clave);
        return $g && $g['activo'] && $g['pasos'] ? $g : null;
    }

    public static function resumen(array $g): array
    {
        $fotos = count(array_filter($g['pasos'], fn ($p) => $p['tipo'] === 'foto'));
        $videos = count(array_filter($g['pasos'], fn ($p) => $p['tipo'] === 'video'));
        return ['pasos' => count($g['pasos']), 'fotos' => $fotos, 'videos' => $videos, 'textos' => count($g['pasos']) - $fotos - $videos,
            'envios' => (int) ceil(max(1, $fotos + $videos) / self::MEDIOS_POR_ENVIO)];
    }

    // ═════════════════════════ escritura ═════════════════════════

    /**
     * Guarda (crea o edita) y devuelve el guion resultante. Solo se tocan las claves que vienen.
     * Lanza InvalidArgumentException con un mensaje para la pantalla si algo no vale.
     */
    public static function guardar(int $cid, string $clave, array $in): array
    {
        if (! self::disponible()) throw new \RuntimeException('Los guiones todavía no están instalados (falta la migración wa_guiones).');
        if (! self::claveValida($clave)) throw new \InvalidArgumentException('La clave del guion no es válida.');
        $actual = self::de($cid, $clave) ?? self::vacio($cid, $clave);
        $nuevo = $actual;
        if (array_key_exists('titulo', $in)) {
            $t = trim(preg_replace('/\s+/u', ' ', (string) $in['titulo']));
            if ($t === '') throw new \InvalidArgumentException('Escribe el título del guion.');
            $nuevo['titulo'] = mb_substr($t, 0, 80);
        }
        if (array_key_exists('etiqueta_menu', $in)) {
            $e = trim(preg_replace('/\s+/u', ' ', (string) $in['etiqueta_menu']));
            if ($e === '') throw new \InvalidArgumentException('Escribe la etiqueta del menú.');
            if (mb_strlen($e) > 24) throw new \InvalidArgumentException('La etiqueta del menú pasa de 24 caracteres (WhatsApp no muestra más).');
            $nuevo['etiqueta_menu'] = $e;
        }
        if (array_key_exists('posicion_menu', $in)) {
            $p = (int) $in['posicion_menu'];
            if ($p < 1 || $p > 9) throw new \InvalidArgumentException('La posición en el menú va de 1 a 9.');
            $nuevo['posicion_menu'] = $p;
        }
        if (array_key_exists('activo', $in)) $nuevo['activo'] = filter_var($in['activo'], FILTER_VALIDATE_BOOLEAN);
        if (array_key_exists('pasos', $in)) {
            if (! is_array($in['pasos'])) throw new \InvalidArgumentException('Los pasos no son válidos.');
            $nuevo['pasos'] = self::limpiarPasos($cid, $in['pasos']);
        }
        if ($nuevo['activo'] && ! $nuevo['pasos']) throw new \InvalidArgumentException('Para activar el guion agrega al menos un paso.');

        $fila = [
            'titulo' => $nuevo['titulo'], 'etiqueta_menu' => $nuevo['etiqueta_menu'], 'posicion_menu' => $nuevo['posicion_menu'],
            'activo' => $nuevo['activo'], 'pasos' => json_encode($nuevo['pasos'], JSON_UNESCAPED_UNICODE), 'updated_at' => now(),
        ];
        $id = DB::table('wa_guiones')->where('company_id', $cid)->where('clave', $clave)->value('id');
        if ($id) DB::table('wa_guiones')->where('id', $id)->update($fila);
        else DB::table('wa_guiones')->insert($fila + ['company_id' => $cid, 'clave' => $clave, 'created_at' => now()]);

        // Los archivos que ya no usa ningún paso se borran del almacén (sin romper nada si falla).
        $antes = array_column(array_column(array_filter($actual['pasos'], fn ($p) => in_array($p['tipo'], self::MEDIOS, true)), 'imagen'), 'ruta');
        foreach (array_diff($antes, self::rutasUsadas($cid)) as $ruta) self::borrarArchivo($ruta);
        return self::de($cid, $clave);
    }

    public static function activar(int $cid, string $clave, bool $on): array
    {
        return self::guardar($cid, $clave, ['activo' => $on]);
    }

    /**
     * Guarda la foto o el video de un paso. Fotos JPEG/PNG/WebP de hasta 5 MB (se convierten a JPEG de hasta 1280 px si
     * GD las lee; el WebP sin soporte en GD se guarda tal cual: WhatsApp suele aceptarlo, y si no, el pie sale como texto).
     * Videos mp4 de hasta 16 MB, tal cual (evolution-go solo acepta video/mp4).
     *
     * @return array{imagen:?array, error:?string}
     */
    public static function subir(int $cid, string $clave, string $bin, string $mimeDeclarado, string $nombreOriginal = ''): array
    {
        if (! self::claveValida($clave)) return ['imagen' => null, 'error' => 'La clave del guion no es válida.'];
        if ($bin === '') return ['imagen' => null, 'error' => 'El archivo está vacío.'];
        // El tipo sale de la firma del archivo, no de lo que diga el navegador (un mp4 renombrado .jpg no es una foto).
        $mime = self::mimeDe($bin);
        if ($mime === null || ! isset(self::MIMES[$mime])) return ['imagen' => null, 'error' => 'Solo se aceptan fotos JPEG, PNG o WebP y videos mp4.'];
        $esVideo = $mime === 'video/mp4';
        if ($esVideo && strlen($bin) > self::MAX_BYTES_VIDEO) return ['imagen' => null, 'error' => 'El video pasa de 16 MB.'];
        if (! $esVideo && strlen($bin) > self::MAX_BYTES_FOTO) return ['imagen' => null, 'error' => 'La foto pasa de 5 MB.'];

        $w = $h = null;
        if (! $esVideo) [$bin, $mime, $w, $h] = self::reducir($bin, $mime);
        $ext = self::MIMES[$mime];
        $ruta = "guiones/{$cid}/{$clave}-" . substr(hash('sha256', $bin), 0, 16) . ".{$ext}";
        $disco = null;
        foreach (['s3', 'local'] as $dk) {
            try {
                if (Storage::disk($dk)->put($ruta, $bin)) { $disco = $dk; break; }
            } catch (\Throwable $e) {
                Log::warning("Guion archivo en {$dk}: " . $e->getMessage());
            }
        }
        if ($disco === null) return ['imagen' => null, 'error' => 'No se pudo guardar el archivo en el almacén.'];
        $nombre = trim(preg_replace('/[^\p{L}\p{N} ._-]/u', '', pathinfo((string) $nombreOriginal, PATHINFO_FILENAME)));
        return ['imagen' => [
            'ruta' => $ruta, 'disco' => $disco, 'nombre' => mb_substr($nombre !== '' ? $nombre : basename($ruta), 0, 80), 'mime' => $mime,
            'ancho' => $w, 'alto' => $h, 'bytes' => strlen($bin),
        ], 'error' => null];
    }

    /** Borra un archivo del almacén si es de esta empresa y ningún paso guardado lo usa. */
    public static function borrarFoto(int $cid, string $ruta): array
    {
        if (! self::rutaDe($cid, $ruta)) return ['ok' => false, 'error' => 'Ese archivo no es de este negocio.'];
        if (in_array($ruta, self::rutasUsadas($cid), true)) return ['ok' => false, 'error' => 'Ese archivo está en un paso guardado: quítalo del guion y guarda primero.'];
        return ['ok' => self::borrarArchivo($ruta), 'error' => null];
    }

    /** @return array{0:?string,1:?string} [binario, mime] o [null, null] si no está. */
    public static function leer(int $cid, array $imagen): array
    {
        $ruta = (string) ($imagen['ruta'] ?? '');
        if (! self::rutaDe($cid, $ruta)) return [null, null];
        $discos = array_values(array_unique(array_filter([(string) ($imagen['disco'] ?? ''), 's3', 'local'])));
        foreach ($discos as $dk) {
            try {
                if (Storage::disk($dk)->exists($ruta)) return [Storage::disk($dk)->get($ruta), (string) ($imagen['mime'] ?? 'image/jpeg')];
            } catch (\Throwable $e) {
                Log::debug("Guion archivo {$ruta} en {$dk}: " . $e->getMessage());
            }
        }
        return [null, null];
    }

    /**
     * El archivo listo para WhatsApp: una foto como JPEG (convertida si hace falta y GD puede; sin GD, o WebP que GD no
     * lee, tal cual: WhatsApp suele aceptar PNG y WebP), un video tal cual.
     *
     * @return array{0:?string,1:?string,2:?string} [binario, mime, error]
     */
    public static function paraEnviar(int $cid, array $imagen): array
    {
        [$bin, $mime] = self::leer($cid, $imagen);
        if ($bin === null) return [null, null, 'el archivo no está en el almacén'];
        if ($mime === 'video/mp4' || $mime === 'image/jpeg') return [$bin, $mime, null];
        [$bin2, $mime2] = self::reducir($bin, $mime);
        return [$bin2, $mime2, null];
    }

    /** Manda la foto o el video de un paso con su pie (la usa la cola). @return array{0:bool,1:?string} */
    public static function enviarMedio(int $cid, string $numero, array $imagen, string $pie): array
    {
        [$bin, $mime, $err] = self::paraEnviar($cid, $imagen);
        if ($bin === null) return [false, $err];
        $tipo = $mime === 'video/mp4' ? 'video' : 'image';
        $nombre = 'guion-' . pathinfo((string) ($imagen['ruta'] ?? 'archivo'), PATHINFO_FILENAME) . '.' . (self::MIMES[$mime] ?? 'jpg');
        return WhatsApp::enviarArchivo($cid, $numero, $bin, $nombre, $pie, $mime, $tipo);
    }

    // ═════════════════════════ lo que manda el bot ═════════════════════════

    /**
     * Los mensajes de una tanda del guion desde el paso `$desde` (0 = el primero): textos como cadenas y fotos/videos
     * como {texto: pie, interactivo: {medio}}. Máximo MEDIOS_POR_ENVIO fotos y videos por tanda: si quedan pasos,
     * `siguiente` es el índice del próximo (el motor pide «más»). Sin apertura ni cierre: eso lo pone envio().
     *
     * Cada paso de texto y cada pie puede tener `variantes` (hasta MAX_VARIANTES redacciones además de la principal):
     * con `$S` (estado del turno) se elige una distinta a la última que recibió ese cliente; sin `$S` sale la principal.
     *
     * @return array{respuestas:array, siguiente:?int, medios:int, total:int, hasta:int}
     */
    public static function mensajes(array $g, int $desde = 0, ?array &$S = null): array
    {
        $pasos = array_values($g['pasos'] ?? []);
        $n = count($pasos);
        $desde = max(0, min($desde, $n));
        $resp = []; $medios = 0; $i = $desde;
        for (; $i < $n; $i++) {
            $p = $pasos[$i];
            if (in_array($p['tipo'], self::MEDIOS, true)) {
                if ($medios >= self::MEDIOS_POR_ENVIO) break;
                $medios++;
                $pie = trim((string) ($p['pie'] ?? ''));
                if ($pie !== '') $pie = Variantes::elegir($S, "guion.{$g['clave']}." . ($i + 1) . '.pie', self::redacciones($pie, $p));
                $etq = $p['tipo'] === 'video' ? '🎥 Video' : '📷 Foto';
                $resp[] = ['texto' => $pie !== '' ? $pie : "{$etq} " . ($i + 1) . ' del guion',
                    'interactivo' => ['medio' => $p['imagen'] + ['tipo' => $p['tipo'], 'pie' => $pie, 'guion' => $g['clave'], 'paso' => $i + 1]]];
            } else {
                $resp[] = Variantes::elegir($S, "guion.{$g['clave']}." . ($i + 1), self::redacciones((string) $p['texto'], $p));
            }
        }
        return ['respuestas' => $resp, 'siguiente' => $i < $n ? $i : null, 'medios' => $medios, 'total' => $n, 'hasta' => $i];
    }

    /** La redacción principal y sus variantes, en ese orden (la principal siempre es la 0). @return string[] */
    private static function redacciones(string $principal, array $paso): array
    {
        return array_merge([$principal], array_values(array_filter(array_map('strval', (array) ($paso['variantes'] ?? [])), fn ($v) => trim($v) !== '')));
    }

    /**
     * Todos los textos de los pasos `$desde`..`$hasta` (índices 0, hasta excluido) con sus variantes: lo que el dueño
     * escribió, para que el Verificador admita las cifras de cualquiera de las redacciones. @return string[]
     */
    public static function textosDe(array $g, int $desde = 0, ?int $hasta = null): array
    {
        $pasos = array_values($g['pasos'] ?? []);
        $hasta ??= count($pasos);
        $out = [];
        foreach (array_slice($pasos, max(0, $desde), max(0, $hasta - $desde)) as $p) {
            foreach (array_merge([(string) ($p['texto'] ?? ''), (string) ($p['pie'] ?? '')], array_map('strval', (array) ($p['variantes'] ?? []))) as $t) {
                if (trim($t) !== '') $out[] = $t;
            }
        }
        return $out;
    }

    /**
     * La tanda completa tal como sale por el chat: apertura con «mi king» si el primer paso no lo trae, los pasos, y al
     * final «¿Quieres ver más?» (si quedan) o la línea que vuelve a la venta (salvo que el último paso ya la traiga).
     * El motor y el botón «Probar» usan esto mismo. Con `$S` cada texto sale en una de sus redacciones (Variantes).
     */
    public static function envio(array $g, int $desde = 0, ?array &$S = null): array
    {
        $m = self::mensajes($g, $desde, $S);
        $primero = $m['respuestas'][0] ?? '';
        $txt = is_array($primero) ? (string) ($primero['texto'] ?? '') : (string) $primero;
        $l = [];
        if (! Verificador::tieneMiKing($txt)) $l[] = Variantes::texto($S, $desde > 0 ? 'guion.mas_apertura' : 'guion.apertura');
        foreach ($m['respuestas'] as $r) $l[] = $r;
        if ($m['siguiente'] !== null) {
            $l[] = Variantes::texto($S, 'guion.pide_mas');
        } else {
            $ultimo = end($m['respuestas']);
            $ut = Texto::norm(is_array($ultimo) ? (string) ($ultimo['texto'] ?? '') : (string) $ultimo);
            // Si el dueño ya cerró volviendo a la venta («¿te paso el catálogo…?»), no se repite.
            if (! Texto::tiene($ut, 'catalogo|perfume en especial|que perfume buscas')) $l[] = Variantes::texto($S, 'guion.cierre');
        }
        $m['respuestas'] = $l;
        return $m;
    }

    // ═════════════════════════ utilitarios ═════════════════════════

    public static function claveValida(string $clave): bool
    {
        return (bool) preg_match('/^[a-z][a-z0-9_]{1,39}$/', $clave);
    }

    /** La ruta de un archivo de esta empresa (guiones/{cid}/archivo), o null si no lo es. */
    public static function rutaDe(int $cid, string $rutaOArchivo): ?string
    {
        $archivo = basename($rutaOArchivo);
        if (! preg_match('/^[A-Za-z0-9_.-]{3,120}$/', $archivo) || str_contains($archivo, '..')) return null;
        $ruta = "guiones/{$cid}/{$archivo}";
        if (str_contains($rutaOArchivo, '/') && $rutaOArchivo !== $ruta) return null;
        return $ruta;
    }

    /** MIME por la firma del archivo (no por lo que diga el navegador). */
    public static function mimeDe(string $bin): ?string
    {
        if (substr($bin, 0, 3) === "\xFF\xD8\xFF") return 'image/jpeg';
        if (substr($bin, 0, 8) === "\x89PNG\r\n\x1A\n") return 'image/png';
        if (substr($bin, 0, 4) === 'RIFF' && substr($bin, 8, 4) === 'WEBP') return 'image/webp';
        if (substr($bin, 4, 4) === 'ftyp') return 'video/mp4';
        return null;
    }

    private static function vacio(int $cid, string $clave): array
    {
        $f = self::DE_FABRICA[$clave] ?? ['titulo' => ucfirst($clave), 'etiqueta_menu' => mb_substr(ucfirst($clave), 0, 24), 'posicion_menu' => 6, 'descripcion' => ''];
        return ['clave' => $clave, 'titulo' => $f['titulo'], 'etiqueta_menu' => $f['etiqueta_menu'], 'posicion_menu' => (int) $f['posicion_menu'],
            'activo' => false, 'pasos' => [], 'descripcion' => $f['descripcion'] ?? '', 'guardado' => false, 'actualizado_at' => null];
    }

    private static function normalizar(object $row): array
    {
        $pasos = json_decode((string) $row->pasos, true);
        return [
            'clave' => (string) $row->clave, 'titulo' => (string) $row->titulo, 'etiqueta_menu' => (string) $row->etiqueta_menu,
            'posicion_menu' => (int) $row->posicion_menu, 'activo' => (bool) $row->activo, 'pasos' => is_array($pasos) ? array_values($pasos) : [],
            'descripcion' => self::DE_FABRICA[$row->clave]['descripcion'] ?? '', 'guardado' => true, 'actualizado_at' => $row->updated_at ? (string) $row->updated_at : null,
        ];
    }

    /** Pasos limpios y validados (tipo, largo, archivos de esta empresa, reglas duras del texto). */
    private static function limpiarPasos(int $cid, array $pasos): array
    {
        if (count($pasos) > self::MAX_PASOS) throw new \InvalidArgumentException('Un guion tiene como máximo ' . self::MAX_PASOS . ' pasos.');
        $out = [];
        foreach (array_values($pasos) as $k => $p) {
            $n = $k + 1;
            if (! is_array($p)) throw new \InvalidArgumentException("El paso {$n} no es válido.");
            $tipo = (string) ($p['tipo'] ?? 'texto');
            if (! in_array($tipo, self::TIPOS, true)) throw new \InvalidArgumentException("El paso {$n} tiene un tipo que no existe.");
            $texto = trim((string) ($p['texto'] ?? ''));
            $pie = trim((string) ($p['pie'] ?? ''));
            if (mb_strlen($texto) > self::MAX_TEXTO || mb_strlen($pie) > self::MAX_TEXTO) throw new \InvalidArgumentException("El texto del paso {$n} pasa de " . self::MAX_TEXTO . ' caracteres.');
            foreach ([$texto, $pie] as $t) {
                if ($t === '') continue;
                // Sus cifras valen (las escribe el dueño): solo se revisan las reglas duras de la casa.
                $v = Verificador::verificar($t, Verificador::permitido($cid, [], $t));
                if ($v) throw new \InvalidArgumentException("El paso {$n} rompe una regla de la casa: " . implode('; ', $v) . '.');
            }
            $variantes = self::limpiarVariantes($cid, $n, $tipo === 'texto' ? $texto : $pie, $p['variantes'] ?? []);
            if ($tipo === 'texto') {
                if ($texto === '') throw new \InvalidArgumentException("El paso {$n} es de texto y está vacío.");
                $out[] = ['tipo' => 'texto', 'texto' => $texto] + ($variantes ? ['variantes' => $variantes] : []);
                continue;
            }
            $img = is_array($p['imagen'] ?? null) ? $p['imagen'] : [];
            $ruta = self::rutaDe($cid, (string) ($img['ruta'] ?? ''));
            if ($ruta === null) throw new \InvalidArgumentException("Al paso {$n} le falta " . ($tipo === 'video' ? 'el video' : 'la foto') . ': súbelo primero.');
            $mime = strtolower((string) ($img['mime'] ?? ($tipo === 'video' ? 'video/mp4' : 'image/jpeg')));
            if ($tipo === 'video' && $mime !== 'video/mp4') throw new \InvalidArgumentException("El paso {$n} es un video y su archivo no es mp4.");
            if ($tipo === 'foto' && $mime === 'video/mp4') throw new \InvalidArgumentException("El paso {$n} es una foto y su archivo es un video.");
            $out[] = ['tipo' => $tipo, 'pie' => $pie, 'imagen' => [
                'ruta' => $ruta, 'disco' => in_array($img['disco'] ?? '', ['s3', 'local'], true) ? $img['disco'] : 's3',
                'nombre' => mb_substr(trim((string) ($img['nombre'] ?? basename($ruta))), 0, 80), 'mime' => isset(self::MIMES[$mime]) ? $mime : 'image/jpeg',
                'ancho' => (int) ($img['ancho'] ?? 0) ?: null, 'alto' => (int) ($img['alto'] ?? 0) ?: null, 'bytes' => (int) ($img['bytes'] ?? 0) ?: null,
            ]] + ($variantes ? ['variantes' => $variantes] : []);
        }
        return $out;
    }

    /**
     * Las variaciones de un paso (hasta MAX_VARIANTES, además de la principal), con las mismas reglas que el texto
     * principal: no vacías, de hasta MAX_TEXTO caracteres, sin «pago confirmado» ni voseo y distintas entre sí.
     *
     * @return string[]
     */
    public static function limpiarVariantes(int $cid, int $n, string $principal, $entrada): array
    {
        if ($entrada === null || $entrada === []) return [];
        if (! is_array($entrada)) throw new \InvalidArgumentException("Las variaciones del paso {$n} no son válidas.");
        $entrada = array_values($entrada);
        if (count($entrada) > self::MAX_VARIANTES) throw new \InvalidArgumentException("El paso {$n} tiene más de " . self::MAX_VARIANTES . ' variaciones (el máximo es ' . self::MAX_VARIANTES . ').');
        if (trim($principal) === '') throw new \InvalidArgumentException("Escribe primero el texto del paso {$n}: las variaciones son redacciones alternativas de ese texto.");
        $clave = fn (string $t) => mb_strtolower(trim(preg_replace('/\s+/u', ' ', $t)));
        $vistas = [$clave($principal)];
        $out = [];
        foreach ($entrada as $j => $v) {
            $k = $j + 1;
            $v = trim((string) (is_array($v) ? ($v['texto'] ?? '') : $v));
            if ($v === '') throw new \InvalidArgumentException("La variación {$k} del paso {$n} está vacía.");
            if (mb_strlen($v) > self::MAX_TEXTO) throw new \InvalidArgumentException("La variación {$k} del paso {$n} pasa de " . self::MAX_TEXTO . ' caracteres.');
            $viol = Verificador::verificar($v, Verificador::permitido($cid, [], $v));
            if ($viol) throw new \InvalidArgumentException("La variación {$k} del paso {$n} rompe una regla de la casa: " . implode('; ', $viol) . '.');
            if (in_array($clave($v), $vistas, true)) throw new \InvalidArgumentException("La variación {$k} del paso {$n} repite otra redacción del mismo paso.");
            $vistas[] = $clave($v);
            $out[] = $v;
        }
        return $out;
    }

    /** Rutas de archivo que usa algún paso guardado de la empresa. */
    private static function rutasUsadas(int $cid): array
    {
        $rutas = [];
        if (! self::disponible()) return $rutas;
        foreach (DB::table('wa_guiones')->where('company_id', $cid)->pluck('pasos') as $json) {
            foreach ((array) json_decode((string) $json, true) as $p) if (in_array($p['tipo'] ?? '', self::MEDIOS, true) && ! empty($p['imagen']['ruta'])) $rutas[] = (string) $p['imagen']['ruta'];
        }
        return array_values(array_unique($rutas));
    }

    private static function borrarArchivo(string $ruta): bool
    {
        $hecho = false;
        foreach (['s3', 'local'] as $dk) {
            try {
                if (Storage::disk($dk)->exists($ruta)) $hecho = Storage::disk($dk)->delete($ruta) || $hecho;
            } catch (\Throwable $e) {
                Log::debug("Guion borrar {$ruta} en {$dk}: " . $e->getMessage());
            }
        }
        return $hecho;
    }

    /**
     * JPEG de hasta LADO_MAX px con fondo blanco (un PNG/WebP con transparencia saldría negro). Si GD no está o no
     * lee el formato (WebP sin libwebp), devuelve el original tal cual.
     *
     * @return array{0:string,1:string,2:?int,3:?int} [binario, mime, ancho, alto]
     */
    private static function reducir(string $bin, string $mime): array
    {
        if (! function_exists('imagecreatefromstring')) return [$bin, $mime, null, null];
        if ($mime === 'image/webp' && ! function_exists('imagecreatefromwebp')) return [$bin, $mime, null, null];
        $im = @imagecreatefromstring($bin);
        if (! $im) return [$bin, $mime, null, null];
        $w = imagesx($im); $h = imagesy($im);
        // Un JPEG que ya cabe se guarda tal cual: recomprimirlo solo pierde calidad (y a veces pesa más).
        if ($mime === 'image/jpeg' && max($w, $h) <= self::LADO_MAX) { imagedestroy($im); return [$bin, $mime, $w, $h]; }
        if (max($w, $h) > self::LADO_MAX) {
            $k = self::LADO_MAX / max($w, $h);
            $nuevo = imagescale($im, (int) round($w * $k), (int) round($h * $k));
            if ($nuevo) { imagedestroy($im); $im = $nuevo; }
        }
        $lienzo = imagecreatetruecolor(imagesx($im), imagesy($im));
        imagefill($lienzo, 0, 0, imagecolorallocate($lienzo, 255, 255, 255));
        imagecopy($lienzo, $im, 0, 0, 0, 0, imagesx($im), imagesy($im));
        ob_start(); imagejpeg($lienzo, null, 86); $jpg = (string) ob_get_clean();
        $w2 = imagesx($lienzo); $h2 = imagesy($lienzo);
        imagedestroy($im); imagedestroy($lienzo);
        return $jpg !== '' ? [$jpg, 'image/jpeg', $w2, $h2] : [$bin, $mime, $w, $h];
    }
}
