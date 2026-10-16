<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\GlobalSetting;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Validator;

/**
 * PosPreferencesController — preferencias del Punto de Venta POR EMPRESA.
 *
 * Nace de un pedido concreto de Botica Lima: «¿hay forma que por defecto para
 * la venta esté predeterminada la Nota de Venta y no la Boleta?». La respuesta
 * NO puede ser cambiar la constante del POS: el mismo código lo usan otras
 * boticas (emanuelpharma, boticaate, frigorífico, frío) que quizá prefieren
 * boleta. Así que la elección es de cada empresa y se guarda acá.
 *
 * Contrato:
 *   GET /pos/preferencias → { default_doc_type, is_stored, allowed, factory_default }
 *       Lo consulta CUALQUIER usuario del tenant: el cajero necesita saber con
 *       qué comprobante arranca su venta, y el cajero no es admin.
 *   PUT /pos/preferencias → mismo cuerpo de respuesta (solo admin)
 *       body { default_doc_type: 'nota'|'boleta' }
 *
 * Dónde vive el valor: system_settings, con el company_id EN LA CLAVE
 * (`pos.c{companyId}.default_doc_type`), igual que LoyaltyCard, PanicButton y
 * FraudWatch. La tabla es global a propósito y el scope lo da la clave; por eso
 * sin tenant resuelto no se lee ni se escribe nada.
 *
 * Alcance deliberado: esto fija el PUNTO DE PARTIDA de cada venta, no una
 * restricción. El cajero sigue pudiendo cambiar el comprobante en cualquier
 * venta desde el POS, y las reglas que ya existían (venta al crédito forzada a
 * nota de venta, factura que exige RUC) mandan por encima de esta preferencia.
 */
class PosPreferencesController extends Controller
{
    /**
     * Comprobantes que pueden ser el punto de partida de una venta. La factura
     * queda FUERA a propósito: exige RUC y razón social del cliente, así que
     * como valor inicial de toda venta dejaría el POS pidiendo datos que casi
     * nunca hay al empezar.
     */
    public const DOC_TYPES = ['nota', 'boleta'];

    /**
     * Valor de fábrica: nota de venta. Es lo que pidió el cliente real y lo
     * que menos compromete — una nota de venta no se emite a SUNAT, así que
     * empezar ahí nunca genera un comprobante electrónico por descuido.
     */
    public const DEFAULT_DOC_TYPE = 'nota';

    /**
     * Cómo se muestra el histórico de ventas DENTRO del POS:
     *   'modal'  → el histórico abre en una ventana modal (comportamiento actual).
     *   'inline' → el histórico se pinta integrado abajo en el POS, sin modal.
     * Es una preferencia POR EMPRESA, como el comprobante inicial: cada botica
     * decide, y el cajero no la puede cambiar (la ruta PUT lleva role:admin).
     */
    public const HISTORIAL_MODOS = ['modal', 'inline'];

    /** Valor de fábrica: modal (lo que el POS ya hacía antes de esta opción). */
    public const DEFAULT_HISTORIAL_MODO = 'modal';

    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    /** Clave de system_settings de ESTA empresa. */
    public static function settingKey(int $companyId, string $key): string
    {
        return "pos.c{$companyId}.{$key}";
    }

    /** Normaliza cualquier cosa a un tipo admitido, o null si no lo es. */
    private function normalize($raw): ?string
    {
        $v = strtolower(trim((string) $raw));
        return in_array($v, self::DOC_TYPES, true) ? $v : null;
    }

    /** Normaliza el modo del histórico a uno admitido, o null si no lo es. */
    private function normalizeHistorial($raw): ?string
    {
        $v = strtolower(trim((string) $raw));
        return in_array($v, self::HISTORIAL_MODOS, true) ? $v : null;
    }

    /** Cuerpo único de respuesta: GET y PUT devuelven exactamente lo mismo. */
    private function payload(int $tid)
    {
        $stored = $this->normalize(
            GlobalSetting::get(self::settingKey($tid, 'default_doc_type'))
        );
        $historial = $this->normalizeHistorial(
            GlobalSetting::get(self::settingKey($tid, 'historial_modo'))
        );

        return response()->json([
            'default_doc_type' => $stored ?? self::DEFAULT_DOC_TYPE,
            // Distingue «la empresa eligió esto» de «nadie eligió y aplica el
            // valor de fábrica». La UI lo usa para decirlo sin mentir.
            'is_stored'        => $stored !== null,
            'allowed'          => self::DOC_TYPES,
            'factory_default'  => self::DEFAULT_DOC_TYPE,
            // Modo del histórico de ventas en el POS (modal|inline).
            'historial_modo'      => $historial ?? self::DEFAULT_HISTORIAL_MODO,
            'historial_is_stored' => $historial !== null,
            'historial_allowed'   => self::HISTORIAL_MODOS,
            'historial_factory'   => self::DEFAULT_HISTORIAL_MODO,
        ]);
    }

    /**
     * GET /pos/preferencias — cualquier usuario del tenant.
     *
     * El POS la llama al montar y NO se bloquea esperándola: si esto falla o
     * tarda, el POS arranca en el valor de fábrica y sigue vendiendo igual.
     */
    public function show(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) {
            return response()->json(['message' => 'Tenant no resuelto.'], 422);
        }
        return $this->payload($tid);
    }

    /**
     * PUT /pos/preferencias — solo admin (la ruta lleva role:admin).
     *
     * Validator manual y no $request->validate(): así el 422 sale SIEMPRE en
     * JSON con el mensaje en español al frente, aunque el cliente no mande
     * Accept: application/json (si no, Laravel responde con un 302).
     */
    public function update(Request $request)
    {
        $tid = $this->tenantId();
        if ($tid === null) {
            return response()->json(['message' => 'Tenant no resuelto.'], 422);
        }

        // Actualización PARCIAL: el mismo endpoint sirve a dos paneles de
        // Configuración (comprobante inicial e histórico del POS). Cada campo es
        // opcional pero, si viene, debe ser válido; se exige al menos uno para
        // no aceptar un PUT vacío que no cambia nada.
        $v = Validator::make($request->all(), [
            'default_doc_type' => 'sometimes|required|string|in:' . implode(',', self::DOC_TYPES),
            'historial_modo'   => 'sometimes|required|string|in:' . implode(',', self::HISTORIAL_MODOS),
        ], [
            'default_doc_type.required' => 'Indica con qué comprobante debe empezar cada venta.',
            'default_doc_type.string'   => 'El comprobante inicial debe ser un texto.',
            'default_doc_type.in'       => 'El comprobante inicial solo puede ser nota de venta o boleta.',
            'historial_modo.required'   => 'Indica cómo mostrar el histórico de ventas en el POS.',
            'historial_modo.string'     => 'El modo del histórico debe ser un texto.',
            'historial_modo.in'         => 'El histórico solo puede mostrarse como modal o integrado en el POS.',
        ]);

        if ($v->fails()) {
            return response()->json([
                'message' => $v->errors()->first(),
                'errors'  => $v->errors()->toArray(),
            ], 422);
        }

        $data = $v->validated();
        if (! array_key_exists('default_doc_type', $data) && ! array_key_exists('historial_modo', $data)) {
            return response()->json(['message' => 'No hay ninguna preferencia que guardar.'], 422);
        }

        // GlobalSetting es a propósito sin caché (lee una fila indexada), así
        // que no hay nada que invalidar: el siguiente POS que abra ya ve esto.
        if (array_key_exists('default_doc_type', $data)) {
            $docType = $this->normalize($data['default_doc_type']);
            if ($docType === null) {
                return response()->json(['message' => 'El comprobante inicial solo puede ser nota de venta o boleta.'], 422);
            }
            GlobalSetting::set(self::settingKey($tid, 'default_doc_type'), $docType);
        }

        if (array_key_exists('historial_modo', $data)) {
            $modo = $this->normalizeHistorial($data['historial_modo']);
            if ($modo === null) {
                return response()->json(['message' => 'El histórico solo puede mostrarse como modal o integrado en el POS.'], 422);
            }
            GlobalSetting::set(self::settingKey($tid, 'historial_modo'), $modo);
        }

        return $this->payload($tid);
    }
}
