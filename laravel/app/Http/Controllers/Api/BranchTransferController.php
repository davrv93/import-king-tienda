<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Branch;
use App\Services\SunatGreService;
use App\Support\BelongsToBranch;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * BranchTransferController — traspasos de stock entre sucursales con
 * integración opcional de Guía de Remisión Electrónica (GRE, tipo 09).
 *
 * Flujo:
 *  1. Valida stock suficiente en origen
 *  2. Crea registro de traspaso
 *  3. Actualiza stock (decrementa origen, incrementa destino)
 *  4. Si generate_gre=true → crea GRE en sale_deliveries_advanced y envía a SUNAT
 */
class BranchTransferController extends Controller
{
    use BelongsToBranch;

    private function companyId(): ?int
    {
        if (app()->has('tenant') && app('tenant')) return (int) (app('tenant')->id ?? 0) ?: null;
        return optional(auth()->user())->company_id;
    }

    /** POST /branches/transfer — crear traspaso de stock entre sucursales. */
    public function store(Request $request)
    {
        $tid = $this->companyId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $request->validate([
            'from_branch_id' => 'required|integer|exists:branches,id',
            'to_branch_id' => 'required|integer|exists:branches,id',
            'items' => 'required|array|min:1',
            'items.*.product_id' => 'required|integer',
            'items.*.qty' => 'required|numeric|min:0.01',
            'items.*.lot' => 'nullable|string',
            'notes' => 'nullable|string|max:500',
            'generate_gre' => 'nullable|boolean',
            'gre_series' => 'nullable|string|max:10',
        ]);

        $fromId = $request->input('from_branch_id');
        $toId = $request->input('to_branch_id');

        if ($fromId === $toId) {
            return response()->json(['message' => 'La sucursal de origen y destino no pueden ser la misma.'], 422);
        }

        // Verificar que ambas pertenezcan a la empresa
        $from = Branch::where('id', $fromId)->where('company_id', $tid)->first();
        $to = Branch::where('id', $toId)->where('company_id', $tid)->first();
        if (! $from || ! $to) {
            return response()->json(['message' => 'Sucursal de origen o destino no encontrada.'], 404);
        }

        if (! $from->is_active || ! $to->is_active) {
            return response()->json(['message' => 'Ambas sucursales deben estar activas.'], 422);
        }

        // Si genera GRE, verificar credenciales
        $generateGre = $request->boolean('generate_gre', false);
        if ($generateGre) {
            if (! $from->sunat_establecimiento || ! $to->sunat_establecimiento) {
                return response()->json([
                    'message' => 'Para generar GRE, ambas sucursales deben tener código de establecimiento SUNAT configurado.',
                ], 422);
            }
            $company = DB::table('companies')->where('id', $tid)->first();
            if (empty($company->sunat_gre_client_id)) {
                return response()->json([
                    'message' => 'La empresa no tiene credenciales GRE configuradas. Ve a Ajustes → SUNAT.',
                ], 422);
            }
        }

        $items = $request->input('items');
        $result = DB::transaction(function () use ($tid, $from, $to, $fromId, $toId, $items, $generateGre, $request) {
            // 1. Validar stock suficiente en ORIGEN.
            //     Con pivote (FASE 6): la validación es POR SUCURSAL — esto es
            //     lo que hace real al traspaso (antes miraba los lotes globales
            //     de toda la empresa y el movimiento era puramente cosmético).
            //     Sin pivote (instancia sin migrar): cae a los lotes globales,
            //     comportamiento de siempre.
            //     Se bloquean las filas pivote en ORDEN GLOBAL FIJO (sucursal
            //     menor primero) para que dos traspasos concurrentes nunca
            //     se bloqueen en círculo (deadlock).
            $hasPivot = Schema::hasTable('product_stock');
            $stockErrors = [];
            $needByProduct = [];
            foreach ($items as $item) {
                $pid = (int) $item['product_id'];
                $needByProduct[$pid] = ($needByProduct[$pid] ?? 0) + (float) $item['qty'];
            }

            if ($hasPivot) {
                $locked = [];
                foreach ([min($fromId, $toId), max($fromId, $toId)] as $bid) {
                    $locked[$bid] = DB::table('product_stock')
                        ->where('company_id', $tid)
                        ->where('branch_id', $bid)
                        ->whereIn('product_id', array_keys($needByProduct))
                        ->lockForUpdate()->get()->keyBy('product_id');
                }
                $origen = $locked[$fromId];
                foreach ($needByProduct as $pid => $needQty) {
                    $available = (float) ($origen[$pid]->stock ?? 0);
                    if ($available + 0.0001 < $needQty) {
                        $productName = DB::table('products')->where('id', $pid)->value('name') ?? "ID {$pid}";
                        $stockErrors[] = "{$productName}: disponible en {$from->code} {$available}, solicitado {$needQty}";
                    }
                }
            } else {
                foreach ($items as $item) {
                    $pid = (int) $item['product_id'];
                    $qty = (float) $item['qty'];
                    $lot = $item['lot'] ?? null;

                    if (Schema::hasTable('product_lots')) {
                        $query = DB::table('product_lots')
                            ->where('company_id', $tid)
                            ->where('product_id', $pid);
                        if ($lot) $query->where('lot_number', $lot);

                        $available = (float) $query->sum('quantity');
                        if ($available < $qty) {
                            $productName = DB::table('products')->where('id', $pid)->value('name') ?? "ID {$pid}";
                            $stockErrors[] = "{$productName}: disponible {$available}, solicitado {$qty}";
                        }
                    }
                }
            }
            if ($stockErrors) {
                return ['ok' => false, 'message' => 'Stock insuficiente: ' . implode('; ', $stockErrors)];
            }

            // 2. Crear registro de traspaso (usar inventory_transfers si existe).
            //     Defensivo: el esquema de la tabla varía por instancia (local no
            //     tiene from_location/to_location, otras tienen), así que se
            //     envían claves candidatas y solo se escriben las que existen.
            $transferId = null;
            if (Schema::hasTable('inventory_transfers')) {
                $tCols = Schema::getColumnListing('inventory_transfers');
                $uid = auth()->id();
                $transferRow = array_intersect_key([
                    'company_id' => $tid,
                    'code' => 'TRS-' . strtoupper(substr((string) uniqid(), -8)),
                    'from_location' => $from->code,
                    'to_location' => $to->code,
                    'from_branch_id' => $fromId,
                    'to_branch_id' => $toId,
                    'status' => 'completed',
                    'created_by' => $uid,
                    'user_id' => $uid,
                    'notes' => $request->input('notes'),
                    'created_at' => now(),
                    'updated_at' => now(),
                ], array_flip($tCols));
                $transferId = DB::table('inventory_transfers')->insertGetId($transferRow);

                foreach ($items as $item) {
                    $cols = Schema::getColumnListing('inventory_transfer_items');
                    // Esquemas variados: qty/quantity, lot/lot_number.
                    $row = array_intersect_key([
                        'transfer_id' => $transferId,
                        'product_id' => (int) $item['product_id'],
                        'qty' => (float) $item['qty'],
                        'quantity' => (float) $item['qty'],
                        'lot' => $item['lot'] ?? null,
                        'lot_number' => $item['lot'] ?? null,
                        'created_at' => now(),
                        'updated_at' => now(),
                    ], array_flip($cols));
                    DB::table('inventory_transfer_items')->insert($row);
                }
            }

            // 3. Mover stock entre pivotes (FASE 6).
            //     SOLO product_stock: los LOTES quedan intactos — son globales
            //     por empresa (FEFO, caducidad, valorización). Tocarlos aquí era
            //     el bug original: se descontaban y volvían a subir LAS MISMAS
            //     filas (neto cero) y se rompía SUM(pivot) == SUM(lotes).
            //     Las filas ya vienen bloqueadas desde la validación.
            foreach ($needByProduct as $pid => $qty) {
                self::subBranchStock($tid, $fromId, $pid, $qty);
                self::addBranchStock($tid, $toId, $pid, $qty);
            }

            // 4. Kardex: una pata de salida y una de ingreso por ítem
            //     (global por empresa, igual que los lotes). Esquemas variados:
            //     qty/quantity y con o sin columna reference (aquí el texto va
            //     en notes). Antes las cantidades se perdían en silencio.
            if (Schema::hasTable('inventory_movements')) {
                $mCols = Schema::getColumnListing('inventory_movements');
                foreach ($items as $item) {
                    $pid = (int) $item['product_id'];
                    $qty = (float) $item['qty'];
                    $lot = $item['lot'] ?? null;
                    $ref = "Traspaso {$from->code} → {$to->code}" . ($transferId ? " #{$transferId}" : '');
                    foreach ([[-1.0, 'salida'], [1.0, 'ingreso']] as [$sign, $dir]) {
                        $notesTxt = trim((string) $request->input('notes'));
                        $movement = array_intersect_key([
                            'company_id' => $tid,
                            'product_id' => $pid,
                            'type' => 'transfer',
                            'qty' => $sign * $qty,
                            'quantity' => $sign * $qty,
                            'reference' => $ref . " ({$dir})",
                            'notes' => trim($ref . " ({$dir})" . ($notesTxt !== '' ? " · {$notesTxt}" : '')),
                            'user_id' => auth()->id(),
                            'created_at' => now(),
                            'updated_at' => now(),
                        ], array_flip($mCols));
                        DB::table('inventory_movements')->insert($movement);
                    }
                }
            }

            // 5. Generar GRE si se solicita
            $greResult = null;
            if ($generateGre) {
                $greResult = $this->crearGre($tid, $from, $to, $items, $request);
            }

            return [
                'ok' => true,
                'transfer_id' => $transferId,
                'message' => $generateGre
                    ? ($greResult['ok'] ? 'Traspaso registrado y GRE enviada a SUNAT.' : 'Traspaso registrado. GRE no se pudo enviar: ' . ($greResult['message'] ?? 'error desconocido'))
                    : 'Traspaso registrado. Stock actualizado.',
                'gre' => $greResult,
            ];
        });

        return response()->json($result, $result['ok'] ? 201 : 422);
    }

    /** GET /branches/transfers — historial de traspasos. */
    public function index(Request $request)
    {
        $tid = $this->companyId();
        if (! $tid) return response()->json(['transfers' => []]);

        $transfers = collect();
        if (Schema::hasTable('inventory_transfers')) {
            // Se devuelven ya resueltos los nombres de sucursal y el número de
            // ítems: la pantalla mostraba «from_branch_id: 3», que no le dice
            // nada a nadie, y resolverlo a base de una petición por fila
            // convierte una lista de cien traspasos en cien peticiones.
            $q = DB::table('inventory_transfers as t')
                ->where('t.company_id', $tid)
                ->orderByDesc('t.id')
                ->limit(100);

            $sel = ['t.*'];
            if (Schema::hasTable('branches')) {
                $q->leftJoin('branches as bo', 'bo.id', '=', 't.from_branch_id')
                  ->leftJoin('branches as bd', 'bd.id', '=', 't.to_branch_id');
                $sel[] = 'bo.name as from_branch_name';
                $sel[] = 'bo.code as from_branch_code';
                $sel[] = 'bd.name as to_branch_name';
                $sel[] = 'bd.code as to_branch_code';
            }
            if (Schema::hasTable('inventory_transfer_items')) {
                $sel[] = DB::raw('(select count(*) from inventory_transfer_items i where i.transfer_id = t.id) as items_count');
            }

            $transfers = $q->get($sel);
        }

        return response()->json(['transfers' => $transfers]);
    }

    /** GET /branches/{id}/guias — GREs generadas desde/hacia esa sucursal. */
    public function guias(Request $request, $id)
    {
        $tid = $this->companyId();
        if (! $tid) return response()->json(['guias' => []]);

        $branch = Branch::where('id', $id)->where('company_id', $tid)->first();
        if (! $branch) return response()->json(['message' => 'Sucursal no encontrada.'], 404);

        if (! Schema::hasTable('sale_deliveries_advanced')) {
            return response()->json(['guias' => []]);
        }

        $guias = DB::table('sale_deliveries_advanced')
            ->where('company_id', $tid)
            ->where('document_type', 'guia_remision')
            ->where(function ($q) use ($branch) {
                $q->where('company_branch_origin', $branch->sunat_establecimiento)
                  ->orWhere('company_branch_dest', $branch->sunat_establecimiento);
            })
            ->orderByDesc('id')
            ->limit(100)
            ->get([
                'id', 'code', 'series', 'correlative', 'receiver_name',
                'sunat_status', 'motivo_traslado', 'created_at',
                'company_branch_origin', 'company_branch_dest',
            ]);

        return response()->json(['guias' => $guias]);
    }

    /** GET /branches/guias/pending — GREs pendientes de envío. */
    public function guiasPendientes(Request $request)
    {
        $tid = $this->companyId();
        if (! $tid || ! Schema::hasTable('sale_deliveries_advanced')) {
            return response()->json(['pending' => []]);
        }

        $pending = DB::table('sale_deliveries_advanced')
            ->where('company_id', $tid)
            ->where('document_type', 'guia_remision')
            ->where('sunat_status', 'pendiente_envio')
            ->orderByDesc('id')
            ->get(['id', 'code', 'series', 'correlative', 'receiver_name', 'created_at']);

        return response()->json(['pending' => $pending]);
    }

    /**
     * Crear GRE (guía de remisión) a partir de un traspaso entre sucursales.
     * Delega al GuiaRemisionController existente o crea directamente.
     */
    private function crearGre(int $companyId, Branch $from, Branch $to, array $items, Request $request): array
    {
        if (! Schema::hasTable('sale_deliveries_advanced')) {
            return ['ok' => false, 'message' => 'Módulo de guías no disponible.'];
        }

        $company = DB::table('companies')->where('id', $companyId)->first();
        $ruc = preg_replace('/\D/', '', (string) ($company->ruc ?? ''));

        // Buscar serie de guía de remisión
        $serie = $request->input('gre_series', 'T001');
        $corr = 1;
        $seriesId = null;

        if (Schema::hasTable('document_series')) {
            // Sólo series de la empresa, y el mismo desempate que el resto de
            // la emisión: antes, sin segundo criterio, la T001 con RUC NULL de
            // OTRA empresa podía ganarle a la propia (auditoría 26-09-2026).
            $s = \App\Support\AislamientoEmpresa::propiasOLegado(DB::table('document_series'), 'document_series', null, $companyId)
                ->where('active', true)
                ->where('document_type', 'guia_remision')
                ->where(fn ($q) => $q->where('company_ruc', $ruc)->orWhereNull('company_ruc'))
                ->orderByDesc('is_default')
                ->orderByRaw('case when company_ruc is null then 0 else 1 end desc')
                ->orderBy('id')
                ->lockForUpdate()
                ->first();
            if ($s) {
                $serie = strtoupper($s->series);
                $corr = max(1, (int) $s->next_number);
                $seriesId = $s->id;
                DB::table('document_series')->where('id', $s->id)->update([
                    'next_number' => $corr + 1,
                    'last_issued_at' => now(),
                    'updated_at' => now(),
                ]);
            }
        }

        // Obtener datos de las sucursales
        $ubigeoPartida = $from->ubigeo ?? ($company->ubigeo ?? '');
        $dirPartida = $from->address ?? ($company->direccion ?? '');
        $ubigeoLlegada = $to->ubigeo ?? ($ubigeoPartida);
        $dirLlegada = $to->address ?? '';

        // Construir ítems para la GRE
        $greItems = [];
        foreach ($items as $item) {
            $pid = (int) $item['product_id'];
            $productName = DB::table('products')->where('id', $pid)->value('name') ?? "Producto #{$pid}";
            $greItems[] = [
                'codigo' => (string) $pid,
                'descripcion' => $productName,
                'unidad' => 'NIU',
                'cantidad' => (float) $item['qty'],
            ];
        }

        $code = $serie . '-' . str_pad((string) $corr, 6, '0', STR_PAD_LEFT);

        $data = [
            'company_id' => $companyId,
            'code' => $code,
            'carrier' => 'Transporte privado',
            'status' => 'por_preparar',
            'document_type' => 'guia_remision',
            'document_series_id' => $seriesId,
            'series' => $serie,
            'correlative' => $corr,
            'company_ruc' => $ruc,
            'sunat_status' => 'pendiente_envio',
            'company_branch_origin' => $from->sunat_establecimiento,
            'company_branch_dest' => $to->sunat_establecimiento,
            'receiver_name' => "[Destino] {$to->name}",
            'receiver_document' => $ruc,
            'motivo_traslado' => '04',
            'descripcion_motivo' => "Traspaso interno {$from->code} → {$to->code}",
            'modalidad_traslado' => '02',
            'fecha_traslado' => now()->toDateString(),
            'peso_total' => 0,
            'unidad_peso' => 'KGM',
            'partida_ubigeo' => $ubigeoPartida,
            'partida_direccion' => $dirPartida,
            'llegada_ubigeo' => $ubigeoLlegada,
            'llegada_direccion' => $dirLlegada,
            'observaciones' => $request->input('notes', "Traspaso entre sucursales {$from->code} → {$to->code}"),
            'created_at' => now(),
            'updated_at' => now(),
        ];

        // Filtrar a columnas que existen
        $cols = Schema::getColumnListing('sale_deliveries_advanced');
        $data = array_intersect_key($data, array_flip($cols));

        if (Schema::hasColumn('sale_deliveries_advanced', 'items_json')) {
            $data['items_json'] = json_encode($greItems, JSON_UNESCAPED_UNICODE);
        }

        $guiaId = DB::table('sale_deliveries_advanced')->insertGetId($data);

        // Intentar enviar a SUNAT
        try {
            $greService = app(SunatGreService::class);
            $resultado = $greService->emitir((int) $guiaId, ['company_id' => $companyId]);
            return [
                'ok' => $resultado['ok'] ?? false,
                'guia_id' => $guiaId,
                'code' => $code,
                'sunat_status' => $resultado['estado'] ?? 'pendiente_envio',
                'ticket' => $resultado['ticket'] ?? null,
                'message' => $resultado['mensaje'] ?? ($resultado['ok'] ? 'GRE enviada.' : 'Error al enviar GRE.'),
            ];
        } catch (\Throwable $e) {
            return [
                'ok' => false,
                'guia_id' => $guiaId,
                'code' => $code,
                'sunat_status' => 'pendiente_envio',
                'message' => 'GRE creada pero no se pudo enviar: ' . $e->getMessage(),
            ];
        }
    }
}
