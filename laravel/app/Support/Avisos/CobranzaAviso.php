<?php
namespace App\Support\Avisos;

use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Recordatorio de deuda (fiado) al cliente que la tiene vencida.
 *
 * LOS CRITERIOS NO SON NUEVOS. La cobranza ya existe y vive en
 * ReceivablesController: qué cuenta como deuda abierta (status pendiente o
 * parcial), cuál es el saldo (amount − paid_amount), cuándo está vencida
 * (due_date anterior a hoy) y cada cuánto se puede volver a recordar sin
 * acosar (`recordatorioAlertas`: los que no reciben un recordatorio hace más
 * de N días, N=7 por defecto). Aquí se REUSAN tal cual. Inventar un criterio
 * propio —«deuda mayor a S/50», «a los 3 días»— produciría un WhatsApp que
 * contradice la pantalla de cobranza que el dueño está mirando, y el cliente
 * recibiría un monto que no cuadra con el que le dicen en el mostrador.
 *
 * SE LEE `last_reminder_at` PERO NO SE ESCRIBE. El estampado es del flujo
 * manual (el cajero que aprieta «recordar» en la pantalla): si este aviso
 * también lo pisara, el dueño perdería el dato de qué hizo ÉL y qué hizo el
 * automático, y ambos flujos se silenciarían mutuamente. La repetición de este
 * aviso la controla la huella de la cola, que es para lo que existe.
 *
 * TONO: es una deuda real y reconocida, no una acusación. Se recuerda, se dan
 * los números exactos y se ofrece coordinar. Nada de amenazas de reporte ni de
 * lenguaje legal — eso, además de innecesario, es lo que hace que alguien
 * bloquee y reporte el número de la botica.
 */
class CobranzaAviso implements Aviso
{
    /**
     * Tope duro por empresa y corrida. La propia pantalla de cobranza lista
     * 15 candidatos; aquí se permite el doble porque el automático corre a
     * diario y no hay nadie mirando, pero nunca «todos los morosos»: una
     * botica con el cuaderno grande sacaría cientos de mensajes de golpe y
     * ese patrón es exactamente el que WhatsApp bloquea.
     */
    private const TOPE = 30;

    /** Días sin recordatorio antes de volver a escribir (mismo default que la pantalla). */
    private const DIAS_ENTRE_RECORDATORIOS = 7;

    /** Salida obligatoria: es lo que evita el reporte. */
    private const SALIDA = "\n\nSi no deseas recibir estos mensajes, responde BAJA.";

    public static function clave(): string { return 'cobranza'; }
    public static function titulo(): string { return 'Recordatorio de deuda vencida'; }

    public static function descripcion(): string
    {
        return 'Al cliente con crédito vencido al que no se le recuerda hace más de una semana. '
            . 'Usa los mismos saldos y vencimientos de la pantalla de Cobranza.';
    }

    public static function publico(): string { return 'cliente'; }

    /** APAGADO: una cobranza automática mal calibrada quema la relación y el número. */
    public static function porDefecto(): bool { return false; }

    public static function frecuencia(): string { return 'diario'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $co = self::empresa($companyId);
            if (! $co) return [];
            $marca = self::marca($co);

            $filas = self::deudores($companyId);

            $out = [];
            foreach ($filas as $f) {
                if (count($out) >= self::TOPE) break;

                $cid = (int) $f->customer_id;
                if (! Cola::clientePermiteWhatsApp($cid)) continue;

                $numero = WhatsApp::normalizar($f->phone ?? null);
                if (! $numero) continue;

                $saldo = round((float) $f->vencido, 2);
                if ($saldo <= 0.005) continue;   // mismo umbral que la pantalla

                $out[] = [
                    'numero' => $numero,
                    'texto'  => self::texto(
                        self::nombrePila($f->customer_name ?? ''),
                        $marca,
                        (int) $f->documentos,
                        $saldo,
                        (int) $f->dias_atraso,
                        $f->vence_mas_viejo ?? null
                    ),
                    // La huella dura lo mismo que el criterio de no-acoso de la
                    // pantalla: si se le escribió, no se le vuelve a escribir
                    // hasta pasada esa ventana, aunque el comando corra a diario.
                    'dedupe'       => 'cobranza:c' . $cid,
                    'dedupe_horas' => 24 * self::DIAS_ENTRE_RECORDATORIOS,
                ];
            }

            if (! $ejemplo) return $out;

            // ── Modo ejemplo: contenido real, destinatario el dueño ─────────
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            if (! $out) {
                return [[
                    'numero' => $destino,
                    'texto'  => "Prueba de {$marca}: no hay ningún cliente con crédito vencido pendiente de "
                        . "recordatorio, así que este aviso no habría enviado nada. El canal de WhatsApp sí "
                        . "funciona: este mensaje llegó.",
                ]];
            }

            return [['numero' => $destino, 'texto' => $out[0]['texto']]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * Un renglón por cliente con deuda VENCIDA, con los mismos importes que
     * `ReceivablesController@recordatorioAlertas`: saldo = amount − paid_amount,
     * agrupado por cliente, priorizando al que más debe.
     */
    private static function deudores(int $companyId): array
    {
        if (! Schema::hasTable('accounts_receivable') || ! Schema::hasTable('customers')) return [];
        foreach ([['accounts_receivable', 'company_id'], ['accounts_receivable', 'customer_id'],
                  ['accounts_receivable', 'amount'], ['accounts_receivable', 'paid_amount'],
                  ['accounts_receivable', 'due_date'], ['accounts_receivable', 'status'],
                  ['customers', 'company_id'], ['customers', 'phone']] as [$t, $c]) {
            if (! Schema::hasColumn($t, $c)) return [];
        }

        // `last_reminder_at` llegó en una migración posterior: sin ella no se
        // puede saber a quién ya se le recordó, y escribirle igual sería
        // duplicar el mensaje del cajero. Se prefiere no molestar.
        $tieneRecordatorio = Schema::hasColumn('accounts_receivable', 'last_reminder_at');
        $corte = now()->subDays(self::DIAS_ENTRE_RECORDATORIOS);

        $limite = self::TOPE * 3;   // margen para bajas y teléfonos inválidos

        // DB::table() se salta el scope de Eloquent: la deuda Y el cliente
        // llevan su company_id explícito. Con datos de clientes, una fuga
        // significaría mandarle a la botica A el saldo de un cliente de B.
        $q = DB::table('accounts_receivable as r')
            ->join('customers as c', 'c.id', '=', 'r.customer_id')
            ->where('r.company_id', $companyId)
            ->where('c.company_id', $companyId)
            ->whereIn('r.status', ['pendiente', 'parcial'])
            ->whereRaw('r.amount - r.paid_amount > 0.005')
            ->whereNotNull('r.due_date')
            ->whereRaw('r.due_date < CURRENT_DATE')
            ->whereRaw("COALESCE(NULLIF(TRIM(c.phone), ''), '') <> ''")
            ->groupBy('r.customer_id', 'c.customer_name', 'c.phone')
            ->orderByRaw('sum(r.amount - r.paid_amount) desc')
            ->limit($limite);

        if ($tieneRecordatorio) {
            $q->havingRaw("COALESCE(max(r.last_reminder_at), '1970-01-01') < ?", [$corte]);
        }

        try {
            return $q->get([
                DB::raw('r.customer_id'),
                DB::raw('c.customer_name'),
                DB::raw('c.phone'),
                DB::raw('count(*) as documentos'),
                DB::raw('round(sum(r.amount - r.paid_amount)::numeric, 2) as vencido'),
                DB::raw('max(CURRENT_DATE - r.due_date) as dias_atraso'),
                DB::raw('min(r.due_date) as vence_mas_viejo'),
            ])->all();
        } catch (\Throwable $e) {
            return [];
        }
    }

    /** Mismo esqueleto de texto que el recordatorio manual, para que no discrepen. */
    private static function texto(string $nombre, string $marca, int $docs, float $saldo, int $dias, $venceViejo): string
    {
        $hola = $nombre !== '' ? "Hola {$nombre}" : 'Hola';
        $plural = $docs === 1 ? 'documento pendiente' : 'documentos pendientes';
        $monto = 'S/ ' . number_format($saldo, 2);

        $t = "{$hola}, te escribimos de {$marca}.\n\n"
            . "Tienes {$docs} {$plural} por {$monto}";
        if ($dias > 0) {
            $t .= ", con " . $dias . ($dias === 1 ? ' día' : ' días') . " de atraso";
        }
        if ($venceViejo) {
            $t .= " (el más antiguo venció el " . date('d/m/Y', strtotime((string) $venceViejo)) . ")";
        }
        $t .= ".\n\nSi ya pagaste, avísanos y lo revisamos. Si necesitas acordar una fecha, escríbenos y lo "
            . "vemos sin problema.";

        return $t . self::SALIDA;
    }

    /* ── utilidades ──────────────────────────────────────────────────────── */

    private static function empresa(int $companyId)
    {
        if (! Schema::hasTable('companies')) return null;
        return DB::table('companies')->where('id', $companyId)->first();
    }

    private static function marca($co): string
    {
        $m = trim((string) ($co->nombre_comercial ?? '')) ?: trim((string) ($co->razon_social ?? ''));
        return $m !== '' ? $m : 'tu botica';
    }

    private static function nombrePila(string $nombre): string
    {
        $n = trim(preg_replace('/\s+/', ' ', $nombre));
        if ($n === '') return '';
        return mb_convert_case(mb_strtolower(explode(' ', $n)[0], 'UTF-8'), MB_CASE_TITLE, 'UTF-8');
    }
}
