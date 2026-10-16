// ══════════════════════════════════════════════════════════════════════════
// Importación DIGEMID (market-prices) — cliente del API.
//
// Estos NO son los Excel que uno baja a mano del observatorio: son los cinco
// archivos que produce el script `digemid_top_productos.py` del usuario
// (_catalogo.csv, _selecciones.json, _detalle.csv, _resumen.csv, _errores.csv)
// con los precios del Observatorio de DIGEMID.
//
// La importación va en DOS PASOS a propósito, y el cliente respeta esa forma:
//   1. `analyzeFile` sube el archivo, el backend lo valida fila por fila y
//      devuelve la previsualización SIN escribir nada en la base.
//   2. `commitImport` confirma ese mismo archivo por su `token` — no se vuelve
//      a subir, el backend lo tiene guardado entre un paso y el otro.
//
// Nadie debería cargar 20.000 precios sin ver antes qué se va a guardar.
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch, getStoredAuth } from '../core/shared.jsx';

const BASE = '/apphub/apps/market-prices/digemid';

/**
 * Paso 1 — analizar. Devuelve la previsualización; no toca la base.
 *
 * Va con fetch directo y no con apiFetch porque es multipart: apiFetch fija
 * Content-Type application/json y rompería el boundary del FormData. Mismo
 * patrón que `importFile` en marketPricesService.js — resuelve el token de
 * sesión y la base del despliegue (`/staging/` y compañía) desde BASE_URL.
 */
/**
 * Analiza un archivo. `entrada` es el nombre del archivo DENTRO de un ZIP y
 * `token` el de una subida anterior: al elegir qué archivo del ZIP importar se
 * reenvía el token en vez del archivo, para no volver a subir cientos de MB.
 */
export async function analyzeFile(file, { entrada = null, token: tokenPrevio = null, nombreArchivo = null } = {}) {
  const fd = new FormData();
  if (tokenPrevio) {
    fd.append('token', tokenPrevio);
    if (nombreArchivo) fd.append('nombre_archivo', nombreArchivo);
  } else {
    fd.append('archivo', file);
  }
  if (entrada) fd.append('entrada', entrada);

  const token = getStoredAuth()?.access_token || '';
  const base = (import.meta.env?.BASE_URL || '/').replace(/\/$/, '');

  const res = await fetch(`${window.location.origin}${base}/api${BASE}/analyze`, {
    method: 'POST',
    headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: fd,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // El detalle se conserva porque el 422 de tipo-no-reconocido trae el mensaje
    // útil (qué sufijos acepta) y la vista lo muestra tal cual.
    const err = new Error(data.message || `HTTP ${res.status}`);
    err.detalle = data;
    err.status = res.status;
    throw err;
  }
  return data;
}

/**
 * Paso 2 — confirmar. El archivo ya está en el servidor: solo se manda el
 * token que devolvió `analyzeFile`, junto con el tipo y el nombre que él mismo
 * detectó. Esto es JSON puro, así que sí usa apiFetch.
 *
 * Si el archivo ya no está en el almacenamiento temporal el backend responde
 * 410 con un mensaje que ya explica qué hacer ("vuelve a subirlo"); apiFetch
 * solo propaga ese texto, así que la vista lo muestra tal cual en vez de
 * inventar un mensaje propio.
 */
export async function commitImport({
  token, tipo_archivo, nombre_archivo, entrada = null, cantidad_filas = 0,
  offset = 0, import_batch_id = null,
}) {
  return apiFetch(`${BASE}/import`, {
    method: 'POST',
    // `entrada` identifica el archivo dentro del ZIP; `cantidad_filas` la trae
    // el análisis y evita que el backend tenga que recontar para el registro del lote.
    // `offset` e `import_batch_id` son lo que permite continuar un tramo:
    // el backend responde `terminado` y `siguiente_offset` hasta acabar.
    body: JSON.stringify({
      token, tipo_archivo, nombre_archivo, entrada, cantidad_filas, offset, import_batch_id,
    }),
  });
}

/** Historial de lotes importados (los últimos 50, del más reciente al más viejo). */
export async function fetchBatches() {
  return apiFetch(`${BASE}/batches`);
}

/**
 * Borra un lote y todos sus registros.
 *
 * En dos pasos por diseño: sin `confirmar` el backend responde CUÁNTO se
 * borraría y de qué tablas, para poder mostrarlo antes de ejecutar. Borrar
 * datos importados no debería ser un clic accidental.
 */
export async function deleteBatch(id, { confirmar = false } = {}) {
  return apiFetch(`${BASE}/batches/${id}${confirmar ? '?confirmar=1' : ''}`, { method: 'DELETE' });
}

// Direcciones geocodificadas de las boticas del observatorio. Cuelgan de /geo,
// no de /digemid, porque las resuelve Google (una vez) y quedan en su propia tabla.
const GEO_BASE = '/apphub/apps/market-prices/geo';

/** Establecimientos geocodificados (direcciones) — paginado, búsqueda y filtros. */
export async function fetchEstablecimientos({
  page = 1, per_page = 25, q = '', estado = '', distrito = '', solo_utiles = false,
} = {}) {
  const p = new URLSearchParams();
  p.set('page', page); p.set('per_page', per_page);
  if (q) p.set('q', q);
  if (estado) p.set('estado', estado);
  if (distrito) p.set('distrito', distrito);
  if (solo_utiles) p.set('solo_utiles', '1');
  return apiFetch(`${GEO_BASE}/establecimientos?${p.toString()}`);
}

/**
 * Corrige la dirección de UNA botica y la re-geocodifica. GASTA 1 llamada a
 * Google (US$0.005). Devuelve la nueva coordenada/precisión o el motivo si
 * Google no la ubicó.
 */
export async function regeocodeEstablecimiento({ cod_estab, direccion }) {
  return apiFetch(`${GEO_BASE}/regeocode`, {
    method: 'POST',
    body: JSON.stringify({ cod_estab, direccion }),
  });
}
