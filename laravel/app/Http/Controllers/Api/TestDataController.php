<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Modo prueba → producción (pedido del cliente, PDF de observaciones §9).
 *
 * En vez de una columna "es_prueba" en cada tabla, se usa un RANGO DE FECHA
 * por compañía: todo lo creado entre `test_data_from` (arranque de la
 * instancia) y `test_data_until` (el momento exacto de "Pasar a producción")
 * cuenta como dato de prueba. El candado de seguridad es ese mismo botón:
 * mientras no se presiona, `test_data_until` es null y "Borrar datos de
 * prueba" ni siquiera está disponible — así una venta real nunca puede
 * mezclarse con el lote a borrar, porque el corte lo define el propio acto
 * de pasar a producción, no una marca puesta a mano registro por registro.
 *
 * Alcance deliberado: solo tablas TRANSACCIONALES (boletas, compras, caja,
 * clientes…). El catálogo (productos, categorías, lotes) NUNCA se toca aquí
 * — es dato maestro que el negocio conserva aunque se haya cargado en modo
 * prueba; borrarlo en bloque es un cambio distinto y más delicado (rompe
 * referencias de sale_items ya emitidos).
 */
class TestDataController extends Controller
{
    /** Tablas a borrar, en orden hijo → padre (ver comentario de clear()). */
    private const TABLES_ORDERED = [
        'sale_items',
        'sale_deliveries_advanced',
        'sale_credit_notes',
        'sale_debit_notes',
        'sale_quotations',
        'receivable_payments',
        'accounts_receivable',
        'accounts_payable',
        'purchase_order_items',
        'purchase_orders',
        'purchase_tenders',
        'receipts',
        'cash_closure_tickets',
        'cash_sessions',
        'inventory_transfers',
        'sales',
        'customers',
        'providers',
        'couriers',
    ];

    /** Etiquetas legibles para el preview/resumen. */
    private const LABELS = [
        'sale_items' => 'Ítems de venta',
        'sale_deliveries_advanced' => 'Entregas y envíos',
        'sale_credit_notes' => 'Notas de crédito',
        'sale_debit_notes' => 'Notas de débito',
        'sale_quotations' => 'Cotizaciones',
        'receivable_payments' => 'Abonos de cuentas por cobrar',
        'accounts_receivable' => 'Cuentas por cobrar',
        'accounts_payable' => 'Cuentas por pagar',
        'purchase_order_items' => 'Ítems de compra',
        'purchase_orders' => 'Órdenes de compra',
        'purchase_tenders' => 'Licitaciones de compra',
        'receipts' => 'Recetas',
        'cash_closure_tickets' => 'Cierres de caja (tickets)',
        'cash_sessions' => 'Sesiones de caja',
        'inventory_transfers' => 'Transferencias de inventario',
        'sales' => 'Ventas (boletas/facturas/notas)',
        'customers' => 'Clientes',
        'providers' => 'Proveedores',
        'couriers' => 'Transportistas',
    ];

    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    private function companyConfig(int $companyId): array
    {
        $raw = DB::table('companies')->where('id', $companyId)->value('config_json');
        $cfg = is_array($raw) ? $raw : (json_decode((string) $raw, true) ?: []);
        return is_array($cfg) ? $cfg : [];
    }

    private function saveCompanyConfig(int $companyId, array $cfg): void
    {
        DB::table('companies')->where('id', $companyId)->update([
            'config_json' => json_encode($cfg),
            'updated_at' => now(),
        ]);
    }

    public function status(Request $request)
    {
        $companyId = $this->tenantId();
        if (!$companyId) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $company = DB::table('companies')->where('id', $companyId)->first();
        $cfg = $this->companyConfig($companyId);

        return response()->json([
            // Sin marca explícita NO hay modo de prueba. El default era `true`,
            // y eso hacía que toda empresa creada por el provisioner —que no
            // escribe la clave— mostrara el cartel aunque estuviera vendiendo
            // de verdad: emanuelpharma, frigorifico, frio y boticaate lo
            // enseñaban con comprobantes ya emitidos a SUNAT (25/08/2026).
            //
            // Además el cartel mentía: dice que los registros nuevos quedan
            // marcados como prueba, pero el marcado va por ventana de fechas
            // (test_data_from … test_data_until). Sin test_data_from no se
            // está marcando nada, así que se deriva de esa ventana en vez de
            // asumir un booleano ausente.
            'test_mode' => $cfg['test_mode']
                ?? (!empty($cfg['test_data_from']) && empty($cfg['test_data_until'])),
            'test_data_from' => $cfg['test_data_from'] ?? ($company->created_at ?? null),
            'test_data_until' => $cfg['test_data_until'] ?? null,
            'cleared_at' => $cfg['test_data_cleared_at'] ?? null,
            'can_go_live' => empty($cfg['test_data_until']),
            'can_clear' => !empty($cfg['test_data_until']) && empty($cfg['test_data_cleared_at']),
        ]);
    }

    /** Marca el corte: todo lo anterior a este instante queda como "de prueba". */
    public function goLive(Request $request)
    {
        $companyId = $this->tenantId();
        if (!$companyId) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $cfg = $this->companyConfig($companyId);
        if (!empty($cfg['test_data_until'])) {
            return response()->json([
                'message' => 'Esta empresa ya pasó a producción el ' . $cfg['test_data_until'] . '. No se puede repetir (moverlo de nuevo arriesgaría marcar ventas reales como prueba).',
            ], 409);
        }

        if (empty($cfg['test_data_from'])) {
            $company = DB::table('companies')->where('id', $companyId)->first();
            $cfg['test_data_from'] = $company->created_at ?? now()->toIso8601String();
        }
        $cfg['test_mode'] = false;
        $cfg['test_data_until'] = now()->toIso8601String();
        $this->saveCompanyConfig($companyId, $cfg);

        return response()->json(['ok' => true, 'test_data_from' => $cfg['test_data_from'], 'test_data_until' => $cfg['test_data_until']]);
    }

    /** Conteo por tabla de lo que borraría clear(), sin borrar nada. */
    public function preview(Request $request)
    {
        $companyId = $this->tenantId();
        if (!$companyId) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        [$from, $until, $err] = $this->resolveRange($companyId);
        if ($err) return response()->json(['message' => $err], 422);

        $counts = [];
        $total = 0;
        foreach (self::TABLES_ORDERED as $table) {
            if (!Schema::hasTable($table) || !Schema::hasColumn($table, 'company_id') || !Schema::hasColumn($table, 'created_at')) continue;
            $n = DB::table($table)->where('company_id', $companyId)->whereBetween('created_at', [$from, $until])->count();
            if ($n > 0) {
                $counts[] = ['table' => $table, 'label' => self::LABELS[$table] ?? $table, 'count' => $n];
                $total += $n;
            }
        }

        return response()->json(['from' => $from, 'until' => $until, 'total' => $total, 'tables' => $counts]);
    }

    /** Borra, dentro de una transacción, exactamente lo que preview() mostró. */
    public function clear(Request $request)
    {
        $companyId = $this->tenantId();
        if (!$companyId) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        if ((string) $request->input('confirm') !== 'BORRAR') {
            return response()->json(['message' => 'Escribe BORRAR para confirmar. Esta acción no se puede deshacer.'], 422);
        }

        [$from, $until, $err] = $this->resolveRange($companyId);
        if ($err) return response()->json(['message' => $err], 422);

        $cfg = $this->companyConfig($companyId);
        if (!empty($cfg['test_data_cleared_at'])) {
            return response()->json(['message' => 'Los datos de prueba de esta empresa ya se borraron el ' . $cfg['test_data_cleared_at'] . '.'], 409);
        }

        $deleted = [];
        DB::transaction(function () use ($companyId, $from, $until, &$deleted) {
            foreach (self::TABLES_ORDERED as $table) {
                if (!Schema::hasTable($table) || !Schema::hasColumn($table, 'company_id') || !Schema::hasColumn($table, 'created_at')) continue;
                $n = DB::table($table)->where('company_id', $companyId)->whereBetween('created_at', [$from, $until])->delete();
                if ($n > 0) $deleted[] = ['table' => $table, 'label' => self::LABELS[$table] ?? $table, 'count' => $n];
            }
        });

        $cfg['test_data_cleared_at'] = now()->toIso8601String();
        $this->saveCompanyConfig($companyId, $cfg);

        return response()->json(['ok' => true, 'deleted' => $deleted, 'total' => array_sum(array_column($deleted, 'count'))]);
    }

    /** @return array{0: ?string, 1: ?string, 2: ?string} [from, until, mensaje de error] */
    private function resolveRange(int $companyId): array
    {
        $cfg = $this->companyConfig($companyId);
        if (empty($cfg['test_data_until'])) {
            return [null, null, 'Esta empresa aún no pasó a producción — usa primero "Pasar a producción" en Configuración.'];
        }
        $company = DB::table('companies')->where('id', $companyId)->first();
        $from = $cfg['test_data_from'] ?? ($company->created_at ?? '1970-01-01');
        return [$from, $cfg['test_data_until'], null];
    }
}
