<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Registra «Innomax Pase» como app ÚNICA del Hub para la demo de INNOMAX.
 *
 * Reúne los 7 módulos del plan de trabajo (chatbot IA, bot↔humano, audio,
 * técnicos, tickets, gerencia y notificaciones) bajo una sola tarjeta del
 * hub, en vez de siete funciones sueltas — así el demo se muestra como un
 * producto y no como piezas dispersas.
 *
 * Se auto-instala para la empresa con slug «innomax» del pod donde corre esta
 * migración (la demo vive junto a otras empresas). Si esa empresa no existe en
 * el pod, solo queda registrada en el catálogo, disponible para instalar.
 */
return new class extends Migration
{
    private const SLUG = 'innomax-pase';

    public function up(): void
    {
        if (! Schema::hasTable('core_apps')) return;

        if (! DB::table('core_apps')->where('slug', self::SLUG)->exists()) {
            DB::table('core_apps')->insert([
                'slug'              => self::SLUG,
                'name'              => 'Innomax Pase',
                'version'           => '1.0.0',
                'category'          => 'operations',
                'icon'              => '🛡️',
                'color'             => '#0d2340',
                'short_description' => 'Servicio técnico de sistemas de seguridad, de punta a punta: el cliente '
                                     . 'abre su incidencia por WhatsApp, el bot la registra, un técnico la atiende '
                                     . 'y la gerencia lo ve todo por pantalla y por WhatsApp.',
                'description'       => 'Reúne los siete módulos de INNOMAX en una sola app: chatbot IA que arma el '
                                     . 'ticket solo, filtro bot↔humano por cliente, interpretación de notas de voz, '
                                     . 'catálogo de técnicos con informe y correo, tickets con prioridad y tracking, '
                                     . 'las cinco consultas de gerencia por WhatsApp (críticos, sin técnico, el que más '
                                     . 'demora, técnicos libres) y notificaciones al cliente por WhatsApp o correo.',
                'publisher'         => 'PJG SYSTEM',
                'dependencies'      => json_encode([]),
                'permissions'       => json_encode(['innomax.view', 'innomax.manage']),
                'manifest'          => json_encode([
                    'slug'     => self::SLUG,
                    'version'  => '1.0.0',
                    'category' => 'operations',
                    'modulos'  => ['chatbot', 'humano', 'audio', 'tecnicos', 'tickets', 'gerencia', 'avisos'],
                ]),
                'is_core'           => false,
                'is_featured'       => true,
                'is_implemented'    => true,
                'status'            => 'available',
                'sort_order'        => 15,
                'created_at'        => now(),
                'updated_at'        => now(),
            ]);
        }

        // Auto-instalar para la empresa INNOMAX del pod, si existe.
        if (! Schema::hasTable('core_app_installations') || ! Schema::hasTable('companies')) return;

        $empresa = DB::table('companies')->where('slug', 'innomax')->first();
        if (! $empresa) return;

        $app = DB::table('core_apps')->where('slug', self::SLUG)->first();
        if (! $app) return;

        $ya = DB::table('core_app_installations')
            ->where('company_id', $empresa->id)->where('app_slug', self::SLUG)->exists();
        if ($ya) return;

        $cols = Schema::getColumnListing('core_app_installations');
        $fila = [
            'company_id' => $empresa->id,
            'app_slug'   => self::SLUG,
            'created_at' => now(),
            'updated_at' => now(),
        ];
        // Solo los campos que existan en el esquema del pod.
        if (in_array('app_id', $cols))       $fila['app_id'] = $app->id;
        if (in_array('version', $cols))      $fila['version'] = $app->version ?? '1.0.0';
        if (in_array('status', $cols))       $fila['status'] = 'active';
        if (in_array('is_active', $cols))    $fila['is_active'] = true;
        if (in_array('activated_at', $cols)) $fila['activated_at'] = now();
        if (in_array('installed_at', $cols)) $fila['installed_at'] = now();

        DB::table('core_app_installations')->insert($fila);
    }

    public function down(): void
    {
        if (Schema::hasTable('core_app_installations')) {
            DB::table('core_app_installations')->where('app_slug', self::SLUG)->delete();
        }
        if (Schema::hasTable('core_apps')) {
            DB::table('core_apps')->where('slug', self::SLUG)->delete();
        }
    }
};
