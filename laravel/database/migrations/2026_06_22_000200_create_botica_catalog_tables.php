<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
class CreateBoticaCatalogTables extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('providers')) {
            Schema::create('providers', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('name');
                $table->timestamps();
            });
        }
        if (! Schema::hasTable('categories')) {
            Schema::create('categories', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('name');
                $table->timestamps();
            });
        }
        if (! Schema::hasTable('products')) {
            Schema::create('products', function (Blueprint $table) {
                $table->bigIncrements('id');
                $table->string('name');
                $table->string('presentation')->nullable();
                $table->string('active')->nullable();
                $table->string('barcode')->nullable();
                $table->string('lot')->nullable();
                $table->string('rs')->nullable();
                $table->date('expiry')->nullable();
                $table->integer('stock')->default(0);
                $table->decimal('price', 10, 2)->default(0);
                $table->decimal('cost', 10, 2)->default(0);
                $table->string('status')->default('ok');
                $table->string('sale')->default('venta_libre');
                $table->string('location')->nullable();
                $table->boolean('fefo')->default(true);
                $table->unsignedBigInteger('provider_id')->nullable();
                $table->unsignedBigInteger('category_id')->nullable();
                $table->timestamps();
                $table->foreign('provider_id')->references('id')->on('providers')->onDelete('set null');
                $table->foreign('category_id')->references('id')->on('categories')->onDelete('set null');
            });
        }
    }
    public function down()
    {
        Schema::dropIfExists('products');
        Schema::dropIfExists('categories');
        Schema::dropIfExists('providers');
    }
}
