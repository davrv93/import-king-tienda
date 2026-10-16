// Guardián de Inventario — cliente de endpoints (gated por instalación).
import { apiFetch } from '../core/shared.jsx';
const BASE = '/apphub/apps/inventory-guardian';
export async function fetchOverview() { return apiFetch(`${BASE}/overview`); }
export async function fetchItems(type) { return apiFetch(`${BASE}/items?type=${encodeURIComponent(type)}`); }
