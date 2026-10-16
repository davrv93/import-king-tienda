<?php
namespace App\Support\Avisos;

use App\Http\Controllers\Api\DocumentDeliveryController;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Enlace al comprobante de una venta recién cerrada.
 *
 * EL ENLACE NO SE INVENTA AQUÍ. DocumentDeliveryController ya resuelve todo el
 * mecanismo: `enlacePublico()` devuelve (creándolo la primera vez) el token de
 * 40 hex que vive en `sales.public_token`, con su índice único, y la ruta
 * pública `/public/comprobante/{token}` que la sirve sin sesión. Este aviso lo
 * LLAMA. Firmar aparte —un hash propio, otro token, otra ruta— daría dos
 * enlaces distintos para el mismo comprobante: el del mostrador y el del
 * WhatsApp, cada uno con su vida útil y su bug. Y el día que se revoque un
 * token, uno de los dos seguiría abierto.
 *
 * QUÉ SE MANDA Y QUÉ NO: el enlace y el importe, nada más. La página pública ya
 * muestra el detalle y solo enseña lo que el cliente tiene impreso en su propio
 * comprobante. El mensaje no repite las líneas: un WhatsApp con quince
 * productos no lo lee nadie y el enlace deja de verse.
 *
 * SIN LA MIGRACIÓN NO HAY AVISO. Si `sales.public_token` no existe en esta
 * instancia, no se manda un mensaje «sin enlace» ni se improvisa uno: se
 * devuelve vacío. Un comprobante prometido que no abre es peor que no avisar.
 */
class ComprobanteAviso implements Aviso
{
    /**
     * Tope duro por empresa y corrida. Una botica cierra decenas de ventas por
     * hora; sin tope, una corrida atrasada mandaría la caja entera de golpe.
     * 60 es lo que la cola drena con pausas sin parecer un robot.
     */
    private const TOPE = 60;

    /**
     * Ventana de ventas a considerar. El aviso es «tu comprobante de recién»:
     * mandarle a alguien el enlace de una compra de la semana pasada confunde
     * más de lo que ayuda, y con clientes recurrentes se presta a que crean
     * que les volvieron a cobrar.
     */
    private const HORAS_RECIENTE = 24;

    /** Salida obligatoria: es lo que evita el reporte. */
    private const SALIDA = "\n\nSi no deseas recibir estos mensajes, responde BAJA.";

    public static function clave(): string { return 'comprobante'; }
    public static function titulo(): string { return 'Enlace del comprobante al cerrar la venta'; }

    public static function descripcion(): string
    {
        return 'Al cliente identificado, el enlace público de su boleta o factura apenas se emite. '
            . 'Reusa el mismo enlace del mostrador.';
    }

    public static function publico(): string { return 'cliente'; }

    /** APAGADO: útil como es, sigue siendo un mensaje a un tercero. */
    public static function porDefecto(): bool { return false; }

    public static function frecuencia(): string { return 'evento'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $co = self::empresa($companyId);
            if (! $co) return [];
            $marca = self::marca($co);

            // Dos cosas pueden faltar y las dos dejan el aviso mudo. En modo
            // ejemplo se DICE cuál: si no, el boticario aprieta «Probar», no
            // pasa nada y cree que el interruptor está roto.
            $falta = null;
            if (! Schema::hasTable('sales') || ! Schema::hasColumn('sales', 'public_token')) {
                $falta = 'falta la columna sales.public_token (corre las migraciones): sin ella no hay enlace que mandar';
            }

            $base = $falta === null ? self::baseUrl($co) : '';
            if ($falta === null && $base === '') {
                $falta = 'esta instancia no tiene un dominio público configurado (domain_alias de la empresa, '
                    . 'o PUBLIC_APP_URL/APP_URL): el enlace no abriría en el celular del cliente';
            }

            if ($falta !== null) {
                if (! $ejemplo) return [];
                $destino = WhatsApp::destino($companyId);
                if (! $destino) return [];
                return [[
                    'numero' => $destino,
                    'texto'  => "Prueba de {$marca}: este aviso no puede enviar nada porque {$falta}. "
                        . "El canal de WhatsApp sí funciona: este mensaje llegó.",
                ]];
            }

            $ventas = self::ventasRecientes($companyId);

            // enlacePublico() resuelve la empresa por app('tenant') porque nació
            // sirviendo peticiones HTTP. Aquí no hay petición: se ata el tenant
            // a mano y se restaura al salir, para no envenenar a la empresa
            // siguiente del bucle del comando.
            $previo = app()->bound('tenant') ? app('tenant') : null;
            app()->instance('tenant', $co);

            $out = [];
            try {
                $ctrl = new DocumentDeliveryController();

                foreach ($ventas as $v) {
                    if (count($out) >= self::TOPE) break;

                    $cid = (int) $v->customer_id;
                    if (! Cola::clientePermiteWhatsApp($cid)) continue;

                    $numero = WhatsApp::normalizar($v->phone ?? null);
                    if (! $numero) continue;

                    $path = self::rutaPublica($ctrl, (int) $v->id);
                    if ($path === null) continue;

                    $out[] = [
                        'numero' => $numero,
                        'texto'  => self::texto(
                            self::nombrePila($v->customer_name ?? ''),
                            $marca,
                            (string) ($v->number ?? ''),
                            (float) ($v->total ?? 0),
                            $base . $path
                        ),
                        // El comprobante se manda UNA vez. Ventana larga: si la
                        // cola se atasca y se reintenta días después, no puede
                        // acabar mandando dos veces el mismo enlace.
                        'dedupe'       => 'comprobante:v' . (int) $v->id,
                        'dedupe_horas' => 24 * 60,
                    ];
                }
            } finally {
                if ($previo) app()->instance('tenant', $previo);
                else app()->forgetInstance('tenant');
            }

            if (! $ejemplo) return $out;

            // ── Modo ejemplo: contenido real, destinatario el dueño ─────────
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            if (! $out) {
                return [[
                    'numero' => $destino,
                    'texto'  => "Prueba de {$marca}: en las últimas " . self::HORAS_RECIENTE . " horas no hay "
                        . "ninguna venta a un cliente identificado con celular válido, así que este aviso no "
                        . "habría enviado nada. El canal de WhatsApp sí funciona: este mensaje llegó.",
                ]];
            }

            return [['numero' => $destino, 'texto' => $out[0]['texto']]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** Ruta pública del comprobante, pedida al controlador que la administra. */
    private static function rutaPublica(DocumentDeliveryController $ctrl, int $saleId): ?string
    {
        try {
            $resp = $ctrl->enlacePublico($saleId);
            if ($resp->getStatusCode() !== 200) return null;
            $d = $resp->getData(true);
            $path = trim((string) ($d['path'] ?? ''));
            return $path !== '' ? $path : null;
        } catch (\Throwable $e) {
            // tenant no resuelto, venta de otra empresa, columna ausente…
            return null;
        }
    }

    /** Ventas recientes con cliente identificado y teléfono, aún sin avisar. */
    private static function ventasRecientes(int $companyId): array
    {
        if (! Schema::hasTable('customers')) return [];
        foreach ([['sales', 'company_id'], ['sales', 'customer_id'],
                  ['customers', 'company_id'], ['customers', 'phone']] as [$t, $c]) {
            if (! Schema::hasColumn($t, $c)) return [];
        }

        $desde = now()->subHours(self::HORAS_RECIENTE);
        $limite = self::TOPE * 3;   // margen para bajas y teléfonos inválidos

        // DB::table() no aplica el scope de Eloquent: sales y customers llevan
        // su company_id a mano. Mandar el comprobante de otra empresa sería
        // filtrar el consumo de un paciente a un desconocido.
        $q = DB::table('sales as s')
            ->join('customers as c', 'c.id', '=', 's.customer_id')
            ->where('s.company_id', $companyId)
            ->where('c.company_id', $companyId)
            ->where('s.created_at', '>=', $desde)
            ->whereRaw(self::noAnulada('s'))
            ->whereRaw("COALESCE(NULLIF(TRIM(c.phone), ''), '') <> ''");

        // Si el cajero ya se lo mandó por WhatsApp desde el mostrador, el
        // automático no repite: la bitácora de envíos es la fuente de esa
        // verdad y ya existe.
        if (Schema::hasTable('document_deliveries')) {
            $q->whereNotExists(function ($w) use ($companyId) {
                $w->select(DB::raw(1))
                  ->from('document_deliveries as dd')
                  ->whereColumn('dd.sale_id', 's.id')
                  ->where('dd.company_id', $companyId)
                  ->where('dd.channel', 'whatsapp')
                  ->where('dd.status', '<>', 'fallo');
            });
        }

        try {
            return $q->orderByDesc('s.id')->limit($limite)
                ->get(['s.id', 's.number', 's.total', 's.customer_id', 'c.customer_name', 'c.phone'])
                ->all();
        } catch (\Throwable $e) {
            return [];
        }
    }

    private static function texto(string $nombre, string $marca, string $numero, float $total, string $url): string
    {
        $hola = $nombre !== '' ? "Hola {$nombre}" : 'Hola';
        $doc = $numero !== '' ? " {$numero}" : '';

        return "{$hola}, gracias por tu compra en {$marca}.\n\n"
            . "Aquí está tu comprobante{$doc} por S/ " . number_format($total, 2) . ":\n"
            . $url . "\n\n"
            . "Puedes guardarlo o mostrarlo desde tu celular cuando lo necesites."
            . self::SALIDA;
    }

    /* ── utilidades ──────────────────────────────────────────────────────── */

    /**
     * Host público de la instancia.
     *
     * Primero el dominio propio de la empresa, que es el que el cliente
     * reconoce y el que resuelve el tenant por Host. Si no tiene, el del
     * entorno. Nunca localhost: un enlace a 127.0.0.1 no abre en el celular de
     * nadie, y es mejor no mandar nada que mandar un enlace muerto.
     */
    private static function baseUrl($co): string
    {
        $alias = trim((string) ($co->domain_alias ?? ''));
        if ($alias !== '') return 'https://' . rtrim($alias, '/') . '/api';

        $base = trim((string) env('PUBLIC_APP_URL', ''));
        if ($base === '' || self::esLocal($base)) $base = trim((string) env('APP_URL', ''));
        if ($base === '' || self::esLocal($base)) return '';

        return rtrim($base, '/') . '/api';
    }

    private static function esLocal(string $url): bool
    {
        return (bool) preg_match('~^https?://(?:localhost|127\.\d+\.\d+\.\d+)(?::\d+)?~i', $url);
    }

    private static function empresa(int $companyId)
    {
        if (! Schema::hasTable('companies')) return null;
        return DB::table('companies')->where('id', $companyId)->first();
    }

    private static function marca($co): string
    {
        $m = trim((string) ($co->nombre_comercial ?? '')) ?: trim((string) ($co->razon_social ?? ''));
        return $m !== '' ? $m : 'tu botica';
    }

    private static function nombrePila(string $nombre): string
    {
        $n = trim(preg_replace('/\s+/', ' ', $nombre));
        if ($n === '') return '';
        return mb_convert_case(mb_strtolower(explode(' ', $n)[0], 'UTF-8'), MB_CASE_TITLE, 'UTF-8');
    }

    private static function noAnulada(string $alias): string
    {
        $col = $alias . '.status';
        return "COALESCE(lower({$col}),'') NOT IN ('cancelado','cancelada','anulado','anulada','void','cancelled')";
    }
}
