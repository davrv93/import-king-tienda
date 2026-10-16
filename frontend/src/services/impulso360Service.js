// Impulso 360 — consultoría de apertura de boticas. Todo por proxy: la key de
// Google vive SOLO en el backend.
import { apiFetch, fetchApiBlob } from '../core/shared.jsx';

const BASE = '/apphub/apps/impulso-360';

export async function buscarDireccion(q, token) {
  return apiFetch(`${BASE}/buscar?q=${encodeURIComponent(q)}&token=${encodeURIComponent(token || '')}`);
}

export async function resolverLugar(placeId, token) {
  return apiFetch(`${BASE}/lugar?place_id=${encodeURIComponent(placeId)}&token=${encodeURIComponent(token || '')}`);
}

export async function evaluarDireccion({ lat, lng, address, fresh = false }) {
  const p = new URLSearchParams({ lat: String(lat), lng: String(lng), address: address || '' });
  if (fresh) p.set('fresh', '1');
  return apiFetch(`${BASE}/evaluar?${p.toString()}`);
}

/** Mapa movible: blob autenticado por lat/lng + zoom + desplazamiento. */
export async function mapaAperturaUrl({ lat, lng, zoom = 15, dlat = 0, dlng = 0 }) {
  const p = `?lat=${lat}&lng=${lng}&zoom=${zoom}&dlat=${dlat.toFixed(4)}&dlng=${dlng.toFixed(4)}`;
  const { blob } = await fetchApiBlob(`${BASE}/mapa${p}`);
  return URL.createObjectURL(blob);
}
