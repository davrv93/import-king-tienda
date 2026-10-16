<?php
namespace App\Support\Avisos;

use App\Http\Controllers\Api\MorningReportController;
use App\Support\WhatsApp;

/**
 * Meta del mes cumplida — el único aviso que da una buena noticia.
 *
 * DE DÓNDE SALE EL NÚMERO. No se recalcula nada: se pide el bloque `meta_mes`
 * de MorningReportController@buildBrief, que es exactamente el mismo que
 * alimentan el Dashboard, el reporte matutino y BI Comercial. La meta puede
 * venir del tablero «Metas de ventas» del mes, de la meta rápida del Dashboard
 * o de la microapp BI Comercial (MonthlyGoal resuelve esa prioridad), y el
 * acumulado del mes excluye las ventas anuladas. Calcularlo aparte aquí
 * significaría que un día el WhatsApp diga «meta cumplida» y el Dashboard diga
 * que falta — y a partir de ese día ninguno de los dos vale.
 *
 * UNA VEZ POR MES, NO UNA POR DÍA. `achieved` sigue en true el resto del mes a
 * propósito (así el Dashboard puede seguir mostrando la felicitación), de modo
 * que sin freno este aviso saldría todos los días hasta fin de mes y la buena
 * noticia se volvería spam. El freno es la huella de la cola: lleva el mes
 * dentro («meta_cumplida:2026-08») y vive hasta que el mes termina. El mes
 * siguiente la clave cambia sola y el aviso puede volver a salir.
 *
 * EFECTO COLATERAL CONOCIDO: MonthlyGoal::block() sella la fecha de
 * cumplimiento en companies.config_json la primera vez que ve la meta
 * alcanzada. No es cosa de este aviso —el reporte matutino ya lo hace cada
 * mañana— y es idempotente, pero conviene saberlo: pedir el bloque escribe.
 */
class MetaCumplidaAviso implements Aviso
{
    public static function clave(): string { return 'meta_cumplida'; }

    public static function titulo(): string { return 'Meta del mes cumplida'; }

    public static function descripcion(): string
    {
        return 'Te avisa una sola vez, el día que las ventas del mes alcanzan la meta que configuraste. Si no tienes meta puesta, no se envía nada.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return true; }

    public static function frecuencia(): string { return 'diario'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            $meta = (new MorningReportController())->buildBrief($companyId)['meta_mes'] ?? null;

            if ($ejemplo) return self::ejemplo($destino, $meta);

            // Sin meta configurada no hay nada que cumplir, y aún sin cumplirse
            // no hay noticia. Este aviso solo habla cuando ya se logró.
            if (! is_array($meta) || empty($meta['achieved'])) return [];

            return [[
                'numero'       => $destino,
                'texto'        => self::textoCumplida($meta),
                'dedupe'       => 'meta_cumplida:' . now()->format('Y-m'),
                'dedupe_horas' => self::horasHastaFinDeMes(),
            ]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * El ejemplo dice la verdad del mes en curso, sea cual sea:
     *   · sin meta configurada → se explica que por eso no llegará nunca, que es
     *     el fallo más probable y el que el botón «Probar» tiene que destapar;
     *   · meta puesta y aún no alcanzada → el avance real, aclarando que el
     *     aviso de verdad sale recién al llegar;
     *   · ya cumplida → el mensaje real, tal cual.
     */
    private static function ejemplo(string $destino, $meta): array
    {
        if (! is_array($meta)) {
            $texto = '🎯 Prueba del aviso de meta cumplida. Tu botica no tiene una meta de ventas configurada para este mes, así que este aviso NO se enviaría nunca. Ponla en el Dashboard (o en Metas de ventas) y desde ahí te aviso el día que la alcances.';
        } elseif (! empty($meta['achieved'])) {
            $texto = self::textoCumplida($meta) . "\n\n(Mensaje de prueba: la meta de este mes ya está cumplida.)";
        } else {
            $texto = '🎯 Prueba del aviso de meta cumplida. Todavía no la alcanzas: llevas '
                . self::soles((float) $meta['month_to_date']) . ' de una meta de '
                . self::soles((float) $meta['monthly']) . ' ('
                . self::pct($meta['progress_pct']) . ', esperado a hoy ' . self::pct($meta['expected_pct']) . '). '
                . 'Te faltan ' . self::soles((float) ($meta['remaining'] ?? 0)) . '. '
                . 'El aviso de verdad te llega el día que la cumplas, una sola vez.';
        }

        return [[
            'numero'       => $destino,
            'texto'        => $texto,
            'dedupe'       => null,   // el botón «Probar» debe funcionar siempre
            'dedupe_horas' => 0,
        ]];
    }

    private static function textoCumplida(array $m): string
    {
        $vendido = (float) ($m['month_to_date'] ?? 0);
        $meta    = (float) ($m['monthly'] ?? 0);

        $l = [];
        $l[] = '🎉 ¡Meta del mes cumplida!';
        $l[] = 'Vendiste ' . self::soles($vendido) . ' sobre una meta de ' . self::soles($meta)
            . ' (' . self::pct($m['progress_pct'] ?? 0) . ').';

        // Cuánto se adelantó respecto del ritmo esperado: es la parte que se
        // celebra de verdad, y sale del mismo bloque, sin cuentas nuevas.
        $esperado = (float) ($m['expected_pct'] ?? 0);
        if ($esperado > 0 && $esperado < 100) {
            $l[] = 'A estas alturas del mes lo esperado era ' . self::pct($esperado) . '.';
        }

        $proyeccion = (float) ($m['projection'] ?? 0);
        if ($proyeccion > $vendido) {
            $l[] = 'Al ritmo de hoy cierras el mes en ' . self::soles($proyeccion) . '.';
        }

        $l[] = '';
        $l[] = 'Define la meta del próximo periodo desde el Dashboard.';
        return implode("\n", $l);
    }

    /**
     * Cuánto debe durar la huella. Se estira hasta pasado el fin de mes para
     * que el aviso no pueda repetirse ni el último día; a partir del día 1 la
     * clave del mes nuevo ya es otra, así que estirarla de más no bloquea nada.
     */
    private static function horasHastaFinDeMes(): int
    {
        $horas = (int) ceil((strtotime(date('Y-m-t') . ' 23:59:59') - time()) / 3600);
        return max(24, $horas + 24);
    }

    private static function pct($v): string
    {
        return number_format((float) $v, 1, '.', ',') . '%';
    }

    private static function soles(float $v): string
    {
        return 'S/ ' . number_format($v, 2, '.', ',');
    }
}
