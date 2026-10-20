<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * «Campañas» — app del Hub + su tabla + la columna en las órdenes.
 *
 * Import King vende por campañas de marca que llegan en fechas distintas
 * («la de Armaf cierro esta semana y abro Hawas en los mismos días»). Cada
 * orden pertenece a una campaña para que no se mezclen en la misma hoja y se
 * pueda ver cuánto rindió cada una.
 *
 * NO se auto-instala: quien la quiera la instala desde Aplicaciones. Sin la
 * app, `campana_id` queda en null en toda orden nueva y la pantalla de Órdenes
 * no cambia. Todo es aditivo: una tabla nueva y una columna nullable.
 */
return new class extends Migration
{
    private const SLUG = 'campanas';

    public function up(): void
    {
        if (Schema::hasTable('core_apps') && ! DB::table('core_apps')->where('slug', self::SLUG)->exists()) {
            $fila = [
                'slug'              => self::SLUG,
                'name'              => 'Campañas',
                'version'           => '1.0.0',
                'category'          => 'sales',
                'icon'              => '📣',
                'color'             => '#0d2340',
                'short_description' => 'Separa las órdenes por campaña de marca (Armaf, Hawas…): cada orden nueva cae '
                                     . 'en la campaña abierta, las filtras en Órdenes y ves cuánto rindió cada una.',
                'description'       => 'Crea una campaña por marca o lanzamiento con su fecha de inicio y de cierre. '
                                     . 'Mientras está abierta, toda orden nueva (tienda web, WhatsApp o voucher) se le '
                                     . 'asigna sola; si tienes varias abiertas, manda la marcada como «actual». En Órdenes '
                                     . 'aparece un selector para filtrar o agrupar por campaña, y la pantalla Campañas '
                                     . 'resume órdenes, unidades, lo vendido, lo pendiente, el ticket promedio y la '
                                     . 'utilidad de cada una. Cerrar una campaña no toca sus órdenes; desinstalar la app '
                                     . 'tampoco: todo queda guardado para cuando la vuelvas a activar.',
                'publisher'         => 'PJG SYSTEM',
                'dependencies'      => json_encode([]),
                'permissions'       => json_encode(['wa:validar']),
                'manifest'          => json_encode([
                    'slug'     => self::SLUG,
                    'version'  => '1.0.0',
                    'category' => 'sales',
                    'vistas'   => ['campanas'],
                    'tags'     => ['órdenes', 'marcas', 'campañas', 'perfumería'],
                ]),
                'is_core'           => false,
                'is_featured'       => false,
                'is_implemented'    => true,
                'status'            => 'available',
                'sort_order'        => 62,
                'created_at'        => now(),
                'updated_at'        => now(),
            ];
            // La perfumería solo ve las apps 'global' (MicroHubController::verticalesVisibles).
            if (Schema::hasColumn('core_apps', 'vertical')) $fila['vertical'] = 'global';
            DB::table('core_apps')->insert($fila);
        }

        if (! Schema::hasTable('campanas')) {
            Schema::create('campanas', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->string('nombre', 120);
                $t->string('marca', 120)->nullable();          // marca o proveedor de la campaña
                $t->date('fecha_inicio');
                $t->date('fecha_fin')->nullable();              // null = sin fecha de cierre prevista
                $t->string('estado', 10)->default('abierta');   // abierta | cerrada
                // Si hay varias abiertas a la vez, las órdenes nuevas van a la «actual» (una por empresa).
                $t->boolean('actual')->default(false);
                $t->string('color', 20)->nullable();            // nombre de un token de la paleta, no un hexadecimal
                $t->text('notas')->nullable();
                $t->integer('orden')->default(0);
                $t->timestamps();
                $t->index(['company_id', 'estado']);
                $t->index(['company_id', 'actual']);
            });
        }

        if (Schema::hasTable('wa_pedidos') && ! Schema::hasColumn('wa_pedidos', 'campana_id')) {
            Schema::table('wa_pedidos', function (Blueprint $t) {
                $t->unsignedBigInteger('campana_id')->nullable();
                $t->index(['company_id', 'campana_id'], 'wa_pedidos_company_campana_idx');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('wa_pedidos') && Schema::hasColumn('wa_pedidos', 'campana_id')) {
            Schema::table('wa_pedidos', function (Blueprint $t) {
                $t->dropIndex('wa_pedidos_company_campana_idx');
                $t->dropColumn('campana_id');
            });
        }
        Schema::dropIfExists('campanas');
        if (Schema::hasTable('core_app_installations')) {
            DB::table('core_app_installations')->where('app_slug', self::SLUG)->delete();
        }
        if (Schema::hasTable('core_apps')) {
            DB::table('core_apps')->where('slug', self::SLUG)->delete();
        }
    }
};
