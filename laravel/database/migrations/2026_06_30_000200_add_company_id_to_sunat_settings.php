<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\DB;

/**
 * FIX 2026-06-30 — Facturación electrónica multi-compañía dinámica.
 *
 * PROBLEMA ORIGINAL:
 *   `sunat_settings` y `sunat_cron_settings` eran tablas de UNA SOLA FILA
 *   (`id = 1` fijo), sin relación a `company_id`. Todo el sistema de
 *   facturación electrónica (SunatGreenletService) leía de ahí, de
 *   variables de entorno (`env('SUNAT_RUC', ...)`), o de un método
 *   `forceCapitalIssuer()` que literalmente forzaba los datos de
 *   "CAPITAL INVERSIONES LIMA S.A.C." sobre cualquier documento emitido,
 *   sin importar qué compañía estuviera operando.
 *
 *   Mientras tanto, la tabla `companies` YA tenía las columnas correctas
 *   (`sunat_mode`, `sunat_sol_user`, `sunat_cert_path`, series, etc.) y el
 *   frontend ya tenía una UI completa para editarlas — pero esa UI nunca
 *   se conectó a un endpoint real: todo se guardaba en localStorage.
 *
 * FIX:
 *   1. Añadir `company_id` a `sunat_settings` y `sunat_cron_settings`.
 *   2. Para cada compañía existente, crear su propia fila en
 *      `sunat_settings` poblada con sus columnas `sunat_*` ya existentes
 *      en `companies` (si las tiene) o con la fila global anterior como
 *      fallback (solo para la primera compañía, para no perder datos
 *      ya configurados en producción).
 *   3. Mantener la fila legacy `id=1 / company_id=NULL` solo como
 *      fallback de último recurso (nunca se usará si hay datos por
 *      compañía), por compatibilidad retroactiva.
 */
class AddCompanyIdToSunatSettings extends Migration
{
    public function up(): void
    {
        if (!Schema::hasTable('companies')) {
            return;
        }

        // ── 1. Añadir company_id a sunat_settings ───────────────────────
        if (Schema::hasTable('sunat_settings') && !Schema::hasColumn('sunat_settings', 'company_id')) {
            Schema::table('sunat_settings', function (Blueprint $t) {
                $t->unsignedBigInteger('company_id')->nullable()->after('id');
                $t->index('company_id', 'idx_sunat_settings_company_id');
            });
        }

        // ── 2. Añadir company_id a sunat_cron_settings ──────────────────
        if (Schema::hasTable('sunat_cron_settings') && !Schema::hasColumn('sunat_cron_settings', 'company_id')) {
            Schema::table('sunat_cron_settings', function (Blueprint $t) {
                $t->unsignedBigInteger('company_id')->nullable()->after('id');
                $t->index('company_id', 'idx_sunat_cron_settings_company_id');
            });
        }

        // ── 3. Permitir múltiples filas: quitar la PK fija en id=1 ──────
        // (sunat_settings.id era unsignedBigInteger->primary(); ahora cada
        // compañía necesita su propia fila, así que usamos id autoincremental
        // si la tabla todavía tiene el esquema legacy de una sola fila).
        $this->ensureAutoIncrementId('sunat_settings');
        $this->ensureAutoIncrementId('sunat_cron_settings');

        // ── 4. Poblar una fila por compañía ──────────────────────────────
        $companies = DB::table('companies')->orderBy('id')->get();
        $legacySettings = Schema::hasTable('sunat_settings')
            ? DB::table('sunat_settings')->whereNull('company_id')->orderBy('id')->first()
            : null;

        foreach ($companies as $company) {
            $alreadyExists = DB::table('sunat_settings')->where('company_id', $company->id)->exists();
            if ($alreadyExists) {
                continue;
            }

            // Prioridad de origen de datos para la fila nueva:
            //   a) columnas sunat_* ya presentes en companies (vienen del
            //      frontend/seed real de esa compañía)
            //   b) la fila legacy (id=1, sin compañía) — solo aplica una vez,
            //      para no propagar datos de una compañía a todas las demás
            //   c) valores vacíos (el usuario los completará desde Settings)

            $fromCompanyCols = (array) $company;

            $mode = $fromCompanyCols['sunat_mode'] ?? ($legacySettings->mode ?? 'beta');
            $solUser = $fromCompanyCols['sunat_sol_user'] ?? null;
            $certPath = $fromCompanyCols['sunat_cert_path'] ?? null;
            $certPasswordEnc = $fromCompanyCols['sunat_cert_password_enc'] ?? null;
            $solPasswordEnc = $fromCompanyCols['sunat_sol_password_enc'] ?? null;

            // Solo la PRIMERA compañía (la que ya operaba antes del multi-tenant)
            // hereda los datos de la fila global legacy, para no perder
            // configuración real de producción ya cargada.
            $isFirstCompany = $company->id === $companies->first()->id;

            DB::table('sunat_settings')->insert([
                'company_id' => $company->id,
                'mode' => $mode ?: 'beta',
                'ruc' => $company->ruc ?? ($isFirstCompany ? ($legacySettings->ruc ?? null) : null),
                'razon_social' => $company->razon_social ?? ($isFirstCompany ? ($legacySettings->razon_social ?? null) : null),
                'nombre_comercial' => $company->nombre_comercial ?? ($isFirstCompany ? ($legacySettings->nombre_comercial ?? null) : null),
                'ubigeo' => $company->ubigeo ?? ($isFirstCompany ? ($legacySettings->ubigeo ?? null) : null),
                'direccion' => $company->direccion ?? ($isFirstCompany ? ($legacySettings->direccion ?? null) : null),
                'departamento' => $company->departamento ?? ($isFirstCompany ? ($legacySettings->departamento ?? null) : null),
                'provincia' => $company->provincia ?? ($isFirstCompany ? ($legacySettings->provincia ?? null) : null),
                'distrito' => $company->distrito ?? ($isFirstCompany ? ($legacySettings->distrito ?? null) : null),
                'sol_user' => $solUser ?: ($isFirstCompany ? ($legacySettings->sol_user ?? null) : null),
                'sol_password' => $isFirstCompany ? ($legacySettings->sol_password ?? null) : null,
                'secondary_user' => $isFirstCompany ? ($legacySettings->secondary_user ?? null) : null,
                'secondary_password' => $isFirstCompany ? ($legacySettings->secondary_password ?? null) : null,
                'certificate_password' => $certPasswordEnc ?: ($isFirstCompany ? ($legacySettings->certificate_password ?? null) : null),
                'certificate_path' => $certPath ?: ($isFirstCompany ? ($legacySettings->certificate_path ?? null) : null),
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('sunat_settings') && Schema::hasColumn('sunat_settings', 'company_id')) {
            DB::table('sunat_settings')->whereNotNull('company_id')->delete();
        }
    }

    /**
     * Convierte el id de la tabla de unsignedBigInteger->primary() (sin
     * autoincrement, pensado para una sola fila fija) a un id autoincremental
     * normal, preservando los datos existentes. Si la tabla ya es
     * autoincremental, no hace nada.
     */
    private function ensureAutoIncrementId(string $table): void
    {
        if (!Schema::hasTable($table)) {
            return;
        }

        $driver = DB::getDriverName();

        try {
            if ($driver === 'pgsql') {
                $isIdentity = DB::selectOne("
                    SELECT column_default FROM information_schema.columns
                    WHERE table_name = ? AND column_name = 'id'
                ", [$table]);

                $alreadyAuto = $isIdentity && $isIdentity->column_default && str_contains($isIdentity->column_default, 'nextval');

                if (!$alreadyAuto) {
                    DB::statement("CREATE SEQUENCE IF NOT EXISTS {$table}_id_seq OWNED BY {$table}.id");
                    DB::statement("SELECT setval('{$table}_id_seq', COALESCE((SELECT MAX(id) FROM {$table}), 0) + 1, false)");
                    DB::statement("ALTER TABLE {$table} ALTER COLUMN id SET DEFAULT nextval('{$table}_id_seq')");
                }
            } elseif ($driver === 'mysql') {
                // MySQL: si la columna no es AUTO_INCREMENT, la convertimos.
                $col = DB::selectOne("SHOW COLUMNS FROM `{$table}` WHERE Field = 'id'");
                if ($col && stripos((string) $col->Extra, 'auto_increment') === false) {
                    $maxId = (int) (DB::table($table)->max('id') ?: 0);
                    DB::statement("ALTER TABLE `{$table}` MODIFY id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT");
                    if ($maxId > 0) {
                        DB::statement("ALTER TABLE `{$table}` AUTO_INCREMENT = " . ($maxId + 1));
                    }
                }
            }
            // sqlite no necesita ajuste: INTEGER PRIMARY KEY ya es autoincremental.
        } catch (\Throwable $e) {
            // No bloquear la migración si el ajuste de autoincremento falla;
            // los inserts seguirán funcionando si el motor ya soporta
            // ids explícitos. Se deja constancia para diagnóstico manual.
            \Illuminate\Support\Facades\Log::warning(
                "AddCompanyIdToSunatSettings: no se pudo asegurar autoincrement en {$table}: " . $e->getMessage()
            );
        }
    }
}
