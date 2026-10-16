<?php
namespace App\Http\Controllers\Api;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class QuotationController extends Controller
{
    /* ─── Scope multi-tenant ────────────────────────────────────────────────
       sale_quotations no filtraba por company_id: cotizaciones de todas las
       farmacias se mezclaban y cualquier id era editable desde cualquier
       tenant. Mismo patrón que CashSessionController::scopeTenant(). */
    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    private function scopeTenant($q, $table = 'sale_quotations')
    {
        if (! Schema::hasColumn($table, 'company_id')) return $q;
        $tid = $this->tenantId();
        if ($tid === null) return $q->whereRaw('1 = 0');
        return $q->where("$table.company_id", $tid);
    }

    public function index()
    {
        if (!Schema::hasTable('sale_quotations')) return response()->json([]);
        $quotes = $this->scopeTenant(DB::table('sale_quotations'))->orderByDesc('id')->limit(200)->get();
        foreach ($quotes as $q) {
            $q->items = DB::table('sale_quotation_items')
                ->where('quotation_id', $q->id)->get();
        }
        return response()->json($quotes);
    }

    public function store(Request $request)
    {
        $request->validate([
            'customer_name' => 'required|string',
            'items'         => 'required|array|min:1',
        ]);

        if (!Schema::hasTable('sale_quotations')) {
            return response()->json(['message' => 'Tabla de cotizaciones no existe. Ejecuta las migraciones.'], 503);
        }

        return DB::transaction(function () use ($request) {
            $items = $request->input('items', []);
            $subtotal = collect($items)->sum(fn($i) => floatval($i['qty'] ?? 0) * floatval($i['unit_price'] ?? 0));
            $igv      = $subtotal * 0.18;
            $total    = $subtotal + $igv;

            $code = 'COT-' . date('Ymd') . '-' . str_pad(
                DB::table('sale_quotations')->count() + 1, 4, '0', STR_PAD_LEFT
            );

            $insert = [
                'code'            => $code,
                'customer_name'   => $request->input('customer_name'),
                'customer_email'  => $request->input('customer_email'),
                'customer_phone'  => $request->input('customer_phone'),
                'template'        => $request->input('template', 'estandar'),
                'validity_days'   => (int) $request->input('validity_days', 7),
                'subtotal'        => $subtotal,
                'igv'             => $igv,
                'total'           => $total,
                'status'          => 'borrador',
                'notes'           => $request->input('notes'),
                'payment_terms'   => $request->input('payment_terms'),
                'created_at'      => now(),
                'updated_at'      => now(),
            ];
            if (Schema::hasColumn('sale_quotations', 'company_id')) {
                $insert['company_id'] = $this->tenantId();
            }

            $id = DB::table('sale_quotations')->insertGetId($insert);

            foreach ($items as $item) {
                DB::table('sale_quotation_items')->insert([
                    'quotation_id' => $id,
                    'product_id'   => $item['product_id'] ?? null,
                    'product_name' => $item['product_name'] ?? $item['name'] ?? 'Producto',
                    'qty'          => (float) ($item['qty'] ?? 1),
                    'unit_price'   => (float) ($item['unit_price'] ?? 0),
                    'discount_pct' => (float) ($item['discount_pct'] ?? 0),
                    'subtotal'     => (float) ($item['qty'] ?? 1) * (float) ($item['unit_price'] ?? 0),
                    'notes'        => $item['notes'] ?? null,
                    'created_at'   => now(),
                    'updated_at'   => now(),
                ]);
            }

            $quote = DB::table('sale_quotations')->where('id', $id)->first();
            $quote->items = DB::table('sale_quotation_items')->where('quotation_id', $id)->get();
            return response()->json($quote, 201);
        });
    }

    public function update(Request $request, $id)
    {
        if (!Schema::hasTable('sale_quotations')) return response()->json(['message' => 'Cotización no encontrada.'], 404);

        $updated = $this->scopeTenant(DB::table('sale_quotations'))->where('id', $id)->update([
            'customer_name'  => $request->input('customer_name'),
            'customer_email' => $request->input('customer_email'),
            'status'         => $request->input('status'),
            'notes'          => $request->input('notes'),
            'payment_terms'  => $request->input('payment_terms'),
            'updated_at'     => now(),
        ]);
        if (!$updated) return response()->json(['message' => 'Cotización no encontrada.'], 404);

        return response()->json($this->scopeTenant(DB::table('sale_quotations'))->where('id', $id)->first());
    }
}
