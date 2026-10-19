<?php

namespace App\Support\Botica;

use App\Support\GlobalSetting;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Prospectos de WhatsApp: cada conversación con su etapa, su orden y quién la
 * atiende (bot o una persona). La fila es whatsapp_conversaciones.
 *
 * «Tomar» no depende de que la app Avisos v2 esté activa (su versión sí): en
 * Import King la bandeja vive en Tienda → WhatsApp y el bot de ventas debe
 * callarse con un cliente tomado aunque esa app esté pausada.
 */
class Prospectos
{
    /** Horas que dura una conversación tomada: a mano 12 h; por el bot o el teléfono 2 h. */
    private const HORAS_MANO = 12;
    private const HORAS_AUTO = 2;

    public static function disponible(): bool
    {
        try {
            return Schema::hasTable('whatsapp_conversaciones') && Schema::hasColumn('whatsapp_conversaciones', 'etapa');
        } catch (\Throwable $e) {
            return false;
        }
    }

    public static function tomada(int $cid, string $numero): bool
    {
        if (! self::disponible()) return false;
        $c = DB::table('whatsapp_conversaciones')->where('company_id', $cid)->where('numero', self::digitos($numero))
            ->where('estado', 'humano')->first(['tomada_por', 'tomada_at']);
        if (! $c || ! $c->tomada_at) return false;
        $horas = $c->tomada_por ? self::HORAS_MANO : self::HORAS_AUTO;
        return strtotime((string) $c->tomada_at) > time() - $horas * 3600;
    }

    public static function tomar(int $cid, string $numero, ?int $userId, string $origen = 'celular'): void
    {
        DB::table('whatsapp_conversaciones')->updateOrInsert(
            ['company_id' => $cid, 'numero' => self::digitos($numero)],
            ['estado' => 'humano', 'tomada_por' => $userId, 'tomada_at' => now(), 'updated_at' => now()]
        );
        $quien = $userId ? (string) (DB::table('users')->where('id', $userId)->value('name') ?? 'una persona') : null;
        // Sin usuario hay dos orígenes: el vendedor desde su celular, o el propio bot al derivar.
        $paso = $userId ? 'tomada' : ($origen === 'bot' ? 'tomada.por_bot' : 'tomada.desde_celular');
        $texto = $userId ? "La tomó {$quien}: el bot se calla " . self::HORAS_MANO . ' h'
            : ($origen === 'bot' ? 'El bot la pasó al asesor: se calla ' . self::HORAS_AUTO . ' h' : 'El vendedor escribió desde el celular: el bot se calla ' . self::HORAS_AUTO . ' h');
        Traza::anotar($cid, $numero, 'persona', $paso, $texto, ['user_id' => $userId, 'origen' => $userId ? 'persona' : $origen]);
    }

    public static function devolver(int $cid, string $numero, ?int $userId = null): void
    {
        DB::table('whatsapp_conversaciones')->where('company_id', $cid)->where('numero', self::digitos($numero))
            ->update(['estado' => 'bot', 'tomada_por' => null, 'updated_at' => now()]);
        Traza::anotar($cid, $numero, 'persona', 'devuelta', 'Devuelta al bot', ['user_id' => $userId]);
    }

    /** Días sin mensajes para dar un prospecto por perdido (ajuste de la empresa; 7 por defecto). */
    public static function diasPerdido(int $cid): int
    {
        $d = (int) GlobalSetting::get("pago_wa.c{$cid}.perdido_dias");
        return $d >= 1 && $d <= 90 ? $d : 7;
    }

    /**
     * Los que llevan días sin escribir y no cerraron pasan a «perdido». Se
     * hace al listar (no hace falta un cron): la etapa solo importa cuando
     * alguien mira el tablero.
     */
    public static function marcarPerdidos(int $cid): void
    {
        DB::table('whatsapp_conversaciones')->where('company_id', $cid)
            ->whereIn('etapa', ['nuevo', 'interesado', 'cotizando', 'orden'])
            ->where('ultimo_mensaje_at', '<', now()->subDays(self::diasPerdido($cid)))
            ->update(['etapa' => 'perdido', 'etapa_at' => now(), 'updated_at' => now()]);
    }

    /** Etapa que sugiere el texto del cliente, sin IA: palabras de precio o de interés. */
    public static function etapaPorTexto(string $texto): ?string
    {
        $t = mb_strtolower($texto);
        if (preg_match('/\b(precio|precios|cu[aá]nto|cuesta|costo|por mayor|al por mayor|mayorista|docena|cotiza|cotizaci[oó]n|unidades)\b/u', $t)) return 'cotizando';
        if (preg_match('/\b(cat[aá]logo|tienes|tienen|hay|stock|disponible|perfumes?|fragancias?|info|informaci[oó]n|modelos?)\b/u', $t)) return 'interesado';
        return null;
    }

    private static function digitos(string $n): string
    {
        return preg_replace('/\D/', '', $n);
    }
}
