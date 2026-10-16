<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class QuoteController extends Controller
{
    /* ─── Multi-tenant helpers ────────────────────────────────────────────── */
    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    private function scopeTenant($q)
    {
        $tid = $this->tenantId();
        if ($tid === null) {
            return $q->whereRaw('1 = 0');
        }
        return $q->where('quotes.company_id', $tid);
    }

    /**
     * Siguiente correlativo por empresa y tipo (COT-0001 / PEN-0001).
     * Patrón de CustomerController::siguienteCodigo.
     */
    private function siguienteCodigo(string $tipo): string
    {
        $prefix = $tipo === 'cotizacion' ? 'COT' : 'PEN';
        $companyId = $this->tenantId();

        $max = DB::table('quotes')
            ->where('company_id', $companyId)
            ->where('tipo', $tipo)
            ->where('code', 'like', "$prefix-%")
            ->selectRaw("max(cast(nullif(regexp_replace(code, '\\D', '', 'g'), '') as integer)) as n")
            ->value('n');

        return $prefix . '-' . str_pad((string) (((int) $max) + 1), 4, '0', STR_PAD_LEFT);
    }

    /* ─── Gating por microapp del Hub ─────────────────────────────────────
       Cotizaciones y Ventas pendientes son apps INSTALABLES (core_apps):
       crear documentos exige tener la app activa en la empresa. Leer y
       convertir lo ya creado sigue permitido aunque se desinstale después. */
    private function appSlugPorTipo(string $tipo): string
    {
        return $tipo === 'pendiente' ? 'ventas-pendientes' : 'cotizaciones';
    }

    private function appActiva(string $slug): bool
    {
        // Sin plataforma MicroHub migrada no se bloquea (compatibilidad).
        if (!Schema::hasTable('core_app_installations')) return true;
        return DB::table('core_app_installations')
            ->where('company_id', $this->tenantId())
            ->where('app_slug', $slug)
            ->where('status', 'active')
            ->exists();
    }

    /* ─── Index ──────────────────────────────────────────────────────────── */
    public function index(Request $request)
    {
        if (!Schema::hasTable('quotes')) {
            return response()->json([]);
        }

        $tipo = $request->query('tipo'); // cotizacion | pendiente | null (todos)
        $status = $request->query('status');

        $q = $this->scopeTenant(DB::table('quotes'));

        if ($tipo && in_array($tipo, ['cotizacion', 'pendiente'], true)) {
            $q->where('tipo', $tipo);
        }
        if ($status && in_array($status, ['vigente', 'vencida', 'convertida', 'anulada'], true)) {
            $q->where('status', $status);
        }

        $quotes = $q->orderByDesc('id')->limit(300)->get();

        // Calcular estado vencida al vuelo
        $today = now()->toDateString();
        foreach ($quotes as $quote) {
            if ($quote->status === 'vigente' && $quote->valid_until && $quote->valid_until < $today) {
                $quote->status = 'vencida';
            }
            // Parsear items JSON
            if (is_string($quote->items)) {
                $quote->items = json_decode($quote->items, true) ?? [];
            }
        }

        return response()->json($quotes);
    }

    /* ─── Store ──────────────────────────────────────────────────────────── */
    public function store(Request $request)
    {
        if (!Schema::hasTable('quotes')) {
            return response()->json(['message' => 'Tabla quotes no existe. Ejecuta las migraciones.'], 503);
        }

        $tipo = $request->input('tipo', 'cotizacion');
        if (!in_array($tipo, ['cotizacion', 'pendiente'], true)) {
            return response()->json(['message' => 'Tipo inválido.'], 422);
        }
        if (!$this->appActiva($this->appSlugPorTipo($tipo))) {
            $nombre = $tipo === 'pendiente' ? 'Ventas pendientes' : 'Cotizador';
            return response()->json(['message' => "La app «{$nombre}» no está activa en tu empresa. Instálala desde el Hub de aplicaciones."], 403);
        }

        $items = $request->input('items', []);
        if (empty($items)) {
            return response()->json(['message' => 'Debes agregar al menos un producto.'], 422);
        }

        return DB::transaction(function () use ($request, $tipo) {
            $items = $request->input('items', []);

            // Calcular totales desde las líneas
            $subtotal = 0;
            $igv = 0;
            $normalizedItems = [];
            foreach ($items as $item) {
                $qty = (float) ($item['qty'] ?? 1);
                $unitPrice = (float) ($item['unit_price'] ?? 0);
                // IGV incluido: el precio viene con IGV, descomponemos
                $base = $qty * ($unitPrice / 1.18);
                $lineIgv = $qty * ($unitPrice - ($unitPrice / 1.18));
                $subtotal += $base;
                $igv += $lineIgv;
                $normalizedItems[] = [
                    'product_id' => $item['product_id'] ?? null,
                    'name'       => $item['name'] ?? $item['product_name'] ?? 'Producto',
                    'qty'        => $qty,
                    'unit_price' => $unitPrice,
                    'total'      => round($qty * $unitPrice, 2),
                ];
            }
            $subtotal = round($subtotal, 2);
            $igv = round($igv, 2);
            $total = round($subtotal + $igv, 2);

            // Correlativo
            $code = $this->siguienteCodigo($tipo);

            // Calcular valid_until si no viene
            $validUntil = $request->input('valid_until');
            if (!$validUntil && $tipo === 'cotizacion') {
                $validUntil = now()->addDays((int) $request->input('validity_days', 7))->toDateString();
            }

            $companyId = $this->tenantId();

            $insert = [
                'company_id'       => $companyId,
                'code'             => $code,
                'public_token'     => Schema::hasColumn('quotes', 'public_token') ? bin2hex(random_bytes(20)) : null,
                'tipo'             => $tipo,
                'status'           => 'vigente',
                'customer_id'      => $request->input('customer_id'),
                'customer_name'    => $request->input('customer_name', 'Cliente varios'),
                'customer_document'=> $request->input('customer_document'),
                'customer_phone'   => $request->input('customer_phone'),
                'valid_until'      => $validUntil,
                'items'            => json_encode($normalizedItems),
                'subtotal'         => $subtotal,
                'igv'              => $igv,
                'total'            => $total,
                'notes'            => $request->input('notes'),
                'user_id'          => $request->user()->id ?? null,
                'created_at'       => now(),
                'updated_at'       => now(),
            ];

            $id = DB::table('quotes')->insertGetId($insert);

            $quote = DB::table('quotes')->where('id', $id)->first();
            $quote->items = json_decode($quote->items, true) ?? [];
            return response()->json($quote, 201);
        });
    }

    /* ─── Show ───────────────────────────────────────────────────────────── */
    public function show($id)
    {
        if (!Schema::hasTable('quotes')) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }

        $quote = $this->scopeTenant(DB::table('quotes'))->where('id', $id)->first();
        if (!$quote) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }

        $today = now()->toDateString();
        if ($quote->status === 'vigente' && $quote->valid_until && $quote->valid_until < $today) {
            $quote->status = 'vencida';
        }
        $quote->items = json_decode($quote->items, true) ?? [];

        return response()->json($quote);
    }

    /* ─── Update ─────────────────────────────────────────────────────────── */
    public function update(Request $request, $id)
    {
        if (!Schema::hasTable('quotes')) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }

        $quote = $this->scopeTenant(DB::table('quotes'))->where('id', $id)->first();
        if (!$quote) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }

        $fields = [];
        foreach (['customer_name', 'customer_document', 'customer_phone', 'notes', 'valid_until'] as $f) {
            if ($request->has($f)) {
                $fields[$f] = $request->input($f);
            }
        }

        // Recalcular items si se envían
        if ($request->has('items')) {
            $items = $request->input('items', []);
            $subtotal = 0;
            $igv = 0;
            $normalizedItems = [];
            foreach ($items as $item) {
                $qty = (float) ($item['qty'] ?? 1);
                $unitPrice = (float) ($item['unit_price'] ?? 0);
                $base = $qty * ($unitPrice / 1.18);
                $lineIgv = $qty * ($unitPrice - ($unitPrice / 1.18));
                $subtotal += $base;
                $igv += $lineIgv;
                $normalizedItems[] = [
                    'product_id' => $item['product_id'] ?? null,
                    'name'       => $item['name'] ?? $item['product_name'] ?? 'Producto',
                    'qty'        => $qty,
                    'unit_price' => $unitPrice,
                    'total'      => round($qty * $unitPrice, 2),
                ];
            }
            $fields['items'] = json_encode($normalizedItems);
            $fields['subtotal'] = round($subtotal, 2);
            $fields['igv'] = round($igv, 2);
            $fields['total'] = round($subtotal + $igv, 2);
        }

        $fields['updated_at'] = now();

        DB::table('quotes')->where('id', $id)->update($fields);

        $quote = DB::table('quotes')->where('id', $id)->first();
        $quote->items = json_decode($quote->items, true) ?? [];
        return response()->json($quote);
    }

    /* ─── Anular ─────────────────────────────────────────────────────────── */
    public function anular($id)
    {
        if (!Schema::hasTable('quotes')) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }

        $quote = $this->scopeTenant(DB::table('quotes'))->where('id', $id)->first();
        if (!$quote) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }
        if ($quote->status === 'anulada') {
            return response()->json(['message' => 'Ya está anulada.'], 422);
        }
        if ($quote->status === 'convertida') {
            return response()->json(['message' => 'No se puede anular: ya fue convertida en venta.'], 422);
        }

        DB::table('quotes')->where('id', $id)->update([
            'status'     => 'anulada',
            'updated_at' => now(),
        ]);

        return response()->json(['ok' => true, 'message' => 'Anulada correctamente.']);
    }

    /* ─── Convertir a POS (carga el carrito) ────────────────────────────── */
    public function convertir($id)
    {
        if (!Schema::hasTable('quotes')) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }

        $quote = $this->scopeTenant(DB::table('quotes'))->where('id', $id)->first();
        if (!$quote) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }

        // Validar vigencia
        $today = now()->toDateString();
        if ($quote->valid_until && $quote->valid_until < $today && $quote->status !== 'convertida') {
            // Marcar como vencida
            DB::table('quotes')->where('id', $id)->update([
                'status'     => 'vencida',
                'updated_at' => now(),
            ]);
            return response()->json(['message' => 'La cotización está vencida. No se puede convertir.'], 422);
        }

        if ($quote->status === 'anulada') {
            return response()->json(['message' => 'Está anulada.'], 422);
        }
        if ($quote->status === 'convertida') {
            return response()->json(['message' => 'Ya fue convertida en venta.'], 422);
        }

        $items = json_decode($quote->items, true) ?? [];

        return response()->json([
            'ok'               => true,
            'customer_id'      => $quote->customer_id,
            'customer_name'    => $quote->customer_name,
            'customer_document'=> $quote->customer_document,
            'customer_phone'   => $quote->customer_phone,
            'notes'            => $quote->notes,
            'items'            => $items,
            'total'            => $quote->total,
            'quote_id'         => $quote->id,
            'quote_code'       => $quote->code,
        ]);
    }

    /* ─── GET /quotes/{id}/pdf — A4 con logo, empresa emisora y detalle ──── */
    public function pdf($id)
    {
        if (!Schema::hasTable('quotes')) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }
        $quote = $this->scopeTenant(DB::table('quotes'))->where('id', $id)->first();
        if (!$quote) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }
        $co = DB::table('companies')->where('id', $this->tenantId())->first();
        $items = json_decode($quote->items, true) ?? [];

        return response(self::construirPdf($co, $quote, $items), 200, [
            'Content-Type'        => 'application/pdf',
            'Content-Disposition' => 'attachment; filename="' . $quote->code . '.pdf"',
        ]);
    }

    /**
     * Arma el A4 (logo, empresa emisora, cliente, detalle y totales) y devuelve
     * el binario. Aislado de la petición HTTP para poder reutilizarlo fuera de
     * un controlador —p. ej. el asistente de gerencia por WhatsApp, que crea la
     * cotización por voz y necesita el mismo PDF sin tener un tenant enlazado.
     *
     * @param  object $co     Fila de companies (emisor).
     * @param  object $quote  Fila de quotes.
     * @param  array  $items  Líneas ya decodificadas (name, qty, unit_price, total).
     */
    public static function construirPdf($co, $quote, array $items): string
    {
        $tipo = $quote->tipo === 'cotizacion' ? 'COTIZACIÓN' : 'VENTA PENDIENTE';

        require_once app_path('Libraries/FPDF/fpdf.php');
        $tx = fn ($v) => iconv('UTF-8', 'ISO-8859-1//TRANSLIT', (string) $v);
        $pdf = new \FPDF('P', 'mm', 'A4');
        $pdf->AddPage();

        // Logo: companies.logo_data (data-URI o base64 pelado) → archivo temporal,
        // FPDF solo incrusta desde archivo. Si falla, el PDF sale igual sin logo.
        $logoTmp = null;
        $rawLogo = (string) ($co->logo_data ?? '');
        if ($rawLogo !== '') {
            $mime = 'image/png'; $bin = null;
            if (preg_match('#^data:(image/[a-z0-9.+-]+);base64,(.+)$#is', $rawLogo, $mm)) {
                $mime = strtolower($mm[1]); $bin = base64_decode($mm[2]) ?: null;
            } else {
                $bin = base64_decode($rawLogo, true) ?: null;
            }
            $ext = ['image/png' => 'png', 'image/jpeg' => 'jpg', 'image/jpg' => 'jpg', 'image/gif' => 'gif'][$mime] ?? null;
            if ($bin && $ext) {
                $logoTmp = tempnam(sys_get_temp_dir(), 'qlogo') . '.' . $ext;
                @file_put_contents($logoTmp, $bin);
                try { $pdf->Image($logoTmp, 12, 10, 0, 18); $pdf->SetY(30); } catch (\Throwable $e) { $pdf->SetY(12); }
            }
        }
        if (!$logoTmp) $pdf->SetY(12);

        // Empresa emisora
        $pdf->SetFont('Arial', 'B', 14);
        $pdf->Cell(120, 7, $tx($co->nombre_comercial ?: $co->razon_social ?: ''), 0, 0);
        // Recuadro del documento (derecha)
        $pdf->SetFont('Arial', 'B', 11);
        $pdf->Cell(0, 7, $tx($tipo), 1, 1, 'C');
        $yDoc = $pdf->GetY();
        $pdf->SetFont('Arial', '', 9);
        if (($co->razon_social ?? '') && $co->razon_social !== ($co->nombre_comercial ?? '')) $pdf->Cell(120, 5, $tx($co->razon_social), 0, 0);
        else $pdf->Cell(120, 5, '', 0, 0);
        $pdf->SetFont('Arial', 'B', 12);
        $pdf->Cell(0, 5, $tx($quote->code), 1, 1, 'C');
        $pdf->SetFont('Arial', '', 9);
        if ($co->ruc ?? '') { $pdf->Cell(120, 5, $tx('RUC ' . $co->ruc), 0, 1); }
        if ($co->direccion ?? '') { $pdf->Cell(120, 5, $tx($co->direccion), 0, 1); }
        $contacto = trim(implode(' · ', array_filter([($co->telefono ?? '') ? 'Tel. ' . $co->telefono : '', $co->email ?? ''])));
        if ($contacto !== '') { $pdf->Cell(120, 5, $tx($contacto), 0, 1); }
        $pdf->Ln(3);

        // Cliente y fechas
        $pdf->SetFont('Arial', '', 10);
        $pdf->Cell(0, 5, $tx('Cliente: ' . ($quote->customer_name ?: 'Cliente varios')
            . (($quote->customer_document ?? '') ? ' · ' . $quote->customer_document : '')
            . (($quote->customer_phone ?? '') ? ' · Tel. ' . $quote->customer_phone : '')), 0, 1);
        $linea2 = 'Emitida: ' . date('d/m/Y', strtotime($quote->created_at));
        if ($quote->valid_until) $linea2 .= '   ·   Válida hasta: ' . date('d/m/Y', strtotime($quote->valid_until));
        $pdf->Cell(0, 5, $tx($linea2), 0, 1);
        $pdf->Ln(3);

        // Detalle completo
        $pdf->SetFont('Arial', 'B', 9);
        $pdf->SetFillColor(240, 242, 245);
        $pdf->Cell(10, 6, '#', 1, 0, 'C', true);
        $pdf->Cell(95, 6, $tx('Descripción'), 1, 0, 'L', true);
        $pdf->Cell(20, 6, $tx('Cant.'), 1, 0, 'R', true);
        $pdf->Cell(27, 6, $tx('P. unit.'), 1, 0, 'R', true);
        $pdf->Cell(28, 6, $tx('Importe'), 1, 1, 'R', true);
        $pdf->SetFont('Arial', '', 9);
        foreach ($items as $i => $it) {
            $pdf->Cell(10, 6, (string) ($i + 1), 1, 0, 'C');
            $pdf->Cell(95, 6, $tx(mb_substr((string) ($it['name'] ?? ''), 0, 52)), 1);
            $pdf->Cell(20, 6, $tx(rtrim(rtrim(number_format((float) ($it['qty'] ?? 0), 2), '0'), '.')), 1, 0, 'R');
            $pdf->Cell(27, 6, $tx(number_format((float) ($it['unit_price'] ?? 0), 2)), 1, 0, 'R');
            $pdf->Cell(28, 6, $tx(number_format((float) ($it['total'] ?? 0), 2)), 1, 1, 'R');
        }
        $pdf->SetFont('Arial', '', 10);
        $pdf->Cell(152, 6, $tx('Subtotal S/'), 1, 0, 'R');
        $pdf->Cell(28, 6, $tx(number_format((float) $quote->subtotal, 2)), 1, 1, 'R');
        $pdf->Cell(152, 6, $tx('IGV 18% S/'), 1, 0, 'R');
        $pdf->Cell(28, 6, $tx(number_format((float) $quote->igv, 2)), 1, 1, 'R');
        $pdf->SetFont('Arial', 'B', 11);
        $pdf->Cell(152, 7, $tx('TOTAL S/'), 1, 0, 'R');
        $pdf->Cell(28, 7, $tx(number_format((float) $quote->total, 2)), 1, 1, 'R');

        if ($quote->notes ?? '') {
            $pdf->Ln(4);
            $pdf->SetFont('Arial', 'B', 9);
            $pdf->Cell(0, 5, $tx('Notas'), 0, 1);
            $pdf->SetFont('Arial', '', 9);
            $pdf->MultiCell(0, 5, $tx($quote->notes));
        }
        $pdf->Ln(6);
        $pdf->SetFont('Arial', 'I', 8);
        $legal = 'Documento interno' . ($quote->tipo === 'cotizacion' ? ' — los precios pueden variar después de la fecha de validez' : '') . '. No es comprobante de pago autorizado por SUNAT.';
        $pdf->MultiCell(0, 4, $tx($legal));

        if ($logoTmp) @unlink($logoTmp);

        return $pdf->Output('S');
    }

    /* ─── POST /quotes/{id}/public-link — token del enlace público ───────── */
    public function publicLink($id)
    {
        if (!Schema::hasColumn('quotes', 'public_token')) {
            return response()->json(['message' => 'Corre las migraciones (public_token no existe).'], 503);
        }
        $quote = $this->scopeTenant(DB::table('quotes'))->where('id', $id)->first();
        if (!$quote) return response()->json(['message' => 'No encontrado.'], 404);
        $token = $quote->public_token;
        if (!$token) {
            $token = bin2hex(random_bytes(20));
            DB::table('quotes')->where('id', $quote->id)->update(['public_token' => $token, 'updated_at' => now()]);
        }
        return response()->json(['ok' => true, 'token' => $token]);
    }

    /* ─── GET /quotes/{id}/vouchers — vouchers adjuntados (bandeja) ──────── */
    public function vouchers($id)
    {
        if (!Schema::hasTable('quote_vouchers')) return response()->json([]);
        $quote = $this->scopeTenant(DB::table('quotes'))->where('id', $id)->first();
        if (!$quote) return response()->json(['message' => 'No encontrado.'], 404);
        return response()->json(
            DB::table('quote_vouchers')->where('quote_id', $quote->id)->orderByDesc('id')->get()
        );
    }

    /* ─── GET /quotes/voucher-alerts — pendientes de revisar (alerta) ────── */
    public function voucherAlerts()
    {
        if (!Schema::hasTable('quotes') || !Schema::hasColumn('quotes', 'voucher_at')) {
            return response()->json(['count' => 0, 'rows' => []]);
        }
        $rows = $this->scopeTenant(DB::table('quotes'))
            ->whereNotNull('voucher_at')
            ->whereIn('status', ['vigente', 'vencida'])
            ->orderByDesc('voucher_at')
            ->limit(20)
            ->get(['id', 'code', 'tipo', 'customer_name', 'total', 'voucher_at']);
        return response()->json(['count' => $rows->count(), 'rows' => $rows]);
    }

    /* ═══ PÁGINA PÚBLICA (sin login) ══════════════════════════════════════
       El cliente recibe la URL (WhatsApp) y adjunta su voucher de pago.
       Se busca por token global — el token ES la autorización. */

    private function publicHtml($co, string $titulo, string $body): string
    {
        $accent = trim((string) ($co->accent_color ?? '')) ?: '#0f6e56';
        // Si el accent es demasiado claro (cercano al blanco), usar fallback oscuro
        // para que el texto blanco en .head y button sea legible.
        if (preg_match('/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i', $accent, $m)) {
            $lum = (0.299 * hexdec($m[1]) + 0.587 * hexdec($m[2]) + 0.114 * hexdec($m[3])) / 255;
            if ($lum > 0.85) {
                $accent = '#0f6e56';
            }
        }
        $logo = '';
        $rawLogo = (string) ($co->logo_data ?? '');
        if ($rawLogo !== '') {
            $logo = preg_match('#^data:#i', $rawLogo) ? $rawLogo : ('data:image/png;base64,' . $rawLogo);
        }
        $marca = e($co->nombre_comercial ?: $co->razon_social ?: 'Tu botica');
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
            . 'label{display:block;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:#66757f;margin:10px 0 4px}'
            . 'input,select,textarea{width:100%;box-sizing:border-box;padding:9px 10px;border:1.5px solid #d6dce1;border-radius:8px;font-size:14px}'
            . 'button{width:100%;margin-top:14px;padding:12px;border:0;border-radius:10px;background:' . e($accent) . ';color:#fff;font-size:15px;font-weight:700;cursor:pointer}'
            . '.ok{background:#e8f6ee;border:1px solid #bfe5cf;border-radius:10px;padding:12px 14px;font-size:14px}'
            . '.warn{background:#fdf3e0;border:1px solid #f0ddb2;border-radius:10px;padding:12px 14px;font-size:14px}'
            . '</style></head><body><div class="wrap"><div class="card">'
            . '<div class="head">' . ($logo ? '<img src="' . $logo . '" alt="">' : '')
            . '<h1>' . $marca . '</h1><div style="font-size:12px;opacity:.85">' . e($titulo) . '</div></div>'
            . '<div class="body">' . $body . '</div></div>'
            . '<div class="muted" style="text-align:center;padding-bottom:16px">Página segura de ' . $marca . ' — no compartas este enlace.</div>'
            . '</div></body></html>';
    }

    /* ─── GET /public/coti/{token} — resumen + formulario de voucher ─────── */
    public function publicShow($token)
    {
        if (!Schema::hasTable('quotes') || !Schema::hasColumn('quotes', 'public_token')) abort(404);
        $quote = DB::table('quotes')->where('public_token', $token)->first();
        if (!$quote) abort(404);
        $co = DB::table('companies')->where('id', $quote->company_id)->first();
        $items = json_decode($quote->items, true) ?? [];
        $tipo = $quote->tipo === 'cotizacion' ? 'Cotización' : 'Pedido reservado';
        $m = fn ($n) => 'S/ ' . number_format((float) $n, 2);

        $filas = '';
        foreach ($items as $it) {
            $filas .= '<tr><td>' . e($it['name'] ?? '') . '</td><td class="r">' . e($it['qty'] ?? '') . '</td><td class="r">' . $m($it['total'] ?? 0) . '</td></tr>';
        }
        $resumen = '<h2>' . e($tipo . ' ' . $quote->code) . '</h2>'
            . '<div class="muted">Para: ' . e($quote->customer_name ?: 'Cliente') . '</div>'
            . ($quote->valid_until ? '<div class="muted">Válida hasta ' . e(date('d/m/Y', strtotime($quote->valid_until))) . '</div>' : '')
            . '<table style="margin-top:10px"><tr><th>Producto</th><th class="r">Cant.</th><th class="r">Importe</th></tr>' . $filas
            . '<tr class="tot"><td>TOTAL</td><td></td><td class="r">' . $m($quote->total) . '</td></tr></table>';

        if (in_array($quote->status, ['anulada', 'convertida'], true)) {
            $msg = $quote->status === 'convertida'
                ? '<div class="ok">✅ Este pedido ya fue atendido. ¡Gracias por tu compra!</div>'
                : '<div class="warn">Este documento fue anulado. Si tienes dudas, comunícate con la botica.</div>';
            return response($this->publicHtml($co, $tipo . ' ' . $quote->code, $resumen . '<div style="margin-top:12px">' . $msg . '</div>'), 200)
                ->header('Content-Type', 'text/html; charset=utf-8');
        }

        $yaEnviados = Schema::hasTable('quote_vouchers')
            ? DB::table('quote_vouchers')->where('quote_id', $quote->id)->count() : 0;
        $aviso = $yaEnviados > 0
            ? '<div class="ok" style="margin-top:12px">Ya recibimos ' . $yaEnviados . ' comprobante(s). Puedes enviar otro si hace falta.</div>' : '';

        $form = '<h2 style="margin-top:16px">Confirma tu pago</h2>'
            . '<div class="muted">Adjunta la captura de tu Yape/Plin o el voucher de transferencia y la botica preparará tu pedido.</div>'
            . $aviso
            . '<form method="post" action="voucher" enctype="multipart/form-data">'
            . '<label>Medio de pago</label><select name="method">'
            . '<option value="yape">Yape</option><option value="plin">Plin</option>'
            . '<option value="transferencia">Transferencia</option><option value="deposito">Depósito</option><option value="otro">Otro</option></select>'
            . '<label>Nº de operación (opcional)</label><input name="operation_number" maxlength="60" placeholder="Ej. 03459871">'
            . '<label>Tu nombre (opcional)</label><input name="payer_name" maxlength="160" placeholder="Quién realizó el pago">'
            . '<label>Comentario (opcional)</label><textarea name="note" rows="2" maxlength="500" placeholder="Ej. paso a recoger a las 5pm"></textarea>'
            . '<label>Voucher (imagen o PDF, máx. 5MB)</label><input type="file" name="voucher" accept="image/jpeg,image/png,image/webp,application/pdf" required>'
            . '<button type="submit">📤 Enviar comprobante</button></form>';

        return response($this->publicHtml($co, $tipo . ' ' . $quote->code, $resumen . $form), 200)
            ->header('Content-Type', 'text/html; charset=utf-8');
    }

    /* ─── POST /public/coti/{token}/voucher — recibir el comprobante ─────── */
    public function publicVoucher(Request $request, $token)
    {
        if (!Schema::hasTable('quote_vouchers')) abort(404);
        $quote = DB::table('quotes')->where('public_token', $token)->first();
        if (!$quote) abort(404);
        $co = DB::table('companies')->where('id', $quote->company_id)->first();
        $tipo = $quote->tipo === 'cotizacion' ? 'Cotización' : 'Pedido reservado';

        $volver = '<div style="margin-top:12px"><a href="../' . e($token) . '">← Volver al pedido</a></div>';
        $error = function (string $msg) use ($co, $tipo, $quote, $volver) {
            return response($this->publicHtml($co, $tipo . ' ' . $quote->code,
                '<div class="warn">' . e($msg) . '</div>' . $volver), 422)
                ->header('Content-Type', 'text/html; charset=utf-8');
        };

        if (in_array($quote->status, ['anulada', 'convertida'], true)) {
            return $error('Este documento ya fue ' . ($quote->status === 'convertida' ? 'atendido' : 'anulado') . '; no admite más comprobantes.');
        }
        if (DB::table('quote_vouchers')->where('quote_id', $quote->id)->count() >= 5) {
            return $error('Ya recibimos el máximo de comprobantes para este pedido. Comunícate con la botica.');
        }
        $file = $request->file('voucher');
        if (!$file || !$file->isValid()) return $error('Adjunta el voucher (imagen o PDF).');
        if ($file->getSize() > 5 * 1024 * 1024) return $error('El archivo pasa de 5MB. Envía una captura más liviana.');
        $mime = strtolower((string) $file->getMimeType());
        if (!in_array($mime, ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'], true)) {
            return $error('Solo se aceptan imágenes (JPG, PNG, WebP) o PDF.');
        }
        $method = strtolower(trim((string) $request->input('method', 'yape')));
        if (!in_array($method, ['yape', 'plin', 'transferencia', 'deposito', 'otro'], true)) $method = 'otro';

        DB::table('quote_vouchers')->insert([
            'company_id'       => $quote->company_id,
            'quote_id'         => $quote->id,
            'method'           => $method,
            'operation_number' => mb_substr(trim((string) $request->input('operation_number', '')), 0, 60) ?: null,
            'payer_name'       => mb_substr(trim((string) $request->input('payer_name', '')), 0, 160) ?: null,
            'note'             => mb_substr(trim((string) $request->input('note', '')), 0, 500) ?: null,
            'file_mime'        => $mime,
            'file_data'        => 'data:' . $mime . ';base64,' . base64_encode(file_get_contents($file->getRealPath())),
            'created_at'       => now(),
            'updated_at'       => now(),
        ]);
        DB::table('quotes')->where('id', $quote->id)->update(['voucher_at' => now(), 'updated_at' => now()]);

        $gracias = '<div class="ok">✅ ¡Comprobante recibido! La botica lo revisará y preparará tu pedido '
            . '<b>' . e($quote->code) . '</b>. Te contactará por WhatsApp o teléfono si necesita algo más.</div>' . $volver;
        return response($this->publicHtml($co, $tipo . ' ' . $quote->code, $gracias), 200)
            ->header('Content-Type', 'text/html; charset=utf-8');
    }

    /* ─── Marcar como convertida (cuando se emite la venta) ─────────────── */
    public function markConverted(Request $request, $id)
    {
        if (!Schema::hasTable('quotes')) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }

        $quote = $this->scopeTenant(DB::table('quotes'))->where('id', $id)->first();
        if (!$quote) {
            return response()->json(['message' => 'No encontrado.'], 404);
        }

        DB::table('quotes')->where('id', $id)->update([
            'status'     => 'convertida',
            'sale_id'    => $request->input('sale_id'),
            'updated_at' => now(),
        ]);

        return response()->json(['ok' => true]);
    }
}
