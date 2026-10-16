<?php
namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Alertas de DIGEMID publicadas ESTE MES que acaban de entrar al sistema.
 *
 * Su hermano `RetiroDigemidAviso` solo avisa de lo que toca el inventario de la
 * botica, y su cabecera explica por qué: DIGEMID publica decenas de avisos al
 * mes de productos que esta botica no vende, y avisarlos todos convierte el
 * canal en ruido. Este aviso es distinto A PROPÓSITO —se pidió saber de toda
 * alerta nueva del mes, haya stock o no— así que el ruido se controla por otro
 * lado:
 *
 *   · UN mensaje por corte, nunca uno por alerta. Al sincronizar entran
 *     decenas de golpe: un mensaje por cada una sería una ráfaga que nadie
 *     lee y que además tarda minutos en salir por la cola.
 *   · Solo alertas PUBLICADAS este mes. Una ingesta histórica puede traer
 *     cientos de 2021–2025; esas no son novedad para nadie.
 *   · Solo las que acaban de ENTRAR (`created_at` reciente). Sin esto, el
 *     mismo mes se re-anunciaría entero cada vez que llega una alerta más.
 *   · Huella anti-repetición sobre el conjunto de alertas listadas: el mismo
 *     conjunto no se vuelve a mandar aunque el comando corra otra vez.
 *
 * SOBRE «que aún no exista en nuestra base»: aquí ya existe —este aviso lee la
 * base, no el portal—, así que lo que se comprueba es que sea RECIÉN insertada
 * y que no se haya avisado antes. La deduplicación contra el portal la hace
 * antes el ingestor (`DigemidAlertController@ingest`), que salta lo ya conocido.
 */
class AlertaDigemidAviso implements Aviso
{
    /** Cuántas alertas se detallan; el resto va en una línea final. */
    private const MAX_LINEAS = 5;

    /**
     * Ventana de «recién entrada».
     *
     * Con frecuencia 'cortes' el comando pasa dos veces al día, así que 36 h
     * cubre el hueco entre cortes con margen aunque uno falle. Más ancho
     * re-anunciaría cosas ya avisadas; más estrecho las perdería en silencio.
     */
    private const HORAS_NUEVA = 36;

    public static function clave(): string { return 'alerta_digemid'; }

    public static function titulo(): string { return 'Alerta DIGEMID nueva'; }

    public static function descripcion(): string
    {
        return 'Avisa cuando entran alertas de DIGEMID publicadas este mes, en un solo mensaje por corte. No mira si tienes el producto: es el aviso de que salió algo nuevo. Dos cortes al día: 1:00 p. m. y 6:00 p. m.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return true; }

    public static function frecuencia(): string { return 'cortes'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            if (! Schema::hasTable('digemid_alerts')) {
                return $ejemplo
                    ? [self::sinDatos($destino, 'Este sistema no tiene cargado el módulo de alertas de DIGEMID.')]
                    : [];
            }

            $nuevas = self::alertasDelMesRecienEntradas($companyId);

            if ($ejemplo) {
                if (! $nuevas) {
                    return [self::sinDatos(
                        $destino,
                        'Ahora mismo no hay alertas de DIGEMID nuevas de este mes. Cuando entre alguna, llegará un mensaje como este con el número y el motivo.'
                    )];
                }
                $m = self::mensaje($destino, $nuevas);
                $m['texto'] = '[PRUEBA] ' . $m['texto'];
                $m['dedupe'] = null;          // el botón «Probar» debe funcionar siempre
                $m['dedupe_horas'] = 0;
                return [$m];
            }

            if (! $nuevas) return [];

            return [self::mensaje($destino, $nuevas)];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * Alertas publicadas este mes que entraron en las últimas horas.
     *
     * Se excluyen los retiros: esos ya tienen su propio aviso, que además
     * cruza contra el stock. Mandar los dos sería avisar dos veces de lo mismo.
     */
    private static function alertasDelMesRecienEntradas(int $companyId): array
    {
        $q = DB::table('digemid_alerts')
            ->where(function ($w) {
                $w->whereNull('source')->orWhere('source', '<>', 'DIGEMID-RETIRO');
            })
            ->whereNotNull('published_at')
            ->whereBetween('published_at', [
                now()->startOfMonth()->toDateString(),
                now()->endOfMonth()->toDateString(),
            ])
            ->where('created_at', '>=', now()->subHours(self::HORAS_NUEVA));

        // Las filas de DIGEMID son nacionales y van sin empresa; si alguna
        // instancia las guardó con company_id, se respeta su aislamiento.
        if (Schema::hasColumn('digemid_alerts', 'company_id')) {
            $q->where(function ($w) use ($companyId) {
                $w->whereNull('company_id')->orWhere('company_id', $companyId);
            });
        }

        return $q->orderByDesc('published_at')
            ->orderByDesc('id')
            ->limit(200)
            ->get(['id', 'code', 'title', 'published_at'])
            ->map(fn ($a) => [
                'id'        => (int) $a->id,
                'code'      => (string) ($a->code ?? ''),
                'title'     => (string) ($a->title ?? ''),
                'publicada' => (string) ($a->published_at ?? ''),
            ])
            ->all();
    }

    private static function mensaje(string $destino, array $nuevas): array
    {
        $total = count($nuevas);
        $muestra = array_slice($nuevas, 0, self::MAX_LINEAS);

        $l = [];
        $l[] = $total === 1
            ? '📋 *DIGEMID publicó una alerta nueva este mes*'
            : '📋 *DIGEMID publicó ' . $total . ' alertas nuevas este mes*';
        $l[] = '';

        foreach ($muestra as $i => $a) {
            $enc = $a['code'] !== '' ? $a['code'] : 'Alerta sin número';
            $l[] = ($total === 1 ? '' : ($i + 1) . '. ') . '*' . mb_substr($enc, 0, 60) . '*';

            $motivo = trim($a['title']);
            // El título suele repetir el número; no se pinta dos veces.
            if ($motivo !== '' && mb_stripos($motivo, $enc) === false) {
                $l[] = '   ' . mb_substr($motivo, 0, 110);
            }
        }

        if ($total > self::MAX_LINEAS) {
            $l[] = '';
            $l[] = '…y ' . ($total - self::MAX_LINEAS) . ' más.';
        }

        $l[] = '';
        $l[] = '👉 Revísalas en Alertas DIGEMID. Si alguna toca un lote que tienes, te llega aparte el aviso de retiro.';

        // Huella sobre el conjunto listado: el mismo conjunto no se repite, y
        // una alerta más cambia la clave y vuelve a salir.
        $ids = array_map(fn ($a) => $a['id'], $nuevas);
        sort($ids);

        return [
            'numero' => $destino,
            'texto'  => implode("\n", $l),
            'dedupe' => 'alerta_digemid:' . md5(implode(',', $ids)),
            // Una semana: pasado el corte, repetir el mismo grupo no aporta.
            'dedupe_horas' => 24 * 7,
        ];
    }

    private static function sinDatos(string $destino, string $texto): array
    {
        return [
            'numero'       => $destino,
            'texto'        => '[PRUEBA] ' . $texto,
            'dedupe'       => null,
            'dedupe_horas' => 0,
        ];
    }
}
