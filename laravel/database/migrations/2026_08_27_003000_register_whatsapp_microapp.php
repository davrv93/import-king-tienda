<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Registra «Avisos por WhatsApp» como app del Hub.
 *
 * Va como app y no como función suelta porque tiene costo real detrás —un
 * servidor propio, un número de WhatsApp por botica y el riesgo de que Meta
 * suspenda ese número— y porque así se activa por empresa y con la clave del
 * titular, igual que las otras funciones con licencia.
 *
 * NO se registra en el pod micro (MICRO_POD=1). Ahí las boticas comparten
 * instancia y no tienen un número propio que vincular: ofrecerles la app sería
 * venderles algo que su plan no puede sostener.
 */
return new class extends Migration
{
    private const SLUG = 'whatsapp';

    public function up(): void
    {
        if (! Schema::hasTable('core_apps')) return;
        if (env('MICRO_POD')) return;
        if (DB::table('core_apps')->where('slug', self::SLUG)->exists()) return;

        DB::table('core_apps')->insert([
            'slug'              => self::SLUG,
            'name'              => 'Avisos por WhatsApp',
            'version'           => '1.0.0',
            'category'          => 'operations',
            'icon'              => '💬',
            'color'             => '#067a6f',
            'short_description' => 'Avisa por WhatsApp lo que hoy se descubre tarde: un reclamo con plazo corriendo, '
                                 . 'una caja que no cuadra, un lote por vencer o el botón de pánico. '
                                 . 'Incluye enviar la boleta al cliente con el PDF adjunto.',
            'description'       => 'Conecta el WhatsApp de la botica con el sistema. Trae 22 avisos que se encienden uno '
                                 . 'a uno: los del dueño (pánico, descuadre de caja, reclamo entrante, cuentas por pagar, '
                                 . 'vencimientos, retiros sanitarios) y los del cliente (recordatorio de recompra, cobranza, '
                                 . 'comprobante), que exigen consentimiento y respetan la baja: quien responde BAJA deja de '
                                 . 'recibir. Cada botica vincula su propio número desde la pantalla, con QR o con un código '
                                 . 'de ocho caracteres. Usa WhatsApp por la vía no oficial, así que conviene un número '
                                 . 'dedicado al negocio.',
            'publisher'         => 'PJG SYSTEM',
            'dependencies'      => json_encode([]),
            'permissions'       => json_encode(['avisos.view', 'avisos.toggle', 'avisos.link']),
            'manifest'          => json_encode([
                'slug'      => self::SLUG,
                'version'   => '1.0.0',
                'category'  => 'operations',
                'publishes' => ['whatsapp.sent', 'whatsapp.optout'],
            ]),
            'is_core'           => false,
            'is_featured'       => true,
            'is_implemented'    => true,
            'status'            => 'available',
            'sort_order'        => 60,
            'created_at'        => now(),
            'updated_at'        => now(),
        ]);
    }

    public function down(): void
    {
        if (! Schema::hasTable('core_apps')) return;
        DB::table('core_apps')->where('slug', self::SLUG)->delete();
    }
};
