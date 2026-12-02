<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\LoyaltyCard;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

/**
 * MOSTRADOR — lo que el sistema necesita cuando el cliente está delante.
 *
 * Dos bloques, los dos del plan micro:
 *
 *  A) ENTREGA DE UN COMPROBANTE YA EMITIDO (funciones 140 y 142)
 *     · enlace público con token, para poder mandarlo por WhatsApp
 *     · envío por correo con el PDF adjunto (y el XML si SUNAT lo firmó)
 *     · bitácora de envíos: cuándo, por dónde, quién y con qué resultado
 *     · búsqueda de un comprobante interpretando lo que dicte el cliente
 *     Reenviar NUNCA emite nada nuevo: es el MISMO comprobante.
 *
 *  B) RESUMEN DEL CLIENTE PARA EL POS (función 144)
 *     Una sola llamada con nombre, puntos, cumpleaños y deuda. Vive acá —y no
 *     en un controlador propio— porque es la otra mitad del mismo mostrador y
 *     porque el POS no puede permitirse tres pedidos con el cliente esperando.
 *
 * Todo tenant-scoped por company_id, salvo la página pública: ahí el token ES
 * la autorización (mismo criterio que /public/coti/{token}).
 */
class DocumentDeliveryController extends Controller
{
    /* ═══════════════════════════ helpers ═══════════════════════════════ */

    private function tenantId(): int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return (int) ($t->id ?? 0) ?: abort(403, 'Tenant no resuelto.');
    }

    /** Mismo criterio que SaleController: company_id o, si falta, company_ruc. */
    private function scopeSales($query, string $alias = ''): void
    {
        $p = $alias !== '' ? $alias . '.' : '';
        $t = app()->bound('tenant') ? app('tenant') : null;
        if (! $t) { $query->whereRaw('1 = 0'); return; }
        $tid = (int) ($t->id ?? 0);
        $ruc = preg_replace('/\D+/', '', (string) ($t->ruc ?? ''));
        if ($tid > 0 && Schema::hasColumn('sales', 'company_id')) {
            $query->where(function ($w) use ($p, $tid, $ruc) {
                $w->where($p . 'company_id', $tid);
                if ($ruc !== '' && Schema::hasColumn('sales', 'company_ruc')) {
                    $w->orWhere(function ($ww) use ($p, $ruc) {
                        $ww->whereNull($p . 'company_id')->where($p . 'company_ruc', $ruc);
                    });
                }
            });
            return;
        }
        $query->whereRaw('1 = 0');
    }

    private function venta(int $id)
    {
        $q = DB::table('sales')->where('id', $id);
        $this->scopeSales($q);
        return $q->first();
    }

    private function empresa()
    {
        return DB::table('companies')->where('id', $this->tenantId())->first();
    }

    private static function m($n): string
    {
        return 'S/ ' . number_format((float) $n, 2);
    }

    private static function tipoNombre($t): string
    {
        $map = [
            'boleta' => 'Boleta', 'factura' => 'Factura',
            'nota' => 'Nota de venta', 'nota_venta' => 'Nota de venta',
            'ticket' => 'Ticket', 'nota_credito' => 'Nota de crédito',
            'nota_debito' => 'Nota de débito',
        ];
        return $map[(string) $t] ?? (string) ($t ?: 'Comprobante');
    }

    private static function anulada($venta): bool
    {
        return in_array(strtolower((string) ($venta->status ?? '')), ['anulado', 'anulada', 'cancelado', 'cancelled', 'void'], true);
    }

    /** Token del enlace público, creándolo si la venta aún no tiene. */
    private function tokenDe($venta): ?string
    {
        if (! Schema::hasColumn('sales', 'public_token')) return null;
        $tok = trim((string) ($venta->public_token ?? ''));
        if ($tok !== '') return $tok;
        $tok = bin2hex(random_bytes(20));
        DB::table('sales')->where('id', $venta->id)->update(['public_token' => $tok, 'updated_at' => now()]);
        return $tok;
    }

    /**
     * Una fila en la bitácora + la denormalización que lee el listado de
     * Ventas. Un envío efectivo apaga el pill «sin imprimir»: el cliente ya
     * tiene su comprobante, que era el punto.
     */
    private function anotar(Request $request, $venta, string $channel, string $status, ?string $destination, ?string $detail = null): array
    {
        $fila = [
            'company_id'  => $this->tenantId(),
            'sale_id'     => (int) $venta->id,
            'channel'     => $channel,
            'destination' => $destination !== null ? mb_substr($destination, 0, 190) : null,
            'status'      => $status,
            'detail'      => $detail !== null ? mb_substr($detail, 0, 300) : null,
            'user_id'     => $request->user()->id ?? null,
            'user_name'   => $request->user()->name ?? null,
            'created_at'  => now(),
            'updated_at'  => now(),
        ];
        if (Schema::hasTable('document_deliveries')) {
            DB::table('document_deliveries')->insert($fila);
        }

        $upd = [];
        if ($status !== 'fallo') {
            if (Schema::hasColumn('sales', 'last_delivery_at'))      $upd['last_delivery_at'] = now();
            if (Schema::hasColumn('sales', 'last_delivery_channel')) $upd['last_delivery_channel'] = $channel;
            if (Schema::hasColumn('sales', 'print_pending_at'))      $upd['print_pending_at'] = null;
        } elseif ($channel === 'impresion' && Schema::hasColumn('sales', 'print_pending_at')) {
            $upd['print_pending_at'] = now();
        }
        if ($upd) {
            $upd['updated_at'] = now();
            DB::table('sales')->where('id', $venta->id)->update($upd);
        }

        return $fila;
    }

    /* ═════════════ A1 · ENLACE PÚBLICO DEL COMPROBANTE ═════════════════ */

    /**
     * POST /sales/{id}/enlace-publico
     * Devuelve (creándolo la primera vez) el token del enlace público. El
     * frontend arma la URL con su propio API_BASE porque solo él sabe si la
     * instancia vive en un subdominio o bajo un prefijo de path.
     */
    public function enlacePublico($id)
    {
        if (! Schema::hasColumn('sales', 'public_token')) {
            return response()->json(['ok' => false, 'message' => 'Corre las migraciones (sales.public_token no existe).'], 503);
        }
        $venta = $this->venta((int) $id);
        if (! $venta) return response()->json(['ok' => false, 'message' => 'Comprobante no encontrado.'], 404);

        $token = $this->tokenDe($venta);
        return response()->json([
            'ok'    => true,
            'token' => $token,
            'path'  => '/public/comprobante/' . $token,
        ]);
    }

    /**
     * GET /public/comprobante/{token} — PÚBLICO, sin sesión.
     * Es lo que el cliente abre desde el WhatsApp. Solo lectura y solo lo que
     * ya está impreso en su propio comprobante: nada de datos del negocio.
     */
    public function publicShow($token)
    {
        if (! Schema::hasTable('sales') || ! Schema::hasColumn('sales', 'public_token')) abort(404);
        $venta = DB::table('sales')->where('public_token', $token)->first();
        if (! $venta) abort(404);

        $co = DB::table('companies')->where('id', $venta->company_id ?? 0)->first();
        $items = Schema::hasTable('sale_items')
            ? DB::table('sale_items')->where('sale_id', $venta->id)->orderBy('id')->get()
            : collect();

        $titulo = self::tipoNombre($venta->document_type) . ' ' . ($venta->number ?: '');

        $filas = '';
        foreach ($items as $it) {
            $qty = (float) ($it->qty ?? 1);
            $filas .= '<tr><td>' . e($it->product_name ?? '') . '</td>'
                . '<td class="r">' . e(rtrim(rtrim(number_format($qty, 2), '0'), '.')) . '</td>'
                . '<td class="r">' . self::m($it->total ?? ($qty * (float) ($it->unit_price ?? 0))) . '</td></tr>';
        }
        if ($filas === '') {
            $filas = '<tr><td colspan="3" class="muted">Sin detalle de líneas.</td></tr>';
        }

        $cuerpo = '<h2>' . e($titulo) . '</h2>'
            . '<div class="muted">' . e($venta->customer_name ?: 'Cliente varios')
            . ($venta->customer_document ? ' · ' . e($venta->customer_document) : '') . '</div>'
            . '<div class="muted">Emitido el ' . e(date('d/m/Y H:i', strtotime((string) $venta->created_at))) . '</div>'
            . '<table style="margin-top:10px"><tr><th>Producto</th><th class="r">Cant.</th><th class="r">Importe</th></tr>'
            . $filas
            . '<tr class="tot"><td>TOTAL</td><td></td><td class="r">' . self::m($venta->total) . '</td></tr></table>';

        if (self::anulada($venta)) {
            $cuerpo .= '<div class="warn" style="margin-top:12px">Este comprobante fue anulado. Si tienes dudas, comunícate con el negocio.</div>';
        } else {
            $cuerpo .= '<div class="ok" style="margin-top:12px">Este es tu comprobante. Guárdalo o muéstralo desde tu celular.</div>';
        }

        return response($this->publicHtml($co, $titulo, $cuerpo), 200)
            ->header('Content-Type', 'text/html; charset=utf-8')
            ->header('X-Robots-Tag', 'noindex, nofollow');
    }

    /** Página pública con la identidad de la empresa (mismo molde que el cotizador). */
    private function publicHtml($co, string $titulo, string $body): string
    {
        $accent = trim((string) ($co->accent_color ?? '')) ?: '#0f6e56';
        if (preg_match('/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i', $accent, $mm)) {
            $lum = (0.299 * hexdec($mm[1]) + 0.587 * hexdec($mm[2]) + 0.114 * hexdec($mm[3])) / 255;
            if ($lum > 0.85) $accent = '#0f6e56';
        }
        $logo = '';
        $rawLogo = (string) ($co->logo_data ?? '');
        if ($rawLogo !== '') {
            $logo = preg_match('#^data:#i', $rawLogo) ? $rawLogo : ('data:image/png;base64,' . $rawLogo);
        }
        $marca = e($co->nombre_comercial ?? $co->razon_social ?? 'Tu negocio');

        return '<!doctype html><html lang="es"><head><meta charset="utf-8">'
            . '<meta name="viewport" content="width=device-width,initial-scale=1">'
            . '<meta name="robots" content="noindex,nofollow">'
            . '<title>' . e($titulo) . ' — ' . $marca . '</title><style>'
            . 'body{margin:0;font-family:Arial,Helvetica,sans-serif;background:#f2f4f6;color:#16232e}'
            . '.wrap{max-width:520px;margin:0 auto;padding:16px}'
            . '.card{background:#fff;border-radius:14px;border:1px solid #e3e7ea;overflow:hidden;margin-bottom:14px}'
            . '.head{background:' . e($accent) . ';color:#fff;padding:16px 18px}'
            . '.head img{height:44px;display:block;margin-bottom:8px;background:#fff;border-radius:8px;padding:3px}'
            . '.body{padding:16px 18px}'
            . 'h1{font-size:17px;margin:0}h2{font-size:14px;margin:0 0 8px}'
            . '.muted{color:#66757f;font-size:12px}'
            . 'table{width:100%;border-collapse:collapse;font-size:13px}'
            . 'td,th{padding:6px 4px;border-bottom:1px solid #eef1f3;text-align:left}'
            . '.r{text-align:right}.tot{font-weight:800;font-size:15px}'
            . '.ok{background:#e8f6ee;border:1px solid #bfe5cf;border-radius:10px;padding:12px 14px;font-size:14px}'
            . '.warn{background:#fdf3e0;border:1px solid #f0ddb2;border-radius:10px;padding:12px 14px;font-size:14px}'
            . '</style></head><body><div class="wrap"><div class="card">'
            . '<div class="head">' . ($logo ? '<img src="' . $logo . '" alt="">' : '')
            . '<h1>' . $marca . '</h1><div style="font-size:12px;opacity:.85">' . e($titulo) . '</div></div>'
            . '<div class="body">' . $body . '</div></div>'
            . '<div class="muted" style="text-align:center;padding-bottom:16px">Página segura de ' . $marca . ' — no compartas este enlace.</div>'
            . '</div></body></html>';
    }

    /* ═════════════ A2 · ENVIAR EL COMPROBANTE ══════════════════════════ */

    /**
     * POST /sales/{id}/enviar
     * body: canal=correo|whatsapp, email?, phone?, guardar_en_ficha?
     *
     * · correo   → sale del servidor con el PDF adjunto. Es el ÚNICO de los
     *              dos que puede confirmar algo, y por eso el único que
     *              devuelve status 'enviado'.
     * · whatsapp → el backend arma el texto y el enlace wa.me; el navegador
     *              lo abre. Se anota como 'abierto', nunca como entregado:
     *              nadie sabe si el cajero llegó a tocar «enviar».
     */
    public function enviar(Request $request, $id)
    {
        $venta = $this->venta((int) $id);
        if (! $venta) return response()->json(['ok' => false, 'message' => 'Comprobante no encontrado.'], 404);
        if (self::anulada($venta)) {
            return response()->json(['ok' => false, 'message' => 'Este comprobante está anulado: no se reenvía.'], 422);
        }

        $canal = strtolower(trim((string) $request->input('canal', 'correo')));
        if (! in_array($canal, ['correo', 'whatsapp', 'whatsapp_adjunto'], true)) {
            return response()->json(['ok' => false, 'message' => 'Canal no soportado.'], 422);
        }

        $co    = $this->empresa();
        $marca = $co->nombre_comercial ?? $co->razon_social ?? 'Tu negocio';
        $cli   = $venta->customer_id ? DB::table('customers')->where('company_id', $this->tenantId())->where('id', $venta->customer_id)->first() : null;
        $token = $this->tokenDe($venta);

        /* ── WhatsApp CON EL PDF ADJUNTO, desde el servidor ──────────────
         *
         * Distinto del de abajo: aquel abre wa.me en el navegador del cajero y
         * manda un enlace, así que nadie sabe si llegó a tocar «enviar» ni el
         * cliente recibe archivo alguno. Este sale del servidor con la boleta
         * pegada y SÍ puede confirmarse, igual que el correo.
         *
         * Por qué adjuntar y no enlazar: el cliente guarda el PDF en su
         * teléfono. Un enlace depende de que la página siga en pie dentro de
         * seis meses, que es justo cuando lo necesita para un reclamo.
         */
        if ($canal === 'whatsapp_adjunto') {
            $tel = (string) ($request->input('phone') ?: ($cli->phone ?? ''));
            $destino = \App\Support\WhatsApp::normalizar($tel);
            if (! $destino) {
                // 200 y no 422: falta un dato, no es un fallo del cajero. El
                // frontend lo pide ahí mismo y reintenta.
                return response()->json([
                    'ok'      => false,
                    'code'    => 'sin_telefono',
                    'message' => trim($tel) === ''
                        ? 'Escribe el celular del cliente para enviarle la boleta.'
                        : 'Ese número no es un celular válido (debe ser 9XXXXXXXX).',
                ]);
            }

            $cfg = \App\Support\WhatsApp::config($this->tenantId());
            if (! $cfg['configurado'] || ! $cfg['enabled']) {
                return response()->json([
                    'ok' => false, 'code' => 'canal_apagado',
                    'message' => 'El envío por WhatsApp no está activado para esta tienda.',
                ]);
            }
            $estado = \App\Support\WhatsApp::estado($this->tenantId());
            if ($estado !== 'open') {
                return response()->json([
                    'ok' => false, 'code' => 'sesion_caida',
                    'message' => 'El teléfono de la tienda no está vinculado a WhatsApp. Avisa al administrador.',
                ]);
            }

            $this->guardarEnFicha($request, $cli, null, $destino);

            // Mismo armado que la rama de correo: si divergieran, el PDF del
            // adjunto y el del correo mostrarían cosas distintas.
            $items = Schema::hasTable('sale_items')
                ? DB::table('sale_items')->where('sale_id', $venta->id)->orderBy('id')->get()
                : collect();
            $pdf    = $this->comprobantePdf($co, $venta, $items);
            $nombre = $this->nombreArchivo($venta) . '.pdf';

            $quien  = trim((string) ($venta->customer_name ?: ($cli->customer_name ?? '')));
            $primer = $quien !== '' ? explode(' ', $quien)[0] : '';
            // Plantilla del dueño (Tienda → WhatsApp → Ajustes) o el texto de siempre.
            $pie = \App\Support\Botica\ComprobanteWhatsApp::pie($this->tenantId(), $venta, $marca, $quien)
                ?? ($marca . "\n"
                . ($primer !== '' ? 'Hola ' . $primer . ', adjunto' : 'Adjuntamos') . ' tu comprobante '
                . ($venta->number ?: '') . ' por ' . self::m($venta->total)
                . ' del ' . date('d/m/Y', strtotime((string) $venta->created_at)) . '.');

            [$ok, $error] = \App\Support\WhatsApp::enviarArchivo(
                $this->tenantId(), $destino, $pdf, $nombre, $pie
            );

            $this->anotar(
                $request, $venta, 'whatsapp', $ok ? 'enviado' : 'error', $destino,
                $ok ? 'Boleta enviada por WhatsApp con el PDF adjunto.' : ('No se pudo enviar: ' . $error)
            );

            return response()->json([
                'ok'       => $ok,
                'canal'    => 'whatsapp_adjunto',
                'telefono' => $destino,
                'message'  => $ok ? "Boleta enviada al {$destino}." : ('No se pudo enviar: ' . $error),
            ], $ok ? 200 : 200);
        }

        /* ── WhatsApp: enlace, no archivo ────────────────────────────── */
        if ($canal === 'whatsapp') {
            $tel = preg_replace('/\D+/', '', (string) ($request->input('phone') ?: ($cli->phone ?? '')));
            if ($tel === '') {
                // 200 a propósito: no es un error del cajero, es que falta un
                // dato. El frontend lo pide ahí mismo y reintenta; con 422 el
                // `code` se perdería dentro del throw de apiFetch.
                return response()->json([
                    'ok'      => false,
                    'code'    => 'sin_telefono',
                    'message' => 'Este cliente no tiene teléfono registrado. Escribe uno para este envío.',
                ]);
            }
            $this->guardarEnFicha($request, $cli, null, $tel);

            $nombre = trim((string) ($venta->customer_name ?: ($cli->customer_name ?? '')));
            $primer = $nombre !== '' ? explode(' ', $nombre)[0] : '';
            $texto  = $marca . ' 🧾' . "\n"
                . ($primer !== '' ? 'Hola ' . $primer . ', aquí' : 'Aquí') . ' está tu comprobante '
                . ($venta->number ?: '') . ' por ' . self::m($venta->total)
                . ' del ' . date('d/m', strtotime((string) $venta->created_at)) . '.';

            $this->anotar($request, $venta, 'whatsapp', 'abierto', $tel, 'WhatsApp abierto con el mensaje listo (la entrega no se puede confirmar).');

            return response()->json([
                'ok'       => true,
                'canal'    => 'whatsapp',
                'telefono' => $tel,
                'texto'    => $texto,
                'token'    => $token,
                'path'     => $token ? ('/public/comprobante/' . $token) : null,
            ]);
        }

        /* ── Correo: PDF adjunto y confirmación real ─────────────────── */
        $destino = trim((string) $request->input('email', ''));
        if ($destino !== '' && ! filter_var($destino, FILTER_VALIDATE_EMAIL)) {
            return response()->json(['ok' => false, 'message' => 'El correo escrito no es válido.'], 422);
        }
        if ($destino === '') $destino = trim((string) ($cli->email ?? ''));
        if ($destino === '') {
            // Ver la nota de 'sin_telefono': falta un dato, no es un error.
            return response()->json([
                'ok'      => false,
                'code'    => 'sin_correo',
                'message' => 'Este cliente no tiene correo registrado. Escribe uno para este envío.',
            ]);
        }

        $items = Schema::hasTable('sale_items')
            ? DB::table('sale_items')->where('sale_id', $venta->id)->orderBy('id')->get()
            : collect();

        $adjuntos = [];
        try {
            $adjuntos[] = [
                'bin'  => $this->comprobantePdf($co, $venta, $items),
                'name' => $this->nombreArchivo($venta) . '.pdf',
                'mime' => 'application/pdf',
            ];
        } catch (\Throwable $e) {
            Log::warning('Envío de comprobante: no se pudo generar el PDF de ' . ($venta->number ?: $venta->id) . ': ' . $e->getMessage());
            return response()->json(['ok' => false, 'message' => 'No se pudo generar el PDF del comprobante.'], 500);
        }
        $xml = $this->xmlFirmado($venta);
        if ($xml !== null) {
            $adjuntos[] = ['bin' => $xml, 'name' => $this->nombreArchivo($venta) . '.xml', 'mime' => 'application/xml'];
        }

        [$html, $logoBin, $logoMime] = $this->correoHtml($co, $venta, $items);

        try {
            Mail::send('emails.cobranza', ['html' => $html], function ($m) use ($destino, $marca, $venta, $adjuntos, $logoBin, $logoMime) {
                $m->to($destino)->subject(self::tipoNombre($venta->document_type) . ' ' . ($venta->number ?: '') . ' — ' . $marca);
                foreach ($adjuntos as $a) {
                    $m->attachData($a['bin'], $a['name'], ['mime' => $a['mime']]);
                }
                if ($logoBin) {
                    try {
                        $cid = $m->embedData($logoBin, 'logo.png', $logoMime);
                        // Laravel 9 cambio SwiftMailer por Symfony Mailer: el
                        // mensaje ya no es un Swift_Message con setBody(), sino
                        // un Symfony\Component\Mime\Email con html().
                        $correo = $m->getSymfonyMessage();
                        $correo->html(str_replace('__LOGO_CID__', $cid, (string) $correo->getHtmlBody()));
                    } catch (\Throwable $e) { /* sin logo: el correo sale igual */ }
                }
            });
        } catch (\Throwable $e) {
            $this->anotar($request, $venta, 'correo', 'fallo', $destino, $e->getMessage());
            return response()->json([
                'ok'      => false,
                'message' => 'El correo no pudo salir. La venta sigue guardada.',
                'detalle' => $e->getMessage(),
            ], 500);
        }

        $this->guardarEnFicha($request, $cli, $destino, null);
        $adj = count($adjuntos) > 1 ? 'PDF y XML adjuntos' : 'PDF adjunto';
        $this->anotar($request, $venta, 'correo', 'enviado', $destino, $adj);

        return response()->json([
            'ok'        => true,
            'canal'     => 'correo',
            'sent_to'   => $destino,
            'adjuntos'  => array_map(fn ($a) => $a['name'], $adjuntos),
        ]);
    }

    /** Si el cajero corrigió el dato, se ofrece dejarlo en la ficha del cliente. */
    private function guardarEnFicha(Request $request, $cli, ?string $email, ?string $phone): void
    {
        if (! $cli || ! $request->boolean('guardar_en_ficha')) return;
        $upd = [];
        if ($email !== null && $email !== '' && trim((string) ($cli->email ?? '')) !== $email) $upd['email'] = $email;
        if ($phone !== null && $phone !== '' && preg_replace('/\D+/', '', (string) ($cli->phone ?? '')) !== $phone) $upd['phone'] = $phone;
        if (! $upd) return;
        $upd['updated_at'] = now();
        DB::table('customers')->where('company_id', $this->tenantId())->where('id', $cli->id)->update($upd);
    }

    private function nombreArchivo($venta): string
    {
        return str_replace(['/', ' ', '\\'], '-', (string) ($venta->number ?: ('comprobante-' . $venta->id)));
    }

    /** XML firmado archivado en MinIO, si existe. Sin archivo, va solo el PDF. */
    private function xmlFirmado($venta): ?string
    {
        if (! Schema::hasColumn('sales', 'xml_path')) return null;
        $key = trim((string) ($venta->xml_path ?? ''));
        if ($key === '') return null;
        try {
            $disk = Storage::disk('s3');
            if (! $disk->exists($key)) return null;
            $bin = $disk->get($key);
            return is_string($bin) && $bin !== '' ? $bin : null;
        } catch (\Throwable $e) {
            Log::info('Envío de comprobante: XML no disponible (' . $e->getMessage() . ')');
            return null;
        }
    }

    /** Cuerpo del correo con la identidad de la empresa. Devuelve [html, logoBin, logoMime]. */
    private function correoHtml($co, $venta, $items): array
    {
        $accent = trim((string) ($co->accent_color ?? '')) ?: '#0f6e56';
        if (preg_match('/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i', $accent, $mm)) {
            $lum = (0.299 * hexdec($mm[1]) + 0.587 * hexdec($mm[2]) + 0.114 * hexdec($mm[3])) / 255;
            if ($lum > 0.85) $accent = '#0f6e56';
        }
        $logoBin = null; $logoMime = 'image/png';
        $rawLogo = (string) ($co->logo_data ?? '');
        if ($rawLogo !== '') {
            if (preg_match('#^data:(image/[a-z0-9.+-]+);base64,(.+)$#is', $rawLogo, $g)) {
                $logoMime = $g[1]; $logoBin = base64_decode($g[2]) ?: null;
            } else {
                $logoBin = base64_decode($rawLogo, true) ?: null;
            }
        }
        $marca  = $co->nombre_comercial ?? $co->razon_social ?? 'Tu negocio';
        $nombre = trim((string) ($venta->customer_name ?: 'cliente'));

        $filas = '';
        foreach ($items as $it) {
            $qty = (float) ($it->qty ?? 1);
            $filas .= '<tr><td style="padding:7px 8px;border-bottom:1px solid #eef1f4;">' . e($it->product_name ?? '') . '</td>'
                . '<td align="right" style="padding:7px 8px;border-bottom:1px solid #eef1f4;color:#475569;">'
                . e(rtrim(rtrim(number_format($qty, 2), '0'), '.')) . '</td>'
                . '<td align="right" style="padding:7px 8px;border-bottom:1px solid #eef1f4;"><b>'
                . self::m($it->total ?? ($qty * (float) ($it->unit_price ?? 0))) . '</b></td></tr>';
        }

        $html = '<div style="background:#f2f4f6;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;">'
            . '<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb;">'
            . '<div style="background:' . e($accent) . ';padding:18px 22px;color:#fff;">'
            . ($logoBin ? '<img src="__LOGO_CID__" alt="" style="height:40px;display:block;margin-bottom:8px;border-radius:6px;background:#fff;padding:3px;">' : '')
            . '<div style="font-size:18px;font-weight:bold;">' . e($marca) . '</div>'
            . (($co->ruc ?? '') && ! \App\Support\SunatDocTypes::isNotaVenta($venta->document_type) ? '<div style="font-size:11px;opacity:.85;">RUC ' . e($co->ruc) . '</div>' : '')
            . '</div><div style="padding:20px 22px;">'
            . '<p style="font-size:14px;margin:0 0 6px;">Hola <b>' . e($nombre) . '</b>,</p>'
            . '<p style="font-size:13px;color:#475569;margin:0 0 14px;">Aquí está tu '
            . e(mb_strtolower(self::tipoNombre($venta->document_type))) . ' <b>' . e($venta->number ?: '') . '</b> del '
            . e(date('d/m/Y', strtotime((string) $venta->created_at))) . '. Va en PDF adjunto.</p>'
            . ($filas !== ''
                ? '<table style="width:100%;border-collapse:collapse;font-size:12.5px;margin:0 0 6px;"><tr>'
                    . '<th align="left" style="padding:7px 8px;background:#f8fafc;border-bottom:2px solid ' . e($accent) . ';color:#334155;">Producto</th>'
                    . '<th align="right" style="padding:7px 8px;background:#f8fafc;border-bottom:2px solid ' . e($accent) . ';color:#334155;">Cant.</th>'
                    . '<th align="right" style="padding:7px 8px;background:#f8fafc;border-bottom:2px solid ' . e($accent) . ';color:#334155;">Importe</th></tr>'
                    . $filas
                    . '<tr><td colspan="2" align="right" style="padding:9px 8px;font-size:13px;">Total</td>'
                    . '<td align="right" style="padding:9px 8px;"><b style="font-size:15px;color:' . e($accent) . ';">'
                    . self::m($venta->total) . '</b></td></tr></table>'
                : '<p style="font-size:15px;"><b>Total: ' . self::m($venta->total) . '</b></p>')
            . '<p style="font-size:12px;color:#64748b;margin:14px 0 0;">Este es el mismo comprobante que ya se emitió: no se generó ninguno nuevo.</p>'
            . '</div><div style="padding:12px 22px;border-top:1px solid #eef1f4;font-size:11px;color:#94a3b8;">'
            . e($marca)
            . (($co->direccion ?? '') ? ' · ' . e($co->direccion) : '')
            . (($co->telefono ?? '') ? ' · Tel. ' . e($co->telefono) : '')
            . '</div></div></div>';

        return [$html, $logoBin, $logoMime];
    }

    /** PDF A4 del comprobante (FPDF, el mismo motor que usa cobranzas). */
    private function comprobantePdf($co, $venta, $items): string
    {
        require_once app_path('Libraries/FPDF/fpdf.php');
        $tx = fn ($v) => iconv('UTF-8', 'ISO-8859-1//TRANSLIT', (string) $v);

        $pdf = new \FPDF('P', 'mm', 'A4');
        $pdf->AddPage();
        $pdf->SetFont('Arial', 'B', 14);
        $pdf->Cell(0, 7, $tx($co->nombre_comercial ?? $co->razon_social ?? ''), 0, 1);
        $pdf->SetFont('Arial', '', 9);
        if ($co->razon_social ?? null) $pdf->Cell(0, 5, $tx($co->razon_social), 0, 1);
        // La nota de venta no es comprobante SUNAT: no lleva el RUC del emisor.
        if (($co->ruc ?? null) && ! \App\Support\SunatDocTypes::isNotaVenta($venta->document_type)) {
            $pdf->Cell(0, 5, $tx('RUC ' . $co->ruc), 0, 1);
        }
        if ($co->direccion ?? null)    $pdf->Cell(0, 5, $tx($co->direccion), 0, 1);
        $pdf->Ln(4);

        $pdf->SetFont('Arial', 'B', 12);
        $pdf->Cell(0, 7, $tx(mb_strtoupper(self::tipoNombre($venta->document_type)) . ' ' . ($venta->number ?: '')), 1, 1, 'C');
        $pdf->Ln(3);

        $pdf->SetFont('Arial', '', 10);
        $pdf->Cell(0, 5, $tx('Cliente: ' . ($venta->customer_name ?: 'Cliente varios')), 0, 1);
        if ($venta->customer_document) $pdf->Cell(0, 5, $tx('Doc.: ' . $venta->customer_document), 0, 1);
        $pdf->Cell(0, 5, $tx('Emitido: ' . date('d/m/Y H:i', strtotime((string) $venta->created_at))), 0, 1);
        $pdf->Ln(3);

        $pdf->SetFont('Arial', 'B', 9);
        $pdf->SetFillColor(240, 242, 245);
        $pdf->Cell(100, 6, $tx('Descripción'), 1, 0, 'L', true);
        $pdf->Cell(20, 6, $tx('Cant.'), 1, 0, 'R', true);
        $pdf->Cell(30, 6, $tx('P. unit.'), 1, 0, 'R', true);
        $pdf->Cell(30, 6, $tx('Importe'), 1, 1, 'R', true);
        $pdf->SetFont('Arial', '', 9);
        if (count($items)) {
            foreach ($items as $it) {
                $qty = (float) ($it->qty ?? 1);
                $pu  = (float) ($it->unit_price ?? 0);
                $pdf->Cell(100, 6, $tx(mb_substr((string) ($it->product_name ?? ''), 0, 55)), 1);
                $pdf->Cell(20, 6, $tx(rtrim(rtrim(number_format($qty, 2), '0'), '.')), 1, 0, 'R');
                $pdf->Cell(30, 6, $tx(number_format($pu, 2)), 1, 0, 'R');
                $pdf->Cell(30, 6, $tx(number_format((float) ($it->total ?? $qty * $pu), 2)), 1, 1, 'R');
            }
        } else {
            $pdf->Cell(100, 6, $tx('Venta'), 1);
            $pdf->Cell(20, 6, '1', 1, 0, 'R');
            $pdf->Cell(30, 6, $tx(number_format((float) $venta->total, 2)), 1, 0, 'R');
            $pdf->Cell(30, 6, $tx(number_format((float) $venta->total, 2)), 1, 1, 'R');
        }
        $pdf->SetFont('Arial', 'B', 10);
        $pdf->Cell(150, 7, $tx('TOTAL S/'), 1, 0, 'R');
        $pdf->Cell(30, 7, $tx(number_format((float) $venta->total, 2)), 1, 1, 'R');

        if (self::anulada($venta)) {
            $pdf->Ln(4);
            $pdf->SetFont('Arial', 'B', 11);
            $pdf->Cell(0, 6, $tx('DOCUMENTO ANULADO'), 0, 1);
        }
        return $pdf->Output('S');
    }

    /* ═════════════ A3 · BITÁCORA E IMPRESIÓN ═══════════════════════════ */

    /**
     * POST /sales/{id}/impresion — el POS reporta cómo le fue a la impresora.
     * body: ok (bool), method (WebSerial|LocalServer|WindowPrint), error?
     * Con ok=false la venta queda marcada «sin imprimir» hasta que se imprima
     * o se reenvíe; el mensaje técnico se guarda en la bitácora, nunca se le
     * muestra al cajero.
     */
    public function registrarImpresion(Request $request, $id)
    {
        $venta = $this->venta((int) $id);
        if (! $venta) return response()->json(['ok' => false, 'message' => 'Comprobante no encontrado.'], 404);

        $ok     = $request->boolean('ok');
        $metodo = trim((string) $request->input('method', '')) ?: 'desconocido';
        $error  = trim((string) $request->input('error', ''));

        $this->anotar($request, $venta, 'impresion', $ok ? 'enviado' : 'fallo', $metodo, $ok ? null : ($error ?: 'La impresora no respondió.'));

        return response()->json(['ok' => true, 'print_pending' => ! $ok]);
    }

    /** GET /sales/{id}/envios — historial de ese comprobante. */
    public function envios($id)
    {
        $venta = $this->venta((int) $id);
        if (! $venta) return response()->json(['message' => 'Comprobante no encontrado.'], 404);
        if (! Schema::hasTable('document_deliveries')) return response()->json(['rows' => []]);

        $rows = DB::table('document_deliveries')
            ->where('company_id', $this->tenantId())
            ->where('sale_id', $venta->id)
            ->orderByDesc('id')->limit(50)
            ->get(['id', 'channel', 'destination', 'status', 'detail', 'user_name', 'created_at']);

        return response()->json([
            'rows'          => $rows,
            'print_pending' => ! empty($venta->print_pending_at ?? null),
        ]);
    }

    /**
     * GET /comprobantes/envios?sale_ids=1,2,3 — último envío de varias ventas
     * de un golpe. Es lo que pinta la columna «último envío» del listado sin
     * una consulta por fila.
     */
    public function enviosBulk(Request $request)
    {
        $ids = array_values(array_filter(array_map('intval', explode(',', (string) $request->query('sale_ids', '')))));
        $ids = array_slice(array_unique($ids), 0, 200);
        if (! $ids) return response()->json(['rows' => []]);

        $q = DB::table('sales')->whereIn('id', $ids);
        $this->scopeSales($q);
        $cols = ['id'];
        foreach (['print_pending_at', 'last_delivery_at', 'last_delivery_channel'] as $c) {
            if (Schema::hasColumn('sales', $c)) $cols[] = $c;
        }
        $ventas = $q->get($cols);

        $conteo = [];
        if (Schema::hasTable('document_deliveries')) {
            $conteo = DB::table('document_deliveries')
                ->where('company_id', $this->tenantId())
                ->whereIn('sale_id', $ids)
                ->whereIn('status', ['enviado', 'abierto'])
                ->groupBy('sale_id')
                ->selectRaw('sale_id, count(*) as n')
                ->pluck('n', 'sale_id')->all();
        }

        return response()->json([
            'rows' => $ventas->map(fn ($v) => [
                'sale_id'       => (int) $v->id,
                'print_pending' => ! empty($v->print_pending_at ?? null),
                'channel'       => $v->last_delivery_channel ?? null,
                'at'            => $v->last_delivery_at ?? null,
                'envios'        => (int) ($conteo[$v->id] ?? 0),
            ])->values(),
        ]);
    }

    /* ═════════════ A4 · BUSCAR EL COMPROBANTE (142) ════════════════════ */

    /**
     * GET /comprobantes/buscar?q=&as=&scope=
     * Un solo campo que interpreta lo que dicte el cliente y DICE qué entendió
     * (`as` fuerza otra lectura cuando se equivocó). Sin `q` no se cargan 300
     * ventas: solo las de hoy, que es lo que la botica busca casi siempre.
     */
    public function buscar(Request $request)
    {
        $tid   = $this->tenantId();
        $q     = trim((string) $request->query('q', ''));
        $force = trim((string) $request->query('as', ''));
        $scope = trim((string) $request->query('scope', ''));   // '' | '12m'

        $lectura = $this->interpretar($q, $force);

        $sel = DB::table('sales as s')->orderByDesc('s.id');
        $this->scopeSales($sel, 's');

        $cliente = null;
        $vacio   = null;

        if ($lectura['tipo'] === 'hoy') {
            $sel->whereDate('s.created_at', now()->toDateString());
        } elseif ($lectura['tipo'] === 'fecha') {
            $sel->whereDate('s.created_at', $lectura['valor']);
        } elseif ($lectura['tipo'] === 'numero') {
            $sel->whereRaw('lower(s.number) like ?', ['%' . mb_strtolower($lectura['valor']) . '%']);
        } elseif ($lectura['tipo'] === 'telefono') {
            $ids = DB::table('customers')->where('company_id', $tid)
                ->whereRaw("regexp_replace(coalesce(phone,''), '\\D', '', 'g') like ?", ['%' . $lectura['valor']])
                ->limit(20)->pluck('id')->all();
            if (! $ids) {
                $vacio = 'telefono';
                $sel->whereRaw('1 = 0');
            } else {
                $cliente = DB::table('customers')->where('id', $ids[0])->first();
                $sel->whereIn('s.customer_id', $ids);
            }
        } else { // dni | ruc | texto
            $cq = DB::table('customers')->where('company_id', $tid);
            if (in_array($lectura['tipo'], ['dni', 'ruc'], true)) {
                $cq->where('customer_document', $lectura['valor']);
            } else {
                $cq->whereRaw('lower(customer_name) like ?', ['%' . mb_strtolower($lectura['valor']) . '%']);
            }
            $cliente = $cq->orderBy('id')->first();

            $sel->where(function ($w) use ($lectura, $cliente) {
                if (in_array($lectura['tipo'], ['dni', 'ruc'], true)) {
                    $w->where('s.customer_document', $lectura['valor']);
                } else {
                    $w->whereRaw('lower(coalesce(s.customer_name,\'\')) like ?', ['%' . mb_strtolower($lectura['valor']) . '%']);
                }
                if ($cliente) $w->orWhere('s.customer_id', $cliente->id);
            });
        }

        // Ventana temporal: por defecto los últimos 3 meses; «ver los últimos
        // 12 meses» la amplía sin cambiar la búsqueda.
        if (! in_array($lectura['tipo'], ['hoy', 'fecha'], true)) {
            $sel->where('s.created_at', '>=', now()->subMonths($scope === '12m' ? 12 : 3)->startOfDay());
        }

        $total = (clone $sel)->count();
        $rows  = $sel->limit(30)->get([
            's.id', 's.number', 's.document_type', 's.created_at', 's.total', 's.status',
            's.payment_method', 's.customer_name', 's.customer_document', 's.customer_id',
        ]);

        // Resumen de líneas y último envío, en dos consultas para todo el lote.
        $ids   = $rows->pluck('id')->all();
        $items = ($ids && Schema::hasTable('sale_items'))
            ? DB::table('sale_items')->whereIn('sale_id', $ids)->orderBy('id')->get()->groupBy('sale_id')
            : collect();

        $ultimo = [];
        if ($ids && Schema::hasTable('document_deliveries')) {
            foreach (DB::table('document_deliveries')->where('company_id', $tid)->whereIn('sale_id', $ids)
                ->orderBy('sale_id')->orderByDesc('id')->get(['sale_id', 'channel', 'status', 'created_at']) as $d) {
                if (! isset($ultimo[$d->sale_id])) $ultimo[$d->sale_id] = $d;
            }
        }
        $pending = [];
        if ($ids && Schema::hasColumn('sales', 'print_pending_at')) {
            $pending = DB::table('sales')->whereIn('id', $ids)->whereNotNull('print_pending_at')->pluck('id')->all();
        }

        $out = $rows->map(function ($r) use ($items, $ultimo, $pending) {
            $ls = ($items[$r->id] ?? collect());
            $nombres = $ls->take(2)->map(fn ($i) => (string) ($i->product_name ?? ''))->filter()->values()->all();
            $resto = max(0, $ls->count() - count($nombres));
            $u = $ultimo[$r->id] ?? null;
            return [
                'id'                => (int) $r->id,
                'number'            => $r->number,
                'document_type'     => $r->document_type,
                'tipo'              => self::tipoNombre($r->document_type),
                'created_at'        => $r->created_at,
                'total'             => round((float) $r->total, 2),
                'status'            => $r->status,
                'anulada'           => self::anulada($r),
                'payment_method'    => $r->payment_method,
                'customer_name'     => $r->customer_name,
                'customer_document' => $r->customer_document,
                'customer_id'       => $r->customer_id ? (int) $r->customer_id : null,
                'resumen'           => $nombres ? (implode(', ', $nombres) . ($resto > 0 ? ' +' . $resto : '')) : null,
                'print_pending'     => in_array($r->id, $pending, true),
                'ultimo_envio'      => $u ? ['channel' => $u->channel, 'status' => $u->status, 'at' => $u->created_at] : null,
            ];
        })->values();

        return response()->json([
            'lectura'  => $lectura,
            'cliente'  => $cliente ? [
                'id'                => (int) $cliente->id,
                'customer_name'     => $cliente->customer_name,
                'customer_document' => $cliente->customer_document,
                'phone'             => $cliente->phone ?? null,
                'email'             => $cliente->email ?? null,
                'desde'             => $cliente->created_at ?? null,
            ] : null,
            'rows'      => $out,
            'total'     => $total,
            'mostrando' => $out->count(),
            'scope'     => $scope === '12m' ? '12m' : '3m',
            'vacio'     => $vacio,
        ]);
    }

    /**
     * Qué entendió el sistema. Devuelve además `alternativas`: las otras
     * lecturas posibles del mismo texto, para el «no, es teléfono».
     */
    private function interpretar(string $q, string $force = ''): array
    {
        $digitos = preg_replace('/\D+/', '', $q);

        if ($q === '') {
            return ['tipo' => 'hoy', 'valor' => null, 'etiqueta' => 'los comprobantes de hoy', 'alternativas' => []];
        }

        $et = [
            'dni'      => 'DNI',
            'ruc'      => 'RUC',
            'telefono' => 'teléfono',
            'numero'   => 'número de comprobante',
            'fecha'    => 'fecha',
            'texto'    => 'nombre del cliente',
        ];
        $mk = function (string $tipo, $valor, array $alt = []) use ($et) {
            return [
                'tipo'     => $tipo,
                'valor'    => $valor,
                'etiqueta' => $et[$tipo] ?? $tipo,
                'alternativas' => array_values(array_map(fn ($a) => ['tipo' => $a, 'etiqueta' => $et[$a] ?? $a], $alt)),
            ];
        };

        // Lectura forzada por el cajero («no, es teléfono»).
        if ($force !== '') {
            if ($force === 'fecha') {
                $f = $this->parseFecha($q);
                if ($f) return $mk('fecha', $f, ['numero']);
            }
            if (in_array($force, ['dni', 'ruc', 'telefono'], true) && $digitos !== '') return $mk($force, $digitos);
            if ($force === 'numero') return $mk('numero', $q);
            if ($force === 'texto')  return $mk('texto', $q);
        }

        // Fecha explícita: 24/08, 24/08/2026, 2026-08-24.
        $fecha = $this->parseFecha($q);
        if ($fecha) return $mk('fecha', $fecha, ['numero']);

        if (preg_match('/^\d{8}$/', $q))                return $mk('dni', $q, ['telefono', 'numero']);
        if (preg_match('/^\d{11}$/', $q))               return $mk('ruc', $q, ['numero']);
        if (preg_match('/^9\d{8}$/', $q))               return $mk('telefono', $q, ['dni', 'numero']);
        if (preg_match('/[A-Za-z]/', $q) && preg_match('/\d/', $q)) return $mk('numero', $q, ['texto']);
        if (preg_match('/^\d+$/', $q))                  return $mk('numero', $q, ['dni', 'telefono']);

        return $mk('texto', $q, ['numero']);
    }

    /** dd/mm, dd/mm/yyyy, dd-mm, yyyy-mm-dd → Y-m-d (null si no es fecha). */
    private function parseFecha(string $q): ?string
    {
        $q = trim($q);
        if (preg_match('/^(\d{4})-(\d{1,2})-(\d{1,2})$/', $q, $m)) {
            return checkdate((int) $m[2], (int) $m[3], (int) $m[1]) ? sprintf('%04d-%02d-%02d', $m[1], $m[2], $m[3]) : null;
        }
        if (preg_match('#^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$#', $q, $m)) {
            $d = (int) $m[1]; $mo = (int) $m[2];
            $y = isset($m[3]) ? (int) $m[3] : (int) now()->year;
            if ($y < 100) $y += 2000;
            return checkdate($mo, $d, $y) ? sprintf('%04d-%02d-%02d', $y, $mo, $d) : null;
        }
        return null;
    }

    /* ═════════════ B · RESUMEN DEL CLIENTE PARA EL POS (144) ═══════════ */

    /**
     * GET /pos/cliente-resumen?doc=41234567
     *
     * UNA llamada con todo lo que el mostrador necesita saber del cliente:
     * quién es, cuántos puntos tiene, si cumple años este mes y —lo nuevo—
     * cuánto debe. Antes el POS pedía cliente y puntos por separado; con la
     * deuda habrían sido tres pedidos con el cliente esperando.
     *
     * Sin deuda, `deuda` viene null: el POS no dibuja nada (ni un «al día ✓»,
     * que es un aviso que aparece siempre y por eso deja de leerse).
     */
    public function posCustomerSummary(Request $request)
    {
        $tid = $this->tenantId();
        $doc = preg_replace('/\D+/', '', (string) $request->query('doc', ''));
        if (strlen($doc) < 8) {
            return response()->json(['found' => false, 'customer' => null, 'loyalty' => null, 'deuda' => null]);
        }

        $cli = DB::table('customers')
            ->where('company_id', $tid)
            ->where('customer_document', $doc)
            ->orderBy('id')->first();
        if (! $cli) {
            return response()->json(['found' => false, 'customer' => null, 'loyalty' => null, 'deuda' => null]);
        }

        // ── Puntos: mismo saldo y misma configuración que /loyalty/balance ──
        $loyalty = null;
        try {
            $cfg = LoyaltyCard::config($tid);
            $bal = LoyaltyCard::balance($tid, (int) $cli->id, $cfg);
            $loyalty = array_merge($bal, ['config' => $cfg]);
        } catch (\Throwable $e) {
            Log::info('Resumen POS: puntos no disponibles (' . $e->getMessage() . ')');
        }

        return response()->json([
            'found'    => true,
            'customer' => [
                'id'                => (int) $cli->id,
                'code'              => $cli->code ?? null,
                'customer_name'     => $cli->customer_name,
                'name'              => $cli->customer_name,
                'customer_document' => $cli->customer_document,
                'document_type'     => $cli->document_type ?? null,
                'phone'             => $cli->phone ?? null,
                'email'             => $cli->email ?? null,
                'birth_date'        => $cli->birth_date ?? null,
                'credit_limit'      => isset($cli->credit_limit) ? (float) $cli->credit_limit : 0,
            ],
            'loyalty' => $loyalty,
            'deuda'   => $this->deudaResumen($tid, (int) $cli->id),
        ]);
    }

    /**
     * Deuda del cliente en una línea: cuánto, en cuántos documentos, cuántos
     * vencidos y cuál es el más antiguo. Mismo criterio de «vencido» que Fiado
     * (due_date < hoy) y mismo origen (accounts_receivable con saldo > 0).
     * Devuelve null si no debe nada.
     */
    private function deudaResumen(int $tid, int $customerId): ?array
    {
        if (! Schema::hasTable('accounts_receivable')) return null;

        $docs = DB::table('accounts_receivable as r')
            ->leftJoin('sales as s', 's.id', '=', 'r.sale_id')
            ->where('r.company_id', $tid)
            ->where('r.customer_id', $customerId)
            ->whereRaw('coalesce(r.amount,0) - coalesce(r.paid_amount,0) > 0.004')
            ->orderByRaw('r.due_date is null, r.due_date asc, r.id asc')
            ->limit(200)
            ->get(['r.id', 'r.amount', 'r.paid_amount', 'r.due_date', 'r.sale_id', 's.number as comprobante']);

        if ($docs->isEmpty()) return null;

        $hoy   = now()->startOfDay();
        $saldo = 0.0;
        $vencidas = 0;
        $masVieja = null;   // la vencida más antigua
        $proxima  = null;   // la primera por vencer

        foreach ($docs as $d) {
            $s = round((float) $d->amount - (float) $d->paid_amount, 2);
            $saldo += $s;
            $vence = $d->due_date ? \Carbon\Carbon::parse($d->due_date)->startOfDay() : null;
            $estaVencida = $vence && $vence->lt($hoy);
            if ($estaVencida) {
                $vencidas++;
                if (! $masVieja) {
                    $masVieja = [
                        'comprobante' => $d->comprobante ?: ('#' . $d->id),
                        'sale_id'     => $d->sale_id ? (int) $d->sale_id : null,
                        'vence'       => $vence->toDateString(),
                        'dias'        => (int) $vence->diffInDays($hoy, true),
                        'saldo'       => $s,
                    ];
                }
            } elseif ($vence && ! $proxima) {
                $proxima = [
                    'comprobante' => $d->comprobante ?: ('#' . $d->id),
                    'sale_id'     => $d->sale_id ? (int) $d->sale_id : null,
                    'vence'       => $vence->toDateString(),
                    'dias'        => (int) $hoy->diffInDays($vence, true),
                    'saldo'       => $s,
                ];
            }
        }

        return [
            'saldo'     => round($saldo, 2),
            'docs'      => $docs->count(),
            'vencidas'  => $vencidas,
            'tono'      => $vencidas > 0 ? 'vencido' : 'en_plazo',
            'mas_vieja' => $masVieja,
            'proxima'   => $proxima,
        ];
    }
}
