<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * FIX 2026-06-30 — Reasignar registros huérfanos (company_id NULL) a la
 * primera compañía existente.
 *
 * PROBLEMA DETECTADO:
 *   La migración 2026_07_01_000002_add_company_id_to_all_tables.php asignaba
 *   `company_id = 1` de forma hardcoded a los registros existentes en ese
 *   momento. Cualquier producto creado/importado DESPUÉS de esa migración
 *   por una vía que no seteara company_id (ej. seeders, importaciones CSV,
 *   o un endpoint sin el campo) quedó con company_id = NULL.
 *
 *   Como ExecutiveDashboardController SÍ filtra por company_id = tenant->id
 *   (correctamente, por seguridad multi-tenant), esos productos huérfanos
 *   nunca aparecen en los reportes ni en el dashboard, aunque sí en
 *   ProductController@index (que no filtra por tenant), causando que el
 *   header del topbar muestre alertas que el dashboard no refleja.
 *
 * FIX:
 *   En lugar de asumir company_id = 1, se toma dinámicamente el id de la
 *   PRIMERA compañía existente (la más antigua por created_at, o el menor id
 *   si no hay created_at) y se reasignan TODOS los registros con
 *   company_id NULL en TODAS las tablas tenant-aware.
 *
 *   Es idempotente: si no hay compañías o no hay huérfanos, no hace nada.
 */
class FixOrphanCompanyIdRecords extends Migration
{
    /**
     * Mismo listado de tablas tenant-aware que la migración original.
     */
    private array $tables = [
        'users',
        'products',
        'categories',
        'providers',
        'product_lots',
        'sales',
        'sale_items',
        'sale_credit_notes',
        'sale_debit_notes',
        'purchase_orders',
        'purchase_order_items',
        'cash_sessions',
        'cash_closure_tickets',
        'digemid_alerts',
        'app_state',
        'document_series',
        'promotions',
        'promotion_conditions',
        'promotion_rewards',
        'oauth_access_tokens',
        'printer_configs',
        'inventory_transfers',
        'inventory_adjustments',
        'delivery_orders',
        'quotations',
        'quotation_items',
        'sale_deliveries_advanced',
        'purchase_receptions',
        'warehouse_lots',
        'supplier_price_lists',
        'reordering_rules',
        'purchase_tenders',
        'sunat_documents',
        'diagnostic_cases',
    ];

    public function up(): void
    {
        if (!Schema::hasTable('companies')) {
            return;
        }

        $firstCompanyId = $this->resolveFirstCompanyId();

        if (!$firstCompanyId) {
            // No hay ninguna compañía creada todavía; nada que reasignar.
            return;
        }

        $summary = [];

        foreach ($this->tables as $table) {
            if (!Schema::hasTable($table) || !Schema::hasColumn($table, 'company_id')) {
                continue;
            }

            $orphanCount = DB::table($table)->whereNull('company_id')->count();

            if ($orphanCount > 0) {
                DB::table($table)
                    ->whereNull('company_id')
                    ->update(['company_id' => $firstCompanyId]);

                $summary[$table] = $orphanCount;
            }
        }

        if (!empty($summary)) {
            Log::info('FixOrphanCompanyIdRecords: registros reasignados a company_id=' . $firstCompanyId, $summary);
        }
    }

    public function down(): void
    {
        // No reversible de forma segura: no sabemos cuáles eran originalmente
        // NULL vs cuáles ya tenían ese company_id antes del fix.
    }

    /**
     * Resuelve el id de la primera compañía existente, priorizando
     * created_at (más antigua primero) y usando el menor id como fallback.
     */
    private function resolveFirstCompanyId(): ?int
    {
        $hasCreatedAt = Schema::hasColumn('companies', 'created_at');

        $query = DB::table('companies');

        if ($hasCreatedAt) {
            $query->orderBy('created_at', 'asc');
        }

        $query->orderBy('id', 'asc');

        $company = $query->first();

        return $company ? (int) $company->id : null;
    }
}
