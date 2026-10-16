<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * «Avisos por WhatsApp v2» — app del Hub + sus tablas.
 *
 * Depende de la app «whatsapp» (v1): la v2 no trae su propio canal, usa el
 * mismo número vinculado, la misma cola y el mismo catálogo. Por eso la guarda
 * de dependencias del Hub impide instalarla sin la v1 y desinstalar la v1 con
 * la v2 activa.
 *
 * NO se auto-instala en ninguna empresa: quien la quiera la instala desde el
 * Hub, y pausarla devuelve la pantalla y el webhook a la v1 sin tocar datos.
 *
 * Todo es aditivo (tablas nuevas + una columna nullable en el buzón): con la
 * app sin instalar, ninguna fila se lee y la v1 funciona igual que antes.
 */
return new class extends Migration
{
    private const SLUG = 'avisos-whatsapp-v2';

    public function up(): void
    {
        if (Schema::hasTable('core_apps') && ! DB::table('core_apps')->where('slug', self::SLUG)->exists()) {
            DB::table('core_apps')->insert([
                'slug'              => self::SLUG,
                'name'              => 'Avisos por WhatsApp v2',
                'version'           => '2.0.0',
                'category'          => 'operations',
                'icon'              => '💬',
                'color'             => '#067a6f',
                'short_description' => 'La segunda versión de Avisos por WhatsApp: decides quién puede escribirle al bot, '
                                     . 'qué adjuntos se guardan, tapas datos sensibles, armas el menú del bot por nodos '
                                     . 'y revisas las facturas por foto antes de que entren a Compras.',
                'description'       => 'Se monta sobre «Avisos por WhatsApp» (mismo número, misma cola, mismo catálogo) y '
                                     . 'añade: reglas del canal (entrantes de todos, solo clientes o lista blanca; adjuntos '
                                     . 'por tipo con retención; privacidad; horario del bot), menú de nodos con submenús, '
                                     . 'bandeja de conversaciones con «tomar» y «devolver al bot», facturas por foto con '
                                     . 'confirmación, «No molestar» para los avisos y una bitácora con filtros y reintento. '
                                     . 'Si la pausas o desinstalas, la pantalla y el bot vuelven a la versión clásica y '
                                     . 'tus datos se conservan para cuando la reactives.',
                'publisher'         => 'PJG SYSTEM',
                'dependencies'      => json_encode(['whatsapp']),
                'permissions'       => json_encode(['avisos.view', 'avisos.toggle', 'avisos.link']),
                'manifest'          => json_encode([
                    'slug'     => self::SLUG,
                    'version'  => '2.0.0',
                    'category' => 'operations',
                    'reemplaza_vista' => 'avisos_whatsapp',
                    'modulos'  => ['reglas', 'menu', 'conversaciones', 'facturas', 'catalogo', 'bitacora'],
                ]),
                'is_core'           => false,
                'is_featured'       => true,
                'is_implemented'    => true,
                'status'            => 'available',
                'sort_order'        => 61,
                'created_at'        => now(),
                'updated_at'        => now(),
            ]);
        }

        if (! Schema::hasTable('whatsapp_lista_blanca')) {
            Schema::create('whatsapp_lista_blanca', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->string('numero', 20);
                $t->string('nombre', 120)->nullable();
                $t->string('nota', 200)->nullable();
                $t->timestamps();
                $t->unique(['company_id', 'numero'], 'wa_lista_blanca_unique');
            });
        }

        if (! Schema::hasTable('whatsapp_menu_nodos')) {
            Schema::create('whatsapp_menu_nodos', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->unsignedBigInteger('padre_id')->nullable()->index();   // null = raíz
                $t->integer('orden')->default(0);
                $t->string('etiqueta', 80);
                // texto | submenu | stock | horario | ubicacion | humano | pedido
                $t->string('tipo_accion', 20)->default('texto');
                $t->text('parametros')->nullable();                          // JSON
                $t->string('quien_ve', 12)->default('todos');                // todos | clientes | equipo
                $t->boolean('activo')->default(true);
                $t->timestamps();
            });
        }

        if (! Schema::hasTable('whatsapp_conversaciones')) {
            Schema::create('whatsapp_conversaciones', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id');
                $t->string('numero', 20);
                $t->string('estado', 10)->default('bot');                    // bot | humano
                $t->unsignedBigInteger('tomada_por')->nullable();
                $t->timestamp('tomada_at')->nullable();
                $t->timestamps();
                $t->unique(['company_id', 'numero'], 'wa_conversaciones_unique');
            });
        }

        if (! Schema::hasTable('whatsapp_facturas_foto')) {
            Schema::create('whatsapp_facturas_foto', function (Blueprint $t) {
                $t->id();
                $t->unsignedBigInteger('company_id')->index();
                $t->string('numero', 20);
                $t->string('instancia', 60)->nullable();
                $t->string('wa_id', 120)->nullable();
                // pendiente | registrada | descartada | error
                $t->string('estado', 12)->default('pendiente')->index();
                $t->string('proveedor', 200)->nullable();
                $t->string('ruc', 20)->nullable();
                $t->string('documento', 60)->nullable();
                $t->decimal('total', 12, 2)->nullable();
                $t->text('lectura');                                         // JSON de la visión
                $t->string('codigo_compra', 40)->nullable();
                $t->string('motivo', 300)->nullable();
                $t->unsignedBigInteger('revisada_por')->nullable();
                $t->timestamp('revisada_at')->nullable();
                $t->timestamps();
                $t->unique(['company_id', 'wa_id'], 'wa_facturas_foto_unique');
            });
        }

        // Por qué no se atendió un entrante (fuera de cartera, adjunto no
        // aceptado…). Null = se atendió como siempre.
        if (Schema::hasTable('whatsapp_inbox') && ! Schema::hasColumn('whatsapp_inbox', 'descartado')) {
            Schema::table('whatsapp_inbox', function (Blueprint $t) {
                $t->string('descartado', 30)->nullable();
            });
        }

        // Botones y listas del menú v2 (JSON). Null = mensaje de texto, como
        // siempre; el `texto` de la fila es el respaldo si los botones no salen.
        if (Schema::hasTable('whatsapp_queue') && ! Schema::hasColumn('whatsapp_queue', 'interactivo')) {
            Schema::table('whatsapp_queue', function (Blueprint $t) {
                $t->text('interactivo')->nullable();
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('whatsapp_queue') && Schema::hasColumn('whatsapp_queue', 'interactivo')) {
            Schema::table('whatsapp_queue', fn (Blueprint $t) => $t->dropColumn('interactivo'));
        }
        if (Schema::hasTable('whatsapp_inbox') && Schema::hasColumn('whatsapp_inbox', 'descartado')) {
            Schema::table('whatsapp_inbox', fn (Blueprint $t) => $t->dropColumn('descartado'));
        }
        Schema::dropIfExists('whatsapp_facturas_foto');
        Schema::dropIfExists('whatsapp_conversaciones');
        Schema::dropIfExists('whatsapp_menu_nodos');
        Schema::dropIfExists('whatsapp_lista_blanca');
        if (Schema::hasTable('core_app_installations')) {
            DB::table('core_app_installations')->where('app_slug', self::SLUG)->delete();
        }
        if (Schema::hasTable('core_apps')) {
            DB::table('core_apps')->where('slug', self::SLUG)->delete();
        }
    }
};
