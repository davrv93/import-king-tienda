<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Plan micro — Compras: funciones 118, 127, 123 y 124.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 1. EL ARREGLO: de qué compra vino el lote
 * ─────────────────────────────────────────────────────────────────────────────
 * `product_lots.purchase_order_id` estaba declarado en la migración
 * 2026_06_22_000700 DENTRO de un `if (!Schema::hasTable('product_lots'))`. Como
 * la tabla ya la había creado 2026_06_22_000300, ese bloque nunca corrió: en las
 * bases reales la columna NO EXISTE (verificado en el pod micro). Y donde sí
 * existe, ningún código la escribe.
 *
 * Consecuencia: al recibir mercadería se pierde de qué orden y de qué proveedor
 * vino cada lote. Sin ese dato la función 124 («qué se puede devolver») no puede
 * saber a quién devolver, y adivinarlo por el producto sería inventar.
 *
 * Aquí se crean las columnas y se rellenan hacia atrás cruzando
 * purchase_receipt_items → purchase_receipts → purchase_orders (y, como
 * respaldo, purchase_order_items para las compras que no pasaron por recepción).
 * El backfill NUNCA adivina: solo escribe cuando el cruce producto+lote da
 * exactamente una orden.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 2. Función 118 — foto al recibir
 * ─────────────────────────────────────────────────────────────────────────────
 * `purchase_document_attachments` y `POST /purchases/attachments` ya existen y se
 * reutilizan tal cual. Lo que faltaba para que la foto quede unida a los cuatro
 * datos (orden, proveedor, factura, responsable) era la factura y el responsable
 * EN LA RECEPCIÓN: hoy la factura vive a nivel orden (`purchase_orders.invoice`)
 * y el responsable solo como texto libre en `purchase_quality_checks.inspector`.
 * Se agregan `invoice` y `received_by` a `purchase_receipts`.
 *
 * También se le agrega `company_id`: la tabla nunca entró en
 * 2026_07_01_000002_add_company_id_to_all_tables (ahí figura un fantasma
 * llamado `purchase_receptions`), así que hoy no tiene scope de tenant propio y
 * solo se puede filtrar por la orden. Nullable + backfill desde la orden.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 3. Función 127 — aviso de costo nuevo
 * ─────────────────────────────────────────────────────────────────────────────
 * `purchase_cost_alerts` guarda el aviso y, sobre todo, QUÉ DECIDIÓ el usuario
 * (subir el precio / aceptar y seguir igual / revisar). Sin esa fila, «queda
 * registrado y el producto aparece en "vendes por debajo del costo" hasta que lo
 * cambies» no tendría de dónde salir.
 *
 * El costo anterior que se guarda es SIEMPRE el del último lote
 * (`product_lots.cost`), nunca `products.cost`: en buena parte del catálogo
 * `products.cost` está por caja y el lote por unidad de venta (hasta 34x de
 * diferencia), y compararlos daría rojos falsos.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * 4. Funciones 123 / 124 — devolución a proveedor
 * ─────────────────────────────────────────────────────────────────────────────
 * No existía ninguna tabla del lado proveedor: hay `sale_returns` (cliente) e
 * `inventory_scraps` (merma), pero nada para el canje. Se crean
 * `supplier_returns` (cabecera) y `supplier_return_items` (líneas con lote,
 * cantidad, motivo).
 *
 * El plazo de devolución NO se guarda aquí: lo aporta la función 125 en
 * `providers.accepts_returns` / `providers.return_days_before_expiry`
 * (migración 2026_08_27_000100). Esta migración no los duplica ni los inventa.
 */
class MicroPurchaseReceptionAndSupplierReturns extends Migration
{
    public function up()
    {
        $this->addLotProvenanceColumns();
        $this->addReceiptInvoiceAndReceiver();
        $this->createCostAlerts();
        $this->createSupplierReturns();

        // El backfill va al final: necesita las columnas ya creadas.
        $this->backfillReceiptCompanyId();
        $this->backfillLotProvenance();
    }

    // ── 1. product_lots: de qué orden y de qué proveedor vino ────────────────
    private function addLotProvenanceColumns()
    {
        if (! Schema::hasTable('product_lots')) { return; }

        Schema::table('product_lots', function (Blueprint $table) {
            if (! Schema::hasColumn('product_lots', 'purchase_order_id')) {
                $table->unsignedBigInteger('purchase_order_id')->nullable();
            }
            if (! Schema::hasColumn('product_lots', 'provider_id')) {
                // Desnormalizado a propósito: la orden puede anularse o borrarse
                // y el lote seguiría en el anaquel. Para devolver hace falta el
                // proveedor, no la orden.
                $table->unsignedBigInteger('provider_id')->nullable();
            }
        });

        $this->addIndexSafely('product_lots', ['purchase_order_id'], 'product_lots_purchase_order_id_index');
        $this->addIndexSafely('product_lots', ['provider_id'], 'product_lots_provider_id_index');
    }

    // ── 2. purchase_receipts: factura, responsable y tenant ──────────────────
    private function addReceiptInvoiceAndReceiver()
    {
        if (! Schema::hasTable('purchase_receipts')) { return; }

        Schema::table('purchase_receipts', function (Blueprint $table) {
            if (! Schema::hasColumn('purchase_receipts', 'invoice')) {
                // Factura o guía con la que LLEGÓ la mercadería. Puede diferir de
                // purchase_orders.invoice: una orden se factura en varias entregas.
                $table->string('invoice', 60)->nullable();
            }
            if (! Schema::hasColumn('purchase_receipts', 'received_by')) {
                $table->unsignedBigInteger('received_by')->nullable();
            }
            if (! Schema::hasColumn('purchase_receipts', 'company_id')) {
                $table->unsignedBigInteger('company_id')->nullable();
            }
        });

        $this->addIndexSafely('purchase_receipts', ['company_id'], 'purchase_receipts_company_id_index');
    }

    // ── 3. purchase_cost_alerts (función 127) ────────────────────────────────
    private function createCostAlerts()
    {
        if (Schema::hasTable('purchase_cost_alerts')) { return; }

        Schema::create('purchase_cost_alerts', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedBigInteger('company_id')->nullable();
            $table->unsignedBigInteger('product_id');
            $table->unsignedBigInteger('purchase_order_id')->nullable();
            $table->unsignedBigInteger('purchase_receipt_id')->nullable();

            // Costo anterior = último lote. `previous_lot` deja por escrito de qué
            // lote salió para poder auditar el aviso (y para el botón
            // «Revisar: ¿es lo mismo?» del artboard).
            $table->unsignedBigInteger('previous_lot_id')->nullable();
            $table->string('previous_lot', 60)->nullable();
            $table->decimal('previous_cost', 12, 4)->nullable();
            $table->decimal('new_cost', 12, 4);
            $table->decimal('sale_price', 12, 4)->nullable();

            // Margen resultante con el costo nuevo, en % sobre precio de venta.
            // Negativo = se vende por debajo del costo.
            $table->decimal('new_margin_pct', 8, 2)->nullable();
            $table->decimal('previous_margin_pct', 8, 2)->nullable();
            $table->decimal('min_margin_pct', 8, 2)->nullable();
            $table->decimal('suggested_price', 12, 4)->nullable();
            $table->decimal('qty', 12, 3)->default(0);
            // Plata en juego si entran todas las unidades al precio de hoy.
            $table->decimal('exposure', 14, 2)->default(0);

            // pending | price_raised | accepted | review
            $table->string('decision', 20)->default('pending');
            $table->decimal('decided_price', 12, 4)->nullable();
            $table->text('decision_note')->nullable();
            $table->unsignedBigInteger('decided_by')->nullable();
            $table->timestamp('decided_at')->nullable();

            // Se apaga cuando el precio deja de estar por debajo del mínimo.
            $table->boolean('resolved')->default(false);
            $table->timestamps();

            $table->index(['company_id', 'resolved']);
            $table->index(['company_id', 'product_id']);
        });
    }

    // ── 4. supplier_returns + líneas (funciones 123 / 124) ───────────────────
    private function createSupplierReturns()
    {
        if (! Schema::hasTable('supplier_returns')) {
            Schema::create('supplier_returns', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('company_id')->nullable();
                // DEV-0007 — correlativo por compañía.
                $table->string('code', 30);
                $table->unsignedBigInteger('provider_id');
                // De dónde vino la mercadería que se devuelve. Ambos opcionales:
                // un lote viejo puede no tener orden registrada.
                $table->unsignedBigInteger('purchase_order_id')->nullable();
                $table->unsignedBigInteger('purchase_receipt_id')->nullable();
                $table->string('invoice', 60)->nullable();

                // draft | sent | accepted | rejected | cancelled
                $table->string('status', 20)->default('draft');
                // Motivo dominante de la cabecera (las líneas llevan el suyo).
                $table->string('reason', 40)->nullable();
                $table->decimal('total', 14, 2)->default(0);
                $table->decimal('total_qty', 12, 3)->default(0);
                $table->text('notes')->nullable();

                $table->unsignedBigInteger('created_by')->nullable();
                $table->timestamp('sent_at')->nullable();
                $table->timestamp('resolved_at')->nullable();
                $table->text('resolution_note')->nullable();
                $table->timestamps();

                $table->index(['company_id', 'status']);
                $table->index(['company_id', 'provider_id']);
                $table->unique(['company_id', 'code']);
            });
        }

        if (! Schema::hasTable('supplier_return_items')) {
            Schema::create('supplier_return_items', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('company_id')->nullable();
                $table->unsignedBigInteger('supplier_return_id');
                $table->unsignedBigInteger('product_id');
                // El lote es obligatorio: se devuelve un lote concreto, no «el
                // producto». Sin lote no se puede descontar stock ni justificar
                // el vencimiento ante el visitador.
                $table->unsignedBigInteger('product_lot_id');
                $table->string('lot', 60)->nullable();
                $table->date('expiry')->nullable();

                $table->decimal('qty', 12, 3);
                $table->decimal('unit_cost', 12, 4)->default(0);
                $table->decimal('subtotal', 14, 2)->default(0);

                // damaged | expiring | not_ordered | wrong_product | exchange
                $table->string('reason', 40);
                $table->text('notes')->nullable();
                $table->timestamps();

                $table->index(['supplier_return_id']);
                $table->index(['company_id', 'product_lot_id']);
            });
        }
    }

    // ── Backfills ────────────────────────────────────────────────────────────

    /** purchase_receipts.company_id ← la compañía de su orden. */
    private function backfillReceiptCompanyId()
    {
        if (! Schema::hasTable('purchase_receipts') || ! Schema::hasTable('purchase_orders')) { return; }
        if (! Schema::hasColumn('purchase_receipts', 'company_id')) { return; }
        if (! Schema::hasColumn('purchase_orders', 'company_id')) { return; }

        DB::table('purchase_receipts')
            ->whereNull('company_id')
            ->whereNotNull('purchase_order_id')
            ->orderBy('id')
            ->chunkById(500, function ($receipts) {
                foreach ($receipts as $receipt) {
                    $companyId = DB::table('purchase_orders')
                        ->where('id', $receipt->purchase_order_id)
                        ->value('company_id');
                    if ($companyId !== null) {
                        DB::table('purchase_receipts')->where('id', $receipt->id)
                            ->update(['company_id' => $companyId]);
                    }
                }
            });
    }

    /**
     * product_lots.purchase_order_id / provider_id / supplier_ruc ← el cruce
     * producto + lote contra lo que realmente se recibió.
     *
     * Regla: si el cruce da más de una orden distinta, NO se escribe nada. Un
     * lote ambiguo se queda sin proveedor y la función 124 lo muestra en gris
     * («proveedor no registrado — no se sugiere»), que es la verdad. Rellenarlo
     * con la primera coincidencia sería inventar a quién devolver.
     */
    private function backfillLotProvenance()
    {
        if (! Schema::hasTable('product_lots') || ! Schema::hasTable('purchase_orders')) { return; }
        if (! Schema::hasColumn('product_lots', 'purchase_order_id')) { return; }

        $lotCol = Schema::hasColumn('product_lots', 'lot') ? 'lot'
            : (Schema::hasColumn('product_lots', 'lot_number') ? 'lot_number' : null);
        if (! $lotCol) { return; }

        $hasReceiptItems = Schema::hasTable('purchase_receipt_items') && Schema::hasTable('purchase_receipts');
        $hasOrderItems   = Schema::hasTable('purchase_order_items');
        if (! $hasReceiptItems && ! $hasOrderItems) { return; }

        $hasSupplierRuc = Schema::hasColumn('product_lots', 'supplier_ruc');
        $hasProviderId  = Schema::hasColumn('product_lots', 'provider_id');

        DB::table('product_lots')
            ->whereNull('purchase_order_id')
            ->orderBy('id')
            ->chunkById(500, function ($lots) use ($lotCol, $hasReceiptItems, $hasOrderItems, $hasSupplierRuc, $hasProviderId) {
                foreach ($lots as $lot) {
                    $lotCode = $lot->{$lotCol} ?? null;
                    if (! $lotCode || ! $lot->product_id) { continue; }

                    $orderIds = [];

                    if ($hasReceiptItems) {
                        $orderIds = DB::table('purchase_receipt_items as ri')
                            ->join('purchase_receipts as r', 'r.id', '=', 'ri.receipt_id')
                            ->where('ri.product_id', $lot->product_id)
                            ->where('ri.lot', $lotCode)
                            ->whereNotNull('r.purchase_order_id')
                            ->distinct()
                            ->pluck('r.purchase_order_id')
                            ->all();
                    }

                    if (empty($orderIds) && $hasOrderItems) {
                        $orderIds = DB::table('purchase_order_items')
                            ->where('product_id', $lot->product_id)
                            ->where('lot', $lotCode)
                            ->whereNotNull('purchase_order_id')
                            ->distinct()
                            ->pluck('purchase_order_id')
                            ->all();
                    }

                    // 0 coincidencias = no se sabe. >1 = ambiguo. En ambos casos
                    // se deja vacío a propósito.
                    if (count($orderIds) !== 1) { continue; }

                    $order = DB::table('purchase_orders')->where('id', $orderIds[0])->first();
                    if (! $order) { continue; }

                    $update = ['purchase_order_id' => $order->id];

                    if ($hasProviderId && ! empty($order->provider_id)) {
                        $update['provider_id'] = $order->provider_id;
                    }
                    if ($hasSupplierRuc && empty($lot->supplier_ruc) && ! empty($order->provider_id)) {
                        $ruc = DB::table('providers')->where('id', $order->provider_id)->value('ruc');
                        if ($ruc) { $update['supplier_ruc'] = $ruc; }
                    }

                    DB::table('product_lots')->where('id', $lot->id)->update($update);
                }
            });
    }

    // ── Utilidades ───────────────────────────────────────────────────────────

    /**
     * Los índices no tienen `Schema::hasIndex()` en Laravel 8 y re-crear uno que
     * ya existe revienta la migración. Se intenta y se traga el error.
     */
    private function addIndexSafely($table, array $columns, $name)
    {
        if (! Schema::hasTable($table)) { return; }
        foreach ($columns as $column) {
            if (! Schema::hasColumn($table, $column)) { return; }
        }
        try {
            Schema::table($table, function (Blueprint $blueprint) use ($columns, $name) {
                $blueprint->index($columns, $name);
            });
        } catch (\Throwable $e) {
            // Ya existía: nada que hacer.
        }
    }

    public function down()
    {
        Schema::dropIfExists('supplier_return_items');
        Schema::dropIfExists('supplier_returns');
        Schema::dropIfExists('purchase_cost_alerts');

        if (Schema::hasTable('purchase_receipts')) {
            foreach (['invoice', 'received_by', 'company_id'] as $column) {
                if (Schema::hasColumn('purchase_receipts', $column)) {
                    Schema::table('purchase_receipts', function (Blueprint $table) use ($column) {
                        $table->dropColumn($column);
                    });
                }
            }
        }

        // `purchase_order_id` NO se borra: la declaró 2026_06_22_000700 y en las
        // bases donde aquella corrió es suya, no de esta migración.
        if (Schema::hasTable('product_lots') && Schema::hasColumn('product_lots', 'provider_id')) {
            Schema::table('product_lots', function (Blueprint $table) {
                $table->dropColumn('provider_id');
            });
        }
    }
}
