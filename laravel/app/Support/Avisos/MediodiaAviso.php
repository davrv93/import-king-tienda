<?php
namespace App\Support\Avisos;

use App\Http\Controllers\Api\MiddayReportController;
use App\Http\Controllers\Api\MorningReportController;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;

/**
 * Resumen del mediodía — el parte de las 12:30 para el gerente.
 *
 * POR QUÉ A MEDIODÍA Y NO A OTRA HORA. El matutino de las 7:30 cuenta lo de
 * ayer: sirve para planificar, no para corregir. Este llega cuando la jornada
 * lleva media mañana hecha y todavía quedan seis horas de mostrador, que es el
 * único momento del día en que enterarse de que se va flojo sirve de algo.
 *
 * FRECUENCIA PROPIA. No es 'diario' porque el despacho diario sale a las 8:00 y
 * este resumen a esa hora no tendría nada que contar. Lleva su propia frecuencia
 * 'mediodia' y su propia entrada en el programador, a las 12:30 hora de Lima.
 * El comando ya filtra por frecuencia, así que no hizo falta tocarlo.
 *
 * EL MENSAJE VA CORTO Y EL DETALLE EN EL ENLACE. Las tablas no se leen en un
 * chat: se cortan, se descuadran y el gerente deja de abrirlas. Por WhatsApp van
 * el veredicto y cuatro cifras; el resto vive en la página firmada, que además
 * queda como histórico.
 *
 * LA INSTANTÁNEA SE GUARDA ANTES DE ENVIAR. El enlace tiene que enseñar los
 * números del momento en que se mandó: si la página los recalculara al abrirse,
 * el gerente vería a las cinco de la tarde unas cifras distintas de las que le
 * llegaron a mediodía, bajo el mismo título, y a partir de ahí no volvería a
 * creerse ninguna de las dos.
 */
class MediodiaAviso implements Aviso
{
    /** Turno de la instantánea. Es también el segmento del enlace público. */
    public const TURNO = 'mediodia';

    public static function clave(): string { return 'resumen_mediodia'; }

    public static function titulo(): string { return 'Resumen del mediodía'; }

    public static function descripcion(): string
    {
        return 'Todos los días a las 12:30 te dice cómo va la jornada: cuánto llevas vendido, si vas por encima o por debajo de un día normal a esa hora, y qué queda pendiente para la tarde. Incluye un enlace con el detalle completo.';
    }

    public static function publico(): string { return 'dueno'; }

    public static function porDefecto(): bool { return true; }

    public static function frecuencia(): string { return 'mediodia'; }

    public static function mensajes(int $companyId, bool $ejemplo = false): array
    {
        try {
            $destino = WhatsApp::destino($companyId);
            if (! $destino) return [];

            $co = DB::table('companies')->where('id', $companyId)->first();
            if (! $co) return [];
            $marca = $co->nombre_comercial ?? $co->razon_social ?? 'Tu negocio';

            $fecha = now()->toDateString();
            $brief = (new MiddayReportController())->buildBrief($companyId);

            $html  = MiddayReportController::renderHtml(
                $brief,
                $marca,
                $co->accent_color ?? null,
                $co->logo_data ?? null
            );
            $texto = MiddayReportController::toText($brief, $marca);

            // Se guarda SIEMPRE, también en la prueba: sin instantánea el
            // enlace del mensaje daría 404 y el botón «Probar» estaría
            // enseñando algo roto.
            MorningReportController::guardarSnapshot($companyId, $fecha, $html, $texto, self::TURNO);

            $enlace = MorningReportController::publicUrl(
                $companyId,
                $fecha,
                MorningReportController::hostDe($companyId),
                self::TURNO
            );

            $cuerpo = $texto . "\n\n🔗 Ver el detalle completo:\n" . $enlace;

            if ($ejemplo) {
                $cuerpo .= "\n\n_(Mensaje de prueba, con los datos reales de hoy. El automático te llega todos los días a las 12:30.)_";
            }

            return [[
                'numero'       => $destino,
                'texto'        => $cuerpo,
                // El botón «Probar» tiene que funcionar siempre; el envío
                // automático, una sola vez al día aunque el programador
                // repita la pasada.
                'dedupe'       => $ejemplo ? null : 'resumen_mediodia:' . $fecha,
                'dedupe_horas' => $ejemplo ? 0 : 20,
            ]];
        } catch (\Throwable $e) {
            // Un aviso roto no puede impedir los demás.
            return [];
        }
    }
}
