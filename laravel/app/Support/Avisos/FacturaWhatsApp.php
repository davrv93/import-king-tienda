<?php

namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * El titular manda la foto de una factura de proveedor por WhatsApp y la
 * compra queda registrada, con la misma lectura que el botón «Importar de
 * foto» del módulo de compras — pero sin abrir el sistema.
 *
 * SOLO EL TITULAR. La puerta es el número configurado como destino de los
 * avisos ({@see WhatsApp::destino}): es el único número que la empresa ya
 * declaró como suyo. Sin esa puerta, cualquier cliente que mandara una foto
 * al número de la botica estaría CREANDO COMPRAS en su contabilidad.
 *
 * QUÉ ES AUTOMÁTICO Y QUÉ NO. La lectura, el cruce con el catálogo, el alta de
 * la compra (stock, lotes, vencimientos y cuenta por pagar si es crédito) y la
 * respuesta. Los productos que no existen en el catálogo se CREAN con los
 * datos reales de la factura —nombre y costo— y precio de venta 0: el precio
 * no viene en la factura y aquí no se inventa nada; la respuesta avisa de que
 * hay que ponérselo antes de vender.
 *
 * REUTILIZA, NO REIMPLEMENTA. La lectura es VisionCaptureController::
 * extraerFactura() y el alta es PurchaseController::store() — el mismo camino
 * que una compra manual, con sus lotes, movimientos y cuentas por pagar. Si
 * mañana cambia cómo se registra una compra, esto cambia solo.
 */
class FacturaWhatsApp
{
    /** Tope del archivo aceptado (las fotos de WhatsApp rondan 100-300 KB). */
    private const MAX_BYTES = 15 * 1024 * 1024;

    private const TIPOS = ['imagen', 'documento'];

    // ═════════════════════════════════════════════════════════════════════

    /** ¿Este mensaje es candidato a factura? (tipo correcto + remitente titular) */
    public static function candidata(int $companyId, string $numero, string $tipo): bool
    {
        if (! in_array($tipo, self::TIPOS, true)) return false;
        if (! class_exists(\App\Http\Controllers\Api\VisionCaptureController::class)) return false;
        if (! class_exists(\App\Http\Controllers\Api\PurchaseController::class)) return false;

        // El flujo puede apagarse desde la app «Avisos por WhatsApp».
        if (class_exists(\App\Support\GlobalSetting::class)
            && \App\Support\GlobalSetting::get('whatsapp.c' . $companyId . '.flujo.facturas') === '0') {
            return false;
        }

        $titular = WhatsApp::destino($companyId);
        if (! $titular) return false;

        $digitos = fn ($n) => preg_replace('/\D/', '', (string) $n);
        if ($digitos($titular) === $digitos($numero) && $digitos($numero) !== '') return true;

        // Números autorizados con permiso de facturas (lista del titular).
        return class_exists(Contactos::class)
            && Contactos::permite($companyId, $numero, 'puede_facturas');
    }

    /**
     * El ciclo completo. Corre en terminating(): puede tardar lo que tarde la
     * visión sin provocar reintentos del webhook. NUNCA lanza: cada fallo se
     * convierte en una respuesta al titular — un silencio tras «recibí tu
     * documento» sería peor que cualquier error.
     */
    public static function procesar(int $companyId, string $numero, string $instancia, string $waId): void
    {
        try {
            $responder = function (string $texto) use ($companyId, $numero, $waId) {
                Cola::encolar($companyId, 'bot', $numero, $texto, 'factura:' . $waId, 1);
                Cola::drenar(5, 0, 0, $companyId, 'bot');
            };

            // 1) El archivo, desde Evolution (purga sus medios: se baja ya).
            $medio = self::bajar($instancia, $waId);
            if (! $medio) {
                $responder('No pude descargar el archivo. ¿Me lo reenvías?');
                return;
            }

            // 2) La misma lectura que el botón «Importar de foto».
            $lectura = (new \App\Http\Controllers\Api\VisionCaptureController())
                ->extraerFactura($medio['base64'], $medio['mime'], $companyId);

            if ($lectura === null) {
                $responder('No logré leer el documento 📄. Prueba con una foto más nítida y con buena luz, o regístrala desde Compras → Importar de foto.');
                return;
            }

            // 3) ¿Es de verdad una factura? Sin proveedor ni líneas no se crea
            //    nada: registrar una compra vacía «porque llegó una foto» es
            //    exactamente el tipo de dato fabricado que este sistema evita.
            $items = array_values(array_filter((array) ($lectura['items'] ?? []), fn ($i) => trim((string) ($i['name'] ?? '')) !== ''));
            $proveedor = trim((string) ($lectura['provider'] ?? ''));
            if (! $items || ($proveedor === '' && trim((string) ($lectura['ruc'] ?? '')) === '')) {
                $responder('Leí la imagen pero no parece una factura de proveedor (no encontré emisor ni productos). Si lo es, mándala más completa o usa Compras → Importar de foto.');
                return;
            }

            // 4) Repetida: el mismo comprobante no se registra dos veces. Pasa
            //    de verdad — la foto se reenvía «por si acaso».
            $doc = trim((string) ($lectura['document'] ?? ''));
            if ($doc !== '' && Schema::hasColumn('purchase_orders', 'invoice')) {
                $ya = DB::table('purchase_orders')
                    ->when(Schema::hasColumn('purchase_orders', 'company_id'), fn ($q) => $q->where('company_id', $companyId))
                    ->where('invoice', $doc)->value('code');
                if ($ya) {
                    $responder("Esa factura ya estaba registrada ✅ (compra {$ya}, comprobante {$doc}). No la dupliqué.");
                    return;
                }
            }

            // 4.bis) Avisos v2 en modo «revisar»: la lectura se guarda como
            //    borrador y una persona la confirma desde la pantalla antes de
            //    que toque stock y cuentas por pagar. Sin la app, o en modo
            //    «directo», sigue el camino de siempre.
            if (class_exists(V2::class) && V2::activa($companyId)
                && V2::reglas($companyId)['facturas_modo'] === 'revisar'
                && Schema::hasTable('whatsapp_facturas_foto')) {
                DB::table('whatsapp_facturas_foto')->insertOrIgnore([
                    'company_id' => $companyId,
                    'numero'     => preg_replace('/\D/', '', $numero),
                    'instancia'  => mb_substr($instancia, 0, 60),
                    'wa_id'      => mb_substr($waId, 0, 120),
                    'estado'     => 'pendiente',
                    'proveedor'  => $proveedor !== '' ? mb_substr($proveedor, 0, 200) : null,
                    'ruc'        => ! empty($lectura['ruc']) ? mb_substr((string) $lectura['ruc'], 0, 20) : null,
                    'documento'  => $doc !== '' ? mb_substr($doc, 0, 60) : null,
                    'total'      => isset($lectura['total']) ? round((float) $lectura['total'], 2) : null,
                    'lectura'    => json_encode($lectura, JSON_UNESCAPED_UNICODE),
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);
                $responder("📄 Leí la factura" . ($proveedor !== '' ? " de *{$proveedor}*" : '')
                    . ($doc !== '' ? " ({$doc})" : '') . ' por S/ ' . number_format((float) ($lectura['total'] ?? 0), 2)
                    . ' con ' . count($items) . " producto(s).\nQuedó como *borrador*: confírmala en Avisos por WhatsApp → Facturas por foto y entra a Compras.");
                return;
            }

            // 5) Productos que no están en el catálogo: se crean con lo que la
            //    factura SÍ dice (nombre y costo). El precio de venta queda en
            //    0 a propósito — inventarlo sería peor — y la respuesta lo avisa.
            $nuevos = [];
            foreach ($items as &$it) {
                if (! empty($it['product_id'])) continue;
                $id = self::crearProducto($companyId, (string) $it['name'], (float) ($it['cost'] ?? 0));
                if ($id) { $it['product_id'] = $id; $nuevos[] = $it['name']; }
            }
            unset($it);

            $sinProducto = array_values(array_filter($items, fn ($i) => empty($i['product_id'])));
            if ($sinProducto) {
                $lista = implode(', ', array_slice(array_column($sinProducto, 'name'), 0, 4));
                $responder("Leí la factura pero no pude preparar " . count($sinProducto) . " producto(s): {$lista}. Regístrala desde Compras → Importar de foto para revisarla.");
                return;
            }

            // 6) El alta, por el MISMO camino que una compra manual.
            $resultado = self::registrar($companyId, $lectura, $items);
            if (! $resultado['ok']) {
                $responder('Leí la factura pero no pude registrarla: ' . $resultado['motivo'] . '. Está guardada la imagen; regístrala desde Compras → Importar de foto.');
                return;
            }

            // 7) El «ok, factura adjunta» — con lo que de verdad se hizo.
            $l = [];
            $l[] = '✅ *Factura registrada*';
            $l[] = '';
            if ($proveedor !== '') $l[] = "🏭 {$proveedor}" . (! empty($lectura['ruc']) ? " · RUC {$lectura['ruc']}" : '');
            if ($doc !== '') $l[] = "📄 {$doc}";
            $l[] = '🧾 ' . count($items) . ' producto(s) · Total S/ ' . number_format((float) ($lectura['total'] ?? 0), 2);
            if (! empty($lectura['is_credit'])) {
                $l[] = '💳 Al crédito' . (! empty($lectura['due_date']) ? " · vence {$lectura['due_date']}" : '') . ' — quedó en cuentas por pagar';
            }
            if ($resultado['codigo']) $l[] = "Código interno: {$resultado['codigo']}";
            if ($nuevos) {
                $l[] = '';
                $l[] = '🆕 ' . count($nuevos) . ' producto(s) nuevo(s) en tu catálogo: ' . implode(', ', array_slice($nuevos, 0, 4)) . '.';
                $l[] = '⚠️ Quedaron *sin precio de venta* (la factura no lo trae): pónselo antes de venderlos.';
            }
            $responder(implode("\n", $l));
        } catch (\Throwable $e) {
            Log::warning("FacturaWhatsApp [{$companyId}]: " . $e->getMessage());
            try {
                Cola::encolar($companyId, 'bot', $numero,
                    'Se me cruzó un cable registrando la factura. Regístrala desde Compras → Importar de foto, por favor.',
                    'factura-err:' . $waId, 1);
                Cola::drenar(5, 0, 0, $companyId, 'bot');
            } catch (\Throwable $e2) {
                // sin red de seguridad más abajo: al menos quedó el log
            }
        }
    }

    /**
     * Avisos v2: registra una lectura ya revisada (el borrador de
     * whatsapp_facturas_foto, con las correcciones de la pantalla). Mismo
     * camino que el modo directo: crea los productos que falten y da de alta
     * la compra por PurchaseController::store().
     *
     * @return array{ok:bool,codigo:?string,motivo:?string,nuevos:array}
     */
    public static function registrarLectura(int $companyId, array $lectura): array
    {
        $items = array_values(array_filter((array) ($lectura['items'] ?? []), fn ($i) => trim((string) ($i['name'] ?? '')) !== ''));
        if (! $items) return ['ok' => false, 'codigo' => null, 'motivo' => 'la factura no tiene productos', 'nuevos' => []];

        $nuevos = [];
        foreach ($items as &$it) {
            if (! empty($it['product_id'])) continue;
            $id = self::crearProducto($companyId, (string) $it['name'], (float) ($it['cost'] ?? 0));
            if ($id) { $it['product_id'] = $id; $nuevos[] = $it['name']; }
        }
        unset($it);

        $sin = array_values(array_filter($items, fn ($i) => empty($i['product_id'])));
        if ($sin) {
            return ['ok' => false, 'codigo' => null, 'nuevos' => $nuevos,
                'motivo' => 'no se pudo preparar: ' . implode(', ', array_slice(array_column($sin, 'name'), 0, 4))];
        }

        return self::registrar($companyId, $lectura, $items) + ['nuevos' => $nuevos];
    }

    // ═════════════════════════════════════════════════════════════════════

    /** @return array{base64:string,mime:string}|null */
    private static function bajar(string $instancia, string $waId): ?array
    {
        // El baile de versiones (y el del motor Go, que no acepta el id del
        // mensaje sino el mensaje crudo) vive en WhatsApp::bajarMedia().
        $medio = WhatsApp::bajarMedia($instancia, $waId);
        if ($medio === null) return null;

        $b64 = $medio['base64'];
        if ((int) (strlen($b64) * 3 / 4) > self::MAX_BYTES) return null;

        $mime = (string) $medio['mime'];
        // Solo lo que la visión sabe leer; un audio o un video no es una factura.
        if ($mime !== '' && ! preg_match('#^(image/|application/pdf)#', $mime)) return null;

        return ['base64' => $b64, 'mime' => $mime !== '' ? $mime : 'image/jpeg'];
    }

    /**
     * Alta mínima de un producto con los datos REALES de la factura.
     * Solo columnas que existan en esta instancia; si el esquema exige algo
     * que no tenemos, se devuelve null y la factura se deriva al flujo manual.
     */
    private static function crearProducto(int $companyId, string $nombre, float $costo): ?int
    {
        try {
            $cols = Schema::getColumnListing('products');
            $fila = ['name' => mb_substr($nombre, 0, 180)];
            foreach ([
                'company_id' => $companyId,
                'cost'       => round($costo, 2),
                'price'      => 0,
                'stock'      => 0,
                'is_active'  => true,
                'created_at' => now(),
                'updated_at' => now(),
            ] as $c => $v) {
                if (in_array($c, $cols, true)) $fila[$c] = $v;
            }
            return (int) DB::table('products')->insertGetId($fila);
        } catch (\Throwable $e) {
            Log::info("FacturaWhatsApp: no se pudo crear el producto «{$nombre}»: " . $e->getMessage());
            return null;
        }
    }

    /** @return array{ok:bool,codigo:?string,motivo:?string} */
    private static function registrar(int $companyId, array $lectura, array $items): array
    {
        // El tenant se ata a mano: aquí no hay middleware que lo resuelva, y
        // PurchaseController::store() filtra y sella company_id con él.
        $empresa = DB::table('companies')->find($companyId);
        if (! $empresa) return ['ok' => false, 'codigo' => null, 'motivo' => 'empresa no resuelta'];
        app()->instance('tenant', $empresa);

        $peticion = new Request([
            'provider'      => (string) ($lectura['provider'] ?? ''),
            'invoice'       => (string) ($lectura['document'] ?? ''),
            'date'          => ($lectura['issue_date'] ?? '') ?: now()->toDateString(),
            'document_type' => 'factura',
            'payment_mode'  => ($lectura['payment_terms'] ?? '') ?: 'Contado',
            'due_date'      => ($lectura['due_date'] ?? '') ?: null,
            'payment_terms' => (string) ($lectura['payment_terms'] ?? ''),
            'total'         => (float) ($lectura['total'] ?? 0) ?: null,
            'notes'         => 'Registrada desde WhatsApp (foto del titular).',
            'items'         => array_map(fn ($i) => [
                'product_id' => (int) $i['product_id'],
                'qty'        => (float) ($i['qty'] ?? 1) ?: 1,
                'cost'       => (float) ($i['cost'] ?? 0),
                'lot'        => ($i['lot'] ?? '') ?: null,
                'expiry'     => ($i['expiry'] ?? '') ?: null,
            ], $items),
        ]);

        $r = (new \App\Http\Controllers\Api\PurchaseController())->store($peticion);
        $status = method_exists($r, 'getStatusCode') ? $r->getStatusCode() : 500;
        $cuerpo = method_exists($r, 'getData') ? (array) $r->getData(true) : [];

        if ($status >= 200 && $status < 300) {
            return ['ok' => true, 'codigo' => $cuerpo['code'] ?? ($cuerpo['purchase']['code'] ?? null), 'motivo' => null];
        }
        return ['ok' => false, 'codigo' => null, 'motivo' => (string) ($cuerpo['message'] ?? ('HTTP ' . $status))];
    }
}
