<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up()
    {
        Schema::table('customers', function (Blueprint $table) {
            if (! Schema::hasColumn('customers', 'is_loyalty')) {
                // Marca al cliente como "frecuente" / miembro del programa de
                // fidelidad. Los descuentos con requires_loyalty se aplican
                // automáticamente en el POS cuando el cliente elegido lo es.
                $table->boolean('is_loyalty')->default(false);
            }
        });
    }

    public function down()
    {
        Schema::table('customers', function (Blueprint $table) {
            if (Schema::hasColumn('customers', 'is_loyalty')) {
                $table->dropColumn('is_loyalty');
            }
        });
    }
};
