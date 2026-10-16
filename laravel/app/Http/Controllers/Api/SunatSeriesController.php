<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class SunatSeriesController extends Controller
{
    private function currentCompany(): array
    {
        // Prioridad: usar el tenant ya resuelto por TenantMiddleware para
        // esta request (consistente con el resto del sistema). Antes este
        // método ignoraba el tenant y resolvía la compañía leyendo
        // env('SUNAT_RUC') primero, lo que rompía el aislamiento
        // multi-compañía en instalaciones con más de un tenant.
        $tenant = app()->has('tenant') ? app('tenant') : null;

        if ($tenant && isset($tenant->id)) {
            $tenant = (array) $tenant;
            return [
                'id' => $tenant['id'],
                'ruc' => preg_replace('/\D+/', '', (string) ($tenant['ruc'] ?? '')),
                'name' => $tenant['razon_social']
                    ?? $tenant['legal_name']
                    ?? $tenant['nombre_comercial']
                    ?? $tenant['commercial_name']
                    ?? null,
                'mode' => $tenant['sunat_mode'] ?? (env('SUNAT_MODE') ?: env('GREENTER_MODE') ?: 'beta'),
            ];
        }

        // Fallback (sin tenant resuelto: comando de consola, cron, etc.):
        // usar la primera compañía existente.
        $envRuc = preg_replace('/\D+/', '', (string) (
            env('SUNAT_RUC') ?: env('SUNAT_COMPANY_RUC') ?: env('SUNAT_SOL_RUC') ?: ''
        ));

        $company = null;

        if (Schema::hasTable('companies')) {
            $q = DB::table('companies');

            if ($envRuc) {
                $q->where(function ($w) use ($envRuc) {
                    foreach (['ruc', 'sunat_ruc', 'company_ruc'] as $col) {
                        if (Schema::hasColumn('companies', $col)) {
                            $w->orWhere($col, $envRuc);
                        }
                    }
                });
            }

            $company = $q->orderBy('id')->first() ?: DB::table('companies')->orderBy('id')->first();
        }

        $ruc = $envRuc;

        if (!$ruc && $company) {
            foreach (['ruc', 'sunat_ruc', 'company_ruc'] as $col) {
                if (isset($company->{$col}) && $company->{$col}) {
                    $ruc = preg_replace('/\D+/', '', (string) $company->{$col});
                    break;
                }
            }
        }

        return [
            'id' => $company->id ?? null,
            'ruc' => $ruc,
            'name' => $company->razon_social
                ?? $company->legal_name
                ?? $company->nombre_comercial
                ?? $company->commercial_name
                ?? env('SUNAT_RAZON_SOCIAL'),
            'mode' => $company->sunat_mode ?? (env('SUNAT_MODE') ?: env('GREENTER_MODE') ?: 'beta'),
        ];
    }

    private function col(array $cols, array $candidates): ?string
    {
        foreach ($candidates as $c) {
            if (in_array($c, $cols, true)) return $c;
        }
        return null;
    }

    private function normalizeType(string $type): array
    {
        $type = strtolower(trim($type));

        return match ($type) {
            '01', 'factura', 'invoice' => ['factura', '01', 'Factura'],
            '03', 'boleta', 'ticket' => ['boleta', '03', 'Boleta'],
            '07', 'nota_credito', 'nota de credito', 'credit_note' => ['nota_credito', '07', 'Nota de Crédito'],
            '08', 'nota_debito', 'nota de debito', 'debit_note' => ['nota_debito', '08', 'Nota de Débito'],
            default => [$type ?: 'boleta', $type === 'factura' ? '01' : '03', ucfirst($type ?: 'boleta')],
        };
    }

    public function index(Request $request)
    {
        if (!Schema::hasTable('document_series')) {
            return response()->json([
                'ok' => true,
                'series' => [],
                'message' => 'No existe tabla document_series.',
            ]);
        }

        $ctx = $this->currentCompany();
        $cols = Schema::getColumnListing('document_series');

        $q = DB::table('document_series');

        if ($ctx['id'] && in_array('company_id', $cols, true)) {
            $q->where('company_id', $ctx['id']);
        } elseif ($ctx['ruc']) {
            $q->where(function ($w) use ($cols, $ctx) {
                foreach (['company_ruc', 'sunat_ruc', 'ruc'] as $col) {
                    if (in_array($col, $cols, true)) {
                        $w->orWhere($col, $ctx['ruc']);
                    }
                }
            });
        }

        if (in_array('greenter_mode', $cols, true)) {
            $q->where(function ($w) use ($ctx) {
                $w->whereNull('greenter_mode')->orWhere('greenter_mode', $ctx['mode']);
            });
        }

        if (in_array('sunat_mode', $cols, true)) {
            $q->where(function ($w) use ($ctx) {
                $w->whereNull('sunat_mode')->orWhere('sunat_mode', $ctx['mode']);
            });
        }

        foreach (['is_active', 'active', 'enabled'] as $flag) {
            if (in_array($flag, $cols, true)) {
                $q->where(function ($w) use ($flag) {
                    $w->whereNull($flag)->orWhere($flag, true);
                });
            }
        }

        if (in_array('status', $cols, true)) {
            $q->where(function ($w) {
                $w->whereNull('status')->orWhereNotIn('status', ['inactivo', 'inactive', 'deleted']);
            });
        }

        $serieCol = $this->col($cols, ['series', 'serie', 'prefix']);
        if ($serieCol) {
            $q->orderBy($serieCol);
        } else {
            $q->orderBy('id');
        }

        $rows = $q->get()->map(function ($r) {
            return [
                'id' => $r->id ?? null,
                'series' => $r->series ?? $r->serie ?? $r->prefix ?? null,
                'serie' => $r->series ?? $r->serie ?? $r->prefix ?? null,
                'document_type' => $r->document_type ?? $r->type ?? null,
                'sunat_code' => $r->sunat_code ?? $r->document_code ?? $r->code ?? null,
                'name' => $r->name ?? $r->label ?? null,
                'next_correlative' => $r->next_correlative ?? $r->next_number ?? null,
                'current_number' => $r->current_number ?? $r->last_number ?? null,
                'company_id' => $r->company_id ?? null,
                'company_ruc' => $r->company_ruc ?? $r->sunat_ruc ?? $r->ruc ?? null,
                'mode' => $r->greenter_mode ?? $r->sunat_mode ?? $r->mode ?? null,
                'raw' => $r,
            ];
        })->values();

        return response()->json([
            'ok' => true,
            'company' => $ctx,
            'series' => $rows,
            'data' => $rows,
            'source' => 'company_filtered_sunat_series',
        ]);
    }

    public function store(Request $request)
    {
        if (!Schema::hasTable('document_series')) {
            return response()->json([
                'ok' => false,
                'message' => 'No existe tabla document_series.',
            ], 422);
        }

        $ctx = $this->currentCompany();
        $cols = Schema::getColumnListing('document_series');

        $serie = strtoupper(trim((string) (
            $request->input('series') ?: $request->input('serie') ?: $request->input('prefix') ?: ''
        )));

        if (!$serie) {
            return response()->json([
                'ok' => false,
                'message' => 'Falta serie.',
            ], 422);
        }

        [$type, $code, $label] = $this->normalizeType((string) (
            $request->input('document_type') ?: $request->input('type') ?: $request->input('sunat_code') ?: ''
        ));

        $serieCol = $this->col($cols, ['series', 'serie', 'prefix']);

        if ($serieCol) {
            $exists = DB::table('document_series')
                ->where($serieCol, $serie)
                ->when($ctx['id'] && in_array('company_id', $cols, true), fn ($q) => $q->where('company_id', $ctx['id']))
                ->exists();

            if ($exists) {
                return response()->json([
                    'ok' => false,
                    'message' => "La serie $serie ya existe para esta compañía.",
                ], 409);
            }
        }

        $data = [];

        $set = function ($key, $value) use (&$data, $cols) {
            if (in_array($key, $cols, true)) $data[$key] = $value;
        };

        $set('company_id', $ctx['id']);
        $set('company_ruc', $ctx['ruc']);
        $set('sunat_ruc', $ctx['ruc']);
        $set('ruc', $ctx['ruc']);

        $set('series', $serie);
        $set('serie', $serie);
        $set('prefix', $serie);

        $set('document_type', $type);
        $set('type', $type);
        $set('sunat_code', $code);
        $set('document_code', $code);
        $set('code', $code);

        $set('name', $request->input('name') ?: $label);
        $set('label', $request->input('label') ?: $label);

        $set('mode', $ctx['mode']);
        $set('sunat_mode', $ctx['mode']);
        $set('greenter_mode', $ctx['mode']);

        $next = (int) ($request->input('next_correlative') ?: $request->input('next_number') ?: 1);
        $set('next_correlative', $next);
        $set('next_number', $next);
        $set('current_number', max(0, $next - 1));
        $set('last_number', max(0, $next - 1));

        $set('is_active', true);
        $set('active', true);
        $set('enabled', true);
        $set('status', 'activo');

        $set('created_at', now());
        $set('updated_at', now());

        $id = DB::table('document_series')->insertGetId($data);

        return response()->json([
            'ok' => true,
            'id' => $id,
            'message' => 'Serie creada para la compañía actual.',
            'series' => DB::table('document_series')->where('id', $id)->first(),
        ]);
    }

    public function update(Request $request, int $id)
    {
        if (!Schema::hasTable('document_series')) {
            return response()->json(['ok' => false, 'message' => 'No existe tabla document_series.'], 422);
        }

        $ctx = $this->currentCompany();
        $cols = Schema::getColumnListing('document_series');
        $data = [];

        $set = function ($key, $value) use (&$data, $cols) {
            if (in_array($key, $cols, true)) $data[$key] = $value;
        };

        if ($request->has('next_correlative')) {
            $next = (int) $request->input('next_correlative');
            $set('next_correlative', $next);
            $set('next_number', $next);
            $set('current_number', max(0, $next - 1));
            $set('last_number', max(0, $next - 1));
        }

        foreach (['is_active', 'active', 'enabled'] as $flag) {
            if ($request->has($flag)) $set($flag, (bool) $request->input($flag));
        }

        $set('updated_at', now());

        $q = DB::table('document_series')->where('id', $id);

        if ($ctx['id'] && in_array('company_id', $cols, true)) {
            $q->where('company_id', $ctx['id']);
        }

        $q->update($data);

        return response()->json(['ok' => true, 'message' => 'Serie actualizada.']);
    }

    public function destroy(int $id)
    {
        if (!Schema::hasTable('document_series')) {
            return response()->json(['ok' => false, 'message' => 'No existe tabla document_series.'], 422);
        }

        $ctx = $this->currentCompany();
        $cols = Schema::getColumnListing('document_series');

        $q = DB::table('document_series')->where('id', $id);

        if ($ctx['id'] && in_array('company_id', $cols, true)) {
            $q->where('company_id', $ctx['id']);
        }

        $data = [];

        foreach (['is_active', 'active', 'enabled'] as $flag) {
            if (in_array($flag, $cols, true)) $data[$flag] = false;
        }

        if (in_array('status', $cols, true)) $data['status'] = 'inactivo';
        if (in_array('updated_at', $cols, true)) $data['updated_at'] = now();

        if ($data) {
            $q->update($data);
        } else {
            $q->delete();
        }

        return response()->json(['ok' => true, 'message' => 'Serie desactivada.']);
    }
}
