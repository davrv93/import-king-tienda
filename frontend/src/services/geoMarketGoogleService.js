// GeoMarket Google — cliente de endpoints (gated por instalación).
// El mapa se pide como blob autenticado: la API key de Google vive SOLO en el
// backend; el navegador nunca la ve.
import { apiFetch, fetchApiBlob } from '../core/shared.jsx';

// En modo preview público la sección usa endpoints de solo-lectura sin login.
const previewOn = () => typeof window !== 'undefined' && window.__PRECIOS_PREVIEW__ === true;
const mpBase = () => previewOn() ? '/preview/precios' : '/apphub/apps/market-prices';


const BASE = '/apphub/apps/geomarket-google';

export async function fetchOverview(fresh = false) { return apiFetch(`${BASE}/overview${fresh ? '?fresh=1' : ''}`); }
export async function geocode(q) { return apiFetch(`${BASE}/geocode?q=${encodeURIComponent(q)}`); }

// Sugerencias mientras se escribe (Places Autocomplete). `token` agrupa todas
// las pulsaciones de una misma búsqueda + el placeDetails final en UNA sesión
// facturable de Google; sin él cada letra costaría por separado.
export async function placesAutocomplete(q, token) {
  return apiFetch(`${BASE}/places?q=${encodeURIComponent(q)}&token=${encodeURIComponent(token || '')}`);
}

// Autocomplete devuelve place_id (sin coordenadas): esto lo resuelve a lat/lng.
export async function placeDetails(placeId, token) {
  return apiFetch(`${BASE}/place?place_id=${encodeURIComponent(placeId)}&token=${encodeURIComponent(token || '')}`);
}
export async function saveLocation(payload) {
  return apiFetch(`${BASE}/location`, { method: 'POST', body: JSON.stringify(payload) });
}
export async function fetchStudy(fresh = false) { return apiFetch(`${BASE}/study${fresh ? '?fresh=1' : ''}`); }
export async function fetchCrimePending() { return apiFetch(`${BASE}/crime-pending`); }

/**
 * Sincroniza las IPRESS oficiales SIN el complemento: el backend lee el
 * registro RENIPRESS local (CSV SUSALUD), hace match por el distrito de tu
 * ubicación y captura lat/lng con el geocoder de Google.
 */
export async function syncRenipress(payload = {}) {
  return apiFetch(`${BASE}/renipress-sync`, { method: 'POST', body: JSON.stringify(payload) });
}

/** Reporte "Locales del IPRESS": registro RENIPRESS nacional con filtros en cascada. */
export async function fetchRenipressDirectorio(params = {}) {
  const qs = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== '' && v !== null && v !== undefined).map(([k, v]) => [k, String(v)])
  ).toString();
  return apiFetch(`${BASE}/renipress-directorio${qs ? '?' + qs : ''}`);
}
export async function fetchRecords(params = {}) {
  const qs = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== '' && v !== null && v !== undefined).map(([k, v]) => [k, String(v)])
  ).toString();
  return apiFetch(`${BASE}/records${qs ? '?' + qs : ''}`);
}

export async function fetchMapObjectUrl({ zoom = 15, dlat = 0, dlng = 0, layer = 'none', rnp = false } = {}) {
  const qs = `?zoom=${zoom}&dlat=${dlat.toFixed(4)}&dlng=${dlng.toFixed(4)}&layer=${layer}${rnp ? '&rnp=1' : ''}&_v=4`;
  const { blob } = await fetchApiBlob(`${BASE}/map${qs}`);
  return URL.createObjectURL(blob);
}

/**
 * Precios por distrito del Observatorio de DIGEMID.
 *
 * Vive en el servicio de GeoMarket porque es donde se consume, aunque el
 * endpoint pertenezca a market-prices: es el cruce entre lo que importaste de
 * DIGEMID y la lectura territorial.
 */
export async function fetchPreciosPorDistrito({ producto = '', minBoticas = 3, ambito = 'provincia', orden = 'precio' } = {}) {
  const p = new URLSearchParams({ producto, min_boticas: String(minBoticas), ambito, orden });
  return apiFetch(`${mpBase()}/by-district?${p.toString()}`);
}

/** Boticas con precio y distancia real desde la tuya. */
export async function fetchBoticasCerca({ producto = '', radioKm = 3, limite = 40 } = {}) {
  const p = new URLSearchParams({ producto, radio_km: String(radioKm), limite: String(limite) });
  return apiFetch(`${mpBase()}/nearby?${p.toString()}`);
}

/** Lectura con IA de la zona (endpoint aparte para no bloquear la lista). */
export async function fetchBoticasInsight({ producto = '', radioKm = 3 } = {}) {
  const p = new URLSearchParams({ producto, radio_km: String(radioKm) });
  return apiFetch(`${mpBase()}/nearby-insight?${p.toString()}`);
}

/** Marca/desmarca una botica como competencia (se ordena primero). */
export async function toggleCompetencia(codEstab, marcado) {
  // En preview público no se persiste (solo lectura): la marca vive en el
  // navegador. En la app real sí se guarda.
  if (previewOn()) return Promise.resolve({ ok: true, preview: true });
  return apiFetch('/apphub/apps/market-prices/competitor', {
    method: 'POST', body: JSON.stringify({ cod_estab: codEstab, marcado }),
  });
}

/** Versus: tú contra una botica, producto por producto. */
export async function fetchVersus(codEstab) {
  return apiFetch(`${mpBase()}/versus?cod_estab=${encodeURIComponent(codEstab)}`);
}

/** Lista de boticas geolocalizadas (para el tab de boticas). */
export async function fetchBoticasLista({ radioKm = 5 } = {}) {
  return apiFetch(`${mpBase()}/boticas?radio_km=${radioKm}`);
}
