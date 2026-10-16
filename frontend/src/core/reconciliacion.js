/**
 * Reconciliación de filas por identificador de correlación (`temp_id`).
 *
 * EL PROBLEMA QUE RESUELVE. Una pantalla de lotes es un modal encima de una
 * lista. Al guardar, el modal tiene que avisarle a la fila de atrás — pero la
 * fila puede no existir todavía, porque el producto y su lote se están creando
 * en el mismo gesto y la respuesta del POST aún no ha vuelto. Cuando exista el
 * canal en tiempo real, el aviso podrá llegar ANTES que esa respuesta.
 *
 * Sin identificador de correlación, el ORDEN DE LLEGADA decide el resultado:
 * una carrera que aparece una vez cada cien ventas y no se reproduce nunca en
 * pruebas. Con él, el orden deja de importar.
 *
 * TRES CASOS, Y CADA UNO SE RESUELVE DISTINTO:
 *
 *   1. La fila existe y está en la lista  → se actualiza.
 *   2. La fila existe pero NO está en la lista que esta persona tiene cargada
 *      (otra página, otro filtro, otra búsqueda) → NO se inserta. Insertarla
 *      rompe el filtro que la persona eligió y le hace aparecer productos que
 *      no buscó. Se descarta y se cuenta, para poder avisar «3 productos
 *      cambiaron fuera de tu filtro».
 *   3. La fila todavía no existe porque se está creando → se busca por
 *      `tempId`. Si está la fila provisional, se asciende con el id real.
 *
 * LA RESPUESTA HTTP SIGUE MANDANDO. El evento en vivo es un atajo, no la
 * fuente de la verdad: si llega primero, adelanta la pintura; si llega
 * después, no cambia nada porque el `tempId` ya se reconcilió. Nunca al revés.
 *
 * Este módulo es PURO a propósito (sin React, sin fetch): es la pieza que el
 * cliente del WebSocket va a reutilizar tal cual, y así se puede probar sin
 * levantar ni navegador ni servidor.
 */

/**
 * Identificador de correlación nuevo.
 *
 * `crypto.randomUUID` no existe en contextos no seguros (http:// que no sea
 * localhost), y varias instancias se sirven por ruta sin TLS propio. El
 * respaldo no tiene que ser criptográfico: solo tiene que no repetirse dentro
 * de una pestaña.
 */
export function nuevoTempId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch { /* contexto no seguro: se usa el respaldo */ }
  return `tmp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Marca de fila provisional: se pinta en gris y no se puede editar todavía. */
export const PENDIENTE = '_pendiente';

/**
 * Fila provisional que se pinta ANTES de que el servidor conteste.
 *
 * Lleva `id: null` a propósito: nada que necesite un id real debe creerse que
 * lo tiene. Quien la pinte debe deshabilitar sus acciones mirando PENDIENTE.
 */
export function filaProvisional(datos, tempId) {
  return { ...datos, id: null, tempId, [PENDIENTE]: true };
}

/**
 * Aplica un cambio (respuesta HTTP o evento en vivo) sobre una lista.
 *
 * @param {Array}  lista   filas actuales
 * @param {Object} cambio  { id, tempId, ...campos }
 * @param {Object} [opciones]
 * @param {boolean} [opciones.insertarSiFalta=false]  true SOLO para la
 *        respuesta del POST que esta pestaña originó. Para un evento de otra
 *        pestaña se deja en false: ver el caso 2.
 * @returns {{lista: Array, resultado: 'actualizada'|'ascendida'|'insertada'|'fuera-de-vista'}}
 */
export function reconciliar(lista, cambio, { insertarSiFalta = false } = {}) {
  const filas = Array.isArray(lista) ? lista : [];
  const id = cambio?.id ?? null;
  const tempId = cambio?.tempId ?? cambio?.temp_id ?? null;

  // Caso 3 primero: si esta pestaña tiene la fila provisional, es SUYA, y
  // asciende aunque el id ya estuviera en la lista por otro camino.
  if (tempId) {
    const i = filas.findIndex(f => f?.tempId === tempId);
    if (i >= 0) {
      const ascendida = { ...filas[i], ...cambio, id: id ?? filas[i].id };
      delete ascendida[PENDIENTE];
      const siguiente = filas.slice();
      siguiente[i] = ascendida;
      return { lista: siguiente, resultado: 'ascendida' };
    }
  }

  // Caso 1.
  if (id != null) {
    const i = filas.findIndex(f => f?.id != null && String(f.id) === String(id));
    if (i >= 0) {
      const siguiente = filas.slice();
      siguiente[i] = { ...filas[i], ...cambio };
      delete siguiente[i][PENDIENTE];
      return { lista: siguiente, resultado: 'actualizada' };
    }
  }

  // Caso 2: existe, pero no en lo que esta persona está mirando.
  if (!insertarSiFalta) {
    return { lista: filas, resultado: 'fuera-de-vista' };
  }

  return { lista: [{ ...cambio }, ...filas], resultado: 'insertada' };
}

/** Quita una fila provisional cuando el guardado falló. */
export function descartarProvisional(lista, tempId) {
  const filas = Array.isArray(lista) ? lista : [];
  if (!tempId) return filas;

  return filas.filter(f => !(f?.tempId === tempId && f?.[PENDIENTE]));
}
