<?php

namespace App\Support\Botica;

use App\Support\Avisos\Cola;
use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Aceptar/rechazar un pedido de WhatsApp: la MISMA lógica para la pantalla y
 * para el «ok 4» del titular por WhatsApp. Aceptar crea la venta por el flujo
 * real del POS, envía el comprobante y, si es delivery, intenta asignar solo
 * al repartidor libre — para que nadie tipee números a mano.
 */
class ValidacionPedido
{
    /**
     * @return array{ok:bool, message?:string, sale_id?:int, comprobante?:array, despacho?:array}
     */
    public static function aceptar(int $cid, object $p, ?object $user, array $opts = []): array
    {
        $esperado = $opts['desde_estado'] ?? 'por_validar';
        if ($p->estado !== $esperado) {
            return ['ok' => false, 'message' => "Este pedido está «{$p->estado}»."];
        }
        $items = json_decode((string) $p->items, true) ?: [];
        if (! $items) return ['ok' => false, 'message' => 'La orden ' . PedidoCodigo::de($p) . ' no tiene productos: cárgalos en Órdenes de venta antes de confirmar.'];
        if (! $user) return ['ok' => false, 'message' => 'Valida el pedido desde el sistema (falta el usuario que confirma).'];

        self::asegurarTenant($cid);

        $payload = [
            'client_uuid'   => 'wa-pedido-' . $p->id, // idempotencia: reintentar no duplica
            // Orden de la tienda web o de WhatsApp con nota de venta: no exige caja abierta.
            'sin_caja'      => in_array($p->origen ?? null, ['web', 'whatsapp'], true) && ! in_array($p->comprobante_tipo, ['boleta', 'factura'], true),
            'document_type' => in_array($p->comprobante_tipo, ['boleta', 'factura'], true) ? $p->comprobante_tipo : 'nota_venta',
            'items' => array_map(fn ($it) => [
                'product_id' => (int) $it['product_id'],
                'qty'        => (int) $it['qty'],
                'unit_price' => (float) $it['precio'],
            ], $items),
            'payments' => [[
                'method'    => $opts['metodo'] ?? 'yape',
                'amount'    => (float) $p->total,
                'reference' => $p->yape_operacion ?: ('pedido ' . PedidoCodigo::de($p)),
            ]],
            'customer_name'     => $p->nombre ?: ('Cliente WhatsApp +' . $p->numero),
            'customer_document' => $p->doc_cliente,
            'customer_phone'    => $p->numero,
            'dispatch_method'   => $p->modalidad,
            'dispatch_address'  => $p->direccion_texto ?: ($p->lat ? "{$p->lat},{$p->lng}" : null),
        ];

        try {
            $saleRequest = Request::create('/api/sales', 'POST', $payload);
            $saleRequest->setUserResolver(fn () => $user);
            $resp = app()->call([app(\App\Http\Controllers\Api\SaleController::class), 'store'], ['request' => $saleRequest]);
        } catch (\Throwable $e) {
            Log::warning('ValidacionPedido venta: ' . $e->getMessage());
            return ['ok' => false, 'message' => 'No se pudo crear la venta: ' . $e->getMessage()];
        }

        $status = method_exists($resp, 'getStatusCode') ? $resp->getStatusCode() : 200;
        $j = method_exists($resp, 'getData') ? (array) $resp->getData(true) : [];
        if ($status >= 400) {
            return ['ok' => false, 'message' => $j['message'] ?? 'La venta no se pudo registrar.'];
        }
        $saleId = (int) ($j['sale']['id'] ?? $j['id'] ?? ($j['data']['id'] ?? 0));

        DB::table('wa_pedidos')->where('id', $p->id)->update([
            'estado' => $opts['estado_final'] ?? 'pagado', 'sale_id' => $saleId ?: null,
            'validado_por' => $user->id ?? null, 'validado_at' => now(), 'updated_at' => now(),
        ]);
        // La conversación de WhatsApp de este cliente pasa a «Venta cerrada».
        try {
            if ($p->numero && class_exists(PagoWhatsApp::class) && PagoWhatsApp::activo($cid)) {
                Traza::anotar($cid, (string) $p->numero, 'orden', 'orden.confirmada', 'Pago confirmado por ' . ($user->name ?? 'una persona') . ': ' . PedidoCodigo::de($p) . ' pasa a ' . ($opts['estado_final'] ?? 'pagado'),
                    ['sale_id' => $saleId ?: null], (int) $p->id);
                PagoWhatsApp::avanzar($cid, (string) $p->numero, 'cerrada', 'pago confirmado (' . PedidoCodigo::de($p) . ')', (int) $p->id);
            }
        } catch (\Throwable $e) {
            Log::warning('ValidacionPedido etapa: ' . $e->getMessage());
        }

        $waArriba = self::avisar($cid, $p->numero, $opts['msg_cliente'] ??
            ("✅ ¡Pago confirmado! Tu pedido *" . \App\Support\Botica\PedidoCodigo::de($p) . "* ya está en preparación."
            . ($p->modalidad === 'shalom' ? "\nTe lo enviamos por Shalom a *" . preg_replace('/^Agencia Shalom: /', '', (string) $p->direccion_texto) . "*. 📦" : '')));

        // ── Comprobante PDF al chat del cliente ─────────────────────────────
        $comprobante = ['ok' => false, 'message' => 'Venta creada sin comprobante enviado.'];
        if ($saleId && WhatsApp::fueraDePiloto($cid, (string) $p->numero)) {
            // Piloto: el PDF automático solo va a los números de prueba. Se
            // puede mandar a mano desde Ventas (eso lo decide una persona).
            $comprobante = ['ok' => false, 'message' => 'Piloto de WhatsApp: el comprobante no se envió solo. Mándalo desde Ventas si quieres.'];
        } elseif ($saleId) {
            // Por la cola y con reintento (ComprobanteWhatsApp): si WhatsApp
            // está caído ahora, el PDF sale solo cuando vuelva.
            try {
                $numeroVenta = (string) DB::table('sales')->where('id', $saleId)->value('number');
                ComprobanteWhatsApp::encolar($cid, $saleId, (string) $p->numero, $user->id ?? null, $numeroVenta ?: PedidoCodigo::de($p));
                // Solo se intenta ya si el «pago confirmado» acaba de salir: con
                // la sesión caída cada intento espera 20 s y la pantalla se colgaba.
                if ($waArriba) Cola::drenar(6, 0, 0, $cid, ComprobanteWhatsApp::AVISO);
                $comprobante = ComprobanteWhatsApp::resultado($cid, $saleId, (string) $p->numero);
            } catch (\Throwable $e) {
                Log::warning('ValidacionPedido comprobante: ' . $e->getMessage());
                $comprobante = ['ok' => false, 'message' => 'La venta quedó registrada; el PDF no se pudo poner en cola: ' . $e->getMessage()];
            }
        }

        // ── Auto-despacho: el repartidor libre sale sin que nadie tipee ─────
        $despacho = null;
        if ($p->modalidad === 'delivery' && empty($opts['sin_despacho'])) {
            $rep = self::repartidorLibre($cid);
            if ($rep) {
                $pf = DB::table('wa_pedidos')->where('id', $p->id)->first();
                self::despachar($cid, $pf, $rep->numero, $rep->nombre);
                DB::table('wa_repartidores')->where('id', $rep->id)->update(['ultima_asignacion_at' => now(), 'updated_at' => now()]);
                $despacho = ['auto' => true, 'repartidor' => $rep->nombre, 'numero' => $rep->numero];
            } else {
                $despacho = ['auto' => false, 'motivo' => 'No hay repartidor libre ahora: despacha manual desde el sistema cuando uno se desocupe.'];
            }
        }

        return ['ok' => true, 'sale_id' => $saleId, 'comprobante' => $comprobante, 'despacho' => $despacho];
    }

    public static function rechazar(int $cid, object $p, ?object $user, string $motivo): array
    {
        // `web`: pedido de la tienda que la caja descarta (pago que no llegó).
        if (! in_array($p->estado, ['por_validar', 'web'], true)) {
            return ['ok' => false, 'message' => "Este pedido está «{$p->estado}», no pendiente de validación."];
        }
        $motivo = mb_substr(trim($motivo), 0, 200);
        DB::table('wa_pedidos')->where('id', $p->id)->update([
            'estado' => 'rechazado', 'rechazo_motivo' => $motivo ?: null,
            'validado_por' => $user->id ?? null, 'validado_at' => now(), 'updated_at' => now(),
        ]);
        if ($p->numero) {
            Traza::anotar($cid, (string) $p->numero, 'orden', 'orden.anulada', PedidoCodigo::de($p) . ' anulada por ' . ($user->name ?? 'una persona') . ($motivo ? ": {$motivo}" : ''), [], (int) $p->id);
        }
        self::avisar($cid, $p->numero,
            "Tu pedido *" . \App\Support\Botica\PedidoCodigo::de($p) . "* no pudo confirmarse" . ($motivo ? ": {$motivo}" : '.')
            . "\nSi ya pagaste, responde este mensaje y la tienda lo revisa contigo. 🙏");
        return ['ok' => true];
    }

    /** Pone el pedido en camino: mensajes al repartidor (con destino) y al cliente (con su link). */
    public static function despachar(int $cid, object $p, string $numero, ?string $nombre = null): void
    {
        DB::table('wa_pedidos')->where('id', $p->id)->update([
            'estado' => 'en_camino', 'delivery_numero' => preg_replace('/\D/', '', $numero),
            'delivery_lat' => null, 'delivery_lng' => null, 'delivery_actualizado_at' => null,
            'updated_at' => now(),
        ]);

        $destino = $p->lat !== null
            ? "https://maps.google.com/?q={$p->lat},{$p->lng}"
            : ($p->direccion_texto ?: 'la dirección coordinada con la tienda');
        self::avisar($cid, $numero,
            ($nombre ? "Hola, {$nombre}. " : '') . "🛵 *Pedido " . \App\Support\Botica\PedidoCodigo::de($p) . "* para entregar\n"
            . "Cliente: +{$p->numero}" . ($p->nombre ? " ({$p->nombre})" : '') . "\n"
            . "Entrega: {$destino}\n"
            . ($p->direccion_texto && $p->lat !== null ? "Referencia: {$p->direccion_texto}\n" : '')
            . "El pedido YA está pagado.\n\n"
            . "Comparte aquí tu *ubicación en tiempo real* 📍 para el seguimiento, y escribe *entregado* al terminar.");

        $link = self::linkPublico($p);
        self::avisar($cid, $p->numero,
            "🛵 ¡Tu pedido *" . \App\Support\Botica\PedidoCodigo::de($p) . "* salió en camino!"
            . ($link ? "\n\nSigue el trayecto en vivo aquí:\n{$link}" : ''));
    }

    /** Activo + disponible + sin pedido en camino; el que lleva más tiempo sin salir, primero. */
    public static function repartidorLibre(int $cid): ?object
    {
        if (! Schema::hasTable('wa_repartidores')) return null;
        return DB::table('wa_repartidores')
            ->where('company_id', $cid)->where('activo', true)->where('disponible', true)
            ->whereNotIn('numero', function ($q) use ($cid) {
                $q->select('delivery_numero')->from('wa_pedidos')
                    ->where('company_id', $cid)->where('estado', 'en_camino')
                    ->whereNotNull('delivery_numero');
            })
            ->orderByRaw('ultima_asignacion_at ASC NULLS FIRST')
            ->first();
    }

    /** El usuario que abrió la caja abierta: quien firma la venta cuando se valida por WhatsApp. */
    public static function usuarioDeCaja(int $cid): ?object
    {
        try {
            $caja = DB::table('cash_sessions')->where('company_id', $cid)
                ->whereNull('closed_at')->orderByDesc('id')->first();
            if (! $caja || ! $caja->user_id) return null;
            return \App\Models\User::find($caja->user_id);
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** El administrador activo más antiguo de la empresa. */
    public static function administrador(int $cid): ?object
    {
        try {
            return \App\Models\User::where('company_id', $cid)->where('role', 'admin')
                ->where('is_active', true)->orderBy('id')->first();
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** «ok 4» / «no 4 motivo» del titular: valida y arma la respuesta en una frase. */
    public static function porWhatsApp(int $cid, int $pedidoId, bool $aceptar, string $motivo = ''): string
    {
        $p = DB::table('wa_pedidos')->where('company_id', $cid)->where('id', $pedidoId)->first();
        if (! $p) return "No encuentro esa orden en el sistema.";

        if (! $aceptar) {
            $r = self::rechazar($cid, $p, self::usuarioDeCaja($cid), $motivo);
            return $r['ok']
                ? "Pedido *" . \App\Support\Botica\PedidoCodigo::de($p) . "* rechazado; el cliente fue avisado" . ($motivo ? " ({$motivo})." : '.')
                : $r['message'];
        }

        $codigo = PedidoCodigo::de($p);
        $user = self::usuarioDeCaja($cid);
        // La nota de venta de una orden web o de WhatsApp no exige caja: la
        // firma el administrador más antiguo de la empresa.
        $sinCaja = in_array($p->origen ?? null, ['web', 'whatsapp'], true) && ! in_array($p->comprobante_tipo, ['boleta', 'factura'], true);
        if (! $user && $sinCaja) $user = self::administrador($cid);
        if (! $user) return "No hay caja abierta en el sistema: abre caja (o valida desde Órdenes de venta) y vuelve a responder *ok {$codigo}*.";

        $opts = $p->estado === 'web'
            ? ['desde_estado' => 'web', 'metodo' => in_array($p->pago_metodo ?? null, ['plin', 'transferencia', 'efectivo'], true) ? $p->pago_metodo : 'yape']
            : [];
        $r = self::aceptar($cid, $p, $user, $opts);
        if (! $r['ok']) return $r['message'];

        $msg = "✅ Pedido *" . \App\Support\Botica\PedidoCodigo::de($p) . "* confirmado: venta registrada"
            . (! empty($r['comprobante']['ok']) ? ' y comprobante enviado al cliente.'
                : (! empty($r['comprobante']['en_cola']) ? '; el comprobante quedó en cola y sale solo cuando vuelva WhatsApp.' : '; el comprobante no salió — reenvíalo desde Ventas.'));
        if (isset($r['despacho'])) {
            $msg .= $r['despacho']['auto']
                ? "\n🛵 Repartidor asignado solo: *{$r['despacho']['repartidor']}* — ya recibió la entrega."
                : "\n⚠️ {$r['despacho']['motivo']}";
        }
        return $msg;
    }

    private static function asegurarTenant(int $cid): void
    {
        try {
            if (! app()->bound('tenant') || ! isset(app('tenant')->id)) {
                $co = \App\Models\Company::find($cid);
                if ($co) app()->instance('tenant', $co);
            }
        } catch (\Throwable $e) {
            // Sin tenant, los llamados internos lo dirán con su propio error.
        }
    }

    private static function linkPublico(object $p): ?string
    {
        try {
            $co = DB::table('companies')->where('id', $p->company_id)->first();
            $alias = trim((string) ($co->domain_alias ?? ''));
            $base = $alias !== '' ? 'https://' . rtrim($alias, '/') . '/api'
                : rtrim(trim((string) (env('PUBLIC_APP_URL') ?: env('APP_URL', ''))), '/');
            if ($base === '') return null;
            if ($alias === '') $base .= '/api';
            return $base . '/public/pedido/' . $p->id . '/' . \App\Http\Controllers\Api\WaPedidoController::firma((int) $p->id);
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** True si en esta pasada salió algo por WhatsApp (la sesión está viva). */
    private static function avisar(int $cid, string $numero, string $texto): bool
    {
        try {
            Cola::encolar($cid, 'venta_wa', $numero, $texto, 'venta_wa:' . $numero . ':' . md5($texto), 1);
            $r = Cola::drenar(6, 0, 0, $cid, 'venta_wa');
            return ($r['enviados'] ?? 0) > 0;
        } catch (\Throwable $e) {
            Log::warning('ValidacionPedido avisar: ' . $e->getMessage());
            return false;
        }
    }
}
