<?php

namespace App\Support\Permisos;

/**
 * CONTRATO DE ACCESOS (Fase 0 del plan «Accesos por Rol»).
 *
 * catalogo.json —en esta misma carpeta, así el deploy lo sincroniza a todos
 * los pods junto con app/— es la ÚNICA fuente de verdad de módulos, acciones
 * (con ícono y superficie), alcances, condiciones y defaults por rol. El
 * frontend importa el MISMO archivo en el build; el golden test del frontend
 * verifica que los defaults calquen el comportamiento actual.
 *
 * Los ids del catálogo son datos persistidos (viven en role_permissions de
 * cada empresa desde la Fase 1): NO se renombran; agregar es barato.
 */
final class Catalogo
{
    private static ?array $cache = null;

    public static function todo(): array
    {
        if (self::$cache !== null) return self::$cache;
        $json = json_decode((string) file_get_contents(__DIR__ . '/catalogo.json'), true);
        if (! is_array($json)) {
            throw new \RuntimeException('catalogo.json de permisos ilegible o ausente.');
        }
        return self::$cache = $json;
    }

    /** Defaults por rol (vistas/acciones/alcances/condiciones) — calcan el comportamiento actual. */
    public static function defaults(): array
    {
        return self::todo()['defaults'] ?? [];
    }

    /** ¿La acción existe en el contrato (módulos, apps o verticales)? */
    public static function accionExiste(string $id): bool
    {
        foreach (self::todasLasAcciones() as $a) {
            if (($a['id'] ?? '') === $id) return true;
        }
        return false;
    }

    /** ¿Se puede delegar desde el editor? (las del titular, jamás.) */
    public static function esDelegable(string $id): bool
    {
        if (in_array($id, self::todo()['no_delegables'] ?? [], true)) return false;
        foreach (self::todasLasAcciones() as $a) {
            if (($a['id'] ?? '') === $id) return ($a['delegable'] ?? true) !== false;
        }
        return false; // acción desconocida: nunca delegable (fail-safe)
    }

    /** Todas las acciones del contrato, aplanadas (módulos + apps + verticales). */
    public static function todasLasAcciones(): array
    {
        $t = self::todo();
        $out = [];
        foreach (($t['modulos'] ?? []) as $m) {
            foreach (($m['acciones'] ?? []) as $a) $out[] = $a;
        }
        foreach (($t['apps'] ?? []) as $app) {
            foreach (($app['acciones'] ?? []) as $a) $out[] = $a;
        }
        foreach (($t['verticales'] ?? []) as $v) {
            foreach (($v['modulos'] ?? []) as $m) {
                foreach (($m['acciones'] ?? []) as $a) $out[] = $a;
            }
        }
        return $out;
    }
}
