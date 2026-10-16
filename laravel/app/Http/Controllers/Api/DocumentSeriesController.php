<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\AislamientoEmpresa;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Validation\Rule;

class DocumentSeriesController extends Controller
{
    private $types = ['boleta', 'factura', 'nota_venta', 'nota_credito', 'nota_debito', 'guia_remision'];

    public function index(Request $request)
    {
        $this->ensureDefaults();
        // Las de la empresa. Las de company_id NULL sólo en una base de una
        // empresa: en una compartida serían una serie común a todas (sus
        // correlativos SUNAT se intercalarían y next_number delataría cuánto
        // emite la otra). Sin empresa resuelta, nada.
        $q = AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series')->orderBy('document_type');
        $ruc = null;
        if ($request->filled('document_type')) $q->where('document_type', $request->query('document_type'));
        if ($request->filled('company_ruc')) {
            $ruc = preg_replace('/\D+/', '', (string) $request->query('company_ruc'));
            $q->where(function ($qq) use ($ruc) {
                $qq->where('company_ruc', $ruc)->orWhereNull('company_ruc');
            });
        }
        if ($request->filled('terminal_code')) {
            $terminal = $request->query('terminal_code');
            $q->where(function ($qq) use ($terminal) {
                $qq->where('terminal_code', $terminal)->orWhereNull('terminal_code');
            });
        }
        if ($request->has('active')) $q->where('active', $request->boolean('active'));
        // La serie específica de la compañía activa debe listarse antes que la serie
        // global (company_ruc null), y dentro de cada grupo la marcada is_default primero.
        // Esto evita que el POS (u otro consumidor) tome por error la serie global cuando
        // ya existe una serie configurada para la compañía en Configuración.
        if ($ruc) {
            $q->orderByRaw('case when company_ruc = ? then 0 else 1 end', [$ruc]);
        } else {
            $q->orderByRaw('case when company_ruc is null then 0 else 1 end');
        }
        $q->orderByDesc('is_default')->orderBy('series')->orderBy('id');
        return response()->json($q->limit(300)->get()->map(function ($row) {
            $row->preview = $this->formatNumber($row->series, $row->next_number, $row->padding);
            return $row;
        }));
    }

    public function store(Request $request)
    {
        $this->requireMasterAccess($request);
        $companyId = $this->currentCompanyId();
        $data = $this->validated($request);
        if ($companyId && Schema::hasColumn('document_series', 'company_id')) $data['company_id'] = $companyId;
        return DB::transaction(function () use ($data, $companyId) {
            if (!empty($data['is_default'])) $this->clearDefault($data, null, $companyId);
            $id = DB::table('document_series')->insertGetId(array_merge($data, [
                'created_at' => now(),
                'updated_at' => now(),
            ]));
            return response()->json($this->row($id), 201);
        });
    }

    public function update(Request $request, $id)
    {
        $this->requireMasterAccess($request);
        $companyId = $this->currentCompanyId();
        $current = $this->scopedQuery($companyId)->where('id', $id)->first();
        if (!$current) return response()->json(['message' => 'Serie documentaria no encontrada.'], 404);
        $data = $this->validated($request, $id, true);
        $merged = array_merge((array) $current, $data);
        return DB::transaction(function () use ($id, $data, $merged, $companyId) {
            if (!empty($merged['is_default'])) $this->clearDefault($merged, $id, $companyId);
            $data['updated_at'] = now();
            DB::table('document_series')->where('id', $id)->update($data);
            return response()->json($this->row($id));
        });
    }

    public function destroy($id)
    {
        $this->requireMasterAccess(request());
        $companyId = $this->currentCompanyId();
        $row = $this->scopedQuery($companyId)->where('id', $id)->first();
        if (!$row) return response()->json(['message' => 'Serie documentaria no encontrada.'], 404);
        $usedSales = Schema::hasTable('sales') ? DB::table('sales')->where('document_series_id', $id)->count() : 0;
        $usedInvoices = Schema::hasTable('sale_invoices_advanced') ? DB::table('sale_invoices_advanced')->where('document_series_id', $id)->count() : 0;
        if ($usedSales || $usedInvoices) {
            DB::table('document_series')->where('id', $id)->update(['active' => false, 'updated_at' => now()]);
            return response()->json(['deleted' => false, 'deactivated' => true]);
        }
        DB::table('document_series')->where('id', $id)->delete();
        return response()->json(['deleted' => true]);
    }

    public function preview(Request $request, $id)
    {
        $row = $this->scopedQuery($this->currentCompanyId())->where('id', $id)->first();
        if (!$row) return response()->json(['message' => 'Serie documentaria no encontrada.'], 404);
        return response()->json([
            'id' => $row->id,
            'document_type' => $row->document_type,
            'series' => $row->series,
            'next_number' => (int) $row->next_number,
            'preview' => $this->formatNumber($row->series, $row->next_number, $row->padding),
        ]);
    }

    private function validated(Request $request, $id = null, $partial = false)
    {
        $rules = [
            'company_ruc' => 'nullable|string|max:11',
            'company_name' => 'nullable|string|max:255',
            'terminal_code' => 'nullable|string|max:50',
            'document_type' => [$partial ? 'sometimes' : 'required', Rule::in($this->types)],
            'sunat_code' => 'nullable|string|max:5',
            'series' => [$partial ? 'sometimes' : 'required', 'string', 'size:4'],
            'next_number' => 'sometimes|integer|min:1|max:99999999',
            'padding' => 'sometimes|integer|min:4|max:8',
            'is_default' => 'sometimes|boolean',
            'active' => 'sometimes|boolean',
            'description' => 'nullable|string|max:255',
            'notes' => 'nullable|string',
        ];
        $data = $request->validate($rules);
        if (array_key_exists('company_ruc', $data)) $data['company_ruc'] = $data['company_ruc'] ? preg_replace('/\D+/', '', $data['company_ruc']) : null;
        if (array_key_exists('series', $data)) $data['series'] = strtoupper(substr(preg_replace('/[^A-Za-z0-9]/', '', $data['series']), 0, 4));
        if (array_key_exists('document_type', $data) || array_key_exists('series', $data)) {
            $doc = $data['document_type'] ?? ($id ? DB::table('document_series')->where('id', $id)->value('document_type') : null);
            $series = $data['series'] ?? ($id ? DB::table('document_series')->where('id', $id)->value('series') : null);
            $this->validateSeriesPrefix($doc, $series);
        }
        if (!array_key_exists('next_number', $data) && !$partial) $data['next_number'] = 1;
        if (!array_key_exists('padding', $data) && !$partial) $data['padding'] = 6;
        if (!array_key_exists('active', $data) && !$partial) $data['active'] = true;
        if (!array_key_exists('is_default', $data) && !$partial) $data['is_default'] = false;
        if (!array_key_exists('sunat_code', $data) && isset($data['document_type'])) $data['sunat_code'] = $this->sunatCode($data['document_type']);
        return $data;
    }

    private function validateSeriesPrefix($doc, $series)
    {
        if (!$doc || !$series) return;
        $first = strtoupper(substr($series, 0, 1));
        $ok = true;
        if ($doc === 'boleta') $ok = $first === 'B';
        if ($doc === 'factura') $ok = $first === 'F';
        if ($doc === 'nota_venta') $ok = $first === 'N';
        if ($doc === 'nota_credito') $ok = in_array($first, ['B', 'F']);
        if ($doc === 'nota_debito') $ok = in_array($first, ['B', 'F']);
        if ($doc === 'guia_remision') $ok = $first === 'T';
        if (!$ok) abort(response()->json(['message' => 'La serie no corresponde al tipo de documento seleccionado.'], 422));
    }

    private function clearDefault(array $data, $exceptId = null, $companyId = null)
    {
        $q = DB::table('document_series')
            ->where('document_type', $data['document_type'])
            ->where(function ($qq) use ($data) {
                if (empty($data['company_ruc'])) $qq->whereNull('company_ruc');
                else $qq->where('company_ruc', $data['company_ruc']);
            })
            ->where(function ($qq) use ($data) {
                if (empty($data['terminal_code'])) $qq->whereNull('terminal_code');
                else $qq->where('terminal_code', $data['terminal_code']);
            });
        if ($companyId && Schema::hasColumn('document_series', 'company_id')) $q->where('company_id', $companyId);
        if ($exceptId) $q->where('id', '<>', $exceptId);
        $q->update(['is_default' => false, 'updated_at' => now()]);

        // Si se marca como default una serie específica de una compañía, también se
        // desmarca la serie global (company_ruc null) del mismo tipo, sin importar el
        // terminal, para que no queden dos filas is_default=true compitiendo por el
        // mismo documento y el POS termine mostrando/consumiendo la serie equivocada.
        if (!empty($data['company_ruc'])) {
            $q2 = DB::table('document_series')
                ->where('document_type', $data['document_type'])
                ->whereNull('company_ruc');
            if ($companyId && Schema::hasColumn('document_series', 'company_id')) $q2->where('company_id', $companyId);
            if ($exceptId) $q2->where('id', '<>', $exceptId);
            $q2->update(['is_default' => false, 'updated_at' => now()]);
        }
    }

    private function currentCompanyId()
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        return $tenant->id ?? null;
    }

    /** update / destroy / preview: mismo alcance que index (propias + NULL sólo en base de una empresa). */
    private function scopedQuery($companyId)
    {
        return AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series', null, $companyId ? (int) $companyId : null);
    }

    private function row($id)
    {
        $row = DB::table('document_series')->where('id', $id)->first();
        if ($row) $row->preview = $this->formatNumber($row->series, $row->next_number, $row->padding);
        return $row;
    }

    /**
     * Series por defecto de LA EMPRESA ACTIVA, idempotente por empresa.
     *
     * Antes comprobaba si existía (tipo, serie) en TODA la base y, si no,
     * insertaba la fila con company_id y company_ruc NULL: en una base
     * compartida eso creaba una serie global que index servía a todas las
     * empresas (así nacieron FC01/FD01 sin dueño en pjgfact_db el 22-08-2026).
     *
     * Ahora:
     *  - sólo con empresa resuelta y columna company_id;
     *  - un tipo de documento se completa SÓLO si la empresa no tiene NINGUNA
     *    serie visible de ese tipo (las NULL heredadas cuentan como suyas en
     *    una base de una empresa: nunca se duplica una B001 que ya emite, lo
     *    que reiniciaría su correlativo);
     *  - la fila nace con company_id y el RUC de la empresa;
     *  - la comprobación se repite con la fila de la empresa bloqueada, para
     *    que dos GET simultáneos no inserten dos veces.
     * Es una escritura en un GET, pero acotada: como mucho una vez por
     * empresa y tipo, y sólo filas suyas.
     */
    private function ensureDefaults()
    {
        if (!Schema::hasTable('document_series') || !Schema::hasColumn('document_series', 'company_id')) return;
        $companyId = AislamientoEmpresa::tenantId();
        if ($companyId === null) return;

        $rows = [
            ['document_type' => 'boleta', 'sunat_code' => '03', 'series' => 'B001', 'description' => 'Boleta de venta electrónica POS', 'is_default' => true],
            ['document_type' => 'factura', 'sunat_code' => '01', 'series' => 'F001', 'description' => 'Factura electrónica', 'is_default' => true],
            ['document_type' => 'nota_venta', 'sunat_code' => 'NV', 'series' => 'NV01', 'description' => 'Nota de venta interna', 'is_default' => true],
            ['document_type' => 'nota_credito', 'sunat_code' => '07', 'series' => 'BC01', 'description' => 'Nota de crédito de boleta', 'is_default' => true],
            ['document_type' => 'nota_credito', 'sunat_code' => '07', 'series' => 'FC01', 'description' => 'Nota de crédito de factura', 'is_default' => false],
            ['document_type' => 'nota_debito', 'sunat_code' => '08', 'series' => 'BD01', 'description' => 'Nota de débito de boleta', 'is_default' => true],
            ['document_type' => 'nota_debito', 'sunat_code' => '08', 'series' => 'FD01', 'description' => 'Nota de débito de factura', 'is_default' => false],
            ['document_type' => 'guia_remision', 'sunat_code' => '09', 'series' => 'T001', 'description' => 'Guía de remisión electrónica', 'is_default' => true],
        ];
        $tiposConSerie = function () use ($companyId) {
            return AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series', null, $companyId)
                ->distinct()->pluck('document_type')->all();
        };
        $faltan = function (array $tipos) use ($rows) {
            return array_values(array_filter($rows, fn ($r) => !in_array($r['document_type'], $tipos, true)));
        };
        if (!$faltan($tiposConSerie())) return;

        DB::transaction(function () use ($companyId, $tiposConSerie, $faltan) {
            DB::table('companies')->where('id', $companyId)->lockForUpdate()->value('id');
            $pendientes = $faltan($tiposConSerie());
            if (!$pendientes) return;
            $tenant = app()->has('tenant') ? app('tenant') : null;
            $ruc = preg_replace('/\D+/', '', (string) ($tenant->ruc ?? '')) ?: null;
            $now = now();
            foreach ($pendientes as $row) {
                DB::table('document_series')->insert(array_merge($row, [
                    'company_id' => $companyId, 'company_ruc' => $ruc,
                    'next_number' => 1, 'padding' => 6, 'active' => true,
                    'created_at' => $now, 'updated_at' => $now,
                ]));
            }
        });
    }

    private function sunatCode($type)
    {
        return [
            'factura' => '01',
            'boleta' => '03',
            'nota_credito' => '07',
            'nota_debito' => '08',
            'guia_remision' => '09',
            'nota_venta' => 'NV',
        ][$type] ?? null;
    }

    private function formatNumber($series, $number, $padding)
    {
        return strtoupper($series) . '-' . str_pad((string) max(1, (int) $number), max(4, (int) $padding), '0', STR_PAD_LEFT);
    }

    private function requireMasterAccess(Request $request)
    {
        $expectedKey = trim((string) env('SUNAT_MASTER_KEY', ''));
        if ($expectedKey === '') {
            abort(response()->json(['message' => 'La clave maestra SUNAT no está configurada en el servidor.'], 503));
        }

        $expectedToken = hash_hmac('sha256', $expectedKey, (string) config('app.key', 'eule-sunat'));
        $providedToken = (string) $request->header('X-SUNAT-ACCESS-TOKEN', '');
        if (!hash_equals($expectedToken, $providedToken)) {
            abort(response()->json(['message' => 'Acceso no autorizado.'], 403));
        }
    }
}
