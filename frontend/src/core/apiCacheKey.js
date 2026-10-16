/* ════════════════════════════════════════════════════════════════════════════
 * Clave del caché offline de apiFetch (IndexedDB).
 *
 * Vive aparte de shared.jsx para que la precarga, la disponibilidad offline
 * del menú y las pruebas usen LA MISMA función: si cada uno arma la clave a su
 * manera, basta un segmento de diferencia para que el menú pinte en rojo un
 * acceso que sí tiene datos guardados (y nadie se entera, porque no es error).
 * ══════════════════════════════════════════════════════════════════════════ */

// Parámetros que no cambian la respuesta y por eso no deben separar entradas:
//   · `_fresh` es un cache-buster de tiempo;
//   · `export_scope=filtered` es el valor por defecto del backend (Laravel y el
//     pod solo miran si vale `all`). Sin quitarlo, el hub de Reportes y las
//     vistas sueltas de Ventas/Compras guardaban dos copias del mismo reporte
//     del año y la precarga lo bajaba dos veces.
function parametroNeutro(k, v) {
  if (k === '_fresh') return true;
  if (k === 'export_scope' && v === 'filtered') return true;
  return false;
}

// Ordena los parámetros alfabéticamente y quita los neutros, para que dos URLs
// equivalentes (mismo endpoint, mismos valores, distinto orden) compartan
// entrada de caché.
export function normalizeApiPathForCache(path) {
  try {
    const qIndex = path.indexOf('?');
    if (qIndex === -1) return path;
    const base = path.slice(0, qIndex);
    const params = new URLSearchParams(path.slice(qIndex + 1));
    const entries = [...params.entries()]
      .filter(([k, v]) => !parametroNeutro(k, v))
      .sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
    if (!entries.length) return base;
    return `${base}?${entries.map(([k, v]) => `${k}=${v}`).join('&')}`;
  } catch {
    return path;
  }
}

// La clave lleva empresa, sucursal y usuario (auditoría 13-09-2026 · M-04: en
// el PC compartido un vendedor no debe recibir lo que cacheó el administrador).
export function buildApiCacheKey({ tenant, branch, userId, path }) {
  return `apicache:${tenant || 'notenant'}:b${branch || 0}:u${userId || 0}:${normalizeApiPathForCache(path)}`;
}
