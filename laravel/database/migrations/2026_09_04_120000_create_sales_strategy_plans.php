<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Plan de acción del pronóstico de ventas: la estrategia que el dueño arma
 * sobre la proyección (metas, palancas y acciones con responsable) para
 * revertir una tendencia. Un plan por empresa y horizonte (7/14/30 días).
 */
class CreateSalesStrategyPlans extends Migration
{
    public function up()
    {
        if (Schema::hasTable('sales_strategy_plans')) return;
        Schema::create('sales_strategy_plans', function (Blueprint $t) {
            $t->bigIncrements('id');
            $t->unsignedBigInteger('company_id')->index();
            $t->unsignedSmallInteger('horizonte')->default(30);
            $t->text('plan_json');
            $t->unsignedBigInteger('updated_by')->nullable();
            $t->timestamps();
            $t->unique(['company_id', 'horizonte']);
        });
    }

    public function down()
    {
        Schema::dropIfExists('sales_strategy_plans');
    }
}
