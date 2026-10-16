/* ── Criterio ÚNICO de "nota de venta" ────────────────────────────────────
   La nota de venta es un documento INTERNO: no es comprobante electrónico,
   por lo que su ticket NO lleva IGV, ni "V. Unit", ni "Total sin IGV", ni QR,
   ni los textos fiscales de la R.S. 097-2012/SUNAT.

   Este módulo existe para que el ticket HTML (core/shared.jsx →
   buildTicketHTML) y el ticket térmico ESC/POS (escpos.js →
   buildEscPosTicket) compartan LA MISMA regla y no se separen otra vez.
   No importa nada: puede usarse desde cualquier capa. */

/** Variantes con las que el backend/frontend nombran la nota de venta. */
export const NOTA_VENTA_DOC_TYPES = ['nota', 'nota_venta'];

/**
 * ¿El tipo de documento es una nota de venta (documento interno, no fiscal)?
 * @param {string} documentType - sale.documentType
 * @returns {boolean}
 */
export function isNotaVenta(documentType) {
  return NOTA_VENTA_DOC_TYPES.includes(String(documentType || '').trim().toLowerCase());
}

/* ── ¿Qué está "pendiente de SUNAT"? ───────────────────────────────────────
   Espejo de laravel/app/Support/SunatDocTypes.php, que es quien manda: el
   endpoint /billing/documents ya resuelve `sunat_pendiente` y `sunat_sendable`
   por documento. Estas constantes solo cubren el caso de un payload viejo
   (copia offline en IndexedDB) que todavía no traiga esos flags.

   Que el contador y el listado calcularan "pendiente" cada uno por su lado fue
   justo el fallo reportado: 21.656 pendientes arriba y ninguno en el detalle,
   porque el contador metía en el saco las notas de venta (documento interno,
   nunca sale a SUNAT) y los comprobantes ya declarados marcados
   `validado_local` por la migración del sistema anterior. */

/** Códigos de comprobante que el emisor realmente transmite a SUNAT. */
export const SUNAT_SENDABLE_CODES = ['01', '03', '07', '08'];

/** Estados de envío que significan "todavía no salió a SUNAT". */
export const PENDING_SUNAT_STATUSES = ['', 'pendiente', 'pendiente_envio', 'pendiente_integracion'];

/**
 * ¿El documento es de los que se transmiten a SUNAT?
 * @param {{sunat_code?: string, document_type?: string}} doc
 */
export function isSunatSendable(doc = {}) {
  if (typeof doc.sunat_sendable === 'boolean') return doc.sunat_sendable;
  if (isNotaVenta(doc.document_type)) return false;
  return SUNAT_SENDABLE_CODES.includes(String(doc.sunat_code || '').trim());
}

/**
 * ¿El documento le debe un envío a SUNAT? Prefiere SIEMPRE el flag del backend.
 * @param {{sunat_pendiente?: boolean, sunat_status?: string}} doc
 */
export function isPendienteSunat(doc = {}) {
  if (typeof doc.sunat_pendiente === 'boolean') return doc.sunat_pendiente;
  if (!isSunatSendable(doc)) return false;
  return PENDING_SUNAT_STATUSES.includes(String(doc.sunat_status || '').trim().toLowerCase());
}
