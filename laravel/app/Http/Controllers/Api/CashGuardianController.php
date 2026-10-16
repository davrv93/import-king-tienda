<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Kipu Guardián de Caja (vertical market): revisa el día y detecta anomalías
 * (descuadre, exceso de anulaciones/descuentos, ventas bajo costo, retiros
 * grandes, cajero con patrón raro). Detección determinística + veredicto
 * redactado por Gemini (con plantilla de respaldo). Tenant-scoped.
 */
class CashGuardianController extends Controller
{
    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? abort(403, 'Tenant no resuelto.');
    }

    /* ─── GET /market/cash-guardian?date=YYYY-MM-DD ──────────────────────── */
    public function analyze(Request $request)
    {
        $tid = $this->tenantId();
        $date = $request->query('date', now()->toDateString());
        $hasCompany = Schema::hasColumn('sales', 'company_id');

        $salesQ = fn () => DB::table('sales')->when($hasCompany, fn ($q) => $q->where('company_id', $tid))
            ->whereDate('created_at', $date);

        // Ventas válidas del día
        $valid = (clone $salesQ())->whereNotIn('status', ['anulado', 'devuelto'])->get();
        $salesCount = $valid->count();
        $salesAmount = (float) $valid->sum('total');
        $grossAmount = (float) $valid->sum('gross_total') ?: $salesAmount;
        $discountTotal = (float) $valid->sum('discount_total');

        $voids   = (clone $salesQ())->where('status', 'anulado')->get();
        $returns = (clone $salesQ())->where('status', 'devuelto')->count();

        $flags = [];
        $push = function ($sev, $icon, $title, $msg) use (&$flags) {
            $flags[] = ['severity' => $sev, 'icon' => $icon, 'title' => $title, 'message' => $msg];
        };

        // 1) Descuadre de cajas cerradas hoy
        if (Schema::hasColumn('cash_sessions', 'difference')) {
            $closed = DB::table('cash_sessions')->when(Schema::hasColumn('cash_sessions', 'company_id'), fn ($q) => $q->where('company_id', $tid))
                ->whereNotNull('closed_at')->whereDate('closed_at', $date)->get();
            foreach ($closed as $c) {
                $diff = (float) $c->difference;
                if (abs($diff) >= 2) {
                    $push($diff < 0 ? 'alta' : 'media', '💰',
                        'Descuadre de caja',
                        "La caja {$c->code} cerró con " . ($diff < 0 ? 'FALTANTE' : 'sobrante') . " de S/ " . number_format(abs($diff), 2) . ($c->opened_by_name ? " ({$c->opened_by_name})" : '') . ".");
                }
            }
        }

        // 2) Exceso de anulaciones
        if ($voids->count() > 0) {
            $rate = $salesCount + $voids->count() > 0 ? $voids->count() / ($salesCount + $voids->count()) : 0;
            if ($voids->count() >= 3 || $rate >= 0.15) {
                $push($rate >= 0.2 ? 'alta' : 'media', '🚫',
                    'Anulaciones altas',
                    "{$voids->count()} venta(s) anulada(s) hoy (" . round($rate * 100) . "% del total). Revisa el motivo.");
            }
        }

        // 3) Descuentos altos
        if ($grossAmount > 0) {
            $dRate = $discountTotal / $grossAmount;
            if ($discountTotal > 0 && ($dRate >= 0.15 || $discountTotal >= 100)) {
                $push($dRate >= 0.25 ? 'alta' : 'media', '🏷️',
                    'Descuentos elevados',
                    "S/ " . number_format($discountTotal, 2) . " en descuentos (" . round($dRate * 100) . "% de la venta bruta).");
            }
        }

        // 4) Ventas bajo costo
        $saleIds = $valid->pluck('id')->all() ?: [0];
        if (Schema::hasColumn('products', 'cost')) {
            $below = DB::table('sale_items as si')->join('products as p', 'p.id', '=', 'si.product_id')
                ->whereIn('si.sale_id', $saleIds)
                ->whereRaw('COALESCE(p.cost,0) > 0 AND si.unit_price < p.cost')
                ->selectRaw('p.name, si.unit_price, p.cost, COUNT(*) n')
                ->groupBy('p.name', 'si.unit_price', 'p.cost')->limit(5)->get();
            if ($below->count() > 0) {
                $ej = $below->map(fn ($b) => "{$b->name} (S/ " . number_format($b->unit_price, 2) . " < costo S/ " . number_format($b->cost, 2) . ")")->take(3)->implode('; ');
                $push('alta', '📉', 'Ventas bajo costo', "Se vendió por debajo del costo: {$ej}.");
            }
        }

        // 5) Retiros / gastos grandes de caja
        if (Schema::hasTable('cash_movements')) {
            $sessIds = DB::table('cash_sessions')->when(Schema::hasColumn('cash_sessions', 'company_id'), fn ($q) => $q->where('company_id', $tid))
                ->where(function ($q) use ($date) { $q->whereDate('opened_at', $date)->orWhereDate('closed_at', $date); })
                ->pluck('id')->all() ?: [0];
            $bigOut = DB::table('cash_movements')->whereIn('cash_session_id', $sessIds)
                ->whereIn('type', ['retiro', 'gasto', 'deposito_banco'])
                ->whereRaw('ABS(amount) >= 200')->orderByRaw('ABS(amount) DESC')->limit(3)->get();
            foreach ($bigOut as $m) {
                $push('baja', '💸', 'Salida de efectivo importante',
                    ucfirst($m->type) . " de S/ " . number_format(abs($m->amount), 2) . ($m->reason ? " — {$m->reason}" : '') . ".");
            }
        }

        // 6) Cajero que concentra anulaciones
        if ($voids->count() >= 2 && Schema::hasColumn('sales', 'user_id')) {
            $byUser = $voids->groupBy('user_id')->map->count()->sortDesc();
            $topUid = $byUser->keys()->first();
            if ($topUid && $byUser->first() >= 2) {
                $uname = DB::table('users')->where('id', $topUid)->value('name') ?: "Usuario #{$topUid}";
                $push('media', '👤', 'Patrón de un cajero',
                    "{$uname} concentra {$byUser->first()} anulación(es) hoy. Vale la pena conversarlo.");
            }
        }

        // Nivel de riesgo
        $sevOrder = ['alta' => 3, 'media' => 2, 'baja' => 1];
        $maxSev = collect($flags)->max(fn ($f) => $sevOrder[$f['severity']] ?? 0) ?: 0;
        $level = $maxSev >= 3 ? 'alto' : ($maxSev >= 2 ? 'medio' : ($maxSev >= 1 ? 'bajo' : 'ok'));

        return response()->json([
            'date'    => $date,
            'level'   => $level,
            'kpis'    => [
                'sales_count'   => $salesCount,
                'sales_amount'  => round($salesAmount, 2),
                'voids'         => $voids->count(),
                'returns'       => $returns,
                'discount_total'=> round($discountTotal, 2),
            ],
            'flags'   => $flags,
            'verdict' => $this->verdict($date, $level, $flags, $salesCount, $salesAmount),
        ]);
    }

    /* Veredicto en voz de Kipu (Gemini con plantilla de respaldo). */
    private function verdict(string $date, string $level, array $flags, int $count, float $amount): string
    {
        $base = $level === 'ok'
            ? "Todo en orden: {$count} ventas por S/ " . number_format($amount, 2) . ", sin anomalías. 👍"
            : count($flags) . " punto(s) para revisar en la caja de hoy.";

        $apiKey = (string) env('GEMINI_API_KEY', '');
        if ($apiKey === '' || empty($flags)) return $base;

        $lista = collect($flags)->map(fn ($f) => "- {$f['title']}: {$f['message']}")->implode("\n");
        $prompt = "Eres Kipu, el asistente de una bodega peruana. En 2 oraciones cortas, cercanas y directas, "
            . "resume para el dueño el estado de su caja de hoy y qué revisar. No inventes datos. "
            . "Ventas: {$count} por S/ " . number_format($amount, 2) . ". Hallazgos:\n{$lista}\n"
            . "Responde solo el texto, sin viñetas ni JSON.";
        $model = env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $fallbackModel = env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it');
        $text = $this->gem($model, $apiKey, $prompt) ?? $this->gem($fallbackModel, $apiKey, $prompt);
        if (! $text) {
            $fk = env('GEMINI_API_KEY_FALLBACK');
            if ($fk) $text = $this->gem($model, (string) $fk, $prompt) ?? $this->gem($fallbackModel, (string) $fk, $prompt);
        }
        return $text ? trim($text) : $base;
    }

    private function gem(string $model, string $key, string $prompt): ?string
    {
        try {
            $r = Http::timeout(20)->withHeaders(['Content-Type' => 'application/json'])
                ->post("https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$key}", [
                    'contents' => [['role' => 'user', 'parts' => [['text' => $prompt]]]],
                    'generationConfig' => ['temperature' => 0.2, 'maxOutputTokens' => 200],
                ]);
            return $r->successful() ? ($r->json('candidates.0.content.parts.0.text') ?: null) : null;
        } catch (\Throwable $e) {
            Log::warning("Guardian Gemini {$model}: " . $e->getMessage());
            return null;
        }
    }
}
