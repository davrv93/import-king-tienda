<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Datos de demostración del Cotizador (Cotizaciones + Ventas pendientes).
 *
 * SOLO para ambientes locales/demo. Siembra cotizaciones enlazadas a un
 * cliente EXISTENTE de la empresa (customer_id real, con su documento y
 * teléfono) y con productos reales del catálogo — así imprimir A4, PDF,
 * WhatsApp y convertir a venta se prueban de punta a punta.
 *
 * Todo queda marcado con [demo-coti] en notes y es idempotente: correrlo de
 * nuevo borra y recrea. NO correr en producción.
 *
 *   docker exec <backend> php artisan db:seed --class=CotizacionesDemoSeeder
 *
 * La empresa se elige por DEMO_COMPANY_SLUG del entorno; sin eso, la primera.
 */
class CotizacionesDemoSeeder extends Seeder
{
    private const MARCA = '[demo-coti]';

    public function run(): void
    {
        if (! Schema::hasTable('quotes')) {
            $this->command?->warn('La tabla quotes no existe; corre las migraciones primero.');
            return;
        }

        $slug = (string) env('DEMO_COMPANY_SLUG', '');
        $companyId = $slug !== ''
            ? DB::table('companies')->where('slug', $slug)->value('id')
            : DB::table('companies')->orderBy('id')->value('id');
        if (! $companyId) {
            $this->command?->warn('No hay empresa para sembrar; nada que hacer.');
            return;
        }

        // Idempotencia
        DB::table('quotes')->where('company_id', $companyId)
            ->where('notes', 'like', '%' . self::MARCA . '%')->delete();

        // ── Cliente EXISTENTE de la empresa (no se inventa ninguno) ───────
        // Se prefiere uno con teléfono o correo para que WhatsApp/recordatorios
        // tengan a dónde apuntar. Sin clientes registrados, no se siembra.
        $cliente = DB::table('customers')->where('company_id', $companyId)
            ->where('status', 'activo')
            ->where(function ($w) { $w->whereNotNull('phone')->orWhereNotNull('email'); })
            ->orderByDesc('id')->first()
            ?: DB::table('customers')->where('company_id', $companyId)
                ->where('status', 'activo')->orderByDesc('id')->first();
        if (! $cliente) {
            $this->command?->warn('La empresa no tiene clientes registrados; registra uno y vuelve a correr el seeder.');
            return;
        }

        // ── Productos reales del catálogo (con precio) ────────────────────
        $productos = DB::table('products')->where('company_id', $companyId)
            ->where('price', '>', 0)
            ->whereNotIn('status', ['baja'])
            ->orderByDesc('id')->limit(6)->get(['id', 'name', 'price']);
        if ($productos->count() < 2) {
            $this->command?->warn('La empresa tiene menos de 2 productos con precio; nada que sembrar.');
            return;
        }

        $items = function (array $indices, array $qtys) use ($productos) {
            $out = []; $sub = 0; $igv = 0;
            foreach ($indices as $k => $idx) {
                $p = $productos[$idx % $productos->count()];
                $qty = $qtys[$k];
                $pu = (float) $p->price;
                $out[] = ['product_id' => $p->id, 'name' => $p->name, 'qty' => $qty,
                          'unit_price' => $pu, 'total' => round($qty * $pu, 2)];
                $sub += $qty * ($pu / 1.18);
                $igv += $qty * ($pu - $pu / 1.18);
            }
            return [$out, round($sub, 2), round($igv, 2), round($sub + $igv, 2)];
        };

        $siguiente = function (string $tipo) use ($companyId) {
            $prefix = $tipo === 'cotizacion' ? 'COT' : 'PEN';
            $max = DB::table('quotes')->where('company_id', $companyId)->where('tipo', $tipo)
                ->where('code', 'like', "$prefix-%")
                ->selectRaw("max(cast(nullif(regexp_replace(code, '\\D', '', 'g'), '') as integer)) as n")
                ->value('n');
            return $prefix . '-' . str_pad((string) (((int) $max) + 1), 4, '0', STR_PAD_LEFT);
        };

        $base = [
            'company_id'        => $companyId,
            'customer_id'       => $cliente->id,
            'customer_name'     => $cliente->customer_name,
            'customer_document' => $cliente->customer_document,
            'customer_phone'    => $cliente->phone,
        ];

        $definiciones = [
            // Cotización vigente con validez a 7 días — la del flujo feliz.
            ['tipo' => 'cotizacion', 'status' => 'vigente', 'valid' => now()->addDays(7)->toDateString(),
             'idx' => [0, 1, 2], 'qty' => [2, 1, 3],
             'nota' => 'Cotización solicitada en mostrador. ' . self::MARCA],
            // Cotización ya vencida — para ver el estado calculado y el freno al convertir.
            ['tipo' => 'cotizacion', 'status' => 'vigente', 'valid' => now()->subDays(3)->toDateString(),
             'idx' => [1, 3], 'qty' => [1, 2],
             'nota' => 'Cotización de la semana pasada. ' . self::MARCA],
            // Venta pendiente (carrito aparcado), sin validez.
            ['tipo' => 'pendiente', 'status' => 'vigente', 'valid' => null,
             'idx' => [0, 4], 'qty' => [1, 1],
             'nota' => 'Cliente vuelve por la tarde a recoger. ' . self::MARCA],
        ];

        foreach ($definiciones as $def) {
            [$its, $sub, $igv, $tot] = $items($def['idx'], $def['qty']);
            DB::table('quotes')->insert($base + [
                'code'        => $siguiente($def['tipo']),
                'tipo'        => $def['tipo'],
                'status'      => $def['status'],
                'valid_until' => $def['valid'],
                'items'       => json_encode($its),
                'subtotal'    => $sub,
                'igv'         => $igv,
                'total'       => $tot,
                'notes'       => $def['nota'],
                'created_at'  => now(),
                'updated_at'  => now(),
            ]);
        }

        $this->command?->info('Sembradas 2 cotizaciones + 1 venta pendiente para ' .
            $cliente->customer_name . ' (cliente existente #' . $cliente->id . ').');
    }
}
