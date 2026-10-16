<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Gastos fijos y variables contra presupuesto.
//
// `expense_budgets` es la LÍNEA presupuestada (alquiler, movilidad, útiles...)
// con su monto para un periodo. `expense_entries` es cada gasto real imputado
// a esa línea.
//
// `cash_movement_id` engancha con la caja: un gasto pagado del cajón ya se
// registra ahí, y así cuenta en el presupuesto SIN volver a digitarlo.
//
// Multi-tenant por company_id, sin FK (convención del proyecto desde 2026_07_15).
class CreateExpenseBudgetTables extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('expense_budgets')) {
            Schema::create('expense_budgets', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->index();
                $table->string('linea');                        // Alquiler, Movilidad, Útiles…
                $table->string('tipo', 10)->default('fijo');    // fijo | variable
                $table->string('periodo', 7);                   // YYYY-MM
                $table->decimal('monto_presupuestado', 12, 2)->default(0);
                $table->string('observacion')->nullable();
                $table->timestamps();
                // Una sola línea por nombre y periodo: evita presupuestar dos veces lo mismo.
                $table->unique(['company_id', 'periodo', 'linea']);
            });
        }

        if (! Schema::hasTable('expense_entries')) {
            Schema::create('expense_entries', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('company_id')->index();
                $table->unsignedBigInteger('budget_id')->nullable()->index();
                $table->date('fecha')->index();
                $table->string('concepto');
                $table->decimal('monto', 12, 2)->default(0);
                $table->string('medio_pago', 30)->default('efectivo');
                $table->string('comprobante', 40)->nullable();
                $table->string('proveedor')->nullable();
                // Enganche con caja: si el gasto salió del cajón, ya vive en
                // cash_movements y este id evita contarlo dos veces.
                $table->unsignedBigInteger('cash_movement_id')->nullable();
                $table->unsignedBigInteger('user_id')->nullable();
                $table->timestamps();
            });
        }
    }

    public function down()
    {
        Schema::dropIfExists('expense_entries');
        Schema::dropIfExists('expense_budgets');
    }
}
