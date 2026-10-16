// GeoMarket OSM — cliente de endpoints (gated por instalación).
import { apiFetch } from '../core/shared.jsx';
const BASE = '/apphub/apps/geomarket';
export async function fetchOverview() { return apiFetch(`${BASE}/overview`); }
export async function fetchMarketStudy(fresh = false) { return apiFetch(`${BASE}/market-study${fresh ? '?fresh=1' : ''}`); }
export async function geocode(q) { return apiFetch(`${BASE}/geocode?q=${encodeURIComponent(q)}`); }
export async function saveLocation(lat, lng, address = '') {
  return apiFetch(`${BASE}/location`, { method: 'POST', body: JSON.stringify({ lat, lng, address }) });
}
