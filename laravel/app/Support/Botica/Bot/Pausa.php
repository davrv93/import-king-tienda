<?php

namespace App\Support\Botica\Bot;

use Carbon\Carbon;
use Illuminate\Support\Facades\Cache;

/**
 * Pausa semanal (por defecto viernes 18:00 → sábado 18:00, hora de Lima): sin
 * envíos ni atención. En ese tramo el cliente recibe UN aviso por día y la
 * conversación queda en la bandeja para atenderla al reabrir.
 *
 * Días como Carbon::dayOfWeek: 0 = domingo … 5 = viernes, 6 = sábado.
 */
final class Pausa
{
    public const TZ = 'America/Lima';

    public const MENSAJE = 'Mi king, de viernes 18:00 a sábado 18:00 no hacemos envíos ni atendemos pedidos. Te respondemos el sábado desde las 18:00 🙌';

    /** @return array{0:Carbon,1:Carbon}|null  [inicio, fin] si $ahora cae dentro de la pausa. */
    public static function ventana(array $cfg, Carbon $ahora): ?array
    {
        $p = $cfg['pausa'] ?? [];
        if (empty($p['activa'])) return null;
        $ahora = $ahora->copy()->setTimezone(self::TZ);
        [$dh, $dm] = array_map('intval', explode(':', (string) ($p['desde_hora'] ?? '18:00')) + [0, 0]);
        [$hh, $hm] = array_map('intval', explode(':', (string) ($p['hasta_hora'] ?? '18:00')) + [0, 0]);
        $dDesde = (int) ($p['desde_dia'] ?? 5);
        $dHasta = (int) ($p['hasta_dia'] ?? 6);

        // El inicio más reciente que no pasa de ahora.
        $inicio = $ahora->copy()->setTime($dh, $dm, 0);
        for ($i = 0; $i < 8 && ($inicio->dayOfWeek !== $dDesde || $inicio->gt($ahora)); $i++) $inicio->subDay();
        if ($inicio->dayOfWeek !== $dDesde) return null;

        $fin = $inicio->copy()->addDays(($dHasta - $dDesde + 7) % 7)->setTime($hh, $hm, 0);
        if ($fin->lte($inicio)) $fin->addWeek();
        return $ahora->gte($inicio) && $ahora->lt($fin) ? [$inicio, $fin] : null;
    }

    public static function activa(array $cfg, ?Carbon $ahora = null): bool
    {
        return self::ventana($cfg, $ahora ?? Carbon::now(self::TZ)) !== null;
    }

    /**
     * Texto del aviso: el de la configuración (tal cual, el dueño lo escribió) o el de siempre con las horas configuradas.
     * Sin mensaje propio, `$S` elige una de las cuatro redacciones (Variantes); sin él sale la de siempre (MENSAJE).
     */
    public static function mensaje(array $cfg, ?array &$S = null): string
    {
        $m = trim((string) ($cfg['pausa']['mensaje'] ?? ''));
        if ($m !== '') return str_contains(mb_strtolower($m), 'mi king') ? $m : 'Mi king, ' . lcfirst($m);
        $p = $cfg['pausa'] ?? [];
        $dias = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
        return Variantes::texto($S, 'pausa.aviso', [
            'desde_dia' => $dias[(int) ($p['desde_dia'] ?? 5) % 7], 'desde_hora' => $p['desde_hora'] ?? '18:00',
            'hasta_dia' => $dias[(int) ($p['hasta_dia'] ?? 6) % 7], 'hasta_hora' => $p['hasta_hora'] ?? '18:00',
        ]);
    }

    /** ¿Toca avisar a este cliente hoy? Una vez por cliente y día (20 h). */
    public static function tocaAvisar(int $cid, string $numero, Carbon $ahora): bool
    {
        return Cache::add("bot_ik:pausa:{$cid}:" . preg_replace('/\D/', '', $numero) . ':' . $ahora->copy()->setTimezone(self::TZ)->toDateString(), 1, now()->addHours(20));
    }
}
