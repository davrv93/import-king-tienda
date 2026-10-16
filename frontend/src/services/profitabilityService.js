// Rentabilidad y Portafolio — cliente de endpoints (gated por instalación).
import { apiFetch } from '../core/shared.jsx';
const BASE = '/apphub/apps/profitability';
export async function fetchOverview(months = 12) { return apiFetch(`${BASE}/overview?months=${months}`); }
export async function fetchByProduct(months = 12, limit = 50) { return apiFetch(`${BASE}/by-product?months=${months}&limit=${limit}`); }
export async function fetchByCategory(months = 12) { return apiFetch(`${BASE}/by-category?months=${months}`); }
export async function fetchByProvider(months = 12) { return apiFetch(`${BASE}/by-provider?months=${months}`); }
export async function fetchOpportunities() { return apiFetch(`${BASE}/opportunities`); }
