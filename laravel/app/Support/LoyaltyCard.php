<?php

namespace App\Support;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * LoyaltyCard — regla del Programa de Puntos (tarjeta digital) del plan MICRO.
 *
 * Regla de negocio (defaults): cada S/ 10 de compra = 1 punto; al juntar 25
 * puntos el cliente tiene S/ 5 de descuento. Los puntos ganados NUNCA se
 * persisten: se derivan de las ventas no anuladas del cliente, y el saldo es
 * ganados − canjeados (tabla loyalty_redemptions). Sin hooks en la venta.
 *
 * Configurable vía system_settings (App\Support\GlobalSetting), con override
 * por empresa para el pod micro compartido:
 *   loyalty.c{companyId}.sol_per_point   → gana a  loyalty.sol_per_point   → 10
 *   loyalty.c{companyId}.reward_points   → gana a  loyalty.reward_points   → 25
 *   loyalty.c{companyId}.reward_discount → gana a  loyalty.reward_discount → 5
 *   loyalty.c{companyId}.enabled         → gana a  loyalty.enabled         → true
 *
 * La ESCRITURA de esas claves (solo las de empresa, nunca las globales) vive en
 * LoyaltyController@updateConfig — la pantalla de Configuración del programa.
 *
 * WhatsApp: el sistema NO tiene API de WhatsApp Business; el patrón de la casa
 * (ReceivablesController / ExpiringPromosView) es que el backend arme el TEXTO
 * y el frontend abra un enlace wa.me para que el cajero lo mande en un tap.
 * Este builder centraliza ese texto: cuando exista un proveedor real (Twilio,
 * Cloud API), se enchufa aquí sin tocar el resto.
 */
class LoyaltyCard
{
    /** Defaults de la regla (fallback si system_settings no define nada). */
    public const DEFAULT_SOL_PER_POINT   = 10.0; // S/ de compra que valen 1 punto
    public const DEFAULT_REWARD_POINTS   = 25;   // puntos que desbloquean el descuento
    public const DEFAULT_REWARD_DISCOUNT = 5.0;  // S/ de descuento por canje
    public const DEFAULT_ENABLED         = true; // el programa arranca activo

    /** Topes de la configuración (mismos que valida LoyaltyController). */
    public const MAX_SOL_PER_POINT   = 1000.0;
    public const MAX_REWARD_POINTS   = 10000;
    public const MAX_REWARD_DISCOUNT = 10000.0;

    /** Estados de venta que NO suman puntos (mismo criterio que MicroAppGate). */
    public const VOID_STATUSES = ['cancelado', 'cancelada', 'anulado', 'anulada', 'void', 'cancelled'];

    /** Cláusula SQL "venta no anulada" (alias opcional de sales). */
    public static function notVoidSql(string $alias = ''): string
    {
        $col = ($alias ? $alias . '.' : '') . 'status';
        return "COALESCE(lower({$col}),'') NOT IN ('" . implode("','", self::VOID_STATUSES) . "')";
    }

    /** Clave de system_settings de ESTA empresa (la global nunca se escribe). */
    public static function settingKey(int $companyId, string $key): string
    {
        return "loyalty.c{$companyId}.{$key}";
    }

    /** Regla de fábrica, para que la UI pueda ofrecer «restaurar valores». */
    public static function defaults(): array
    {
        return [
            'sol_per_point'   => self::DEFAULT_SOL_PER_POINT,
            'reward_points'   => self::DEFAULT_REWARD_POINTS,
            'reward_discount' => self::DEFAULT_REWARD_DISCOUNT,
        ];
    }

    /** Regla vigente para la empresa: override por tenant → global → default. */
    public static function config(?int $companyId): array
    {
        $read = function (string $key, $default, bool $int = false) use ($companyId) {
            $val = null;
            if ($companyId) {
                $val = GlobalSetting::get(self::settingKey($companyId, $key));
            }
            if ($val === null || $val === '') {
                $val = GlobalSetting::get("loyalty.{$key}");
            }
            if ($val === null || $val === '' || ! is_numeric($val)) {
                return $default;
            }
            $num = $int ? (int) $val : (float) $val;
            return $num > 0 ? $num : $default;
        };

        // `enabled` es booleano, no numérico: se lee aparte del closure de arriba.
        $flag = null;
        if ($companyId) {
            $flag = GlobalSetting::get(self::settingKey($companyId, 'enabled'));
        }
        if ($flag === null || $flag === '') {
            $flag = GlobalSetting::get('loyalty.enabled');
        }
        $enabled = ($flag === null || $flag === '')
            ? self::DEFAULT_ENABLED
            : (filter_var($flag, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE) ?? self::DEFAULT_ENABLED);

        return [
            'sol_per_point'   => $read('sol_per_point', self::DEFAULT_SOL_PER_POINT),
            'reward_points'   => $read('reward_points', self::DEFAULT_REWARD_POINTS, true),
            'reward_discount' => $read('reward_discount', self::DEFAULT_REWARD_DISCOUNT),
            'enabled'         => $enabled,
        ];
    }

    /**
     * Fórmula de la tarjeta a partir de datos YA agregados. Único lugar donde
     * viven las cuentas: lo usan tanto balance() (un cliente, 2 consultas) como
     * el listado de LoyaltyController@customers (N clientes, consultas
     * agregadas). No dupliques la regla, llama aquí.
     */
    public static function card(float $spent, int $redeemed, int $salesCount, array $cfg): array
    {
        $earned = (int) floor($spent / max(0.01, (float) $cfg['sol_per_point']));
        $points = max(0, $earned - $redeemed);

        $rewardPoints = max(1, (int) $cfg['reward_points']);
        $rewardsAvailable = intdiv($points, $rewardPoints);

        return [
            'points'            => $points,
            'earned'            => $earned,
            'redeemed'          => $redeemed,
            'total_spent'       => round($spent, 2),
            'sales_count'       => $salesCount,
            'reward_available'  => $rewardsAvailable > 0,
            'rewards_available' => $rewardsAvailable,
            'next_reward'       => [
                'points_needed' => $rewardPoints - ($points % $rewardPoints),
                'discount'      => round((float) $cfg['reward_discount'], 2),
            ],
        ];
    }

    /** Número «bonito» para JSON: 10 en vez de 10.0, 7.5 en vez de 7.500. */
    public static function num($v)
    {
        $f = round((float) $v, 2);
        return abs($f - round($f)) < 0.005 ? (int) round($f) : $f;
    }

    /** Config lista para responder por API (números normalizados). */
    public static function configPayload(?int $companyId, ?array $cfg = null): array
    {
        $cfg = $cfg ?: self::config($companyId);
        return [
            'sol_per_point'   => self::num($cfg['sol_per_point']),
            'reward_points'   => (int) $cfg['reward_points'],
            'reward_discount' => self::num($cfg['reward_discount']),
            'enabled'         => (bool) ($cfg['enabled'] ?? self::DEFAULT_ENABLED),
        ];
    }

    /**
     * Estado de la tarjeta del cliente, SIEMPRE derivado de datos reales:
     * ganados = floor(Σ total ventas no anuladas / sol_per_point);
     * saldo = ganados − canjeados. Cliente sin ventas ⇒ 0, sin demos.
     */
    public static function balance(int $companyId, int $customerId, ?array $cfg = null): array
    {
        $cfg = $cfg ?: self::config($companyId);

        $spent = 0.0;
        $salesCount = 0;
        if (Schema::hasTable('sales') && Schema::hasColumn('sales', 'customer_id')) {
            $row = DB::table('sales')
                ->selectRaw('COALESCE(SUM(total),0) AS spent, COUNT(*) AS n')
                ->where('company_id', $companyId)
                ->where('customer_id', $customerId)
                ->whereRaw(self::notVoidSql())
                ->first();
            $spent      = (float) ($row->spent ?? 0);
            $salesCount = (int) ($row->n ?? 0);
        }

        $redeemed = 0;
        if (Schema::hasTable('loyalty_redemptions')) {
            $redeemed = (int) DB::table('loyalty_redemptions')
                ->where('company_id', $companyId)
                ->where('customer_id', $customerId)
                ->sum('points');
        }

        return self::card($spent, $redeemed, $salesCount, $cfg);
    }

    /**
     * Texto de la tarjeta digital para WhatsApp. Sobrio: solo 👋 y ⭐.
     *   «Hola María 👋 Tu tarjeta de Botica San José: ⭐ 23 puntos.
     *    ¡Te faltan 2 puntos para tu descuento de S/ 5!»
     */
    public static function waMessage(string $customerName, string $storeName, array $balance, array $cfg): string
    {
        $nombre = self::firstName($customerName);
        $pts    = (int) $balance['points'];
        $msg = 'Hola ' . $nombre . ' 👋 Tu tarjeta de ' . trim($storeName) . ': ⭐ '
             . $pts . ' ' . ($pts === 1 ? 'punto' : 'puntos') . '. ';

        $discount = self::soles((float) $cfg['reward_discount']);
        $n        = (int) $balance['rewards_available'];
        if ($n >= 1) {
            $msg .= $n === 1
                ? '¡Tienes un descuento de ' . $discount . ' disponible! Preséntalo en tu próxima compra.'
                : '¡Tienes ' . self::soles($n * (float) $cfg['reward_discount']) . ' en descuentos disponibles! Preséntalos en tu próxima compra.';
        } elseif ($pts > 0) {
            $faltan = (int) $balance['next_reward']['points_needed'];
            $msg .= '¡Te faltan ' . $faltan . ' ' . ($faltan === 1 ? 'punto' : 'puntos')
                  . ' para tu descuento de ' . $discount . '!';
        } else {
            $msg .= 'Cada ' . self::soles((float) $cfg['sol_per_point']) . ' de compra suma 1 punto; al juntar '
                  . (int) $cfg['reward_points'] . ' tienes ' . $discount . ' de descuento.';
        }
        return $msg;
    }

    /**
     * Celular en formato wa.me (solo dígitos, con código de país). Números
     * peruanos: 9 dígitos empezando en 9 ⇒ se antepone 51 (mismo criterio que
     * CreditoClienteDetalleView). Devuelve null si no hay número usable.
     */
    public static function waPhone(?string $raw): ?string
    {
        $digits = preg_replace('/\D+/', '', (string) $raw);
        $digits = preg_replace('/^0+/', '', $digits);
        if ($digits === '' || strlen($digits) < 8) {
            return null;
        }
        if (strlen($digits) === 9 && $digits[0] === '9') {
            return '51' . $digits;
        }
        return $digits; // ya trae código de país (511..., 549..., etc.)
    }

    /** Enlace wa.me listo para abrir (el cajero lo manda en un tap). */
    public static function waLink(string $phone, string $message): string
    {
        return 'https://wa.me/' . $phone . '?text=' . rawurlencode($message);
    }

    /** «S/ 5» si es entero, «S/ 7.50» si no. */
    public static function soles(float $v): string
    {
        $entero = abs($v - round($v)) < 0.005;
        return 'S/ ' . ($entero ? (string) (int) round($v) : number_format($v, 2, '.', ''));
    }

    /**
     * Primer nombre presentable: si el registro viene «APELLIDOS, NOMBRES»
     * toma el primer nombre tras la coma; si no, la primera palabra.
     */
    public static function firstName(string $fullName): string
    {
        $name = trim($fullName);
        if ($name === '') {
            return 'vecino';
        }
        if (strpos($name, ',') !== false) {
            $name = trim(substr($name, strpos($name, ',') + 1)) ?: $name;
        }
        $first = preg_split('/\s+/u', $name)[0] ?? $name;
        return mb_convert_case(mb_strtolower($first, 'UTF-8'), MB_CASE_TITLE, 'UTF-8');
    }
}
