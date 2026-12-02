<?php

namespace App\Support\Botica;

use App\Support\Avisos\Cola;
use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * El PDF de la venta al WhatsApp del cliente, por la cola y con reintento.
 *
 * Antes se mandaba una sola vez, en el mismo instante en que se confirmaba el
 * pago. Si WhatsApp estaba caído en ese momento, el texto «¡Pago confirmado!
 * Tu comprobante llega enseguida» sí salía después (va por la cola), pero el
 * PDF no salía nunca. Pasó el 28-10-2026: el número se desvinculó a las 20:30,
 * se confirmaron trece órdenes hasta la mañana siguiente y ningún cliente
 * recibió su nota de venta. Hubo que reenviarlas a mano.
 *
 * Ahora el PDF es una fila más de `whatsapp_queue` (aviso «comprobante»), con
 * su propio tope de reintentos: los avisos normales se rinden a los 30
 * minutos, y una caída de la sesión dura horas.
 */
class ComprobanteWhatsApp
{
    public const AVISO = 'comprobante';

    /** 24 h de reintentos con la pasada de cada 10 minutos (avisos:despachar continuo). */
    public const MAX_INTENTOS = 144;

    public static function dedupe(int $saleId): string
    {
        return 'comprobante:' . $saleId;
    }

    /** Deja el PDF en cola. False si ya estaba en cola (misma venta) o el número no sirve. */
    public static function encolar(int $cid, int $saleId, string $numero, ?int $userId, string $etiqueta): bool
    {
        return Cola::encolar(
            $cid, self::AVISO, $numero,
            // Es lo que muestran la bitácora y la bandeja; el archivo lo arma enviar().
            "📄 Comprobante {$etiqueta} (PDF)",
            self::dedupe($saleId), 24 * 30,
            ['comprobante' => ['sale_id' => $saleId, 'user_id' => $userId]]
        );
    }

    /**
     * Lo llama Cola::drenar con la fila reservada. Usa el mismo envío que el
     * botón «Reenviar comprobante» de Ventas, así que el PDF es idéntico y el
     * envío queda en el historial de la venta.
     *
     * @return array{ok:bool, error:?string, nota:?string, descartar:bool}
     *         descartar = no tiene sentido reintentar (venta anulada o borrada, número inválido).
     */
    public static function enviar(int $cid, string $numero, array $c): array
    {
        $saleId = (int) ($c['sale_id'] ?? 0);
        if (! $saleId) return ['ok' => false, 'error' => 'Fila sin venta.', 'nota' => null, 'descartar' => true];

        // Alguien ya lo mandó desde Ventas mientras esperaba: no se duplica.
        $ya = DB::table('document_deliveries')->where('sale_id', $saleId)
            ->where('channel', 'whatsapp')->where('status', 'enviado')->exists();
        if ($ya) return ['ok' => true, 'error' => null, 'nota' => 'Ya se había enviado desde Ventas.', 'descartar' => false];

        $previo = app()->bound('tenant') ? app('tenant') : null;
        try {
            $co = \App\Models\Company::find($cid);
            if (! $co) return ['ok' => false, 'error' => 'Empresa no encontrada.', 'nota' => null, 'descartar' => true];
            app()->instance('tenant', $co);

            $user = (! empty($c['user_id']) ? \App\Models\User::find((int) $c['user_id']) : null)
                ?: ValidacionPedido::administrador($cid);

            $req = Request::create("/api/sales/{$saleId}/enviar", 'POST', [
                'canal' => 'whatsapp_adjunto', 'phone' => $numero,
            ]);
            $req->setUserResolver(fn () => $user);
            $resp = app()->call(
                [app(\App\Http\Controllers\Api\DocumentDeliveryController::class), 'enviar'],
                ['request' => $req, 'id' => $saleId]
            );
            $status = method_exists($resp, 'getStatusCode') ? $resp->getStatusCode() : 200;
            $j = method_exists($resp, 'getData') ? (array) $resp->getData(true) : [];
        } catch (\Throwable $e) {
            Log::warning("ComprobanteWhatsApp venta {$saleId}: " . $e->getMessage());
            return ['ok' => false, 'error' => $e->getMessage(), 'nota' => null, 'descartar' => false];
        } finally {
            if ($previo) app()->instance('tenant', $previo);
            else app()->forgetInstance('tenant');
        }

        if (! empty($j['ok'])) return ['ok' => true, 'error' => null, 'nota' => null, 'descartar' => false];

        $msg = (string) ($j['message'] ?? ('HTTP ' . $status));
        // 404 (venta borrada), 422 (anulada), número inválido o canal apagado:
        // reintentar no lo arregla. Sesión caída o fallo de red, sí.
        $descartar = $status >= 400 || in_array($j['code'] ?? null, ['sin_telefono', 'canal_apagado'], true);
        return ['ok' => false, 'error' => $msg, 'nota' => null, 'descartar' => $descartar];
    }

    /** Variables que acepta la plantilla del texto que acompaña al PDF. */
    public const VARIABLES = ['nombre', 'comprobante', 'total', 'fecha', 'orden', 'horario', 'tienda'];

    public static function claveTexto(int $cid): string
    {
        return "pago_wa.c{$cid}.pie_comprobante";
    }

    public static function plantilla(int $cid): string
    {
        return trim((string) \App\Support\GlobalSetting::get(self::claveTexto($cid)));
    }

    public static function horario(int $cid): string
    {
        try {
            $v = json_decode((string) \App\Support\GlobalSetting::get("vitrina.c{$cid}.json"), true) ?: [];
            return trim((string) ($v['horario'] ?? ''));
        } catch (\Throwable $e) {
            return '';
        }
    }

    /**
     * Texto bajo el PDF con la plantilla que escribe el dueño en Tienda →
     * WhatsApp → Ajustes. Null si no hay plantilla: quien llama usa el texto
     * de siempre. Vale para el envío automático y para «Reenviar» de Ventas.
     */
    public static function pie(int $cid, object $venta, string $marca, string $nombreCliente): ?string
    {
        $t = self::plantilla($cid);
        if ($t === '') return null;
        $orden = '';
        try {
            $p = DB::table('wa_pedidos')->where('company_id', $cid)->where('sale_id', $venta->id)->first();
            if ($p) $orden = PedidoCodigo::de($p);
        } catch (\Throwable $e) {
            // sin orden: la variable queda vacía
        }
        $primer = $nombreCliente !== '' ? explode(' ', $nombreCliente)[0] : '';
        $vals = [
            'nombre'      => $primer,
            'comprobante' => (string) ($venta->number ?? ''),
            'total'       => 'S/ ' . number_format((float) $venta->total, 2),
            'fecha'       => date('d/m/Y', strtotime((string) $venta->created_at)),
            'orden'       => $orden,
            'horario'     => self::horario($cid),
            'tienda'      => $marca,
        ];
        $out = preg_replace_callback('/\{(\w+)\}/u', fn ($m) => array_key_exists($m[1], $vals) ? $vals[$m[1]] : $m[0], $t);
        // «Hola , …» cuando la venta no tiene nombre de cliente.
        $out = preg_replace('/ +([,.!?])/u', '$1', $out);
        return mb_substr(trim($out), 0, 1000);
    }

    /** Estado del PDF de una venta en la cola, para decírselo a quien confirmó. */
    public static function resultado(int $cid, int $saleId, string $numero): array
    {
        $f = DB::table('whatsapp_queue')->where('company_id', $cid)
            ->where('dedupe', self::dedupe($saleId))->orderByDesc('id')->first();
        $n = WhatsApp::normalizar($numero) ?: $numero;
        if ($f && $f->estado === 'enviado') {
            return ['ok' => true, 'message' => "Comprobante enviado al +{$n}."];
        }
        if ($f && in_array($f->estado, ['descartado', 'error'], true)) {
            return ['ok' => false, 'message' => 'El comprobante no se envió: ' . ($f->error ?: 'sin detalle') . ' Mándalo desde Ventas.'];
        }
        return [
            'ok' => false, 'en_cola' => true,
            'message' => 'WhatsApp no responde ahora: el comprobante quedó en cola y sale solo cuando vuelva la conexión (se reintenta cada 10 minutos durante 24 horas).',
        ];
    }
}
