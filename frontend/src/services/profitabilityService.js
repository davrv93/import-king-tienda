// Rentabilidad y Portafolio — cliente de endpoints (gated por instalación).
import { apiFetch } from '../core/shared.jsx';
const BASE = '/apphub/apps/profitability';
// Periodo: un número = meses hacia atrás (forma antigua); un texto = periodo con nombre
// (hoy, ayer, semana, 7d, mes, mes_pasado, 30d, 3m, 6m, 12m, 24m), cortado en hora de Lima.
const q = (p) => (typeof p === 'number' ? `months=${p}` : `periodo=${encodeURIComponent(p)}`);
export async function fetchOverview(p = 12) { return apiFetch(`${BASE}/overview?${q(p)}`); }
export async function fetchByProduct(p = 12, limit = 50) { return apiFetch(`${BASE}/by-product?${q(p)}&limit=${limit}`); }
export async function fetchByCategory(p = 12) { return apiFetch(`${BASE}/by-category?${q(p)}`); }
export async function fetchByProvider(p = 12) { return apiFetch(`${BASE}/by-provider?${q(p)}`); }
export async function fetchOpportunities() { return apiFetch(`${BASE}/opportunities`); }
