<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class CustomerController extends Controller
{
    public function index(Request $request)
    {
        if (! Schema::hasTable('customers')) {
            return response()->json([]);
        }

        // ETag por firma (F2): empresa, sucursal, query, mes en curso y el
        // estado de `customers` (ver FirmaCatalogo). La precarga offline y el
        // POS piden /customers?status=activo&limit=1000 al entrar: si nada
        // cambió, 304 sin consultar ni serializar la lista.
        return \App\Support\EtagCondicional::responder($request,
            \App\Support\FirmaCatalogo::clientes($request),
            fn () => $this->indexCuerpo($request));
    }

    private function indexCuerpo(Request $request)
    {
        $search = trim((string) $request->query('search', $request->query('q', '')));
        $status = trim((string) $request->query('status', ''));
        $document = trim((string) $request->query('customer_document', $request->query('document', '')));
        $hasCompany = Schema::hasColumn('customers', 'company_id');
        $companyId = app()->has('tenant') ? (int) app('tenant')->id : null;
        $usePagination = $request->filled('page') || $request->filled('per_page');
        // El POS pide hasta 1000 para su caché local/offline; el tope anterior
        // de 200 dejaba clientes fuera del buscador (parecía que "no existían").
        $limit = min(2000, max(1, (int) $request->query('limit', 50)));
        $page = max(1, (int) $request->query('page', 1));
        $perPage = min(2000, max(1, (int) $request->query('per_page', $limit)));

        $query = $this->buildCustomersQuery($search, $status, $document, $hasCompany, $companyId, $request);

        if ($usePagination) {
            $total = (clone $query)->count();
            $summaryBase = $this->buildCustomersQuery($search, $status, $document, $hasCompany, $companyId, $request);
            $monthStart = now()->startOfMonth()->toDateString();
            $summary = [
                'total' => $total,
                'active' => (clone $summaryBase)->where('c.status', 'activo')->count(),
                'with_doc' => (clone $summaryBase)->whereNotNull('c.customer_document')->where('c.customer_document', '<>', '')->count(),
                'new_this_month' => (clone $summaryBase)->whereDate('c.created_at', '>=', $monthStart)->count(),
            ];
            $rows = $query
                ->orderBy('c.customer_name')
                ->orderByDesc('c.id')
                ->offset(($page - 1) * $perPage)
                ->limit($perPage)
                ->get();

            $lastPage = max(1, (int) ceil($total / $perPage));
            $from = $total > 0 ? (($page - 1) * $perPage) + 1 : 0;
            $to = min($total, $page * $perPage);

            return response()->json([
                'data' => $rows,
                'pagination' => [
                    'page' => $page,
                    'per_page' => $perPage,
                    'total' => $total,
                    'last_page' => $lastPage,
                    'from' => $from,
                    'to' => $to,
                ],
                'summary' => $summary,
            ]);
        }

        $rows = $query
            ->orderByDesc('c.last_sale_at')
            ->orderBy('c.customer_name')
            ->limit($limit)
            ->get();

        return response()->json($rows);
    }

    public function show($id)
    {
        if (! Schema::hasTable('customers')) {
            return response()->json(['message' => 'Tabla customers no existe.'], 422);
        }

        $companyId = app()->has('tenant') ? (int) app('tenant')->id : null;
        $customer = DB::table('customers')->where('id', $id)
            ->when($companyId && Schema::hasColumn('customers', 'company_id'), fn ($q) => $q->where('company_id', $companyId))
            ->first();
        if (! $customer) {
            return response()->json(['message' => 'Cliente no encontrado.'], 404);
        }

        return response()->json($customer);
    }

    public function store(Request $request)
    {
        // Accept first_name + last_name OR customer_name
        $firstName = trim((string) ($request->input('first_name', '')));
        $lastName  = trim((string) ($request->input('last_name', '')));
        if ($firstName !== '' || $lastName !== '') {
            $request->merge([
                'customer_name' => trim("$firstName $lastName"),
            ]);
        }

        $request->validate([
            'customer_name' => 'required|string|max:200',
            'customer_document' => 'nullable|string|max:40',
        ]);

        if (! Schema::hasTable('customers')) {
            return response()->json(['message' => 'Tabla customers no existe.'], 422);
        }

        $customer = $this->upsertCustomer($request->all());
        return response()->json($customer, 201);
    }

    public function update(Request $request, $id)
    {
        if (! Schema::hasTable('customers')) {
            return response()->json(['message' => 'Tabla customers no existe.'], 422);
        }

        $companyId = app()->has('tenant') ? (int) app('tenant')->id : null;
        $existing = DB::table('customers')->where('id', $id)
            ->when($companyId && Schema::hasColumn('customers', 'company_id'), fn ($q) => $q->where('company_id', $companyId))
            ->first();
        if (! $existing) {
            return response()->json(['message' => 'Cliente no encontrado.'], 404);
        }

        // UPDATE PARCIAL: solo se tocan los campos que el request realmente
        // envía. Antes se reconstruía el payload completo, así que un PUT con
        // un solo campo (p.ej. credit_limit desde el cuaderno de fiados)
        // BORRABA nombre, documento, teléfono, etc.
        $payload = $this->payload($request->all());
        $sourceKeys = [
            'customer_name' => ['first_name', 'last_name', 'customer_name', 'name'],
            'first_name' => ['first_name'], 'last_name' => ['last_name'],
            'document_type' => ['document_type', 'customer_document', 'document'],
            'customer_document' => ['customer_document', 'document'],
            'phone' => ['phone'], 'email' => ['email'], 'address' => ['address'],
            'birth_date' => ['birth_date'], 'notes' => ['notes'], 'status' => ['status'],
            'is_loyalty' => ['is_loyalty'], 'credit_limit' => ['credit_limit'],
        ];
        foreach (array_keys($payload) as $col) {
            if ($col === 'company_id') { unset($payload[$col]); continue; }
            $sources = $sourceKeys[$col] ?? [$col];
            $present = false;
            foreach ($sources as $src) { if ($request->exists($src)) { $present = true; break; } }
            if (! $present) unset($payload[$col]);
        }
        if (! $payload) return response()->json($existing);
        $payload['updated_at'] = now();
        DB::table('customers')->where('id', $id)->update($payload);
        return response()->json(DB::table('customers')->where('id', $id)->first());
    }

    public function destroy($id)
    {
        if (! Schema::hasTable('customers')) {
            return response()->json(['message' => 'Tabla customers no existe.'], 422);
        }

        $companyId = app()->has('tenant') ? (int) app('tenant')->id : null;
        $existing = DB::table('customers')->where('id', $id)
            ->when($companyId && Schema::hasColumn('customers', 'company_id'), fn ($q) => $q->where('company_id', $companyId))
            ->first();
        if (! $existing) {
            return response()->json(['message' => 'Cliente no encontrado.'], 404);
        }

        DB::table('customers')->where('id', $id)->delete();
        return response()->json(['deleted' => true]);
    }

    /**
     * POST /customers/{id}/status  { status: "activo"|"inactivo" }
     * "Dar de baja" (inactivo) o reactivar un cliente sin borrarlo ni tocar el
     * resto de su ficha. Un cliente dado de baja no aparece en el buscador del
     * POS pero conserva su historial de compras.
     */
    public function setStatus(Request $request, $id)
    {
        if (! Schema::hasTable('customers')) {
            return response()->json(['message' => 'Tabla customers no existe.'], 422);
        }
        $companyId = app()->has('tenant') ? (int) app('tenant')->id : null;
        $customer = DB::table('customers')->where('id', $id)
            ->when($companyId && Schema::hasColumn('customers', 'company_id'), fn ($q) => $q->where('company_id', $companyId))
            ->first();
        if (! $customer) {
            return response()->json(['message' => 'Cliente no encontrado.'], 404);
        }
        $status = $request->has('status')
            ? (trim((string) $request->input('status')) === 'inactivo' ? 'inactivo' : 'activo')
            : (($customer->status ?? 'activo') === 'activo' ? 'inactivo' : 'activo');
        DB::table('customers')->where('id', $id)->update(['status' => $status, 'updated_at' => now()]);
        return response()->json(DB::table('customers')->where('id', $id)->first());
    }

    /**
     * POST /customers/{id}/loyalty  { is_loyalty: true|false }
     * Marca o desmarca un cliente como frecuente SIN reconstruir el resto de
     * su ficha (a diferencia de update(), que rearma todo el payload y podría
     * pisar el nombre/documento si no se envían todos los campos).
     */
    public function toggleLoyalty(Request $request, $id)
    {
        if (! Schema::hasTable('customers') || ! Schema::hasColumn('customers', 'is_loyalty')) {
            return response()->json(['message' => 'Fidelidad no disponible.'], 422);
        }
        $companyId = app()->has('tenant') ? (int) app('tenant')->id : null;
        $customer = DB::table('customers')->where('id', $id)
            ->when($companyId && Schema::hasColumn('customers', 'company_id'), fn ($q) => $q->where('company_id', $companyId))
            ->first();
        if (! $customer) {
            return response()->json(['message' => 'Cliente no encontrado.'], 404);
        }
        $value = $request->has('is_loyalty')
            ? filter_var($request->input('is_loyalty'), FILTER_VALIDATE_BOOLEAN)
            : ! (bool) ($customer->is_loyalty ?? false);
        DB::table('customers')->where('id', $id)->update(['is_loyalty' => $value, 'updated_at' => now()]);
        return response()->json(DB::table('customers')->where('id', $id)->first());
    }

    /**
     * POST /customers/import — CSV con columnas del sistema anterior:
     * "DNI/RUC","Nombre","Celular","Direccion","Fecha Nacimiento","Limite Credito","Opciones"
     */
    public function import(Request $request)
    {
        if (! Schema::hasTable('customers')) {
            return response()->json(['message' => 'Tabla customers no existe.'], 422);
        }

        $file = $request->file('file');
        if (! $file) {
            return response()->json(['message' => 'Adjunta un archivo CSV.'], 422);
        }

        $request->validate([
            'file' => 'file|max:51200',
        ]);

        $raw = file_get_contents($file->getRealPath());
        // El sistema anterior suele exportar en Windows-1252/Latin-1; si el
        // archivo no es UTF-8 válido, se convierte para evitar caracteres
        // corruptos como "MUÃOZ" en vez de "MUÑOZ".
        if (! mb_check_encoding($raw, 'UTF-8')) {
            $raw = mb_convert_encoding($raw, 'UTF-8', 'Windows-1252');
        }

        $lines = preg_split('/\r\n|\r|\n/', $raw);
        $lines = array_values(array_filter($lines, fn ($l) => trim((string) $l) !== ''));
        if (empty($lines)) {
            return response()->json(['message' => 'Archivo vacío.'], 422);
        }

        $delimiter = $this->detectDelimiter($lines[0]);
        $header = str_getcsv(array_shift($lines), $delimiter);
        $header = array_map(fn ($h) => $this->normalizeImportHeader($h), $header);

        $colIndex = function (array $candidates) use ($header) {
            foreach ($candidates as $c) {
                $c = $this->normalizeImportHeader($c);
                $idx = array_search($c, $header, true);
                if ($idx !== false) return $idx;
            }
            return null;
        };

        $importProfile = $this->detectImportProfile($header);
        $source = $importProfile === 'sunat_padron_persona'
            ? 'import_sunat_padron'
            : 'import_legacy';

        $idxDoc     = $colIndex(['dni/ruc', 'dni', 'ruc', 'documento']);
        $idxName    = $colIndex(['nombre', 'nombres', 'razon social', 'customer_name']);
        $idxPhone   = $colIndex(['celular', 'telefono', 'phone']);
        $idxAddress = $colIndex(['direccion', 'dirección', 'address']);
        $idxBirth   = $colIndex(['fecha nacimiento', 'birth_date']);
        $idxCredit  = $colIndex(['limite credito', 'límite credito', 'límite crédito', 'credit_limit']);

        $idxRuc      = $colIndex(['id_ruc', 'ruc']);
        $idxPersona  = $colIndex(['id_persona', 'persona']);
        $idxPaterno  = $colIndex(['paterno']);
        $idxMaterno  = $colIndex(['materno']);
        $idxUnap     = $colIndex(['unapellido']);
        $idxCodigo   = $colIndex(['codigo']);
        $idxFecReg   = $colIndex(['fec_registro']);
        $idxFecIni   = $colIndex(['fec_inicio']);
        $idxFecBaja  = $colIndex(['fec_baja']);
        $idxEstado   = $colIndex(['id_tipoestado']);

        if ($idxName === null && $idxPaterno === null && $idxMaterno === null && $idxRuc === null) {
            return response()->json(['message' => 'No se encontró una columna reconocible para el nombre o documento.'], 422);
        }

        $companyId = app()->has('tenant') ? (int) app('tenant')->id : null;
        $imported = 0;
        $skipped = 0;
        $errors = [];

        foreach ($lines as $i => $line) {
            $row = str_getcsv($line, $delimiter);
            $name = $this->buildImportedCustomerName(
                $row,
                $idxName,
                $idxPaterno,
                $idxMaterno,
                $idxUnap
            );
            if ($name === '') { $skipped++; continue; }

            $document = $this->extractImportedDocument($row, $idxDoc, $idxRuc);
            $phone    = $idxPhone !== null ? trim((string) ($row[$idxPhone] ?? '')) : '';
            $address  = $idxAddress !== null ? trim((string) ($row[$idxAddress] ?? '')) : '';
            $birth    = $idxBirth !== null ? trim((string) ($row[$idxBirth] ?? '')) : '';
            $credit   = $idxCredit !== null ? (float) preg_replace('/[^0-9.\-]/', '', (string) ($row[$idxCredit] ?? '0')) : 0;
            $status   = 'activo';

            if ($idxFecBaja !== null) {
                $fecBaja = trim((string) ($row[$idxFecBaja] ?? ''));
                if ($fecBaja !== '') {
                    $status = 'inactivo';
                }
            }

            if ($birth === '' || $birth === '0000-00-00') $birth = null;
            if ($address === '-' ) $address = '';

            try {
                $this->upsertCustomer([
                    'customer_name' => $name,
                    'customer_document' => $document ?: null,
                    'phone' => $phone ?: null,
                    'address' => $address ?: null,
                    'birth_date' => $birth,
                    'credit_limit' => $credit,
                    'source' => $source,
                    'import_profile' => $importProfile,
                    'status' => $status,
                    'notes' => $this->buildImportedNotes([
                        'import_profile' => $importProfile,
                        'id_persona' => $idxPersona !== null ? trim((string) ($row[$idxPersona] ?? '')) : '',
                        'codigo' => $idxCodigo !== null ? trim((string) ($row[$idxCodigo] ?? '')) : '',
                        'id_tipoestado' => $idxEstado !== null ? trim((string) ($row[$idxEstado] ?? '')) : '',
                        'fec_registro' => $idxFecReg !== null ? trim((string) ($row[$idxFecReg] ?? '')) : '',
                        'fec_inicio' => $idxFecIni !== null ? trim((string) ($row[$idxFecIni] ?? '')) : '',
                        'fec_baja' => $idxFecBaja !== null ? trim((string) ($row[$idxFecBaja] ?? '')) : '',
                    ]),
                    'company_id' => $companyId,
                ], [], false);
                $imported++;
            } catch (\Throwable $e) {
                $skipped++;
                if (count($errors) < 10) {
                    $errors[] = 'Fila ' . ($i + 2) . ': ' . $e->getMessage();
                }
            }
        }

        return response()->json([
            'imported' => $imported,
            'skipped' => $skipped,
            'total' => count($lines),
            'import_profile' => $importProfile,
            'errors' => $errors,
        ]);
    }

    public function upsertCustomer(array $data, array $extra = [], bool $returnRow = true)
    {
        if (! Schema::hasTable('customers')) {
            return null;
        }

        $payload = array_merge($this->payload($data), $extra);
        $match = $this->matchAttributes($payload);
        $existe = DB::table('customers')->where($match)->exists();

        if ($existe) {
            // UPDATE PARCIAL sobre un cliente que YA existe: el POS "re-crea"
            // clientes tras consultar RENIEC/SUNAT (no los veía por el límite
            // del listado) y pisar la fila completa borraba email, teléfono,
            // línea de crédito y contadores de venta. Solo se actualizan las
            // columnas cuyo dato realmente llegó con contenido; lo demás se
            // conserva tal cual está en la ficha.
            $enviado = array_merge($data, $extra);
            $llego = function (array $keys) use ($enviado) {
                foreach ($keys as $k) {
                    if (array_key_exists($k, $enviado) && $enviado[$k] !== null && $enviado[$k] !== '') return true;
                }
                return false;
            };
            $fuentes = [
                'customer_name' => ['first_name', 'last_name', 'customer_name', 'name'],
                'document_type' => ['document_type'],
                'customer_document' => ['customer_document', 'document'],
            ];
            $parcial = ['updated_at' => $payload['updated_at']];
            foreach ($payload as $col => $val) {
                if (in_array($col, ['company_id', 'updated_at'], true)) continue;
                if ($llego($fuentes[$col] ?? [$col])) $parcial[$col] = $val;
            }
            DB::table('customers')->where($match)->update($parcial);
        } else {
            // Código correlativo del cliente (CLI-0001) solo al CREAR: si ya
            // existe conserva el suyo, porque es el identificador bajo el que
            // están colgadas sus ventas y cobros.
            if (Schema::hasColumn('customers', 'code')) {
                $payload['code'] = $this->siguienteCodigo($payload['company_id'] ?? null);
            }
            DB::table('customers')->updateOrInsert($match, $payload);
        }

        if (! $returnRow) {
            return null;
        }

        return DB::table('customers')->where($match)->first();
    }

    /**
     * Siguiente código correlativo de cliente para la empresa. Se calcula desde
     * el mayor existente (no desde el conteo) para no repetir si alguna vez se
     * borró un cliente del medio.
     */
    private function siguienteCodigo($companyId): string
    {
        $max = DB::table('customers')
            ->when($companyId, fn ($q) => $q->where('company_id', $companyId))
            ->where('code', 'like', 'CLI-%')
            ->selectRaw("max(cast(nullif(regexp_replace(code, '\\D', '', 'g'), '') as integer)) as n")
            ->value('n');
        return 'CLI-' . str_pad((string) (((int) $max) + 1), 4, '0', STR_PAD_LEFT);
    }

    private function payload(array $data): array
    {
        $companyId = app()->has('tenant') ? (int) app('tenant')->id : null;

        // Support first_name + last_name → customer_name
        $firstName = trim((string) ($data['first_name'] ?? ''));
        $lastName  = trim((string) ($data['last_name'] ?? ''));
        if ($firstName !== '' || $lastName !== '') {
            $name = trim("$firstName $lastName");
        } else {
            $name = trim((string) ($data['customer_name'] ?? $data['name'] ?? ''));
        }

        $document = preg_replace('/\D+/', '', (string) ($data['customer_document'] ?? $data['document'] ?? ''));
        $status = trim((string) ($data['status'] ?? 'activo')) ?: 'activo';

        $payload = [
            'company_id'        => Schema::hasColumn('customers', 'company_id') ? $companyId : null,
            'document_type'     => $data['document_type'] ?? $this->inferDocumentType($document),
            'customer_document' => $document !== '' ? $document : null,
            'customer_name'     => $name !== '' ? $name : 'Cliente',
            'email'             => $data['email'] ?? null,
            'phone'             => $data['phone'] ?? null,
            'address'           => $data['address'] ?? null,
            'notes'             => $data['notes'] ?? null,
            'source'            => $data['source'] ?? 'pos',
            'status'            => $status,
            'sales_count'       => (int) ($data['sales_count'] ?? 0),
            'total_spent'       => (float) ($data['total_spent'] ?? 0),
            'last_sale_id'      => $data['last_sale_id'] ?? null,
            'last_sale_at'      => $data['last_sale_at'] ?? null,
            'updated_at'        => now(),
        ];

        // birth_date — only include if the column exists
        if (Schema::hasColumn('customers', 'birth_date')) {
            $payload['birth_date'] = $data['birth_date'] ?? null;
        }
        if (Schema::hasColumn('customers', 'credit_limit')) {
            $payload['credit_limit'] = (float) ($data['credit_limit'] ?? 0);
        }
        if (Schema::hasColumn('customers', 'import_profile') && array_key_exists('import_profile', $data)) {
            $payload['import_profile'] = trim((string) $data['import_profile']) ?: null;
        }
        if (Schema::hasColumn('customers', 'is_loyalty') && array_key_exists('is_loyalty', $data)) {
            $payload['is_loyalty'] = filter_var($data['is_loyalty'], FILTER_VALIDATE_BOOLEAN);
        }

        if (! empty($payload['last_sale_at']) && ! $payload['last_sale_at'] instanceof \Carbon\Carbon) {
            $payload['last_sale_at'] = $payload['last_sale_at'];
        }

        if (empty($payload['customer_document'])) {
            $payload['customer_document'] = null;
        }

        return $payload;
    }

    private function matchAttributes(array $payload): array
    {
        $match = [];
        if (! empty($payload['company_id'])) {
            $match['company_id'] = $payload['company_id'];
        }
        if (! empty($payload['customer_document'])) {
            $match['customer_document'] = $payload['customer_document'];
        } else {
            $match['customer_name'] = $payload['customer_name'];
        }
        return $match;
    }

    private function buildCustomersQuery(string $search, string $status, string $document, bool $hasCompany, ?int $companyId, Request $request)
    {
        $query = DB::table('customers as c')->select('c.*');
        if ($hasCompany && $companyId) {
            $query->where(function ($w) use ($companyId) {
                $w->where('c.company_id', $companyId)->orWhereNull('c.company_id');
            });
        }

        if ($status !== '') {
            $query->where('c.status', $status);
        }

        if ($request->boolean('loyalty') && Schema::hasColumn('customers', 'is_loyalty')) {
            $query->where('c.is_loyalty', true);
        }

        if ($document !== '') {
            $digits = preg_replace('/\D+/', '', $document);
            $query->where('c.customer_document', 'like', '%' . $digits . '%');
        }

        if ($search !== '') {
            $term = '%' . mb_strtolower($search) . '%';
            $digits = preg_replace('/\D+/', '', $search);
            $query->where(function ($w) use ($term, $search, $digits) {
                $w->whereRaw('lower(coalesce(c.customer_name,\'\')) like ?', [$term])
                  ->orWhereRaw('lower(coalesce(c.customer_document,\'\')) like ?', [$term])
                  ->orWhereRaw('lower(coalesce(c.email,\'\')) like ?', [$term])
                  ->orWhereRaw('lower(coalesce(c.phone,\'\')) like ?', [$term]);
                // Código de cliente (CLI-0004): por texto y por su número
                // ("4" o "0004" encuentran CLI-0004).
                if (Schema::hasColumn('customers', 'code')) {
                    $w->orWhereRaw('lower(coalesce(c.code,\'\')) like ?', [$term]);
                    if ($digits !== '') {
                        $w->orWhereRaw("c.code = 'CLI-' || lpad(?, 4, '0')", [$digits]);
                    }
                }
                if (ctype_digit($search)) {
                    $w->orWhere('c.id', (int) $search);
                }
                if ($digits !== '') {
                    $w->orWhereRaw('c.customer_document like ?', ['%' . $digits . '%']);
                }
            });
        }

        return $query;
    }

    private function detectDelimiter(string $headerLine): string
    {
        $candidates = [
            "\t" => substr_count($headerLine, "\t"),
            ';'  => substr_count($headerLine, ';'),
            ','  => substr_count($headerLine, ','),
        ];

        arsort($candidates);
        $delimiter = array_key_first($candidates);

        return $candidates[$delimiter] > 0 ? $delimiter : ',';
    }

    private function normalizeImportHeader($value): string
    {
        $value = trim((string) $value);
        $value = preg_replace('/^\xEF\xBB\xBF/', '', $value) ?? $value;
        $value = mb_strtolower($value);
        $value = iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', $value) ?: $value;
        $value = preg_replace('/[^a-z0-9]+/', '_', $value) ?: '';
        return trim($value, '_');
    }

    private function detectImportProfile(array $header): string
    {
        $headerSet = array_flip($header);
        if (isset($headerSet['id_ruc']) || isset($headerSet['id_persona']) || isset($headerSet['paterno']) || isset($headerSet['materno'])) {
            return 'sunat_padron_persona';
        }
        return 'legacy_template';
    }

    private function buildImportedCustomerName(array $row, ?int $idxName, ?int $idxPaterno, ?int $idxMaterno, ?int $idxUnap): string
    {
        $parts = [];

        if ($idxName !== null) {
            $name = trim((string) ($row[$idxName] ?? ''));
            if ($name !== '') {
                $parts[] = $name;
            }
        }

        if ($idxPaterno !== null) {
            $paterno = trim((string) ($row[$idxPaterno] ?? ''));
            if ($paterno !== '') {
                $parts[] = $paterno;
            }
        }

        if ($idxMaterno !== null) {
            $materno = trim((string) ($row[$idxMaterno] ?? ''));
            if ($materno !== '') {
                $parts[] = $materno;
            }
        }

        if (empty($parts) && $idxUnap !== null) {
            $unap = trim((string) ($row[$idxUnap] ?? ''));
            if ($unap !== '') {
                $parts[] = $unap;
            }
        }

        $name = preg_replace('/\s+/', ' ', trim(implode(' ', $parts))) ?: '';
        return $name;
    }

    private function extractImportedDocument(array $row, ?int $idxDoc, ?int $idxRuc): ?string
    {
        $value = '';

        if ($idxDoc !== null) {
            $value = (string) ($row[$idxDoc] ?? '');
        } elseif ($idxRuc !== null) {
            $value = (string) ($row[$idxRuc] ?? '');
        }

        $value = preg_replace('/\D+/', '', $value) ?: '';
        return $value !== '' ? $value : null;
    }

    private function buildImportedNotes(array $meta): ?string
    {
        $meta = array_filter($meta, static fn ($value) => trim((string) $value) !== '');
        if (empty($meta)) {
            return null;
        }

        $pairs = [];
        foreach ($meta as $key => $value) {
            $pairs[] = strtoupper(str_replace('_', ' ', (string) $key)) . ': ' . $value;
        }

        return implode(' | ', $pairs);
    }

    private function inferDocumentType(?string $document): ?string
    {
        $digits = preg_replace('/\D+/', '', (string) $document);
        if (strlen($digits) === 11) {
            return 'ruc';
        }
        if (strlen($digits) >= 8) {
            return 'dni';
        }
        if ($digits !== '') {
            return 'doc';
        }
        return null;
    }
}
