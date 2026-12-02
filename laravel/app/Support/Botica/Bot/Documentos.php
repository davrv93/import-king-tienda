<?php

namespace App\Support\Botica\Bot;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Symfony\Component\Process\ExecutableFinder;
use Symfony\Component\Process\Process;

/**
 * Documentos del dueño (PDF, Word, texto) para que el bot sepa qué responder: tablas `bot_documentos` y `bot_fragmentos`.
 *
 * Subir: multipart de hasta 10 MB, máximo 30 documentos por empresa, y el tipo sale de la FIRMA del archivo (un .exe renombrado a
 * .pdf no entra). El original va al almacén de archivos (s3 = Garage, o local) bajo conocimiento/{company_id}/.
 *
 * Extraer SIN dependencias nuevas de Composer (el vendor/ del servidor no se actualiza con un deploy normal):
 *   - DOCX: ZipArchive + word/document.xml (párrafos, listas y tablas);
 *   - PDF: `pdftotext` si existe en el contenedor; si no, o si el PDF no trae texto (escaneado), Gemini lee el archivo
 *     (`inline_data application/pdf`) y devuelve el texto plano; sin Gemini se avisa claramente;
 *   - TXT: directo (UTF-8, o Windows-1252/ISO-8859-1 convertido).
 * Se procesa en segundo plano (después de responder la petición): el estado `procesando → listo | error` se ve en la pantalla.
 *
 * Trocear: ~500 caracteres cortando por párrafo y oración, con ~80 de solape, máximo 600. Buscar: texto completo en español
 * (to_tsvector sobre el texto sin tildes) + trigramas pg_trgm; el puntaje mezcla cuántas palabras de la pregunta están en el fragmento
 * y la similitud de trigramas.
 *
 * «Sugerir preguntas»: Gemini propone hasta 12 pares fieles al texto (sin cifras que no estén en el documento) que quedan como
 * borradores de Preguntas, pendientes de que el dueño los apruebe.
 */
final class Documentos
{
    public const MAX_BYTES = 10 * 1048576;
    public const MAX_DOCUMENTOS = 30;
    public const MAX_TEXTO = 400 * 1024;
    public const FRAGMENTO = 500;
    public const FRAGMENTO_MAX = 600;
    public const SOLAPE = 80;
    public const MAX_SUGERIDAS = 12;
    public const TIPOS = ['pdf', 'docx', 'txt'];
    /** Un documento «procesando» más tiempo que esto se da por interrumpido. */
    public const VENCE_MIN = 12;

    // ═════════════════════════ lectura ═════════════════════════

    public static function disponible(): bool
    {
        return Conocimiento::tabla('bot_documentos') && Conocimiento::tabla('bot_fragmentos');
    }

    /** @return array<int,array> sin el texto completo */
    public static function lista(int $cid): array
    {
        self::vencidos($cid);
        return DB::table('bot_documentos')->where('company_id', $cid)->orderByDesc('id')
            ->get(['id', 'titulo', 'nombre_original', 'tipo', 'bytes', 'estado', 'error', 'fragmentos_n', 'activo', 'created_by', 'procesado_at', 'sugeridas_at', 'created_at', 'updated_at'])
            ->map(fn ($r) => self::formatear($r))->all();
    }

    /** Con una vista previa del texto (los primeros ~2.000 caracteres). */
    public static function ver(int $cid, int $id, bool $texto = true): ?array
    {
        $r = DB::table('bot_documentos')->where('company_id', $cid)->where('id', $id)->first();
        if (! $r) return null;
        $d = self::formatear($r);
        if ($texto) {
            $t = (string) ($r->texto ?? '');
            $d['texto_chars'] = mb_strlen($t);
            $d['vista_previa'] = mb_substr($t, 0, 2000);
        }
        return $d;
    }

    private static function formatear(object $r): array
    {
        return ['id' => (int) $r->id, 'titulo' => (string) $r->titulo, 'nombre_original' => $r->nombre_original, 'tipo' => (string) $r->tipo, 'bytes' => (int) $r->bytes,
            'estado' => (string) $r->estado, 'error' => $r->error, 'fragmentos' => (int) $r->fragmentos_n, 'activo' => (bool) $r->activo, 'creado_por' => $r->created_by,
            'procesado_at' => $r->procesado_at ? (string) $r->procesado_at : null, 'sugeridas_at' => $r->sugeridas_at ? (string) $r->sugeridas_at : null,
            'created_at' => (string) $r->created_at, 'updated_at' => (string) $r->updated_at];
    }

    /** Los fragmentos de un documento (para la vista previa por fragmentos). */
    public static function fragmentos(int $cid, int $id, int $limite = 200): array
    {
        return DB::table('bot_fragmentos')->where('company_id', $cid)->where('documento_id', $id)->orderBy('orden')->limit($limite)
            ->get(['id', 'orden', 'texto'])->map(fn ($f) => ['id' => (int) $f->id, 'orden' => (int) $f->orden, 'texto' => (string) $f->texto])->all();
    }

    /** Un «procesando» olvidado (el proceso murió) pasa a error para que se pueda reprocesar. */
    private static function vencidos(int $cid): void
    {
        try {
            DB::table('bot_documentos')->where('company_id', $cid)->where('estado', 'procesando')->where('updated_at', '<', now()->subMinutes(self::VENCE_MIN))
                ->update(['estado' => 'error', 'error' => 'El procesamiento se interrumpió. Toca «Reprocesar».', 'updated_at' => now()]);
        } catch (\Throwable $e) { /* solo cosmético */ }
    }

    // ═════════════════════════ subir ═════════════════════════

    /**
     * Valida y guarda el archivo; devuelve el documento en estado `procesando`. El que llama programa `procesar($id)` DESPUÉS de
     * responder la petición. Lanza \InvalidArgumentException con un mensaje para la pantalla.
     */
    public static function subir(int $cid, string $bin, string $nombreOriginal, ?string $titulo = null, ?string $usuario = null): array
    {
        if (! self::disponible()) throw new \RuntimeException('El conocimiento todavía no está instalado (falta la migración bot_conocimiento).');
        if ($bin === '') throw new \InvalidArgumentException('El archivo está vacío.');
        if (strlen($bin) > self::MAX_BYTES) throw new \InvalidArgumentException('El archivo pasa de 10 MB.');
        if (DB::table('bot_documentos')->where('company_id', $cid)->count() >= self::MAX_DOCUMENTOS) {
            throw new \InvalidArgumentException('Llegaste al máximo de ' . self::MAX_DOCUMENTOS . ' documentos. Borra alguno que ya no uses.');
        }
        $tipo = self::tipoDe($bin);
        if ($tipo === null) throw new \InvalidArgumentException('Solo se aceptan PDF, Word (.docx) y texto (.txt). Si es un Word antiguo (.doc), guárdalo como .docx.');
        $hash = hash('sha256', $bin);
        $dup = DB::table('bot_documentos')->where('company_id', $cid)->where('ruta', 'like', "conocimiento/{$cid}/" . substr($hash, 0, 16) . '.%')->first(['titulo']);
        if ($dup) throw new \InvalidArgumentException("Ese archivo ya está cargado como «{$dup->titulo}».");

        $nombre = trim(preg_replace('/[^\p{L}\p{N} ._()\-]/u', '', pathinfo($nombreOriginal, PATHINFO_FILENAME)));
        $titulo = trim(preg_replace('/\s+/u', ' ', (string) ($titulo ?? ''))) ?: ($nombre !== '' ? $nombre : 'Documento');
        $titulo = mb_substr($titulo, 0, 160);
        $ruta = "conocimiento/{$cid}/" . substr($hash, 0, 16) . ".{$tipo}";
        $disco = null;
        foreach (['s3', 'local'] as $dk) {
            try {
                if (Storage::disk($dk)->put($ruta, $bin)) { $disco = $dk; break; }
            } catch (\Throwable $e) {
                Log::warning("Documento del bot en {$dk}: " . $e->getMessage());
            }
        }
        if ($disco === null) throw new \RuntimeException('No se pudo guardar el archivo en el almacén.');
        $id = (int) DB::table('bot_documentos')->insertGetId([
            'company_id' => $cid, 'titulo' => $titulo, 'nombre_original' => mb_substr($nombreOriginal, 0, 200), 'tipo' => $tipo, 'ruta' => $ruta, 'disco' => $disco,
            'bytes' => strlen($bin), 'estado' => 'procesando', 'activo' => true, 'created_by' => $usuario !== null ? mb_substr($usuario, 0, 80) : null,
            'created_at' => now(), 'updated_at' => now(),
        ]);
        Conocimiento::tocar($cid);
        return self::ver($cid, $id, false);
    }

    /** El tipo por la FIRMA del archivo: pdf | docx | txt, o null. */
    public static function tipoDe(string $bin): ?string
    {
        if (strlen($bin) < 4) return null;
        if (str_contains(substr($bin, 0, 1024), '%PDF-')) return 'pdf';
        if (substr($bin, 0, 4) === "PK\x03\x04") return self::esDocx($bin) ? 'docx' : null;
        if (substr($bin, 0, 8) === "\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1") return null;   // Word antiguo (.doc)
        // Texto: sin bytes nulos, ni firmas de ejecutables o imágenes, y legible como UTF-8 o Windows-1252.
        $m = substr($bin, 0, 8192);
        if (str_contains($m, "\0")) return null;
        if (preg_match('/^(MZ|\x7FELF|GIF8|\xFF\xD8\xFF|\x89PNG)/', $m)) return null;
        $ctl = preg_match_all('/[\x00-\x08\x0B\x0E-\x1F]/', $m);
        if ($ctl > max(2, strlen($m) * 0.02)) return null;
        return 'txt';
    }

    private static function esDocx(string $bin): bool
    {
        $tmp = self::temporal($bin);
        try {
            $z = new \ZipArchive();
            if ($z->open($tmp) !== true) return false;
            $ok = $z->locateName('word/document.xml') !== false && $z->locateName('[Content_Types].xml') !== false;
            $z->close();
            return $ok;
        } catch (\Throwable $e) {
            return false;
        } finally {
            @unlink($tmp);
        }
    }

    private static function temporal(string $bin): string
    {
        $dir = storage_path('app/tmp');
        if (! is_dir($dir)) @mkdir($dir, 0775, true);
        $tmp = tempnam(is_dir($dir) && is_writable($dir) ? $dir : sys_get_temp_dir(), 'bkc');
        file_put_contents($tmp, $bin);
        return $tmp;
    }

    // ═════════════════════════ procesar (segundo plano) ═════════════════════════

    /** Extrae el texto, lo trocea y deja el documento `listo` (o `error` con el motivo). Nunca lanza. */
    public static function procesar(int $id): void
    {
        $r = DB::table('bot_documentos')->where('id', $id)->first();
        if (! $r) return;
        $cid = (int) $r->company_id;
        @set_time_limit(240);
        try {
            DB::table('bot_documentos')->where('id', $id)->update(['estado' => 'procesando', 'error' => null, 'updated_at' => now()]);
            $bin = self::leerArchivo($r);
            if ($bin === null) { self::fallar($id, 'El archivo original ya no está en el almacén. Súbelo de nuevo.'); return; }
            $aviso = null;
            $texto = match ((string) $r->tipo) {
                'docx' => self::extraerDocx($bin),
                'pdf' => self::extraerPdf($bin, $aviso, $cid),
                default => self::extraerTxt($bin),
            };
            if ($texto === null || mb_strlen(trim($texto)) < 20) {
                self::fallar($id, $aviso ?: ($r->tipo === 'pdf'
                    ? 'No encontré texto legible en el PDF. Si es una imagen escaneada, pásalo a Word o sube uno con texto seleccionable.'
                    : 'No encontré texto en el archivo.'));
                return;
            }
            $texto = self::limpiarTexto($texto);
            if (strlen($texto) > self::MAX_TEXTO) {
                $texto = rtrim(mb_strcut($texto, 0, self::MAX_TEXTO));
                $aviso = trim(($aviso ? $aviso . ' ' : '') . 'El documento es muy largo: se guardó solo la primera parte (400 KB de texto).');
            }
            $frag = self::trocear($texto);
            DB::transaction(function () use ($id, $cid, $frag, $texto, $aviso) {
                DB::table('bot_fragmentos')->where('documento_id', $id)->delete();
                $filas = [];
                foreach ($frag as $i => $f) {
                    $filas[] = ['documento_id' => $id, 'company_id' => $cid, 'orden' => $i + 1, 'texto' => $f, 'texto_norm' => Texto::norm($f), 'created_at' => now()];
                }
                foreach (array_chunk($filas, 200) as $lote) DB::table('bot_fragmentos')->insert($lote);
                DB::table('bot_documentos')->where('id', $id)->update(['estado' => 'listo', 'error' => $aviso, 'texto' => $texto, 'fragmentos_n' => count($frag), 'procesado_at' => now(), 'updated_at' => now()]);
            });
            Conocimiento::tocar($cid);
        } catch (\Throwable $e) {
            Log::warning("Documento del bot {$id}: " . $e->getMessage() . ' @' . basename($e->getFile()) . ':' . $e->getLine());
            self::fallar($id, 'No se pudo procesar el archivo (' . class_basename($e) . '). Prueba con «Reprocesar».');
        }
    }

    private static function fallar(int $id, string $motivo): void
    {
        DB::table('bot_documentos')->where('id', $id)->update(['estado' => 'error', 'error' => mb_substr($motivo, 0, 500), 'updated_at' => now()]);
        $cid = (int) DB::table('bot_documentos')->where('id', $id)->value('company_id');
        if ($cid) Conocimiento::tocar($cid);
    }

    public static function reprocesar(int $cid, int $id): ?array
    {
        $r = DB::table('bot_documentos')->where('company_id', $cid)->where('id', $id)->first();
        if (! $r) return null;
        DB::table('bot_documentos')->where('id', $id)->update(['estado' => 'procesando', 'error' => null, 'updated_at' => now()]);
        return self::ver($cid, $id, false);
    }

    private static function leerArchivo(object $r): ?string
    {
        foreach (array_values(array_unique(array_filter([(string) $r->disco, 's3', 'local']))) as $dk) {
            try {
                if (Storage::disk($dk)->exists((string) $r->ruta)) return Storage::disk($dk)->get((string) $r->ruta);
            } catch (\Throwable $e) {
                Log::debug("Documento {$r->ruta} en {$dk}: " . $e->getMessage());
            }
        }
        return null;
    }

    /** El archivo original (para descargarlo). @return array{0:?string,1:string,2:string} [binario, nombre, mime] */
    public static function original(int $cid, int $id): array
    {
        $r = DB::table('bot_documentos')->where('company_id', $cid)->where('id', $id)->first();
        if (! $r) return [null, '', ''];
        $mimes = ['pdf' => 'application/pdf', 'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'txt' => 'text/plain; charset=utf-8'];
        $nombre = trim(preg_replace('/[^\p{L}\p{N} ._()\-]/u', '', (string) $r->titulo)) ?: 'documento';
        return [self::leerArchivo($r), $nombre . '.' . $r->tipo, $mimes[$r->tipo] ?? 'application/octet-stream'];
    }

    // ═════════════════════════ extraer ═════════════════════════

    /** Texto de un .docx: párrafos, listas (•) y tablas (celdas separadas por « | »). Null si no se puede abrir. */
    public static function extraerDocx(string $bin): ?string
    {
        $tmp = self::temporal($bin);
        try {
            $z = new \ZipArchive();
            if ($z->open($tmp) !== true) return null;
            $st = $z->statName('word/document.xml');
            if ($st === false || ($st['size'] ?? 0) > 40 * 1048576) { $z->close(); return null; }   // un zip bomba no entra
            $xml = $z->getFromName('word/document.xml');
            $z->close();
            if (! is_string($xml) || $xml === '') return null;
            $dom = new \DOMDocument();
            $prev = libxml_use_internal_errors(true);
            $ok = $dom->loadXML($xml, LIBXML_NONET | LIBXML_COMPACT | LIBXML_PARSEHUGE);
            libxml_clear_errors();
            libxml_use_internal_errors($prev);
            if (! $ok) return null;
            $body = null;
            foreach ($dom->documentElement->childNodes as $c) if ($c instanceof \DOMElement && $c->localName === 'body') $body = $c;
            if (! $body) return null;
            $lineas = [];
            self::bloquesDocx($body, $lineas);
            return trim(preg_replace("/\n{3,}/", "\n\n", implode("\n", $lineas)));
        } catch (\Throwable $e) {
            Log::info('extraerDocx: ' . $e->getMessage());
            return null;
        } finally {
            @unlink($tmp);
        }
    }

    /** @param string[] $lineas */
    private static function bloquesDocx(\DOMElement $padre, array &$lineas): void
    {
        foreach ($padre->childNodes as $n) {
            if (! $n instanceof \DOMElement) continue;
            switch ($n->localName) {
                case 'p':
                    $t = trim(self::parrafoDocx($n));
                    if ($t === '') { if ($lineas && end($lineas) !== '') $lineas[] = ''; break; }
                    $esLista = false; $esTitulo = false;
                    foreach ($n->childNodes as $pp) {
                        if (! $pp instanceof \DOMElement || $pp->localName !== 'pPr') continue;
                        foreach ($pp->childNodes as $x) {
                            if (! $x instanceof \DOMElement) continue;
                            if ($x->localName === 'numPr') $esLista = true;
                            if ($x->localName === 'pStyle' && preg_match('/^(heading|titulo|ttulo|title|subtitle)/i', (string) $x->getAttribute('w:val'))) $esTitulo = true;
                        }
                    }
                    if ($esTitulo && $lineas && end($lineas) !== '') $lineas[] = '';
                    $lineas[] = ($esLista ? '• ' : '') . $t;
                    break;
                case 'tbl':
                    if ($lineas && end($lineas) !== '') $lineas[] = '';
                    foreach ($n->childNodes as $tr) {
                        if (! $tr instanceof \DOMElement || $tr->localName !== 'tr') continue;
                        $celdas = [];
                        foreach ($tr->childNodes as $tc) {
                            if (! $tc instanceof \DOMElement || $tc->localName !== 'tc') continue;
                            $partes = [];
                            foreach ($tc->childNodes as $p) if ($p instanceof \DOMElement && $p->localName === 'p') { $x = trim(self::parrafoDocx($p)); if ($x !== '') $partes[] = $x; }
                            $celdas[] = implode(' ', $partes);
                        }
                        if (array_filter($celdas, fn ($c) => $c !== '')) $lineas[] = implode(' | ', $celdas);
                    }
                    $lineas[] = '';
                    break;
                case 'sdt':
                    foreach ($n->childNodes as $c) if ($c instanceof \DOMElement && $c->localName === 'sdtContent') self::bloquesDocx($c, $lineas);
                    break;
            }
        }
    }

    private static function parrafoDocx(\DOMElement $p): string
    {
        $t = '';
        foreach ($p->childNodes as $n) {
            if (! $n instanceof \DOMElement) continue;
            switch ($n->localName) {
                case 'r':
                    foreach ($n->childNodes as $x) {
                        if (! $x instanceof \DOMElement) continue;
                        if ($x->localName === 't') $t .= $x->textContent;
                        elseif ($x->localName === 'tab') $t .= "\t";
                        elseif (in_array($x->localName, ['br', 'cr'], true)) $t .= "\n";
                        elseif ($x->localName === 'noBreakHyphen') $t .= '-';
                    }
                    break;
                case 'hyperlink': case 'smartTag': case 'ins': case 'sdt': case 'sdtContent': case 'fldSimple':
                    $t .= self::parrafoDocx($n);
                    break;
            }
        }
        return $t;
    }

    /** Texto plano de un .txt: UTF-8 o, si no lo es, Windows-1252. */
    public static function extraerTxt(string $bin): string
    {
        $bin = preg_replace('/^\xEF\xBB\xBF/', '', $bin);
        if (! mb_check_encoding($bin, 'UTF-8')) $bin = mb_convert_encoding($bin, 'UTF-8', 'Windows-1252');
        return $bin;
    }

    /** Texto de un PDF: pdftotext si hay; si no (o sin texto), Gemini. `$aviso` recibe lo que el dueño debe saber. */
    public static function extraerPdf(string $bin, ?string &$aviso = null, int $cid = 0): ?string
    {
        // Los PDF se transcriben con Gemini; los Word se extraen directamente.
        // Sin pdftotext o sin texto (PDF escaneado): lo lee Gemini.
        if (! ConocimientoGemini::disponible()) {
            $aviso = 'Este PDF no trae texto que se pueda leer sin IA (¿está escaneado?) y no hay clave de Gemini en el servidor. Pásalo a Word o sube uno con texto seleccionable.';
            return null;
        }
        $prompt = 'Transcribe el texto de este PDF de forma fiel, en español, como texto plano. Respeta los párrafos (una línea en blanco entre ellos), las listas (con «- ») y las tablas '
            . '(una fila por línea, celdas separadas por « | »). No resumas, no expliques, no agregues comentarios ni encabezados tuyos, no inventes nada ni completes lo que no se lea. '
            . 'Si el PDF no tiene texto legible, responde exactamente: SIN_TEXTO';
        $g = ConocimientoGemini::generar([['text' => $prompt], ['inline_data' => ['mime_type' => 'application/pdf', 'data' => base64_encode($bin)]]],
            ['cid' => $cid, 'temperatura' => 0.0, 'max_tokens' => 30000, 'presupuesto' => 200, 'por_llamada' => 150]);
        if ($g['texto'] === null) {
            $aviso = 'No se pudo leer el PDF con la IA (' . ($g['error'] ?? 'sin respuesta') . '). Prueba con «Reprocesar» en unos minutos.';
            return null;
        }
        $txt = trim(preg_replace('/^```(?:\w+)?\s*|\s*```$/', '', $g['texto']));
        if (preg_match('/^SIN[_ ]TEXTO\b/i', $txt)) { $aviso = 'No encontré texto legible en el PDF (¿es una imagen escaneada o está vacío?).'; return null; }
        if (($g['fin'] ?? '') === 'MAX_TOKENS') $aviso = 'El PDF es largo: la IA leyó solo la primera parte. Si falta algo, súbelo dividido en dos.';
        return $txt;
    }

    /** `pdftotext` (poppler) si existe en el servidor. Null si no está o no devuelve nada. */
    private static function pdftotext(string $bin): ?string
    {
        try {
            $exe = (new ExecutableFinder())->find('pdftotext');
            if (! $exe) return null;
            $tmp = self::temporal($bin);
            try {
                $p = new Process([$exe, '-enc', 'UTF-8', '-nopgbrk', $tmp, '-']);
                $p->setTimeout(60);
                $p->run();
                return $p->isSuccessful() ? $p->getOutput() : null;
            } finally {
                @unlink($tmp);
            }
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** Sin controles raros, saltos normalizados y a lo más una línea en blanco seguida. */
    public static function limpiarTexto(string $t): string
    {
        $t = str_replace(["\r\n", "\r", "\x0B", "\x0C", "\xC2\xA0"], ["\n", "\n", "\n", "\n", ' '], $t);
        $t = preg_replace('/[^\P{C}\n\t]/u', '', $t) ?? $t;
        $t = preg_replace('/[ \t]+/u', ' ', $t);
        $t = preg_replace('/ ?\n ?/', "\n", $t);
        $t = preg_replace("/\n{3,}/", "\n\n", $t);
        return trim($t);
    }

    // ═════════════════════════ trocear ═════════════════════════

    /**
     * Fragmentos de ~FRAGMENTO caracteres (máximo FRAGMENTO_MAX) cortando por párrafo y oración, con SOLAPE de ~80 caracteres
     * (la cola del fragmento anterior, desde un límite de palabra). @return string[]
     */
    public static function trocear(string $texto): array
    {
        $segs = [];
        foreach (preg_split('/\n+/u', trim($texto)) ?: [] as $linea) {
            $linea = trim($linea);
            if ($linea === '') continue;
            $primero = true;
            foreach (self::oraciones($linea) as $o) { $segs[] = ['t' => $o, 'nuevo' => $primero]; $primero = false; }
        }
        $out = [];
        $cur = ''; $solo = true;   // $solo: lo que hay en $cur es únicamente el solape (nada nuevo)
        foreach ($segs as $s) {
            $sep = $cur === '' ? '' : ($s['nuevo'] ? "\n" : ' ');
            if ($cur !== '' && ! $solo && mb_strlen($cur) + mb_strlen($sep) + mb_strlen($s['t']) > self::FRAGMENTO + 20) {
                $out[] = $cur;
                $cur = self::cola($cur);
                $solo = true;
                $sep = $cur === '' ? '' : ($s['nuevo'] ? "\n" : ' ');
                if (mb_strlen($cur) + mb_strlen($sep) + mb_strlen($s['t']) > self::FRAGMENTO_MAX) { $cur = ''; $sep = ''; }
            } elseif ($solo && $cur !== '' && mb_strlen($cur) + mb_strlen($sep) + mb_strlen($s['t']) > self::FRAGMENTO_MAX) {
                $cur = ''; $sep = '';
            }
            $cur .= $sep . $s['t'];
            $solo = false;
        }
        if ($cur !== '' && ! $solo) $out[] = $cur;
        return $out;
    }

    /** Las oraciones de una línea; ninguna pasa de ~480 caracteres (las más largas se cortan en un espacio). @return string[] */
    private static function oraciones(string $linea): array
    {
        $partes = preg_split('/(?<=[.!?…:;])\s+(?=[\p{Lu}¿¡"“(\d•\-])/u', $linea) ?: [$linea];
        $out = [];
        foreach ($partes as $p) {
            $p = trim($p);
            while (mb_strlen($p) > 480) {
                $c = mb_substr($p, 0, 480);
                $e = (int) mb_strrpos($c, ' ');
                $corte = $e > 240 ? $e : 480;
                $out[] = trim(mb_substr($p, 0, $corte));
                $p = trim(mb_substr($p, $corte));
            }
            if ($p !== '') $out[] = $p;
        }
        return $out;
    }

    /** Los últimos ~SOLAPE caracteres de un fragmento, empezando en un límite de palabra (o de oración si cae cerca). */
    private static function cola(string $t): string
    {
        if (mb_strlen($t) <= self::SOLAPE) return '';
        $c = mb_substr($t, -self::SOLAPE);
        $e = mb_strpos($c, ' ');
        if ($e !== false) $c = mb_substr($c, $e + 1);
        return trim($c);
    }

    // ═════════════════════════ buscar ═════════════════════════

    /**
     * Los fragmentos que más se parecen a la pregunta, de los documentos ACTIVOS y listos de la empresa. Texto completo en español
     * (cualquier palabra de contenido de la pregunta) y, si hay pg_trgm, similitud de trigramas. Puntaje 0–1 = 70 % cuánto de la
     * pregunta está en el fragmento (lexemas) + 30 % trigramas; se descartan los que no llegan a Conocimiento::RAG_MIN o no comparten
     * al menos dos palabras de contenido (una si la pregunta solo tiene una).
     *
     * @return array<int,array{id:int,documento_id:int,titulo:string,orden:int,texto:string,puntaje:float,cobertura:float,similitud:float}>
     */
    public static function buscar(int $cid, string $texto, ?int $docFoco = null, int $max = 4): array
    {
        if (! self::disponible() || DB::getDriverName() !== 'pgsql') return [];
        $qn = Conocimiento::consultaNorm($texto);
        if ($qn === '') return [];
        $qLex = Conocimiento::lexemas([$qn])[0] ?? [];
        $qLex = array_values(array_filter($qLex, fn ($l) => preg_match('/^[a-z0-9]{2,}$/', $l)));
        if (! $qLex) return [];
        $trgm = Conocimiento::hayTrigramas();
        $orq = implode(' | ', $qLex);
        $sel = $trgm ? 'word_similarity(?, f.texto_norm)' : '0';
        $dondeSim = $trgm ? 'OR word_similarity(?, f.texto_norm) > 0.4' : '';
        $bind = $trgm ? [$qn, $cid, $cid, $orq, $qn, $orq] : [$cid, $cid, $orq, $orq];
        $sql = "SELECT f.id, f.documento_id, f.orden, f.texto, d.titulo, array_to_json(tsvector_to_array(f.tsv))::text AS lex, {$sel} AS wsim
                FROM bot_fragmentos f JOIN bot_documentos d ON d.id = f.documento_id
                WHERE f.company_id = ? AND d.company_id = ? AND d.activo = true AND d.estado = 'listo'
                  AND (f.tsv @@ to_tsquery('simple', ?) {$dondeSim})
                ORDER BY ts_rank_cd(f.tsv, to_tsquery('simple', ?)) DESC, f.id LIMIT 40";
        try {
            $rows = DB::select($sql, $bind);
        } catch (\Throwable $e) {
            Log::info('Documentos::buscar: ' . $e->getMessage());
            return [];
        }
        $out = [];
        foreach ($rows as $r) {
            $lex = (array) json_decode((string) $r->lex, true);
            $inter = count(array_intersect($qLex, $lex));
            if ($inter < min(2, count($qLex))) continue;
            $cov = $inter / count($qLex);
            $sim = $trgm ? max(0.0, min(1.0, (float) $r->wsim)) : $cov;
            $p = 0.7 * $cov + 0.3 * $sim;
            if ($docFoco && (int) $r->documento_id === $docFoco) $p = min(1.0, $p + 0.08);
            if ($p < Conocimiento::RAG_MIN) continue;
            $out[] = ['id' => (int) $r->id, 'documento_id' => (int) $r->documento_id, 'titulo' => (string) $r->titulo, 'orden' => (int) $r->orden, 'texto' => (string) $r->texto,
                'puntaje' => round($p, 4), 'cobertura' => round($cov, 4), 'similitud' => round($sim, 4)];
        }
        usort($out, fn ($a, $b) => [$b['puntaje'], $a['orden']] <=> [$a['puntaje'], $b['orden']]);
        return array_slice($out, 0, max(1, $max));
    }

    /** El comienzo de un documento (primeros fragmentos hasta ~`$max` caracteres), para el menú y los flujos. */
    public static function apertura(int $cid, int $id, int $max = 700): ?array
    {
        $d = DB::table('bot_documentos')->where('company_id', $cid)->where('id', $id)->where('activo', true)->where('estado', 'listo')->first(['id', 'titulo']);
        if (! $d) return null;
        $t = '';
        foreach (DB::table('bot_fragmentos')->where('company_id', $cid)->where('documento_id', $id)->orderBy('orden')->limit(4)->pluck('texto') as $f) {
            if ($t !== '' && mb_strlen($t) + mb_strlen($f) + 1 > $max) break;
            $t .= ($t === '' ? '' : "\n") . $f;
        }
        if ($t === '') return null;
        return ['id' => (int) $d->id, 'titulo' => (string) $d->titulo, 'texto' => Conocimiento::recortar($t, $max)];
    }

    // ═════════════════════════ administrar ═════════════════════════

    public static function renombrar(int $cid, int $id, array $in): ?array
    {
        $r = DB::table('bot_documentos')->where('company_id', $cid)->where('id', $id)->first();
        if (! $r) return null;
        $upd = ['updated_at' => now()];
        if (array_key_exists('titulo', $in)) {
            $t = trim(preg_replace('/\s+/u', ' ', (string) $in['titulo']));
            if ($t === '') throw new \InvalidArgumentException('Escribe el título del documento.');
            $upd['titulo'] = mb_substr($t, 0, 160);
        }
        if (array_key_exists('activo', $in)) $upd['activo'] = filter_var($in['activo'], FILTER_VALIDATE_BOOLEAN);
        DB::table('bot_documentos')->where('id', $id)->update($upd);
        Conocimiento::tocar($cid);
        return self::ver($cid, $id, false);
    }

    public static function borrar(int $cid, int $id): bool
    {
        $r = DB::table('bot_documentos')->where('company_id', $cid)->where('id', $id)->first();
        if (! $r) return false;
        DB::table('bot_documentos')->where('id', $id)->delete();   // los fragmentos caen en cascada
        if (! DB::table('bot_documentos')->where('company_id', $cid)->where('ruta', $r->ruta)->exists()) {
            foreach (['s3', 'local'] as $dk) {
                try { if (Storage::disk($dk)->exists((string) $r->ruta)) Storage::disk($dk)->delete((string) $r->ruta); } catch (\Throwable $e) { /* un archivo huérfano no rompe nada */ }
            }
        }
        Conocimiento::tocar($cid);
        return true;
    }

    // ═════════════════════════ sugerir preguntas ═════════════════════════

    /**
     * Pide a Gemini hasta 12 pares pregunta/respuesta fieles al texto y los deja como borradores de Preguntas (origen `documento:{id}`).
     * Las respuestas no pueden traer una cifra que no esté en el documento. Gemini solo ve el texto del documento del dueño.
     *
     * @return array{creadas:int,ids:int[],descartadas:array,error:?string,modelo:?string,tokens:int,ms:int}
     */
    public static function sugerirPreguntas(int $cid, int $id, ?string $usuario = null): array
    {
        $r = ['creadas' => 0, 'ids' => [], 'descartadas' => [], 'error' => null, 'modelo' => null, 'tokens' => 0, 'ms' => 0];
        $d = DB::table('bot_documentos')->where('company_id', $cid)->where('id', $id)->first();
        if (! $d) { $r['error'] = 'No existe ese documento.'; return $r; }
        if ($d->estado !== 'listo' || trim((string) $d->texto) === '') { $r['error'] = 'El documento todavía no está listo.'; return $r; }
        if (! ConocimientoGemini::disponible()) { $r['error'] = 'No hay clave de Gemini en el servidor.'; return $r; }
        if ($d->sugeridas_at && strtotime((string) $d->sugeridas_at) > time() - 60) { $r['error'] = 'Espera un minuto antes de pedir más sugerencias de este documento.'; return $r; }
        DB::table('bot_documentos')->where('id', $id)->update(['sugeridas_at' => now()]);

        $texto = Conocimiento::recortar((string) $d->texto, 30000);
        $sistema = 'Lees un documento de un negocio de perfumes árabes (Imports King, Lima, Perú) y propones preguntas frecuentes de clientes con su respuesta, '
            . 'para un bot de WhatsApp. Reglas: (1) cada respuesta usa SOLO lo que dice el documento, sin agregar datos tuyos; (2) NO escribas ninguna cifra, precio, fecha, plazo ni porcentaje que no esté en el documento; '
            . '(3) español de Perú, de tú (nunca vos), 1 a 3 líneas por respuesta (máximo 450 caracteres), sin la palabra «documento»; (4) no hables de precios ni de stock de perfumes concretos; '
            . '(5) nunca digas que un pago está confirmado; (6) cada pregunta como la escribiría un cliente por WhatsApp, y 2 a 4 variantes distintas de preguntarla. '
            . 'Si el documento no da para 12, devuelve menos. No repitas temas. '
            . 'Responde SOLO este JSON: {"preguntas":[{"pregunta":"...","variantes":["..."],"respuesta":"..."}]}';
        $g = ConocimientoGemini::generar([['text' => "Documento «{$d->titulo}»:\n\n" . $texto]], ['cid' => $cid, 'sistema' => $sistema, 'temperatura' => 0.2, 'max_tokens' => 6000, 'json' => true, 'presupuesto' => 90, 'por_llamada' => 70]);
        $r['modelo'] = $g['modelo']; $r['tokens'] = $g['tokens']; $r['ms'] = $g['ms'];
        if ($g['texto'] === null) { $r['error'] = 'Gemini no contestó (' . ($g['error'] ?? 'sin respuesta') . '). Prueba de nuevo en un rato.'; return $r; }
        $j = ConocimientoGemini::json($g['texto']);
        $lista = is_array($j) ? ($j['preguntas'] ?? (array_is_list($j) ? $j : [])) : [];
        if (! is_array($lista) || ! $lista) { $r['error'] = 'Gemini no devolvió preguntas utilizables.'; return $r; }

        $corpus = Texto::norm((string) $d->texto);
        $pares = [];
        foreach (array_slice($lista, 0, self::MAX_SUGERIDAS + 4) as $p) {
            if (! is_array($p)) continue;
            $preg = trim((string) ($p['pregunta'] ?? '')); $resp = trim((string) ($p['respuesta'] ?? ''));
            if ($preg === '' || $resp === '') continue;
            // Fiel al texto: toda cifra de la respuesta debe estar en el documento.
            $ajena = null;
            if (preg_match_all('/\d+(?:[.,]\d+)?/', $resp, $mm)) {
                foreach ($mm[0] as $n) if (! preg_match('/(?<![\d.,])' . preg_quote($n, '/') . '(?![\d])/', $corpus)) { $ajena = $n; break; }
            }
            if ($ajena !== null) { $r['descartadas'][] = ['pregunta' => mb_substr($preg, 0, 80), 'motivo' => "la respuesta trae la cifra {$ajena}, que no está en el documento"]; continue; }
            if (Conocimiento::contradiceCatalogo($cid, $resp)) { $r['descartadas'][] = ['pregunta' => mb_substr($preg, 0, 80), 'motivo' => 'habla de precio o stock de un perfume (eso sale del catálogo)']; continue; }
            $pares[] = ['pregunta' => $preg, 'respuesta' => $resp, 'variantes' => array_slice(array_values(array_filter(array_map('strval', (array) ($p['variantes'] ?? [])))), 0, 4)];
            if (count($pares) >= self::MAX_SUGERIDAS) break;
        }
        $c = Preguntas::crearBorradores($cid, $pares, "documento:{$id}", $usuario);
        $r['ids'] = $c['creadas']; $r['creadas'] = count($c['creadas']); $r['descartadas'] = array_merge($r['descartadas'], $c['descartadas']);
        if (! $r['creadas'] && ! $r['error']) $r['error'] = 'Ninguna sugerencia pasó las reglas (cifras fieles, sin voseo, sin repetir preguntas que ya tienes).';
        return $r;
    }
}
