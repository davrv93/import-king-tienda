import { isAppOffline } from './netStatus.js';

/* ════════════════════════════════════════════════════════════════════════════
 * Una sola lista de clientes para el modo offline.
 *
 * La precarga baja UNA lista: la del POS (activos, hasta 1000, ordenados por
 * última venta — el mismo orden que usa el backend sin paginación). Las vistas
 * que al montarse piden otra variante (Inicio: 200 activos; Clientes: página
 * de 15/25; Ventas y Reportes: 120 sin filtro de estado) siguen pidiendo la
 * suya CON conexión —la paginación del servidor no cambia— y, SIN conexión y
 * sin copia propia, arman su resultado a partir de esa lista.
 * ══════════════════════════════════════════════════════════════════════════ */

import { CLIENTES_PRECARGA_PATH } from './clientesPrecarga.js';

export { CLIENTES_PRECARGA_PATH };

const asArr = (v) => (Array.isArray(v) ? v : []);

/**
 * Pide `path`; si falla SIN conexión, lee la lista precargada (apiFetch la
 * sirve del caché offline) y devuelve `derivar(lista)`. Con conexión, o si
 * tampoco hay lista guardada, el error original sigue su curso: una vista no
 * debe tapar un 500 ni un 403 con datos viejos.
 */
export async function pedirClientesConRespaldo(apiFetch, path, derivar, { sinConexion = isAppOffline } = {}) {
  try {
    return await apiFetch(path);
  } catch (err) {
    if (!sinConexion()) throw err;
    let base;
    try { base = await apiFetch(CLIENTES_PRECARGA_PATH); } catch { throw err; }
    if (!Array.isArray(base)) throw err;
    return derivar(base);
  }
}

/** Las N primeras: el backend usa el mismo orden (última venta, nombre). */
export const primerosClientes = (n) => (rows) => asArr(rows).slice(0, n);

const sinTildes = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Misma búsqueda que CustomerController::buildCustomersQuery: nombre,
// documento, correo, teléfono, código (CLI-0004 también por su número) e id.
function coincide(c, q) {
  const term = sinTildes(q).trim();
  if (!term) return true;
  const digitos = term.replace(/\D+/g, '');
  const campos = [c.customer_name, c.customer_document, c.email, c.phone, c.code].map(sinTildes);
  if (campos.some((v) => v.includes(term))) return true;
  if (digitos) {
    if (String(c.customer_document ?? '').includes(digitos)) return true;
    if (String(c.code ?? '').toUpperCase() === `CLI-${digitos.padStart(4, '0')}`) return true;
  }
  if (/^\d+$/.test(term) && String(c.id) === term) return true;
  return false;
}

/**
 * Respuesta con la forma del GET paginado de /customers ({data, pagination,
 * summary}) a partir de la lista precargada. Orden del paginado del servidor:
 * nombre y, a igual nombre, id descendente. La lista precargada solo trae
 * ACTIVOS: filtrar por «inactivo» sin conexión da vacío, y el resumen cuenta
 * lo que hay guardado, no la base entera (lo dice `offline: true`).
 */
export function paginarClientesLocal(rows, { page = 1, perPage = 15, search = '', status = '' } = {}) {
  const todos = asArr(rows)
    .filter((c) => !status || String(c.status || '') === status)
    .filter((c) => coincide(c, search))
    .sort((a, b) => {
      const n = String(a.customer_name || '').localeCompare(String(b.customer_name || ''), 'es');
      return n !== 0 ? n : Number(b.id || 0) - Number(a.id || 0);
    });
  const total = todos.length;
  const pp = Math.max(1, Number(perPage) || 15);
  const lastPage = Math.max(1, Math.ceil(total / pp));
  const p = Math.max(1, Number(page) || 1); // como el servidor: sin recortar
  const data = todos.slice((p - 1) * pp, p * pp);
  const inicioMes = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  })();
  return {
    data,
    pagination: { page: p, per_page: pp, total, last_page: lastPage, from: total ? (p - 1) * pp + 1 : 0, to: Math.min(total, p * pp) },
    summary: {
      total,
      active: todos.filter((c) => c.status === 'activo').length,
      with_doc: todos.filter((c) => String(c.customer_document || '').trim() !== '').length,
      new_this_month: todos.filter((c) => String(c.created_at || '').slice(0, 10) >= inicioMes).length,
    },
    offline: true,
  };
}
