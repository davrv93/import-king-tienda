<?php

namespace App\Support\Gerencia;

use App\Http\Controllers\Api\QuoteController;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;

/**
 * Cotización por WhatsApp — el titular la dicta o la escribe y el bot la
 * registra en el MISMO módulo del cotizador de la app (tabla «quotes», la
 * que abre la pantalla «Cotizaciones»), con su enlace público y su PDF.
 *
 * QUÉ HACE. «cotiza 10 paracetamol 500 y 5 amoxicilina para Juan Pérez» →
 * resuelve cada producto contra el catálogo REAL (mismo buscador difuso que
 * usa «stock»), arma la cotización con los precios de venta reales, la guarda
 * como COT-#### y responde con el enlace público. Después pregunta si la manda
 * por correo (adjunta el PDF), por PDF aquí mismo (WhatsApp), o ambos.
 *
 * NADA INVENTADO. Si un producto no está en el catálogo, NO se inventa ni el
 * producto ni su precio: se avisa cuál quedó fuera y se cotiza el resto. Si no
 * queda ninguno, no se registra nada.
 *
 * REUTILIZA. Los totales, el correlativo y el PDF salen del mismo criterio que
 * {@see QuoteController} (IGV incluido en el precio, COT-#### por empresa,
 * A4 con logo). El PDF viene de QuoteController::construirPdf para no duplicar.
 *
 * MULTI-TENANT. company_id SIEMPRE explícito: DB::table() se salta el scope de
 * Eloquent y el bot corre en instancias con varias empresas.
 */
class Cotizacion
{
    /** Igual que Bot::TTL_FLUJO: la conversación de la cotización caduca en 15 min. */
    private const TTL = 900;

    /** ¿La frase pide una cotización? («cotiza», «cotízame», «cotización», «proforma»). */
    public static function esIntencion(string $t): bool
    {
        // Sin tildes: la voz transcribe «cotízame», «cotización» con acento.
        return (bool) preg_match('/\bcotiz|\bproform/u', self::sinTildes($t));
    }

    // ═════════════════════════ crear ═════════════════════════

    /**
     * Arma y registra la cotización a partir de la frase. Deja la conversación
     * en «coti_entrega» para preguntar cómo entregarla.
     *
     * @return string[]
     */
    public static function crear(int $cid, string $numero, string $llave, string $frase): array
    {
        if (! Schema::hasTable('quotes')) {
            Cache::forget($llave);
            return ['🧾 Esta instalación todavía no tiene el módulo de cotizaciones. Pídele al soporte que corra las migraciones.'];
        }

        [$items, $cliente, $noEncontrados] = self::parsear($cid, $frase);

        if (empty($items)) {
            Cache::put($llave, 'coti', self::TTL);   // se queda para reintentar
            $msg = '🧾 No pude armar la cotización: ';
            $msg .= $noEncontrados
                ? 'no encontré en el catálogo ' . self::listar($noEncontrados) . '.'
                : 'dime los productos con su cantidad.';
            $msg .= "\n\nEscríbeme, por ejemplo: «10 paracetamol 500 y 5 amoxicilina para Juan».\n*0* para el menú.";
            return [$msg];
        }

        try {
            $quote = self::insertarQuote($cid, $items, $cliente);
        } catch (\Throwable $e) {
            Log::warning('Gerencia cotización: ' . $e->getMessage());
            Cache::forget($llave);
            return ['⚠️ No pude registrar la cotización ahora mismo. Intenta de nuevo en un momento.'];
        }

        $co  = DB::table('companies')->where('id', $cid)->first();
        $url = self::urlPublica($co, (string) ($quote->public_token ?? ''));

        $lineas = '';
        foreach ($items as $it) {
            $lineas .= "\n• " . self::cant((float) $it['qty']) . ' × ' . mb_substr((string) $it['name'], 0, 42)
                . ' — ' . self::soles((float) $it['total']);
        }
        $aviso = $noEncontrados
            ? "\n\n⚠️ No incluí (no está en el catálogo): " . self::listar($noEncontrados) . '.'
            : '';

        $out = '🧾 *Cotización ' . $quote->code . '* registrada'
            . ($cliente ? " para *{$cliente}*" : '') . '.'
            . $lineas
            . "\n\n*Total: " . self::soles((float) $quote->total) . '*'
            . $aviso
            . ($url !== '' ? "\n\n🔗 Enlace: " . $url : '');

        Cache::put($llave, 'coti_entrega', self::TTL);
        Cache::put($llave . ':coti', (int) $quote->id, self::TTL);

        $pregunta = "\n\n¿Te la mando por *correo*, te paso el *PDF* por aquí, o *ambos*?\n"
            . '_Responde con un correo (p. ej. cliente@correo.com), «pdf», «ambos» o «no»._';

        return [$out . $pregunta];
    }

    // ═════════════════════════ entrega ═════════════════════════

    /**
     * Segundo paso: el titular dice cómo quiere la cotización —correo, PDF por
     * WhatsApp o ambos—. El correo y el PDF se mandan DESPUÉS de responderle a
     * Evolution (register_shutdown_function), igual que los adjuntos de los
     * reportes: generar y subir toma segundos y aquí no hay apuro.
     *
     * @return string[]
     */
    public static function entrega(int $cid, string $numero, string $llave, string $texto): array
    {
        $qid = (int) Cache::get($llave . ':coti', 0);
        if ($qid <= 0) {
            Cache::forget($llave);
            return ['Esa cotización ya expiró en el chat. Escribe *9* o «cotiza…» para empezar otra.'];
        }

        $t = mb_strtolower(trim($texto));

        // ¿Ya no quiere nada más?
        if (preg_match('/^(no|nada|listo|gracias|ya|as[ií] est[aá]|ninguno|ninguna)\b/u', $t)) {
            self::cerrar($llave);
            return ['👍 Listo. La cotización quedó guardada y el enlace sigue vigente.'];
        }

        $correo = null;
        if (preg_match('/[\w.+-]+@[\w-]+\.[\w.-]+/u', $texto, $mm)) {
            $correo = trim($mm[0], " .,;:");
        }
        $quierePdf    = (bool) preg_match('/\bpdf\b|\barchivo\b|adjunt|por (?:aca|acá|aqui|aquí)|whats/u', $t);
        $quiereAmbos  = (bool) preg_match('/\bambos\b|\bambas\b|los dos|correo y pdf|pdf y correo/u', $t);
        $quiereCorreo = (bool) preg_match('/\bcorreo\b|\bmail\b|\bemail\b|e-mail/u', $t);

        $acciones = [];

        if ($correo !== null) {
            if (! filter_var($correo, FILTER_VALIDATE_EMAIL)) {
                return ['Ese correo no parece válido. Escríbelo completo, p. ej. *cliente@correo.com*.'];
            }
            // ¿Antes había pedido «ambos» sin dar la dirección?
            if (Cache::get($llave . ':coti_pend') === 'ambos') $quierePdf = true;
            Cache::forget($llave . ':coti_pend');

            [$ok, $err] = self::enviarCorreo($cid, $correo, $qid);
            $acciones[] = $ok
                ? "📧 Enviado a *{$correo}* (con el PDF adjunto)."
                : "⚠️ El correo a {$correo} no salió: {$err}";
        } elseif ($quiereCorreo || $quiereAmbos) {
            // Pidió correo pero sin dirección: la pedimos y recordamos si fue «ambos».
            Cache::put($llave . ':coti_pend', $quiereAmbos ? 'ambos' : 'correo', self::TTL);
            return ['📧 ¿A qué correo lo envío? Escríbeme la dirección.'];
        }

        if ($quierePdf || $quiereAmbos) {
            self::programarPdf($cid, $numero, $qid);
            $acciones[] = '📄 Te mando el PDF por aquí en un momento…';
        }

        if (empty($acciones)) {
            return ['No te entendí. Responde con un *correo*, «*pdf*», «*ambos*» o «*no*».'];
        }

        self::cerrar($llave);
        return [implode("\n", $acciones)];
    }

    private static function cerrar(string $llave): void
    {
        Cache::forget($llave);
        Cache::forget($llave . ':coti');
        Cache::forget($llave . ':coti_pend');
    }

    // ═════════════════════════ parser ═════════════════════════

    /**
     * De la frase a [items, cliente, noEncontrados].
     *
     * @return array{0:array,1:?string,2:array}
     */
    private static function parsear(int $cid, string $frase): array
    {
        $texto = trim(mb_substr($frase, 0, 400));

        // Quitar todo lo que va ANTES (y el disparador mismo): «necesito una
        // cotización de …», «hazme una proforma para …». El .*? es perezoso y
        // exige el disparador, así que si no hay ninguno (p. ej. se llegó por la
        // opción 9 y el titular escribió «5 panadol») no borra nada. «cot[ií]z»
        // tolera la tilde de «cotízame»/«cotización» que mete la voz.
        $texto = preg_replace(
            '/^.*?(?:cot[ií]z\p{L}*|proform\p{L}*)\s*(?:de\s+|para\s+|por\s+)?/iu',
            '',
            $texto
        );

        // Cliente: «… para Juan Pérez» al FINAL. Se ancla en el ÚLTIMO «para»
        // (prefijo .* codicioso) para que un producto con «para» —«jarabe para
        // la tos»— no se coma el corte. «para» dentro de «paracetamol» nunca
        // dispara: \bpara\b exige frontera de palabra y no la hay dentro.
        $cliente = null;
        if (preg_match('/^(.*)\bpara\b\s+(?:el\s+|la\s+|los\s+|las\s+|sr\.?\s+|sra\.?\s+|srta\.?\s+|don\s+|do[nñ]a\s+|cliente\s+)?([\p{L}][\p{L}\s\.\'\-]{1,40})\s*$/u', $texto, $mc)) {
            $posible = trim($mc[2]);
            if ($posible !== '' && ! preg_match('/\d/', $posible)) {
                $cliente = self::titulo($posible);
                $texto   = trim($mc[1]);   // lo que queda antes del «para» es el pedido
            }
        }

        // Trocear por conectores: coma, «y», «e», «+», «;», «más».
        $chunks = preg_split('/\s*(?:,|;|\+|\bmas\b|\bm[aá]s\b|\by\b|\be\b)\s*/u', trim($texto));

        $items = [];
        $noEncontrados = [];
        foreach ($chunks as $chunk) {
            $chunk = trim($chunk);
            if ($chunk === '') continue;

            $qty = 1.0;
            $termino = $chunk;

            // Cantidad en dígitos al inicio, con unidad opcional.
            if (preg_match('/^\s*(\d+(?:[.,]\d+)?)\s*(?:cajas?|frascos?|bl[ií]ster\w*|tabletas?|tab\.?|unidades?|und\.?|u\.?|x)?\s+(.+)$/iu', $chunk, $m)) {
                $qty     = (float) str_replace(',', '.', $m[1]);
                $termino = trim($m[2]);
            } else {
                // Cantidad escrita en palabra: «diez paracetamol».
                $par = preg_split('/\s+/u', $chunk, 2);
                $num = self::numeroPalabra($par[0] ?? '');
                if ($num !== null && isset($par[1]) && trim($par[1]) !== '') {
                    $qty     = (float) $num;
                    $termino = trim($par[1]);
                }
            }

            if (mb_strlen(trim($termino)) < 3) continue;
            if ($qty <= 0) $qty = 1.0;

            $prod = Bot::resolverProducto($cid, $termino);
            if ($prod === null) {
                $noEncontrados[] = $termino;
                continue;
            }

            $precio = (float) ($prod->price ?? 0);
            $items[] = [
                'product_id' => (int) $prod->id,
                'name'       => (string) $prod->name,
                'qty'        => $qty,
                'unit_price' => $precio,
                'total'      => round($qty * $precio, 2),
            ];
        }

        return [$items, $cliente, $noEncontrados];
    }

    /** Números escritos en palabra (1–100), para las notas de voz. */
    private static function numeroPalabra(string $w): ?int
    {
        $w = self::sinTildes(mb_strtolower(trim($w)));
        $map = [
            'un' => 1, 'uno' => 1, 'una' => 1, 'dos' => 2, 'tres' => 3, 'cuatro' => 4, 'cinco' => 5,
            'seis' => 6, 'siete' => 7, 'ocho' => 8, 'nueve' => 9, 'diez' => 10, 'once' => 11,
            'doce' => 12, 'trece' => 13, 'catorce' => 14, 'quince' => 15, 'dieciseis' => 16,
            'diecisiete' => 17, 'dieciocho' => 18, 'diecinueve' => 19, 'veinte' => 20,
            'veinticinco' => 25, 'treinta' => 30, 'cuarenta' => 40, 'cincuenta' => 50,
            'sesenta' => 60, 'setenta' => 70, 'ochenta' => 80, 'noventa' => 90, 'cien' => 100, 'ciento' => 100,
        ];
        return $map[$w] ?? null;
    }

    // ═════════════════════════ registro ═════════════════════════

    /**
     * Inserta la cotización en «quotes» con el MISMO criterio que
     * QuoteController::store (IGV incluido en el precio, COT-#### por empresa).
     */
    private static function insertarQuote(int $cid, array $items, ?string $cliente): object
    {
        $subtotal = 0.0;
        $igv = 0.0;
        $norm = [];
        foreach ($items as $it) {
            $qty  = (float) ($it['qty'] ?? 1);
            $unit = (float) ($it['unit_price'] ?? 0);
            // El precio del catálogo trae IGV incluido: se descompone, igual que el controlador.
            $base    = $qty * ($unit / 1.18);
            $lineIgv = $qty * ($unit - ($unit / 1.18));
            $subtotal += $base;
            $igv      += $lineIgv;
            $norm[] = [
                'product_id' => $it['product_id'] ?? null,
                'name'       => $it['name'] ?? 'Producto',
                'qty'        => $qty,
                'unit_price' => $unit,
                'total'      => round($qty * $unit, 2),
            ];
        }
        $subtotal = round($subtotal, 2);
        $igv      = round($igv, 2);
        $total    = round($subtotal + $igv, 2);

        $insert = [
            'company_id'    => $cid,
            'code'          => self::siguienteCodigo($cid),
            'tipo'          => 'cotizacion',
            'status'        => 'vigente',
            'customer_name' => $cliente ?: 'Cliente varios',
            'valid_until'   => now()->addDays(7)->toDateString(),
            'items'         => json_encode($norm),
            'subtotal'      => $subtotal,
            'igv'           => $igv,
            'total'         => $total,
            'notes'         => 'Cotización generada por WhatsApp (gerencia).',
            'created_at'    => now(),
            'updated_at'    => now(),
        ];
        if (Schema::hasColumn('quotes', 'public_token')) {
            $insert['public_token'] = bin2hex(random_bytes(20));
        }

        $id = DB::table('quotes')->insertGetId($insert);
        return DB::table('quotes')->where('id', $id)->first();
    }

    /** Siguiente COT-#### por empresa (patrón de QuoteController::siguienteCodigo). */
    private static function siguienteCodigo(int $cid): string
    {
        $max = DB::table('quotes')
            ->where('company_id', $cid)
            ->where('tipo', 'cotizacion')
            ->where('code', 'like', 'COT-%')
            ->selectRaw("max(cast(nullif(regexp_replace(code, '\\D', '', 'g'), '') as integer)) as n")
            ->value('n');

        return 'COT-' . str_pad((string) (((int) $max) + 1), 4, '0', STR_PAD_LEFT);
    }

    // ═════════════════════════ entrega: PDF y correo ═════════════════════════

    /**
     * Manda el PDF por WhatsApp DESPUÉS de contestarle a Evolution. Igual que
     * Bot::adjuntar usa register_shutdown_function (y no terminating): este
     * método corre a veces desde dentro de un terminating —la nota de voz— y un
     * terminating anidado no se ejecuta; el shutdown de PHP siempre corre.
     */
    private static function programarPdf(int $cid, string $numero, int $quoteId): void
    {
        register_shutdown_function(function () use ($cid, $numero, $quoteId) {
            try {
                $quote = DB::table('quotes')->where('id', $quoteId)->where('company_id', $cid)->first();
                if (! $quote) return;
                $co    = DB::table('companies')->where('id', $cid)->first();
                $items = json_decode($quote->items, true) ?? [];
                $bin   = QuoteController::construirPdf($co, $quote, $items);
                [$ok, $err] = WhatsApp::enviarArchivo($cid, $numero, $bin, $quote->code . '.pdf', '🧾 ' . $quote->code, 'application/pdf');
                if (! $ok) Log::warning("Gerencia cotización PDF: no salió — {$err}");
            } catch (\Throwable $e) {
                Log::warning('Gerencia cotización PDF: ' . $e->getMessage());
            }
        });
    }

    /**
     * Envía la cotización por correo con el PDF adjunto, reutilizando el Mailer
     * configurado. Devuelve [ok, error]; nunca lanza.
     *
     * @return array{0:bool,1:?string}
     */
    private static function enviarCorreo(int $cid, string $destino, int $quoteId): array
    {
        try {
            $quote = DB::table('quotes')->where('id', $quoteId)->where('company_id', $cid)->first();
            if (! $quote) return [false, 'la cotización ya no existe'];
            $co    = DB::table('companies')->where('id', $cid)->first();
            $items = json_decode($quote->items, true) ?? [];
            $marca = self::marca($co);
            $pdf   = QuoteController::construirPdf($co, $quote, $items);
            $url   = self::urlPublica($co, (string) ($quote->public_token ?? ''));
            $html  = self::correoHtml($quote, $items, $url, $marca);

            Mail::html($html, function ($m) use ($destino, $marca, $quote, $pdf) {
                $m->to($destino)->subject('Cotización ' . $quote->code . ' — ' . $marca);
                $m->attachData($pdf, $quote->code . '.pdf', ['mime' => 'application/pdf']);
            });

            return [true, null];
        } catch (\Throwable $e) {
            Log::warning('Gerencia cotización correo: ' . $e->getMessage());
            return [false, 'el servidor de correo no respondió'];
        }
    }

    /** Cuerpo HTML sobrio del correo (sin dependencias externas). */
    private static function correoHtml($quote, array $items, string $url, string $marca): string
    {
        $m = fn ($n) => 'S/ ' . number_format((float) $n, 2);
        $filas = '';
        foreach ($items as $it) {
            $filas .= '<tr>'
                . '<td style="padding:6px 8px;border-bottom:1px solid #eee">' . e((string) ($it['name'] ?? '')) . '</td>'
                . '<td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">' . e(self::cant((float) ($it['qty'] ?? 0))) . '</td>'
                . '<td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">' . $m($it['unit_price'] ?? 0) . '</td>'
                . '<td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">' . $m($it['total'] ?? 0) . '</td>'
                . '</tr>';
        }
        $enlace = $url !== ''
            ? '<p style="margin:16px 0"><a href="' . e($url) . '" style="background:#0f6e56;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Ver la cotización en línea</a></p>'
            : '';
        $validez = $quote->valid_until
            ? '<p style="color:#66757f;font-size:13px">Válida hasta el ' . e(date('d/m/Y', strtotime((string) $quote->valid_until))) . '.</p>'
            : '';

        return '<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#16232e">'
            . '<h2 style="margin:0 0 4px">' . e($marca) . '</h2>'
            . '<div style="color:#66757f;font-size:14px">Cotización ' . e((string) $quote->code) . '</div>'
            . '<p style="margin:14px 0 6px">Estimado(a) <b>' . e((string) ($quote->customer_name ?: 'cliente')) . '</b>, adjuntamos la cotización solicitada:</p>'
            . '<table style="width:100%;border-collapse:collapse;font-size:14px;margin-top:8px">'
            . '<tr style="background:#f2f4f6"><th style="padding:6px 8px;text-align:left">Producto</th><th style="padding:6px 8px;text-align:right">Cant.</th><th style="padding:6px 8px;text-align:right">P. unit.</th><th style="padding:6px 8px;text-align:right">Importe</th></tr>'
            . $filas
            . '<tr><td colspan="3" style="padding:8px;text-align:right;font-weight:700">TOTAL</td><td style="padding:8px;text-align:right;font-weight:700">' . $m($quote->total) . '</td></tr>'
            . '</table>'
            . $enlace
            . $validez
            . '<p style="color:#99a6ad;font-size:12px;margin-top:18px">El detalle completo va en el PDF adjunto. Documento interno; los precios pueden variar después de la fecha de validez. No es comprobante de pago autorizado por SUNAT.</p>'
            . '</div>';
    }

    // ═════════════════════════ util ═════════════════════════

    /**
     * Host público de la instancia + la ruta del cotizador. Mismo criterio que
     * ComprobanteAviso::baseUrl: primero el dominio propio de la empresa, luego
     * el del entorno; nunca localhost (un enlace a 127.0.0.1 no abre en el
     * celular del cliente). Devuelve '' si no hay un host público válido.
     */
    private static function urlPublica($co, string $token): string
    {
        if ($token === '') return '';

        $alias = trim((string) ($co->domain_alias ?? ''));
        if ($alias !== '') {
            $base = 'https://' . rtrim($alias, '/') . '/api';
        } else {
            $base = trim((string) env('PUBLIC_APP_URL', ''));
            if ($base === '' || self::esLocal($base)) $base = trim((string) env('APP_URL', ''));
            if ($base === '' || self::esLocal($base)) return '';
            $base = rtrim($base, '/') . '/api';
        }

        return $base . '/public/coti/' . $token;
    }

    private static function esLocal(string $url): bool
    {
        return (bool) preg_match('~^https?://(?:localhost|127\.\d+\.\d+\.\d+)(?::\d+)?~i', $url);
    }

    private static function marca($co): string
    {
        $m = trim((string) ($co->nombre_comercial ?? '')) ?: trim((string) ($co->razon_social ?? ''));
        return $m !== '' ? $m : 'Tu botica';
    }

    /** Lista legible de nombres: «A», «A y B», «A, B y C». */
    private static function listar(array $xs): string
    {
        $xs = array_values(array_filter(array_map(fn ($x) => '«' . trim((string) $x) . '»', $xs)));
        if (! $xs) return '';
        if (count($xs) === 1) return $xs[0];
        $ultimo = array_pop($xs);
        return implode(', ', $xs) . ' y ' . $ultimo;
    }

    private static function titulo(string $s): string
    {
        return trim(mb_convert_case($s, MB_CASE_TITLE, 'UTF-8'));
    }

    private static function cant(float $q): string
    {
        return rtrim(rtrim(number_format($q, 2, '.', ''), '0'), '.');
    }

    private static function soles(float $v): string
    {
        return 'S/ ' . number_format($v, 2);
    }

    private static function sinTildes(string $t): string
    {
        return strtr($t, ['á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ñ' => 'n', 'ü' => 'u']);
    }
}
