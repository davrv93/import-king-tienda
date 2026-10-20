<?php

namespace App\Support\Botica;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Campañas de marca (app «campanas» del Hub).
 *
 * Una campaña agrupa las órdenes de una marca que llega en una fecha (Armaf,
 * Hawas…) para que no se mezclen en la misma hoja. La regla de asignación
 * vive aquí y la usan TODOS los sitios que crean una orden (tienda web,
 * WhatsApp, voucher): `alCrear()` devuelve la columna a sumar al insert, o
 * nada si la app no está instalada o la base no tiene la columna.
 *
 * Gate: mismo patrón que VentaWaApp (fail-closed, caché 30 s). Con la app
 * apagada, ninguna orden nueva recibe campaña y las ya asignadas se quedan
 * como están.
 */
class Campanas
{
    public const SLUG = 'campanas';

    /** Paleta de la etiqueta: nombres de token del sistema, nunca un color escrito a mano. */
    public const COLORES = ['primary', 'info', 'success', 'warning', 'danger', 'yape', 'plin', 'muted'];

    private static ?bool $hayColumna = null;

    public static function activa(int $companyId): bool
    {
        if ($companyId <= 0) return false;

        return (bool) Cache::remember(self::SLUG . ":{$companyId}", 30, function () use ($companyId) {
            try {
                if (! Schema::hasTable('core_app_installations')) return false;
                return DB::table('core_app_installations')
                    ->where('company_id', $companyId)
                    ->where('app_slug', self::SLUG)
                    ->where('status', 'active')
                    ->exists();
            } catch (\Throwable $e) {
                return false;   // fail-closed: sin certeza, sin app
            }
        });
    }

    /** La caché del gate, para las pruebas y para cuando el Hub instala o apaga la app. */
    public static function olvidar(int $companyId): void
    {
        Cache::forget(self::SLUG . ":{$companyId}");
        self::$hayColumna = null;
    }

    /** ¿La base tiene la tabla y la columna? (pods sin la migración: nada cambia) */
    public static function disponible(): bool
    {
        if (self::$hayColumna === null) {
            try {
                self::$hayColumna = Schema::hasTable('campanas') && Schema::hasColumn('wa_pedidos', 'campana_id');
            } catch (\Throwable $e) {
                self::$hayColumna = false;
            }
        }
        return self::$hayColumna;
    }

    /**
     * La campaña que recibe una orden creada en `$fecha` (hoy si no se dice):
     *  - abierta y vigente: fecha_inicio ≤ fecha ≤ fecha_fin (o sin fecha_fin);
     *  - si hay varias vigentes, la marcada «actual»; si ninguna lo está, la
     *    que empezó más tarde (la más nueva);
     *  - si no hay ninguna vigente, null: la orden queda sin campaña.
     */
    public static function vigente(int $companyId, ?string $fecha = null): ?object
    {
        if ($companyId <= 0 || ! self::disponible()) return null;
        $dia = $fecha ? substr($fecha, 0, 10) : now()->toDateString();
        try {
            $vivas = DB::table('campanas')->where('company_id', $companyId)
                ->where('estado', 'abierta')
                ->where('fecha_inicio', '<=', $dia)
                ->where(fn ($q) => $q->whereNull('fecha_fin')->orWhere('fecha_fin', '>=', $dia))
                ->orderByDesc('actual')->orderByDesc('fecha_inicio')->orderByDesc('id')
                ->get();
        } catch (\Throwable $e) {
            return null;
        }
        if ($vivas->isEmpty()) return null;
        return $vivas->firstWhere('actual', true) ?? $vivas->first();
    }

    /** Id de la campaña para una orden nueva, o null (app apagada, sin columna o sin campaña vigente). */
    public static function idParaOrden(int $companyId, ?string $fecha = null): ?int
    {
        if (! self::activa($companyId) || ! self::disponible()) return null;
        $c = self::vigente($companyId, $fecha);
        return $c ? (int) $c->id : null;
    }

    /**
     * Columna a sumar al insert de wa_pedidos: `['campana_id' => N]` o `[]`.
     * Vacío cuando la base no tiene la columna, así el insert no revienta en
     * un pod sin la migración.
     */
    public static function alCrear(int $companyId, ?string $fecha = null): array
    {
        if (! self::disponible()) return [];
        return ['campana_id' => self::idParaOrden($companyId, $fecha)];
    }

    /** Completa la campaña de una orden que aún no tiene (p. ej. la orden vacía que el bot rellena). */
    public static function completar(int $companyId, int $pedidoId): void
    {
        if (! self::disponible() || ! self::activa($companyId)) return;
        try {
            $p = DB::table('wa_pedidos')->where('company_id', $companyId)->where('id', $pedidoId)->first(['id', 'campana_id', 'created_at']);
            if (! $p || $p->campana_id) return;
            $id = self::idParaOrden($companyId, (string) $p->created_at);
            if ($id) DB::table('wa_pedidos')->where('id', $p->id)->update(['campana_id' => $id]);
        } catch (\Throwable $e) {
            // La campaña es una etiqueta: nunca impide registrar el pedido.
        }
    }

    /** Mapa id → {id, nombre, color} de las campañas de la empresa, para etiquetar filas. */
    public static function mapa(int $companyId): array
    {
        if ($companyId <= 0 || ! self::disponible()) return [];
        try {
            return DB::table('campanas')->where('company_id', $companyId)->get(['id', 'nombre', 'color'])
                ->mapWithKeys(fn ($c) => [(int) $c->id => ['id' => (int) $c->id, 'nombre' => $c->nombre, 'color' => self::color($c->color)]])
                ->all();
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** Un color de la paleta o null: lo que no es un token conocido no se guarda. */
    public static function color(?string $c): ?string
    {
        $c = strtolower(trim((string) $c));
        return in_array($c, self::COLORES, true) ? $c : null;
    }
}
