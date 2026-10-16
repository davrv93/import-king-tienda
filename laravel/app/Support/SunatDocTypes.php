<?php

namespace App\Support;

use Illuminate\Support\Str;

/**
 * Criterio ÚNICO de "¿este documento le debe algo a SUNAT?".
 *
 * Existe porque el contador de la pantalla de facturación y el listado de esa
 * misma pantalla calculaban "pendiente" cada uno por su cuenta y divergieron:
 * el contador sumaba TODA venta con sunat_status distinto de aceptado (incluidas
 * 20.209 notas de venta, que son documento INTERNO y jamás salen a SUNAT) y
 * mostraba 21.656 pendientes mientras el detalle no tenía ni uno. Cualquier
 * capa que necesite el concepto "pendiente de SUNAT" debe pasar por aquí.
 *
 * Espejo en PHP de frontend/src/core/docTypes.js: si cambias la regla aquí,
 * cámbiala allí (el frontend solo la usa como respaldo del flag que ya manda
 * este backend en cada documento).
 */
class SunatDocTypes
{
    /** Variantes con las que backend/frontend nombran la nota de venta. */
    public const NOTA_VENTA_DOC_TYPES = ['nota', 'nota_venta', 'nv'];

    /** Código no-SUNAT de la nota de venta: la excluye del envío. */
    public const NOTA_VENTA_CODE = 'NV';

    /**
     * Códigos que el emisor realmente transmite.
     * Es la MISMA lista que corta el envío en SunatGreenletService::sendWithGreenter();
     * si un documento no está aquí, no hay nada que enviar y no puede estar pendiente.
     */
    public const SENDABLE_SUNAT_CODES = ['01', '03', '07', '08'];

    /**
     * Estados de envío que significan "todavía no salió a SUNAT".
     *
     * `validado_local` NO está: es el sello de la validación local (y el que dejó
     * la migración del sistema anterior en comprobantes YA declarados), o sea un
     * documento que no está esperando nada. La pantalla lo muestra con su propia
     * etiqueta y su propio filtro.
     */
    public const PENDING_SUNAT_STATUSES = ['', 'pendiente', 'pendiente_envio', 'pendiente_integracion'];

    /** ¿El tipo de documento es una nota de venta (documento interno, no fiscal)? */
    public static function isNotaVenta($documentType): bool
    {
        return in_array(self::normalize($documentType), self::NOTA_VENTA_DOC_TYPES, true);
    }

    /**
     * Código de comprobante SUNAT del documento.
     *
     * @param string|null $documentType columna document_type / type de la fila
     * @param string|null $source       origen del documento (pos_sale, credit_note, …)
     * @param string|null $fallback     sunat_code guardado en la fila, si lo hubiera
     */
    public static function sunatCode($documentType, ?string $source = null, $fallback = null): ?string
    {
        $type = self::normalize($documentType);

        // La nota de venta se resuelve PRIMERO: su nombre contiene "nota" y las
        // heurísticas de nota de crédito/débito se la llevarían a 07/08.
        if (in_array($type, self::NOTA_VENTA_DOC_TYPES, true)) {
            return self::NOTA_VENTA_CODE;
        }

        if ($source === 'credit_note' || $type === 'credit_note' || $type === '07' || Str::contains($type, 'credito')) {
            return '07';
        }
        if ($source === 'debit_note' || $type === 'debit_note' || $type === '08' || Str::contains($type, 'debito')) {
            return '08';
        }
        if ($source === 'delivery_note' || $type === 'delivery_note' || $type === '09' || Str::contains($type, 'guia')) {
            return '09';
        }
        if ($type === 'invoice' || $type === '01' || Str::contains($type, 'factura')) {
            return '01';
        }
        if ($type === 'ticket' || $type === '03' || Str::contains($type, 'boleta')) {
            return '03';
        }

        $fallback = is_scalar($fallback) ? trim((string) $fallback) : '';

        return $fallback !== '' ? $fallback : null;
    }

    /** Etiqueta legible del comprobante. */
    public static function sunatLabel($documentType, ?string $source = null, $fallback = null): string
    {
        $code = self::sunatCode($documentType, $source, $fallback);
        $labels = [
            '01' => 'Factura',
            '03' => 'Boleta',
            '07' => 'Nota de crédito',
            '08' => 'Nota de débito',
            '09' => 'Guía de remisión',
            self::NOTA_VENTA_CODE => 'Nota de venta',
        ];

        if (isset($labels[$code])) {
            return $labels[$code];
        }

        $type = trim((string) $documentType);

        return $type !== '' ? ucfirst(str_replace('_', ' ', $type)) : 'Comprobante';
    }

    /** ¿Es un documento que de verdad se transmite a SUNAT? */
    public static function isSunatSendable($documentType, ?string $source = null, $fallback = null): bool
    {
        return in_array(self::sunatCode($documentType, $source, $fallback), self::SENDABLE_SUNAT_CODES, true);
    }

    /**
     * ÚNICA definición de "pendiente de SUNAT": documento que se envía (boleta,
     * factura, nota de crédito/débito) y que todavía no salió.
     */
    public static function isPendienteSunat($documentType, ?string $source, $sunatStatus, $fallbackCode = null): bool
    {
        if (!self::isSunatSendable($documentType, $source, $fallbackCode)) {
            return false;
        }

        return in_array(self::normalize($sunatStatus), self::PENDING_SUNAT_STATUSES, true);
    }

    private static function normalize($value): string
    {
        return Str::lower(trim((string) $value));
    }
}
