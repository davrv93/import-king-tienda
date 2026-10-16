<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// POS offline (PWA): las ventas hechas sin internet se encolan en el navegador
// y se reenvían al reconectar. Cada venta viaja con un client_uuid generado en
// el POS; el índice único por compañía es lo que hace idempotente el replay —
// un reintento (red intermitente, doble drain de la cola) no puede duplicar la
// venta. offline_created_at conserva el momento REAL de la venta en mostrador
// (created_at queda como el momento del sync, que es cuando se asigna número).
class AddOfflineSyncToSales extends Migration
{
    public function up()
    {
        if (! Schema::hasTable('sales')) {
            return;
        }

        Schema::table('sales', function (Blueprint $table) {
            if (! Schema::hasColumn('sales', 'client_uuid')) {
                $table->string('client_uuid', 64)->nullable();
            }
            if (! Schema::hasColumn('sales', 'offline_created_at')) {
                $table->timestamp('offline_created_at')->nullable();
            }
        });

        // Único por compañía (Postgres permite múltiples NULL, así que las
        // ventas online sin uuid no chocan entre sí).
        if (Schema::hasColumn('sales', 'client_uuid') && Schema::hasColumn('sales', 'company_id')) {
            $indexes = collect(Schema::getConnection()->select(
                "select indexname from pg_indexes where tablename = 'sales'"
            ))->pluck('indexname');
            if (! $indexes->contains('sales_company_client_uuid_unique')) {
                Schema::table('sales', function (Blueprint $table) {
                    $table->unique(['company_id', 'client_uuid'], 'sales_company_client_uuid_unique');
                });
            }
        }
    }

    public function down()
    {
        if (! Schema::hasTable('sales')) {
            return;
        }
        Schema::table('sales', function (Blueprint $table) {
            if (Schema::hasColumn('sales', 'client_uuid')) {
                $table->dropUnique('sales_company_client_uuid_unique');
                $table->dropColumn('client_uuid');
            }
            if (Schema::hasColumn('sales', 'offline_created_at')) {
                $table->dropColumn('offline_created_at');
            }
        });
    }
}
