<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\MicroAppInstallation;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Carga por foto (Gemini visión).
 *  · POST /vision/invoice → foto de la factura del proveedor → ítems de compra
 *    (nombre, cantidad, costo) precargados; cruza cada nombre con el catálogo.
 *    Gated por la microapp «compras-ia» (14-09-2026): antes solo el rubro
 *    tienda/frigorífico llegaba a este botón, colgado de la pantalla de
 *    «Cuentas por pagar» y sin comprobar instalación — cualquier admin lo
 *    alcanzaba sin que apareciera en la tienda de Aplicaciones. Ahora es una
 *    microapp instalable, visible en cualquier giro (farmacia incluida) y con
 *    su propio candado.
 *  · POST /vision/product → foto de un producto → ficha (nombre, presentación,
 *    precio sugerido, categoría) para crear el producto.
 * Reutiliza la misma cadena de resiliencia que el resto del sistema:
 * GEMINI_MODEL → GEMINI_FALLBACK_MODEL → (con GEMINI_API_KEY_FALLBACK).
 */
class VisionCaptureController extends Controller
{
    private const SLUG_COMPRAS_IA = 'compras-ia';

    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    /**
     * 403 si la microapp «compras-ia» no está instalada+activa en ESTA
     * empresa; null si puede seguir. Solo protege la puerta HTTP — el camino
     * de WhatsApp (FacturaWhatsApp.php) llama a extraerFactura() directo, sin
     * pasar por aquí, y no depende de esta instalación.
     */
    private function guardCompraIa()
    {
        $tid = $this->tenantId();
        if (! $tid) {
            return response()->json(['message' => 'Empresa no resuelta.'], 400);
        }
        $activa = MicroAppInstallation::where('company_id', $tid)
            ->where('app_slug', self::SLUG_COMPRAS_IA)
            ->where('status', 'active')
            ->exists();
        if (! $activa) {
            return response()->json([
                'message' => '«Compras con Foto o PDF (IA)» no está instalada o activa en tu empresa. Instálala desde Aplicaciones.',
                'code'    => 'app_not_installed',
            ], 403);
        }
        return null;
    }

    /* ─── POST /vision/invoice ───────────────────────────────────────────── */
    public function invoice(Request $request)
    {
        if ($gate = $this->guardCompraIa()) {
            return $gate;
        }

        [$b64, $mime, $err] = $this->readImage($request);
        if ($err) return response()->json(['message' => $err], 422);

        $out = $this->extraerFactura($b64, $mime, $this->tenantId());
        if ($out === null) {
            return response()->json(['message' => 'No se pudo leer la imagen. Toma la foto más nítida y con buena luz.'], 502);
        }
        return response()->json($out);
    }

    /**
     * Núcleo del escaneo de factura, separado del transporte HTTP.
     *
     * Existe porque la MISMA lectura ahora entra por dos puertas: el formulario
     * de compras (foto subida a /vision/invoice) y el WhatsApp del titular
     * (foto reenviada por Evolution). Duplicar el prompt y el cruce de catálogo
     * habría dejado dos versiones que divergen a la primera mejora.
     *
     * @return array|null  null = el modelo no pudo leer la imagen.
     */
    public function extraerFactura(string $b64, string $mime, ?int $tid): ?array
    {
        $prompt = "Eres un asistente de una botica/bodega en Perú. Analiza este documento (foto o PDF de una "
            . "factura, boleta u ORDEN DE COMPRA de un proveedor, formatos SUNAT peruanos) y devuelve SOLO un "
            . "JSON válido, sin texto extra ni explicación, con esta forma exacta:\n"
            . '{"provider":"razón social del EMISOR/proveedor","ruc":"RUC del emisor (11 dígitos)",'
            . '"document":"serie-número del comprobante, ej. F001-00012911","issue_date":"fecha de emisión en YYYY-MM-DD",'
            . '"payment_terms":"condición de pago tal como figura, ej. CREDITO 15 DIAS o CONTADO",'
            . '"due_date":"FECHA DE VENCIMIENTO del pago en YYYY-MM-DD o vacío","total":importe total numérico,'
            . '"items":[{"name":"descripción del producto","qty":número,"cost":costo unitario en soles,'
            . '"lot":"valor de la columna LOTE o vacío","expiry":"F.VENCIMIENTO del producto en YYYY-MM-DD o vacío"}]}\n'
            . "REGLAS IMPORTANTES:\n"
            . "- El PROVEEDOR es quien EMITE la factura (cabecera con su RUC), NO el cliente ('Señor(es)'/'CLIENTE').\n"
            . "- Formato farmacéutico típico: CANT., COD. ARTICULO, DESCRIPCION, U.M., LOTE, F.VENCIMIENTO, P.UNITARIO, DSCTO(%), V.VENTA, P.VENTA.\n"
            . "- 'qty' = CANT. tal cual (son unidades de la U.M.; NO las multipliques por el contenido de la caja).\n"
            . "- 'cost' = costo unitario SIN IGV (el formulario de compras le agrega el IGV aparte): usa P.UNITARIO si la columna existe; "
            . "si solo hay importes con IGV, divide el importe de la línea entre la cantidad y entre 1.18.\n"
            . "- 'lot' y 'expiry' salen de las columnas LOTE y F.VENCIMIENTO de CADA línea (convierte dd/mm/yyyy a YYYY-MM-DD); si no existen, déjalos vacíos.\n"
            . "- La condición de pago y su fecha de vencimiento suelen estar en la cabecera (CONDICIÓN DE PAGO / FECHA DE VENCIMIENTO) o en DETALLE DE CUOTAS.\n"
            . "- Limpia la descripción: quita códigos internos. Incluye TODAS las líneas de productos; ignora subtotal, IGV, percepciones y totales.\n"
            . "- Usa punto decimal. Si un dato no está, déjalo vacío o 0. No inventes productos que no aparezcan.";

        $data = $this->askGeminiVision($prompt, $b64, $mime);
        if (! $data) return null;

        // Cruce con el catálogo del tenant por nombre/código de barras.
        $items = [];
        foreach (($data['items'] ?? []) as $it) {
            $name = trim((string) ($it['name'] ?? ''));
            if ($name === '') continue;
            $match = null;
            if ($tid) {
                $match = DB::table('products')
                    ->when(Schema::hasColumn('products', 'company_id'), fn ($q) => $q->where('company_id', $tid))
                    ->where(function ($q) use ($name) {
                        $q->whereRaw('LOWER(name) = ?', [mb_strtolower($name)])
                          ->orWhereRaw('LOWER(name) LIKE ?', ['%' . mb_strtolower($name) . '%']);
                    })
                    ->select('id', 'name', 'cost', 'price')->first();
            }
            $items[] = [
                'name'        => $name,
                'qty'         => (float) ($it['qty'] ?? 1) ?: 1,
                'cost'        => round((float) ($it['cost'] ?? 0), 2),
                'lot'         => trim((string) ($it['lot'] ?? '')),
                'expiry'      => $this->fechaISO((string) ($it['expiry'] ?? '')),
                'product_id'  => $match->id ?? null,
                'matched_name'=> $match->name ?? null,
            ];
        }

        // Condición de pago: si dice crédito y no vino el vencimiento impreso,
        // se calcula desde la emisión ("CREDITO 15 DIAS" → emisión + 15).
        $terms = trim((string) ($data['payment_terms'] ?? ''));
        $esCredito = (bool) preg_match('/cr[eé]dito/iu', $terms);
        $emision = $this->fechaISO((string) ($data['issue_date'] ?? ''));
        $vence = $this->fechaISO((string) ($data['due_date'] ?? ''));
        if ($esCredito && $vence === '' && $emision !== '' && preg_match('/(\d{1,3})\s*d[ií]as/iu', $terms, $m)) {
            $vence = date('Y-m-d', strtotime($emision . ' +' . (int) $m[1] . ' days'));
        }

        return [
            'provider'      => $data['provider'] ?? '',
            'ruc'           => preg_replace('/\D+/', '', (string) ($data['ruc'] ?? '')),
            'document'      => $data['document'] ?? '',
            'issue_date'    => $emision,
            'payment_terms' => $terms,
            'due_date'      => $vence,
            'is_credit'     => $esCredito,
            'total'         => round((float) ($data['total'] ?? 0), 2),
            'items'         => $items,
            'unmatched'     => collect($items)->whereNull('product_id')->count(),
        ];
    }

    /* ─── POST /vision/sale — foto de nota/boleta de venta → ítems vendidos ─ */
    public function sale(Request $request)
    {
        [$b64, $mime, $err] = $this->readImage($request);
        if ($err) return response()->json(['message' => $err], 422);

        $prompt = "Eres un asistente de una bodega/minimarket en Perú. Analiza esta FOTO de una nota de venta, "
            . "boleta o ticket (puede ser manuscrita) y devuelve SOLO un JSON válido, sin texto extra:\n"
            . '{"customer":"nombre del cliente o vacío","document":"número de comprobante o vacío",'
            . '"items":[{"name":"producto","qty":número,"price":precio unitario de VENTA en soles}]}\n'
            . "REGLAS: 'qty' = cantidad; 'price' = precio UNITARIO de venta (si solo hay total de línea, divídelo entre la cantidad). "
            . "Incluye todas las líneas de productos, ignora subtotal/IGV/total. Usa punto decimal. No inventes.";

        $data = $this->askGeminiVision($prompt, $b64, $mime);
        if (! $data) return response()->json(['message' => 'No se pudo leer la nota. Toma la foto más nítida.'], 502);

        $tid = $this->tenantId();
        $items = [];
        foreach (($data['items'] ?? []) as $it) {
            $name = trim((string) ($it['name'] ?? ''));
            if ($name === '') continue;
            $match = null;
            if ($tid) {
                $match = DB::table('products')
                    ->when(Schema::hasColumn('products', 'company_id'), fn ($q) => $q->where('company_id', $tid))
                    ->where(function ($q) use ($name) {
                        $q->whereRaw('LOWER(name) = ?', [mb_strtolower($name)])
                          ->orWhereRaw('LOWER(name) LIKE ?', ['%' . mb_strtolower($name) . '%']);
                    })->select('id', 'name', 'price')->first();
            }
            $items[] = [
                'name'       => $name,
                'qty'        => (float) ($it['qty'] ?? 1) ?: 1,
                'price'      => round((float) ($it['price'] ?? 0), 2),
                'product_id' => $match->id ?? null,
                'matched_name' => $match->name ?? null,
            ];
        }
        return response()->json([
            'customer' => $data['customer'] ?? '',
            'document' => $data['document'] ?? '',
            'items'    => $items,
        ]);
    }

    /* ─── POST /vision/product ───────────────────────────────────────────── */
    public function product(Request $request)
    {
        [$b64, $mime, $err] = $this->readImage($request);
        if ($err) return response()->json(['message' => $err], 422);

        $prompt = "Eres un asistente de una bodega/minimarket en Perú. Mira esta FOTO de un producto de "
            . "abarrotes y devuelve SOLO un JSON válido, sin texto extra:\n"
            . '{"name":"nombre comercial con marca y contenido, ej. Inca Kola 500 mL","presentation":"presentación, '
            . 'ej. Botella 500 mL","category":"una de: Abarrotes, Bebidas, Lácteos y huevos, Panadería, Snacks y golosinas, '
            . 'Limpieza del hogar, Cuidado personal, Congelados, Embutidos y fiambres, Frutas y verduras, Mascotas, Licores",'
            . '"barcode":"código de barras si es legible o vacío","suggested_price":precio de venta sugerido en soles o 0}\n'
            . "Si no puedes leer el código de barras, déjalo vacío. No inventes el precio si no tienes referencia (usa 0).";

        $data = $this->askGeminiVision($prompt, $b64, $mime);
        if (! $data) return response()->json(['message' => 'No se pudo leer la imagen. Acércate al producto con buena luz.'], 502);

        return response()->json([
            'name'            => trim((string) ($data['name'] ?? '')),
            'presentation'    => trim((string) ($data['presentation'] ?? '')),
            'category'        => trim((string) ($data['category'] ?? '')),
            'barcode'         => preg_replace('/\D+/', '', (string) ($data['barcode'] ?? '')),
            'suggested_price' => round((float) ($data['suggested_price'] ?? 0), 2),
        ]);
    }

    /* ─── Imagen del request → base64 + mime ─────────────────────────────── */
    /** Normaliza a YYYY-MM-DD; acepta dd/mm/yyyy. Vacío si no se puede. */
    private function fechaISO(string $v): string
    {
        $v = trim($v);
        if ($v === '') return '';
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $v)) return $v;
        if (preg_match('#^(\d{1,2})/(\d{1,2})/(\d{4})$#', $v, $m)) {
            return sprintf('%04d-%02d-%02d', $m[3], $m[2], $m[1]);
        }
        $ts = strtotime($v);
        return $ts ? date('Y-m-d', $ts) : '';
    }

    private function readImage(Request $request): array
    {
        if ($request->hasFile('image')) {
            $file = $request->file('image');
            if (! $file->isValid()) return [null, null, 'Archivo inválido.'];
            $mime = $file->getMimeType() ?: 'image/jpeg';
            // Punto 7 (Mejora boticalima): las facturas electrónicas llegan en
            // PDF — Gemini lo recibe por inline_data igual que una imagen, así
            // que el mismo flujo cubre los dos formatos.
            $esPdf = $mime === 'application/pdf';
            if (! $esPdf && ! str_starts_with($mime, 'image/')) return [null, null, 'El archivo debe ser una imagen o un PDF.'];
            $limite = $esPdf ? 10 : 8;
            if ($file->getSize() > $limite * 1024 * 1024) return [null, null, "El archivo supera {$limite} MB; usa uno más ligero."];
            return [base64_encode(file_get_contents($file->getRealPath())), $mime, null];
        }
        // Alternativa: base64 en el cuerpo (image_base64 con o sin data: URI).
        $raw = (string) $request->input('image_base64', '');
        if ($raw !== '') {
            $mime = 'image/jpeg';
            if (preg_match('#^data:((?:image/[a-z0-9.+-]+)|application/pdf);base64,#i', $raw, $m)) {
                $mime = $m[1];
                $raw = preg_replace('#^data:[^,]+,#', '', $raw);
            }
            return [$raw, $mime, null];
        }
        return [null, null, 'No se recibió ningún archivo.'];
    }

    /* ─── Cadena Gemini con visión (misma resiliencia del sistema) ───────── */
    private function askGeminiVision(string $prompt, string $b64, string $mime): ?array
    {
        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey === '') return null;
        $model         = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $fallbackModel = env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it');

        $text = $this->callVision($model, $apiKey, $prompt, $b64, $mime)
             ?? $this->callVision($fallbackModel, $apiKey, $prompt, $b64, $mime);
        if (! $text) {
            $fk = env('GEMINI_API_KEY_FALLBACK');
            if ($fk) {
                $text = $this->callVision($model, (string) $fk, $prompt, $b64, $mime)
                     ?? $this->callVision($fallbackModel, (string) $fk, $prompt, $b64, $mime);
            }
        }
        if (! $text) return null;

        $text = preg_replace('/^```(?:json)?\s*/m', '', trim($text));
        $text = preg_replace('/\s*```$/m', '', $text);
        // Recorta al primer objeto/array JSON por si el modelo añade prosa.
        if (preg_match('/[\{\[].*[\}\]]/s', $text, $m)) $text = $m[0];
        $decoded = json_decode(trim($text), true);
        return is_array($decoded) ? $decoded : null;
    }

    private function callVision(string $model, string $apiKey, string $prompt, string $b64, string $mime): ?string
    {
        try {
            $response = Http::timeout(90)
                ->withHeaders(['Content-Type' => 'application/json'])
                ->post("https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$apiKey}", [
                    'contents' => [[
                        'role'  => 'user',
                        'parts' => [
                            ['text' => $prompt],
                            ['inline_data' => ['mime_type' => $mime, 'data' => $b64]],
                        ],
                    ]],
                    'generationConfig' => ['temperature' => 0.1, 'maxOutputTokens' => 8192],
                ]);
            if (! $response->successful()) {
                Log::warning("Vision Gemini {$model} HTTP {$response->status()}");
                return null;
            }
            return $response->json('candidates.0.content.parts.0.text') ?: null;
        } catch (\Throwable $e) {
            Log::warning("Vision Gemini {$model} exception: " . $e->getMessage());
            return null;
        }
    }
}
