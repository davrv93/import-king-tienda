<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Validator;
use Symfony\Component\HttpFoundation\ParameterBag;

class ProductLotController extends Controller
{
    /** Verifica que el producto exista y pertenezca a la compañía activa. */
    private function assertOwnedProduct($productId): void
    {
        $query = DB::table('products')->where('id', $productId);
        $tenant = app()->has('tenant') ? app('tenant') : null;
        if ($tenant && isset($tenant->id) && Schema::hasColumn('products', 'company_id')) {
            $query->where('company_id', $tenant->id);
        }
        if (! $query->exists()) {
            abort(response()->json(['message' => 'Producto no encontrado o no pertenece a la compañía activa.'], 404));
        }
    }

    /** GET /products/{productId}/lots */
    public function index($productId)
    {
        $this->assertOwnedProduct($productId);

        $lots = DB::table('product_lots')
            ->where('product_id', $productId)
            ->orderByRaw('COALESCE(expiry_date, expiry) asc nulls last')
            ->get();
        return response()->json($lots);
    }

    /** POST /products/{productId}/lots */
    public function store(Request $request, $productId)
    {
        $this->assertOwnedProduct($productId);

        // Los topes salen de la precisión REAL de las columnas: qty decimal(12,3)
        // admite hasta 10^9 y cost/price decimal(10,2) hasta 10^8. Sin estos
        // máximos, tipear de más (o pegar un código de barras en la cantidad)
        // reventaba con un 500 de «numeric field overflow» en la cara del
        // boticario en vez de decirle qué pasó. Pasó 4 veces en producción.
        $request->validate([
            // Sin código lo genera el servidor; un perfume no vence.
            'lot_number'  => 'nullable|string',
            'expiry_date' => 'nullable|date',
            'qty'         => 'required|numeric|min:0|max:999999999',
            'qty_available' => 'nullable|numeric|min:0|max:999999999',
            'cost'        => 'nullable|numeric|min:0|max:99999999',
            'price'       => 'nullable|numeric|min:0|max:99999999',
        ], [
            'qty.max'           => 'La cantidad es demasiado grande. Revisa el número: ¿se coló un código de barras en el campo?',
            'qty_available.max' => 'El disponible es demasiado grande. Revisa el número.',
            'cost.max'          => 'El costo es demasiado grande. Revisa el número.',
            'price.max'         => 'El precio es demasiado grande. Revisa el número.',
        ]);

        try {
            return DB::transaction(function () use ($request, $productId) {
                if (trim((string) $request->input('lot_number')) === '') {
                    $request->merge(['lot_number' => $this->siguienteCodigo($productId)]);
                }
                $payload = $this->payload($request, $productId, true);
                $id = DB::table('product_lots')->insertGetId($payload);
                $this->syncProductStock($productId);
                $this->inventoryMovement($request, 'inventory_initial', $productId, $id, $request->input('lot_number'), (float) $request->input('qty', 0), (float) $request->input('cost', 0), 'product_lot', $id, 'Alta de lote desde catálogo');
                return response()->json(DB::table('product_lots')->where('id', $id)->first(), 201);
            });
        } catch (\Illuminate\Database\QueryException $e) {
            // Lote repetido para el mismo producto (unique product_id+lot). Antes
            // reventaba con 500 «Server Error» y el usuario reintentaba a ciegas
            // (pasó 4 veces seguidas en prod el 22/08). Se responde 422 con la
            // salida correcta: sumarle stock al lote que ya existe.
            if ((string) ($e->errorInfo[0] ?? '') === '23505') {
                $lote = trim((string) $request->input('lot_number'));
                return response()->json([
                    'message' => "El lote «{$lote}» ya existe para este producto. Para agregarle unidades usa «Sumar stock a lote existente».",
                ], 422);
            }
            throw $e;
        }
    }

    /**
     * POST /products/{productId}/lots/bulk — varios lotes en UNA operación.
     *
     * El editor mandaba un POST por lote dentro de un `for`. Con tres lotes son
     * tres viajes, y si el segundo choca contra el índice único el primero ya
     * quedó grabado: el usuario ve un error y, debajo, stock que sí entró. Aquí
     * o entran todos o no entra ninguno, y el stock del producto se recalcula
     * una sola vez al final en lugar de una por lote.
     *
     * Cada fila se procesa con el MISMO `payload()` que el alta de uno solo:
     * se copia la petición y se le cambia el cuerpo, así el lote hereda usuario,
     * empresa y sede exactamente igual que por la vía de siempre.
     */
    public function storeBulk(Request $request, $productId)
    {
        $this->assertOwnedProduct($productId);

        $lotes = $request->input('lots');
        if (! is_array($lotes) || ! $lotes) {
            return response()->json(['message' => 'No llegó ningún lote que guardar.'], 422);
        }
        // Tope defensivo: el editor manda las filas que el usuario ve en
        // pantalla. Un cuerpo con miles de filas no viene de esa pantalla.
        if (count($lotes) > 200) {
            return response()->json(['message' => 'Demasiados lotes en una sola operación (máximo 200).'], 422);
        }

        // Se valida TODO antes de tocar la base: un 422 a mitad de camino
        // dejaría la mitad escrita si no hubiera transacción, y con ella
        // deshace trabajo que ya se sabía inválido desde el principio.
        Validator::make(['lots' => array_values($lotes)], [
            'lots.*.lot_number'    => 'nullable|string',
            'lots.*.expiry_date'   => 'nullable|date',
            'lots.*.qty'           => 'required|numeric|min:0|max:999999999',
            'lots.*.qty_available' => 'nullable|numeric|min:0|max:999999999',
            'lots.*.cost'          => 'nullable|numeric|min:0|max:99999999',
            'lots.*.price'         => 'nullable|numeric|min:0|max:99999999',
        ], [
            'lots.*.qty.max'   => 'La cantidad es demasiado grande. Revisa el número: ¿se coló un código de barras en el campo?',
            'lots.*.cost.max'  => 'El costo es demasiado grande. Revisa el número.',
            'lots.*.price.max' => 'El precio es demasiado grande. Revisa el número.',
        ])->validate();

        try {
            return DB::transaction(function () use ($request, $productId, $lotes) {
                $creados = [];
                foreach (array_values($lotes) as $fila) {
                    if (! is_array($fila)) continue;
                    if (trim((string) ($fila['lot_number'] ?? '')) === '') {
                        $fila['lot_number'] = $this->siguienteCodigo($productId);
                    }
                    // `replace()` NO basta: con un cuerpo JSON, `input()` lee
                    // del saco `json()` y no del de la petición, así que la
                    // copia se habría quedado con los datos del padre —es
                    // decir, con `lots` entero y sin `lot_number`— y cada
                    // lote habría salido vacío. Se cambian los dos sacos.
                    $sub = Request::createFrom($request);
                    $sub->setJson(new ParameterBag($fila));
                    $sub->replace($fila);

                    $id = DB::table('product_lots')->insertGetId($this->payload($sub, $productId, true));
                    $this->inventoryMovement(
                        $sub, 'inventory_initial', $productId, $id,
                        $sub->input('lot_number'), (float) $sub->input('qty', 0), (float) $sub->input('cost', 0),
                        'product_lot', $id, 'Alta de lote desde catálogo'
                    );

                    $creado = (array) DB::table('product_lots')->where('id', $id)->first();
                    $tempId = trim((string) ($fila['temp_id'] ?? ''));
                    if ($tempId !== '') $creado['temp_id'] = mb_substr($tempId, 0, 64);
                    $creados[] = $creado;
                }

                // Una sola vez, con todos los lotes ya dentro.
                $this->syncProductStock($productId);
                $this->refrescarUnitarios($productId);

                return response()->json(['ok' => true, 'created' => count($creados), 'lots' => $creados], 201);
            });
        } catch (\Illuminate\Database\QueryException $e) {
            // Lote repetido (índice único product_id+lot): puede chocar contra
            // uno ya guardado o contra otra fila del mismo envío. En ambos
            // casos no entró nada, y hay que decir CUÁL es para que el usuario
            // sepa qué fila corregir.
            if ((string) ($e->errorInfo[0] ?? '') === '23505') {
                $repetido = $this->loteRepetido($productId, $lotes);
                return response()->json([
                    'message' => $repetido !== ''
                        ? "El lote «{$repetido}» ya existe para este producto (o está dos veces en la lista). No se guardó ninguno; corrige esa fila y vuelve a intentarlo."
                        : 'Uno de los lotes ya existe para este producto. No se guardó ninguno; revisa los números de lote.',
                ], 422);
            }
            throw $e;
        }
    }

    /** Qué número de lote provocó el choque: repetido en la lista o ya en la base. */
    private function siguienteCodigo($productId): string
    {
        $usados = DB::table('product_lots')->where('product_id', $productId)->pluck('lot')
            ->map(fn ($c) => mb_strtoupper((string) $c))->all();
        // Se salta lo ocupado: borrar un lote deja un hueco y el índice único
        // (product_id, lot) no admite repetir.
        $n = count($usados) + 1;
        while (in_array("LOTE-{$n}", $usados, true)) $n++;

        return "LOTE-{$n}";
    }

    private function loteRepetido($productId, array $lotes): string
    {
        $vistos = [];
        foreach ($lotes as $l) {
            $codigo = trim((string) (is_array($l) ? ($l['lot_number'] ?? '') : ''));
            if ($codigo === '') continue;
            if (isset($vistos[$codigo])) return $codigo;
            $vistos[$codigo] = true;
        }
        $existente = DB::table('product_lots')
            ->where('product_id', $productId)
            ->whereIn('lot', array_keys($vistos))
            ->value('lot');

        return (string) ($existente ?? '');
    }

    /** PUT /products/{productId}/lots/{id} */
    public function update(Request $request, $productId, $id)
    {
        $this->assertOwnedProduct($productId);

        try {
            return DB::transaction(function () use ($request, $productId, $id) {
                $old = DB::table('product_lots')
                    ->where('id', $id)
                    ->where('product_id', $productId)
                    ->lockForUpdate()
                    ->first();
                if ($bloqueo = $this->capaDeLoteIngreso($old)) {
                    return $bloqueo;
                }
                if (! $old) {
                    return response()->json(['message' => 'Lote no encontrado.'], 404);
                }

                $data = $this->payload($request, $productId, false);

                // ── Consistencia qty ↔ qty_available (bug «tengo 21 pero el POS
                // valida 19») ──────────────────────────────────────────────────
                // `qty` es el total físico del lote; `qty_available` es lo
                // vendible, y es LA columna que las ventas FEFO validan y
                // descuentan (la venta nunca toca `qty`). Antes este update
                // escribía ambas tal cual llegaban del cliente: un formulario
                // desfasado que mandara qty=21 junto con el qty_available viejo
                // (19) dejaba el lote desincronizado para siempre. Ahora el
                // disponible lo calcula el SERVIDOR: al editar la cantidad total
                // se mueve con el MISMO delta que `qty`, sin caer bajo 0 ni
                // superar qty − reservado − bloqueado.
                $oldQty       = (float) ($old->qty ?? $old->stock ?? 0);
                $oldAvailable = (float) ($old->qty_available ?? $old->stock ?? $oldQty);
                $reserved     = $request->filled('qty_reserved')
                    ? max(0.0, (float) $request->input('qty_reserved'))
                    : max(0.0, (float) ($old->qty_reserved ?? 0));
                $blocked      = max(0.0, (float) ($old->blocked_qty ?? 0));

                $newQty = $request->filled('qty') ? max(0.0, (float) $request->input('qty')) : $oldQty;
                if ($request->filled('qty_available')) {
                    // El disponible es un campo EDITABLE del formulario de lotes
                    // (corrección tras conteo físico): un valor explícito manda,
                    // siempre acotado más abajo a [0, qty − reservado − bloqueado].
                    $newAvailable = (float) $request->input('qty_available');
                } elseif ($request->filled('qty')) {
                    // Solo editaron la cantidad total → el disponible acompaña el delta.
                    $newAvailable = $oldAvailable + ($newQty - $oldQty);
                } else {
                    $newAvailable = $oldAvailable;
                }
                $newAvailable = min(max(0.0, $newAvailable), max(0.0, $newQty - $reserved - $blocked));

                $data['qty']           = $newQty;
                $data['qty_available'] = $newAvailable;
                $data['qty_reserved']  = $reserved;
                // `stock` del lote es espejo del disponible: las ventas bajan
                // ambos a la par (decrementLot), así que aquí quedan iguales.
                $data['stock']         = $newAvailable;
                foreach (['qty', 'qty_available', 'qty_reserved', 'stock'] as $qtyCol) {
                    if (! Schema::hasColumn('product_lots', $qtyCol)) {
                        unset($data[$qtyCol]);
                    }
                }

                DB::table('product_lots')
                    ->where('id', $id)
                    ->where('product_id', $productId)
                    ->update($data);

                $this->syncProductStock($productId);

                // Sin este movimiento, corregir la cantidad con ✎ cambiaba el
                // stock sin dejar rastro y el kardex dejaba de cuadrar.
                $delta = $newAvailable - $oldAvailable;
                if (abs($delta) >= 0.001) {
                    $this->inventoryMovement(
                        $request, 'ajuste_lote', $productId, (int) $id,
                        $request->input('lot_number') ?: ($old->lot_number ?? $old->lot ?? null),
                        $delta, (float) ($old->cost ?? 0), 'product_lot', (int) $id,
                        "Edición del lote: disponible {$oldAvailable} → {$newAvailable}"
                    );
                }

                return response()->json(DB::table('product_lots')->where('id', $id)->first());
            });
        } catch (\Illuminate\Database\QueryException $e) {
            // Renombrar un lote al número de otro lote del mismo producto choca
            // con el unique; mismo aviso claro que en el alta.
            if ((string) ($e->errorInfo[0] ?? '') === '23505') {
                $lote = trim((string) $request->input('lot_number'));
                return response()->json([
                    'message' => "El lote «{$lote}» ya existe para este producto. Para agregarle unidades usa «Sumar stock a lote existente».",
                ], 422);
            }
            throw $e;
        }
    }

    /** DELETE /products/{productId}/lots/{id} */
    public function destroy(Request $request, $productId, $id)
    {
        $this->assertOwnedProduct($productId);

        return DB::transaction(function () use ($request, $productId, $id) {
            $lote = DB::table('product_lots')
                ->where('id', $id)
                ->where('product_id', $productId)
                ->lockForUpdate()
                ->first();
            if ($bloqueo = $this->capaDeLoteIngreso($lote)) {
                return $bloqueo;
            }

            DB::table('product_lots')
                ->where('id', $id)
                ->where('product_id', $productId)
                ->delete();

            $this->syncProductStock($productId);

            // Lo que quedaba disponible sale del stock: el kardex tiene que verlo.
            $resto = (float) ($lote->qty_available ?? 0);
            if ($lote && $resto > 0) {
                $this->inventoryMovement(
                    $request, 'ajuste_lote', $productId, null, $lote->lot_number ?? $lote->lot ?? null,
                    -$resto, (float) ($lote->cost ?? 0), 'product_lot', (int) $id, 'Lote eliminado'
                );
            }

            return response()->json(['deleted' => true]);
        });
    }

    /**
     * POST /products/{productId}/lots/{id}/toggle-block
     * Deshabilita (o vuelve a habilitar) un lote del punto de venta bajo un
     * motivo, con opción de adjuntar un PDF de evidencia. Al bloquear se pone
     * status='bloqueado' y quality_status='observado' — valores que ya excluyen
     * syncProductStock() y el FEFO de ventas —, así el lote deja de venderse
     * pero otros lotes del mismo producto siguen disponibles.
     */
    public function toggleBlock(Request $request, $productId, $id)
    {
        $this->assertOwnedProduct($productId);

        $lot = DB::table('product_lots')->where('id', $id)->where('product_id', $productId)->first();
        if (! $lot) {
            return response()->json(['message' => 'Lote no encontrado.'], 404);
        }

        $block = $request->boolean('block', true);
        $reason = trim((string) $request->input('reason', ''));
        if ($block && $reason === '') {
            return response()->json(['message' => 'Indica el motivo para deshabilitar el lote.'], 422);
        }

        $data = ['updated_at' => now()];
        if (Schema::hasColumn('product_lots', 'status')) {
            $data['status'] = $block ? 'bloqueado' : 'ok';
        }
        if (Schema::hasColumn('product_lots', 'quality_status')) {
            $data['quality_status'] = $block ? 'observado' : 'aprobado';
        }
        if (Schema::hasColumn('product_lots', 'quarantine_reason')) {
            $data['quarantine_reason'] = $block ? $reason : null;
        }

        // Adjuntar evidencia PDF (opcional) a MinIO privado, namespaced por
        // compañía. Si el bucket S3 falla, cae a disco local para no perder el
        // archivo ni bloquear la operación.
        if ($block && $request->hasFile('evidence') && Schema::hasColumn('product_lots', 'evidence_path')) {
            $file = $request->file('evidence');
            $tenant = app()->has('tenant') ? app('tenant') : null;
            $companyId = $tenant->id ?? 'sin-compania';
            $safeName = preg_replace('/[^A-Za-z0-9._-]/', '_', $file->getClientOriginalName() ?: 'evidencia.pdf');
            $key = 'lot-evidence/' . $companyId . '/' . $id . '/' . date('Ymd-His') . '-' . $safeName;
            try {
                Storage::disk('s3')->put($key, file_get_contents($file->getRealPath()));
                $data['evidence_path'] = $key;
            } catch (\Throwable $e) {
                Log::warning('toggleBlock evidence upload s3 falló, usando local: ' . $e->getMessage());
                Storage::disk('local')->put($key, file_get_contents($file->getRealPath()));
                $data['evidence_path'] = $key;
            }
        }

        DB::table('product_lots')->where('id', $id)->update($data);
        $this->syncProductStock($productId);

        return response()->json(DB::table('product_lots')->where('id', $id)->first());
    }

    /**
     * GET /products/{productId}/lots/{id}/evidence
     * Sirve el PDF de evidencia desde el bucket privado (mismo patrón que el
     * PDF de alertas DIGEMID). No es una URL pública.
     */
    public function evidence($productId, $id)
    {
        $this->assertOwnedProduct($productId);

        $lot = DB::table('product_lots')->where('id', $id)->where('product_id', $productId)->first();
        if (! $lot || empty($lot->evidence_path)) {
            return response()->json(['message' => 'Este lote no tiene evidencia adjunta.'], 404);
        }

        $path = $lot->evidence_path;
        foreach (['s3', 'local'] as $disk) {
            try {
                if (Storage::disk($disk)->exists($path)) {
                    $binary = Storage::disk($disk)->get($path);
                    $filename = 'evidencia-lote-' . ($lot->lot_number ?: $lot->lot ?: $id) . '.pdf';
                    $filename = str_replace('"', '', $filename);
                    return response($binary, 200, [
                        'Content-Type' => 'application/pdf',
                        'Content-Disposition' => 'inline; filename="' . $filename . '"',
                    ]);
                }
            } catch (\Throwable $e) {
                Log::warning('evidence() disco ' . $disk . ': ' . $e->getMessage());
            }
        }

        return response()->json(['message' => 'La evidencia ya no está disponible en el almacenamiento.'], 404);
    }

    /**
     * POST /products/{productId}/lots/{id}/receipt
     * Registra el RUC del proveedor y/o adjunta el comprobante de pago
     * (factura/boleta PDF) del ingreso de este lote. Ambos campos son
     * opcionales e independientes: se puede mandar solo el RUC, solo el
     * archivo, o ambos juntos.
     */
    public function uploadReceipt(Request $request, $productId, $id)
    {
        $this->assertOwnedProduct($productId);

        $lot = DB::table('product_lots')->where('id', $id)->where('product_id', $productId)->first();
        if (! $lot) {
            return response()->json(['message' => 'Lote no encontrado.'], 404);
        }

        $data = ['updated_at' => now()];

        if ($request->filled('supplier_ruc') && Schema::hasColumn('product_lots', 'supplier_ruc')) {
            $ruc = preg_replace('/\D+/', '', (string) $request->input('supplier_ruc'));
            if (strlen($ruc) !== 11) {
                return response()->json(['message' => 'El RUC debe tener 11 dígitos.'], 422);
            }
            $data['supplier_ruc'] = $ruc;
        }

        if ($request->hasFile('receipt') && Schema::hasColumn('product_lots', 'receipt_path')) {
            $file = $request->file('receipt');
            $tenant = app()->has('tenant') ? app('tenant') : null;
            $companyId = $tenant->id ?? 'sin-compania';
            $safeName = preg_replace('/[^A-Za-z0-9._-]/', '_', $file->getClientOriginalName() ?: 'comprobante.pdf');
            $key = 'lot-receipts/' . $companyId . '/' . $id . '/' . date('Ymd-His') . '-' . $safeName;
            try {
                Storage::disk('s3')->put($key, file_get_contents($file->getRealPath()));
                $data['receipt_path'] = $key;
            } catch (\Throwable $e) {
                Log::warning('uploadReceipt s3 falló, usando local: ' . $e->getMessage());
                Storage::disk('local')->put($key, file_get_contents($file->getRealPath()));
                $data['receipt_path'] = $key;
            }
        }

        if (count($data) === 1) {
            return response()->json(['message' => 'Indica un RUC (11 dígitos) o adjunta el comprobante de pago.'], 422);
        }

        DB::table('product_lots')->where('id', $id)->update($data);

        return response()->json(DB::table('product_lots')->where('id', $id)->first());
    }

    /**
     * GET /products/{productId}/lots/{id}/receipt
     * Sirve el comprobante de pago desde el bucket privado.
     */
    /**
     * DELETE /products/{productId}/lots/{id}/receipt
     * Quita el comprobante de pago del lote: borra el archivo (S3 o local) y
     * limpia receipt_path. Antes, un PDF equivocado se quedaba pegado al lote
     * para siempre; solo se podía reemplazar subiendo otro.
     */
    public function deleteReceipt($productId, $id)
    {
        $this->assertOwnedProduct($productId);

        $lot = DB::table('product_lots')->where('id', $id)->where('product_id', $productId)->first();
        if (! $lot) {
            return response()->json(['message' => 'Lote no encontrado.'], 404);
        }
        if (empty($lot->receipt_path)) {
            return response()->json(['message' => 'Este lote no tiene comprobante adjunto.'], 404);
        }
        foreach (['s3', 'local'] as $disk) {
            try {
                if (Storage::disk($disk)->exists($lot->receipt_path)) Storage::disk($disk)->delete($lot->receipt_path);
            } catch (\Throwable $e) {
                Log::warning("deleteReceipt {$disk} falló: " . $e->getMessage());
            }
        }
        DB::table('product_lots')->where('id', $id)->update(['receipt_path' => null, 'updated_at' => now()]);

        return response()->json(['ok' => true, 'id' => (int) $id]);
    }

    public function receipt($productId, $id)
    {
        $this->assertOwnedProduct($productId);

        $lot = DB::table('product_lots')->where('id', $id)->where('product_id', $productId)->first();
        if (! $lot || empty($lot->receipt_path)) {
            return response()->json(['message' => 'Este lote no tiene comprobante de pago adjunto.'], 404);
        }

        $path = $lot->receipt_path;
        foreach (['s3', 'local'] as $disk) {
            try {
                if (Storage::disk($disk)->exists($path)) {
                    $binary = Storage::disk($disk)->get($path);
                    $filename = 'comprobante-lote-' . ($lot->lot_number ?: $lot->lot ?: $id) . '.pdf';
                    $filename = str_replace('"', '', $filename);
                    return response($binary, 200, [
                        'Content-Type' => 'application/pdf',
                        'Content-Disposition' => 'inline; filename="' . $filename . '"',
                    ]);
                }
            } catch (\Throwable $e) {
                Log::warning('receipt() disco ' . $disk . ': ' . $e->getMessage());
            }
        }

        return response()->json(['message' => 'El comprobante ya no está disponible en el almacenamiento.'], 404);
    }

    private function payload(Request $request, $productId, $isCreate): array
    {
        $qty = (float) $request->input('qty', 0);
        // El disponible NACE igual a la cantidad total (o menor si el cliente
        // manda un qty_available explícito, p.ej. una migración que importa un
        // lote con parte ya vendida); nunca negativo ni por encima de `qty`.
        // En el UPDATE estos cuatro campos se recalculan en update() con la
        // regla del delta — aquí solo importa el alta.
        $qtyAvailable = min(max(0.0, (float) $request->input('qty_available', $qty)), max(0.0, $qty));
        $lotNumber = $request->input('lot_number');
        $expiryDate = $request->input('expiry_date') ?: null;
        $data = [
            'product_id'           => $productId,
            'lot'                  => $lotNumber,
            'lot_number'           => $lotNumber,
            'batch_code'           => $request->input('batch_code', $lotNumber),
            'manufacturing_date'   => $request->input('manufacturing_date') ?: null,
            'expiry'               => $expiryDate,
            'expiry_date'          => $expiryDate,
            // `stock` del lote es espejo del disponible (las ventas descuentan
            // qty_available y stock a la par), no del total físico.
            'stock'                => $qtyAvailable,
            'qty'                  => $qty,
            'qty_available'        => $qtyAvailable,
            'qty_reserved'         => max(0.0, (float) $request->input('qty_reserved', 0)),
            'cost'                 => (float) $request->input('cost', 0),
            'price'                => (float) $request->input('price', 0),
            // Trazabilidad de ubicación: un lote nuevo sin ubicación hereda la
            // del PRODUCTO (la que el usuario definió al crearlo/editarlo) —
            // así el lote nace alineado y solo se cambia cuando de verdad
            // vive en otro sitio. Aplica también a lotes creados por compras.
            'location'             => trim((string) $request->input('location', '')) !== ''
                ? $request->input('location')
                : ($isCreate ? DB::table('products')->where('id', $productId)->value('location') : $request->input('location')),
            'temperature_received' => $request->input('temperature_received') ? (float) $request->input('temperature_received') : null,
            'quality_status'       => $request->input('quality_status', 'aprobado'),
            'status'               => $request->input('status', 'ok'),
            'notes'                => $request->input('notes'),
            'supplier_ruc'         => $request->filled('supplier_ruc') ? preg_replace('/\D+/', '', (string) $request->input('supplier_ruc')) : null,
            'purchase_order_id'    => $request->input('purchase_order_id') ?: null,
            'updated_at'           => now(),
        ];
        // Campos del rubro frigorífico: solo se escriben si vienen en la request,
        // para no nulificar la cámara/certificado en un update parcial (p.ej. al
        // editar solo el costo). El filtro de columnas de abajo los descarta si
        // la tabla no los tiene (otros rubros).
        foreach (['camara', 'sanitary_cert', 'remision_guide', 'vehicle_plate'] as $fgCol) {
            if ($request->filled($fgCol)) $data[$fgCol] = (string) $request->input($fgCol);
        }
        if ($request->filled('peso_kg')) $data['peso_kg'] = (float) $request->input('peso_kg');
        if ($isCreate) { $data['created_at'] = now(); }
        foreach (array_keys($data) as $key) {
            if (! Schema::hasColumn('product_lots', $key)) { unset($data[$key]); }
        }
        // El lote HEREDA la empresa de su producto. Sin esto quedaba en NULL y
        // las alertas del dashboard —que filtran por company_id— nunca veían
        // los lotes creados desde el catálogo: medicamentos por vencer que no
        // se avisaban. Solo los que entraban por Compras traían empresa.
        if (Schema::hasColumn('product_lots', 'company_id')) {
            $data['company_id'] = DB::table('products')->where('id', $productId)->value('company_id');
        }

        return $data;
    }

    /** Sincroniza stock total del producto sumando lotes disponibles y no bloqueados */
    /**
     * Recalcula products.unit_price / unit_cost con la regla tope.
     *
     * FALTABA, y `storeBulk()` la llamaba: guardar lotes en bloque contestaba
     * «Server Error» con un BadMethodCallException, porque `Controller::__call`
     * de Laravel es lo que atiende un método que no existe. Se vio en
     * emanuelpharma el 21-09-2026 al guardar el primer lote de un producto
     * nuevo.
     *
     * Va envuelta en try/catch y no decide nada por su cuenta:
     * PrecioUnitario::aplicar() no escribe una línea si la app no está
     * instalada en esa empresa. Un fallo aquí no puede tumbar el alta de un
     * lote, que es el dato que de verdad importa.
     */
    private function refrescarUnitarios($productId): void
    {
        try {
            app(\App\Services\PrecioUnitario::class)->aplicar((int) $productId);
        } catch (\Throwable $e) {
            Log::warning("PrecioUnitario: no se pudo recalcular el producto {$productId}: " . $e->getMessage());
        }
    }

    /**
     * Una capa que pertenece a un lote de ingreso (PEPS) no se edita ni se borra
     * desde aquí: su saldo solo cambia con un movimiento del lote (venta, merma,
     * ajuste), que deja rastro en el kardex. Ver LoteIngresoController.
     */
    private function capaDeLoteIngreso($capa)
    {
        if (! $capa || empty($capa->lote_ingreso_id ?? null)) {
            return null;
        }
        $codigo = DB::table('lotes_ingreso')->where('id', $capa->lote_ingreso_id)->value('codigo');

        return response()->json([
            'message' => "Este stock pertenece al lote {$codigo}. Cambia las cantidades desde Inventario → Lotes (Agregar stock, Merma o Ajuste) para que quede en el historial.",
        ], 422);
    }

    private function syncProductStock($productId): void
    {
        $col = Schema::hasColumn('product_lots', 'qty_available') ? 'qty_available' : (Schema::hasColumn('product_lots', 'stock') ? 'stock' : 'qty');
        $total = DB::table('product_lots')
            ->where('product_id', $productId)
            ->where(function ($q) {
                $q->whereNull('status')->orWhereNotIn('status', ['cuarentena','bloqueado','digemid','rechazado']);
            })
            ->where(function ($q) {
                $q->whereNull('quality_status')->orWhereNotIn('quality_status', ['cuarentena','rechazado']);
            })
            ->sum($col);

        DB::table('products')
            ->where('id', $productId)
            ->update(['stock' => round((float) $total, 3), 'updated_at' => now()]);
    }

    private function inventoryMovement(Request $request, $type, $productId, $lotId, $lot, $qty, $unitCost, $sourceType, $sourceId, $notes): void
    {
        if (! Schema::hasTable('inventory_movements')) { return; }
        DB::table('inventory_movements')->insert([
            'product_id' => $productId,
            'product_lot_id' => $lotId,
            'lot' => $lot,
            'type' => $type,
            'qty' => $qty,
            'unit_cost' => $unitCost,
            'unit_price' => 0,
            'source_type' => $sourceType,
            'source_id' => $sourceId,
            'user_id' => $request->attributes->get('oauth_user_id') ?: optional($request->user())->id ?: 1,
            'notes' => $notes,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }
}
