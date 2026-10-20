<?php

namespace App\Support\Botica;

use App\Support\Avisos\Cola;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

/**
 * Bot de VENTAS por WhatsApp para boticas.
 *
 * Flujo: lista de productos → confirmación → delivery/recojo → (ubicación
 * fija) → tipo de comprobante → Yape → captura leída con visión → queda
 * «por validar» y el equipo lo acepta desde la pantalla Pedidos WhatsApp.
 *
 * La fila de wa_pedidos ES la sesión: un pedido en estado no final por número
 * dice en qué paso va la conversación. Se enciende POR EMPRESA con
 * `venta_wa.c{id}.enabled` — una botica que solo quiere avisos no puede
 * encontrarse con un menú vendiéndole a sus clientes.
 */
class VentaBot
{
    /** Estados en los que la conversación sigue viva. */
    private const EN_CURSO = ['armando', 'modalidad', 'ubicacion', 'comprobante', 'doc', 'pago_opcion', 'pago'];

    private const MAX_IMG_MB = 8;

    public static function activo(int $companyId): bool
    {
        try {
            // La app del hub manda: desinstalada, el canal entero desaparece
            // (bot, comandos del titular) aunque el interruptor quede en 1.
            return VentaWaApp::activa($companyId)
                && Schema::hasTable('wa_pedidos')
                && (string) GlobalSetting::get("venta_wa.c{$companyId}.enabled") === '1';
        } catch (\Throwable $e) {
            return false;
        }
    }

    /**
     * @param array $extra  tipo, instancia, wa_id, nombre, mime, tamano, lat, lng
     * @return array|null   ['respuestas' => string[], 'derivar' => bool] — null = no contesta
     */
    public static function responder(int $companyId, string $numero, string $texto, array $extra = []): ?array
    {
        $n = preg_replace('/\D/', '', $numero);
        if ($n === '') return null;

        $tipo = (string) ($extra['tipo'] ?? 'texto');
        $t = trim($texto);
        $tl = mb_strtolower($t);
        // Un saludo NUNCA es un pedido: «hola» hace match ILIKE con
        // Mentholatum y el bot vendería caramelos (lo cazó el smoke test).
        $esSaludo = (bool) preg_match('/^(hola+|buenas|buen dia|buen día|buenos dias|buenos días|buenas tardes|buenas noches|alo|aló|hey|hello|hi|gracias|ok|ya)[!. ]*$/u', $tl);

        $pedido = DB::table('wa_pedidos')
            ->where('company_id', $companyId)->where('numero', $n)
            ->whereIn('estado', self::EN_CURSO)
            ->orderByDesc('id')->first();

        // ── Pedido armado en la TIENDA WEB: «WA-123» lo reclama este número ──
        // La lista y el total ya vienen del catálogo (sin re-interpretar nada);
        // el flujo continúa desde la modalidad y luego pide la captura del pago.
        if (preg_match('/\bwa-?(\d{1,10})\b/i', $tl, $mw)) {
            $web = DB::table('wa_pedidos')->where('company_id', $companyId)
                ->where('id', (int) $mw[1])->where('estado', 'web')->first();
            if ($web) {
                if (strtotime((string) $web->created_at) < time() - 2 * 86400) {
                    DB::table('wa_pedidos')->where('id', $web->id)->update(['estado' => 'cancelado', 'updated_at' => now()]);
                    return self::r(['Ese pedido de la tienda ya venció (dura 2 días). Ármalo de nuevo en la tienda, o escríbeme tu lista aquí y lo hacemos al toque. 🛒']);
                }
                if ($pedido) {
                    // El pedido web reemplaza al que estaba a medias: dos vivos
                    // a la vez confundirían todos los pasos siguientes.
                    DB::table('wa_pedidos')->where('id', $pedido->id)->update(['estado' => 'cancelado', 'updated_at' => now()]);
                }
                $nom = trim((string) ($extra['nombre'] ?? ''));
                DB::table('wa_pedidos')->where('id', $web->id)->update([
                    'numero' => $n, 'nombre' => $nom !== '' ? mb_substr($nom, 0, 120) : $web->nombre,
                    // La marca de origen: el cliente ya declaró su pago en la
                    // tienda, así que al llegar al paso del Yape se le pide la
                    // captura directamente en vez de repetirle que pague.
                    'nota' => $web->nota ?: 'Tienda web · pago declarado',
                    'estado' => 'modalidad', 'updated_at' => now(),
                ]);
                $its = json_decode((string) $web->items, true) ?: [];
                $lineas = implode("\n", array_map(fn ($it) => "• {$it['qty']} × {$it['nombre']} — S/ " . number_format($it['subtotal'], 2), $its));
                return self::r([
                    "¡Recibí tu pedido de la tienda! *" . \App\Support\Botica\PedidoCodigo::de($web) . "* ✅\n{$lineas}\n\nTotal: *S/ " . number_format((float) $web->total, 2) . '*',
                    "¿Cómo lo quieres?\n1. Delivery 🛵\n2. Recojo en tienda 🏪",
                ]);
            }
        }

        // ── Salidas globales ────────────────────────────────────────────────
        if ($pedido && preg_match('/^(0|cancelar|cancela|anular)$/u', $tl)) {
            DB::table('wa_pedidos')->where('id', $pedido->id)->update(['estado' => 'cancelado', 'updated_at' => now()]);
            return self::r(["Listo, cancelé el pedido *" . \App\Support\Botica\PedidoCodigo::de($pedido) . "*. Cuando quieras, escríbeme *1* para empezar otro."]);
        }
        // Los dígitos 2/3 SOLO son atajos del menú cuando NO hay pedido en
        // curso: dentro del flujo, «2» es recojo y «3» es factura — el smoke
        // cazó que el atajo global se los comía y desviaba la conversación.
        if (preg_match('/^(estado|mi pedido|como va|cómo va)$/u', $tl) || (! $pedido && $tl === '2')) {
            return self::r([self::textoEstado($companyId, $n)]);
        }
        if (preg_match('/^(persona|humano|hablar|asesor)$/u', $tl) || (! $pedido && $tl === '3')) {
            return ['respuestas' => ['Listo, aviso a la botica para que te escriba una persona. 🙋'], 'derivar' => true];
        }

        // ── Sin pedido en curso ─────────────────────────────────────────────
        if (! $pedido) {
            if (preg_match('/^(1|pedido|pedir|comprar|delivery)$/u', $tl)) {
                $id = self::crear($companyId, $n, (string) ($extra['nombre'] ?? ''));
                return self::r([self::textoPideLista()]);
            }
            // Si el primer mensaje YA parece una lista de productos, no se le
            // hace pasar por el menú: se interpreta directo.
            if ($tipo === 'texto' && $t !== '' && ! $esSaludo) {
                $prueba = self::interpretarLista($companyId, $t);
                if (count($prueba['items']) > 0) {
                    $id = self::crear($companyId, $n, (string) ($extra['nombre'] ?? ''));
                    return self::guardarLista($companyId, $id, $prueba);
                }
            }
            return self::r([self::textoMenu($companyId, (string) ($extra['nombre'] ?? ''))]);
        }

        // ── Con pedido en curso: la máquina de pasos ────────────────────────
        switch ($pedido->estado) {
            case 'armando':
                if ($tipo !== 'texto' || $t === '' || $esSaludo) return self::r([self::textoPideLista()]);
                if (preg_match('/^(si|sí|ok|dale|confirmo|listo)$/u', $tl)) {
                    if (! $pedido->items) return self::r([self::textoPideLista()]);
                    DB::table('wa_pedidos')->where('id', $pedido->id)->update(['estado' => 'modalidad', 'updated_at' => now()]);
                    return self::r(["¿Cómo lo quieres?\n1. Delivery 🛵\n2. Recojo en tienda 🏪"]);
                }
                return self::guardarLista($companyId, $pedido->id, self::interpretarLista($companyId, $t));

            case 'modalidad':
                if (preg_match('/^(1|delivery|envio|envío)$/u', $tl)) {
                    DB::table('wa_pedidos')->where('id', $pedido->id)->update(['modalidad' => 'delivery', 'estado' => 'ubicacion', 'updated_at' => now()]);
                    return self::r(["Comparte tu *ubicación fija* 📍: toca el clip ➜ Ubicación ➜ *Enviar tu ubicación actual*.\n\n⚠️ No uses «Ubicación en tiempo real»; necesito el punto fijo de entrega. También puedes escribirme tu dirección."]);
                }
                if (preg_match('/^(2|recojo|tienda|local)$/u', $tl)) {
                    DB::table('wa_pedidos')->where('id', $pedido->id)->update(['modalidad' => 'recojo', 'estado' => 'comprobante', 'updated_at' => now()]);
                    return self::r([self::textoComprobante()]);
                }
                return self::r(["Responde *1* para delivery o *2* para recojo en tienda."]);

            case 'ubicacion':
                if ($tipo === 'ubicacion' && isset($extra['lat'], $extra['lng']) && $extra['lat'] !== null) {
                    DB::table('wa_pedidos')->where('id', $pedido->id)->update([
                        'lat' => (float) $extra['lat'], 'lng' => (float) $extra['lng'],
                        'estado' => 'comprobante', 'updated_at' => now(),
                    ]);
                    return self::r(["📍 Ubicación recibida, gracias.", self::textoComprobante()]);
                }
                if ($tipo === 'ubicacion_viva') {
                    return self::r(["Esa ubicación es *en tiempo real* y se apaga sola. Mándame la *fija*: clip ➜ Ubicación ➜ *Enviar tu ubicación actual*."]);
                }
                if ($tipo === 'texto' && mb_strlen($t) >= 8) {
                    DB::table('wa_pedidos')->where('id', $pedido->id)->update([
                        'direccion_texto' => mb_substr($t, 0, 300), 'estado' => 'comprobante', 'updated_at' => now(),
                    ]);
                    return self::r(["Anoté la dirección: _" . mb_substr($t, 0, 120) . "_", self::textoComprobante()]);
                }
                return self::r(["Comparte tu *ubicación fija* 📍 (clip ➜ Ubicación ➜ Enviar tu ubicación actual) o escríbeme la dirección completa."]);

            case 'comprobante':
                if (preg_match('/^(1|ticket|nota)$/u', $tl)) {
                    DB::table('wa_pedidos')->where('id', $pedido->id)->update(['comprobante_tipo' => 'nota', 'updated_at' => now()]);
                    return self::alPago($companyId, $pedido->id);
                }
                if (preg_match('/^(2|boleta)$/u', $tl)) {
                    DB::table('wa_pedidos')->where('id', $pedido->id)->update(['comprobante_tipo' => 'boleta', 'estado' => 'doc', 'updated_at' => now()]);
                    return self::r(["Escríbeme tu *DNI* (8 dígitos) para la boleta."]);
                }
                if (preg_match('/^(3|factura)$/u', $tl)) {
                    DB::table('wa_pedidos')->where('id', $pedido->id)->update(['comprobante_tipo' => 'factura', 'estado' => 'doc', 'updated_at' => now()]);
                    return self::r(["Escríbeme el *RUC* (11 dígitos) para la factura."]);
                }
                return self::r([self::textoComprobante()]);

            case 'doc': {
                $doc = preg_replace('/\D/', '', $t);
                $esperado = $pedido->comprobante_tipo === 'factura' ? 11 : 8;
                if (strlen($doc) !== $esperado) {
                    return self::r([$esperado === 11
                        ? 'Ese RUC no tiene 11 dígitos. Escríbelo de nuevo, solo números.'
                        : 'Ese DNI no tiene 8 dígitos. Escríbelo de nuevo, solo números.']);
                }
                DB::table('wa_pedidos')->where('id', $pedido->id)->update(['doc_cliente' => $doc, 'updated_at' => now()]);
                return self::alPago($companyId, $pedido->id);
            }

            case 'pago_opcion':
                if (preg_match('/^(1|yape|ahora|pagar ahora)$/u', $tl)) {
                    return self::aPago($companyId, $pedido->id);
                }
                if (preg_match('/^(2|recoger|al recoger|local|tienda|en tienda)$/u', $tl)) {
                    return self::porRecoger($companyId, $pedido);
                }
                return self::r(["¿Cómo prefieres pagar?\n1. Yape ahora\n2. Al recoger en tienda"]);

            case 'pago':
                if ($tipo === 'imagen') {
                    // Con los pagos por WhatsApp encendidos, la captura la une
                    // PagoWhatsApp a esta orden (con sus candados contra
                    // duplicados) y su acuse sale de allí: aquí no se repite.
                    if (PagoWhatsApp::activo($companyId)) return self::r([]);
                    return self::recibirCaptura($companyId, $pedido, $extra);
                }
                return self::r([self::textoYape($companyId, (float) $pedido->total)
                    ?? 'La botica aún no tiene configurado el número de Yape; ya le avisé para que te contacte.']);
        }

        return null;
    }

    // ═════════════════════════ Lista de productos ═════════════════════════

    /** Interpreta «2 panadol / paracetamol x3 / 1 hierro» contra el catálogo real. */
    private static function interpretarLista(int $companyId, string $texto): array
    {
        $items = [];
        $noEncontrados = [];
        $lineas = preg_split('/\r?\n|,|;/', $texto);

        foreach ($lineas as $linea) {
            $l = trim($linea);
            if ($l === '' || mb_strlen($l) < 3) continue;
            // Líneas de cortesía del mensaje de la tienda («Hola…», «Total…»,
            // «Ya hice el pago»): no son productos ni merecen salir como
            // «no encontrados» — se saltan en silencio.
            if (preg_match('/^(hola|buenas|mi pedido|total[:\s]|ya hice el pago|gracias)/iu', $l)) continue;
            if (count($items) >= 15) break; // un pedido de botica, no un camión

            $qty = 1; $nombre = $l;
            if (preg_match('/^(\d{1,3})\s*[x.\-]?\s+(.+)$/u', $l, $m)) { $qty = (int) $m[1]; $nombre = $m[2]; }
            elseif (preg_match('/^(.+?)\s*[x×]\s*(\d{1,3})$/u', $l, $m)) { $nombre = $m[1]; $qty = (int) $m[2]; }
            $qty = max(1, min(99, $qty));

            $prod = null;
            try {
                $prod = \App\Support\Gerencia\Bot::resolverProducto($companyId, $nombre);
            } catch (\Throwable $e) {
                Log::warning('VentaBot resolverProducto: ' . $e->getMessage());
            }

            if (! $prod || ! isset($prod->id)) { $noEncontrados[] = mb_substr($l, 0, 80); continue; }

            $precio = round((float) ($prod->price ?? 0), 2);
            $items[] = [
                'product_id' => (int) $prod->id,
                'nombre'     => (string) $prod->name,
                'qty'        => $qty,
                'precio'     => $precio,
                'subtotal'   => round($qty * $precio, 2),
                'sin_stock'  => isset($prod->stock) && (float) $prod->stock < $qty,
            ];
        }

        return ['items' => $items, 'no_encontrados' => $noEncontrados];
    }

    private static function guardarLista(int $companyId, int $pedidoId, array $r): array
    {
        if (count($r['items']) === 0) {
            return self::r(["No encontré esos productos en el catálogo. 🙁\nEscríbelos de nuevo, un producto por línea (puedes poner la cantidad delante), o responde *3* para hablar con la botica."]);
        }

        $total = round(array_sum(array_column($r['items'], 'subtotal')), 2);
        DB::table('wa_pedidos')->where('id', $pedidoId)->update([
            'items' => json_encode($r['items'], JSON_UNESCAPED_UNICODE),
            'no_encontrados' => $r['no_encontrados'] ? json_encode($r['no_encontrados'], JSON_UNESCAPED_UNICODE) : null,
            'total' => $total,
            'updated_at' => now(),
        ]);

        $lineas = '';
        foreach ($r['items'] as $it) {
            $lineas .= "• {$it['qty']} × {$it['nombre']} — S/ " . number_format($it['subtotal'], 2)
                . ($it['sin_stock'] ? ' _(por confirmar stock)_' : '') . "\n";
        }
        $msg = "*Tu pedido:*\n{$lineas}";
        if ($r['no_encontrados']) {
            $msg .= "\nNo encontré: " . implode(' · ', $r['no_encontrados']) . "\n";
        }
        $msg .= "\nTotal: *S/ " . number_format($total, 2) . "*\n\n"
            . "¿Confirmo el pedido? Responde *si*, o vuelve a escribir la lista completa para corregirla. (*0* cancela)";

        return self::r([$msg]);
    }

    // ═════════════════════════ Pago con Yape ═════════════════════════

    /** Decide el camino del pago: recojo (no web) elige Yape-ahora o al-recoger. */
    private static function alPago(int $companyId, int $pedidoId): array
    {
        $p = DB::table('wa_pedidos')->where('id', $pedidoId)->first();
        if ($p && $p->modalidad === 'recojo' && ! str_contains((string) ($p->nota ?? ''), 'Tienda web')) {
            DB::table('wa_pedidos')->where('id', $pedidoId)->update(['estado' => 'pago_opcion', 'updated_at' => now()]);
            return self::r(["¿Cómo prefieres pagar?\n1. Yape ahora (te mando el número)\n2. Al recoger en tienda"]);
        }
        return self::aPago($companyId, $pedidoId);
    }

    /** Reserva sin pago: el código es el ticket de recojo y el POS lo cobra. */
    private static function porRecoger(int $companyId, object $pedido): array
    {
        DB::table('wa_pedidos')->where('id', $pedido->id)->update(['estado' => 'por_recoger', 'updated_at' => now()]);

        $horario = '';
        try {
            $c = json_decode((string) GlobalSetting::get("vitrina.c{$companyId}.json"), true) ?: [];
            if (! empty($c['horario'])) $horario = "\nHorario de atención: *{$c['horario']}*";
        } catch (\Throwable $e) {
            // Sin horario configurado, el mensaje sale igual.
        }

        $destino = WhatsApp::destino($companyId);
        if ($destino) {
            Cola::encolar($companyId, 'venta_wa', $destino,
                "🏪 *Pedido " . \App\Support\Botica\PedidoCodigo::de($pedido) . "* reservado para RECOJO (paga en tienda)\n"
                . 'Cliente: +' . $pedido->numero . ($pedido->nombre ? " ({$pedido->nombre})" : '') . "\n"
                . 'Total a cobrar: S/ ' . number_format((float) $pedido->total, 2) . "\n"
                . 'Cuando llegue, cóbralo desde Pedidos WhatsApp con «Cobrar y entregar».',
                "venta_wa_rec:{$pedido->id}", 24);
            Cola::drenar(5, 0, 0, $companyId, 'venta_wa');
        }

        return self::r([
            "¡Listo! Tu pedido quedó *reservado*. 🏪\n\n"
            . "Al llegar a la tienda muestra este código: *" . \App\Support\Botica\PedidoCodigo::de($pedido) . "*\n"
            . 'Total a pagar allí: *S/ ' . number_format((float) $pedido->total, 2) . '*'
            . $horario
            . "\n\nTu comprobante te llega al pagar. ¡Te esperamos!",
        ]);
    }

    private static function aPago(int $companyId, int $pedidoId): array
    {
        $p = DB::table('wa_pedidos')->where('id', $pedidoId)->first();
        // Pedido de la tienda: ya dijo «hice el pago» — se pide la captura, no el pago.
        if (str_contains((string) ($p->nota ?? ''), 'Tienda web')) {
            $num = trim((string) GlobalSetting::get("venta_wa.c{$companyId}.yape"));
            DB::table('wa_pedidos')->where('id', $pedidoId)->update(['estado' => 'pago', 'updated_at' => now()]);
            return self::r(["Como ya hiciste el Yape de *S/ " . number_format((float) $p->total, 2) . '*'
                . ($num !== '' ? " al *{$num}*" : '')
                . ", mándame la *captura del pago* aquí para validarlo. 📸"]);
        }

        $yape = self::textoYape($companyId, (float) $p->total);
        if ($yape === null) {
            // Sin número de Yape configurado no hay a dónde pagar: se deriva a
            // una persona en vez de dejar al cliente colgado.
            DB::table('wa_pedidos')->where('id', $pedidoId)->update(['estado' => 'pago', 'updated_at' => now()]);
            return ['respuestas' => ['Tu pedido quedó registrado, pero el pago por Yape aún no está configurado en el sistema. Ya avisé a la botica para que te escriba y coordine el pago. 🙏'], 'derivar' => true];
        }
        DB::table('wa_pedidos')->where('id', $pedidoId)->update(['estado' => 'pago', 'updated_at' => now()]);
        return self::r([$yape]);
    }

    private static function textoYape(int $companyId, float $total): ?string
    {
        $num = trim((string) GlobalSetting::get("venta_wa.c{$companyId}.yape"));
        if ($num === '') return null;
        $nom = trim((string) GlobalSetting::get("venta_wa.c{$companyId}.yape_nombre"));
        return "Total a pagar: *S/ " . number_format($total, 2) . "*\n\n"
            . "Yapea al *{$num}*" . ($nom !== '' ? " (a nombre de {$nom})" : '') . "\n"
            . "y mándame la *captura del pago* aquí mismo. 📸";
    }

    /** Baja la captura de Evolution, la guarda y la lee con visión. */
    private static function recibirCaptura(int $companyId, object $pedido, array $extra): array
    {
        $waId = (string) ($extra['wa_id'] ?? '');
        $instancia = (string) ($extra['instancia'] ?? '');
        $tam = (int) ($extra['tamano'] ?? 0);
        if ($tam > self::MAX_IMG_MB * 1048576) {
            return self::r(['Esa imagen pesa demasiado. Mándame la captura del Yape como foto normal.']);
        }

        $b64 = null; $mime = (string) ($extra['mime'] ?? 'image/jpeg');
        if ($waId !== '' && $instancia !== '') {
            // La diferencia entre motores vive en WhatsApp::bajarMedia().
            $medio = WhatsApp::bajarMedia($instancia, $waId);
            if ($medio !== null) {
                $b64  = (string) $medio['base64'];
                $mime = (string) ($medio['mime'] !== '' ? $medio['mime'] : $mime);
            }
        }
        if (! $b64) {
            return self::r(['No pude recibir la imagen. 🙏 Inténtalo de nuevo mandando la captura como foto.']);
        }

        // Guardar el archivo (S3 con caída a disco local, patrón de la casa).
        $ext = strpos($mime, 'png') !== false ? 'png' : 'jpg';
        $ruta = 'botica/yape/' . date('Y/m') . "/p{$pedido->id}-" . bin2hex(random_bytes(8)) . ".{$ext}";
        $disco = 'local';
        $bin = base64_decode($b64);
        try {
            Storage::disk('s3')->put($ruta, $bin);
            $disco = 's3';
        } catch (\Throwable $e) {
            try { Storage::disk('local')->put($ruta, $bin); } catch (\Throwable $e2) { $ruta = null; }
        }

        // Leer el voucher con visión. Si falla, el pedido sigue: la caja mira
        // la captura con sus ojos — el escaneo ayuda, no bloquea.
        $lectura = self::leerVoucher($b64, $mime) ?? [];
        $monto = isset($lectura['monto']) && is_numeric($lectura['monto']) ? round((float) $lectura['monto'], 2) : null;

        DB::table('wa_pedidos')->where('id', $pedido->id)->update([
            'estado' => 'por_validar',
            'yape_ruta' => $ruta, 'yape_disco' => $ruta ? $disco : null, 'yape_mime' => $mime,
            'yape_monto' => $monto,
            'yape_nombre' => isset($lectura['nombre']) ? mb_substr((string) $lectura['nombre'], 0, 120) : null,
            'yape_operacion' => isset($lectura['operacion']) ? mb_substr((string) $lectura['operacion'], 0, 40) : null,
            'yape_fecha' => isset($lectura['fecha']) ? mb_substr((string) $lectura['fecha'], 0, 40) : null,
            'updated_at' => now(),
        ]);

        // Aviso al equipo por la cola (nunca dentro del request).
        $destino = WhatsApp::destino($companyId);
        if ($destino) {
            $cuadra = $monto !== null && abs($monto - (float) $pedido->total) < 0.1;
            Cola::encolar($companyId, 'venta_wa', $destino,
                "🛒 *Pedido " . \App\Support\Botica\PedidoCodigo::de($pedido) . "* por validar\n"
                . 'Cliente: +' . $pedido->numero . ($pedido->nombre ? " ({$pedido->nombre})" : '') . "\n"
                . 'Total: S/ ' . number_format((float) $pedido->total, 2)
                . ($monto !== null ? ' · captura: S/ ' . number_format($monto, 2) . ($cuadra ? ' ✅' : ' ⚠️ NO cuadra') : ' · captura sin monto legible') . "\n"
                . ($pedido->modalidad === 'delivery' ? 'Delivery 🛵' : 'Recojo en tienda') . "\n"
                . "Responde *ok {$pedido->id}* para confirmar que el dinero llegó, o *no {$pedido->id} motivo* para rechazarlo. También puedes validarlo en el sistema (Pedidos WhatsApp).",
                "venta_wa:{$pedido->id}", 1);
            Cola::drenar(5, 0, 0, $companyId, 'venta_wa');
        }

        $msg = $monto !== null
            ? "Recibí tu captura por *S/ " . number_format($monto, 2) . "* ✅\n"
            : "Recibí tu captura. ✅\n";
        if ($monto !== null && abs($monto - (float) $pedido->total) >= 0.1) {
            $msg .= "_Ojo: el pedido es de S/ " . number_format((float) $pedido->total, 2) . "; la caja lo revisará._\n";
        }
        $msg .= "\nLa botica está verificando el pago del pedido *" . \App\Support\Botica\PedidoCodigo::de($pedido) . "*. Te aviso apenas se confirme. 🕐";

        return self::r([$msg]);
    }

    /** Gemini visión sobre el voucher: monto, nombre, operación y fecha. */
    private static function leerVoucher(string $b64, string $mime): ?array
    {
        $key = env('GEMINI_API_KEY') ?: env('GEMINI_API_KEY_FALLBACK');
        if (! $key) return null;

        $prompt = 'Esta imagen es un comprobante de pago móvil peruano (Yape, Plin o transferencia). '
            . 'Devuelve SOLO un JSON con: {"monto": numero o null, "nombre": "beneficiario o pagador visible" o null, '
            . '"operacion": "número de operación o código de seguridad" o null, "fecha": "fecha y hora del pago tal como aparece" o null}. '
            . 'Si la imagen no es un comprobante de pago, devuelve {"monto": null}. No inventes datos.';

        foreach ([env('GEMINI_MODEL', 'gemini-3.1-flash-lite'), env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it')] as $model) {
            try {
                $resp = \Illuminate\Support\Facades\Http::timeout(60)->post(
                    "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$key}",
                    [
                        'contents' => [[
                            'parts' => [
                                ['text' => $prompt],
                                ['inline_data' => ['mime_type' => $mime, 'data' => $b64]],
                            ],
                        ]],
                        'generationConfig' => ['temperature' => 0, 'maxOutputTokens' => 300],
                    ]
                );
                if (! $resp->ok()) continue;
                $txt = (string) data_get($resp->json(), 'candidates.0.content.parts.0.text', '');
                $txt = trim(preg_replace('/^```(?:json)?|```$/m', '', $txt));
                $j = json_decode($txt, true);
                if (is_array($j)) return $j;
            } catch (\Throwable $e) {
                Log::warning("VentaBot voucher {$model}: " . $e->getMessage());
            }
        }
        return null;
    }

    // ═════════════════════════ Textos y utilitarios ═════════════════════════

    private static function crear(int $companyId, string $numero, string $nombre): int
    {
        return DB::table('wa_pedidos')->insertGetId([
            'company_id' => $companyId, 'numero' => $numero,
            'nombre' => $nombre !== '' ? mb_substr($nombre, 0, 120) : null,
            'estado' => 'armando', 'created_at' => now(), 'updated_at' => now(),
        ] + Campanas::alCrear($companyId));   // campaña de marca vigente, si la app está instalada
    }

    private static function textoMenu(int $companyId, string $nombre): string
    {
        $marca = 'la botica';
        try {
            $co = DB::table('companies')->where('id', $companyId)->first();
            $marca = $co->nombre_comercial ?? $co->razon_social ?? $marca;
        } catch (\Throwable $e) {
            // Sin nombre igual se saluda.
        }
        return ($nombre !== '' ? "Hola, {$nombre}. " : 'Hola. ') . "Soy el asistente de *{$marca}*. 🛒\n\n"
            . "1. Hacer un pedido\n2. Estado de mi pedido\n3. Hablar con la botica\n\n"
            . "_Responde con el número, o escríbeme directamente tu pedido._";
    }

    private static function textoPideLista(): string
    {
        return "Escríbeme tu pedido, un producto por línea y con la cantidad delante. Por ejemplo:\n\n"
            . "2 panadol\n1 amoxicilina 500\n\n_(*0* cancela en cualquier momento)_";
    }

    private static function textoComprobante(): string
    {
        return "¿Qué comprobante necesitas?\n1. Ticket de venta\n2. Boleta (te pediré tu DNI)\n3. Factura (te pediré el RUC)";
    }

    private static function textoEstado(int $companyId, string $numero): string
    {
        $p = DB::table('wa_pedidos')->where('company_id', $companyId)->where('numero', $numero)
            ->whereNotIn('estado', ['cancelado'])->orderByDesc('id')->first();
        if (! $p) return 'No tienes pedidos registrados. Escríbeme *1* para hacer uno.';

        $mapa = [
            'armando' => 'estás armando la lista de productos',
            'modalidad' => 'falta elegir delivery o recojo',
            'ubicacion' => 'falta tu ubicación de entrega',
            'comprobante' => 'falta elegir el comprobante',
            'doc' => 'falta tu documento para el comprobante',
            'pago_opcion' => 'falta elegir cómo pagar (Yape ahora o al recoger)',
            'pago' => 'esperando tu pago por Yape y la captura',
            'por_recoger' => 'reservado 🏪 — muestra tu código al llegar y paga en tienda',
            'por_validar' => 'la botica está verificando tu pago 🕐',
            'pagado' => 'pago confirmado ✅ — tu comprobante ya fue enviado',
            'rechazado' => 'el pago no pudo confirmarse; la botica te contactará',
            'en_camino' => 'tu pedido va en camino 🛵',
            'entregado' => 'entregado ✅',
        ];
        return "*Pedido " . \App\Support\Botica\PedidoCodigo::de($p) . "*" . ($p->total ? ' · S/ ' . number_format((float) $p->total, 2) : '')
            . "\nEstado: " . ($mapa[$p->estado] ?? $p->estado) . '.';
    }

    private static function r(array $respuestas): array
    {
        return ['respuestas' => $respuestas, 'derivar' => false];
    }
}
