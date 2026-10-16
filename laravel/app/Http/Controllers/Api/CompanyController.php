<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Carbon\Carbon;
use App\Services\SunatGreenletService;
use App\Support\MarcaEmpresa;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

/**
 * CompanyController — FIX 2026-06-30
 *
 * Antes de este controller, la configuración de empresa (incluida toda la
 * configuración SUNAT) que el usuario editaba en Settings → Empresa vivía
 * SOLO en localStorage del navegador (usePersistentState en App.jsx). El
 * backend nunca la recibía, así que cada compañía nueva, cada cambio de
 * RUC/razón social/series SUNAT, etc. se perdía al cambiar de navegador o
 * de dispositivo, y la facturación electrónica seguía usando datos
 * hardcodeados o de la fila global legacy.
 *
 * Este controller es la capa de traducción entre:
 *   - El shape camelCase que usa el frontend (COMPANY_TEMPLATE en
 *     shared.jsx): razonSocial, sunatSolUser, serieBoleta, etc.
 *   - El shape snake_case de la tabla `companies` en BD.
 *
 * Los campos fiscales/SUNAT principales tienen columna física dedicada
 * (ya existían en la migración de companies). Los campos que no tienen
 * columna propia (series adicionales, config de ticketera, config de
 * stock, etc.) se guardan dentro de `companies.config_json`.
 *
 * Los secretos (sol_password, certificate_password) se cifran con
 * Crypt::encryptString antes de persistirse y nunca se devuelven en texto
 * plano en las respuestas GET (solo se informa si están configurados).
 */
class CompanyController extends Controller
{
    private const VOID_STATUSES = ['cancelado', 'cancelada', 'anulado', 'anulada', 'void', 'cancelled'];
    private const MONTH_NAMES_ES = [
        1 => 'enero', 2 => 'febrero', 3 => 'marzo', 4 => 'abril', 5 => 'mayo', 6 => 'junio',
        7 => 'julio', 8 => 'agosto', 9 => 'septiembre', 10 => 'octubre', 11 => 'noviembre', 12 => 'diciembre',
    ];

    /**
     * Mapeo explícito: clave del frontend (camelCase) → columna física en
     * `companies`. Todo lo que NO esté en este mapa se guarda/lee de
     * config_json.
     */
    private const FIELD_MAP = [
        'nombreComercial' => 'nombre_comercial',
        'razonSocial' => 'razon_social',
        'ruc' => 'ruc',
        'direccion' => 'direccion',
        'distrito' => 'distrito',
        'provincia' => 'provincia',
        'departamento' => 'departamento',
        'ubigeo' => 'ubigeo',
        'telefono' => 'telefono',
        'email' => 'email',
        'web' => 'web',
        'qfResponsable' => 'qf_responsable',
        'cmpQf' => 'cmp_qf',
        'nroAutorizacion' => 'nro_autorizacion',
        'serieBoleta' => 'serie_boleta',
        'serieFactura' => 'serie_factura',
        'serieNotaVenta' => 'serie_nota_venta',
        'serieNC' => 'serie_nc',
        'serieND' => 'serie_nd',
        'serieGuiaRemision' => 'serie_guia_remision',
        'logoData' => 'logo_data',
        'accentColor' => 'accent_color',
        'businessType' => 'business_type',
        'loginBgImage' => 'login_bg_image',
        'loginStyle' => 'login_style',
        'loginAnimation' => 'login_animation',
        'activa' => 'is_active',
        'mascot' => 'mascot',
        'sunatEnvironment' => 'sunat_mode',
        'sunatSolUser' => 'sunat_sol_user',
    ];

    /** Claves sensibles que se cifran antes de persistir. */
    private const SECRET_FIELDS = [
        'sunatSolPassword' => 'sunat_sol_password_enc',
        'sunatCertificatePassword' => 'sunat_cert_password_enc',
    ];

    private SunatGreenletService $sunat;

    public function __construct(SunatGreenletService $sunat)
    {
        $this->sunat = $sunat;
    }

    /**
     * FIX 2026-07-16: id de la company del tenant actual (resuelto por
     * TenantMiddleware). show/update/destroy/uploadCertificate comparan
     * el {id} de la ruta contra este valor antes de tocar la BD, para que
     * un admin de una compañía no pueda leer/editar/borrar otra cambiando
     * el id en la URL.
     */
    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    /**
     * Lista únicamente la compañía del tenant actual. Antes devolvía todas
     * las compañías de la tabla sin filtro alguno (fuga de datos entre
     * boticas); el selector del frontend solo necesita la propia.
     */
    public function index(Request $request)
    {
        return response()->json($this->listaDelTenant(MarcaEmpresa::conLogo($request)));
    }

    /**
     * Cuerpo de GET /companies. Público para que GET /bootstrap lo reutilice.
     * Sin `$conLogo` cada empresa lleva `logoUrl`/`loginBgUrl` y no el base64.
     */
    public function listaDelTenant(bool $conLogo = false): array
    {
        if (!Schema::hasTable('companies')) {
            return [];
        }

        $tenantId = $this->tenantId();
        $query = DB::table('companies')->orderBy('id');
        $query = $tenantId !== null ? $query->where('id', $tenantId) : $query->whereRaw('1 = 0');

        return $query->get()->map(fn ($r) => $this->toFrontendShape($r, $conLogo))->values()->all();
    }

    public function show(Request $request, int $id)
    {
        $tenantId = $this->tenantId();
        if ($tenantId === null || $id !== $tenantId) {
            return response()->json(['message' => 'No autorizado.'], 403);
        }

        $row = Schema::hasTable('companies') ? DB::table('companies')->where('id', $id)->first() : null;
        if (!$row) {
            return response()->json(['message' => 'Compañía no encontrada.'], 404);
        }

        return response()->json($this->toFrontendShape($row, MarcaEmpresa::conLogo($request)));
    }

    /**
     * Compañía actual según el tenant resuelto por TenantMiddleware.
     * Útil para que el frontend sepa cuál es "la suya" sin tener que
     * adivinar por id guardado en localStorage (que puede quedar
     * desincronizado entre dispositivos).
     */
    public function current(Request $request)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;

        if ($tenant && isset($tenant->id)) {
            $row = DB::table('companies')->where('id', $tenant->id)->first();
            if ($row) {
                return response()->json($this->toFrontendShape($row, MarcaEmpresa::conLogo($request)));
            }
        }

        $first = Schema::hasTable('companies') ? DB::table('companies')->orderBy('id')->first() : null;
        if (!$first) {
            return response()->json(['message' => 'No hay compañías registradas.'], 404);
        }

        return response()->json($this->toFrontendShape($first, MarcaEmpresa::conLogo($request)));
    }

    /**
     * PUT /companies/current/goals  { salesGoalMonth?, salesGoalYear? }
     * Metas de venta de la botica ACTUAL. Viven en config_json, así que no hace
     * falta ninguna columna nueva.
     *
     * Endpoint deliberadamente acotado: solo escribe esas dos claves y solo en
     * la empresa del tenant. `update()` es de SuperAdmin y permite tocar todo;
     * el admin de una botica necesita poder fijar su meta sin ese poder.
     */
    public function saveGoals(Request $request)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (! $tenant || empty($tenant->id)) {
            return response()->json(['message' => 'Sin empresa activa.'], 422);
        }
        $row = DB::table('companies')->where('id', $tenant->id)->first();
        if (! $row) return response()->json(['message' => 'Empresa no encontrada.'], 404);

        $cfg = [];
        if (! empty($row->config_json)) {
            $decoded = is_string($row->config_json) ? json_decode($row->config_json, true) : $row->config_json;
            if (is_array($decoded)) $cfg = $decoded;
        }
        // Meta mensual HISTÓRICA: el usuario elige un mes ("YYYY-MM") y su monto;
        // se acumula en un mapa dentro de config_json, así queda el histórico de
        // metas por mes sin tablas nuevas. amount 0/vacío = borrar esa meta.
        if ($request->filled('month')) {
            $month = preg_replace('/[^0-9\-]/', '', (string) $request->input('month'));
            if (preg_match('/^\d{4}-\d{2}$/', $month)) {
                $amount = round((float) $request->input('amount', 0), 2);
                $hist = (isset($cfg['salesGoalsHistory']) && is_array($cfg['salesGoalsHistory'])) ? $cfg['salesGoalsHistory'] : [];
                if ($amount > 0) $hist[$month] = $amount; else unset($hist[$month]);
                ksort($hist);
                $cfg['salesGoalsHistory'] = $hist;
                // Compat: si el mes editado es el mes en curso, refleja la meta viva.
                if ($month === now()->format('Y-m')) {
                    $cfg['salesGoalMonth'] = $amount > 0 ? $amount : null;
                }
            }
        }

        foreach (['salesGoalMonth', 'salesGoalYear'] as $k) {
            if (! $request->has($k)) continue;
            $v = (float) $request->input($k);
            $cfg[$k] = $v > 0 ? round($v, 2) : null;   // 0 o vacío = quitar la meta
        }

        DB::table('companies')->where('id', $tenant->id)->update([
            'config_json' => json_encode($cfg, JSON_UNESCAPED_UNICODE),
            'updated_at'  => now(),
        ]);

        return response()->json([
            'salesGoalMonth' => $cfg['salesGoalMonth'] ?? null,
            'salesGoalYear'  => $cfg['salesGoalYear'] ?? null,
            'salesGoalsHistory' => $cfg['salesGoalsHistory'] ?? (object) [],
        ]);
    }

    private function companyConfigArray(int $companyId): array
    {
        $row = DB::table('companies')->where('id', $companyId)->value('config_json');
        if (empty($row)) {
            return [];
        }
        $decoded = is_string($row) ? json_decode($row, true) : $row;
        return is_array($decoded) ? $decoded : [];
    }

    private function saveCompanyConfigArray(int $companyId, array $config): void
    {
        DB::table('companies')->where('id', $companyId)->update([
            'config_json' => json_encode($config, JSON_UNESCAPED_UNICODE),
            'updated_at' => now(),
        ]);
    }

    private function normalizeMonth(?string $month = null): string
    {
        $month = preg_replace('/[^0-9\-]/', '', (string) ($month ?: Carbon::now()->format('Y-m')));
        return preg_match('/^\d{4}-\d{2}$/', $month) ? $month : Carbon::now()->format('Y-m');
    }

    private function salesGoalConfig(array $config, string $month): array
    {
        $months = isset($config['salesGoalsByMonth']) && is_array($config['salesGoalsByMonth']) ? $config['salesGoalsByMonth'] : [];
        $legacy = $months[$month] ?? [];

        if (! is_array($legacy)) {
            $legacy = [];
        }

        $branchGoal = $legacy['branchGoal'] ?? null;
        $userGoals = $legacy['userGoals'] ?? [];

        if ($month === Carbon::now()->format('Y-m') && ($branchGoal === null || $branchGoal === '')) {
            $branchGoal = $config['salesGoalMonth'] ?? null;
        }

        if (! is_array($userGoals)) {
            $userGoals = [];
        }

        return [
            'branchGoal' => $branchGoal !== null && $branchGoal !== '' ? round((float) $branchGoal, 2) : null,
            'userGoals' => $userGoals,
        ];
    }

    public function salesGoalsBoard(Request $request)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (! $tenant || empty($tenant->id)) {
            return response()->json(['message' => 'Sin empresa activa.'], 422);
        }

        $companyId = (int) $tenant->id;
        $month = $this->normalizeMonth($request->query('month'));
        [$year, $monthNum] = array_map('intval', explode('-', $month));
        $from = Carbon::create($year, $monthNum, 1)->startOfDay();
        $to = (clone $from)->endOfMonth();

        $company = DB::table('companies')->where('id', $companyId)->first();
        if (! $company) {
            return response()->json(['message' => 'Empresa no encontrada.'], 404);
        }

        $config = $this->companyConfigArray($companyId);
        $goalConfig = $this->salesGoalConfig($config, $month);
        $branchName = $company->nombre_comercial ?: $company->razon_social ?: $company->slug ?: 'Sucursal';

        $branchSales = 0.0;
        $branchTickets = 0;
        if (Schema::hasTable('sales')) {
            $salesQuery = DB::table('sales as s')->whereBetween('s.created_at', [$from, $to]);
            if (Schema::hasColumn('sales', 'company_id')) {
                $salesQuery->where('s.company_id', $companyId);
            }
            if (Schema::hasColumn('sales', 'status')) {
                $salesQuery->whereRaw("lower(coalesce(s.status,'')) NOT IN ('" . implode("','", self::VOID_STATUSES) . "')");
            }
            if (Schema::hasColumn('sales', 'total')) {
                $branchSales = round((float) $salesQuery->sum('s.total'), 2);
            }
            $branchTickets = (int) $salesQuery->count();
        }

        $users = [];
        if (Schema::hasTable('users') && Schema::hasColumn('sales', 'user_id')) {
            $usersQuery = DB::table('users as u')
                ->leftJoin('sales as s', function ($join) use ($companyId, $from, $to) {
                    $join->on('s.user_id', '=', 'u.id')
                        ->whereBetween('s.created_at', [$from, $to]);
                    if (Schema::hasColumn('sales', 'company_id')) {
                        $join->where('s.company_id', '=', $companyId);
                    }
                    if (Schema::hasColumn('sales', 'status')) {
                        $join->whereRaw("lower(coalesce(s.status,'')) NOT IN ('" . implode("','", self::VOID_STATUSES) . "')");
                    }
                })
                ->selectRaw("u.id, COALESCE(u.name,'Sin nombre') as name, COALESCE(u.role,'vendedor') as role, COALESCE(SUM(COALESCE(s.total,0)),0) as sales, COUNT(s.id) as tickets");

            if (Schema::hasColumn('users', 'company_id')) {
                $usersQuery->where('u.company_id', $companyId);
            }
            if (Schema::hasColumn('users', 'is_active')) {
                $usersQuery->where(function ($q) {
                    $q->whereNull('u.is_active')->orWhere('u.is_active', true);
                });
            }

            $rows = $usersQuery->groupBy('u.id', 'u.name', 'u.role')->orderByDesc('sales')->orderBy('u.name')->get();

            foreach ($rows as $row) {
                $goal = (float) ($goalConfig['userGoals'][(string) $row->id] ?? 0);
                $sales = round((float) $row->sales, 2);
                $users[] = [
                    'id' => (int) $row->id,
                    'name' => $row->name,
                    'role' => $row->role,
                    'branch' => $branchName,
                    'sales' => $sales,
                    'tickets' => (int) $row->tickets,
                    'goal' => $goal > 0 ? round($goal, 2) : null,
                    'pct' => $goal > 0 ? (int) round(($sales / $goal) * 100) : null,
                    'status' => $goal > 0 ? ($sales >= $goal ? 'cumplida' : 'en_proceso') : 'sin_meta',
                ];
            }
        }

        return response()->json([
            'month' => $month,
            'month_label' => (self::MONTH_NAMES_ES[$monthNum] ?? Carbon::create($year, $monthNum, 1)->format('F')) . ' ' . $year,
            'branch' => [
                'name' => $branchName,
                'goal' => $goalConfig['branchGoal'],
                'sales' => $branchSales,
                'tickets' => $branchTickets,
                'pct' => ! empty($goalConfig['branchGoal']) ? (int) round(($branchSales / (float) $goalConfig['branchGoal']) * 100) : null,
                'status' => ! empty($goalConfig['branchGoal']) ? ($branchSales >= (float) $goalConfig['branchGoal'] ? 'cumplida' : 'en_proceso') : 'sin_meta',
            ],
            'users' => $users,
        ]);
    }

    public function saveSalesGoals(Request $request)
    {
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if (! $tenant || empty($tenant->id)) {
            return response()->json(['message' => 'Sin empresa activa.'], 422);
        }

        $companyId = (int) $tenant->id;
        $month = $this->normalizeMonth($request->input('month'));
        $config = $this->companyConfigArray($companyId);
        if (! isset($config['salesGoalsByMonth']) || ! is_array($config['salesGoalsByMonth'])) {
            $config['salesGoalsByMonth'] = [];
        }
        if (! isset($config['salesGoalsByMonth'][$month]) || ! is_array($config['salesGoalsByMonth'][$month])) {
            $config['salesGoalsByMonth'][$month] = [];
        }

        $entry = $config['salesGoalsByMonth'][$month];
        $branchGoal = $request->has('branch_goal') ? round((float) $request->input('branch_goal', 0), 2) : (float) ($entry['branchGoal'] ?? 0);
        $branchGoal = $branchGoal > 0 ? $branchGoal : null;

        if ($branchGoal !== null) {
            $entry['branchGoal'] = $branchGoal;
        } else {
            unset($entry['branchGoal']);
        }

        if (! isset($entry['userGoals']) || ! is_array($entry['userGoals'])) {
            $entry['userGoals'] = [];
        }

        if ($request->filled('user_id')) {
            $userId = (int) $request->input('user_id');
            $amount = round((float) $request->input('amount', 0), 2);
            if ($userId > 0) {
                if ($amount > 0) {
                    $entry['userGoals'][(string) $userId] = $amount;
                } else {
                    unset($entry['userGoals'][(string) $userId]);
                }
            }
        }

        if ($request->has('user_goals') && is_array($request->input('user_goals'))) {
            $entry['userGoals'] = [];
            foreach ($request->input('user_goals') as $userId => $amount) {
                $amount = round((float) $amount, 2);
                if ($amount > 0) {
                    $entry['userGoals'][(string) $userId] = $amount;
                }
            }
        }

        $config['salesGoalsByMonth'][$month] = $entry;
        if ($month === Carbon::now()->format('Y-m')) {
            $config['salesGoalMonth'] = $branchGoal;
        }

        $this->saveCompanyConfigArray($companyId, $config);

        return $this->salesGoalsBoard($request);
    }

    public function store(Request $request)
    {
        if (!Schema::hasTable('companies')) {
            return response()->json(['message' => 'Tabla companies no existe. Ejecuta migraciones.'], 422);
        }

        $data = $request->all();

        $ruc = preg_replace('/\D+/', '', (string) ($data['ruc'] ?? ''));
        if (strlen($ruc) !== 11) {
            return response()->json(['message' => 'El RUC debe tener 11 dígitos.'], 422);
        }
        if (empty($data['razonSocial'])) {
            return response()->json(['message' => 'La razón social es obligatoria.'], 422);
        }

        $exists = DB::table('companies')->where('ruc', $ruc)->exists();
        if ($exists) {
            return response()->json(['message' => "Ya existe una compañía con RUC {$ruc}."], 409);
        }

        $payload = $this->toDbShape($data, isCreate: true);
        $payload['ruc'] = $ruc;
        $payload['slug'] = $payload['slug'] ?? $this->slugFromName($data['nombreComercial'] ?? $data['razonSocial'] ?? $ruc);
        $payload['created_at'] = now();
        $payload['updated_at'] = now();

        $id = DB::table('companies')->insertGetId($payload);

        $row = DB::table('companies')->where('id', $id)->first();

        return response()->json($this->toFrontendShape($row, MarcaEmpresa::conLogo($request)), 201);
    }

    public function update(Request $request, int $id)
    {
        $tenantId = $this->tenantId();
        if ($tenantId === null || $id !== $tenantId) {
            return response()->json(['message' => 'No autorizado.'], 403);
        }

        if (!Schema::hasTable('companies')) {
            return response()->json(['message' => 'Tabla companies no existe.'], 422);
        }

        $existing = DB::table('companies')->where('id', $id)->first();
        if (!$existing) {
            return response()->json(['message' => 'Compañía no encontrada.'], 404);
        }

        $data = $this->imagenesParaActualizar($request->all(), MarcaEmpresa::conLogo($request));

        if (isset($data['ruc'])) {
            $ruc = preg_replace('/\D+/', '', (string) $data['ruc']);
            if (strlen($ruc) !== 11) {
                return response()->json(['message' => 'El RUC debe tener 11 dígitos.'], 422);
            }
            $duplicate = DB::table('companies')->where('ruc', $ruc)->where('id', '!=', $id)->exists();
            if ($duplicate) {
                return response()->json(['message' => "Ya existe otra compañía con RUC {$ruc}."], 409);
            }
            $data['ruc'] = $ruc;
        }

        $payload = $this->toDbShape($data, isCreate: false, existing: $existing);
        $payload['updated_at'] = now();

        DB::table('companies')->where('id', $id)->update($payload);

        // Mantener sunat_settings sincronizado para que SunatGreenletService
        // (que también puede leer de ahí como respaldo) no quede desfasado.
        $this->sunat->saveConfig(array_merge($data, ['company_id' => $id]));
        $this->syncDocumentSeriesFromCompany($id, $data);

        $row = DB::table('companies')->where('id', $id)->first();

        return response()->json($this->toFrontendShape($row, MarcaEmpresa::conLogo($request)));
    }

    /**
     * Logo y fondo en un PUT, ahora que GET /companies ya no los devuelve
     * (plan 2.4/O9).
     *
     * El frontend arma el PUT con `{...COMPANY_TEMPLATE, ...empresa}` y la
     * plantilla trae `logoData: ''`: una empresa leída SIN base64 mandaría ''
     * y, tras ConvertEmptyStringsToNull, null — y el logo se BORRARÍA al guardar
     * cualquier otro campo. Por eso un valor vacío ya no borra:
     *
     *   · vacío ('' / null) → no se toca la columna;
     *   · `quitarLogo: true` / `quitarFondoLogin: true` → se borra a propósito;
     *   · con `?with_logo=1` el cliente tiene la imagen real, así que un vacío
     *     SÍ es «quitar», como antes;
     *   · una ruta propia (`/public/company/logo?v=…`) es eco de `logoUrl`: se ignora.
     */
    private function imagenesParaActualizar(array $data, bool $conLogo): array
    {
        $pares = ['logoData' => 'quitarLogo', 'loginBgImage' => 'quitarFondoLogin'];
        foreach ($pares as $campo => $quitar) {
            $pideQuitar = filter_var($data[$quitar] ?? false, FILTER_VALIDATE_BOOLEAN);
            unset($data[$quitar]);
            if ($pideQuitar) {
                $data[$campo] = null;
                continue;
            }
            if (! array_key_exists($campo, $data)) {
                continue;
            }
            $v = is_string($data[$campo]) ? trim($data[$campo]) : $data[$campo];
            if ($v === null || $v === '') {
                if (! $conLogo) {
                    unset($data[$campo]);
                }
                continue;
            }
            if (is_string($v) && str_starts_with($v, '/public/company/')) {
                unset($data[$campo]);
            }
        }

        return $data;
    }

    public function destroy(Request $request, int $id)
    {
        $tenantId = $this->tenantId();
        if ($tenantId === null || $id !== $tenantId) {
            return response()->json(['message' => 'No autorizado.'], 403);
        }

        if (!Schema::hasTable('companies')) {
            return response()->json(['message' => 'Tabla companies no existe.'], 422);
        }

        $total = DB::table('companies')->count();
        if ($total <= 1) {
            return response()->json(['message' => 'No puedes eliminar la única compañía registrada.'], 422);
        }

        DB::table('companies')->where('id', $id)->update(['is_active' => false, 'updated_at' => now()]);

        return response()->json(['ok' => true, 'message' => 'Compañía desactivada.']);
    }

    /**
     * Sube el certificado digital (.pfx/.p12) de la compañía indicada a
     * MinIO (disco `s3` de Laravel), bajo una clave de objeto dedicada por
     * compañía: sunat-certs/{company_id}/certificado.{ext}.
     *
     * FIX 2026-06-30: antes esto se guardaba en disco local del contenedor
     * (`storage/app/sunat/certs/{id}/...`), lo que se perdía si el
     * contenedor se recreaba sin volumen persistente para esa ruta exacta,
     * y antes de eso ni siquiera existía este endpoint (el frontend solo
     * guardaba el nombre del archivo en localStorage). MinIO ya está
     * definido en docker-compose.yml con volumen persistente propio
     * (`pjg_minio_data`), por lo que es el lugar correcto para certificados
     * y otros archivos sensibles que deben sobrevivir a redeploys.
     */
    public function uploadCertificate(Request $request, int $id)
    {
        $tenantId = $this->tenantId();
        if ($tenantId === null || $id !== $tenantId) {
            return response()->json(['message' => 'No autorizado.'], 403);
        }

        $request->validate([
            // Solo el certificado de firma, nada más (auditoría · M-05).
            'certificate' => 'required|file|max:5120|mimetypes:application/x-pkcs12,application/octet-stream',
        ]);

        $company = DB::table('companies')->where('id', $id)->first();
        if (!$company) {
            return response()->json(['message' => 'Compañía no encontrada.'], 404);
        }

        $file = $request->file('certificate');
        $ext = strtolower($file->getClientOriginalExtension());
        if (!in_array($ext, ['pfx', 'p12', 'pem'], true)) {
            return response()->json(['message' => 'Solo se aceptan archivos .pfx, .p12 o .pem.'], 422);
        }

        $key = "sunat-certs/{$id}/certificado.{$ext}";

        // FIX 2026-06-30 (hotfix NoSuchBucket): el bucket de MinIO puede no
        // existir todavía si el contenedor minio-init nunca corrió (orden de
        // arranque, volumen recreado, etc.). Lo aseguramos aquí mismo antes
        // de intentar subir, en vez de depender ciegamente de minio-init.
        if (!\App\Services\MinioBucketHelper::ensureBucket('s3')) {
            return response()->json([
                'message' => 'No se pudo conectar con MinIO ni crear el bucket de certificados automáticamente. Verifica que el contenedor minio esté corriendo y las credenciales AWS_*/MINIO_* sean correctas.',
            ], 502);
        }

        try {
            // Si la compañía ya tenía un certificado con la otra extensión
            // soportada, lo eliminamos para no dejar dos certificados activos
            // y ambiguos para la misma compañía.
            foreach (['pfx', 'p12', 'pem'] as $otherExt) {
                if ($otherExt === $ext) continue;
                $otherKey = "sunat-certs/{$id}/certificado.{$otherExt}";
                if (Storage::disk('s3')->exists($otherKey)) {
                    Storage::disk('s3')->delete($otherKey);
                }
            }

            $stream = fopen($file->getRealPath(), 'r');
            $put = Storage::disk('s3')->put($key, $stream, ['visibility' => 'private']);
            if (is_resource($stream)) {
                fclose($stream);
            }
        } catch (\Throwable $e) {
            return response()->json([
                'message' => 'No se pudo conectar con el almacenamiento de certificados (MinIO). Verifica que el servicio esté disponible y las credenciales AWS_*/MINIO_* sean correctas: ' . $e->getMessage(),
            ], 502);
        }

        if (!$put) {
            return response()->json(['message' => 'No se pudo subir el certificado a MinIO. Verifica la conexión con el almacenamiento.'], 502);
        }

        DB::table('companies')->where('id', $id)->update([
            'sunat_cert_path' => $key,
            'updated_at' => now(),
        ]);

        return response()->json([
            'ok' => true,
            'message' => 'Certificado cargado correctamente en MinIO.',
            'certificate_path' => $key,
        ]);
    }

    /**
     * Reejecuta migraciones idempotentes desde el panel.
     * No inserta datos demo ni empresas automáticas.
     */
    public function reseed(Request $request)
    {
        if (($request->user()->role ?? '') !== 'admin') {
            return response()->json(['message' => 'No autorizado.'], 403);
        }

        $steps = [];
        try {
            Artisan::call('migrate', ['--force' => true, '--no-interaction' => true]);
            $steps[] = trim((string) Artisan::output());
        } catch (\Throwable $e) {
            $steps[] = 'migrate: ' . $e->getMessage();
        }

        return response()->json([
            'ok' => true,
            'message' => 'Migraciones ejecutadas.',
            'steps' => array_values(array_filter($steps)),
        ]);
    }

    /**
     * Convierte una fila de `companies` (snake_case + config_json) al
     * shape camelCase que espera el frontend. Los secretos cifrados NO se
     * devuelven en texto plano: solo se informa si están configurados
     * (certStatus / sunatSolPassword vacío con un flag aparte).
     */
    private function toFrontendShape($row, bool $conLogo = false): array
    {
        $row = (array) $row;
        $configJson = [];
        if (!empty($row['config_json'])) {
            $decoded = is_string($row['config_json']) ? json_decode($row['config_json'], true) : $row['config_json'];
            if (is_array($decoded)) $configJson = $decoded;
        }

        $hasSolPassword = !empty($row['sunat_sol_password_enc']);
        $hasCertPassword = !empty($row['sunat_cert_password_enc']);
        // Envuelto en try/catch: si MinIO no responde momentáneamente, el
        // listado de compañías no debe romperse completo por esto; solo se
        // reporta "no_configurado" hasta que se pueda verificar de nuevo.
        $hasCertPath = false;
        if (!empty($row['sunat_cert_path'])) {
            try {
                $hasCertPath = Storage::disk('s3')->exists((string) $row['sunat_cert_path']);
            } catch (\Throwable $e) {
                $hasCertPath = false;
            }
        }

        $out = [
            'id' => $row['id'] ?? null,
            'slug' => $row['slug'] ?? null,
            'domainAlias' => $row['domain_alias'] ?? null,
            'domain_alias' => $row['domain_alias'] ?? null,
            'nombreComercial' => $row['nombre_comercial'] ?? '',
            'razonSocial' => $row['razon_social'] ?? '',
            'ruc' => $row['ruc'] ?? '',
            'direccion' => $row['direccion'] ?? '',
            'distrito' => $row['distrito'] ?? '',
            'provincia' => $row['provincia'] ?? '',
            'departamento' => $row['departamento'] ?? 'Lima',
            'ubigeo' => $row['ubigeo'] ?? '',
            'telefono' => $row['telefono'] ?? '',
            'email' => $row['email'] ?? '',
            'web' => $row['web'] ?? '',
            'qfResponsable' => $row['qf_responsable'] ?? '',
            'cmpQf' => $row['cmp_qf'] ?? '',
            'nroAutorizacion' => $row['nro_autorizacion'] ?? '',
            'serieBoleta' => $row['serie_boleta'] ?? 'B001',
            'serieFactura' => $row['serie_factura'] ?? 'F001',
            'serieNotaVenta' => $row['serie_nota_venta'] ?? 'NV01',
            'serieNC' => $row['serie_nc'] ?? 'BC01',
            'serieND' => $row['serie_nd'] ?? 'BD01',
            'serieGuiaRemision' => $row['serie_guia_remision'] ?? 'T001',
            'correlativoBoleta' => (int) ($configJson['correlativoBoleta'] ?? 1),
            'correlativoFactura' => (int) ($configJson['correlativoFactura'] ?? 1),
            'correlativoNotaVenta' => (int) ($configJson['correlativoNotaVenta'] ?? 1),
            'correlativoNC' => (int) ($configJson['correlativoNC'] ?? 1),
            'correlativoND' => (int) ($configJson['correlativoND'] ?? 1),
            'correlativoGuiaRemision' => (int) ($configJson['correlativoGuiaRemision'] ?? 1),
            'logoData' => $row['logo_data'] ?? '',
            'accentColor' => $row['accent_color'] ?? '#1e3a5f',
            'loginBgImage' => $row['login_bg_image'] ?? '',
            'loginStyle' => $row['login_style'] ?? 'left',
            'loginAnimation' => $row['login_animation'] ?? 'particles',
            // Giro de negocio del login (preset): vive en config_json.
            'loginGiro' => $configJson['loginGiro'] ?? null,
            // Perfil de menú (lista blanca del sidebar): vive en config_json.
            'menuPerfil' => $configJson['menuPerfil'] ?? null,
            'mascot' => $row['mascot'] ?? 'saludsito',
            'businessType' => $row['business_type'] ?? 'farmacia',
            'activa' => (bool) ($row['is_active'] ?? true),
            'creadaEn' => $row['created_at'] ?? '',
            'sunatEnvironment' => $row['sunat_mode'] ?? 'beta',
            'sunatSoapType' => $row['sunat_send_strategy'] ?? 'greenter',
            'sunatSendStrategy' => $row['sunat_send_strategy'] ?? 'greenter',
            'sunatSolUser' => $row['sunat_sol_user'] ?? '',
            // Los passwords/certificado NUNCA se devuelven en texto plano.
            // El frontend solo necesita saber si ya están configurados
            // para decidir si mostrar el campo vacío o un placeholder.
            'sunatSolPassword' => '',
            'sunatSolPasswordConfigured' => $hasSolPassword,
            'sunatCertificatePassword' => '',
            'sunatCertificatePasswordConfigured' => $hasCertPassword,
            'certFileName' => $hasCertPath ? basename((string) $row['sunat_cert_path']) : '',
            'certStatus' => $hasCertPath ? 'cargado' : 'no_configurado',
        ];

        // Logo y fondo por URL con versión (plan 2.4/O9); el base64 solo con ?with_logo=1.
        $out['logoUrl'] = MarcaEmpresa::logoUrl($row['logo_data'] ?? null);
        $out['loginBgUrl'] = MarcaEmpresa::loginBgUrl($row['login_bg_image'] ?? null);

        // Campos extra que viven en config_json (no tienen columna física):
        // ticketera, stock, series adicionales, etc.
        $final = array_merge($out, $configJson, $out); // $out gana sobre config_json en colisiones de claves core
        if (! $conLogo) {
            unset($final['logoData'], $final['loginBgImage'], $final['logo_data'], $final['login_bg_image']);
        }

        return $final;
    }

    /**
     * Convierte el payload camelCase del frontend al shape snake_case de
     * la tabla `companies`, separando lo que va a columnas físicas de lo
     * que va a config_json.
     */
    private function toDbShape(array $data, bool $isCreate, ?object $existing = null): array
    {
        $payload = [];
        $extra = [];

        // Campos núcleo (no se mezclan con sus pares cifrados en SECRET_FIELDS)
        foreach ($data as $key => $value) {
            if ($key === 'id') continue;

            if (array_key_exists($key, self::FIELD_MAP)) {
                $col = self::FIELD_MAP[$key];
                if ($col === 'is_active') {
                    $payload[$col] = (bool) $value;
                } elseif ($col === 'ruc') {
                    // ya validado/normalizado en store()/update() antes de llamar aquí
                    $payload[$col] = $value;
                } else {
                    $payload[$col] = $value;
                }
                continue;
            }

            if (array_key_exists($key, self::SECRET_FIELDS)) {
                $col = self::SECRET_FIELDS[$key];
                if ($value !== '' && $value !== null) {
                    $payload[$col] = Crypt::encryptString((string) $value);
                }
                continue;
            }

            // Correlativos de series y demás campos sin columna dedicada → config_json
            if (in_array($key, ['correlativoBoleta','correlativoFactura','correlativoNotaVenta','correlativoNC','correlativoND','correlativoGuiaRemision'], true)) {
                $extra[$key] = max(1, (int) $value);
                continue;
            }

            // logoUrl/loginBgUrl salen de la fila en cada GET y las banderas
            // de quitar imagen ya se aplicaron: nada de eso va a config_json.
            if (!in_array($key, ['certificate', 'company_ruc', 'companyRuc', 'logoUrl', 'loginBgUrl', 'quitarLogo', 'quitarFondoLogin', 'with_logo'], true)) {
                $extra[$key] = $value;
            }
        }

        if ($extra) {
            $existingConfig = [];
            if ($existing && !empty($existing->config_json)) {
                $decoded = is_string($existing->config_json) ? json_decode($existing->config_json, true) : $existing->config_json;
                if (is_array($decoded)) $existingConfig = $decoded;
            }
            $payload['config_json'] = json_encode(array_merge($existingConfig, $extra), JSON_UNESCAPED_UNICODE);
        }

        return $payload;
    }

    private function syncDocumentSeriesFromCompany(int $companyId, array $data): void
    {
        if (!Schema::hasTable('document_series')) {
            return;
        }

        $company = DB::table('companies')->where('id', $companyId)->first();
        if (!$company) {
            return;
        }

        $configJson = [];
        if (!empty($company->config_json)) {
            $decoded = is_string($company->config_json) ? json_decode($company->config_json, true) : $company->config_json;
            if (is_array($decoded)) {
                $configJson = $decoded;
            }
        }

        $ruc = preg_replace('/\D+/', '', (string) ($company->ruc ?? ''));
        $terminal = 'BOTICA-01';
        $rows = [
            ['type' => 'boleta', 'serie' => $data['serieBoleta'] ?? $company->serie_boleta ?? 'B001', 'next' => $configJson['correlativoBoleta'] ?? 1, 'sunat' => '03'],
            ['type' => 'factura', 'serie' => $data['serieFactura'] ?? $company->serie_factura ?? 'F001', 'next' => $configJson['correlativoFactura'] ?? 1, 'sunat' => '01'],
            ['type' => 'nota_venta', 'serie' => $data['serieNotaVenta'] ?? $company->serie_nota_venta ?? 'NV01', 'next' => $configJson['correlativoNotaVenta'] ?? 1, 'sunat' => 'NV'],
            ['type' => 'nota_credito', 'serie' => $data['serieNC'] ?? $company->serie_nc ?? 'BC01', 'next' => $configJson['correlativoNC'] ?? 1, 'sunat' => '07'],
            ['type' => 'nota_debito', 'serie' => $data['serieND'] ?? $company->serie_nd ?? 'BD01', 'next' => $configJson['correlativoND'] ?? 1, 'sunat' => '08'],
            ['type' => 'guia_remision', 'serie' => $data['serieGuiaRemision'] ?? $company->serie_guia_remision ?? 'T001', 'next' => $configJson['correlativoGuiaRemision'] ?? 1, 'sunat' => '09'],
        ];

        foreach ($rows as $row) {
            $series = strtoupper(substr(preg_replace('/[^A-Z0-9]/', '', (string) $row['serie']), 0, 4));
            $requestedNext = max(1, (int) $row['next']);

            // Acotado a la empresa: dos empresas con el mismo RUC en una base
            // compartida ya no se pisan las series (auditoría 26-09-2026).
            $existing = \App\Support\AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series', null, $companyId)
                ->where('company_ruc', $ruc)
                ->where('document_type', $row['type'])
                ->where('series', $series)
                ->where(function ($q) use ($terminal) {
                    $q->where('terminal_code', $terminal)->orWhereNull('terminal_code');
                })
                ->orderByRaw('case when terminal_code is null then 0 else 1 end desc')
                ->first();

            // Nunca bajar el correlativo por debajo del que ya esta en uso:
            // este metodo se ejecuta cada vez que se guarda Settings, y antes
            // pisaba next_number con el valor de configuracion original aunque
            // ya se hubieran emitido comprobantes reales con un correlativo
            // mas alto (causo un incidente real: reseteo B001 de 1314129 a
            // 1314123, lo que habria generado un duplicado en la siguiente venta).
            $next = $existing ? max($requestedNext, (int) $existing->next_number) : $requestedNext;

            $payload = [
                'company_ruc' => $ruc,
                'terminal_code' => $terminal,
                'document_type' => $row['type'],
                'series' => $series,
                'sunat_code' => $row['sunat'],
                'next_number' => $next,
                'padding' => 6,
                'is_default' => true,
                'active' => true,
                'description' => 'Sincronizado desde configuración de empresa',
                'updated_at' => now(),
            ];

            // La fila nace (o queda, si era heredada sin dueño) con company_id.
            if (Schema::hasColumn('document_series', 'company_id') && (! $existing || empty($existing->company_id))) {
                $payload['company_id'] = $companyId;
            }
            if ($existing) {
                DB::table('document_series')->where('id', $existing->id)->update($payload);
            } else {
                DB::table('document_series')->insert(array_merge($payload, ['created_at' => now()]));
            }

            // Cualquier otra fila para el mismo RUC+tipo+serie deja de ser
            // "predeterminada" para que el selector de series del POS no
            // muestre duplicados.
            \App\Support\AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series', null, $companyId)
                ->where('company_ruc', $ruc)
                ->where('document_type', $row['type'])
                ->where('series', $series)
                ->when($existing, fn ($q) => $q->where('id', '!=', $existing->id))
                ->update(['is_default' => false, 'updated_at' => now()]);
        }
    }

    private function slugFromName(string $name): string
    {
        $slug = strtolower(trim($name));
        $slug = preg_replace('/[^a-z0-9]+/', '-', $slug);
        $slug = trim($slug, '-') ?: 'empresa';

        $base = $slug;
        $i = 1;
        while (DB::table('companies')->where('slug', $slug)->exists()) {
            $slug = $base . '-' . (++$i);
        }

        return $slug;
    }
}
