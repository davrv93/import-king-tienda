<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\SuperAdminAuth;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use App\User;

/**
 * SuperAdminController
 * Rutas accesibles sin tenant (sin X-Tenant-Slug), autenticadas con SUPERADMIN_KEY.
 * Permite gestionar compañías y asignarles planes desde el dashboard raíz.
 */
class SuperAdminController extends Controller
{
    // ── Auth con clave de superadmin ──────────────────────────────────────────
    private function checkAuth(Request $request): bool
    {
        $key = $request->header('X-SuperAdmin-Key') ?? $request->query('key');
        return SuperAdminAuth::check($key);
    }

    private function unauthorized()
    {
        return response()->json(['message' => 'No autorizado.'], 401);
    }

    // ── Listar plans ──────────────────────────────────────────────────────────
    public function plans(Request $request)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        $plans = DB::table('plans')->where('is_active', true)->orderBy('sort_order')->get()
            ->map(function ($p) {
                $p->features = json_decode($p->features ?? '[]', true);
                return $p;
            });

        return response()->json($plans);
    }

    /**
     * Actualiza el límite de comprobantes que se pueden enviar a SUNAT por
     * plan (plans.max_invoices_month). null = ilimitado. Usado por
     * SunatGreenletService::sunatSendCounter() para bloquear el envío (no la
     * emisión local) una vez alcanzado el tope.
     */
    public function updatePlanLimit(Request $request, $id)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        if (!DB::table('plans')->where('id', $id)->exists()) {
            return response()->json(['message' => 'Plan no encontrado.'], 404);
        }

        $raw = $request->input('max_invoices_month');
        $value = ($raw === null || $raw === '' || $raw === 'null') ? null : max(0, (int) $raw);

        DB::table('plans')->where('id', $id)->update([
            'max_invoices_month' => $value,
            'updated_at' => now(),
        ]);

        return response()->json(['ok' => true, 'id' => $id, 'max_invoices_month' => $value]);
    }

    // ── Listar compañías ──────────────────────────────────────────────────────
    public function index(Request $request)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        $companies = DB::table('companies')
            ->leftJoin('plans', 'companies.plan_id', '=', 'plans.id')
            ->select(
                'companies.*',
                'plans.name as plan_name',
                'plans.price as plan_price',
                'plans.max_users',
                'plans.max_invoices_month'
            )
            ->orderBy('companies.nombre_comercial')
            ->get()
            ->map(function ($c) {
                // Contar usuarios activos
                $c->user_count = Schema::hasColumn('users', 'company_id')
                    ? DB::table('users')->where('company_id', $c->id)->where('is_active', true)->count()
                    : 0;
                // Limpiar campo sensible
                unset($c->sunat_sol_password_enc, $c->sunat_cert_password_enc);
                return $c;
            });

        return response()->json($companies);
    }

    // ── Crear compañía ────────────────────────────────────────────────────────
    public function store(Request $request)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        $slug = strtolower(trim($request->input('slug', '')));
        if (! preg_match('/^[a-z0-9-]+$/', $slug)) {
            return response()->json(['message' => 'Slug inválido. Solo letras minúsculas, números y guiones.'], 422);
        }

        if (DB::table('companies')->where('slug', $slug)->exists()) {
            return response()->json(['message' => "Ya existe una botica con el slug \"$slug\"."], 422);
        }

        $planId = $request->input('plan_id', 'emprendedor');
        if (! DB::table('plans')->where('id', $planId)->exists()) {
            $planId = 'emprendedor';
        }

        $id = DB::table('companies')->insertGetId([
            'slug'             => $slug,
            'nombre_comercial' => $request->input('nombre_comercial'),
            'razon_social'     => $request->input('razon_social', ''),
            'ruc'              => $request->input('ruc', ''),
            'telefono'         => $request->input('telefono'),
            'email'            => $request->input('email'),
            'web'              => $request->input('web'),
            'direccion'        => $request->input('direccion'),
            'ubigeo'           => $request->input('ubigeo', ''),
            'distrito'         => $request->input('distrito', ''),
            'provincia'        => $request->input('provincia', ''),
            'departamento'     => $request->input('departamento', 'Lima'),
            'domain_alias'     => $request->input('domain_alias') ?: null,
            'accent_color'     => $request->input('accent_color', '#1e3a5f'),
            'plan_id'          => $planId,
            'plan_starts_at'   => now()->toDateString(),
            'sunat_mode'       => 'beta',
            'sunat_send_strategy' => 'greenter',
            'serie_boleta'     => 'B001',
            'serie_factura'    => 'F001',
            'serie_nota_venta' => 'NV01',
            'serie_nc'         => 'BC01',
            'serie_nd'         => 'BD01',
            'serie_guia_remision' => 'T001',
            'is_active'        => true,
            'created_at'       => now(),
            'updated_at'       => now(),
        ]);

        // Provisionar la compañía nueva: catálogo base (categorías/proveedores)
        // y carpeta MinIO. Sin esto la botica queda creada pero sin poder
        // cargar productos.
        try {
            \App\Services\CompanyProvisioningService::provision($id);
        } catch (\Exception $e) {
            \Log::error("Error provisionando compañía {$id}: {$e->getMessage()}");
        }

        return response()->json(DB::table('companies')->where('id', $id)->first(), 201);
    }

    // ── Actualizar compañía ───────────────────────────────────────────────────
    public function update(Request $request, $id)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        $data = array_filter([
            'nombre_comercial' => $request->input('nombre_comercial'),
            'razon_social'     => $request->input('razon_social'),
            'ruc'              => $request->input('ruc'),
            'telefono'         => $request->input('telefono'),
            'email'            => $request->input('email'),
            'direccion'        => $request->input('direccion'),
            'domain_alias'     => $request->input('domain_alias') ?: null,
            'accent_color'     => $request->input('accent_color'),
            'plan_id'          => $request->input('plan_id'),
            'is_active'        => $request->has('is_active') ? (bool) $request->input('is_active') : null,
            'logo_data'        => $request->input('logo_data'),
        ], fn($v) => $v !== null);

        $data['updated_at'] = now();

        DB::table('companies')->where('id', $id)->update($data);

        return response()->json(DB::table('companies')->where('id', $id)->first());
    }

    // ── Stats del dashboard ───────────────────────────────────────────────────
    public function stats(Request $request)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        $companies = DB::table('companies')->get();
        $plans = DB::table('plans')->get()->keyBy('id');

        $mrr = $companies->where('is_active', true)->sum(function ($c) use ($plans) {
            return $plans[$c->plan_id]?->price ?? 0;
        });

        return response()->json([
            'total'       => $companies->count(),
            'active'      => $companies->where('is_active', true)->count(),
            'by_plan'     => $companies->groupBy('plan_id')->map->count(),
            'mrr'         => $mrr,
            'mrr_annual'  => $mrr * 12,
        ]);
    }

    // ── Helper: usuarios iniciales ────────────────────────────────────────────
    // ── Configuración SUNAT por compañía (sin clave maestra adicional) ────────
    //
    // FIX 2026-06-30: el superadmin ya está autenticado con X-SuperAdmin-Key
    // (más privilegiada que cualquier usuario de una compañía individual),
    // así que no tiene sentido exigirle también la "clave maestra SUNAT" que
    // protege el flujo normal de Settings dentro de cada botica. Estos
    // endpoints permiten configurar RUC, datos fiscales, usuario/clave SOL,
    // modo (beta/producción) y certificado digital de cualquier compañía
    // directamente desde el panel raíz, en un solo lugar, durante el alta
    // de un cliente nuevo.

    /**
     * Devuelve la configuración SUNAT de una compañía. Los secretos nunca
     * se devuelven en texto plano: solo se informa si están configurados.
     */
    public function sunatConfig(Request $request, $id)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        $company = DB::table('companies')->where('id', $id)->first();
        if (!$company) {
            return response()->json(['message' => 'Compañía no encontrada.'], 404);
        }

        $company = (array) $company;
        $hasSolPassword = !empty($company['sunat_sol_password_enc']);
        $hasCertPassword = !empty($company['sunat_cert_password_enc']);

        $hasCert = false;
        if (!empty($company['sunat_cert_path'])) {
            try {
                $hasCert = Storage::disk('s3')->exists((string) $company['sunat_cert_path']);
            } catch (\Throwable $e) {
                $hasCert = false;
            }
        }

        return response()->json([
            'company_id' => $company['id'],
            'mode' => $company['sunat_mode'] ?? 'beta',
            'send_strategy' => $company['sunat_send_strategy'] ?? 'greenter',
            'ruc' => $company['ruc'] ?? '',
            'razon_social' => $company['razon_social'] ?? '',
            'nombre_comercial' => $company['nombre_comercial'] ?? '',
            'ubigeo' => $company['ubigeo'] ?? '',
            'direccion' => $company['direccion'] ?? '',
            'departamento' => $company['departamento'] ?? '',
            'provincia' => $company['provincia'] ?? '',
            'distrito' => $company['distrito'] ?? '',
            'serie_boleta' => $company['serie_boleta'] ?? 'B001',
            'serie_factura' => $company['serie_factura'] ?? 'F001',
            'serie_nota_venta' => $company['serie_nota_venta'] ?? 'NV01',
            'serie_nc' => $company['serie_nc'] ?? 'BC01',
            'serie_nd' => $company['serie_nd'] ?? 'BD01',
            'serie_guia_remision' => $company['serie_guia_remision'] ?? 'T001',
            'sol_user' => $company['sunat_sol_user'] ?? '',
            'sol_password_configured' => $hasSolPassword,
            'certificate_password_configured' => $hasCertPassword,
            'certificate_path' => $company['sunat_cert_path'] ?? '',
            'certificate_uploaded' => $hasCert,
            'preflight' => app(\App\Services\SunatGreenletService::class)->preflightCompanyConfig(['id' => $company['id']]),
        ]);
    }

    /**
     * Actualiza la configuración SUNAT de una compañía. Sin la restricción
     * de clave maestra del flujo normal de usuario — el superadmin la
     * reemplaza por completo.
     */
    public function saveSunatConfig(Request $request, $id)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        $company = DB::table('companies')->where('id', $id)->first();
        if (!$company) {
            return response()->json(['message' => 'Compañía no encontrada.'], 404);
        }

        $data = $request->all();
        $update = ['updated_at' => now()];

        if (array_key_exists('mode', $data) || array_key_exists('sunatEnvironment', $data)) {
            $mode = strtolower(trim((string) ($data['mode'] ?? $data['sunatEnvironment'])));
            $update['sunat_mode'] = in_array($mode, ['beta', 'production'], true) ? $mode : 'beta';
        }

        if (array_key_exists('send_strategy', $data) || array_key_exists('sunatSendStrategy', $data)) {
            $strategy = strtolower(trim((string) ($data['send_strategy'] ?? $data['sunatSendStrategy'])));
            $update['sunat_send_strategy'] = in_array($strategy, ['greenter', 'php_soap'], true) ? $strategy : 'greenter';
        }

        if (array_key_exists('ruc', $data)) {
            $ruc = preg_replace('/\D+/', '', (string) $data['ruc']);
            if ($ruc !== '' && strlen($ruc) !== 11) {
                return response()->json(['message' => 'El RUC debe tener 11 dígitos.'], 422);
            }
            if ($ruc !== '') $update['ruc'] = $ruc;
        }

        foreach ([
            'razon_social' => 'razon_social', 'razonSocial' => 'razon_social',
            'nombre_comercial' => 'nombre_comercial', 'nombreComercial' => 'nombre_comercial',
            'ubigeo' => 'ubigeo', 'direccion' => 'direccion',
            'departamento' => 'departamento', 'provincia' => 'provincia', 'distrito' => 'distrito',
            'serie_boleta' => 'serie_boleta', 'serieBoleta' => 'serie_boleta',
            'serie_factura' => 'serie_factura', 'serieFactura' => 'serie_factura',
            'serie_nota_venta' => 'serie_nota_venta', 'serieNotaVenta' => 'serie_nota_venta',
            'serie_nc' => 'serie_nc', 'serieNC' => 'serie_nc',
            'serie_nd' => 'serie_nd', 'serieND' => 'serie_nd',
            'serie_guia_remision' => 'serie_guia_remision', 'serieGuiaRemision' => 'serie_guia_remision',
            'sol_user' => 'sunat_sol_user', 'sunatSolUser' => 'sunat_sol_user',
        ] as $inputKey => $col) {
            if (array_key_exists($inputKey, $data) && $data[$inputKey] !== null) {
                $update[$col] = $data[$inputKey];
            }
        }

        $solPassword = $data['sol_password'] ?? $data['sunatSolPassword'] ?? null;
        if ($solPassword !== null && $solPassword !== '') {
            $update['sunat_sol_password_enc'] = Crypt::encryptString((string) $solPassword);
        }

        $certPassword = $data['certificate_password'] ?? $data['sunatCertificatePassword'] ?? null;
        if ($certPassword !== null && $certPassword !== '') {
            $update['sunat_cert_password_enc'] = Crypt::encryptString((string) $certPassword);
        }

        DB::table('companies')->where('id', $id)->update($update);

        // Mantener sunat_settings sincronizado (respaldo que también lee
        // SunatGreenletService) para que ambas fuentes no queden desfasadas.
        if (Schema::hasTable('sunat_settings')) {
            $row = DB::table('companies')->where('id', $id)->first();
            $row = (array) $row;
            $settingsPayload = [
                'mode' => $row['sunat_mode'] ?? 'beta',
                'send_strategy' => $row['sunat_send_strategy'] ?? 'greenter',
                'ruc' => $row['ruc'] ?? '',
                'razon_social' => $row['razon_social'] ?? '',
                'nombre_comercial' => $row['nombre_comercial'] ?? '',
                'ubigeo' => $row['ubigeo'] ?? '',
                'direccion' => $row['direccion'] ?? '',
                'departamento' => $row['departamento'] ?? '',
                'provincia' => $row['provincia'] ?? '',
                'distrito' => $row['distrito'] ?? '',
                'sol_user' => $row['sunat_sol_user'] ?? '',
                'serie_boleta' => $row['serie_boleta'] ?? 'B001',
                'serie_factura' => $row['serie_factura'] ?? 'F001',
                'serie_nota_venta' => $row['serie_nota_venta'] ?? 'NV01',
                'serie_nc' => $row['serie_nc'] ?? 'BC01',
                'serie_nd' => $row['serie_nd'] ?? 'BD01',
                'serie_guia_remision' => $row['serie_guia_remision'] ?? 'T001',
                'certificate_path' => $row['sunat_cert_path'] ?? '',
                'updated_at' => now(),
            ];
            if (!empty($update['sunat_sol_password_enc'])) $settingsPayload['sol_password'] = $update['sunat_sol_password_enc'];
            if (!empty($update['sunat_cert_password_enc'])) $settingsPayload['certificate_password'] = $update['sunat_cert_password_enc'];

            $hasCompanyCol = Schema::hasColumn('sunat_settings', 'company_id');
            $exists = $hasCompanyCol
                ? DB::table('sunat_settings')->where('company_id', $id)->exists()
                : false;
            if ($exists) {
                DB::table('sunat_settings')->where('company_id', $id)->update($settingsPayload);
            } elseif ($hasCompanyCol) {
                DB::table('sunat_settings')->insert(array_merge($settingsPayload, ['company_id' => $id, 'created_at' => now()]));
            }
        }

        // Sincroniza hacia staging si esta compañía tiene una vinculada
        // (companies.staging_company_id). El SOL/certificate password se
        // desencriptan aquí (con el APP_KEY de producción) y se envían en
        // texto plano por la red interna edge_net; staging los re-encripta
        // con su propio APP_KEY antes de guardar.
        if (Schema::hasColumn('companies', 'staging_company_id')) {
            $stagingId = DB::table('companies')->where('id', $id)->value('staging_company_id');
            if ($stagingId) {
                $row = (array) DB::table('companies')->where('id', $id)->first();
                $syncFields = [
                    'sunat_mode' => $row['sunat_mode'] ?? 'beta',
                    'sunat_send_strategy' => $row['sunat_send_strategy'] ?? 'greenter',
                    'ruc' => $row['ruc'] ?? '',
                    'razon_social' => $row['razon_social'] ?? '',
                    'nombre_comercial' => $row['nombre_comercial'] ?? '',
                    'ubigeo' => $row['ubigeo'] ?? '',
                    'direccion' => $row['direccion'] ?? '',
                    'departamento' => $row['departamento'] ?? '',
                    'provincia' => $row['provincia'] ?? '',
                    'distrito' => $row['distrito'] ?? '',
                    'sunat_sol_user' => $row['sunat_sol_user'] ?? '',
                    'serie_boleta' => $row['serie_boleta'] ?? 'B001',
                    'serie_factura' => $row['serie_factura'] ?? 'F001',
                    'serie_nota_venta' => $row['serie_nota_venta'] ?? 'NV01',
                    'serie_nc' => $row['serie_nc'] ?? 'BC01',
                    'serie_nd' => $row['serie_nd'] ?? 'BD01',
                    'serie_guia_remision' => $row['serie_guia_remision'] ?? 'T001',
                ];
                if (!empty($row['sunat_sol_password_enc'])) {
                    try { $syncFields['sunat_sol_password'] = Crypt::decryptString($row['sunat_sol_password_enc']); } catch (\Throwable $e) {}
                }
                if (!empty($row['sunat_cert_password_enc'])) {
                    try { $syncFields['sunat_cert_password'] = Crypt::decryptString($row['sunat_cert_password_enc']); } catch (\Throwable $e) {}
                }
                \App\Services\StagingSyncService::pushSunatConfig((int) $stagingId, $syncFields);
            }
        }

        return response()->json([
            'ok' => true,
            'message' => 'Configuración SUNAT actualizada.',
        ]);
    }

    /**
     * Sube el certificado digital (.pfx/.p12) de una compañía a MinIO desde
     * el panel de superadmin, sin pasar por el flujo de clave maestra del
     * usuario normal.
     */
    public function uploadSunatCertificate(Request $request, $id)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        $request->validate([
            'certificate' => 'required|file|max:5120',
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

        // FIX 2026-06-30 (hotfix NoSuchBucket): ver MinioBucketHelper.
        if (!\App\Services\MinioBucketHelper::ensureBucket('s3')) {
            return response()->json([
                'message' => 'No se pudo conectar con MinIO ni crear el bucket de certificados automáticamente. Verifica que el contenedor minio esté corriendo y las credenciales AWS_*/MINIO_* sean correctas.',
            ], 502);
        }

        try {
            foreach (['pfx', 'p12', 'pem'] as $otherExt) {
                if ($otherExt === $ext) continue;
                $otherKey = "sunat-certs/{$id}/certificado.{$otherExt}";
                if (Storage::disk('s3')->exists($otherKey)) {
                    Storage::disk('s3')->delete($otherKey);
                }
            }

            $stream = fopen($file->getRealPath(), 'r');
            $put = Storage::disk('s3')->put($key, $stream, ['visibility' => 'private']);
            if (is_resource($stream)) fclose($stream);
        } catch (\Throwable $e) {
            return response()->json([
                'message' => 'No se pudo conectar con el almacenamiento de certificados (MinIO). Verifica que el servicio esté disponible: ' . $e->getMessage(),
            ], 502);
        }

        if (!$put) {
            return response()->json(['message' => 'No se pudo subir el certificado a MinIO.'], 502);
        }

        DB::table('companies')->where('id', $id)->update([
            'sunat_cert_path' => $key,
            'updated_at' => now(),
        ]);

        if (Schema::hasColumn('companies', 'staging_company_id')) {
            $stagingId = DB::table('companies')->where('id', $id)->value('staging_company_id');
            if ($stagingId) {
                try {
                    $binary = Storage::disk('s3')->get($key);
                    \App\Services\StagingSyncService::pushCertificate((int) $stagingId, basename($key), $binary);
                } catch (\Throwable $e) {
                    \Log::warning("No se pudo sincronizar certificado hacia staging: {$e->getMessage()}");
                }
            }
        }

        return response()->json([
            'ok' => true,
            'message' => 'Certificado cargado correctamente en MinIO.',
            'certificate_path' => $key,
        ]);
    }

    /**
     * ── Endpoints receptores de sincronización (llamados por producción) ──
     * Se despliegan igual en ambos ambientes, pero solo tienen efecto real
     * cuando los invoca StagingSyncService desde producción hacia staging.
     */
    public function syncUser(Request $request)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        $data = $request->validate([
            'company_id' => 'required|integer|exists:companies,id',
            'name' => 'required|string',
            'email' => 'required|email',
            'password_hash' => 'required|string',
            'role' => 'nullable|string',
            'is_active' => 'nullable|boolean',
        ]);

        $existing = DB::table('users')->where('email', $data['email'])->first();
        $payload = [
            'name' => $data['name'],
            'email' => $data['email'],
            'password' => $data['password_hash'],
            'company_id' => $data['company_id'],
            'role' => $data['role'] ?? 'user',
            'is_active' => $data['is_active'] ?? true,
            'updated_at' => now(),
        ];

        if ($existing) {
            DB::table('users')->where('id', $existing->id)->update($payload);
        } else {
            $payload['created_at'] = now();
            DB::table('users')->insert($payload);
        }

        return response()->json(['ok' => true]);
    }

    public function syncSunat(Request $request)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        $companyId = (int) $request->input('company_id');
        if (!DB::table('companies')->where('id', $companyId)->exists()) {
            return response()->json(['message' => 'Compañía no encontrada.'], 404);
        }

        $allowed = [
            'sunat_mode', 'sunat_send_strategy', 'ruc', 'razon_social', 'nombre_comercial',
            'ubigeo', 'direccion', 'departamento', 'provincia', 'distrito', 'sunat_sol_user',
            'serie_boleta', 'serie_factura', 'serie_nota_venta', 'serie_nc', 'serie_nd', 'serie_guia_remision',
        ];
        $update = array_intersect_key($request->all(), array_flip($allowed));

        $solPassword = $request->input('sunat_sol_password');
        if ($solPassword !== null && $solPassword !== '') {
            $update['sunat_sol_password_enc'] = Crypt::encryptString((string) $solPassword);
        }
        $certPassword = $request->input('sunat_cert_password');
        if ($certPassword !== null && $certPassword !== '') {
            $update['sunat_cert_password_enc'] = Crypt::encryptString((string) $certPassword);
        }

        if ($update) {
            $update['updated_at'] = now();
            DB::table('companies')->where('id', $companyId)->update($update);
        }

        return response()->json(['ok' => true]);
    }

    public function syncCertificate(Request $request)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        $data = $request->validate([
            'company_id' => 'required|integer|exists:companies,id',
            'filename' => 'required|string',
            'content_base64' => 'required|string',
        ]);

        $ext = strtolower(pathinfo($data['filename'], PATHINFO_EXTENSION));
        $key = "sunat-certs/{$data['company_id']}/certificado.{$ext}";
        $binary = base64_decode($data['content_base64']);

        try {
            Storage::disk('s3')->put($key, $binary, ['visibility' => 'private']);
        } catch (\Throwable $e) {
            return response()->json(['message' => 'No se pudo guardar el certificado en MinIO: ' . $e->getMessage()], 502);
        }

        DB::table('companies')->where('id', $data['company_id'])->update([
            'sunat_cert_path' => $key,
            'updated_at' => now(),
        ]);

        return response()->json(['ok' => true, 'certificate_path' => $key]);
    }

    // ── RETIRADOS EL 13-09-2026 (auditoría · C-04) ───────────────────────────
    //
    // `accessInfo` y `infraInfo` vivían aquí y se han borrado, no comentado.
    //
    // `accessInfo` probaba con Hash::check tres contraseñas sembradas por los
    // seeders contra CADA usuario de una empresa y devolvía la que acertaba.
    // Era un oráculo de contraseñas: cualquiera con la clave de superadmin
    // —pública hasta ese día en /env.js— se llevaba las credenciales de todos
    // los administradores. Que se «recupere» una contraseña ya sembrada no la
    // hace menos válida para entrar.
    //
    // `infraInfo` devolvía en claro usuario y contraseña de Jenkins, del
    // explorador de respaldos y de esta misma consola. Un único endpoint
    // entregaba el CI, los respaldos y el panel.
    //
    // Si un cliente no puede entrar, lo correcto es forzarle un cambio de
    // contraseña, no leerle la suya. Las credenciales de infraestructura viven
    // en el gestor de contraseñas del equipo, no en una respuesta JSON.

    // ── Ventas huérfanas (sin compañía asignada) ──────────────────────────────
    // Una venta queda "huérfana" si company_id es NULL o apunta a una compañía
    // que ya no existe. Esto puede pasar por bugs de resolución de tenant o
    // datos migrados sin ese campo. Se ofrece aquí para que el superadmin las
    // detecte y reasigne manualmente, ya que ninguna compañía normal puede ver
    // estas filas (el TenantScope las excluye de toda vista por igualdad).
    public function orphanSales(Request $request)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();
        if (! Schema::hasTable('sales')) return response()->json(['data' => [], 'total' => 0]);

        $hasCompanyId  = Schema::hasColumn('sales', 'company_id');
        $hasCompanyRuc = Schema::hasColumn('sales', 'company_ruc');
        if (! $hasCompanyId) return response()->json(['data' => [], 'total' => 0]);

        $companyIds = DB::table('companies')->pluck('id');
        $companiesByRuc = $hasCompanyRuc
            ? DB::table('companies')->get()->keyBy(fn ($c) => preg_replace('/\D+/', '', (string) $c->ruc))
            : collect();

        $query = DB::table('sales')
            ->where(function ($w) use ($companyIds) {
                $w->whereNull('company_id')->orWhereNotIn('company_id', $companyIds->all() ?: [0]);
            })
            ->orderByDesc('created_at');

        $total = $query->count();
        $rows = $query->limit(200)->get([
            'id', 'created_at', 'number', 'series', 'document_type', 'customer_name',
            'total', 'company_id', $hasCompanyRuc ? 'company_ruc' : DB::raw('NULL as company_ruc'),
        ]);

        $data = $rows->map(function ($sale) use ($companiesByRuc) {
            $ruc = preg_replace('/\D+/', '', (string) ($sale->company_ruc ?? ''));
            $suggestion = $ruc !== '' ? ($companiesByRuc[$ruc] ?? null) : null;
            return [
                'id'              => $sale->id,
                'created_at'      => $sale->created_at,
                'number'          => $sale->number,
                'series'          => $sale->series,
                'document_type'   => $sale->document_type,
                'customer_name'   => $sale->customer_name,
                'total'           => (float) $sale->total,
                'company_id'      => $sale->company_id,
                'company_ruc'     => $sale->company_ruc,
                'suggested_company_id'   => $suggestion->id ?? null,
                'suggested_company_name' => $suggestion->nombre_comercial ?? null,
            ];
        });

        return response()->json(['data' => $data, 'total' => $total]);
    }

    // Reasigna una venta huérfana a la compañía correcta. Sincroniza company_ruc
    // con el RUC real de la compañía para que quede consistente con el resto
    // del sistema (reportes, series documentarias, etc. filtran por ambos).
    public function assignOrphanSale(Request $request, $id)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();

        $val = $request->validate([
            'company_id' => 'required|integer|exists:companies,id',
        ]);

        $sale = DB::table('sales')->where('id', $id)->first();
        if (! $sale) return response()->json(['message' => 'Venta no encontrada.'], 404);

        $company = DB::table('companies')->where('id', $val['company_id'])->first();

        $update = ['company_id' => $company->id, 'updated_at' => now()];
        if (Schema::hasColumn('sales', 'company_ruc')) {
            $update['company_ruc'] = preg_replace('/\D+/', '', (string) $company->ruc);
        }

        DB::table('sales')->where('id', $id)->update($update);

        return response()->json([
            'ok' => true,
            'message' => "Venta #{$id} asignada a {$company->nombre_comercial}.",
        ]);
    }

    // Auto-repara todas las ventas huérfanas cuyo company_ruc calce de forma
    // única con una compañía existente — evita reasignar una por una cuando
    // el dato de RUC ya alcanza para saber a quién pertenecen.
    public function autoRepairOrphanSales(Request $request)
    {
        if (! $this->checkAuth($request)) return $this->unauthorized();
        if (! Schema::hasTable('sales') || ! Schema::hasColumn('sales', 'company_ruc')) {
            return response()->json(['ok' => true, 'repaired' => 0]);
        }

        $companyIds = DB::table('companies')->pluck('id');
        $companiesByRuc = DB::table('companies')->get()->keyBy(fn ($c) => preg_replace('/\D+/', '', (string) $c->ruc));

        $orphans = DB::table('sales')
            ->where(function ($w) use ($companyIds) {
                $w->whereNull('company_id')->orWhereNotIn('company_id', $companyIds->all() ?: [0]);
            })
            ->whereNotNull('company_ruc')
            ->get(['id', 'company_ruc']);

        $repaired = 0;
        foreach ($orphans as $sale) {
            $ruc = preg_replace('/\D+/', '', (string) $sale->company_ruc);
            $company = $companiesByRuc[$ruc] ?? null;
            if (! $company) continue;

            DB::table('sales')->where('id', $sale->id)->update([
                'company_id' => $company->id,
                'updated_at' => now(),
            ]);
            $repaired++;
        }

        return response()->json(['ok' => true, 'repaired' => $repaired]);
    }

}
