<?php
namespace App\Support\Avisos;

use App\Support\SunatDocTypes;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Comprobantes que NO llegaron a SUNAT (resumen diario).
 *
 * Complementa a SunatRechazoAviso y no lo repite: aquel avisa de un RECHAZO
 * (SUNAT respondió que el documento no vale y hay que corregirlo). Este avisa
 * de lo contrario, de los que ni siquiera salieron:
 *
 *   · pendiente de envío  → nunca se transmitió (cola parada, sin internet…)
 *   · error de envío      → el emisor lo intentó y falló (certificado vencido,
 *                           clave SOL cambiada, SUNAT caída, red)
 *
 * Un rechazo se corrige; esto se REINTENTA. Y como no se arregla solo, cada
 * día que pasa es un comprobante sin declarar: por eso sale un resumen diario
 * a mediodía y no un mensaje por documento — con veinte pendientes, veinte
 * mensajes seguidos son la forma más rápida de perder el número de WhatsApp.
 *
 * EL CRITERIO NO SE REINVENTA AQUÍ. «Pendiente de SUNAT» lo decide
 * App\Support\SunatDocTypes, el mismo juez que usan la pantalla de
 * Facturación, su contador y el widget del dashboard. Esto importa: contar por
 * cuenta propia fue justo el fallo que dio 21.656 pendientes en pantalla y
 * ninguno en el detalle, porque metía en el saco las notas de venta (documento
 * interno que jamás va a SUNAT) y los comprobantes ya declarados que la
 * migración dejó como `validado_local`.
 */
class SunatSinEnviarAviso implements Aviso
{
    /** Tablas que guardan comprobantes, con la clave de origen de SunatDocTypes. */
    private const FUENTES = [
        'sales' => ['pos_sale', 'Punto de venta'],
        'sale_invoices_advanced' => ['advanced_invoice', 'Facturación avanzada'],
        'sale_credit_notes' => ['credit_note', 'Nota de crédito'],
        'sale_debit_notes' => ['debit_note', 'Nota de débito'],
    ];

    /** Estado de un envío que falló: no es «pendiente» para SunatDocTypes, pero también debe reintentarse. */
    private const ESTADO_ERROR = 'error_envio';

    /** Cuántos documentos se nombran en el mensaje (el resto va como «y N más»). */
    private const MAX_DETALLE = 8;

    /** Largo máximo del motivo del último intento, para que el mensaje siga siendo legible. */
    private const MAX_MOTIVO = 95;

    /** Techo de filas a revisar por tabla: una botica con años de historia no puede colgar el cron. */
    private const MAX_FILAS = 4000;

    public static function clave(): string { return 'sunat_sin_enviar'; }

    public static function titulo(): string { return 'Comprobantes sin enviar a SUNAT'; }

    public static function descripcion(): string
    {
        return 'Resumen diario al mediodía de las boletas y facturas que no llegaron a SUNAT (pendientes de envío o con error), con el número de cada una, para reintentarlas el mismo día.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return true; }

    public static function frecuencia(): string { return 'diario_12'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            $docs = self::sinEnviar($companyId);

            if ($ejemplo) {
                $texto = $docs
                    ? '[PRUEBA] ' . self::texto($docs)
                    : 'Prueba de aviso — Comprobantes sin enviar a SUNAT. Ahora mismo no tienes ninguno pendiente ni con error de envío: todo lo que debía salir, salió. Cuando alguno se quede sin enviar, a las 12:00 te llegará por aquí el resumen con los números.';
                return [[
                    'numero' => $destino,
                    'texto' => $texto,
                    'dedupe' => null,       // el botón «Probar» debe funcionar siempre
                    'dedupe_horas' => 0,
                ]];
            }

            if (! $docs) return [];         // nada que avisar: el silencio es la buena noticia

            return [[
                'numero' => $destino,
                'texto' => self::texto($docs),
                // Uno por día. La huella lleva la fecha y no el contenido: si
                // aparece otro pendiente a media tarde, no se manda un segundo
                // mensaje; entra en el resumen de mañana.
                'dedupe' => 'sunat_sin_enviar:' . date('Y-m-d'),
                'dedupe_horas' => 20,
            ]];
        } catch (\Throwable $e) {
            return [];
        }
    }

    /**
     * Comprobantes de la empresa que le deben algo a SUNAT, de todas las
     * fuentes, ordenados del más antiguo al más nuevo (el más viejo es el que
     * más urge: lleva más días sin declarar).
     */
    private static function sinEnviar(int $companyId): array
    {
        $salida = [];

        foreach (self::FUENTES as $tabla => [$source, $etiqueta]) {
            if (! Schema::hasTable($tabla) || ! Schema::hasColumn($tabla, 'sunat_status')) continue;

            $cols = Schema::getColumnListing($tabla);
            $has = fn ($c) => in_array($c, $cols, true);
            $tipoCol = $has('document_type') ? 'document_type' : ($has('type') ? 'type' : null);

            $q = DB::table($tabla);                    // DB::table no aplica el scope del tenant
            if ($has('company_id')) {
                $q->where(fn ($w) => $w->where('company_id', $companyId)->orWhereNull('company_id'));
            }

            // Prefiltro en SQL: solo estados que significan «no salió». El juez
            // definitivo (SunatDocTypes) se aplica fila a fila más abajo.
            $q->where(function ($w) {
                $w->whereNull('sunat_status')
                    ->orWhereIn('sunat_status', array_merge(SunatDocTypes::PENDING_SUNAT_STATUSES, [self::ESTADO_ERROR]));
            });
            if ($tipoCol) {
                $q->where(fn ($w) => $w->whereNull($tipoCol)->orWhereNotIn($tipoCol, SunatDocTypes::NOTA_VENTA_DOC_TYPES));
            }

            $pedir = ['id', 'sunat_status'];
            foreach (['number', 'document_number', 'total', 'created_at', 'sunat_code', 'document_type', 'type'] as $c) {
                if ($has($c)) $pedir[] = $c;
            }

            $filas = $q->orderByDesc('id')->limit(self::MAX_FILAS)->get(array_unique($pedir));
            $intentos = self::ultimosIntentos($source, $filas->pluck('id')->all());

            foreach ($filas as $r) {
                $tipo = $tipoCol ? ($r->{$tipoCol} ?? null) : 'comprobante';
                $estado = strtolower(trim((string) ($r->sunat_status ?? '')));
                $code = $r->sunat_code ?? null;

                if (! SunatDocTypes::isSunatSendable($tipo, $source, $code)) continue;

                $esError = $estado === self::ESTADO_ERROR;
                if (! $esError && ! SunatDocTypes::isPendienteSunat($tipo, $source, $estado, $code)) continue;

                $intento = $intentos[(int) $r->id] ?? null;
                $salida[] = [
                    'numero' => (string) ($r->number ?? $r->document_number ?? ('#' . $r->id)),
                    'tipo' => SunatDocTypes::sunatLabel($tipo, $source, $code),
                    'origen' => $etiqueta,
                    'total' => (float) ($r->total ?? 0),
                    'fecha' => $r->created_at ?? null,          // emisión
                    'intento' => $intento['fecha'] ?? null,     // último envío intentado
                    'motivo' => $intento['motivo'] ?? '',
                    'error' => $esError,
                ];
            }
        }

        usort($salida, fn ($a, $b) => strcmp((string) ($a['fecha'] ?? ''), (string) ($b['fecha'] ?? '')));
        return $salida;
    }

    /**
     * Último intento de envío por documento, leído de sunat_send_logs.
     *
     * En `sales` no hay columna de «enviado el»: lo único que registra CUÁNDO se
     * intentó (y por qué falló) es esa bitácora. Sin ese dato, un comprobante
     * migrado del sistema anterior parece llevar años esperando cuando en
     * realidad se intentó ayer — que es justo lo que confundía en el resumen.
     *
     * La tabla no tiene company_id: se entra por los ids de documentos YA
     * filtrados por empresa, en una sola consulta por fuente (nada de N+1).
     */
    private static function ultimosIntentos(string $source, array $ids): array
    {
        if (! $ids || ! Schema::hasTable('sunat_send_logs')) return [];

        $out = [];
        foreach (array_chunk($ids, 500) as $chunk) {
            $logs = DB::table('sunat_send_logs')
                ->where('source', $source)
                ->whereIn('document_id', $chunk)
                ->orderBy('id')            // ascendente: la última pasada pisa a la anterior
                ->get(['document_id', 'created_at', 'message']);

            foreach ($logs as $l) {
                $out[(int) $l->document_id] = [
                    'fecha' => $l->created_at ?? null,
                    'motivo' => self::motivoCorto((string) ($l->message ?? '')),
                ];
            }
        }
        return $out;
    }

    /** Motivo del CDR en una línea: sin saltos, sin el ticket interno y acotado. */
    private static function motivoCorto(string $msg): string
    {
        $m = trim(preg_replace('/\s+/u', ' ', $msg));
        if ($m === '') return '';
        // El «Detalle: value='ticket: …'» es ruido interno del emisor.
        $m = preg_split("/\s*-?\s*Detalle:/u", $m)[0];
        $m = preg_replace('/^SUNAT no recibio el documento:\s*/iu', '', $m);
        // «1033 - 1033 - texto» → «1033 - texto» (el emisor repite el código).
        $m = preg_replace('/^(\d{3,4})\s*-\s*\1\s*-\s*/u', '$1 · ', $m);
        $m = trim($m, " -·");
        return mb_strlen($m) > self::MAX_MOTIVO ? mb_substr($m, 0, self::MAX_MOTIVO - 1) . '…' : $m;
    }

    /**
     * Mensaje con el formato de WhatsApp (*negrita*, _cursiva_) porque son
     * varios documentos con varias fechas cada uno: en un párrafo corrido no se
     * distingue el número del importe ni la emisión del intento de envío.
     *
     * Cada documento lleva SUS DOS fechas. Sin ellas, un comprobante migrado
     * del sistema anterior (emitido en 2024, intentado ayer) parecía llevar dos
     * años abandonado y el dueño no podía saber si ya se había intentado.
     */
    private static function texto(array $docs): string
    {
        $conError = array_values(array_filter($docs, fn ($d) => $d['error']));
        $pendientes = array_values(array_filter($docs, fn ($d) => ! $d['error']));
        $n = count($docs);
        $monto = array_sum(array_column($docs, 'total'));

        $t = '📄 *' . ($n === 1 ? '1 comprobante sin llegar a SUNAT' : "{$n} comprobantes sin llegar a SUNAT") . '*';

        $partes = [];
        if ($pendientes) $partes[] = count($pendientes) . (count($pendientes) === 1 ? ' sin enviar' : ' sin enviar');
        if ($conError) $partes[] = count($conError) . (count($conError) === 1 ? ' con error' : ' con error');
        if ($monto > 0) $partes[] = 'S/ ' . number_format($monto, 2);
        if ($partes) $t .= "\n" . implode(' · ', $partes);

        foreach (array_slice($docs, 0, self::MAX_DETALLE) as $d) {
            $t .= "\n\n• *" . $d['tipo'] . ' ' . $d['numero'] . '*'
                . ($d['total'] > 0 ? ' · S/ ' . number_format($d['total'], 2) : '');

            $fechas = [];
            if ($d['fecha']) $fechas[] = 'Emitida ' . date('d/m/Y', strtotime((string) $d['fecha']));
            $fechas[] = $d['intento']
                ? 'último envío ' . date('d/m/Y H:i', strtotime((string) $d['intento']))
                : 'nunca se intentó enviar';
            $t .= "\n  " . implode(' · ', $fechas);

            // El motivo distingue reintentar de corregir: un RUC inexistente o
            // un correlativo ya registrado no se arreglan reintentando.
            if ($d['error'] && $d['motivo'] !== '') $t .= "\n  _" . $d['motivo'] . '_';
        }
        if ($n > self::MAX_DETALLE) $t .= "\n\n• y " . ($n - self::MAX_DETALLE) . ' más.';

        $t .= "\n\n";
        $t .= $conError
            ? 'Revisa el motivo de cada uno en *Facturación → Envíos SUNAT*: los de red o SUNAT caída se reintentan; los de datos (RUC inexistente, comprobante ya registrado) hay que corregirlos.'
            : 'Reintenta el envío en *Facturación → Envíos SUNAT*.';

        return $t;
    }
}
