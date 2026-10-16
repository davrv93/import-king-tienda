<?php
namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Comprobantes RECHAZADOS por SUNAT.
 *
 * Un rechazo no se arregla solo: el documento no existe para SUNAT y hay que
 * corregirlo y volver a emitirlo. Mientras tanto el cliente se fue con un papel
 * que no vale y la venta no está declarada. Por eso es 'continuo' y no diario —
 * cuanto antes se sepa, más barato sale.
 *
 * QUÉ ES «RECHAZADO». En sales.sunat_status el estado es 'rechazado', que
 * SunatGreenletService asigna cuando el CDR trae código 2000–3999. NO se avisa
 * de 'observado' (SUNAT lo aceptó, con observaciones) ni de 'pendiente_envio' /
 * 'error_envio' (todavía no hubo respuesta, y un problema de red no es un
 * rechazo). Mezclarlos haría que el dueño corrigiera facturas que están bien.
 *
 * EL MOTIVO sale de sunat_send_logs, que guarda el mensaje del CDR. Esa tabla NO
 * tiene company_id: se llega a ella por document_id desde sales, ya filtradas
 * por empresa. Consultarla suelta filtraría comprobantes de otra botica.
 */
class SunatRechazoAviso implements Aviso
{
    /**
     * Solo rechazos recientes. Al encender el interruptor no puede salir el
     * histórico entero: nadie va a corregir una boleta de hace ocho meses, y
     * treinta mensajes seguidos son la forma más rápida de perder el número.
     */
    private const VENTANA_DIAS = 5;

    /** Cuántos rechazos como mucho por pasada. */
    private const MAX_MENSAJES = 5;

    /** Ventana ampliada solo para el ejemplo, para poder mostrar un caso real. */
    private const DIAS_EJEMPLO = 365;

    public static function clave(): string { return 'sunat_rechazo'; }

    public static function titulo(): string { return 'Comprobante rechazado por SUNAT'; }

    public static function descripcion(): string
    {
        return 'Avisa en cuanto SUNAT rechaza una boleta o factura, con el número y el motivo del rechazo, para corregirla y volver a emitirla el mismo día.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return true; }

    public static function frecuencia(): string { return 'continuo'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            if (! Schema::hasTable('sales') || ! Schema::hasColumn('sales', 'sunat_status')) return [];

            if ($ejemplo) {
                $filas = self::rechazos($companyId, self::DIAS_EJEMPLO, 1);
                if (! $filas) {
                    return [[
                        'numero'       => $destino,
                        'texto'        => 'Prueba de aviso — Rechazos SUNAT. No tienes ningún comprobante rechazado por SUNAT en el último año, así que no hay un caso real que mostrarte. Cuando SUNAT rechace uno, el aviso llegará por aquí con el número y el motivo.',
                        'dedupe'       => null,
                        'dedupe_horas' => 0,
                    ]];
                }
                return [[
                    'numero'       => $destino,
                    'texto'        => '[PRUEBA] ' . self::texto($filas[0], $companyId),
                    'dedupe'       => null,   // el botón «Probar» debe funcionar siempre
                    'dedupe_horas' => 0,
                ]];
            }

            $salida = [];
            foreach (self::rechazos($companyId, self::VENTANA_DIAS, self::MAX_MENSAJES) as $f) {
                $salida[] = [
                    'numero' => $destino,
                    'texto'  => self::texto($f, $companyId),
                    'dedupe' => 'sunat_rechazo:' . $f->id,
                    // Más que la ventana: si la huella caducara antes, el mismo
                    // rechazo volvería a avisarse mientras siga sin corregirse.
                    'dedupe_horas' => 24 * (self::VENTANA_DIAS + 2),
                ];
            }
            return $salida;
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** Ventas rechazadas por SUNAT, de la empresa y dentro de la ventana. */
    private static function rechazos(int $companyId, int $dias, int $limite)
    {
        $q = DB::table('sales')
            ->where('company_id', $companyId)          // DB::table no aplica el scope del tenant
            ->where('sunat_status', 'rechazado')
            ->where('created_at', '>=', now()->subDays($dias));

        // Una venta ya anulada no se corrige: se emitió de nuevo o se dio de
        // baja, y avisarla sería mandar a arreglar lo que ya se arregló.
        if (Schema::hasColumn('sales', 'cancelled_at')) {
            $q->whereNull('cancelled_at');
        }

        $cols = ['id', 'number', 'total', 'created_at'];
        foreach (['document_type', 'customer_name'] as $c) {
            if (Schema::hasColumn('sales', $c)) $cols[] = $c;
        }

        return $q->orderByDesc('id')->limit(max(1, $limite))->get($cols)->all();
    }

    private static function texto($venta, int $companyId): string
    {
        $tipo = self::tipoLegible($venta->document_type ?? null);
        $num  = trim((string) ($venta->number ?? ''));

        $t = '❌ SUNAT rechazó ' . ($num !== '' ? $tipo . ' ' . $num : 'un comprobante') . '.';

        $total = (float) ($venta->total ?? 0);
        if ($total > 0) $t .= ' Total S/ ' . number_format($total, 2);

        $cliente = trim((string) ($venta->customer_name ?? ''));
        if ($cliente !== '') $t .= '. Cliente: ' . mb_substr($cliente, 0, 60);

        if (! empty($venta->created_at)) {
            $t .= '. Emitida el ' . date('d/m/Y H:i', strtotime((string) $venta->created_at));
        }
        $t .= '.';

        $motivo = self::motivo((int) $venta->id);
        $t .= $motivo !== ''
            ? ' Motivo: ' . $motivo . '.'
            : ' SUNAT no dejó un motivo legible en el registro de envíos.';

        // Se dice qué hacer, no solo qué pasó: un rechazo no se reintenta, el
        // documento hay que corregirlo y volver a emitirlo.
        $t .= ' El documento NO existe para SUNAT: corrígelo y vuelve a emitirlo. Revísalo en Facturación → Envíos SUNAT.';
        return $t;
    }

    /**
     * Último mensaje del CDR para esta venta. La tabla no tiene company_id, así
     * que se entra por el id de una venta YA filtrada por empresa; source
     * 'pos_sale' es la clave de sales en SunatGreenletService::DOC_SOURCES.
     */
    private static function motivo(int $saleId): string
    {
        if (! Schema::hasTable('sunat_send_logs')) return '';
        $log = DB::table('sunat_send_logs')
            ->where('source', 'pos_sale')
            ->where('document_id', $saleId)
            ->orderByDesc('id')
            ->first(['message', 'status']);
        if (! $log) return '';

        $msg = trim((string) ($log->message ?? ''));
        if ($msg === '') return '';
        return mb_substr(preg_replace('/\s+/u', ' ', $msg), 0, 220);
    }

    private static function tipoLegible($tipo): string
    {
        switch (strtolower(trim((string) $tipo))) {
            case 'factura':    return 'la factura';
            case 'boleta':     return 'la boleta';
            case 'nota':
            case 'nota_venta': return 'la nota de venta';
            default:           return 'el comprobante';
        }
    }
}
