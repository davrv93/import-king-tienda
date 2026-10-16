<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class AddFullCatalogAndLots extends Migration
{
    public function up()
    {
        // ─── Enriquecer providers ───────────────────────────────────────────
        Schema::table('providers', function (Blueprint $table) {
            if (!Schema::hasColumn('providers', 'ruc'))           $table->string('ruc')->nullable();
            if (!Schema::hasColumn('providers', 'contact'))       $table->string('contact')->nullable();
            if (!Schema::hasColumn('providers', 'email'))         $table->string('email')->nullable();
            if (!Schema::hasColumn('providers', 'phone'))         $table->string('phone')->nullable();
            if (!Schema::hasColumn('providers', 'address'))       $table->text('address')->nullable();
            if (!Schema::hasColumn('providers', 'payment_terms')) $table->string('payment_terms')->nullable();
            if (!Schema::hasColumn('providers', 'delivery_days')) $table->integer('delivery_days')->default(3);
            if (!Schema::hasColumn('providers', 'quality_score')) $table->integer('quality_score')->default(85);
            if (!Schema::hasColumn('providers', 'on_time_rate'))  $table->integer('on_time_rate')->default(80);
            if (!Schema::hasColumn('providers', 'notes'))         $table->text('notes')->nullable();
            if (!Schema::hasColumn('providers', 'active'))        $table->boolean('active')->default(true);
        });

        // ─── Enriquecer categories ──────────────────────────────────────────
        Schema::table('categories', function (Blueprint $table) {
            if (!Schema::hasColumn('categories', 'description'))  $table->text('description')->nullable();
            if (!Schema::hasColumn('categories', 'atc_code'))     $table->string('atc_code')->nullable();
        });

        // ─── Enriquecer products (campos sanitarios completos) ──────────────
        Schema::table('products', function (Blueprint $table) {
            if (!Schema::hasColumn('products', 'generic_name'))         $table->string('generic_name')->nullable();
            if (!Schema::hasColumn('products', 'chemical_compound'))    $table->string('chemical_compound')->nullable();
            if (!Schema::hasColumn('products', 'concentration'))        $table->string('concentration')->nullable();
            if (!Schema::hasColumn('products', 'pharmaceutical_form'))  $table->string('pharmaceutical_form')->nullable();
            if (!Schema::hasColumn('products', 'sanitary_registry'))    $table->string('sanitary_registry')->nullable();
            if (!Schema::hasColumn('products', 'registry_status'))      $table->string('registry_status')->default('vigente');
            if (!Schema::hasColumn('products', 'condition_sale'))       $table->string('condition_sale')->nullable();
            if (!Schema::hasColumn('products', 'atc_code'))             $table->string('atc_code')->nullable();
            if (!Schema::hasColumn('products', 'sanitary_group'))       $table->string('sanitary_group')->nullable();
            if (!Schema::hasColumn('products', 'therapeutic_group'))    $table->string('therapeutic_group')->nullable();
            if (!Schema::hasColumn('products', 'manufacturer'))         $table->string('manufacturer')->nullable();
            if (!Schema::hasColumn('products', 'registry_holder'))      $table->string('registry_holder')->nullable();
            if (!Schema::hasColumn('products', 'country_origin'))       $table->string('country_origin')->nullable();
            if (!Schema::hasColumn('products', 'batch_code'))           $table->string('batch_code')->nullable();
            if (!Schema::hasColumn('products', 'manufacturing_date'))   $table->date('manufacturing_date')->nullable();
            if (!Schema::hasColumn('products', 'min_stock'))            $table->integer('min_stock')->default(0);
            if (!Schema::hasColumn('products', 'storage_condition'))    $table->text('storage_condition')->nullable();
            if (!Schema::hasColumn('products', 'temperature_min'))      $table->decimal('temperature_min', 5, 1)->nullable();
            if (!Schema::hasColumn('products', 'temperature_max'))      $table->decimal('temperature_max', 5, 1)->nullable();
            if (!Schema::hasColumn('products', 'controlled'))           $table->boolean('controlled')->default(false);
            if (!Schema::hasColumn('products', 'cold_chain'))           $table->boolean('cold_chain')->default(false);
            if (!Schema::hasColumn('products', 'prescription_required'))$table->boolean('prescription_required')->default(false);
            if (!Schema::hasColumn('products', 'digemid_alert'))        $table->boolean('digemid_alert')->default(false);
            if (!Schema::hasColumn('products', 'alert_code'))           $table->string('alert_code')->nullable();
            if (!Schema::hasColumn('products', 'health_notes'))         $table->text('health_notes')->nullable();
        });

        // ─── Lotes de producto (N lotes por producto) ──────────────────────
        if (!Schema::hasTable('product_lots')) {
            Schema::create('product_lots', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->unsignedBigInteger('product_id');
                $table->string('lot_number');
                $table->string('batch_code')->nullable();
                $table->date('manufacturing_date')->nullable();
                $table->date('expiry_date');
                $table->integer('qty')->default(0);
                $table->integer('qty_available')->default(0);
                $table->integer('qty_reserved')->default(0);
                $table->decimal('cost', 10, 2)->default(0);
                $table->string('location')->nullable();
                $table->decimal('temperature_received', 5, 1)->nullable();
                $table->string('quality_status')->default('aprobado'); // aprobado|observado|rechazado
                $table->string('status')->default('ok'); // ok|warning|critical|digemid|agotado
                $table->text('notes')->nullable();
                $table->unsignedBigInteger('purchase_order_id')->nullable();
                $table->timestamps();
                $table->foreign('product_id')->references('id')->on('products')->onDelete('cascade');
            });
        }

        // ─── Cotizaciones de venta ──────────────────────────────────────────
        // (sale_quotations ya existe, solo verificamos)
    }

    public function down()
    {
        Schema::dropIfExists('product_lots');
        Schema::table('products', function (Blueprint $table) {
            $cols = ['generic_name','chemical_compound','concentration','pharmaceutical_form',
                     'sanitary_registry','registry_status','condition_sale','atc_code',
                     'sanitary_group','therapeutic_group','manufacturer','registry_holder',
                     'country_origin','batch_code','manufacturing_date','min_stock',
                     'storage_condition','temperature_min','temperature_max','controlled',
                     'cold_chain','prescription_required','digemid_alert','alert_code','health_notes'];
            foreach ($cols as $c) {
                if (Schema::hasColumn('products', $c)) $table->dropColumn($c);
            }
        });
        Schema::table('providers', function (Blueprint $table) {
            $cols = ['ruc','contact','email','phone','address','payment_terms','delivery_days','quality_score','on_time_rate','notes','active'];
            foreach ($cols as $c) {
                if (Schema::hasColumn('providers', $c)) $table->dropColumn($c);
            }
        });
    }
}
