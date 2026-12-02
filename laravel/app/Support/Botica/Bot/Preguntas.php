<?php

namespace App\Support\Botica\Bot;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Preguntas y respuestas del dueño (FAQ), tabla `bot_preguntas` (Conocimiento del bot, fase 2).
 *
 * Cada pregunta lleva su forma canónica, hasta 10 variantes (otras maneras de preguntarlo), la respuesta que sale por WhatsApp
 * (≤ 1000 caracteres, `*negrita*` permitida), un adjunto opcional (una foto o video del almacén, como los pasos del guion),
 * una prioridad (la «alta» gana a las reglas genéricas del motor) y un estado (borrador | activa | inactiva). Los borradores
 * vienen de documentos (`origen = documento:{id}`), de Aprendizaje (`aprendizaje:{id}`), de un CSV o de la mano del dueño.
 *
 * Lo que el dueño escribe es un hecho del turno: sus cifras entran en $S['extra'] y el Verificador las admite. Lo único que no se
 * acepta ni al guardar es «pago confirmado» y el voseo (reglas duras de la casa). Si la respuesta no lleva «mi king», el vocativo
 * se antepone AL ENVIAR (Conocimiento::conVocativo), no al guardar.
 *
 * Cómo la encuentra el bot: Conocimiento::responder() → Preguntas::buscar(): coincidencia exacta normalizada con la pregunta o una
 * variante = 1,0; si no, un puntaje que mezcla las palabras de contenido en común (lexemas del español, con el diccionario de
 * PostgreSQL) y la similitud de trigramas (la misma de pg_trgm). Las candidatas normalizadas y sus lexemas se guardan al escribir.
 */
final class Preguntas
{
    public const MAX_VARIANTES = 10;
    public const MAX_PREGUNTA = 300;
    public const MAX_RESPUESTA = 1000;
    public const MAX_POR_EMPRESA = 500;
    public const ESTADOS = ['borrador', 'activa', 'inactiva'];
    public const PRIORIDADES = ['normal', 'alta'];

    private static ?bool $hay = null;
    /** @var array<string,array> */
    private static array $cache = [];

    public static function disponible(): bool
    {
        try {
            return self::$hay ??= Schema::hasTable('bot_preguntas');
        } catch (\Throwable $e) {
            return false;
        }
    }

    // ═════════════════════════ lectura ═════════════════════════

    /**
     * @param  array{q?:string,categoria?:string,estado?:string,origen?:string,pagina?:int,por_pagina?:int} $f
     * @return array{items:array,total:int,pagina:int,paginas:int,conteo:array,categorias:array}
     */
    public static function lista(int $cid, array $f = []): array
    {
        $por = max(1, min(self::MAX_POR_EMPRESA, (int) ($f['por_pagina'] ?? 20)));
        $pag = max(1, (int) ($f['pagina'] ?? 1));
        $q = DB::table('bot_preguntas')->where('company_id', $cid);
        if (! empty($f['estado']) && in_array($f['estado'], self::ESTADOS, true)) $q->where('estado', $f['estado']);
        if (isset($f['categoria']) && $f['categoria'] !== '') $q->where('categoria', $f['categoria']);
        if (! empty($f['origen'])) $q->where('origen', 'like', str_replace(['%', '_'], ['\\%', '\\_'], (string) $f['origen']) . '%');
        if (! empty($f['q'])) {
            $t = '%' . str_replace(['%', '_'], ['\\%', '\\_'], mb_strtolower(trim((string) $f['q']))) . '%';
            $q->where(fn ($w) => $w->whereRaw('LOWER(pregunta) LIKE ?', [$t])->orWhereRaw('LOWER(respuesta) LIKE ?', [$t])->orWhereRaw('LOWER(CAST(variantes AS TEXT)) LIKE ?', [$t]));
        }
        $total = (int) (clone $q)->count();
        $rows = $q->orderByRaw("CASE estado WHEN 'borrador' THEN 0 WHEN 'activa' THEN 1 ELSE 2 END")->orderByDesc('id')
            ->offset(($pag - 1) * $por)->limit($por)->get();
        $conteo = ['borrador' => 0, 'activa' => 0, 'inactiva' => 0];
        foreach (DB::table('bot_preguntas')->where('company_id', $cid)->selectRaw('estado, COUNT(*) AS n')->groupBy('estado')->get() as $c) $conteo[(string) $c->estado] = (int) $c->n;
        $cats = DB::table('bot_preguntas')->where('company_id', $cid)->whereNotNull('categoria')->where('categoria', '!=', '')->distinct()->orderBy('categoria')->pluck('categoria')->all();
        return ['items' => $rows->map(fn ($r) => self::formatear($r))->all(), 'total' => $total, 'pagina' => $pag, 'paginas' => max(1, (int) ceil($total / $por)), 'conteo' => $conteo, 'categorias' => $cats];
    }

    public static function ver(int $cid, int $id): ?array
    {
        $r = DB::table('bot_preguntas')->where('company_id', $cid)->where('id', $id)->first();
        return $r ? self::formatear($r) : null;
    }

    public static function formatear(object $r): array
    {
        $adj = $r->adjunto ? json_decode((string) $r->adjunto, true) : null;
        return [
            'id' => (int) $r->id, 'pregunta' => (string) $r->pregunta, 'variantes' => array_values((array) (json_decode((string) $r->variantes, true) ?: [])),
            'respuesta' => (string) $r->respuesta, 'adjunto' => is_array($adj) ? $adj : null, 'categoria' => (string) ($r->categoria ?? ''),
            'prioridad' => (string) $r->prioridad, 'estado' => (string) $r->estado, 'origen' => (string) $r->origen,
            'veces_usada' => (int) $r->veces_usada, 'ultima_vez' => $r->ultima_vez ? (string) $r->ultima_vez : null,
            'creada_por' => $r->created_by, 'created_at' => (string) $r->created_at, 'updated_at' => (string) $r->updated_at,
        ];
    }

    /**
     * Las preguntas ACTIVAS listas para buscar (con sus candidatas normalizadas y lexemas), por empresa. Se cachea por petición
     * y se invalida al escribir.
     *
     * @param 'alta'|'normal'|'todas' $prioridad
     * @return array<int,array{id:int,pregunta:string,prioridad:string,candidatas:string[],lexemas:array<int,string[]>}>
     */
    public static function activas(int $cid, string $prioridad = 'todas'): array
    {
        $k = "{$cid}:{$prioridad}:" . Conocimiento::version($cid);
        if (isset(self::$cache[$k])) return self::$cache[$k];
        if (count(self::$cache) > 20) self::$cache = [];
        $q = DB::table('bot_preguntas')->where('company_id', $cid)->where('estado', 'activa');
        if ($prioridad === 'alta') $q->where('prioridad', 'alta'); elseif ($prioridad === 'normal') $q->where('prioridad', 'normal');
        $out = [];
        foreach ($q->orderBy('id')->get(['id', 'pregunta', 'prioridad', 'candidatas', 'lexemas']) as $r) {
            $c = (array) (json_decode((string) $r->candidatas, true) ?: []);
            $l = (array) (json_decode((string) $r->lexemas, true) ?: []);
            if (! $c) continue;
            $out[] = ['id' => (int) $r->id, 'pregunta' => (string) $r->pregunta, 'prioridad' => (string) $r->prioridad, 'candidatas' => $c, 'lexemas' => $l];
        }
        return self::$cache[$k] = $out;
    }

    public static function olvidar(): void
    {
        self::$cache = [];
    }

    // ═════════════════════════ búsqueda ═════════════════════════

    /**
     * Las preguntas que más se parecen al texto, de mayor a menor puntaje (0 a 1). Una fila por pregunta (la mejor de sus candidatas).
     *
     * @param 'alta'|'normal'|'todas' $prioridad
     * @return array<int,array{id:int,pregunta:string,prioridad:string,puntaje:float,candidata:string,exacta:bool}>
     */
    public static function buscar(int $cid, string $texto, string $prioridad = 'todas', int $max = 5): array
    {
        $filas = self::activas($cid, $prioridad);
        if (! $filas) return [];
        $qn = Conocimiento::consultaNorm($texto);
        if ($qn === '') return [];
        $qLex = Conocimiento::lexemas([$qn])[0] ?? [];
        $out = [];
        foreach ($filas as $f) {
            $mejor = 0.0; $cual = $f['candidatas'][0];
            foreach ($f['candidatas'] as $i => $c) {
                $p = Conocimiento::puntaje($qn, $qLex, (string) $c, (array) ($f['lexemas'][$i] ?? []));
                if ($p > $mejor) { $mejor = $p; $cual = (string) $c; }
            }
            if ($mejor > 0.3) $out[] = ['id' => $f['id'], 'pregunta' => $f['pregunta'], 'prioridad' => $f['prioridad'], 'puntaje' => round($mejor, 4), 'candidata' => $cual, 'exacta' => $mejor >= 1.0];
        }
        usort($out, fn ($a, $b) => [$b['puntaje'], $b['prioridad'] === 'alta' ? 1 : 0, -$b['id']] <=> [$a['puntaje'], $a['prioridad'] === 'alta' ? 1 : 0, -$a['id']]);
        return array_slice($out, 0, $max);
    }

    /** La pregunta activa con ese id (para menús y flujos), con su respuesta y adjunto; null si no existe o no está activa. */
    public static function activa(int $cid, int $id): ?array
    {
        $r = DB::table('bot_preguntas')->where('company_id', $cid)->where('id', $id)->where('estado', 'activa')->first();
        return $r ? self::formatear($r) : null;
    }

    /** Anota que el bot la usó (solo en vivo). */
    /** Respuesta del dueño y su medio; registra la fuente para el verificador. */
    public static function mensajes(array $p, array &$S): array
    {
        $S['extra'][] = $p['respuesta'];
        $t = Conocimiento::conVocativo($p['respuesta'], $S);
        if (! empty($p['adjunto']['ruta'])) return [['texto' => $t, 'interactivo' => ['medio' => $p['adjunto'] + ['pie' => $t, 'guion' => 'pregunta', 'paso' => 0]]]];
        return [$t];
    }

    public static function usada(int $cid, int $id): void
    {
        try {
            DB::table('bot_preguntas')->where('company_id', $cid)->where('id', $id)->update(['veces_usada' => DB::raw('veces_usada + 1'), 'ultima_vez' => now()]);
        } catch (\Throwable $e) { /* el contador no frena la respuesta */ }
    }

    // ═════════════════════════ escritura ═════════════════════════

    /**
     * Crea (`$id` null) o edita. Solo se tocan las claves que vienen. Lanza \InvalidArgumentException con un mensaje para la pantalla.
     */
    public static function guardar(int $cid, ?int $id, array $in, ?string $usuario = null): array
    {
        if (! self::disponible()) throw new \RuntimeException('El conocimiento todavía no está instalado (falta la migración bot_conocimiento).');
        $actual = $id ? self::ver($cid, $id) : null;
        if ($id && ! $actual) throw new \InvalidArgumentException('Esa pregunta no existe.');
        $n = $actual ?? ['pregunta' => '', 'variantes' => [], 'respuesta' => '', 'adjunto' => null, 'categoria' => '', 'prioridad' => 'normal', 'estado' => 'borrador', 'origen' => 'manual'];

        if (array_key_exists('pregunta', $in)) {
            $p = trim(preg_replace('/\s+/u', ' ', (string) $in['pregunta']));
            if ($p === '') throw new \InvalidArgumentException('Escribe la pregunta.');
            if (mb_strlen($p) > self::MAX_PREGUNTA) throw new \InvalidArgumentException('La pregunta pasa de ' . self::MAX_PREGUNTA . ' caracteres.');
            $n['pregunta'] = $p;
        }
        if (array_key_exists('variantes', $in)) {
            if (! is_array($in['variantes'])) throw new \InvalidArgumentException('Las otras formas de preguntarlo no son válidas.');
            $n['variantes'] = self::limpiarVariantes(array_values($in['variantes']), $n['pregunta']);
        } elseif (array_key_exists('pregunta', $in) && $n['variantes']) {
            $n['variantes'] = self::limpiarVariantes($n['variantes'], $n['pregunta']);
        }
        if (array_key_exists('respuesta', $in)) {
            $r = trim((string) $in['respuesta']);
            if ($r === '') throw new \InvalidArgumentException('Escribe la respuesta.');
            if (mb_strlen($r) > self::MAX_RESPUESTA) throw new \InvalidArgumentException('La respuesta pasa de ' . self::MAX_RESPUESTA . ' caracteres.');
            $viol = Verificador::verificar($r, Verificador::permitido($cid, [], $r));
            if ($viol) throw new \InvalidArgumentException('La respuesta rompe una regla de la casa: ' . implode('; ', $viol) . '.');
            $n['respuesta'] = $r;
        }
        if (array_key_exists('categoria', $in)) {
            $c = trim(preg_replace('/\s+/u', ' ', (string) $in['categoria']));
            if (mb_strlen($c) > 60) throw new \InvalidArgumentException('La categoría pasa de 60 caracteres.');
            $n['categoria'] = $c;
        }
        if (array_key_exists('prioridad', $in)) {
            if (! in_array($in['prioridad'], self::PRIORIDADES, true)) throw new \InvalidArgumentException('La prioridad es «normal» o «alta».');
            $n['prioridad'] = (string) $in['prioridad'];
        }
        if (array_key_exists('estado', $in)) {
            if (! in_array($in['estado'], self::ESTADOS, true)) throw new \InvalidArgumentException('El estado es borrador, activa o inactiva.');
            $n['estado'] = (string) $in['estado'];
        }
        if (array_key_exists('origen', $in) && ! $actual) $n['origen'] = mb_substr((string) $in['origen'], 0, 40) ?: 'manual';
        if (array_key_exists('adjunto', $in)) {
            $n['adjunto'] = self::limpiarAdjunto($cid, $in['adjunto']);
        }
        if ($n['pregunta'] === '') throw new \InvalidArgumentException('Escribe la pregunta.');
        if ($n['respuesta'] === '') throw new \InvalidArgumentException('Escribe la respuesta.');
        if (! $actual && DB::table('bot_preguntas')->where('company_id', $cid)->count() >= self::MAX_POR_EMPRESA) {
            throw new \InvalidArgumentException('Llegaste al máximo de ' . self::MAX_POR_EMPRESA . ' preguntas. Borra las que ya no uses.');
        }

        $candidatas = array_values(array_unique(array_filter(array_map(fn ($t) => Conocimiento::consultaNorm((string) $t), array_merge([$n['pregunta']], $n['variantes'])))));
        if (! $candidatas) throw new \InvalidArgumentException('La pregunta no tiene palabras que el bot pueda buscar.');
        if ($n['estado'] !== 'inactiva') {
            $choque = self::choque($cid, $id, $candidatas);
            if ($choque) throw new \InvalidArgumentException("Esa forma de preguntar ya la tiene otra pregunta: «{$choque['pregunta']}» (n.º {$choque['id']}). Cámbiala o edita la otra: si no, el bot no sabría cuál responder.");
        }
        $lexemas = Conocimiento::lexemas($candidatas);

        $fila = [
            'pregunta' => $n['pregunta'], 'variantes' => json_encode($n['variantes'], JSON_UNESCAPED_UNICODE), 'respuesta' => $n['respuesta'],
            'adjunto' => $n['adjunto'] ? json_encode($n['adjunto'], JSON_UNESCAPED_UNICODE) : null, 'categoria' => $n['categoria'] !== '' ? $n['categoria'] : null,
            'prioridad' => $n['prioridad'], 'estado' => $n['estado'], 'candidatas' => json_encode($candidatas, JSON_UNESCAPED_UNICODE),
            'lexemas' => json_encode($lexemas, JSON_UNESCAPED_UNICODE), 'updated_at' => now(),
        ];
        if ($id) {
            DB::table('bot_preguntas')->where('company_id', $cid)->where('id', $id)->update($fila);
        } else {
            $id = (int) DB::table('bot_preguntas')->insertGetId($fila + ['company_id' => $cid, 'origen' => $n['origen'], 'created_by' => $usuario !== null ? mb_substr($usuario, 0, 80) : null, 'created_at' => now()]);
        }
        // El archivo que ya no usa ninguna pregunta se borra del almacén.
        if ($actual && ($actual['adjunto']['ruta'] ?? null) && ($actual['adjunto']['ruta'] ?? null) !== ($n['adjunto']['ruta'] ?? null)) self::borrarArchivoSiSobra($cid, (string) $actual['adjunto']['ruta']);
        Conocimiento::tocar($cid);
        return self::ver($cid, $id);
    }

    public static function estado(int $cid, int $id, string $estado, ?string $usuario = null): array
    {
        return self::guardar($cid, $id, ['estado' => $estado], $usuario);
    }

    public static function borrar(int $cid, int $id): bool
    {
        $r = self::ver($cid, $id);
        if (! $r) return false;
        DB::table('bot_preguntas')->where('company_id', $cid)->where('id', $id)->delete();
        if ($r['adjunto']['ruta'] ?? null) self::borrarArchivoSiSobra($cid, (string) $r['adjunto']['ruta']);
        Conocimiento::tocar($cid);
        return true;
    }

    /** Pasa a «activa» todos los borradores (o los de un origen). Devuelve cuántos y cuáles no se pudieron (por choques). */
    public static function aprobarBorradores(int $cid, ?string $origen = null): array
    {
        $q = DB::table('bot_preguntas')->where('company_id', $cid)->where('estado', 'borrador');
        if ($origen) $q->where('origen', 'like', str_replace(['%', '_'], ['\\%', '\\_'], $origen) . '%');
        $ok = 0; $fallos = [];
        foreach ($q->orderBy('id')->get(['id', 'pregunta']) as $r) {
            try { self::guardar($cid, (int) $r->id, ['estado' => 'activa']); $ok++; }
            catch (\InvalidArgumentException $e) { $fallos[] = ['id' => (int) $r->id, 'pregunta' => (string) $r->pregunta, 'error' => $e->getMessage()]; }
        }
        return ['aprobadas' => $ok, 'fallos' => $fallos];
    }

    // ═════════════════════════ importar / exportar ═════════════════════════

    /**
     * Importa varias líneas `pregunta | respuesta` (también separadas por tabulador o `;`) o un CSV con encabezado
     * (pregunta, respuesta, variantes, categoria, prioridad, estado). Llegan como borradores salvo que se pida otro estado.
     *
     * @return array{creadas:int,errores:array<int,array{linea:int,error:string}>}
     */
    public static function importar(int $cid, string $contenido, string $estado = 'borrador', ?string $usuario = null, string $origen = 'csv'): array
    {
        if (! in_array($estado, ['borrador', 'activa'], true)) $estado = 'borrador';
        $contenido = preg_replace('/^\xEF\xBB\xBF/', '', $contenido);
        $lineas = preg_split('/\r\n|\n|\r/', (string) $contenido);
        $creadas = 0; $errores = [];
        $esCsv = false; $cols = [];
        $primera = null;
        foreach ($lineas as $k => $l) { if (trim($l) !== '') { $primera = $k; break; } }
        if ($primera !== null) {
            $sep = self::separador($lineas[$primera]);
            $cab = array_map(fn ($x) => Texto::norm((string) $x), str_getcsv($lineas[$primera], $sep, '"', ''));
            if (in_array('pregunta', $cab, true) && in_array('respuesta', $cab, true)) { $esCsv = true; $cols = array_flip($cab); $lineas[$primera] = ''; }
        }
        if ($esCsv) {
            $stream = fopen('php://temp', 'r+'); fwrite($stream, $contenido); rewind($stream);
            $lineas = []; $encabezado = false;
            while (($fila = fgetcsv($stream, 0, $sep, '"', '')) !== false) {
                if ($fila === [null]) continue;
                if (! $encabezado) { $encabezado = true; continue; }
                $lineas[] = $fila;
            }
            fclose($stream);
        }
        foreach ($lineas as $k => $l) {
            if (! is_array($l) && trim($l) === '') continue;
            $n = $k + 1;
            try {
                if ($esCsv) {
                    $c = is_array($l) ? $l : str_getcsv($l, $sep, '"', '');
                    $get = fn (string $col) => isset($cols[$col]) ? trim((string) ($c[$cols[$col]] ?? '')) : '';
                    $in = ['pregunta' => $get('pregunta'), 'respuesta' => $get('respuesta'), 'categoria' => $get('categoria'),
                        'variantes' => array_values(array_filter(array_map('trim', preg_split('/\s*\|\|\s*/u', $get('variantes')) ?: []), fn ($v) => $v !== ''))];
                    if (in_array($get('prioridad'), self::PRIORIDADES, true)) $in['prioridad'] = $get('prioridad');
                    $e = $get('estado');
                    $in['estado'] = $estado;
                } else {
                    $sep2 = str_contains($l, '|') ? '|' : (str_contains($l, "\t") ? "\t" : ';');
                    $partes = array_map('trim', explode($sep2, $l, 2));
                    if (count($partes) < 2 || $partes[0] === '' || $partes[1] === '') throw new \InvalidArgumentException('Falta la pregunta o la respuesta (usa «pregunta | respuesta»).');
                    $in = ['pregunta' => $partes[0], 'respuesta' => $partes[1], 'estado' => $estado];
                }
                self::guardar($cid, null, $in + ['origen' => $origen], $usuario);
                $creadas++;
            } catch (\InvalidArgumentException $e) {
                $errores[] = ['linea' => $n, 'error' => $e->getMessage()];
            }
            if (count($errores) >= 50) { $errores[] = ['linea' => $n, 'error' => 'Demasiados errores: se detuvo la importación.']; break; }
        }
        return ['creadas' => $creadas, 'errores' => $errores];
    }

    /** CSV con BOM (Excel lo abre con tildes), separado por «;», una fila por pregunta. */
    public static function exportar(int $cid): string
    {
        $f = fopen('php://temp', 'r+');
        fputcsv($f, ['pregunta', 'respuesta', 'variantes', 'categoria', 'prioridad', 'estado'], ';', '"', '');
        foreach (DB::table('bot_preguntas')->where('company_id', $cid)->orderBy('id')->get() as $r) {
            fputcsv($f, [(string) $r->pregunta, (string) $r->respuesta, implode(' || ', (array) (json_decode((string) $r->variantes, true) ?: [])),
                (string) ($r->categoria ?? ''), (string) $r->prioridad, (string) $r->estado], ';', '"', '');
        }
        rewind($f);
        $csv = stream_get_contents($f);
        fclose($f);
        return "\xEF\xBB\xBF" . $csv;
    }

    private static function separador(string $linea): string
    {
        return substr_count($linea, ';') >= substr_count($linea, ',') ? ';' : ',';
    }

    // ═════════════════════════ de otros módulos ═════════════════════════

    /**
     * Crea borradores a partir de pares {pregunta, respuesta, variantes?} (los sugeridos de un documento). Cada par se valida igual
     * que una pregunta escrita a mano; los que no valen se devuelven con su motivo.
     *
     * @return array{creadas:int[],descartadas:array<int,array{pregunta:string,motivo:string}>}
     */
    public static function crearBorradores(int $cid, array $pares, string $origen, ?string $usuario = null): array
    {
        $ids = []; $desc = [];
        foreach ($pares as $p) {
            try {
                $r = self::guardar($cid, null, ['pregunta' => (string) ($p['pregunta'] ?? ''), 'respuesta' => (string) ($p['respuesta'] ?? ''),
                    'variantes' => array_values((array) ($p['variantes'] ?? [])), 'estado' => 'borrador', 'origen' => $origen], $usuario);
                $ids[] = $r['id'];
            } catch (\InvalidArgumentException $e) {
                $desc[] = ['pregunta' => mb_substr((string) ($p['pregunta'] ?? ''), 0, 80), 'motivo' => $e->getMessage()];
            }
        }
        return ['creadas' => $ids, 'descartadas' => $desc];
    }

    /** Convierte un caso de Aprendizaje (sin respuesta, respuesta mala o regla nueva) en una pregunta en borrador. */
    public static function desdeAprendizaje(int $cid, int $casoId, array $in = [], ?string $usuario = null): array
    {
        $caso = Aprendizaje::ver($cid, $casoId);
        if (! $caso) throw new \InvalidArgumentException('Ese caso no existe.');
        $pregunta = trim((string) ($in['pregunta'] ?? $caso['texto']));
        $respuesta = trim((string) ($in['respuesta'] ?? ($caso['sugerencia']['respuesta'] ?? '')));
        if ($respuesta === '') throw new \InvalidArgumentException('Escribe la respuesta que debe dar el bot: el caso no trae una recomendada.');
        if (! Enmascarar::limpio($pregunta)) throw new \InvalidArgumentException('La pregunta del cliente viene con datos ocultos (números, nombres). Reescríbela con tus palabras.');
        $variantes = array_values(array_filter(array_map('strval', (array) ($in['variantes'] ?? ($caso['sugerencia']['frases'] ?? []))), fn ($f) => $f !== '' && Enmascarar::limpio($f)));
        return self::guardar($cid, null, ['pregunta' => $pregunta, 'variantes' => array_slice($variantes, 0, self::MAX_VARIANTES), 'respuesta' => $respuesta,
            'estado' => 'borrador', 'origen' => 'aprendizaje:' . $casoId, 'categoria' => (string) ($in['categoria'] ?? '')], $usuario);
    }

    // ═════════════════════════ adjunto ═════════════════════════

    /** Guarda la foto o el video de una pregunta (misma regla que los pasos del guion). @return array{adjunto:?array,error:?string} */
    public static function subirAdjunto(int $cid, string $bin, string $mime, string $nombre = ''): array
    {
        $r = Guion::subir($cid, 'faq', $bin, $mime, $nombre);
        if ($r['error'] !== null) return ['adjunto' => null, 'error' => $r['error']];
        $img = $r['imagen'];
        return ['adjunto' => $img + ['tipo' => $img['mime'] === 'video/mp4' ? 'video' : 'foto'], 'error' => null];
    }

    /** El adjunto validado: archivo de ESTA empresa en el almacén de guiones, foto o video. */
    private static function limpiarAdjunto(int $cid, $a): ?array
    {
        if ($a === null || $a === [] || $a === '') return null;
        if (! is_array($a)) throw new \InvalidArgumentException('El adjunto no es válido.');
        $ruta = Guion::rutaDe($cid, (string) ($a['ruta'] ?? ''));
        if ($ruta === null) throw new \InvalidArgumentException('El adjunto no es de este negocio: súbelo de nuevo.');
        $mime = strtolower((string) ($a['mime'] ?? 'image/jpeg'));
        if (! isset(Guion::MIMES[$mime])) throw new \InvalidArgumentException('El adjunto debe ser una foto JPEG, PNG o WebP, o un video mp4.');
        return [
            'ruta' => $ruta, 'disco' => in_array($a['disco'] ?? '', ['s3', 'local'], true) ? $a['disco'] : 's3', 'mime' => $mime,
            'tipo' => $mime === 'video/mp4' ? 'video' : 'foto', 'nombre' => mb_substr(trim((string) ($a['nombre'] ?? basename($ruta))), 0, 80),
            'ancho' => (int) ($a['ancho'] ?? 0) ?: null, 'alto' => (int) ($a['alto'] ?? 0) ?: null, 'bytes' => (int) ($a['bytes'] ?? 0) ?: null,
        ];
    }

    /** Borra un archivo del almacén si ninguna otra pregunta lo usa. */
    private static function borrarArchivoSiSobra(int $cid, string $ruta): void
    {
        try {
            if (DB::table('bot_preguntas')->where('company_id', $cid)->whereRaw('CAST(adjunto AS TEXT) LIKE ?', ['%' . str_replace(['%', '_'], ['\\%', '\\_'], $ruta) . '%'])->exists()) return;
            Guion::borrarFoto($cid, $ruta);
        } catch (\Throwable $e) { /* un archivo huérfano no rompe nada */ }
    }

    /** ¿Alguna pregunta de la empresa usa este archivo? (para que la vista previa solo sirva archivos propios) */
    public static function usaArchivo(int $cid, string $archivo): ?array
    {
        $ruta = Guion::rutaDe($cid, $archivo);
        if ($ruta === null) return null;
        $r = DB::table('bot_preguntas')->where('company_id', $cid)->whereRaw('CAST(adjunto AS TEXT) LIKE ?', ['%' . str_replace(['%', '_'], ['\\%', '\\_'], $ruta) . '%'])->first();
        return $r ? ((array) json_decode((string) $r->adjunto, true)) : null;
    }

    // ═════════════════════════ validaciones ═════════════════════════

    /** @param string[] $v @return string[] */
    private static function limpiarVariantes(array $v, string $principal): array
    {
        if (count($v) > self::MAX_VARIANTES) throw new \InvalidArgumentException('Máximo ' . self::MAX_VARIANTES . ' formas más de preguntarlo.');
        $vistas = [Texto::norm($principal) => true];
        $out = [];
        foreach ($v as $i => $x) {
            $x = trim(preg_replace('/\s+/u', ' ', (string) (is_array($x) ? ($x['texto'] ?? '') : $x)));
            if ($x === '') continue;
            if (mb_strlen($x) > self::MAX_PREGUNTA) throw new \InvalidArgumentException('La forma n.º ' . ($i + 1) . ' de preguntarlo pasa de ' . self::MAX_PREGUNTA . ' caracteres.');
            $k = Texto::norm($x);
            if ($k === '' || isset($vistas[$k])) continue;
            $vistas[$k] = true;
            $out[] = $x;
        }
        return $out;
    }

    /** ¿Otra pregunta (activa o en borrador) tiene alguna de estas formas de preguntar, ya normalizada? */
    private static function choque(int $cid, ?int $id, array $candidatas): ?array
    {
        $q = DB::table('bot_preguntas')->where('company_id', $cid)->whereIn('estado', ['activa', 'borrador']);
        if ($id) $q->where('id', '!=', $id);
        foreach ($q->get(['id', 'pregunta', 'candidatas']) as $o) {
            $otras = (array) (json_decode((string) $o->candidatas, true) ?: []);
            if (array_intersect($candidatas, $otras)) return ['id' => (int) $o->id, 'pregunta' => (string) $o->pregunta];
        }
        return null;
    }
}
