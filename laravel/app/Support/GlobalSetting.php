<?php

namespace App\Support;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Almacén de settings GLOBALES de plataforma (no por empresa).
 *
 * Respaldado por la tabla key-value `system_settings` (clave única, sin
 * company_id). Se usa para secretos/config de plataforma como la API key de
 * Decolecta (RUC/DNI). Sin caché a propósito: en prod/demo el código puede
 * compartir el mismo bind-mount (storage/) pero apuntar a BD distintas, así que
 * cachear en archivo filtraría valores entre entornos. La lectura es una fila
 * indexada — barata para consultas iniciadas por el usuario.
 */
class GlobalSetting
{
    public static function get(string $key, $default = null)
    {
        try {
            if (!Schema::hasTable('system_settings')) {
                return $default;
            }
            $val = DB::table('system_settings')->where('key', $key)->value('value');
            return $val !== null ? $val : $default;
        } catch (\Throwable $e) {
            return $default;
        }
    }

    public static function set(string $key, ?string $value): void
    {
        self::ensureTable();
        DB::table('system_settings')->updateOrInsert(
            ['key' => $key],
            ['value' => $value, 'updated_at' => now()]
        );
    }

    private static function ensureTable(): void
    {
        if (!Schema::hasTable('system_settings')) {
            Schema::create('system_settings', function ($t) {
                $t->id();
                $t->string('key')->unique();
                $t->text('value')->nullable();
                $t->timestamps();
            });
        }
    }
}
