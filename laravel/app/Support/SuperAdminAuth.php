<?php

namespace App\Support;

/**
 * Valida la clave X-SuperAdmin-Key contra SUPERADMIN_KEY más claves extra
 * opcionales en SUPERADMIN_KEYS_EXTRA (separadas por coma) — mismo patrón
 * que PROVISIONER_KEYS_EXTRA del provisioner de instancias. Sirve para dar
 * una clave adicional de uso puntual sin rotar la principal que ya usan
 * scripts/otros clientes. hash_equals() evita timing attacks.
 */
class SuperAdminAuth
{
    public static function check(?string $key): bool
    {
        if ($key === null || $key === '') return false;

        // SIN valor por defecto (auditoría 13-09-2026 · C-01): si la variable
        // falta, la consola queda cerrada en vez de abrirse con una clave que
        // está escrita en el repositorio. Fallar hacia el lado seguro.
        $main = (string) env('SUPERADMIN_KEY', '');
        if ($main === '') return false;
        $extra = array_filter(array_map('trim', explode(',', (string) env('SUPERADMIN_KEYS_EXTRA', ''))));

        $ok = false;
        foreach (array_merge([$main], $extra) as $candidate) {
            if ($candidate !== '' && hash_equals($candidate, $key)) $ok = true;
        }
        return $ok;
    }
}
