<?php

namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Números autorizados adicionales del canal WhatsApp de una empresa.
 *
 * El «destino» (titular) sigue siendo el superusuario implícito: esta clase
 * administra a los DEMÁS. Permisos por número: `puede_gerencia` (menú del
 * asistente), `recibe_avisos` (copia de los avisos del negocio; la columna
 * `avisos` permite acotar a tipos concretos: null = todos), `puede_facturas`
 * (registrar facturas mandando la foto).
 *
 * Todo defensivo: sin la tabla —una instancia sin migrar— cada método devuelve
 * «nadie», y el sistema se comporta exactamente como antes de esta función.
 */
class Contactos
{
    public static function disponible(): bool
    {
        try {
            return Schema::hasTable('whatsapp_contactos');
        } catch (\Throwable $e) {
            return false;
        }
    }

    /** Contactos activos de la empresa (para listarlos en el bot). */
    public static function de(int $companyId): array
    {
        if (! self::disponible()) return [];

        return DB::table('whatsapp_contactos')
            ->where('company_id', $companyId)->where('activo', true)
            ->orderBy('id')->get()->all();
    }

    /** ¿Este número tiene el permiso pedido? (puede_gerencia | recibe_avisos | puede_facturas) */
    public static function permite(int $companyId, string $numero, string $permiso): bool
    {
        if (! self::disponible()) return false;
        if (! in_array($permiso, ['puede_gerencia', 'recibe_avisos', 'puede_facturas'], true)) return false;

        $n = WhatsApp::normalizar($numero);
        if (! $n) return false;

        $c = DB::table('whatsapp_contactos')
            ->where('company_id', $companyId)->where('numero', $n)
            ->where('activo', true)->first();

        return $c !== null && (bool) $c->$permiso;
    }

    /**
     * Números que deben recibir COPIA de un aviso (además del titular).
     * `$excluir` evita mandarle su propia copia a quien originó el evento.
     *
     * @return string[]
     */
    public static function paraAviso(int $companyId, string $aviso, ?string $excluir = null): array
    {
        if (! self::disponible()) return [];

        $ex = $excluir ? WhatsApp::normalizar($excluir) : null;
        $salida = [];

        foreach (self::de($companyId) as $c) {
            if (! (bool) $c->recibe_avisos) continue;
            if ($ex && $c->numero === $ex) continue;

            // null = todos los tipos; lista JSON = solo esos (vacía = ninguno).
            if ($c->avisos !== null) {
                $lista = json_decode((string) $c->avisos, true);
                if (is_array($lista) && ! in_array($aviso, $lista, true)) continue;
            }

            $salida[] = $c->numero;
        }

        return array_values(array_unique($salida));
    }

    /**
     * Alta (o reactivación) de un contacto. Devuelve el número normalizado o
     * null si el número no es un celular válido.
     */
    public static function agregar(int $companyId, string $numero, string $nombre): ?string
    {
        if (! self::disponible()) return null;

        $n = WhatsApp::normalizar($numero);
        if (! $n) return null;

        $ahora = now();
        $existe = DB::table('whatsapp_contactos')
            ->where('company_id', $companyId)->where('numero', $n)->first();

        if ($existe) {
            DB::table('whatsapp_contactos')->where('id', $existe->id)->update([
                'nombre'     => mb_substr(trim($nombre), 0, 80) ?: $existe->nombre,
                'activo'     => true,
                'updated_at' => $ahora,
            ]);
        } else {
            DB::table('whatsapp_contactos')->insert([
                'company_id' => $companyId,
                'numero'     => $n,
                'nombre'     => mb_substr(trim($nombre), 0, 80),
                'activo'     => true,
                'created_at' => $ahora,
                'updated_at' => $ahora,
            ]);
        }

        return $n;
    }

    /**
     * Nivel de permisos del flujo del bot:
     * 1 = solo consultas · 2 = consultas + avisos · 3 = todo (+ facturas).
     */
    public static function asignarNivel(int $companyId, string $numero, int $nivel): bool
    {
        if (! self::disponible()) return false;

        $n = WhatsApp::normalizar($numero);
        if (! $n || $nivel < 1 || $nivel > 3) return false;

        return (bool) DB::table('whatsapp_contactos')
            ->where('company_id', $companyId)->where('numero', $n)
            ->update([
                'puede_gerencia' => true,
                'recibe_avisos'  => $nivel >= 2,
                'puede_facturas' => $nivel >= 3,
                'avisos'         => null,   // todos los tipos; la UI podrá acotar después
                'updated_at'     => now(),
            ]);
    }

    /** Baja lógica: conserva el historial pero el número pierde todo poder. */
    public static function quitar(int $companyId, string $numero): bool
    {
        if (! self::disponible()) return false;

        $n = WhatsApp::normalizar($numero);
        if (! $n) return false;

        $tocados = DB::table('whatsapp_contactos')
            ->where('company_id', $companyId)->where('numero', $n)
            ->update(['activo' => false, 'updated_at' => now()]);

        if ($tocados) Log::info("Contactos WhatsApp: {$n} dado de baja en empresa {$companyId}.");

        return (bool) $tocados;
    }
}
